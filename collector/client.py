"""HTTP sync client with Bearer token auth and durable local outbox replay."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

TransportFn = Callable[..., tuple[int, dict[str, Any]]]


def _default_transport(
    method: str,
    url: str,
    headers: dict[str, str],
    body: dict[str, Any] | None,
    timeout: int = 25,
) -> tuple[int, dict[str, Any]]:
    data = None if method == "GET" or body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = {"detail": raw or str(exc)}
        return exc.code, parsed


class SyncClient:
    def __init__(
        self,
        *,
        server_url: str,
        token: str,
        node_id: str,
        outbox_dir: Path,
        transport: TransportFn | None = None,
    ) -> None:
        self.server_url = server_url.rstrip("/")
        self.token = token
        self.node_id = node_id
        self.outbox_dir = outbox_dir
        self.outbox_dir.mkdir(parents=True, exist_ok=True)
        self._transport = transport or _default_transport

    def _headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self.token}",
            "X-Collector-Node": self.node_id,
        }

    def get(self, path: str, *, timeout: int = 25) -> tuple[int, dict[str, Any]]:
        url = f"{self.server_url}{path}"
        if timeout != 25 and self._transport is _default_transport:
            return self._transport("GET", url, self._headers(), None, timeout=timeout)
        return self._transport("GET", url, self._headers(), None)

    def post(self, path: str, payload: dict[str, Any], *, timeout: int = 25) -> tuple[int, dict[str, Any]]:
        url = f"{self.server_url}{path}"
        if timeout != 25 and self._transport is _default_transport:
            return self._transport("POST", url, self._headers(), payload, timeout=timeout)
        return self._transport("POST", url, self._headers(), payload)

    def test_connection(self) -> dict[str, Any]:
        if not self.server_url:
            return {"ok": False, "error": "未配置服务器地址"}
        if not self.token:
            return {"ok": False, "error": "未配置 COLLECTOR_API_TOKEN"}
        try:
            code, data = self.post(
                "/api/collector/heartbeat",
                {"node_id": self.node_id, "configured_shops": 0, "outbox_pending": self.outbox_count()},
            )
            if 200 <= code < 300:
                return {"ok": True, "status": code, "data": data}
            return {"ok": False, "status": code, "error": data.get("detail", f"HTTP {code}")}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def heartbeat(self, payload: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
        try:
            code, data = self.post("/api/collector/heartbeat", payload)
            return 200 <= code < 300, data
        except Exception as exc:
            return False, {"error": str(exc)}

    def enqueue_outbox(self, path: str, payload: dict[str, Any]) -> Path:
        stamp = f"{time.time_ns()}"
        safe = path.strip("/").replace("/", "_")
        dest = self.outbox_dir / f"{stamp}_{safe}.json"
        tmp = dest.with_suffix(".tmp")
        tmp.write_text(
            json.dumps({"path": path, "payload": payload, "queued_at": time.time()}, ensure_ascii=False),
            encoding="utf-8",
        )
        tmp.replace(dest)
        return dest

    def outbox_count(self) -> int:
        if not self.outbox_dir.exists():
            return 0
        return len(list(self.outbox_dir.glob("*.json")))

    def send_or_queue(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        timeout: int = 25,
    ) -> tuple[bool, dict[str, Any]]:
        try:
            code, data = self.post(path, payload, timeout=timeout)
            if 200 <= code < 300:
                return True, data
            if code in (400, 401, 403, 404, 422):
                # Client/validation error: do not retry forever in outbox
                return False, {"status": code, **data}
        except Exception as exc:
            data = {"error": str(exc)}
        self.enqueue_outbox(path, payload)
        return False, {"queued": True, **data}

    def flush_outbox(self) -> dict[str, int]:
        sent = 0
        failed = 0
        files = sorted(self.outbox_dir.glob("*.json"))
        for f in files:
            try:
                item = json.loads(f.read_text(encoding="utf-8"))
                code, _ = self.post(item["path"], item["payload"])
                if 200 <= code < 300:
                    f.unlink(missing_ok=True)
                    sent += 1
                elif code in (400, 404, 422):
                    # Drop permanently invalid payloads to a dead-letter suffix
                    f.rename(f.with_suffix(".dead"))
                    failed += 1
                else:
                    failed += 1
            except Exception:
                failed += 1
        return {"sent": sent, "failed": failed, "remaining": self.outbox_count()}
