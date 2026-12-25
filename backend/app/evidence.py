"""Durable, de-duplicated evidence. Media bytes are included in pg_dump."""

import hashlib
import io
import re
import time
from datetime import datetime
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

from PIL import Image
from psycopg.types.json import Jsonb

from .industry_db import TZ, db, hashval, local, obs, one, snapshot

MAX = 8 * 1024 * 1024


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def image_allowed(url):
    try:
        u = urlsplit(url)
        return bool(
            u.scheme == "https"
            and not u.username
            and not u.password
            and not u.fragment
            and not u.query
            and u.port is None
            and re.fullmatch(
                r"[a-z0-9.-]+\.(?:alicdn\.com|360buyimg\.com|ecombdimg\.com|douyinec\.com)",
                u.hostname or "",
            )
        )
    except ValueError:
        return False


def enqueue(c, pid, url, role="主图"):
    if not image_allowed(url):
        return
    c.execute(
        "insert into image_queue(product,purpose,source) values(%s,%s,%s) on conflict do nothing",
        (pid, role, url),
    )


def get_image(url):
    if not image_allowed(url):
        raise ValueError("不支持的来源")
    with build_opener(NoRedirect()).open(url, timeout=7) as response:
        data = response.read(MAX + 1)
    if len(data) > MAX:
        raise ValueError("文件超过限制")
    with Image.open(
        io.BytesIO(data), formats=["JPEG", "PNG", "WEBP", "GIF", "AVIF"]
    ) as im:
        if min(im.size) < 24 or im.width * im.height > 32000000:
            raise ValueError("图片尺寸异常")
        mime = Image.MIME[im.format]
        im.verify()
    return data, mime


def archive(c, limit=15, get=get_image, *, paused=None):
    rows = c.execute(
        """select * from image_queue where not archived and attempts<3 and
      (checked_at is null or checked_at::date<current_date)
      order by attempts,product,purpose limit %s""",
        (limit,),
    ).fetchall()
    ok = 0
    for r in rows:
        if paused and paused():break
        args = r["product"], r["purpose"], r["source"]
        try:
            previous = one(
                c,
                "select sha from picture_log where source=%s order by captured desc limit 1",
                (r["source"],),
            )
            if previous:
                sha = previous["sha"]
            else:
                content, mime = get(r["source"])
                sha = hashlib.sha256(content).hexdigest()
                c.execute(
                    "insert into images(sha,mime,content) values(%s,%s,%s) on conflict do nothing",
                    (sha, mime, content),
                )
            c.execute(
                "insert into picture_log(product,purpose,source,sha,captured) values(%s,%s,%s,%s,clock_timestamp()) on conflict do nothing",
                (*args, sha),
            )
            c.execute(
                "update image_queue set archived=true,checked_at=clock_timestamp(),reason='' where product=%s and purpose=%s and source=%s",
                args,
            )
            ok += 1
        except (
            ValueError,
            KeyError,
            OSError,
            Image.DecompressionBombError,
            OverflowError,
            SyntaxError,
        ) as exc:
            c.execute(
                "update image_queue set attempts=attempts+1,checked_at=clock_timestamp(),reason=%s where product=%s and purpose=%s and source=%s",
                (type(exc).__name__, *args),
            )
        if get is get_image:
            time.sleep(0.28)
    return {"checked": len(rows), "stored": ok}


def product_state(c, pid, payload, source, stamp):
    c.execute("select id from products where id=%s for update", (pid,))
    prior = one(
        c,
        "select * from product_state where product=%s order by captured desc,id desc limit 1",
        (pid,),
    )
    captured = local(stamp) if isinstance(stamp, str) else stamp
    props = {
        **(prior["payload"] if prior else {}),
        **{k: v for k, v in payload.items() if v not in (None, "", [])},
    }
    digest = hashval(props)
    if prior and (prior["content_hash"] == digest or captured < prior["captured"]):
        return False
    c.execute(
        "insert into product_state(product,content_hash,payload,captured,source) values(%s,%s,%s,%s,%s)",
        (pid, digest, Jsonb(props), captured, source),
    )
    return True


def fingerprint(raw):
    def norm(x):
        return re.sub(r"\s+", "", str(x or "")).strip()

    return hashval([norm(raw.get("规格")), norm(raw.get("原文"))])


def safe_text(v):
    return re.sub(
        r"(?i)(?:微信|手机号|QQ|地址|订单号)[:：]?\S{2,}|[0-9 -]{10,}|[\w.-]+@[\w.-]+",
        "[隐去]",
        str(v),
    ).strip()


_NEGATIVE_NEUTRAL_TAG_KEYWORDS = (
    "差评",
    "中评",
    "中差评",
    "不满意",
    "体验不好",
    "质量一般",
    "感觉不好",
    "不好用",
    "不太满意",
)


def is_negative_or_neutral_review_tag(tag: str) -> bool:
    """Return True only for negative/neutral review filter tabs (中差评 / 不满意)."""
    t = str(tag or "").strip()
    if not t:
        return False
    return any(k in t for k in _NEGATIVE_NEUTRAL_TAG_KEYWORDS)


def reviews(c, product, rows, when, source):
    pid = product["id"]
    c.execute("select id from products where id=%s for update", (pid,))
    added = 0
    for x in rows:
        text = safe_text(x["text"])
        if not text or "默认好评" in text:
            continue
        spec = safe_text(x.get("spec", ""))
        raw = {
            "原文": text,
            "规格": spec,
            "筛选": x.get("tag") or "未判定",
            "页面日期原文": x.get("date") or "",
            "来源": source,
        }
        key = fingerprint(raw)
        if one(
            c, "select 1 from review_keys where product=%s and stamp=%s", (pid, key)
        ):
            continue
        sid = snapshot(
            c, "增量评价/" + str(pid) + "/" + key, product["platform"], None, when, raw
        )
        if not sid:
            continue
        obs(c, sid, "评价", "观察时可见评价", key, raw, pid)
        c.execute(
            "insert into review_keys select %s,%s,id from observations where snapshot=%s",
            (pid, key, sid),
        )
        added += 1
    return added


def prime(c):
    for x in c.execute("""select o.id,o.product,o.raw from observations o join products p on p.id=o.product
       where p.platform<>'拼多多' and o.kind='评价'""").fetchall():
        c.execute(
            "insert into review_keys values (%s,%s,%s) on conflict do nothing",
            (x["product"], fingerprint(x["raw"]), x["id"]),
        )
    for r in c.execute("""select p.* from products p where p.platform<>'拼多多' and not exists
        (select 1 from product_state ps where ps.product=p.id)""").fetchall():
        enqueue(c, r["id"], r["image"])
        recent = one(
            c,
            """select o.price,s.observed_at from observations o join snapshots s on s.id=o.snapshot
          where o.product=%s and o.price is not null order by s.observed_at desc limit 1""",
            (r["id"],),
        )
        product_state(
            c,
            r["id"],
            {
                "标题": r["title"],
                "店铺": r["shop"],
                "主图": r["image"],
                "规格": r["specs"],
                "价格": recent and recent["price"],
            },
            "首份档案",
            datetime.now(TZ),
        )


if __name__ == "__main__":
    with db() as c:
        prime(c)
    with db() as c:
        c.autocommit = True
        print(archive(c, 180))


def card(c, pid, item, source, stamp):
    image = item.get("image") or ""
    enqueue(c, pid, image)
    product_state(
        c,
        pid,
        {
            "标题": item["title"],
            "店铺": item["shop"],
            "主图": image,
            "价格": (item.get("price_note", "") + item["price"])
            if item.get("price")
            else None,
            "规格": item.get("specs", []),
        },
        source,
        stamp,
    )


def record_watch(c, p, d, today):
    pid = p["id"]
    if (
        p["platform"] not in ("京东", "抖音", "淘宝", "天猫")
        or not p["goods_id"]
        or d["kind"] != "watch"
        or d["platform"] != p["platform"]
        or d["id"] != p["goods_id"]
        or (p["shop"] and d["shop"] != p["shop"])
        or local(d["time"]).astimezone(TZ).date() != today
    ):
        raise ValueError("回查对象或日期不符")
    if d.get("missing"):
        return "gap", d["limits"]
    payload = {k: v for k, v in d.items() if k != "reviews"}
    sid = snapshot(
        c, f"固定跟踪/{today}/{pid}", p["platform"], None, d["time"], payload
    )
    if sid:
        obs(
            c,
            sid,
            "固定跟踪",
            d["scope"],
            pid,
            payload,
            pid,
            price=d.get("price"),
            metric=d.get("metric"),
        )
        card(
            c,
            pid,
            {**payload, "image": next(iter(d["pictures"]), None)},
            "固定跟踪",
            d["time"],
        )
        for i, url in enumerate(d["pictures"][1:], 2):
            enqueue(c, pid, url, f"商品图 {i}")
    neg_rows = [
        r
        for r in (d.get("reviews") or [])
        if is_negative_or_neutral_review_tag(r.get("tag") or r.get("tab") or "")
    ]
    count = (
        reviews(c, p, neg_rows, d["time"], "京东当前商品")
        if p["platform"] == "京东"
        else 0
    )
    return (
        "ok",
        f"{d.get('price') or '价格未展示'} · {len(d.get('specs', []))} 个规格 · 新收 {count} 条中差评 · "
        + d["limits"],
    )
