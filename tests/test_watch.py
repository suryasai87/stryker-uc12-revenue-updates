"""Governed triage transitions with a scripted store."""
import datetime as dt

import pytest

from backend.core.errors import BadRequest, Conflict, Forbidden
from backend.domain import watch
from backend.domain.rules import default_rules


class FakeConn:
    def __init__(self):
        self.calls = []

    def execute(self, sql, params=None):
        self.calls.append((sql, params))


def _row(status="NEW", section="ZERO_NEGATIVE", region="Americas", severity="HIGH"):
    return {"item_id": "wi-1", "item_key": f"{section}:GCH-1", "section": section, "region": region, "severity": severity,
            "status": status, "title": "t", "detail": "d", "restricted": section == "COMPLIANCE", "rule_id": "NEGATIVE_NET_REVENUE",
            "golden_channel_id": "GCH-1", "channel_name": "C", "escalation_level": 0, "owner": None,
            "first_seen_at": dt.datetime(2026, 11, 30, 7, tzinfo=dt.timezone.utc), "first_seen_digest": "dg",
            "last_seen_digest": "dg", "last_seen_at": dt.datetime(2026, 11, 30, 7, tzinfo=dt.timezone.utc),
            "acknowledged_at": None, "acknowledged_by": None, "resolved_at": None, "note": None}


@pytest.fixture()
def store(monkeypatch):
    state = {"row": _row()}
    monkeypatch.setattr(watch.lakebase, "fetch_all", lambda conn, sql, params=None: [dict(state["row"])])
    monkeypatch.setattr(watch.notify, "enqueue", lambda *a, **k: "msg-1")
    return state


def _act(action, **kw):
    kw.setdefault("may_act", lambda r: True)
    return watch.act(FakeConn(), "s", item_id="wi-1", action=action, actor="lead@example.com", reason=kw.pop("reason", None),
                     owner=kw.pop("owner", None), expected_status=kw.pop("expected_status", None), rules=default_rules(), **kw)


def test_acknowledge_records_event(store):
    _, ev, out = _act("ACKNOWLEDGE")
    assert ev["event_type"] == "ACKNOWLEDGED" and ev["from_status"] == "NEW" and ev["to_status"] == "ACKNOWLEDGED" and out == []


def test_dismiss_needs_reason(store):
    with pytest.raises(BadRequest) as e:
        _act("DISMISS", reason="no")
    assert e.value.code == "reason_required"
    _, ev, _ = _act("DISMISS", reason="Rebate credit agreed with finance")
    assert ev["to_status"] == "DISMISSED"


def test_assign_needs_owner(store):
    with pytest.raises(BadRequest):
        _act("ASSIGN")
    _, ev, _ = _act("ASSIGN", owner="Americas channel manager")
    assert ev["to_status"] == "ASSIGNED"


def test_forbidden_and_stale(store):
    with pytest.raises(Forbidden):
        _act("ACKNOWLEDGE", may_act=lambda r: False)
    with pytest.raises(Conflict):
        _act("ACKNOWLEDGE", expected_status="ACKNOWLEDGED")
    store["row"] = _row(status="RESOLVED")
    with pytest.raises(Conflict):
        _act("ACKNOWLEDGE")


def test_manual_escalation_queues_a_teams_message(store):
    _, ev, out = _act("ESCALATE", reason="Distributor unresponsive for 2 weeks")
    assert ev["to_status"] == "ESCALATED" and out == ["msg-1"]


def test_item_view_redacts_compliance_for_non_compliance_view():
    r = _row(section="COMPLIANCE")
    v = watch.item_view(r, default_rules(), dt.datetime(2026, 12, 9, tzinfo=dt.timezone.utc), see_detail=False, can_act=False)
    assert "restricted" in v["detail"].lower() and v["sla_breached"] is True


def test_sla_clock_starts_when_the_item_becomes_escalating():
    r = _row(severity="HIGH")
    r["first_seen_at"] = dt.datetime(2026, 11, 16, 7, tzinfo=dt.timezone.utc)      # first seen as MEDIUM
    r["sla_started_at"] = dt.datetime(2026, 11, 23, 7, tzinfo=dt.timezone.utc)     # became HIGH a week later
    v = watch.item_view(r, default_rules(), dt.datetime(2026, 11, 24, tzinfo=dt.timezone.utc), see_detail=True, can_act=True)
    assert v["ack_due_at"].startswith("2026-11-26") and v["sla_breached"] is False
