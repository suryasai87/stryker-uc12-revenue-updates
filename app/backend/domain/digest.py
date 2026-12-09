"""Assemble the weekly digest document from gold rows (pure: no I/O, unit-tested offline).

Inputs are plain dicts: ``gold_channel_scorecard`` rows (one per golden channel), ``gold_weekly_update_facts`` rows
(the four questions), ``gold_dq_check_result`` rows, ``silver_dq_exception`` rows of the window and the previous
digest (for week-over-week). The output matches ``Digest`` in frontend/src/lib/types.ts plus an internal ``ranks``
map (every channel's rank and net) the next week's digest compares against.
"""
from __future__ import annotations

import datetime as dt
from typing import Any

from backend.domain.rules import TRACKED_SECTIONS, Rule, assess, item_key
from backend.pipeline.medallion import DigestParams

REGIONS = ["Americas", "EEMEA", "APAC"]


def week_label(p: DigestParams) -> str:
    start = p.week_start
    _, w, _ = p.as_of.isocalendar()
    left = f"{start.day} {start:%b}" + ("" if start.year == p.as_of.year else f" {start.year}")
    return f"Week {w} · {left} – {p.as_of.day} {p.as_of:%b %Y}"


def _f(v: Any) -> float:
    try:
        return round(float(v), 2)
    except (TypeError, ValueError):
        return 0.0


def _pct(cur: float, prev: float | None) -> float | None:
    if prev is None or abs(prev) < 1e-9:
        return None
    return round((cur - prev) / abs(prev) * 100.0, 1)


def _usd(v: float) -> str:
    a = abs(v)
    s = f"${a / 1e6:.2f}M" if a >= 1e6 else (f"${a / 1e3:.0f}k" if a >= 1e3 else f"${a:.0f}")
    return ("−" if v < 0 else "") + s


def build_item(fact: dict, rules: dict[str, Rule], prev_ranks: dict[str, dict]) -> dict:
    gid = fact["golden_channel_id"]
    prev = prev_ranks.get(gid) or {}
    section = fact["section"]
    sev = None
    detail = fact.get("detail") or ""
    if section in TRACKED_SECTIONS:
        a = assess(fact, rules)
        sev, detail = a.severity, a.detail
    case_types = [c for c in (fact.get("case_types") or "").split("; ") if c] or None
    return {
        "item_key": item_key(fact), "section": section, "region": fact["region"], "sub_region": fact.get("sub_region") or "",
        "country": fact.get("country") or "", "country_name": fact.get("country_name") or "",
        "rank": fact.get("rank_in_region"), "prev_rank": prev.get("rank"),
        "golden_channel_id": gid, "channel_name": fact["channel_name"], "channel_type": fact.get("channel_type") or "",
        "net_usd": _f(fact.get("net_usd")), "week_net_usd": _f(fact.get("week_net_usd")),
        "invoice_usd": _f(fact.get("invoice_usd")), "credit_usd": _f(fact.get("credit_usd")),
        "prev_net_usd": _f(prev["net"]) if "net" in prev else None,
        "source_systems": [s for s in (fact.get("source_systems") or "").split(",") if s],
        "flag": fact.get("flag"), "severity": sev, "detail": detail,
        "contract_id": fact.get("contract_id"), "contract_type": fact.get("contract_type"),
        "contract_end_date": fact.get("contract_end_date"), "days_to_end": fact.get("days_to_end"),
        "auto_renew": fact.get("auto_renew"), "case_count": fact.get("open_case_count"),
        "max_case_severity": fact.get("max_case_severity"), "case_types": case_types,
        "restricts_sales": fact.get("restricts_sales"), "redacted": False,
        "watch_item_id": None, "watch_status": None,
    }


def _region_summary(region: str, score: list[dict], items: list[dict], prev: dict | None) -> dict:
    rows = [r for r in score if r["region"] == region]
    net = sum(_f(r["net_usd"]) for r in rows)
    prev_net = None
    if prev:
        for pr in prev.get("summary", {}).get("regions", []):
            if pr.get("region") == region:
                prev_net = pr.get("net_usd")
    its = [i for i in items if i["region"] == region]
    return {
        "region": region, "net_usd": round(net, 2), "week_net_usd": round(sum(_f(r["week_net_usd"]) for r in rows), 2),
        "prev_net_usd": prev_net, "wow_pct": _pct(net, prev_net),
        "selling_channels": sum(1 for r in rows if _f(r["net_usd"]) > 0),
        "active_channels": sum(1 for r in rows if r.get("is_active")),
        "zero_count": sum(1 for i in its if i["section"] == "ZERO_NEGATIVE" and i["flag"] == "ZERO"),
        "negative_count": sum(1 for i in its if i["section"] == "ZERO_NEGATIVE" and i["flag"] == "NEGATIVE"),
        "expiring_count": sum(1 for i in its if i["section"] == "CONTRACT"),
        "compliance_count": sum(1 for i in its if i["section"] == "COMPLIANCE"),
    }


def _move(region: str, gid: str, name: str, cur: dict | None, prev: dict | None) -> dict:
    return {"region": region, "golden_channel_id": gid, "channel_name": name,
            "rank": (cur or {}).get("rank"), "prev_rank": (prev or {}).get("rank"),
            "net_usd": (cur or {}).get("net"), "prev_net_usd": (prev or {}).get("net")}


def compute_wow(sections: dict, ranks: dict[str, dict], prev: dict | None, summary: dict) -> dict:
    if not prev:
        return {"prev_digest_id": None, "prev_iso_week": None, "top_entered": [], "top_exited": [], "rank_moves": [],
                "new_watch": [], "resolved_watch": [], "headline": _headline(summary, None, [], [], [], [])}
    prev_ranks = prev.get("ranks") or {}
    entered, exited, moves = [], [], []
    for region in REGIONS:
        cur_top = {i["golden_channel_id"]: i for i in sections["top"].get(region, [])}
        prev_top = {i["golden_channel_id"]: i for i in (prev.get("sections", {}).get("top", {}) or {}).get(region, [])}
        for gid, it in cur_top.items():
            if gid not in prev_top:
                entered.append(_move(region, gid, it["channel_name"], ranks.get(gid), prev_ranks.get(gid)))
        for gid, it in prev_top.items():
            if gid not in cur_top:
                exited.append(_move(region, gid, it["channel_name"], ranks.get(gid), prev_ranks.get(gid)))
        ranked = cur_top | {i["golden_channel_id"]: i for i in sections["bottom"].get(region, [])}
        for gid, it in ranked.items():
            c, p = ranks.get(gid) or {}, prev_ranks.get(gid) or {}
            if c.get("rank") and p.get("rank") and abs(c["rank"] - p["rank"]) >= 3:
                moves.append(_move(region, gid, it["channel_name"], c, p))
    moves.sort(key=lambda m: -abs((m["rank"] or 0) - (m["prev_rank"] or 0)))

    def tracked(sec: dict) -> dict[str, dict]:
        out = {}
        for key in ("zero_negative", "contracts", "compliance"):
            for i in sec.get(key, []) or []:
                out[i["item_key"]] = i
        return out

    cur_t, prev_t = tracked(sections), tracked(prev.get("sections", {}))
    brief = lambda i: {"item_key": i["item_key"], "section": i["section"], "region": i["region"],  # noqa: E731
                       "channel_name": i["channel_name"], "flag": i.get("flag")}
    new_watch = [brief(i) for k, i in cur_t.items() if k not in prev_t]
    resolved = [brief(i) for k, i in prev_t.items() if k not in cur_t]
    return {"prev_digest_id": prev.get("digest_id"), "prev_iso_week": prev.get("iso_week"),
            "top_entered": entered, "top_exited": exited, "rank_moves": moves[:10],
            "new_watch": new_watch, "resolved_watch": resolved,
            "headline": _headline(summary, prev, entered, exited, new_watch, resolved)}


def _headline(summary: dict, prev: dict | None, entered, exited, new_watch, resolved) -> list[str]:
    out = []
    wow = summary.get("wow_pct")
    out.append(f"Rolling net revenue {_usd(summary['total_net_usd'])}"
               + (f" ({wow:+.1f}% week-over-week)" if wow is not None else " (first digest — no prior week to compare)"))
    regs = [r for r in summary.get("regions", []) if r.get("wow_pct") is not None]
    if regs:
        best = max(regs, key=lambda r: r["wow_pct"])
        worst = min(regs, key=lambda r: r["wow_pct"])
        out.append(f"{best['region']} {best['wow_pct']:+.1f}% · {worst['region']} {worst['wow_pct']:+.1f}% vs last week"
                   if best is not worst else f"{best['region']} {best['wow_pct']:+.1f}% vs last week")
    if entered:
        out.append("Entered a regional top 10: " + ", ".join(f"{m['channel_name']} ({m['region']})" for m in entered[:4]))
    if exited:
        out.append("Dropped out of a regional top 10: " + ", ".join(f"{m['channel_name']} ({m['region']})" for m in exited[:4]))
    crit = [n for n in new_watch if n["section"] == "COMPLIANCE"]
    if crit:
        out.append("New legal/compliance issue: " + ", ".join(n["channel_name"] for n in crit[:3]))
    neg = [n for n in new_watch if n.get("flag") == "NEGATIVE"]
    if neg:
        out.append("Newly negative net revenue: " + ", ".join(n["channel_name"] for n in neg[:3]))
    if resolved:
        out.append(f"{len(resolved)} watch item(s) cleared since last week (e.g. {resolved[0]['channel_name']})")
    return out[:6]


def build_digest(p: DigestParams, scorecard: list[dict], facts: list[dict], checks: list[dict],
                 exceptions: list[dict], prev: dict | None, rules: dict[str, Rule], meta: dict) -> dict:
    prev_ranks = (prev or {}).get("ranks") or {}
    items = [build_item(f, rules, prev_ranks) for f in facts]
    sections = {
        "top": {r: sorted([i for i in items if i["section"] == "TOP" and i["region"] == r], key=lambda i: i["rank"] or 999)
                for r in REGIONS},
        "bottom": {r: sorted([i for i in items if i["section"] == "BOTTOM" and i["region"] == r],
                             key=lambda i: (i["net_usd"], i["golden_channel_id"])) for r in REGIONS},
        "zero_negative": sorted([i for i in items if i["section"] == "ZERO_NEGATIVE"], key=lambda i: (i["net_usd"], i["region"])),
        "contracts": sorted([i for i in items if i["section"] == "CONTRACT"],
                            key=lambda i: (i["flag"] != "EXPIRED_SELLING", i["days_to_end"] if i["days_to_end"] is not None else 9999)),
        "compliance": sorted([i for i in items if i["section"] == "COMPLIANCE"],
                             key=lambda i: (-{"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1}.get(i["severity"] or "", 0), -i["net_usd"])),
    }
    ranks = {r["golden_channel_id"]: {"rank": r.get("rank_in_region"), "net": _f(r["net_usd"]), "region": r["region"]}
             for r in scorecard}
    total = round(sum(_f(r["net_usd"]) for r in scorecard), 2)
    prev_total = (prev or {}).get("summary", {}).get("total_net_usd")
    comp = sections["compliance"]
    summary = {
        "total_net_usd": total, "week_net_usd": round(sum(_f(r["week_net_usd"]) for r in scorecard), 2),
        "prev_total_net_usd": prev_total, "wow_pct": _pct(total, prev_total),
        "active_channels": sum(1 for r in scorecard if r.get("is_active")),
        "selling_channels": sum(1 for r in scorecard if _f(r["net_usd"]) > 0),
        "zero_count": sum(1 for i in sections["zero_negative"] if i["flag"] == "ZERO"),
        "negative_count": sum(1 for i in sections["zero_negative"] if i["flag"] == "NEGATIVE"),
        "expiring_count": len(sections["contracts"]),
        "compliance_count": len(comp),
        "revenue_at_risk_usd": round(sum(max(i["net_usd"], 0) for i in comp if i["severity"] in ("CRITICAL", "HIGH")), 2),
        "consolidated_channels": sum(1 for r in scorecard if "," in (r.get("source_systems") or "")),
        "regions": [_region_summary(r, scorecard, items, prev) for r in REGIONS],
    }
    win = [e for e in exceptions if e.get("doc_date") and p.window_start.isoformat() <= str(e["doc_date"])[:10] <= p.as_of.isoformat()]
    unm = [e for e in win if e.get("reason") == "UNMAPPED_CUSTOMER"]
    dq = {
        "unmapped_usd": round(sum(_f(e.get("amount_usd")) for e in unm), 2), "unmapped_lines": len(unm),
        "excluded_lines": len(win),
        "exceptions": [{"reason": e["reason"], "source_system": e["source_system"], "source_doc": e["source_doc"],
                        "amount_usd": _f(e.get("amount_usd")) if e.get("amount_usd") is not None else None,
                        "detail": e.get("detail") or ""} for e in win],
        "checks_passed": sum(1 for c in checks if c.get("status") == "PASS"),
        "checks_warn": sum(1 for c in checks if c.get("status") == "WARN"),
        "checks_failed": sum(1 for c in checks if c.get("status") == "FAIL"),
    }
    wow = compute_wow(sections, ranks, prev, summary)
    return {
        "digest_id": meta["digest_id"], "run_id": meta.get("run_id"), "run_url": meta.get("run_url"),
        "as_of_week_end": p.as_of.isoformat(), "iso_week": p.iso_week, "week_label": week_label(p),
        "window_start": p.window_start.isoformat(), "window_end": p.as_of.isoformat(),
        "trigger": meta.get("trigger") or "MANUAL", "requested_by": meta.get("requested_by"),
        "published_at": meta["published_at"].isoformat() if isinstance(meta["published_at"], dt.datetime) else meta["published_at"],
        "is_current": True,
        "settings": {"top_n": p.top_n, "bottom_n": p.bottom_n, "rolling_weeks": p.rolling_weeks,
                     "contract_horizon_days": p.contract_horizon_days},
        "summary": summary, "sections": sections, "ranks": ranks, "wow": wow, "dq": dq,
        "outbox_message_ids": [], "view_note": None,
    }
