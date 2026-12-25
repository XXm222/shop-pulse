import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

from collector.scheduler import CollectorEngine
from collector.web_ui import create_console_server


def _req(base: str, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        base + path,
        data=data,
        headers={"Content-Type": "application/json"},
        method=method,
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def test_collector_console_crud_and_secret_masking(tmp_path: Path):
    engine = CollectorEngine(
        config_path=tmp_path / "config.json",
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
    )
    server = create_console_server(engine, host="127.0.0.1", port=0)
    port = server.server_address[1]
    base = f"http://127.0.0.1:{port}"
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        # 1. HTML page serves cleanly
        with urllib.request.urlopen(base + "/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
            assert resp.status == 200
            assert "本地采集器控制台" in html

        # 2. Update server URL + token (token stored locally, masked on GET)
        code, res = _req(
            base,
            "PUT",
            "/api/settings",
            {
                "node_id": "mac-qa-01",
                "server_url": "https://monitor.company.internal",
                "bit_api_url": "http://127.0.0.1:54345",
                "collector_api_token": "secret-tok-99999",
                "schedule": {"start_hour": 10, "poll_interval_seconds": 600, "auto_open_window": True},
            },
        )
        assert code == 200
        assert res["ok"] is True

        # 3. Add a new shop with Bit browser seq and credentials
        code, res = _req(
            base,
            "POST",
            "/api/shops",
            {
                "shop_key": "tmall:shop42",
                "platform": "tmall",
                "name": "青石四十二号旗舰店",
                "shop_id": "420001",
                "team": "华东一组",
                "bit_seq": 42,
                "bit_name": "淘宝42",
                "enabled": True,
                "account": "shop42_admin",
                "password": "UltraSecretPassword!",
            },
        )
        assert code == 200
        assert res["ok"] is True

        # 4. GET /api/state returns new shop & masks password/token completely
        code, state = _req(base, "GET", "/api/state")
        assert code == 200
        raw_text = json.dumps(state, ensure_ascii=False)
        assert "secret-tok-99999" not in raw_text
        assert "UltraSecretPassword!" not in raw_text
        assert state["secrets_masked"]["has_token"] is True
        shop_entry = next(s for s in state["config"]["shops"] if s["shop_key"] == "tmall:shop42")
        assert shop_entry["bit_seq"] == 42
        cred_info = state["secrets_masked"]["credentials"][shop_entry["credential_ref"]]
        assert cred_info["has_password"] is True

        # 5. Inline enable/disable toggle + independent chat_enabled toggle + CSRF origin guard
        code, res = _req(base, "PATCH", "/api/shops/tmall:shop42/enabled", {"enabled": False})
        assert code == 200
        assert res["enabled"] is False
        code, res = _req(base, "PATCH", "/api/shops/tmall:shop42/chat-enabled", {"chat_enabled": False})
        assert code == 200
        assert res["chat_enabled"] is False
        _, state_disabled = _req(base, "GET", "/api/state")
        s_disabled = next(s for s in state_disabled["config"]["shops"] if s["shop_key"] == "tmall:shop42")
        assert s_disabled["enabled"] is False
        assert s_disabled["chat_enabled"] is False

        bad_req = urllib.request.Request(
            base + "/api/actions/toggle-pause",
            data=json.dumps({"paused": True}).encode("utf-8"),
            headers={"Content-Type": "application/json", "Origin": "https://evil.example.com"},
            method="POST",
        )
        try:
            urllib.request.urlopen(bad_req, timeout=5)
            assert False, "cross-origin POST should be rejected"
        except urllib.error.HTTPError as exc:
            assert exc.code == 403

        # 6. Pause/resume toggle works
        code, res = _req(base, "POST", "/api/actions/toggle-pause", {"paused": True})
        assert code == 200
        assert res["paused"] is True

        # 7. Delete shop works
        code, res = _req(base, "DELETE", "/api/shops/tmall:shop42")
        assert code == 200
        _, state_after = _req(base, "GET", "/api/state")
        assert not any(s["shop_key"] == "tmall:shop42" for s in state_after["config"]["shops"])
    finally:
        server.shutdown()
        server.server_close()


def test_bit_profiles_health_pagination_and_running_status(tmp_path: Path):
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class MockBitHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
            if self.path == "/health":
                out = {"success": True}
            elif self.path == "/browser/pids/all":
                out = {"success": True, "data": {"id-1": 9001, "id-105": 9105}}
            elif self.path == "/browser/list":
                page = int(body.get("page", 0))
                if page == 0:
                    lst = [{"id": f"id-{i}", "seq": i, "name": f"店{i}"} for i in range(1, 101)]
                elif page == 1:
                    lst = [{"id": f"id-{i}", "seq": i, "name": f"店{i}"} for i in range(101, 106)]
                else:
                    lst = []
                out = {"success": True, "data": {"list": lst}}
            else:
                out = {"success": False, "msg": "unknown"}
            raw = json.dumps(out).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    mock_bit = HTTPServer(("127.0.0.1", 0), MockBitHandler)
    bit_port = mock_bit.server_address[1]
    threading.Thread(target=mock_bit.serve_forever, daemon=True).start()

    engine = CollectorEngine(
        config_path=tmp_path / "config.json",
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
    )
    server = create_console_server(engine, host="127.0.0.1", port=0)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"
    try:
        code, _ = _req(base, "PUT", "/api/settings", {"bit_api_url": f"http://127.0.0.1:{bit_port}"})
        assert code == 200
        code, res = _req(base, "GET", "/api/bit/profiles")
        assert code == 200
        assert res["ok"] is True
        assert len(res["profiles"]) == 105
        assert res["running_count"] == 2
        assert res["profiles"][-1]["seq"] == 105
        assert res["profiles"][-1]["running"] is True
        assert res["profiles"][1]["running"] is False
    finally:
        server.shutdown()
        server.server_close()
        mock_bit.shutdown()
        mock_bit.server_close()


def test_clean_checkout_defaults_and_enabled_linkage(tmp_path: Path):
    engine = CollectorEngine(
        config_path=tmp_path / "config.json",
        secrets_path=tmp_path / "secrets.local.json",
        runtime_dir=tmp_path / "runtime",
    )
    server = create_console_server(engine, host="127.0.0.1", port=0)
    base = f"http://127.0.0.1:{server.server_address[1]}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        code, state = _req(base, "GET", "/api/state")
        assert code == 200
        shops = state["config"]["shops"]
        assert len(shops) == 3
        assert all(s["enabled"] is False for s in shops)
        assert "industry" in state["config"]
        assert "mobile_industry" in state["config"]

        first_key = shops[0]["shop_key"]
        code, res = _req(base, "PATCH", f"/api/shops/{first_key}/enabled", {"enabled": True})
        assert code == 200 and res["enabled"] is True
        code, res = _req(base, "PATCH", f"/api/shops/{first_key}/chat-enabled", {"chat_enabled": True})
        assert code == 200 and res["chat_enabled"] is True
        _, updated = _req(base, "GET", "/api/state")
        shop_after = next(s for s in updated["config"]["shops"] if s["shop_key"] == first_key)
        assert shop_after["enabled"] is True
        assert shop_after["chat_enabled"] is True
    finally:
        server.shutdown()
        server.server_close()
