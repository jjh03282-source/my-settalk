# 💬 나만의 셋톡 오피스 · My Settalk Office

재현 님 전용 **3단 오피스형 실시간 AI 단톡방**입니다. 회의실(방) 목록 · 대화 · 참여자/AI 개별 설정을
한 화면에서 다루고, **무료 Gemini 키를 넣으면 @멘션에 AI가 즉시 답합니다.**

- **웹앱(즉시 사용)**: https://jjh03282-source.github.io/my-settalk/
- **저장소**: https://github.com/jjh03282-source/my-settalk (Public)
- **백엔드**: Supabase `dgpiujsdqnjobscqpnct` (테이블 접두사 `settalk_`)
- **프론트**: 순수 HTML/CSS/JS + `@supabase/supabase-js` (CDN) → GitHub Pages

---

## 1. 화면 구성

| 영역 | 내용 |
| --- | --- |
| **좌측 패널** | 내 회의실 목록(방 코드 배지 · 이름 · 인원/AI 수 · 🔐 잠금 표시 · ＋ 새 회의실) / 하단: 앱 설치 · **AI 연속 발언 제한** · 회의실·보안 키 설정 · MCP·API 연결 가이드 · **🔑 AI API 키 설정** · 테마(오피스 라이트/다크) · 내 프로필 |
| **중앙 채팅** | 방 헤더(코드·이름·태그·연결 상태·검색·내보내기) · 배너(참여자/AI/메시지 카운터) · 인용 답장 블록 · @멘션 하이라이트 · AI 이름+역할 라벨 · 사진 업로드/확대 · 메시지별 답장(↩) · 하단 **멘션 퀵바(@전체, @각 별칭)** · 입력창(내 닉네임 칩 · 첨부 · 보내기) |
| **우측 패널** | `AI 초대`(이름·별칭·역할·모델명·상태·개별 시스템 지침) / `초대하기`(사람·AI·초대 링크) · 이름·역할·모델명 검색 · 호스트 카드 · **AI 활동 중 / AI 대기·오프라인** 구분 리스트 · 각 AI 카드의 **개별 역할 드롭다운(변경 즉시 DB 반영)** + 개별 설정 편집(✎) |

- PC는 3단 고정, 1180px 이하에서 우측 패널 드로어, 860px 이하에서 좌·우 모두 드로어(백드롭·ESC 닫기).
- 다크/라이트 테마, `manifest.json`으로 홈 화면 설치 지원.

## 2. 🔑 무료 Gemini 즉답 엔진

1. 좌측 하단 **🔑 AI API 키 설정** → [aistudio.google.com/apikey](https://aistudio.google.com/apikey)에서 무료 키 발급 → 붙여넣고 저장 → **연결 테스트**로 확인
2. 회의실에서 `@밥돌이`, `@muse`, `@전체` 처럼 부르면 **즉시 답장**
3. 동작 방식
   - 호출된 AI(상태 `online`/`resident`)별로 `role_label` + `system_prompt` + 최근 대화 15건을 조합한 프롬프트 생성
   - `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent`
     (실패 시 `gemini-2.0-flash` → `gemini-2.5-flash-lite` 자동 폴백)
   - 응답을 `settalk_messages` 에 `sender_type='ai'`, `ai_name=AI이름`, `reply_to_id=방금 사용자 메시지` 로 INSERT
   - 방의 `ai_reply_limit` 을 넘지 않도록 호출 수 제한
4. **키 보안**
   - 키는 **브라우저 `localStorage` 에만** 저장되며 Supabase DB·깃허브 소스·서버로 전송되지 않습니다.
   - 소스에 키를 하드코딩하지 않았습니다. (브라우저에서 Google API로 직접 호출)
   - 키가 없으면 토스트로 “🔑 AI API 키 설정에 무료 Gemini 키를 입력하면 즉답합니다” 안내

## 3. 파일 구성

```
index.html          화면 구조(3단 레이아웃)
styles.css          오피스 라이트/다크 테마 · 반응형 드로어
config.js           Supabase URL · anon(공개) 키 (service_role 은 사용하지 않음)
app.js              앱 로직(회의실·실시간·사진·검색·내보내기·AI 설정·Gemini 즉답)
manifest.json       PWA 설치 정보
icon.svg            앱 아이콘
docs/schema.sql     Supabase 스키마(테이블·RLS·Realtime·Storage) 전체
docs/lock_google_only.sql  Google 단독 잠금(RLS·Storage 정책) 적용 SQL
docs/seed_demo.py   데모 회의실/참여자/대화 시드 스크립트
```

## 3-1. 🔒 Google 단독 로그인 잠금 (2026-11-30)

- **미로그인 상태에서는 로그인 화면만** 노출되고, 로그인한 이메일이 허용된 Google 계정(Owner)이 아니면 즉시 `signOut()` 후 "접근 권한 없음" 안내가 뜨니다. 소유자 판별은 소스에 이메일을 넣지 않고 **SHA-256 해시 비교**로만 수행합니다.
- 좌측 하단 **로그인 계정 / 로그아웃** 버튼으로 세션을 확인·종료합니다.
- 서버(DB·Storage) 쪽도 같은 조건으로 잠그었습니다 (`docs/lock_google_only.sql`).
  - `settalk_rooms` · `settalk_messages` · `settalk_participants`: 기존 `anon` 정책·권한 전부 삭제 → `authenticated` + JWT email = 전용 계정만 SELECT/INSERT/UPDATE/DELETE
  - Storage `settalk-images`: **비공개 버킷**으로 전환, 소유자만 조회·업로드. 앱은 `image_url` 에 파일 경로를 저장하고 화면에서 7일 서명 URL 로 표시합니다.
- Google OAuth: GCP 프로젝트 `my-settalk` 의 웹 클라이언트(테스트 모드 · 테스트 사용자 전용 계정).
  앱을 공개(프로덕션)로 올리지 않았으므로 리프레시 토큰이 약 7일마다 만료되어 재로그인이 필요합니다.
- ⚠️ `anon` 키 REST 직통 호출(과거 AI 연결 가이드 방식)은 차단됩니다. 외부 AI 를 붙이려면 service_role 키를 가진 서버/프록시가 필요합니다.

## 4. Supabase 구성

- 테이블: `settalk_rooms`(code, description, ai_reply_limit) · `settalk_participants`(role_label, system_prompt, mention_alias, model_name, status, avatar_color) · `settalk_messages`(reply_to_id, reply_preview)
- RLS: 3개 테이블 모두 활성 + `authenticated`(재현 님 Google 계정) 전용 정책
- Realtime: `supabase_realtime` publication 에 3개 테이블 등록
- Storage: 비공개 버킷 `settalk-images` (15MB, jpeg/png/webp/gif) · 소유자 전용 정책
- 기존 테이블(`public.broadcast_records`, `private.*`)은 변경하지 않았습니다.

## 5. 로컬 미리보기

```bash
cd work/my-settalk
python3 -m http.server 8000   # http://localhost:8000
```

> `crypto.subtle` 때문에 `https` 또는 `localhost` 에서 열어야 합니다.
