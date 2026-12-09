import datetime as dt

from backend.domain.rules import assess, default_rules, escalation_target_level, item_key
from fakes import tracked

R = default_rules()


def test_negative_beyond_threshold_is_high_alert():
    a = assess(tracked("ZERO_NEGATIVE", "NEGATIVE", net=-23_000.0), R)
    assert (a.severity, a.rule_id, a.alert) == ("HIGH", "NEGATIVE_NET_REVENUE", True)


def test_small_negative_is_medium_without_alert():
    a = assess(tracked("ZERO_NEGATIVE", "NEGATIVE", net=-4_000.0), R)
    assert (a.severity, a.alert) == ("MEDIUM", False)


def test_zero_sales_is_digest_only():
    a = assess(tracked("ZERO_NEGATIVE", "ZERO", net=0.0), R)
    assert a.rule_id == "ACTIVE_ZERO_SALES" and a.alert is False and a.severity == "MEDIUM"


def test_contract_expiring_without_renewal_within_30_days_alerts():
    a = assess(tracked("CONTRACT", "EXPIRING", days_to_end=14, auto_renew=False, contract_status="ACTIVE"), R)
    assert (a.severity, a.rule_id, a.alert) == ("HIGH", "CONTRACT_EXPIRING_NO_RENEWAL", True)


def test_contract_in_renewal_or_auto_renew_is_lower():
    assert assess(tracked("CONTRACT", "EXPIRING", days_to_end=14, auto_renew=False, contract_status="IN_RENEWAL"), R).severity == "MEDIUM"
    assert assess(tracked("CONTRACT", "EXPIRING", days_to_end=84, auto_renew=True, contract_status="ACTIVE"), R).severity == "LOW"
    assert assess(tracked("CONTRACT", "EXPIRING", days_to_end=56, auto_renew=False, contract_status="ACTIVE"), R).severity == "MEDIUM"


def test_expired_selling_is_high():
    a = assess(tracked("CONTRACT", "EXPIRED_SELLING", days_to_end=-36), R)
    assert a.rule_id == "CONTRACT_EXPIRED_SELLING" and a.severity == "HIGH"


def test_compliance_high_on_material_channel_is_critical():
    a = assess(tracked("COMPLIANCE", "OPEN_CASE", net=267_000.0, max_case_severity="HIGH", case_types="Anti-bribery"), R)
    assert (a.severity, a.rule_id) == ("CRITICAL", "COMPLIANCE_HIGH_REVENUE") and a.restricted
    assert "Anti-bribery" in a.detail


def test_compliance_high_on_small_channel_stays_high_without_alert():
    a = assess(tracked("COMPLIANCE", "OPEN_CASE", net=34_000.0, max_case_severity="HIGH"), R)
    assert (a.severity, a.alert) == ("HIGH", False)


def test_mdm_block_not_in_erp_is_critical():
    a = assess(tracked("COMPLIANCE", "MDM_BLOCK_NOT_IN_ERP", net=1_100_000.0, max_case_severity="HIGH"), R)
    assert (a.severity, a.rule_id) == ("CRITICAL", "MDM_BLOCK_STILL_INVOICING")


def test_disabled_rule_does_not_fire():
    rules = default_rules()
    rules["NEGATIVE_NET_REVENUE"].enabled = False
    a = assess(tracked("ZERO_NEGATIVE", "NEGATIVE", net=-90_000.0), rules)
    assert a.rule_id is None and a.alert is False


def test_threshold_edit_changes_outcome():
    rules = default_rules()
    rules["COMPLIANCE_HIGH_REVENUE"].threshold_value = 500_000
    a = assess(tracked("COMPLIANCE", "OPEN_CASE", net=267_000.0, max_case_severity="HIGH"), rules)
    assert a.severity == "HIGH"


def test_escalation_levels_by_age():
    t0 = dt.datetime(2026, 11, 16, 7, tzinfo=dt.timezone.utc)
    lvl = lambda h, sev="CRITICAL", st="NEW": escalation_target_level(sev, st, t0, t0 + dt.timedelta(hours=h), 24, 3)  # noqa: E731
    assert [lvl(1), lvl(25), lvl(49), lvl(73), lvl(500)] == [0, 1, 2, 3, 3]
    assert lvl(500, st="ACKNOWLEDGED") == 0
    assert lvl(500, sev="MEDIUM") == 0


def test_item_keys_are_stable():
    assert item_key({"section": "TOP", "region": "APAC", "golden_channel_id": "GCH-3001"}) == "TOP:APAC:GCH-3001"
    assert item_key({"section": "COMPLIANCE", "region": "APAC", "golden_channel_id": "GCH-3001"}) == "COMPLIANCE:GCH-3001"
