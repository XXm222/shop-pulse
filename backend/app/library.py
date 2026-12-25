"""Local industry management API. Real data only; no demo reads or writes."""

import re
from datetime import date, timedelta
from typing import Literal
from urllib.parse import urlsplit

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth_api import enforce_app_access
from .evidence import image_allowed
from .scheduler import status as schedule_status
from .industry_db import BATH, HOME, PLATFORMS, add_product, db, one, yesterday


def connection(req: Request):
    is_write = req.method != "GET"
    enforce_app_access(req, "industry_monitor", write=is_write)
    if is_write:
        origin = req.headers.get("origin")
        allowed_origins = getattr(req.app.state, "allowed_origins", ("localhost", "127.0.0.1"))
        if not req.headers.get("content-type", "").startswith("application/json") or (
            origin and urlsplit(origin).hostname not in allowed_origins
        ):
            raise HTTPException(403, "仅允许受控页面提交 JSON")
    try:
        with db() as c:
            yield c
    except psycopg.errors.UniqueViolation as exc:
        raise HTTPException(409, "已存在相同记录") from exc
    except psycopg.OperationalError as exc:
        raise HTTPException(503, "行业数据库未连接，请检查 PostgreSQL 服务") from exc


router = APIRouter(prefix="/api/industry/library", tags=["行业实采库"])
DB = Depends(connection)


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Category(Body):
    name: str = Field(min_length=1, max_length=48)


class Word(Body):
    category: int
    platform: str
    tier: Literal["L1", "L2"] = "L2"
    status: Literal["active", "paused", "pending"] = "pending"
    terms: list[str] = Field(min_length=1, max_length=200)


class WordEdit(Body):
    ids: list[int] = Field(min_length=1, max_length=500)
    versions: dict[str, int]
    tier: Literal["L1", "L2"] | None = None
    status: Literal["active", "paused", "pending"] | None = None


class Product(Body):
    category: int
    platform: str
    goods_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    title: str = Field(min_length=1, max_length=220)
    shop: str = Field(min_length=1, max_length=90)
    sku: str = Field(default="", max_length=120)
    shop_id: str | None = Field(default=None, pattern=r"^[0-9]{1,24}$")
    url: str = Field(default="", max_length=1800)
    candidate: int | None = None
    version: int | None = None


class ProductEdit(Body):
    version: int
    following: bool | None = None
    note: str | None = Field(default=None, max_length=500)


def check(c, category, platform):
    if platform not in PLATFORMS or not one(
        c, "select 1 from categories where id=%s", (category,)
    ):
        raise HTTPException(422, "无效的品类或平台")


def locked(c, table, ident, version):
    obj = one(c, "select * from " + table + " where id=%s for update", (ident,))
    if not obj:
        raise HTTPException(404, "记录不存在")
    if obj["version"] != version:
        raise HTTPException(409, "数据已变更，请刷新后再操作")
    return obj


@router.post("/categories", summary="新增行业品类")
def category(x: Category, c=DB):
    return one(c, "insert into categories(name) values(%s) returning *", (x.name,))


@router.post("/keywords", summary="批量新增行业关键词")
def keywords(x: Word, c=DB):
    check(c, x.category, x.platform)
    terms = list(dict.fromkeys(s.strip() for s in x.terms))
    if any(not s or len(s) > 64 or re.search(r"[\x00-\x1f]", s) for s in terms):
        raise HTTPException(422, "每个关键词须为 1 至 64 个字符")
    new = 0
    for term in terms:
        new += c.execute(
            "insert into keywords(category,platform,term,tier,status) values(%s,%s,%s,%s,%s) on conflict do nothing",
            (x.category, x.platform, term, x.tier, x.status),
        ).rowcount
    return {"created": new, "skipped": len(x.terms) - new}


@router.patch("/keywords", summary="批量更新关键词等级或状态")
def edit_words(x: WordEdit, c=DB):
    if not x.status and not x.tier:
        raise HTTPException(422, "请选择要更新的字段")
    for ident in sorted(set(x.ids)):
        row = locked(c, "keywords", ident, x.versions.get(str(ident)))
        if (x.tier or row["tier"], x.status or row["status"]) != (
            row["tier"],
            row["status"],
        ):
            c.execute(
                "update keywords set tier=coalesce(%s,tier),status=coalesce(%s,status),version=version+1,updated_at=now() where id=%s",
                (x.tier, x.status, ident),
            )
    return {"ok": True}


@router.post("/products", summary="新增或核实行业竞品")
def product(x: Product, c=DB):
    check(c, x.category, x.platform)
    if x.platform == "淘天":
        raise HTTPException(422, "请区分淘宝和天猫")
    links = {
        "淘宝": "https://item.taobao.com/item.htm?id=",
        "天猫": "https://detail.tmall.com/item.htm?id=",
        "拼多多": "https://mobile.yangkeduo.com/goods.html?goods_id=",
        "京东": "https://item.jd.com/",
    }
    url = links.get(x.platform, "")
    if url:
        url += x.goods_id + (".html" if x.platform == "京东" else "")
    if x.url:
        parsed = urlsplit(x.url)
        if (
            parsed.scheme != "https"
            or parsed.username
            or parsed.password
            or parsed.hostname
            not in (
                "item.taobao.com",
                "detail.tmall.com",
                "mobile.yangkeduo.com",
                "item.jd.com",
                "haohuo.jinritemai.com",
                "compass.jinritemai.com",
                "www.douyin.com",
            )
            or x.goods_id not in x.url
        ):
            raise HTTPException(422, "请使用含匹配商品号的官方 HTTPS 链接")
        if x.platform == "抖音":
            if parsed.hostname not in (
                "haohuo.jinritemai.com",
                "compass.jinritemai.com",
                "www.douyin.com",
            ):
                raise HTTPException(422, "链接与平台不符")
            url = (
                "https://compass.jinritemai.com/shop/chance/rank-product/detail?product_id="
                + x.goods_id
            )
        elif urlsplit(url).hostname != parsed.hostname:
            raise HTTPException(422, "链接与平台不符")
    original = None
    if x.candidate:
        original = locked(c, "products", x.candidate, x.version)
        if (
            original["goods_id"]
            or original["resolved_id"]
            or original["platform"] != x.platform
            or original["category"] != x.category
        ):
            raise HTTPException(409, "候选已核实或平台品类不符")
    ident = add_product(
        c,
        x.category,
        x.platform,
        x.title,
        x.shop,
        x.goods_id,
        x.sku,
        shop_id=x.shop_id if x.platform == "抖音" else None,
        url=url,
        image=original["image"] if original else "",
        follow=True,
    )
    obj = one(c, "select * from products where id=%s", (ident,))
    if obj["category"] != x.category or obj["shop"] != x.shop:
        raise HTTPException(409, "该编号已有其他店铺或品类的记录，请人工核实")
    if x.platform == "抖音" and x.shop_id and not obj["shop_id"]:
        obj = one(
            c,
            "update products set shop_id=%s,version=version+1 where id=%s returning *",
            (x.shop_id, ident),
        )
    if x.candidate:
        c.execute(
            "update products set resolved_id=%s,version=version+1 where id=%s",
            (ident, x.candidate),
        )
    return obj


@router.patch("/products/{ident}", summary="更新竞品关注状态或备注")
def edit_product(ident: int, x: ProductEdit, c=DB):
    row = locked(c, "products", ident, x.version)
    if row["resolved_id"] or (x.following and not row["goods_id"]):
        raise HTTPException(409, "请先核实商品号")
    return one(
        c,
        "update products set following=coalesce(%s,following),note=coalesce(%s,note),version=version+1 where id=%s returning *",
        (x.following, x.note, ident),
    )


class ScheduleEdit(Body):
    enabled: bool = Field(strict=True)


def _remote_scheduler_args(req: Request):
    remote_configured = bool(getattr(req.app.state, "collector_api_token", ""))
    store = getattr(req.app.state, "store", None)
    nodes = store.collector_nodes() if store is not None else []
    return remote_configured, nodes


@router.patch("/schedule", summary="暂停或恢复自动采集")
def edit_schedule(req: Request, x: ScheduleEdit, c=DB):
    remote_configured, nodes = _remote_scheduler_args(req)
    if not req.app.state.scheduler_active and not remote_configured:
        raise HTTPException(409, "当前实例未启用采集调度")
    c.execute("update collection_schedule set enabled=%s", (x.enabled,))
    return schedule_status(
        c,
        req.app.state.scheduler_active,
        remote_configured=remote_configured,
        nodes=nodes,
    )


@router.get("", summary="获取行业实采库总览与采集状态")
def summary(req: Request, c=DB):
    remote_configured, nodes = _remote_scheduler_args(req)
    scheduler = schedule_status(
        c,
        req.app.state.scheduler_active,
        remote_configured=remote_configured,
        nodes=nodes,
    )
    cats = c.execute("select * from categories order by id").fetchall()
    runs = c.execute("select * from runs order by day desc,id desc").fetchall()
    days = c.execute("""select coalesce(s.day,s.observed_at::date) AS day,s.platform,
    case when s.day is null then '观察快照' else '业务日报' end scope,
    count(distinct coalesce(p.resolved_id,o.product)) products,count(distinct o.keyword) filter(where o.kind='搜索榜') words,
    count(*) filter(where o.kind='评价') reviews,count(*) records,max(s.observed_at) latest
    from snapshots s join observations o on s.id=o.snapshot left join products p on p.id=o.product
    group by 1,2,3 order by 1 desc,2,3""").fetchall()
    yday = yesterday()
    work_day = yday + timedelta(days=1)
    media = one(
        c,
        """select count(*) total,count(*) filter(where archived) stored,
        count(*) filter(where not archived and attempts>0) failed,
        count(distinct q.product) filter(where archived) covered
        from image_queue q join products p on p.id=q.product
        where p.platform<>'拼多多'""",
    )
    failed_media = c.execute(
        """select q.product id,p.platform,p.shop,p.title,q.purpose,q.attempts,q.reason,q.checked_at
        from image_queue q join products p on p.id=q.product
        where p.platform<>'拼多多' and not q.archived and q.attempts>0
        order by q.checked_at desc nulls last,q.product limit 100"""
    ).fetchall()
    plan = c.execute(
        """select k.platform,count(*) total,count(*) filter(where tier='L1') core,
        count(*) filter(where tier='L2' and coalesce(w.rotation,mod(k.id,3))=%s) rotation,
        count(*) filter(where exists(select 1 from runs r where r.keyword=k.id and r.day=case when k.platform='抖音' then %s::date else %s::date end and r.status in ('ok','imported'))) done,
        (select count(*) from daily_work dw where dw.day=%s and dw.platform=k.platform and dw.kind='watch' and dw.state='ok') watch_done,
        (select count(*) from products p where p.following and p.goods_id is not null and p.resolved_id is null and (case when p.platform in ('淘宝','天猫') then '淘天' else p.platform end)=k.platform) watch_total,
        (select count(*) from daily_work dw where dw.day=%s and dw.platform=k.platform and dw.state in ('gap','blocked','error')) gaps
        from keywords k left join word_plan w on w.keyword=k.id
        where k.status='active' and k.platform in ('淘天','抖音','京东')
        group by k.platform order by 1""",
        (work_day.toordinal() % 3, yday, work_day, work_day, work_day),
    ).fetchall()
    return {
        "categories": cats,
        "platforms": PLATFORMS,
        "runs": runs,
        "days": days,
        "yesterday": yday,
        "work_day": work_day,
        "supported": BATH,
        "scheduled":scheduler["enabled"],
        "scheduler":scheduler,
        "backups": len(list((HOME / "backup").glob("*.dump"))),
        "media": media,
        "failed_media": failed_media,
        "plan": plan,
    }


def _safe_thumb_url(*candidates: str | None) -> str | None:
    for url in candidates:
        if url and image_allowed(url):
            return url
    return None


@router.get("/products", summary="查询品类竞品列表")
def products(category: int, day: date | None = None, c=DB):
    rows = c.execute(
        """with selected as (
    select coalesce(p.resolved_id,p.id) pid,o.*,s.day,s.observed_at
    from observations o join products p on p.id=o.product join snapshots s on s.id=o.snapshot
    where p.category=%s and (%s::date is null or coalesce(s.day,s.observed_at::date)=%s)
    ), totals as (
    select pid,count(*) records,count(*) filter(where kind='评价') reviews,
    min(observed_at) first_seen,max(observed_at) last_seen,
    (array_agg(price order by observed_at desc,id desc) filter(where price is not null))[1] price,
    (array_agg(ranking order by observed_at desc,id desc) filter(where ranking is not null))[1] ranking,
    (array_agg(case when metric like '热卖指数%%' then metric else scope||' · '||metric end order by observed_at desc,id desc) filter(where metric is not null and kind<>'商品快照'))[1] metric,
    (array_agg(day order by observed_at desc,id desc) filter(where metric is not null and kind<>'商品快照'))[1] metric_day,
    string_agg(distinct k.term,'、') hits
    from selected l left join (select id kwid,term from keywords) k on k.kwid=l.keyword group by pid)
    select p.*,t.*,
    (select i.sha from picture_log i join products p2 on p2.id=i.product
      where coalesce(p2.resolved_id,p2.id)=p.id
      order by (i.purpose='主图') desc,i.captured desc limit 1) thumb,
    (select q.source from image_queue q join products p2 on p2.id=q.product
      where coalesce(p2.resolved_id,p2.id)=p.id
      order by (q.purpose='主图') desc,q.checked_at desc nulls last limit 1) queued_image
    from products p left join totals t on t.pid=p.id
    where p.category=%s and p.resolved_id is null and (%s::date is null or t.pid is not null)
    order by p.following desc,p.goods_id is null,p.platform,t.ranking,p.id""",
        (category, day, day, category, day),
    ).fetchall()
    for r in rows:
        queued = r.pop("queued_image", None)
        r["thumb_url"] = _safe_thumb_url(queued, r.get("image"))
    return rows


@router.get("/keywords", summary="查询品类关键词列表")
def word_list(category: int, day: date | None = None, c=DB):
    return c.execute(
        """select k.*,o.metric,o.ranking,o.scope,o.day,o.observed_at,o.conversion,
    exists(select 1 from observations op join snapshots sp on sp.id=op.snapshot
      where op.keyword=k.id and sp.day is null
        and op.kind in ('淘宝搜索·综合','淘宝搜索·销量','京东搜索·综合','京东搜索·销量','拼多多搜索·综合','拼多多搜索·销量','抖音搜索·综合','抖音搜索·销量')) has_positions
    from keywords k
    left join lateral (select o.metric,o.ranking,o.scope,s.day,s.observed_at,
      coalesce(o.raw->>'支付转化率',o.raw->>'点击成交率',o.raw->>'conversion') conversion
      from observations o join snapshots s on s.id=o.snapshot
      where keyword=k.id and kind='搜索榜' and (%s::date is null or s.day=%s) order by s.day desc,s.observed_at desc limit 1) o on true
    where k.category=%s and (%s::date is null or o.day is not null) order by case status when 'active' then 1 when 'pending' then 2 else 3 end,k.tier,o.ranking,k.id""",
        (day, day, category, day),
    ).fetchall()


@router.get("/history/{group}/{ident}", summary="查询商品或关键词历史记录")
def history(group: Literal["products", "keywords"], ident: int, c=DB):
    clause = (
        "coalesce(p.resolved_id,o.product)= %s"
        if group == "products"
        else "o.keyword= %s"
    )
    records = c.execute(
        """select o.*,s.platform,s.day,s.observed_at,s.source_key,k.term,p.title from observations o join snapshots s on s.id=o.snapshot
    left join products p on p.id=o.product left join keywords k on k.id=o.keyword
    where """
        + clause
        + " order by s.observed_at desc,o.id desc",
        (ident,),
    ).fetchall()
    pictures = []
    if group == "products":
        seen_urls: set[str] = set()
        for row in c.execute(
            "select purpose,source,sha,captured from picture_log i join products p on p.id=i.product where coalesce(p.resolved_id,p.id)=%s order by captured desc",
            (ident,),
        ).fetchall():
            url = _safe_thumb_url(row.get("source"))
            if url:
                seen_urls.add(url)
            pictures.append(
                {
                    "purpose": row["purpose"],
                    "sha": row["sha"],
                    "url": url,
                    "captured": row["captured"],
                }
            )
        for row in c.execute(
            "select q.purpose,q.source,coalesce(q.checked_at,p.created_at) captured from image_queue q join products p on p.id=q.product where coalesce(p.resolved_id,p.id)=%s order by (q.purpose='主图') desc,q.checked_at desc nulls last",
            (ident,),
        ).fetchall():
            url = _safe_thumb_url(row.get("source"))
            if url and url not in seen_urls:
                seen_urls.add(url)
                pictures.append(
                    {
                        "purpose": row["purpose"],
                        "sha": None,
                        "url": url,
                        "captured": row["captured"],
                    }
                )
    return {
        "records": records,
        "pictures": pictures,
        "states": c.execute(
            "select captured,source,payload from product_state i join products p on p.id=i.product where coalesce(p.resolved_id,p.id)=%s order by captured desc,i.id desc",
            (ident,),
        ).fetchall()
        if group == "products"
        else [],
        "tracking": c.execute(
            "select day,message,state from daily_work where kind='watch' and target=%s order by day desc",
            (ident,),
        ).fetchall()
        if group == "products"
        else [],
        "versions": c.execute(
            "select recorded,before_data,after_data from changes where entity=%s and ref=%s order by id desc",
            (group, ident),
        ).fetchall(),
    }


@router.get("/positions", summary="查询关键词搜索排名快照对比")
def positions(
    keyword: int | None = None,
    day: date | None = None,
    channel: Literal["淘天", "京东", "拼多多", "抖音"] | None = None,
    c=DB,
):
    index = c.execute("""select k.id,k.term,k.platform,s.observed_at::date AS day,max(s.observed_at) at_time
    from observations o join snapshots s on s.id=o.snapshot join keywords k on k.id=o.keyword
    where o.kind in ('淘宝搜索·综合','淘宝搜索·销量','京东搜索·综合','京东搜索·销量','拼多多搜索·综合','拼多多搜索·销量','抖音搜索·综合','抖音搜索·销量') and s.day is null
    group by k.id,k.term,s.observed_at::date order by day desc,k.id""").fetchall()
    if not index:
        return {"index": [], "rows": []}
    kid = (
        keyword
        if keyword is not None
        else next(
            (k["id"] for k in index if k["platform"] == (channel or "淘天")),
            index[0]["id"],
        )
    )
    days = [x["day"] for x in index if x["id"] == kid]
    if not days:
        raise HTTPException(404, "该词还没有位置快照")
    target = day or days[0]
    previous = next((d for d in days if d < target), None)
    records = c.execute(
        """select distinct on (o.kind,o.product,s.observed_at::date)
      o.kind,o.product,o.raw,o.ranking,o.metric,o.price,s.platform,s.observed_at,s.observed_at::date AS observed_day
      from observations o join snapshots s on s.id=o.snapshot
      where o.keyword=%s and o.kind in ('淘宝搜索·综合','淘宝搜索·销量','京东搜索·综合','京东搜索·销量','拼多多搜索·综合','拼多多搜索·销量','抖音搜索·综合','抖音搜索·销量') and s.day is null
      and s.observed_at::date in (%s,%s)
      order by o.kind,o.product,s.observed_at::date,s.observed_at desc,o.id desc""",
        (kid, target, previous),
    ).fetchall()
    catalog = {}
    for x in records:
        r = x["raw"]
        item = catalog.setdefault(
            x["product"],
            {
                "id": x["product"],
                "platform": x["platform"],
                "goods_id": r["商品号"],
                "title": r["商品"],
                "shop": r["店铺"],
                "now": {},
                "past": {},
            },
        )
        current = x["observed_day"] == target
        if current:
            item["title"] = r["商品"]
        item["now" if current else "past"][
            "general" if x["kind"].endswith("·综合") else "sales"
        ] = {
            "slot": x["ranking"],
            "direct": r["去重直链序号"],
            "price": x["price"],
            "text": x["metric"],
            "reviewCount": r.get("评价量", ""),
            "at": x["observed_at"],
            "tag": r.get("榜单标签", ""),
        }
    rows = [x for x in catalog.values() if x["now"]]
    details = c.execute(
        """select p.*,min(s.observed_at) first_seen,max(s.observed_at) last_seen,
        (select i.sha from picture_log i join products p2 on p2.id=i.product
          where coalesce(p2.resolved_id,p2.id)=p.id
          order by (i.purpose='主图') desc,i.captured desc limit 1) thumb,
        (select q.source from image_queue q join products p2 on p2.id=q.product
          where coalesce(p2.resolved_id,p2.id)=p.id
          order by (q.purpose='主图') desc,q.checked_at desc nulls last limit 1) queued_image
      from products p join observations o on o.product=p.id join snapshots s on s.id=o.snapshot
      where p.id=any(%s) group by p.id""",
        ([x["id"] for x in rows],),
    ).fetchall()
    for r in details:
        queued = r.pop("queued_image", None)
        catalog[r["id"]]["entry"] = r
        catalog[r["id"]]["thumb"] = r["thumb"]
        catalog[r["id"]]["thumb_url"] = _safe_thumb_url(queued, r.get("image"))
    rows.sort(key=lambda x: x["now"].get("general", {}).get("slot", 100000))
    return {
        "index": index,
        "keyword": kid,
        "day": target,
        "previous": previous,
        "rows": rows,
        "absent": len(catalog) - len(rows),
    }


@router.get("/live", summary="获取行业实采每日总览")
def live(day: date | None = None, c=DB):
    from .live import overview

    try:
        return overview(c, day)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@router.get("/item/{pid}", summary="获取行业实采单品详情")
def item(pid: int, c=DB):
    r = one(
        c,
        """select p.*,min(s.observed_at) first_seen,max(s.observed_at) last_seen,
        string_agg(distinct k.term,'、') hits from products p left join observations o on o.product=p.id
        left join snapshots s on s.id=o.snapshot left join keywords k on k.id=o.keyword
        where p.id=%s group by p.id""",
        (pid,),
    )
    if not r:
        raise HTTPException(404, "商品不存在")
    return r


@router.get("/images/{sha}", summary="获取归档商品图片")
def photo(sha: str, c=DB):
    from fastapi import Response

    img = one(c, "select mime,content from images where sha=%s", (sha,))
    if not img:
        raise HTTPException(404, "图片尚未归档")
    return Response(
        content=bytes(img["content"]),
        media_type=img["mime"],
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private,max-age=86400",
        },
    )


class Review(Body):
    text: str = Field(min_length=1, max_length=3000)
    spec: str = Field(default="", max_length=300)
    date: str = Field(default="", max_length=30)
    tag: Literal["好评", "中评", "差评", "未判定"] = "未判定"


class Supplement(Body):
    platform: Literal["淘宝", "天猫", "京东", "抖音"]
    goods_id: str
    reviews: list[Review] = Field(default_factory=list, max_length=500)
    specs: list[str] = Field(default_factory=list, max_length=150)


@router.post("/item/{pid}/supplement", summary="授权补录商品规格与评价")
def supplement(pid: int, x: Supplement, c=DB):
    from datetime import datetime

    from .evidence import product_state, reviews
    from .industry_db import TZ

    p = one(
        c,
        "select * from products where id=%s and goods_id=%s and platform=%s and resolved_id is null for update",
        (pid, x.goods_id, x.platform),
    )
    if (
        not p
        or not (x.reviews or x.specs)
        or any(not s or len(s) > 350 for s in x.specs)
    ):
        raise HTTPException(422, "请确认授权资料与商品号、平台一致，且包含评价或规格")
    stamp = datetime.now(TZ).isoformat()
    changed = bool(
        x.specs
        and product_state(
            c, pid, {"规格": list(dict.fromkeys(x.specs))}, "授权导入", stamp
        )
    )
    n = reviews(c, p, [r.model_dump() for r in x.reviews], stamp, "授权导入")
    return {"added": n, "changed": changed}
