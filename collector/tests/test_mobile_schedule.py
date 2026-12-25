"""Tests for 10:00 staggered mobile industry scheduling and local console mobile APIs."""

from __future__ import annotations

import json
import threading
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

from collector.config import CollectorConfig, MobileIndustryConfig, save_config, save_secrets, SecretsStore
from collector.scheduler import CollectorEngine
from collector.web_ui import create_console_server

TZ = ZoneInfo("Asia/Shanghai")


def test_mobile_schedule_staggers_after_shops_and_runs_once_per_day(tmp_path):
    cfg_path = tmp_path / "config.json"
    sec_path = tmp_path / "secrets.local.json"
    cfg = CollectorConfig(
        mobile_industry=MobileIndustryConfig(enabled=True, start_hour=10, platforms=["pdd", "douyin"])
    )
    save_config(cfg_path, cfg)
    save_secrets(sec_path, SecretsStore())

    calls: list[dict] = []

    def fake_mobile(**kwargs):
        calls.append(kwargs)
        return {"ok": True, "summary": "搜索 2 组 · 详情 2 款", "platforms": {}}

    engine = CollectorEngine(
        config_path=cfg_path,
        secrets_path=sec_path,
        runtime_dir=tmp_path / "rt",
        mobile_executor=fake_mobile,
    )

    # 09:30 -> before 10:00 start_hour, should NOT run
    assert engine._maybe_run_mobile_if_due(datetime(2026, 12, 25, 9, 30, tzinfo=TZ)) is False
    assert len(calls) == 0

    # 10:05 while BitBrowser shop is still running -> staggers cleanly, should NOT run
    engine.running_task = "shop:pdd:demo_01"
    assert engine._maybe_run_mobile_if_due(datetime(2026, 12, 25, 10, 5, tzinfo=TZ)) is False
    assert len(calls) == 0

    # 10:10 once BitBrowser is idle -> runs once!
    engine.running_task = ""
    assert engine._maybe_run_mobile_if_due(datetime(2026, 12, 25, 10, 10, tzinfo=TZ)) is True
    assert len(calls) == 1

    # 11:00 same day -> already done today, does NOT repeat!
    assert engine._maybe_run_mobile_if_due(datetime(2026, 12, 25, 11, 0, tzinfo=TZ)) is False
    assert len(calls) == 1

    # Next day 10:02 -> runs again!
    assert engine._maybe_run_mobile_if_due(datetime(2026, 12, 26, 10, 2, tzinfo=TZ)) is True
    assert len(calls) == 2


def test_console_mobile_config_and_run_endpoints(tmp_path):
    cfg_path = tmp_path / "config.json"
    sec_path = tmp_path / "secrets.local.json"
    save_config(cfg_path, CollectorConfig())
    save_secrets(sec_path, SecretsStore())

    ran = threading.Event()

    def fake_mobile(**kwargs):
        ran.set()
        return {"ok": True, "summary": "ok", "platforms": {}}

    engine = CollectorEngine(
        config_path=cfg_path,
        secrets_path=sec_path,
        runtime_dir=tmp_path / "rt",
        mobile_executor=fake_mobile,
    )
    srv = create_console_server(engine, host="127.0.0.1", port=0)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        # PUT /api/mobile/config
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/mobile/config",
            data=json.dumps(
                {
                    "enabled": True,
                    "start_hour": 11,
                    "platforms": ["pdd", "jd"],
                    "keywords": "泡澡桶, 折叠泡澡桶",
                    "search_limit": 15,
                    "detail_limit": 3,
                }
            ).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="PUT",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200

        # GET /api/state reflects updated mobile_industry
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=5) as resp:
            st = json.loads(resp.read())
            mob = st["config"]["mobile_industry"]
            assert mob["start_hour"] == 11
            assert mob["platforms"] == ["pdd", "jd"]
            assert mob["keywords"] == ["泡澡桶", "折叠泡澡桶"]
            assert mob["search_limit"] == 15
            assert mob["detail_limit"] == 3

        # POST /api/actions/run-mobile triggers background execution
        req2 = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/actions/run-mobile",
            data=json.dumps({"platforms": ["pdd"]}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=5) as resp:
            assert resp.status == 200
        assert ran.wait(timeout=3.0)
    finally:
        srv.shutdown()
        srv.server_close()
