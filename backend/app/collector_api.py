"""Collector HTTP sync API & customer-service chat QC endpoints."""

from __future__ import annotations

import hmac
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth_api import require_shop_read, require_shop_write
from .chat_analyzer import ai_configured, analyze_conversation_ai, batch_clean_and_analyze
from .chat_cleaner import clean_conversation
from .chat_store import ChatSessionsUploadPayload
from .industry_db import TZ, db as industry_db, one
from .industry_sync import claim_tasks, fail_task, submit_task
from .mobile_ingest import save_mobile_product_detail, save_mobile_search_pair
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
    industry_enabled: bool | None = None
    try:
        with industry_db() as c:
            row = one(c, "select enabled from collection_schedule")
            industry_enabled = bool(row["enabled"]) if row else True
    except psycopg.Error:
        industry_enabled = None
    return {
        "ok": True,
        "node_id": node_id,
        "server_time": datetime.now(UTC).isoformat(timespec="seconds"),
        "industry_enabled": industry_enabled,
    }


class IndustryClaimRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str = Field(min_length=1, max_length=80)
    channels: list[str] = Field(default_factory=list, max_length=10)
    manual: bool = False


class IndustrySubmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str = Field(min_length=1, max_length=80)
    work_id: int = Field(ge=1)
    run_id: int = Field(ge=1)
    result: dict[str, Any]


class IndustryFailRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str = Field(min_length=1, max_length=80)
    work_id: int = Field(ge=1)
    run_id: int = Field(ge=1)
    state: Literal["blocked", "failed", "gap"] = "failed"
    message: str = Field(default="", max_length=400)


@collector_router.post("/api/collector/industry/claim", summary="认领行业每日待采集任务")
def collector_industry_claim(
    body: IndustryClaimRequest,
    _node: str = Depends(require_collector_token),
):
    try:
        with industry_db() as c:
            c.autocommit = True
            if not one(c, "select pg_try_advisory_lock(56421994) as ok")["ok"]:
                return {"enabled": True, "tasks": []}
            try:
                return claim_tasks(c, body.node_id, body.channels, manual=body.manual)
            finally:
                c.execute("select pg_advisory_unlock(56421994)")
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 INDUSTRY_DSN / PostgreSQL 服务") from exc


@collector_router.post("/api/collector/industry/submit", summary="提交行业单条采集原始快照并入库")
def collector_industry_submit(
    body: IndustrySubmitRequest,
    _node: str = Depends(require_collector_token),
):
    try:
        with industry_db() as c:
            return submit_task(c, body.work_id, body.run_id, body.result)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 INDUSTRY_DSN / PostgreSQL 服务") from exc


@collector_router.post("/api/collector/industry/fail", summary="上报行业单条采集阻断或失败")
def collector_industry_fail(
    body: IndustryFailRequest,
    _node: str = Depends(require_collector_token),
):
    try:
        with industry_db() as c:
            return fail_task(c, body.work_id, body.run_id, body.state, body.message)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 INDUSTRY_DSN / PostgreSQL 服务") from exc


_MOBILE_PLATFORM_MAP = {
    "pdd": ("拼多多", ("拼多多",)),
    "douyin": ("抖音", ("抖音",)),
    "taobao": ("淘天", ("天猫", "淘宝")),
    "jd": ("京东", ("京东",)),
}


class MobileSubmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    node_id: str = Field(min_length=1, max_length=80)
    kind: Literal["search", "detail"]
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    term: str = Field(default="", max_length=80)
    result: dict[str, Any]


@collector_router.get("/api/collector/mobile/plan", summary="获取四平台手机真机采集关键词与关注竞品清单")
def collector_mobile_plan(
    platforms: str = Query(default="pdd,douyin,taobao,jd", max_length=80),
    keyword_limit: int = Query(default=5, ge=1, le=50),
    detail_limit: int = Query(default=2, ge=0, le=20),
    _node: str = Depends(require_collector_token),
):
    req_plats = [p.strip().lower() for p in platforms.split(",") if p.strip().lower() in _MOBILE_PLATFORM_MAP]
    if not req_plats:
        req_plats = list(_MOBILE_PLATFORM_MAP.keys())
    today = datetime.now(TZ).date()
    today_str = today.isoformat()
    search_kinds = (
        "淘宝搜索·综合",
        "淘宝搜索·销量",
        "京东搜索·综合",
        "京东搜索·销量",
        "拼多多搜索·综合",
        "拼多多搜索·销量",
        "抖音搜索·综合",
        "抖音搜索·销量",
    )
    plan: dict[str, Any] = {}
    try:
        with industry_db() as c:
            for p in req_plats:
                kw_plat, prod_plats = _MOBILE_PLATFORM_MAP[p]
                stats_row = one(
                    c,
                    """select count(*) as total_active,
                              count(*) filter (
                                where exists (
                                  select 1 from observations o join snapshots s on s.id=o.snapshot
                                  where o.keyword=k.id and o.kind=any(%s)
                                    and s.observed_at::date=%s
                                )
                              ) as done_today
                       from keywords k
                       where k.platform=%s and k.status='active'""",
                    (list(search_kinds), today, kw_plat),
                )
                kw_rows = c.execute(
                    """with ranked as (
                         select k.id,
                                k.term,
                                k.category,
                                cat.name as category_name,
                                k.tier,
                                (select max(s.observed_at)
                                 from observations o join snapshots s on s.id=o.snapshot
                                 where o.keyword=k.id and o.kind=any(%s)) as last_at
                         from keywords k
                         join categories cat on cat.id=k.category
                         where k.platform=%s and k.status='active'
                           and not exists (
                             select 1 from observations o join snapshots s on s.id=o.snapshot
                             where o.keyword=k.id and o.kind=any(%s)
                               and s.observed_at::date=%s
                           )
                       ),
                       per_cat as (
                         select *,
                                row_number() over (
                                  partition by category
                                  order by (tier='L1') desc, last_at asc nulls first, id
                                ) as cat_rn
                         from ranked
                       )
                       select term, category, category_name
                       from per_cat
                       order by cat_rn asc, last_at asc nulls first, category asc, id asc
                       limit %s""",
                    (list(search_kinds), kw_plat, list(search_kinds), today, keyword_limit),
                ).fetchall()
                prod_rows = (
                    c.execute(
                        """select p.id, p.platform, p.goods_id, p.shop, p.title,
                                  (select max(s.observed_at)
                                   from observations o join snapshots s on s.id=o.snapshot
                                   where o.product=p.id and o.kind='固定跟踪') as last_at
                           from products p
                           where p.platform=any(%s) and p.following and p.resolved_id is null
                             and p.goods_id is not null
                           order by last_at asc nulls first, p.id limit %s""",
                        (list(prod_plats), detail_limit),
                    ).fetchall()
                    if detail_limit > 0
                    else []
                )
                plan[p] = {
                    "total_active_keywords": int(stats_row["total_active"] or 0),
                    "done_today_keywords": int(stats_row["done_today"] or 0),
                    "keywords": [r["term"] for r in kw_rows],
                    "keyword_items": [
                        {"term": r["term"], "category": r["category"], "category_name": r["category_name"]}
                        for r in kw_rows
                    ],
                    "products": [
                        {k: v for k, v in dict(r).items() if k != "last_at"} for r in prod_rows
                    ],
                }
        return {"ok": True, "today": today_str, "plan": plan}
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 INDUSTRY_DSN / PostgreSQL 服务") from exc


@collector_router.post("/api/collector/mobile/submit", summary="上传手机真机采集的搜索排名或商品详情快照")
def collector_mobile_submit(
    body: MobileSubmitRequest,
    _node: str = Depends(require_collector_token),
):
    from datetime import date as date_cls

    target_day = date_cls.fromisoformat(body.day)
    try:
        with industry_db() as c:
            if body.kind == "search":
                term = body.term or str(body.result.get("word") or "").strip()
                msg = save_mobile_search_pair(c, body.result, target_day, term)
                return {"ok": True, "state": "ok", "message": msg}
            state, msg = save_mobile_product_detail(c, body.result, target_day)
            return {"ok": True, "state": state, "message": msg}
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 INDUSTRY_DSN / PostgreSQL 服务") from exc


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
