"""Per-shop daily report schema, stable registry, multi-day assembly, and alert synthesis."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

ShopState = Literal["完整", "部分", "待人工验证", "待登录", "采集失败"]

# Optional static baseline key overrides (empty by default in open-source build).
BASELINE_SHOP_KEYS: dict[tuple[str, str], str] = {}


class ShopMetricsPayload(BaseModel):
    model_config = ConfigDict(extra="allow")
    sales: float | None = None
    orders: int | None = None
    buyers: int | None = None
    ad: float | None = None
    refund: float | None = None
    reviews_count: int | None = None
    live: int | None = None
    visitors: int | None = None
    adRevenue: float | None = None
    shopRate: float | None = None
    netPay: float | None = None
    paidRefund: float | None = None
    baseMoney: float | None = None
    orderRefund: float | None = None
    refRate: float | None = None
    score: str = ""
    score_value: float | None = None
    score_items: list[dict[str, Any]] = Field(default_factory=list)
    quality: str = ""
    conv: dict[str, Any] | None = None
    results: dict[str, Any] | None = None
    adDetail: list[dict[str, Any]] = Field(default_factory=list)
    refunds: list[dict[str, Any]] = Field(default_factory=list)
    fees: float | None = None
    delivery: float | None = None
    cogs: float | None = None
    extra: dict[str, Any] = Field(default_factory=dict)


class ShopProductPayload(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=260)
    value: float | None = None
    qty: int | None = None
    unit: str = "件"
    uv: int | None = None
    kind: str = "访客数"
    refund: float | None = None
    cart: int | None = None
    spend: float | None = None
    adNet: float | None = None
    visitors: int | None = None
    negative: int = 0
    rated: int = 0
    stock: int | None = None
    age: int | None = None
    code: str | None = None
    familyName: str | None = None


class SkuCatalogItem(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    platform: str = Field(min_length=1, max_length=40)
    product_id: str = Field(min_length=1, max_length=80)
    family_code: str = Field(default="", max_length=64)
    family_name: str = Field(default="", max_length=160)
    unit_cost: float | None = Field(default=None, ge=0)
    shipping_cost: float | None = Field(default=None, ge=0)
    fee_rate: float | None = Field(default=None, ge=0, le=1)
    stock: int | None = Field(default=None, ge=0)
    listed_days: int | None = Field(default=None, ge=0)


class ShopReviewPayload(BaseModel):
    model_config = ConfigDict(extra="allow")
    at: str = ""
    title: str = ""
    id: str = ""
    desc: str = ""
    text: str | None = None
    level: int | None = None


class ShopDailyReportPayload(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    day: date
    shop_key: str = Field(min_length=1, max_length=120, pattern=r"^[A-Za-z0-9_.:-]+$")
    shop_id: str = Field(default="", max_length=80)
    name: str = Field(min_length=1, max_length=120)
    platform: str = Field(min_length=1, max_length=40)
    team: str = Field(default="", max_length=60)
    state: ShopState = "完整"
    status_note: str = Field(default="", max_length=400)
    post_time: str = Field(default="", max_length=20)
    collected_at: str = Field(default="", max_length=40)
    url: str = Field(default="", max_length=500)
    metrics: ShopMetricsPayload = Field(default_factory=ShopMetricsPayload)
    products: list[ShopProductPayload] = Field(default_factory=list, max_length=500)
    reviews: list[ShopReviewPayload] = Field(default_factory=list, max_length=1000)
    people: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    channels: list[dict[str, Any]] = Field(default_factory=list, max_length=100)
    history_override: dict[str, list[float | None]] | None = None
    source_modules: dict[str, str] = Field(default_factory=dict)


def ensure_shop_tables(db: sqlite3.Connection) -> None:
    db.execute(
        """CREATE TABLE IF NOT EXISTS shop_registry(
            shop_key TEXT PRIMARY KEY,
            idx INTEGER UNIQUE NOT NULL,
            platform TEXT NOT NULL,
            name TEXT NOT NULL,
            shop_id TEXT NOT NULL DEFAULT '',
            team TEXT NOT NULL DEFAULT '',
            first_seen_day TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS shop_daily_reports(
            day TEXT NOT NULL,
            shop_key TEXT NOT NULL,
            node_id TEXT NOT NULL,
            state TEXT NOT NULL,
            payload TEXT NOT NULL,
            version INTEGER NOT NULL DEFAULT 1,
            received_at TEXT NOT NULL,
            PRIMARY KEY(day, shop_key)
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS collector_nodes(
            node_id TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            last_seen_at TEXT NOT NULL
        )"""
    )
    db.execute(
        """CREATE TABLE IF NOT EXISTS sku_catalog(
            platform TEXT NOT NULL,
            product_id TEXT NOT NULL,
            family_code TEXT NOT NULL DEFAULT '',
            family_name TEXT NOT NULL DEFAULT '',
            unit_cost REAL,
            shipping_cost REAL,
            fee_rate REAL,
            stock INTEGER,
            listed_days INTEGER,
            updated_at TEXT NOT NULL,
            PRIMARY KEY(platform, product_id)
        )"""
    )


def seed_registry_from_static(db: sqlite3.Connection, datasets: dict[tuple[str, str], dict]) -> None:
    now = datetime.now(UTC).isoformat(timespec="seconds")
    for (mode, day), data in sorted(datasets.items()):
        if mode != "real":
            continue
        for shop in data.get("shops", []):
            key = BASELINE_SHOP_KEYS.get((shop["p"], shop["name"]))
            if not key:
                sid = shop.get("id") or hashlib.sha1(f"{shop['p']}:{shop['name']}".encode()).hexdigest()[:8]
                key = f"{shop['p']}:{sid}"
            exists = db.execute("SELECT 1 FROM shop_registry WHERE shop_key=?", (key,)).fetchone()
            if exists:
                continue
            idx = int(shop["idx"])
            taken = db.execute("SELECT 1 FROM shop_registry WHERE idx=?", (idx,)).fetchone()
            if taken:
                row = db.execute("SELECT COALESCE(MAX(idx), -1) + 1 AS next_idx FROM shop_registry").fetchone()
                idx = int(row["next_idx"])
            db.execute(
                """INSERT INTO shop_registry(shop_key, idx, platform, name, shop_id, team, first_seen_day, updated_at)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (key, idx, shop["p"], shop["name"], shop.get("id", ""), shop.get("team", ""), day, now),
            )


def get_or_register_shop(
    db: sqlite3.Connection,
    *,
    shop_key: str,
    platform: str,
    name: str,
    shop_id: str,
    team: str,
    day: str,
) -> int:
    now = datetime.now(UTC).isoformat(timespec="seconds")
    row = db.execute("SELECT idx FROM shop_registry WHERE shop_key=?", (shop_key,)).fetchone()
    if row:
        db.execute(
            "UPDATE shop_registry SET platform=?, name=?, shop_id=?, team=?, updated_at=? WHERE shop_key=?",
            (platform, name, shop_id, team, now, shop_key),
        )
        return int(row["idx"])
    # Also match an existing baseline shop by (platform, name) if shop_key is newly canonicalized
    by_name = db.execute(
        "SELECT shop_key, idx FROM shop_registry WHERE platform=? AND name=?",
        (platform, name),
    ).fetchone()
    if by_name and by_name["shop_key"] == shop_key:
        return int(by_name["idx"])
    next_row = db.execute("SELECT COALESCE(MAX(idx), -1) + 1 AS next_idx FROM shop_registry").fetchone()
    idx = int(next_row["next_idx"])
    db.execute(
        """INSERT INTO shop_registry(shop_key, idx, platform, name, shop_id, team, first_seen_day, updated_at)
           VALUES (?,?,?,?,?,?,?,?)""",
        (shop_key, idx, platform, name, shop_id, team, day, now),
    )
    return idx


def _short_title(title: str, limit: int = 16) -> str:
    return title if len(title) <= limit else title[:limit] + "…"


def _generate_shop_alerts(idx: int, shop_obj: dict[str, Any], reviews: list[dict[str, Any]]) -> list[dict[str, Any]]:
    alerts: list[dict[str, Any]] = []
    state = shop_obj.get("state", "完整")
    if state != "完整":
        note = shop_obj.get("why") or f"{shop_obj['name']} 当日采集状态为「{state}」，请核对登录或验证。"
        alerts.append(
            {
                "type": "采集",
                "label": f"{shop_obj['name']} · {state}",
                "why": note,
                "id": f"r_{idx}_采集_{state}",
                "action": f"store:{idx}",
                "phase": 0,
                "owner": "",
                "note": "",
                "verify": "",
                "log": [],
                "shop": idx,
            }
        )

    for prod in shop_obj.get("prod", []):
        spend = prod.get("spend")
        ad_net = prod.get("adNet")
        if spend is not None and spend >= 20 and (ad_net is None or ad_net <= 0):
            alerts.append(
                {
                    "type": "推广",
                    "label": f"{_short_title(prod['title'])} · 无净成交",
                    "why": f"推广消耗 ¥{spend:.2f}，净交易额为零。",
                    "id": f"r_{idx}_推广_{prod['id']}",
                    "action": f"sku:{prod['id']}",
                    "phase": 0,
                    "owner": "",
                    "note": "",
                    "verify": "",
                    "log": [],
                    "shop": idx,
                }
            )
        refund = prod.get("refund") or 0
        shop_refund = shop_obj.get("refund") or 0
        if refund >= 200 and shop_refund > 0 and (refund / shop_refund) >= 0.25:
            share = refund / shop_refund * 100
            alerts.append(
                {
                    "type": "退款",
                    "label": f"{_short_title(prod['title'])} · 退款集中",
                    "why": f"单品退款 ¥{refund:.2f}，占本店当日退款 {share:.1f}%。",
                    "id": f"r_{idx}_退款_{prod['id']}",
                    "action": f"sku:{prod['id']}",
                    "phase": 0,
                    "owner": "",
                    "note": "",
                    "verify": "",
                    "log": [],
                    "shop": idx,
                }
            )

    for rev in reviews:
        if rev.get("level") in (1, 2):
            digest = hashlib.sha1(
                f"{rev.get('id','')}|{rev.get('at','')}|{rev.get('text') or ''}".encode("utf-8")
            ).hexdigest()[:10]
            alerts.append(
                {
                    "type": "差评",
                    "label": f"{_short_title(rev.get('title') or shop_obj['name'])} · 低星评价",
                    "why": (rev.get("text") or "收到低星评价，请及时核实处理。")[:120],
                    "id": f"r_{idx}_差评_{digest}",
                    "action": f"case:{rev['index']}",
                    "phase": 0,
                    "owner": "",
                    "note": "",
                    "verify": "",
                    "log": [],
                    "shop": idx,
                }
            )
    return alerts


def _summarize_shop_alert(shop_obj: dict[str, Any], shop_alerts: list[dict[str, Any]]) -> tuple[str, str]:
    if shop_obj.get("state") != "完整":
        return shop_obj["state"], shop_obj.get("why") or f"采集状态：{shop_obj['state']}"
    if not shop_alerts:
        return "正常", ""
    first = shop_alerts[0]
    kind_map = {"退款": "退款集中", "推广": "推广异常", "差评": "低星评价", "采集": shop_obj["state"]}
    return kind_map.get(first["type"], first["type"]), first["why"]


def _parse_score_number(metrics: dict[str, Any]) -> float | None:
    if metrics.get("score_value") is not None:
        try:
            return float(metrics["score_value"])
        except (TypeError, ValueError):
            pass
    raw = str(metrics.get("score") or "").strip()
    if not raw:
        return None
    head = raw.split("/")[0].strip()
    try:
        return float(head)
    except ValueError:
        return None


def assemble_day_dataset(db: sqlite3.Connection, day: str) -> dict[str, Any] | None:
    rows = db.execute(
        """SELECT r.shop_key, r.state, r.payload, reg.idx, reg.first_seen_day
           FROM shop_daily_reports r
           JOIN shop_registry reg ON reg.shop_key = r.shop_key
           WHERE r.day = ?
           ORDER BY reg.idx ASC""",
        (day,),
    ).fetchall()
    if not rows:
        return None

    sku_map: dict[tuple[str, str], dict[str, Any]] = {}
    for sr in db.execute("SELECT * FROM sku_catalog").fetchall():
        sku_map[(sr["platform"], sr["product_id"])] = dict(sr)

    target_date = date.fromisoformat(day)
    window_days = [(target_date - timedelta(days=offset)).isoformat() for offset in range(6, -1, -1)]
    prev_day = (target_date - timedelta(days=1)).isoformat()

    hist_rows = db.execute(
        """SELECT day, shop_key, state, payload
           FROM shop_daily_reports
           WHERE day >= ? AND day <= ?
           ORDER BY day ASC""",
        (window_days[0], day),
    ).fetchall()
    history_by_shop: dict[str, dict[str, dict[str, Any]]] = {}
    for hr in hist_rows:
        if hr["state"] in ("完整", "部分"):
            history_by_shop.setdefault(hr["shop_key"], {})[hr["day"]] = json.loads(hr["payload"])

    shops: list[dict[str, Any]] = []
    all_reviews: list[dict[str, Any]] = []
    all_alerts: list[dict[str, Any]] = []
    tmall_people_list: list[list[dict[str, Any]]] = []
    douyin_channels_list: list[list[dict[str, Any]]] = []
    history_override: dict[str, list[float | None]] | None = None

    for row in rows:
        idx = int(row["idx"])
        shop_key = row["shop_key"]
        first_seen_day = row["first_seen_day"]
        payload = json.loads(row["payload"])
        metrics = payload.get("metrics") or {}
        shop_hist = history_by_shop.get(shop_key, {})
        platform_name = payload["platform"]

        # Stitch consecutive window ending at `day`
        avail_days = [d for d in window_days if d in shop_hist]
        prev_payload = shop_hist.get(prev_day)
        prev_metrics = (prev_payload or {}).get("metrics") or {}

        # Build per-product history, MoM metrics, and SKU catalog enrichment
        prev_products_by_id = {
            p["id"]: p for p in (prev_payload or {}).get("products", []) if p.get("id")
        }
        products_out: list[dict[str, Any]] = []
        calc_cogs = 0.0
        has_cogs = False
        calc_delivery = 0.0
        has_delivery = False
        calc_fees = 0.0
        has_fee_rate = False
        seen_age = max(1, (target_date - date.fromisoformat(first_seen_day)).days + 1)

        for p in payload.get("products", []):
            p_copy = dict(p)
            pid = p_copy.get("id")
            cat_row = sku_map.get((platform_name, pid)) if pid else None
            if cat_row:
                if cat_row.get("family_code") and not p_copy.get("code"):
                    p_copy["code"] = cat_row["family_code"]
                if cat_row.get("family_name") and not p_copy.get("familyName"):
                    p_copy["familyName"] = cat_row["family_name"]
                if p_copy.get("stock") is None and cat_row.get("stock") is not None:
                    p_copy["stock"] = int(cat_row["stock"])
                if p_copy.get("age") is None and cat_row.get("listed_days") is not None:
                    p_copy["age"] = int(cat_row["listed_days"])
                qty = float(p_copy.get("qty") or 0)
                val = float(p_copy.get("value") or 0)
                if cat_row.get("unit_cost") is not None:
                    calc_cogs += qty * float(cat_row["unit_cost"])
                    has_cogs = True
                if cat_row.get("shipping_cost") is not None:
                    calc_delivery += qty * float(cat_row["shipping_cost"])
                    has_delivery = True
                if cat_row.get("fee_rate") is not None:
                    calc_fees += val * float(cat_row["fee_rate"])
                    has_fee_rate = True
            if p_copy.get("age") is None and seen_age >= 7:
                p_copy["age"] = seen_age

            if pid and pid in prev_products_by_id:
                prev_p = prev_products_by_id[pid]
                prior_val = prev_p.get("value")
                cur_val = p_copy.get("value")
                p_copy["prior"] = prior_val
                if prev_p.get("qty") is not None:
                    p_copy.setdefault("buyerBefore", prev_p.get("qty"))
                if prev_p.get("uv") is not None:
                    p_copy["uvBefore"] = prev_p.get("uv")
                if prev_p.get("spend") is not None:
                    p_copy["beforeSpend"] = prev_p.get("spend")
                if prior_val and cur_val is not None:
                    p_copy["change"] = round((cur_val - prior_val) / prior_val * 100, 2)
            if pid and len(avail_days) >= 2:
                p_hist = []
                for d_str in avail_days:
                    matched = next(
                        (x.get("value") for x in shop_hist[d_str].get("products", []) if x.get("id") == pid),
                        None,
                    )
                    p_hist.append(matched)
                if sum(v is not None for v in p_hist) >= 2:
                    p_copy["hist"] = p_hist
            products_out.append(p_copy)

        shop_obj: dict[str, Any] = {
            "idx": idx,
            "id": payload.get("shop_id", ""),
            "shop_key": shop_key,
            "name": payload["name"],
            "p": platform_name,
            "team": payload.get("team", ""),
            "sales": metrics.get("sales"),
            "orders": metrics.get("orders"),
            "buyers": metrics.get("buyers"),
            "ad": metrics.get("ad"),
            "refund": metrics.get("refund"),
            "reviews": metrics.get("reviews_count")
            if metrics.get("reviews_count") is not None
            else len(payload.get("reviews", [])),
            "live": metrics.get("live")
            if metrics.get("live") is not None
            else len(products_out),
            "alert": "正常",
            "why": payload.get("status_note", ""),
            "state": payload.get("state", "完整"),
            "score": metrics.get("score", ""),
            "quality": metrics.get("quality", ""),
            "extra": metrics.get("extra") or {},
            "url": payload.get("url", ""),
            "conv": metrics.get("conv"),
            "results": metrics.get("results"),
            "visitors": metrics.get("visitors"),
            "adRevenue": metrics.get("adRevenue"),
            "shopRate": metrics.get("shopRate"),
            "netPay": metrics.get("netPay"),
            "paidRefund": metrics.get("paidRefund"),
            "baseMoney": metrics.get("baseMoney"),
            "orderRefund": metrics.get("orderRefund"),
            "refRate": metrics.get("refRate"),
            "postTime": payload.get("post_time", ""),
            "prod": products_out,
        }

        if metrics.get("adDetail"):
            shop_obj["adDetail"] = metrics["adDetail"]
        if metrics.get("refunds"):
            shop_obj["refunds"] = metrics["refunds"]

        # Cost & profit enrichment (platform actual fees take priority over catalog rate)
        cogs_val = metrics.get("cogs") if metrics.get("cogs") is not None else (round(calc_cogs, 2) if has_cogs else None)
        delivery_val = metrics.get("delivery") if metrics.get("delivery") is not None else (round(calc_delivery, 2) if has_delivery else None)
        fees_val = metrics.get("fees") if metrics.get("fees") is not None else (round(calc_fees, 2) if has_fee_rate else None)
        if cogs_val is not None:
            shop_obj["cogs"] = cogs_val
        if delivery_val is not None:
            shop_obj["delivery"] = delivery_val
        if fees_val is not None:
            shop_obj["fees"] = fees_val
        if cogs_val is not None and (shop_obj.get("netPay") is not None or shop_obj.get("sales") is not None):
            base_rev = shop_obj["netPay"] if shop_obj.get("netPay") is not None else (
                float(shop_obj["sales"]) - float(shop_obj.get("refund") or 0)
            )
            shop_obj["profit"] = round(
                float(base_rev)
                - float(shop_obj.get("ad") or 0)
                - float(cogs_val)
                - float(delivery_val or 0)
                - float(fees_val or 0),
                2,
            )

        if prev_payload:
            prev_sales = prev_metrics.get("sales")
            shop_obj["before"] = prev_sales
            shop_obj["visitBefore"] = prev_metrics.get("visitors")
            shop_obj["buyerBefore"] = prev_metrics.get("buyers")
            if prev_sales and shop_obj.get("sales") is not None:
                shop_obj["change"] = round((float(shop_obj["sales"]) - float(prev_sales)) / float(prev_sales) * 100, 2)
            if prev_metrics.get("ad") and prev_metrics.get("adRevenue") is not None:
                shop_obj["roiPrior"] = round(float(prev_metrics["adRevenue"]) / float(prev_metrics["ad"]), 2)

        if len(avail_days) >= 2:
            shop_obj["series"] = {
                "成交": [shop_hist[d].get("metrics", {}).get("sales") for d in avail_days],
                "推广": [shop_hist[d].get("metrics", {}).get("ad") for d in avail_days],
                "退款": [shop_hist[d].get("metrics", {}).get("refund") for d in avail_days],
            }
            # Multi-day score curve & delta (pad to 7 points so curve[5]->curve[6] matches UI)
            raw_scores = [
                _parse_score_number(shop_hist[d].get("metrics") or {})
                for d in avail_days
            ]
            valid_scores = [x for x in raw_scores if x is not None]
            if len(valid_scores) >= 2:
                padded = ([valid_scores[0]] * max(0, 7 - len(valid_scores))) + valid_scores[-7:]
                shop_obj["curve"] = padded
                shop_obj["delta"] = round(padded[-1] - padded[-2], 4)

            # Sub-item score trends
            cur_items = metrics.get("score_items") or []
            if cur_items:
                score_items_out = []
                for item in cur_items:
                    ikey = item.get("key")
                    if not ikey:
                        continue
                    series_vals = []
                    for d in avail_days:
                        day_items = (shop_hist[d].get("metrics") or {}).get("score_items") or []
                        matched = next((x.get("value") for x in day_items if x.get("key") == ikey), None)
                        if matched is not None:
                            series_vals.append(float(matched))
                    if len(series_vals) >= 2:
                        score_items_out.append(
                            {
                                "key": ikey,
                                "series": series_vals[-7:],
                                "delta": round(series_vals[-1] - series_vals[-2], 4),
                            }
                        )
                if score_items_out:
                    shop_obj["scoreItems"] = score_items_out

        if payload.get("people"):
            shop_obj["people"] = payload["people"]
            if payload["platform"] == "天猫":
                tmall_people_list.append(payload["people"])
        if payload.get("channels"):
            shop_obj["channels"] = payload["channels"]
            if payload["platform"] == "抖音":
                douyin_channels_list.append(payload["channels"])
        if payload.get("history_override") and history_override is None:
            history_override = payload["history_override"]

        shop_reviews: list[dict[str, Any]] = []
        for rev in payload.get("reviews", []):
            rev_entry = dict(rev)
            rev_entry["shop"] = idx
            rev_entry["index"] = len(all_reviews)
            all_reviews.append(rev_entry)
            shop_reviews.append(rev_entry)

        shop_alerts = _generate_shop_alerts(idx, shop_obj, shop_reviews)
        alert_label, alert_why = _summarize_shop_alert(shop_obj, shop_alerts)
        shop_obj["alert"] = alert_label
        shop_obj["why"] = alert_why
        all_alerts.extend(shop_alerts)
        shops.append(shop_obj)

    dataset: dict[str, Any] = {
        "day": day,
        "mode": "real",
        "shops": shops,
        "reviews": all_reviews,
        "alerts": all_alerts,
    }
    if len(tmall_people_list) == 1:
        dataset["people"] = tmall_people_list[0]
    if len(douyin_channels_list) == 1:
        dataset["channels"] = douyin_channels_list[0]
    if history_override:
        dataset["history"] = history_override
    return dataset


def sync_workflow_alerts(
    db: sqlite3.Connection,
    mode: str,
    day: str,
    alerts: list[dict[str, Any]],
    shop_states: dict[int, str],
) -> None:
    now = datetime.now(UTC).isoformat(timespec="seconds")
    incoming_by_id = {a["id"]: a for a in alerts}
    existing_rows = db.execute(
        "SELECT task, version, payload FROM workflow WHERE mode=? AND day=?",
        (mode, day),
    ).fetchall()
    existing = {r["task"]: (int(r["version"]), json.loads(r["payload"])) for r in existing_rows}

    # 1. Insert new alerts or refresh phase==0 unclaimed alerts
    for alert_id, alert in incoming_by_id.items():
        if alert_id not in existing:
            db.execute(
                "INSERT INTO workflow(mode, day, task, version, payload) VALUES (?,?,?,0,?)",
                (mode, day, alert_id, json.dumps(alert, ensure_ascii=False)),
            )
        else:
            ver, old_obj = existing[alert_id]
            if old_obj.get("phase", 0) == 0:
                refreshed = dict(old_obj)
                refreshed.update(
                    type=alert["type"],
                    label=alert["label"],
                    why=alert["why"],
                    action=alert["action"],
                    shop=alert["shop"],
                )
                db.execute(
                    "UPDATE workflow SET payload=? WHERE mode=? AND day=? AND task=?",
                    (json.dumps(refreshed, ensure_ascii=False), mode, day, alert_id),
                )

    # 2. Auto-resolve collection alerts (r_{idx}_采集_*) when shop recovers to 完整
    for task_id, (ver, old_obj) in existing.items():
        if task_id in incoming_by_id:
            continue
        if "_采集_" not in task_id:
            continue
        shop_idx = old_obj.get("shop")
        if shop_states.get(shop_idx) == "完整" and old_obj.get("phase", 0) < 3:
            prev_phase = old_obj.get("phase", 0)
            old_obj.setdefault("log", []).append(
                {
                    "at": now,
                    "owner": "系统",
                    "previous": prev_phase,
                    "phase": 3,
                    "action": "auto_resolve",
                    "note": "店铺同日补采完成",
                    "verify": "补采成功，系统自动闭环",
                }
            )
            old_obj.update(
                phase=3,
                owner=old_obj.get("owner") or "系统",
                verify="补采成功，系统自动闭环",
            )
            db.execute(
                "UPDATE workflow SET version=version+1, payload=? WHERE mode=? AND day=? AND task=?",
                (json.dumps(old_obj, ensure_ascii=False), mode, day, task_id),
            )
