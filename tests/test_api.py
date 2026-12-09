"""API contract with fakes: reads never 5xx (degrade to a labelled envelope), writes fail loudly."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

import app as app_module
from backend.core import identity, lakebase
from backend.core.errors import StoreUnavailable
from backend.core.sqlrun import SqlError, WarehouseRunner
from backend.routers import ops

READS = ["/api/me", "/api/digests/current", "/api/digests", "/api/digests/dg-x", "/api/channels/GCH-1001",
         "/api/watch-items", "/api/watch-items/wi-x/events", "/api/chat/suggestions", "/api/chat/threads",
         "/api/chat/threads/th-x", "/api/chat/messages/cm-x", "/api/agent/runs/ar-x", "/api/mapping", "/api/pipelines",
         "/api/pipelines/runs/1", "/api/alerting", "/api/alerting/history", "/api/outbox", "/api/outbox/msg-x",
         "/api/data-model", "/api/platform/resources", "/api/admin/grants", "/api/admin/audit"]


def _down(*a, **k):
    raise StoreUnavailable("Lakebase unavailable (test)")


class _DeadClient:
    def __getattr__(self, name):
        raise RuntimeError("workspace API unavailable (test)")


@pytest.fixture()
def client(monkeypatch):
    identity.invalidate()
    monkeypatch.setattr(lakebase, "connection", _down)
    monkeypatch.setattr(WarehouseRunner, "query", lambda *a, **k: (_ for _ in ()).throw(SqlError("warehouse down (test)")))
    for mod in ("backend.core.config", "backend.routers.ops", "backend.routers.platform", "backend.domain.genie",
                "backend.domain.agent"):
        monkeypatch.setattr(f"{mod}.workspace_client", lambda: _DeadClient(), raising=False)
    return TestClient(app_module.app)


@pytest.mark.parametrize("path", READS)
def test_reads_never_5xx_when_every_store_is_down(client, path):
    r = client.get(path)
    assert r.status_code == 200, (path, r.text)
    body = r.json()
    assert set(body) >= {"source", "as_of", "data"}
    assert body["source"] in ("synthetic", "lakebase", "live", "warehouse")


def test_health_reports_degraded(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "degraded"


def test_spa_and_unknown_api(client):
    assert client.get("/api/nope").status_code == 404
    assert client.get("/weekly").status_code == 200


def test_viewer_cannot_triage(client):
    r = client.post("/api/watch-items/wi-1/action", json={"action": "ACKNOWLEDGE"}, headers={"X-Debug-Email": "someone@example.com"})
    assert r.status_code == 403 and r.json()["code"] == "forbidden"


def test_admin_triage_with_store_down_is_503(client):
    r = client.post("/api/watch-items/wi-1/action", json={"action": "ACKNOWLEDGE"})
    assert r.status_code == 503 and r.json()["code"] == "store_unavailable"


def test_unknown_field_is_400(client):
    r = client.post("/api/watch-items/wi-1/action", json={"action": "ACKNOWLEDGE", "sneaky": 1})
    assert r.status_code == 400 and r.json()["code"] == "validation"


def test_viewer_cannot_run_job(client):
    r = client.post("/api/pipelines/run", json={}, headers={"X-Debug-Email": "someone@example.com"})
    assert r.status_code == 403


def test_run_now_rejects_non_sunday(client):
    r = client.post("/api/pipelines/run", json={"as_of_week": "2026-12-07"})
    assert r.status_code == 400


def test_run_now_conflicts_with_an_active_run(client, monkeypatch):
    fake = SimpleNamespace(jobs=SimpleNamespace(list_runs=lambda **k: [SimpleNamespace(run_id=42)]))
    monkeypatch.setattr(ops, "workspace_client", lambda: fake)
    r = client.post("/api/pipelines/run", json={"as_of_week": "auto"})
    assert r.status_code == 409 and "42" in r.json()["detail"]


def test_rule_edit_needs_reason_and_permission(client):
    assert client.put("/api/alerting/rules/NEGATIVE_NET_REVENUE", json={"threshold_value": 5000}).status_code == 400
    r = client.put("/api/alerting/rules/NEGATIVE_NET_REVENUE", json={"threshold_value": 5000, "reason": "tighten for Q4"},
                   headers={"X-Debug-Email": "someone@example.com"})
    assert r.status_code == 403


def test_admin_grant_validation(client):
    assert client.post("/api/admin/grants", json={"email": "x@example.com", "role": "ADMIN", "reason": "pilot"},
                       headers={"X-Debug-Email": "someone@example.com"}).status_code == 403
    assert client.post("/api/admin/grants", json={"email": "not-an-email", "role": "ADMIN", "reason": "pilot"}).status_code == 400
    assert client.post("/api/admin/grants", json={"email": "x@example.com", "role": "REGIONAL_LEAD", "reason": "pilot"}).status_code == 400


def test_bootstrap_admin_cannot_be_revoked(client):
    r = client.post("/api/admin/grants/revoke", json={"email": "admin.user@example.com", "role": "ADMIN", "reason": "test it"})
    assert r.status_code == 409 and r.json()["code"] == "last_admin"


def test_view_as_only_for_admins(client):
    me = client.get("/api/me", headers={"X-View-As": "REGIONAL_LEAD:APAC"}).json()["data"]
    assert me["effective"] == {"role": "REGIONAL_LEAD", "region": "APAC"} and me["is_admin"]
    other = client.get("/api/me", headers={"X-View-As": "ADMIN", "X-Debug-Email": "someone@example.com"}).json()["data"]
    assert other["effective"]["role"] == "VIEWER" and other["view_as"] is None


def test_mapping_exports(client):
    csv = client.get("/api/mapping/export.csv")
    assert csv.status_code == 200 and csv.text.startswith("mapping_id,source_system")
    md = client.get("/api/mapping/export.md")
    assert md.status_code == 200 and "| M-NS-01 |" in md.text


def test_shipped_snapshot_serves_labelled_synthetic_digest(client):
    from backend.data import snapshot

    if not snapshot.PATH.is_file():
        pytest.skip("snapshot.json not exported yet")
    body = client.get("/api/digests/current", headers={"X-View-As": "REGIONAL_LEAD:APAC"}).json()
    assert body["source"] == "synthetic" and body["degraded_reason"]
    d = body["data"]
    assert list(d["sections"]["top"]) == ["APAC"] and d["view_note"]
    assert all(i["redacted"] for i in d["sections"]["compliance"])
    ch = client.get(f"/api/channels/{d['sections']['top']['APAC'][0]['golden_channel_id']}",
                    headers={"X-View-As": "REGIONAL_LEAD:APAC"}).json()
    assert ch["source"] == "synthetic" and all(c["summary"] is None for c in ch["data"]["compliance"])


def test_run_trigger_labels():
    assert ops._trigger_label("APP_RUN_NOW", "ONE_TIME") == "ONE_TIME"
    assert ops._trigger_label("BACKFILL", "ONE_TIME") == "BACKFILL"
    assert ops._trigger_label("SCHEDULE", "PERIODIC") == "PERIODIC"
    assert ops._trigger_label(None, None) == "ONE_TIME"
