import datetime as dt
import json

from backend.domain import cards, redact
from backend.domain.digest import build_digest, week_label
from backend.domain.rules import default_rules
from backend.pipeline.medallion import DigestParams
from fakes import NOW, facts_from, scorecard, tracked, viewer

P = DigestParams(as_of=dt.date(2026, 12, 6))
EXTRA = [tracked("ZERO_NEGATIVE", "NEGATIVE", gid="GCH-1099"),
         tracked("CONTRACT", "EXPIRING", gid="GCH-2005", region="EEMEA", net=900_000.0, days_to_end=14, auto_renew=False,
                 contract_status="ACTIVE"),
         tracked("COMPLIANCE", "OPEN_CASE", gid="GCH-3010", region="APAC", net=400_000.0, max_case_severity="HIGH",
                 case_types="Anti-bribery investigation", open_case_count=1)]
DQ = [{"check_id": "DQ01", "status": "PASS"}, {"check_id": "DQ06", "status": "WARN"}]
EXC = [{"reason": "UNMAPPED_CUSTOMER", "source_system": "D365", "source_doc": "X", "amount_usd": 62_000.0, "doc_date": "2026-11-26",
        "detail": "no xref"}, {"reason": "VOIDED", "source_system": "NETSUITE", "source_doc": "Y", "amount_usd": 1.0,
                               "doc_date": "2026-01-01", "detail": "outside window"}]


def _digest(prev=None, score=None):
    s = score or scorecard()
    return build_digest(P, s, facts_from(s, extra=EXTRA), DQ, EXC, prev, default_rules(),
                        {"digest_id": "dg-test", "trigger": "BACKFILL", "published_at": NOW})


def test_sections_answer_the_four_questions():
    d = _digest()
    assert all(len(d["sections"]["top"][r]) == 10 for r in ("Americas", "EEMEA", "APAC"))
    assert all(len(d["sections"]["bottom"][r]) == 10 for r in ("Americas", "EEMEA", "APAC"))
    top_ids = {i["golden_channel_id"] for r in d["sections"]["top"].values() for i in r}
    bottom_ids = {i["golden_channel_id"] for r in d["sections"]["bottom"].values() for i in r}
    assert not top_ids & bottom_ids
    assert d["sections"]["zero_negative"][0]["severity"] == "HIGH"
    assert d["sections"]["contracts"][0]["severity"] == "HIGH"
    assert d["sections"]["compliance"][0]["severity"] == "CRITICAL"
    assert d["summary"]["revenue_at_risk_usd"] == 400_000.0
    assert d["summary"]["consolidated_channels"] == 3
    assert d["dq"]["unmapped_lines"] == 1 and d["dq"]["excluded_lines"] == 1   # the voided line is outside the window


def test_week_label_and_window():
    assert week_label(P) == "Week 49 · 30 Nov – 6 Dec 2026"
    assert P.window_start == dt.date(2026, 9, 7)


def test_week_over_week_entered_exited():
    prev = _digest()
    prev_doc = {"digest_id": "dg-prev", "iso_week": "2026-W48", "summary": prev["summary"], "sections": prev["sections"],
                "ranks": prev["ranks"]}
    d = _digest(prev=prev_doc, score=scorecard(shift=1))
    entered = {(m["region"], m["channel_name"]) for m in d["wow"]["top_entered"]}
    assert ("Americas", "Americas Channel 12") in entered and len(d["wow"]["top_exited"]) == 3
    moved = [i for i in d["sections"]["top"]["Americas"] if i["golden_channel_id"] == "GCH-1012"][0]
    assert moved["prev_rank"] == 12 and moved["rank"] < 12
    assert d["summary"]["wow_pct"] is not None and d["wow"]["headline"]


def test_regional_lead_view_is_filtered_and_redacted():
    d = _digest()
    v = redact.digest_for(d, viewer("REGIONAL_LEAD", "APAC", "lead@example.com"))
    assert list(v["sections"]["top"]) == ["APAC"]
    assert all(i["region"] == "APAC" for i in v["sections"]["compliance"])
    comp = v["sections"]["compliance"][0]
    assert comp["redacted"] and comp["case_types"] is None and "restricted" in comp["detail"].lower()
    assert v["summary"]["total_net_usd"] == next(r["net_usd"] for r in d["summary"]["regions"] if r["region"] == "APAC")
    assert "APAC" in v["view_note"]
    assert "ranks" not in v and "ranks" not in v["sections"]


def test_division_head_sees_compliance_detail():
    v = redact.digest_for(_digest(), viewer("DIVISION_HEAD"))
    assert v["sections"]["compliance"][0]["case_types"] == ["Anti-bribery investigation"]
    assert v["view_note"] is None


def test_teams_card_shape_and_size():
    d = _digest()
    card = cards.digest_card(d, "https://app.example.com")
    body = cards.webhook_body(card)
    assert body["attachments"][0]["contentType"] == "application/vnd.microsoft.card.adaptive"
    assert card["type"] == "AdaptiveCard" and card["version"] == "1.5"
    assert {e["type"] for e in card["body"]} >= {"Container", "FactSet", "TextBlock"}
    assert card["actions"][0]["url"].endswith("/weekly")
    assert cards.card_size(card) < 28_000
    text = json.dumps(card)
    assert "Americas Channel 01" in text and "Top 10" in text and "Legal & compliance" in text


def test_email_lists_full_top_and_bottom():
    e = cards.digest_email(_digest(), None, "dl@example.com")
    assert e["text"].count("Channel") >= 60 and e["subject"].startswith("Weekly revenue update")


def test_rows_redaction_for_regional_viewer():
    rows, note = redact.rows_for(["region", "channel_name", "case_types"],
                                 [["APAC", "A", "Sanctions"], ["EEMEA", "B", "x"]], viewer("REGIONAL_LEAD", "APAC"))
    assert rows == [["APAC", "A", "restricted"]] and "APAC" in note
