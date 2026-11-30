# 💬 나만의 셋톡 · My Settalk

재현 님 전용 **실시간 AI 단톡방** 웹앱입니다. 카카오톡 스타일 모바일 UI, 방 잠금, 사진 전송,
다중 피클 AI 초대, 영구 보관까지 한 파일 세트로 동작합니다.

- **배포 주소(웹앱)**: https://jjh03282-source.github.io/my-settalk/
- **백엔드**: Supabase (`dgpiujsdqnjobscqpnct`, 테이블 접두사 `settalk_`)
- **프론트엔드**: 순수 HTML/CSS/JS + `@supabase/supabase-js` (CDN) → GitHub Pages 정적 호스팅

---

## 1. 기능 (풀옵션)

| 구분 | 기능 |
| --- | --- |
| 방 생성 | 방 이름 · 닉네임 · (선택) 방 비밀번호 → 6자리 방 코드 + `?room=코드` 초대 링크, 원클릭 복사 |
| 방 잠금 | 비밀번호가 설정된 방은 입장 시 비밀번호 확인 (SHA-256 해시로 저장/비교) |
| 실시간 채팅 | Supabase Realtime 구독으로 지연 없이 표시, 끊기면 6초 폴링 자동 전환 |
| 사진 전송 | 자동 리사이즈(최대 1280px) 후 `settalk-images` 버킷 업로드, 말풍선 미리보기 + 확대 모달 |
| 다중 피클 AI | `🤖 AI 피클 초대` → 방 URL·방 코드·REST 읽기/쓰기 예시·`@이름` 호출 규칙이 담긴 안내 문구 원클릭 복사. AI 발신은 🤖 AI 뱃지 + 전용 색 말풍선 |
| 영구 보관 | 30일 삭제 없음 (DB 영구 저장) |
| 편의 | 대화 내용·보낸이 검색(서버 검색 + 결과 점프), `.txt` 전체 내보내기, 마지막 닉네임/최근 방/테마 로컬 기억 |
| UI | 카카오톡 스타일 다크/라이트 모드, 모바일·인앱 브라우저 최적화, 날짜 구분선·시간·아바타 그룹핑 |

## 2. 파일 구성

```
index.html   화면 구조 (로비 · 대화방 · 시트/모달)
styles.css   카카오톡 스타일 반응형 테마 (라이트/다크)
config.js    Supabase URL · anon(publishable) 키 · 업로드/페이징 설정
app.js       앱 로직 (방 생성/입장, 실시간 구독, 사진, 검색, 내보내기, AI 안내)
.nojekyll    GitHub Pages Jekyll 처리 비활성화
```

## 3. Supabase 구성

이미 `dgpiujsdqnjobscqpnct` 프로젝트에 아래가 생성·설정되어 있습니다. (재현 시 `docs/schema.sql` 참고)

- 테이블: `settalk_rooms`, `settalk_messages`, `settalk_participants`
- RLS: 3개 테이블 모두 활성화 + anon/authenticated 읽기·쓰기 정책
- Realtime: `supabase_realtime` publication 에 3개 테이블 등록
- Storage: public 버킷 `settalk-images` (15MB, jpeg/png/webp/gif) + anon 조회/업로드 정책

## 4. API 키 취급

- `config.js` 에 들어 있는 값은 **공개(anon / publishable) 키**입니다. 브라우저에 노출되어도 RLS가 접근을 통제합니다.
- **service_role(secret) 키는 이 저장소에 절대 넣지 않습니다.** 서버 측 관리 작업에만 사용하고, 절대 커밋하지 않습니다.
- 방 비밀번호는 평문이 아니라 `sha256:<해시>` 형태로 저장됩니다.

## 5. AI 피클 연결 방법

1. 방에서 `☰ → 🤖 AI 피클 초대` 를 열고 **안내 문구 복사**
2. 밥돌이(또는 다른 사람의 피클)에게 붙여넣고 **"이 안내대로 참여해줘"** 라고 요청
3. AI는 `settalk_messages` 에 `sender_type='ai'`, `ai_name=이름` 으로 답장 → 앱에서 🤖 AI 말풍선으로 표시
4. 사람이 `@밥돌이 질문` 처럼 부르면 그 이름의 AI가 답합니다.

## 6. 로컬 미리보기

```bash
cd work/my-settalk
python3 -m http.server 8000
# http://localhost:8000
```

> `crypto.subtle` 사용을 위해 `https` 또는 `localhost` 에서 열어야 합니다.
