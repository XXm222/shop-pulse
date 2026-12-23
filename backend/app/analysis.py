"""金额统一到分求和；缺数和零值分开。"""

from decimal import ROUND_HALF_UP, Decimal


def money(x):
    return float(Decimal(str(x)).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))


def total(rows, key):
    values = [Decimal(str(r[key])) for r in rows if r.get(key) is not None]
    return money(sum(values)) if values else None


def divide(a, b):
    return a / b if a is not None and b else None


def growth(a, b):
    return 100 * (a - b) / b if a is not None and b else None


def attribution(shops):
    fields = ("visitBefore", "buyerBefore", "before", "visitors", "buyers", "sales")
    pair = [s for s in shops if all((s.get(k) or 0) > 0 for k in fields)]
    if not pair or len(pair) != len(shops):
        return []
    v0, b0, a0, v, b, a = (total(pair, k) for k in fields)
    traffic = money((v - v0) * a0 / v0)
    conversion = money((b - v * b0 / v0) * a0 / b0)
    basket = money(a - a0 - traffic - conversion)
    return [
        {"key": k, "previous": p, "current": c, "change": growth(c, p), "impact": m}
        for k, p, c, m in [
            ("访客数", v0, v, traffic),
            ("转化率", b0 / v0, b / v, conversion),
            ("客单价", a0 / b0, a / b, basket),
        ]
    ]


def rank(store, all_shops):
    def metrics(s):
        return [
            s["sales"],
            s["visitors"],
            s["adRevenue"] / s["ad"],
            -s["refRate"],
            float(s["score"].split()[0]),
        ]

    peers = [
        s
        for s in all_shops
        if s["p"] == store["p"]
        and s["state"] == "完整"
        and s.get("ad")
        and all(
            s.get(k) is not None for k in ("adRevenue", "refRate", "visitors", "score")
        )
    ]
    if len(peers) < 3 or store not in peers:
        return None
    parts = []
    for i, (value, weight) in enumerate(zip(metrics(store), (30, 15, 20, 20, 15))):
        values = [metrics(other)[i] for other in peers]
        parts.append(
            weight
            * (sum(x < value for x in values) + (values.count(value) - 1) / 2)
            / (len(values) - 1)
        )
    return {
        "score": round(sum(parts), 2),
        "peers": len(peers),
        "parts": [round(p, 2) for p in parts],
    }


def decline_rule(p):
    if p.get("change") is None or p.get("value") is None:
        return "缺可比数据"
    if any(p.get(k) is None for k in ("prior", "buyerBefore", "age")):
        return "基数待核"
    if p["age"] < 7:
        return "上架不足 7 天"
    if p["prior"] < 100 or p["buyerBefore"] < 3:
        return "前日低基数"
    return "可比"


def consecutive(values):
    days = 0
    for x, y in zip(values[::-1], values[-2::-1]):
        if x is None or y is None or x >= y:
            break
        days += 1
    return days


def product(p):
    rule = decline_rule(p)
    return dict(
        p, rule=rule, streak=consecutive(p.get("hist", [])) if rule == "可比" else 0
    )


def dashboard(store, mode, day, platform="", team=""):
    data = store.dataset(mode, day)
    shops = []
    for s in data["shops"]:
        if (platform and s["p"] != platform) or (team and s["team"] != team):
            continue
        shops.append(
            dict(
                s,
                rank=rank(s, data["shops"]),
                prod=[product(p) for p in s["prod"]],
                streak=consecutive(s.get("series", {}).get("成交", [])),
            )
        )
    indices = {s["idx"] for s in shops}
    active = [s for s in shops if s["sales"] is not None]
    paid = [s for s in active if s.get("baseMoney") and s.get("paidRefund") is not None]
    ad = [s for s in active if s.get("ad") and s.get("adRevenue") is not None]
    issues = [t for t in store.issues(mode, day) if t["shop"] in indices]
    opened = [x for x in issues if x["phase"] != 3]
    reviews = []
    for r in data["reviews"]:
        if r["shop"] not in indices:
            continue
        link = next(
            (t for t in issues if t["action"] == "case:" + str(r.get("index"))), None
        )
        reviews.append(dict(r, pending=link["phase"] != 3 if link else None))
    base, ref = total(paid, "baseMoney"), total(paid, "paidRefund")
    bad = sum(r.get("level") in (1, 2) for r in reviews)
    rated = (
        int(total(active, "reviews") or 0)
        if mode == "demo"
        else sum(r.get("level") is not None for r in reviews)
    )
    summary = {
        "sales": total(active, "sales"),
        "orders": total(active, "orders"),
        "ad": total(active, "ad"),
        "refund": total(active, "refund"),
        "net": money(base - ref) if paid else None,
        "paidCount": len(paid),
        "roi": divide(total(ad, "adRevenue"), total(ad, "ad")),
        "adCount": len(ad),
        "refundRate": divide(ref, base),
        "bad": bad if rated or not reviews else None,
        "reviewRate": divide(bad, rated),
        "rated": rated,
        "unknown": sum(r.get("level") is None for r in reviews),
        "active": len(active),
        "affected": len({x["shop"] for x in opened}),
        "open": len(opened),
    }
    return {
        "day": day,
        "mode": mode,
        "summary": summary,
        "shops": shops,
        "issues": issues,
        "reviews": reviews,
        "people": data.get("people")
        if mode == "real" and any(s["p"] == "天猫" for s in active)
        else None,
        "channels": data.get("channels")
        if mode == "real" and any(s["p"] == "抖音" for s in active)
        else None,
        "effects": attribution(active),
        "history": data.get("history")
        if any(s["p"] == "拼多多" for s in active)
        else None,
        "platforms": sorted({s["p"] for s in data["shops"]}),
        "teams": sorted({s["team"] for s in data["shops"] if s["team"]}),
    }
