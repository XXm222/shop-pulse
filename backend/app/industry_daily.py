"""Manual worker for the last completed China calendar day, never backfill by replaying today."""

import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

import psycopg

from .industry_db import BATH, HOME, TZ, dy_report, one
from .taotian import run_tao


def backup():
    stamp = datetime.now(TZ).strftime("%Y%m%d-%H%M%S-%f")
    dest = HOME / "backup" / (stamp + ".dump")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".partial")
    subprocess.run(
        [
            "pg_dump",
            "-Fc",
            "-f",
            str(tmp),
            "-h",
            str(HOME / "run"),
            "-p",
            "55489",
            "industry_monitor",
        ],
        check=True,
        timeout=300,
    )
    subprocess.run(
        ["pg_restore", "-l", str(tmp)],
        check=True,
        stdout=subprocess.DEVNULL,
        timeout=120,
    )
    tmp.replace(dest)
    return dest


def due(c, day):
    return c.execute(
        """select k.* from keywords k join categories a on a.id=k.category
      where k.status='active' and k.platform='抖音' and a.name=%s
      and (k.tier='L1' or mod(k.id,3)=%s)
      and not exists(select 1 from runs r where r.keyword=k.id and r.day=%s and r.status in ('ok','imported'))
      order by k.tier,k.id""",
        (BATH, day.toordinal() % 3, day),
    ).fetchall()


def collect(folder, day, word):
    collector = Path(__file__).resolve().parents[2] / "scripts/industry/compass.cjs"
    # A previous complete capture may have survived an interrupted DB transaction.
    if not (folder / "完成.json").exists():
        if folder.exists():
            # Keep partial evidence, but do not let it contaminate a fresh attempt.
            folder.rename(
                folder.with_name(folder.name + "-partial-" + str(time.time_ns()))
            )
        env = {
            **os.environ,
            "BUSINESS_DAY": day.isoformat(),
            "INDUSTRY_WORD": word,
            "CAPTURE_FOLDER": str(folder),
        }
        result = subprocess.run(
            ["node", str(collector)],
            env=env,
            check=False,
            capture_output=True,
            timeout=180,
            text=True,
        )
        if result.returncode:
            msg = result.stderr
            if "not running" in msg or "fetch failed" in msg:
                raise RuntimeError("Bit 5 号或本地服务未运行，未取得昨日数据")
            if "登录" in msg or "验证" in msg or "非电商罗盘" in msg:
                raise RuntimeError("登录或权限需要人工检查，已停止本平台任务")
            raise RuntimeError("未取得完整日报，请检查页面、类目、关键词和日期范围")
    return folder


def execute(c, day, fetch=collect, archive=HOME, *, taotian=False, automatic=False):
    # Session advisory lock also covers the external browser operation.
    if not one(c, "select pg_try_advisory_lock(56421993) as ok")["ok"]:
        return False
    changed = False
    try:
        c.execute(
            "update runs set status='error',finished_at=now(),detail='上次执行中断，保留原始记录' where status='running'"
        )
        for platform, message in [
            ("拼多多", "仅有滚动榜和即时观察，缺少自然日授权来源"),
        ]:
            if not one(
                c, "select 1 from runs where day=%s and platform=%s", (day, platform)
            ):
                c.execute(
                    "insert into runs(day,platform,status,detail,finished_at) values(%s,%s,'gap',%s,now())",
                    (day, platform, message),
                )
                changed = True
        if taotian:
            changed = run_tao(c, day, archive, automatic=automatic) or changed
            changed = (
                run_tao(c, day, archive, automatic=automatic, platform="京东")
                or changed
            )
        blocked = automatic and one(
            c,
            "select 1 from runs where platform='抖音' and day=%s and status='error'",
            (day,),
        )
        jobs = [] if blocked else due(c, day)
        if not jobs and not one(
            c, "select 1 from runs where day=%s and platform='抖音'", (day,)
        ):
            c.execute(
                "insert into runs(day,platform,status,detail,finished_at) values(%s,'抖音','skipped','今日没有符合排程的启用词',now())",
                (day,),
            )
            changed = True
        for i, w in enumerate(jobs):
            if i:
                time.sleep(10)
            if not one(
                c,
                "select 1 from keywords where id=%s and status='active' and version=%s",
                (w["id"], w["version"]),
            ):
                continue
            job = one(
                c,
                """insert into runs(day,platform,keyword,term,status,detail)
              values(%s,'抖音',%s,%s,'running','读取昨日商品与搜索榜') returning id""",
                (day, w["id"], w["term"]),
            )["id"]
            changed = True
            folder = archive / "captures" / str(day) / str(w["id"])
            try:
                with c.transaction():
                    # Fixture collectors must also pass the same date and identity checks.
                    target = fetch(folder, day, w["term"])
                    n, m = dy_report(c, target, day, w["term"], w["id"], w["category"])
                    c.execute(
                        "update runs set status='ok',detail=%s,finished_at=now() where id=%s",
                        (f"{n} 个榜位 · {m} 个词 · 1 份详情", job),
                    )
            except (
                OSError,
                RuntimeError,
                ValueError,
                KeyError,
                IndexError,
                TypeError,
                psycopg.Error,
                subprocess.SubprocessError,
            ) as exc:
                msg = (
                    str(exc)
                    if type(exc) in (ValueError, RuntimeError)
                    else "本次未完成，检查数据来源或连接。错误类型 "
                    + type(exc).__name__
                )
                c.execute(
                    "update runs set status='error',detail=%s,finished_at=now() where id=%s",
                    (msg[:240], job),
                )
                print(day, w["id"], msg, flush=True)
                break
        return changed
    finally:
        c.execute("select pg_advisory_unlock(56421993)")


def main():
    os.umask(0o077)
    if "--backup" in sys.argv:
        print(backup())
        return
    from .pipeline import main as run_queue

    run_queue("--scheduled" in sys.argv)


if __name__ == "__main__":
    main()
