"""Admin: in-app role delegation (audited, last-admin guard) and the demo triage reset."""
from __future__ import annotations

import re

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict

from backend.core import identity, lakebase
from backend.core.config import get_settings
from backend.core.errors import BadRequest, Conflict, Forbidden, NotFound
from backend.core.identity import REGIONS, ROLES, Viewer, viewer
from backend.core.reader import read
from backend.domain import notify, store

router = APIRouter(prefix="/api/admin")
EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _admin(v: Viewer) -> None:
    if not v.permissions["admin"]:
        raise Forbidden("admin only")


@router.get("/grants")
def grants(v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings()
        with lakebase.connection() as conn:
            rows = [store.row_iso(r) for r in lakebase.fetch_all(conn, f"SELECT email, role, region, granted_by, granted_at "
                                                                       f"FROM {s.pg_schema}.app_role_grant ORDER BY role, email")]
        have = {(r["email"], r["role"]) for r in rows}
        for e in s.bootstrap_admins:
            if (e, "ADMIN") not in have:
                rows.append({"email": e, "role": "ADMIN", "region": None, "granted_by": "deployment (BOOTSTRAP_ADMINS)",
                             "granted_at": None, "bootstrap": True})
        return rows
    return read("admin.grants", ("lakebase", live), empty=[])


@router.get("/audit")
def audit(v: Viewer = Depends(viewer)) -> dict:
    def live():
        s = get_settings().pg_schema
        with lakebase.connection() as conn:
            return [store.row_iso(r) for r in lakebase.fetch_all(conn, f"SELECT * FROM {s}.access_audit ORDER BY at DESC LIMIT 100")]
    return read("admin.audit", ("lakebase", live), empty=[])


class GrantIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str
    role: str
    region: str | None = None
    reason: str = ""


def _clean(body: GrantIn) -> tuple[str, str, str | None, str]:
    email = body.email.strip().lower()
    role = body.role.strip().upper()
    if not EMAIL.match(email):
        raise BadRequest("a valid email is required")
    if role not in ROLES or role == "VIEWER":
        raise BadRequest(f"role must be one of {[r for r in ROLES if r != 'VIEWER']}")
    region = body.region
    if role == "REGIONAL_LEAD":
        region = next((r for r in REGIONS if r.lower() == (region or "").strip().lower()), None)
        if not region:
            raise BadRequest(f"REGIONAL_LEAD needs a region: {list(REGIONS)}")
    else:
        region = None
    reason = (body.reason or "").strip()
    if len(reason) < 5:
        raise BadRequest("a reason (at least 5 characters) is required", code="reason_required")
    return email, role, region, reason


@router.post("/grants")
def grant(body: GrantIn, v: Viewer = Depends(viewer)) -> dict:
    _admin(v)
    email, role, region, reason = _clean(body)
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        with conn.transaction():
            if lakebase.fetch_all(conn, f"SELECT 1 FROM {s}.app_role_grant WHERE email = %s AND role = %s", (email, role)):
                raise Conflict(f"{email} already has {role}", code="conflict")
            conn.execute(f"INSERT INTO {s}.app_role_grant (email, role, region, granted_by, reason) VALUES (%s,%s,%s,%s,%s)",
                         (email, role, region, v.email, reason))
            conn.execute(f"INSERT INTO {s}.access_audit (audit_id, actor, action, target_email, role, region, reason) "
                         f"VALUES (%s,%s,'GRANT',%s,%s,%s,%s)", (notify.new_id("aud"), v.email, email, role, region, reason))
            row = lakebase.fetch_all(conn, f"SELECT email, role, region, granted_by, granted_at FROM {s}.app_role_grant "
                                           f"WHERE email = %s AND role = %s", (email, role))[0]
    identity.invalidate(email)
    return {"grant": store.row_iso(row)}


class RevokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: str
    role: str
    reason: str = ""


@router.post("/grants/revoke")
def revoke(body: RevokeIn, v: Viewer = Depends(viewer)) -> dict:
    _admin(v)
    email, role = body.email.strip().lower(), body.role.strip().upper()
    reason = (body.reason or "").strip()
    if len(reason) < 5:
        raise BadRequest("a reason (at least 5 characters) is required", code="reason_required")
    s = get_settings()
    if role == "ADMIN" and email in s.bootstrap_admins:
        raise Conflict(f"{email} is a bootstrap admin of this deployment (BOOTSTRAP_ADMINS) and cannot be revoked in-app",
                       code="last_admin")
    with lakebase.connection() as conn:
        with conn.transaction():
            rows = lakebase.fetch_all(conn, f"SELECT region FROM {s.pg_schema}.app_role_grant WHERE email = %s AND role = %s FOR UPDATE",
                                      (email, role))
            if not rows:
                raise NotFound(f"{email} does not have {role}")
            if role == "ADMIN":
                others = lakebase.fetch_all(conn, f"SELECT count(*) AS n FROM {s.pg_schema}.app_role_grant WHERE role = 'ADMIN' "
                                                  f"AND email <> %s", (email,))[0]["n"]
                if others + len([e for e in s.bootstrap_admins if e != email]) == 0:
                    raise Conflict("cannot revoke the last admin", code="last_admin")
            conn.execute(f"DELETE FROM {s.pg_schema}.app_role_grant WHERE email = %s AND role = %s", (email, role))
            conn.execute(f"INSERT INTO {s.pg_schema}.access_audit (audit_id, actor, action, target_email, role, region, reason) "
                         f"VALUES (%s,%s,'REVOKE',%s,%s,%s,%s)", (notify.new_id("aud"), v.email, email, role, rows[0]["region"], reason))
    identity.invalidate(email)
    return {"revoked": True}


class ResetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = ""


@router.post("/reset-triage")
def reset_triage(body: ResetIn, v: Viewer = Depends(viewer)) -> dict:
    _admin(v)
    reason = (body.reason or "").strip()
    if len(reason) < 5:
        raise BadRequest("a reason (at least 5 characters) is required", code="reason_required")
    s = get_settings().pg_schema
    with lakebase.connection() as conn:
        with conn.transaction():
            rows = lakebase.fetch_all(conn, f"SELECT item_id, status FROM {s}.watch_item WHERE status IN "
                                            f"('ACKNOWLEDGED','ASSIGNED','DISMISSED') FOR UPDATE")
            for r in rows:
                conn.execute(f"UPDATE {s}.watch_item SET status = 'NEW', owner = NULL, acknowledged_by = NULL, "
                             f"acknowledged_at = NULL, note = NULL, resolved_at = NULL, updated_at = now() WHERE item_id = %s",
                             (r["item_id"],))
                conn.execute(f"INSERT INTO {s}.watch_item_event (event_id, item_id, actor, event_type, from_status, to_status, "
                             f"reason, source) VALUES (%s,%s,%s,'REOPENED',%s,'NEW',%s,'app')",
                             (notify.new_id("evt"), r["item_id"], v.email, r["status"], f"Demo reset: {reason}"))
    return {"reset": len(rows)}
