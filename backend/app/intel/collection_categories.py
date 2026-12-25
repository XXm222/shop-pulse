"""Search scopes for independent daily collection, enriched with live competitor brands."""

from __future__ import annotations

import re
from collections import Counter, defaultdict, deque

from .config import PRODUCT_CATEGORIES
from .web_sources import PET_QUERIES, QUERIES, SearchQuery

# Terms narrow ambiguous catalog entries and give the second provider English equivalents.
TERMS = {
    "pool": ("家用地上游泳池 充气泳池", "above ground family swimming pool"),
    "swim-ring": ("充气游泳圈 腋下圈", "inflatable swim ring tube"),
    "small-swim-equipment": (
        "游泳镜 游泳浮板 儿童臂圈 漂流防水泳包 硅胶泳帽 浮潜脚蹼 划水掌 跟屁虫浮球",
        "swimming goggles kickboard arm floaties waterproof dry swim bag silicone cap snorkel fins",
    ),
    "float-raft": ("水上充气浮排 浮床", "inflatable pool lounger raft"),
    "bathtub": ("家用可折叠泡澡桶", "portable foldable soaking tub"),
    "floating-bathtub": ("悬浮浴缸 悬挂式浴缸", "suspended hammock bathtub"),
    "foam-swimsuit": (
        "儿童海绵浮力背心 EPE海绵救生衣 免充气浮力马甲 水袖浮力衣",
        "kids foam swim vest EPE buoyancy life jacket puddle jumper",
    ),
    "buoyancy-swimsuit": (
        "儿童充气浮力背心 PVC充气救生衣 充气泳衣 充气马甲",
        "kids inflatable swim vest PVC inflatable life jacket buoyancy vest",
    ),
    "indoor-sofa": (
        "室内客厅充气沙发 沙发床",
        "indoor inflatable living room sofa pull out couch",
    ),
    "outdoor-sofa": ("户外露营充气沙发", "outdoor camping inflatable sofa air lounger"),
    "inflatable-tent": ("充气梁露营帐篷", "inflatable air beam camping tent"),
    "other-outdoor": (
        "折叠露营桌 月亮椅 户外充气防潮垫 折叠行军床 户外天幕 露营推车 户外保温箱 折叠储物箱",
        "folding camp table camping chair inflatable sleeping pad camp cot canopy tarp folding wagon cooler",
    ),
    "water-propulsion": (
        "潜水水上推进器 手持水下推进器",
        "underwater sea scooter diver propulsion vehicle",
    ),
    "cat-bed": (
        "宠物猫窝 狗窝 宠物外出包 封闭猫砂盆 宠物折叠澡盆 猫抓柱猫爬架 宠物充气垫 宠物饮水喂食器",
        "covered cat cave bed pet carrier enclosed litter box foldable pet pool cat tree pet water fountain",
    ),
}

_OWN_OR_GENERIC_BRANDS = re.compile(
    r"天天特卖|京喜|国货严选|苏宁易购|工厂|一路同行|我可以|萌趣童品|星野|官方店|自营店|^(?:德国|日本|韩国|美国|中国)$",
    re.IGNORECASE,
)
_SHOP_SUFFIX_RE = re.compile(
    r"(?:家居|日用|卫浴|母婴|生活|户外|宠物|官方|京东自营|自营|旗舰店|专卖店|专营店|企业店|旗舰|小店|店)+$"
)
_PAREN_RE = re.compile(r"[（(][^）)]*[）)]")
DOMESTIC_REVIEW_SITES = (
    "club.jd.com",
    "pingjia.taobao.com",
    "xiaohongshu.com",
    "post.smzdm.com",
    "post.m.smzdm.com",
    "zhihu.com",
)
DOMESTIC_SPEC_SITES = (
    "item.m.jd.com",
    "detail.1688.com",
    "m.1688.com",
    "post.smzdm.com",
)


def extract_brand_from_shop(shop: str, title: str = "") -> str | None:
    raw = _PAREN_RE.sub("", (shop or "").strip())
    if not raw or _OWN_OR_GENERIC_BRANDS.search(raw):
        return None
    # Keep "京东京造" intact before suffix stripping
    if raw.startswith("京东京造"):
        return "京东京造"
    # Strip leading origin prefixes like "德国 Mycm" -> "Mycm"
    raw = re.sub(r"^(?:德国|日本|韩国|美国|中国)\s+", "", raw)
    cleaned = _SHOP_SUFFIX_RE.sub("", raw).strip(" ·-_[]【】")
    # Handle distributor suffixes like "索邦涧谷" -> match title prefix "索邦"
    if len(cleaned) >= 4 and title:
        for length in (2, 3, 4):
            prefix = cleaned[:length]
            if prefix in title and not _OWN_OR_GENERIC_BRANDS.search(prefix):
                cleaned = prefix
                break
    if not cleaned or len(cleaned) < 2 or len(cleaned) > 8:
        return None
    if _OWN_OR_GENERIC_BRANDS.search(cleaned):
        return None
    return cleaned


def followed_competitor_brands(*, limit: int = 12) -> list[str]:
    """Read followed competitor brands from PostgreSQL industry library (gracefully returns [] if unavailable)."""
    try:
        from ..industry_db import db

        with db() as conn:
            rows = conn.execute(
                """
                SELECT shop, title FROM products
                WHERE following AND resolved_id IS NULL AND shop IS NOT NULL AND btrim(shop) <> ''
                ORDER BY id
                """
            ).fetchall()
    except Exception:
        return []

    counts: Counter[str] = Counter()
    for row in rows:
        brand = extract_brand_from_shop(row.get("shop", ""), row.get("title", ""))
        if brand:
            counts[brand] += 1
    return [brand for brand, _ in counts.most_common(limit)]


def catalog():
    return [
        (line, key, name)
        for line, rows in PRODUCT_CATEGORIES.items()
        for key, name in rows
    ] + [("pet", "cat-bed", "猫窝")]


def query_groups(key):
    zh, en = TERMS[key]
    for experience, spec, review_terms, spec_terms in (
        (
            "买家使用体验 遇到的问题 缺点 避雷",
            "品牌官网 产品设计 规格功能 材质尺寸",
            "customer reviews problems",
            "product specifications",
        ),
        (
            "清洗 收纳 折痕 漏水 使用测评",
            "制造商 产品手册 尺寸 材料 支架结构",
            "owner review cleaning storage",
            "manufacturer materials dimensions",
        ),
        (
            "使用后 耐久性 气味 支撑 实测",
            "产品说明书 安装 维护 新款 升级",
            "owner review durability",
            "setup maintenance instructions",
        ),
        (
            "使用者 购买后 优缺点 追评",
            "型号 参数 品牌 产品结构 1688",
            "user review after using",
            "model product construction features",
        ),
    ):
        yield (
            SearchQuery("feedback", f"{zh} {experience}", f"{en} {review_terms}"),
            SearchQuery("competitor", f"{en} {spec_terms}", f"{zh} {spec}"),
        )
        yield (
            SearchQuery(
                "feedback",
                f"{zh} {experience}",
                f"{zh} 差评 追评 真实使用体验",
                DOMESTIC_REVIEW_SITES,
                "国内口碑",
            ),
            SearchQuery(
                "competitor",
                f"{zh} {spec}",
                f"{zh} 商品尺寸 材质 结构 参数",
                DOMESTIC_SPEC_SITES,
                "国内商品规格",
            ),
        )


def competitor_queries_for_round(key: str, index: int, brands: list[str]) -> list[SearchQuery]:
    """Generate targeted competitor-brand pain-point & spec queries (bath line links directly to followed competitors)."""
    if not brands or key not in ("bathtub", "floating-bathtub"):
        return []
    zh = TERMS[key][0]
    pick = brands[(index * 2) % len(brands) : (index * 2) % len(brands) + 2]
    if len(pick) < 2 and len(brands) > 1:
        pick = [brands[index % len(brands)], brands[(index + 1) % len(brands)]]
    out: list[SearchQuery] = []
    for brand in pick:
        out.append(
            SearchQuery(
                "feedback",
                f"{brand} {zh} 差评 缺点 使用体验 避雷",
                f"{brand} 泡澡桶 买家评价 追评 漏水 收纳",
                DOMESTIC_REVIEW_SITES,
                f"竞品口碑·{brand}",
            )
        )
        out.append(
            SearchQuery(
                "competitor",
                f"{brand} {zh} 尺寸 材质 支架 规格",
                f"{brand} 泡澡桶 参数 保温 结构 新款",
                DOMESTIC_SPEC_SITES,
                f"竞品规格·{brand}",
            )
        )
    return out


def spread_sources(records):
    # Take one passage from each distinct page before taking second passages.
    pages = defaultdict(deque)
    for record in sorted(records, key=lambda r: r["kind"] != "feedback"):
        pages[record["url"]].append(record)
    while any(pages.values()):
        for page in pages.values():
            if page:
                yield page.popleft()


def search_round(key, index, *, competitor_brands: list[str] | None = None):
    brands = competitor_brands if competitor_brands is not None else (
        followed_competitor_brands() if key in ("bathtub", "floating-bathtub") else []
    )
    if index == 0 and key in ("bathtub", "cat-bed"):
        base = list(QUERIES if key == "bathtub" else PET_QUERIES)
        if key == "bathtub":
            base.append(
                SearchQuery(
                    "feedback",
                    "折叠泡澡桶 真实使用 避雷 缺点 漏水 占地方",
                    "折叠浴桶 知乎 测评 缺点 收纳 保温",
                    ("zhihu.com", "xiaohongshu.com", "post.smzdm.com"),
                    "知乎/小红书/值得买",
                )
            )
            base.extend(competitor_queries_for_round(key, 0, brands)[:2])
        return base
    groups = list(query_groups(key))
    cycle, position = divmod(index, len(groups))
    queries = list(groups[position])
    # Rotate sources on subsequent passes when unrestricted searches keep returning the same pages.
    if cycle % 3 and not queries[0].sites:
        sites = (
            ("club.jd.com", "pingjia.taobao.com", "zhihu.com", "xiaohongshu.com")
            if cycle % 3 == 1
            else ("amazon.com", "walmart.com", "decathlon.com", "target.com")
        )
        queries[0] = SearchQuery(
            "feedback", queries[0].primary, queries[0].supplement, sites
        )
    if position in (2, 6):
        zh, en = TERMS[key]
        queries.append(
            SearchQuery(
                "industry",
                f"{zh} 厂商 新品发布 行业趋势",
                f"{en} manufacturer new product announcement",
            )
        )
    queries.extend(competitor_queries_for_round(key, index, brands)[:2])
    return queries
