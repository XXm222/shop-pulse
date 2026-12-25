"""Unit tests for Pinduoduo real-device ADB XML parsers and privacy/risk guards."""

from __future__ import annotations

import xml.etree.ElementTree as ET

import pytest

from collector.industry.mobile.adb_device import AdbDevice, DeviceBlockedError
from collector.industry.mobile.pdd import (
    parse_detail_middle,
    parse_detail_top,
    parse_review_tags,
    parse_reviews_screen,
    parse_search_cards,
    parse_sku_sheet,
)


def test_parse_search_cards_extracts_title_ad_price_sales_and_order():
    xml = ET.fromstring(
        """
        <hierarchy>
          <node class="androidx.recyclerview.widget.RecyclerView" bounds="[0,550][1200,2600]">
            <node class="android.widget.FrameLayout" bounds="[620,600][1185,1400]">
              <node text="广告" bounds="[1116,1112][1200,1161]" />
              <node resource-id="com.xunmeng.pinduoduo:id/tv_title"
                    text="【欧巢】成"
                    content-desc="【欧巢】成人浴桶大人浴桶家用全身沐浴桶保温泡澡桶折叠浴缸"
                    bounds="[631,1175][1174,1236]" />
              <node text="一体成型" bounds="[631,1253][794,1305]" />
              <node text="5.2万人收藏" bounds="[807,1253][1027,1305]" />
              <node content-desc="券后¥54.9热卖中" bounds="[625,1315][1180,1396]" />
            </node>
            <node class="android.widget.FrameLayout" bounds="[15,600][580,1400]">
              <node resource-id="com.xunmeng.pinduoduo:id/tv_title"
                    text="【欧巢】泡"
                    content-desc="【欧巢】泡澡桶大人折叠浴桶成人洗澡桶家用儿童洗澡盆"
                    bounds="[26,1175][569,1236]" />
              <node text="防水布材质" bounds="[26,1253][228,1305]" />
              <node text="全店总售121万+件" bounds="[274,1320][558,1380]" />
              <node content-desc="秒杀价¥52热卖中" bounds="[20,1315][575,1396]" />
            </node>
          </node>
        </hierarchy>
        """
    )
    cards = parse_search_cards(xml, screen_height=2670)
    assert len(cards) == 2
    # Left card sorts before right card on same row
    assert cards[0]["is_ad"] is False
    assert cards[0]["price"] == "¥52"
    assert cards[0]["price_note"] == "秒杀价"
    assert cards[0]["sales"] == "全店总售121万+件"
    assert "泡澡桶大人折叠浴桶" in cards[0]["title"]

    assert cards[1]["is_ad"] is True
    assert cards[1]["price"] == "¥54.9"
    assert cards[1]["price_note"] == "券后"
    assert cards[1]["fav"] == "5.2万人收藏"


def test_parse_detail_top_and_middle():
    top_xml = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="券前¥54券后52总售12.7万+件" bounds="[0,1200][1200,1415]" />
          <node resource-id="com.xunmeng.pinduoduo:id/tv_title"
                content-desc="【欧巢】泡澡桶大人折叠浴桶成人洗澡桶"
                bounds="[39,1651][1161,1869]" />
          <node text="2元平台券" bounds="[39,1446][279,1508]" />
          <node text="24小时内500+人拼单" bounds="[51,1906][497,1967]" />
          <node content-desc="欧巢旗舰店100%正品" bounds="[0,2003][1200,2114]" />
          <node text="# 第1名 # 百亿补贴·沐浴桶/沐浴盆畅销榜" bounds="[0,2149][917,2273]" />
        </hierarchy>
        """
    )
    top = parse_detail_top(top_xml)
    assert top["price"] == "¥52"
    assert top["original_price"] == "¥54"
    assert top["total_sales"] == "总售12.7万+件"
    assert top["shop"] == "欧巢旗舰店"
    assert "第1名" in top["rank_badge"]
    assert "24小时内500+人拼单" in top["momentum"]

    mid_xml = ET.fromstring(
        """
        <hierarchy>
          <node text="商品评价(100,755)" bounds="[39,303][460,372]" />
          <node text="品牌热销" bounds="[172,1492][356,1553]" />
          <node text="258万+" bounds="[359,1492][518,1553]" />
          <node text="件" bounds="[522,1492][568,1553]" />
          <node text="欧巢旗舰店" bounds="[228,2270][488,2339]" />
          <node text="5年老店" bounds="[236,2368][379,2415]" />
          <node text="全店总售999万+件" bounds="[400,2359][758,2421]" />
          <node text="进店" bounds="[1037,2317][1129,2378]" />
          <node text="回头客(6846)" bounds="[548,2071][834,2169]" />
        </hierarchy>
        """
    )
    mid = parse_detail_middle(mid_xml)
    assert mid["review_count"] == "100,755"
    assert mid["shop"] == "欧巢旗舰店"
    assert mid["shop_age"] == "5年老店"
    assert mid["shop_total_sales"] == "全店总售999万+件"
    assert "回头客(6846)" in mid["shop_tags"]


def test_parse_sku_sheet_strictly_excludes_personal_shipping_info():
    sku_xml = ET.fromstring(
        """
        <hierarchy>
          <node text="#近30天上万人买过" bounds="[354,309][846,383]" />
          <node text="张三，138****9999，浙江省杭州市西湖区" bounds="[379,422][1105,483]" />
          <node text="文三路99号2幢1单元406室" bounds="[143,496][1105,557]" />
          <node text="，3天内热销1767件" bounds="[751,742][1117,798]" />
          <node text="百亿补贴价¥52" bounds="[423,841][804,922]" />
          <node text="款式" bounds="[39,1579][135,1644]" />
          <node text="【免安装】典雅粉速开浴桶70cm" bounds="[39,1669][724,1770]" />
          <node text="套餐" bounds="[39,1820][135,1885]" />
          <node text="泡澡桶" bounds="[39,1910][274,2011]" />
          <node text="59%人选择" bounds="[62,1910][274,1935]" />
          <node text="泡澡桶（含泡澡袋）" bounds="[307,1910][761,2011]" />
          <node text="免费服务" bounds="[39,2195][231,2260]" />
        </hierarchy>
        """
    )
    sku = parse_sku_sheet(sku_xml)
    serialized = str(sku)
    assert "138****9999" not in serialized
    assert "文三路" not in serialized
    assert "张三" not in serialized
    assert sku["recent_30d"] == "近30天上万人买过"
    assert sku["recent_3d_sales"] == "3天内热销1767件"
    assert sku["sku_price"] == "百亿补贴价¥52"
    assert "套餐：泡澡桶（59%人选择）" in sku["specs"]


def test_parse_review_tags_and_reviews_and_risk_gate():
    rev_xml = ET.fromstring(
        """
        <hierarchy>
          <node text="全部(10万+)" bounds="[65,329][325,423]" />
          <node text="最新" bounds="[468,329][566,423]" />
          <node text="不满意(139)" bounds="[845,837][1099,931]" />
          <node content-desc="头像" bounds="[39,1183][143,1287]" />
          <node text="测试买家A" bounds="[169,1172][400,1237]" />
          <node text="2日送达" bounds="[940,1176][1093,1232]" />
          <node text="款式：典雅粉70cm 套餐：# 泡澡桶" bounds="[169,1244][1161,1300]" />
          <node text="桶身支架有一点偏软，刚拆封味道略大需要通风两天。" bounds="[39,1326][1164,1565]" />
        </hierarchy>
        """
    )
    tags = parse_review_tags(rev_xml)
    assert any(t["label"] == "不满意" and t["count"] == "139" for t in tags)

    items = parse_reviews_screen(rev_xml, tab="不满意")
    assert len(items) == 1
    assert items[0]["tab"] == "不满意"
    assert "典雅粉70cm" in items[0]["spec"]
    assert "味道略大" in items[0]["text"]
    assert "测试买家A" not in str(items[0])

    risk_xml = ET.fromstring(
        '<hierarchy><node text="请完成安全验证，拖动下方滑块" bounds="[100,500][900,800]" /></hierarchy>'
    )
    with pytest.raises(DeviceBlockedError):
        AdbDevice.check_risk_gate(risk_xml)


def test_parse_detail_top_detects_delisted_without_mixing_similar_cards():
    delisted_xml = ET.fromstring(
        """
        <hierarchy>
          <node text="商品已下架，推荐以下相似商品" bounds="[257,347][943,413]" />
          <node text="远浴官方旗舰店" bounds="[228,540][592,609]" />
          <node text="7年老店" bounds="[236,638][376,685]" />
          <node text="全店总售123万+件" bounds="[397,629][744,691]" />
          <node text="进店" bounds="[1037,587][1129,648]" />
          <node resource-id="com.xunmeng.pinduoduo:id/tv_title"
                content-desc="【欧巢】相似商品不应该被混入"
                bounds="[26,1626][569,1687]" />
          <node text="¥52" bounds="[180,1766][242,1840]" />
        </hierarchy>
        """
    )
    top = parse_detail_top(delisted_xml)
    assert top["delisted"] is True
    assert top["title"] == ""
    assert top["price"] == ""
    assert top["shop"] == "远浴官方旗舰店"
    assert top["shop_total_sales"] == "全店总售123万+件"


def test_crop_webp_outputs_valid_webp():
    from PIL import Image

    img = Image.new("RGB", (600, 600), color=(40, 140, 130))
    raw = AdbDevice.crop_webp(img, (20, 20, 500, 500), max_side=300)
    assert raw is not None
    assert raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"


def test_jitter_seconds_varies_within_bounds():
    samples = [AdbDevice.jitter_seconds(4.0, spread=0.25) for _ in range(25)]
    assert all(3.0 <= s <= 5.0 for s in samples)
    assert len(set(round(s, 3) for s in samples)) > 5
    assert AdbDevice.jitter_seconds(0.0) == 0.0


def test_human_swipe_points_is_curved_and_eased():
    import math

    pts = AdbDevice.human_swipe_points(600, 2000, 600, 700, num_points=15, screen_size=(1200, 2670))
    assert len(pts) == 15
    assert all(8 <= x <= 1192 and 8 <= y <= 2662 for x, y in pts)

    # Trajectory must curve sideways rather than staying on a straight vertical line
    x0, y0 = pts[0]
    x1, y1 = pts[-1]
    line_len = math.hypot(x1 - x0, y1 - y0)
    max_dev = max(
        abs((y1 - y0) * x - (x1 - x0) * y + x1 * y0 - y1 * x0) / line_len
        for x, y in pts[1:-1]
    )
    assert max_dev >= 12.0

    # Ease-in-out: middle step distance must be larger than start and end step distances
    seg_lens = [math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1)]
    mid = len(seg_lens) // 2
    assert seg_lens[mid] > seg_lens[0] * 1.5
    assert seg_lens[mid] > seg_lens[-1] * 1.5
