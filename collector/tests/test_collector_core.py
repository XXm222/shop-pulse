import os
import stat
import threading
import time
from pathlib import Path

from collector.auth_flow import AuthGuard
from collector.client import SyncClient
from collector.config import (
    CollectorConfig,
    ShopConfig,
    SecretsStore,
    load_config,
    load_secrets,
    mask_secrets_for_ui,
    save_config,
    save_secrets,
)
from collector.scheduler import BitLockManager


def test_config_and_secrets_0600_and_masking(tmp_path: Path):
    cfg_path = tmp_path / "config.json"
    sec_path = tmp_path / "secrets.local.json"

    cfg = CollectorConfig(
        node_id="mac-test-01",
        server_url="http://127.0.0.1:8005",
        shops=[
            ShopConfig(
                shop_key="pdd:demo_shop_1",
                platform="pdd",
                name="澄川家居拼多多店",
                shop_id="DEMO-PDD-01",
                team="默认组",
                bit_seq=3,
                bit_name="拼多多",
                credential_ref="pdd_3",
            )
        ],
    )
    save_config(cfg_path, cfg)
    loaded = load_config(cfg_path)
    assert loaded.node_id == "mac-test-01"
    assert loaded.shops[0].bit_seq == 3
    assert loaded.shops[0].credential_ref == "pdd_3"

    secrets = SecretsStore(
        collector_api_token="super-secret-token-1234",
        credentials={"pdd_3": {"account": "13800138000", "password": "MyPassword!99"}},
    )
    save_secrets(sec_path, secrets)
    mode = stat.S_IMODE(os.stat(sec_path).st_mode)
    assert mode == 0o600

    reloaded = load_secrets(sec_path)
    assert reloaded.collector_api_token == "super-secret-token-1234"
    assert reloaded.credentials["pdd_3"]["password"] == "MyPassword!99"

    masked = mask_secrets_for_ui(reloaded)
    serialized = str(masked)
    assert "super-secret-token-1234" not in serialized
    assert "MyPassword!99" not in serialized
    assert masked["has_token"] is True
    assert masked["credentials"]["pdd_3"]["has_password"] is True
    assert masked["credentials"]["pdd_3"]["account_masked"].startswith("138")


def test_outbox_persists_on_failure_and_flushes(tmp_path: Path):
    calls: list[tuple[str, dict]] = []
    should_fail = {"flag": True}

    def fake_transport(method: str, url: str, headers: dict, body: dict):
        calls.append((url, body))
        if should_fail["flag"]:
            raise ConnectionError("server unreachable")
        return 200, {"ok": True}

    client = SyncClient(
        server_url="https://monitor.example.com",
        token="tok-abc",
        node_id="mac-01",
        outbox_dir=tmp_path / "outbox",
        transport=fake_transport,
    )

    ok, res = client.send_or_queue("/api/collector/shop-reports", {"day": "2026-12-18", "shop_key": "pdd:1"})
    assert ok is False
    assert client.outbox_count() == 1

    # Server comes back online -> flush replays queued item and removes file
    should_fail["flag"] = False
    flushed = client.flush_outbox()
    assert flushed == {"sent": 1, "failed": 0, "remaining": 0}
    assert client.outbox_count() == 0
    assert len(calls) == 2


def test_bit_lock_manager_serializes_same_bit_seq():
    locks = BitLockManager()
    events: list[tuple[str, float]] = []

    def worker(tag: str, seq: int, hold: float):
        with locks.acquire(seq):
            events.append((f"{tag}:start", time.monotonic()))
            time.sleep(hold)
            events.append((f"{tag}:end", time.monotonic()))

    t1 = threading.Thread(target=worker, args=("shop4", 4, 0.08))
    t2 = threading.Thread(target=worker, args=("ind4", 4, 0.05))
    t1.start()
    time.sleep(0.01)
    t2.start()
    t1.join()
    t2.join()

    # The first job on bit_seq=4 must finish before the second starts
    first_end = next(ts for name, ts in events if name.endswith(":end"))
    second_start = [ts for name, ts in events if name.endswith(":start")][1]
    assert second_start >= first_end - 0.005


def test_auth_guard_cooldown_and_reset():
    guard = AuthGuard()
    assert guard.can_attempt("2026-12-19", "pdd_3") is True
    guard.record_outcome("2026-12-19", "pdd_3", "needs_manual_verify", "触发滑块验证")
    assert guard.can_attempt("2026-12-19", "pdd_3") is False
    assert guard.can_attempt("2026-12-19", "pdd_3", manual_override=True) is True

    guard.record_outcome("2026-12-19", "tmall_4", "auth_failed", "账号或密码错误")
    assert guard.can_attempt("2026-12-19", "tmall_4") is False
    # Updating credential clears auth_failed block
    guard.clear_credential("tmall_4")
    assert guard.can_attempt("2026-12-19", "tmall_4") is True


def test_engine_runs_different_bit_windows_concurrently(tmp_path: Path):
    from collector.config import ScheduleConfig
    from collector.scheduler import CollectorEngine

    cfg_path = tmp_path / "config.json"
    cfg = CollectorConfig(
        schedule=ScheduleConfig(max_concurrency=2),
        shops=[
            ShopConfig(shop_key="pdd:1", platform="pdd", name="店1", bit_seq=3),
            ShopConfig(shop_key="tmall:2", platform="tmall", name="店2", bit_seq=4),
        ],
    )
    save_config(cfg_path, cfg)

    active = {"now": 0, "peak": 0}
    lock = threading.Lock()

    def fake_exec(shop, day, force=False):
        with lock:
            active["now"] += 1
            active["peak"] = max(active["peak"], active["now"])
        time.sleep(0.08)
        with lock:
            active["now"] -= 1
        return {"shop_key": shop.shop_key, "state": "完整", "uploaded": True}

    eng = CollectorEngine(
        config_path=cfg_path,
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
        shop_executor=fake_exec,
    )
    res = eng.run_once(run_shops=True, run_industry=False)
    assert res["ok"] is True
    assert len(res["shops"]) == 2
    assert active["peak"] == 2


def test_same_platform_shops_serialize_and_circuit_break_on_risk(tmp_path: Path):
    from collector.config import ScheduleConfig
    from collector.scheduler import CollectorEngine

    cfg_path = tmp_path / "config.json"
    cfg = CollectorConfig(
        schedule=ScheduleConfig(max_concurrency=3, shop_stagger_seconds=0),
        shops=[
            ShopConfig(shop_key="pdd:1", platform="pdd", name="拼多多1", bit_seq=3),
            ShopConfig(shop_key="pdd:2", platform="pdd", name="拼多多2", bit_seq=7),
            ShopConfig(shop_key="douyin:1", platform="douyin", name="抖店1", bit_seq=5),
        ],
    )
    save_config(cfg_path, cfg)

    executed: list[str] = []
    pdd_active = {"now": 0, "peak": 0}
    lock = threading.Lock()

    def fake_exec(shop, day, force=False):
        with lock:
            executed.append(shop.shop_key)
            if shop.platform == "pdd":
                pdd_active["now"] += 1
                pdd_active["peak"] = max(pdd_active["peak"], pdd_active["now"])
        time.sleep(0.05)
        with lock:
            if shop.platform == "pdd":
                pdd_active["now"] -= 1
        if shop.shop_key == "pdd:1":
            return {"shop_key": shop.shop_key, "state": "待人工验证", "uploaded": False, "message": "HTTP 429 请求过于频繁"}
        return {"shop_key": shop.shop_key, "state": "完整", "uploaded": True}

    eng = CollectorEngine(
        config_path=cfg_path,
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
        shop_executor=fake_exec,
    )
    res = eng.run_once(run_shops=True, run_industry=False)
    assert res["ok"] is True
    assert pdd_active["peak"] == 1
    by_key = {item["shop_key"]: item for item in res["shops"]}
    assert by_key["pdd:1"]["state"] == "待人工验证"
    assert by_key["pdd:2"]["state"] == "风控暂停"
    assert "pdd:2" not in executed
    assert by_key["douyin:1"]["state"] == "完整"


def test_daily_t1_batch_runs_shops_then_chats_once_per_day(tmp_path: Path):
    from datetime import datetime
    from unittest.mock import patch
    from zoneinfo import ZoneInfo
    from collector.config import ScheduleConfig
    from collector.scheduler import CollectorEngine

    cfg_path = tmp_path / "config.json"
    save_config(
        cfg_path,
        CollectorConfig(
            schedule=ScheduleConfig(start_hour=8, max_concurrency=1, shop_stagger_seconds=0),
            shops=[ShopConfig(shop_key="pdd:1", platform="pdd", name="店1", bit_seq=1, enabled=True)],
        ),
    )
    order: list[str] = []

    def fake_shop(shop, day, force=False):
        order.append(f"shop:{shop.shop_key}")
        return {"shop_key": shop.shop_key, "state": "完整", "uploaded": True}

    def fake_chat(self, shop, day, **kwargs):
        order.append(f"chat:{shop.shop_key}")
        return {"shop_key": shop.shop_key, "day": day, "state": "已完成", "status": "completed", "uploaded": True, "skipped": True}

    eng = CollectorEngine(
        config_path=cfg_path,
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
        shop_executor=fake_shop,
    )
    tz = ZoneInfo("Asia/Shanghai")
    with patch("collector.chats.runner.ChatRunner.run_shop_chat", new=fake_chat):
        assert eng._maybe_run_daily_if_due(datetime(2026, 12, 24, 7, 59, tzinfo=tz)) is False
        assert eng._maybe_run_daily_if_due(datetime(2026, 12, 24, 8, 0, tzinfo=tz)) is True
        assert order == ["shop:pdd:1", "chat:pdd:1"]
        assert eng._maybe_run_daily_if_due(datetime(2026, 12, 24, 14, 0, tzinfo=tz)) is False
        assert eng._maybe_run_daily_if_due(datetime(2026, 12, 25, 8, 0, tzinfo=tz)) is True
        assert order == ["shop:pdd:1", "chat:pdd:1", "shop:pdd:1", "chat:pdd:1"]
