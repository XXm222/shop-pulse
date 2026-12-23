"""Chat message cleaning, role normalization, and noise filtering.

Calibrated against real Tmall Qianniu and Pinduoduo chat samples collected
into collector/runtime/chats/.
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Any

SYSTEM_TEXT_MARKERS = (
    "当前用户来自",
    "用户正在查看",
    "系统关闭会话",
    "评价客服服务",
    "请确认收货地址",
    "为避免插嘴、抢答，机器人已暂停接待",
    "请处理消费者服务工单",
    "自动回复",
    "请升级新版客户端",
)

BOT_AGENT_MARKERS = ("服务助手", "机器人", "智能客服", "小蜜", "店小蜜", "AI客服", "自动接待")

PDD_SYSTEM_TYPES = {"31", "41", "8"}

IMAGE_HINT_RE = re.compile(r"https?://\S+\.(?:png|jpe?g|webp|gif)", re.IGNORECASE)
WHITESPACE_RE = re.compile(r"\s+")


def _try_json(raw: str) -> dict[str, Any] | None:
    s = raw.strip()
    if not s.startswith("{"):
        return None
    try:
        obj = json.loads(s)
        return obj if isinstance(obj, dict) else None
    except ValueError:
        return None


def _normalize_text(text: str) -> str:
    return WHITESPACE_RE.sub(" ", str(text or "")).strip()


def clean_message(msg: dict[str, Any], *, platform: str = "", buyer_key: str = "") -> dict[str, Any]:
    """Return a cleaned view of a single raw chat message without mutating the source."""
    raw_content = str(msg.get("content") or "")
    display_text = str(msg.get("display_text") or "").strip()
    raw_role = str(msg.get("raw_role") or "unknown").strip().lower()
    sender = str(msg.get("sender") or "").strip()
    raw_payload = msg.get("raw_payload") if isinstance(msg.get("raw_payload"), dict) else {}
    ctype = str(msg.get("content_type") or "text").strip().lower()

    payload_type = str(raw_payload.get("type") or raw_payload.get("contentType") or "")
    text = display_text

    # Unwrap JSON card/payload if display_text is missing
    if not text and raw_content.startswith("{"):
        parsed = _try_json(raw_content)
        if parsed:
            text = str(parsed.get("text") or parsed.get("title") or parsed.get("summary") or "").strip()
            if not text and isinstance(parsed.get("data"), str):
                nested = _try_json(parsed["data"])
                if nested:
                    text = str(nested.get("text") or nested.get("title") or nested.get("summary") or "").strip()
    if not text:
        text = raw_content.strip()

    text = _normalize_text(text)

    # Role inference & noise detection
    is_noise = False
    clean_role = raw_role

    if platform == "pdd" and payload_type in PDD_SYSTEM_TYPES:
        clean_role = "system"
        is_noise = True

    if ctype == "card" and not text:
        clean_role = "system"
        is_noise = True

    if any(marker in text for marker in SYSTEM_TEXT_MARKERS):
        clean_role = "system"
        is_noise = True

    if clean_role == "agent" and any(marker in sender for marker in BOT_AGENT_MARKERS):
        clean_role = "robot"

    # Qianniu sometimes leaves sender empty on buyer text with bizDataExt enter_shop_info
    if clean_role == "unknown" and raw_content.startswith("{"):
        parsed = _try_json(raw_content)
        if parsed:
            ext = parsed.get("extensions") if isinstance(parsed.get("extensions"), dict) else {}
            sender_nick = str(ext.get("sender_nick") or "")
            if sender_nick and (":" in sender_nick or "旗舰店" in sender_nick or "专营店" in sender_nick):
                clean_role = "agent"
            elif ext.get("bizDataExt") or (buyer_key and not sender):
                clean_role = "buyer"

    if clean_role == "system":
        is_noise = True

    if not text and not msg.get("image_urls"):
        is_noise = True

    if text.startswith("[系统]"):
        clean_role = "system"
        is_noise = True

    if ctype == "image" or (not text and msg.get("image_urls")):
        text = text or "[图片]"

    return {
        "msg_id": str(msg.get("msg_id") or ""),
        "send_time": str(msg.get("send_time") or ""),
        "send_ts_ms": msg.get("send_ts_ms"),
        "sender": sender,
        "role": clean_role,
        "content_type": ctype,
        "text": text,
        "image_urls": list(msg.get("image_urls") or []),
        "is_noise": is_noise,
        "is_quick_reply": False,
    }


def detect_quick_replies(cleaned_conversations: list[dict[str, Any]], *, min_len: int = 10, min_convs: int = 3) -> set[str]:
    """Identify repeated agent/robot canned responses appearing across multiple conversations."""
    seen_convs: dict[str, set[str]] = defaultdict(set)
    for conv in cleaned_conversations:
        cid = str(conv.get("id") or conv.get("conversation_id") or "")
        for msg in conv.get("cleaned_messages") or []:
            if msg["role"] not in ("agent", "robot") or msg["is_noise"]:
                continue
            txt = msg["text"]
            if len(txt) >= min_len:
                seen_convs[txt].add(cid)
    return {txt for txt, cids in seen_convs.items() if len(cids) >= min_convs}


def clean_conversation(conv: dict[str, Any], *, platform: str = "") -> dict[str, Any]:
    """Clean all messages in a conversation and compute basic turn metrics."""
    eff_platform = platform or str(conv.get("platform") or "")
    buyer_key = str(conv.get("buyer_key") or "")
    cleaned_msgs = [
        clean_message(m, platform=eff_platform, buyer_key=buyer_key)
        for m in (conv.get("messages") or [])
    ]
    effective_msgs = [m for m in cleaned_msgs if not m["is_noise"]]
    buyer_msgs = [m for m in effective_msgs if m["role"] == "buyer"]
    agent_msgs = [m for m in effective_msgs if m["role"] == "agent"]
    robot_msgs = [m for m in effective_msgs if m["role"] == "robot"]

    # Check if conversation ends with an unanswered buyer message
    tail_unanswered = False
    if effective_msgs:
        last_role = effective_msgs[-1]["role"]
        last_text = effective_msgs[-1]["text"]
        if last_role == "buyer" and len(last_text) >= 4 and not re.fullmatch(r"[好的谢谢嗯哦哈行吧]+[!！~。.？?]*", last_text):
            tail_unanswered = True

    return {
        **conv,
        "cleaned_messages": cleaned_msgs,
        "effective_count": len(effective_msgs),
        "buyer_count": len(buyer_msgs),
        "agent_count": len(agent_msgs),
        "robot_count": len(robot_msgs),
        "tail_unanswered": tail_unanswered,
    }
