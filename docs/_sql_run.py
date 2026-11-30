"""Supabase Management API로 SQL 실행 (임시 도구). 사용 후 삭제."""
import json, sys, os, urllib.request, urllib.error

PROJECT = "dgpiujsdqnjobscqpnct"
tok = os.environ["SBTOK"]
sql = sys.stdin.read()
req = urllib.request.Request(
    f"https://api.supabase.com/v1/projects/{PROJECT}/database/query",
    data=json.dumps({"query": sql}).encode(),
    headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"},
    method="POST",
)
try:
    r = urllib.request.urlopen(req, timeout=60)
    print(r.read().decode())
except urllib.error.HTTPError as e:
    print("HTTP", e.code, e.read().decode())
