"""Unit tests for ShopPulse multi-platform shop normalizers."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[2] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.shop_ingest import ShopDailyReportPayload
from collector.config import ShopConfig
from collector.shops.normalizers import (
    SUPPORTED_PLATFORMS,
    build_status_payload,
    normalize_shop_output,
)


def test_supported_platforms_registry():
    assert {"pdd", "tmall", "taobao", "douyin", "jd"}.issubset(SUPPORTED_PLATFORMS)


def test_build_status_payload_validates_for_server():
    shop = ShopConfig(
        shop_key="tmall:demo_shop_2",
        platform="tmall",
        name="青石家居天猫旗舰店",
        bit_seq=2,
    )
    payload = build_status_payload(
        shop,
        day="2026-12-18",
        state="待人工验证",
        status_note="Bit 2 号触发滑块验证，请人工处理",
    )
    model = ShopDailyReportPayload.model_validate(payload)
    assert model.state == "待人工验证"
    assert model.platform == "天猫"
    assert model.metrics.sales is None


def test_normalize_pdd_score_snapshot_and_jd(tmp_path: Path):
    pdd_dir = tmp_path / "pdd"
    pdd_dir.mkdir()
    (pdd_dir / "首页.json").write_text(
        json.dumps(
            {
                "数据": {
                    "昨日经营": {"成交金额": "1200.50", "成交订单数": "20", "推广花费": "100.00", "商品访客数": "500"},
                    "评分快照": {"综合体验星级": "4.8", "服务体验分": "3.6", "商品体检分": "98", "店铺评价分排名": "40.11%"},
                }
            },
            ensure_ascii=False,
        )
    )
    pdd_model = ShopDailyReportPayload.model_validate(
        normalize_shop_output(
            ShopConfig(shop_key="pdd:demo_999", platform="pdd", name="澄川测试拼多多", shop_id="DEMO999", bit_seq=7),
            day="2026-12-18",
            output_dir=pdd_dir,
        )
    )
    assert pdd_model.metrics.score == "4.8 / 5"
    assert pdd_model.metrics.score_value == 4.8
    assert len(pdd_model.metrics.score_items) == 3

    jd_dir = tmp_path / "jd"
    jd_dir.mkdir()
    (jd_dir / "京麦.json").write_text(
        json.dumps(
            {
                "数据": {
                    "昨日经营": {
                        "成交金额": "2580.00",
                        "成交订单数": "31",
                        "成交买家数": "29",
                        "访客数": "820",
                        "退款金额": "120.00",
                        "推广花费": "210.00",
                        "店铺星级": "4.6",
                    }
                }
            },
            ensure_ascii=False,
        )
    )
    (jd_dir / "任务.json").write_text(
        json.dumps({"任务": {"京麦": {"状态": "已读取", "完成": True}}, "结束时间": "2026-12-19 10:12:00"}, ensure_ascii=False)
    )
    jd_model = ShopDailyReportPayload.model_validate(
        normalize_shop_output(
            ShopConfig(shop_key="jd:demo_888", platform="jd", name="京东测试旗舰店", shop_id="DEMO888", bit_seq=8),
            day="2026-12-18",
            output_dir=jd_dir,
        )
    )
    assert jd_model.platform == "京东"
    assert jd_model.metrics.sales == 2580.0
    assert jd_model.metrics.score_value == 4.6
    assert jd_model.state == "完整"


def test_normalize_douyin_refund_and_goods_fallbacks(tmp_path: Path):
    dy_dir = tmp_path / "dy_fb"
    dy_dir.mkdir()
    (dy_dir / "罗盘.json").write_text(
        json.dumps(
            {
                "数据": {
                    "经营": {"成交金额": "2847.10", "客单价": "97.63"},
                    "收支": {"投放消耗（店铺被投）": "490.64", "退款金额": "742.42", "结算金额": "2094.80"},
                }
            },
            ensure_ascii=False,
        )
    )
    (dy_dir / "商品.json").write_text(
        json.dumps(
            {
                "数据": {
                    "明细": [
                        {"商品ID": "1", "商品": "A", "成交金额": "2000", "成交订单数": "20", "成交人数": "20", "商品点击人数": "300"},
                        {"商品ID": "2", "商品": "B", "成交金额": "847.10", "成交订单数": "9", "成交人数": "9", "商品点击人数": "227"},
                    ]
                }
            },
            ensure_ascii=False,
        )
    )
    (dy_dir / "任务.json").write_text(
        json.dumps({"任务": {"罗盘": {"状态": "已读取", "完成": True}}, "结束时间": "2026-12-23 10:00:00"}, ensure_ascii=False)
    )
    dy_model = ShopDailyReportPayload.model_validate(
        normalize_shop_output(
            ShopConfig(shop_key="douyin:demo_fb", platform="douyin", name="抖店测试", bit_seq=3),
            day="2026-12-22",
            output_dir=dy_dir,
        )
    )
    assert dy_model.metrics.refund == 742.42
    assert dy_model.metrics.orders == 29
    assert dy_model.metrics.buyers == 29
    assert dy_model.metrics.visitors == 527
