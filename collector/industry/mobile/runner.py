"""Daemon-integrated runner for 4-platform real-device ADB industry collection.

Communicates with the dashboard server purely over HTTP (`COLLECTOR_API_TOKEN`)
with automatic offline outbox fallback, so the local collector can run on an
M4 16+256 machine while the dashboard web server is hosted remotely.
"""

from __future__ import annotations

import random
import time
import urllib.parse
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from ...client import SyncClient
from ...config import CollectorConfig
from .adb_device import AdbDevice, DeviceBlockedError, DeviceError, list_devices
from .douyin import DouyinMallCollector
from .jd import JdMobileCollector
from .pdd import PddMobileCollector
from .taobao import TaobaoMobileCollector

TZ = ZoneInfo("Asia/Shanghai")

PLATFORM_LABELS = {
    "pdd": "拼多多",
    "douyin": "抖音商城",
    "taobao": "淘宝/天猫",
    "jd": "京东",
}

# Per-platform conservative anti-risk pacing profiles (stability over raw speed)
PLATFORM_PACING = {
    "pdd": {"kw_gap": (9.0, 14.0), "detail_gap": (7.0, 11.0), "max_kw_per_round": 5},
    "douyin": {"kw_gap": (9.0, 14.0), "detail_gap": (7.0, 11.0), "max_kw_per_round": 5},
    "taobao": {"kw_gap": (10.0, 16.0), "detail_gap": (8.0, 12.0), "max_kw_per_round": 4},
    "jd": {"kw_gap": (15.0, 24.0), "detail_gap": (12.0, 18.0), "max_kw_per_round": 3},
}


def _human_cooldown(lo: float, hi: float) -> float:
    """Randomized cooldown with a 20% chance of an extra human-like reading pause."""
    base = random.uniform(lo, hi)
    if random.random() < 0.20:
        base += random.uniform(3.0, 9.0)
    return base


def probe_mobile_devices() -> dict[str, Any]:
    """Quick, non-throwing ADB probe for the local Collector Console UI."""
    try:
        raw = list_devices()
    except DeviceError as exc:
        return {"ok": False, "adb_available": False, "error": str(exc), "devices": []}
    except Exception as exc:
        return {"ok": False, "adb_available": False, "error": str(exc), "devices": []}

    enriched: list[dict[str, Any]] = []
    for item in raw:
        serial = item.get("serial") or ""
        state = item.get("state") or "unknown"
        entry: dict[str, Any] = {
            "serial": serial,
            "state": state,
            "model": item.get("model") or "",
            "android_version": "",
            "width": 0,
            "height": 0,
            "ready": state == "device",
        }
        if state == "device" and serial:
            try:
                dev = AdbDevice(serial=serial)
                info = dev.info()
                entry["model"] = str(info.get("model") or entry["model"])
                entry["android_version"] = str(info.get("android_version") or "")
                entry["width"] = int(info.get("width") or 0)
                entry["height"] = int(info.get("height") or 0)
            except Exception:
                pass
        enriched.append(entry)

    ready_count = sum(1 for d in enriched if d["ready"])
    return {
        "ok": True,
        "adb_available": True,
        "ready_count": ready_count,
        "devices": enriched,
        "error": "" if ready_count > 0 else "未检测到已授权的 Android 设备，请检查 USB 调试连接",
    }


class MobileIndustryRunner:
    """Runs 4-platform ADB search + followed product detail collection and uploads via HTTP."""

    def __init__(
        self,
        *,
        cfg: CollectorConfig,
        client: SyncClient,
        runtime_dir: Path,
        logger: Callable[[str, str], None],
        on_progress: Callable[[str, dict[str, Any]], None] | None = None,
    ) -> None:
        self.cfg = cfg
        self.client = client
        self.runtime_dir = runtime_dir
        self.log = logger
        self.on_progress = on_progress

    def _fetch_server_plan(
        self,
        platforms: list[str],
        *,
        keyword_limit: int,
        detail_limit: int,
    ) -> dict[str, dict[str, Any]]:
        qs = urllib.parse.urlencode(
            {
                "platforms": ",".join(platforms),
                "keyword_limit": keyword_limit,
                "detail_limit": detail_limit,
            }
        )
        try:
            code, data = self.client.get(f"/api/collector/mobile/plan?{qs}", timeout=15)
            if 200 <= code < 300 and isinstance(data.get("plan"), dict):
                return data["plan"]
        except Exception as exc:
            self.log("warn", f"拉取服务端手机采集清单失败，回退本地关键词配置: {exc}")
        return {}

    def _emit(self, platform: str, status: dict[str, Any]) -> None:
        if self.on_progress:
            self.on_progress(platform, status)

    def run_cycle(
        self,
        *,
        platforms: list[str] | None = None,
        keywords: list[str] | None = None,
        manual: bool = False,
    ) -> dict[str, Any]:
        mob = self.cfg.mobile_industry
        target_platforms = [
            p for p in (platforms or mob.platforms) if p in PLATFORM_LABELS
        ] or ["pdd", "douyin", "taobao", "jd"]

        try:
            dev = AdbDevice(serial=mob.serial or None)
            dev.ensure_awake()
            dev_info = dev.info()
        except DeviceBlockedError as exc:
            self.log("warn", f"手机采集暂停：{exc}")
            return {"ok": False, "state": "blocked", "error": str(exc), "platforms": {}}
        except DeviceError as exc:
            self.log("warn", f"手机未就绪，跳过本轮真机采集：{exc}")
            return {"ok": False, "state": "no_device", "error": str(exc), "platforms": {}}

        today = datetime.now(TZ).date().isoformat()
        self.log(
            "info",
            f"开始手机真机行业采集（设备 {dev_info['model'] or dev.serial} · 平台：{', '.join(PLATFORM_LABELS[p] for p in target_platforms)}）",
        )

        # Pull server active keyword rotation plan & followed products
        server_plan = self._fetch_server_plan(
            target_platforms,
            keyword_limit=mob.keyword_limit,
            detail_limit=mob.detail_limit,
        )

        collectors = {
            "pdd": PddMobileCollector(dev, log=lambda m: self.log("info", m)),
            "douyin": DouyinMallCollector(dev, log=lambda m: self.log("info", m)),
            "taobao": TaobaoMobileCollector(dev, log=lambda m: self.log("info", m)),
            "jd": JdMobileCollector(dev, log=lambda m: self.log("info", m)),
        }

        per_platform: dict[str, dict[str, Any]] = {}
        total_searches = 0
        total_details = 0
        blocked_count = 0
        error_count = 0

        for plat in target_platforms:
            label = PLATFORM_LABELS[plat]
            col = collectors[plat]
            p_plan = server_plan.get(plat) or {}
            pacing = PLATFORM_PACING.get(plat, {"kw_gap": (3.0, 5.0), "detail_gap": (3.0, 5.0), "max_kw_per_round": None})
            if keywords:
                plat_keywords = keywords
            elif mob.keywords:
                plat_keywords = mob.keywords
            else:
                # Default: auto-rotate active keywords from server「关键词管理」
                plat_keywords = p_plan.get("keywords") or []
                cap = pacing.get("max_kw_per_round")
                if cap and len(plat_keywords) > cap:
                    plat_keywords = plat_keywords[:cap]
                if not plat_keywords and not p_plan.get("done_today_keywords"):
                    plat_keywords = ["泡澡桶"]
            plat_products = (p_plan.get("products") or [])[: mob.detail_limit]

            started_at = datetime.now(TZ).strftime("%H:%M:%S")
            self._emit(
                plat,
                {
                    "platform": plat,
                    "label": label,
                    "day": today,
                    "state": "采集中",
                    "searches": 0,
                    "details": 0,
                    "message": f"正在采集 {len(plat_keywords)} 词 + {len(plat_products)} 款竞品…",
                    "updated_at": started_at,
                },
            )

            p_searches = 0
            p_details = 0
            messages: list[str] = []
            p_state = "完成"

            try:
                kw_gap_lo, kw_gap_hi = pacing["kw_gap"]
                det_gap_lo, det_gap_hi = pacing["detail_gap"]
                for idx, kw in enumerate(plat_keywords):
                    if idx > 0:
                        cool = _human_cooldown(kw_gap_lo, kw_gap_hi)
                        if cool >= 6:
                            self.log("info", f"[手机·{label}] 防风控随机冷却 {cool:.1f}s 后继续下一词…")
                        time.sleep(cool)
                    sdoc = col.collect_search_pair(
                        kw,
                        limit=mob.search_limit,
                        capture_thumbs=mob.capture_thumbs,
                    )
                    ok, res = self.client.send_or_queue(
                        "/api/collector/mobile/submit",
                        {
                            "node_id": self.cfg.node_id,
                            "kind": "search",
                            "day": today,
                            "term": kw,
                            "result": sdoc,
                        },
                    )
                    p_searches += 1
                    total_searches += 1
                    err_detail = res.get("detail") or res.get("error") or ""
                    msg = str(
                        res.get("message")
                        or (f"提交校验未通过: {err_detail}" if err_detail else ("已入发件箱待补传" if not ok else "已上传"))
                    )
                    messages.append(f"{kw}: {msg}")
                    self.log("info" if ok else "warn", f"[手机·{label}] 搜索「{kw}」-> {msg}")

                for prod in plat_products:
                    cool = _human_cooldown(det_gap_lo, det_gap_hi)
                    if cool >= 6:
                        self.log("info", f"[手机·{label}] 防风控随机冷却 {cool:.1f}s 后采竞品详情…")
                    time.sleep(cool)
                    gid = str(prod.get("goods_id") or "").strip()
                    if not gid:
                        continue
                    if plat == "pdd":
                        ddoc = col.collect_product_detail(
                            gid,
                            max_reviews=mob.max_reviews,
                            capture_thumb=mob.capture_thumbs,
                        )
                    elif plat == "douyin":
                        ddoc = col.collect_product_detail_by_id(
                            gid,
                            max_reviews=mob.max_reviews,
                            capture_thumb=mob.capture_thumbs,
                        )
                    elif plat == "taobao":
                        ddoc = col.collect_product_detail(
                            gid,
                            sub_platform=str(prod.get("platform") or "天猫"),
                            max_reviews=mob.max_reviews,
                            capture_thumb=mob.capture_thumbs,
                        )
                    else:
                        ddoc = col.collect_product_detail(
                            gid,
                            max_reviews=mob.max_reviews,
                            capture_thumb=mob.capture_thumbs,
                        )
                    ok, res = self.client.send_or_queue(
                        "/api/collector/mobile/submit",
                        {
                            "node_id": self.cfg.node_id,
                            "kind": "detail",
                            "day": today,
                            "term": "",
                            "result": ddoc,
                        },
                    )
                    p_details += 1
                    total_details += 1
                    err_detail = res.get("detail") or res.get("error") or ""
                    dmsg = str(
                        res.get("message")
                        or (f"提交校验未通过: {err_detail}" if err_detail else ("已入发件箱待补传" if not ok else "已上传"))
                    )
                    self.log("info" if ok else "warn", f"[手机·{label}] 竞品 {gid} -> {dmsg}")
            except DeviceBlockedError as exc:
                p_state = "待人工验证"
                blocked_count += 1
                messages.append(str(exc))
                self.log("warn", f"[手机·{label}] 触发拦截已暂停：{exc}")
            except Exception as exc:
                p_state = "异常"
                error_count += 1
                messages.append(str(exc))
                self.log("error", f"[手机·{label}] 采集异常：{exc}")

            status_rec = {
                "platform": plat,
                "label": label,
                "day": today,
                "state": p_state,
                "searches": p_searches,
                "details": p_details,
                "message": "；".join(messages[:2]) if messages else "已完成",
                "updated_at": datetime.now(TZ).strftime("%H:%M:%S"),
            }
            per_platform[plat] = status_rec
            self._emit(plat, status_rec)
            time.sleep(_human_cooldown(6.0, 11.0))

        overall_ok = (total_searches + total_details) > 0 and error_count == 0 and blocked_count == 0
        summary_text = (
            f"搜索 {total_searches} 组 · 详情 {total_details} 款"
            + (f" · 阻断 {blocked_count}" if blocked_count else "")
            + (f" · 异常 {error_count}" if error_count else "")
        )
        self.log("info", f"本轮手机真机行业采集结束：{summary_text}")
        return {
            "ok": overall_ok or (total_searches + total_details > 0),
            "day": today,
            "device": dev_info,
            "searches": total_searches,
            "details": total_details,
            "blocked": blocked_count,
            "errors": error_count,
            "summary": summary_text,
            "platforms": per_platform,
        }
