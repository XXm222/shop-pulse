"""Tests for isolated chat_qc.sqlite3 storage, collector sync, auto-QC, and read-only APIs."""

from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app


def _make_client(tmp_path: Path, *, token: str = "secret-chat-token", auth_enabled: bool = False):
    app = create_app(
        database=tmp_path / "shop.sqlite3",
        auth_enabled=auth_enabled,
        collector_api_token=token,
    )
    return TestClient(app), app


def _sample_payload(**overrides):
    base = {
        "node_id": "node-test-01",
        "shop_key": "pdd:demo_shop_1",
        "platform": "pdd",
        "shop_name": "澄川家居旗舰店",
        "business_day": "2026-12-20",
        "run_ts": "2026-12-21T02:00:00Z",
        "chunk_index": 1,
        "chunk_total": 1,
        "collection_status": "completed",
        "source_conversation_count": 1,
        "conversations": [
            {
                "conversation_id": "cid-1001",
                "buyer_key": "buyer-1",
                "buyer_nick": "测试买家",
                "agent_nicks": ["客服小王"],
                "started_at": "2026-12-20T10:00:00+08:00",
                "ended_at": "2026-12-20T10:05:00+08:00",
                "messages": [
                    {
                        "msg_id": "m1",
                        "send_time": "2026-12-20T10:00:00+08:00",
                        "send_ts_ms": 1797732000000,
                        "sender": "测试买家",
                        "raw_role": "buyer",
                        "content_type": "text",
                        "content": "这个尺寸多大？",
                        "display_text": "这个尺寸多大？",
                        "image_urls": [],
                        "raw_payload": {"direction": False},
                    },
                    {
                        "msg_id": "m2",
                        "send_time": "2026-12-20T10:01:00+08:00",
                        "send_ts_ms": 1797732060000,
                        "sender": "客服小王",
                        "raw_role": "agent",
                        "content_type": "text",
                        "content": "亲，这款外径约120cm。",
                        "display_text": "亲，这款外径约120cm。",
                        "image_urls": [],
                        "raw_payload": {"direction": True},
                    },
                ],
            }
        ],
    }
    base.update(overrides)
    return base


def test_chat_db_isolated_and_auto_analyzed(tmp_path: Path):
    client, _ = _make_client(tmp_path)
    assert (tmp_path / "shop.sqlite3").exists()
    assert (tmp_path / "chat_qc.sqlite3").exists()
    res = client.post(
        "/api/collector/chat-sessions",
        json=_sample_payload(),
        headers={"Authorization": "Bearer secret-chat-token"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ingested_conversation_count"] == 1
    assert body["ingested_message_count"] == 2
    assert body["collection_status"] == "completed"
    overview = client.get("/api/chats/overview?day=2026-12-20").json()
    assert overview["analyzed_count"] == 1


def test_chat_upload_requires_bearer_token(tmp_path: Path):
    client, _ = _make_client(tmp_path)
    assert client.post("/api/collector/chat-sessions", json=_sample_payload()).status_code == 401
    assert (
        client.post(
            "/api/collector/chat-sessions",
            json=_sample_payload(),
            headers={"Authorization": "Bearer wrong-token"},
        ).status_code
        == 401
    )


def test_chat_upload_idempotent_and_monotonic_status_guard(tmp_path: Path):
    client, _ = _make_client(tmp_path)
    headers = {"Authorization": "Bearer secret-chat-token"}

    r1 = client.post("/api/collector/chat-sessions", json=_sample_payload(), headers=headers)
    assert r1.status_code == 200
    assert r1.json()["inserted_messages"] == 2

    r2 = client.post("/api/collector/chat-sessions", json=_sample_payload(), headers=headers)
    assert r2.status_code == 200
    assert r2.json()["inserted_messages"] == 0

    older_partial = _sample_payload(
        run_ts="2026-12-21T01:00:00Z",
        collection_status="partial",
        incomplete_reason="older replay",
    )
    r3 = client.post("/api/collector/chat-sessions", json=older_partial, headers=headers)
    assert r3.status_code == 200
    assert r3.json()["collection_status"] == "completed"


def test_chat_readonly_endpoints_list_and_detail(tmp_path: Path):
    client, _ = _make_client(tmp_path)
    headers = {"Authorization": "Bearer secret-chat-token"}
    client.post("/api/collector/chat-sessions", json=_sample_payload(), headers=headers)

    listed = client.get("/api/chats/sessions?shop_key=pdd:demo_shop_1&day=2026-12-20")
    assert listed.status_code == 200
    data = listed.json()
    assert data["total"] == 1
    conv_pk = data["items"][0]["id"]

    detail = client.get(f"/api/chats/sessions/{conv_pk}")
    assert detail.status_code == 200
    assert [m["msg_id"] for m in detail.json()["messages"]] == ["m1", "m2"]
    assert client.get("/api/chats/sessions/does-not-exist").status_code == 404
