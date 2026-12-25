"""Pinduoduo (拼多多) App real-device industry collector over standard ADB.

Collects:
1. Consumer search rankings under both 综合 (general) and 销量 (sales) sorts,
   preserving exact slot rank, organic rank, ad flag, full title, displayed
   coupon/flash price, displayed sales/favorite metrics, tags, and cropped
   card thumbnails.
2. Product detail deep snapshots by `goods_id`: hero thumbnail, coupon/original
   price, total sales, 24h/90d momentum, subsidy rank badge, shop profile,
   SKU velocity & option share (strictly whitelisted — never reads or stores
   personal shipping addresses/phones), brand summary, review tags, and real
   buyer reviews across 最新 / 不满意(差评) / 追加 tabs.

Usage:
    backend/.venv/bin/python -m collector.industry.mobile.pdd \
        --keywords "泡澡桶" \
        --goods-ids "810281834528,1024932996695" \
        --limit 20 --max-reviews 15 --save-db
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import random
import re
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from PIL import Image

from .adb_device import AdbDevice, Bounds, DeviceBlockedError, DeviceError

TZ = ZoneInfo("Asia/Shanghai")
PDD_PACKAGE = "com.xunmeng.pinduoduo"

# Noise texts that should never be misclassified as review body or SKU options.
_REVIEW_NOISE = {
    "平台倡导真实、有帮助的评价",
    "已精选亮点片段",
    "分享",
    "实拍",
    "返回",
    "问题反馈",
    "展开",
    "收起",
    "顶部工具栏",
    "店铺",
    "收藏",
    "客服",
    "问一问",
    "全部",
    "最新",
    "月卡会员",
    "匿名买家",
    "超级会员",
}

_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.I)
_PRIVATE_RE = re.compile(
    r"(?:1[3-9]\d[\d*]{4}\d{4}|(?:省|市|区|县).{2,20}(?:路|街|幢|栋|单元|号|室)|收货地址)"
)


def now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def clean_text(text: str | None) -> str:
    if not text:
        return ""
    s = re.sub(r"[\ue000-\uf8ff]+", "", text)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def strip_private(text: str) -> str:
    """Defense-in-depth scrubbing so personal phone/address never leaks."""
    s = clean_text(text)
    if _PRIVATE_RE.search(s):
        return ""
    return s


def _node_texts(node: ET.Element) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for el in node.iter("node"):
        for attr in ("text", "content-desc"):
            val = clean_text(el.attrib.get(attr))
            if val and val not in seen:
                seen.add(val)
                out.append(val)
    return out


def _find_node(
    root: ET.Element,
    *,
    text: str | None = None,
    text_prefix: str | None = None,
    desc: str | None = None,
    min_y: int = 0,
    max_y: int = 10000,
) -> tuple[ET.Element, Bounds] | None:
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.width == 0 or b.height == 0:
            continue
        cy = b.center[1]
        if cy < min_y or cy > max_y:
            continue
        t = clean_text(el.attrib.get("text"))
        d = clean_text(el.attrib.get("content-desc"))
        if text is not None and t == text:
            return el, b
        if desc is not None and d == desc:
            return el, b
        if text_prefix is not None and (t.startswith(text_prefix) or d.startswith(text_prefix)):
            return el, b
    return None


def _parse_price(texts: list[str]) -> tuple[str, str]:
    """Return (price_note, price_str) e.g. ('券后', '¥54.9') or ('', '')."""
    joined = "".join(texts)
    # Match combined strings like '秒杀价¥52热卖中', '券后¥54.9热卖中', '限1件¥87本店已拼1.5万件'
    m = re.search(
        r"(百亿补贴价|百亿补贴|秒杀价|秒杀|券后价|券后|限\d+件|折后|拼单价|仅\d+次)?\s*[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)",
        joined,
    )
    if m:
        note = (m.group(1) or "").strip()
        return note, f"¥{m.group(2)}"
    return "", ""


def _parse_sales_and_fav(texts: list[str]) -> tuple[str, str]:
    sales = ""
    fav = ""
    for t in texts:
        m_sales = re.search(
            r"((?:全店总售|本店已拼|品牌热销|单品总售|总售|已拼|全网热销)[0-9.]+万?\+?件?)",
            t,
        )
        if m_sales and not sales:
            sales = m_sales.group(1)
        m_fav = re.search(r"([0-9.]+万?人收藏|24小时内[0-9.]+万?\+?人拼单)", t)
        if m_fav and not fav:
            fav = m_fav.group(1)
    return sales, fav


def _extract_tags(texts: list[str], title: str, sales: str, fav: str) -> list[str]:
    tags: list[str] = []
    skip_re = re.compile(
        r"^(?:广告|¥|￥|\d+(?:\.\d+)?|券后|秒杀|热卖中|限\d+件|仅\d+次|图片)$"
    )
    for t in texts:
        if not t or t == title or t in title or t == sales or t == fav:
            continue
        if skip_re.match(t) or "¥" in t or "￥" in t:
            continue
        if len(t) > 18:
            continue
        if t not in tags:
            tags.append(t)
    return tags[:6]


def parse_search_cards(
    root: ET.Element,
    *,
    screen_height: int = 2670,
    screenshot: Image.Image | None = None,
) -> list[dict[str, Any]]:
    """Parse visible PDD product cards from a search results XML hierarchy."""
    cards: list[dict[str, Any]] = []
    seen_bounds: set[tuple[int, int, int, int]] = set()
    for rv in root.iter("node"):
        if "RecyclerView" not in (rv.attrib.get("class") or ""):
            continue
        for ch in list(rv):
            cb = Bounds.parse(ch.attrib.get("bounds"))
            if not cb or cb.width < 200 or cb.height < 180:
                continue
            # Ignore partially clipped header/bottom cards without title or price
            bkey = (cb.x1, cb.y1, cb.x2, cb.y2)
            if bkey in seen_bounds:
                continue
            title_nodes = [
                n
                for n in ch.iter("node")
                if (n.attrib.get("resource-id") or "").endswith("tv_title")
            ]
            if not title_nodes:
                continue
            t_node = title_nodes[0]
            tb = Bounds.parse(t_node.attrib.get("bounds"))
            title = clean_text(
                t_node.attrib.get("content-desc") or t_node.attrib.get("text")
            )
            if not title or len(title) < 4:
                continue
            # Require card bottom to be reasonably visible on screen so price is rendered
            if tb and tb.y2 > screen_height - 90:
                continue

            texts = _node_texts(ch)
            is_ad = any(t == "广告" for t in texts)
            price_note, price = _parse_price(texts)
            if not price:
                continue
            sales, fav = _parse_sales_and_fav(texts)
            tags = _extract_tags(texts, title, sales, fav)

            thumb_bytes: bytes | None = None
            if screenshot is not None and tb is not None:
                # Image sits above the title inside the card container
                img_bottom = max(cb.y1 + 80, tb.y1 - 8)
                img_top = max(cb.y1, img_bottom - cb.width)
                if img_bottom - img_top >= 100:
                    thumb_bytes = AdbDevice.crop_webp(
                        screenshot, (cb.x1 + 4, img_top, cb.x2 - 4, img_bottom)
                    )
            # Skip cards scrolled mostly off the top when their image is cut off and
            # they have likely already been seen on the prior screen
            if screenshot is not None and tb is not None and tb.y1 - cb.y1 < 140 and cb.y1 < 500:
                continue

            seen_bounds.add(bkey)
            cards.append(
                {
                    "title": title,
                    "is_ad": is_ad,
                    "price_note": price_note,
                    "price": price,
                    "sales": sales,
                    "fav": fav,
                    "tags": tags,
                    "bounds": [cb.x1, cb.y1, cb.x2, cb.y2],
                    "thumb_b64": base64.b64encode(thumb_bytes).decode("ascii")
                    if thumb_bytes
                    else "",
                }
            )
    # Sort top-to-bottom, left-to-right (2-column grid order)
    cards.sort(key=lambda c: (c["bounds"][1] // 140, c["bounds"][0]))
    return cards


def parse_detail_top(root: ET.Element) -> dict[str, Any]:
    """Parse hero section of a PDD product detail page (with delisted detection)."""
    texts = _node_texts(root)
    joined = "\n".join(texts)

    # Detect delisted / unavailable product pages BEFORE parsing any '相似商品' cards below!
    if any(k in joined for k in ("商品已下架", "该商品已下架", "商品已失效", "商品不存在")):
        mid = parse_detail_middle(root)
        return {
            "delisted": True,
            "title": "",
            "price_note": "",
            "price": "",
            "original_price": "",
            "total_sales": "",
            "momentum": [],
            "coupons": [],
            "rank_badge": "",
            "shop": mid["shop"],
            "shop_age": mid["shop_age"],
            "shop_total_sales": mid["shop_total_sales"],
        }

    title = ""
    for el in root.iter("node"):
        if (el.attrib.get("resource-id") or "").endswith("tv_title"):
            cand = clean_text(el.attrib.get("content-desc") or el.attrib.get("text"))
            if len(cand) >= 6:
                title = cand
                break
    if not title:
        for el in root.iter("node"):
            b = Bounds.parse(el.attrib.get("bounds"))
            cand = clean_text(el.attrib.get("content-desc"))
            if b and b.y1 == 0 and b.height > 800 and len(cand) >= 8:
                title = cand
                break

    price = ""
    price_note = ""
    original_price = ""
    total_sales = ""

    # Combined accessibility summary like '券前¥54券后52总售12.7万+件'
    m_combo = re.search(r"券前[¥￥]([0-9.]+)\s*券后[¥￥]?([0-9.]+)", joined)
    if m_combo:
        original_price = f"¥{m_combo.group(1)}"
        price = f"¥{m_combo.group(2)}"
        price_note = "券后"
    else:
        price_note, price = _parse_price(texts)
        m_orig = re.search(r"券前[¥￥]([0-9.]+)", joined)
        if m_orig:
            original_price = f"¥{m_orig.group(1)}"

    m_total = re.search(r"((?:单品总售|总售|已拼)[0-9.]+万?\+?件?)", joined)
    if m_total:
        total_sales = m_total.group(1)

    momentum: list[str] = []
    for pat in (
        r"24小时内[0-9.]+万?\+?人拼单",
        r"近\d+天[0-9.]+万?\+?人浏览过",
        r"近\d+天[0-9.]+万?\+?人买过",
    ):
        for m in re.finditer(pat, joined):
            if m.group(0) not in momentum:
                momentum.append(m.group(0))

    coupons: list[str] = []
    for t in texts:
        if (
            any(k in t for k in ("平台券", "满返", "满减", "店铺券", "官方补贴"))
            and "¥" not in t
            and "畅销榜" not in t
            and len(t) <= 20
        ):
            if t not in coupons:
                coupons.append(t)

    rank_badge = ""
    for t in texts:
        if "畅销榜" in t or "热销榜" in t or "好评榜" in t or "榜第" in t or "第1名" in t or "第2名" in t or "第3名" in t:
            rank_badge = re.sub(r"^#\s*|\s*#\s*", " ", t).strip()
            break

    shop_hint = ""
    for t in texts:
        m_shop = re.match(r"^(.{2,24}?(?:旗舰店|专卖店|专营店|官方店|企业店|直营店|百货店|用品店|家居店|日用店|母婴店))(?:100%正品|官方)?$", t)
        if m_shop:
            shop_hint = m_shop.group(1)
            break

    return {
        "delisted": False,
        "title": title,
        "price_note": price_note,
        "price": price,
        "original_price": original_price,
        "total_sales": total_sales,
        "momentum": momentum,
        "coupons": coupons[:6],
        "rank_badge": rank_badge,
        "shop": shop_hint,
        "shop_age": "",
        "shop_total_sales": "",
    }


def parse_detail_middle(root: ET.Element) -> dict[str, Any]:
    """Parse scrolled middle section: review counts, brand summary, and shop card."""
    texts = _node_texts(root)
    joined = "\n".join(texts)

    review_count = ""
    m_rc = re.search(r"商品评价\(([^)]+)\)", joined)
    if m_rc:
        review_count = m_rc.group(1)

    shop_review_count = ""
    m_src = re.search(r"该商品所属店铺评价\(([^)]+)\)", joined)
    if m_src:
        shop_review_count = m_src.group(1)

    brand_review_count = ""
    m_brc = re.search(r"该商品所属品牌评价\(([^)]+)\)", joined)
    if m_brc:
        brand_review_count = m_brc.group(1)

    brand_sales = ""
    m_bs = re.search(r"品牌热销\s*([0-9.]+万?\+?)\s*件", joined)
    if m_bs:
        brand_sales = f"品牌热销{m_bs.group(1)}件"

    brand_good = ""
    m_bg = re.search(r"品牌好评\s*([0-9.]+万?\+?)\s*条", joined)
    if m_bg:
        brand_good = f"品牌好评{m_bg.group(1)}条"

    shop_name = ""
    shop_age = ""
    shop_total_sales = ""
    # Locate the shop card spatially aligned with '进店' (within +-120px vertically)
    jindian = _find_node(root, text="进店")
    if jindian:
        jy = jindian[1].center[1]
        near: list[tuple[int, int, str]] = []
        for el in root.iter("node"):
            t = clean_text(el.attrib.get("text"))
            if not t or t == "进店":
                continue
            b = Bounds.parse(el.attrib.get("bounds"))
            if b and abs(b.center[1] - jy) <= 120:
                near.append((b.y1, b.x1, t))
        near.sort()
        for _y, _x, w in near:
            if re.search(r"\d+年老店", w):
                shop_age = w
            elif "全店总售" in w or "总售" in w or "已拼" in w:
                shop_total_sales = w
            elif (
                not shop_name
                and 2 <= len(w) <= 28
                and not re.search(r"\(\d+\)$", w)
                and w not in ("品牌热销", "品牌好评", "查看全部")
            ):
                shop_name = w

    shop_tags: list[str] = []
    for t in texts:
        if (
            re.fullmatch(r"[\u4e00-\u9fa5A-Za-z]{2,8}\(\d+万?\+?\)", t)
            and "评价(" not in t
        ):
            if t not in shop_tags:
                shop_tags.append(t)

    return {
        "review_count": review_count,
        "shop_review_count": shop_review_count,
        "brand_review_count": brand_review_count,
        "brand_sales": brand_sales,
        "brand_good": brand_good,
        "shop": shop_name,
        "shop_age": shop_age,
        "shop_total_sales": shop_total_sales,
        "shop_tags": shop_tags[:8],
    }


def parse_sku_sheet(root: ET.Element) -> dict[str, Any]:
    """Strictly whitelisted SKU sheet parser.

    Explicitly ignores shipping addresses, recipient names, and phone numbers.
    Only extracts 30d/3d sales velocity, SKU pricing, and option groups/shares.
    """
    texts = _node_texts(root)
    joined = "\n".join(texts)

    recent_30d = ""
    m30 = re.search(r"近30天[^\n#]{2,16}买过", joined)
    if m30:
        recent_30d = m30.group(0).strip()

    recent_3d = ""
    m3 = re.search(r"3天内热销[0-9.]+万?\+?件", joined)
    if m3:
        recent_3d = m3.group(0).strip()

    sku_price = ""
    mp = re.search(r"(?:百亿补贴价|券后价|秒杀价|拼单价)[¥￥][0-9.]+", joined)
    if mp:
        sku_price = mp.group(0)

    # Extract spec group headers & option chips strictly below y >= 1350 (well below address bar)
    groups: list[dict[str, Any]] = []
    current_group: dict[str, Any] | None = None
    group_headers = {"款式", "套餐", "规格", "尺寸", "颜色", "颜色分类", "型号", "容量", "版本"}
    stop_headers = {"免费服务", "数量", "使用#先用后付，更换支付方式"}

    nodes_sorted: list[tuple[int, int, str]] = []
    for el in root.iter("node"):
        t = clean_text(el.attrib.get("text"))
        if not t or _PRIVATE_RE.search(t):
            continue
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 1350 or b.y1 > 2350:
            continue
        nodes_sorted.append((b.y1, b.x1, t))
    nodes_sorted.sort()

    seen_pos: set[tuple[int, str]] = set()
    for y, _x, t in nodes_sorted:
        if (y // 10, t) in seen_pos:
            continue
        seen_pos.add((y // 10, t))
        if t in stop_headers or t.startswith("0元下单") or t.startswith("立即"):
            break
        if t in group_headers:
            current_group = {"name": t, "options": []}
            groups.append(current_group)
            continue
        if current_group is not None:
            if re.fullmatch(r"\d+%人选择", t):
                if current_group["options"]:
                    current_group["options"][-1]["share"] = t
            elif len(t) <= 45 and not t.startswith("#"):
                current_group["options"].append({"label": t, "share": ""})

    flat_specs: list[str] = []
    for g in groups:
        for opt in g["options"]:
            label = f"{g['name']}：{opt['label']}"
            if opt["share"]:
                label += f"（{opt['share']}）"
            flat_specs.append(label)

    return {
        "recent_30d": recent_30d,
        "recent_3d_sales": recent_3d,
        "sku_price": sku_price,
        "sku_groups": groups,
        "specs": flat_specs[:30],
    }


def parse_review_tags(root: ET.Element) -> list[dict[str, Any]]:
    """Extract review filter tags and their counts from the PDD all-reviews sheet."""
    tags: list[dict[str, Any]] = []
    seen: set[str] = set()
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 280 or b.y1 > 1050:
            continue
        t = clean_text(el.attrib.get("text") or el.attrib.get("content-desc"))
        if not t or t in seen:
            continue
        m = re.fullmatch(r"([\u4e00-\u9fa5A-Za-z0-9]{2,12})(?:\(([^)]+)\))?", t)
        if not m:
            continue
        label = m.group(1)
        count = m.group(2) or ""
        if label in ("返回", "分享", "展开", "收起", "实拍", "头像", "问题反馈"):
            continue
        if not count and label not in ("最新", "全部"):
            continue
        seen.add(t)
        tags.append(
            {
                "raw": t,
                "label": label,
                "count": count,
                "bounds": [b.x1, b.y1, b.x2, b.y2],
            }
        )
    return tags


def parse_reviews_screen(root: ET.Element, *, tab: str = "全部") -> list[dict[str, Any]]:
    """Extract visible buyer review items from the PDD all-reviews RecyclerView."""
    # Collect positioned text nodes inside the scrollable review list (y between 290 and 2420)
    rows: list[tuple[int, int, str, str]] = []
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 300 or b.y2 > 2430:
            continue
        t = clean_text(el.attrib.get("text"))
        d = clean_text(el.attrib.get("content-desc"))
        if d == "头像":
            rows.append((b.y1, b.x1, "__AVATAR__", ""))
        elif t:
            rows.append((b.y1, b.x1, t, d))

    # Split into individual review blocks anchored by __AVATAR__
    blocks: list[list[tuple[int, int, str]]] = []
    current: list[tuple[int, int, str]] | None = None
    for y, x, t, _d in rows:
        if t == "__AVATAR__":
            if current is not None:
                blocks.append(current)
            current = []
        elif current is not None:
            current.append((y, x, t))
    if current is not None:
        blocks.append(current)

    reviews: list[dict[str, Any]] = []
    for block in blocks:
        spec = ""
        body_parts: list[str] = []
        buyer_badges: list[str] = []
        for idx, (_y, _x, t) in enumerate(block):
            if t in _REVIEW_NOISE:
                continue
            if re.fullmatch(r"\d+", t) or t.startswith("点赞") or t.startswith("评论"):
                continue
            if idx == 0 and len(t) <= 24:
                # Buyer nickname — skip storing personal nick to keep review records clean
                continue
            if any(k in t for k in ("款式：", "套餐：", "规格：", "尺寸：", "颜色：")):
                spec = re.sub(r"#\s*", "", t).strip()
                continue
            if re.search(r"(?:送达|拼单|会员|回头客|购买|追评)", t) and len(t) <= 18:
                buyer_badges.append(t)
                continue
            cleaned = strip_private(t)
            if len(cleaned) >= 8:
                body_parts.append(cleaned)

        text = " ".join(dict.fromkeys(body_parts)).strip()
        if len(text) < 8:
            continue
        reviews.append(
            {
                "tab": tab,
                "spec": spec,
                "text": text,
                "date": " / ".join(buyer_badges[:2]),
            }
        )
    return reviews


class PddMobileCollector:
    """High-level Pinduoduo mobile real-device collector."""

    def __init__(self, device: AdbDevice | None = None, *, log=None) -> None:
        self.dev = device or AdbDevice()
        self.log = log or (lambda msg: print(msg, flush=True))

    def _dismiss_harmless_popup(self, root: ET.Element) -> bool:
        """Close non-security promo overlays if a clear close button exists."""
        for desc in ("关闭弹窗", "关闭", "以后再说", "暂不升级", "放弃"):
            hit = _find_node(root, desc=desc, min_y=200, max_y=2300)
            if hit:
                _, b = hit
                # Only tap if it looks like a dialog close button (not top nav)
                if b.y1 > 280:
                    self.dev.tap(*b.center, pause=1.0)
                    return True
        return False

    def _open_search_page(self, keyword: str) -> ET.Element:
        uri = f"pinduoduo://{PDD_PACKAGE}/search_result.html?search_key={quote(keyword)}"
        self.dev.open_uri(uri, wait=random.uniform(4.2, 5.2))
        root = self.dev.dump_xml()
        self.dev.check_risk_gate(root)
        if self._dismiss_harmless_popup(root):
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        return root

    def _reveal_sort_bar(self, root: ET.Element, target: str) -> tuple[ET.Element, tuple[int, int] | None]:
        w, h = self.dev.screen_size()
        for _ in range(4):
            hit = _find_node(root, text=target, min_y=220, max_y=900)
            if hit:
                return root, hit[1].center
            self.dev.swipe(
                w // 2,
                int(h * 0.30),
                w // 2,
                int(h * 0.84),
                duration_ms=random.randint(480, 620),
                pause=random.uniform(1.6, 2.2),
            )
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        return root, None

    def collect_search_sort(
        self,
        keyword: str,
        *,
        sort: str = "综合",
        limit: int = 20,
        max_scrolls: int = 9,
        capture_thumbs: bool = True,
        reuse_current_page: bool = False,
    ) -> dict[str, Any]:
        self.dev.ensure_awake()
        _, h = self.dev.screen_size()
        self.log(f"[PDD搜索] 关键词「{keyword}」({sort}) ...")
        if reuse_current_page:
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        else:
            root = self._open_search_page(keyword)

        if sort == "销量":
            root, hit_xy = self._reveal_sort_bar(root, "销量")
            if not hit_xy and reuse_current_page:
                root = self._open_search_page(keyword)
                root, hit_xy = self._reveal_sort_bar(root, "销量")
            if not hit_xy:
                raise DeviceError("未在拼多多搜索页找到「销量」排序按钮")
            self.dev.tap(*hit_xy, pause=random.uniform(3.2, 4.2))
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)

        collected: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        stale_scrolls = 0

        for step in range(max_scrolls + 1):
            shot = self.dev.screencap() if capture_thumbs else None
            visible = parse_search_cards(root, screen_height=h, screenshot=shot)
            added_this_screen = 0
            for card in visible:
                dedup_key = hashlib.md5(
                    f"{card['title']}|{card['price']}|{card['is_ad']}".encode("utf-8")
                ).hexdigest()
                if dedup_key in seen_keys:
                    continue
                seen_keys.add(dedup_key)
                slot = len(collected) + 1
                organic_rank = (
                    None
                    if card["is_ad"]
                    else sum(1 for x in collected if not x["is_ad"]) + 1
                )
                card["slot"] = slot
                card["organic_rank"] = organic_rank
                card["own_shop_hint"] = bool(_OWN_SHOP_RE.search(card["title"]))
                collected.append(card)
                added_this_screen += 1
                if len(collected) >= limit:
                    break

            self.log(
                f"  第 {step + 1} 屏: 新增 {added_this_screen} 款，累计 {len(collected)}/{limit}"
            )
            if len(collected) >= limit:
                break
            if added_this_screen == 0:
                stale_scrolls += 1
                if stale_scrolls >= 2:
                    break
            else:
                stale_scrolls = 0

            if step < max_scrolls:
                self.dev.scroll_down(
                    ratio=random.uniform(0.42, 0.48),
                    duration_ms=random.randint(560, 680),
                    pause=random.uniform(2.2, 3.2),
                )
                root = self.dev.dump_xml()
                self.dev.check_risk_gate(root)

        return {
            "platform": "拼多多",
            "word": keyword,
            "sort": sort,
            "page": 1,
            "time": now_iso(),
            "device": self.dev.info(),
            "rows": collected,
        }

    def collect_search_pair(
        self,
        keyword: str,
        *,
        limit: int = 20,
        capture_thumbs: bool = True,
    ) -> dict[str, Any]:
        today = datetime.now(TZ).date().isoformat()
        normal = self.collect_search_sort(
            keyword, sort="综合", limit=limit, capture_thumbs=capture_thumbs, reuse_current_page=False
        )
        # Switch to 销量 in-place on the same search page to halve search launches
        time.sleep(random.uniform(3.5, 5.5))
        sales = self.collect_search_sort(
            keyword, sort="销量", limit=limit, capture_thumbs=capture_thumbs, reuse_current_page=True
        )
        self.dev.back(pause=random.uniform(1.2, 1.8))
        return {
            "platform": "拼多多",
            "day": today,
            "word": keyword,
            "time": now_iso(),
            "normal": normal,
            "sales": sales,
        }

    def collect_product_detail(
        self,
        goods_id: str,
        *,
        max_reviews: int = 18,
        include_negative: bool = True,
        include_sku: bool = True,
        capture_thumb: bool = True,
    ) -> dict[str, Any]:
        self.dev.ensure_awake()
        w, _ = self.dev.screen_size()
        uri = f"pinduoduo://{PDD_PACKAGE}/goods.html?goods_id={goods_id}"
        self.log(f"[PDD详情] 打开商品 goods_id={goods_id} ...")
        self.dev.open_uri(uri, wait=random.uniform(4.2, 5.2))

        top_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(top_xml)
        if self._dismiss_harmless_popup(top_xml):
            top_xml = self.dev.dump_xml()
            self.dev.check_risk_gate(top_xml)

        top = parse_detail_top(top_xml)
        if top.get("delisted"):
            self.log(
                f"  [已下架] goods_id={goods_id} ({top['shop'] or '店铺未知'} · {top['shop_total_sales'] or '-'})"
            )
            self.dev.back(pause=1.0)
            return {
                "kind": "watch",
                "platform": "拼多多",
                "id": str(goods_id),
                "url": f"https://mobile.yangkeduo.com/goods.html?goods_id={goods_id}",
                "time": now_iso(),
                "delisted": True,
                "missing": True,
                "title": "",
                "shop": top["shop"],
                "shop_age": top["shop_age"],
                "shop_total_sales": top["shop_total_sales"],
                "shop_tags": [],
                "price_note": "",
                "price": "",
                "original_price": "",
                "total_sales": "",
                "recent_3d_sales": "",
                "recent_30d": "",
                "metric": "",
                "scope": "拼多多前台观察值",
                "momentum": [],
                "coupons": [],
                "rank_badge": "",
                "review_count": "",
                "brand_sales": "",
                "brand_good": "",
                "specs": [],
                "sku_groups": [],
                "review_tags": [],
                "reviews": [],
                "thumb_b64": "",
                "limits": f"商品已下架（{top['shop'] or '拼多多'} {top['shop_total_sales']}）".strip(),
            }

        hero_b64 = ""
        if capture_thumb:
            shot = self.dev.screencap()
            hero_bytes = AdbDevice.crop_webp(shot, (0, 0, w, w), max_side=520)
            if hero_bytes:
                hero_b64 = base64.b64encode(hero_bytes).decode("ascii")

        # Optional SKU sheet read (STRICTLY read-only: open sheet -> dump -> immediately press Back)
        sku_info: dict[str, Any] = {
            "recent_30d": "",
            "recent_3d_sales": "",
            "sku_price": "",
            "sku_groups": [],
            "specs": [],
        }
        if include_sku:
            _, h = self.dev.screen_size()
            # Bottom-right primary trigger opens the SKU selector sheet (NOT direct checkout)
            self.dev.tap(int(w * 0.72), int(h * 0.94), pause=2.0)
            try:
                sku_xml = self.dev.dump_xml()
                self.dev.check_risk_gate(sku_xml)
                sku_info = parse_sku_sheet(sku_xml)
                self.log(
                    f"  SKU 速读: {sku_info['recent_30d'] or '-'} | {sku_info['recent_3d_sales'] or '-'} | {len(sku_info['specs'])} 项规格"
                )
            finally:
                # Always close SKU sheet safely
                self.dev.back(pause=1.2)

        # Scroll down to capture middle section (review count, brand summary, shop card)
        self.dev.scroll_down(ratio=0.46, duration_ms=460, pause=1.8)
        mid_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(mid_xml)
        mid = parse_detail_middle(mid_xml)

        # Open full reviews sheet BEFORE any further scroll so '查看全部' coordinates are fresh!
        review_tags: list[dict[str, Any]] = []
        reviews: list[dict[str, Any]] = []
        seen_reviews: set[str] = set()

        def _find_reviews_view_all(xml_root: ET.Element) -> tuple[int, int] | None:
            rev_header = _find_node(xml_root, text_prefix="商品评价(")
            if not rev_header:
                return None
            rev_y = rev_header[1].center[1]
            for el in xml_root.iter("node"):
                if clean_text(el.attrib.get("text")) == "查看全部":
                    b = Bounds.parse(el.attrib.get("bounds"))
                    if b and abs(b.center[1] - rev_y) < 110:
                        return b.center
            return None

        view_all_xy = _find_reviews_view_all(mid_xml)
        if not view_all_xy:
            # One extra small scroll in case reviews header was still just below fold
            self.dev.scroll_down(ratio=0.28, duration_ms=420, pause=1.5)
            mid_xml = self.dev.dump_xml()
            self.dev.check_risk_gate(mid_xml)
            mid2 = parse_detail_middle(mid_xml)
            for k, v in mid2.items():
                if v and not mid.get(k):
                    mid[k] = v
            view_all_xy = _find_reviews_view_all(mid_xml)

        if view_all_xy and max_reviews > 0:
            self.dev.tap(*view_all_xy, pause=2.4)
            try:
                rev_xml = self.dev.dump_xml()
                self.dev.check_risk_gate(rev_xml)
                # Expand tag cloud if '展开' exists
                expand_btn = _find_node(rev_xml, desc="展开", min_y=360, max_y=920) or _find_node(
                    rev_xml, text="展开", min_y=360, max_y=920
                )
                if expand_btn:
                    self.dev.tap(*expand_btn[1].center, pause=1.4)
                    rev_xml = self.dev.dump_xml()
                review_tags = parse_review_tags(rev_xml)
                self.log(
                    f"  评价标签 ({len(review_tags)}): "
                    + "、".join(t["raw"] for t in review_tags[:10])
                )

                def _harvest_tab(tab_name: str, quota: int, scrolls: int) -> None:
                    nonlocal rev_xml
                    got = 0
                    for s in range(scrolls + 1):
                        batch = parse_reviews_screen(rev_xml, tab=tab_name)
                        for item in batch:
                            fp = hashlib.md5(item["text"].encode("utf-8")).hexdigest()
                            if fp in seen_reviews:
                                continue
                            seen_reviews.add(fp)
                            reviews.append(item)
                            got += 1
                            if got >= quota or len(reviews) >= max_reviews:
                                return
                        if s < scrolls:
                            self.dev.scroll_down(
                                ratio=0.52,
                                duration_ms=random.randint(520, 640),
                                pause=random.uniform(1.8, 2.6),
                            )
                            rev_xml = self.dev.dump_xml()
                            self.dev.check_risk_gate(rev_xml)

                # Strictly harvest ONLY negative / neutral review tags (中差评 / 不满意) — never 最新 / 全部 / 好评
                _NEG_KEYWORDS = ("不满意", "差评", "中差评", "中评", "质量一般", "体验不好", "感觉不好", "不好用")
                neg_tags = (
                    [
                        t
                        for t in review_tags
                        if any(k in (t.get("label") or "") for k in _NEG_KEYWORDS)
                        and str(t.get("count") or "").strip() != "0"
                    ]
                    if include_negative
                    else []
                )
                if not neg_tags:
                    self.log("  未发现「不满意/中差评」标签，跳过评价采集（仅采中差评）")
                for idx_tag, neg_tag in enumerate(neg_tags):
                    if len(reviews) >= max_reviews:
                        break
                    if idx_tag > 0:
                        # Scroll back to top of reviews sheet to reveal tag cloud again
                        w2, h2 = self.dev.screen_size()
                        self.dev.swipe(w2 // 2, int(h2 * 0.35), w2 // 2, int(h2 * 0.85), duration_ms=420, pause=1.2)
                        self.dev.swipe(w2 // 2, int(h2 * 0.35), w2 // 2, int(h2 * 0.85), duration_ms=420, pause=1.2)
                        rev_xml = self.dev.dump_xml()
                        refreshed = parse_review_tags(rev_xml)
                        refreshed_match = next(
                            (t for t in refreshed if t["label"] == neg_tag["label"]), None
                        )
                        if not refreshed_match:
                            continue
                        neg_tag = refreshed_match
                    bx1, by1, bx2, by2 = neg_tag["bounds"]
                    self.dev.tap((bx1 + bx2) // 2, (by1 + by2) // 2, pause=2.0)
                    rev_xml = self.dev.dump_xml()
                    self.dev.check_risk_gate(rev_xml)
                    _harvest_tab(neg_tag["label"], quota=max_reviews - len(reviews), scrolls=4)
            finally:
                self.dev.back(pause=1.2)

        # If shop card wasn't visible before opening reviews, scroll down slightly now to grab it
        if not mid["shop"]:
            self.dev.scroll_down(ratio=0.32, duration_ms=420, pause=1.4)
            mid2 = parse_detail_middle(self.dev.dump_xml())
            for k, v in mid2.items():
                if v and not mid.get(k):
                    mid[k] = v

        # Exit detail page cleanly so stacked Fragments never accumulate
        self.dev.back(pause=1.0)

        shop_final = mid["shop"] or top["shop"]
        metric_parts = [
            p
            for p in (
                top["total_sales"],
                sku_info["recent_3d_sales"],
                sku_info["recent_30d"],
            )
            if p
        ]

        return {
            "kind": "watch",
            "platform": "拼多多",
            "id": str(goods_id),
            "url": f"https://mobile.yangkeduo.com/goods.html?goods_id={goods_id}",
            "time": now_iso(),
            "title": top["title"],
            "shop": shop_final,
            "shop_age": mid["shop_age"],
            "shop_total_sales": mid["shop_total_sales"],
            "shop_tags": mid["shop_tags"],
            "price_note": top["price_note"],
            "price": top["price"],
            "original_price": top["original_price"],
            "total_sales": top["total_sales"],
            "recent_3d_sales": sku_info["recent_3d_sales"],
            "recent_30d": sku_info["recent_30d"],
            "metric": " · ".join(metric_parts) or top["total_sales"],
            "scope": "拼多多前台观察值",
            "momentum": top["momentum"],
            "coupons": top["coupons"],
            "rank_badge": top["rank_badge"],
            "review_count": mid["review_count"],
            "brand_sales": mid["brand_sales"],
            "brand_good": mid["brand_good"],
            "specs": sku_info["specs"],
            "sku_groups": sku_info["sku_groups"],
            "review_tags": [
                {"label": t["label"], "count": t["count"], "raw": t["raw"]}
                for t in review_tags
            ],
            "reviews": reviews,
            "thumb_b64": hero_b64,
            "limits": f"中差评 {len(reviews)} 条 · 总评 {mid['review_count'] or '-'} · {len(sku_info['specs'])} 规格",
        }


def _save_run_artifacts(out_dir: Path, payload: dict[str, Any]) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    thumbs_dir = out_dir / "thumbs"
    thumbs_dir.mkdir(exist_ok=True)

    # Write stripped JSON (thumbs saved as separate .jpg files so JSON stays readable)
    def _strip_thumbs(obj: Any, prefix: str) -> Any:
        if isinstance(obj, dict):
            copy = {}
            for k, v in obj.items():
                if k == "thumb_b64" and isinstance(v, str) and v:
                    raw = base64.b64decode(v)
                    sha = hashlib.sha256(raw).hexdigest()[:12]
                    ext = "webp" if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP" else "jpg"
                    img_path = thumbs_dir / f"{prefix}_{sha}.{ext}"
                    img_path.write_bytes(raw)
                    copy["thumb_file"] = str(img_path.relative_to(out_dir))
                else:
                    copy[k] = _strip_thumbs(v, prefix)
            return copy
        if isinstance(obj, list):
            return [_strip_thumbs(x, f"{prefix}_{i}") for i, x in enumerate(obj, 1)]
        return obj

    clean_doc = _strip_thumbs(payload, "pdd")
    out_file = out_dir / "pdd_mobile_snapshot.json"
    out_file.write_text(json.dumps(clean_doc, ensure_ascii=False, indent=2), encoding="utf-8")
    return out_file


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="拼多多 App 真机 ADB 完整行业采集")
    parser.add_argument("--serial", default="", help="指定 ADB 设备序列号（默认自动选第一台）")
    parser.add_argument("--keywords", default="", help="逗号分隔的搜索关键词，例如 泡澡桶,折叠泡澡桶")
    parser.add_argument("--goods-ids", default="", help="逗号分隔的拼多多 goods_id")
    parser.add_argument(
        "--from-db",
        action="store_true",
        help="自动从行业库读取重点关注的拼多多竞品及核心词",
    )
    parser.add_argument("--limit", type=int, default=20, help="每个排序抓取前 N 条商品（默认 20）")
    parser.add_argument("--max-reviews", type=int, default=18, help="每个详情页抓取评价数上限")
    parser.add_argument("--no-sku", action="store_true", help="跳过 SKU 弹窗速读")
    parser.add_argument("--no-thumbs", action="store_true", help="不裁剪商品缩略图")
    parser.add_argument("--save-db", action="store_true", help="采集后直接写入后端行业数据库")
    parser.add_argument(
        "--out",
        default="",
        help="结果输出目录（默认 collector/runtime/mobile/pdd/<day>）",
    )
    args = parser.parse_args(argv)

    keywords = [k.strip() for k in args.keywords.split(",") if k.strip()]
    goods_ids = [g.strip() for g in args.goods_ids.split(",") if g.strip()]

    if args.from_db:
        repo_root = Path(__file__).resolve().parents[3]
        sys.path.insert(0, str(repo_root / "backend"))
        from app.industry_db import db as industry_db

        with industry_db() as c:
            if not goods_ids:
                rows = c.execute(
                    "select goods_id from products where platform='拼多多' and following and goods_id is not null order by id"
                ).fetchall()
                goods_ids = [str(r["goods_id"]) for r in rows]
            if not keywords:
                rows = c.execute(
                    "select term from keywords where platform='拼多多' and status='active' order by tier, id limit 5"
                ).fetchall()
                keywords = [r["term"] for r in rows] or ["泡澡桶"]

    if not keywords and not goods_ids:
        keywords = ["泡澡桶"]

    dev = AdbDevice(serial=args.serial or None)
    collector = PddMobileCollector(dev)

    today = datetime.now(TZ).date().isoformat()
    out_dir = (
        Path(args.out)
        if args.out
        else Path(__file__).resolve().parents[2] / "runtime" / "mobile" / "pdd" / today
    )

    searches: list[dict[str, Any]] = []
    details: list[dict[str, Any]] = []

    try:
        for i, kw in enumerate(keywords):
            if i > 0:
                time.sleep(random.uniform(2.5, 4.0))
            searches.append(
                collector.collect_search_pair(
                    kw, limit=args.limit, capture_thumbs=not args.no_thumbs
                )
            )

        for i, gid in enumerate(goods_ids):
            if i > 0 or searches:
                time.sleep(random.uniform(2.5, 4.0))
            details.append(
                collector.collect_product_detail(
                    gid,
                    max_reviews=args.max_reviews,
                    include_sku=not args.no_sku,
                    capture_thumb=not args.no_thumbs,
                )
            )
    except DeviceBlockedError as exc:
        print(f"\n[BLOCKED] {exc}", file=sys.stderr)
        return 10

    full_payload = {
        "day": today,
        "collected_at": now_iso(),
        "device": dev.info(),
        "searches": searches,
        "details": details,
    }
    saved_path = _save_run_artifacts(out_dir, full_payload)
    print(f"\n[已保存] {saved_path}")

    if args.save_db:
        repo_root = Path(__file__).resolve().parents[3]
        sys.path.insert(0, str(repo_root / "backend"))
        from app.industry_db import db as industry_db
        from app.pdd_mobile import save_pdd_product_detail, save_pdd_search_pair

        with industry_db() as c:
            for sdoc in searches:
                msg = save_pdd_search_pair(c, sdoc, datetime.now(TZ).date(), sdoc["word"])
                print(f"[入库·搜索] {sdoc['word']}: {msg}")
            for ddoc in details:
                state, msg = save_pdd_product_detail(c, ddoc, datetime.now(TZ).date())
                print(f"[入库·详情] goods_id={ddoc['id']} ({state}): {msg}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
