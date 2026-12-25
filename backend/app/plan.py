"""One-time real category rollout. Later operator changes always win."""

from pathlib import Path

from psycopg.types.json import Jsonb

from .industry_db import BATH, add_word, db, one, rootcat

CHANNELS = ("淘天", "京东", "抖音")
CORE = [
    "泡澡桶",
    "折叠泡澡桶",
    "泡澡桶大人折叠",
    "洗澡桶",
    "浴桶",
    "儿童泡澡桶",
    "折叠浴桶",
    "泡澡桶成人家用",
    "泡澡桶儿童",
    "折叠浴缸",
    "家用泡澡桶",
    "充气泡澡桶",
    "成人泡澡桶",
    "儿童洗澡桶",
    "大号泡澡桶",
    "自动充气泡澡桶",
    "泡澡桶可折叠",
    "家用浴缸",
    "婴儿洗澡桶",
    "双人泡澡桶",
]
EXTRA = [
    "免安装泡澡桶",
    "免充气泡澡桶",
    "加厚保温泡澡桶",
    "高身泡澡桶",
    "泡澡桶带盖",
    "泡澡桶可坐可躺",
    "男女通用泡澡桶",
    "小户型泡澡桶",
    "泡澡桶80cm",
    "折叠浴桶70cm",
    "新生儿折叠浴桶",
    "泡澡桶保温盖",
    "无支架泡澡桶",
    "泡澡桶加厚款",
    "可躺式浴桶",
    "可折叠洗澡盆",
    "成人恒温浴桶",
    "宝宝坐式浴桶",
    "亚克力浴桶",
    "便携折叠浴缸",
    "成人小浴缸",
    "儿童浴桶带坐凳",
    "成人坐浴桶",
    "家庭泡澡桶",
    "加热泡澡桶",
    "房间泡澡桶",
    "免安装折叠浴桶",
    "冬季加厚浴桶",
    "折叠沐浴桶",
    "儿童沐浴桶",
]


def setup(c):
    c.execute((Path(__file__).parent / "continuity.sql").read_text())


def rollout(c):
    setup(c)
    c.execute("select pg_advisory_xact_lock(75423671)")
    if one(c, "select 1 from rollout where name='bath-v2'"):
        return
    cat = rootcat(c)
    pool = c.execute(
        """select term, bool_or(status='paused') as stop,min(id) first_id
         from keywords where category=%s and platform=any(%s) group by term order by first_id""",
        (cat, list(CHANNELS)),
    ).fetchall()
    paused = {x["term"] for x in pool if x["stop"]}
    actual = {x["term"] for x in pool if not x["stop"]}
    words = list(
        dict.fromkeys(
            k
            for k in CORE + [x["term"] for x in pool] + EXTRA
            if k not in paused
            and "第一名" not in k
            and "十大名牌" not in k
        )
    )[:100]
    if len(words) != 100:
        raise ValueError("待选词不足百词")
    for i, term in enumerate(words):
        tier = "L1" if i < 20 else "L2"
        for channel in CHANNELS:
            wid = add_word(c, cat, channel, term, tier, "active")
            c.execute(
                """update keywords set status='active',tier=%s,version=version+1,updated_at=now()
             where id=%s and (status='pending' or (status='active' and tier<>%s))""",
                (tier, wid, tier),
            )
            c.execute(
                "insert into word_plan values(%s,%s,%s,%s)",
                (wid, (i - 20) % 3, i + 1, "实采候选" if term in actual else "扩展词"),
            )
    # A verified product can be followed even if it leaves the first search page.
    for p, n in [("京东", 10), ("淘宝", 5), ("天猫", 14), ("抖音", 1)]:
        c.execute(
            """with focus as (select p.id from products p left join observations o on o.product=p.id
          where p.category=%s and p.platform=%s and p.goods_id is not null and p.resolved_id is null
          and (p.following or (p.version=1 and p.title ~ '浴桶|泡澡桶|洗澡桶|折叠浴缸'))
          group by p.id order by p.following desc,min(o.ranking) nulls last,p.id limit %s)
          update products set following=true,version=version+1 where id in(select id from focus) and not following""",
            (cat, p, n),
        )
    c.execute(
        "insert into rollout(name,report) values('bath-v2',%s)",
        (Jsonb({"category": BATH, "words": words, "core": 20, "channels": CHANNELS}),),
    )


if __name__ == "__main__":
    from .evidence import prime

    with db() as c:
        rollout(c)
        prime(c)
