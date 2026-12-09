"""Deterministic business rules (pure functions, unit-tested offline).

* ``assess(fact, rules)`` — severity, rule and alert decision for a weekly-update fact of the tracked sections
  (ZERO_NEGATIVE, CONTRACT, COMPLIANCE). The governed thresholds come from Lakebase ``alert_rule``.
* ``escalation_target_level`` — age-based escalation: level = ⌊age / SLA⌋ capped at the path length, only for
  CRITICAL/HIGH items that nobody acknowledged (NEW / ESCALATED).
"""
from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass, field

TRACKED_SECTIONS = ("ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE")
SEVERITY_ORDER = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1, "INFO": 0}
DEFAULT_SLA_H = {"CRITICAL": 24, "HIGH": 72, "MEDIUM": 168, "LOW": 336, "INFO": 0}
ESCALATING = ("CRITICAL", "HIGH")
OPEN_STATUSES = ("NEW", "ACKNOWLEDGED", "ASSIGNED", "ESCALATED")
UNACKED = ("NEW", "ESCALATED")
COMPLIANCE_PATH = ["Regional Compliance Lead", "Division Head", "Chief Compliance Officer"]
COMMERCIAL_PATH = ["Regional Lead", "Division Head"]


@dataclass
class Rule:
    rule_id: str
    section: str
    enabled: bool = True
    severity: str = "HIGH"
    threshold_value: float | None = None
    channels: list[str] = field(default_factory=list)
    ack_sla_hours: int = 72
    escalation_path: list[str] = field(default_factory=list)
    name: str = ""

    @classmethod
    def from_row(cls, r: dict) -> "Rule":
        thr = r.get("threshold_value")
        return cls(rule_id=r["rule_id"], section=r["section"], enabled=bool(r.get("enabled", True)),
                   severity=r.get("severity") or "HIGH", threshold_value=float(thr) if thr is not None else None,
                   channels=list(r.get("channels") or []), ack_sla_hours=int(r.get("ack_sla_hours") or 0),
                   escalation_path=list(r.get("escalation_path") or []), name=r.get("name") or r["rule_id"])


def default_rules() -> dict[str, Rule]:
    from backend.domain.schema import DEFAULT_RULES

    return {r[0]: Rule(rule_id=r[0], name=r[1], section=r[3], severity=r[4],
                       threshold_value=float(r[5]) if r[5] is not None else None, channels=list(r[7]),
                       ack_sla_hours=r[8], escalation_path=list(r[9])) for r in DEFAULT_RULES}


@dataclass
class Assessment:
    severity: str
    rule_id: str | None          # rule that fired (None = severity from the fact only)
    alert: bool                  # send an immediate alert (rule enabled and has channels)
    title: str
    detail: str
    restricted: bool             # detail contains compliance-restricted content
    sla_hours: int
    escalation_path: list[str]
    channels: list[str]


def _num(v, default=0.0) -> float:
    try:
        f = float(v)
        return default if math.isnan(f) else f
    except (TypeError, ValueError):
        return default


def _fire(rules: dict[str, Rule], rid: str, cond: bool) -> Rule | None:
    r = rules.get(rid)
    return r if (r is not None and r.enabled and cond) else None


def assess(fact: dict, rules: dict[str, Rule]) -> Assessment:
    section, flag = fact["section"], fact.get("flag")
    net = _num(fact.get("net_usd"))
    name = fact.get("channel_name") or fact.get("golden_channel_id")
    fired: Rule | None = None
    restricted = False
    if section == "ZERO_NEGATIVE":
        if flag == "NEGATIVE":
            thr = rules.get("NEGATIVE_NET_REVENUE")
            fired = _fire(rules, "NEGATIVE_NET_REVENUE", thr is not None and net <= -abs(thr.threshold_value or 0))
            sev = fired.severity if fired else "MEDIUM"
            title = f"Negative net revenue: {name}"
        else:
            fired = _fire(rules, "ACTIVE_ZERO_SALES", True)
            sev = fired.severity if fired else "MEDIUM"
            title = f"Active channel with zero sales: {name}"
        detail = fact.get("detail") or ""
    elif section == "CONTRACT":
        days = fact.get("days_to_end")
        if flag == "EXPIRED_SELLING":
            fired = _fire(rules, "CONTRACT_EXPIRED_SELLING", True)
            sev = fired.severity if fired else "HIGH"
            title = f"Selling without a contract in force: {name}"
        else:
            thr = rules.get("CONTRACT_EXPIRING_NO_RENEWAL")
            no_renewal = not fact.get("auto_renew") and fact.get("contract_status") != "IN_RENEWAL"
            within = days is not None and thr is not None and int(days) <= int(thr.threshold_value or 0)
            fired = _fire(rules, "CONTRACT_EXPIRING_NO_RENEWAL", no_renewal and within)
            if fired:
                sev = fired.severity
            elif fact.get("auto_renew"):
                sev = "LOW"
            else:
                sev = "MEDIUM"
            title = f"Contract expiring in {days} days: {name}"
        detail = fact.get("detail") or ""
    elif section == "COMPLIANCE":
        restricted = True
        if flag == "MDM_BLOCK_NOT_IN_ERP":
            fired = _fire(rules, "MDM_BLOCK_STILL_INVOICING", True)
            sev = fired.severity if fired else "CRITICAL"
            title = f"MDM block not propagated to the ERP: {name}"
        else:
            case_sev = (fact.get("max_case_severity") or "MEDIUM").upper()
            thr = rules.get("COMPLIANCE_HIGH_REVENUE")
            fired = _fire(rules, "COMPLIANCE_HIGH_REVENUE",
                          case_sev == "HIGH" and thr is not None and net >= (thr.threshold_value or 0))
            sev = fired.severity if fired else (case_sev if flag == "OPEN_CASE" else "MEDIUM")
            title = (f"Open {case_sev.lower()}-severity compliance case: {name}" if flag == "OPEN_CASE"
                     else f"Legal status {fact.get('legal_status_asof')}: {name}")
        parts = [fact.get("detail") or ""]
        if fact.get("case_types"):
            parts.append(f"Case types: {fact['case_types']}")
        detail = " · ".join(p for p in parts if p)
    else:
        raise ValueError(f"section {section} is not tracked")
    sla = fired.ack_sla_hours if fired and fired.ack_sla_hours else DEFAULT_SLA_H.get(sev, 168)
    path = (fired.escalation_path if fired and fired.escalation_path
            else (COMPLIANCE_PATH if section == "COMPLIANCE" else COMMERCIAL_PATH))
    channels = list(fired.channels) if fired else []
    return Assessment(severity=sev, rule_id=fired.rule_id if fired else None, alert=bool(fired and fired.channels),
                      title=title, detail=detail, restricted=restricted, sla_hours=int(sla), escalation_path=path,
                      channels=channels)


def item_key(fact: dict) -> str:
    if fact["section"] in ("TOP", "BOTTOM"):
        return f"{fact['section']}:{fact['region']}:{fact['golden_channel_id']}"
    return f"{fact['section']}:{fact['golden_channel_id']}"


def escalation_target_level(severity: str, status: str, first_seen_at: dt.datetime, now: dt.datetime,
                            sla_hours: int, path_len: int) -> int:
    """0 = no escalation. Escalates one SLA period after first sighting, then one level per further period."""
    if severity not in ESCALATING or status not in UNACKED or sla_hours <= 0 or path_len <= 0:
        return 0
    age_h = (now - first_seen_at).total_seconds() / 3600.0
    return max(0, min(path_len, int(age_h // sla_hours)))


def ack_due(first_seen_at: dt.datetime, sla_hours: int) -> dt.datetime | None:
    return first_seen_at + dt.timedelta(hours=sla_hours) if sla_hours > 0 else None


def channel_for_target(target: str, region: str) -> str:
    t = target.lower()
    if "compliance" in t:
        return "teams:compliance"
    if "division head" in t:
        return "teams:division-head"
    return f"teams:regional-{region.lower()}"


def resolve_channel(channel: str, region: str) -> str:
    return f"teams:regional-{region.lower()}" if channel == "teams:regional" else channel


TEAMS_TARGETS = {
    "teams:division-head": "Teams · Global Revenue Updates (Division Head)",
    "teams:compliance": "Teams · Channel Compliance & Legal",
    "teams:regional-americas": "Teams · Americas Sales Leadership",
    "teams:regional-eemea": "Teams · EEMEA Sales Leadership",
    "teams:regional-apac": "Teams · APAC Sales Leadership",
    "email:division-head": "Email · Division Head distribution list",
}
