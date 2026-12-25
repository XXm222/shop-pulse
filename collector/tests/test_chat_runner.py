"""Unit tests for collector chat config, delta upload runner, auth isolation, and CLI/web UI."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from unittest.mock import patch

from collector.auth_flow import AuthGuard
from collector.chats.normalizers import build_upload_chunks, group_messages_by_conversation, load_manifest, save_manifest
from collector.chats.runner import ChatRunner, EXIT_MANUAL_VERIFY, chat_auth_key
from collector.client import SyncClient
from collector.config import CollectorConfig, ShopConfig


def _make_shop(**overrides) -> ShopConfig:
    base = dict(
        shop_key="douyin:demo_shop_3",
        platform="douyin",
        name="七澜家居旗舰店",
        shop_id="DEMO-DY-01",
        bit_seq=5,
        bit_name="抖音",
        credential_ref="douyin_5",
        enabled=True,
        chat_enabled=True,
    )
    base.update(overrides)
    return ShopConfig(**base)


def test_config_backward_compatibility_defaults():
    legacy = {
        "node_id": "mac-legacy",
        "server_url": "http://127.0.0.1:8005",
        "shops": [{"shop_key": "pdd:1", "platform": "pdd", "name": "旧店", "bit_seq": 3}],
    }
    cfg = CollectorConfig.from_dict(legacy)
    assert cfg.chat.enabled is True
    assert cfg.chat.lookback_days == 1
    assert cfg.chat.batch_size_per_run == 20
    assert cfg.chat.partial_poll_interval_seconds == 180
    assert cfg.chat.upload_chunk_size == 50
    assert cfg.shops[0].chat_enabled is True


def test_group_messages_and_build_chunks(tmp_path: Path):
    msg_file = tmp_path / "messages.jsonl"
    lines = [
        {"conversation_id": "c1", "msg_id": "m1", "send_time": "2026-12-20T10:00:00+08:00", "send_ts_ms": 1000, "raw_role": "buyer", "content": "hi"},
        {"conversation_id": "c1", "msg_id": "m1", "send_time": "2026-12-20T10:00:00+08:00", "send_ts_ms": 1000, "raw_role": "buyer", "content": "hi"},
        {"conversation_id": "c2", "msg_id": "m2", "send_time": "2026-12-20T11:00:00+08:00", "send_ts_ms": 2000, "raw_role": "agent", "agent_nick": "客服A", "content": "hello"},
    ]
    msg_file.write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in lines) + "\n", encoding="utf-8")

    grouped = group_messages_by_conversation(msg_file, only_cids={"c1", "c2"})
    assert len(grouped["c1"]["messages"]) == 1
    assert grouped["c2"]["agent_nicks"] == ["客服A"]

    chunks = build_upload_chunks(
        node_id="n1",
        shop_key="douyin:1",
        platform="douyin",
        shop_name="店A",
        business_day="2026-12-20",
        run_ts="2026-12-21T00:00:00Z",
        collection_status="completed",
        source_conversation_count=2,
        incomplete_reason="",
        conversations=list(grouped.values()),
        chunk_size=1,
    )
    assert len(chunks) == 2
    assert chunks[0]["chunk_index"] == 1 and chunks[0]["chunk_total"] == 2
    assert chunks[1]["chunk_index"] == 2 and chunks[1]["chunk_total"] == 2


def test_chat_runner_delta_upload_and_auth_isolation(tmp_path: Path):
    posted: list[dict] = []

    def fake_transport(method, url, headers, body):
        posted.append(body)
        return 200, {"ok": True}

    cfg = CollectorConfig(shops=[_make_shop()])
    client = SyncClient(
        server_url="http://127.0.0.1:8005",
        token="tok",
        node_id="n1",
        outbox_dir=tmp_path / "outbox",
        transport=fake_transport,
    )
    guard = AuthGuard()
    from collector.scheduler import BitLockManager

    runner = ChatRunner(
        cfg=cfg,
        client=client,
        bit_locks=BitLockManager(),
        auth_guard=guard,
        runtime_dir=tmp_path / "runtime",
        logger=lambda *_: None,
    )
    shop = cfg.shops[0]
    out_dir = runner.shop_day_dir(shop.shop_key, "2026-12-20")

    # Simulate partial batch #1 -> triggers manual verify on batch #2
    def fake_proc_batch1(cmd, env, cwd, capture_output, text, timeout, input=""):
        assert input == ""  # no secrets passed -> empty stdin
        save_manifest(
            out_dir / "manifest.json",
            {
                "shop_key": shop.shop_key,
                "platform": "douyin",
                "business_day": "2026-12-20",
                "status": "partial",
                "source_conversation_count": 2,
                "completed_cids": ["c1"],
                "uploaded_cids": [],
                "message_count": 1,
            },
        )
        (out_dir / "messages.jsonl").write_text(
            json.dumps({"conversation_id": "c1", "msg_id": "m1", "raw_role": "buyer", "content": "1"}) + "\n",
            encoding="utf-8",
        )
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    with patch("collector.chats.runner.subprocess.run", side_effect=fake_proc_batch1):
        res1 = runner.run_shop_chat(shop, "2026-12-20", manual=True)
    assert res1["status"] == "partial"
    assert len(posted) == 1
    assert [c["conversation_id"] for c in posted[0]["conversations"]] == ["c1"]
    assert load_manifest(out_dir / "manifest.json")["uploaded_cids"] == ["c1"]

    # Batch #2 adds c2 but exits with EXIT_MANUAL_VERIFY (10): must upload only delta c2 and lock ONLY chat:douyin_5
    def fake_proc_verify(cmd, env, cwd, capture_output, text, timeout, input=""):
        m = load_manifest(out_dir / "manifest.json")
        m["completed_cids"] = ["c1", "c2"]
        m["message_count"] = 2
        save_manifest(out_dir / "manifest.json", m)
        with (out_dir / "messages.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps({"conversation_id": "c2", "msg_id": "m2", "raw_role": "buyer", "content": "2"}) + "\n")
        (out_dir / "summary.json").write_text(json.dumps({"message": "出现滑块验证"}), encoding="utf-8")
        return subprocess.CompletedProcess(cmd, EXIT_MANUAL_VERIFY, stdout="", stderr="")

    with patch("collector.chats.runner.subprocess.run", side_effect=fake_proc_verify):
        res2 = runner.run_shop_chat(shop, "2026-12-20", manual=True)

    assert res2["state"] == "待人工验证"
    assert len(posted) == 2
    assert [c["conversation_id"] for c in posted[1]["conversations"]] == ["c2"]

    # AuthGuard isolation: chat:douyin_5 is locked, shared douyin_5 (shop/industry) is NOT locked
    today = runner._today()
    assert guard.can_attempt(today, chat_auth_key("douyin_5")) is False
    assert guard.can_attempt(today, "douyin_5") is True


def test_chat_runner_pipes_stdin_creds_and_handles_auth_failed(tmp_path: Path):
    from collector.chats.runner import EXIT_AUTH_FAILED
    from collector.config import SecretsStore
    from collector.scheduler import BitLockManager

    cfg = CollectorConfig(shops=[_make_shop()])
    secrets = SecretsStore(credentials={"douyin_5": {"account": "a@b.com", "password": "pw"}})
    client = SyncClient(
        server_url="http://127.0.0.1:8005",
        token="tok",
        node_id="n1",
        outbox_dir=tmp_path / "outbox",
        transport=lambda m, u, h, b: (200, {"ok": True}),
    )
    guard = AuthGuard()
    runner = ChatRunner(
        cfg=cfg,
        secrets=secrets,
        client=client,
        bit_locks=BitLockManager(),
        auth_guard=guard,
        runtime_dir=tmp_path / "runtime",
        logger=lambda *_: None,
    )
    seen_input: list[str] = []

    def fake_auth_fail(cmd, env, cwd, capture_output, text, timeout, input=""):
        seen_input.append(input)
        return subprocess.CompletedProcess(cmd, EXIT_AUTH_FAILED, stdout="", stderr="账号或密码错误")

    with patch("collector.chats.runner.subprocess.run", side_effect=fake_auth_fail):
        res = runner.run_shop_chat(cfg.shops[0], "2026-12-20", manual=True)
    assert res["state"] == "待登录"
    assert json.loads(seen_input[0]) == {"account": "a@b.com", "password": "pw"}
    assert guard.can_attempt(runner._today(), chat_auth_key("douyin_5")) is False


def test_run_chats_once_follows_shop_enabled_flag(tmp_path: Path):
    from collector.config import save_config
    from collector.scheduler import CollectorEngine

    cfg_path = tmp_path / "config.json"
    save_config(
        cfg_path,
        CollectorConfig(
            shops=[
                _make_shop(shop_key="pdd:on_chat_on", platform="pdd", bit_seq=1, enabled=True, chat_enabled=True),
                _make_shop(shop_key="pdd:on_chat_off", platform="pdd", bit_seq=2, enabled=True, chat_enabled=False),
                _make_shop(shop_key="pdd:off_chat_on", platform="pdd", bit_seq=3, enabled=False, chat_enabled=True),
            ]
        ),
    )
    engine = CollectorEngine(
        config_path=cfg_path,
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
    )
    called: list[str] = []

    def fake_run_shop_chat(self, shop, day, **kwargs):
        called.append(shop.shop_key)
        return {"shop_key": shop.shop_key, "day": day, "state": "已完成", "status": "completed", "uploaded": True, "skipped": True}

    with patch("collector.chats.runner.ChatRunner.run_shop_chat", new=fake_run_shop_chat):
        res = engine.run_chats_once(day="2026-12-22", manual=True)
    assert res["ok"] is True
    assert called == ["pdd:on_chat_on"]
