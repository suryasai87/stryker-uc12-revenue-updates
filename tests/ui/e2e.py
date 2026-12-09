"""Playwright smoke + workflows against the DEPLOYED app (bearer from the OAuth profile, added only for the app host).

    uv run --with playwright --index-url https://pypi-proxy.dev.databricks.com/simple/ python tests/ui/e2e.py [--run-job] [--agent]

1. every page renders (no app console errors / page errors), screenshots → docs/screenshots/
2. triage workflow: acknowledge a watch item in the channel drawer → event row verified through the API
3. chat: a Genie question answered with rows
4. (--agent) Explain with AI on a tracked item; confirm the proposal when one is made
5. (--run-job) Run now from the Pipelines page → digest published → Teams card in the outbox
6. View-as Regional Lead APAC → filtered digest
Exit code 1 on any failure.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote, urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
SHOTS = ROOT / "docs" / "screenshots"
URL = "https://stryker-uc12-revenue-updates-7474646946702553.aws.databricksapps.com"
PAGES = [("01-how-it-works", "/", "How It Works"), ("02-weekly-update", "/weekly", "Top 10"),
         ("03-digest-history", "/history", "history"), ("05-chat", "/chat", "Threads"), ("06-mapping", "/mapping", "M-NS-01"),
         ("07-pipelines", "/pipelines", "stryker-uc12-revenue-updates-weekly"), ("08-alerting", "/alerting", "Outbox"),
         ("09-data-model", "/data-model", "Architecture"), ("10-admin", "/admin", "Grant")]
results: list[tuple[str, bool, str]] = []


def token() -> str:
    out = subprocess.check_output(["databricks", "auth", "token", "--profile", "fevm-serverless-stable-bico5u-oauth", "-o", "json"])
    return json.loads(out)["access_token"]


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=URL)
    ap.add_argument("--run-job", action="store_true")
    ap.add_argument("--agent", action="store_true")
    a = ap.parse_args()
    SHOTS.mkdir(parents=True, exist_ok=True)
    bearer = token()
    host = urlparse(a.url).netloc
    auth = {"Authorization": f"Bearer {bearer}"}

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        ctx = browser.new_context(viewport={"width": 1600, "height": 1000})

        def route(r):
            if urlparse(r.request.url).netloc == host:
                r.continue_(headers={**r.request.headers, **auth})
            else:
                r.continue_()
        ctx.route("**/*", route)
        errors: list[str] = []

        def watch_page(p):
            p.on("console", lambda m: errors.append(f"{p.url} console: {m.text}") if m.type == "error"
                 and (not m.location.get("url") or urlparse(m.location.get("url", "")).netloc == host) else None)
            p.on("pageerror", lambda e: errors.append(f"{p.url} pageerror: {e}"))
            return p

        api = lambda path: ctx.request.get(a.url + path, headers=auth).json()  # noqa: E731
        page = watch_page(ctx.new_page())
        page.goto(a.url + "/", wait_until="domcontentloaded")
        page.evaluate("localStorage.removeItem('uc12.viewAs')")

        # 1 · every page renders
        for name, path, text in PAGES:
            n0 = len(errors)
            page.goto(a.url + path, wait_until="domcontentloaded")
            try:
                page.get_by_text(text, exact=False).first.wait_for(timeout=45_000)
                page.wait_for_timeout(1500)
                ok = True
            except Exception as exc:  # noqa: BLE001
                ok = False
                text = f"{text!r} not found: {exc}"
            pill = page.locator("[data-testid=source-pill]").first
            src = pill.get_attribute("data-source") if pill.count() else "n/a"
            page.screenshot(path=str(SHOTS / f"{name}.png"))
            check(f"page {path} renders", ok and len(errors) == n0, f"source={src}" + (f" errors={errors[n0:]}" if len(errors) > n0 else ""))
        digests = api("/api/digests")["data"] or []
        if digests:
            page.goto(a.url + f"/history/{digests[-1]['digest_id']}", wait_until="domcontentloaded")
            page.get_by_text("Week-over-week", exact=False).first.wait_for(timeout=45_000)
            page.wait_for_timeout(1200)
            page.screenshot(path=str(SHOTS / "04-digest-history-detail.png"))
            check("history detail renders", True, digests[-1]["iso_week"])

        # 2 · triage workflow in the channel drawer
        cur = api("/api/digests/current")["data"]
        target = next((i for i in cur["sections"]["zero_negative"] + cur["sections"]["contracts"]
                       if i.get("watch_item_id") and i.get("watch_status") in ("NEW", "ESCALATED")), None)
        if target:
            page.goto(a.url + "/weekly", wait_until="domcontentloaded")
            table = "zero-negative-table" if target["section"] == "ZERO_NEGATIVE" else "contracts-table"
            page.locator(f"[data-testid={table}] [data-testid=data-row]", has_text=target["channel_name"]).first.click()
            card = page.locator(f"[data-testid=watch-item]").first
            card.wait_for(timeout=60_000)
            page.wait_for_timeout(800)
            page.screenshot(path=str(SHOTS / "11-channel-drawer.png"))
            card.locator("[data-testid=action-ACKNOWLEDGE]").click()
            reason = page.locator("[data-testid=reason-input]")
            if reason.count():
                reason.fill("Reviewed in the weekly update walkthrough")
            page.locator("[data-testid=action-submit]").click()
            page.locator("[data-testid=watch-item][data-status=ACKNOWLEDGED]").first.wait_for(timeout=30_000)
            ev = api(f"/api/watch-items/{target['watch_item_id']}/events")["data"]
            ok = any(e["event_type"] == "ACKNOWLEDGED" for e in ev)
            check("triage: acknowledge in drawer → event row in Lakebase", ok, f"{target['channel_name']} events={[e['event_type'] for e in ev][:4]}")
            page.screenshot(path=str(SHOTS / "12-triage-acknowledged.png"))
            if a.agent:
                page.locator("[data-testid=explain-button]").click()
                try:
                    page.locator("[data-testid=agent-result]").wait_for(timeout=240_000)
                    page.wait_for_timeout(800)
                    page.screenshot(path=str(SHOTS / "13-explain-with-ai.png"))
                    chips = page.locator("[data-testid=evidence-chip]").count()
                    check("agent: grounded explanation", chips > 0, f"evidence chips={chips}")
                    if page.locator("[data-testid=confirm-proposal]").count():
                        page.locator("[data-testid=confirm-proposal]").click()
                        page.locator("[data-testid=proposal-confirmed]").wait_for(timeout=30_000)
                        check("agent: proposal confirmed through the governed write path", True)
                except Exception as exc:  # noqa: BLE001
                    check("agent: grounded explanation", False, str(exc)[:200])
            page.keyboard.press("Escape")
        else:
            check("triage: open watch item available", False, "no NEW/ESCALATED zero/contract item in the current digest")

        # 3 · chat with rows
        q = "Who are the top 10 selling channels in APAC by rolling net revenue?"
        page.goto(a.url + f"/chat?q={quote(q)}", wait_until="domcontentloaded")
        try:
            page.locator("[data-testid=chat-message][data-status=COMPLETED]").last.wait_for(timeout=240_000)
            rows = page.locator("[data-testid=chat-row]").count()
            src = page.locator("[data-testid=chat-source]").last.get_attribute("data-source")
            page.wait_for_timeout(800)
            page.screenshot(path=str(SHOTS / "14-chat-answer.png"))
            check("chat: Genie answer with non-empty rows", rows > 0, f"rows={rows} source={src}")
        except Exception as exc:  # noqa: BLE001
            page.screenshot(path=str(SHOTS / "14-chat-answer.png"))
            check("chat: Genie answer with non-empty rows", False, str(exc)[:200])

        # 5 · Run now from the app → digest + Teams card
        if a.run_job:
            before = {d["digest_id"] for d in api("/api/digests")["data"] or []}
            page.goto(a.url + "/pipelines", wait_until="domcontentloaded")
            page.locator("[data-testid=run-now-button]").wait_for(timeout=45_000)
            page.locator("[data-testid=run-now-button]").click()
            page.locator("[data-testid=run-progress]").wait_for(timeout=60_000)
            page.screenshot(path=str(SHOTS / "15-run-now-started.png"))
            try:
                page.locator("[data-testid=digest-published]").wait_for(timeout=1_200_000)
                page.screenshot(path=str(SHOTS / "16-run-now-published.png"))
                after = api("/api/digests")["data"]
                new = [d for d in after if d["digest_id"] not in before]
                ok = bool(new) and new[0]["trigger"] == "APP_RUN_NOW"
                check("run now: job run from the app published a digest", ok, f"{[(d['digest_id'], d['trigger']) for d in new]}")
                msgs = api("/api/outbox?kind=WEEKLY_DIGEST&channel=teams")["data"]
                card_msg = next((m for m in msgs if new and m["digest_id"] == new[0]["digest_id"]), None)
                check("run now: Teams card in the outbox", card_msg is not None, f"{card_msg and (card_msg['message_id'], card_msg['status'])}")
            except Exception as exc:  # noqa: BLE001
                page.screenshot(path=str(SHOTS / "16-run-now-published.png"))
                check("run now: job run from the app published a digest", False, str(exc)[:300])

        # the latest weekly Teams card rendered from the outbox, as Teams would show it
        page.goto(a.url + "/alerting", wait_until="domcontentloaded")
        try:
            page.locator("[data-testid=outbox-kind]").select_option("WEEKLY_DIGEST", timeout=45_000)
            page.locator("[data-testid=outbox-channel]").select_option("teams")
            page.locator("[data-testid=outbox-table] [data-testid=data-row]").first.click(timeout=45_000)
            page.locator("[data-testid=outbox-detail] [data-testid=ac-factset]").first.wait_for(timeout=45_000)
            page.locator("[data-testid=outbox-detail]").scroll_into_view_if_needed()
            page.wait_for_timeout(1000)
            page.screenshot(path=str(SHOTS / "17-teams-card-outbox.png"))
            blocks = page.locator("[data-testid=outbox-detail] [data-testid=ac-textblock]").count()
            check("outbox: Teams Adaptive Card renders in-app", blocks > 5, f"text blocks={blocks}")
        except Exception as exc:  # noqa: BLE001
            check("outbox: Teams Adaptive Card renders in-app", False, str(exc)[:200])

        # governed configuration: edit an alert rule with a reason → change-history row
        rules = api("/api/alerting")["data"]["rules"]
        zr = next(r for r in rules if r["rule_id"] == "ACTIVE_ZERO_SALES")
        new_sla = "120" if zr["ack_sla_hours"] != 120 else "168"
        page.goto(a.url + "/alerting", wait_until="domcontentloaded")
        try:
            page.locator("[data-testid=edit-rule-ACTIVE_ZERO_SALES]").click(timeout=45_000)
            page.locator("[data-testid=rule-sla]").fill(new_sla)
            page.locator("[data-testid=rule-reason]").fill("Weekly cadence review: zero-sales follow-up within 5 days")
            page.locator("[data-testid=rule-save]").click()
            page.wait_for_timeout(2500)
            hist = api("/api/alerting/history")["data"]
            ok = any(h["key"] == "ACTIVE_ZERO_SALES" and str(h["new_value"].get("ack_sla_hours")) == new_sla for h in hist)
            check("governance: rule edit with reason → rule_change row", ok, f"ack_sla_hours → {new_sla}")
        except Exception as exc:  # noqa: BLE001
            check("governance: rule edit with reason → rule_change row", False, str(exc)[:200])

        # admin: grant a role in-app → audited
        page.goto(a.url + "/admin", wait_until="domcontentloaded")
        persona = "regional.lead.apac@example.com"
        try:
            if not any(g["email"] == persona for g in api("/api/admin/grants")["data"]):
                page.locator("[data-testid=grant-email]").fill(persona, timeout=45_000)
                page.locator("[data-testid=grant-role]").select_option("REGIONAL_LEAD")
                page.locator("[data-testid=grant-region]").select_option("APAC")
                page.locator("[data-testid=grant-reason]").fill("APAC sales leadership pilot user")
                page.locator("[data-testid=grant-submit]").click()
                page.wait_for_timeout(2500)
            audit = api("/api/admin/audit")["data"]
            check("admin: role grant → access_audit row", any(x["target_email"] == persona and x["action"] == "GRANT" for x in audit))
            page.screenshot(path=str(SHOTS / "10-admin.png"))
        except Exception as exc:  # noqa: BLE001
            check("admin: role grant → access_audit row", False, str(exc)[:200])

        # 6 · view-as Regional Lead APAC
        page.goto(a.url + "/weekly", wait_until="domcontentloaded")
        page.evaluate("localStorage.setItem('uc12.viewAs', 'REGIONAL_LEAD:APAC')")
        page.reload(wait_until="domcontentloaded")
        try:
            page.locator("[data-testid=view-note]").wait_for(timeout=45_000)
            note = page.locator("[data-testid=view-note]").inner_text()
            page.wait_for_timeout(800)
            page.screenshot(path=str(SHOTS / "18-view-as-regional-lead-apac.png"))
            check("view-as Regional Lead APAC filters + redacts", "APAC" in note, note[:120])
        except Exception as exc:  # noqa: BLE001
            check("view-as Regional Lead APAC filters + redacts", False, str(exc)[:200])
        page.evaluate("localStorage.removeItem('uc12.viewAs')")
        check("no app console errors / page errors", not errors, "; ".join(errors[:5]))
        browser.close()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
