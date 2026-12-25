"""Unified CLI runner for 4-platform real-device ADB industry collection.

Platforms:
  - pdd    (拼多多 App)
  - douyin (抖音商城版 App)
  - taobao (淘宝/天猫 App)
  - jd     (京东 App)

Usage:
    PYTHONPATH=. backend/.venv/bin/python -m collector.industry.mobile.cli \
        --platforms douyin,taobao,jd \
        --keywords "泡澡桶" \
        --from-db \
        --limit 20 --save-db
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import random
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from .adb_device import AdbDevice, DeviceBlockedError, DeviceError
from .douyin import DouyinMallCollector
from .jd import JdMobileCollector
from .pdd import PddMobileCollector
from .taobao import TaobaoMobileCollector

TZ = ZoneInfo("Asia/Shanghai")

PLATFORM_DB_NAMES = {
    "pdd": ("拼多多",),
    "douyin": ("抖音",),
    "taobao": ("天猫", "淘宝"),
    "jd": ("京东",),
}


def _save_artifacts(out_dir: Path, payload: dict[str, Any]) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    thumbs_dir = out_dir / "thumbs"
    thumbs_dir.mkdir(exist_ok=True)

    def _strip(obj: Any, prefix: str) -> Any:
        if isinstance(obj, dict):
            copy = {}
            for k, v in obj.items():
                if k == "thumb_b64" and isinstance(v, str) and v:
                    raw = base64.b64decode(v)
                    sha = hashlib.sha256(raw).hexdigest()[:12]
                    ext = "webp" if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP" else "jpg"
                    p = thumbs_dir / f"{prefix}_{sha}.{ext}"
                    p.write_bytes(raw)
                    copy["thumb_file"] = str(p.relative_to(out_dir))
                else:
                    copy[k] = _strip(v, prefix)
            return copy
        if isinstance(obj, list):
            return [_strip(x, f"{prefix}_{i}") for i, x in enumerate(obj, 1)]
        return obj

    clean = _strip(payload, "mob")
    out_file = out_dir / "mobile_snapshot.json"
    out_file.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    return out_file


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="四平台真机 ADB 行业采集统一入口")
    parser.add_argument(
        "--platforms",
        default="douyin,taobao,jd,pdd",
        help="逗号分隔: pdd,douyin,taobao,jd",
    )
    parser.add_argument("--serial", default="", help="指定 ADB 设备序列号")
    parser.add_argument("--keywords", default="泡澡桶", help="逗号分隔搜索关键词")
    parser.add_argument(
        "--from-db",
        action="store_true",
        help="自动从行业库读取各平台重点关注竞品进行详情跟踪",
    )
    parser.add_argument(
        "--detail-limit",
        type=int,
        default=2,
        help="每个平台从行业库读取的详情跟踪上限（默认 2，控制低频防风控）",
    )
    parser.add_argument("--limit", type=int, default=20, help="每个排序抓取前 N 名（默认 20）")
    parser.add_argument("--max-reviews", type=int, default=14, help="详情页抓取评价上限")
    parser.add_argument("--no-thumbs", action="store_true", help="不裁剪缩略图")
    parser.add_argument("--save-db", action="store_true", help="采集后直接写入后端行业库")
    parser.add_argument("--out", default="", help="输出目录")
    args = parser.parse_args(argv)

    platforms = [p.strip().lower() for p in args.platforms.split(",") if p.strip()]
    keywords = [k.strip() for k in args.keywords.split(",") if k.strip()]
    capture_thumbs = not args.no_thumbs

    repo_root = Path(__file__).resolve().parents[3]
    if args.from_db or args.save_db:
        if str(repo_root / "backend") not in sys.path:
            sys.path.insert(0, str(repo_root / "backend"))

    followed_by_plat: dict[str, list[dict[str, Any]]] = {p: [] for p in platforms}
    if args.from_db:
        from app.industry_db import db as industry_db

        with industry_db() as c:
            for p in platforms:
                db_names = list(PLATFORM_DB_NAMES.get(p, ()))
                if not db_names:
                    continue
                rows = c.execute(
                    """select id, platform, goods_id, shop, title from products
                       where platform=any(%s) and following and resolved_id is null
                         and goods_id is not null
                       order by id limit %s""",
                    (db_names, args.detail_limit),
                ).fetchall()
                followed_by_plat[p] = [dict(r) for r in rows]

    dev = AdbDevice(serial=args.serial or None)
    today = datetime.now(TZ).date()
    out_dir = (
        Path(args.out)
        if args.out
        else Path(__file__).resolve().parents[2] / "runtime" / "mobile" / "all" / today.isoformat()
    )

    searches: list[dict[str, Any]] = []
    details: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []

    collectors = {
        "pdd": PddMobileCollector(dev),
        "douyin": DouyinMallCollector(dev),
        "taobao": TaobaoMobileCollector(dev),
        "jd": JdMobileCollector(dev),
    }

    for p in platforms:
        col = collectors.get(p)
        if not col:
            continue
        print(f"\n==================== 平台: {p} ====================", flush=True)
        try:
            for kw in keywords:
                doc = col.collect_search_pair(kw, limit=args.limit, capture_thumbs=capture_thumbs)
                searches.append(doc)
                if args.save_db:
                    from app.industry_db import db as industry_db
                    from app.mobile_ingest import save_mobile_search_pair

                    with industry_db() as c:
                        msg = save_mobile_search_pair(c, doc, today, kw)
                        print(f"[入库·搜索] {p}/{kw}: {msg}", flush=True)
                time.sleep(random.uniform(2.0, 3.2))

            for prod in followed_by_plat.get(p, []):
                gid = str(prod["goods_id"])
                if p == "pdd":
                    ddoc = col.collect_product_detail(
                        gid, max_reviews=args.max_reviews, capture_thumb=capture_thumbs
                    )
                elif p == "douyin":
                    ddoc = col.collect_product_detail_by_id(
                        gid, max_reviews=args.max_reviews, capture_thumb=capture_thumbs
                    )
                elif p == "taobao":
                    ddoc = col.collect_product_detail(
                        gid,
                        sub_platform=prod["platform"],
                        max_reviews=args.max_reviews,
                        capture_thumb=capture_thumbs,
                    )
                else:
                    ddoc = col.collect_product_detail(
                        gid, max_reviews=args.max_reviews, capture_thumb=capture_thumbs
                    )
                details.append(ddoc)
                if args.save_db:
                    from app.industry_db import db as industry_db
                    from app.mobile_ingest import save_mobile_product_detail

                    with industry_db() as c:
                        state, msg = save_mobile_product_detail(c, ddoc, today)
                        print(f"[入库·详情] {p}/{gid} ({state}): {msg}", flush=True)
                time.sleep(random.uniform(2.0, 3.2))
        except DeviceBlockedError as exc:
            print(f"[BLOCKED] {p}: {exc}", file=sys.stderr, flush=True)
            errors.append({"platform": p, "state": "blocked", "error": str(exc)})
        except (DeviceError, ValueError, RuntimeError) as exc:
            print(f"[ERROR] {p}: {exc}", file=sys.stderr, flush=True)
            errors.append({"platform": p, "state": "error", "error": str(exc)})

    payload = {
        "day": today.isoformat(),
        "collected_at": datetime.now(TZ).isoformat(timespec="seconds"),
        "device": dev.info(),
        "searches": searches,
        "details": details,
        "errors": errors,
    }
    saved = _save_artifacts(out_dir, payload)
    print(f"\n[完成] 快照已保存: {saved} (搜索 {len(searches)} 组, 详情 {len(details)} 款, 异常 {len(errors)} 项)")
    return 0 if not errors else 2


if __name__ == "__main__":
    raise SystemExit(main())
