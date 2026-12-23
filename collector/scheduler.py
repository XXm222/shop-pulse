"""Per-BitBrowser-window mutex locks and unified local collector daemon engine."""

from __future__ import annotations

import json
import random
import socket
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from . import __version__
from .auth_flow import AuthGuard
from .client import SyncClient
from .config import (
    DEFAULT_CONFIG_PATH,
    DEFAULT_RUNTIME_DIR,
    DEFAULT_SECRETS_PATH,
    CollectorConfig,
    SecretsStore,
    load_config,
    load_secrets,
)


class BitLockManager:
    """Ensures no two shop/chat tasks access the same bit_seq concurrently."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: dict[int, threading.Lock] = {}

    @contextmanager
    def acquire(self, bit_seq: int):
        with self._guard:
            lock = self._locks.setdefault(int(bit_seq), threading.Lock())
        lock.acquire()
        try:
            yield
        finally:
            lock.release()


class CollectorEngine:
    def __init__(
        self,
        *,
        config_path: Path = DEFAULT_CONFIG_PATH,
        secrets_path: Path = DEFAULT_SECRETS_PATH,
        runtime_dir: Path = DEFAULT_RUNTIME_DIR,
        shop_executor: Callable[..., dict[str, Any]] | None = None,
    ) -> None:
        self.config_path = config_path
        self.secrets_path = secrets_path
        self.runtime_dir = runtime_dir
        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        self.bit_locks = BitLockManager()
        self.auth_guard = AuthGuard()
        self._shop_executor = shop_executor

        self._stop = threading.Event()
        self._paused = threading.Event()
        self._thread: threading.Thread | None = None
        self._chat_thread: threading.Thread | None = None
        self._hb_thread: threading.Thread | None = None
        self._run_lock = threading.Lock()
        self._chat_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._logs: deque[dict[str, str]] = deque(maxlen=300)

        self.running_task: str = ""
        self.running_chat_task: str = ""
        self.last_heartbeat_ok: bool | None = None
        self.last_heartbeat_at: str | None = None
        self.last_heartbeat_error: str = ""
        self.last_cycle_at: str | None = None
        self.last_chat_cycle_at: str | None = None
        self.shop_statuses: dict[str, dict[str, Any]] = {}
        self.chat_statuses: dict[str, dict[str, Any]] = {}

    def log(self, level: str, message: str) -> None:
        tz = ZoneInfo("Asia/Shanghai")
        entry = {
            "time": datetime.now(tz).strftime("%Y-%m-%d %H:%M:%S"),
            "level": level,
            "message": message,
        }
        with self._state_lock:
            self._logs.append(entry)

    def current_config_and_secrets(self) -> tuple[CollectorConfig, SecretsStore]:
        return load_config(self.config_path), load_secrets(self.secrets_path)

    def make_client(self, cfg: CollectorConfig, secrets: SecretsStore) -> SyncClient:
        return SyncClient(
            server_url=cfg.server_url,
            token=secrets.collector_api_token,
            node_id=cfg.node_id,
            outbox_dir=self.runtime_dir / "outbox",
        )

    def send_heartbeat(self) -> dict[str, Any]:
        cfg, secrets = self.current_config_and_secrets()
        client = self.make_client(cfg, secrets)
        if not secrets.collector_api_token:
            with self._state_lock:
                self.last_heartbeat_ok = False
                self.last_heartbeat_error = "未配置 COLLECTOR_API_TOKEN"
            return {"ok": False, "error": "未配置 COLLECTOR_API_TOKEN"}
        payload = {
            "node_id": cfg.node_id,
            "hostname": socket.gethostname(),
            "version": __version__,
            "capabilities": {
                "shops": sorted({s.platform for s in cfg.shops if s.enabled}),
                "chats": sorted({s.platform for s in cfg.shops if s.enabled and s.platform in ("pdd", "tmall", "taobao", "douyin")}),
            },
            "configured_shops": len([s for s in cfg.shops if s.enabled]),
            "running_task": self.running_task or self.running_chat_task,
            "shop_statuses": dict(self.shop_statuses),
            "chat_statuses": dict(self.chat_statuses),
            "outbox_pending": client.outbox_count(),
        }
        ok, data = client.heartbeat(payload)
        tz = ZoneInfo(cfg.schedule.timezone)
        with self._state_lock:
            self.last_heartbeat_ok = ok
            self.last_heartbeat_at = datetime.now(tz).isoformat(timespec="seconds")
            self.last_heartbeat_error = "" if ok else str(data.get("detail") or data.get("error") or "连接失败")
        if ok and client.outbox_count() > 0:
            flushed = client.flush_outbox()
            if flushed["sent"]:
                self.log("info", f"发件箱自动补传 {flushed['sent']} 条数据成功")
        return {"ok": ok, **data}

    def run_once(
        self,
        *,
        run_shops: bool = True,
        shop_key: str | None = None,
        force: bool = False,
        manual: bool = True,
    ) -> dict[str, Any]:
        if not self._run_lock.acquire(blocking=False):
            return {"ok": False, "error": "已有采集任务正在执行，请稍候"}
        try:
            cfg, secrets = self.current_config_and_secrets()
            tz = ZoneInfo(cfg.schedule.timezone)
            now = datetime.now(tz)
            business_day = (now.date() - timedelta(days=1)).isoformat()
            client = self.make_client(cfg, secrets)
            summary: dict[str, Any] = {"day": business_day, "shops": []}

            if run_shops:
                from .shops.runner import ShopRunner

                targets = [
                    s
                    for s in cfg.shops
                    if s.enabled and (shop_key is None or s.shop_key == shop_key)
                ]
                runner = ShopRunner(
                    cfg=cfg,
                    secrets=secrets,
                    client=client,
                    bit_locks=self.bit_locks,
                    auth_guard=self.auth_guard,
                    runtime_dir=self.runtime_dir,
                    logger=self.log,
                )
                workers = max(1, min(6, int(cfg.schedule.max_concurrency)))
                stagger_base = max(0, int(getattr(cfg.schedule, "shop_stagger_seconds", 15)))
                platform_locks: dict[str, threading.Lock] = {}
                platform_last_done: dict[str, float] = {}
                platform_tripped: dict[str, str] = {}
                plat_guard = threading.Lock()

                def _platform_lock(platform: str) -> threading.Lock:
                    # tmall & taobao share Alibaba SYCM/Qianniu rate limits
                    bucket = "alibaba" if platform in ("tmall", "taobao") else platform
                    with plat_guard:
                        return platform_locks.setdefault(bucket, threading.Lock())

                def _platform_bucket(platform: str) -> str:
                    return "alibaba" if platform in ("tmall", "taobao") else platform

                def _exec_one(shop_item):
                    bucket = _platform_bucket(shop_item.platform)
                    with _platform_lock(shop_item.platform):
                        with plat_guard:
                            tripped_reason = platform_tripped.get(bucket)
                            last_done = platform_last_done.get(bucket)
                        if tripped_reason:
                            msg = f"同平台风控熔断保护，本轮跳过（原因：{tripped_reason}）"
                            self.log("warn", f"店铺 {shop_item.name}: {msg}")
                            res = {"shop_key": shop_item.shop_key, "state": "风控暂停", "uploaded": False, "message": msg}
                        else:
                            if last_done is not None and stagger_base > 0:
                                target_gap = stagger_base * random.uniform(0.8, 1.35)
                                wait_sec = target_gap - (time.monotonic() - last_done)
                                if wait_sec > 0.05:
                                    self.log("info", f"防风控错峰：等待 {wait_sec:.1f}s 后采集 {shop_item.name}")
                                    self._stop.wait(wait_sec)
                            self.running_task = f"shop:{shop_item.shop_key}"
                            try:
                                if self._shop_executor:
                                    res = self._shop_executor(shop_item, business_day, force=force)
                                else:
                                    res = runner.run_shop(shop_item, business_day, force=force, manual=manual)
                            except Exception as exc:
                                res = {"shop_key": shop_item.shop_key, "state": "采集失败", "message": str(exc)}
                                self.log("error", f"店铺 {shop_item.name} 采集异常: {exc}")
                            with plat_guard:
                                if not res.get("skipped"):
                                    platform_last_done[bucket] = time.monotonic()
                                if res.get("state") == "待人工验证":
                                    platform_tripped[bucket] = str(res.get("message") or "触发风控验证")
                                    self.log("warn", f"平台 {bucket} 触发风控/验证，本轮自动熔断同平台剩余店铺")
                    with self._state_lock:
                        self.shop_statuses[shop_item.shop_key] = {
                            "day": business_day,
                            "name": shop_item.name,
                            "platform": shop_item.platform,
                            "bit_seq": shop_item.bit_seq,
                            "state": res.get("state", "未知"),
                            "uploaded": bool(res.get("uploaded")),
                            "message": res.get("message", ""),
                            "updated_at": datetime.now(tz).strftime("%H:%M:%S"),
                        }
                    return res

                if workers == 1 or len(targets) <= 1:
                    for shop in targets:
                        summary["shops"].append(_exec_one(shop))
                else:
                    # Interleave shops across platforms so workers don't all pile onto one platform lock
                    by_bucket: dict[str, list] = {}
                    for s in targets:
                        by_bucket.setdefault(_platform_bucket(s.platform), []).append(s)
                    ordered: list = []
                    while any(by_bucket.values()):
                        for b in list(by_bucket.keys()):
                            if by_bucket[b]:
                                ordered.append(by_bucket[b].pop(0))
                    with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="shop-worker") as pool:
                        futs = [pool.submit(_exec_one, s) for s in ordered]
                        for fut in as_completed(futs):
                            summary["shops"].append(fut.result())

            with self._state_lock:
                self.last_cycle_at = datetime.now(tz).isoformat(timespec="seconds")
            return {"ok": True, **summary}
        finally:
            self.running_task = ""
            self._run_lock.release()

    def run_chats_once(
        self,
        *,
        day: str | None = None,
        shop_key: str | None = None,
        force: bool = False,
        reset_checkpoint: bool = False,
        manual: bool = True,
    ) -> dict[str, Any]:
        if not self._chat_lock.acquire(blocking=False):
            return {"ok": False, "error": "已有客服聊天采集任务正在执行，请稍候"}
        try:
            from .chats.runner import ChatRunner

            cfg, secrets = self.current_config_and_secrets()
            tz = ZoneInfo(cfg.schedule.timezone)
            now = datetime.now(tz)
            if day:
                target_days = [day]
            else:
                lookback = max(1, min(30, int(cfg.chat.lookback_days)))
                target_days = [(now.date() - timedelta(days=i)).isoformat() for i in range(1, lookback + 1)]

            client = self.make_client(cfg, secrets)
            runner = ChatRunner(
                cfg=cfg,
                secrets=secrets,
                client=client,
                bit_locks=self.bit_locks,
                auth_guard=self.auth_guard,
                runtime_dir=self.runtime_dir,
                logger=self.log,
            )
            # Any shop enabled in the main checklist automatically collects its associated CS chat data
            targets = [
                s
                for s in cfg.shops
                if s.enabled and (shop_key is None or s.shop_key == shop_key)
            ]
            results: list[dict[str, Any]] = []
            has_partial = False
            stagger_base = max(0, int(getattr(cfg.schedule, "shop_stagger_seconds", 15)))
            plat_last_done: dict[str, float] = {}
            plat_tripped: dict[str, str] = {}

            for target_day in target_days:
                for shop_item in targets:
                    bucket = "alibaba" if shop_item.platform in ("tmall", "taobao") else shop_item.platform
                    if bucket in plat_tripped:
                        msg = f"同平台风控熔断保护，本轮跳过（原因：{plat_tripped[bucket]}）"
                        res = {
                            "shop_key": shop_item.shop_key,
                            "day": target_day,
                            "state": "风控暂停",
                            "status": "awaiting_verification",
                            "uploaded": False,
                            "message": msg,
                        }
                    else:
                        if bucket in plat_last_done and stagger_base > 0:
                            gap = stagger_base * random.uniform(0.8, 1.35)
                            wait_sec = gap - (time.monotonic() - plat_last_done[bucket])
                            if wait_sec > 0.05:
                                self._stop.wait(wait_sec)
                        self.running_chat_task = f"chat:{shop_item.shop_key}:{target_day}"
                        try:
                            res = runner.run_shop_chat(
                                shop_item,
                                target_day,
                                force=force,
                                reset_checkpoint=reset_checkpoint,
                                manual=manual,
                            )
                        except Exception as exc:
                            res = {
                                "shop_key": shop_item.shop_key,
                                "day": target_day,
                                "state": "采集失败",
                                "status": "error",
                                "uploaded": False,
                                "message": str(exc),
                            }
                            self.log("error", f"店铺 {shop_item.name} 聊天采集异常: {exc}")
                        if not res.get("skipped"):
                            plat_last_done[bucket] = time.monotonic()
                        if res.get("status") == "awaiting_verification":
                            plat_tripped[bucket] = str(res.get("message") or "触发风控验证")
                    if res.get("status") == "partial":
                        has_partial = True
                    results.append(res)
                    with self._state_lock:
                        prev = self.chat_statuses.get(shop_item.shop_key)
                        # Keep latest target day (target_days[0]) or explicit manual target in UI summary
                        if prev is None or target_day >= str(prev.get("day") or "") or day is not None:
                            self.chat_statuses[shop_item.shop_key] = {
                                "day": target_day,
                                "name": shop_item.name,
                                "platform": shop_item.platform,
                                "bit_seq": shop_item.bit_seq,
                                "state": res.get("state", "未知"),
                                "status": res.get("status", "error"),
                                "uploaded": bool(res.get("uploaded")),
                                "conversation_count": int(res.get("conversation_count") or 0),
                                "message_count": int(res.get("message_count") or 0),
                                "message": res.get("message", ""),
                                "updated_at": datetime.now(tz).strftime("%H:%M:%S"),
                            }

            with self._state_lock:
                self.last_chat_cycle_at = datetime.now(tz).isoformat(timespec="seconds")
            return {"ok": True, "days": target_days, "has_partial": has_partial, "chats": results}
        finally:
            self.running_chat_task = ""
            self._chat_lock.release()

    def _daily_done_path(self) -> Path:
        return self.runtime_dir / "daily_done.json"

    def _last_daily_run_date(self) -> str:
        p = self._daily_done_path()
        if not p.exists():
            return ""
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            return str(data.get("last_run_date") or "")
        except Exception:
            return ""

    def _mark_daily_run_done(self, run_date: str, business_day: str) -> None:
        p = self._daily_done_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "last_run_date": run_date,
            "business_day": business_day,
            "completed_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(timespec="seconds"),
        }
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(p)

    def run_daily_t1_batch(
        self,
        *,
        manual: bool = False,
        max_chat_rounds: int = 6,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Run T-1 yesterday shop reports followed by associated CS chats once per day."""
        cfg, _ = self.current_config_and_secrets()
        tz = ZoneInfo(cfg.schedule.timezone)
        cur = now or datetime.now(tz)
        today_str = cur.date().isoformat()
        business_day = (cur.date() - timedelta(days=1)).isoformat()

        self.log("info", f"开始每日 T-1 定时采集（业务日 {business_day}：先店铺日报，后客服聊天）")
        shop_res = self.run_once(run_shops=True, manual=manual)

        chat_rounds = 0
        chat_res: dict[str, Any] = {"ok": True, "has_partial": False, "chats": []}
        if any(s.enabled for s in cfg.shops):
            for _ in range(max(1, max_chat_rounds)):
                if self._stop.is_set():
                    break
                chat_rounds += 1
                chat_res = self.run_chats_once(day=business_day, manual=manual)
                if not chat_res.get("has_partial"):
                    break
                self.log("info", f"客服聊天仍有分批剩余，10 秒后继续第 {chat_rounds + 1} 批续采")
                self._stop.wait(10)

        self._mark_daily_run_done(today_str, business_day)
        self.log(
            "info",
            f"今日 T-1 定时采集完成（业务日 {business_day}），明日 {cfg.schedule.start_hour:02d}:00 再自动运行",
        )
        return {
            "ok": bool(shop_res.get("ok")),
            "run_date": today_str,
            "business_day": business_day,
            "shops": shop_res,
            "chats": chat_res,
            "chat_rounds": chat_rounds,
        }

    def _maybe_run_daily_if_due(self, now: datetime | None = None) -> bool:
        cfg, _ = self.current_config_and_secrets()
        tz = ZoneInfo(cfg.schedule.timezone)
        cur = now or datetime.now(tz)
        today_str = cur.date().isoformat()
        if self._paused.is_set():
            return False
        if cur.hour < cfg.schedule.start_hour:
            return False
        if self._last_daily_run_date() == today_str:
            return False
        self.run_daily_t1_batch(manual=False, now=cur)
        return True

    def _daemon_loop(self) -> None:
        self.log("info", "本地每日 T-1 定时调度已启动（每日 08:00 跑一次昨日店铺 + 客服，采完即停）")
        while not self._stop.is_set():
            try:
                self._maybe_run_daily_if_due()
            except Exception as exc:
                self.log("error", f"每日定时调度异常: {exc}")
            self._stop.wait(60)

    def _heartbeat_loop(self) -> None:
        while not self._stop.is_set():
            cfg, _ = self.current_config_and_secrets()
            self.send_heartbeat()
            self._stop.wait(cfg.schedule.heartbeat_interval_seconds)

    def start(self, *, start_paused: bool = False) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        if start_paused:
            self._paused.set()
        else:
            self._paused.clear()
        self._hb_thread = threading.Thread(target=self._heartbeat_loop, daemon=True, name="collector-hb")
        self._thread = threading.Thread(target=self._daemon_loop, daemon=True, name="collector-main")
        self._hb_thread.start()
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def set_paused(self, paused: bool) -> None:
        if paused:
            self._paused.set()
            self.log("info", "本地定时采集已暂停")
        else:
            self._paused.clear()
            self.log("info", "本地定时采集已恢复")

    def status_snapshot(self) -> dict[str, Any]:
        cfg, secrets = self.current_config_and_secrets()
        client = self.make_client(cfg, secrets)
        with self._state_lock:
            return {
                "version": __version__,
                "node_id": cfg.node_id,
                "server_url": cfg.server_url,
                "daemon_running": bool(self._thread and self._thread.is_alive()),
                "paused": self._paused.is_set(),
                "running_task": self.running_task,
                "running_chat_task": self.running_chat_task,
                "last_heartbeat_ok": self.last_heartbeat_ok,
                "last_heartbeat_at": self.last_heartbeat_at,
                "last_heartbeat_error": self.last_heartbeat_error,
                "last_cycle_at": self.last_cycle_at,
                "last_chat_cycle_at": self.last_chat_cycle_at,
                "last_daily_run_date": self._last_daily_run_date(),
                "outbox_pending": client.outbox_count(),
                "shop_statuses": dict(self.shop_statuses),
                "chat_statuses": dict(self.chat_statuses),
                "auth_guard": self.auth_guard.snapshot(),
                "logs": list(self._logs)[-80:],
            }
