"""Taobao / Tmall (淘宝 App com.taobao.taobao) real-device ADB collector.

Collects:
1. Mobile Taobao consumer search rankings (综合 + 销量) including demand
   attribute tags (e.g. '可折叠，83%人选择'), full title, displayed price,
   buyer count, shop name, Tmall/Taobao detection, and WebP thumbnails.
2. Product detail deep snapshots by `goods_id` via https://detail.tmall.com or
   https://item.taobao.com: subsidy price, original price, sales, coupons,
   24h orders, repeat buyer count, rank badges, product specs, hero WebP
   thumbnail, and buyer reviews.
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
from zoneinfo import ZoneInfo

from PIL import Image

from .adb_device import AdbDevice, Bounds, DeviceError

TZ = ZoneInfo("Asia/Shanghai")
TAOBAO_PACKAGE = "com.taobao.taobao"

_OWN_SHOP_RE = re.compile(os.getenv("OWN_SHOP_PATTERN", "").strip() or r"$^", re.I)
_PRIVATE_RE = re.compile(
    r"(?:1[3-9]\d[\d*]{4}\d{4}|(?:省|市|区|县).{2,20}(?:路|街|幢|栋|单元|号|室)|收货地址)"
)


def _now_iso() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _clean(text: str | None) -> str:
    if not text:
        return ""
    s = re.sub(r"[\u200b-\u200f\ufeff\ue000-\uf8ff\uc000-\ud7af]+", "", text)
    return re.sub(r"\s+", " ", s).strip()


def _find_node(
    root: ET.Element,
    *,
    text: str | None = None,
    desc: str | None = None,
    desc_prefix: str | None = None,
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
        if desc_prefix is not None and d.startswith(desc_prefix):
            return el, b
    return None


def parse_taobao_demand_tags(root: ET.Element) -> list[str]:
    """Extract top demand attribute pills like '可折叠，83%人选择'."""
    tags: list[str] = []
    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 800 or b.y1 > 1300:
            continue
        d = _clean(el.attrib.get("content-desc"))
        if d and ("人选择" in d or "人逛过" in d) and d not in tags:
            tags.append(d)
    return tags[:10]


def parse_taobao_search_cards(
    root: ET.Element,
    *,
    screen_width: int = 1200,
    screen_height: int = 2670,
    screenshot: Image.Image | None = None,
) -> list[dict[str, Any]]:
    """Parse 2-column mobile Taobao search result cards from accessibility descriptions."""
    # Map shop nodes ('优选店铺远浴旗舰店进店' or '...进店') spatially by their bounds
    shop_nodes: list[tuple[Bounds, str]] = []
    for el in root.iter("node"):
        d = _clean(el.attrib.get("content-desc") or el.attrib.get("text"))
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or not d:
            continue
        if d.endswith("进店") and len(d) <= 36:
            shop = re.sub(r"^(?:优选店铺|天猫|旗舰店推荐|品牌店|回头客店|老店)", "", d)
            shop = re.sub(r"进店$", "", shop).strip()
            if shop:
                shop_nodes.append((b, shop))

    cards: list[dict[str, Any]] = []
    seen_bounds: set[tuple[int, int, int, int]] = set()
    # Pattern: '<title> <price>元 <sales>' e.g. '远浴折叠泡澡桶 70cm... 171.16元 5000+人付款'
    card_re = re.compile(
        r"^(.{4,120}?)\s+([0-9]+(?:\.[0-9]{1,2})?)元(?:\s*(.*))?$"
    )

    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.width < int(screen_width * 0.35) or b.height < 260:
            continue
        if b.y1 < 420 or b.y1 > screen_height - 150:
            continue
        bkey = (b.x1, b.y1, b.x2, b.y2)
        if bkey in seen_bounds:
            continue
        desc = _clean(el.attrib.get("content-desc"))
        if not desc or "元" not in desc:
            continue
        m = card_re.match(desc)
        if not m:
            continue
        title = m.group(1).strip()
        price = f"¥{m.group(2)}"
        tail = (m.group(3) or "").strip()

        # Find shop inside this card container
        shop = ""
        for sb, sname in shop_nodes:
            if b.x1 - 15 <= sb.center[0] <= b.x2 + 15 and b.y1 <= sb.center[1] <= b.y2 + 25:
                shop = sname
                break

        # Detect Tmall vs Taobao from shop name or desc
        sub_platform = "天猫" if ("旗舰店" in shop or "专卖店" in shop or "专营店" in shop or "天猫" in desc) else "淘宝"
        is_ad = "广告" in tail or title.startswith("广告")

        sales = ""
        m_sales = re.search(r"((?:全网)?[0-9.]+万?\+?人付款|[0-9.]+万?\+?人看过|已售[0-9.]+万?\+?)", tail)
        if m_sales:
            sales = m_sales.group(1)

        thumb_b64 = ""
        if screenshot is not None and b.height >= 420:
            # Square product image occupies the top of the card
            img_h = min(b.width, int(b.height * 0.62))
            if img_h >= 180 and b.y1 + img_h <= screen_height:
                raw = AdbDevice.crop_webp(
                    screenshot, (b.x1 + 4, b.y1 + 4, b.x2 - 4, b.y1 + img_h)
                )
                if raw:
                    thumb_b64 = base64.b64encode(raw).decode("ascii")

        seen_bounds.add(bkey)
        cards.append(
            {
                "title": title,
                "shop": shop,
                "sub_platform": sub_platform,
                "is_ad": is_ad,
                "price_note": "",
                "price": price,
                "sales": sales,
                "fav": "",
                "tags": [sub_platform] if sub_platform else [],
                "bounds": [b.x1, b.y1, b.x2, b.y2],
                "thumb_b64": thumb_b64,
            }
        )

    cards.sort(key=lambda c: (c["bounds"][1] // 160, c["bounds"][0]))
    return cards


def parse_taobao_detail(
    top_root: ET.Element,
    mid_root: ET.Element | None = None,
) -> dict[str, Any]:
    """Parse Taobao/Tmall mobile product detail XML."""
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

    if any(k in joined for k in ("宝贝已下架", "商品已下架", "商品不存在", "宝贝不存在")):
        return {"delisted": True, "title": "", "price": "", "total_sales": "", "specs": [], "reviews": []}

    price = ""
    price_note = ""
    original_price = ""
    m_sub = re.search(
        r"(补贴后|券后|折后|活动价|到手价)?\s*[¥￥]\s*([0-9]+(?:\.[0-9]{1,2})?)起?\s*(?:优惠前[¥￥]([0-9]+(?:\.[0-9]{1,2})?))?",
        joined,
    )
    if m_sub:
        price_note = (m_sub.group(1) or "").strip()
        price = f"¥{m_sub.group(2)}"
        if m_sub.group(3):
            original_price = f"¥{m_sub.group(3)}"

    sales = ""
    m_s = re.search(r"已售\s*[0-9.]+万?\+?", joined)
    if m_s:
        sales = re.sub(r"\s+", "", m_s.group(0))

    title = ""
    for t in all_t:
        if (
            12 <= len(t) <= 80
            and not any(
                k in t
                for k in (
                    "88VIP",
                    "补贴后",
                    "优惠前",
                    "买贵必赔",
                    "退货宝",
                    "极速退款",
                    "正品保障",
                    "确认领取",
                    "正在充电",
                    "预计",
                    "热卖榜",
                    "同款热销",
                )
            )
            and ":" not in t
            and "：" not in t
            and "￥" not in t
            and "¥" not in t
        ):
            title = t
            break

    coupons = [
        t
        for t in all_t
        if any(k in t for k in ("换新补贴", "政府补贴", "淘金币", "满200", "满100", "满300", "立减"))
        and len(t) <= 24
    ][:6]

    momentum = [
        t
        for t in all_t
        if any(k in t for k in ("回头客", "小时内", "热卖榜", "热销前", "多人评价"))
        and len(t) <= 28
    ][:6]

    specs = [
        t
        for t in mid_t
        if ":" in t
        and not re.fullmatch(r"\d{1,2}:\d{2}(?::\d{2})?", t)
        and not t.startswith(("可再享", "快递", "淘宝:"))
        and len(t) <= 40
        and not _PRIVATE_RE.search(t)
    ][:12]

    shop = ""
    for t in all_t:
        m_sh = re.search(r"([^\s，,]{2,20}(?:旗舰店|专卖店|专营店|官方店|企业店))", t)
        if m_sh:
            shop = m_sh.group(1)
            break

    return {
        "delisted": False,
        "title": title,
        "shop": shop,
        "price_note": price_note,
        "price": price,
        "original_price": original_price,
        "total_sales": sales,
        "coupons": list(dict.fromkeys(coupons)),
        "momentum": list(dict.fromkeys(momentum)),
        "specs": list(dict.fromkeys(specs)),
        "reviews": [],
    }


_TAOBAO_NEG_TAB_LABELS = ("中差评", "差评", "中评", "不满意", "感觉不好", "体验不好", "质量一般")
_TAOBAO_LOGIN_HINTS = ("获取短信验证码", "支付宝登录", "密码登录", "淘宝平台服务协议", "一键登录")
_TAOBAO_REV_CHROME_RE = re.compile(
    r"^(?:全部|好评|中评|差评|中差评|追评|有图|图/视频|回头客|默认排序|按时间|筛选|全部评价|评价|"
    r"该用户没有填写评价|系统默认好评|此用户没有填写评价|商家回复|展开|收起|有用|点赞|回复|举报|查看全部|"
    r"淘宝|天猫|立即购买|加入购物车|进店|客服)"
)


def _is_taobao_login_wall(root: ET.Element) -> bool:
    for el in root.iter("node"):
        for attr in ("text", "content-desc"):
            v = _clean(el.attrib.get(attr))
            if v and any(k in v for k in _TAOBAO_LOGIN_HINTS):
                return True
    return False


def parse_taobao_reviews_screen(
    root: ET.Element, *, tab: str = "中差评", screen_width: int = 1200
) -> list[dict[str, Any]]:
    """Parse negative/neutral reviews from a Taobao/Tmall all-reviews screen, scrubbing buyer nicknames."""
    specs_by_y: list[tuple[int, str]] = []
    dates_by_y: list[tuple[int, str]] = []
    bodies: list[tuple[int, str, str]] = []

    for el in root.iter("node"):
        b = Bounds.parse(el.attrib.get("bounds"))
        if not b or b.y1 < 240 or b.y2 > 2520 or b.x1 < 0 or b.x2 > screen_width:
            continue
        t = _clean(el.attrib.get("text"))
        d = _clean(el.attrib.get("content-desc"))

        # Structured accessibility summary: '昵称XXX评论<正文>,已购 <规格>'
        if d.startswith("昵称") and "评论" in d:
            m = re.match(r"^昵称.+?评论(.+?)(?:[,，]\s*已购\s*(.+))?$", d)
            if m:
                body = _clean(m.group(1))
                spec = _clean(m.group(2) or "")
                if body and len(body) >= 6 and "默认好评" not in body and not _PRIVATE_RE.search(body):
                    bodies.append((b.y1, body, spec))
            continue

        val = t or d
        if not val or _PRIVATE_RE.search(val):
            continue
        if val.startswith("已购"):
            specs_by_y.append((b.y1, re.sub(r"^已购\s*", "", val).strip()))
        elif re.fullmatch(r"(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?", val) or re.fullmatch(r"\d+天前|\d+个月前|昨天|今天", val):
            dates_by_y.append((b.y1, val))
        elif (
            len(val) >= 8
            and not _TAOBAO_REV_CHROME_RE.search(val)
            and "默认好评" not in val
            and not val.startswith("昵称")
            and not re.fullmatch(r"[¥￥]?\d+(?:\.\d+)?元?", val)
            and not re.search(r"好评率|人付款|已售", val)
        ):
            bodies.append((b.y1, val, ""))

    reviews: list[dict[str, Any]] = []
    seen: set[str] = set()
    for y1, text, spec in sorted(bodies, key=lambda x: x[0]):
        if text in seen:
            continue
        seen.add(text)
        if not spec:
            for sy, sv in specs_by_y:
                if abs(y1 - sy) <= 280:
                    spec = sv
                    break
        dt = ""
        for dy, dv in dates_by_y:
            if abs(y1 - dy) <= 260:
                dt = dv
                break
        reviews.append({"tab": tab, "spec": spec, "text": text, "date": dt})
    return reviews


class TaobaoMobileCollector:
    """High-level Taobao/Tmall App mobile collector."""

    def __init__(self, device: AdbDevice | None = None, *, log=None) -> None:
        self.dev = device or AdbDevice()
        self.log = log or (lambda msg: print(msg, flush=True))

    def _dismiss_popups(self, root: ET.Element) -> bool:
        for desc in ("关闭按钮", "关闭", "以后再说", "暂不升级", "取消"):
            hit = _find_node(root, desc=desc, min_y=250, max_y=2450)
            if hit:
                self.dev.tap(*hit[1].center, pause=1.0)
                return True
        return False

    def _open_search(self, keyword: str) -> ET.Element:
        self.dev.ensure_awake()
        self.dev.stop_app(TAOBAO_PACKAGE, pause=0.5)
        self.dev.launch_app(TAOBAO_PACKAGE, wait=4.2)

        root = self.dev.dump_xml()
        self.dev.check_risk_gate(root)
        if self._dismiss_popups(root):
            root = self.dev.dump_xml()

        bar = _find_node(root, desc="搜索栏", min_y=150, max_y=450)
        if not bar:
            raise DeviceError("未在淘宝首页找到搜索栏")
        self.dev.tap(*bar[1].center, pause=1.8)

        if not self.dev.set_text_in_edit(keyword):
            raise DeviceError("未能向淘宝搜索框输入关键词")
        time.sleep(random.uniform(0.7, 1.3))

        inp_xml = self.dev.dump_xml()
        search_btn = _find_node(inp_xml, text="搜索", min_y=100, max_y=450) or _find_node(
            inp_xml, desc="搜索", min_y=100, max_y=450
        )
        if search_btn:
            self.dev.tap(*search_btn[1].center, pause=random.uniform(3.6, 4.8))
        else:
            self.dev.shell("input", "keyevent", "66")
            time.sleep(random.uniform(3.6, 4.8))

        res_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(res_xml)
        return res_xml

    def _reveal_sort_bar(self, root: ET.Element, target: str) -> tuple[ET.Element, tuple[int, int] | None]:
        w, h = self.dev.screen_size()
        for _ in range(4):
            hit = _find_node(root, desc_prefix=target, min_y=260, max_y=1050) or _find_node(
                root, text=target, min_y=260, max_y=1050
            )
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
        reuse_open_search: bool = False,
    ) -> dict[str, Any]:
        w, h = self.dev.screen_size()
        self.log(f"[淘宝搜索] 关键词「{keyword}」({sort}) ...")
        if reuse_open_search:
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)
        else:
            root = self._open_search(keyword)

        demand_tags = parse_taobao_demand_tags(root)

        if sort == "销量":
            root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy and reuse_open_search:
                root = self._open_search(keyword)
                root, sales_xy = self._reveal_sort_bar(root, "销量")
            if not sales_xy:
                raise DeviceError("未在淘宝搜索页找到「销量」排序按钮")
            self.dev.tap(*sales_xy, pause=random.uniform(3.6, 4.6))
            root = self.dev.dump_xml()
            self.dev.check_risk_gate(root)

        collected: list[dict[str, Any]] = []
        seen_keys: set[str] = set()
        stale = 0

        for step in range(max_scrolls + 1):
            shot = self.dev.screencap() if capture_thumbs else None
            visible = parse_taobao_search_cards(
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
                    ratio=random.uniform(0.45, 0.52),
                    duration_ms=random.randint(580, 700),
                    pause=random.uniform(2.3, 3.3),
                )
                root = self.dev.dump_xml()
                self.dev.check_risk_gate(root)

        return {
            "platform": "淘天",
            "word": keyword,
            "sort": sort,
            "page": 1,
            "time": _now_iso(),
            "demand_tags": demand_tags,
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
            keyword, sort="综合", limit=limit, capture_thumbs=capture_thumbs, reuse_open_search=False
        )
        # Switch to 销量 in-place without cold-restarting Taobao App
        time.sleep(random.uniform(3.5, 5.5))
        sales = self.collect_search_sort(
            keyword,
            sort="销量",
            limit=limit,
            capture_thumbs=capture_thumbs,
            reuse_open_search=True,
        )
        self.dev.back(pause=random.uniform(1.2, 1.8))
        return {
            "platform": "淘天",
            "day": today,
            "word": keyword,
            "time": _now_iso(),
            "demand_tags": normal.get("demand_tags") or [],
            "normal": normal,
            "sales": sales,
        }

    def collect_product_detail(
        self,
        goods_id: str,
        *,
        sub_platform: str = "天猫",
        max_reviews: int = 16,
        capture_thumb: bool = True,
    ) -> dict[str, Any]:
        self.dev.ensure_awake()
        w, _ = self.dev.screen_size()
        host = "detail.tmall.com" if sub_platform == "天猫" else "item.taobao.com"
        uri = f"https://{host}/item.htm?id={goods_id}"
        self.log(f"[{sub_platform}详情] 打开商品 goods_id={goods_id} ...")
        self.dev.open_uri(uri, wait=random.uniform(4.5, 5.5), package=TAOBAO_PACKAGE)

        top_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(top_xml)
        self._dismiss_popups(top_xml)

        hero_b64 = ""
        if capture_thumb:
            shot = self.dev.screencap()
            raw = AdbDevice.crop_webp(shot, (0, 0, w, w), max_side=520)
            if raw:
                hero_b64 = base64.b64encode(raw).decode("ascii")

        self.dev.scroll_down(ratio=0.48, duration_ms=480, pause=1.8)
        mid_xml = self.dev.dump_xml()
        self.dev.check_risk_gate(mid_xml)
        parsed = parse_taobao_detail(top_xml, mid_xml)

        if parsed.get("delisted"):
            self.dev.back(pause=1.0)
            return {
                "kind": "watch",
                "platform": sub_platform,
                "id": str(goods_id),
                "url": uri,
                "time": _now_iso(),
                "delisted": True,
                "missing": True,
                "limits": "宝贝已下架",
                **parsed,
            }

        # Open all-reviews page and harvest ONLY 中差评 / 差评 / 中评
        reviews: list[dict[str, Any]] = []
        seen_fp: set[str] = set()
        if max_reviews > 0:
            hdr = _find_node(mid_xml, desc_prefix="评价·", min_y=200, max_y=2300) or _find_node(
                mid_xml, text="查看全部", min_y=200, max_y=2300
            )
            if not hdr:
                self.dev.scroll_down(ratio=0.45, duration_ms=460, pause=1.5)
                mid_xml2 = self.dev.dump_xml()
                self.dev.check_risk_gate(mid_xml2)
                hdr = _find_node(mid_xml2, desc_prefix="评价·", min_y=200, max_y=2300) or _find_node(
                    mid_xml2, text="查看全部", min_y=200, max_y=2300
                )
            if hdr:
                b = hdr[1]
                self.dev.tap(max(b.x1 + 20, b.x2 - 80), b.center[1], pause=3.0)
                try:
                    rev_xml = self.dev.dump_xml()
                    if _is_taobao_login_wall(rev_xml):
                        self.log(
                            f"  [{sub_platform}评价] 手机淘宝未登录无法展开全部评价，已跳过（仅采中差评，不采详情页好评）"
                        )
                    else:
                        self.dev.check_risk_gate(rev_xml)
                        neg_nodes: list[tuple[str, tuple[int, int]]] = []
                        seen_labels: set[str] = set()
                        for label in _TAOBAO_NEG_TAB_LABELS:
                            for el in rev_xml.iter("node"):
                                nb = Bounds.parse(el.attrib.get("bounds"))
                                if not nb or nb.y1 < 180 or nb.y2 > 1100:
                                    continue
                                for attr in ("text", "content-desc"):
                                    v = _clean(el.attrib.get(attr))
                                    if v and (v == label or v.startswith(label)) and len(v) <= 14:
                                        if re.search(r"(?:^|\s|\()0(?:\)|$)", v):
                                            continue
                                        if label not in seen_labels:
                                            seen_labels.add(label)
                                            neg_nodes.append((label, nb.center))
                                        break
                        if not neg_nodes:
                            self.log(f"  [{sub_platform}评价] 未发现中差评筛选标签，跳过评价（仅采中差评）")
                        for tab_label, xy in neg_nodes:
                            if len(reviews) >= max_reviews:
                                break
                            self.dev.tap(*xy, pause=2.2)
                            for s in range(3):
                                cur_xml = self.dev.dump_xml()
                                self.dev.check_risk_gate(cur_xml)
                                batch = parse_taobao_reviews_screen(cur_xml, tab=tab_label, screen_width=w)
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
                    self.dev.back(pause=1.2)

        parsed["reviews"] = reviews
        self.dev.back(pause=1.0)

        metric = " · ".join(x for x in (parsed["total_sales"], *(parsed["momentum"][:2])) if x)
        return {
            "kind": "watch",
            "platform": sub_platform,
            "id": str(goods_id),
            "url": uri,
            "time": _now_iso(),
            "scope": f"{sub_platform}手机前台观察值",
            "metric": metric or parsed["total_sales"],
            "thumb_b64": hero_b64,
            "limits": f"中差评 {len(reviews)} 条 · {parsed['total_sales'] or '销量待核'} · {len(parsed['specs'])} 参数",
            **parsed,
        }
