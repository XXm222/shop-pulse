"""Ingest real-device Pinduoduo (拼多多) search rankings and product details into PostgreSQL."""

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
from .industry_db import TZ, add_product, add_word, local, obs, one, rootcat, snapshot

_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.I)


def _norm_title(title: str) -> str:
    return re.sub(r"\s+", "", title or "").strip()


def _store_inline_thumb(c, pid: int, thumb_b64: str, source_tag: str, stamp: str) -> str:
    if not thumb_b64:
        return ""
    try:
        raw = base64.b64decode(thumb_b64)
    except (ValueError, TypeError):
        return ""
    if len(raw) < 100 or len(raw) > 2 * 1024 * 1024:
        return ""
    # Normalize inline thumbnails to compact WebP when not already WebP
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


def _find_or_add_pdd_product(
    c,
    cat: int,
    *,
    title: str,
    shop: str = "",
    goods_id: str | None = None,
    url: str = "",
    specs: list[str] | None = None,
    follow: bool = False,
) -> tuple[int, str, str]:
    """Match an existing PDD product by goods_id or normalized title before creating a candidate."""
    if goods_id:
        existing = one(
            c,
            """select id, goods_id, shop from products
               where platform='拼多多' and goods_id=%s and resolved_id is null
               order by following desc, id limit 1""",
            (str(goods_id),),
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
               where platform='拼多多' and resolved_id is null
                 and regexp_replace(title, '\\s+', '', 'g') = %s
               order by following desc, (goods_id is not null) desc, id limit 1""",
            (norm,),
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
        "拼多多",
        title,
        shop=shop,
        gid=str(goods_id) if goods_id else None,
        url=url,
        specs=specs or [],
        candidate=["拼多多搜索", norm] if not goods_id else "",
        follow=follow,
    )
    return pid, str(goods_id or ""), shop


def save_pdd_search_pair(c, doc: dict[str, Any], today: date, term: str) -> str:
    """Persist PDD real-device 综合 + 销量 search snapshots into PostgreSQL."""
    if not term or doc.get("word") != term or doc.get("day") != str(today):
        raise ValueError("拼多多搜索词或观察日期不符")
    cat = rootcat(c)
    kid = add_word(c, cat, "拼多多", term, tier="L1", status="active")

    counts: list[int] = []
    product_ids: set[int] = set()

    for key, sort in (("normal", "综合"), ("sales", "销量")):
        page = doc.get(key)
        if not page or page.get("word") != term or page.get("sort") != sort:
            raise ValueError(f"拼多多 {sort} 排序快照缺失或不匹配")
        rows = page.get("rows") or []
        if not rows:
            raise ValueError(f"拼多多 {sort} 排序未采集到商品卡片")

        # Keep clean raw snapshot (without inline base64 images)
        clean_rows = [{k: v for k, v in r.items() if k != "thumb_b64"} for r in rows]
        payload = {
            "观察时间": page["time"],
            "排序": sort,
            "关键词": term,
            "页码": 1,
            "来源": "拼多多App真机ADB",
            "卡片": clean_rows,
        }
        sid = snapshot(
            c,
            f"拼多多手机搜索/{today}/{kid}/{sort}",
            "拼多多",
            None,
            page["time"],
            payload,
        )

        saved_count = 0
        for row in rows:
            title = (row.get("title") or "").strip()
            if not title or _OWN_SHOP_RE.search(title):
                continue
            pid, resolved_gid, resolved_shop = _find_or_add_pdd_product(
                c, cat, title=title, shop=row.get("shop") or ""
            )
            product_ids.add(pid)
            saved_count += 1

            thumb_b64 = row.get("thumb_b64") or ""
            if thumb_b64:
                _store_inline_thumb(
                    c, pid, thumb_b64, f"pdd-mobile-search:{today}:{kid}:{row['slot']}", page["time"]
                )

            price_display = (row.get("price_note") or "") + (row.get("price") or "")
            sales_display = row.get("sales") or row.get("fav") or ""
            badge_parts = []
            if row.get("is_ad"):
                badge_parts.append("广告")
            badge_parts.extend((row.get("tags") or [])[:3])
            card_label = " · ".join(badge_parts)

            product_state(
                c,
                pid,
                {
                    "标题": title,
                    "店铺": resolved_shop or None,
                    "价格": price_display or None,
                },
                "拼多多手机搜索",
                page["time"],
            )

            if not sid:
                continue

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
                "收藏热度": row.get("fav") or "",
                "榜单标签": card_label,
                "商品链接": (
                    f"https://mobile.yangkeduo.com/goods.html?goods_id={resolved_gid}"
                    if resolved_gid
                    else ""
                ),
                "价格说明": row.get("price_note") or "",
                "价格": row.get("price") or "",
            }
            obs(
                c,
                sid,
                "拼多多搜索·" + sort,
                sort + "排序（手机前台）",
                resolved_gid or f"slot:{row['slot']}",
                raw,
                pid,
                kid,
                row["slot"],
                price_display or None,
                sales_display or None,
            )
        counts.append(saved_count)

    return f"手机前台快照 · 综合 {counts[0]} 条，销量 {counts[1]} 条，去重 {len(product_ids)} 款"


def save_pdd_product_detail(c, doc: dict[str, Any], today: date) -> tuple[str, str]:
    """Persist PDD real-device product detail, SKU velocity, hero thumb, and incremental reviews."""
    goods_id = str(doc.get("id") or "").strip()
    if not goods_id:
        raise ValueError("拼多多详情缺少商品号")

    if doc.get("delisted") or doc.get("missing"):
        existing = one(
            c,
            """select id, shop, title from products
               where platform='拼多多' and goods_id=%s and resolved_id is null
               order by following desc, id limit 1""",
            (goods_id,),
        )
        msg = doc.get("limits") or "商品已下架"
        if existing:
            sid = snapshot(
                c,
                f"固定跟踪/{today}/{existing['id']}/delisted",
                "拼多多",
                None,
                doc["time"],
                {"status": "商品已下架", "goods_id": goods_id, "limits": msg},
            )
            if sid:
                obs(
                    c,
                    sid,
                    "固定跟踪",
                    "拼多多前台观察值",
                    existing["id"],
                    {"状态": "商品已下架", "说明": msg},
                    existing["id"],
                    metric="商品已下架",
                )
        return "gap", msg

    title = (doc.get("title") or "").strip()
    if not title:
        raise ValueError("拼多多详情缺少标题")

    cat = rootcat(c)
    pid, _, resolved_shop = _find_or_add_pdd_product(
        c,
        cat,
        title=title,
        shop=(doc.get("shop") or "").strip(),
        goods_id=goods_id,
        url=doc.get("url") or f"https://mobile.yangkeduo.com/goods.html?goods_id={goods_id}",
        specs=doc.get("specs") or [],
        follow=True,
    )

    thumb_b64 = doc.get("thumb_b64") or ""
    if thumb_b64:
        _store_inline_thumb(
            c, pid, thumb_b64, f"pdd-mobile-detail:{today}:{goods_id}", doc["time"]
        )

    payload = {k: v for k, v in doc.items() if k not in ("reviews", "thumb_b64")}
    price_display = (doc.get("price_note") or "") + (doc.get("price") or "")
    metric_display = doc.get("metric") or doc.get("total_sales") or ""

    sid = snapshot(
        c,
        f"固定跟踪/{today}/{pid}",
        "拼多多",
        None,
        doc["time"],
        payload,
    )
    if sid:
        obs(
            c,
            sid,
            "固定跟踪",
            doc.get("scope") or "拼多多前台观察值",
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
            "近3天热销": doc.get("recent_3d_sales") or None,
            "近30天热度": doc.get("recent_30d") or None,
        },
        "拼多多手机详情",
        doc["time"],
    )

    product_row = {"id": pid, "platform": "拼多多"}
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
        product_row,
        neg_reviews,
        doc["time"],
        "拼多多App前台评价",
    )

    return (
        "ok",
        f"{price_display or '价格待核'} · {metric_display or '销量待核'} · {len(doc.get('specs') or [])} 规格 · 新收 {new_reviews} 条评价",
    )
