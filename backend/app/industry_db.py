"""Industry catalogue and append-only observation journal. All timestamps are timezone-aware."""

import hashlib
import json
import os
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

TZ = ZoneInfo("Asia/Shanghai")
HOME = Path(
    os.environ.get(
        "INDUSTRY_HOME", Path.home() / "Library/Application Support/ShopPulseIndustry"
    )
)
ROOT = Path(__file__).resolve().parents[1]
SEED = ROOT / "industry" / "initial"
BATH = "沐浴桶 / 沐浴盆"
PLATFORMS = ["抖音", "淘宝", "天猫", "拼多多", "京东", "淘天"]


def yesterday(now=None):
    return (now or datetime.now(TZ)).astimezone(TZ).date() - timedelta(days=1)


def db():
    url = os.getenv("INDUSTRY_DSN")
    opts = (
        {}
        if url
        else {"host": str(HOME / "run"), "port": 55489, "dbname": "industry_monitor"}
    )
    return psycopg.connect(
        url or "",
        **opts,
        row_factory=dict_row,
        connect_timeout=4,
        options="-c search_path=industry,public -c timezone=Asia/Shanghai -c statement_timeout=30000",
    )


def setup(c):
    c.execute((Path(__file__).parent / "industry.sql").read_text())
    from .plan import setup as setup_archive

    setup_archive(c)


def one(c, q, args=()):
    return c.execute(q, args).fetchone()


def hashval(o):
    return hashlib.sha256(
        json.dumps(o, ensure_ascii=False, sort_keys=True, default=str).encode()
    ).hexdigest()


def load(path):
    return json.loads(path.read_text(encoding="utf8"))


def local(value):
    stamp = datetime.fromisoformat(value)
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=TZ)


def rootcat(c):
    c.execute("insert into categories(name) values(%s) on conflict do nothing", (BATH,))
    return one(c, "select id from categories where name=%s", (BATH,))["id"]


def add_word(c, cat, p, text, tier="L2", status="pending"):
    args = cat, p, text.strip()
    new = one(
        c,
        "insert into keywords(category,platform,term,tier,status) values(%s,%s,%s,%s,%s) on conflict do nothing returning id",
        (*args, tier, status),
    )
    return (
        new
        or one(
            c,
            "select id from keywords where category=%s and platform=%s and term=%s",
            args,
        )
    )["id"]


def add_product(
    c,
    cat,
    p,
    title,
    shop="",
    gid=None,
    sku="",
    shop_id=None,
    url="",
    image="",
    specs=None,
    candidate="",
    follow=False,
):
    if not gid and not candidate:
        raise ValueError("缺少商品编号或候选键")
    key = hashval([gid, sku]) if gid else "pending:" + hashval(candidate)
    r = one(
        c,
        """insert into products(category,platform,identity_key,goods_id,sku,shop_id,title,shop,url,image,specs,following)
      values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) on conflict do nothing returning id""",
        (
            cat,
            p,
            key,
            gid,
            sku,
            shop_id,
            title,
            shop,
            url,
            image,
            Jsonb(specs or []),
            follow,
        ),
    )
    if not r:
        r = one(
            c, "select * from products where platform=%s and identity_key=%s", (p, key)
        )
        if r["shop_id"] and shop_id and r["shop_id"] != shop_id:
            raise ValueError("同商品号店铺冲突，待核实")
    return r["id"]


def snapshot(c, key, p, day, at, raw):
    row = one(
        c,
        """insert into snapshots(source_key,platform,day,observed_at,raw,content_hash)
     values(%s,%s,%s,%s,%s,%s) on conflict do nothing returning id""",
        (key, p, day, local(at), Jsonb(raw), hashval(raw)),
    )
    return row and row["id"]


def obs(
    c,
    sid,
    kind,
    scope,
    label,
    raw,
    pid=None,
    kid=None,
    rank=None,
    price=None,
    metric=None,
):
    c.execute(
        """insert into observations(snapshot,product,keyword,kind,scope,label,raw,ranking,price,metric)
        values(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (sid, pid, kid, kind, scope, str(label), Jsonb(raw), rank, price, metric),
    )


def dy_report(c, folder, day, keyword, kid, cat):
    """Only the daily reports carry day. Price, attributes and 30d rating retain capture time."""
    done = load(folder / "完成.json")
    rank = load(folder / "dy-rank.json")
    words = load(folder / "dy-words.json")
    details = [load(x) for x in folder.glob("compass-*.json")]
    stamp = day.strftime("%Y/%m/%d")
    expected = stamp + "-" + stamp
    if not (
        done["day"] == day.isoformat()
        and keyword == done["keyword"] == rank["keyword"]
        and rank["period"] == words["date"] == expected
        and "卫浴用具" in words["category"] == rank["category"]
        and len(details) == 1
        and len(rank["rows"]) == done["rows"]
        and 0 < len(rank["rows"]) <= 10
        and 0 < len(words["rows"]) <= 30
        and len({x[1] for x in words["rows"]}) == len(words["rows"])
        and all(
            len(x) == 8 and keyword in x[1] and int(x[0]) == i
            for i, x in enumerate(words["rows"], 1)
        )
        and all(
            int(x["index"]) == i and keyword in x["title"]
            for i, x in enumerate(rank["rows"], 1)
        )
    ):
        raise ValueError("日期、类目、关键词或完结状态不匹配，拒绝入库")
    item = details[0]
    head = rank["rows"][0]
    if not (
        item["period"] == expected
        and head["title"] == item["title"]
        and head["shop"] == item["shop"]
        and re.fullmatch(r"\d+", item["id"])
    ):
        raise ValueError("详情与榜单不一致，拒绝关联")
    p = "抖音"
    key = f"罗盘/{day}/{kid}"
    s = snapshot(c, key + "/商品", p, day, rank["time"], rank)
    if s:
        for r in rank["rows"]:
            hit = r is head
            pid = add_product(
                c,
                cat,
                p,
                r["title"],
                r["shop"],
                item["id"] if hit else None,
                shop_id=item["shopId"] if hit else None,
                specs=item["skus"] if hit else [],
                candidate=[key, r["index"], r["shop"], r["title"]],
                follow=hit,
            )
            if hit:
                head_id = pid
            obs(
                c,
                s,
                "商品榜",
                "日成交件数",
                r["index"],
                r,
                pid,
                kid,
                int(r["index"]),
                r["price"],
                r["sales"].replace("\n", ""),
            )
    else:
        head_id = add_product(
            c, cat, p, item["title"], item["shop"], item["id"], shop_id=item["shopId"]
        )
    daily = {
        "id": item["id"],
        "values": item["values"],
        "period": item["period"],
        "source": item["source"],
    }
    sd = snapshot(c, key + "/详情日指标", p, day, item["time"], daily)
    if sd:
        obs(
            c,
            sd,
            "商品详情",
            "日成交件数（详情）",
            item["id"],
            daily,
            head_id,
            kid,
            metric=item["values"].get("商品成交件数"),
        )
    sd = snapshot(c, key + "/即时", p, None, item["time"], item)
    if sd:
        obs(
            c,
            sd,
            "商品快照",
            "观察时的30天差评率",
            item["id"],
            item,
            head_id,
            kid,
            price=item["price"],
            metric=item["bad30"],
        )
    sw = snapshot(c, key + "/搜索", p, day, words["time"], words)
    if sw:
        for i, word in enumerate(words["rows"]):
            wid = add_word(c, cat, p, word[1], "L1" if i < 20 else "L2")
            obs(
                c,
                sw,
                "搜索榜",
                "日搜索人数",
                word[1],
                {
                    "搜索词": word[1],
                    "搜索人数": word[3],
                    "支付金额": word[4],
                    "点击成交率": word[7],
                    "检索入口": keyword,
                    "原始行": word,
                },
                kid=wid,
                rank=int(word[0]),
                metric=word[3],
            )
    return len(rank["rows"]), len(words["rows"])


def seed(c):
    setup(c)
    c.execute("select pg_advisory_xact_lock(75423671)")
    if one(c, "select 1 from snapshots where source_key='首批核验/2026-12-16'"):
        return
    cat = rootcat(c)
    data = load(SEED / "reports.json")
    bundle = load(ROOT / "industry/overview.json")
    tables = {k: v["rows"] for k, v in bundle["tables"].items()}
    day = date.fromisoformat(bundle["day"])
    kid = add_word(c, cat, "抖音", "泡澡桶", "L1", "active")
    dy_report(c, SEED / "douyin", day, "泡澡桶", kid, cat)
    for row in data["words"]:
        n, text, _, tier, pop, click, cv, ds, at, url = row
        if ds != str(day):
            raise ValueError("词榜日期错误")
        wid = add_word(
            c,
            cat,
            "淘天",
            text,
            "L1" if tier.startswith("L1") else "L2",
            "paused" if tier.startswith("暂不") else "pending",
        )
        s = snapshot(c, "生意参谋/搜索/" + str(n), "淘天", day, at, row)
        if s:
            obs(
                c,
                s,
                "搜索榜",
                "日搜索人气",
                text,
                {
                    "词": text,
                    "点击率": click,
                    "支付转化率": cv,
                    "首轮建议": tier,
                    "入口": url,
                },
                kid=wid,
                rank=n,
                metric=pop,
            )
    for row in data["taobao"]:
        (
            p,
            n,
            movement,
            title,
            shop,
            buyers,
            visitors,
            terms,
            gid,
            ds,
            at,
            url,
            image,
        ) = row
        if ds != str(day):
            raise ValueError("商品榜日期错误")
        detail = next(
            (
                v
                for v in tables["淘天详情"]
                if gid and v[0] == p and v[3].endswith("=" + gid)
            ),
            None,
        )
        opts = [v[3] for v in tables["淘天规格"] if v[2] == gid]
        pid = add_product(
            c,
            cat,
            p,
            title,
            shop,
            gid or None,
            url=detail[3] if detail else "",
            image=image or "",
            specs=opts,
            candidate=[ds, n, shop, title],
            follow=bool(gid),
        )
        s = snapshot(c, "生意参谋/" + p + "/" + str(n), p, day, at, row)
        if s:
            obs(
                c,
                s,
                "商品榜",
                "日支付买家数",
                n,
                {
                    "商品": title,
                    "店铺": shop,
                    "排名变化": movement,
                    "访客数": visitors,
                    "榜单关键词": terms,
                    "来源": url,
                },
                pid,
                rank=n,
                metric=buyers,
            )
        if detail:
            s = snapshot(c, "详情/" + gid, p, None, detail[-1], detail)
            if s:
                obs(
                    c,
                    s,
                    "商品快照",
                    "已售（期间不明）",
                    gid,
                    dict(zip(bundle["tables"]["淘天详情"]["head"], detail)),
                    pid,
                    price=detail[5],
                    metric=detail[4],
                )
    reports = data["pdd"]
    for b in ["board1", "board2"]:
        board = reports[b]
        p = "拼多多"
        s = snapshot(c, "拼多多/" + b, p, None, board["time"], board)
        if s:
            for row in board["rows"]:
                n = row["position"]
                x = next(
                    (
                        z
                        for z in tables["拼多多商品"]
                        if z[0] == n and z[1] == row["title"]
                    ),
                    None,
                )
                if not x:
                    raise ValueError("榜位变化待核")
                gid = x[9] or None
                info = next((v for v in reports["products"] if v["id"] == gid), {})
                pid = add_product(
                    c,
                    cat,
                    p,
                    row["title"],
                    info.get("shop", ""),
                    gid,
                    url=info.get("source", ""),
                    specs=info.get("attributes"),
                    candidate=[bundle["observed"], n, row["title"]],
                    follow=bool(gid),
                )
                obs(
                    c,
                    s,
                    "商品榜快照",
                    "近7日综合热卖指数",
                    n,
                    row,
                    pid,
                    rank=n,
                    metric=row["heat"],
                    price=row["price"],
                )
    for item in reports["products"]:
        s = snapshot(c, "详情/" + item["id"], "拼多多", None, item["observed"], item)
        pid = add_product(c, cat, "拼多多", item["title"], item["shop"], item["id"])
        if s:
            obs(
                c,
                s,
                "商品快照",
                "销售原文（观察值）",
                item["id"],
                item,
                pid,
                price=item["price"],
                metric=item["salesRaw"],
            )
    for i, row in enumerate(tables["评价原文"]):
        p, shop, tag, body, spec, gid, at = row
        pid = one(
            c, "select id from products where platform=%s and goods_id=%s", (p, gid)
        )["id"]
        if len(at) == 14:
            at = "2026-" + at
        s = snapshot(c, "评价/" + gid + "/" + str(i), p, None, at, row)
        if s:
            obs(
                c,
                s,
                "评价",
                "观察时可见评价",
                i,
                {"筛选": tag, "原文": body, "规格": spec},
                pid,
            )
    # A separate manifest retains all source evidence including unmatched opportunities.
    snapshot(
        c, "首批核验/2026-12-16", "综合", None, "2026-12-16T16:12:00+08:00", bundle
    )
    for plat, msg in [
        ("抖音", "罗盘 · 泡澡桶 · 10 个榜位，30 个词，1 份详情"),
        ("淘宝", "交易日榜 10 个位置"),
        ("天猫", "交易日榜 10 个位置"),
        ("淘天", "候选词榜 100 个词"),
        ("拼多多", "近 7 日榜只作快照，没有昨日明细"),
        ("京东", "缺少有权读取的日报"),
    ]:
        c.execute(
            "insert into runs(day,platform,status,keyword,term,detail,finished_at) values(%s,%s,%s,%s,%s,%s,now())",
            (
                day,
                plat,
                "imported" if plat not in ("拼多多", "京东") else "gap",
                kid if plat == "抖音" else None,
                "泡澡桶" if plat == "抖音" else None,
                msg,
            ),
        )


if __name__ == "__main__":
    with db() as c:
        seed(c)
