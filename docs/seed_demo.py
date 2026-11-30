import json, urllib.request, urllib.error, time, sys

URL = "https://dgpiujsdqnjobscqpnct.supabase.co"
KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRncGl1anNkcW5qb2JzY3FwbmN0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODU5MzY2NzEsImV4cCI6MjEwMTUxMjY3MX0.TXUFDum5EoVQnap7wG9McPNVp0SGrDlzn00YNDhiWpg"

def req(method, path, body=None, prefer=None):
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    r = urllib.request.Request(URL + path, data=data, method=method)
    r.add_header("apikey", KEY)
    r.add_header("Authorization", "Bearer " + KEY)
    r.add_header("Content-Type", "application/json")
    if prefer:
        r.add_header("Prefer", prefer)
    try:
        with urllib.request.urlopen(r) as resp:
            raw = resp.read().decode()
            return resp.status, (json.loads(raw) if raw.strip() else None)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

# 1) 방 정리: 기존 테스트방을 HQ-01 로 승격, 데모 회의실 3개 구성
rooms = [
    dict(id="32mzk6", code="HQ-01", name="국내DT 종합상황실", description="종합", ai_reply_limit=15),
]
print(req("PATCH", "/rest/v1/settalk_rooms?id=eq.32mzk6", rooms[0], "return=representation"))

new_rooms = [
    dict(code="MKT-02", name="마케팅 협업실", description="마케팅", created_by="재현", ai_reply_limit=10),
    dict(code="OPS-03", name="운영 지원실", description="운영", created_by="재현", ai_reply_limit=8),
]
for nr in new_rooms:
    # 이미 같은 코드가 있으면 건너뜀
    st, ex = req("GET", "/rest/v1/settalk_rooms?select=id&code=eq." + nr["code"])
    if isinstance(ex, list) and ex:
        print("skip", nr["code"], ex)
        continue
    rid = nr["code"].lower().replace("-", "")[:6]
    body = dict(id=rid, **nr)
    print(rid, req("POST", "/rest/v1/settalk_rooms", body, "return=representation"))

# 2) 참여자 (사람 + AI)
parts = [
    # HQ-01
    dict(room_id="32mzk6", name="재현", role="user", mention_alias="jh", status="online"),
    dict(room_id="32mzk6", name="김선임", role="user", mention_alias="kim", status="online"),
    dict(room_id="32mzk6", name="박매니저", role="user", mention_alias="park", status="online"),
    dict(room_id="32mzk6", name="밥돌이", role="ai", role_label="비서·일정·에이전트 대행",
         mention_alias="밥돌이", model_name="Bob (Pickle)", status="online",
         system_prompt="너는 재현 님의 개인 비서다. 일정·할 일·브리핑을 3줄 이내로 정리하고, 마감은 표로 보여준다.",
         avatar_color="#f59e0b"),
    dict(room_id="32mzk6", name="Muse", role="ai", role_label="기획·일정·우선순위",
         mention_alias="muse", model_name="Muse Model", status="online",
         system_prompt="기획·우선순위 담당. 회의 안건을 3단계로 쪼개고 결정권자를 명시한다.",
         avatar_color="#6366f1"),
    dict(room_id="32mzk6", name="Pickle2", role="ai", role_label="리서치·자료조사",
         mention_alias="pickle2", model_name="Pickle AI", status="online",
         system_prompt="자료조사 담당. 출처 링크를 반드시 붙인다.", avatar_color="#0ea5e9"),
    dict(room_id="32mzk6", name="제미나", role="ai", role_label="분석·데이터",
         mention_alias="gemina", model_name="Gemini Pro", status="away",
         system_prompt="데이터 분석 담당. 수치는 단위와 기준일을 함께 적는다.", avatar_color="#10b981"),
    dict(room_id="32mzk6", name="Polly", role="ai", role_label="디자인·UIUX",
         mention_alias="polly", model_name="Polly AI", status="offline",
         system_prompt="UI/UX 담당. 모바일 우선으로 제안한다.", avatar_color="#ec4899"),
    # 다른 방
    dict(room_id="mkt02", name="재현", role="user", mention_alias="jh", status="online"),
    dict(room_id="mkt02", name="Cue", role="ai", role_label="마케팅·카피·그로스",
         mention_alias="cue", model_name="Cue by Monus", status="online", avatar_color="#a855f7"),
    dict(room_id="ops03", name="재현", role="user", mention_alias="jh", status="online"),
    dict(room_id="ops03", name="Instinct", role="ai", role_label="운영·모니터링",
         mention_alias="instinct", model_name="Instinct AI", status="online", avatar_color="#14b8a6"),
]
print(req("POST", "/rest/v1/settalk_participants?on_conflict=room_id,name", parts, "return=representation,resolution=merge-duplicates"))

# 3) 대화 시드 (HQ-01)
def ts(min_ago):
    return time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - min_ago * 60))

def msg(room, sender, stype, content, min_ago, ai=None, reply_to=None, preview=None):
    st, res = req("POST", "/rest/v1/settalk_messages",
                  dict(room_id=room, sender_name=sender, sender_type=stype, ai_name=ai,
                       content=content, created_at=ts(min_ago),
                       reply_to_id=reply_to, reply_preview=preview),
                  "return=representation")
    if isinstance(res, list) and res:
        return res[0]["id"]
    print("MSG FAIL", st, res)
    return None

m1 = msg("32mzk6", "재현", "user",
         "12월 1주 원콜 4종(세팅완료·8VSB 배너·배너/편성표 감지·QR 검증) 마감이 내일 오전입니다.\n@all 각 담당 준비 상황과 막힌 부분만 짧게 공유해 주세요.",
         42)
m2 = msg("32mzk6", "밥돌이", "ai",
         "네, 바로 정리해서 올립니다.\n· 세팅완료: 4종 중 3종 완료, QR 검증만 남음\n· 8VSB 배너: 2차안 오늘 18시까지 공유\n· 편성표 감지: 스크립트 오탐 1건 수정 중\n\n@재현 마감 전에 QR만 먼저 볼까요?",
         40, ai="밥돌이", reply_to=m1, preview="재현: 12월 1주 원콜 4종 마감이 내일 오전입니다.")
m3 = msg("32mzk6", "Muse", "ai",
         "일정 기준으로 재정렬했습니다.\n1) 15:00 QR 검증 (담당 김선임)\n2) 16:30 8VSB 2차안 리뷰\n3) 18:00 편성표 감지 재테스트\n\n결정 필요한 건 \"2차안 승인자\" 하나입니다. @재현 님이 최종 승인하시면 됩니다.",
         38, ai="Muse", reply_to=m1, preview="재현: @all 각 담당 준비 상황 공유해 주세요.")
m4 = msg("32mzk6", "Pickle2", "ai",
         "리서치 결과 공유합니다. 경쟁사 3곳의 배너 노출 패턴을 비교했고, 우리 2차안이 노출 시간대 커버리지가 12% 높습니다.\n자료: https://example.com/report/banner-q4 (요약 3장)",
         35, ai="Pickle2")
m5 = msg("32mzk6", "제미나", "ai",
         "데이터로 보면 QR 검증 실패율이 지난주 4.1% → 이번주 1.8%로 떨어졌습니다. 다만 iOS 인앱 브라우저에서만 3.2%로 아직 높습니다. (기준일 11/29, 표본 1,240건)",
         31, ai="제미나")
m6 = msg("32mzk6", "김선임", "user",
         "@밥돌이 QR 검증 체크리스트 오늘 15시에 다시 돌려도 될까요?",
         26)
m7 = msg("32mzk6", "밥돌이", "ai",
         "네, 15시에 실행하겠습니다. 실행 전 체크리스트 4개 항목만 확인 부탁드립니다.\n1) 테스트 계정 권한 2) iOS 인앱 브라우저 3) 카메라 권한 4) 결과 로그 저장 경로",
         25, ai="밥돌이", reply_to=m6, preview="김선임: QR 검증 체크리스트 오늘 15시에 다시 돌려도 될까요?")
m8 = msg("32mzk6", "재현", "user",
         "좋아요. 2차안은 제가 16:30에 승인하겠습니다. @Polly 모바일 배너 사이즈 시안도 같이 봐주세요.",
         18)
m9 = msg("32mzk6", "Polly", "ai",
         "모바일 우선으로 3안 정리했습니다. 360px 기준 상단 1/4 노출, 닫기 버튼 44px 확보가 핵심입니다. 시안은 오프라인 상태에서 복귀 후 첨부하겠습니다.",
         12, ai="Polly", reply_to=m8, preview="재현: 2차안은 제가 16:30에 승인하겠습니다.")
m10 = msg("32mzk6", "박매니저", "user",
         "확인했습니다. 저는 18시 재테스트 로그 정리해서 올리겠습니다.",
          6)

# 다른 방 짧은 대화
msg("mkt02", "재현", "user", "이번 주 캠페인 카피 3안 비교 부탁드립니다. @cue", 90)
msg("mkt02", "Cue", "ai", "3안 정리했습니다. ①짧게 ②혜택 강조 ③후기형 — 전환은 ②가 가장 좋았습니다.", 88, ai="Cue")
msg("ops03", "재현", "user", "야간 모니터링 알림 임계값 조정 건 확인 부탁해요.", 200)
msg("ops03", "Instinct", "ai", "임계값 3구간으로 나눠 제안합니다. 오탐 42% 감소 예상입니다.", 198, ai="Instinct")
print("seed done")
