"""Unit tests for Douyin Mall, Taobao, and JD mobile XML/OCR parsers."""

from __future__ import annotations

import xml.etree.ElementTree as ET

from collector.industry.mobile.douyin import (
    parse_douyin_detail,
    parse_douyin_reviews_screen,
    parse_douyin_search_cards,
)
from collector.industry.mobile.jd import (
    parse_jd_detail,
    parse_jd_reviews_screen,
    parse_jd_search_cards,
)
from collector.industry.mobile.taobao import (
    parse_taobao_demand_tags,
    parse_taobao_detail,
    parse_taobao_reviews_screen,
    parse_taobao_search_cards,
)


def test_douyin_search_cards_combines_xml_titles_and_ocr_prices_and_shops():
    xml = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="可折叠泡澡洗澡桶免安装大人泡澡桶浴桶带盖恒温伸缩洗澡桶圆形" bounds="[44,1664][549,1716]" />
          <node content-desc="大促价" bounds="[179,1811][283,1858]" />
          <node content-desc="已售1000+件" bounds="[296,1811][505,1858]" />
          <node content-desc="3年老店" bounds="[64,1884][193,1933]" />
          <node content-desc="&#8203;Y&#8203;U&#8203;A&#8203;N&#8203;Y&#8203;U&#8203;泡澡桶大人可折叠浴桶家用浴缸加厚洗澡盆宝宝儿童洗澡桶" bounds="[635,1664][1145,1716]" />
          <node content-desc="已售20万+件" bounds="[777,1811][984,1858]" />
          <node content-desc="3年老店" bounds="[655,1884][784,1933]" />
        </hierarchy>
        """
    )
    ocr_items = [
        {"text": "¥39.9大促价 已售1000+件", "bounds": [81, 1800, 535, 1851]},
        {"text": "3年老店 千家百户 进店＞", "bounds": [100, 1878, 489, 1925]},
        {"text": "¥38.9已售20万+件", "bounds": [660, 1800, 1001, 1851]},
        {"text": "3年老店 远浴家居旗舰店＞", "bounds": [675, 1882, 1087, 1921]},
    ]
    cards = parse_douyin_search_cards(xml, ocr_items=ocr_items)
    assert len(cards) == 2
    assert cards[0]["price"] == "¥39.9"
    assert cards[0]["price_note"] == "大促价"
    assert cards[0]["shop"] == "千家百户"
    assert cards[0]["sales"] == "已售1000+件"

    assert cards[1]["title"].startswith("YUANYU泡澡桶")
    assert cards[1]["price"] == "¥38.9"
    assert cards[1]["shop"] == "远浴家居旗舰店"
    assert cards[1]["sales"] == "已售20万+件"


def test_douyin_detail_extracts_exact_sales_specs_and_reviews():
    top = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="大促价39.9元起" bounds="[51,1454][421,1544]" />
          <node content-desc="118元" bounds="[440,1482][528,1544]" />
          <node text="已售1425件" bounds="[770,2571][951,2616]" />
          <node text="已售1000+" bounds="[51,1609][240,1661]" />
          <node text="领消费券" bounds="[212,1698][364,1750]" />
          <node text="v可折叠泡澡洗澡桶免安装大人泡澡桶浴桶带盖恒温" bounds="[51,1788][1149,1932]" />
        </hierarchy>
        """
    )
    mid = ET.fromstring(
        """
        <hierarchy>
          <node text="折叠|汗蒸|保暖" bounds="[151,867][415,922]" />
          <node text="PVC" bounds="[469,867][547,922]" />
          <node text="包装很完整，图案好看，用了一次空间很大，不晃很稳定，保温效果好" bounds="[134,2001][912,2135]" />
        </hierarchy>
        """
    )
    d = parse_douyin_detail(top, mid)
    assert d["price"] == "¥39.9"
    assert d["original_price"] == "¥118"
    assert d["total_sales"] == "已售1425件"
    assert d["title"].startswith("可折叠泡澡洗澡桶")
    assert "PVC" in d["specs"]
    # Featured praise previews on detail page must NEVER be scraped as reviews
    assert d["reviews"] == []


def test_taobao_search_and_detail_parsing():
    xml = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="可折叠，83%人选择" bounds="[26,931][218,1235]" />
          <node content-desc="儿童款，46%人选择" bounds="[237,931][429,1235]" />
          <node content-desc="远浴折叠泡澡桶 70cm蜂窝抑菌 360°旋转置物架 171.16元 5000+人付款" bounds="[26,1286][587,2267]" />
          <node content-desc="优选店铺远浴旗舰店进店" bounds="[46,2179][568,2244]" />
          <node content-desc="成人家用可折叠靠背沐浴桶 95.58元 全网9000+人付款" bounds="[613,1286][1174,2267]" />
        </hierarchy>
        """
    )
    assert parse_taobao_demand_tags(xml) == ["可折叠，83%人选择", "儿童款，46%人选择"]
    cards = parse_taobao_search_cards(xml)
    assert len(cards) == 2
    assert cards[0]["price"] == "¥171.16"
    assert cards[0]["sales"] == "5000+人付款"
    assert cards[0]["shop"] == "远浴旗舰店"
    assert cards[0]["sub_platform"] == "天猫"

    det_top = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="补贴后￥157.32起优惠前￥247.65起" bounds="[51,1670][932,1760]" />
          <node content-desc="已售 5000+" bounds="[945,1703][1149,1754]" />
          <node text="换新补贴￥50" bounds="[107,1780][369,1830]" />
        </hierarchy>
        """
    )
    det_mid = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="泡澡桶可折叠大人家用洗澡桶成人全身加厚浴缸儿童沐浴桶可坐浴盆" bounds="[51,419][1149,556]" />
          <node content-desc="坐浴盆热卖榜第1名" bounds="[51,689][1149,766]" />
          <node content-desc="塑钢+防水布+珍珠棉+pvc:材质" bounds="[586,1688][952,1813]" />
        </hierarchy>
        """
    )
    d = parse_taobao_detail(det_top, det_mid)
    assert d["price"] == "¥157.32"
    assert d["original_price"] == "¥247.65"
    assert d["total_sales"] == "已售5000+"
    assert "坐浴盆热卖榜第1名" in d["momentum"]
    assert "塑钢+防水布+珍珠棉+pvc:材质" in d["specs"]


def test_jd_search_and_detail_parsing():
    xml = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="自营,京东京造 成人泡澡桶可折叠洗澡桶" bounds="[33,788][1199,1289]">
            <node text="京东京造 成人泡澡桶可折叠洗澡桶浴缸浴桶儿童洗澡盆" bounds="[508,808][1152,930]" />
            <node text="¥99" bounds="[508,1002][593,1072]" />
            <node text="补贴到手价" bounds="[606,1016][801,1068]" />
            <node text="¥104.21" bounds="[817,1020][950,1067]" />
            <node text="已售3万+" bounds="[508,1151][674,1203]" />
            <node text="98%好评" bounds="[694,1151][891,1203]" />
            <node text="京东京造自营旗舰店" bounds="[690,1227][1041,1279]" />
          </node>
        </hierarchy>
        """
    )
    cards = parse_jd_search_cards(xml)
    assert len(cards) == 1
    assert cards[0]["price"] == "¥99"
    assert cards[0]["price_note"] == "补贴到手价"
    assert cards[0]["original_price"] == "¥104.21"
    assert cards[0]["sales"] == "已售3万+"
    assert cards[0]["positive_rate"] == "98%好评"
    assert cards[0]["shop"] == "京东京造自营旗舰店"
    assert "自营" in cards[0]["tags"]

    det_top = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="99元，补贴到手价，104.21元" bounds="[52,1280][895,1352]" />
          <node text="已售3万+" bounds="[52,1358][234,1414]" />
          <node content-desc="已选中款式 【持久锁温】80cm阳光橘" bounds="[201,1073][799,1236]" />
          <node text="共7款" bounds="[1030,1128][1135,1180]" />
          <node text="京东京造 成人泡澡桶可折叠洗澡桶浴缸浴桶" bounds="[52,1672][1148,1822]" />
          <node text="养生按摩工具热卖榜·第2名" bounds="[139,1855][652,1911]" />
        </hierarchy>
        """
    )
    det_mid = ET.fromstring(
        """
        <hierarchy>
          <node text="买家评价" bounds="[52,1071][248,1136]" />
          <node text="2万+" bounds="[261,1071][752,1136]" />
          <node text="超98%买家赞不绝口" bounds="[752,1078][1109,1130]" />
          <node text="这款折叠泡澡桶用料厚实无异味，撑开稳固不晃动，保温效果不错。" bounds="[143,1931][820,2147]" />
        </hierarchy>
        """
    )
    d = parse_jd_detail(det_top, det_mid)
    assert d["price"] == "¥99"
    assert d["original_price"] == "¥104.21"
    assert d["review_count"] == "2万+"
    assert "【持久锁温】80cm阳光橘" in d["specs"]
    # Featured praise previews on detail page must NEVER be scraped as reviews
    assert d["reviews"] == []


def test_jd_taobao_douyin_negative_review_parsers_and_backend_tag_filter():
    jd_rev_xml = ET.fromstring(
        """
        <hierarchy>
          <node class="android.widget.GridView" bounds="[0,0][1200,2409]">
            <node text="差评 65" content-desc="差评 65" bounds="[930,495][1142,622]" />
            <node text="超98%买家赞不绝口" content-desc="超98%买家赞不绝口" bounds="[120,680][980,740]" />
            <node text="此类评价较少，近6个月还有2000+买家给了好评，绝大多数用户对该商品较为满意。"
                  content-desc="此类评价较少，近6个月还有2000+买家给了好评，绝大多数用户对该商品较为满意。"
                  bounds="[120,760][1080,820]" />
            <node class="android.view.ViewGroup" bounds="[0,820][1200,1560]">
              <node text="买家昵称A" bounds="[182,836][371,898]" />
              <node text="已购 星空蓝55*40cm儿童款" content-desc="已购 星空蓝55*40cm儿童款" bounds="[182,918][920,973]" />
              <node text="03-29" bounds="[1005,914][1122,966]" />
              <node text="刚装满水底部接缝就漏水了，支架卡扣也很松容易倒。"
                    content-desc="刚装满水底部接缝就漏水了，支架卡扣也很松容易倒。"
                    bounds="[182,999][1148,1311]" />
              <node text="李***阳：你好，请问这个尺寸泡的时候肩膀会不会凉？"
                    content-desc="李***阳：你好，请问这个尺寸泡的时候肩膀会不会凉？"
                    bounds="[221,1400][1109,1550]" />
            </node>
          </node>
          <node class="android.view.ViewGroup" bounds="[52,980][1148,1360]">
            <node text="底层商品详情页好评预览绝对不能混入差评里，包装完好非常满意！"
                  content-desc="底层商品详情页好评预览绝对不能混入差评里，包装完好非常满意！"
                  bounds="[143,1010][820,1320]" />
          </node>
        </hierarchy>
        """
    )
    jd_revs = parse_jd_reviews_screen(jd_rev_xml, tab="差评")
    assert len(jd_revs) == 1
    assert jd_revs[0]["tab"] == "差评"
    assert jd_revs[0]["spec"] == "星空蓝55*40cm儿童款"
    assert jd_revs[0]["date"] == "03-29"
    assert "漏水" in jd_revs[0]["text"]
    assert "买家昵称A" not in str(jd_revs[0])

    tb_rev_xml = ET.fromstring(
        """
        <hierarchy>
          <node content-desc="昵称测试用户X评论保温效果一般，刚打开塑料味道有点重，需要放阳台吹两天。,已购 70cm雾屿浅灰"
                bounds="[51,944][1149,1153]" />
        </hierarchy>
        """
    )
    tb_revs = parse_taobao_reviews_screen(tb_rev_xml, tab="中差评")
    assert len(tb_revs) == 1
    assert tb_revs[0]["tab"] == "中差评"
    assert tb_revs[0]["spec"] == "70cm雾屿浅灰"
    assert "塑料味道有点重" in tb_revs[0]["text"]
    assert "测试用户X" not in str(tb_revs[0])

    dy_revs = parse_douyin_reviews_screen(
        None,
        ocr_items=[
            {"text": "已购 80cm加厚款", "bounds": [80, 620, 480, 665]},
            {"text": "支架偏软装水后有点歪，排水管接口漏水。", "bounds": [80, 700, 1080, 790]},
        ],
        tab="差评",
    )
    assert len(dy_revs) == 1
    assert dy_revs[0]["tab"] == "差评"
    assert dy_revs[0]["spec"] == "80cm加厚款"
    assert "排水管接口漏水" in dy_revs[0]["text"]

    from app.evidence import is_negative_or_neutral_review_tag

    for ok_tag in ("差评", "中评", "中差评", "不满意", "体验不好", "质量一般"):
        assert is_negative_or_neutral_review_tag(ok_tag) is True
    for bad_tag in ("", "全部", "最新", "好评", "精选", "买家评价", "未判定", "回头客"):
        assert is_negative_or_neutral_review_tag(bad_tag) is False
