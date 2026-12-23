"""Tests for chat cleaning, generic QC rules, overview, and review workflow."""

from pathlib import Path

from fastapi.testclient import TestClient

from app.chat_cleaner import clean_conversation, detect_quick_replies
from app.main import create_app


def _client(tmp_path: Path):
    app = create_app(
        database=tmp_path / "shop.sqlite3",
        auth_enabled=False,
        collector_api_token="tok",
    )
    return TestClient(app)


def test_clean_message_strips_tmall_and_pdd_noise():
    conv = {
        "id": "c1",
        "platform": "pdd",
        "buyer_key": "b1",
        "messages": [
            {"msg_id": "1", "raw_role": "buyer", "content_type": "text", "content": "请处理消费者服务工单", "raw_payload": {"type": "8"}},
            {"msg_id": "2", "raw_role": "buyer", "content_type": "text", "content": "您接待过此消费者，为避免插嘴、抢答，机器人已暂停接待", "raw_payload": {"type": "31"}},
            {"msg_id": "3", "raw_role": "agent", "sender": "店:服务助手", "content_type": "text", "content": "欢迎光临", "raw_payload": {}},
            {"msg_id": "4", "raw_role": "buyer", "content_type": "text", "content": "这个尺寸多大？", "raw_payload": {"type": "0"}},
            {"msg_id": "5", "raw_role": "agent", "sender": "客服小安", "content_type": "text", "content": "好的", "raw_payload": {"type": "0"}},
        ],
    }
    cleaned = clean_conversation(conv)
    assert cleaned["effective_count"] == 3
    assert cleaned["robot_count"] == 1
    assert cleaned["buyer_count"] == 1
    assert cleaned["agent_count"] == 1


def test_detect_quick_replies_across_three_conversations():
    convs = [
        {"id": f"c{i}", "cleaned_messages": [{"role": "agent", "is_noise": False, "text": "亲亲您好，欢迎光临本店有什么可以帮您？"}]}
        for i in range(3)
    ]
    qr = detect_quick_replies(convs)
    assert "亲亲您好，欢迎光临本店有什么可以帮您？" in qr


def test_analyze_overview_and_review_workflow(tmp_path: Path):
    client = _client(tmp_path)
    headers = {"Authorization": "Bearer tok"}
    payload = {
        "node_id": "node-1",
        "shop_key": "tmall:demo_shop_2",
        "platform": "tmall",
        "shop_name": "青石居家旗舰店",
        "business_day": "2026-12-20",
        "collection_status": "completed",
        "conversations": [
            {
                "conversation_id": "cid-risk",
                "buyer_key": "u1",
                "buyer_nick": "生气买家",
                "agent_nicks": ["客服A"],
                "messages": [
                    {"msg_id": "m1", "raw_role": "buyer", "content": "快递丢了怎么处理，我要投诉你们！", "send_time": "2026-12-20T10:00:00+08:00"},
                    {"msg_id": "m2", "raw_role": "agent", "sender": "客服A", "content": "这个不归我管，你自己去联系快递吧", "send_time": "2026-12-20T10:01:00+08:00"},
                ],
            },
            {
                "conversation_id": "cid-curt",
                "buyer_key": "u2",
                "buyer_nick": "提问买家",
                "agent_nicks": ["客服B"],
                "messages": [
                    {"msg_id": "m3", "raw_role": "buyer", "content": "请问今天能发货吗？", "send_time": "2026-12-20T11:00:00+08:00"},
                    {"msg_id": "m4", "raw_role": "agent", "sender": "客服B", "content": "好的", "send_time": "2026-12-20T11:01:00+08:00"},
                ],
            },
        ],
    }
    assert client.post("/api/collector/chat-sessions", json=payload, headers=headers).status_code == 200

    res = client.post("/api/chats/analyze", json={"day": "2026-12-20"})
    assert res.status_code == 200
    assert res.json()["scanned"] == 2
    assert res.json()["risk_count"] == 2

    ov = client.get("/api/chats/overview?day=2026-12-20").json()
    assert ov["total_conversations"] == 2
    assert ov["risk_counts"]["P0"] == 1
    assert ov["risk_counts"]["P2"] == 1
    assert ov["ai_configured"] is False

    issues = client.get("/api/chats/issues?day=2026-12-20").json()["items"]
    assert len(issues) == 2
    assert issues[0]["risk_level"] == "P0"

    high = client.get("/api/chats/issues", params={"risk_level": "high", "q": "快递"}).json()
    assert high["total"] == 1 and high["items"][0]["id"] == issues[0]["id"]
    for query in ("提问买家", "客服B", "今天能发货"):
        found = client.get("/api/chats/issues", params={"q": query}).json()
        assert found["total"] == 1 and found["items"][0]["id"] == issues[1]["id"]
    assert client.get("/api/chats/issues", params={"q": "%"}).json()["total"] == 0

    pk = issues[0]["id"]
    rv = client.post(f"/api/chats/sessions/{pk}/review", json={"status": "confirmed", "note": "已安排一对一复盘"})
    assert rv.status_code == 200
    assert rv.json()["analysis"]["review_status"] == "confirmed"

    ai = client.post(f"/api/chats/sessions/{pk}/ai-analyze")
    assert ai.status_code == 503
    assert "未配置大模型接口" in ai.json()["detail"]
