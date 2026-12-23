"""Normalize local messages.jsonl + manifest.json into chunked upload payloads."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

SUPPORTED_CHAT_PLATFORMS = ("pdd", "tmall", "taobao", "douyin")
VALID_ROLES = {"buyer", "agent", "robot", "system", "unknown"}
VALID_CONTENT_TYPES = {"text", "image", "card", "system", "other"}
VALID_STATUSES = {"completed", "partial", "empty_unverified", "awaiting_verification", "error"}


def _fallback_msg_id(conv_id: str, msg: dict[str, Any]) -> str:
    seed = f"{conv_id}|{msg.get('send_ts_ms') or msg.get('send_time') or ''}|{msg.get('sender') or ''}|{msg.get('content') or ''}"
    return "gen_" + hashlib.sha256(seed.encode("utf-8")).hexdigest()[:24]


def load_manifest(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_manifest(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def group_messages_by_conversation(
    messages_path: Path,
    *,
    only_cids: set[str] | None = None,
) -> dict[str, dict[str, Any]]:
    """Read messages.jsonl and group deduplicated messages by conversation_id."""
    grouped: dict[str, dict[str, Any]] = {}
    seen_msgs: dict[str, set[str]] = {}
    if not messages_path.exists():
        return grouped

    for line in messages_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw:
            continue
        try:
            item = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(item, dict):
            continue
        conv_id = str(item.get("conversation_id") or "").strip()
        if not conv_id:
            continue
        if only_cids is not None and conv_id not in only_cids:
            continue

        msg_id = str(item.get("msg_id") or "").strip() or _fallback_msg_id(conv_id, item)
        conv_seen = seen_msgs.setdefault(conv_id, set())
        if msg_id in conv_seen:
            continue
        conv_seen.add(msg_id)

        role = str(item.get("raw_role") or "unknown").strip().lower()
        if role not in VALID_ROLES:
            role = "unknown"
        ctype = str(item.get("content_type") or "text").strip().lower()
        if ctype not in VALID_CONTENT_TYPES:
            ctype = "other"

        send_time = str(item.get("send_time") or "").strip()
        send_ts_ms = item.get("send_ts_ms")
        try:
            send_ts_ms_val = int(send_ts_ms) if send_ts_ms is not None and str(send_ts_ms) != "" else None
        except (TypeError, ValueError):
            send_ts_ms_val = None

        images = item.get("image_urls")
        image_urls = [str(u).strip() for u in images if str(u).strip()] if isinstance(images, list) else []
        raw_payload = item.get("raw_payload") if isinstance(item.get("raw_payload"), dict) else {}

        msg_doc = {
            "msg_id": msg_id[:160],
            "send_time": send_time[:64],
            "send_ts_ms": send_ts_ms_val,
            "sender": str(item.get("sender") or "")[:160],
            "raw_role": role,
            "content_type": ctype,
            "content": str(item.get("content") or "")[:20000],
            "display_text": str(item.get("display_text") or "")[:20000],
            "image_urls": image_urls[:20],
            "raw_payload": raw_payload,
        }

        conv = grouped.get(conv_id)
        if not conv:
            conv = {
                "conversation_id": conv_id[:160],
                "buyer_key": str(item.get("buyer_key") or "")[:160],
                "buyer_nick": str(item.get("buyer_nick") or "")[:160],
                "agent_nicks": [],
                "started_at": send_time[:64],
                "ended_at": send_time[:64],
                "messages": [],
                "_agents": set(),
            }
            grouped[conv_id] = conv

        if not conv["buyer_key"] and item.get("buyer_key"):
            conv["buyer_key"] = str(item["buyer_key"])[:160]
        if not conv["buyer_nick"] and item.get("buyer_nick"):
            conv["buyer_nick"] = str(item["buyer_nick"])[:160]
        agent_nick = str(item.get("agent_nick") or "").strip()
        if agent_nick:
            conv["_agents"].add(agent_nick[:160])
        if send_time:
            if not conv["started_at"] or send_time < conv["started_at"]:
                conv["started_at"] = send_time[:64]
            if not conv["ended_at"] or send_time > conv["ended_at"]:
                conv["ended_at"] = send_time[:64]
        conv["messages"].append(msg_doc)

    for conv in grouped.values():
        conv["agent_nicks"] = sorted(conv.pop("_agents"))
        conv["messages"].sort(key=lambda m: (m["send_ts_ms"] or 0, m["send_time"], m["msg_id"]))
    return grouped


def build_upload_chunks(
    *,
    node_id: str,
    shop_key: str,
    platform: str,
    shop_name: str,
    business_day: str,
    run_ts: str,
    collection_status: str,
    source_conversation_count: int | None,
    incomplete_reason: str,
    conversations: list[dict[str, Any]],
    chunk_size: int = 50,
) -> list[dict[str, Any]]:
    status = collection_status if collection_status in VALID_STATUSES else "error"
    safe_chunk = max(1, min(int(chunk_size), 200))
    if not conversations:
        return [
            {
                "node_id": node_id,
                "shop_key": shop_key,
                "platform": platform,
                "shop_name": shop_name,
                "business_day": business_day,
                "run_ts": run_ts,
                "chunk_index": 1,
                "chunk_total": 1,
                "collection_status": status,
                "source_conversation_count": source_conversation_count,
                "incomplete_reason": (incomplete_reason or "")[:400],
                "conversations": [],
            }
        ]

    slices = [conversations[i : i + safe_chunk] for i in range(0, len(conversations), safe_chunk)]
    total = len(slices)
    return [
        {
            "node_id": node_id,
            "shop_key": shop_key,
            "platform": platform,
            "shop_name": shop_name,
            "business_day": business_day,
            "run_ts": run_ts,
            "chunk_index": idx,
            "chunk_total": total,
            "collection_status": status,
            "source_conversation_count": source_conversation_count,
            "incomplete_reason": (incomplete_reason or "")[:400],
            "conversations": part,
        }
        for idx, part in enumerate(slices, start=1)
    ]
