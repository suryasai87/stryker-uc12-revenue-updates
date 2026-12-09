"""One role-redaction module for every exit: API responses, agent tool results fed to the model, Genie rows,
stored agent results. Regional Leads see only their region; compliance case types/summaries are visible to
ADMIN, DIVISION_HEAD and COMPLIANCE only."""
from __future__ import annotations

import copy
import re

RESTRICTED_TEXT = "Compliance matter — details restricted to Compliance, Legal and the Division Head"
RESTRICTED_COLUMNS = {"case_types", "case_ids", "summary", "case_type", "case_summary"}
_PROSE = re.compile(r"(sanction|bribery|corruption|kickback|litigation|beneficial owner|investigation|cofepris|sfda|kvkk|pmd act)", re.I)


def redact_item(it: dict, see_compliance: bool) -> dict:
    if see_compliance or it.get("section") != "COMPLIANCE":
        return it
    out = dict(it)
    sev = it.get("max_case_severity") or it.get("severity") or ""
    out["detail"] = f"{RESTRICTED_TEXT} (severity {sev})" if sev else RESTRICTED_TEXT
    out["case_types"] = None
    out["redacted"] = True
    return out


def _region_headline(region: str, d: dict) -> list[str]:
    rs = next((r for r in d["summary"].get("regions", []) if r["region"] == region), None)
    out = []
    if rs:
        w = rs.get("wow_pct")
        out.append(f"{region} rolling net revenue ${rs['net_usd'] / 1e6:.2f}M" + (f" ({w:+.1f}% week-over-week)" if w is not None else ""))
    wow = d.get("wow") or {}
    ent = [m["channel_name"] for m in wow.get("top_entered", []) if m["region"] == region]
    ext = [m["channel_name"] for m in wow.get("top_exited", []) if m["region"] == region]
    if ent:
        out.append("Entered the top 10: " + ", ".join(ent))
    if ext:
        out.append("Dropped out of the top 10: " + ", ".join(ext))
    new = [n["channel_name"] for n in wow.get("new_watch", []) if n["region"] == region]
    if new:
        out.append("New watch items: " + ", ".join(new[:4]))
    return out


def digest_for(d: dict | None, viewer) -> dict | None:
    if d is None:
        return None
    out = copy.deepcopy(d)
    out.pop("ranks", None)
    out["sections"].pop("ranks", None)
    regions = viewer.regions
    see = viewer.see_compliance
    sec = out["sections"]
    for k in ("top", "bottom"):
        sec[k] = {r: v for r, v in sec[k].items() if r in regions}
    for k in ("zero_negative", "contracts", "compliance"):
        sec[k] = [redact_item(i, see) for i in sec[k] if i["region"] in regions]
    notes = []
    if len(regions) < 3:
        s = out["summary"]
        vis = [r for r in s["regions"] if r["region"] in regions]
        s["regions"] = vis
        for key in ("net_usd", "week_net_usd", "selling_channels", "active_channels", "zero_count", "negative_count",
                    "expiring_count", "compliance_count"):
            tot_key = {"net_usd": "total_net_usd"}.get(key, key)
            s[tot_key] = round(sum(r.get(key) or 0 for r in vis), 2)
        prev = [r.get("prev_net_usd") for r in vis]
        s["prev_total_net_usd"] = round(sum(prev), 2) if prev and all(p is not None for p in prev) else None
        s["wow_pct"] = vis[0].get("wow_pct") if len(vis) == 1 else None
        s["revenue_at_risk_usd"] = round(sum(max(i["net_usd"], 0) for i in sec["compliance"]
                                             if i.get("severity") in ("CRITICAL", "HIGH")), 2)
        s["consolidated_channels"] = sum(1 for k in ("top", "bottom") for v in sec[k].values() for i in v
                                         if len(i.get("source_systems") or []) > 1)
        w = out["wow"]
        for k in ("top_entered", "top_exited", "rank_moves", "new_watch", "resolved_watch"):
            w[k] = [m for m in w.get(k, []) if m.get("region") in regions]
        w["headline"] = _region_headline(regions[0], d) if len(regions) == 1 else w.get("headline", [])
        notes.append(f"Filtered to {', '.join(regions)} for the {viewer.role.replace('_', ' ').title()} view")
    if not see:
        notes.append("compliance details restricted")
        w = out["wow"]
        w["headline"] = [h for h in w.get("headline", []) if not _PROSE.search(h)]
    joined = "; ".join(notes)
    out["view_note"] = (joined[:1].upper() + joined[1:]) if notes else None
    return out


def rows_for(columns: list[str], rows: list[list], viewer) -> tuple[list[list], str | None]:
    """Genie / tool rows: region filter for Regional Leads, restricted columns blanked for non-compliance views."""
    notes = []
    lower = [c.lower() for c in columns]
    if "region" in lower and len(viewer.regions) < 3:
        idx = lower.index("region")
        rows = [r for r in rows if (r[idx] in viewer.regions)]
        notes.append(f"Rows filtered to {', '.join(viewer.regions)} for your view")
    if not viewer.see_compliance:
        hide = [i for i, c in enumerate(lower) if c in RESTRICTED_COLUMNS]
        if hide:
            rows = [[("restricted" if i in hide and v is not None else v) for i, v in enumerate(r)] for r in rows]
            notes.append("compliance case columns restricted")
    return rows, ("; ".join(notes) or None)


def text_for(text: str | None, viewer) -> str | None:
    if text is None or viewer.see_compliance:
        return text
    return _PROSE.sub("[restricted]", text)
