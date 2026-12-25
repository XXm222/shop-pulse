"""Deterministic offline scenario, independent of merchant and industry snapshots."""

from datetime import date, timedelta
from functools import lru_cache
from math import cos, sin
from random import Random

PLATFORMS = ("抖音", "拼多多", "天猫", "淘宝", "京东")
CATEGORIES = {
    "bath": (
        "泡澡桶",
        [
            "加厚",
            "免安装",
            "保温",
            "成人",
            "便携",
            "带盖",
            "全身",
            "加高",
            "双人",
            "折叠",
        ],
        [
            "小户型",
            "家用",
            "可坐",
            "大容量",
            "宿舍",
            "恒温",
            "加大",
            "轻便",
            "深水",
            "防滑",
        ],
        ["气味", "支撑", "排水", "保温"],
        [
            "拆开后有塑胶味，通风两天还有味道。",
            "水加到一半时侧边支架有点歪。",
            "放水口太高，底部总要留一层水。",
            "盖子边缘漏风，冬天水凉得快。",
        ],
        [119, 69, 165, 95, 189],
    ),
    "foot": (
        "泡脚桶",
        [
            "加热",
            "深桶",
            "按摩",
            "折叠",
            "恒温",
            "木质",
            "蒸汽",
            "滚轮",
            "加高",
            "便携",
        ],
        [
            "家用",
            "小型",
            "长辈用",
            "宿舍",
            "过小腿",
            "自动",
            "轻便",
            "保温",
            "可移动",
            "防滑",
        ],
        ["水温", "噪声", "清洗", "漏水"],
        [
            "水温忽高忽低，希望温度更稳定。",
            "滚轮开启以后声音有点响。",
            "底部缝隙很难清洗，想要可拆洗的。",
            "接缝处偶尔渗水。",
        ],
        [139, 86, 209, 115, 259],
    ),
    "baby": (
        "儿童浴盆",
        [
            "折叠",
            "加厚",
            "防滑",
            "带浴垫",
            "保温",
            "带浴架",
            "加大",
            "带温显",
            "便携",
            "坐躺两用",
        ],
        [
            "家用",
            "新生儿",
            "小户型",
            "洗澡用",
            "双人",
            "轻便",
            "大容量",
            "可收纳",
            "深水",
            "旅行",
        ],
        ["防滑", "尺寸", "收纳", "排水"],
        [
            "底部沾水以后有点滑。",
            "内径比预想的小，腿伸不开。",
            "折叠后比想象中厚，柜子放不下。",
            "排水塞很紧，放水不太方便。",
        ],
        [85, 49, 128, 68, 156],
    ),
}
DAY = date(2026, 12, 15)
BRANDS = [
    "澄屿",
    "森鹿",
    "澜朵",
    "春栖",
    "朴鲸",
    "微棠",
    "沐田",
    "悦枝",
    "云砂",
    "舒舟",
    "季泉",
    "木川",
    "枝禾",
    "浅海",
    "清竹",
    "星汀",
    "青漾",
    "贝梧",
    "溪月",
    "雨庭",
]
COLORS = ["松石绿", "珍珠白", "暖杏色", "暮蓝色", "浅雾灰"]
SELLING = ["收纳", "材质", "外观", "安装"]
PRAISE = [
    "折起来靠墙放，浴室腾出了不少空间。",
    "摸起来厚实，边缘也很平滑。",
    "颜色和图片一致，很适合家里的浴室。",
    "打开就能用，一个人也很好操作。",
]


@lru_cache(maxsize=3)
def make_demo(category):
    name, modifiers, scenes, topics, comments, prices = CATEGORIES[category]
    ci = list(CATEGORIES).index(category)
    random = Random(175 + ci)
    dates = [(DAY - timedelta(days=29 - i)).isoformat() for i in range(30)]
    tables = {}

    def table(title, cols, rows, note):
        tables[title] = {
            "head": cols.split("|"),
            "rows": rows,
            "note": "模拟数据 · " + name + " · " + note,
        }

    catalog = []
    histories = {}
    reviews = []
    wording = Random(46 + ci)
    labels = ["抖音小店", "居家店", "旗舰店", "生活馆", "自营店"]
    # Daily units and prices are the sole source for all amounts and rankings.
    for pi, p in enumerate(PLATFORMS):
        batch = []
        for i in range(20):
            code = f"DEMO-{category.upper()}-{pi + 1}-{i + 1:02}"
            brand = BRANDS[(i * 7 + pi * 6 + ci * 2) % 20]
            feature = wording.choices(
                modifiers, weights=[19, 12, 17, 6, 5, 4, 3, 2, 6, 26]
            )[0]
            usage = wording.choices(
                scenes, weights=[25, 20, 14, 13, 10, 6, 5, 4, 2, 1]
            )[0]
            title = brand + usage + feature + name
            shop = brand + labels[pi]
            price = round(prices[pi] * random.uniform(0.57, 1.63))
            start = 29 if i == 19 else 0
            base = (
                (300 + 36 * ci)
                * [1, 0.88, 0.71, 0.47, 0.53][pi]
                * random.uniform(0.62, 1.1)
                / (1 + i * 0.135)
            )
            curve = []
            for day in range(30):
                if day < start:
                    curve.append(None)
                    continue
                factor = (
                    0.94
                    + 0.17 * sin(day * 0.66 + pi * 0.91 + ci)
                    + 0.12 * cos(day * 0.4 + pi)
                    + 0.007 * day
                )
                boost = (
                    3.2
                    if day == 29 and i in (6 + pi, 19)
                    else 0.51
                    if day == 29 and i == 1
                    else 1
                )
                curve.append(
                    max(1, round(base * factor * random.uniform(0.8, 1.22) * boost))
                )
            histories[code] = curve
            spec = (
                COLORS[(pi + i) % 5]
                + " · "
                + str([70, 32, 65][ci] + (i % 4) * 5)
                + "cm"
            )
            batch.append((code, title, shop, price, spec))
            for j in range(random.randint(3, 7)):
                bad = random.random() < (0.11 + 0.025 * ci)
                k = random.choices(
                    range(4), weights=([47, 26, 17, 10] if bad else [36, 28, 21, 15])
                )[0]
                topic = topics[k] if bad else SELLING[k]
                text = comments[k] if bad else PRAISE[k]
                if j > 0:
                    prefix = [
                        "到货就试了，",
                        "用了几次，",
                        "实际使用下来，",
                        "买给家人用的，",
                        "这次选了" + spec.split(" · ")[0] + "，",
                        "用了一周，",
                    ][j - 1]
                    text = prefix + text
                reviews.append(
                    [
                        p,
                        shop,
                        "不足" if bad else "好评",
                        text,
                        spec,
                        code,
                        dates[-1],
                        topic,
                    ]
                )

        def ranked(day, batch=batch):
            return sorted(
                [x for x in batch if histories[x[0]][day] is not None],
                key=lambda x: -histories[x[0]][day],
            )

        yesterday = {x[0]: j for j, x in enumerate(ranked(-2), 1)}
        for rank, (code, title, shop, price, spec) in enumerate(ranked(-1), 1):
            qty = histories[code][-1]
            before = yesterday.get(code)
            hits = [x for x in reviews if x[5] == code]
            catalog.append(
                [
                    p,
                    rank,
                    title,
                    shop,
                    price,
                    qty,
                    price * qty,
                    before or "新上榜",
                    code,
                    spec,
                    len(hits),
                    sum(x[2] == "不足" for x in hits),
                ]
            )
    table(
        "竞品清单",
        "平台|名次|商品|店铺|单价（元）|昨日销量（件）|成交额（元）|前日名次|演示商品号|规格|评价数|不足数",
        catalog,
        "每个平台按昨日销量降序排名。新上榜款没有前日样本，缺失日不补零。",
    )
    table(
        "评价原文",
        "平台|店铺|类型|模拟评价|规格|演示商品号|日期|主因",
        reviews,
        "评价文本由模板生成，每条只归一个主题，用于演示筛选和联动。",
    )
    daily = []
    for j, ds in enumerate(dates):
        for p in PLATFORMS:
            row = [x for x in catalog if x[0] == p and histories[x[8]][j] is not None]
            daily.append(
                [
                    ds,
                    p,
                    len(row),
                    sum(histories[x[8]][j] for x in row),
                    sum(histories[x[8]][j] * x[4] for x in row),
                ]
            )
    table(
        "每日走势",
        "日期|平台|覆盖商品数|销量（件）|成交额（元）",
        daily,
        "按当日有数据的演示商品汇总。覆盖变化会影响合计。",
    )
    terms = []
    for i in range(100):
        keyword = (
            name
            if not i
            else (
                modifiers[i % 10] if i < 10 else scenes[i // 10 - 1] + modifiers[i % 10]
            )
            + name
        )
        volume = round(
            22000 * (1 + ci * 0.18) * random.uniform(0.86, 1.2) / (1 + i * 0.35)
        )
        prior = round(volume * random.uniform(0.68, 1.26))
        buyers = round(volume * random.uniform(0.038, 0.159))
        terms.append(
            [
                keyword,
                "L1" if i < 20 else "L2",
                prior,
                volume,
                buyers,
                round((volume / prior - 1) * 100, 1),
                round(buyers * 100 / volume, 1),
            ]
        )
    table(
        "搜索词库",
        "搜索词|分层|前日搜索人数|昨日搜索人数|支付买家数|搜索变化（%）|转化率（%）",
        terms,
        "每个品类 100 词。词间用户不去重，不能相加推算行业人数。",
    )
    table(
        "数据覆盖",
        "平台|品类|样本数|模拟天数|数据用途",
        [[p, name, 20, 30, "交互演示"] for p in PLATFORMS],
        "本版独立生成，品牌、店铺、商品、排名、搜索和评价均为虚构。成交额按样本单价乘以当日模拟销量，不能用于市场预测。",
    )
    return {
        "mode": "demo",
        "category": name,
        "day": dates[-1],
        "observed": dates[-1],
        "dates": dates,
        "history": histories,
        "platforms": PLATFORMS,
        "topics": topics,
        "selling": SELLING,
        "tables": tables,
    }
