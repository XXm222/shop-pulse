"""Append observations of visible consumer search cards. No daily sales are inferred."""

import argparse
import os
import re
from pathlib import Path
from urllib.parse import quote, urlsplit

from .evidence import card
from .industry_db import (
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

HOSTS = {"淘宝": "item.taobao.com", "天猫": "detail.tmall.com"}
_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.IGNORECASE)


def classify(r):
    if r["kind"] != "商品直链":
        return r["kind"]
    if _OWN_SHOP_RE.search(r["shop"]):
        return "疑似关联店"
    if not r["title"] or not r["shop"]:
        return "资料待核"
    return "外部样本"


def ingest(c, doc):
    word = doc["word"].strip()
    sort = doc["sort"]
    stamp = local(doc["time"]).astimezone(TZ)
    if (
        sort not in ("销量", "综合")
        or doc["page"] != 1
        or not word
        or len(word) > 64
        or not doc["rows"]
    ):
        raise ValueError("未确认第一页的关键词或排序方式")
    cat = rootcat(c)
    kid = add_word(c, cat, "淘天", word)
    ids = set()
    n = 0
    for slot, r in enumerate(doc["rows"], 1):
        if r["slot"] != slot:
            raise ValueError("页内位置不连续")
        if r["kind"] != "商品直链":
            continue
        gid = r["goods_id"]
        if (
            not re.fullmatch(r"\d{6,22}", gid)
            or gid in ids
            or r["platform"] not in HOSTS
        ):
            raise ValueError("未核实平台、编号或重复展示")
        ids.add(gid)
        if r["position"] != len(ids):
            raise ValueError("直链顺序校验失败")
        url = "https://" + HOSTS[r["platform"]] + "/item.htm?id=" + gid
        if url != r["url"]:
            raise ValueError("商品链接不匹配")
    for platform in HOSTS:
        rows = [
            r
            for r in doc["rows"]
            if r["platform"] == platform and classify(r) == "外部样本"
        ]
        if not rows:
            continue
        source = f"淘宝消费者搜索/{stamp.date()}/{kid}/{sort}/{platform}"
        payload = {
            "观察时间": doc["time"],
            "查询": "https://s.taobao.com/search?q=" + quote(word),
            "排序": sort,
            "关键词": word,
            "页码": 1,
            "卡片": rows,
        }
        sid = snapshot(c, source, platform, None, doc["time"], payload)
        if not sid:
            continue
        for row in rows:
            gid = row["goods_id"]
            old = one(
                c,
                "select shop from products where platform=%s and goods_id=%s and sku=%s",
                (platform, gid, ""),
            )
            if old and old["shop"] and old["shop"] != row["shop"]:
                raise ValueError("同一编号的店铺发生变化，需核对")
            image = row.get("image") or ""
            if image and not (
                urlsplit(image).scheme == "https"
                and (urlsplit(image).hostname or "").endswith(".alicdn.com")
                and "?" not in image
            ):
                raise ValueError("图片来源待核实")
            pid = add_product(
                c,
                cat,
                platform,
                row["title"],
                row["shop"],
                gid,
                url=row["url"],
                image=image,
            )
            card(c, pid, row, "淘天搜索", doc["time"])
            raw = {
                "搜索词": word,
                "排序": sort,
                "页码": 1,
                "页面位置（含推广）": row["slot"],
                "去重直链序号": row["position"],
                "商品号": gid,
                "店铺": row["shop"],
                "商品": row["title"],
                "页面展示": row["sales"],
                "榜单标签": row["card_label"],
                "商品链接": row["url"],
                "价格说明": row["price_note"],
                "价格": row["price"],
            }
            obs(
                c,
                sid,
                "淘宝搜索·" + sort,
                sort + "排序（当前）",
                gid,
                raw,
                pid,
                kid,
                row["slot"],
                row["price_note"] + row["price"],
                row["sales"] or None,
            )
            n += 1
    return n


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with db() as c:
        for path in args.files:
            doc = load(path)
            print(doc["time"], doc["sort"], ingest(c, doc), "条新记录")
        if not args.apply:
            c.rollback()
            print("检查模式，未写入")


if __name__ == "__main__":
    main()
