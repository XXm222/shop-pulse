"""JD first-page search samples. Preserve displayed amounts, counts and dates separately."""

import os
import re
from datetime import date
from urllib.parse import urlsplit

from .evidence import card
from .industry_db import (
    SEED,
    TZ,
    add_product,
    add_word,
    db,
    load,
    local,
    obs,
    one,
    rootcat,
    snapshot,
)

BASELINE = SEED / "jd" / "result.json"


_OWN_SHOP_PATTERN = os.getenv("OWN_SHOP_PATTERN", "").strip()
_JD_EXCLUDE_RE = re.compile(
    "洗脸盆|洗衣盆|拍1发25" + (f"|{_OWN_SHOP_PATTERN}" if _OWN_SHOP_PATTERN else ""),
    re.IGNORECASE,
)


def include(row):
    return row["kind"] == "商品直链" and not _JD_EXCLUDE_RE.search(
        row["title"] + row["shop"],
    )


def eligible(doc):
    return [x for x in doc["rows"] if include(x)]


def save_pair(c, doc, today, term):
    if doc["day"] != str(today) or doc["word"] != term or not term.strip():
        raise ValueError("京东观察日或搜索词不符")
    cat = rootcat(c)
    kid = add_word(c, cat, "京东", term)
    identities = {}
    counts = []
    for key, sort in [("normal", "综合"), ("sales", "销量")]:
        page = doc[key]
        if (
            page["word"] != term
            or page["page"] != 1
            or page["sort"] != sort
            or local(page["time"]).astimezone(TZ).date() != today
            or len(page["rows"]) > 150
        ):
            raise ValueError("京东搜索条件或快照时间不符")
        rows = eligible(page)
        if not rows:
            raise ValueError("缺少京东可核商品")
        counts.append(len(rows))
        seen = set()
        for i, x in enumerate(page["rows"], 1):
            if x["slot"] != i:
                raise ValueError("页内顺序错误")
            if x["kind"] != "商品直链":
                continue
            sku = x["goods_id"]
            if (
                not re.fullmatch(r"\d{6,22}", sku)
                or sku in seen
                or x["url"] != "https://item.jd.com/" + sku + ".html"
                or x["platform"] != "京东"
            ):
                raise ValueError("SKU 或商品链接待核对")
            seen.add(sku)
        sid = snapshot(
            c, f"京东消费者搜索/{today}/{kid}/{sort}", "京东", None, page["time"], page
        )
        for x in rows:
            sku = x["goods_id"]
            if (
                not x["shop"]
                or not x["title"]
                or x["sales"]
                and not x["sales"].startswith("已售")
            ):
                raise ValueError("京东商品字段异常")
            if x["image"] and (
                urlsplit(x["image"]).scheme != "https"
                or not (urlsplit(x["image"]).hostname or "").endswith(".360buyimg.com")
            ):
                raise ValueError("主图来源异常")
            previous = one(
                c,
                "select shop from products where platform='京东' and goods_id=%s and sku=''",
                (sku,),
            )
            if previous and previous["shop"] != x["shop"]:
                raise ValueError("京东 SKU 店铺冲突，待核实")
            detail = doc.get("detail", {})
            confirmed = detail.get("id") == sku
            pid = add_product(
                c,
                cat,
                "京东",
                x["title"],
                x["shop"],
                sku,
                url=x["url"],
                image=x["image"],
                specs=detail["options"] if confirmed else [],
                follow=confirmed,
            )
            identities[sku] = pid
            if not sid:
                continue
            card(c, pid, x, "京东搜索", page["time"])
            raw = {
                "搜索词": term,
                "排序": sort,
                "页码": 1,
                "页面位置（含推广）": x["slot"],
                "去重直链序号": x["position"],
                "商品号": sku,
                "店铺": x["shop"],
                "商品": x["title"],
                "页面展示": x["sales"],
                "评价量": x.get("review_count", ""),
                "榜单标签": x["card_label"],
                "商品链接": x["url"],
                "价格说明": x["price_note"],
                "价格": x["price"],
            }
            obs(
                c,
                sid,
                "京东搜索·" + sort,
                sort + "排序（当前）",
                sku,
                raw,
                pid,
                kid,
                x["slot"],
                x["price_note"] + x["price"] or None,
                x["sales"] or None,
            )
    if "detail" in doc:
        info = doc["detail"]
        sku = info["id"]
        if not any(
            x["goods_id"] == sku and x["title"] == info["title"]
            for x in eligible(doc["normal"])
        ):
            raise ValueError("详情与综合榜 SKU 不匹配")
        pid = identities[sku]
        sid = snapshot(c, f"京东详情/{sku}", "京东", None, info["time"], info)
        if sid:
            obs(
                c,
                sid,
                "商品快照",
                "页面评价量",
                sku,
                info,
                pid,
                price=info["price"],
                metric=info["reviewCount"],
            )
        for part in doc["comments"]:
            if (
                part["id"] != sku
                or part["selected"] != "当前商品"
                or part["tab"] not in ("好评", "中评", "差评")
            ):
                raise ValueError("评价筛选不符")
            sid = snapshot(
                c, f"京东评价/{sku}/{part['tab']}", "京东", None, part["time"], part
            )
            if sid:
                for i, r in enumerate(part["rows"]):
                    obs(
                        c,
                        sid,
                        "评价",
                        "当前商品 · " + part["tab"],
                        str(i),
                        {
                            "原文": r["text"],
                            "规格": r["spec"],
                            "筛选": part["tab"],
                            "页面日期原文": r["date"],
                        },
                        pid,
                    )
    return f"观察快照 · 综合 {counts[0]} 条，销量 {counts[1]} 条，去重 {len(identities)} 款"


def bootstrap(c):
    c.execute("select pg_advisory_xact_lock(75423671)")
    doc = load(BASELINE)
    day = date.fromisoformat(doc["day"])
    word = doc["word"]
    kid = add_word(c, rootcat(c), "京东", word, "L1")
    if one(
        c,
        "select 1 from runs where keyword=%s and day=%s and status in ('ok','imported')",
        (kid, day),
    ):
        return
    msg = save_pair(c, doc, day, word)
    c.execute(
        "insert into runs(day,platform,status,keyword,term,detail,finished_at) values(%s,'京东','imported',%s,%s,%s,now())",
        (day, kid, word, msg),
    )


def extend_overview(report):
    doc = load(BASELINE)
    primary = eligible(doc["normal"])
    other = {x["goods_id"]: x for x in eligible(doc["sales"])}
    detail = doc["detail"]
    sku = detail["id"]
    rows = []
    for x in primary + [
        x for k, x in other.items() if k not in {a["goods_id"] for a in primary}
    ]:
        normal = x in primary
        y = other.get(x["goods_id"], {})
        rows.append(
            [
                x["slot"] if normal else "",
                y.get("slot", ""),
                x["title"],
                x["shop"],
                x["sales"] or y.get("sales", ""),
                x["price_note"] + x["price"],
                y.get("review_count", ""),
                x["goods_id"],
                x["url"],
                y.get("price", ""),
            ]
        )
    t = report["tables"]
    t["京东商品"] = {
        "head": [
            "综合位置",
            "销量位置",
            "商品",
            "店铺",
            "已售原文",
            "首见价格",
            "销量页评价量",
            "商品号",
            "商品链接",
            "销量页价格",
        ],
        "rows": rows,
        "note": "12/16 泡澡桶关键词首批可见卡片，按 SKU 去重。位置包含广告占位，列表剔除广告和待核样本。已售不代表昨日销量，评价量不等于销量。",
    }
    t["京东详情"] = {
        "head": ["商品号", "规格选项", "页面价", "评价量", "页面反馈", "评价标签"],
        "rows": [
            [
                sku,
                " / ".join(detail["options"]),
                detail["price"],
                detail["reviewCount"],
                detail["praise"],
                " / ".join(f"{a} {b}" for a, b in detail["tags"]),
            ]
        ],
        "note": "详情仅核一款，规格为页面可见选项。",
    }
    shop = next(x["shop"] for x in primary if x["goods_id"] == sku)
    for section in doc["comments"]:
        stamp = local(section["time"]).astimezone(TZ).strftime("%Y-%m-%d %H:%M:%S")
        t["评价原文"]["rows"].extend(
            [
                ["京东", shop, section["tab"], x["text"], x["spec"], sku, stamp]
                for x in section["rows"]
            ]
        )
    t["评价原文"]["note"] += " 京东限定当前 SKU，按好中差筛选，只展示首批可见样本。"
    t["数据覆盖"]["rows"] = [r for r in t["数据覆盖"]["rows"] if r[0] != "京东"] + [
        [
            "京东",
            "京东消费者端",
            "12 月 16 日观察",
            "两个排序共 38 个 SKU，核对 1 款详情",
            "已售、评价数分别保存，缺少昨日单日销量。",
        ]
    ]
    t["数据覆盖"]["note"] = t["数据覆盖"]["note"].replace(
        "覆盖 4 个平台", "覆盖 5 个平台"
    )
    return report


if __name__ == "__main__":
    with db() as c:
        bootstrap(c)
