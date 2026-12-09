"""Who is calling and what may they see/do.

* Identity: ``X-Forwarded-Email`` set by the Databricks Apps proxy (trusted). Locally: ``X-Debug-Email`` or
  ``UC12_LOCAL_USER`` (never honoured on Apps).
* Roles: in-app grants in Lakebase ``app_role_grant`` + bootstrap admins (``BOOTSTRAP_ADMINS``, set at deploy time
  from the CLI's current user — never a literal in code). No grant → VIEWER.
* View-as: a real ADMIN may send ``X-View-As: ROLE`` or ``REGIONAL_LEAD:<Region>`` to walk a persona; the real
  identity is still recorded on every write.
"""
from __future__ import annotations

import logging
import os
import time
from dataclasses import dataclass, field

from fastapi import Request

from backend.core import lakebase
from backend.core.config import get_settings

log = logging.getLogger("uc12.identity")

ROLES = ("ADMIN", "DIVISION_HEAD", "REGIONAL_LEAD", "COMPLIANCE", "REVOPS", "VIEWER")
REGIONS = ("Americas", "EEMEA", "APAC")
ALL_SECTIONS = ["TOP", "BOTTOM", "ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE"]
RANK = {"ADMIN": 6, "DIVISION_HEAD": 5, "COMPLIANCE": 4, "REVOPS": 3, "REGIONAL_LEAD": 2, "VIEWER": 1}

_grant_cache: dict[str, tuple[float, list[dict]]] = {}
GRANT_TTL_S = 15.0


@dataclass
class Viewer:
    email: str
    real_roles: list[dict] = field(default_factory=list)
    is_admin: bool = False
    role: str = "VIEWER"
    region: str | None = None
    view_as: dict | None = None

    @property
    def regions(self) -> list[str]:
        return [self.region] if (self.role == "REGIONAL_LEAD" and self.region) else list(REGIONS)

    @property
    def see_compliance(self) -> bool:
        return self.role in ("ADMIN", "DIVISION_HEAD", "COMPLIANCE")

    @property
    def triage_sections(self) -> list[str]:
        return {"ADMIN": ["ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE"], "DIVISION_HEAD": ["ZERO_NEGATIVE", "CONTRACT", "COMPLIANCE"],
                "REGIONAL_LEAD": ["ZERO_NEGATIVE", "CONTRACT"], "COMPLIANCE": ["COMPLIANCE"]}.get(self.role, [])

    def may_act(self, row: dict) -> bool:
        return row["section"] in self.triage_sections and row["region"] in self.regions

    @property
    def permissions(self) -> dict:
        return {"run_job": self.role in ("ADMIN", "DIVISION_HEAD", "REVOPS"),
                "edit_rules": self.role in ("ADMIN", "DIVISION_HEAD"),
                "triage_sections": self.triage_sections, "see_compliance_details": self.see_compliance,
                "admin": self.role == "ADMIN", "regions": self.regions}

    def as_dict(self) -> dict:
        name = self.email.split("@")[0].replace(".", " ").title() if "@" in self.email else self.email
        return {"email": self.email, "display_name": name, "real_roles": self.real_roles, "is_admin": self.is_admin,
                "effective": {"role": self.role, "region": self.region}, "view_as": self.view_as,
                "permissions": self.permissions}

    @property
    def label(self) -> str:
        return f"{self.role}:{self.region}" if self.region else self.role


def request_email(request: Request) -> str:
    s = get_settings()
    email = request.headers.get("x-forwarded-email") or ""
    if not email and not s.on_apps:
        email = request.headers.get("x-debug-email") or os.environ.get("UC12_LOCAL_USER", "")
        if not email:
            try:
                from backend.core.config import workspace_client

                email = workspace_client().current_user.me().user_name or ""
            except Exception:  # noqa: BLE001
                email = "local-developer@example.com"
    return email.strip().lower() or "anonymous@unknown"


def grants_for(email: str) -> list[dict]:
    now = time.time()
    hit = _grant_cache.get(email)
    if hit and now - hit[0] < GRANT_TTL_S:
        return hit[1]
    rows: list[dict] = []
    try:
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            rows = lakebase.fetch_all(conn, f"SELECT role, region FROM {s}.app_role_grant WHERE lower(email) = %s", (email,))
    except Exception as exc:  # noqa: BLE001 — store down: bootstrap admins still work, everyone else is VIEWER
        log.info("grant lookup failed: %s", exc)
    _grant_cache[email] = (now, rows)
    return rows


def invalidate(email: str | None = None) -> None:
    if email:
        _grant_cache.pop(email.lower(), None)
    else:
        _grant_cache.clear()


def parse_view_as(raw: str | None) -> dict | None:
    if not raw:
        return None
    role, _, region = raw.strip().partition(":")
    role = role.upper()
    if role not in ROLES:
        return None
    if role == "REGIONAL_LEAD":
        region = next((r for r in REGIONS if r.lower() == region.strip().lower()), "")
        if not region:
            return None
        return {"role": role, "region": region}
    return {"role": role, "region": None}


def viewer(request: Request) -> Viewer:
    email = request_email(request)
    s = get_settings()
    real = [{"role": r["role"], "region": r.get("region")} for r in grants_for(email)]
    if email in s.bootstrap_admins and not any(r["role"] == "ADMIN" for r in real):
        real.append({"role": "ADMIN", "region": None})
    is_admin = any(r["role"] == "ADMIN" for r in real)
    if real:
        best = max(real, key=lambda r: RANK.get(r["role"], 0))
        role, region = best["role"], best.get("region")
    else:
        role, region = "VIEWER", None
    v = Viewer(email=email, real_roles=real, is_admin=is_admin, role=role, region=region)
    va = parse_view_as(request.headers.get("x-view-as"))
    if va and is_admin:
        v.role, v.region, v.view_as = va["role"], va["region"], va
    return v
