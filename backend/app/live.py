"""Read the latest or selected daily cohort, never substitute another date."""

from datetime import timedelta

from .industry_db import BATH, one, yesterday


def overview(c, day=None):
    day = day or yesterday()
    if day > yesterday():
        raise ValueError("仅可查看已结束的业务日")
    at = day + timedelta(days=1)
    cat = one(c, "select id from categories where name=%s", (BATH,))["id"]

    def many(sql, *args):
        return c.execute(sql, args).fetchall()

    terms = many(
        """select distinct on(k.platform,k.term) k.term,k.platform,k.id,o.ranking rank,o.metric,
        coalesce(o.raw->>'支付转化率',o.raw->>'点击成交率',o.raw->>'conversion') conversion,
        coalesce(o.raw->>'支付金额',o.raw->>'amount') amount from observations o
        join snapshots s on s.id=o.snapshot join keywords k on k.id=o.keyword
        where s.day=%s and o.kind='搜索榜' and k.category=%s and k.platform in ('淘天','抖音')
        order by k.platform,k.term,s.observed_at desc,o.id desc""",
        day,
        cat,
    )
    ranks = many(
        """select distinct on(s.platform,k.term,o.ranking) s.platform,coalesce(k.term,'类目榜') term,o.ranking rank,
          coalesce(p.resolved_id,p.id) id,p.title,p.shop,o.metric,o.price,o.raw->>'排名变化' movement,
          replace(o.raw->>'amount',chr(10),'') amount,replace(o.raw->>'conversion',chr(10),'') conversion
          from observations o join snapshots s on s.id=o.snapshot join products p on p.id=o.product
          left join keywords k on k.id=o.keyword where p.category=%s and s.day=%s and o.kind='商品榜'
          and s.platform in ('天猫','淘宝','抖音') order by s.platform,k.term,o.ranking,s.observed_at desc,o.id desc""",
        cat,
        day,
    )
    watch = many(
        """select p.id,p.title,p.platform,p.shop,p.goods_id, r.price,r.metric,r.scope,r.observed_at, w.state,w.message,
       (select count(*) from picture_log i where i.product=p.id and i.captured::date<=%s) pics,
       (select count(*) from review_keys i join observations o on o.id=i.observation join snapshots s on s.id=o.snapshot
           where i.product=p.id and s.observed_at::date<=%s) reviews
       from products p left join daily_work w on w.target=p.id and w.kind='watch' and w.day=%s
       left join lateral(select o.price,o.metric,o.scope,s.observed_at from observations o join snapshots s on s.id=o.snapshot
        where o.product=p.id and s.day is null and s.observed_at::date=%s and o.kind<>'评价'
        order by (o.kind='固定跟踪') desc,s.observed_at desc limit 1) r on true
       where p.following and p.category=%s and p.goods_id is not null and p.resolved_id is null
       and p.platform in ('天猫','淘宝','京东','抖音') order by w.ended_at desc nulls last,r.observed_at desc nulls last,p.id""",
        at,
        at,
        at,
        at,
        cat,
    )
    voices = many(
        """select p.id,p.platform,p.shop,p.title,o.raw->>'原文' body,o.raw->>'规格' spec,o.raw->>'筛选' tag,s.observed_at
       from review_keys v join observations o on o.id=v.observation join snapshots s on s.id=o.snapshot
       join products p on p.id=v.product where p.category=%s and p.platform<>'拼多多' and s.observed_at::date=%s
       order by case o.raw->>'筛选' when '差评' then 1 when '中评' then 2 when '好评' then 3 else 4 end,s.observed_at desc,o.id""",
        cat,
        at,
    )
    positions = many(
        """select distinct on(p.id) p.id,p.platform,p.shop,p.title,o.price,o.ranking rank,o.metric,k.term,o.kind
       from observations o join snapshots s on s.id=o.snapshot join products p on p.id=o.product join keywords k on k.id=o.keyword
       where p.category=%s and s.day is null and s.observed_at::date=%s
       and o.kind in ('淘宝搜索·综合','京东搜索·综合','淘宝搜索·销量','京东搜索·销量')
       order by p.id,s.observed_at desc,o.id desc""",
        cat,
        at,
    )
    pos_movers = many(
        """with cur as (
          select distinct on(o.kind,o.keyword,o.product) o.kind,o.keyword,o.product,o.ranking rank,s.platform,p.shop,p.title,k.term
          from observations o join snapshots s on s.id=o.snapshot join products p on p.id=o.product join keywords k on k.id=o.keyword
          where p.category=%s and s.day is null and s.observed_at::date=%s
            and o.kind in ('淘宝搜索·综合','京东搜索·综合') and o.ranking is not null
          order by o.kind,o.keyword,o.product,s.observed_at desc,o.id desc
        ), prev as (
          select distinct on(o.kind,o.keyword,o.product) o.kind,o.keyword,o.product,o.ranking prev_rank
          from observations o join snapshots s on s.id=o.snapshot join products p on p.id=o.product
          where p.category=%s and s.day is null and s.observed_at::date<%s
            and o.kind in ('淘宝搜索·综合','京东搜索·综合') and o.ranking is not null
          order by o.kind,o.keyword,o.product,s.observed_at::date desc,s.observed_at desc,o.id desc
        )
        select cur.product id,cur.platform,cur.shop,cur.title,cur.term,prev.prev_rank,cur.rank,
               (prev.prev_rank - cur.rank) delta
        from cur join prev on prev.kind=cur.kind and prev.keyword=cur.keyword and prev.product=cur.product
        where prev.prev_rank <> cur.rank
        order by abs(prev.prev_rank - cur.rank) desc,cur.rank
        limit 24""",
        cat,
        at,
        cat,
        at,
    )
    work = many(
        """select j.platform,j.kind,j.state,j.message,coalesce(p.title,k.term,'生意参谋') title,j.ended_at
      from daily_work j left join keywords k on j.kind='keyword' and j.target=k.id left join products p on j.kind='watch' and j.target=p.id
      where j.day=%s order by j.id""",
        at,
    )
    media = one(
        c,
        """select count(*) total,count(*) filter(where archived) stored,count(*) filter(where not archived and attempts>0) failed,
        count(distinct q.product) filter(where archived) covered from image_queue q join products p on p.id=q.product
        where p.category=%s and p.platform<>'拼多多'""",
        (cat,),
    )
    failed_media = many(
        """select q.product id,p.platform,p.shop,p.title,q.purpose,q.attempts,q.reason,q.checked_at
        from image_queue q join products p on p.id=q.product
        where p.category=%s and p.platform<>'拼多多' and not q.archived and q.attempts>0
        order by q.checked_at desc nulls last,q.product limit 100""",
        cat,
    )
    plan = many(
        """select k.platform,count(*) total,count(*) filter(where tier='L1') core,
        count(*) filter(where exists(select 1 from runs r where r.keyword=k.id and r.day=case when k.platform='抖音' then %s::date else %s::date end and r.status in ('ok','imported'))) done,
        count(*) filter(where tier='L2' and coalesce(w.rotation,mod(k.id,3))=%s) rotation
        from keywords k left join word_plan w on w.keyword=k.id
        where category=%s and k.status='active' and k.platform in ('淘天','抖音','京东') group by k.platform order by 1""",
        day,
        at,
        at.toordinal() % 3,
        cat,
    )
    dates = many("""select distinct coalesce(day,observed_at::date-1) d from snapshots
         where platform in ('淘天','淘宝','天猫','京东','抖音') order by d desc""")
    latest_row = one(
        c,
        """select coalesce(s.day,s.observed_at::date-1) d
        from snapshots s join observations o on o.snapshot=s.id
        where s.platform in ('淘天','淘宝','天猫','京东','抖音')
          and coalesce(s.day,s.observed_at::date-1)<=%s
        order by d desc limit 1""",
        (yesterday(),),
    )
    categories = many("select id,name from categories order by id")
    return {
        "day": day,
        "observed": at,
        "category": BATH,
        "categories": categories,
        "latest_data_day": latest_row["d"] if latest_row else None,
        "dates": sorted({yesterday(), day, *[d["d"] for d in dates]}, reverse=True),
        "terms": terms,
        "ranks": ranks,
        "voices": voices,
        "positions": positions,
        "pos_movers": pos_movers,
        "watch": watch,
        "work": work,
        "media": media,
        "failed_media": failed_media,
        "plan": plan,
        "distinct": one(
            c,
            "select count(distinct term) n from keywords where status='active' and category=%s and platform in ('淘天','抖音','京东')",
            (cat,),
        )["n"],
    }
