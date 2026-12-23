"""Customer service chat collection runner: window locking, checkpoint resume & delta upload."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from ..auth_flow import AuthGuard
from ..client import SyncClient
from ..config import CollectorConfig, SecretsStore, ShopConfig
from ..scheduler import BitLockManager
from .normalizers import build_upload_chunks, group_messages_by_conversation, load_manifest, save_manifest

ADAPTERS_DIR = Path(__file__).resolve().parent / "adapters"

CHAT_ADAPTER_ENTRIES: dict[str, Path] = {
    "pdd": ADAPTERS_DIR / "pdd" / "collect.mjs",
    "tmall": ADAPTERS_DIR / "qianniu" / "collect.mjs",
    "taobao": ADAPTERS_DIR / "qianniu" / "collect.mjs",
    "douyin": ADAPTERS_DIR / "douyin" / "collect.mjs",
}

EXIT_MANUAL_VERIFY = 10
EXIT_AUTH_FAILED = 11
EXIT_BIT_UNAVAILABLE = 12
EXIT_MANUAL_LOGIN = 13


def chat_auth_key(credential_ref: str) -> str:
    return f"chat:{credential_ref}" if credential_ref else ""


def _safe_shop_dir(shop_key: str) -> str:
    return shop_key.replace(":", "_").replace("/", "_")


def _now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class ChatRunner:
    def __init__(
        self,
        *,
        cfg: CollectorConfig,
        secrets: SecretsStore | None = None,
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

    def shop_day_dir(self, shop_key: str, day: str) -> Path:
        return self.runtime_dir / "chats" / _safe_shop_dir(shop_key) / day

    def _done_marker(self, shop_key: str, day: str) -> Path:
        return self.shop_day_dir(shop_key, day) / ".uploaded.json"

    def _today(self) -> str:
        tz = ZoneInfo(self.cfg.schedule.timezone)
        return datetime.now(tz).date().isoformat()

    def _upload_deltas(
        self,
        shop: ShopConfig,
        day: str,
        out_dir: Path,
        *,
        manifest: dict[str, Any],
        status_override: str | None = None,
        reason_override: str | None = None,
        force_reupload: bool = False,
    ) -> dict[str, Any]:
        manifest_path = out_dir / "manifest.json"
        messages_path = out_dir / "messages.jsonl"
        completed_cids = [str(c) for c in (manifest.get("completed_cids") or []) if str(c).strip()]
        uploaded_cids = set() if force_reupload else {str(c) for c in (manifest.get("uploaded_cids") or []) if str(c).strip()}
        delta_cids = {cid for cid in completed_cids if cid not in uploaded_cids}

        grouped = group_messages_by_conversation(messages_path, only_cids=delta_cids) if delta_cids else {}
        ordered_convs = [grouped[cid] for cid in completed_cids if cid in grouped]

        status = status_override or str(manifest.get("status") or "partial")
        reason = reason_override if reason_override is not None else str(manifest.get("incomplete_reason") or "")
        run_ts = str(manifest.get("run_ts") or _now_iso())
        source_count = manifest.get("source_conversation_count")
        try:
            source_count_val = int(source_count) if source_count is not None else None
        except (TypeError, ValueError):
            source_count_val = None

        chunks = build_upload_chunks(
            node_id=self.cfg.node_id,
            shop_key=shop.shop_key,
            platform=shop.platform,
            shop_name=shop.name,
            business_day=day,
            run_ts=run_ts,
            collection_status=status,
            source_conversation_count=source_count_val,
            incomplete_reason=reason,
            conversations=ordered_convs,
            chunk_size=self.cfg.chat.upload_chunk_size,
        )

        uploaded_all = True
        queued_any = False
        new_uploaded = set(uploaded_cids)
        last_error = ""

        for chunk in chunks:
            ok, data = self.client.send_or_queue("/api/collector/chat-sessions", chunk, timeout=60)
            if ok:
                for conv in chunk["conversations"]:
                    new_uploaded.add(conv["conversation_id"])
            else:
                uploaded_all = False
                if data.get("queued"):
                    queued_any = True
                last_error = str(data.get("detail") or data.get("error") or "上传失败")

        manifest["uploaded_cids"] = sorted(new_uploaded)
        manifest["updated_at"] = _now_iso()
        save_manifest(manifest_path, manifest)

        marker = self._done_marker(shop.shop_key, day)
        all_completed_uploaded = set(completed_cids).issubset(new_uploaded)
        if status == "completed" and uploaded_all and all_completed_uploaded and not queued_any:
            marker.write_text(
                json.dumps(
                    {
                        "shop_key": shop.shop_key,
                        "day": day,
                        "uploaded_at": _now_iso(),
                        "conversation_count": len(completed_cids),
                        "message_count": int(manifest.get("message_count") or 0),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
        return {
            "uploaded_all": uploaded_all,
            "queued": queued_any,
            "delta_conversations": len(ordered_convs),
            "uploaded_conversations": len(new_uploaded),
            "error": last_error,
        }

    def run_shop_chat(
        self,
        shop: ShopConfig,
        day: str,
        *,
        force: bool = False,
        reset_checkpoint: bool = False,
        manual: bool = False,
    ) -> dict[str, Any]:
        entry = CHAT_ADAPTER_ENTRIES.get(shop.platform)
        if not entry or not entry.exists():
            msg = f"平台 {shop.platform} 聊天适配器尚未安装"
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "未适配",
                "status": "error",
                "uploaded": False,
                "message": msg,
            }

        auth_key = chat_auth_key(shop.credential_ref)
        today = self._today()
        if not self.auth_guard.can_attempt(today, auth_key, manual_override=manual):
            snap = self.auth_guard.snapshot().get(auth_key, {})
            msg = snap.get("message") or "聊天采集风控暂停中，请人工验证后重试"
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "待人工验证",
                "status": "awaiting_verification",
                "uploaded": False,
                "message": msg,
            }

        out_dir = self.shop_day_dir(shop.shop_key, day)
        marker = self._done_marker(shop.shop_key, day)

        if reset_checkpoint and out_dir.exists():
            shutil.rmtree(out_dir, ignore_errors=True)
            self.log("info", f"[{shop.name}] 已清空 {day} 本地聊天检查点，准备重采")

        out_dir.mkdir(parents=True, exist_ok=True)
        manifest_path = out_dir / "manifest.json"

        if not force and not reset_checkpoint and marker.exists():
            existing = load_manifest(manifest_path)
            if existing.get("status") == "completed":
                return {
                    "shop_key": shop.shop_key,
                    "day": day,
                    "state": "已完成",
                    "status": "completed",
                    "uploaded": True,
                    "skipped": True,
                    "conversation_count": len(existing.get("completed_cids") or []),
                    "message_count": int(existing.get("message_count") or 0),
                    "message": "当日聊天已采完并上传",
                }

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
                "batch_size": self.cfg.chat.batch_size_per_run,
            },
            ensure_ascii=False,
        )
        env = {
            **os.environ,
            "BUSINESS_DAY": day,
            "OUTPUT_DIR": str(out_dir),
            "SHOP_CONFIG_JSON": shop_cfg_json,
        }

        creds = (
            self.secrets.credentials.get(shop.credential_ref)
            if (self.secrets and shop.credential_ref)
            else None
        )
        stdin_payload = json.dumps(creds, ensure_ascii=False) if creds else ""

        self.log("info", f"[{shop.name}] 开始采集 {day} 客服聊天（Bit {shop.bit_seq}）")
        try:
            # Pass single-use credentials over stdin (never argv/env/logs) so adapters can auto re-login on expiry
            # while halting immediately on CAPTCHA/slider/SMS/QR/popup verification.
            with self.bit_locks.acquire(shop.bit_seq):
                proc = subprocess.run(
                    ["node", str(entry)],
                    input=stdin_payload,
                    env=env,
                    cwd=str(Path(__file__).resolve().parents[1]),
                    capture_output=True,
                    text=True,
                    timeout=900,
                )
        except subprocess.TimeoutExpired:
            msg = "聊天采集子进程超时（15 分钟）"
            self.log("error", f"[{shop.name}] {msg}")
            manifest = load_manifest(manifest_path)
            manifest.setdefault("run_ts", _now_iso())
            manifest["status"] = "error"
            manifest["incomplete_reason"] = msg
            save_manifest(manifest_path, manifest)
            self._upload_deltas(shop, day, out_dir, manifest=manifest, status_override="error", reason_override=msg)
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "采集失败",
                "status": "error",
                "uploaded": False,
                "message": msg,
            }
        except FileNotFoundError:
            msg = "本机未找到 node 命令，请先安装 Node.js 22+"
            self.log("error", f"[{shop.name}] {msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "采集失败",
                "status": "error",
                "uploaded": False,
                "message": msg,
            }

        manifest = load_manifest(manifest_path)
        manifest["run_ts"] = _now_iso()
        summary_path = out_dir / "summary.json"
        summary: dict[str, Any] = {}
        if summary_path.exists():
            try:
                summary = json.loads(summary_path.read_text(encoding="utf-8"))
            except ValueError:
                summary = {}

        code = proc.returncode
        tail_msg = str(summary.get("message") or "").strip()
        if not tail_msg:
            lines = [ln.strip() for ln in (proc.stdout + "\n" + proc.stderr).splitlines() if ln.strip()]
            tail_msg = lines[-1][:240] if lines else ""

        if code == EXIT_MANUAL_VERIFY:
            msg = tail_msg or "平台要求人工验证/滑块/风控校验，已保留检查点并暂停今日自动聊采"
            self.auth_guard.record_outcome(today, auth_key, "needs_manual_verify", msg)
            manifest["status"] = "awaiting_verification"
            manifest["incomplete_reason"] = msg
            save_manifest(manifest_path, manifest)
            up = self._upload_deltas(
                shop, day, out_dir, manifest=manifest, status_override="awaiting_verification", reason_override=msg
            )
            self.log("warn", f"[{shop.name}] 聊天采集触发验证暂停：{msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "待人工验证",
                "status": "awaiting_verification",
                "uploaded": up["uploaded_all"],
                "conversation_count": len(manifest.get("completed_cids") or []),
                "message_count": int(manifest.get("message_count") or 0),
                "message": msg,
            }

        if code == EXIT_AUTH_FAILED:
            msg = tail_msg or "账号或密码错误，已暂停自动重试，请在控制台核对账密"
            self.auth_guard.record_outcome(today, auth_key, "auth_failed", msg)
            manifest["status"] = "awaiting_verification"
            manifest["incomplete_reason"] = msg
            save_manifest(manifest_path, manifest)
            up = self._upload_deltas(
                shop, day, out_dir, manifest=manifest, status_override="awaiting_verification", reason_override=msg
            )
            self.log("error", f"[{shop.name}] 聊天采集账密错误：{msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "待登录",
                "status": "awaiting_verification",
                "uploaded": up["uploaded_all"],
                "conversation_count": len(manifest.get("completed_cids") or []),
                "message_count": int(manifest.get("message_count") or 0),
                "message": msg,
            }

        if code == EXIT_MANUAL_LOGIN:
            msg = tail_msg or "登录态已失效或缺少必需 Cookie，请在 BitBrowser 中重新登录"
            self.auth_guard.record_outcome(today, auth_key, "needs_manual_login", msg)
            manifest["status"] = "awaiting_verification"
            manifest["incomplete_reason"] = msg
            save_manifest(manifest_path, manifest)
            up = self._upload_deltas(
                shop, day, out_dir, manifest=manifest, status_override="awaiting_verification", reason_override=msg
            )
            self.log("warn", f"[{shop.name}] 聊天采集需人工登录：{msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "待登录",
                "status": "awaiting_verification",
                "uploaded": up["uploaded_all"],
                "conversation_count": len(manifest.get("completed_cids") or []),
                "message_count": int(manifest.get("message_count") or 0),
                "message": msg,
            }

        if code == EXIT_BIT_UNAVAILABLE:
            msg = tail_msg or "BitBrowser 未启动或本地接口不可达"
            self.log("warn", f"[{shop.name}] {msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "浏览器未启动",
                "status": "error",
                "uploaded": False,
                "message": msg,
            }

        if code != 0:
            msg = tail_msg or f"聊天适配器异常退出 (code={code})"
            manifest["status"] = "error"
            manifest["incomplete_reason"] = msg
            save_manifest(manifest_path, manifest)
            up = self._upload_deltas(
                shop, day, out_dir, manifest=manifest, status_override="error", reason_override=msg
            )
            self.log("error", f"[{shop.name}] {msg}")
            return {
                "shop_key": shop.shop_key,
                "day": day,
                "state": "采集失败",
                "status": "error",
                "uploaded": up["uploaded_all"],
                "message": msg,
            }

        # Success (code == 0): clear any prior chat hold on this credential_ref
        self.auth_guard.record_outcome(today, auth_key, "ok", "聊天采集正常")
        status = str(manifest.get("status") or summary.get("status") or "completed")
        reason = str(manifest.get("incomplete_reason") or summary.get("message") or "")
        save_manifest(manifest_path, manifest)

        up = self._upload_deltas(
            shop,
            day,
            out_dir,
            manifest=manifest,
            status_override=status,
            reason_override=reason,
            force_reupload=force,
        )

        conv_count = len(manifest.get("completed_cids") or [])
        msg_count = int(manifest.get("message_count") or 0)
        state_map = {
            "completed": "已完成" if up["uploaded_all"] else "待重传",
            "partial": "分批采集中",
            "empty_unverified": "零会话待核",
            "awaiting_verification": "待人工验证",
            "error": "采集失败",
        }
        state = state_map.get(status, status)
        info_msg = reason or f"已采 {conv_count} 通 / {msg_count} 条消息（本次上传 {up['delta_conversations']} 通）"
        if up["queued"]:
            info_msg += " · 网络异常已入发件箱"
        self.log("info", f"[{shop.name}] {day} 聊天 {state}：{info_msg}")
        return {
            "shop_key": shop.shop_key,
            "day": day,
            "state": state,
            "status": status,
            "uploaded": up["uploaded_all"],
            "queued": up["queued"],
            "conversation_count": conv_count,
            "message_count": msg_count,
            "message": info_msg,
        }
