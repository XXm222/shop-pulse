"""Normalize platform-specific raw shop collector JSON modules into ShopDailyReportPayload."""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from ..config import ShopConfig

TZ = ZoneInfo("Asia/Shanghai")

PLATFORM_DISPLAY_NAMES: dict[str, str] = {
    "pdd": "拼多多",
    "tmall": "天猫",
    "taobao": "淘宝",
    "douyin": "抖音",
    "jd": "京东",
}


def _num(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip().replace(",", "").replace("¥", "").replace("￥", "").replace("元", "")
    if not s or s in ("-", "--", "暂无", "None", "null"):
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    if not m:
        return None
    val_num = float(m.group(0))
    return round(val_num * 10000.0, 4) if "万" in s else val_num


def _int(val: Any) -> int | None:
    n = _num(val)
    return int(round(n)) if n is not None else None


def _pct(val: Any) -> float | None:
    if val is None:
        return None
    s = str(val).strip()
    n = _num(s)
    if n is None:
        return None
    return round(n / 100.0, 6) if "%" in s else round(n, 6)


def _read_module(output_dir: Path, name: str) -> dict[str, Any]:
    f = output_dir / f"{name}.json"
    if not f.exists():
        return {}
    try:
        return json.loads(f.read_text(encoding="utf-8")).get("数据") or {}
    except Exception:
        return {}


def _read_tasks(output_dir: Path) -> tuple[dict[str, str], str]:
    f = output_dir / "任务.json"
    if not f.exists():
        return {}, ""
    try:
        raw = json.loads(f.read_text(encoding="utf-8"))
        tasks = raw.get("任务") or {}
        modules = {k: str(v.get("状态", "")) for k, v in tasks.items()}
        ended = str(raw.get("结束时间") or "")
        post_time = ended[11:16] if len(ended) >= 16 else ""
        return modules, post_time
    except Exception:
        return {}, ""


def _infer_state(modules: dict[str, str], required: tuple[str, ...]) -> str:
    if not modules:
        return "部分"
    ok_states = {"已读取", "有待核项"}
    if all(modules.get(k) in ok_states for k in required):
        return "完整"
    if any(modules.get(k) in ok_states for k in modules):
        return "部分"
    return "采集失败"


def build_status_payload(
    shop: ShopConfig,
    *,
    day: str,
    state: str,
    status_note: str = "",
) -> dict[str, Any]:
    now = datetime.now(TZ)
    return {
        "day": day,
        "shop_key": shop.shop_key,
        "shop_id": shop.shop_id,
        "name": shop.name,
        "platform": PLATFORM_DISPLAY_NAMES.get(shop.platform, shop.platform),
        "team": shop.team,
        "state": state,
        "status_note": status_note[:380],
        "post_time": now.strftime("%H:%M"),
        "collected_at": now.isoformat(timespec="seconds"),
        "url": "",
        "metrics": {},
        "products": [],
        "reviews": [],
        "people": [],
        "channels": [],
        "source_modules": {},
    }


def _normalize_tmall(shop: ShopConfig, day: str, output_dir: Path) -> dict[str, Any]:
    sy = _read_module(output_dir, "生意参谋")
    qn = _read_module(output_dir, "千牛")
    rank_mod = _read_module(output_dir, "商品排行")
    rev_mod = _read_module(output_dir, "主评")
    exp = _read_module(output_dir, "体验")
    cust = _read_module(output_dir, "客户")
    dsr = _read_module(output_dir, "DSR")
    modules, post_time = _read_tasks(output_dir)

    ov = sy.get("数据概览") or {}
    gf = sy.get("增长因子") or {}
    qny = qn.get("昨日经营") or {}

    sales = _num(ov.get("支付金额")) or _num(qny.get("支付金额"))
    orders = _int(qny.get("支付子订单数"))
    buyers = _int(ov.get("支付买家数")) or _int(qny.get("支付买家数"))
    visitors = _int(ov.get("访客数")) or _int(qny.get("访客数"))
    ad = _num(gf.get("总推广花费"))
    ad_rev = _num(gf.get("广告引导成交金额"))
    refund = _num(ov.get("退款金额（完结时间）"))
    net_pay = _num(ov.get("净支付金额"))
    paid_refund = round(sales - net_pay, 2) if (sales is not None and net_pay is not None) else None
    ref_rate = (paid_refund / sales) if (sales and paid_refund is not None) else None
    shop_rate = _pct(ov.get("支付转化率") or qny.get("支付转化率"))

    products = []
    for row in rank_mod.get("明细") or []:
        pid = str(row.get("商品ID") or row.get("主商品ID") or "").strip()
        title = str(row.get("商品") or "").strip()
        if not pid or not title:
            continue
        uv = _int(row.get("商品访客数") or row.get("访客数"))
        products.append(
            {
                "id": pid,
                "title": title,
                "value": _num(row.get("支付金额")) or 0.0,
                "qty": _int(row.get("支付件数")) or 0,
                "unit": "件",
                "uv": uv,
                "kind": "访客数",
                "refund": _num(row.get("成功退款金额")) or 0.0,
                "cart": _int(row.get("商品加购件数")),
                "spend": None,
                "adNet": None,
                "visitors": uv,
                "negative": 0,
                "rated": 0,
            }
        )

    reviews = []
    for row in rev_mod.get("明细") or []:
        reviews.append(
            {
                "at": str(row.get("时间") or ""),
                "title": str(row.get("商品") or ""),
                "id": str(row.get("商品ID") or ""),
                "desc": str(row.get("规格") or ""),
                "text": row.get("评价") if row.get("评价") else None,
                "level": _int(row.get("星级") or row.get("评分")),
            }
        )

    score_val = _num(exp.get("真实体验分"))
    score_str = f"{score_val} / 5" if score_val is not None else ""
    parts = {x.get("名称"): x.get("值") for x in (exp.get("分项") or []) if isinstance(x, dict)}
    score_items = [
        {"key": k, "value": _num(parts.get(k))}
        for k in ("宝贝质量", "物流速度", "服务保障")
        if _num(parts.get(k)) is not None
    ]
    quality = (
        f"天猫真实体验分 {score_val}，宝贝质量 {parts.get('宝贝质量', '-')}，物流速度 {parts.get('物流速度', '-')}，服务保障 {parts.get('服务保障', '-')}。"
        if score_val is not None
        else ""
    )
    ad_detail = []
    if ad is not None:
        ad_detail.append(
            {
                "id": "tmall-total-ad",
                "title": "天猫全店推广汇总",
                "cost": ad,
                "gross": ad_rev,
                "net": ad_rev,
                "click": _int(gf.get("点击量")) or 0,
            }
        )
    dsr_day = dsr.get("当日新增") or {}
    extra: dict[str, Any] = {}
    if net_pay is not None:
        extra["净支付金额"] = f"¥{net_pay:,.2f}"
    if paid_refund is not None:
        extra["当日支付订单退款"] = f"¥{paid_refund:,.2f}"
    if ov.get("支付转化率"):
        extra["支付转化率"] = ov["支付转化率"]
    if gf.get("总ROI"):
        extra["推广总 ROI"] = str(gf["总ROI"])
    if dsr_day:
        extra["单日新增 DSR"] = f"描述 {dsr_day.get('描述','-')} / 物流 {dsr_day.get('物流','-')} / 服务 {dsr_day.get('服务','-')}"

    return {
        "day": day,
        "shop_key": shop.shop_key,
        "shop_id": shop.shop_id,
        "name": shop.name,
        "platform": "天猫",
        "team": shop.team,
        "state": _infer_state(modules, ("生意参谋", "千牛")),
        "status_note": "",
        "post_time": post_time or datetime.now(TZ).strftime("%H:%M"),
        "collected_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "url": "https://qn.taobao.com/microapp/voc-tmall/evaluation/evaluationManagement",
        "metrics": {
            "sales": sales,
            "orders": orders,
            "buyers": buyers,
            "ad": ad,
            "refund": refund,
            "reviews_count": len(reviews),
            "live": len([p for p in products if (p.get("value") or 0) > 0]),
            "visitors": visitors,
            "adRevenue": ad_rev,
            "shopRate": shop_rate,
            "netPay": net_pay,
            "paidRefund": paid_refund,
            "baseMoney": sales,
            "orderRefund": None,
            "refRate": ref_rate,
            "score": score_str,
            "score_value": score_val,
            "score_items": score_items,
            "quality": quality,
            "conv": {"reach": str(visitors or 0), "conv": str(ov.get("支付转化率") or ""), "unit": "访客"},
            "results": {"gross": ad_rev, "roi": str(gf.get("总ROI") or ""), "click": str(gf.get("点击量") or "")},
            "adDetail": ad_detail,
            "extra": extra,
        },
        "products": products,
        "reviews": reviews,
        "people": list(cust.get("人群") or []),
        "channels": [],
        "source_modules": modules,
    }


def _normalize_pdd(shop: ShopConfig, day: str, output_dir: Path) -> dict[str, Any]:
    home_mod = _read_module(output_dir, "首页")
    home = home_mod.get("昨日经营") or {}
    home_scores = home_mod.get("评分快照") or {}
    after_mod = _read_module(output_dir, "售后")
    after = after_mod.get("退款") or {}
    ad_mod = _read_module(output_dir, "推广")
    trade = _read_module(output_dir, "交易").get("页面识别") or {}
    flow = _read_module(output_dir, "流量").get("店铺流量") or {}
    goods_mod = _read_module(output_dir, "商品经营")
    rev_mod = _read_module(output_dir, "评价")
    ops = _read_module(output_dir, "经营").get("客服汇总") or {}
    modules, post_time = _read_tasks(output_dir)

    sales = _num(home.get("成交金额"))
    orders = _int(home.get("成交订单数"))
    buyers = _int(trade.get("成交买家数"))
    visitors = _int(flow.get("店铺访客数")) or _int(home.get("商品访客数"))
    ad_total = ad_mod.get("商品推广合计") or {}
    ad = _num(ad_total.get("花费(元)")) or _num(home.get("推广花费"))
    ad_rev = _num(ad_total.get("交易额(元)"))
    ad_net_total = _num(ad_total.get("净交易额(元)"))
    refund = _num(after.get("成功退款金额"))
    shop_rate = _pct(trade.get("成交转化率"))

    ad_by_id: dict[str, dict[str, Any]] = {}
    for r in (ad_mod.get("分商品") or []):
        pid = str(r.get("商品ID") or "").strip()
        if not pid:
            continue
        if pid not in ad_by_id:
            ad_by_id[pid] = dict(r)
        else:
            # Merge multiple promotion plans (e.g. 稳定成本 + 全店托管) for the same product
            cur = ad_by_id[pid]
            for col in ("花费(元)", "净交易额(元)", "交易额(元)", "点击量", "净成交笔数"):
                a, b = _num(cur.get(col)), _num(r.get(col))
                if a is not None or b is not None:
                    cur[col] = round((a or 0.0) + (b or 0.0), 2)
    products = []
    seen_ids: set[str] = set()
    for row in goods_mod.get("商品经营") or []:
        pid = str(row.get("商品ID") or "").strip()
        title = str(row.get("商品") or "").strip()
        if not pid or not title:
            continue
        seen_ids.add(pid)
        ad_row = ad_by_id.get(pid) or {}
        uv = _int(row.get("商品访客数"))
        products.append(
            {
                "id": pid,
                "title": title,
                "value": _num(row.get("成交金额(元)")) or 0.0,
                "qty": _int(row.get("成交件数") or row.get("成交订单数")) or 0,
                "unit": "件",
                "uv": uv,
                "kind": "访客数",
                "refund": None,
                "cart": _int(row.get("商品收藏用户数")),
                "spend": _num(ad_row.get("花费(元)")),
                "adNet": _num(ad_row.get("净交易额(元)")),
                "visitors": uv,
                "negative": 0,
                "rated": 0,
            }
        )
    # Include promoted products that had spend even if absent from goods table
    for pid, ad_row in ad_by_id.items():
        if pid in seen_ids:
            continue
        title = str(ad_row.get("商品") or pid).strip()
        products.append(
            {
                "id": pid,
                "title": title,
                "value": _num(ad_row.get("交易额(元)")) or 0.0,
                "qty": _int(ad_row.get("净成交笔数")) or 0,
                "unit": "单",
                "uv": None,
                "kind": "推广",
                "refund": None,
                "cart": None,
                "spend": _num(ad_row.get("花费(元)")),
                "adNet": _num(ad_row.get("净交易额(元)")),
                "visitors": None,
                "negative": 0,
                "rated": 0,
            }
        )

    reviews = []
    for row in rev_mod.get("评价") or []:
        lvl = _int(row.get("星级"))
        reviews.append(
            {
                "at": str(row.get("评价时间") or ""),
                "title": str(row.get("商品") or ""),
                "id": str(row.get("商品ID") or ""),
                "desc": str(row.get("规格") or ""),
                "text": row.get("文字") if row.get("文字") else None,
                "level": lvl,
            }
        )

    extra: dict[str, Any] = {}
    if ad_net_total is not None:
        extra["推广净交易额"] = f"¥{ad_net_total:,.2f}"
    if ad_total.get("净实际投产比"):
        extra["净投产比"] = str(ad_total["净实际投产比"])
    if ops.get("3分钟人工回复率"):
        extra["3分钟回复率"] = str(ops["3分钟人工回复率"])
    if after.get("成功退款订单数"):
        extra["成功退款订单数"] = str(after["成功退款订单数"])

    star_val = _num(home_scores.get("综合体验星级"))
    svc_val = _num(home_scores.get("服务体验分"))
    health_val = _num(home_scores.get("商品体检分"))
    pdd_score_str = f"{star_val} / 5" if star_val is not None else ""
    pdd_score_items = [
        {"key": k, "value": v}
        for k, v in [("综合体验星级", star_val), ("服务体验分", svc_val), ("商品体检分", health_val)]
        if v is not None
    ]
    pdd_quality = (
        f"拼多多综合体验星级 {star_val}星"
        + (f"，服务体验分 {svc_val}分" if svc_val is not None else "")
        + (f"，商品体检分 {health_val}分" if health_val is not None else "")
        + (f"，店铺评价分排名 {home_scores['店铺评价分排名']}" if home_scores.get("店铺评价分排名") else "")
        + "。"
        if star_val is not None
        else ""
    )

    pdd_ad_detail = []
    for r in ad_by_id.values():
        cost = _num(r.get("花费(元)"))
        if cost is None and _num(r.get("净交易额(元)")) is None:
            continue
        pdd_ad_detail.append(
            {
                "id": str(r.get("商品ID") or ""),
                "title": str(r.get("商品") or ""),
                "cost": cost,
                "net": _num(r.get("净交易额(元)")),
                "gross": _num(r.get("交易额(元)")),
                "click": _int(r.get("点击量")) or 0,
                "purchases": _int(r.get("净成交笔数")) or 0,
            }
        )
    pdd_refunds = list(after_mod.get("退款原因") or [])

    return {
        "day": day,
        "shop_key": shop.shop_key,
        "shop_id": shop.shop_id,
        "name": shop.name,
        "platform": "拼多多",
        "team": shop.team,
        "state": _infer_state(modules, ("首页",)),
        "status_note": "",
        "post_time": post_time or datetime.now(TZ).strftime("%H:%M"),
        "collected_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "url": "https://mms.pinduoduo.com/goods/evaluation/index",
        "metrics": {
            "sales": sales,
            "orders": orders,
            "buyers": buyers,
            "ad": ad,
            "refund": refund,
            "reviews_count": len(reviews),
            "live": len([p for p in products if (p.get("value") or 0) > 0]),
            "visitors": visitors,
            "adRevenue": ad_rev,
            "shopRate": shop_rate,
            "netPay": None,
            "paidRefund": None,
            "baseMoney": None,
            "orderRefund": _int(after.get("成功退款订单数")),
            "refRate": (refund / sales) if (sales and refund is not None) else None,
            "score": pdd_score_str,
            "score_value": star_val,
            "score_items": pdd_score_items,
            "quality": pdd_quality,
            "conv": {"reach": str(visitors or 0), "conv": str(trade.get("成交转化率") or ""), "unit": "访客"},
            "results": {
                "gross": ad_rev,
                "roi": str(ad_total.get("实际投产比") or ""),
                "netRoi": str(ad_total.get("净实际投产比") or ""),
            },
            "adDetail": pdd_ad_detail,
            "refunds": pdd_refunds,
            "extra": extra,
        },
        "products": products,
        "reviews": reviews,
        "people": [],
        "channels": [],
        "source_modules": modules,
    }


def _normalize_douyin(shop: ShopConfig, day: str, output_dir: Path) -> dict[str, Any]:
    dd = _read_module(output_dir, "抖店").get("经营") or {}
    lp_mod = _read_module(output_dir, "罗盘")
    lp = lp_mod.get("经营") or {}
    finance = lp_mod.get("收支") or {}
    goods_mod = _read_module(output_dir, "商品")
    exp = _read_module(output_dir, "体验")
    rev_mod = _read_module(output_dir, "评价")
    modules, post_time = _read_tasks(output_dir)

    sales = _num(lp.get("成交金额")) or _num(dd.get("成交金额"))
    orders = _int(lp.get("成交订单数")) or _int(dd.get("成交订单数"))
    buyers = _int(lp.get("成交人数")) or _int(dd.get("成交人数"))
    visitors = _int(lp.get("商品点击人数")) or _int(dd.get("商品点击人数"))
    goods_rows = goods_mod.get("明细") or []
    if orders is None and goods_rows:
        order_vals = [_int(r.get("成交订单数")) for r in goods_rows if _int(r.get("成交订单数")) is not None]
        if order_vals:
            orders = sum(order_vals)
    if buyers is None:
        aov = _num(lp.get("客单价"))
        if sales and aov and aov > 0:
            buyers = max(1, round(sales / aov))
        elif goods_rows:
            buyer_vals = [_int(r.get("成交人数")) for r in goods_rows if _int(r.get("成交人数")) is not None]
            if buyer_vals:
                buyers = sum(buyer_vals)
    if visitors is None and goods_rows:
        click_vals = [_int(r.get("商品点击人数")) for r in goods_rows if _int(r.get("商品点击人数")) is not None]
        if click_vals:
            visitors = sum(click_vals)
    ad = _num(finance.get("投放消耗（店铺被投）"))
    paid_refund = (
        _num(lp.get("退款金额（支付时间）"))
        or _num(dd.get("退款金额·支付时间"))
        or _num(finance.get("退款金额"))
    )
    refund = _num(lp.get("退款金额（退款时间）"))
    if refund is None:
        refund = paid_refund
    net_pay = _num(lp.get("结算金额"))
    if net_pay is None and sales is not None and paid_refund is not None:
        net_pay = round(sales - paid_refund, 2)
    ref_rate = (paid_refund / sales) if (sales and paid_refund is not None) else None
    shop_rate = (buyers / visitors) if (buyers and visitors) else None

    products = []
    for row in goods_mod.get("明细") or []:
        pid = str(row.get("商品ID") or "").strip()
        title = str(row.get("商品") or "").strip()
        if not pid or not title:
            continue
        clicks = _int(row.get("商品点击人数"))
        products.append(
            {
                "id": pid,
                "title": title,
                "value": _num(row.get("成交金额")) or 0.0,
                "qty": _int(row.get("成交订单数") or row.get("成交件数")) or 0,
                "unit": "单",
                "uv": clicks,
                "kind": "点击人数",
                "refund": _num(row.get("退款金额（支付时间）")) or 0.0,
                "cart": None,
                "spend": None,
                "adNet": None,
                "visitors": clicks,
                "negative": 0,
                "rated": 0,
            }
        )

    reviews = []
    for row in rev_mod.get("明细") or []:
        lvl = _int(row.get("评分") or row.get("星级"))
        reviews.append(
            {
                "at": str(row.get("评价时间") or row.get("时间") or ""),
                "title": str(row.get("商品") or ""),
                "id": str(row.get("商品ID") or ""),
                "desc": str(row.get("规格") or ""),
                "text": row.get("内容") or row.get("评价") or None,
                "level": lvl,
            }
        )

    scores = exp.get("评分") or {}
    total_score = _num(scores.get("我的总分"))
    score_str = f"{int(total_score) if total_score is not None and total_score.is_integer() else total_score} / 100" if total_score is not None else ""
    dy_score_items = [
        {"key": k, "value": _num(scores.get(k))}
        for k in ("商品体验", "物流体验", "服务体验")
        if _num(scores.get(k)) is not None
    ]
    quality = (
        f"抖店体验分 {scores.get('我的总分')}，商品体验 {scores.get('商品体验','-')}，物流体验 {scores.get('物流体验','-')}，服务体验 {scores.get('服务体验','-')}。"
        if total_score is not None
        else ""
    )
    plat_comm = _num(finance.get("平台佣金（预估口径）"))
    kol_comm = _num(finance.get("达人佣金（预估口径）"))
    dy_fees = (
        round((plat_comm or 0.0) + (kol_comm or 0.0), 2)
        if (plat_comm is not None or kol_comm is not None)
        else None
    )
    dy_roi = round(sales / ad, 2) if (ad and ad > 0 and sales is not None) else None
    dy_net_roi = round(net_pay / ad, 2) if (ad and ad > 0 and net_pay is not None) else None
    dy_results = (
        {
            "gross": sales,
            "roi": f"{dy_roi:.2f}",
            "netRoi": f"{dy_net_roi:.2f}" if dy_net_roi is not None else "",
        }
        if dy_roi is not None
        else None
    )
    dy_ad_detail = (
        [
            {
                "id": "douyin-total-ad",
                "title": "抖音全店投放汇总（整店口径）",
                "cost": ad,
                "gross": sales,
                "net": net_pay,
                "click": visitors or 0,
            }
        ]
        if (ad is not None and ad > 0)
        else []
    )

    extra: dict[str, Any] = {}
    if net_pay is not None:
        extra["结算金额"] = f"¥{net_pay:,.2f}"
    if paid_refund is not None:
        extra["支付时间退款"] = f"¥{paid_refund:,.2f}"
    if dy_roi is not None:
        extra["整店投产比"] = f"{dy_roi:.2f}"
    if finance.get("平台佣金（预估口径）"):
        extra["平台佣金"] = f"¥{finance['平台佣金（预估口径）']}"
    if finance.get("达人佣金（预估口径）"):
        extra["达人佣金"] = f"¥{finance['达人佣金（预估口径）']}"

    return {
        "day": day,
        "shop_key": shop.shop_key,
        "shop_id": shop.shop_id,
        "name": shop.name,
        "platform": "抖音",
        "team": shop.team,
        "state": _infer_state(modules, ("罗盘",)),
        "status_note": "",
        "post_time": post_time or datetime.now(TZ).strftime("%H:%M"),
        "collected_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "url": "https://fxg.jinritemai.com/ffa/g/comment",
        "metrics": {
            "sales": sales,
            "orders": orders,
            "buyers": buyers,
            "ad": ad,
            "refund": refund,
            "reviews_count": len(reviews),
            "live": len([p for p in products if (p.get("value") or 0) > 0]),
            "visitors": visitors,
            "adRevenue": sales if (ad and ad > 0) else None,
            "shopRate": shop_rate,
            "netPay": net_pay,
            "paidRefund": paid_refund,
            "baseMoney": sales,
            "orderRefund": _int(lp.get("退款订单数（退款时间）") or dd.get("退款订单数·退款时间")),
            "refRate": ref_rate,
            "score": score_str,
            "score_value": total_score,
            "score_items": dy_score_items,
            "quality": quality,
            "fees": dy_fees,
            "conv": {
                "reach": str(visitors or 0),
                "conv": f"{shop_rate * 100:.2f}%" if shop_rate is not None else "",
                "unit": "点击人数",
            },
            "results": dy_results,
            "adDetail": dy_ad_detail,
            "extra": extra,
        },
        "products": products,
        "reviews": reviews,
        "people": [],
        "channels": list(lp_mod.get("成交载体") or []),
        "source_modules": modules,
    }


def _normalize_taobao(shop: ShopConfig, day: str, output_dir: Path) -> dict[str, Any]:
    out = _normalize_tmall(shop, day, output_dir)
    out["platform"] = "淘宝"
    return out


def _normalize_jd(shop: ShopConfig, day: str, output_dir: Path) -> dict[str, Any]:
    jm = _read_module(output_dir, "京麦").get("昨日经营") or {}
    sz = _read_module(output_dir, "商智").get("昨日经营") or {}
    merged = {**jm, **sz}
    modules, post_time = _read_tasks(output_dir)

    sales = _num(merged.get("成交金额"))
    orders = _int(merged.get("成交订单数"))
    buyers = _int(merged.get("成交买家数"))
    visitors = _int(merged.get("访客数"))
    ad = _num(merged.get("推广花费"))
    ad_rev = _num(merged.get("推广成交额"))
    refund = _num(merged.get("退款金额"))
    star = _num(merged.get("店铺星级"))
    shop_rate = (buyers / visitors) if (buyers and visitors) else None
    ref_rate = (refund / sales) if (sales and refund is not None) else None

    return {
        "day": day,
        "shop_key": shop.shop_key,
        "shop_id": shop.shop_id,
        "name": shop.name,
        "platform": "京东",
        "team": shop.team,
        "state": _infer_state(modules, ("京麦",)),
        "status_note": "",
        "post_time": post_time or datetime.now(TZ).strftime("%H:%M"),
        "collected_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "url": "https://shop.jd.com/jdm/home",
        "metrics": {
            "sales": sales,
            "orders": orders,
            "buyers": buyers,
            "ad": ad,
            "refund": refund,
            "reviews_count": 0,
            "live": 0,
            "visitors": visitors,
            "adRevenue": ad_rev,
            "shopRate": shop_rate,
            "netPay": round(sales - refund, 2) if (sales is not None and refund is not None) else None,
            "paidRefund": refund,
            "baseMoney": sales,
            "orderRefund": None,
            "refRate": ref_rate,
            "score": f"{star} / 5" if star is not None else "",
            "score_value": star,
            "score_items": [{"key": "店铺星级", "value": star}] if star is not None else [],
            "quality": f"京东店铺星级 {star}。" if star is not None else "",
            "extra": {},
        },
        "products": [],
        "reviews": [],
        "people": [],
        "channels": [],
        "source_modules": modules,
    }


NORMALIZERS: dict[str, Callable[[ShopConfig, str, Path], dict[str, Any]]] = {
    "tmall": _normalize_tmall,
    "taobao": _normalize_taobao,
    "pdd": _normalize_pdd,
    "douyin": _normalize_douyin,
    "jd": _normalize_jd,
}

SUPPORTED_PLATFORMS: set[str] = set(NORMALIZERS.keys())


def normalize_shop_output(shop: ShopConfig, *, day: str, output_dir: Path) -> dict[str, Any]:
    fn = NORMALIZERS.get(shop.platform)
    if not fn:
        raise ValueError(f"尚未适配的平台适配器: {shop.platform}")
    return fn(shop, day, output_dir)
