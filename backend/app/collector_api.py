"""Collector HTTP sync API & customer-service chat QC endpoints."""

from __future__ import annotations

import hmac
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth_api import require_shop_read, require_shop_write
from .chat_analyzer import ai_configured, analyze_conversation_ai, batch_clean_and_analyze
from .chat_cleaner import clean_conversation
from .chat_store import ChatSessionsUploadPayload
from .shop_ingest import ShopDailyReportPayload, SkuCatalogItem

collector_router = APIRouter(tags=["采集器同步"])


_PLACEHOLDER_PREFIXES = ("change-me", "replace-with", "your-token", "example-")


def require_collector_token(req: Request) -> str:
    expected = getattr(req.app.state, "collector_api_token", "") or ""
    if not expected:
        raise HTTPException(503, "服务端未配置 COLLECTOR_API_TOKEN，采集同步接口已关闭")
    if expected.lower().startswith(_PLACEHOLDER_PREFIXES):
        raise HTTPException(503, "服务端 COLLECTOR_API_TOKEN 仍为示例占位值，请先替换为随机强密钥")
    auth = req.headers.get("authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(401, "缺少采集器认证令牌")
    provided = auth[7:].strip()
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(401, "采集器认证令牌无效")
    return req.headers.get("x-collector-node", "").strip() or "default-node"


class HeartbeatRequest(BaseModel):
    model_config = ConfigDict(extra="allow", str_strip_whitespace=True)
    node_id: str = Field(min_length=1, max_length=80)
    hostname: str = Field(default="", max_length=120)
    version: str = Field(default="1.0.0", max_length=40)
    capabilities: dict[str, Any] = Field(default_factory=dict)
    configured_shops: int = Field(default=0, ge=0)
    running_task: str = Field(default="", max_length=200)
    shop_statuses: dict[str, Any] = Field(default_factory=dict)
    outbox_pending: int = Field(default=0, ge=0)


@collector_router.post("/api/collector/heartbeat", summary="上报本地采集器节点心跳")
def collector_heartbeat(
    body: HeartbeatRequest,
    req: Request,
    header_node: str = Depends(require_collector_token),
):
    node_id = body.node_id or header_node
    req.app.state.store.upsert_collector_node(node_id, body.model_dump())
    return {
        "ok": True,
        "node_id": node_id,
        "server_time": datetime.now(UTC).isoformat(timespec="seconds"),
    }


@collector_router.post("/api/collector/shop-reports", summary="上传单店每日标准化经营日报")
def upload_shop_report(
    body: ShopDailyReportPayload,
    req: Request,
    node_id: str = Depends(require_collector_token),
):
    return req.app.state.store.upsert_shop_report(body, node_id=node_id)


class SkuCatalogBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    items: list[SkuCatalogItem] = Field(min_length=1, max_length=2000)


@collector_router.get(
    "/api/shop-catalog",
    summary="查询商品 SKU 成本、费率与跨平台同款目录",
    dependencies=[Depends(require_shop_read)],
)
def get_shop_catalog(req: Request):
    return {"items": req.app.state.store.list_sku_catalog()}


@collector_router.put(
    "/api/shop-catalog",
    summary="批量维护商品 SKU 成本、库存与跨平台同款映射",
    dependencies=[Depends(require_shop_write)],
)
def put_shop_catalog(body: SkuCatalogBatchRequest, req: Request):
    return req.app.state.store.upsert_sku_catalog(body.items)


@collector_router.get(
    "/api/collector-status",
    summary="查询远程本地采集器在线状态与节点摘要",
    dependencies=[Depends(require_shop_read)],
)
def get_collector_status(req: Request):
    nodes = req.app.state.store.collector_nodes()
    cutoff = datetime.now(UTC) - timedelta(minutes=5)
    online_count = 0
    enriched = []
    for n in nodes:
        last_seen = n.get("last_seen_at") or ""
        try:
            dt = datetime.fromisoformat(last_seen)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
            is_online = dt >= cutoff
        except ValueError:
            is_online = False
        if is_online:
            online_count += 1
        enriched.append({**n, "online": is_online})
    return {
        "configured": bool(getattr(req.app.state, "collector_api_token", "")),
        "online_count": online_count,
        "nodes": enriched,
    }


@collector_router.post(
    "/api/collector/chat-sessions",
    summary="上传店铺标准化客服聊天会话（幂等分片，入库即自动规则质检）",
)
def upload_chat_sessions(
    body: ChatSessionsUploadPayload,
    req: Request,
    node_id: str = Depends(require_collector_token),
):
    chat_store = req.app.state.chat_store
    res = chat_store.upsert_sessions(body, node_id=node_id)
    if body.conversations:
        try:
            convs = chat_store.load_conversations_with_messages(
                day=body.business_day, shop_key=body.shop_key
            )
            if convs:
                analyses = batch_clean_and_analyze(convs)
                chat_store.upsert_analyses(analyses, preserve_ai=True)
        except Exception:
            pass
    return res


@collector_router.get(
    "/api/chats/status",
    tags=["客服聊天采集"],
    summary="查询各店铺客服聊天采集状态与统计",
    dependencies=[Depends(require_shop_read)],
)
def get_chats_status(
    req: Request,
    day: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
):
    return {"items": req.app.state.chat_store.list_status(day=day)}


@collector_router.get(
    "/api/chats/sessions",
    tags=["客服聊天采集"],
    summary="分页查询已入库的客服聊天会话列表",
    dependencies=[Depends(require_shop_read)],
)
def get_chats_sessions(
    req: Request,
    shop_key: str | None = Query(None, max_length=120),
    day: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    limit: int = Query(20, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return req.app.state.chat_store.list_sessions(
        shop_key=shop_key,
        day=day,
        limit=limit,
        offset=offset,
    )


@collector_router.get(
    "/api/chats/sessions/{conversation_pk}",
    tags=["客服聊天采集"],
    summary="查询单通客服聊天会话的完整消息列表",
    dependencies=[Depends(require_shop_read)],
)
def get_chat_session_detail(conversation_pk: str, req: Request):
    session = req.app.state.chat_store.get_session(conversation_pk)
    if not session:
        raise HTTPException(404, "未找到该客服会话")
    cleaned = clean_conversation(session)
    session["cleaned_messages"] = cleaned["cleaned_messages"]
    session["effective_count"] = cleaned["effective_count"]
    session["buyer_count"] = cleaned["buyer_count"]
    session["agent_count"] = cleaned["agent_count"]
    session["robot_count"] = cleaned["robot_count"]
    session["tail_unanswered"] = cleaned["tail_unanswered"]
    return session


@collector_router.get(
    "/api/chats/overview",
    tags=["客服质检与复盘"],
    summary="获取客服质检总览 KPI、问题分布与客服/店铺排行",
    dependencies=[Depends(require_shop_read)],
)
def get_chats_overview(
    req: Request,
    day: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    shop_key: str | None = Query(None, max_length=120),
):
    data = req.app.state.chat_store.overview(day=day, shop_key=shop_key)
    data["ai_configured"] = ai_configured()
    return data


@collector_router.get(
    "/api/chats/issues",
    tags=["客服质检与复盘"],
    summary="分页查询客服质检风险会话与复盘整改卡",
    dependencies=[Depends(require_shop_read)],
)
def get_chats_issues(
    req: Request,
    day: str | None = Query(None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    shop_key: str | None = Query(None, max_length=120),
    risk_level: Literal["P0", "P1", "P2", "ok", "high"] | None = None,
    review_status: Literal["pending", "confirmed", "false_positive", "resolved"] | None = None,
    tag: str | None = Query(None, max_length=80),
    q: str | None = Query(None, max_length=80),
    only_risk: bool = True,
    limit: int = Query(30, ge=1, le=200),
    offset: int = Query(0, ge=0),
):
    return req.app.state.chat_store.list_issues(
        day=day,
        shop_key=shop_key,
        risk_level=risk_level,
        review_status=review_status,
        tag=tag,
        q=q,
        only_risk=only_risk,
        limit=limit,
        offset=offset,
    )


class ChatAnalyzeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    shop_key: str | None = Field(default=None, max_length=120)
    preserve_ai: bool = True


@collector_router.post(
    "/api/chats/analyze",
    tags=["客服质检与复盘"],
    summary="对已入库客服会话执行清洗去噪与规则初筛分析",
    dependencies=[Depends(require_shop_write)],
)
def run_chats_analyze(body: ChatAnalyzeRequest, req: Request):
    chat_store = req.app.state.chat_store
    convs = chat_store.load_conversations_with_messages(day=body.day, shop_key=body.shop_key)
    analyses = batch_clean_and_analyze(convs)
    updated = chat_store.upsert_analyses(analyses, preserve_ai=body.preserve_ai)
    risk_count = sum(1 for a in analyses if a["risk_level"] in ("P0", "P1", "P2"))
    return {"ok": True, "scanned": len(convs), "updated": updated, "risk_count": risk_count}


@collector_router.post(
    "/api/chats/sessions/{conversation_pk}/ai-analyze",
    tags=["客服质检与复盘"],
    summary="调用大模型对单通会话执行 AI 精析并生成复盘整改卡",
    dependencies=[Depends(require_shop_write)],
)
def run_chat_ai_analyze(conversation_pk: str, req: Request):
    chat_store = req.app.state.chat_store
    conv = chat_store.get_session(conversation_pk)
    if not conv:
        raise HTTPException(404, "未找到该客服会话")
    try:
        analysis = analyze_conversation_ai(conv)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
    chat_store.upsert_analyses([analysis], preserve_ai=False)
    return {"ok": True, "analysis": analysis}


class ChatReviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["pending", "confirmed", "false_positive", "resolved"]
    note: str = Field(default="", max_length=400)


@collector_router.post(
    "/api/chats/sessions/{conversation_pk}/review",
    tags=["客服质检与复盘"],
    summary="提交主管复核结论（确认问题 / 误判 / 已整改）",
    dependencies=[Depends(require_shop_write)],
)
def submit_chat_review(conversation_pk: str, body: ChatReviewRequest, req: Request):
    updated = req.app.state.chat_store.review_analysis(
        conversation_pk,
        status=body.status,
        note=body.note,
    )
    if not updated:
        raise HTTPException(404, "该会话尚未执行分析")
    return {"ok": True, "analysis": updated}
