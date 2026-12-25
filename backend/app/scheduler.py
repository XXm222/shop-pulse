"""Application-owned collection clock. The same session lock also guards manual runs."""

import asyncio
import logging
import os
import threading
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

from . import pipeline
from .industry_db import HOME, TZ, db, load, one, yesterday

log = logging.getLogger("uvicorn.error")
INTERVAL = timedelta(minutes=10)


def next_check(now, checked, complete):
    opening = now.replace(hour=10, minute=0, second=0, microsecond=0)
    if complete or now.hour == 23 and now.minute >= 55:
        return opening + timedelta(days=1)
    if now < opening:
        return opening
    if checked and checked.date() == now.date():
        due = checked + INTERVAL
        if due >= opening.replace(hour=23, minute=55):
            return opening + timedelta(days=1)
        return max(now, due)
    return now


def finished(now):
    marker = HOME / "last-run.json"
    return marker.exists() and load(marker).get("day") == str(yesterday(now))


def _online_nodes(nodes):
    if not nodes:
        return []
    cutoff = datetime.now(UTC) - timedelta(minutes=5)
    out = []
    for n in nodes:
        last_seen = n.get("last_seen_at") or ""
        is_online = False
        try:
            dt = datetime.fromisoformat(last_seen)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=UTC)
            is_online = dt >= cutoff
        except ValueError:
            is_online = False
        out.append(
            {
                "node_id": n.get("node_id", ""),
                "hostname": n.get("hostname", ""),
                "last_seen_at": last_seen,
                "online": is_online,
                "configured_shops": n.get("configured_shops", 0),
                "running_task": n.get("running_task", ""),
                "outbox_pending": n.get("outbox_pending", 0),
            }
        )
    return out


def status(c, active, *, remote_configured=False, nodes=None):
    r = one(c, "select * from collection_schedule")
    now = datetime.now(TZ)
    node_list = _online_nodes(nodes)
    online = bool(active or any(n["online"] for n in node_list))
    mode = "local" if active else ("remote" if remote_configured else "disabled")
    effective_active = bool(active or remote_configured)
    enabled = bool(effective_active and r["enabled"])
    checking = enabled and r["checked_at"] is not None and r["finished_at"] is None
    last_hb = max((n["last_seen_at"] for n in node_list if n["last_seen_at"]), default=None)
    return {
        "active": effective_active,
        "enabled": enabled,
        "running": bool(checking),
        "next_at": next_check(now, r["checked_at"], finished(now)) if enabled else None,
        "last_at": r["checked_at"],
        "failure": r["failure"],
        "mode": mode,
        "online": online,
        "last_heartbeat_at": last_hb,
        "nodes": node_list,
    }


def poll(stop):
    now = datetime.now(TZ)
    if now.hour < 10 or finished(now):
        return
    with db() as c:
        c.autocommit = True
        if not pipeline.lock(c):
            return
        r = one(c, "select * from collection_schedule")
        if (
            not r["enabled"]
            or stop.is_set()
            or next_check(now, r["checked_at"], False) > now
        ):
            return
        if not one(
            c,
            """update collection_schedule set checked_at=%s,finished_at=null,failure=null
          where enabled returning singleton""",
            (now,),
        ):
            return

        def paused():
            return (
                stop.is_set()
                or not one(c, "select enabled from collection_schedule")["enabled"]
            )

        try:
            log.info("行业采集开始核对 %s 的任务", yesterday(now))
            pipeline.batch(c, now, automatic=True, paused=paused)
        except Exception as exc:
            c.execute(
                "update collection_schedule set finished_at=now(),failure=%s",
                (type(exc).__name__,),
            )
            raise
        else:
            c.execute("update collection_schedule set finished_at=now()")
            log.info("行业采集本轮核对结束")


async def run(stop):
    while not stop.is_set():
        try:
            await asyncio.to_thread(poll, stop)
        except Exception:
            log.exception("行业调度检查失败，后续自动重试")
        # Recheck wall clock after sleep/wake. SQL throttles actual collections.
        now = datetime.now(TZ)
        wait = min(15, 60 - now.second)
        await asyncio.to_thread(stop.wait, wait)


def lifespan_for(production):
    @asynccontextmanager
    async def lifespan(app):
        # Test databases, remote-collector servers, and dev instances never open local Bit windows.
        active = (
            production
            and not os.getenv("INDUSTRY_DSN")
            and not os.getenv("INDUSTRY_HOME")
            and not os.getenv("COLLECTOR_API_TOKEN")
            and os.getenv("SHOP_SCHEDULER", "1") != "0"
        )
        app.state.scheduler_active = active
        stop = threading.Event()
        task = asyncio.create_task(run(stop)) if active else None
        try:
            yield
        finally:
            app.state.scheduler_active = False
            stop.set()
            if task:
                await task

    return lifespan
