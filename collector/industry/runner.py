"""Industry task claim -> local BitBrowser script execution -> HTTP submit/fail."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any, Callable

from ..auth_flow import AuthGuard
from ..client import SyncClient
from ..config import CollectorConfig, SecretsStore
from ..scheduler import BitLockManager

SCRIPTS_DIR = Path(__file__).resolve().parent / "scripts"


class IndustryRunner:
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

    def run_cycle(self, *, manual: bool = False) -> dict[str, Any]:
        enabled_channels = [k for k, v in self.cfg.industry_channels.items() if v.enabled]
        if not enabled_channels:
            return {"ok": True, "claimed": 0, "submitted": 0, "failed": 0}

        try:
            code, claim_resp = self.client.post(
                "/api/collector/industry/claim",
                {
                    "node_id": self.cfg.node_id,
                    "channels": enabled_channels,
                    "manual": manual,
                },
            )
        except Exception as exc:
            self.log("warn", f"拉取行业任务失败（网络异常）: {exc}")
            return {"ok": False, "error": str(exc)}

        if code < 200 or code >= 300:
            err = claim_resp.get("detail") or f"HTTP {code}"
            self.log("warn", f"拉取行业任务失败: {err}")
            return {"ok": False, "error": err}

        tasks = claim_resp.get("tasks") or []
        if not tasks:
            return {"ok": True, "claimed": 0, "submitted": 0, "failed": 0}

        submitted = 0
        failed = 0
        for task in tasks:
            channel = task["channel"]
            ch_cfg = self.cfg.industry_channels.get(channel)
            if not ch_cfg:
                continue
            work_id = task["work_id"]
            run_id = task.get("run_id")
            kind = task["kind"]
            day = task["business_day"]
            when = task.get("when") or task["day"]
            target = task["target"]

            if not self.auth_guard.can_attempt(task["day"], ch_cfg.credential_ref, manual_override=manual):
                self.client.send_or_queue(
                    "/api/collector/industry/fail",
                    {
                        "node_id": self.cfg.node_id,
                        "work_id": work_id,
                        "run_id": run_id,
                        "state": "blocked",
                        "message": f"Bit {ch_cfg.bit_seq} 登录态待人工处理",
                    },
                )
                failed += 1
                continue

            folder = self.runtime_dir / "industry" / str(day) / kind / str(target)
            folder.mkdir(parents=True, exist_ok=True)
            out_file = folder / "result.json"

            auto_open = (
                ch_cfg.auto_open_window
                if ch_cfg.auto_open_window is not None
                else self.cfg.schedule.auto_open_window
            )
            creds = self.secrets.credentials.get(ch_cfg.credential_ref) if ch_cfg.credential_ref else None
            stdin_payload = json.dumps(creds, ensure_ascii=False) if creds else ""

            if kind == "watch" or channel == "抖音":
                script = SCRIPTS_DIR / "observe.cjs"
                prod = task.get("product") or {"platform": channel}
                target_cfg = {
                    "platform": prod.get("platform", channel),
                    "goods_id": prod.get("goods_id"),
                    "shop": prod.get("shop"),
                    "shop_id": prod.get("shop_id"),
                    "title": prod.get("title"),
                    "kind": kind,
                }
                env = {
                    **os.environ,
                    "BUSINESS_DAY": str(day),
                    "CAPTURE_FOLDER": str(folder),
                    "TARGET_CONFIG": json.dumps(target_cfg, ensure_ascii=False),
                    "INDUSTRY_WORD": task.get("term") or "泡澡桶",
                    "BIT_API_URL": self.cfg.bit_api_url,
                    "BIT_SEQ": str(ch_cfg.bit_seq),
                    "BIT_NAME": ch_cfg.bit_name,
                    "AUTO_OPEN_WINDOW": "1" if auto_open else "0",
                }
            else:
                script = SCRIPTS_DIR / ("jd.cjs" if channel == "京东" else "taotian.cjs")
                env = {
                    **os.environ,
                    "BUSINESS_DAY": str(when),
                    "INDUSTRY_WORD": task.get("term") or "",
                    "CAPTURE_FOLDER": str(folder),
                    "BIT_API_URL": self.cfg.bit_api_url,
                    "BIT_SEQ": str(ch_cfg.bit_seq),
                    "BIT_NAME": ch_cfg.bit_name,
                    "AUTO_OPEN_WINDOW": "1" if auto_open else "0",
                }

            self.log("info", f"执行行业任务 {channel}/{kind}（target={target} · Bit {ch_cfg.bit_seq}）")
            with self.bit_locks.acquire(ch_cfg.bit_seq):
                if out_file.exists():
                    rc = 0
                    stderr_text = ""
                else:
                    proc = subprocess.run(
                        ["node", str(script)],
                        input=stdin_payload,
                        env=env,
                        capture_output=True,
                        text=True,
                        timeout=180,
                        check=False,
                    )
                    rc = proc.returncode
                    stderr_text = proc.stderr or ""

            if rc != 0 or not out_file.exists():
                state = "error" if ("MISMATCH" in stderr_text or "SCOPE" in stderr_text) else "blocked"
                msg = (stderr_text.strip().splitlines()[-1][:160] if stderr_text.strip() else f"采集脚本异常退出({rc})")
                if rc == 10:
                    self.auth_guard.record_outcome(task["day"], ch_cfg.credential_ref, "needs_manual_verify", msg)
                elif rc == 11:
                    self.auth_guard.record_outcome(task["day"], ch_cfg.credential_ref, "auth_failed", msg)
                self.client.send_or_queue(
                    "/api/collector/industry/fail",
                    {
                        "node_id": self.cfg.node_id,
                        "work_id": work_id,
                        "run_id": run_id,
                        "state": state,
                        "message": msg,
                    },
                )
                self.log("warn", f"行业任务 {channel}/{kind} 失败 ({state}): {msg}")
                failed += 1
                continue

            result_doc = json.loads(out_file.read_text(encoding="utf-8"))
            ok, res = self.client.send_or_queue(
                "/api/collector/industry/submit",
                {
                    "node_id": self.cfg.node_id,
                    "work_id": work_id,
                    "run_id": run_id,
                    "result": result_doc,
                },
            )
            if ok:
                submitted += 1
                self.log("info", f"行业任务 {channel}/{kind} 入库成功: {res.get('message', '')}")
            else:
                self.log("warn", f"行业任务 {channel}/{kind} 已入发件箱待补传")
                submitted += 1

        return {"ok": True, "claimed": len(tasks), "submitted": submitted, "failed": failed}
