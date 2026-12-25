"""Direct API transport for industry web search (Volcengine/Doubao) and DeepSeek review."""

from __future__ import annotations

import json
import os
import time
from datetime import datetime
from pathlib import Path

import httpx

from .config import TIMEZONE
from .providers import (
    QuotaExceededError,
    check_quota,
    get_provider_secret,
    has_direct_credentials,
    record_usage,
)

DEEPSEEK_KEY = "deepseek"
VOLC_SEARCH_KEY = "volc"
DEEPSEEK_URL = "deepseek"
VOLC_SEARCH_URL = "volc"
DEFAULT_LEDGER_ROOT = Path(__file__).resolve().parents[2] / "runtime" / "industry-collection"


class ProviderError(RuntimeError):
    pass


def _today() -> str:
    return datetime.now(TIMEZONE).date().isoformat()


def _ledger_root() -> Path:
    return DEFAULT_LEDGER_ROOT


def _local_archive_path(day: str) -> Path:
    root = _ledger_root() / "archives"
    root.mkdir(parents=True, exist_ok=True)
    return root / f"{day}.json"


def call(op: str, **payload):
    """Local standalone archive operations (no external gateway required)."""
    if op in ("check", "probe"):
        return check_providers()
    if op == "ledger":
        day = str(payload.get("day") or _today())
        p = _local_archive_path(day)
        if not p.is_file():
            return {}
        data = json.loads(p.read_text(encoding="utf-8"))
        return dict(data.get("counts") or {})
    if op == "publish":
        day = str(payload.get("day") or _today())
        key = str(payload.get("key") or "default")
        records = list(payload.get("records") or [])
        p = _local_archive_path(day)
        data = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {"counts": {}, "records": []}
        seen = {str(r.get("text") or "") for r in data.get("records") or []}
        added = 0
        for rec in records:
            txt = str(rec.get("text") or "").strip()
            if not txt or txt in seen:
                continue
            seen.add(txt)
            data["records"].append({**rec, "subcategory": key})
            added += 1
        data["counts"][key] = int(data["counts"].get(key) or 0) + added
        p.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"id": 1, "received": len(records), "added": added, "accepted": data["counts"][key]}
    if op == "feedback":
        return []
    raise ProviderError(f"不支持的本地操作: {op}")


def check_providers() -> dict[str, bool]:
    return {
        "volc": has_direct_credentials("volc"),
        "deepseek": has_direct_credentials("deepseek"),
    }


def _direct_volc_search(payload: dict) -> dict:
    api_key, _ = get_provider_secret("volc")
    if not api_key:
        raise ProviderError("未配置 VOLC_SEARCH_API_KEY，请先在环境变量或采集器控制台配置火山联网搜索 API Key")
    endpoint = (
        os.getenv("VOLC_SEARCH_ENDPOINT")
        or "https://open.feedcoopapi.com/search_api/web_search"
    ).strip()
    with httpx.Client(timeout=25.0) as client:
        resp = client.post(
            endpoint,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
        resp.raise_for_status()
        return resp.json()


def _direct_deepseek_review(instructions: str, content: str, schema, *, max_tokens: int):
    api_key, _ = get_provider_secret("deepseek")
    if not api_key:
        raise ProviderError("未配置 DEEPSEEK_API_KEY，请先在环境变量或采集器控制台配置 DeepSeek API Key")
    base_url = (os.getenv("DEEPSEEK_BASE_URL") or "https://api.deepseek.com").rstrip("/")
    model = (os.getenv("DEEPSEEK_MODEL") or "deepseek-chat").strip()
    schema_hint = json.dumps(schema.model_json_schema(), ensure_ascii=False)
    with httpx.Client(timeout=60.0) as client:
        resp = client.post(
            f"{base_url}/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": model,
                "temperature": 0.0,
                "max_tokens": max_tokens,
                "response_format": {"type": "json_object"},
                "messages": [
                    {
                        "role": "system",
                        "content": instructions + "\n请严格输出符合以下 JSON Schema 的 JSON：\n" + schema_hint,
                    },
                    {"role": "user", "content": content},
                ],
            },
        )
        resp.raise_for_status()
        raw = resp.json()["choices"][0]["message"]["content"]
    return schema.model_validate_json(raw)


def search_json(url, provider, payload, service, *, ledger_root: Path | None = None):
    prov_key = "volc" if provider == VOLC_SEARCH_KEY else "deepseek"
    root = ledger_root or _ledger_root()
    day = _today()
    try:
        check_quota(root, day, prov_key)
    except QuotaExceededError as exc:
        raise ProviderError(str(exc)) from exc

    started = time.monotonic()
    try:
        data = _direct_volc_search(payload)
        items = (
            len((data.get("Result") or {}).get("WebResults") or data.get("results") or [])
            if isinstance(data, dict)
            else 0
        )
        record_usage(
            root,
            day,
            prov_key,
            ok=True,
            items=items,
            elapsed_ms=int((time.monotonic() - started) * 1000),
        )
        return data
    except Exception as exc:
        record_usage(
            root,
            day,
            prov_key,
            ok=False,
            elapsed_ms=int((time.monotonic() - started) * 1000),
            error=type(exc).__name__,
        )
        if isinstance(exc, ProviderError):
            raise
        raise ProviderError(f"{service}调用失败 · {type(exc).__name__}") from exc


def deepseek_json(instructions, content, schema, *, max_tokens, ledger_root: Path | None = None):
    root = ledger_root or _ledger_root()
    day = _today()
    try:
        check_quota(root, day, "deepseek")
    except QuotaExceededError as exc:
        raise ProviderError(str(exc)) from exc

    started = time.monotonic()
    try:
        parsed = _direct_deepseek_review(instructions, content, schema, max_tokens=max_tokens)
        items = len(getattr(parsed, "records", []) or [])
        record_usage(
            root,
            day,
            "deepseek",
            ok=True,
            items=items,
            elapsed_ms=int((time.monotonic() - started) * 1000),
        )
        return parsed
    except Exception as exc:
        record_usage(
            root,
            day,
            "deepseek",
            ok=False,
            elapsed_ms=int((time.monotonic() - started) * 1000),
            error=type(exc).__name__,
        )
        if isinstance(exc, ProviderError):
            raise
        raise ProviderError(f"DeepSeek 审核失败 · {type(exc).__name__}") from exc
