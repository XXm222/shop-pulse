from zoneinfo import ZoneInfo

TIMEZONE = ZoneInfo("Asia/Shanghai")
PRODUCT_LINES = [
    ("water", "水上休闲用品"),
    ("bath", "洗浴用品"),
    ("suit", "泳装"),
    ("sofa", "充气家具"),
    ("outdoor", "户外装备"),
    ("pet", "宠物用品"),
    ("device", "水上设备"),
]
CATEGORY = "folding-bathtub"
PET_CATEGORY = "pet"
PET_DESIGN_COUNT = 10
HOT_APPEARANCE = "hot_appearance"
PRODUCT_DEVELOPMENT = "product_development"
PRODUCT_CATEGORIES = {
    "water": (
        ("pool", "游泳池"),
        ("swim-ring", "游泳圈"),
        ("small-swim-equipment", "小型游泳装备"),
        ("float-raft", "浮排"),
    ),
    "bath": (("bathtub", "浴桶"), ("floating-bathtub", "悬浮浴缸")),
    "suit": (("foam-swimsuit", "海绵泳衣"), ("buoyancy-swimsuit", "浮力泳衣")),
    "sofa": (
        ("indoor-sofa", "充气沙发 · 室内款"),
        ("outdoor-sofa", "充气沙发 · 户外款"),
    ),
    "outdoor": (("inflatable-tent", "充气帐篷"), ("other-outdoor", "其他户外装备")),
    "device": (("water-propulsion", "水上推进器"),),
}
CATEGORY_LINES = {
    key: line
    for line, categories in PRODUCT_CATEGORIES.items()
    for key, _ in categories
}
LIVE_CATEGORY_LABELS = {
    **dict(PRODUCT_LINES),
    **{
        key: label
        for categories in PRODUCT_CATEGORIES.values()
        for key, label in categories
    },
    CATEGORY: "折叠浴桶",
}
