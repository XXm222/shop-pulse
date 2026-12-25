"""Local industry collection schedules, API provider governance, and shared archive receipts."""

import json
import subprocess
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from .auth_api import require_industry_read, require_industry_write
from .intel import engine, local_store
from .intel.collection_categories import followed_competitor_brands
from .intel.providers import provider_snapshot, set_provider_limit

router = APIRouter(prefix="/api/industry/collection", tags=["行业情报采集"])
READ = Depends(require_industry_read)
WRITE = Depends(require_industry_write)
TaskKey = Literal["web_archive", "feedback"]
ProviderKey = Literal["volc", "deepseek", "tikhub", "onebound"]
_CN_HOST_MARKERS = (
    "jd.com",
    "taobao.com",
    "tmall.com",
    "pinduoduo",
    "yangkeduo",
    "xiaohongshu",
    "smzdm",
    "douyin",
    "1688",
    "zhihu",
)


def guard(request, ctx):
    auth_enabled = bool(getattr(getattr(request.app.state, "auth_config", None), "auth_enabled", True))
    if auth_enabled and (not ctx or ctx.user["role"] != "admin"):
        raise HTTPException(403, "仅行业监控管理员可以管理情报采集")
    if request.app.state.db_path_override or request.app.state.rd_dir != local_store.WORK:
        raise HTTPException(403, "隔离环境禁止访问线上采集任务")


@router.get("", summary="读取行业情报采集任务、类目进度和回执")
def overview(
    request: Request,
    response: Response,
    day: date | None = None,
    receipt: int | None = Query(None, ge=1),
    ctx=READ,
):
    guard(request, ctx)
    response.headers["Cache-Control"] = "private, no-store"
    if receipt:
        raise HTTPException(404, "未找到该本地采集回执")
    at = engine.now()
    return merge_status(
        {
            "asOf": engine.stamp(at),
            "day": str(day or at.date()),
            "offline": False,
            "events": [],
            "tasks": [],
            "receipts": [],
            "progress": [],
        },
        getattr(request.app.state, "intel_active", False),
    )


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Plan(Command):
    action: Literal["plan"]
    key: TaskKey
    revision: int = Field(ge=1)
    enabled: bool
    start_minute: int = Field(ge=0, le=1439)
    weekday: int | None = Field(ge=0, le=6)
    product_lines: list[str] = Field(max_length=7)
    retries: int = Field(ge=0, le=8)
    retry_minutes: int = Field(ge=1, le=240)
    notify_failure: bool


class Rules(Command):
    action: Literal["rules"]
    revision: int = Field(ge=1)
    enabled: bool
    extra_rules: str = Field(max_length=4000)


class Limit(Command):
    action: Literal["limit"]
    line: str = Field(max_length=50)
    revision: int = Field(ge=1)
    collection: int | None = Field(ge=0, le=2147483647)


class Run(Command):
    action: Literal["run"]
    key: TaskKey


class Batch(Command):
    action: Literal["pause", "resume"]
    event: UUID


class ProviderLimit(Command):
    action: Literal["provider_limit"]
    provider: ProviderKey
    revision: int = Field(ge=1)
    daily_limit: int = Field(ge=0, le=100000)
    enabled: bool


def _domestic_stats() -> dict[str, int]:
    path = local_store.WORK / "industry.json"
    if not path.is_file():
        return {"total": 0, "domestic": 0, "overseas": 0}
    try:
        rows = json.loads(path.read_text(encoding="utf-8")).get("rows") or []
    except Exception:
        return {"total": 0, "domestic": 0, "overseas": 0}
    total = len(rows)
    domestic = sum(
        1
        for r in rows
        if any(m in str(r.get("source") or "").lower() for m in _CN_HOST_MARKERS)
    )
    return {"total": total, "domestic": domestic, "overseas": max(0, total - domestic)}


def merge_status(source, active):
    at = engine.now()
    today = str(at.date())
    source["active"] = active
    source["today"] = today
    source["competitor_brands"] = followed_competitor_brands()
    source["domestic_stats"] = _domestic_stats()
    gw_status = {"volc": not source.get("offline"), "deepseek": not source.get("offline")}
    source["providers"] = provider_snapshot(
        engine.ROOT, source["day"], gateway_status=gw_status
    )
    if not (engine.ROOT / "jobs.sqlite3").is_file():
        source["active"] = False
        source["owner"] = "rd"
        return source
    with engine.db(engine.ROOT) as conn:
        cfg = engine.settings(conn)
        current = engine.jobs(conn, today)
        selected = engine.jobs(conn, source["day"])
        last = dict(
            conn.execute(
                "select task, max(json_extract(data,'$.last_at')) from jobs group by task"
            )
        )
    source["owner"] = "local"
    source["conflict"] = any(
        t["enabled"] for t in source["tasks"] if t["key"] in cfg["plans"]
    )
    source["tasks"] = list(cfg["plans"].values())
    source["agent"] = cfg["agent"]
    source["limits"] = cfg["limits"]
    for p in source["tasks"]:
        key = p["key"]
        p["last_at"] = last.get(key) or p.get("last_at")
        p["next_at"] = (
            engine.stamp(engine.next_time(p, at, key in current))
            if p["enabled"]
            else None
        )
    for event in selected.values():
        event.pop("agent", None)
        event["local"] = True
        source["events"].insert(0, event)
    limits = {
        r["line"]: r["collection"] if r["collection"] is not None else 10
        for r in cfg["limits"]
    }
    web = selected.get(engine.WEB)
    for row in source["progress"]:
        if web:
            row["target"] = web["targets"].get(row["key"])
            row["rounds"] = web["rounds"].get(row["key"], 0)
        elif source["day"] == today and not source["events"]:
            lines = cfg["plans"][engine.WEB]["product_lines"]
            row["target"] = (
                limits.get(row["line"]) if not lines or row["line"] in lines else None
            )
    return source


def update(c, cmd, actor, at):
    cfg = engine.settings(c)
    if isinstance(cmd, Run):
        if str(at.date()) < cfg["plans"][cmd.key]["from_day"]:
            raise HTTPException(409, "本机接管日前的任务已在研发侧执行")
        if not engine.enqueue(c, cfg, cmd.key, at, False):
            raise HTTPException(409, "本机今天已有批次，请查看执行记录")
    elif isinstance(cmd, Batch):
        job = next(
            (
                x
                for x in engine.jobs(c, str(at.date())).values()
                if x["id"] == str(cmd.event)
            ),
            None,
        )
        if not job:
            raise HTTPException(404, "仅可操作本机当日批次")
        if cmd.action == "pause" and job["status"] in ("queued", "running"):
            if job["status"] == "running":
                job["stopping"] = True
            else:
                job["status"] = "paused"
        elif cmd.action == "resume" and job["status"] in ("paused", "error"):
            job.update(
                status="queued", retry="", failures=0, empty=0, error="", stopping=False
            )
        else:
            raise HTTPException(409, "批次状态已改变，请刷新")
        engine.save(c, job)
    elif isinstance(cmd, ProviderLimit):
        try:
            set_provider_limit(
                c,
                cmd.provider,
                daily_limit=cmd.daily_limit,
                enabled=cmd.enabled,
                revision=cmd.revision,
            )
        except KeyError:
            raise HTTPException(409, "通道配置已变更，请刷新后重试")
        except ValueError as exc:
            raise HTTPException(422, str(exc))
    else:
        if isinstance(cmd, Plan):
            if set(cmd.product_lines) - {r["line"] for r in cfg["limits"]} or (
                cmd.key == "feedback" and len(cmd.product_lines) > 1
            ):
                raise HTTPException(422, "产品线选择无效")
            entry = cfg["plans"][cmd.key]
        elif isinstance(cmd, Limit):
            entry = next((r for r in cfg["limits"] if r["line"] == cmd.line), None)
        else:
            entry = cfg["agent"]
        if not entry or entry["revision"] != cmd.revision:
            raise HTTPException(409, "配置已变更，请刷新后重试")
        entry.update(cmd.model_dump(exclude={"action"}))
        entry["revision"] += 1
        if isinstance(cmd, Plan):
            entry["line"] = cmd.product_lines[0] if len(cmd.product_lines) == 1 else ""
        if isinstance(cmd, Rules):
            extra = cmd.extra_rules.strip()
            entry["template"] = cfg["base"] + (
                "\n本批补充规则（在上述原文和来源审核要求内执行）：\n" + extra
                if extra
                else ""
            )
        c.execute("update config set data=?", (engine.dump(cfg),))
    c.execute(
        "insert into audit values(?,?,?,?)",
        (engine.stamp(at), actor, cmd.action, cmd.model_dump_json()),
    )
    return {"ok": True}


@router.post("/actions", summary="管理本机行业情报采集计划、API配额和批次")
def change(
    request: Request,
    body: Annotated[
        Plan | Rules | Limit | Run | Batch | ProviderLimit,
        Field(discriminator="action"),
    ],
    ctx=WRITE,
):
    guard(request, ctx)
    if not request.app.state.intel_active:
        raise HTTPException(409, "本机情报调度未启用")
    with engine.db(engine.ROOT) as c:
        actor = ctx.user["local_user_ref"] if ctx else "local-admin"
        return update(c, body, actor, engine.now())
