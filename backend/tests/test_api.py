"""Core API tests for ShopPulse pure-SQLite backend (no real.json, no PostgreSQL, no SSO)."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def _client(tmp_path: Path, *, auth_enabled: bool = False, collector_token: str = "tok-demo-123"):
    app = create_app(
        database=tmp_path / "shop.sqlite3",
        auth_enabled=auth_enabled,
        collector_api_token=collector_token,
    )
    return TestClient(app)


def test_startup_without_real_json(tmp_path: Path):
    client = _client(tmp_path)
    res = client.get("/api/datasets")
    assert res.status_code == 200
    datasets = res.json()
    demo_days = [d for d in datasets if d["mode"] == "demo"]
    real_days = [d for d in datasets if d["mode"] == "real"]
    assert len(demo_days) >= 1
    assert demo_days[0]["shops"] == 50
    assert real_days == []

    dash = client.get(f"/api/demo/{demo_days[0]['day']}/dashboard")
    assert dash.status_code == 200
    body = dash.json()
    assert len(body["shops"]) == 50
    assert body["summary"]["sales"] > 0
    assert client.get("/api/health").json()["service"] == "shop-pulse"


def test_collector_shop_upload_and_assembly(tmp_path: Path):
    client = _client(tmp_path, collector_token="secret-sync-token")
    headers = {"Authorization": "Bearer secret-sync-token", "X-Collector-Node": "node-test"}

    hb = client.post(
        "/api/collector/heartbeat",
        json={"node_id": "node-test", "configured_shops": 1},
        headers=headers,
    )
    assert hb.status_code == 200
    assert hb.json()["ok"] is True

    report = {
        "day": "2026-12-20",
        "shop_key": "pdd:demo_shop_1",
        "shop_id": "DEMO-101",
        "name": "澄川家居拼多多店",
        "platform": "拼多多",
        "team": "运营一组",
        "state": "完整",
        "metrics": {
            "sales": 3200.5,
            "orders": 42,
            "buyers": 40,
            "ad": 500.0,
            "refund": 120.0,
        },
        "products": [
            {
                "id": "SKU-001",
                "title": "轻便折叠浴桶",
                "value": 3200.5,
                "qty": 42,
                "uv": 310,
            }
        ],
    }
    up = client.post("/api/collector/shop-reports", json=report, headers=headers)
    assert up.status_code == 200
    assert up.json()["ok"] is True
    assert up.json()["shop_idx"] == 0

    dash = client.get("/api/real/2026-12-20/dashboard")
    assert dash.status_code == 200
    data = dash.json()
    assert len(data["shops"]) == 1
    assert data["shops"][0]["name"] == "澄川家居拼多多店"
    assert data["summary"]["sales"] == 3200.5


def test_local_auth_login_and_logout(tmp_path: Path):
    client = _client(tmp_path, auth_enabled=True)
    assert client.get("/api/datasets").status_code == 401

    cfg = client.get("/api/auth/config").json()
    assert cfg["auth_enabled"] is True
    assert cfg["sso_enabled"] is False
    assert cfg["authenticated"] is False

    login_res = client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "Admin@123456"},
    )
    assert login_res.status_code == 200
    assert "sp_session" in login_res.cookies
    assert "sp_csrf" in login_res.cookies
    csrf = login_res.json()["csrf_token"]

    me = client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "admin"
    assert me.json()["must_change_password"] is True
    assert "allowed_shops" not in me.json()
    # Server-side enforcement: default admin must change initial password before accessing business OR admin APIs
    assert client.get("/api/datasets").status_code == 403
    assert client.get("/api/auth/users").status_code == 403
    bypass = client.post(
        "/api/auth/users",
        json={
            "username": "evil_admin",
            "display_name": "Bypass",
            "password": "EvilPassword123",
            "role": "admin",
            "must_change_password": False,
        },
        headers={"X-CSRFToken": csrf},
    )
    assert bypass.status_code == 403

    ch = client.post(
        "/api/auth/change-password",
        json={"old_password": "Admin@123456", "new_password": "NewStrongPass99"},
        headers={"X-CSRFToken": csrf},
    )
    assert ch.status_code == 200
    assert client.get("/api/datasets").status_code == 200
    assert client.get("/api/auth/users").status_code == 200

    # Unimplemented allowed_shops field is rejected instead of silently ignored
    bad_field = client.post(
        "/api/auth/users",
        json={
            "username": "ops_a",
            "display_name": "Ops",
            "password": "OpsPassword123",
            "role": "viewer",
            "allowed_shops": ["shop-1"],
        },
        headers={"X-CSRFToken": csrf},
    )
    assert bad_field.status_code == 422

    # Chat QC mutation accepts X-CSRFToken when auth_enabled=True
    an = client.post("/api/chats/analyze", json={}, headers={"X-CSRFToken": csrf})
    assert an.status_code == 200

    out = client.post("/api/auth/logout", headers={"X-CSRFToken": csrf})
    assert out.status_code == 200
    assert client.get("/api/datasets").status_code == 401


def test_collector_rejects_placeholder_token(tmp_path: Path):
    client = _client(tmp_path, collector_token="change-me-to-a-long-random-token")
    res = client.post(
        "/api/collector/heartbeat",
        json={"node_id": "n1"},
        headers={"Authorization": "Bearer change-me-to-a-long-random-token"},
    )
    assert res.status_code == 503


def test_chat_ai_env_vars_match_docs(monkeypatch):
    from app.chat_analyzer import ai_configured

    monkeypatch.delenv("QC_AI_BASE_URL", raising=False)
    monkeypatch.delenv("QC_AI_API_KEY", raising=False)
    monkeypatch.delenv("QC_AI_MODEL", raising=False)
    monkeypatch.setenv("CHAT_AI_API_URL", "https://api.example.com/v1")
    monkeypatch.setenv("CHAT_AI_API_KEY", "sk-demo")
    monkeypatch.setenv("CHAT_AI_MODEL", "gpt-4o-mini")
    assert ai_configured() is True
