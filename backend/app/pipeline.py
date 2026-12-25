"""Bounded daily queue. All days on work items are local observation dates."""

import json
import os
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path

import psycopg

from .evidence import archive, card, record_watch
from .industry_db import (
    BATH,
    HOME,
    TZ,
    add_product,
    add_word,
    db,
    load,
    local,
    obs,
    one,
    snapshot,
    yesterday,
)
from .jd import save_pair
from .plan import CHANNELS
from .taotian import fetch_tao, record_pair, record_report


def plan(c, today):
    c.execute(
        """update daily_work set state='gap',message='已过观察日，未补造历史',ended_at=now()
       where day<%s and state in ('running','queued')""",
        (today,),
    )
    c.execute(
        """insert into daily_work(day,platform,kind,target)
       values(%s,'淘天','report',0) on conflict do nothing""",
        (today,),
    )
    c.execute(
        """insert into daily_work(day,platform,kind,target)
       select %s,k.platform,'keyword',k.id from keywords k join categories a on a.id=k.category
        left join word_plan w on w.keyword=k.id
        where k.platform=any(%s) and a.name=%s and k.status='active'
         and (k.tier='L1' or coalesce(w.rotation,mod(k.id,3))=%s)
         order by k.tier,w.priority,k.id on conflict do nothing""",
        (today, list(CHANNELS), BATH, today.toordinal() % 3),
    )
    c.execute(
        """insert into daily_work(day,platform,kind,target)
      select %s,case when p.platform in ('淘宝','天猫') then '淘天' else p.platform end,'watch',p.id
      from products p join categories a on a.id=p.category
      where a.name=%s and p.platform in ('淘宝','天猫','京东','抖音') and p.following
      and p.goods_id is not null and p.resolved_id is null
      order by p.id on conflict do nothing""",
        (today, BATH),
    )
    c.execute(
        """update daily_work j set state='ok',ended_at=now(),message='已入库，复用当期结果'
       where j.day=%s and j.state='queued' and j.kind<>'watch' and exists(
        select 1 from runs r where r.platform=j.platform and r.status in ('ok','imported')
         and r.day=case when j.platform='抖音' or j.kind='report' then j.day-1 else j.day end
         and ((j.kind='report' and r.keyword is null and r.term is null) or r.keyword=j.target))""",
        (today,),
    )


def dy(c, d, k, day):
    if (
        d["day"] != str(day)
        or d["word"] != k["term"]
        or d["kind"] != "keyword"
        or local(d["time"]).astimezone(TZ).date() != day + timedelta(days=1)
    ):
        raise ValueError("词或日期不匹配")
    key = f"罗盘榜/{day}/{k['id']}"
    sid = snapshot(c, key, "抖音", day, d["time"], d)
    if sid:
        for x in d["products"]:
            if not x["title"] or not x["shop"] or not x["sales"]:
                raise ValueError("榜单信息缺失")
            pid = add_product(
                c,
                k["category"],
                "抖音",
                x["title"],
                x["shop"],
                image=x["image"],
                candidate=[key, x["index"], x["shop"], x["title"]],
            )
            card(c, pid, x, "罗盘价格带", d["time"])
            raw = {
                a: b.replace("\n", "") if isinstance(b, str) else b
                for a, b in x.items()
            }
            obs(
                c,
                sid,
                "商品榜",
                "日成交件数",
                x["index"],
                raw,
                pid,
                k["id"],
                x["index"],
                x["price"],
                raw["sales"],
            )
        for x in d["words"]:
            kid = add_word(c, k["category"], "抖音", x["term"])
            obs(
                c,
                sid,
                "搜索榜",
                "日搜索人数",
                x["term"],
                {**x, "查询词": k["term"]},
                None,
                kid,
                x["index"],
                metric=x["people"],
            )
    return (
        "ok" if d["products"] or d["words"] else "gap"
    ), f"{len(d['products'])} 个商品榜位 · {len(d['words'])} 个词榜位"


def capture(folder, day, k, kind):
    out = folder / "result.json"
    if not out.exists():
        folder.mkdir(parents=True, exist_ok=True)
        config = {
            x: k.get(x) for x in ("platform", "goods_id", "shop", "shop_id", "title")
        }
        config["kind"] = kind
        proc = subprocess.run(
            [
                "node",
                str(
                    Path(__file__).resolve().parents[2] / "scripts/industry/observe.cjs"
                ),
            ],
            timeout=160,
            check=False,
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "BUSINESS_DAY": str(day),
                "CAPTURE_FOLDER": str(folder),
                "TARGET_CONFIG": json.dumps(config),
                "INDUSTRY_WORD": k.get("term") or "泡澡桶",
            },
        )
        if proc.returncode:
            if "MISMATCH" in proc.stderr:
                raise ValueError("商品信息未通过核对")
            if "SCOPE" in proc.stderr:
                raise ValueError("页面条件或日期未确认")
            raise RuntimeError("请核对 Bit、登录、权限或访问限制")
    return load(out)


def run_one(c, j, home=HOME, *, saved=None):
    today, channel, kind, target = [
        j[key] for key in ("day", "platform", "kind", "target")
    ]
    day = today - timedelta(days=1)
    isword = kind == "keyword"
    when = day if kind == "report" or (isword and channel == "抖音") else today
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
    if not k or channel not in CHANNELS:
        c.execute(
            "update daily_work set state='skipped',ended_at=now(),message='已暂停或移除' where id=%s",
            (j["id"],),
        )
        return "skipped"
    folder = home / "phase2" / str(day) / kind / str(target)

    def finish(state, msg):
        c.execute(
            "update daily_work set ended_at=now(),message=%s,state=%s where id=%s",
            (msg, state, j["id"]),
        )
        c.execute(
            "update runs set finished_at=now(),status=%s,detail=%s where id=%s",
            ("error" if state == "blocked" else state, msg, rid),
        )
        return state

    with c.transaction():
        if not one(
            c,
            "update daily_work set state='running',started_at=now() where id=%s and state='queued' returning id",
            (j["id"],),
        ):
            return "skipped"
        rid = one(
            c,
            """insert into runs(day,platform,keyword,term,status,detail) values(%s,%s,%s,%s,'running','正在核对') returning id""",
            (
                when,
                k["platform"],
                target if isword else None,
                k.get("term") if kind != "watch" else "跟踪 " + k["goods_id"],
            ),
        )["id"]
    try:
        if kind == "watch" and channel == "淘天" and saved is None:
            hit = one(
                c,
                """select o.price,o.metric,o.scope,s.observed_at from observations o join snapshots s on s.id=o.snapshot
             where o.product=%s and s.day is null and s.observed_at::date=%s and o.kind in ('淘宝搜索·综合','淘宝搜索·销量')
             order by s.observed_at desc limit 1""",
                (target, today),
            )
            if hit:
                return finish(
                    "ok",
                    "同日列表已核号 · "
                    + (hit["price"] or "价格未展示")
                    + " · "
                    + hit["scope"]
                    + " · 不访问详情",
                )
        if kind == "watch" and channel == "抖音" and not k["shop_id"]:
            return finish("gap", "缺少抖音店铺号，无法回查")
        d = (
            saved
            if saved is not None
            else (
                capture(folder, day, k, kind)
                if kind == "watch" or channel == "抖音"
                else fetch_tao(folder, when, k.get("term"), jd=channel == "京东")
            )
        )
        with c.transaction():
            if kind == "watch":
                return finish(*record_watch(c, k, d, today))
            if kind == "report":
                return finish("ok", record_report(c, d, day))
            if channel == "抖音":
                return finish(*dy(c, d, k, day))
            return finish(
                "ok",
                (save_pair if channel == "京东" else record_pair)(
                    c, d, today, k["term"]
                ),
            )
    except (RuntimeError, subprocess.SubprocessError) as e:
        return finish(
            "blocked",
            str(e)[:145] if isinstance(e, RuntimeError) else "访问超时，暂停本入口",
        )
    except (OSError, ValueError, KeyError, IndexError, TypeError, psycopg.Error) as e:
        return finish(
            "error",
            str(e)[:120]
            if type(e) is ValueError
            else "本项未完成，检查来源与结构 " + type(e).__name__,
        )


def tick(c, today, *, manual=False, run=run_one, paused=None):
    c.execute(
        "update daily_work set state='queued',message='上次中断，核对文件' where state='running'"
    )
    c.execute(
        "update runs set status='error',finished_at=now(),detail='上次执行中断' where status='running' and platform<>'拼多多'"
    )
    plan(c, today)
    for channel in CHANNELS:
        if paused and paused():
            return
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
        if one(
            c,
            "select 1 from daily_work where day=%s and platform=%s and started_at>now()-interval '9 minutes'",
            args,
        ):
            continue
        if channel == "抖音":
            c.execute(
                """update daily_work set state='gap',message='超过每日详情预算，未查询',ended_at=now()
              where day=%s and platform=%s and kind='watch' and state='queued'
              and (select count(*) from daily_work where day=%s and platform=%s and kind='watch' and started_at is not null)>=8""",
                args + args,
            )
        jobs = c.execute(
            """select distinct on (kind='watch') * from daily_work where day=%s and platform=%s
                  and state='queued' order by (kind='watch'),case kind when 'report' then 0 else 1 end,id""",
            args,
        ).fetchall()
        for i, j in enumerate(jobs):
            if paused and paused():
                return
            if i:
                time.sleep(12)
                if paused and paused():
                    return
            if (
                today != datetime.now(TZ).date()
                or datetime.now(TZ).strftime("%H%M") >= "2355"
            ):
                return
            if run(c, j) == "blocked":
                break


def lock(c):
    return one(c, "select pg_try_advisory_lock(56421993) ok")["ok"]


def main(automatic):
    with db() as c:
        c.autocommit = True
        if lock(c):
            batch(c, datetime.now(TZ), automatic=automatic)


def batch(c, now, *, automatic, paused=None):
    from .industry_daily import backup

    today = now.date()
    day = yesterday(now)
    marker = HOME / "last-run.json"
    prior = load(marker).get("day") if marker.exists() else None
    if automatic and (now.hour < 10 or prior == str(day)):
        return
    if prior:
        for ch in CHANNELS:
            offset = 1 if ch == "京东" else 0
            c.execute(
                """insert into runs(day,platform,status,detail,finished_at)
               select d::date+%s,%s,'gap','当日调度未执行，未补造历史',now()
               from generate_series(%s::date+1,%s::date-1,interval '1 day') t(d)
               where not exists(select 1 from daily_work where day=d::date+1 and platform=%s)
               and not exists(select 1 from runs where day=d::date+%s and platform=%s)""",
                (offset, ch, prior, day, ch, offset, ch),
            )
    tick(c, today, manual=not automatic, paused=paused)
    if paused and paused():
        return
    remaining = one(
        c,
        """select count(*) n from daily_work j where day=%s and state='queued'
          and not exists(select 1 from daily_work b where b.day=j.day and b.platform=j.platform and b.state='blocked')""",
        (today,),
    )["n"]
    media = archive(c, 80, paused=paused)
    if paused and paused():
        return
    print(today, "可继续任务", remaining, "图片", media, flush=True)
    if remaining or media["checked"] == 80:
        return
    print("保存备份", backup(), flush=True)
    tmp = marker.with_suffix(".tmp")
    tmp.write_text(
        json.dumps({"day": str(day), "finished": datetime.now(TZ).isoformat()})
    )
    tmp.replace(marker)
