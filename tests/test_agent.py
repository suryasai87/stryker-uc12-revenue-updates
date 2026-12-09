import time

import pytest

from backend.core.errors import BadRequest, Forbidden
from backend.domain import agent


def test_token_roundtrip_and_bindings():
    tok, exp = agent.sign_token("a@example.com", "wi-1", "NEW", "ESCALATE", "ar-1")
    p = agent.verify_token(tok, actor="a@example.com", run_id="ar-1")
    assert (p["i"], p["s"], p["x"]) == ("wi-1", "NEW", "ESCALATE") and exp
    with pytest.raises(Forbidden):
        agent.verify_token(tok, actor="b@example.com", run_id="ar-1")
    with pytest.raises(BadRequest):
        agent.verify_token(tok, actor="a@example.com", run_id="ar-2")


def test_tampered_and_expired_tokens_are_rejected():
    tok, _ = agent.sign_token("a@example.com", "wi-1", "NEW", "ESCALATE", "ar-1")
    raw, sig = tok.split(".")
    with pytest.raises(BadRequest):
        agent.verify_token(raw[:-2] + "AA." + sig, actor="a@example.com", run_id="ar-1")
    old, _ = agent.sign_token("a@example.com", "wi-1", "NEW", "ESCALATE", "ar-1", ttl=-5)
    with pytest.raises(BadRequest) as e:
        agent.verify_token(old, actor="a@example.com", run_id="ar-1")
    assert e.value.code == "token_expired"


def test_parse_output_strips_fences_and_rejects_extra_fields():
    out = agent.parse_output('```json\n{"summary": "Credit memo exceeds invoices.", "drivers": [{"text": "CM20511 credit", '
                             '"evidence_ids": ["NS-1-1"]}], "follow_ups": [], "proposal": null}\n```')
    assert out.drivers[0].evidence_ids == ["NS-1-1"]
    with pytest.raises(Exception):
        agent.parse_output('{"summary": "x is long enough", "drivers": [{"text": "abc"}], "price": 5}')


def test_grounding_rejects_ids_no_tool_returned():
    out = agent.parse_output('{"summary": "Credit memo exceeds invoices.", "drivers": [{"text": "made-up line", '
                             '"evidence_ids": ["NS-999-1"]}], "follow_ups": []}')
    errs = agent.validate_grounding(out, {"NS-1-1"}, None, False)
    assert errs and "NS-999-1" in errs[0]


def test_proposal_rules():
    base = '{"summary": "Credit memo exceeds invoices.", "drivers": [{"text": "line", "evidence_ids": ["NS-1-1"]}], ' \
           '"follow_ups": [], "proposal": {"action": "ACKNOWLEDGE", "reason": "credit explained by recall"}}'
    out = agent.parse_output(base)
    assert agent.validate_grounding(out, {"NS-1-1"}, None, True)                                  # no watch item
    assert agent.validate_grounding(out, {"NS-1-1"}, {"status": "NEW"}, False)                    # role may not act
    assert agent.validate_grounding(out, {"NS-1-1"}, {"status": "ACKNOWLEDGED"}, True)            # wrong status
    assert agent.validate_grounding(out, {"NS-1-1"}, {"status": "NEW"}, True) == []


def test_tools_are_read_only_and_bound():
    names = {t["function"]["name"] for t in agent._tool_specs()}
    assert names == {n for n, _ in agent.TOOLS}
    assert all(t["function"]["parameters"]["properties"] == {} for t in agent._tool_specs())  # no model-supplied ids
    tb = agent.Toolbox({"item_key": "ZERO_NEGATIVE:GCH-1", "golden_channel_id": "GCH-1"}, {"wow": {}}, None)
    assert tb.call("delete_everything")["write_performed"] is False
