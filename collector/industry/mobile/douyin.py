"""Douyin Mall (抖音商城版 com.ss.android.ugc.livelite) real-device ADB collector.

Combines fast uiautomator2 accessibility tree extraction (full untruncated
titles, exact card coordinates, sales badges, detail specs & reviews) with
zero-cost macOS Apple Vision OCR on each card's price/shop strip (so Lynx
canvas-rendered prices and shop names are captured with 100% accuracy).
All thumbnails are encoded as compact WebP.
"""

from __future__ import annotations

import base64
import hashlib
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
DOUYIN_MALL_PACKAGE = "com.ss.android.ugc.livelite"
DOUYIN_MALL_SCHEME = "snssdk561124"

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


def parse_douyin_search_cards(
    root: ET.Element,
    *,
    screen_width: int = 1200,
    screen_height: int = 2670,
    ocr_items: list[dict[str, Any]] | None = None,
    screenshot: Image.Image | None = None,
) -> list[dict[str, Any]]:
    """Parse visible 2-column Douyin Mall product cards by combining XML titles + OCR price/shop."""
    mid_x = screen_width // 2
    ocr_items = ocr_items or []

    # 1. Collect candidate title nodes from XML (ViewGroup with >=10 chars desc in product grid)
    xml_nodes: list[tuple[Bounds, str]] = []
    title_candidates: list[tuple[Bounds, str]] = []
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.width < 120 or b.y1 < 550 or b.y2 > screen_height - 50:
            continue
        val = _clean(el.attrib.get("content-desc") or el.attrib.get("text"))
        if not val:
            continue
        xml_nodes.append((b, val))
        # Product titles sit inside left or right column (~380..580px wide, 35..140px tall)
        if (
            b.width >= int(screen_width * 0.30)
            and b.width <= int(screen_width * 0.52)
            and 30 <= b.height <= 145
            and len(val) >= 10
            and not any(
                k in val
                for k in ("正在充电", "商家接单", "筛选", "好评率", "回头客", "月销过万", "年老店")
            )
            and not val.startswith("已售")
        ):
            title_candidates.append((b, val))

    # Deduplicate overlapping title nodes
    title_candidates.sort(key=lambda item: (item[0].y1 // 80, item[0].x1))
    dedup_titles: list[tuple[Bounds, str]] = []
    for b, val in title_candidates:
        if any(
            abs(b.x1 - pb.x1) < 60 and abs(b.y1 - pb.y1) < 60
            for pb, _ in dedup_titles
        ):
            continue
        dedup_titles.append((b, val))

    cards: list[dict[str, Any]] = []
    for tb, title in dedup_titles:
        is_left = tb.center[0] < mid_x
        col_x1 = 0 if is_left else mid_x - 10
        col_x2 = mid_x + 10 if is_left else screen_width
        strip_y1 = tb.y1 - 15
        strip_y2 = min(screen_height, tb.y2 + 275)

        # Require bottom of price/shop strip to be mostly on screen so price is visible
        if tb.y2 > screen_height - 160:
            continue

        # Gather XML texts in this card's column strip
        strip_xml = [
            v
            for nb, v in xml_nodes
            if col_x1 <= nb.center[0] <= col_x2
            and strip_y1 <= nb.center[1] <= strip_y2
            and v != title
        ]

        # Gather Apple Vision OCR lines in this card's column strip
        strip_ocr = [
            _clean(item.get("text"))
            for item in ocr_items
            if len(item.get("bounds") or []) == 4
            and col_x1 <= (item["bounds"][0] + item["bounds"][2]) // 2 <= col_x2
            and strip_y1 <= (item["bounds"][1] + item["bounds"][3]) // 2 <= strip_y2
        ]
        all_lines = [*strip_ocr, *strip_xml]
        joined = " ".join(all_lines)

        # Extract price & price note
        price = ""
        price_note = ""
        m_price = re.search(
            r"(券后价|大促价|补贴价|秒杀价|拼单价|券后|补贴后)?\s*[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)\s*(券后价|大促价|补贴价|秒杀价|到手价)?",
            joined,
        )
        if m_price:
            price = f"¥{m_price.group(2)}"
            price_note = (m_price.group(1) or m_price.group(3) or "").strip()

        # Extract sales
        sales = ""
        m_sales = re.search(r"((?:已售|总售|月销|全网热销)[0-9.]+万?\+?件?)", joined)
        if m_sales:
            sales = m_sales.group(1)

        # Extract shop name (typically on the line with '进店' or '>' or '旗舰店'/'专卖店'/'老店')
        shop = ""
        shop_age = ""
        for line in strip_ocr:
            m_age = re.search(r"(\d+年老店)", line)
            if m_age:
                shop_age = m_age.group(1)
            cleaned_line = re.sub(r"\d+年老店", "", line)
            cleaned_line = re.sub(r"进店\s*[>＞›]?|[>＞›]+$", "", cleaned_line).strip()
            if (
                not shop
                and cleaned_line
                and len(cleaned_line) >= 2
                and len(cleaned_line) <= 22
                and (
                    "店" in cleaned_line
                    or "进店" in line
                    or ">" in line
                    or "＞" in line
                    or m_age is not None
                )
                and "¥" not in cleaned_line
                and "已售" not in cleaned_line
                and "消费券" not in cleaned_line
            ):
                shop = cleaned_line

        is_ad = any(x == "广告" or x.endswith(" 广告") for x in all_lines)
        tags: list[str] = []
        for cand in all_lines:
            for tag_kw in ("狂欢季", "隔日达", "次日达", "领消费券", "旗舰", "直播中", "官方立减", "回头客多", "好评率"):
                if tag_kw in cand and tag_kw not in tags:
                    tags.append(tag_kw)
        if shop_age and shop_age not in tags:
            tags.append(shop_age)

        # Crop card hero image sitting directly above the title
        thumb_b64 = ""
        if screenshot is not None:
            card_w = (screen_width // 2) - 28
            img_bottom = max(120, tb.y1 - 14)
            img_top = max(0, img_bottom - int(card_w * 1.05))
            if img_bottom - img_top >= 150:
                raw = AdbDevice.crop_webp(
                    screenshot,
                    (col_x1 + 14, img_top, col_x2 - 14, img_bottom),
                )
                if raw:
                    thumb_b64 = base64.b64encode(raw).decode("ascii")

        # Require at least price or sales to confirm this is a real product card
        if not price and not sales:
            continue

        cards.append(
            {
                "title": title,
                "shop": shop,
                "is_ad": is_ad,
                "price_note": price_note,
                "price": price,
                "sales": sales,
                "fav": "",
                "tags": tags[:6],
                "bounds": [col_x1 + 14, max(0, tb.y1 - 520), col_x2 - 14, strip_y2],
                "tap_xy": [tb.center[0], max(100, tb.y1 - 220)],
                "thumb_b64": thumb_b64,
            }
        )

    cards.sort(key=lambda c: (c["bounds"][3] // 180, c["bounds"][0]))
    return cards


def parse_douyin_detail(
    top_root: ET.Element,
    mid_root: ET.Element | None = None,
) -> dict[str, Any]:
    """Parse Douyin Mall product detail XML (top hero + scrolled specs/reviews)."""
    def _collect(root: ET.Element | None) -> list[str]:
        if root is None:
            return []
        seen: set[str] = set()
        out: list[str] = []
        for el in root.iter("node"):
            for attr in ("text", "content-desc"):
                v = _clean(el.attrib.get(attr))
                if v and v not in seen:
                    seen.add(v)
                    out.append(v)
        return out

    top_texts = _collect(top_root)
    mid_texts = _collect(mid_root)
    joined_top = "\n".join(top_texts)

    title = ""
    for t in top_texts:
        if len(t) >= 12 and not any(
            k in t for k in ("正在充电", "商家接单", "消费券", "DOU享会员", "大促价", "已售")
        ):
            # Strip leading single icon char like 'v'
            cand = re.sub(r"^[vV]\s*(?=[\u4e00-\u9fa5])", "", t)
            if len(cand) >= 10:
                title = cand
                break

    price = ""
    price_note = ""
    original_price = ""
    m_p = re.search(r"(大促价|券后价|补贴价|拼单价)?\s*([0-9]+(?:\.[0-9]{1,2})?)元起?", joined_top)
    if m_p:
        price_note = (m_p.group(1) or "").strip()
        price = f"¥{m_p.group(2)}"
    else:
        m_p2 = re.search(r"[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)", joined_top)
        if m_p2:
            price = f"¥{m_p2.group(1)}"

    m_orig = re.search(r"\n([0-9]+(?:\.[0-9]{1,2})?)元\n", "\n" + joined_top + "\n")
    if m_orig and f"¥{m_orig.group(1)}" != price:
        original_price = f"¥{m_orig.group(1)}"

    sales = ""
    # Prefer exact count like '已售1425件' over rounded '已售1000+'
    exact_sales = re.search(r"已售\d+件", joined_top)
    broad_sales = re.search(r"已售[0-9.]+万?\+?件?", joined_top)
    if exact_sales:
        sales = exact_sales.group(0)
    elif broad_sales:
        sales = broad_sales.group(0)

    coupons = [
        t
        for t in top_texts
        if any(k in t for k in ("消费券", "立减", "满减", "最高返", "返现", "补贴"))
        and len(t) <= 24
    ][:6]

    specs: list[str] = []
    for t in mid_texts:
        if _PRIVATE_RE.search(t):
            continue
        if "|" in t and len(t) <= 24:
            specs.append(t)
        elif t in ("PVC", "PP", "TPE", "有盖", "无盖", "可折叠", "免安装"):
            specs.append(t)

    # Never scrape featured praise previews from the product detail page;
    # reviews are harvested exclusively from negative/neutral tabs in the all-reviews sheet.
    return {
        "title": title,
        "price_note": price_note,
        "price": price,
        "original_price": original_price,
        "total_sales": sales,
        "coupons": coupons,
        "specs": list(dict.fromkeys(specs))[:12],
        "reviews": [],
    }


_DOUYIN_NEG_TAB_LABELS = ("差评", "中差评", "中评", "不满意", "体验不好", "感觉不好", "质量一般")
_DOUYIN_REV_CHROME_RE = re.compile(
    r"^(?:全部|好评|中评|差评|中差评|追评|有图|图/视频|视频|回头客|最新|默认|筛选|排序|评价|商品|详情|推荐|"
    r"该商品暂无评价|进店|客服|购物车|去抢购|立即购买|现在下单|有用|回复|商家回复|展开|收起|加载中|"
    r"已售|大促价|券后价|优惠价|专享价|好评率|\d+条评价)"
)


def parse_douyin_reviews_screen(
    root: ET.Element | None,
    ocr_items: list[dict[str, Any]] | None = None,
    *,
    tab: str = "差评",
    screen_width: int = 1200,
) -> list[dict[str, Any]]:
    """Parse negative/neutral reviews from a Douyin Mall all-reviews screen (XML + OCR fallback)."""
    candidates: list[tuple[int, str]] = []
    specs_by_y: list[tuple[int, str]] = []
    dates_by_y: list[tuple[int, str]] = []

    if root is not None:
        for el in root.iter("node"):
            b = Bounds.parse(el.attrib.get("bounds"))
            if not b or b.y1 < 280 or b.y2 > 2520 or b.x1 < 0 or b.x2 > screen_width:
                continue
            for attr in ("text", "content-desc"):
                v = _clean(el.attrib.get(attr))
                if not v or _PRIVATE_RE.search(v):
                    continue
                if v.startswith(("已购", "规格", "款式", "颜色分类")):
                    specs_by_y.append((b.y1, re.sub(r"^(?:已购|规格|款式)[:：\s]*", "", v).strip()))
                elif re.fullmatch(r"(?:\d{4}[-/.])?\d{1,2}[-/.]\d{1,2}", v):
                    dates_by_y.append((b.y1, v))
                elif (
                    len(v) >= 8
                    and not _DOUYIN_REV_CHROME_RE.search(v)
                    and "默认好评" not in v
                    and not re.fullmatch(r"[¥￥]?\d+(?:\.\d+)?元?", v)
                ):
                    candidates.append((b.y1, v))

    if not candidates and ocr_items:
        for item in ocr_items:
            v = _clean(item.get("text"))
            b = item.get("bounds") or [0, 0, 0, 0]
            y1 = b[1] if len(b) == 4 else 0
            if not v or y1 < 360 or y1 > 2460 or _PRIVATE_RE.search(v):
                continue
            if v.startswith(("已购", "规格", "款式")):
                specs_by_y.append((y1, re.sub(r"^(?:已购|规格|款式)[:：\s]*", "", v).strip()))
            elif re.fullmatch(r"(?:\d{4}[-/.])?\d{1,2}[-/.]\d{1,2}", v):
                dates_by_y.append((y1, v))
            elif (
                len(v) >= 10
                and not _DOUYIN_REV_CHROME_RE.search(v)
                and "默认好评" not in v
                and not re.search(r"^[¥￥]\d", v)
            ):
                candidates.append((y1, v))

    reviews: list[dict[str, Any]] = []
    seen: set[str] = set()
    for y1, text in sorted(candidates, key=lambda x: x[0]):
        if text in seen:
            continue
        seen.add(text)
        spec = ""
        for sy, sv in specs_by_y:
            if 0 <= y1 - sy <= 320:
                spec = sv
        dt = ""
        for dy, dv in dates_by_y:
            if abs(y1 - dy) <= 260:
                dt = dv
                break
        reviews.append({"tab": tab, "spec": spec, "text": text, "date": dt})
    return reviews


class DouyinMallCollector:
    """High-level Douyin Mall (com.ss.android.ugc.livelite) mobile collector."""

    def __init__(self, device: AdbDevice | None = None, *, log=None) -> None:
        self.dev = device or AdbDevice()
        self.log = log or (lambda msg: print(msg, flush=True))

    def _open_search_page(self, keyword: str) -> ET.Element:
        uri = f"{DOUYIN_MALL_SCHEME}://search?keyword={quote(keyword)}"
        self.dev.open_uri(uri, wait=random.uniform(4.2, 5.2), package=DOUYIN_MALL_PACKAGE)

        root = self.dev.dump_xml()
        self.dev.check_risk_gate(root)

        # Switch to '商品' tab inside Douyin Mall search
        goods_tab = _find_node(root, text="商品", min_y=260, max_y=460)
        if goods_tab:
            self.dev.tap(*goods_tab[1].center, pause=random.uniform(4.0, 5.0))
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)

        # Wait up to ~5s if product grid spinner hasn't settled yet
        for _ in range(3):
            if _find_node(root, text="销量", min_y=450, max_y=1150):
                break
            time.sleep(random.uniform(1.2, 2.0))
            root = self.dev.dump_xml()
        return root

    def _reveal_sort_bar(self, root: ET.Element, target: str) -> tuple[ET.Element, tuple[int, int] | None]:
        w, h = self.dev.screen_size()
        for _ in range(4):
            hit = _find_node(root, text=target, min_y=360, max_y=1200)
            if hit:
                return root, hit[1].center
            self.dev.swipe(
                w // 2,
                int(h * 0.30),
                w // 2,
                int(h * 0.84),
                duration_ms=random.randint(500, 640),
                pause=random.uniform(1.6, 2.3),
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
        self.log(f"[抖音商城] 关键词「{keyword}」({sort}) ...")
        if reuse_current_page:
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        else:
            root = self._open_search_page(keyword)

        if sort == "销量":
            root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy and reuse_current_page:
                root = self._open_search_page(keyword)
                root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy:
                raise DeviceError("未在抖音商城商品页找到「销量」排序按钮")
            self.dev.tap(*sales_xy, pause=random.uniform(3.8, 4.8))
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)

        collected: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        stale = 0

        for step in range(max_scrolls + 1):
            shot = self.dev.screencap()
            ocr_items = self.dev.ocr_image(shot, min_y=450, max_y=h - 40)
            visible = parse_douyin_search_cards(
                root,
                screen_width=w,
                screen_height=h,
                ocr_items=ocr_items,
                screenshot=shot if capture_thumbs else None,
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
                    ratio=random.uniform(0.42, 0.48),
                    duration_ms=random.randint(580, 700),
                    pause=random.uniform(2.3, 3.3),
                )
                root = self.dev.dump_xml()
                self.dev.check_risk_gate(root)

        return {
            "platform": "抖音",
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
        # Switch to 销量 in-place on the same search page to halve search launches
        time.sleep(random.uniform(3.5, 5.5))
        sales = self.collect_search_sort(
            keyword, sort="销量", limit=limit, capture_thumbs=capture_thumbs, reuse_current_page=True
        )
        self.dev.back(pause=random.uniform(1.2, 1.8))
        return {
            "platform": "抖音",
            "day": today,
            "word": keyword,
            "time": _now_iso(),
            "normal": normal,
            "sales": sales,
        }

    def _find_neg_review_tabs(
        self, root: ET.Element, ocr_items: list[dict[str, Any]]
    ) -> list[tuple[str, tuple[int, int]]]:
        found: list[tuple[str, tuple[int, int]]] = []
        seen_labels: set[str] = set()
        for label in _DOUYIN_NEG_TAB_LABELS:
            for el in root.iter("node"):
                b = Bounds.parse(el.attrib.get("bounds"))
                if not b or b.y1 < 160 or b.y2 > 1100:
                    continue
                for attr in ("text", "content-desc"):
                    v = _clean(el.attrib.get(attr))
                    if v and (v == label or v.startswith(label)) and len(v) <= 14:
                        if re.search(r"(?:^|\s|\()0(?:\)|$)", v):
                            continue
                        if label not in seen_labels:
                            seen_labels.add(label)
                            found.append((label, b.center))
                        break
        if found:
            return found
        for label in _DOUYIN_NEG_TAB_LABELS:
            for item in ocr_items:
                v = _clean(item.get("text"))
                b = item.get("bounds") or []
                if len(b) != 4 or b[1] < 160 or b[3] > 1100:
                    continue
                if v and (v == label or v.startswith(label)) and len(v) <= 14:
                    if re.search(r"(?:^|\s|\()0(?:\)|$)", v):
                        continue
                    if label not in seen_labels:
                        seen_labels.add(label)
                        found.append((label, ((b[0] + b[2]) // 2, (b[1] + b[3]) // 2)))
                    break
        return found

    def collect_product_detail_by_id(
        self,
        goods_id: str,
        *,
        max_reviews: int = 16,
        capture_thumb: bool = True,
    ) -> dict[str, Any]:
        """Open Douyin Mall product detail by goods_id and harvest ONLY negative/neutral reviews."""
        self.dev.ensure_awake()
        w, h = self.dev.screen_size()
        uri = f"{DOUYIN_MALL_SCHEME}://ec/goods/detail?product_id={goods_id}"
        self.log(f"[抖音商城详情] 打开商品 product_id={goods_id} ...")
        self.dev.open_uri(uri, wait=random.uniform(4.5, 5.5), package=DOUYIN_MALL_PACKAGE)
        top_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(top_xml)

        hero_b64 = ""
        if capture_thumb:
            shot = self.dev.screencap()
            raw = AdbDevice.crop_webp(shot, (0, 140, w, w), max_side=520)
            if raw:
                hero_b64 = base64.b64encode(raw).decode("ascii")

        self.dev.scroll_down(ratio=0.50, duration_ms=480, pause=1.8)
        mid_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(mid_xml)
        parsed = parse_douyin_detail(top_xml, mid_xml)

        reviews: list[dict[str, Any]] = []
        seen_fp: set[str] = set()
        if max_reviews > 0:
            ev_tab = _find_node(mid_xml, text="评价", min_y=220, max_y=420)
            if ev_tab:
                self.dev.tap(*ev_tab[1].center, pause=1.8)
            rev_anchor_xml = self.dev.dump_xml()
            rev_anchor_shot = self.dev.screencap()
            rev_anchor_ocr = self.dev.ocr_image(rev_anchor_shot, min_y=380, max_y=1800)
            no_reviews = any("暂无评价" in (x.get("text") or "") for x in rev_anchor_ocr)
            if not no_reviews:
                # Find the review block header below the sticky top tab bar (y >= 410)
                entry_y: int | None = None
                for el in rev_anchor_xml.iter("node"):
                    b = Bounds.parse(el.attrib.get("bounds"))
                    if not b or b.y1 < 410 or b.y2 > 1700:
                        continue
                    v = _clean(el.attrib.get("text") or el.attrib.get("content-desc"))
                    if v and any(k in v for k in ("商品评价", "买家评价", "好评率", "评价(")):
                        entry_y = b.center[1]
                        break
                if entry_y is None:
                    for item in rev_anchor_ocr:
                        v = _clean(item.get("text"))
                        b = item.get("bounds") or []
                        if len(b) == 4 and 410 <= b[1] <= 1600 and any(
                            k in v for k in ("商品评价", "评价", "好评率")
                        ) and "店铺推荐" not in v:
                            entry_y = (b[1] + b[3]) // 2
                            break
                if entry_y is not None:
                    self.dev.tap(w - 140, entry_y, pause=2.8)
                    try:
                        rev_xml = self.dev.dump_xml()
                        self.dev.check_risk_gate(rev_xml)
                        rev_shot = self.dev.screencap()
                        rev_ocr = self.dev.ocr_image(rev_shot, min_y=150, max_y=1200)
                        neg_tabs = self._find_neg_review_tabs(rev_xml, rev_ocr)
                        if not neg_tabs:
                            self.log("  [抖音评价] 未发现中差评筛选标签，跳过评价（仅采中差评）")
                        for tab_label, xy in neg_tabs:
                            if len(reviews) >= max_reviews:
                                break
                            self.dev.tap(*xy, pause=2.2)
                            for s in range(3):
                                cur_xml = self.dev.dump_xml()
                                self.dev.check_risk_gate(cur_xml)
                                cur_shot = self.dev.screencap()
                                cur_ocr = self.dev.ocr_image(cur_shot, min_y=360, max_y=h - 80)
                                batch = parse_douyin_reviews_screen(
                                    cur_xml, cur_ocr, tab=tab_label, screen_width=w
                                )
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
                                    duration_ms=random.randint(520, 640),
                                    pause=random.uniform(1.9, 2.7),
                                )
                    finally:
                        self.dev.back(pause=1.0)

        parsed["reviews"] = reviews
        self.dev.back(pause=1.0)
        return {
            "kind": "watch",
            "platform": "抖音",
            "id": str(goods_id),
            "url": f"https://haohuo.jinritemai.com/ecommerce/trade/detail/index.html?id={goods_id}",
            "time": _now_iso(),
            "scope": "抖音商城前台观察值",
            "metric": parsed["total_sales"],
            "thumb_b64": hero_b64,
            "limits": f"中差评 {len(reviews)} 条 · {len(parsed['specs'])} 参数",
            **parsed,
        }
