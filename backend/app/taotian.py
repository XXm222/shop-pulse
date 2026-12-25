"""Separate natural-day official reports from timestamped consumer search observations."""

import os
import subprocess
import time
from datetime import timedelta
from pathlib import Path

import psycopg

from .evidence import card
from .industry_db import (
    BATH,
    TZ,
    add_product,
    add_word,
    load,
    local,
    obs,
    one,
    rootcat,
    snapshot,
)
from .jd import save_pair
from .taobao_list import classify, ingest


def record_report(c, doc, day):
    if (
        doc["category"] != "沐浴桶/沐浴盆"
        or doc["day"] != str(day)
        or [b["platform"] for b in doc["batches"]] != ["淘宝", "天猫"]
        or len(doc["words"]) != 100
        or len({r[1] for r in doc["words"]}) != 100
    ):
        raise ValueError("生意参谋日期、范围或词榜不完整")
    cat = rootcat(c)
    for batch in doc["batches"]:
        p = batch["platform"]
        if batch["day"] != str(day) or len(batch["items"]) != 10:
            raise ValueError("平台日榜缺失")
        sid = snapshot(c, f"生意参谋/{p}/{day}", p, day, batch["time"], batch)
        if not sid:
            continue
        for i, x in enumerate(batch["items"], 1):
            if (
                not x["title"]
                or not x["shop"]
                or (i > 3 and not x["rank"].startswith(str(i)))
            ):
                raise ValueError("无效榜位")
            # Business Intelligence links are redirects. Never infer an ID from the title.
            pid = add_product(
                c,
                cat,
                p,
                x["title"],
                x["shop"],
                image=x.get("image", ""),
                candidate=[str(day), i, x["shop"], x["title"]],
            )
            card(c, pid, x, "生意参谋", batch["time"])
            obs(
                c,
                sid,
                "商品榜",
                "日支付买家数",
                i,
                {
                    "商品": x["title"],
                    "店铺": x["shop"],
                    "排名变化": x["rank"],
                    "访客数": x["visitors"],
                    "榜单关键词": x["keywords"],
                    "来源": "https://sycm.taobao.com/mc/free/market_rank",
                },
                pid,
                rank=i,
                metric=x["buyers"] or None,
            )
    s = snapshot(c, f"生意参谋/词榜/{day}", "淘天", day, doc["time"], doc["words"])
    if s:
        for i, (rank, word, hot, click, convert) in enumerate(doc["words"], 1):
            if i != rank or not word:
                raise ValueError("词榜次序错误")
            kid = add_word(c, cat, "淘天", word, "L1" if i <= 20 else "L2")
            obs(
                c,
                s,
                "搜索榜",
                "日搜索人气",
                word,
                {
                    "搜索词": word,
                    "点击率": click,
                    "支付转化率": convert,
                    "来源": "https://sycm.taobao.com/mc/free/search_rank",
                },
                kid=kid,
                rank=rank,
                metric=hot or None,
            )
    return "生意参谋 · 淘宝、天猫各 10 个榜位，100 个类目词"


def record_pair(c, doc, today, term):
    if not term or doc["word"] != term or doc["day"] != str(today):
        raise ValueError("关键词或观察日期不符")
    counts = []
    ids = set()
    for k, kind in [("normal", "综合"), ("sales", "销量")]:
        x = doc[k]
        if (
            x["word"] != term
            or x["sort"] != kind
            or local(x["time"]).astimezone(TZ).date() != today
        ):
            raise ValueError("位置快照不匹配")
        hits = [a for a in x["rows"] if classify(a) == "外部样本"]
        if not hits:
            raise ValueError("无有效商品直链")
        counts.append(len(hits))
        ids.update((a["platform"], a["goods_id"]) for a in hits)
        ingest(c, x)
    return f"观察快照 · 综合 {counts[0]} 条，销量 {counts[1]} 条，去重 {len(ids)} 款"


def fetch_tao(folder, day, word, jd=False):
    out = folder / "result.json"
    if not out.exists():
        folder.mkdir(parents=True, exist_ok=True)
        result = subprocess.run(
            [
                "node",
                str(
                    Path(__file__).resolve().parents[2]
                    / (
                        "scripts/industry/jd.cjs"
                        if jd
                        else "scripts/industry/taotian.cjs"
                    )
                ),
            ],
            env={
                **os.environ,
                "BUSINESS_DAY": str(day),
                "INDUSTRY_WORD": word or "",
                "CAPTURE_FOLDER": str(folder),
            },
            check=False,
            timeout=180,
            text=True,
            capture_output=True,
        )
        if result.returncode:
            if any(
                x in result.stderr
                for x in (
                    "列表不完整",
                    "销量排序没有确认更新",
                    "未确认两次排序",
                    "快照异常",
                )
            ):
                raise ValueError("列表无有效样本或排序未确认")
            if jd:
                raise RuntimeError(
                    "京东快照未完成，请检查 6 号窗口、登录及页面。已停止本次访问。"
                )
            why = (
                "Bit 4 号未运行"
                if "Bit 4" in result.stderr or "fetch failed" in result.stderr
                else "请检查 4 号登录、权限、类目和页面结构"
            )
            raise RuntimeError(why + "，已停止本次访问")
    return load(out)


def tasks(c, day, platform="淘天"):
    # The category reports run once. Search cards are read only for enabled terms.
    result = []
    if platform == "淘天" and not one(
        c,
        "select 1 from runs where day=%s and platform='淘天' and keyword is null and status in ('imported','ok')",
        (day,),
    ):
        result.append((day, None, None))
    capture_day = day + timedelta(days=1)
    for w in c.execute(
        """select k.id,k.term from keywords k join categories a on a.id=k.category
      where a.name=%s and k.platform=%s and k.status='active'
      and (k.tier='L1' or mod(k.id,3)=%s)
      and not exists(select 1 from runs where keyword=k.id and day=%s and status in ('imported','ok'))
      order by k.tier,k.id""",
        (BATH, platform, day.toordinal() % 3, capture_day),
    ):
        result.append((capture_day, w["id"], w["term"]))
    return result


def run_tao(c, day, archive, fetch=None, automatic=False, platform="淘天"):
    jd = platform == "京东"
    if fetch is None:

        def fetch(folder, when, term):
            return fetch_tao(folder, when, term, jd)

    attempted = False
    for when, kid, word in tasks(c, day, platform):
        if automatic and one(
            c,
            "select 1 from runs where platform=%s and day=%s and status='error' and keyword is not distinct from %s",
            (platform, when, kid),
        ):
            break
        if kid and not one(
            c,
            "select 1 from keywords where id=%s and status='active' and term=%s",
            (kid, word),
        ):
            continue
        if attempted:
            time.sleep(9)
        attempted = True
        job = one(
            c,
            """insert into runs(day,platform,keyword,term,status,detail) values(%s,%s,%s,%s,'running',%s) returning id""",
            (
                when,
                platform,
                kid,
                word,
                "读取消费者位置快照" if word else "读取生意参谋昨日榜单",
            ),
        )["id"]
        try:
            doc = fetch(
                archive / ("jd" if jd else "taotian") / str(when) / str(kid or "daily"),
                when,
                word,
            )
            with c.transaction():
                msg = (
                    save_pair(c, doc, when, word)
                    if jd
                    else (
                        record_pair(c, doc, when, word)
                        if word
                        else record_report(c, doc, when)
                    )
                )
                c.execute(
                    "update runs set status='ok',finished_at=now(),detail=%s where id=%s",
                    (msg, job),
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
            reason = (
                str(exc)
                if type(exc) in (ValueError, RuntimeError)
                else "来源异常或字段缺失，待核实"
            )
            c.execute(
                "update runs set status='error',detail=%s,finished_at=now() where id=%s",
                (("位置快照 · " if word else "类目日报 · ") + reason[:180], job),
            )
            break
    return attempted


def bootstrap(c):
    """Replay the verified baseline once. An operator's later keyword changes always win."""
    from .industry_db import SEED

    path = SEED / "taotian"
    c.execute("select pg_advisory_xact_lock(75423671)")
    if one(c, "select 1 from snapshots where source_key='首轮淘天榜位核对/2026-12-16'"):
        return
    day = local("2026-12-16T00:00:00+08:00").date()
    word = "泡澡桶"
    kid = add_word(c, rootcat(c), "淘天", word)
    pair = {
        "day": str(day),
        "word": word,
        "normal": load(path / "综合.json"),
        "sales": load(path / "销量.json"),
    }
    result = record_pair(c, pair, day, word)
    if not one(
        c,
        "select 1 from runs where keyword=%s and day=%s and status in ('ok','imported')",
        (kid, day),
    ):
        c.execute(
            "insert into runs(day,platform,status,keyword,term,detail,finished_at) values(%s,'淘天','imported',%s,%s,%s,now())",
            (day, kid, word, result),
        )
    checked = load(path / "checked.json")
    report_day = day - timedelta(days=1)
    if checked["day"] != str(report_day):
        raise ValueError("更正日期错误")
    sid = snapshot(
        c, "首轮淘天榜位核对/2026-12-16", "淘天", report_day, checked["time"], checked
    )
    count = 0
    for rank, text, metric, click, conv in checked["words"]:
        old = one(
            c,
            """select o.id,o.ranking,o.keyword,o.metric from observations o join keywords k on k.id=o.keyword join snapshots s on s.id=o.snapshot
         where k.term=%s and k.platform='淘天' and k.category=%s and s.day=%s and o.kind='搜索榜' order by s.observed_at desc limit 1""",
            (text, rootcat(c), report_day),
        )
        if not old or old["metric"] != metric:
            raise ValueError("搜索人气未核实")
        if old["ranking"] != rank:
            obs(
                c,
                sid,
                "搜索榜",
                "日搜索人气",
                text,
                {
                    "词": text,
                    "原记录": old["id"],
                    "更正前名次": old["ranking"],
                    "核实名次": rank,
                    "原因": "前次按展示顺序计数，本次按平台名次列核对",
                    "点击率": click,
                    "支付转化率": conv,
                },
                kid=old["keyword"],
                rank=rank,
                metric=metric,
            )
            count += 1
    if count:
        c.execute(
            "insert into runs(day,platform,status,detail,finished_at) values(%s,'淘天','ok',%s,now())",
            (report_day, f"搜索词榜复核，追加 {count} 条名次更正，保留原记录"),
        )


if __name__ == "__main__":
    from .industry_db import db

    with db() as c:
        bootstrap(c)
