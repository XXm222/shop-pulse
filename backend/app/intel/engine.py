"""One local, durable job per business day. Never create R&D clock tasks."""

import fcntl
import json
import logging
import os
import sqlite3
import threading
from contextlib import contextmanager
from dataclasses import asdict
from datetime import datetime, timedelta
from uuid import uuid4

from .. import industry_intel
from . import cloud, local_store
from .collection_categories import TERMS, catalog, search_round, spread_sources
from .config import TIMEZONE
from .providers import ensure_provider_tables
from .web_sources import WebSearchSource

LOG = logging.getLogger("uvicorn.error")
ROOT = local_store.WORK.parent / "industry-collection"
WEB = "web_archive"
FEEDBACK = "feedback"


def now():
    return datetime.now(TIMEZONE)


def stamp(t):
    return t.strftime("%Y-%m-%d %H:%M:%S")


def next_time(plan, at, completed=False):
    dt = at.replace(
        hour=plan["start_minute"] // 60,
        minute=plan["start_minute"] % 60,
        second=0,
        microsecond=0,
    )
    if completed or str(dt.date()) < plan["from_day"]:
        dt += timedelta(days=1)
    if plan["weekday"] is not None:
        dt += timedelta(days=(plan["weekday"] - dt.weekday()) % 7)
    return dt


def dump(d):
    return json.dumps(d, ensure_ascii=False)


@contextmanager
def db(root):
    conn = sqlite3.connect(root / "jobs.sqlite3", timeout=10)
    try:
        with conn:
            conn.execute("begin immediate")
            yield conn
    finally:
        conn.close()


def install(root, snapshot, first_day):
    if snapshot["demo"] or snapshot["agent"]["extra_rules"]:
        raise ValueError("迁移前请核对工作区及审核模板")
    root.mkdir(exist_ok=True, mode=0o700, parents=True)
    plans = {
        r["key"]: {**r, "from_day": first_day}
        for r in snapshot["tasks"]
        if r["key"] in (WEB, FEEDBACK)
    }
    if set(plans) != {WEB, FEEDBACK} or len(snapshot["progress"]) != len(catalog()):
        raise ValueError("计划或类目不完整")
    config = {
        "plans": plans,
        "limits": snapshot["limits"],
        "agent": snapshot["agent"],
        "base": snapshot["agent"]["template"],
        "installed": stamp(now()),
    }
    with db(root) as c:
        c.execute("create table config(id integer primary key, data text not null)")
        c.execute(
            "create table jobs(id text primary key, day text, task text, data text, unique(day,task))"
        )
        c.execute("create table audit(at text, actor text, action text, detail text)")
        ensure_provider_tables(c)
        c.execute("insert into config values (1,?)", (dump(config),))
    os.chmod(root / "jobs.sqlite3", 0o600)


def settings(c):
    return json.loads(c.execute("select data from config where id=1").fetchone()[0])


def jobs(c, day):
    return {
        k: json.loads(v)
        for k, v in c.execute("select task,data from jobs where day=?", (day,))
    }


def save(c, job):
    c.execute("update jobs set data=? where id=?", (dump(job), job["id"]))


def enqueue(c, config, key, at, scheduled):
    plan = config["plans"][key]
    day = str(at.date())
    if key in jobs(c, day):
        return False
    lines = plan["product_lines"] or ([plan["line"]] if plan["line"] else [])
    limits = {
        r["line"]: r["collection"] if r["collection"] is not None else 10
        for r in config["limits"]
    }
    targets = {
        k: limits[line] for line, k, _ in catalog() if not lines or line in lines
    }
    job = {
        "id": str(uuid4()),
        "task": key,
        "day": day,
        "scheduled": scheduled,
        "status": "queued",
        "last_at": stamp(at),
        "attempts": 0,
        "targets": targets,
        "todo": list(targets),
        "rounds": {},
        "received": 0,
        "added": 0,
        "reviews": None,
        "lines": lines,
        "agent": None,
        "failures": 0,
        "empty": 0,
        "growth": 0,
        "error": "",
        "retry": "",
    }
    c.execute("insert into jobs values (?,?,?,?)", (job["id"], day, key, dump(job)))
    return True


def schedule(c, config, at):
    today = jobs(c, str(at.date()))
    for key in [WEB, FEEDBACK]:
        plan = config["plans"][key]
        if plan["enabled"] and key not in today and next_time(plan, at) <= at:
            enqueue(c, config, key, at, True)


def eligible(c, config, at):
    for (value,) in c.execute("select data from jobs order by day desc,task desc"):
        job = json.loads(value)
        if job["status"] not in ("queued", "running") or job["retry"] > stamp(at):
            continue
        if not job["agent"] and job["task"] == WEB and not config["agent"]["enabled"]:
            continue
        if job["task"] == FEEDBACK:
            web = jobs(c, job["day"]).get(WEB)
            if (
                web
                and web["status"] in ("queued", "running")
                and (web["agent"] or config["agent"]["enabled"])
            ):
                continue
        return job
    return None


def collect(job, config, root):
    day = job["day"]
    if job["task"] == FEEDBACK:
        records = cloud.call("feedback", day=day)
        rows = [r for r in records if not job["lines"] or r["line"] in job["lines"]]
        unique = {
            (r["line"], r["platform"], r["source_id"], r["mode"]): r for r in rows
        }
        local_store.write(
            root / ("feedback-" + day + ".json"), dump(list(unique.values())).encode()
        )
        job.update(reviews=len(unique), status="done")
        return
    if day != str(now().date()) and not (root / (job["id"] + ".json")).exists():
        job.update(status="paused", error="已跨日，保留原回执，不将今天的网页计入昨天")
        return
    pending = root / (job["id"] + ".json")
    if pending.exists():
        payload = json.loads(pending.read_text())
        if job["rounds"].get(payload["key"], 0) >= payload["round"]:
            pending.unlink()
    if pending.exists():
        key = payload["key"]
    else:
        counts = cloud.call("ledger", day=day)
        missing = [k for k, t in job["targets"].items() if counts.get(k, 0) < t]
        job["todo"] = [k for k in job["todo"] if k in missing]
        if not missing:
            job["status"] = "done"
            return
        if not job["todo"]:
            job["empty"] = 0 if job["growth"] else job["empty"] + 1
            job.update(todo=missing, growth=0)
            if job["empty"] > config["plans"][WEB]["retries"]:
                job.update(status="paused", error="连续多轮无新增，已暂停补采")
                return
            if job["empty"]:
                job["retry"] = stamp(
                    now() + timedelta(minutes=config["plans"][WEB]["retry_minutes"])
                )
                job["status"] = "queued"
                return
        key = job["todo"][0]
        attempt = job["rounds"].get(key, 0)
        queries = search_round(key, attempt)
        name = next(name for _, k, name in catalog() if k == key)
        scope = name + "（" + " / ".join(TERMS[key]) + "）"
        warnings = []
        records = WebSearchSource().collect(
            warnings=warnings,
            targeted_queries=queries,
            product_scope=scope,
            template=job["agent"]["template"],
            ledger_root=root,
        )
        payload = {
            "day": day,
            "key": key,
            "batch": job["id"],
            "round": attempt + 1,
            "scope": scope,
            "context": job["agent"],
            "records": list(spread_sources(records)),
            "target": job["targets"][key],
            "queries": [asdict(q) for q in queries],
            "warnings": warnings,
        }
        local_store.write(pending, dump(payload).encode())
    result = cloud.call("publish", **payload)
    job["rounds"][key] = payload["round"]
    job["todo"].remove(key)
    job["added"] += result["added"]
    job["received"] += result["received"]
    job["growth"] += result["added"]
    job["status"] = "queued"


def sync_snapshot():
    return None


def step(root):
    with db(root) as c:
        config = settings(c)
        at = now()
        schedule(c, config, at)
        job = eligible(c, config, at)
        if not job:
            return False
        if job["task"] == WEB and job["agent"] is None:
            job["agent"] = config["agent"]
        job.update(
            status="running",
            last_at=stamp(at),
            error="",
            retry="",
            attempts=job["attempts"] + 1,
        )
        save(c, job)
    try:
        collect(job, config, root)
        if job["status"] == "done" and job["task"] == WEB:
            sync_snapshot()
        job["failures"] = 0
    except Exception as exc:  # noqa: BLE001 - record a retry without exposing provider payloads
        plan = config["plans"][job["task"]]
        job["failures"] += 1
        status = "error" if job["failures"] > plan["retries"] else "queued"
        job.update(
            status=status,
            error="任务未完成，请检查共享资料库和模型连接 · " + type(exc).__name__,
            retry=stamp(now() + timedelta(minutes=plan["retry_minutes"])),
        )
        LOG.warning("情报采集 %s 本轮未完成 %s", job["task"], type(exc).__name__)
    with db(root) as c:
        job["last_at"] = stamp(now())
        if jobs(c, job["day"])[job["task"]].get("stopping") and job["status"] != "done":
            job["status"] = "paused"
        save(c, job)
    outbox = root / (job["id"] + ".json")
    if outbox.exists() and not job["failures"]:
        outbox.unlink()
    return True


def serve(stop, root):
    while not stop.is_set():
        try:
            with (root / "worker.lock").open("a") as fp:
                fcntl.flock(fp, fcntl.LOCK_EX | fcntl.LOCK_NB)
                while not stop.is_set():
                    stop.wait(1 if step(root) else 25)
        except BlockingIOError:
            stop.wait(25)
        except Exception as exc:  # noqa: BLE001 - keep the background clock alive
            LOG.error("本机情报调度未完成 %s", type(exc).__name__)
            stop.wait(25)


@contextmanager
def worker(app, local):
    root = ROOT
    enabled = bool(
        local and (root / "enabled").is_file() and (root / "jobs.sqlite3").is_file()
    )
    app.state.intel_active = enabled
    stop = threading.Event()
    if enabled:
        thread = threading.Thread(
            target=serve, args=(stop, root), daemon=True, name="industry-intelligence"
        )
        thread.start()
    try:
        yield
    finally:
        stop.set()
        if enabled:
            thread.join(timeout=3)
