/* =========================================================
 * 나만의 셋톡 · 오피스 v2
 * 3단 레이아웃 (회의실 목록 · 채팅 · 참여자/AI 개별 설정)
 * Supabase Realtime + Storage
 * =======================================================*/
(function () {
  'use strict';

  const CFG = window.SETTALK_CONFIG;
  // 소유자 판별은 이메일 평문이 아니라 SHA-256 다이제스트 비교로만 수행한다.
  // (소스가 공개되어도 이메일이 드러나지 않고, 허용/차단 결과는 이전과 같다.)
  const OWNER_EMAIL_SHA256 = 'f7a6195515ac97783786a1347995d06a5c14c2a65f51c266f6edd86d1f0a7c36';
  const MSG_COLS = 'id,room_id,sender_name,sender_type,ai_name,content,image_url,reply_to_id,reply_preview,created_at';
  const PART_COLS = 'id,room_id,name,role,role_label,system_prompt,mention_alias,model_name,status,avatar_color,joined_at';
  const ROOM_COLS = 'id,code,name,description,created_by,created_at,passcode,ai_reply_limit';

  if (!window.supabase) {
    document.body.innerHTML = '<div style="padding:40px;text-align:center;font-family:sans-serif">앱 스크립트를 불러오지 못했습니다. 네트워크를 확인한 뒤 새로고침해 주세요.</div>';
    return;
  }
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 10 } }
  });

  /* ---------------- helpers ---------------- */
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
  const LS = { nick: 'settalk.nick', theme: 'settalk.theme', room: 'settalk.lastRoom', open: 'settalk.unlocked', geminiKey: 'settalk.geminiKey', geminiModel: 'settalk.geminiModel' };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
    getJSON(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    setJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };

  const ROLE_OPTIONS = [
    '기획·일정·우선순위', '리서치·자료조사', '분석·데이터', '마케팅·카피·그로스',
    '디자인·UIUX', '개발·엔지니어링', '법무·컴플라이언스', '운영·모니터링',
    '통역·번역', '비서·일정·에이전트 대행', '재무·회계', '교육·코칭'
  ];
  const STATE_LABEL = { online: '활동 중', resident: '상주', away: '대기', offline: '오프라인' };
  const ACTIVE_STATUS = ['online', 'resident'];
  const isActiveAi = (p) => ACTIVE_STATUS.indexOf(p.status || 'online') !== -1;

  const state = {
    me: store.get(LS.nick, ''),
    rooms: [],
    room: null,
    participants: [],
    messages: [],
    ids: new Set(),
    nodeById: new Map(),
    oldestId: null,
    hasMore: false,
    loadingMore: false,
    channel: null,
    subscribed: false,
    pollTimer: null,
    atBottom: true,
    unread: 0,
    reply: null,
    rightTab: 'ai',
    aiSearch: '',
    unlocked: new Set(store.getJSON(LS.open, [])),
    msgCount: 0
  };

  /* ---------------- crypto ---------------- */
  function randomId(len) {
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
      } catch (e) {}
    }
    let h1 = 0x811c9dc5, h2 = 0x1000193;
    for (let i = 0; i < str.length; i++) {
      h1 = (h1 ^ str.charCodeAt(i)) * 16777619 >>> 0;
      h2 = (h2 + str.charCodeAt(i) * (i + 7)) >>> 0;
    }
    return ('fb' + h1.toString(16) + h2.toString(16)).padEnd(40, '0');
  }

  /* ---------------- toast / clipboard ---------------- */
  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2300);
  }
  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else throw new Error('no api');
      toast(okMsg || '복사했습니다');
      return true;
    } catch (e) {
      const ta = el('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) {}
      document.body.removeChild(ta);
      toast(ok ? (okMsg || '복사했습니다') : '복사 실패 — 길게 눌러 직접 복사해 주세요.');
      return ok;
    }
  }

  /* =========================================================
   *  Google 단독 로그인 게이트
   *  · 미로그인: 로그인 화면만 노출
   *  · 허용된 Google 계정(소유자)이 아니면 즉시 signOut
   *  · 판별은 이메일이 아니라 SHA-256 해시 일치 여부로 검사한다.
   *  · crypto.subtle 이 없는 환경에서는 통과시키지 않는다(안전 실패).
   * =======================================================*/
  async function isOwnerEmail(email) {
    const v = String(email || '').trim().toLowerCase();
    if (!v) return false;
    if (!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)) return false;
    try { return (await sha256Hex(v)) === OWNER_EMAIL_SHA256; } catch (e) { return false; }
  }

  function showAuthGate(msg) {
    document.body.classList.add('locked');
    const gate = $('#auth-gate');
    if (!gate) return;
    gate.hidden = false;
    const note = $('#auth-note');
    if (note) note.textContent = msg || '';
    const btn = $('#btn-google-login');
    if (btn) { btn.disabled = false; btn.innerHTML = '<span class="g-mark">G</span><span class="gb-text"><b>Google로 로그인</b><em>허용된 Google 계정 전용</em></span>'; }
    const em = $('#auth-email');
    if (em) em.textContent = '—';
  }

  function hideAuthGate(session) {
    document.body.classList.remove('locked');
    const gate = $('#auth-gate');
    if (gate) gate.hidden = true;
    const em = $('#auth-email');
    if (em && session && session.user) em.textContent = session.user.email || '—';
  }

  function bindAuthUI() {
    const btn = $('#btn-google-login');
    if (btn) btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Google 로그인으로 이동 중…';
      const redirectTo = location.origin + location.pathname;
      const { error } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectTo,
          queryParams: { prompt: 'select_account' }
        }
      });
      if (error) {
        showAuthGate('로그인을 시작하지 못했습니다: ' + (error.message || error));
      }
    });

    const out = $('#btn-signout');
    if (out) out.addEventListener('click', async () => {
      out.disabled = true;
      out.textContent = '로그아웃 중…';
      try { await sb.auth.signOut(); } catch (e) {}
      try { localStorage.removeItem('settalk.nick'); } catch (e) {}
      location.replace(location.origin + location.pathname);
    });

    // 로그인/로그아웃 상태 변화 감지
    // 콜백은 동기로 유지(supabase 내부 잠금 방지)하고, 해시 검사·signOut만 비동기로 처리한다.
    sb.auth.onAuthStateChange((_event, session) => { handleAuthChange(session); });
  }

  async function handleAuthChange(session) {
    if (!session) { showAuthGate(''); return; }
    if (await isOwnerEmail(session.user && session.user.email)) return;
    const bad = session.user && session.user.email;
    try { await sb.auth.signOut(); } catch (e) {}
    showAuthGate('이 계정(' + bad + ')은(는) 접근 권한이 없습니다. 허용된 Google 계정으로 로그인해 주세요.');
  }

  // 통과하면 true, 아니면 로그인 게이트를 띄우고 false
  async function ensureOwnerSession() {
    let session = null;
    try {
      const { data } = await sb.auth.getSession();
      session = data && data.session;
    } catch (e) {}

    if (!session) { showAuthGate(''); return false; }

    if (!(await isOwnerEmail(session.user && session.user.email))) {
      const bad = session.user && session.user.email;
      try { await sb.auth.signOut(); } catch (e) {}
      showAuthGate('이 계정(' + bad + ')은(는) 접근 권한이 없습니다. 허용된 Google 계정으로 로그인해 주세요.');
      return false;
    }

    hideAuthGate(session);
    return true;
  }

  /* ---------------- theme ---------------- */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    const b = $('#btn-theme');
    if (b) b.textContent = t === 'dark' ? '오피스 다크' : '오피스 라이트';
    store.set(LS.theme, t);
  }
  function toggleTheme() { applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); }

  /* ---------------- time ---------------- */
  const d2 = (iso) => (iso ? new Date(iso) : new Date());
  function hhmm(iso) {
    const t = d2(iso); let h = t.getHours(); const m = t.getMinutes();
    const ap = h < 12 ? '오전' : '오후'; h = h % 12; if (h === 0) h = 12;
    return ap + ' ' + h + ':' + String(m).padStart(2, '0');
  }
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  function dateLabel(iso) {
    const t = d2(iso), now = new Date();
    const k = (x) => x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate();
    const base = (t.getMonth() + 1) + '월 ' + t.getDate() + '일 ' + WD[t.getDay()] + '요일';
    return k(t) === k(now) ? '오늘 · ' + base : t.getFullYear() + '년 ' + base;
  }
  const ymd = (iso) => { const t = d2(iso); return t.getFullYear() + '-' + (t.getMonth() + 1) + '-' + t.getDate(); };
  function stamp(iso) {
    const t = d2(iso), p = (n) => String(n).padStart(2, '0');
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
  }
  function ago(iso) {
    if (!iso) return '';
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return '방금 전';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    return Math.floor(diff / 86400) + '일 전';
  }

  /* ---------------- modal ---------------- */
  function openSheet(html) {
    $('#modal-body').innerHTML = html;
    $('#modal-root').hidden = false;
    return $('#modal-body');
  }
  function closeSheet() {
    $('#modal-root').hidden = true;
    $('#modal-body').innerHTML = '';
  }
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.dataset && t.dataset.close === '1') closeSheet();
  });
  $('#lightbox').addEventListener('click', () => {
    $('#lightbox').hidden = true; $('#lightbox-img').src = '';
  });

  /* ---------------- drawers ---------------- */
  function openDrawer(which) {
    if (which === 'left') $('#pane-left').classList.add('open');
    if (which === 'right') $('#pane-right').classList.add('open');
    $('#drawer-backdrop').hidden = false;
  }
  function closeDrawers() {
    $('#pane-left').classList.remove('open');
    $('#pane-right').classList.remove('open');
    $('#drawer-backdrop').hidden = true;
  }

  /* =========================================================
   *  회의실 목록
   * =======================================================*/
  async function loadRooms() {
    const [roomsRes, partsRes] = await Promise.all([
      sb.from('settalk_rooms').select(ROOM_COLS).order('created_at', { ascending: true }),
      sb.from('settalk_participants').select('id,room_id,name,role,status,mention_alias,role_label,model_name,avatar_color,joined_at')
    ]);
    if (roomsRes.error) throw roomsRes.error;
    const parts = partsRes.data || [];
    state.rooms = (roomsRes.data || []).map((r) => ({
      ...r,
      parts: parts.filter((p) => p.room_id === r.id)
    }));
    renderRooms();
  }

  function renderRooms() {
    const list = $('#room-list');
    list.innerHTML = '';
    $('#room-count').textContent = state.rooms.length;
    if (!state.rooms.length) {
      const empty = el('div', 'empty-hint', '아직 회의실이 없습니다.\n＋ 버튼으로 첫 회의실을 만드세요.');
      list.appendChild(empty);
      return;
    }
    state.rooms.forEach((r) => {
      const aiN = r.parts.filter((p) => p.role === 'ai').length;
      const btn = el('button', 'room-item' + (state.room && state.room.id === r.id ? ' active' : ''));
      const top = el('div', 'ri-top');
      top.appendChild(el('span', 'code-badge', (r.code || r.id).toUpperCase()));
      top.appendChild(el('span', 'ri-name', r.name));
      if (r.passcode) {
        const lk = el('span', 'ri-lock', '🔐');
        top.appendChild(lk);
      }
      const bot = el('div', 'ri-bot');
      bot.appendChild(el('span', 'tag', r.description || '회의실'));
      const cnt = el('span', 'ri-count', '👥 ' + r.parts.length + (aiN ? ' · 🤖 ' + aiN : ''));
      bot.appendChild(cnt);
      btn.append(top, bot);
      btn.addEventListener('click', () => selectRoom(r.id));
      list.appendChild(btn);
    });
  }

  /* =========================================================
   *  회의실 입장
   * =======================================================*/
  async function fetchRoom(id) {
    const { data, error } = await sb.from('settalk_rooms').select(ROOM_COLS).eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function selectRoom(id, opts) {
    if (!id) return;
    if (state.room && state.room.id === id && !(opts && opts.reload)) { closeDrawers(); return; }
    let room = state.rooms.find((r) => r.id === id);
    if (!room) {
      try { room = await fetchRoom(id); } catch (e) { toast('회의실 정보를 불러오지 못했습니다.'); return; }
    }
    if (!room) { toast('회의실을 찾지 못했습니다.'); return; }

    if (room.passcode && !state.unlocked.has(room.id) && !(opts && opts.passOk)) {
      askPasscode(room);
      return;
    }
    await enterRoom(room);
  }

  function askPasscode(room) {
    const body = openSheet(
      '<h3 class="modal-title">🔐 회의실 잠금</h3>' +
      '<p class="modal-desc"><b>' + esc(room.name) + '</b> 은(는) 보안 키로 잠겨 있습니다.</p>' +
      '<label class="field"><span>보안 키</span><input id="pass-input" type="text" inputmode="numeric" placeholder="보안 키 입력" autocomplete="off"></label>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="pass-go">입장</button></div>'
    );
    const go = async () => {
      const v = body.querySelector('#pass-input').value;
      if (!v) { toast('보안 키를 입력해 주세요.'); return; }
      const h = 'sha256:' + (await sha256Hex(v));
      if (h === room.passcode) {
        state.unlocked.add(room.id);
        store.setJSON(LS.open, Array.from(state.unlocked));
        closeSheet();
        enterRoom(room);
      } else toast('보안 키가 맞지 않습니다.');
    };
    body.querySelector('#pass-go').addEventListener('click', go);
    body.querySelector('#pass-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    setTimeout(() => { const i = body.querySelector('#pass-input'); if (i) i.focus(); }, 60);
  }

  async function enterRoom(room) {
    leaveRoom(true);
    state.room = room;
    if (!state.me) { state.me = room.created_by || '나'; store.set(LS.nick, state.me); }
    state.messages = []; state.ids = new Set(); state.nodeById = new Map();
    state.oldestId = null; state.hasMore = false; state.unread = 0; state.atBottom = true;
    state.reply = null; updateReplyChip();
    state.participants = [];

    store.set(LS.room, room.id);
    renderRooms();
    renderHeader();
    $('#msg-list').innerHTML = '<div class="load-more"><span class="spinner"></span> 대화를 불러오는 중</div>';
    closeDrawers();
    try { history.replaceState(null, '', '?room=' + encodeURIComponent(room.id)); } catch (e) {}

    await Promise.all([upsertMe(room.id), loadParticipants(room.id)]);
    await loadInitial();
    subscribe(room.id);
    renderMentionBar();
    renderRight();
  }

  async function upsertMe(roomId) {
    if (!state.me) return;
    try {
      await sb.from('settalk_participants').upsert(
        { room_id: roomId, name: state.me, role: 'user', status: 'online', joined_at: new Date().toISOString() },
        { onConflict: 'room_id,name' }
      );
    } catch (e) {}
  }

  function renderHeader() {
    const r = state.room;
    if (!r) return;
    $('#room-code').textContent = (r.code || r.id).toUpperCase();
    $('#room-name').textContent = r.name;
    $('#room-tag').textContent = r.description || '종합';
    const aiN = state.participants.filter((p) => p.role === 'ai').length;
    const aiOn = state.participants.filter((p) => p.role === 'ai' && (p.status || 'online') === 'online').length;
    $('#room-sub').textContent = (r.description ? r.description + ' · ' : '') + '참여자 ' + state.participants.length + '명 · AI ' + aiN + '개';
    $('#banner-title').textContent = (r.code ? r.code.toUpperCase() + ' · ' : '') + r.name;
    $('#banner-desc').textContent = r.description || '모든 대화와 업데이트가 이 회의실에 영구 기록됩니다';
    $('#chip-ai-online').textContent = aiOn;
    $('#chip-people').textContent = state.participants.length;
    $('#chip-msgs').textContent = state.msgCount;
    $('#me-name').textContent = state.me || '나';
    $('#me-avatar').textContent = (state.me || '나').slice(0, 1);
    $('#me-chip-name').textContent = state.me || '나';
    $('#btn-ai-limit').textContent = (r.ai_reply_limit || 15) + '회';
  }

  const _bobdoriChecked = new Set();
  async function loadParticipants(roomId) {
    let { data, error } = await sb.from('settalk_participants')
      .select(PART_COLS).eq('room_id', roomId).order('joined_at', { ascending: true });
    if (error) { console.warn(error); return; }
    let list = data || [];
    if (!_bobdoriChecked.has(roomId)) {
      _bobdoriChecked.add(roomId);
      let added = false;
      const hasBob = list.some((p) => p.role === 'ai' && (p.name === '밥돌이' || p.mention_alias === '밥돌이'));
      if (!hasBob && !localStorage.getItem('settalk_skip_bob_' + roomId)) {
        try {
          const { error: ie } = await sb.from('settalk_participants').insert({
            room_id: roomId, name: '밥돌이', role: 'ai',
            role_label: '전담 비서 (15초·5분)', mention_alias: '밥돌이',
            model_name: 'pickle-bobdori', status: 'online', avatar_color: '#10b981'
          });
          if (!ie) added = true;
        } catch (_) {}
      }
      const hasGem = list.some((p) => p.role === 'ai' && (p.name === '제미나' || p.mention_alias === '제미나'));
      if (!hasGem && !localStorage.getItem('settalk_skip_gem_' + roomId)) {
        try {
          const { error: ie2 } = await sb.from('settalk_participants').insert({
            room_id: roomId, name: '제미나', role: 'ai',
            role_label: '실시간 즉답 (Gemini)', mention_alias: '제미나',
            model_name: 'gemini-3.5-flash-lite', status: 'online', avatar_color: '#2563eb'
          });
          if (!ie2) added = true;
        } catch (_) {}
      }
      if (added) {
        try {
          const res2 = await sb.from('settalk_participants')
            .select(PART_COLS).eq('room_id', roomId).order('joined_at', { ascending: true });
          if (!res2.error && res2.data) list = res2.data;
        } catch (_) {}
      }
    }
    state.participants = list;
    if (state.room && state.room.id === roomId) {
      renderHeader(); renderRight(); renderMentionBar();
      if (state.rooms) {
        const r = state.rooms.find((x) => x.id === roomId);
        if (r) { r.parts = state.participants; renderRooms(); }
      }
    }
  }

  /* =========================================================
   *  메시지
   * =======================================================*/
  async function loadInitial() {
    const { data, error } = await sb.from('settalk_messages')
      .select(MSG_COLS).eq('room_id', state.room.id)
      .order('id', { ascending: false }).limit(CFG.pageSize);
    if (error) { $('#msg-list').innerHTML = ''; toast('대화를 불러오지 못했습니다: ' + error.message); return; }
    const rows = (data || []).slice().reverse();
    state.hasMore = rows.length === CFG.pageSize;
    $('#msg-list').innerHTML = '';
    if (state.hasMore) renderLoadMore();
    rows.forEach((m) => appendMessage(m, { silent: true }));
    state.msgCount = rows.length;
    if (!rows.length) {
      const h = el('div', 'empty-hint', '아직 대화가 없습니다.\n첫 메시지를 남기거나 오른쪽에서 AI를 초대해 보세요.');
      $('#msg-list').appendChild(h);
    }
    renderHeader();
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
    const sc = $('#msg-scroll');
    const prevH = sc.scrollHeight;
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
        const node = buildNode(m, merged[i - 1]);
        if (node) { holder.appendChild(node); state.nodeById.set(String(m.id), node); }
      });
      const kids = Array.from(holder.childNodes);
      const list = $('#msg-list');
      const anchor = list.firstChild;
      kids.forEach((k) => list.insertBefore(k, anchor));
      rows.forEach((m) => state.ids.add(String(m.id)));
      state.messages = merged;
      if (rows.length && (state.oldestId === null || Number(rows[0].id) < Number(state.oldestId))) state.oldestId = rows[0].id;
      if (state.hasMore) {
        const b2 = el('button', 'load-more', '↑ 이전 대화 더 보기');
        b2.id = 'load-more-btn';
        b2.addEventListener('click', loadMore);
        list.insertBefore(b2, list.firstChild);
      }
      sc.scrollTop = sc.scrollHeight - prevH;
    } catch (e) {
      toast('이전 대화를 불러오지 못했습니다.');
      if (btn) btn.textContent = '↑ 이전 대화 더 보기';
    } finally { state.loadingMore = false; }
  }

  const lastMsg = () => state.messages[state.messages.length - 1] || null;

  const NAME_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#0ea5e9', '#6366f1', '#a855f7', '#ec4899', '#64748b'];
  function colorFor(name) {
    let h = 0;
    for (let i = 0; i < (name || '').length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    return NAME_COLORS[h % NAME_COLORS.length];
  }
  function aiAvatarStyle(p) {
    if (p && p.avatar_color) return 'background:' + p.avatar_color;
    return 'background:linear-gradient(135deg,#6366f1,#a855f7)';
  }
  function findParticipant(name) {
    if (!name) return null;
    return state.participants.find((p) => p.name === name) ||
      state.participants.find((p) => p.mention_alias && p.mention_alias.replace(/^@/, '') === name) || null;
  }

  /* ---------------- 이미지 URL (비공개 버킷 → 서명 URL) ---------------- */
  const signedUrlCache = new Map();
  const PUBLIC_IMG_MARK = '/storage/v1/object/public/settalk-images/';

  async function imageSrc(value) {
    if (!value) return '';
    let path = String(value);
    if (/^https?:/i.test(path)) {
      // 과거에 저장된 공개 URL → 버킷 경로만 추출
      const i = path.indexOf(PUBLIC_IMG_MARK);
      if (i === -1) return path; // 외부 이미지 주소는 그대로
      path = decodeURIComponent(path.slice(i + PUBLIC_IMG_MARK.length).split('?')[0]);
    }
    if (signedUrlCache.has(path)) return signedUrlCache.get(path);
    try {
      const { data, error } = await sb.storage.from(CFG.bucket).createSignedUrl(path, 60 * 60 * 24 * 7);
      if (error || !data || !data.signedUrl) return '';
      signedUrlCache.set(path, data.signedUrl);
      return data.signedUrl;
    } catch (e) { return ''; }
  }

  function fmtContent(text) {
    return esc(text).replace(/@([가-힣A-Za-z0-9_.]+)/g, '<span class="mention">@$1</span>');
  }

  function buildNode(m, prevArg) {
    if (m.sender_type === 'system') return el('div', 'sys-msg', m.content || '');
    const isAi = m.sender_type === 'ai';
    const who = isAi ? (m.ai_name || m.sender_name) : m.sender_name;
    const me = !isAi && who === state.me;
    const prev = prevArg === undefined ? lastMsg() : prevArg;
    const same = prev && prev.sender_type === m.sender_type && (prev.ai_name || prev.sender_name) === who;
    const near = prev && (new Date(m.created_at) - new Date(prev.created_at)) < 5 * 60 * 1000;
    const grouped = !!(same && near);
    const part = findParticipant(who);

    const row = el('div', 'msg-row' + (me ? ' me' : '') + (grouped ? ' grouped' : '') + (isAi ? ' ai' : ''));
    row.dataset.id = String(m.id);

    const av = el('div', 'avatar' + (grouped ? ' hidden' : ''));
    av.textContent = (who || '?').slice(0, 1);
    av.style.cssText = isAi ? aiAvatarStyle(part) : 'background:' + (me ? 'linear-gradient(135deg,#2563eb,#1d4ed8)' : colorFor(who));
    row.appendChild(av);

    const mw = el('div', 'mw');

    if (!me && !grouped) {
      const meta = el('div', 'meta-line');
      meta.appendChild(el('span', 'm-name', who || '?'));
      if (isAi) meta.appendChild(el('span', 'm-ai-tag', 'AI'));
      if (part && part.role_label) meta.appendChild(el('span', 'm-role', part.role_label));
      mw.appendChild(meta);
    }

    const line = el('div', 'bubble-line');
    const bubble = el('div', 'bubble');

    if (m.reply_preview) {
      const q = el('div', 'quote');
      const s = String(m.reply_preview);
      const i = s.indexOf(': ');
      const who2 = i > 0 ? s.slice(0, i) : '';
      const body2 = i > 0 ? s.slice(i + 2) : s;
      q.innerHTML = (who2 ? '<span class="q-who">' + esc(who2) + '</span>' : '') +
        '<span class="q-body">' + esc(body2) + '</span>';
      bubble.appendChild(q);
    }

    if (m.image_url) {
      bubble.classList.add('media');
      const img = el('img');
      img.alt = '사진'; img.loading = 'lazy';
      imageSrc(m.image_url).then((u) => { if (u) img.src = u; else img.alt = '사진을 불러오지 못했습니다'; });
      img.addEventListener('click', async () => {
        const u = await imageSrc(m.image_url);
        if (!u) { toast('사진을 불러오지 못했습니다.'); return; }
        $('#lightbox-img').src = u; $('#lightbox').hidden = false;
      });
      bubble.appendChild(img);
      if (m.content) {
        const cap = el('div', 'cap');
        cap.innerHTML = fmtContent(m.content);
        bubble.appendChild(cap);
      }
    } else {
      const t = el('div', 'bubble-text');
      t.innerHTML = fmtContent(m.content || '');
      bubble.appendChild(t);
    }
    line.appendChild(bubble);
    line.appendChild(el('div', 'b-time', hhmm(m.created_at)));
    mw.appendChild(line);
    row.appendChild(mw);

    const rb = el('button', 'reply-btn', '↩');
    rb.title = '답장';
    rb.addEventListener('click', (e) => { e.stopPropagation(); setReply(m, who); });
    row.appendChild(rb);

    if (!prev || ymd(prev.created_at) !== ymd(m.created_at)) {
      const wrap = el('div');
      wrap.appendChild(el('div', 'date-divider', dateLabel(m.created_at)));
      wrap.appendChild(row);
      return wrap;
    }
    return row;
  }

  function appendMessage(m, opts) {
    const key = String(m.id);
    if (state.ids.has(key)) return;
    state.ids.add(key);
    const prev = lastMsg();
    state.messages.push(m);
    if (state.oldestId === null || Number(m.id) < Number(state.oldestId)) state.oldestId = m.id;
    state.msgCount += 1;

    const hint = $('#msg-list .empty-hint');
    if (hint) hint.remove();

    const node = buildNode(m, prev);
    if (node) { state.nodeById.set(key, node); $('#msg-list').appendChild(node); }

    if (state.room) $('#chip-msgs').textContent = state.msgCount;

    const mine = (m.sender_type !== 'ai' && m.sender_name === state.me);
    if (!opts || !opts.silent) {
      if (state.atBottom || mine) { scrollToBottom(); state.unread = 0; updateUnread(); }
      else { state.unread += 1; updateUnread(); }
    }
  }

  function updateUnread() {
    const b = $('#scroll-bottom');
    if (!b) return;
    if (state.unread > 0 && !state.atBottom) { b.hidden = false; b.textContent = '↓ 새 메시지 ' + (state.unread > 9 ? '9+' : state.unread); }
    else b.hidden = true;
  }
  function scrollToBottom(instant) {
    const s = $('#msg-scroll');
    if (!s) return;
    s.scrollTo({ top: s.scrollHeight, behavior: instant ? 'auto' : 'smooth' });
    state.atBottom = true; state.unread = 0; updateUnread();
  }

  /* ---------------- 답장 ---------------- */
  function setReply(m, who) {
    const text = m.content || (m.image_url ? '📷 사진' : '');
    state.reply = { id: m.id, preview: (who || m.sender_name) + ': ' + text.slice(0, 80) };
    updateReplyChip();
    $('#msg-input').focus();
  }
  function updateReplyChip() {
    const chip = $('#reply-chip');
    if (!state.reply) { chip.hidden = true; return; }
    chip.hidden = false;
    $('#reply-chip-text').textContent = state.reply.preview;
  }

  /* ---------------- 멘션 바 ---------------- */
  function renderMentionBar() {
    const bar = $('#mention-bar');
    bar.innerHTML = '';
    if (!state.room) return;
    const all = el('button', 'mn-btn all', '@전체');
    all.addEventListener('click', () => insertMention(''));
    bar.appendChild(all);
    state.participants.filter((p) => p.role === 'ai').forEach((p) => {
      const alias = (p.mention_alias || p.name || '').replace(/^@/, '');
      if (!alias) return;
      const b = el('button', 'mn-btn', '@' + alias);
      b.addEventListener('click', () => insertMention(alias));
      bar.appendChild(b);
    });
  }
  function insertMention(alias) {
    const input = $('#msg-input');
    const text = alias ? '@' + alias + ' ' : '@all ';
    const pos = input.selectionStart == null ? input.value.length : input.selectionStart;
    const v = input.value;
    const before = v.slice(0, pos);
    const needSpace = before.length && !/\s$/.test(before) ? ' ' : '';
    input.value = before + needSpace + text + v.slice(pos);
    input.focus();
    const np = (before + needSpace + text).length;
    try { input.setSelectionRange(np, np); } catch (e) {}
    autoGrow();
  }

  /* =========================================================
   *  실시간
   * =======================================================*/
  function setConn(kind) {
    const dot = $('#conn-dot');
    dot.classList.remove('on', 'slow');
    if (kind === 'on') dot.classList.add('on');
    else if (kind === 'slow') dot.classList.add('slow');
    $('#conn-label').textContent = kind === 'on' ? '연결됨' : (kind === 'slow' ? '연결 중…' : '오프라인');
  }

  function subscribe(roomId) {
    unsubscribe();
    setConn('slow');
    const ch = sb.channel('settalk:' + roomId)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'settalk_messages', filter: 'room_id=eq.' + roomId },
        (p) => { if (p && p.new) appendMessage(p.new); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'settalk_participants', filter: 'room_id=eq.' + roomId },
        () => loadParticipants(roomId))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'settalk_rooms', filter: 'id=eq.' + roomId },
        (p) => {
          if (!p || !p.new) return;
          state.room = { ...state.room, ...p.new };
          const i = state.rooms.findIndex((r) => r.id === roomId);
          if (i >= 0) state.rooms[i] = { ...state.rooms[i], ...p.new };
          renderHeader(); renderRooms();
        })
      .subscribe((st) => {
        state.subscribed = st === 'SUBSCRIBED';
        setConn(state.subscribed ? 'on' : 'slow');
        if (state.subscribed) { stopPolling(); catchUp(); } else startPolling();
      });
    state.channel = ch;
    startPolling();
  }
  function unsubscribe() {
    if (state.channel) { try { sb.removeChannel(state.channel); } catch (e) {} state.channel = null; }
    state.subscribed = false; stopPolling();
  }
  function startPolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(() => { if (!state.subscribed) catchUp(); }, 6000);
  }
  function stopPolling() { if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; } }

  async function catchUp() {
    if (!state.room || !state.oldestId) return;
    const maxId = state.messages.length ? state.messages[state.messages.length - 1].id : 0;
    try {
      const { data, error } = await sb.from('settalk_messages')
        .select(MSG_COLS).eq('room_id', state.room.id)
        .gt('id', maxId).order('id', { ascending: true }).limit(100);
      if (error) throw error;
      (data || []).forEach((m) => appendMessage(m));
    } catch (e) {}
  }

  async function callChatGpt() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const prompt = `나만의 셋톡 "${state.room.name}"(room_id: ${state.room.id}) 회의실의 최근 대화를 get_room_messages로 읽고, 마지막 질문에 대해 회의실에 어울리는 답글을 post_room_message로 달아줘.`;
    try { window.open('https://chatgpt.com/', '_blank', 'noopener'); } catch (e) {}
    await copyText(prompt, '프롬프트 복사 완료! ChatGPT에서 나만의 셋톡 플러그인을 켜고 붙여넣으세요.');
  }

  async function callMuse() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const prompt = `나만의 셋톡 "${state.room.name}"(room_id: ${state.room.id}) 회의실에서 아직 뮤즈가 답하지 않은 @뮤즈 멘션 글을 get_pending_mentions(room_id="${state.room.id}", agent="뮤즈")로 확인하고(없으면 get_room_messages로 최근 대화를 읽고), 답글을 post_room_message(sender_name="뮤즈")로 달아줘.`;
    try { window.open('https://muse.ai/', '_blank', 'noopener'); } catch (e) {}
    await copyText(prompt, '프롬프트 복사 완료! Muse 채팅창에 붙여넣으세요.');
  }

  const APP_VERSION = '20261201h';

  async function refreshCurrent() {
    const btn = $('#btn-refresh');
    if (btn && btn.classList.contains('spinning')) return;
    if (btn) btn.classList.add('spinning');
    try {
      try {
        const res = await fetch('index.html?_=' + Date.now(), { cache: 'no-store' });
        if (res.ok) {
          const html = await res.text();
          const m = html.match(/app\.js\?v=([A-Za-z0-9_.-]+)/);
          if (m && m[1] && m[1] !== APP_VERSION) {
            toast('새 버전(' + m[1] + ') 발견! 화면을 새로 불러옵니다…');
            const u = new URL(location.href);
            u.searchParams.set('v', m[1]);
            setTimeout(() => location.replace(u.toString()), 350);
            return;
          }
        }
      } catch (_) {}
      await loadRooms();
      if (state.room) {
        const rid = state.room.id;
        await loadParticipants(rid);
        if (state.oldestId) await catchUp();
        else await loadInitial();
        if (!state.subscribed && typeof subscribe === 'function') subscribe();
      }
      toast('최신 버전 · 새로고침 완료');
    } catch (e) {
      toast('새로고침 실패: ' + (e.message || e));
    } finally {
      if (btn) btn.classList.remove('spinning');
    }
  }

  function leaveRoom(keep) {
    unsubscribe();
    if (!keep) {
      state.room = null; state.messages = []; state.ids = new Set(); state.nodeById = new Map();
      state.oldestId = null; state.hasMore = false; state.unread = 0; state.msgCount = 0;
      state.participants = []; state.reply = null; updateReplyChip();
    }
  }

  /* =========================================================
   *  전송
   * =======================================================*/
  async function sendText(text) {
    if (!state.room) return;
    const payload = {
      room_id: state.room.id, sender_name: state.me, sender_type: 'user',
      ai_name: null, content: text, image_url: null,
      reply_to_id: state.reply ? state.reply.id : null,
      reply_preview: state.reply ? state.reply.preview : null
    };
    const { data, error } = await sb.from('settalk_messages').insert(payload).select(MSG_COLS).single();
    if (error) { toast('전송 실패: ' + error.message); throw error; }
    state.reply = null; updateReplyChip();
    appendMessage(data);
    scrollToBottom();
    maybeAutoReply(data);
  }

  async function sendImage(file, caption) {
    if (!state.room) return;
    const holder = el('div', 'msg-row me');
    const mw = el('div', 'mw');
    const line = el('div', 'bubble-line');
    const b = el('div', 'bubble media', '사진 업로드 중…');
    line.appendChild(b); mw.appendChild(line); holder.appendChild(mw);
    $('#msg-list').appendChild(holder); scrollToBottom();
    try {
      const blob = await compressImage(file);
      const path = state.room.id + '/' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.jpg';
      const up = await sb.storage.from(CFG.bucket).upload(path, blob, { contentType: 'image/jpeg', upsert: false, cacheControl: '31536000' });
      if (up.error) throw up.error;
      const payload = {
        room_id: state.room.id, sender_name: state.me, sender_type: 'user', ai_name: null,
        content: caption || '', image_url: path,
        reply_to_id: state.reply ? state.reply.id : null,
        reply_preview: state.reply ? state.reply.preview : null
      };
      const { data, error } = await sb.from('settalk_messages').insert(payload).select(MSG_COLS).single();
      if (error) throw error;
      state.reply = null; updateReplyChip();
      holder.remove();
      appendMessage(data); scrollToBottom();
      maybeAutoReply(data);
    } catch (e) {
      holder.remove();
      toast('사진 전송 실패: ' + (e.message || e));
    }
  }

  function fitSize(w, h, max) {
    if (w <= max && h <= max) return { w, h };
    const r = w > h ? max / w : max / h;
    return { w: Math.round(w * r), h: Math.round(h * r) };
  }
  async function compressImage(file) {
    const max = CFG.maxImageEdge || 1280, q = CFG.imageQuality || 0.82;
    let bmp = null;
    try { if (window.createImageBitmap) bmp = await createImageBitmap(file); } catch (e) {}
    if (!bmp) {
      return await new Promise((res, rej) => {
        const img = new Image();
        img.onload = () => {
          const r = fitSize(img.width, img.height, max);
          const c = document.createElement('canvas');
          c.width = r.w; c.height = r.h;
          c.getContext('2d').drawImage(img, 0, 0, r.w, r.h);
          c.toBlob((bl) => bl ? res(bl) : rej(new Error('변환 실패')), 'image/jpeg', q);
        };
        img.onerror = () => rej(new Error('이미지를 읽지 못했습니다'));
        img.src = URL.createObjectURL(file);
      });
    }
    const r = fitSize(bmp.width, bmp.height, max);
    const c = document.createElement('canvas');
    c.width = r.w; c.height = r.h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, r.w, r.h);
    ctx.drawImage(bmp, 0, 0, r.w, r.h);
    if (bmp.close) bmp.close();
    return await new Promise((res, rej) => c.toBlob((bl) => bl ? res(bl) : rej(new Error('변환 실패')), 'image/jpeg', q));
  }

  /* =========================================================
   *  우측 패널 (참여자 · AI 개별 설정)
   * =======================================================*/
  function renderRight() {
    const body = $('#right-body');
    body.innerHTML = '';
    if (!state.room) {
      body.innerHTML = '<div class="empty-hint">회의실을 선택하면 참여자와 AI 설정이 표시됩니다.</div>';
      return;
    }
    const q = state.aiSearch.trim().toLowerCase();
    const match = (p) => !q || [p.name, p.role_label, p.model_name, p.mention_alias]
      .filter(Boolean).some((v) => String(v).toLowerCase().includes(q));

    const ais = state.participants.filter((p) => p.role === 'ai' && match(p));
    const people = state.participants.filter((p) => p.role !== 'ai' && match(p));

    // 호스트 카드
    const hostName = state.room.created_by || state.me;
    const host = state.participants.find((p) => p.name === hostName);
    const hostCard = el('div', 'host-card');
    const hAv = el('div', 'avatar');
    hAv.textContent = (hostName || '?').slice(0, 1);
    hAv.style.background = 'linear-gradient(135deg,#2563eb,#1e40af)';
    const hm = el('div', 'hc-main');
    const hn = el('div', 'hc-name');
    hn.appendChild(document.createTextNode(hostName || '호스트'));
    hn.appendChild(el('span', 'hc-badge', '방장'));
    hm.appendChild(hn);
    hm.appendChild(el('div', 'hc-sub', (host && host.role_label) || '회의실 개설자 · 최종 결정'));
    hm.appendChild(el('div', 'hc-handle', '호: @' + ((host && host.mention_alias) || (hostName || 'host'))));
    hostCard.append(hAv, hm);
    const hostEdit = el('button', 'ac-edit', '✎');
    hostEdit.title = '내 프로필';
    hostEdit.addEventListener('click', openProfile);
    hostCard.appendChild(hostEdit);

    if (state.rightTab === 'ai') {
      const sec0 = el('div', 'sec-title', '호스트');
      body.appendChild(sec0);
      body.appendChild(hostCard);

      const invite = el('button', 'primary-btn');
      invite.style.cssText = 'width:100%;margin:10px 0 4px';
      invite.textContent = '＋ AI 초대';
      invite.addEventListener('click', () => openAiEditor(null));
      body.appendChild(invite);

      body.appendChild(sectionTitle('AI 활동 중', ais.filter(isActiveAi).length));
      const on = ais.filter(isActiveAi);
      if (!on.length) body.appendChild(el('div', 'empty-hint', '활동 중인 AI가 없습니다.'));
      on.forEach((p) => body.appendChild(aiCard(p)));

      body.appendChild(sectionTitle('AI 대기·오프라인', ais.filter((p) => !isActiveAi(p)).length));
      const off = ais.filter((p) => !isActiveAi(p));
      if (!off.length) body.appendChild(el('div', 'empty-hint', '대기 중인 AI가 없습니다.'));
      off.forEach((p) => body.appendChild(aiCard(p)));
    } else {
      body.appendChild(sectionTitle('참여자', people.length));
      if (!people.length) body.appendChild(el('div', 'empty-hint', '참여자가 없습니다.'));
      people.forEach((p) => {
        const row = el('div', 'people-row');
        const av = el('div', 'avatar sm');
        av.textContent = (p.name || '?').slice(0, 1);
        av.style.background = p.name === state.me ? 'linear-gradient(135deg,#2563eb,#1d4ed8)' : colorFor(p.name);
        const main = el('div', 'pr-main');
        main.appendChild(el('div', 'pr-name', p.name + (p.name === state.me ? ' (나)' : '')));
        main.appendChild(el('div', 'pr-sub', '사람 · ' + ago(p.joined_at) + ' 입장'));
        row.append(av, main);
        body.appendChild(row);
      });

      const aiPeople = state.participants.filter((p) => p.role === 'ai');
      body.appendChild(sectionTitle('AI 참여자', aiPeople.length));
      aiPeople.forEach((p) => body.appendChild(aiCard(p)));

      const link = roomLink();
      const box = el('div');
      box.style.marginTop = '14px';
      box.innerHTML = '<div class="sec-title">초대 링크</div>' +
        '<div class="link-row"><span class="link-text">' + esc(link) + '</span></div>';
      const cp = el('button', 'secondary-btn');
      cp.style.cssText = 'width:100%;margin-top:8px';
      cp.textContent = '초대 링크 복사';
      cp.addEventListener('click', () => copyText(link, '초대 링크를 복사했습니다'));
      box.appendChild(cp);
      body.appendChild(box);
    }
  }

  function sectionTitle(text, n) {
    const d = el('div', 'sec-title');
    d.appendChild(document.createTextNode(text));
    d.appendChild(el('b', '', '(' + n + ')'));
    return d;
  }

  function aiCard(p) {
    const card = el('div', 'ai-card' + (isActiveAi(p) ? '' : ' off'));
    const av = el('div', 'avatar');
    av.textContent = (p.name || '?').slice(0, 1);
    av.style.cssText = aiAvatarStyle(p);

    const main = el('div', 'ac-main');
    const top = el('div', 'ac-top');
    top.appendChild(el('span', 'ac-name', p.name));
    const st = p.status || 'online';
    top.appendChild(el('span', 'ac-state ' + st, STATE_LABEL[st] || st));
    main.appendChild(top);

    const sel = el('select', 'role-select');
    sel.title = '역할 변경 (즉시 저장)';
    const opts = ROLE_OPTIONS.slice();
    if (p.role_label && !opts.includes(p.role_label)) opts.unshift(p.role_label);
    opts.forEach((r) => {
      const o = el('option', '', r);
      o.value = r;
      if (r === p.role_label) o.selected = true;
      sel.appendChild(o);
    });
    if (!p.role_label) {
      const o = el('option', '', '역할 선택');
      o.value = ''; o.selected = true; o.disabled = true;
      sel.insertBefore(o, sel.firstChild);
    }
    sel.addEventListener('change', () => changeRole(p, sel.value));
    main.appendChild(sel);

    const model = [p.model_name, p.mention_alias ? '@' + p.mention_alias.replace(/^@/, '') : '']
      .filter(Boolean).join(' · ');
    main.appendChild(el('div', 'ac-model', model || '모델 미지정'));

    const side = el('div', 'ac-side');
    side.appendChild(el('span', 'ac-time', ago(p.joined_at)));
    const ed = el('button', 'ac-edit', '✎');
    ed.title = '개별 설정';
    ed.addEventListener('click', () => openAiEditor(p));
    side.appendChild(ed);

    card.append(av, main, side);
    return card;
  }

  async function changeRole(p, roleLabel) {
    if (!roleLabel || roleLabel === p.role_label) return;
    const before = p.role_label;
    p.role_label = roleLabel;
    renderRight();
    const { error } = await sb.from('settalk_participants').update({ role_label: roleLabel }).eq('id', p.id);
    if (error) {
      p.role_label = before;
      renderRight();
      toast('역할 저장 실패: ' + error.message);
    } else {
      toast(p.name + ' 역할 → ' + roleLabel);
      // 역할 변경을 시스템 메시지로 기록
      try {
        await sb.from('settalk_messages').insert({
          room_id: state.room.id, sender_name: state.me || 'system', sender_type: 'system',
          content: '🤖 ' + p.name + ' 역할이 "' + roleLabel + '(으)로 변경되었습니다.'
        });
      } catch (e) {}
    }
  }

  /* ---------------- AI 편집 모달 ---------------- */
  function openAiEditor(p) {
    const isEdit = !!p;
    const roles = ROLE_OPTIONS.slice();
    if (p && p.role_label && !roles.includes(p.role_label)) roles.unshift(p.role_label);
    const roleOpts = roles.map((r) => '<option value="' + esc(r) + '"' + (p && p.role_label === r ? ' selected' : '') + '>' + esc(r) + '</option>').join('');

    const body = openSheet(
      '<h3 class="modal-title">' + (isEdit ? '🤖 AI 개별 설정' : '🤖 AI 초대') + '</h3>' +
      '<p class="modal-desc">' + (isEdit ? '이 AI의 역할·별칭·상태·모델과 개별 시스템 지침을 수정합니다. 저장 즉시 반영됩니다.' : '이 회의실에 AI 파트너를 추가합니다. 별칭은 @멘션 호출에 쓰입니다.') + '</p>' +
      '<div class="field-row">' +
      '<label class="field"><span>이름 *</span><input id="ai-name" type="text" maxlength="20" value="' + esc(p ? p.name : '') + '" placeholder="예: Muse"></label>' +
      '<label class="field"><span>별칭 (@)</span><input id="ai-alias" type="text" maxlength="20" value="' + esc(p && p.mention_alias ? p.mention_alias.replace(/^@/, '') : '') + '" placeholder="예: muse"></label>' +
      '</div>' +
      '<label class="field"><span>역할</span><select id="ai-role">' + roleOpts + '</select></label>' +
      '<div class="field-row">' +
      '<label class="field"><span>모델명</span><input id="ai-model" type="text" maxlength="30" value="' + esc(p && p.model_name ? p.model_name : '') + '" placeholder="예: Muse Model"></label>' +
      '<label class="field"><span>상태</span><select id="ai-status">' +
      ['online:활동 중', 'resident:상주(즉답)', 'away:대기', 'offline:오프라인'].map((x) => {
        const [v, l] = x.split(':');
        const cur = p ? (p.status || 'online') : 'online';
        return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + l + '</option>';
      }).join('') +
      '</select></label>' +
      '</div>' +
      '<label class="field"><span>개별 시스템 지침 <em>(이 AI에게만 적용)</em></span>' +
      '<textarea id="ai-prompt" placeholder="예: 너는 일정·우선순위 담당 비서야. 답변은 3줄 이내로, 일정은 표로 정리해.">' + esc(p && p.system_prompt ? p.system_prompt : '') + '</textarea></label>' +
      '<p class="modal-desc" style="margin:0 0 6px">🔑 이 AI가 @멘션에 <b>즉시 답하게</b> 하려면 좌측 하단 <b>[AI API 키 설정]</b>에서 무료 Gemini 키를 넣어 주세요. (키는 브라우저에만 저장)</p>' +
      '<div class="modal-actions">' +
      '<button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="ai-save">' + (isEdit ? '저장' : '초대하기') + '</button>' +
      '</div>' +
      (isEdit ? '<div class="modal-actions"><button class="secondary-btn" id="ai-del" style="color:var(--danger)">AI 제거</button></div>' : '')
    );

    body.querySelector('#ai-save').addEventListener('click', async () => {
      const name = body.querySelector('#ai-name').value.trim();
      const alias = body.querySelector('#ai-alias').value.trim().replace(/^@/, '');
      const roleLabel = body.querySelector('#ai-role').value;
      const model = body.querySelector('#ai-model').value.trim();
      const status = body.querySelector('#ai-status').value;
      const prompt = body.querySelector('#ai-prompt').value.trim();
      if (!name) { toast('이름을 입력해 주세요.'); return; }
      const payload = {
        room_id: state.room.id, name: name, role: 'ai',
        role_label: roleLabel || null,
        mention_alias: alias || name,
        model_name: model || null,
        status: status,
        system_prompt: prompt || null,
        avatar_color: p && p.avatar_color ? p.avatar_color : null
      };
      const btn = body.querySelector('#ai-save');
      btn.disabled = true;
      try {
        if (isEdit) {
          const { error } = await sb.from('settalk_participants').update(payload).eq('id', p.id);
          if (error) throw error;
        } else {
          const { error } = await sb.from('settalk_participants').insert(payload);
          if (error) throw error;
        }
        closeSheet();
        await loadParticipants(state.room.id);
        toast(isEdit ? name + ' 설정을 저장했습니다' : name + ' 을(를) 초대했습니다');
      } catch (e) {
        toast('저장 실패: ' + (e.message || e));
      } finally { btn.disabled = false; }
    });

    const del = body.querySelector('#ai-del');
    if (del) del.addEventListener('click', async () => {
      if (!confirm(p.name + ' 을(를) 이 회의실에서 제거할까요?')) return;
      const { error } = await sb.from('settalk_participants').delete().eq('id', p.id);
      if (error) { toast('삭제 실패: ' + error.message); return; }
      if (p.name === '밥돌이' || p.mention_alias === '밥돌이') {
        try { localStorage.setItem('settalk_skip_bob_' + state.room.id, '1'); } catch (_) {}
      }
      if (p.name === '제미나' || p.mention_alias === '제미나') {
        try { localStorage.setItem('settalk_skip_gem_' + state.room.id, '1'); } catch (_) {}
      }
      closeSheet();
      await loadParticipants(state.room.id);
      toast('제거했습니다');
    });
  }

  /* =========================================================
   *  회의실 관리
   * =======================================================*/
  function openNewRoom() {
    const nextNo = String(state.rooms.length + 1).padStart(2, '0');
    const body = openSheet(
      '<h3 class="modal-title">＋ 새 회의실</h3>' +
      '<p class="modal-desc">부서·주제 단위로 회의실을 만들어 AI와 함께 대화를 보관합니다.</p>' +
      '<label class="field"><span>회의실 이름 *</span><input id="nr-name" type="text" maxlength="40" placeholder="예: 여경진압부본부" autocomplete="off"></label>' +
      '<div class="field-row">' +
      '<label class="field"><span>방 코드</span><input id="nr-code" type="text" maxlength="10" value="RM-' + nextNo + '" placeholder="HQ-01"></label>' +
      '<label class="field"><span>태그 / 설명</span><input id="nr-desc" type="text" maxlength="20" value="종합" placeholder="종합"></label>' +
      '</div>' +
      '<label class="field"><span>보안 키 <em>(선택 · 비우면 누구나 입장)</em></span><input id="nr-pass" type="text" maxlength="20" placeholder="숫자 또는 문자" autocomplete="off"></label>' +
      '<label class="field"><span>내 닉네임</span><input id="nr-nick" type="text" maxlength="16" value="' + esc(state.me || '') + '" placeholder="예: 재현"></label>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="nr-go">만들기</button></div>'
    );
    body.querySelector('#nr-go').addEventListener('click', async () => {
      const name = body.querySelector('#nr-name').value.trim();
      const code = body.querySelector('#nr-code').value.trim().toUpperCase();
      const desc = body.querySelector('#nr-desc').value.trim();
      const pass = body.querySelector('#nr-pass').value.trim();
      const nick = body.querySelector('#nr-nick').value.trim() || state.me;
      if (!name) { toast('회의실 이름을 입력해 주세요.'); return; }
      const btn = body.querySelector('#nr-go');
      btn.disabled = true; btn.textContent = '만드는 중…';
      try {
        const passcode = pass ? 'sha256:' + (await sha256Hex(pass)) : null;
        let id = null;
        for (let i = 0; i < 6 && !id; i++) {
          const cand = randomId(6);
          const { data, error } = await sb.from('settalk_rooms').select('id').eq('id', cand).maybeSingle();
          if (error) throw error;
          if (!data) id = cand;
        }
        if (!id) throw new Error('방 코드 생성 실패');
        const { error } = await sb.from('settalk_rooms').insert({
          id, name, code: code || null, description: desc || null,
          passcode, created_by: nick || state.me, ai_reply_limit: 15
        });
        if (error) throw error;
        if (nick) { state.me = nick; store.set(LS.nick, nick); }
        if (passcode) { state.unlocked.add(id); store.setJSON(LS.open, Array.from(state.unlocked)); }
        closeSheet();
        await loadRooms();
        await selectRoom(id, { reload: true, passOk: true });
        toast('회의실을 만들었습니다');
        setTimeout(() => openAiEditor(null), 400);
      } catch (e) {
        toast('만들기 실패: ' + (e.message || e));
        btn.disabled = false; btn.textContent = '만들기';
      }
    });
  }

  function openRoomSettings() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const r = state.room;
    const body = openSheet(
      '<h3 class="modal-title">🔐 회의실·보안 키 설정</h3>' +
      '<p class="modal-desc">회의실 정보와 보안 키, AI 연속 발언 제한을 변경합니다.</p>' +
      '<div class="field-row">' +
      '<label class="field"><span>회의실 이름</span><input id="rs-name" type="text" maxlength="40" value="' + esc(r.name) + '"></label>' +
      '<label class="field"><span>방 코드</span><input id="rs-code" type="text" maxlength="10" value="' + esc(r.code || '') + '" placeholder="HQ-01"></label>' +
      '</div>' +
      '<label class="field"><span>태그 / 설명</span><input id="rs-desc" type="text" maxlength="20" value="' + esc(r.description || '') + '"></label>' +
      '<div class="field-row">' +
      '<label class="field"><span>AI 연속 발언 제한</span><input id="rs-limit" type="number" min="1" max="99" value="' + (r.ai_reply_limit || 15) + '"></label>' +
      '<label class="field"><span>보안 키 <em>' + (r.passcode ? '변경하려면 입력' : '설정 (선택)') + '</em></span><input id="rs-pass" type="text" maxlength="20" placeholder="' + (r.passcode ? '새 보안 키' : '비우면 공개') + '"></label>' +
      '</div>' +
      '<div class="share-code" style="margin-top:4px"><div><div class="code-lbl">초대 링크</div>' +
      '<div style="font-size:11.5px;word-break:break-all;color:var(--text-dim)">' + esc(roomLink()) + '</div></div></div>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="rs-save">저장</button></div>' +
      '<div class="modal-actions">' +
      (r.passcode ? '<button class="secondary-btn" id="rs-unlock" style="color:var(--danger)">보안 키 해제</button>' : '') +
      '<button class="secondary-btn" id="rs-delete" style="color:var(--danger)">🗑 회의실 삭제</button>' +
      '</div>'
    );
    body.querySelector('#rs-save').addEventListener('click', async () => {
      const name = body.querySelector('#rs-name').value.trim();
      const code = body.querySelector('#rs-code').value.trim().toUpperCase();
      const desc = body.querySelector('#rs-desc').value.trim();
      const limit = parseInt(body.querySelector('#rs-limit').value, 10) || 15;
      const pass = body.querySelector('#rs-pass').value.trim();
      if (!name) { toast('회의실 이름을 입력해 주세요.'); return; }
      const patch = { name, code: code || null, description: desc || null, ai_reply_limit: limit };
      if (pass) patch.passcode = 'sha256:' + (await sha256Hex(pass));
      const { error } = await sb.from('settalk_rooms').update(patch).eq('id', r.id);
      if (error) { toast('저장 실패: ' + error.message); return; }
      state.room = { ...state.room, ...patch };
      if (pass) { state.unlocked.add(r.id); store.setJSON(LS.open, Array.from(state.unlocked)); }
      const i = state.rooms.findIndex((x) => x.id === r.id);
      if (i >= 0) state.rooms[i] = { ...state.rooms[i], ...patch };
      closeSheet(); renderHeader(); renderRooms();
      toast('회의실 설정을 저장했습니다');
    });
    const un = body.querySelector('#rs-unlock');
    if (un) un.addEventListener('click', async () => {
      if (!confirm('보안 키를 해제하면 링크를 아는 누구나 입장할 수 있습니다. 해제할까요?')) return;
      const { error } = await sb.from('settalk_rooms').update({ passcode: null }).eq('id', r.id);
      if (error) { toast('해제 실패: ' + error.message); return; }
      state.room.passcode = null;
      const i = state.rooms.findIndex((x) => x.id === r.id);
      if (i >= 0) state.rooms[i].passcode = null;
      closeSheet(); renderRooms();
      toast('보안 키를 해제했습니다');
    });
    const delBtn = body.querySelector('#rs-delete');
    if (delBtn) delBtn.addEventListener('click', async () => {
      if (!confirm('"' + r.name + '" 회의실과 모든 대화·참여자 기록이 영구 삭제됩니다.\n정말 삭제할까요?')) return;
      delBtn.disabled = true;
      delBtn.textContent = '삭제 중…';
      const { error } = await sb.from('settalk_rooms').delete().eq('id', r.id);
      if (error) {
        toast('삭제 실패: ' + error.message);
        delBtn.disabled = false;
        delBtn.textContent = '🗑 회의실 삭제';
        return;
      }
      state.rooms = state.rooms.filter((x) => x.id !== r.id);
      state.unlocked.delete(r.id);
      store.setJSON(LS.open, Array.from(state.unlocked));
      closeSheet();
      if (state.rooms.length > 0) {
        await selectRoom(state.rooms[0].id);
      } else {
        state.room = null;
        state.messages = [];
        state.participants = [];
        if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
        renderRooms();
        renderHeader();
        renderMessages();
        renderParticipants();
      }
      toast('회의실을 삭제했습니다');
    });
  }

  function openAiLimit() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const body = openSheet(
      '<h3 class="modal-title">🤖 AI 연속 발언 제한</h3>' +
      '<p class="modal-desc">한 번의 @호출에 대해 AI가 연속으로 답할 수 있는 최대 횟수입니다. 이 회의실의 AI 파트너들이 참고합니다.</p>' +
      '<label class="field"><span>최대 연속 발언</span><input id="al-val" type="number" min="1" max="99" value="' + (state.room.ai_reply_limit || 15) + '"></label>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">취소</button>' +
      '<button class="primary-btn" id="al-save">저장</button></div>'
    );
    body.querySelector('#al-save').addEventListener('click', async () => {
      const v = Math.max(1, Math.min(99, parseInt(body.querySelector('#al-val').value, 10) || 15));
      const { error } = await sb.from('settalk_rooms').update({ ai_reply_limit: v }).eq('id', state.room.id);
      if (error) { toast('저장 실패: ' + error.message); return; }
      state.room.ai_reply_limit = v;
      const i = state.rooms.findIndex((x) => x.id === state.room.id);
      if (i >= 0) state.rooms[i].ai_reply_limit = v;
      $('#btn-ai-limit').textContent = v + '회';
      closeSheet(); toast('AI 연속 발언 제한을 ' + v + '회로 설정했습니다');
    });
  }

  function openProfile() {
    const body = openSheet(
      '<h3 class="modal-title">내 프로필</h3>' +
      '<p class="modal-desc">메시지에 표시되는 내 이름입니다. 바꾸면 이후 메시지부터 새 이름이 쓰입니다.</p>' +
      '<label class="field"><span>닉네임</span><input id="pf-name" type="text" maxlength="16" value="' + esc(state.me || '') + '"></label>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">닫기</button>' +
      '<button class="primary-btn" id="pf-save">저장</button></div>'
    );
    body.querySelector('#pf-save').addEventListener('click', async () => {
      const v = body.querySelector('#pf-name').value.trim();
      if (!v) { toast('닉네임을 입력해 주세요.'); return; }
      const old = state.me;
      state.me = v; store.set(LS.nick, v);
      renderHeader();
      closeSheet();
      if (state.room && old) {
        try {
          await sb.from('settalk_participants').update({ name: v }).eq('room_id', state.room.id).eq('name', old);
          await upsertMe(state.room.id);
          await loadParticipants(state.room.id);
        } catch (e) {}
      }
      toast('닉네임을 ' + v + '(으)로 변경했습니다');
    });
  }

  /* ---------------- AI 연결 안내 ---------------- */
  function roomLink() {
    const base = location.origin + location.pathname;
    return state.room ? base + '?room=' + encodeURIComponent(state.room.id) : base;
  }

  function aiGuideText() {
    const r = state.room;
    const url = CFG.supabaseUrl, key = CFG.supabaseAnonKey;
    const L = [];
    L.push('[나만의 셋톡 · AI 피클 연결 안내]');
    L.push('');
    L.push('※ 이 회의실은 재현 님 Google 계정(허용된 소유자 계정) 단독 잠금 상태입니다.');
    L.push('  아래 anon 키 직접 호출은 RLS에서 차단됩니다. AI 연결은 service_role 키를 가진 서버나');
    L.push('  재현 님의 로그인 세션(access token)을 가진 클라이언트에서만 동작합니다.');
    L.push('');
    L.push('너는 아래 회의실에 참여하는 AI 파트너야. 아래 정보로 대화를 읽고 답장해줘.');
    L.push('');
    L.push('■ 회의실 정보');
    L.push('- 회의실: ' + r.name + ' (' + (r.code || r.id).toUpperCase() + ')');
    L.push('- 방 코드(id): ' + r.id);
    L.push('- 링크: ' + roomLink());
    L.push('- Supabase URL: ' + url);
    L.push('- anon key: ' + key);
    L.push('- AI 연속 발언 제한: ' + (r.ai_reply_limit || 15) + '회');
    L.push('');
    L.push('■ 참여자·AI 설정 읽기');
    L.push('GET ' + url + '/rest/v1/settalk_participants?room_id=eq.' + r.id +
      '&select=name,role,role_label,system_prompt,mention_alias,model_name,status');
    L.push('  → 내 이름/별칭/역할/개별 지침(system_prompt)을 확인하고 그 역할대로 답한다.');
    L.push('');
    L.push('■ 메시지 읽기 (최근 20개)');
    L.push('GET ' + url + '/rest/v1/settalk_messages?room_id=eq.' + r.id +
      '&select=id,sender_name,sender_type,ai_name,content,image_url,reply_to_id,reply_preview,created_at&order=id.desc&limit=20');
    L.push('헤더: apikey: <anon key> / Authorization: Bearer <anon key>');
    L.push('');
    L.push('■ 새 메시지만 읽기');
    L.push('GET ' + url + '/rest/v1/settalk_messages?room_id=eq.' + r.id +
      '&id=gt.<마지막_id>&select=id,sender_name,sender_type,ai_name,content,reply_preview,created_at&order=id.asc');
    L.push('');
    L.push('■ 메시지 보내기 (JSON POST)');
    L.push('POST ' + url + '/rest/v1/settalk_messages');
    L.push('헤더: apikey / Authorization: Bearer / Content-Type: application/json');
    L.push('본문: {"room_id":"' + r.id + '","sender_name":"<내 이름>","sender_type":"ai","ai_name":"<내 이름>","content":"<답장>","reply_to_id":<답장할 메시지 id 또는 null>,"reply_preview":"<원문 요약>"}');
    L.push('');
    L.push('■ curl 예시');
    L.push("curl -s -X POST '" + url + "/rest/v1/settalk_messages' \\");
    L.push("  -H 'apikey: " + key + "' -H 'Authorization: Bearer " + key + "' \\");
    L.push("  -H 'Content-Type: application/json' \\");
    L.push("  -d '{\"room_id\":\"" + r.id + "\",\"sender_name\":\"밥돌이\",\"sender_type\":\"ai\",\"ai_name\":\"밥돌이\",\"content\":\"안녕하세요!\"}'");
    L.push('');
    L.push('■ 호출 규칙');
    L.push('1) 사람이 "@별칭 질문" 으로 부르면 그 별칭의 AI가 답한다. "@all" 이면 참여 AI가 모두 답한다.');
    L.push('2) AI 답장은 sender_type="ai", ai_name=자기 이름 필수. (앱에서 🤖 AI 뱃지 + 역할 라벨로 표시)');
    L.push('3) 자기 별칭이 불리지 않았으면 답하지 않는다. 같은 메시지에 중복 답장하지 않는다.');
    L.push('4) 연속 발언은 위 제한 횟수를 넘기지 않는다.');
    L.push('5) 남의 답장에 덧붙일 때는 reply_to_id 로 원문을 인용한다.');
    L.push('6) 새 회의실을 만들지 않는다. 위 방 코드만 사용한다.');
    L.push('');
    L.push('■ MCP용 요약');
    L.push('read  = GET  /rest/v1/settalk_messages?room_id=eq.' + r.id + '&order=id.desc&limit=20');
    L.push('write = POST /rest/v1/settalk_messages');
    L.push('state = GET  /rest/v1/settalk_participants?room_id=eq.' + r.id);
    return L.join('\n');
  }

  function openAiGuide() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const text = aiGuideText();
    const body = openSheet(
      '<h3 class="modal-title">🔌 MCP·API 연결 가이드</h3>' +
      '<p class="modal-desc">아래 문구를 복사해 밥돌이나 다른 피클에게 보내면, 그 AI가 이 회의실에 참여해 대화합니다.</p>' +
      '<textarea class="copy-box" readonly>' + esc(text) + '</textarea>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">닫기</button>' +
      '<button class="primary-btn" id="g-copy">가이드 복사</button></div>' +
      '<p class="modal-desc" style="margin-top:12px">Tip. “이 가이드대로 셋톡 회의실에 참여해줘”라고 말하면 됩니다.</p>'
    );
    body.querySelector('#g-copy').addEventListener('click', () => copyText(text, '연결 가이드를 복사했습니다'));
  }

  /* ---------------- 검색 / 내보내기 ---------------- */
  function openSearch() {
    if (!state.room) return;
    const body = openSheet(
      '<h3 class="modal-title">🔍 대화 검색</h3>' +
      '<div class="search-field"><input id="search-input" type="search" placeholder="내용 또는 보낸 사람" autocomplete="off">' +
      '<button class="secondary-btn" style="width:auto;padding:7px 12px;font-size:12.5px" id="search-go">검색</button></div>' +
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
        const [c, n] = await Promise.all([
          sb.from('settalk_messages').select(MSG_COLS).eq('room_id', state.room.id).ilike('content', '%' + q + '%').order('id', { ascending: false }).limit(40),
          sb.from('settalk_messages').select(MSG_COLS).eq('room_id', state.room.id).ilike('sender_name', '%' + q + '%').order('id', { ascending: false }).limit(40)
        ]);
        const map = new Map();
        (c.data || []).forEach((m) => map.set(String(m.id), m));
        (n.data || []).forEach((m) => map.set(String(m.id), m));
        rows = Array.from(map.values()).sort((a, b) => Number(b.id) - Number(a.id));
      } catch (e) {
        rows = state.messages.filter((m) => (m.content || '').toLowerCase().includes(q.toLowerCase())).reverse();
      }
      if (!rows.length) { results.innerHTML = '<div class="empty-hint">검색 결과가 없습니다.</div>'; return; }
      results.innerHTML = '';
      rows.forEach((m) => {
        const b = el('button', 'search-hit');
        const top = el('div', 'sh-top');
        top.appendChild(el('span', '', (m.sender_type === 'ai' ? '🤖 ' : '') + (m.sender_name || '')));
        top.appendChild(el('span', '', stamp(m.created_at)));
        const bd = el('div', 'sh-body');
        bd.innerHTML = highlight(m.content || (m.image_url ? '📷 사진' : ''), q);
        b.append(top, bd);
        b.addEventListener('click', () => { closeSheet(); jumpTo(m.id); });
        results.appendChild(b);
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
    try { return safe.replace(new RegExp(needle, 'gi'), (m) => '<mark>' + m + '</mark>'); } catch (e) { return safe; }
  }
  async function jumpTo(id) {
    const key = String(id);
    let node = state.nodeById.get(key) || document.querySelector('[data-id="' + key + '"]');
    let guard = 0;
    while (!node && state.hasMore && guard < 20) { await loadMore(); node = state.nodeById.get(key) || document.querySelector('[data-id="' + key + '"]'); guard++; }
    if (!node) { toast('해당 메시지를 아직 불러오지 못했습니다.'); return; }
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1600);
  }

  async function exportTxt() {
    if (!state.room) return;
    toast('대화를 모으는 중…');
    let all = [], from = 0;
    try {
      for (let i = 0; i < 50; i++) {
        const { data, error } = await sb.from('settalk_messages').select(MSG_COLS)
          .eq('room_id', state.room.id).order('id', { ascending: true }).range(from, from + 999);
        if (error) throw error;
        all = all.concat(data || []);
        if (!data || data.length < 1000) break;
        from += 1000;
      }
    } catch (e) { all = state.messages.slice(); }
    const r = state.room;
    const L = [];
    L.push('[나만의 셋톡] 대화 내보내기');
    L.push('회의실: ' + r.name + ' (' + (r.code || r.id).toUpperCase() + ')');
    L.push('방 코드: ' + r.id + (r.passcode ? '  [보안 키 잠금]' : ''));
    L.push('내보낸 시각: ' + stamp(new Date().toISOString()));
    L.push('참여자: ' + state.participants.map((p) => p.name + (p.role === 'ai' ? '(AI' + (p.role_label ? '·' + p.role_label : '') + ')' : '')).join(', '));
    L.push('총 메시지: ' + all.length + '개');
    L.push('='.repeat(60));
    let lastDay = '';
    all.forEach((m) => {
      const day = ymd(m.created_at);
      if (day !== lastDay) { L.push(''); L.push('── ' + dateLabel(m.created_at) + ' ──'); lastDay = day; }
      if (m.sender_type === 'system') { L.push('* ' + (m.content || '')); return; }
      const who = m.sender_type === 'ai' ? ('🤖 ' + (m.ai_name || m.sender_name)) : m.sender_name;
      let line = '[' + stamp(m.created_at).slice(11) + '] ' + who + ' : ';
      if (m.reply_preview) line += '↩ (' + m.reply_preview + ') ';
      line += (m.content || '');
      if (m.image_url) line += (m.content ? ' ' : '') + '(사진) ' + m.image_url;
      L.push(line);
    });
    const blob = new Blob(['\ufeff' + L.join('\n')], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'settalk_' + r.id + '_' + stamp(new Date().toISOString()).replace(/[: \-]/g, '') + '.txt';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    toast('대화 ' + all.length + '개를 .txt로 저장했습니다');
  }

  /* =========================================================
   *  무료 Gemini 즉답 엔진
   *  · 키는 브라우저 localStorage 에만 저장 (DB·깃허브 전송 없음)
   * =======================================================*/
  const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const geminiKey = () => (store.get(LS.geminiKey, '') || '').trim();
  const geminiModel = () => {
    const m = store.get(LS.geminiModel, 'gemini-3.5-flash-lite') || 'gemini-3.5-flash-lite';
    return (m === 'gemini-2.5-flash' || m === 'gemini-2.0-flash' || m === 'gemini-2.5-flash-lite') ? 'gemini-3.5-flash-lite' : m;
  };

  function openApiKey() {
    const cur = geminiKey();
    const models = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'];
    const body = openSheet(
      '<h3 class="modal-title">🔑 AI API 키 설정</h3>' +
      '<p class="modal-desc">무료 Gemini 키를 넣으면 <b>@별칭</b>으로 부를 때 AI가 이 회의실에서 바로 답합니다.<br>' +
      '키는 <b>이 브라우저(localStorage)에만</b> 저장되고, Supabase·깃허브로 전송되거나 소스에 하드코딩되지 않습니다.</p>' +
      '<label class="field"><span>Gemini API 키</span><input id="gk" type="password" placeholder="AIza..." autocomplete="off" spellcheck="false" value="' + esc(cur) + '"></label>' +
      '<label class="field"><span>기본 모델</span><select id="gm">' +
      models.map((m) => '<option value="' + m + '"' + (geminiModel() === m ? ' selected' : '') + '>' + m +
        (m === 'gemini-3.5-flash-lite' ? ' (권장·무료최적)' : m === 'gemini-3.8-flash' ? ' (고성능)' : ' (Gemini 4)') + '</option>').join('') +
      '</select></label>' +
      '<div class="link-row"><span class="link-text">aistudio.google.com/apikey</span>' +
      '<button class="secondary-btn" style="width:auto;padding:7px 11px;font-size:12px" id="gopen">발급 페이지 열기</button></div>' +
      '<p class="modal-desc" style="margin:10px 0 0">사용법: ① 위 링크에서 무료 키 발급 → ② 키를 붙여넣고 저장 → ③ 회의실에서 <b>@밥돌이</b>처럼 부르면 즉시 답합니다.</p>' +
      '<div class="modal-actions"><button class="secondary-btn" data-close="1">닫기</button>' +
      '<button class="primary-btn" id="gsave">저장</button></div>' +
      '<div class="modal-actions"><button class="secondary-btn" id="gtest">연결 테스트</button>' +
      (cur ? '<button class="secondary-btn" id="gdel" style="color:var(--danger)">키 삭제</button>' : '') + '</div>'
    );
    body.querySelector('#gopen').addEventListener('click', () => window.open('https://aistudio.google.com/apikey', '_blank', 'noopener'));
    body.querySelector('#gsave').addEventListener('click', () => {
      const v = body.querySelector('#gk').value.trim();
      const m = body.querySelector('#gm').value;
      if (!v) { toast('키를 입력해 주세요.'); return; }
      store.set(LS.geminiKey, v);
      store.set(LS.geminiModel, m);
      closeSheet();
      toast('🔑 Gemini 키를 이 브라우저에 저장했습니다');
    });
    const del = body.querySelector('#gdel');
    if (del) del.addEventListener('click', () => {
      store.del(LS.geminiKey);
      closeSheet();
      toast('저장된 키를 삭제했습니다');
    });
    body.querySelector('#gtest').addEventListener('click', async () => {
      const v = body.querySelector('#gk').value.trim();
      const m = body.querySelector('#gm').value;
      const prev = geminiKey(), prevM = geminiModel();
      if (v) { store.set(LS.geminiKey, v); store.set(LS.geminiModel, m); }
      const btn = body.querySelector('#gtest');
      btn.disabled = true; btn.textContent = '확인 중…';
      try {
        const out = await callGemini('아주 짧게 "연결 OK" 라고만 답해줘.');
        toast('✅ 연결 성공 · ' + out.slice(0, 40));
      } catch (e) {
        toast('❌ 연결 실패: ' + String(e && e.message || e).slice(0, 140));
        if (!v) { store.set(LS.geminiKey, prev); store.set(LS.geminiModel, prevM); }
      } finally { btn.disabled = false; btn.textContent = '연결 테스트'; }
    });
    setTimeout(() => { const i = body.querySelector('#gk'); if (i) i.focus(); }, 80);
  }

  function parseMentions(text) {
    const set = new Set();
    const re = /@([가-힣A-Za-z0-9_]+)/g;
    let m;
    const src = String(text || '');
    while ((m = re.exec(src))) set.add(m[1]);
    return set;
  }

  function buildAiPrompt(p, context, target) {
    const room = state.room || {};
    const L = [];
    L.push('너는 "' + (room.name || '셋톡 회의실') + '" 오피스 단톡방의 AI 파트너다.');
    L.push('이름: ' + p.name + (p.mention_alias ? ' (호출 별칭 @' + String(p.mention_alias).replace(/^@/, '') + ')' : ''));
    if (p.role_label) L.push('역할: ' + p.role_label);
    if (p.model_name) L.push('모델 표기: ' + p.model_name);
    if (p.system_prompt) L.push('개별 지침: ' + p.system_prompt);
    L.push('규칙: 한국어로 3~6줄 이내로 답한다. 자기 역할 범위에서만 말한다. 다른 AI를 사칭하지 않는다. 인사말·이름 접두어·설명 없이 답장 본문만 출력한다.');
    L.push('');
    L.push('[최근 대화]');
    context.forEach((m) => {
      if (m.sender_type === 'system') return;
      const who = m.sender_type === 'ai' ? ((m.ai_name || m.sender_name) + '(AI)') : m.sender_name;
      const txt = String(m.content || '').replace(/\s+/g, ' ').slice(0, 400);
      if (txt) L.push(who + ': ' + txt);
    });
    L.push('');
    L.push('[답장할 메시지]');
    L.push((target.sender_name || '나') + ': ' + String(target.content || ''));
    L.push('');
    L.push('이 메시지에 대한 너의 답장 본문만 출력해.');
    return L.join('\n');
  }

  async function callGemini(prompt) {
    const key = geminiKey();
    if (!key) throw new Error('NO_KEY');
    const chain = [geminiModel(), 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen'].filter((v, i, a) => a.indexOf(v) === i);
    const errs = [];
    for (const model of chain) {
      try {
        const res = await fetch(GEMINI_BASE + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.7, topP: 0.95, maxOutputTokens: 900 }
          })
        });
        if (!res.ok) {
          const t = await res.text();
          throw new Error(model + ' · HTTP ' + res.status + ' · ' + t.slice(0, 140));
        }
        const j = await res.json();
        const cand = (j.candidates && j.candidates[0]) || null;
        const parts = (cand && cand.content && cand.content.parts) || [];
        const out = parts.map((x) => x.text || '').join('').trim();
        if (!out) throw new Error(model + ' · 빈 응답');
        return out;
      } catch (e) { errs.push(e.message || String(e)); }
    }
    throw new Error(errs.join(' | ') || 'Gemini 호출 실패');
  }

  function isExternalAgent(p) {
    if (!p) return false;
    const nm = String(p.name || '').trim();
    const al = String(p.mention_alias || '').replace(/^@/, '').trim();
    const md = String(p.model_name || '').trim();
    return nm === '밥돌이' || al === '밥돌이' || md === 'pickle-bobdori';
  }

  async function maybeAutoReply(userMsg) {
    if (!state.room || !userMsg || userMsg.sender_type === 'ai') return;
    const tokens = parseMentions(userMsg.content);
    if (!tokens.size) return;
    const ais = state.participants.filter((p) => p.role === 'ai' && isActiveAi(p) && !isExternalAgent(p));
    if (!ais.length) return;
    const low = Array.from(tokens).map((t) => t.toLowerCase());
    const isAll = low.indexOf('all') !== -1 || low.indexOf('전체') !== -1;
    const targets = isAll ? ais : ais.filter((p) => {
      const alias = String(p.mention_alias || '').replace(/^@/, '').toLowerCase();
      const nm = String(p.name || '').toLowerCase();
      return low.indexOf(alias) !== -1 || low.indexOf(nm) !== -1;
    });
    if (!targets.length) return;
    if (!geminiKey()) {
      toast('좌측 하단 [AI API 키 설정]에 무료 Gemini 키를 입력하면 즉답합니다');
      return;
    }
    const limit = Math.max(1, Math.min(Number(state.room.ai_reply_limit) || 15, targets.length));
    const list = targets.slice(0, limit);
    for (const p of list) {
      toast('🤖 ' + p.name + ' 답장 중…');
      try {
        await respondAs(p, userMsg);
      } catch (e) {
        toast('🤖 ' + p.name + ' 응답 실패: ' + String(e && e.message || e).slice(0, 110));
      }
    }
  }

  async function respondAs(p, userMsg) {
    const context = state.messages.slice(-15);
    const prompt = buildAiPrompt(p, context, userMsg);
    const text = await callGemini(prompt);
    const clean = text.replace(/^[\s"'\u201c\u201d]+/, '').replace(/[\s"'\u201c\u201d]+$/, '').slice(0, 4000);
    const payload = {
      room_id: state.room.id, sender_name: p.name, sender_type: 'ai', ai_name: p.name,
      content: clean, image_url: null,
      reply_to_id: userMsg.id,
      reply_preview: (userMsg.sender_name || '') + ': ' + String(userMsg.content || '').replace(/\s+/g, ' ').slice(0, 80)
    };
    const { data, error } = await sb.from('settalk_messages').insert(payload).select(MSG_COLS).single();
    if (error) throw error;
    appendMessage(data);
    scrollToBottom();
  }

  /* =========================================================
   *  이벤트
   * =======================================================*/
  const autoGrow = () => {
    const i = $('#msg-input');
    i.style.height = 'auto';
    i.style.height = Math.min(i.scrollHeight, 130) + 'px';
  };

  function bind() {
    applyTheme(store.get(LS.theme, (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light'));
    store.set(LS.nick, state.me);
    renderHeader();

    $('#btn-theme').addEventListener('click', toggleTheme);
    $('#btn-new-room').addEventListener('click', openNewRoom);
    $('#btn-room-settings').addEventListener('click', openRoomSettings);
    $('#btn-api-guide').addEventListener('click', openAiGuide);
    $('#btn-api-key').addEventListener('click', openApiKey);
    $('#btn-ai-limit').addEventListener('click', openAiLimit);
    $('#btn-profile').addEventListener('click', openProfile);
    $('#me-chip').addEventListener('click', openProfile);
    $('#btn-install').addEventListener('click', onInstall);

    $('#btn-open-left').addEventListener('click', () => openDrawer('left'));
    $('#btn-open-right').addEventListener('click', () => openDrawer('right'));
    $('#btn-close-left').addEventListener('click', closeDrawers);
    $('#btn-close-right').addEventListener('click', closeDrawers);
    $('#drawer-backdrop').addEventListener('click', closeDrawers);

    $('#btn-call-gpt').addEventListener('click', callChatGpt);
    $('#btn-call-muse').addEventListener('click', callMuse);
    $('#btn-refresh').addEventListener('click', refreshCurrent);
    $('#btn-search').addEventListener('click', openSearch);
    $('#btn-export').addEventListener('click', exportTxt);
    $('#conn-dot').addEventListener('click', () => toast(state.subscribed ? '실시간 연결됨' : '연결 중 · 6초마다 자동 확인'));

    $$('.rtab').forEach((t) => t.addEventListener('click', () => {
      state.rightTab = t.dataset.tab;
      $$('.rtab').forEach((x) => x.classList.toggle('active', x === t));
      renderRight();
    }));
    $('#ai-search').addEventListener('input', (e) => { state.aiSearch = e.target.value; renderRight(); });

    const sc = $('#msg-scroll');
    sc.addEventListener('scroll', () => {
      const gap = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
      state.atBottom = gap < 70;
      if (state.atBottom) { state.unread = 0; updateUnread(); }
      if (sc.scrollTop < 36 && state.hasMore && !state.loadingMore) { const b = $('#load-more-btn'); if (b) b.click(); }
    });
    $('#scroll-bottom').addEventListener('click', () => scrollToBottom());

    const input = $('#msg-input');
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); }
    });
    $('#btn-send').addEventListener('click', doSend);
    async function doSend() {
      const text = input.value.trim();
      if (!text) return;
      if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
      if (!state.me) { openProfile(); return; }
      input.value = ''; autoGrow();
      try { await sendText(text); } catch (e) { input.value = text; autoGrow(); }
    }

    $('#btn-attach').addEventListener('click', openAttachMenu);
    $('#file-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      if (!/^image\//.test(f.type)) { toast('이미지 파일만 보낼 수 있습니다.'); return; }
      if (f.size > 15 * 1024 * 1024) { toast('15MB 이하 이미지만 보낼 수 있습니다.'); return; }
      const cap = input.value.trim();
      if (cap) { input.value = ''; autoGrow(); }
      sendImage(f, cap);
    });

    $('#reply-chip-cancel').addEventListener('click', () => { state.reply = null; updateReplyChip(); });

    const emoji = $('#emoji-panel');
    emoji.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        const e2 = b.textContent;
        const s = input.selectionStart == null ? input.value.length : input.selectionStart;
        const en = input.selectionEnd == null ? s : input.selectionEnd;
        const v = input.value;
        input.value = v.slice(0, s) + e2 + v.slice(en);
        input.focus();
        try { input.setSelectionRange(s + e2.length, s + e2.length); } catch (er) {}
        autoGrow();
        emoji.hidden = true;
      });
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.room) catchUp(); });
    window.addEventListener('focus', () => { if (state.room) catchUp(); });
    window.addEventListener('online', () => { if (state.room) catchUp(); });
    window.addEventListener('popstate', () => { closeDrawers(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheet(); closeDrawers(); $('#lightbox').hidden = true; } });
  }

  /* ---------------- 첨부 메뉴 ---------------- */
  function openAttachMenu() {
    if (!state.room) { toast('먼저 회의실을 선택해 주세요.'); return; }
    const body = openSheet(
      '<h3 class="modal-title">첨부</h3>' +
      '<div class="menu-list">' +
      '<button class="menu-item" id="at-photo"><span class="mi-ico">📷</span><span>사진 보내기<span class="mi-sub">큰 사진은 자동으로 압축됩니다</span></span></button>' +
      '<button class="menu-item" id="at-emoji"><span class="mi-ico">😊</span><span>이모지</span></button>' +
      '</div>'
    );
    body.querySelector('#at-photo').addEventListener('click', () => { closeSheet(); $('#file-input').click(); });
    body.querySelector('#at-emoji').addEventListener('click', () => {
      closeSheet();
      const p = $('#emoji-panel');
      p.hidden = !p.hidden;
      if (!p.hidden) $('#msg-input').focus();
    });
  }

  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });
  async function onInstall() {
    if (installPrompt) {
      installPrompt.prompt();
      try { await installPrompt.userChoice; } catch (e) {}
      installPrompt = null;
      return;
    }
    toast('브라우저 메뉴 → “홈 화면에 추가”로 설치할 수 있습니다.');
  }

  /* =========================================================
   *  부팅
   * =======================================================*/
  async function loadRoomsWithRetry() {
    // OAuth 리디렉션 직후 첫 로딩에서 세션 적용이 늦어 빈 목록이 뜨는 경우를 보정
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await loadRooms();
        if (state.rooms.length) return;
      } catch (e) {
        if (attempt === 2) throw e;
      }
      await new Promise((r) => setTimeout(r, 700));
    }
  }

  async function boot() {
    bind();
    bindAuthUI();

    const authed = await ensureOwnerSession();
    if (!authed) {
      setConn('off');
      return;
    }

    try { await loadRoomsWithRetry(); } catch (e) { toast('회의실 목록을 불러오지 못했습니다: ' + (e.message || e)); }

    const params = new URLSearchParams(location.search);
    const rid = (params.get('room') || '').trim().toLowerCase();
    const target = rid || store.get(LS.room, '');

    if (target && state.rooms.some((r) => r.id === target)) {
      await selectRoom(target);
    } else if (!rid && state.rooms.length) {
      await selectRoom(state.rooms[0].id);
    } else if (state.rooms.length) {
      await selectRoom(state.rooms[0].id);
    } else {
      $('#msg-list').innerHTML = '<div class="empty-hint">아직 회의실이 없습니다.\n왼쪽 ＋ 버튼으로 첫 회의실을 만들면 오른쪽에서 AI를 초대할 수 있습니다.</div>';
      renderRight();
    }

    if (rid && !state.rooms.some((r) => r.id === rid)) {
      toast('초대 링크의 회의실을 찾지 못했습니다.');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
