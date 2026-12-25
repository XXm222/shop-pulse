"""JD (京东 App com.jingdong.app.mall) real-device ADB collector.

Uses openapp.jdmobile:// deep links for instant Chinese keyword search and
direct SKU product detail inspection. Extracts full titles, self-operated /
logistics badges, subsidized prices & original prices, sales, positive review
rates, shop ratings & names, SKU variant lists, rank badges, buyer reviews,
and square WebP thumbnails.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import random
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

from PIL import Image

from .adb_device import AdbDevice, Bounds, DeviceError

TZ = ZoneInfo("Asia/Shanghai")
JD_PACKAGE = "com.jingdong.app.mall"

_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.I)
_PRIVATE_RE = re.compile(
    r"(?:1[3-9]\d[\d*]{4}\d{4}|(?:省|市|区|县).{2,20}(?:路|街|幢|栋|单元|号|室)|收货地址)"
)


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _clean(text: str | None) -> str:
    if not text:
        return ""
    s = re.sub(r"[\u200b-\u200f\ufeff\ue000-\uf8ff]+", "", text)
    return re.sub(r"\s+", " ", s).strip()


def _find_node(
    root: ET.Element,
    *,
    text: str | None = None,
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
        t = _clean(el.attrib.get("text"))
        d = _clean(el.attrib.get("content-desc"))
        if text is not None and t == text:
            return el, b
        if desc is not None and d == desc:
            return el, b
    return None


def parse_jd_search_cards(
    root: ET.Element,
    *,
    screen_width: int = 1200,
    screen_height: int = 2670,
    screenshot: Image.Image | None = None,
) -> list[dict[str, Any]]:
    """Parse list-view JD App product search cards from XML."""
    cards: list[dict[str, Any]] = []
    seen_bounds: set[tuple[int, int, int, int]] = set()

    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.width < int(screen_width * 0.85) or not (260 <= b.height <= 680):
            continue
        if b.y1 < 500 or b.y1 > screen_height - 200:
            continue
        bkey = (b.x1, b.y1, b.x2, b.y2)
        if bkey in seen_bounds:
            continue

        card_desc = _clean(el.attrib.get("content-desc"))
        if not card_desc:
            for ch in el:
                cd = _clean(ch.attrib.get("content-desc"))
                if cd and len(cd) >= 10:
                    card_desc = cd
                    break
        texts: list[str] = []
        for ch in el.iter("node"):
            t = _clean(ch.attrib.get("text"))
            if t and t not in texts:
                texts.append(t)
        if not texts:
            continue

        # Must contain a price node starting with ¥
        prices = [t for t in texts if re.fullmatch(r"[¥￥][0-9]+(?:\.[0-9]{1,2})?", t)]
        if not prices:
            continue
        price = prices[0].replace("￥", "¥")
        original_price = prices[1].replace("￥", "¥") if len(prices) > 1 else ""

        # Title is typically the longest text line near the top of the card
        title = ""
        for t in texts:
            if (
                len(t) >= 10
                and not t.startswith(("¥", "￥", "已售", "全网热销"))
                and not t.endswith(("旗舰店", "专卖店", "专营店", "自营店", "好评"))
                and "“" not in t
            ):
                title = t
                break
        if not title:
            continue

        price_note = ""
        for note_kw in ("补贴到手价", "新人到手价", "全网低价", "秒杀价", "到手价", "券后价", "百亿补贴"):
            if note_kw in texts:
                price_note = note_kw
                break

        sales = ""
        positive_rate = ""
        shop = ""
        shop_score = ""
        rank_badge = ""
        tags: list[str] = []

        if card_desc.startswith("自营,"):
            tags.append("自营")
        elif card_desc.startswith("京东物流,"):
            tags.append("京东物流")

        for t in texts:
            if re.search(r"(?:已售|全网热销)[0-9.]+万?\+?", t) and not sales:
                sales = t
            elif re.fullmatch(r"\d+(?:\.\d+)?%好评", t):
                positive_rate = t
            elif re.fullmatch(r"\d\.\d分", t):
                shop_score = t
            elif "榜第" in t or "热卖榜" in t:
                rank_badge = t
            elif (
                re.search(r"(?:旗舰店|专卖店|专营店|官方店|自营店|超市|京东自营)$", t)
                and len(t) <= 28
            ):
                shop = t
            elif t in ("明日12点达", "明日达", "今日达", "先享后付", "免费上门退换", "6期免息", "焕新补贴"):
                if t not in tags:
                    tags.append(t)

        if positive_rate:
            tags.append(positive_rate)
        if rank_badge:
            tags.insert(0, rank_badge)

        is_ad = any(t == "广告" for t in texts) or "广告" in card_desc[:10]

        thumb_b64 = ""
        if screenshot is not None:
            # JD list view places the square product photo on the left side of the row
            img_side = min(int(screen_width * 0.39), b.height - 20)
            if img_side >= 180 and b.y1 + img_side <= screen_height:
                raw = AdbDevice.crop_webp(
                    screenshot, (b.x1 + 4, b.y1 + 10, b.x1 + 4 + img_side, b.y1 + 10 + img_side)
                )
                if raw:
                    thumb_b64 = base64.b64encode(raw).decode("ascii")

        seen_bounds.add(bkey)
        cards.append(
            {
                "title": title,
                "shop": shop,
                "shop_score": shop_score,
                "is_ad": is_ad,
                "price_note": price_note,
                "price": price,
                "original_price": original_price,
                "sales": sales,
                "positive_rate": positive_rate,
                "fav": "",
                "tags": tags[:6],
                "bounds": [b.x1, b.y1, b.x2, b.y2],
                "thumb_b64": thumb_b64,
            }
        )

    cards.sort(key=lambda c: (c["bounds"][1], -len(c["tags"])))
    deduped: list[dict[str, Any]] = []
    seen_tp: set[tuple[str, str]] = set()
    for c in cards:
        k = (c["title"], c["price"])
        if k in seen_tp:
            continue
        seen_tp.add(k)
        deduped.append(c)
    return deduped


def parse_jd_detail(
    top_root: ET.Element,
    mid_root: ET.Element | None = None,
) -> dict[str, Any]:
    """Parse JD mobile product detail XML (hero + scrolled reviews/specs)."""
    def _texts(root: ET.Element | None) -> list[str]:
        if root is None:
            return []
        seen: set[str] = set()
        out: list[str] = []
        for el in root.iter("node"):
            for attr in ("content-desc", "text"):
                v = _clean(el.attrib.get(attr))
                if v and v not in seen:
                    seen.add(v)
                    out.append(v)
        return out

    top_t = _texts(top_root)
    mid_t = _texts(mid_root)
    all_t = top_t + [x for x in mid_t if x not in top_t]
    joined = "\n".join(all_t)

    if any(k in joined for k in ("商品已下柜", "商品已下架", "抱歉，该商品已下架")):
        return {"delisted": True, "title": "", "price": "", "total_sales": "", "specs": [], "reviews": []}

    price = ""
    price_note = ""
    original_price = ""
    # e.g. '99元，补贴到手价，104.21元'
    m_p = re.search(
        r"([0-9]+(?:\.[0-9]{1,2})?)元[，,]\s*([^，,\n]{2,10})[，,]\s*([0-9]+(?:\.[0-9]{1,2})?)元",
        joined,
    )
    if m_p:
        price = f"¥{m_p.group(1)}"
        price_note = m_p.group(2).strip()
        original_price = f"¥{m_p.group(3)}"
    else:
        m_p2 = re.search(r"[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)", joined)
        if m_p2:
            price = f"¥{m_p2.group(1)}"

    sales = ""
    m_s = re.search(r"(?:已售|全网热销)[0-9.]+万?\+?", joined)
    if m_s:
        sales = m_s.group(0)

    title = ""
    for t in all_t:
        if (
            len(t) >= 14
            and not t.startswith(("款式", "已选中款式"))
            and not any(
                k in t
                for k in (
                    "配送",
                    "送达",
                    "运费",
                    "正在充电",
                    "正在使用",
                    "位置信息",
                    "商家接单",
                    "PLUS会员",
                    "赞不绝口",
                    "大促活动",
                    "开箱测评",
                )
            )
            and not _PRIVATE_RE.search(t)
            and "。" not in t
            and "，" not in t
        ):
            title = re.sub(r"^京东自有品牌", "", t).strip()
            break

    specs: list[str] = []
    for t in top_t:
        m_sku = re.match(r"^(?:已选中)?款式\s+(.+)$", t)
        if m_sku and m_sku.group(1) not in specs:
            specs.append(m_sku.group(1))
        elif re.fullmatch(r"共\d+款", t) and t not in specs:
            specs.append(t)

    rank_badge = ""
    shop_age = ""
    review_count = ""
    good_rate = ""
    for t in all_t:
        if ("热卖榜" in t or "榜·第" in t) and not rank_badge:
            rank_badge = t
        elif re.fullmatch(r"\d+年老店", t):
            shop_age = t
        elif "买家赞不绝口" in t or re.search(r"\d+%好评", t):
            good_rate = t

    for idx, t in enumerate(mid_t):
        if t == "买家评价" and idx + 1 < len(mid_t):
            review_count = mid_t[idx + 1]
            break

    # Never scrape featured positive preview reviews from the product detail screen;
    # reviews are harvested exclusively from 「差评」/「中评」 tabs inside 买家评价.
    return {
        "delisted": False,
        "title": title,
        "shop": "",
        "shop_age": shop_age,
        "price_note": price_note,
        "price": price,
        "original_price": original_price,
        "total_sales": sales,
        "rank_badge": rank_badge,
        "review_count": review_count,
        "good_rate": good_rate,
        "specs": specs[:20],
        "reviews": [],
    }


_JD_REV_CHROME_RE = re.compile(
    r"^(?:全部|好评|中评|差评|追评|图/视频|回头客|最新|按最新排序|当前商品|京东鼓励真实|评价反馈|"
    r"plus会员|购物达人|超赞|点踩|提问|看问答|第\d+个图片|支持送礼物|一键送礼|配送|明日达|包邮|京东物流|"
    r"送货上门|免费上门退换|上门换新|系统默认好评|此用户没有填写评价|该用户未填写评价|商家回复|商家[:：]|"
    r"此类评价较少|超\d+%买家|AI总结|划重点)"
)
_JD_BANNER_SUBSTRS = (
    "此类评价较少",
    "买家赞不绝口",
    "买家给了好评",
    "绝大多数用户",
    "多数买家",
    "免基础运费",
    "正在充电",
    "正在使用",
    "商家接单",
    "京东自有品牌",
)
_JD_QA_LINE_RE = re.compile(r"^[^，。\s]{1,10}\*{2,}[^，。\s]{0,6}[:：]")


def parse_jd_reviews_screen(
    root: ET.Element, *, tab: str = "差评", screen_width: int = 1200
) -> list[dict[str, Any]]:
    """Parse negative/neutral reviews per card container from JD App all-reviews screen.

    Each real JD review card in the active 差评/中评 list is a full-width container holding
    its own '已购 ...' spec, date, and review body. Parsing strictly inside each card subtree
    prevents underlying product-detail praise previews or top disclaimer banners from leaking in.
    """
    parent_map = {child: parent for parent in root.iter() for child in parent}

    # Find every visible '已购 ...' spec node inside the active review list
    card_roots: list[tuple[int, ET.Element]] = []
    seen_cards: set[int] = set()
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 620 or b.y2 > 2520 or b.x1 < 0 or b.x2 > screen_width:
            continue
        val = _clean(el.attrib.get("text") or el.attrib.get("content-desc"))
        if not val.startswith("已购"):
            continue
        # Walk up to the enclosing review card container (full-width row >= 85% screen width, height 180..1800)
        card_el: ET.Element | None = None
        cur = parent_map.get(el)
        for _ in range(5):
            if cur is None:
                break
            cb = Bounds.parse(cur.attrib.get("bounds"))
            if cb and cb.width >= int(screen_width * 0.85) and 180 <= cb.height <= 1900:
                card_el = cur
                # Keep walking one more level only if it's still a tight single card (not the whole GridView)
                nxt = parent_map.get(cur)
                nxt_b = Bounds.parse(nxt.attrib.get("bounds")) if nxt is not None else None
                if (
                    nxt is not None
                    and nxt_b
                    and nxt.attrib.get("class", "").split(".")[-1] not in ("GridView", "RecyclerView", "ListView")
                    and nxt_b.height <= 1900
                    and nxt_b.height - cb.height < 260
                ):
                    cur = nxt
                    continue
                break
            cur = parent_map.get(cur)
        if card_el is None:
            card_el = parent_map.get(el) or root
        cid = id(card_el)
        if cid not in seen_cards:
            seen_cards.add(cid)
            card_roots.append((b.y1, card_el))

    reviews: list[dict[str, Any]] = []
    seen_texts: set[str] = set()
    for _y, card in sorted(card_roots, key=lambda x: x[0]):
        spec = ""
        dt = ""
        body_parts: list[str] = []
        for el in card.iter("node"):
            b = Bounds.parse(el.attrib.get("bounds"))
            if not b or b.y1 < 620 or b.y2 > 2520 or b.x1 < 0 or b.x2 > screen_width:
                continue
            t = _clean(el.attrib.get("text"))
            d = _clean(el.attrib.get("content-desc"))
            val = t or d
            if not val or _PRIVATE_RE.search(val):
                continue
            if val.startswith("已购") and not spec:
                spec = re.sub(r"^已购\s*", "", val).strip()
            elif re.fullmatch(r"(?:\d{4}-)?\d{2}-\d{2}", val) and not dt:
                dt = val
            elif (
                len(val) >= 8
                and not _JD_REV_CHROME_RE.search(val)
                and not _JD_QA_LINE_RE.match(val)
                and "默认好评" not in val
                and not val.endswith("图片")
                and not any(k in val for k in _JD_BANNER_SUBSTRS)
                and ((t and d and t == d) or b.width >= 500)
            ):
                if val not in body_parts:
                    body_parts.append(val)
        if not body_parts:
            continue
        text = " ".join(body_parts).strip()
        if text in seen_texts:
            continue
        seen_texts.add(text)
        reviews.append({"tab": tab, "spec": spec, "text": text, "date": dt})
    return reviews


class JdMobileCollector:
    """High-level JD App (com.jingdong.app.mall) mobile collector."""

    def __init__(self, device: AdbDevice | None = None, *, log=None) -> None:
        self.dev = device or AdbDevice()
        self.log = log or (lambda msg: print(msg, flush=True))

    def _open_search_page(self, keyword: str) -> ET.Element:
        params = quote(
            json.dumps(
                {
                    "category": "jump",
                    "des": "productList",
                    "keyWord": keyword,
                    "from": "search",
                },
                ensure_ascii=False,
            )
        )
        uri = f"openapp.jdmobile://virtual?params={params}"
        self.dev.open_uri(uri, wait=random.uniform(5.0, 6.2))
        root = self.dev.dump_xml()
        self.dev.check_risk_gate(root)
        return root

    def _reveal_sort_bar(self, root: ET.Element, target: str) -> tuple[ET.Element, tuple[int, int] | None]:
        w, h = self.dev.screen_size()
        for _ in range(3):
            hit = _find_node(root, text=target, min_y=220, max_y=1450) or _find_node(
                root, desc=target, min_y=220, max_y=1450
            )
            if hit:
                return root, hit[1].center
            # Gently scroll back up to reveal the sticky sort bar without re-firing a deep link
            self.dev.swipe(
                w // 2,
                int(h * 0.30),
                w // 2,
                int(h * 0.80),
                duration_ms=random.randint(520, 680),
                pause=random.uniform(1.8, 2.5),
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
        max_scrolls: int = 10,
        capture_thumbs: bool = True,
        reuse_current_page: bool = False,
    ) -> dict[str, Any]:
        self.dev.ensure_awake()
        w, h = self.dev.screen_size()
        self.log(f"[京东搜索] 关键词「{keyword}」({sort}) ...")
        if reuse_current_page:
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        else:
            root = self._open_search_page(keyword)

        if sort == "销量":
            root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy and reuse_current_page:
                # Fallback once: reload search page if sticky sort bar didn't reappear
                self.dev.back(pause=random.uniform(1.5, 2.2))
                root = self._open_search_page(keyword)
                root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy:
                raise DeviceError("未在京东搜索页找到「销量」排序按钮")
            self.dev.tap(*sales_xy, pause=random.uniform(4.0, 5.2))
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)

        collected: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        stale = 0

        for step in range(max_scrolls + 1):
            shot = self.dev.screencap() if capture_thumbs else None
            visible = parse_jd_search_cards(
                root, screen_width=w, screen_height=h, screenshot=shot
            )
            added = 0
            for card in visible:
                dedup_key = hashlib.md5(
                    f"{card['title']}|{card['price']}|{card['shop']}".encode("utf-8")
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
                card["own_shop_hint"] = bool(
                    _OWN_SHOP_RE.search(card["title"] + " " + card["shop"])
                )
                collected.append(card)
                added += 1
                if len(collected) >= limit:
                    break

            self.log(f"  第 {step + 1} 屏: 新增 {added} 款，累计 {len(collected)}/{limit}")
            if len(collected) >= limit:
                break
            if added == 0:
                stale += 1
                if stale >= 2:
                    break
            else:
                stale = 0

            if step < max_scrolls:
                self.dev.scroll_down(
                    ratio=random.uniform(0.46, 0.54),
                    duration_ms=random.randint(620, 760),
                    pause=random.uniform(2.8, 4.2),
                )
                root = self.dev.dump_xml()
                self.dev.check_risk_gate(root)

        return {
            "platform": "京东",
            "word": keyword,
            "sort": sort,
            "page": 1,
            "time": _now_iso(),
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
        # Stay on the same search page and switch to 销量 in-place (cuts JD deep-link launches in half!)
        time.sleep(random.uniform(4.0, 6.5))
        sales = self.collect_search_sort(
            keyword, sort="销量", limit=limit, capture_thumbs=capture_thumbs, reuse_current_page=True
        )
        self.dev.back(pause=random.uniform(1.5, 2.2))
        return {
            "platform": "京东",
            "day": today,
            "word": keyword,
            "time": _now_iso(),
            "normal": normal,
            "sales": sales,
        }

    def _find_jd_review_chip(self, root: ET.Element, label: str) -> tuple[int, int] | None:
        for el in root.iter("node"):
            b = Bounds.parse(el.attrib.get("bounds"))
            if not b or b.y1 < 260 or b.y2 > 820:
                continue
            for attr in ("content-desc", "text"):
                v = _clean(el.attrib.get(attr))
                if v and (v == label or v.startswith(label)):
                    # Skip chip if count is explicitly 0 (e.g. '差评 0' or '差评0')
                    rest = v[len(label) :].strip()
                    if rest == "0":
                        return None
                    return b.center
        return None

    def collect_product_detail(
        self,
        goods_id: str,
        *,
        max_reviews: int = 16,
        capture_thumb: bool = True,
    ) -> dict[str, Any]:
        self.dev.ensure_awake()
        w, _ = self.dev.screen_size()
        params = quote(
            json.dumps(
                {
                    "category": "jump",
                    "des": "productDetail",
                    "skuId": str(goods_id),
                    "sourceType": "M_sourceFrom",
                    "sourceValue": "detail",
                }
            )
        )
        uri = f"openapp.jdmobile://virtual?params={params}"
        self.log(f"[京东详情] 打开商品 skuId={goods_id} ...")
        self.dev.open_uri(uri, wait=random.uniform(5.0, 6.5))

        top_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(top_xml)

        hero_b64 = ""
        if capture_thumb:
            shot = self.dev.screencap()
            raw = AdbDevice.crop_webp(shot, (0, 0, w, w), max_side=520)
            if raw:
                hero_b64 = base64.b64encode(raw).decode("ascii")

        self.dev.scroll_down(
            ratio=0.50,
            duration_ms=random.randint(600, 740),
            pause=random.uniform(2.8, 4.0),
        )
        mid_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(mid_xml)
        parsed = parse_jd_detail(top_xml, mid_xml)

        if parsed.get("delisted"):
            self.dev.back(pause=random.uniform(1.5, 2.2))
            return {
                "kind": "watch",
                "platform": "京东",
                "id": str(goods_id),
                "url": f"https://item.jd.com/{goods_id}.html",
                "time": _now_iso(),
                "delisted": True,
                "missing": True,
                "limits": "商品已下架",
                **parsed,
            }

        # Open 买家评价 and harvest ONLY 差评 / 中评 (conservative JD pacing)
        reviews: list[dict[str, Any]] = []
        seen_fp: set[str] = set()
        if max_reviews > 0:
            rev_entry = _find_node(mid_xml, text="买家评价", min_y=200, max_y=2350) or _find_node(
                mid_xml, desc="买家评价", min_y=200, max_y=2350
            )
            if not rev_entry:
                self.dev.scroll_down(
                    ratio=0.45,
                    duration_ms=random.randint(600, 720),
                    pause=random.uniform(2.4, 3.4),
                )
                mid_xml2 = self.dev.dump_xml()
                self.dev.check_risk_gate(mid_xml2)
                rev_entry = _find_node(mid_xml2, text="买家评价", min_y=200, max_y=2350) or _find_node(
                    mid_xml2, desc="买家评价", min_y=200, max_y=2350
                )
            if rev_entry:
                self.dev.tap(*rev_entry[1].center, pause=random.uniform(3.2, 4.2))
                try:
                    rev_xml = self.dev.dump_xml()
                    self.dev.check_risk_gate(rev_xml)
                    for tab_label in ("差评", "中评"):
                        if len(reviews) >= max_reviews:
                            break
                        chip_xy = self._find_jd_review_chip(rev_xml, tab_label)
                        if not chip_xy:
                            continue
                        self.dev.tap(*chip_xy, pause=random.uniform(2.8, 3.8))
                        for s in range(3):
                            cur_xml = self.dev.dump_xml()
                            self.dev.check_risk_gate(cur_xml)
                            batch = parse_jd_reviews_screen(cur_xml, tab=tab_label, screen_width=w)
                            for item in batch:
                                fp = hashlib.md5(item["text"].encode("utf-8")).hexdigest()
                                if fp in seen_fp:
                                    continue
                                seen_fp.add(fp)
                                reviews.append(item)
                                if len(reviews) >= max_reviews:
                                    break
                            if len(reviews) >= max_reviews or s >= 2:
                                break
                            self.dev.scroll_down(
                                ratio=0.52,
                                duration_ms=random.randint(620, 740),
                                pause=random.uniform(2.4, 3.4),
                            )
                        # Scroll back up briefly before switching to the second tab so filter chips stay visible
                        if tab_label == "差评" and len(reviews) < max_reviews:
                            _, h = self.dev.screen_size()
                            self.dev.swipe(
                                w // 2,
                                int(h * 0.30),
                                w // 2,
                                int(h * 0.85),
                                duration_ms=520,
                                pause=random.uniform(1.6, 2.2),
                            )
                            rev_xml = self.dev.dump_xml()
                            self.dev.check_risk_gate(rev_xml)
                finally:
                    self.dev.back(pause=random.uniform(1.5, 2.2))

        parsed["reviews"] = reviews
        self.dev.back(pause=random.uniform(1.5, 2.2))

        metric_parts = [p for p in (parsed["total_sales"], parsed["good_rate"], parsed["rank_badge"]) if p]
        return {
            "kind": "watch",
            "platform": "京东",
            "id": str(goods_id),
            "url": f"https://item.jd.com/{goods_id}.html",
            "time": _now_iso(),
            "scope": "京东手机前台观察值",
            "metric": " · ".join(metric_parts) or parsed["total_sales"],
            "thumb_b64": hero_b64,
            "limits": f"中差评 {len(reviews)} 条 · 评 {parsed['review_count'] or '-'} · {len(parsed['specs'])} 规格",
            **parsed,
        }
