"""Unified industry API provider registry, daily quota/usage ledger, and external API adapters."""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

from .config import TIMEZONE

log = logging.getLogger(__name__)


class QuotaExceededError(RuntimeError):
    """Raised when an API provider has reached its configured daily call cap or is disabled."""


@dataclass(frozen=True)
class ProviderSpec:
    key: str
    name: str
    kind: str  # "search_ai" | "ecommerce_api"
    platforms: tuple[str, ...]
    capabilities: tuple[str, ...]
    default_daily_limit: int
    pricing_note: str
    env_keys: tuple[str, ...]
    gateway_supported: bool = False


PROVIDER_CATALOG: tuple[ProviderSpec, ...] = (
    ProviderSpec(
        key="volc",
        name="火山豆包搜索",
        kind="search_ai",
        platforms=("京东评价", "淘宝评价", "小红书", "什么值得买", "知乎", "1688", "海外电商"),
        capabilities=("web_search", "site_filter", "full_content"),
        default_daily_limit=300,
        pricing_note="按量计费 · 已通过研发网关连通（支持配置 VOLC_SEARCH_API_KEY 直连）",
        env_keys=("VOLC_SEARCH_API_KEY",),
        gateway_supported=True,
    ),
    ProviderSpec(
        key="deepseek",
        name="DeepSeek 检索与审核",
        kind="search_ai",
        platforms=("全网公开", "原文校验", "竞品痛点抽取"),
        capabilities=("web_search", "page_fetch", "evidence_review"),
        default_daily_limit=400,
        pricing_note="按 Token 计费 · 已通过研发网关连通（支持配置 DEEPSEEK_API_KEY 直连）",
        env_keys=("DEEPSEEK_API_KEY",),
        gateway_supported=True,
    ),
    ProviderSpec(
        key="tikhub",
        name="TikHub 社媒电商 API",
        kind="ecommerce_api",
        platforms=("抖音", "小红书", "TikTok"),
        capabilities=("keyword_search", "social_notes", "item_detail"),
        default_daily_limit=120,
        pricing_note="纯按量 $0.001~$0.01/次（无月租 · 配置 TIKHUB_API_KEY 自动启用）",
        env_keys=("TIKHUB_API_KEY",),
        gateway_supported=False,
    ),
    ProviderSpec(
        key="onebound",
        name="万邦 Onebound 电商 API",
        kind="ecommerce_api",
        platforms=("淘宝", "天猫", "京东", "1688", "拼多多(单购)"),
        capabilities=("keyword_search", "item_detail", "reviews"),
        default_daily_limit=100,
        pricing_note="Token/年租套餐（配置 ONEBOUND_API_KEY + ONEBOUND_API_SECRET 自动启用）",
        env_keys=("ONEBOUND_API_KEY", "ONEBOUND_API_SECRET"),
        gateway_supported=False,
    ),
)

PROVIDERS_BY_KEY: dict[str, ProviderSpec] = {p.key: p for p in PROVIDER_CATALOG}


def _now_stamp() -> str:
    return datetime.now(TIMEZONE).strftime("%Y-%m-%d %H:%M:%S")


def _collector_local_api_secret(provider_key: str) -> dict[str, str]:
    """Read optional API key saved via the local Collector Console (secrets.local.json)."""
    p = Path(__file__).resolve().parents[3] / "collector" / "secrets.local.json"
    if not p.is_file():
        return {}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        pair = (raw.get("api_keys") or {}).get(provider_key)
        return pair if isinstance(pair, dict) else {}
    except Exception:
        return {}


def get_provider_secret(provider_key: str) -> tuple[str, str]:
    spec = PROVIDERS_BY_KEY.get(provider_key)
    if not spec:
        return "", ""
    local_pair = _collector_local_api_secret(provider_key)
    key_env = spec.env_keys[0] if spec.env_keys else ""
    sec_env = spec.env_keys[1] if len(spec.env_keys) > 1 else ""
    api_key = (os.getenv(key_env) or "").strip() or str(local_pair.get("api_key") or "").strip()
    api_secret = (
        (os.getenv(sec_env) or "").strip() if sec_env else ""
    ) or str(local_pair.get("api_secret") or "").strip()
    return api_key, api_secret


def has_direct_credentials(provider_key: str) -> bool:
    spec = PROVIDERS_BY_KEY.get(provider_key)
    if not spec:
        return False
    api_key, api_secret = get_provider_secret(provider_key)
    if len(spec.env_keys) >= 2:
        return bool(api_key and api_secret)
    return bool(api_key)


def ensure_provider_tables(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS provider_usage (
            day TEXT NOT NULL,
            provider TEXT NOT NULL,
            calls INTEGER NOT NULL DEFAULT 0,
            succeeded INTEGER NOT NULL DEFAULT 0,
            failed INTEGER NOT NULL DEFAULT 0,
            items INTEGER NOT NULL DEFAULT 0,
            total_ms INTEGER NOT NULL DEFAULT 0,
            last_error TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (day, provider)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS provider_limits (
            provider TEXT PRIMARY KEY,
            daily_limit INTEGER NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            revision INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    now = _now_stamp()
    for spec in PROVIDER_CATALOG:
        conn.execute(
            """
            INSERT OR IGNORE INTO provider_limits(provider, daily_limit, enabled, revision, updated_at)
            VALUES (?, ?, 1, 1, ?)
            """,
            (spec.key, spec.default_daily_limit, now),
        )


def _open_ledger(root: Path) -> sqlite3.Connection | None:
    db_file = root / "jobs.sqlite3"
    if not db_file.is_file():
        return None
    conn = sqlite3.connect(db_file, timeout=10)
    ensure_provider_tables(conn)
    return conn


def check_quota(root: Path, day: str, provider_key: str) -> None:
    if provider_key not in PROVIDERS_BY_KEY:
        return
    conn = _open_ledger(root)
    if conn is None:
        return
    try:
        lim = conn.execute(
            "SELECT daily_limit, enabled FROM provider_limits WHERE provider=?",
            (provider_key,),
        ).fetchone()
        if lim:
            daily_limit, enabled = int(lim[0]), bool(lim[1])
            if not enabled:
                raise QuotaExceededError(f"{PROVIDERS_BY_KEY[provider_key].name} 已在配置中禁用")
            row = conn.execute(
                "SELECT calls FROM provider_usage WHERE day=? AND provider=?",
                (day, provider_key),
            ).fetchone()
            calls = int(row[0]) if row else 0
            if daily_limit >= 0 and calls >= daily_limit:
                raise QuotaExceededError(
                    f"{PROVIDERS_BY_KEY[provider_key].name} 已达当日调用上限（{calls}/{daily_limit}）"
                )
    finally:
        conn.close()


def record_usage(
    root: Path,
    day: str,
    provider_key: str,
    *,
    ok: bool,
    items: int = 0,
    elapsed_ms: int = 0,
    error: str = "",
) -> None:
    if provider_key not in PROVIDERS_BY_KEY:
        return
    conn = _open_ledger(root)
    if conn is None:
        return
    try:
        now = _now_stamp()
        with conn:
            conn.execute(
                """
                INSERT INTO provider_usage(day, provider, calls, succeeded, failed, items, total_ms, last_error, updated_at)
                VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(day, provider) DO UPDATE SET
                    calls = calls + 1,
                    succeeded = succeeded + excluded.succeeded,
                    failed = failed + excluded.failed,
                    items = items + excluded.items,
                    total_ms = total_ms + excluded.total_ms,
                    last_error = CASE WHEN excluded.failed > 0 THEN excluded.last_error ELSE provider_usage.last_error END,
                    updated_at = excluded.updated_at
                """,
                (
                    day,
                    provider_key,
                    1 if ok else 0,
                    0 if ok else 1,
                    max(0, int(items)),
                    max(0, int(elapsed_ms)),
                    (error or "")[:180],
                    now,
                ),
            )
    except sqlite3.Error:
        log.debug("Failed to record provider usage for %s", provider_key)
    finally:
        conn.close()


def set_provider_limit(
    conn: sqlite3.Connection,
    provider_key: str,
    *,
    daily_limit: int,
    enabled: bool,
    revision: int,
) -> dict[str, Any]:
    if provider_key not in PROVIDERS_BY_KEY:
        raise ValueError("未知 API 通道")
    ensure_provider_tables(conn)
    row = conn.execute(
        "SELECT daily_limit, enabled, revision FROM provider_limits WHERE provider=?",
        (provider_key,),
    ).fetchone()
    if not row or int(row[2]) != revision:
        raise KeyError("conflict")
    now = _now_stamp()
    conn.execute(
        """
        UPDATE provider_limits
        SET daily_limit=?, enabled=?, revision=revision+1, updated_at=?
        WHERE provider=?
        """,
        (max(0, int(daily_limit)), 1 if enabled else 0, now, provider_key),
    )
    return {
        "provider": provider_key,
        "daily_limit": max(0, int(daily_limit)),
        "enabled": bool(enabled),
        "revision": revision + 1,
    }


def provider_snapshot(
    root: Path,
    day: str,
    *,
    gateway_status: dict[str, bool] | None = None,
) -> list[dict[str, Any]]:
    limits: dict[str, tuple[int, bool, int]] = {}
    usage: dict[str, dict[str, Any]] = {}
    conn = _open_ledger(root)
    if conn is not None:
        try:
            for prov, lim, en, rev in conn.execute(
                "SELECT provider, daily_limit, enabled, revision FROM provider_limits"
            ):
                limits[prov] = (int(lim), bool(en), int(rev))
            for prov, calls, ok, fail, items, total_ms, last_err, updated in conn.execute(
                """
                SELECT provider, calls, succeeded, failed, items, total_ms, last_error, updated_at
                FROM provider_usage WHERE day=?
                """,
                (day,),
            ):
                usage[prov] = {
                    "calls": int(calls),
                    "succeeded": int(ok),
                    "failed": int(fail),
                    "items": int(items),
                    "avg_ms": int(total_ms / calls) if calls else 0,
                    "last_error": last_err,
                    "updated_at": updated,
                }
        finally:
            conn.close()

    gw = gateway_status or {}
    out: list[dict[str, Any]] = []
    for spec in PROVIDER_CATALOG:
        direct = has_direct_credentials(spec.key)
        via_gw = spec.gateway_supported and bool(gw.get(spec.key, True))
        if direct:
            mode = "direct_key"
            configured = True
        elif via_gw:
            mode = "rd_gateway"
            configured = True
        else:
            mode = "unconfigured"
            configured = False
        lim, enabled, rev = limits.get(spec.key, (spec.default_daily_limit, True, 1))
        u = usage.get(
            spec.key,
            {
                "calls": 0,
                "succeeded": 0,
                "failed": 0,
                "items": 0,
                "avg_ms": 0,
                "last_error": "",
                "updated_at": "",
            },
        )
        out.append(
            {
                "key": spec.key,
                "name": spec.name,
                "kind": spec.kind,
                "platforms": list(spec.platforms),
                "capabilities": list(spec.capabilities),
                "pricing_note": spec.pricing_note,
                "env_keys": list(spec.env_keys),
                "mode": mode,
                "configured": configured,
                "enabled": enabled,
                "daily_limit": lim,
                "revision": rev,
                **u,
            }
        )
    return out


class TikHubAdapter:
    """Pay-as-you-go Douyin & Xiaohongshu API adapter (activates when TIKHUB_API_KEY is configured)."""

    BASE_URL = "https://api.tikhub.io/api/v1"

    def __init__(self, root: Path, day: str) -> None:
        self.root = root
        self.day = day
        self.api_key, _ = get_provider_secret("tikhub")

    @property
    def available(self) -> bool:
        return bool(self.api_key)

    def search_xiaohongshu_notes(self, keyword: str, *, limit: int = 8) -> list[dict[str, Any]]:
        if not self.available:
            return []
        check_quota(self.root, self.day, "tikhub")
        started = time.monotonic()
        try:
            with httpx.Client(timeout=20.0) as client:
                resp = client.get(
                    f"{self.BASE_URL}/xiaohongshu/app/search_notes",
                    params={"keyword": keyword, "page": 1, "sort": "general"},
                    headers={"Authorization": f"Bearer {self.api_key}"},
                )
                resp.raise_for_status()
                body = resp.json()
            items = ((body.get("data") or {}).get("items") or [])[:limit]
            rows: list[dict[str, Any]] = []
            for entry in items:
                note = entry.get("note") or entry
                note_id = str(note.get("id") or note.get("note_id") or "").strip()
                title = str(note.get("title") or note.get("display_title") or "").strip()
                desc = str(note.get("desc") or "").strip()
                if not note_id or not (title or desc):
                    continue
                rows.append(
                    {
                        "url": f"https://www.xiaohongshu.com/explore/{note_id}",
                        "title": title[:220],
                        "content": f"{title}\n{desc}".strip()[:4500],
                        "date": str(note.get("timestamp") or ""),
                        "source": "www.xiaohongshu.com",
                        "platform_name": "小红书(TikHub)",
                    }
                )
            record_usage(
                self.root,
                self.day,
                "tikhub",
                ok=True,
                items=len(rows),
                elapsed_ms=int((time.monotonic() - started) * 1000),
            )
            return rows
        except Exception as exc:
            record_usage(
                self.root,
                self.day,
                "tikhub",
                ok=False,
                elapsed_ms=int((time.monotonic() - started) * 1000),
                error=type(exc).__name__,
            )
            raise


class OneboundAdapter:
    """Shelf e-commerce (Taobao/JD/1688) search & item adapter (activates when ONEBOUND_API_KEY/SECRET are set)."""

    BASE_URL = "https://api-gw.onebound.cn"

    def __init__(self, root: Path, day: str) -> None:
        self.root = root
        self.day = day
        self.api_key, self.api_secret = get_provider_secret("onebound")

    @property
    def available(self) -> bool:
        return bool(self.api_key and self.api_secret)

    def search_items(
        self,
        platform: str,
        keyword: str,
        *,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        if not self.available or platform not in ("taobao", "jd", "1688"):
            return []
        check_quota(self.root, self.day, "onebound")
        started = time.monotonic()
        try:
            with httpx.Client(timeout=20.0) as client:
                resp = client.get(
                    f"{self.BASE_URL}/{platform}/item_search/",
                    params={
                        "key": self.api_key,
                        "secret": self.api_secret,
                        "q": keyword,
                        "page": 1,
                        "sort": "sale",
                    },
                )
                resp.raise_for_status()
                body = resp.json()
            raw_items = (((body.get("items") or {}).get("item")) or [])[:limit]
            rows: list[dict[str, Any]] = []
            for it in raw_items:
                title = str(it.get("title") or "").strip()
                url = str(it.get("detail_url") or "").strip()
                if url.startswith("//"):
                    url = "https:" + url
                price = str(it.get("price") or it.get("promotion_price") or "").strip()
                sales = str(it.get("sales") or "").strip()
                shop = str(it.get("seller_nick") or it.get("shop_name") or "").strip()
                if not title or not url.startswith(("http://", "https://")):
                    continue
                summary = f"商品：{title}；店铺：{shop or '未知'}；价格：¥{price or '-'}；销量：{sales or '-'}"
                rows.append(
                    {
                        "url": url,
                        "title": title[:220],
                        "content": summary[:4500],
                        "date": self.day,
                        "source": f"{platform}.onebound",
                        "platform_name": f"{platform.upper()}(万邦)",
                        "price": price,
                        "sales": sales,
                        "shop": shop,
                    }
                )
            record_usage(
                self.root,
                self.day,
                "onebound",
                ok=True,
                items=len(rows),
                elapsed_ms=int((time.monotonic() - started) * 1000),
            )
            return rows
        except Exception as exc:
            record_usage(
                self.root,
                self.day,
                "onebound",
                ok=False,
                elapsed_ms=int((time.monotonic() - started) * 1000),
                error=type(exc).__name__,
            )
            raise
