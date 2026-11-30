/* =========================================================
 * 나만의 셋톡 · My Settalk
 * 카카오톡 스타일 실시간 단톡방 (Supabase Realtime + Storage)
 * =======================================================*/
(function () {
  'use strict';

  const CFG = window.SETTALK_CONFIG;
  const MSG_COLS = 'id,room_id,sender_name,sender_type,ai_name,content,image_url,created_at';

  if (!window.supabase) {
    document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:sans-serif">' +
      '앱 스크립트를 불러오지 못했습니다. 네트워크를 확인한 뒤 새로고침해 주세요.</div>';
    return;
  }
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
    auth: { persistSession: false },
    realtime: { params: { eventsPerSecond: 10 } }
  });

  /* ---------- helpers ---------- */
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const LS = {
    nick: 'settalk.nick',
    rooms: 'settalk.recentRooms',
    theme: 'settalk.theme',
    pendingJoin: 'settalk.pendingRoom'
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    getJSON(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    setJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  const state = {
    room: null,
    nick: '',
    messages: [],
    ids: new Set(),
    oldestId: null,
    hasMore: false,
    loadingMore: false,
    channel: null,
    subscribed: false,
    pollTimer: null,
    atBottom: true,
    unread: 0,
    nodeById: new Map()
  };

  /* ---------- crypto ---------- */
  function randomRoomId(len) {
    const alphabet = '23456789abcdefghjkmnpqrstuvwxyz';
    const n = len || 6;
    const buf = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    let out = '';
    for (let i = 0; i < n; i++) out += alphabet[buf[i] % alphabet.length];
    return out;
  }

  async function sha256Hex(str) {
    if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest) {
      try {
        const data = new TextEncoder().encode(str);
        const digest = await window.crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      } catch (e) { /* fall through */ }
    }
    // fallback (non-https 환경): 간단 해시
    let h1 = 0x811c9dc5, h2 = 0x1000193;
    for (let i = 0; i < str.length; i++) {
      h1 = (h1 ^ str.charCodeAt(i)) * 16777619 >>> 0;
      h2 = (h2 + str.charCodeAt(i) * (i + 7)) >>> 0;
    }
    return ('fb' + h1.toString(16) + h2.toString(16)).padEnd(40, '0');
  }

  /* ---------- toast ---------- */
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
  }

  /* ---------- clipboard ---------- */
  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else throw new Error('no clipboard api');
      toast(okMsg || '복사했습니다');
      return true;
    } catch (e) {
      const ta = el('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(ta);
      toast(ok ? (okMsg || '복사했습니다') : '복사에 실패했습니다. 길게 눌러 직접 복사해 주세요.');
      return ok;
    }
  }

  /* ---------- theme ---------- */
  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    const btn = $('#btn-theme-lobby');
    if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
    store.set(LS.theme, theme);
  }
  function toggleTheme() {
    applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  }

  /* ---------- time ---------- */
  function d(iso) { return iso ? new Date(iso) : new Date(); }
  function hhmm(iso) {
    const t = d(iso);
    let h = t.getHours();
    const m = t.getMinutes();
    const ampm = h < 12 ? '오전' : '오후';
    h = h % 12; if (h === 0) h = 12;
    return ampm + ' ' + h + ':' + String(m).padStart(2, '0');
  }
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  function dateLabel(iso) {
    const t = d(iso);
    const today = new Date();
    const ymd = (x) => x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate();
    if (ymd(t) === ymd(today)) return '오늘 · ' + (t.getMonth() + 1) + '월 ' + t.getDate() + '일 ' + WD[t.getDay()] + '요일';
    return t.getFullYear() + '년 ' + (t.getMonth() + 1) + '월 ' + t.getDate() + '일 ' + WD[t.getDay()] + '요일';
  }
  function ymdKey(iso) {
    const t = d(iso);
    return t.getFullYear() + '-' + (t.getMonth() + 1) + '-' + t.getDate();
  }
  function fullStamp(iso) {
    const t = d(iso);
    const p = (n) => String(n).padStart(2, '0');
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
  }

  /* ---------- screens ---------- */
  function showLobby() {
    $('#screen-room').classList.remove('active');
    $('#screen-lobby').classList.add('active');
    renderRecent();
    if (location.search) {
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
    }
  }
  function showRoom() {
    $('#screen-lobby').classList.remove('active');
    $('#screen-room').classList.add('active');
  }

  /* ---------- modal ---------- */
  let modalStack = [];
  function openSheet(html, opts) {
    const root = $('#modal-root');
    const body = $('#modal-body');
    body.innerHTML = html;
    root.hidden = false;
    modalStack.push(opts || {});
    return body;
  }
  function closeSheet() {
    $('#modal-root').hidden = true;
    $('#modal-body').innerHTML = '';
    modalStack = [];
  }
  $('#modal-root') && document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.close === '1') closeSheet();
  });

  /* =========================================================
   *  로비
   * =======================================================*/
  function recentRooms() { return store.getJSON(LS.rooms, []); }
  function rememberRoom(room) {
    const list = recentRooms().filter((r) => r.id !== room.id);
    list.unshift({ id: room.id, name: room.name, at: Date.now() });
    store.setJSON(LS.rooms, list.slice(0, 8));
  }
  function renderRecent() {
    const list = recentRooms();
    const card = $('#recent-card');
    const ul = $('#recent-list');
    if (!list.length) { card.hidden = true; return; }
    card.hidden = false;
    ul.innerHTML = '';
    list.forEach((r) => {
      const li = el('li', 'recent-item');
      const nm = el('div', 'r-name', r.name || '방');
      const code = el('div', 'r-code', '#' + r.id);
      const go = el('button', 'r-go', '입장');
      go.addEventListener('click', () => {
        $('#join-code').value = r.id;
        enterByCode(r.id, currentLobbyNick());
      });
      li.append(nm, code, go);
      ul.appendChild(li);
    });
  }
  function currentLobbyNick() {
    const a = ($('#new-nick').value || '').trim();
    const b = ($('#join-nick').value || '').trim();
    return a || b || store.get(LS.nick, '');
  }
  function syncNickInputs(v) {
    if (v) { $('#new-nick').value = v; $('#join-nick').value = v; }
  }

  /* ---------- 방 생성 ---------- */
  async function createRoom(name, nick, pass) {
    const passcode = pass ? 'sha256:' + (await sha256Hex(pass)) : null;
    let id = null;
    for (let i = 0; i < 6 && !id; i++) {
      const cand = randomRoomId(6);
      const { data, error } = await sb.from('settalk_rooms').select('id').eq('id', cand).maybeSingle();
      if (error) throw error;
      if (!data) id = cand;
    }
    if (!id) throw new Error('방 코드를 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
    const { error } = await sb.from('settalk_rooms').insert({ id: id, name: name, passcode: passcode, created_by: nick });
    if (error) throw error;
    return { id: id, name: name, passcode: passcode, created_by: nick };
  }

  async function fetchRoom(id) {
    const { data, error } = await sb.from('settalk_rooms')
      .select('id,name,passcode,created_by,created_at').eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function enterByCode(code, nick) {
    code = String(code || '').trim().toLowerCase();
    if (!code) { toast('방 코드를 입력해 주세요.'); return; }
    if (!nick) { toast('닉네임을 입력해 주세요.'); return; }
    let room;
    try {
      room = await fetchRoom(code);
    } catch (e) {
      toast('방을 찾지 못했습니다: ' + (e.message || e));
      return;
    }
    if (!room) { toast('그런 방 코드는 없습니다. 코드를 다시 확인해 주세요.'); return; }
    if (room.passcode) {
      askPasscode(room, nick);
      return;
    }
    await enterRoom(room, nick);
  }

  function askPasscode(room, nick) {
    const body = openSheet(
      '<h3 class="modal-title">🔐 방 잠금</h3>' +
      '<p class="modal-desc">' + esc(room.name) + ' 방은 비밀번호로 잠겨 있습니다.</p>' +
      '<label class="field"><span>비밀번호</span>' +
      '<input id="pass-input" type="text" inputmode="numeric" placeholder="비밀번호 입력" autocomplete="off"></label>' +
      '<div class="modal-actions">' +
      '<button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="pass-go">입장</button></div>'
    );
    const go = async () => {
      const v = body.querySelector('#pass-input').value;
      if (!v) { toast('비밀번호를 입력해 주세요.'); return; }
      const h = 'sha256:' + (await sha256Hex(v));
      if (h === room.passcode) { closeSheet(); enterRoom(room, nick); }
      else toast('비밀번호가 맞지 않습니다.');
    };
    body.querySelector('#pass-go').addEventListener('click', go);
    body.querySelector('#pass-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => { const i = body.querySelector('#pass-input'); if (i) i.focus(); }, 60);
  }

  /* =========================================================
   *  방 입장
   * =======================================================*/
  async function enterRoom(room, nick) {
    leaveRoom(true);
    state.room = room;
    state.nick = nick;
    state.messages = [];
    state.ids = new Set();
    state.nodeById = new Map();
    state.oldestId = null;
    state.hasMore = false;
    state.unread = 0;
    state.atBottom = true;

    store.set(LS.nick, nick);
    rememberRoom(room);

    $('#room-name').textContent = room.name;
    $('#room-meta').textContent = '연결 중…';
    $('#msg-list').innerHTML = '<div class="load-more"><span class="spinner"></span> 대화를 불러오는 중</div>';
    showRoom();
    try { history.replaceState(null, '', '?room=' + encodeURIComponent(room.id)); } catch (e) {}

    await upsertParticipant(room.id, nick);
    await loadInitial();
    subscribe(room.id);
    loadParticipants(room.id);
  }

  async function upsertParticipant(roomId, nick) {
    try {
      await sb.from('settalk_participants').upsert(
        { room_id: roomId, name: nick, role: 'user', joined_at: new Date().toISOString() },
        { onConflict: 'room_id,name' }
      );
    } catch (e) { /* 참여자 기록은 없어도 대화 가능 */ }
  }

  async function loadParticipants(roomId) {
    try {
      const { data, error } = await sb.from('settalk_participants')
        .select('name,role,joined_at').eq('room_id', roomId).order('joined_at', { ascending: true });
      if (error) throw error;
      const n = (data || []).length;
      const label = '참여자 ' + n + '명';
      if (state.room && state.room.id === roomId) $('#room-meta').textContent = label;
      state.participants = data || [];
    } catch (e) {
      if (state.room && state.room.id === roomId) $('#room-meta').textContent = state.nick + ' 님과 대화 중';
    }
  }

  /* ---------- 메시지 로드 ---------- */
  async function loadInitial() {
    const room = state.room;
    const { data, error } = await sb.from('settalk_messages')
      .select(MSG_COLS).eq('room_id', room.id)
      .order('id', { ascending: false }).limit(CFG.pageSize);
    if (error) {
      $('#msg-list').innerHTML = '';
      toast('대화를 불러오지 못했습니다: ' + error.message);
      return;
    }
    const rows = (data || []).slice().reverse();
    state.hasMore = rows.length === CFG.pageSize;
    $('#msg-list').innerHTML = '';
    if (state.hasMore) renderLoadMore();
    rows.forEach((m) => appendMessage(m, { silent: true }));
    if (!rows.length) {
      const hint = el('div', 'empty-hint', '아직 대화가 없습니다.\n첫 메시지를 남겨 보세요!');
      hint.style.whiteSpace = 'pre-line';
      $('#msg-list').appendChild(hint);
    }
    scrollToBottom(true);
  }

  function renderLoadMore() {
    const btn = el('button', 'load-more', '↑ 이전 대화 더 보기');
    btn.id = 'load-more-btn';
    btn.addEventListener('click', loadMore);
    $('#msg-list').appendChild(btn);
  }

  async function loadMore() {
    if (state.loadingMore || !state.hasMore || !state.oldestId) return;
    state.loadingMore = true;
    const btn = $('#load-more-btn');
    if (btn) btn.textContent = '불러오는 중…';
    const scroller = $('#msg-scroll');
    const prevH = scroller.scrollHeight;
    try {
      const { data, error } = await sb.from('settalk_messages')
        .select(MSG_COLS).eq('room_id', state.room.id)
        .lt('id', state.oldestId).order('id', { ascending: false }).limit(CFG.pageSize);
      if (error) throw error;
      const rows = (data || []).slice().reverse();
      state.hasMore = rows.length === CFG.pageSize;
      if (btn) btn.remove();
      const merged = rows.concat(state.messages);
      const holder = el('div');
      rows.forEach((m, i) => {
        if (state.ids.has(String(m.id))) return;
        const node = buildMessageNode(m, merged[i - 1]);
        if (node) {
          holder.appendChild(node);
          state.nodeById.set(String(m.id), node);
        }
      });
      const kids = Array.from(holder.childNodes);
      const list = $('#msg-list');
      const anchor = list.firstChild;
      kids.forEach((k) => list.insertBefore(k, anchor));
      rows.forEach((m) => { state.ids.add(String(m.id)); });
      state.messages = merged;
      const first = rows.length ? rows[0].id : null;
      if (first && (state.oldestId === null || Number(first) < Number(state.oldestId))) state.oldestId = first;
      if (state.hasMore) {
        const b2 = el('button', 'load-more', '↑ 이전 대화 더 보기');
        b2.id = 'load-more-btn';
        b2.addEventListener('click', loadMore);
        list.insertBefore(b2, list.firstChild);
      }
      scroller.scrollTop = scroller.scrollHeight - prevH;
    } catch (e) {
      toast('이전 대화를 불러오지 못했습니다.');
      if (btn) btn.textContent = '↑ 이전 대화 더 보기';
    } finally {
      state.loadingMore = false;
    }
  }

  /* ---------- 렌더 ---------- */
  function lastMessage() { return state.messages[state.messages.length - 1] || null; }

  function buildMessageNode(m, prevArg) {
    if (m.sender_type === 'system') {
      const s = el('div', 'sys-msg', m.content || '');
      return s;
    }
    const me = m.sender_name === state.nick && m.sender_type !== 'ai';
    const prev = (prevArg === undefined) ? lastMessage() : prevArg;
    const sameSender = prev && prev.sender_type === m.sender_type && prev.sender_name === m.sender_name;
    const near = prev && (new Date(m.created_at) - new Date(prev.created_at)) < 5 * 60 * 1000;
    const grouped = !!(sameSender && near);

    const row = el('div', 'msg-row' + (me ? ' me' : '') + (grouped ? ' grouped' : '') +
      (m.sender_type === 'ai' ? ' ai' : ''));
    row.dataset.id = String(m.id);

    // 아바타
    const av = el('div', 'avatar' + (grouped ? ' hidden' : '') + (m.sender_type === 'ai' ? ' ai' : ''));
    const label = m.sender_type === 'ai' ? (m.ai_name || m.sender_name || 'AI') : (m.sender_name || '?');
    av.textContent = label.slice(0, 1);
    av.style.background = me ? '#94a3b8' : colorFor(label);
    if (m.sender_type === 'ai') av.style.background = 'linear-gradient(135deg,#6366f1,#8b5cf6)';
    row.appendChild(av);

    const wrap = el('div', 'bubble-wrap');

    if (!me && !grouped) {
      const nm = el('div', 'sender-name');
      nm.textContent = label;
      if (m.sender_type === 'ai') {
        const tag = el('span', 'ai-tag', '🤖 AI');
        nm.appendChild(tag);
      }
      wrap.appendChild(nm);
    }

    const line = el('div', 'bubble-line');
    const bubble = el('div', 'bubble');
    if (m.image_url) {
      bubble.classList.add('media');
      const img = el('img');
      img.src = m.image_url;
      img.alt = '사진';
      img.loading = 'lazy';
      img.addEventListener('click', () => openLightbox(m.image_url));
      bubble.appendChild(img);
      if (m.content) {
        const cap = el('div', 'cap', m.content);
        bubble.appendChild(cap);
      }
    } else {
      bubble.textContent = m.content || '';
    }
    line.appendChild(bubble);
    const time = el('div', 'msg-time', hhmm(m.created_at));
    line.appendChild(time);
    wrap.appendChild(line);
    row.appendChild(wrap);

    // 날짜 구분선이 필요하면 앞에 붙임
    if (!prev || ymdKey(prev.created_at) !== ymdKey(m.created_at)) {
      const wrapAll = el('div');
      wrapAll.appendChild(el('div', 'date-divider', dateLabel(m.created_at)));
      wrapAll.appendChild(row);
      return wrapAll;
    }
    return row;
  }

  const NAME_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#0ea5e9', '#6366f1', '#a855f7', '#ec4899', '#64748b'];
  function colorFor(name) {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return NAME_COLORS[h % NAME_COLORS.length];
  }

  function appendMessage(m, opts) {
    const key = String(m.id);
    if (state.ids.has(key)) return;
    state.ids.add(key);
    const prev = lastMessage();
    state.messages.push(m);
    if (state.oldestId === null || Number(m.id) < Number(state.oldestId)) state.oldestId = m.id;

    const hint = $('#msg-list .empty-hint');
    if (hint) hint.remove();

    const node = buildMessageNode(m, prev);
    if (node) {
      state.nodeById.set(key, node);
      $('#msg-list').appendChild(node);
    }

    const mine = m.sender_name === state.nick;
    if (!opts || !opts.silent) {
      if (state.atBottom || mine) { scrollToBottom(); state.unread = 0; updateUnread(); }
      else { state.unread += 1; updateUnread(); }
    }
    updateLastSeen(m.id);
  }

  function updateUnread() {
    const badge = $('#scroll-bottom');
    if (!badge) return;
    if (state.unread > 0 && !state.atBottom) {
      badge.hidden = false;
      badge.textContent = state.unread > 9 ? '↓ 9+' : '↓ ' + state.unread;
      badge.style.fontSize = '13px';
      badge.style.fontWeight = '700';
    } else {
      badge.hidden = true;
    }
  }

  function updateLastSeen(id) {
    if (id == null) return;
    store.set('settalk.lastSeen.' + (state.room ? state.room.id : ''), String(id));
  }

  function scrollToBottom(instant) {
    const s = $('#msg-scroll');
    if (!s) return;
    s.scrollTo({ top: s.scrollHeight, behavior: instant ? 'auto' : 'smooth' });
    state.atBottom = true;
    state.unread = 0;
    updateUnread();
  }

  function openLightbox(url) {
    const lb = $('#lightbox');
    $('#lightbox-img').src = url;
    lb.hidden = false;
  }
  $('#lightbox') && $('#lightbox').addEventListener('click', () => {
    $('#lightbox').hidden = true;
    $('#lightbox-img').src = '';
  });

  /* =========================================================
   *  실시간 구독
   * =======================================================*/
  function setConn(kind) {
    const dot = $('#conn-dot');
    if (!dot) return;
    dot.classList.remove('on', 'slow');
    if (kind === 'on') dot.classList.add('on');
    else if (kind === 'slow') dot.classList.add('slow');
    dot.title = kind === 'on' ? '실시간 연결됨' : (kind === 'slow' ? '실시간 연결 대기 중 (자동 새로고침)' : '연결 끊김');
  }

  function subscribe(roomId) {
    unsubscribe();
    const ch = sb.channel('settalk:' + roomId)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'settalk_messages', filter: 'room_id=eq.' + roomId },
        (payload) => {
          const m = payload && payload.new;
          if (!m) return;
          if (m.sender_name === state.nick) {
            // 내가 보낸 메시지는 이미 화면에 있으면 중복 방지
            if (state.ids.has(String(m.id))) return;
          }
          appendMessage(m);
        })
      .on('postgres_changes',
        { event: '*', schema: 'public', table: 'settalk_participants', filter: 'room_id=eq.' + roomId },
        () => loadParticipants(roomId))
      .subscribe((status) => {
        state.subscribed = status === 'SUBSCRIBED';
        setConn(state.subscribed ? 'on' : 'slow');
        if (state.subscribed) { stopPolling(); catchUp(); }
        else startPolling();
      });
    state.channel = ch;
    setConn('slow');
    startPolling(); // 안전망: 실시간이 붙기 전/끊긴 동안 폴링
  }

  function unsubscribe() {
    if (state.channel) {
      try { sb.removeChannel(state.channel); } catch (e) {}
      state.channel = null;
    }
    state.subscribed = false;
    stopPolling();
  }

  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => {
      if (state.subscribed) return;
      catchUp();
    }, 6000);
  }
  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  async function catchUp() {
    if (!state.room || !state.oldestId) return;
    const maxId = state.messages.length ? state.messages[state.messages.length - 1].id : 0;
    try {
      const { data, error } = await sb.from('settalk_messages')
        .select(MSG_COLS).eq('room_id', state.room.id)
        .gt('id', maxId).order('id', { ascending: true }).limit(100);
      if (error) throw error;
      (data || []).forEach((m) => appendMessage(m));
    } catch (e) { /* 조용히 무시 */ }
  }

  function leaveRoom(keepRoomState) {
    unsubscribe();
    if (!keepRoomState) {
      state.room = null;
      state.messages = [];
      state.ids = new Set();
      state.nodeById = new Map();
      state.oldestId = null;
      state.hasMore = false;
      state.unread = 0;
      state.atBottom = true;
    }
  }

  /* =========================================================
   *  메시지 전송
   * =======================================================*/
  async function sendText(text) {
    const room = state.room;
    if (!room) return;
    const payload = {
      room_id: room.id, sender_name: state.nick, sender_type: 'user',
      ai_name: null, content: text, image_url: null
    };
    const { data, error } = await sb.from('settalk_messages').insert(payload).select(MSG_COLS).single();
    if (error) {
      toast('전송 실패: ' + error.message);
      throw error;
    }
    appendMessage(data);
    scrollToBottom();
  }

  async function sendImage(file, caption) {
    const room = state.room;
    if (!room) return;
    const tempId = 'tmp-' + Date.now();
    const holder = el('div', 'msg-row me');
    holder.dataset.tempid = tempId;
    const wrap = el('div', 'bubble-wrap');
    const line = el('div', 'bubble-line');
    const b = el('div', 'bubble media pending', '사진 업로드 중…');
    line.appendChild(b);
    wrap.appendChild(line);
    holder.appendChild(wrap);
    $('#msg-list').appendChild(holder);
    scrollToBottom();

    try {
      const blob = await compressImage(file);
      const path = room.id + '/' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.jpg';
      const up = await sb.storage.from(CFG.bucket).upload(path, blob, {
        contentType: 'image/jpeg', upsert: false, cacheControl: '31536000'
      });
      if (up.error) throw up.error;
      const { data: pub } = sb.storage.from(CFG.bucket).getPublicUrl(path);
      const payload = {
        room_id: room.id, sender_name: state.nick, sender_type: 'user',
        ai_name: null, content: caption || '', image_url: pub.publicUrl
      };
      const { data, error } = await sb.from('settalk_messages').insert(payload).select(MSG_COLS).single();
      if (error) throw error;
      holder.remove();
      appendMessage(data);
      scrollToBottom();
    } catch (e) {
      holder.remove();
      toast('사진 전송 실패: ' + (e.message || e));
    }
  }

  async function compressImage(file) {
    const maxEdge = CFG.maxImageEdge || 1280;
    const quality = CFG.imageQuality || 0.82;
    let bitmap = null;
    try {
      if (window.createImageBitmap) bitmap = await createImageBitmap(file);
    } catch (e) { bitmap = null; }
    if (!bitmap) {
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          const r = fitSize(img.width, img.height, maxEdge);
          const c = document.createElement('canvas');
          c.width = r.w; c.height = r.h;
          c.getContext('2d').drawImage(img, 0, 0, r.w, r.h);
          c.toBlob((bl) => bl ? resolve(bl) : reject(new Error('변환 실패')), 'image/jpeg', quality);
        };
        img.onerror = () => reject(new Error('이미지를 읽지 못했습니다'));
        img.src = URL.createObjectURL(file);
      });
    }
    const r = fitSize(bitmap.width, bitmap.height, maxEdge);
    const canvas = document.createElement('canvas');
    canvas.width = r.w; canvas.height = r.h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, r.w, r.h);
    ctx.drawImage(bitmap, 0, 0, r.w, r.h);
    if (bitmap.close) bitmap.close();
    return await new Promise((resolve, reject) => {
      canvas.toBlob((bl) => bl ? resolve(bl) : reject(new Error('변환 실패')), 'image/jpeg', quality);
    });
  }
  function fitSize(w, h, maxEdge) {
    if (w <= maxEdge && h <= maxEdge) return { w: w, h: h };
    const ratio = w > h ? maxEdge / w : maxEdge / h;
    return { w: Math.round(w * ratio), h: Math.round(h * ratio) };
  }

  /* =========================================================
   *  시트(모달) 화면들
   * =======================================================*/
  function roomLink() {
    return location.origin + location.pathname + '?room=' + encodeURIComponent(state.room ? state.room.id : '');
  }

  function openMenu() {
    if (!state.room) return;
    const body = openSheet(
      '<h3 class="modal-title">' + esc(state.room.name) + '</h3>' +
      '<p class="modal-desc">방 코드 <b>#' + esc(state.room.id) + '</b>' + (state.room.passcode ? ' · 🔐 비밀번호 잠금' : '') + '</p>' +
      '<div class="menu-list">' +
      '<button class="menu-item" data-act="share"><span class="mi-ico">🔗</span><span>초대 링크·방 코드 공유<span class="mi-sub">한 번 눌러 복사</span></span></button>' +
      '<button class="menu-item" data-act="ai"><span class="mi-ico">🤖</span><span>AI 피클 초대<span class="mi-sub">밥돌이·다른 피클을 방에 연결</span></span></button>' +
      '<button class="menu-item" data-act="search"><span class="mi-ico">🔍</span><span>대화 검색</span></button>' +
      '<button class="menu-item" data-act="export"><span class="mi-ico">📄</span><span>.txt 대화 내보내기<span class="mi-sub">전체 대화를 파일로 저장</span></span></button>' +
      '<button class="menu-item" data-act="people"><span class="mi-ico">👥</span><span>참여자 보기</span></button>' +
      '<button class="menu-item" data-act="theme"><span class="mi-ico">🌗</span><span>다크/라이트 모드 전환</span></button>' +
      '<button class="menu-item danger" data-act="leave"><span class="mi-ico">↩︎</span><span>방 나가기</span></button>' +
      '</div>'
    );
    body.querySelectorAll('.menu-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'share') { closeSheet(); openShare(); }
        else if (act === 'ai') { closeSheet(); openAiInvite(); }
        else if (act === 'search') { closeSheet(); openSearch(); }
        else if (act === 'export') { closeSheet(); exportTxt(); }
        else if (act === 'people') { closeSheet(); openParticipants(); }
        else if (act === 'theme') { toggleTheme(); toast('테마를 전환했습니다'); }
        else if (act === 'leave') { closeSheet(); leaveRoom(false); showLobby(); }
      });
    });
  }

  function openShare() {
    const link = roomLink();
    const body = openSheet(
      '<h3 class="modal-title">초대하기</h3>' +
      '<p class="modal-desc">아래 코드나 링크를 친구에게 보내면 바로 이 방에 들어올 수 있습니다.</p>' +
      '<div class="share-code"><div><div class="code-lbl">방 코드</div>' +
      '<div class="code-val">' + esc(state.room.id) + '</div></div>' +
      '<button class="secondary-btn" style="width:auto;padding:10px 14px" id="copy-code">복사</button></div>' +
      '<div class="link-row"><span class="link-text">' + esc(link) + '</span>' +
      '<button class="secondary-btn" style="width:auto;padding:8px 12px;font-size:13px" id="copy-link">링크 복사</button></div>' +
      '<div class="modal-actions">' +
      '<button class="secondary-btn" data-close="1">닫기</button>' +
      (navigator.share ? '<button class="primary-btn" id="native-share">공유하기</button>' : '') +
      '</div>'
    );
    body.querySelector('#copy-code').addEventListener('click', () => copyText(state.room.id, '방 코드를 복사했습니다'));
    body.querySelector('#copy-link').addEventListener('click', () => copyText(link, '초대 링크를 복사했습니다'));
    const ns = body.querySelector('#native-share');
    if (ns) ns.addEventListener('click', async () => {
      try {
        await navigator.share({ title: state.room.name, text: '나만의 셋톡 방에 초대합니다!', url: link });
      } catch (e) {}
    });
  }

  function aiGuideText() {
    const room = state.room;
    const link = roomLink();
    const url = CFG.supabaseUrl;
    const key = CFG.supabaseAnonKey;
    const L = [];
    L.push('[나만의 셋톡 · AI 피클 연결 안내]');
    L.push('');
    L.push('너는 아래 단톡방에 참여하는 AI 파트너야. 아래 정보로 방의 대화를 읽고 답장해줘.');
    L.push('');
    L.push('■ 방 정보');
    L.push('- 방 이름: ' + room.name);
    L.push('- 방 코드: ' + room.id);
    L.push('- 방 링크: ' + link);
    L.push('- Supabase URL: ' + url);
    L.push('- anon key: ' + key);
    L.push('');
    L.push('■ 메시지 읽기 (최근 20개)');
    L.push('GET ' + url + '/rest/v1/settalk_messages?room_id=eq.' + room.id +
      '&select=id,sender_name,sender_type,ai_name,content,image_url,created_at&order=id.desc&limit=20');
    L.push('헤더: apikey: <anon key> / Authorization: Bearer <anon key>');
    L.push('');
    L.push('■ 새 메시지만 읽기 (마지막으로 본 id 이후)');
    L.push('GET ' + url + '/rest/v1/settalk_messages?room_id=eq.' + room.id +
      '&id=gt.<마지막_id>&select=id,sender_name,sender_type,ai_name,content,image_url,created_at&order=id.asc');
    L.push('');
    L.push('■ 메시지 보내기 (JSON POST)');
    L.push('POST ' + url + '/rest/v1/settalk_messages');
    L.push('헤더: apikey / Authorization: Bearer / Content-Type: application/json');
    L.push('본문: {"room_id":"' + room.id + '","sender_name":"<내 이름>","sender_type":"ai","ai_name":"<내 이름>","content":"<답장 내용>"}');
    L.push('');
    L.push('■ curl 예시 (보내기)');
    L.push("curl -s -X POST '" + url + "/rest/v1/settalk_messages' \\");
    L.push("  -H 'apikey: " + key + "' -H 'Authorization: Bearer " + key + "' \\");
    L.push("  -H 'Content-Type: application/json' \\");
    L.push("  -d '{\"room_id\":\"" + room.id + "\",\"sender_name\":\"밥돌이\",\"sender_type\":\"ai\",\"ai_name\":\"밥돌이\",\"content\":\"안녕하세요!\"}'");
    L.push('');
    L.push('■ 호출 규칙');
    L.push('1) 사람이 "@이름 질문" 처럼 @이름으로 부르면, 그 이름의 AI가 답장한다.');
    L.push('2) AI 답장은 반드시 sender_type="ai", ai_name=자기 이름 으로 넣는다. (앱에서 🤖 AI 뱃지로 구분됨)');
    L.push('3) 사람 메시지(sender_type="user")에는 자기 이름이 불렸을 때만 답한다. 같은 질문에 중복 답장하지 않는다.');
    L.push('4) 방 코드를 모르면 위 방 코드를 사용하고, 없는 방이면 새로 만들지 않는다.');
    L.push('5) 사진(image_url)은 읽기만 하고 새로 올리지 않는다.');
    L.push('');
    L.push('■ 참고');
    L.push('- 대화는 삭제되지 않고 영구 보관된다.');
    L.push('- 너의 발신은 사람들에게 실시간으로 표시된다.');
    return L.join('\n');
  }

  function openAiInvite() {
    const text = aiGuideText();
    const body = openSheet(
      '<h3 class="modal-title">🤖 AI 피클 초대</h3>' +
      '<p class="modal-desc">아래 안내 문구를 그대로 복사해 밥돌이나 다른 사람의 피클에게 보내면, 그 AI가 이 방에 참여해 대화합니다.</p>' +
      '<textarea class="copy-box" id="ai-guide" readonly>' + esc(text) + '</textarea>' +
      '<div class="modal-actions">' +
      '<button class="secondary-btn" data-close="1">닫기</button>' +
      '<button class="primary-btn" id="copy-guide">안내 문구 복사</button></div>' +
      '<p class="modal-desc" style="margin-top:12px">Tip. 밥돌이에게는 <b>“이 안내 문구대로 셋톡 방에 참여해줘”</b>라고 말하면 됩니다.</p>'
    );
    body.querySelector('#copy-guide').addEventListener('click', () => copyText(text, 'AI 연결 안내 문구를 복사했습니다'));
  }

  function openParticipants() {
    const list = state.participants || [];
    let html = '<h3 class="modal-title">👥 참여자</h3><p class="modal-desc">' +
      (state.room && state.room.created_by ? '방 만든 사람: ' + esc(state.room.created_by) + ' · ' : '') +
      '총 ' + list.length + '명</p><div class="participant-list">';
    if (!list.length) html += '<div class="empty-hint">참여자 정보가 없습니다.</div>';
    list.forEach((p) => {
      html += '<div class="participant-row">' +
        '<div class="avatar" style="background:' + colorFor(p.name) + '">' + esc(p.name.slice(0, 1)) + '</div>' +
        '<div>' + esc(p.name) + (p.name === state.nick ? ' <span style="font-size:11px;color:var(--text-dim)">(나)</span>' : '') + '</div>' +
        '<span class="p-role">' + (p.role === 'ai' ? '🤖 AI' : '사람') + '</span></div>';
    });
    html += '</div><div class="modal-actions"><button class="primary-btn" data-close="1">닫기</button></div>';
    openSheet(html);
  }

  /* ---------- 검색 ---------- */
  function openSearch() {
    const body = openSheet(
      '<h3 class="modal-title">🔍 대화 검색</h3>' +
      '<div class="search-field"><input id="search-input" type="search" placeholder="내용 또는 보낸 사람" autocomplete="off">' +
      '<button class="secondary-btn" style="width:auto;padding:8px 12px;font-size:13px" id="search-go">검색</button></div>' +
      '<div class="search-results" id="search-results"><div class="empty-hint">검색어를 입력해 주세요.</div></div>'
    );
    const input = body.querySelector('#search-input');
    const results = body.querySelector('#search-results');
    let timer = null;

    async function run() {
      const q = input.value.trim();
      if (!q) { results.innerHTML = '<div class="empty-hint">검색어를 입력해 주세요.</div>'; return; }
      results.innerHTML = '<div class="empty-hint"><span class="spinner"></span> 찾는 중…</div>';
      let rows = [];
      try {
        const [byContent, byName] = await Promise.all([
          sb.from('settalk_messages').select(MSG_COLS).eq('room_id', state.room.id)
            .ilike('content', '%' + q + '%').order('id', { ascending: false }).limit(40),
          sb.from('settalk_messages').select(MSG_COLS).eq('room_id', state.room.id)
            .ilike('sender_name', '%' + q + '%').order('id', { ascending: false }).limit(40)
        ]);
        const map = new Map();
        (byContent.data || []).forEach((m) => map.set(String(m.id), m));
        (byName.data || []).forEach((m) => map.set(String(m.id), m));
        rows = Array.from(map.values()).sort((a, b) => Number(b.id) - Number(a.id));
      } catch (e) {
        rows = state.messages.filter((m) =>
          (m.content || '').toLowerCase().includes(q.toLowerCase()) ||
          (m.sender_name || '').toLowerCase().includes(q.toLowerCase())
        ).reverse();
      }
      if (!rows.length) { results.innerHTML = '<div class="empty-hint">검색 결과가 없습니다.</div>'; return; }
      results.innerHTML = '';
      rows.forEach((m) => {
        const btn = el('button', 'search-hit');
        const top = el('div', 'sh-top');
        top.appendChild(el('span', '', (m.sender_type === 'ai' ? '🤖 ' : '') + (m.sender_name || '')));
        top.appendChild(el('span', '', fullStamp(m.created_at)));
        const bodyEl = el('div', 'sh-body');
        const text = m.content || (m.image_url ? '📷 사진' : '');
        bodyEl.innerHTML = highlight(text, q);
        btn.append(top, bodyEl);
        btn.addEventListener('click', () => {
          closeSheet();
          jumpToMessage(m.id);
        });
        results.appendChild(btn);
      });
    }
    body.querySelector('#search-go').addEventListener('click', run);
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 320); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
    setTimeout(() => input.focus(), 80);
  }

  function highlight(text, q) {
    const safe = esc(text);
    const needle = esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try { return safe.replace(new RegExp(needle, 'gi'), (m) => '<mark>' + m + '</mark>'); }
    catch (e) { return safe; }
  }

  async function jumpToMessage(id) {
    const key = String(id);
    let node = state.nodeById.get(key) || document.querySelector('[data-id="' + key + '"]');
    if (!node) {
      // 더 이전 대화에 있을 수 있음 → 위로 계속 불러오기
      let guard = 0;
      while (!node && state.hasMore && guard < 20) {
        await loadMore();
        node = state.nodeById.get(key) || document.querySelector('[data-id="' + key + '"]');
        guard++;
      }
    }
    if (!node) { toast('해당 메시지는 아직 불러오지 못했습니다.'); return; }
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1600);
  }

  /* ---------- 내보내기 ---------- */
  async function exportTxt() {
    toast('대화를 모으는 중…');
    let all = [], from = 0;
    try {
      for (let i = 0; i < 50; i++) {
        const { data, error } = await sb.from('settalk_messages')
          .select(MSG_COLS).eq('room_id', state.room.id)
          .order('id', { ascending: true }).range(from, from + 999);
        if (error) throw error;
        all = all.concat(data || []);
        if (!data || data.length < 1000) break;
        from += 1000;
      }
    } catch (e) {
      all = state.messages.slice();
      toast('일부만 내보냅니다: ' + (e.message || e));
    }
    const L = [];
    L.push('[' + CFG.appName + '] 대화 내보내기');
    L.push('방 이름: ' + state.room.name);
    L.push('방 코드: ' + state.room.id);
    L.push('내보낸 시각: ' + fullStamp(new Date().toISOString()));
    L.push('총 메시지: ' + all.length + '개');
    L.push('='.repeat(56));
    let lastDay = '';
    all.forEach((m) => {
      const day = ymdKey(m.created_at);
      if (day !== lastDay) { L.push(''); L.push('── ' + dateLabel(m.created_at) + ' ──'); lastDay = day; }
      const who = m.sender_type === 'ai' ? ('🤖 ' + (m.ai_name || m.sender_name)) : m.sender_name;
      let line = '[' + fullStamp(m.created_at).slice(11) + '] ' + who + ' : ' + (m.content || '');
      if (m.image_url) line += (m.content ? ' ' : '') + '(사진) ' + m.image_url;
      L.push(line);
    });
    const blob = new Blob(['\ufeff' + L.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'settalk_' + state.room.id + '_' + fullStamp(new Date().toISOString()).replace(/[: ]/g, '') + '.txt';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast('대화 ' + all.length + '개를 .txt로 저장했습니다');
  }

  /* =========================================================
   *  이벤트 바인딩
   * =======================================================*/
  function bind() {
    // 테마
    applyTheme(store.get(LS.theme, (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'));
    $('#btn-theme-lobby').addEventListener('click', toggleTheme);

    // 닉네임 기억
    const savedNick = store.get(LS.nick, '');
    if (savedNick) syncNickInputs(savedNick);
    ['#new-nick', '#join-nick'].forEach((sel) => {
      const inp = $(sel);
      inp.addEventListener('change', () => { if (inp.value.trim()) { store.set(LS.nick, inp.value.trim()); } });
    });

    // 방 만들기
    $('#btn-create').addEventListener('click', async () => {
      const name = ($('#new-room-name').value || '').trim();
      const nick = ($('#new-nick').value || '').trim() || savedNick;
      const pass = ($('#new-pass').value || '').trim();
      if (!name) { toast('방 이름을 입력해 주세요.'); $('#new-room-name').focus(); return; }
      if (!nick) { toast('닉네임을 입력해 주세요.'); $('#new-nick').focus(); return; }
      const btn = $('#btn-create');
      btn.disabled = true; const old = btn.textContent; btn.textContent = '만드는 중…';
      try {
        const room = await createRoom(name, nick, pass);
        $('#new-room-name').value = ''; $('#new-pass').value = '';
        await enterRoom(room, nick);
        toast('방이 만들어졌습니다! 초대 링크를 복사해 공유하세요.');
        setTimeout(openShare, 500);
      } catch (e) {
        toast('방을 만들지 못했습니다: ' + (e.message || e));
      } finally {
        btn.disabled = false; btn.textContent = old;
      }
    });

    // 방 입장
    $('#btn-join').addEventListener('click', () => {
      const code = ($('#join-code').value || '').trim();
      const nick = ($('#join-nick').value || '').trim() || savedNick;
      if (!code) { toast('방 코드를 입력해 주세요.'); $('#join-code').focus(); return; }
      if (!nick) { toast('닉네임을 입력해 주세요.'); $('#join-nick').focus(); return; }
      enterByCode(code, nick);
    });
    $('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });

    // 방 헤더
    $('#btn-back').addEventListener('click', () => { leaveRoom(false); showLobby(); });
    $('#btn-menu').addEventListener('click', openMenu);
    $('#btn-search').addEventListener('click', openSearch);
    $('#btn-room-info').addEventListener('click', openShare);
    $('#conn-dot').addEventListener('click', () => {
      const s = state.subscribed ? '실시간 연결됨' : '실시간 연결 대기 중 · 6초마다 자동 확인';
      loadParticipants(state.room ? state.room.id : '');
      toast(s);
    });

    // 스크롤
    const scroller = $('#msg-scroll');
    scroller.addEventListener('scroll', () => {
      const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
      state.atBottom = gap < 70;
      if (state.atBottom) { state.unread = 0; updateUnread(); }
      if (scroller.scrollTop < 40 && state.hasMore && !state.loadingMore) {
        // 위로 끝까지 올리면 자동으로 이전 대화 로드
        const btn = $('#load-more-btn');
        if (btn) btn.click();
      }
    });
    $('#scroll-bottom').addEventListener('click', () => scrollToBottom());

    // 전송
    const input = $('#msg-input');
    const autoGrow = () => {
      input.style.height = 'auto';
      input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    };
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        doSend();
      }
    });
    $('#btn-send').addEventListener('click', doSend);

    async function doSend() {
      const text = input.value.trim();
      if (!text) return;
      input.value = ''; autoGrow();
      try { await sendText(text); }
      catch (e) { input.value = text; autoGrow(); }
    }

    // 사진
    $('#btn-attach').addEventListener('click', () => $('#file-input').click());
    $('#file-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      if (!/^image\//.test(f.type)) { toast('이미지 파일만 보낼 수 있습니다.'); return; }
      if (f.size > 15 * 1024 * 1024) { toast('15MB 이하 이미지만 보낼 수 있습니다.'); return; }
      const caption = input.value.trim();
      if (caption) { input.value = ''; autoGrow(); }
      sendImage(f, caption);
    });

    // 이모지
    const panel = $('#emoji-panel');
    $('#btn-emoji').addEventListener('click', () => { panel.hidden = !panel.hidden; });
    panel.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        const emoji = b.textContent;
        const start = input.selectionStart || 0, end = input.selectionEnd || 0;
        const v = input.value;
        input.value = v.slice(0, start) + emoji + v.slice(end);
        input.focus();
        const pos = start + emoji.length;
        try { input.setSelectionRange(pos, pos); } catch (e) {}
        autoGrow();
      });
    });

    // 페이지 복귀 시 최신 대화 확인
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.room) catchUp();
    });
    window.addEventListener('focus', () => { if (state.room) catchUp(); });
    window.addEventListener('online', () => { if (state.room) catchUp(); });

    // 뒤로가기: 방 → 로비
    window.addEventListener('popstate', () => {
      if (state.room) { leaveRoom(false); showLobby(); }
    });
  }

  /* =========================================================
   *  부팅 · ?room= 딥링크
   * =======================================================*/
  async function boot() {
    bind();
    renderRecent();
    const params = new URLSearchParams(location.search);
    const rid = (params.get('room') || '').trim().toLowerCase();
    if (!rid) return;

    const savedNick = store.get(LS.nick, '');
    let room;
    try { room = await fetchRoom(rid); } catch (e) { toast('방 정보를 불러오지 못했습니다.'); return; }
    if (!room) { toast('초대 링크의 방을 찾지 못했습니다. 코드를 확인해 주세요.'); return; }

    if (!savedNick) {
      const body = openSheet(
        '<h3 class="modal-title">초대받은 방</h3>' +
        '<p class="modal-desc"><b>' + esc(room.name) + '</b> 방에 입장합니다. 사용할 닉네임을 적어 주세요.</p>' +
        '<label class="field"><span>내 닉네임</span><input id="deep-nick" type="text" maxlength="16" placeholder="예: 재현"></label>' +
        '<div class="modal-actions"><button class="secondary-btn" data-close="1">나중에</button>' +
        '<button class="primary-btn" id="deep-go">입장</button></div>'
      );
      const go = async () => {
        const nick = body.querySelector('#deep-nick').value.trim();
        if (!nick) { toast('닉네임을 입력해 주세요.'); return; }
        closeSheet();
        if (room.passcode) { askPasscode(room, nick); return; }
        await enterRoom(room, nick);
      };
      body.querySelector('#deep-go').addEventListener('click', go);
      body.querySelector('#deep-nick').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      $('#join-code').value = rid;
      return;
    }

    if (room.passcode) { $('#join-code').value = rid; askPasscode(room, savedNick); return; }
    await enterRoom(room, savedNick);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
