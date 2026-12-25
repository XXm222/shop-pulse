"""Local-only web console server for the collector (strictly bound to 127.0.0.1)."""

from __future__ import annotations

import json
import mimetypes
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from .config import (
    API_INTEL_CATALOG,
    ApiIntelProviderConfig,
    IndustryChannelConfig,
    MobileIndustryConfig,
    ShopConfig,
    mask_secrets_for_ui,
    save_config,
    save_secrets,
)
from .industry.mobile.runner import probe_mobile_devices
from .scheduler import CollectorEngine
from .shops.normalizers import PLATFORM_DISPLAY_NAMES, SUPPORTED_PLATFORMS

UI_DIST_DIR = Path(__file__).resolve().parent / "ui" / "dist"
UI_HTML_PATH = UI_DIST_DIR / "index.html"


def _sanitize_ref(shop_key: str) -> str:
    return "".join(ch if ch.isalnum() or ch in ("_", "-") else "_" for ch in shop_key).strip("_") or "shop"


def create_console_server(
    engine: CollectorEngine,
    *,
    host: str = "127.0.0.1",
    port: int = 8006,
) -> ThreadingHTTPServer:
    if host not in ("127.0.0.1", "localhost"):
        raise ValueError("本地采集器控制台仅允许绑定本机回环地址 (127.0.0.1)")

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_html(self, html: str) -> None:
            raw = html.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(raw)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            if length > 2 * 1024 * 1024:
                raise ValueError("请求体过大")
            raw = self.rfile.read(length).decode("utf-8")
            return json.loads(raw) if raw.strip() else {}

        def _send_bytes(self, raw: bytes, content_type: str, cache: str = "public, max-age=31536000") -> None:
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", cache)
            self.end_headers()
            self.wfile.write(raw)

        def _check_local_guard(self, *, is_write: bool = False) -> bool:
            host_hdr = (self.headers.get("Host") or "").split(":")[0].strip().lower()
            if host_hdr and host_hdr not in ("127.0.0.1", "localhost"):
                self._send_json(403, {"error": "禁止非本机 Host 访问"})
                return False
            if is_write:
                origin = (self.headers.get("Origin") or "").strip()
                if origin:
                    origin_host = (urlsplit(origin).hostname or "").lower()
                    if origin_host not in ("127.0.0.1", "localhost"):
                        self._send_json(403, {"error": "禁止跨站提交本机采集器配置"})
                        return False
                ct = (self.headers.get("Content-Type") or "").lower()
                if not ct.startswith("application/json") and self.command != "DELETE":
                    self._send_json(403, {"error": "仅允许提交 application/json 请求"})
                    return False
            return True

        def _fetch_bit_profiles(self) -> dict[str, Any]:
            cfg, _ = engine.current_config_and_secrets()
            base_url = cfg.bit_api_url.rstrip("/")

            def _post(route: str, payload: dict[str, Any], timeout: float = 2.5) -> dict[str, Any]:
                req = urllib.request.Request(
                    f"{base_url}{route}",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    return json.loads(resp.read().decode("utf-8"))

            try:
                health = _post("/health", {}, timeout=1.5)
                if not health.get("success"):
                    return {"ok": False, "error": "BitBrowser 本地服务未就绪", "profiles": []}

                # Fetch all live PIDs so UI knows which windows are currently open
                alive_pids: dict[str, Any] = {}
                try:
                    pids_res = _post("/browser/pids/all", {}, timeout=2.0)
                    if pids_res.get("success") and isinstance(pids_res.get("data"), dict):
                        alive_pids = pids_res["data"]
                except Exception:
                    pass

                # Paginate /browser/list (BitBrowser caps pageSize at 100)
                items: list[dict[str, Any]] = []
                seen_ids: set[str] = set()
                for page in range(20):
                    body = _post("/browser/list", {"page": page, "pageSize": 100}, timeout=2.5)
                    if not body.get("success"):
                        if page == 0:
                            return {"ok": False, "error": str(body.get("msg") or "BitBrowser 返回未就绪"), "profiles": []}
                        break
                    batch = body.get("data", {}).get("list") or []
                    for p in batch:
                        pid = str(p.get("id") or "")
                        if p.get("seq") is None or (pid and pid in seen_ids):
                            continue
                        if pid:
                            seen_ids.add(pid)
                        items.append(
                            {
                                "seq": int(p["seq"]),
                                "name": str(p.get("name") or ""),
                                "id": pid,
                                "running": bool(pid and alive_pids.get(pid)),
                            }
                        )
                    if len(batch) < 100:
                        break
                items.sort(key=lambda x: x["seq"])
                running_count = sum(1 for x in items if x["running"])
                return {"ok": True, "profiles": items, "running_count": running_count}
            except Exception:
                return {"ok": False, "error": "请先启动比特浏览器客户端（本地接口未连接）", "profiles": []}

        def do_GET(self) -> None:
            if not self._check_local_guard(is_write=False):
                return
            path = urlsplit(self.path).path
            if path in ("/", "/index.html"):
                if not UI_HTML_PATH.exists():
                    self._send_json(500, {"error": "控制台前端尚未构建，请运行 node collector/ui/build.mjs"})
                    return
                self._send_html(UI_HTML_PATH.read_text(encoding="utf-8"))
                return
            if path.startswith("/assets/"):
                rel = path.lstrip("/")
                target = (UI_DIST_DIR / rel).resolve()
                if UI_DIST_DIR.resolve() in target.parents and target.is_file():
                    mime, _ = mimetypes.guess_type(target.name)
                    if target.suffix == ".js":
                        mime = "application/javascript; charset=utf-8"
                    elif target.suffix == ".css":
                        mime = "text/css; charset=utf-8"
                    self._send_bytes(target.read_bytes(), mime or "application/octet-stream")
                    return
                self._send_json(404, {"error": "静态资源不存在"})
                return
            if path == "/api/health":
                self._send_json(200, {"status": "ok", "service": "shop-pulse-collector"})
                return
            if path == "/api/bit/profiles":
                self._send_json(200, self._fetch_bit_profiles())
                return
            if path == "/api/mobile/devices":
                self._send_json(200, probe_mobile_devices())
                return
            if path == "/api/state":
                cfg, secrets = engine.current_config_and_secrets()
                self._send_json(
                    200,
                    {
                        "config": cfg.to_dict(),
                        "secrets_masked": mask_secrets_for_ui(secrets),
                        "api_intel_catalog": list(API_INTEL_CATALOG),
                        "status": engine.status_snapshot(),
                        "supported_platforms": [
                            {"id": p, "label": PLATFORM_DISPLAY_NAMES.get(p, p), "adapted": p in SUPPORTED_PLATFORMS}
                            for p in ("pdd", "tmall", "douyin", "jd", "taobao")
                        ],
                    },
                )
                return
            self._send_json(404, {"error": "未找到接口"})

        def do_PUT(self) -> None:
            if not self._check_local_guard(is_write=True):
                return
            path = urlsplit(self.path).path
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json(400, {"error": f"无效 JSON: {exc}"})
                return

            if path == "/api/settings":
                cfg, secrets = engine.current_config_and_secrets()
                if "node_id" in body and str(body["node_id"]).strip():
                    cfg.node_id = str(body["node_id"]).strip()
                if "server_url" in body:
                    cfg.server_url = str(body["server_url"]).strip().rstrip("/")
                if "bit_api_url" in body and str(body["bit_api_url"]).strip():
                    cfg.bit_api_url = str(body["bit_api_url"]).strip().rstrip("/")
                if "industry_enabled" in body:
                    cfg.industry_enabled = bool(body["industry_enabled"])
                chat_body = body.get("chat") or {}
                if "enabled" in chat_body:
                    cfg.chat.enabled = bool(chat_body["enabled"])
                if "lookback_days" in chat_body:
                    cfg.chat.lookback_days = max(1, min(30, int(chat_body["lookback_days"])))
                if "batch_size_per_run" in chat_body:
                    cfg.chat.batch_size_per_run = max(1, min(200, int(chat_body["batch_size_per_run"])))
                if "partial_poll_interval_seconds" in chat_body:
                    cfg.chat.partial_poll_interval_seconds = max(30, min(3600, int(chat_body["partial_poll_interval_seconds"])))
                if "upload_chunk_size" in chat_body:
                    cfg.chat.upload_chunk_size = max(1, min(200, int(chat_body["upload_chunk_size"])))
                sched = body.get("schedule") or {}
                if "start_hour" in sched:
                    cfg.schedule.start_hour = max(0, min(23, int(sched["start_hour"])))
                if "cutoff_hhmm" in sched and str(sched["cutoff_hhmm"]).strip():
                    cfg.schedule.cutoff_hhmm = str(sched["cutoff_hhmm"]).strip()
                if "poll_interval_seconds" in sched:
                    cfg.schedule.poll_interval_seconds = max(60, int(sched["poll_interval_seconds"]))
                if "heartbeat_interval_seconds" in sched:
                    cfg.schedule.heartbeat_interval_seconds = max(15, int(sched["heartbeat_interval_seconds"]))
                if "auto_open_window" in sched:
                    cfg.schedule.auto_open_window = bool(sched["auto_open_window"])
                if "max_concurrency" in sched:
                    cfg.schedule.max_concurrency = max(1, min(6, int(sched["max_concurrency"])))
                if "shop_stagger_seconds" in sched:
                    cfg.schedule.shop_stagger_seconds = max(0, min(300, int(sched["shop_stagger_seconds"])))
                save_config(engine.config_path, cfg)

                tok = str(body.get("collector_api_token") or "").strip()
                if tok:
                    secrets.collector_api_token = tok
                    save_secrets(engine.secrets_path, secrets)
                engine.log("info", f"已更新服务器与调度配置（目标：{cfg.server_url}）")
                self._send_json(200, {"ok": True})
                return

            if path == "/api/mobile/config":
                cfg, _ = engine.current_config_and_secrets()
                cur = cfg.mobile_industry
                valid_plats = ("pdd", "douyin", "taobao", "jd")
                raw_plats = body.get("platforms")
                if isinstance(raw_plats, list):
                    plats = [str(p).strip().lower() for p in raw_plats if str(p).strip().lower() in valid_plats]
                else:
                    plats = cur.platforms
                raw_kws = body.get("keywords")
                if isinstance(raw_kws, str):
                    kws = [k.strip() for k in raw_kws.replace("，", ",").split(",") if k.strip()]
                elif isinstance(raw_kws, list):
                    kws = [str(k).strip() for k in raw_kws if str(k).strip()]
                else:
                    kws = cur.keywords
                cfg.mobile_industry = MobileIndustryConfig(
                    enabled=bool(body.get("enabled", cur.enabled)),
                    start_hour=max(0, min(23, int(body.get("start_hour", cur.start_hour)))),
                    serial=str(body.get("serial", cur.serial) or "").strip(),
                    platforms=plats or list(valid_plats),
                    keywords=kws,
                    keyword_limit=max(1, min(50, int(body.get("keyword_limit", cur.keyword_limit)))),
                    search_limit=max(5, min(60, int(body.get("search_limit", cur.search_limit)))),
                    detail_limit=max(0, min(10, int(body.get("detail_limit", cur.detail_limit)))),
                    max_reviews=max(0, min(40, int(body.get("max_reviews", cur.max_reviews)))),
                    capture_thumbs=bool(body.get("capture_thumbs", cur.capture_thumbs)),
                )
                save_config(engine.config_path, cfg)
                engine.log(
                    "info",
                    f"已保存手机真机采集配置（{'启用' if cfg.mobile_industry.enabled else '停用'} · 每日 {cfg.mobile_industry.start_hour:02d}:00 · {','.join(cfg.mobile_industry.platforms)}）",
                )
                self._send_json(200, {"ok": True})
                return

            if path.startswith("/api/industry/channels/"):
                channel = unquote(path.removeprefix("/api/industry/channels/")).strip()
                cfg, secrets = engine.current_config_and_secrets()
                existing = cfg.industry_channels.get(channel) or IndustryChannelConfig()
                cred_ref = existing.credential_ref or f"ind_{_sanitize_ref(channel)}"
                cfg.industry_channels[channel] = IndustryChannelConfig(
                    enabled=bool(body.get("enabled", existing.enabled)),
                    bit_seq=int(body.get("bit_seq", existing.bit_seq)),
                    bit_name=str(body.get("bit_name", existing.bit_name)).strip(),
                    credential_ref=cred_ref,
                    auto_open_window=body.get("auto_open_window", existing.auto_open_window),
                )
                save_config(engine.config_path, cfg)

                acc = body.get("account")
                pwd = body.get("password")
                if acc is not None or pwd is not None:
                    cur = secrets.credentials.get(cred_ref, {"account": "", "password": ""})
                    if acc is not None and str(acc).strip():
                        cur["account"] = str(acc).strip()
                    if pwd is not None and str(pwd):
                        cur["password"] = str(pwd)
                    secrets.credentials[cred_ref] = cur
                    save_secrets(engine.secrets_path, secrets)
                    engine.auth_guard.clear_credential(cred_ref)
                engine.log("info", f"已更新行业通道 {channel}（Bit {cfg.industry_channels[channel].bit_seq}）")
                self._send_json(200, {"ok": True})
                return

            if path.startswith("/api/industry/api-providers/"):
                prov = unquote(path.removeprefix("/api/industry/api-providers/")).strip().lower()
                catalog_item = next((x for x in API_INTEL_CATALOG if x["key"] == prov), None)
                if not catalog_item:
                    self._send_json(404, {"error": f"不支持的 API 通道: {prov}"})
                    return
                cfg, secrets = engine.current_config_and_secrets()
                cur = cfg.api_intel.get(prov) or ApiIntelProviderConfig(
                    daily_limit=int(catalog_item["default_daily_limit"]),
                    base_url=str(catalog_item["default_base_url"]),
                    model=str(catalog_item["default_model"]),
                )
                cfg.api_intel[prov] = ApiIntelProviderConfig(
                    enabled=bool(body.get("enabled", cur.enabled)),
                    daily_limit=max(0, min(100000, int(body.get("daily_limit", cur.daily_limit)))),
                    base_url=str(body.get("base_url", cur.base_url) or "").strip(),
                    model=str(body.get("model", cur.model) or "").strip(),
                )
                save_config(engine.config_path, cfg)

                new_key = body.get("api_key")
                new_secret = body.get("api_secret")
                if (new_key is not None and str(new_key).strip()) or (new_secret is not None and str(new_secret).strip()):
                    pair = secrets.api_keys.get(prov, {"api_key": "", "api_secret": ""})
                    if new_key is not None and str(new_key).strip():
                        pair["api_key"] = str(new_key).strip()
                    if new_secret is not None and str(new_secret).strip():
                        pair["api_secret"] = str(new_secret).strip()
                    secrets.api_keys[prov] = pair
                    save_secrets(engine.secrets_path, secrets)

                engine.log(
                    "info",
                    f"已保存 API 情报通道 {catalog_item['name']}（{'启用' if cfg.api_intel[prov].enabled else '停用'} · 日上限 {cfg.api_intel[prov].daily_limit} 次）",
                )
                self._send_json(200, {"ok": True})
                return

            self._send_json(404, {"error": "未找到接口"})

        def do_POST(self) -> None:
            if not self._check_local_guard(is_write=True):
                return
            path = urlsplit(self.path).path
            try:
                body = self._read_json()
            except Exception as exc:
                self._send_json(400, {"error": f"无效 JSON: {exc}"})
                return

            if path == "/api/shops":
                shop_key = str(body.get("shop_key") or "").strip()
                name = str(body.get("name") or "").strip()
                platform = str(body.get("platform") or "").strip().lower()
                if not shop_key or not name or not platform:
                    self._send_json(422, {"error": "shop_key、平台和店铺名称不能为空"})
                    return
                bit_seq = int(body.get("bit_seq") or 0)
                if bit_seq <= 0:
                    self._send_json(422, {"error": "请填写有效的 Bit 浏览器编号（正整数）"})
                    return

                cfg, secrets = engine.current_config_and_secrets()
                existing = next((s for s in cfg.shops if s.shop_key == shop_key), None)
                cred_ref = (existing.credential_ref if existing and existing.credential_ref else "") or _sanitize_ref(shop_key)
                new_shop = ShopConfig(
                    shop_key=shop_key,
                    platform=platform,
                    name=name,
                    shop_id=str(body.get("shop_id") or "").strip(),
                    team=str(body.get("team") or "默认组").strip(),
                    bit_seq=bit_seq,
                    bit_name=str(body.get("bit_name") or "").strip(),
                    credential_ref=cred_ref,
                    enabled=bool(body.get("enabled", True)),
                    auto_open_window=body.get("auto_open_window"),
                    chat_enabled=bool(body.get("chat_enabled", existing.chat_enabled if existing else True)),
                )
                if existing:
                    cfg.shops = [new_shop if s.shop_key == shop_key else s for s in cfg.shops]
                else:
                    cfg.shops.append(new_shop)
                save_config(engine.config_path, cfg)

                acc = body.get("account")
                pwd = body.get("password")
                if (acc is not None and str(acc).strip()) or (pwd is not None and str(pwd)):
                    cur = secrets.credentials.get(cred_ref, {"account": "", "password": ""})
                    if acc is not None and str(acc).strip():
                        cur["account"] = str(acc).strip()
                    if pwd is not None and str(pwd):
                        cur["password"] = str(pwd)
                    secrets.credentials[cred_ref] = cur
                    save_secrets(engine.secrets_path, secrets)
                    engine.auth_guard.clear_credential(cred_ref)
                engine.log("info", f"已保存店铺 {name}（{platform} · Bit {bit_seq}）")
                self._send_json(200, {"ok": True, "shop_key": shop_key, "credential_ref": cred_ref})
                return

            if path == "/api/actions/test-api-provider":
                prov = str(body.get("provider") or "").strip().lower()
                catalog_item = next((x for x in API_INTEL_CATALOG if x["key"] == prov), None)
                if not catalog_item:
                    self._send_json(404, {"error": f"不支持的 API 通道: {prov}"})
                    return
                cfg, secrets = engine.current_config_and_secrets()
                p_cfg = cfg.api_intel.get(prov)
                pair = secrets.api_keys.get(prov) or {}
                api_key = pair.get("api_key") or os.getenv(catalog_item["env_key"], "").strip()
                api_secret = pair.get("api_secret") or (
                    os.getenv(catalog_item["env_secret"], "").strip() if catalog_item["env_secret"] else ""
                )
                if not api_key or (catalog_item["needs_secret"] and not api_secret):
                    self._send_json(200, {"ok": False, "error": "尚未配置完整的 API Key / Secret，请先保存后再测"})
                    return
                try:
                    if prov == "volc":
                        endpoint = (p_cfg.base_url if p_cfg and p_cfg.base_url else catalog_item["default_base_url"]).strip()
                        req = urllib.request.Request(
                            endpoint,
                            data=json.dumps({"Query": "折叠泡澡桶", "SearchType": "web", "Count": 1}).encode("utf-8"),
                            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                            method="POST",
                        )
                    elif prov == "deepseek":
                        base_url = (p_cfg.base_url if p_cfg and p_cfg.base_url else catalog_item["default_base_url"]).rstrip("/")
                        req = urllib.request.Request(
                            f"{base_url}/v1/models",
                            headers={"Authorization": f"Bearer {api_key}"},
                            method="GET",
                        )
                    elif prov == "tikhub":
                        base_url = (p_cfg.base_url if p_cfg and p_cfg.base_url else catalog_item["default_base_url"]).rstrip("/")
                        req = urllib.request.Request(
                            f"{base_url}/tikhub/user/get_user_info",
                            headers={"Authorization": f"Bearer {api_key}"},
                            method="GET",
                        )
                    else:
                        base_url = (p_cfg.base_url if p_cfg and p_cfg.base_url else catalog_item["default_base_url"]).rstrip("/")
                        qs = urllib.parse.urlencode({"key": api_key, "secret": api_secret, "q": "泡澡桶", "page": 1})
                        req = urllib.request.Request(f"{base_url}/taobao/item_search/?{qs}", method="GET")
                    with urllib.request.urlopen(req, timeout=12) as resp:
                        code = int(getattr(resp, "status", 200))
                    engine.log("info", f"API 通道 {catalog_item['name']} 连通测试通过（HTTP {code}）")
                    self._send_json(200, {"ok": True, "status": code, "message": f"连通正常（HTTP {code}）"})
                except urllib.error.HTTPError as exc:
                    msg = f"接口返回 HTTP {exc.code}（请检查 Key 权限或余额）"
                    engine.log("warn", f"API 通道 {catalog_item['name']} 测试失败：{msg}")
                    self._send_json(200, {"ok": False, "error": msg})
                except Exception as exc:
                    msg = f"连接异常：{type(exc).__name__}"
                    engine.log("warn", f"API 通道 {catalog_item['name']} 测试失败：{msg}")
                    self._send_json(200, {"ok": False, "error": msg})
                return

            if path == "/api/actions/test-connection":
                cfg, secrets = engine.current_config_and_secrets()
                client = engine.make_client(cfg, secrets)
                res = client.test_connection()
                if res.get("ok"):
                    engine.send_heartbeat()
                    engine.log("info", f"服务器连通测试成功：{cfg.server_url}")
                else:
                    engine.log("warn", f"服务器连通测试失败：{res.get('error')}")
                self._send_json(200, res)
                return

            if path == "/api/actions/toggle-pause":
                paused = bool(body.get("paused", False))
                engine.set_paused(paused)
                self._send_json(200, {"ok": True, "paused": paused})
                return

            if path == "/api/actions/flush-outbox":
                cfg, secrets = engine.current_config_and_secrets()
                client = engine.make_client(cfg, secrets)
                res = client.flush_outbox()
                engine.log("info", f"手动重发发件箱：成功 {res['sent']}，剩余 {res['remaining']}")
                self._send_json(200, {"ok": True, **res})
                return

            if path == "/api/actions/clear-auth-hold":
                cred_ref = str(body.get("credential_ref") or "").strip()
                if cred_ref:
                    engine.auth_guard.clear_credential(cred_ref)
                    engine.log("info", f"已清除 {cred_ref} 的人工验证/登录锁定状态")
                self._send_json(200, {"ok": True})
                return

            if path == "/api/actions/clear-chat-auth":
                cred_ref = str(body.get("credential_ref") or "").strip()
                if cred_ref:
                    key = cred_ref if cred_ref.startswith("chat:") else f"chat:{cred_ref}"
                    engine.auth_guard.clear_credential(key)
                    engine.log("info", f"已清除 {key} 的聊天风控锁定状态")
                self._send_json(200, {"ok": True})
                return

            if path == "/api/actions/run-chats":
                day = str(body.get("day") or "").strip() or None
                shop_key = str(body.get("shop_key") or "").strip() or None
                force = bool(body.get("force", False))
                reset_checkpoint = bool(body.get("reset_checkpoint", False))

                def _bg_chat() -> None:
                    engine.run_chats_once(
                        day=day,
                        shop_key=shop_key,
                        force=force,
                        reset_checkpoint=reset_checkpoint,
                        manual=True,
                    )

                threading.Thread(target=_bg_chat, daemon=True, name="collector-manual-chat").start()
                self._send_json(200, {"ok": True, "started": True})
                return

            if path == "/api/actions/run-mobile":
                raw_plats = body.get("platforms")
                plats = (
                    [str(p).strip().lower() for p in raw_plats if str(p).strip()]
                    if isinstance(raw_plats, list) and raw_plats
                    else None
                )
                raw_kws = body.get("keywords")
                kws = (
                    [str(k).strip() for k in raw_kws if str(k).strip()]
                    if isinstance(raw_kws, list) and raw_kws
                    else None
                )

                def _bg_mobile() -> None:
                    engine.run_mobile_once(platforms=plats, keywords=kws, manual=True)

                threading.Thread(target=_bg_mobile, daemon=True, name="collector-manual-mobile").start()
                self._send_json(200, {"ok": True, "started": True})
                return

            if path == "/api/actions/run-once":
                run_shops = bool(body.get("run_shops", True))
                run_industry = bool(body.get("run_industry", True))
                shop_key = body.get("shop_key") or None
                force = bool(body.get("force", False))

                def _bg() -> None:
                    engine.run_once(
                        run_shops=run_shops,
                        run_industry=run_industry,
                        shop_key=shop_key,
                        force=force,
                        manual=True,
                    )
                    if run_shops:
                        engine.run_chats_once(
                            shop_key=shop_key,
                            force=force,
                            manual=True,
                        )

                threading.Thread(target=_bg, daemon=True, name="collector-manual-run").start()
                self._send_json(200, {"ok": True, "started": True})
                return

            self._send_json(404, {"error": "未找到接口"})

        def do_PATCH(self) -> None:
            if not self._check_local_guard(is_write=True):
                return
            path = urlsplit(self.path).path
            if path.startswith("/api/shops/") and path.endswith("/chat-enabled"):
                shop_key = unquote(path[len("/api/shops/") : -len("/chat-enabled")]).strip()
                try:
                    body = self._read_json()
                except Exception as exc:
                    self._send_json(400, {"error": f"无效 JSON: {exc}"})
                    return
                cfg, _ = engine.current_config_and_secrets()
                found = False
                for s in cfg.shops:
                    if s.shop_key == shop_key:
                        s.chat_enabled = bool(body.get("chat_enabled", s.chat_enabled))
                        found = True
                        break
                if not found:
                    self._send_json(404, {"error": "店铺不存在"})
                    return
                save_config(engine.config_path, cfg)
                engine.log("info", f"已{'启用' if body.get('chat_enabled') else '停用'}店铺 {shop_key} 聊天采集")
                self._send_json(200, {"ok": True, "shop_key": shop_key, "chat_enabled": bool(body.get("chat_enabled"))})
                return
            if path.startswith("/api/shops/") and path.endswith("/enabled"):
                shop_key = unquote(path[len("/api/shops/") : -len("/enabled")]).strip()
                try:
                    body = self._read_json()
                except Exception as exc:
                    self._send_json(400, {"error": f"无效 JSON: {exc}"})
                    return
                cfg, _ = engine.current_config_and_secrets()
                found = False
                for s in cfg.shops:
                    if s.shop_key == shop_key:
                        enabled_val = bool(body.get("enabled", s.enabled))
                        s.enabled = enabled_val
                        found = True
                        break
                if not found:
                    self._send_json(404, {"error": "店铺不存在"})
                    return
                save_config(engine.config_path, cfg)
                engine.log("info", f"已{'启用' if body.get('enabled') else '停用'}店铺 {shop_key}")
                self._send_json(200, {"ok": True, "shop_key": shop_key, "enabled": bool(body.get("enabled"))})
                return
            self._send_json(404, {"error": "未找到接口"})

        def do_DELETE(self) -> None:
            if not self._check_local_guard(is_write=True):
                return
            path = urlsplit(self.path).path
            if path.startswith("/api/shops/"):
                shop_key = unquote(path.removeprefix("/api/shops/")).strip()
                cfg, _ = engine.current_config_and_secrets()
                before = len(cfg.shops)
                cfg.shops = [s for s in cfg.shops if s.shop_key != shop_key]
                if len(cfg.shops) == before:
                    self._send_json(404, {"error": "店铺不存在"})
                    return
                save_config(engine.config_path, cfg)
                engine.log("info", f"已移除店铺配置 {shop_key}")
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "未找到接口"})

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server
