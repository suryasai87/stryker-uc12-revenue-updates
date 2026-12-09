"""Microsoft Teams Adaptive Cards (schema 1.5) and email bodies for the weekly digest, alerts and escalations.

The outbox stores the exact Teams webhook body: ``{"type": "message", "attachments": [{"contentType":
"application/vnd.microsoft.card.adaptive", "content": <AdaptiveCard>}]}`` — the format accepted by Teams Workflows
("Post to a channel when a webhook request is received") and legacy incoming webhooks. The app renders the same
JSON in its Outbox so a reviewer sees exactly what Teams would show. Teams limits a card to ~28 KB; the digest card
keeps each region's top / bottom list in one TextBlock.
"""
from __future__ import annotations

import json

from backend.domain.digest import REGIONS, _usd

SCHEMA = "http://adaptivecards.io/schemas/adaptive-card.json"
CARD_ELEMENTS = [
    {"type": "TextBlock", "purpose": "Title, week label, headline bullets and the ranked lists (markdown numbered lists)"},
    {"type": "FactSet", "purpose": "KPI facts: rolling net revenue + WoW, as-of-week revenue, channel counts, revenue at risk"},
    {"type": "ColumnSet / Column", "purpose": "Per region: top N and bottom N side by side"},
    {"type": "Container", "purpose": "Sections with Teams styles: emphasis (header), warning (zero/negative, contracts), attention (compliance)"},
    {"type": "Action.OpenUrl", "purpose": "Deep links into the app: the weekly update, the item, the chat for follow-up questions"},
]


def webhook_body(card: dict) -> dict:
    return {"type": "message", "attachments": [{"contentType": "application/vnd.microsoft.card.adaptive",
                                                "contentUrl": None, "content": card}]}


def _tb(text: str, **kw) -> dict:
    return {"type": "TextBlock", "text": text, "wrap": True, **kw}


def _rank_line(i: dict) -> str:
    move = ""
    if i.get("prev_rank") is None:
        move = " ·  new"
    elif i.get("rank") and i["prev_rank"] != i["rank"]:
        d = i["prev_rank"] - i["rank"]
        move = f" ·  {'▲' if d > 0 else '▼'}{abs(d)}"
    dup = " ·  NS+D365" if len(i.get("source_systems") or []) > 1 else ""
    return f"{i['rank']}. {i['channel_name']} — {_usd(i['net_usd'])}{move}{dup}"


def _bullets(items: list[dict], fmt) -> str:
    return "\n".join(f"- {fmt(i)}" for i in items) if items else "- None this week"


def digest_card(d: dict, app_url: str | None) -> dict:
    s = d["summary"]
    wow = s.get("wow_pct")
    head = [
        _tb(f"Weekly revenue update · {d['iso_week']}", size="Large", weight="Bolder"),
        _tb(f"{d['week_label']} · rolling {d['settings']['rolling_weeks']}-week net revenue (invoices − credit memos, USD) · "
            f"NetSuite + Dynamics 365 conformed through Global MDM", isSubtle=True, spacing="None"),
    ]
    facts = [
        {"title": "Net revenue (rolling)", "value": _usd(s["total_net_usd"]) + (f"  ({wow:+.1f}% WoW)" if wow is not None else "")},
        {"title": "As-of week", "value": _usd(s["week_net_usd"])},
        {"title": "Selling / active channels", "value": f"{s['selling_channels']} / {s['active_channels']}"},
        {"title": "Zero or negative sales", "value": f"{s['zero_count']} zero · {s['negative_count']} negative"},
        {"title": f"Contracts ≤ {d['settings']['contract_horizon_days']} days", "value": str(s["expiring_count"])},
        {"title": "Legal / compliance issues", "value": f"{s['compliance_count']} · {_usd(s['revenue_at_risk_usd'])} revenue at risk"},
    ]
    body = [{"type": "Container", "style": "emphasis", "bleed": True, "items": head},
            {"type": "FactSet", "facts": facts, "spacing": "Medium"}]
    if d["wow"].get("headline"):
        body.append(_tb("\n".join(f"- {h}" for h in d["wow"]["headline"]), spacing="Small"))
    n_top, n_bot = d["settings"]["top_n"], d["settings"]["bottom_n"]
    body.append(_tb(f"1 · Top {n_top} and bottom {n_bot} selling channels by region", weight="Bolder", size="Medium",
                    separator=True, spacing="Medium"))
    for region in REGIONS:
        top = d["sections"]["top"].get(region, [])
        bottom = d["sections"]["bottom"].get(region, [])
        rs = next((r for r in s["regions"] if r["region"] == region), {})
        rw = rs.get("wow_pct")
        body.append({"type": "Container", "spacing": "Small", "items": [
            _tb(f"{region} · {_usd(rs.get('net_usd', 0))}" + (f" ({rw:+.1f}% WoW)" if rw is not None else ""), weight="Bolder"),
            {"type": "ColumnSet", "columns": [
                {"type": "Column", "width": "stretch", "items": [
                    _tb(f"Top {n_top}", color="Good", weight="Bolder", size="Small"),
                    _tb("\n".join(_rank_line(i) for i in top) or "No selling channels", size="Small", spacing="None")]},
                {"type": "Column", "width": "stretch", "items": [
                    _tb(f"Bottom {n_bot}", color="Warning", weight="Bolder", size="Small"),
                    _tb("\n".join(_rank_line(i) for i in bottom) or "Fewer than top N + 1 selling channels", size="Small",
                        spacing="None")]},
            ]}]})
    zn = d["sections"]["zero_negative"]
    body.append({"type": "Container", "style": "warning", "separator": True, "spacing": "Medium", "items": [
        _tb("2 · Active channels with zero or negative sales", weight="Bolder", size="Medium"),
        _tb(_bullets(zn, lambda i: f"{i['channel_name']} ({i['region']}) — {_usd(i['net_usd'])} · {i['detail']}"), size="Small")]})
    ct = d["sections"]["contracts"]
    body.append({"type": "Container", "style": "warning", "spacing": "Small", "items": [
        _tb(f"3 · Contracts expiring within {d['settings']['contract_horizon_days']} days", weight="Bolder", size="Medium"),
        _tb(_bullets(ct, lambda i: f"{i['channel_name']} ({i['region']}) — {i['detail']}"), size="Small")]})
    cp = d["sections"]["compliance"]
    body.append({"type": "Container", "style": "attention", "spacing": "Small", "items": [
        _tb("4 · Legal & compliance issues", weight="Bolder", size="Medium"),
        _tb(_bullets(cp, lambda i: f"[{i['severity']}] {i['channel_name']} ({i['region']}) — {_usd(i['net_usd'])} · "
                                    f"{'; '.join(i['case_types'] or []) or i['flag']}"), size="Small"),
        _tb("Case details are restricted to Compliance, Legal and the Division Head in the app.", isSubtle=True, size="Small")]})
    dq = d["dq"]
    body.append(_tb(f"Data quality: {dq['checks_passed']} checks passed · {dq['checks_warn']} warnings · {dq['checks_failed']} failed"
                    + (f" · {_usd(dq['unmapped_usd'])} on {dq['unmapped_lines']} line(s) held as unassigned (no MDM crosswalk)"
                       if dq["unmapped_lines"] else ""), isSubtle=True, size="Small", separator=True))
    card = {"type": "AdaptiveCard", "$schema": SCHEMA, "version": "1.5", "msteams": {"width": "Full"}, "body": body}
    if app_url:
        card["actions"] = [{"type": "Action.OpenUrl", "title": "Open the weekly update", "url": f"{app_url}/weekly"},
                           {"type": "Action.OpenUrl", "title": "Ask a follow-up question", "url": f"{app_url}/chat"}]
    return card


def alert_card(item: dict, assessment, rule_name: str, region: str, app_url: str | None, digest: dict) -> dict:
    nxt = assessment.escalation_path[0] if assessment.escalation_path else "the Division Head"
    facts = [{"title": "Channel", "value": f"{item['channel_name']} ({item['golden_channel_id']})"},
             {"title": "Region", "value": region},
             {"title": "Severity", "value": assessment.severity},
             {"title": "Rule", "value": rule_name},
             {"title": "Rolling net revenue", "value": _usd(item.get("net_usd") or 0)},
             {"title": "Digest", "value": digest["iso_week"]}]
    card = {"type": "AdaptiveCard", "$schema": SCHEMA, "version": "1.5", "body": [
        {"type": "Container", "style": "attention", "bleed": True, "items": [
            _tb(f"Alert · {assessment.title}", weight="Bolder", size="Medium"),
            _tb(item.get("detail") or "", size="Small", spacing="None")]},
        {"type": "FactSet", "facts": facts},
        _tb(f"Acknowledge within {assessment.sla_hours} h or this escalates to {nxt}.", isSubtle=True, size="Small")]}
    if app_url:
        card["actions"] = [{"type": "Action.OpenUrl", "title": "Review and acknowledge", "url": f"{app_url}/weekly"}]
    return card


def escalation_card(w: dict, level: int, target: str, age_h: float, sla_h: int, app_url: str | None) -> dict:
    card = {"type": "AdaptiveCard", "$schema": SCHEMA, "version": "1.5", "body": [
        {"type": "Container", "style": "attention", "bleed": True, "items": [
            _tb(f"Escalation level {level} · {target}", weight="Bolder", size="Medium"),
            _tb(w["title"], size="Small", spacing="None")]},
        {"type": "FactSet", "facts": [
            {"title": "Severity", "value": w["severity"]}, {"title": "Region", "value": w["region"]},
            {"title": "Unacknowledged for", "value": f"{age_h:.0f} h (SLA {sla_h} h)"},
            {"title": "First seen", "value": str(w["first_seen_digest"])}]},
        _tb("Nobody acknowledged this watch item within its SLA, so it moved one level up the escalation path.",
            isSubtle=True, size="Small")]}
    if app_url:
        card["actions"] = [{"type": "Action.OpenUrl", "title": "Open in the app", "url": f"{app_url}/weekly"}]
    return card


def digest_email(d: dict, app_url: str | None, to: str) -> dict:
    s = d["summary"]
    lines = [f"Weekly revenue update — {d['week_label']}", "",
             f"Rolling net revenue: {_usd(s['total_net_usd'])}" + (f" ({s['wow_pct']:+.1f}% WoW)" if s.get("wow_pct") is not None else ""),
             *[f"• {h}" for h in d["wow"].get("headline", [])], ""]
    for region in REGIONS:
        lines.append(f"{region} — top {d['settings']['top_n']}")
        lines += [f"  {_rank_line(i)}" for i in d["sections"]["top"].get(region, [])]
        lines.append(f"{region} — bottom {d['settings']['bottom_n']}")
        lines += [f"  {_rank_line(i)}" for i in d["sections"]["bottom"].get(region, [])]
        lines.append("")
    for title, key in (("Active channels with zero or negative sales", "zero_negative"),
                       (f"Contracts expiring within {d['settings']['contract_horizon_days']} days", "contracts"),
                       ("Legal & compliance issues", "compliance")):
        lines.append(title)
        lines += [f"  - {i['channel_name']} ({i['region']}): {i['detail']}" for i in d["sections"][key]] or ["  - none"]
        lines.append("")
    if app_url:
        lines.append(f"Open the app: {app_url}/weekly")
    text = "\n".join(lines)
    html = "<pre style='font-family:Segoe UI,Arial,sans-serif'>" + text.replace("&", "&amp;").replace("<", "&lt;") + "</pre>"
    return {"to": to, "subject": f"Weekly revenue update · {d['iso_week']}", "text": text, "html": html}


def card_size(card: dict) -> int:
    return len(json.dumps(webhook_body(card)).encode())
