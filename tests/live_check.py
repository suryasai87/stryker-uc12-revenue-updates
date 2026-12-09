"""Live API check against the deployed app: every GET the UI calls answers 200 with real data (source ≠ synthetic).

    scripts/py.sh python tests/live_check.py
"""
from __future__ import annotations

import json
import subprocess
import sys
import urllib.request

URL = "https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com"


def main() -> None:
    tok = json.loads(subprocess.check_output(["databricks", "auth", "token", "--profile", "fevm-serverless-stable-bico5u-oauth",
                                              "-o", "json"]))["access_token"]

    def get(path: str, raw: bool = False, view_as: str | None = None):
        h = {"Authorization": f"Bearer {tok}"}
        if view_as:
            h["X-View-As"] = view_as
        with urllib.request.urlopen(urllib.request.Request(URL + path, headers=h), timeout=120) as r:  # noqa: S310
            body = r.read()
            return r.status, (body if raw else json.loads(body))

    fails = 0

    def check(path, view_as=None):
        nonlocal fails
        code, b = get(path, view_as=view_as)
        src = b.get("source") if isinstance(b, dict) else None
        ok = code == 200 and (src is None or src != "synthetic") and (src is None or b.get("data") is not None)
        fails += not ok
        size = len(json.dumps(b.get("data") if isinstance(b, dict) and "data" in b else b))
        print(f"{'PASS' if ok else 'FAIL'} {code} {src or '-':9} {path}{'  as ' + view_as if view_as else ''}  ({size} bytes)")
        return b

    code, html = get("/", raw=True)
    print(f"{'PASS' if code == 200 and b'<div id=' in html else 'FAIL'} {code} html      /")
    check("/api/health")
    check("/api/me")
    cur = check("/api/digests/current")["data"]
    lst = check("/api/digests")["data"]
    check(f"/api/digests/{lst[-1]['digest_id']}")
    gid = cur["sections"]["top"]["APAC"][0]["golden_channel_id"]
    check(f"/api/channels/{gid}")
    items = check("/api/watch-items")["data"]
    check(f"/api/watch-items/{items[0]['item_id']}/events")
    check("/api/chat/suggestions")
    threads = check("/api/chat/threads")["data"]
    if threads:
        msgs = check(f"/api/chat/threads/{threads[0]['thread_id']}")["data"]
        check(f"/api/chat/messages/{msgs[-1]['message_id']}")
    check("/api/mapping")
    for p in ("/api/mapping/export.csv", "/api/mapping/export.md"):
        code, body = get(p, raw=True)
        ok = code == 200 and b"M-NS-01" in body
        fails += not ok
        print(f"{'PASS' if ok else 'FAIL'} {code} file      {p} ({len(body)} bytes)")
    pipes = check("/api/pipelines")["data"]
    check(f"/api/pipelines/runs/{pipes['runs'][0]['run_id']}")
    check("/api/alerting")
    check("/api/alerting/history")
    box = check("/api/outbox")["data"]
    check(f"/api/outbox/{box[0]['message_id']}")
    check("/api/data-model")
    check("/api/platform/resources")
    check("/api/admin/grants")
    check("/api/admin/audit")
    check("/api/digests/current", view_as="REGIONAL_LEAD:APAC")
    print(f"\n{'ALL PASS' if not fails else f'{fails} FAILED'}")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
