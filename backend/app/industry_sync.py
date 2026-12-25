"""Server-side bidirectional industry task claim, submission, and failure reporting."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

import psycopg

from .evidence import record_watch
from .industry_db import TZ, one
from .jd import save_pair
from .pipeline import dy, plan
from .plan import CHANNELS
from .taotian import record_pair, record_report


def claim_tasks(
    c,
    node_id: str,
    channels: list[str] | None = None,
    *,
    manual: bool = False,
) -> dict[str, Any]:
    now = datetime.now(TZ)
    today = now.date()
    business_day = today - timedelta(days=1)

    sched = one(c, "select * from collection_schedule")
    enabled = bool(sched and sched["enabled"])

    if not manual and (not enabled or now.hour < 10 or now.strftime("%H%M") >= "2355"):
        return {
            "enabled": enabled,
            "today": today.isoformat(),
            "business_day": business_day.isoformat(),
            "tasks": [],
        }

    # Recover stale leases from disconnected collector nodes (>15 min running)
    c.execute(
        """update daily_work set state='queued', message='采集节点超时未回报，等待重新认领'
           where day=%s and state='running' and started_at < now() - interval '15 minutes'""",
        (today,),
    )
    c.execute(
        """update runs set status='error', finished_at=now(), detail='采集节点超时未回报'
           where status='running' and platform<>'拼多多' and started_at < now() - interval '15 minutes'"""
    )

    plan(c, today)

    requested = [ch for ch in (channels or list(CHANNELS)) if ch in CHANNELS]
    claimed: list[dict[str, Any]] = []

    for channel in requested:
        args = (today, channel)
        if one(
            c,
            "select 1 from daily_work where day=%s and platform=%s and state='blocked'",
            args,
        ):
            if not manual:
                continue
            c.execute(
                "update daily_work set state='queued' where day=%s and platform=%s and state='blocked'",
                args,
            )

        if not manual and one(
            c,
            "select 1 from daily_work where day=%s and platform=%s and started_at > now() - interval '9 minutes'",
            args,
        ):
            continue

        if channel == "抖音":
            c.execute(
                """update daily_work set state='gap', message='超过每日详情预算，未查询', ended_at=now()
                   where day=%s and platform=%s and kind='watch' and state='queued'
                   and (select count(*) from daily_work where day=%s and platform=%s and kind='watch' and started_at is not null) >= 8""",
                args + args,
            )

        jobs = c.execute(
            """select distinct on (kind='watch') * from daily_work
               where day=%s and platform=%s and state='queued'
               order by (kind='watch'), case kind when 'report' then 0 else 1 end, id""",
            args,
        ).fetchall()

        for j in jobs:
            kind = j["kind"]
            target = j["target"]
            isword = kind == "keyword"
            when = business_day if kind == "report" or (isword and channel == "抖音") else today

            if kind == "watch":
                k = one(
                    c,
                    "select * from products where id=%s and following and resolved_id is null and goods_id is not null and platform=any(%s)",
                    (target, ["淘宝", "天猫"] if channel == "淘天" else [channel]),
                )
            elif isword:
                k = one(
                    c,
                    "select * from keywords where id=%s and status='active' and platform=%s",
                    (target, channel),
                )
            else:
                k = {"platform": channel}

            if not k:
                c.execute(
                    "update daily_work set state='skipped', ended_at=now(), message='已暂停或移除' where id=%s",
                    (j["id"],),
                )
                continue

            # Taotian watch shortcut: reuse same-day search snapshot without opening product page
            if kind == "watch" and channel == "淘天":
                hit = one(
                    c,
                    """select o.price, o.metric, o.scope, s.observed_at
                       from observations o join snapshots s on s.id=o.snapshot
                       where o.product=%s and s.day is null and s.observed_at::date=%s
                         and o.kind in ('淘宝搜索·综合','淘宝搜索·销量')
                       order by s.observed_at desc limit 1""",
                    (target, today),
                )
                if hit:
                    msg = (
                        "同日列表已核号 · "
                        + (hit["price"] or "价格未展示")
                        + " · "
                        + hit["scope"]
                        + " · 不访问详情"
                    )
                    c.execute(
                        "update daily_work set state='ok', started_at=now(), ended_at=now(), message=%s where id=%s",
                        (msg, j["id"]),
                    )
                    c.execute(
                        """insert into runs(day, platform, keyword, term, status, detail, finished_at)
                           values(%s, %s, null, %s, 'ok', %s, now())""",
                        (when, k["platform"], "跟踪 " + k["goods_id"], msg),
                    )
                    continue

            if kind == "watch" and channel == "抖音" and not k.get("shop_id"):
                c.execute(
                    "update daily_work set state='gap', started_at=now(), ended_at=now(), message='缺少抖音店铺号，无法回查' where id=%s",
                    (j["id"],),
                )
                continue

            claimed_row = one(
                c,
                """update daily_work set state='running', started_at=now(), message=%s
                   where id=%s and state='queued' returning id""",
                (f"已分配至采集节点 {node_id}", j["id"]),
            )
            if not claimed_row:
                continue

            rid = one(
                c,
                """insert into runs(day, platform, keyword, term, status, detail)
                   values(%s, %s, %s, %s, 'running', %s) returning id""",
                (
                    when,
                    k["platform"],
                    target if isword else None,
                    k.get("term") if kind != "watch" else "跟踪 " + k["goods_id"],
                    f"远程节点 {node_id} 采集中",
                ),
            )["id"]

            c.execute(
                "update collection_schedule set checked_at=now(), failure=null"
            )

            task_payload: dict[str, Any] = {
                "work_id": j["id"],
                "run_id": rid,
                "day": today.isoformat(),
                "business_day": business_day.isoformat(),
                "when": when.isoformat(),
                "channel": channel,
                "kind": kind,
                "target": target,
                "term": k.get("term") if isword else None,
                "product": (
                    {
                        "id": k["id"],
                        "platform": k["platform"],
                        "goods_id": k["goods_id"],
                        "shop": k["shop"],
                        "shop_id": k.get("shop_id"),
                        "title": k["title"],
                    }
                    if kind == "watch"
                    else None
                ),
            }
            claimed.append(task_payload)

    return {
        "enabled": enabled,
        "today": today.isoformat(),
        "business_day": business_day.isoformat(),
        "tasks": claimed,
    }


def submit_task(
    c,
    work_id: int,
    run_id: int | None,
    result: dict[str, Any],
) -> dict[str, Any]:
    j = one(c, "select * from daily_work where id=%s for update", (work_id,))
    if not j:
        raise LookupError("任务不存在")

    if j["state"] in ("ok", "gap", "skipped"):
        return {"ok": True, "duplicate": True, "state": j["state"], "message": j["message"]}

    today = j["day"]
    day = today - timedelta(days=1)
    channel = j["platform"]
    kind = j["kind"]
    target = j["target"]

    if kind == "watch":
        k = one(
            c,
            "select * from products where id=%s and resolved_id is null and goods_id is not null and platform=any(%s)",
            (target, ["淘宝", "天猫"] if channel == "淘天" else [channel]),
        )
    elif kind == "keyword":
        k = one(
            c,
            "select * from keywords where id=%s and platform=%s",
            (target, channel),
        )
    else:
        k = {"platform": channel}

    if not k:
        c.execute(
            "update daily_work set state='skipped', ended_at=now(), message='目标已移除' where id=%s",
            (work_id,),
        )
        return {"ok": True, "duplicate": False, "state": "skipped", "message": "目标已移除"}

    try:
        if kind == "watch":
            state, msg = record_watch(c, k, result, today)
        elif kind == "report":
            state, msg = "ok", record_report(c, result, day)
        elif channel == "抖音":
            state, msg = dy(c, result, k, day)
        else:
            saver = save_pair if channel == "京东" else record_pair
            state, msg = "ok", saver(c, result, today, k["term"])
    except (ValueError, KeyError, IndexError, TypeError, psycopg.Error) as exc:
        msg = (
            str(exc)[:140]
            if isinstance(exc, ValueError)
            else "提交数据校验失败 " + type(exc).__name__
        )
        c.execute(
            "update daily_work set state='error', ended_at=now(), message=%s where id=%s",
            (msg, work_id),
        )
        if run_id is not None:
            c.execute(
                "update runs set status='error', finished_at=now(), detail=%s where id=%s",
                (msg, run_id),
            )
        raise ValueError(msg) from exc

    c.execute(
        "update daily_work set state=%s, ended_at=now(), message=%s where id=%s",
        (state, msg, work_id),
    )
    if run_id is not None:
        c.execute(
            "update runs set status=%s, finished_at=now(), detail=%s where id=%s",
            ("error" if state == "blocked" else state, msg, run_id),
        )
    c.execute("update collection_schedule set finished_at=now()")
    return {"ok": True, "duplicate": False, "state": state, "message": msg}


def fail_task(
    c,
    work_id: int,
    run_id: int | None,
    state: str,
    message: str,
) -> dict[str, Any]:
    j = one(c, "select * from daily_work where id=%s for update", (work_id,))
    if not j:
        raise LookupError("任务不存在")
    if j["state"] in ("ok", "skipped"):
        return {"ok": True, "state": j["state"], "message": j["message"]}
    clean_state = "blocked" if state == "blocked" else "error"
    clean_msg = (message or "采集未完成")[:200]
    c.execute(
        "update daily_work set state=%s, ended_at=now(), message=%s where id=%s",
        (clean_state, clean_msg, work_id),
    )
    if run_id is not None:
        c.execute(
            "update runs set status='error', finished_at=now(), detail=%s where id=%s",
            (clean_msg, run_id),
        )
    c.execute("update collection_schedule set finished_at=now(), failure=%s", (clean_msg[:120],))
    return {"ok": True, "state": clean_state, "message": clean_msg}
