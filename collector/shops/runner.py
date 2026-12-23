"""Shop collection runner: Bit-window locking, adapter execution, normalization & upload."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any, Callable

from ..auth_flow import AuthGuard
from ..client import SyncClient
from ..config import CollectorConfig, SecretsStore, ShopConfig
from ..scheduler import BitLockManager
from .normalizers import build_status_payload, normalize_shop_output

ADAPTERS_DIR = Path(__file__).resolve().parent / "adapters"

ADAPTER_ENTRIES: dict[str, Path] = {
    "pdd": ADAPTERS_DIR / "pdd" / "run.mjs",
    "tmall": ADAPTERS_DIR / "tmall" / "collect.mjs",
    "taobao": ADAPTERS_DIR / "taobao" / "collect.mjs",
    "douyin": ADAPTERS_DIR / "douyin" / "collect.mjs",
    "jd": ADAPTERS_DIR / "jd" / "collect.mjs",
}

EXIT_MANUAL_VERIFY = 10
EXIT_AUTH_FAILED = 11
EXIT_BIT_UNAVAILABLE = 12
EXIT_MANUAL_LOGIN = 13


class ShopRunner:
    def __init__(
        self,
        *,
        cfg: CollectorConfig,
        secrets: SecretsStore,
        client: SyncClient,
        bit_locks: BitLockManager,
        auth_guard: AuthGuard,
        runtime_dir: Path,
        logger: Callable[[str, str], None],
    ) -> None:
        self.cfg = cfg
        self.secrets = secrets
        self.client = client
        self.bit_locks = bit_locks
        self.auth_guard = auth_guard
        self.runtime_dir = runtime_dir
        self.log = logger

    def _done_marker(self, shop_key: str, day: str) -> Path:
        safe = shop_key.replace(":", "_").replace("/", "_")
        return self.runtime_dir / "shops" / safe / day / ".uploaded.json"

    def run_shop(
        self,
        shop: ShopConfig,
        day: str,
        *,
        force: bool = False,
        manual: bool = False,
    ) -> dict[str, Any]:
        marker = self._done_marker(shop.shop_key, day)
        if not force and marker.exists():
            return {
                "shop_key": shop.shop_key,
                "state": "完整",
                "uploaded": True,
                "skipped": True,
                "message": "当日已采集并上传",
            }

        if not self.auth_guard.can_attempt(day, shop.credential_ref, manual_override=manual):
            snap = self.auth_guard.snapshot().get(shop.credential_ref, {})
            msg = snap.get("message") or "登录态待人工处理，已跳过本轮"
            return {
                "shop_key": shop.shop_key,
                "state": "待人工验证" if snap.get("state") == "needs_manual_verify" else "待登录",
                "uploaded": False,
                "message": msg,
            }

        entry = ADAPTER_ENTRIES.get(shop.platform)
        if not entry or not entry.exists():
            msg = f"平台 {shop.platform} 适配器尚未安装"
            self.log("warn", f"{shop.name}: {msg}")
            return {"shop_key": shop.shop_key, "state": "采集失败", "uploaded": False, "message": msg}

        safe_key = shop.shop_key.replace(":", "_").replace("/", "_")
        out_dir = self.runtime_dir / "shops" / safe_key / day
        out_dir.mkdir(parents=True, exist_ok=True)

        auto_open = (
            shop.auto_open_window
            if shop.auto_open_window is not None
            else self.cfg.schedule.auto_open_window
        )
        shop_cfg_json = json.dumps(
            {
                "shop_key": shop.shop_key,
                "platform": shop.platform,
                "name": shop.name,
                "shop_id": shop.shop_id,
                "bit_seq": shop.bit_seq,
                "bit_name": shop.bit_name,
                "bit_api_url": self.cfg.bit_api_url,
                "auto_open_window": auto_open,
            },
            ensure_ascii=False,
        )
        creds = self.secrets.credentials.get(shop.credential_ref) if shop.credential_ref else None
        stdin_payload = json.dumps(creds, ensure_ascii=False) if creds else ""

        env = {
            **os.environ,
            "BUSINESS_DAY": day,
            "OUTPUT_DIR": str(out_dir),
            "SHOP_CONFIG_JSON": shop_cfg_json,
        }

        self.log("info", f"开始采集店铺 {shop.name}（{shop.platform} · Bit {shop.bit_seq}）")
        with self.bit_locks.acquire(shop.bit_seq):
            proc = subprocess.run(
                ["node", str(entry)],
                input=stdin_payload,
                env=env,
                capture_output=True,
                text=True,
                timeout=360,
                check=False,
            )

        rc = proc.returncode
        err_tail = (proc.stderr or proc.stdout or "").strip().splitlines()
        reason = err_tail[-1][:200] if err_tail else f"退出码 {rc}"

        if rc == EXIT_MANUAL_VERIFY:
            self.auth_guard.record_outcome(day, shop.credential_ref, "needs_manual_verify", reason)
            self.log("warn", f"Bit {shop.bit_seq} · {shop.name} 需要人工验证: {reason}")
            payload = build_status_payload(shop, day=day, state="待人工验证", status_note=reason)
            ok, _ = self.client.send_or_queue("/api/collector/shop-reports", payload)
            return {"shop_key": shop.shop_key, "state": "待人工验证", "uploaded": ok, "message": reason}

        if rc == EXIT_AUTH_FAILED:
            self.auth_guard.record_outcome(day, shop.credential_ref, "auth_failed", reason)
            self.log("error", f"Bit {shop.bit_seq} · {shop.name} 账号密码错误: {reason}")
            payload = build_status_payload(shop, day=day, state="待登录", status_note=reason)
            ok, _ = self.client.send_or_queue("/api/collector/shop-reports", payload)
            return {"shop_key": shop.shop_key, "state": "待登录", "uploaded": ok, "message": reason}

        if rc == EXIT_MANUAL_LOGIN:
            self.auth_guard.record_outcome(day, shop.credential_ref, "needs_manual_verify", reason)
            self.log("warn", f"Bit {shop.bit_seq} · {shop.name} 登录失效: {reason}")
            payload = build_status_payload(shop, day=day, state="待登录", status_note=reason)
            ok, _ = self.client.send_or_queue("/api/collector/shop-reports", payload)
            return {"shop_key": shop.shop_key, "state": "待登录", "uploaded": ok, "message": reason}

        if rc == EXIT_BIT_UNAVAILABLE:
            self.log("error", f"Bit {shop.bit_seq} 不可用: {reason}")
            return {"shop_key": shop.shop_key, "state": "采集失败", "uploaded": False, "message": reason}

        # Normalize collected modules (even if partial exit code 2 produced partial modules)
        try:
            payload = normalize_shop_output(shop, day=day, output_dir=out_dir)
        except Exception as exc:
            self.log("error", f"店铺 {shop.name} 结果标准化失败: {exc}")
            payload = build_status_payload(shop, day=day, state="采集失败", status_note=str(exc))
            ok, _ = self.client.send_or_queue("/api/collector/shop-reports", payload)
            return {"shop_key": shop.shop_key, "state": "采集失败", "uploaded": ok, "message": str(exc)}

        if rc != 0 and payload["state"] == "完整":
            payload["state"] = "部分"
            payload["status_note"] = reason

        ok, res = self.client.send_or_queue("/api/collector/shop-reports", payload)
        if ok and payload["state"] == "完整":
            marker.write_text(json.dumps({"day": day, "uploaded": True, "res": res}, ensure_ascii=False))
            self.auth_guard.clear_credential(shop.credential_ref)
            self.log("info", f"店铺 {shop.name}（{day}）采集并上传成功")
        elif res.get("queued"):
            self.log("warn", f"店铺 {shop.name} 已暂存发件箱，等待网络恢复补传")
        else:
            self.log("warn", f"店铺 {shop.name} 状态「{payload['state']}」已同步至服务器")

        return {
            "shop_key": shop.shop_key,
            "state": payload["state"],
            "uploaded": ok,
            "queued": bool(res.get("queued")),
            "message": payload.get("status_note") or ("已上传" if ok else "已入发件箱"),
        }
