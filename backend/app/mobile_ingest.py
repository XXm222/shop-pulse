"""Unified PostgreSQL ingestor for real-device mobile collectors across all 4 platforms.

Supports: 拼多多, 抖音, 淘天 (淘宝/天猫), 京东.
All inline thumbnails are normalized to compact WebP (`image/webp`) and stored
content-addressed in `images` + `picture_log`.
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import re
from datetime import date
from typing import Any

from PIL import Image
from psycopg.types.json import Jsonb

from .evidence import (
    is_negative_or_neutral_review_tag,
    product_state,
    reviews as store_reviews,
)
from .industry_db import add_product, add_word, local, obs, one, rootcat, snapshot

_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.I)

_SEARCH_KIND_PREFIX = {
    "拼多多": "拼多多搜索",
    "抖音": "抖音搜索",
    "淘天": "淘宝搜索",
    "京东": "京东搜索",
}

_PRODUCT_URL_TEMPLATE = {
    "拼多多": "https://mobile.yangkeduo.com/goods.html?goods_id={gid}",
    "抖音": "https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id={gid}",
    "天猫": "https://detail.tmall.com/item.htm?id={gid}",
    "淘宝": "https://item.taobao.com/item.htm?id={gid}",
    "京东": "https://item.jd.com/{gid}.html",
}


def _norm_title(title: str) -> str:
    return re.sub(r"\s+", "", title or "").strip()


def store_webp_thumb(c, pid: int, thumb_b64: str, source_tag: str, stamp: str) -> str:
    if not thumb_b64:
        return ""
    try:
        raw = base64.b64decode(thumb_b64)
    except (ValueError, TypeError):
        return ""
    if len(raw) < 100 or len(raw) > 2 * 1024 * 1024:
        return ""
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        mime = "image/webp"
    else:
        try:
            with Image.open(io.BytesIO(raw)) as im:
                buf = io.BytesIO()
                im.convert("RGB").save(buf, format="WEBP", quality=78, method=4)
                raw = buf.getvalue()
                mime = "image/webp"
        except OSError:
            mime = "image/jpeg"
    sha = hashlib.sha256(raw).hexdigest()
    c.execute(
        "insert into images(sha,mime,content) values(%s,%s,%s) on conflict do nothing",
        (sha, mime, raw),
    )
    c.execute(
        """insert into picture_log(product,purpose,source,sha,captured)
           values(%s,%s,%s,%s,%s) on conflict do nothing""",
        (pid, "主图", source_tag, sha, local(stamp)),
    )
    return sha


def _find_or_add_mobile_product(
    c,
    cat: int,
    *,
    platform: str,
    title: str,
    shop: str = "",
    goods_id: str | None = None,
    url: str = "",
    specs: list[str] | None = None,
    follow: bool = False,
) -> tuple[int, str, str]:
    """Resolve an existing product by goods_id or normalized title before creating a candidate."""
    plat_filter = ["淘宝", "天猫"] if platform == "淘天" else [platform]
    store_platform = "淘宝" if platform == "淘天" else platform

    if goods_id:
        existing = one(
            c,
            """select id, goods_id, shop, platform from products
               where platform=any(%s) and goods_id=%s and resolved_id is null
               order by following desc, id limit 1""",
            (plat_filter, str(goods_id)),
        )
        if existing:
            if shop and not existing["shop"]:
                c.execute("update products set shop=%s where id=%s", (shop, existing["id"]))
            if specs:
                c.execute("update products set specs=%s where id=%s", (Jsonb(specs), existing["id"]))
            if url:
                c.execute(
                    "update products set url=%s where id=%s and coalesce(url,'')=''",
                    (url, existing["id"]),
                )
            return existing["id"], str(goods_id), shop or existing["shop"] or ""

    norm = _norm_title(title)
    if norm:
        matched = one(
            c,
            """select id, goods_id, shop from products
               where platform=any(%s) and resolved_id is null
                 and regexp_replace(title, '\\s+', '', 'g') = %s
               order by following desc, (goods_id is not null) desc, id limit 1""",
            (plat_filter, norm),
        )
        if matched:
            if goods_id and not matched["goods_id"]:
                c.execute(
                    "update products set goods_id=%s, url=coalesce(nullif(url,''), %s) where id=%s",
                    (str(goods_id), url, matched["id"]),
                )
            if shop and not matched["shop"]:
                c.execute("update products set shop=%s where id=%s", (shop, matched["id"]))
            return matched["id"], str(goods_id or matched["goods_id"] or ""), shop or matched["shop"] or ""

    pid = add_product(
        c,
        cat,
        store_platform,
        title,
        shop=shop,
        gid=str(goods_id) if goods_id else None,
        url=url,
        specs=specs or [],
        candidate=[f"{store_platform}手机搜索", norm, shop] if not goods_id else "",
        follow=follow,
    )
    return pid, str(goods_id or ""), shop


def save_mobile_search_pair(c, doc: dict[str, Any], today: date, term: str) -> str:
    """Ingest a 综合 + 销量 mobile search snapshot for any of 拼多多 / 抖音 / 淘天 / 京东."""
    channel = (doc.get("platform") or "").strip()
    if channel not in _SEARCH_KIND_PREFIX:
        raise ValueError(f"不支持的手机采集平台: {channel}")
    if not term or doc.get("word") != term or doc.get("day") != str(today):
        raise ValueError(f"{channel} 搜索词或观察日期不符")

    existing_kw = one(
        c,
        """select id, category from keywords
           where platform=%s and term=%s
           order by (status='active') desc, id limit 1""",
        (channel, term.strip()),
    )
    if existing_kw:
        kid = existing_kw["id"]
        cat = existing_kw["category"]
    else:
        cat = rootcat(c)
        kid = add_word(c, cat, channel, term, tier="L1", status="active")
    kind_prefix = _SEARCH_KIND_PREFIX[channel]

    counts: list[int] = []
    product_ids: set[int] = set()

    for key, sort in (("normal", "综合"), ("sales", "销量")):
        page = doc.get(key)
        if not page or page.get("word") != term or page.get("sort") != sort:
            raise ValueError(f"{channel} {sort} 排序快照缺失或不匹配")
        rows = page.get("rows") or []
        if not rows:
            raise ValueError(f"{channel} {sort} 排序未采集到商品卡片")

        clean_rows = [{k: v for k, v in r.items() if k != "thumb_b64"} for r in rows]
        payload = {
            "观察时间": page["time"],
            "排序": sort,
            "关键词": term,
            "页码": 1,
            "来源": f"{channel}App真机ADB",
            "需求标签": page.get("demand_tags") or doc.get("demand_tags") or [],
            "卡片": clean_rows,
        }
        sid = snapshot(
            c,
            f"{channel}手机搜索/{today}/{kid}/{sort}",
            channel,
            None,
            page["time"],
            payload,
        )

        saved_count = 0
        for row in rows:
            title = (row.get("title") or "").strip()
            shop = (row.get("shop") or "").strip()
            if not title or _OWN_SHOP_RE.search(title + " " + shop):
                continue

            item_plat = row.get("sub_platform") if channel == "淘天" and row.get("sub_platform") in ("淘宝", "天猫") else channel
            pid, resolved_gid, resolved_shop = _find_or_add_mobile_product(
                c, cat, platform=item_plat, title=title, shop=shop
            )
            product_ids.add(pid)
            saved_count += 1

            thumb_b64 = row.get("thumb_b64") or ""
            if thumb_b64:
                store_webp_thumb(
                    c,
                    pid,
                    thumb_b64,
                    f"{channel}-mobile-search:{today}:{kid}:{sort}:{row['slot']}",
                    page["time"],
                )

            price_display = (row.get("price_note") or "") + (row.get("price") or "")
            sales_display = row.get("sales") or row.get("fav") or ""
            badge_parts: list[str] = []
            if row.get("is_ad"):
                badge_parts.append("广告")
            badge_parts.extend((row.get("tags") or [])[:3])
            card_label = " · ".join(dict.fromkeys(p for p in badge_parts if p))

            product_state(
                c,
                pid,
                {
                    "标题": title,
                    "店铺": resolved_shop or None,
                    "价格": price_display or None,
                },
                f"{channel}手机搜索",
                page["time"],
            )

            if not sid:
                continue

            url_tpl = _PRODUCT_URL_TEMPLATE.get(item_plat, "")
            raw = {
                "搜索词": term,
                "排序": sort,
                "页码": 1,
                "页面位置（含推广）": row["slot"],
                "去重直链序号": row.get("organic_rank") or row["slot"],
                "是否广告": bool(row.get("is_ad")),
                "商品号": resolved_gid,
                "店铺": resolved_shop,
                "商品": title,
                "页面展示": sales_display,
                "好评率": row.get("positive_rate") or "",
                "店铺评分": row.get("shop_score") or "",
                "榜单标签": card_label,
                "商品链接": url_tpl.format(gid=resolved_gid) if resolved_gid and url_tpl else "",
                "价格说明": row.get("price_note") or "",
                "价格": row.get("price") or "",
            }
            obs(
                c,
                sid,
                f"{kind_prefix}·{sort}",
                f"{sort}排序（手机前台）",
                resolved_gid or f"slot:{row['slot']}",
                raw,
                pid,
                kid,
                row["slot"],
                price_display or None,
                sales_display or None,
            )
        counts.append(saved_count)

    return f"{channel}手机前台 · 综合 {counts[0]} 条，销量 {counts[1]} 条，去重 {len(product_ids)} 款"


def save_mobile_product_detail(c, doc: dict[str, Any], today: date) -> tuple[str, str]:
    """Ingest a real-device product detail snapshot across any of 拼多多 / 抖音 / 天猫 / 淘宝 / 京东."""
    platform = (doc.get("platform") or "").strip()
    goods_id = str(doc.get("id") or "").strip()
    if not platform or not goods_id:
        raise ValueError("手机详情缺少平台或商品号")

    if doc.get("delisted") or doc.get("missing"):
        plat_filter = ["淘宝", "天猫"] if platform in ("淘天", "淘宝", "天猫") else [platform]
        existing = one(
            c,
            """select id, shop, title from products
               where platform=any(%s) and goods_id=%s and resolved_id is null
               order by following desc, id limit 1""",
            (plat_filter, goods_id),
        )
        msg = doc.get("limits") or "商品已下架"
        if existing:
            sid = snapshot(
                c,
                f"固定跟踪/{today}/{existing['id']}/delisted",
                platform,
                None,
                doc["time"],
                {"status": "商品已下架", "goods_id": goods_id, "limits": msg},
            )
            if sid:
                obs(
                    c,
                    sid,
                    "固定跟踪",
                    doc.get("scope") or f"{platform}前台观察值",
                    existing["id"],
                    {"状态": "商品已下架", "说明": msg},
                    existing["id"],
                    metric="商品已下架",
                )
        return "gap", msg

    title = (doc.get("title") or "").strip()
    if not title:
        raise ValueError(f"{platform}详情缺少商品标题")

    cat = rootcat(c)
    url_tpl = _PRODUCT_URL_TEMPLATE.get(platform, "")
    pid, _, resolved_shop = _find_or_add_mobile_product(
        c,
        cat,
        platform=platform,
        title=title,
        shop=(doc.get("shop") or "").strip(),
        goods_id=goods_id,
        url=doc.get("url") or (url_tpl.format(gid=goods_id) if url_tpl else ""),
        specs=doc.get("specs") or [],
        follow=True,
    )

    thumb_b64 = doc.get("thumb_b64") or ""
    if thumb_b64:
        store_webp_thumb(
            c, pid, thumb_b64, f"{platform}-mobile-detail:{today}:{goods_id}", doc["time"]
        )

    payload = {k: v for k, v in doc.items() if k not in ("reviews", "thumb_b64")}
    price_display = (doc.get("price_note") or "") + (doc.get("price") or "")
    metric_display = doc.get("metric") or doc.get("total_sales") or ""

    sid = snapshot(
        c,
        f"固定跟踪/{today}/{pid}",
        platform,
        None,
        doc["time"],
        payload,
    )
    if sid:
        obs(
            c,
            sid,
            "固定跟踪",
            doc.get("scope") or f"{platform}手机前台观察值",
            pid,
            payload,
            pid,
            price=price_display or None,
            metric=metric_display or None,
        )

    product_state(
        c,
        pid,
        {
            "标题": title,
            "店铺": resolved_shop or None,
            "价格": price_display or None,
            "原价": doc.get("original_price") or None,
            "规格": doc.get("specs") or [],
            "榜单": doc.get("rank_badge") or None,
            "评价数": doc.get("review_count") or None,
            "好评率": doc.get("good_rate") or None,
        },
        f"{platform}手机详情",
        doc["time"],
    )

    neg_reviews = [
        {
            "text": r["text"],
            "spec": r.get("spec") or "",
            "tag": r.get("tab") or r.get("tag") or "",
            "date": r.get("date") or "",
        }
        for r in (doc.get("reviews") or [])
        if is_negative_or_neutral_review_tag(r.get("tab") or r.get("tag") or "")
    ]
    new_reviews = store_reviews(
        c,
        {"id": pid, "platform": platform},
        neg_reviews,
        doc["time"],
        f"{platform}App前台评价",
    )

    return (
        "ok",
        f"{price_display or '价格待核'} · {metric_display or '销量待核'} · {len(doc.get('specs') or [])} 规格/参数 · 新收 {new_reviews} 条中差评",
    )
