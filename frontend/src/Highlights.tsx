import { useState } from 'react'
import { ChartNoAxesCombined, ChevronRight, ArrowUpRight } from 'lucide-react'
import { Chart, Trend, Ring, colors } from './Charts'
import { useDash, Tile, Link, Logo, Seg, Name, Change } from './ui'
import {
  cash,
  fmt,
  pct,
  ratio,
  diagnoses,
  bigDrop,
  unchecked,
  short,
  key,
  delta,
  total,
  trends,
} from './model'
import type { View, Shop, Report } from './model'

const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', {
  timeZone: 'Asia/Shanghai',
})

export function Metrics() {
  const { r, show } = useDash(),
    m = r.summary,
    n = r.shops.length,
    dayLabel = r.day === yesterday ? '昨日' : '当日'
  const rows: [string, string, string, View, boolean?][] = [
    [dayLabel + ' GMV', cash(m.sales), m.active + ' / ' + n + ' 家有数据', { type: 'profit' }],
    [
      '成交订单',
      fmt(m.orders, 0) + ' 单',
      r.shops.some((s) => s.p === '天猫') ? '天猫按支付子订单' : m.active + ' 家有数据',
      { type: 'stores' },
    ],
    [
      m.paidCount === n ? '支付日净额' : '支付日净额小计',
      cash(m.net),
      m.paidCount + ' / ' + n + ' 家 · 查看利润',
      { type: 'profit' },
    ],
    [
      '推广消耗',
      cash(m.ad),
      r.shops.filter((s) => s.ad != null).length + ' / ' + n + ' 家有数据',
      { type: 'ads' },
    ],
    ['整体 ROI', fmt(m.roi), m.adCount + ' 家 · 推广归因', { type: 'ads' }],
    [
      '支付日退款率',
      pct(m.refundRate),
      m.paidCount + ' / ' + n + ' 家可比 · 金额',
      { type: 'refund', tab: 1 },
    ],
    [
      '确认差评',
      fmt(m.bad, 0) + ' 条',
      m.unknown
        ? m.unknown + ' 条星级待核'
        : r.issues.filter((x) => x.type === '差评' && x.phase !== 3).length + ' 条未关闭',
      { type: 'reviews' },
      !!m.bad,
    ],
    [dayLabel + '异常店铺', m.affected + ' 家', m.open + ' 项未关闭', { type: 'queue' }, !!m.affected],
  ]
  return (
    <div className="metrics monitorbar">
      {rows.map(([title, num, note, view, hot]) => (
        <button className="kpi" key={title} onClick={() => show(view)}>
          <label>{title}</label>
          <div className={'val ' + (hot ? 'hot' : '')}>{num}</div>
          <div className="muted">{note}</div>
        </button>
      ))}
    </div>
  )
}
export function Diagnostic() {
  const { r, show, go } = useDash(),
    has = r.effects.length > 0
  return (
    <Tile
      cls="diagnostic"
      title="经营诊断"
      tools={
        <div className="diagTools">
          <button className="diagPill" onClick={() => go('diagnose', undefined, 1)}>
            专项看板
          </button>
          <Link onClick={() => go('diagnose')}>全部诊断</Link>
        </div>
      }
      foot={has ? '金额影响 · 指标较前日变化' : '缺前日对照，暂不拆分影响金额'}
      action={() => go('funnel')}
      more="完整漏斗与归因"
    >
      <div className="dxlist">
        {diagnoses(r)
          .slice(0, has ? 3 : 4)
          .map((x, i) => (
            <button key={i} title={x.detail} className="dxrow" onClick={() => show(x.view)}>
              <span className={'tiptag ' + (x.score > 90 ? 'red' : x.score >= 70 ? 'orange' : '')}>
                {x.name}
              </span>
              <span className="tiptext">{x.short}</span>
              <ChevronRight />
            </button>
          ))}
      </div>
      {has && (
        <div className="splitimpact">
          {r.effects.map((x) => (
            <button key={x.key} className="factor" onClick={() => go('funnel')}>
              <span>{x.key}影响</span>
              <b className={x.impact < 0 ? 'badInk' : 'goodInk'}>
                {x.impact < 0 ? '−' : '+'}
                {cash(Math.abs(x.impact))}
              </b>
              <small>
                {x.key} <Change value={x.change} />
              </small>
            </button>
          ))}
        </div>
      )}
    </Tile>
  )
}
export function Reviews() {
  const { r, go } = useDash(),
    m = r.summary,
    sim = r.mode === 'demo'
  const reasons = [...new Set(r.reviews.map((x) => x.reason).filter(Boolean))]
    .map((name) => ({ name: name!, value: r.reviews.filter((x) => x.reason === name).length }))
    .sort((a, b) => b.value - a.value)
  const entries = sim
    ? reasons
    : [
        { name: '五星评价', value: r.reviews.filter((x) => x.level === 5).length },
        { name: '星级待核', value: m.unknown },
        { name: '确认差评', value: m.bad || 0 },
      ]
  const list = entries.map((x, i) => ({
    ...x,
    color:
      (sim
        ? ['#cb5540', '#e99356', '#e9bb6b', '#708fa8', '#b4c4cd']
        : ['#078078', '#d69232', '#d65945'])[i] || colors[2],
  }))
  const pick = (i: number) => go('reviews', entries[i].name),
    count = sim ? m.bad : r.reviews.length
  const focus =
    sim && reasons.length
      ? reasons[0].name +
        ' 占 ' +
        pct(ratio(reasons[0].value, count)) +
        '，涉及 ' +
        new Set(r.reviews.filter((x) => x.reason === reasons[0].name).map((x) => x.shop)).size +
        ' 家店'
      : m.unknown
        ? m.unknown + ' 条主评无星级，单独待核'
        : '按评价发表时间统计'
  return (
    <Tile
      cls="negPanel"
      title="昨日差评分析"
      tools={<Link onClick={() => go('reviews')}>查看原文</Link>}
      foot={focus}
      action={() => go('reviews', sim ? '待跟进' : '')}
      more={sim ? '待跟进' : '查看更多'}
    >
      {count ? (
        <div className="ringblock">
          <Ring
            values={list}
            center={sim ? pct(m.reviewRate) : String(count)}
            caption={sim ? '差评率' : '昨日评价'}
            pick={pick}
          />
          <div className="rlegend">
            {list.map((x, i) => (
              <button key={x.name} onClick={() => pick(i)}>
                <i style={{ background: x.color }} />
                <span>{x.name}</span>
                <b>{x.value} 条</b>
                <span>{pct(x.value / count)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="emptyMsg">暂无记录</div>
      )}
    </Tile>
  )
}
export const changed = (r: Report) =>
  r.shops
    .filter((x) => x.delta != null && x.delta !== 0)
    .sort((a, b) => a.delta! / (a.p === '抖音' ? 100 : 5) - b.delta! / (b.p === '抖音' ? 100 : 5))
export function Scores() {
  const { r, go } = useDash(),
    list = changed(r)
  const down = list.filter((x) => x.delta! < 0),
    up = list.filter((x) => x.delta! > 0).reverse()
  const two = (a: Shop[]) => [a[0], a.find((x) => x.p !== a[0]?.p) || a[1]].filter(Boolean)
  const rows = [...two(down), ...two(up)]
  rows.push(...list.filter((x) => !rows.includes(x)).slice(0, 4 - rows.length))
  return (
    <Tile
      cls="ratingPanel"
      title="店铺评分异动"
      tools={<Link onClick={() => go('scores')}>变动明细</Link>}
      foot={rows.length ? '仅展示分数变化的店铺' : '不把缺失记作持平'}
      action={() => go('scores', rows[0]?.idx)}
      more="查看分项"
    >
      {rows.length ? (
        <>
          <div className="movement">
            <span className="loss">↓ {down.length} 家下降</span>
            <span className="gain">↑ {up.length} 家上升</span>
            <div className="spacer" />
            前日 → 昨日 · 7 日走势
          </div>
          <div className="scorelist">
            {rows.map((s) => (
              <button key={s.idx} className="scrow" onClick={() => go('scores', s.idx)}>
                <Logo name={s.p} />
                <span>
                  {s.name}
                  <small className="scItem">
                    {s.scoreItems
                      ?.filter((a) => a.delta)
                      .map((a) => a.key + (a.delta > 0 ? '↑' : '↓'))
                      .join('　')}
                  </small>
                </span>
                <span>
                  {s.curve![5]} → <b>{s.curve![6]}</b>
                </span>
                <Change value={s.delta} digits={s.p === '抖音' ? 0 : 2} unit="" />
                <Trend
                  day={r.day}
                  cls="spark"
                  mini
                  series={[
                    { data: s.curve!, name: s.name, color: s.delta! > 0 ? '#09815e' : '#cf513f' },
                  ]}
                />
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="noBase">
          <div className="noTitle">
            <ChartNoAxesCombined size={18} />
            {r.mode === 'real' ? '暂不能判断涨跌' : '暂无评分变动'}
          </div>
          <span>
            {r.mode === 'real' ? '仅有一个完整日，缺少前日同口径评分。' : '持平的店铺不列出。'}
          </span>
        </div>
      )}
    </Tile>
  )
}
export function Trends() {
  const { r, go } = useDash(),
    [n, set] = useState(0),
    [size, setSize] = useState(7)
  const { keys, k, series, dates, totals } = trends(r, n, size)
  return (
    <Tile
      cls="mainPlot"
      title="平台经营趋势"
      tools={<Seg labels={keys} value={n} set={set} />}
      foot={
        <>
          {k}较前日 <Change value={delta(totals.at(-1), totals.at(-2))} />
        </>
      }
      action={() => go('trend', size, n)}
      more="逐日明细"
    >
      {series.length ? (
        <>
          <div className="seriesHeader">
            <div className="legendV">
              {series.map((x, i) => (
                <span key={x.name}>
                  <i style={{ background: colors[i] }} />
                  {x.name}
                </span>
              ))}
            </div>
            <Seg
              labels={['7天', '30天']}
              value={size === 7 ? 0 : 1}
              set={(v) => setSize(v ? 30 : 7)}
            />
          </div>
          <Trend day={r.day} cls="mainLine" series={series} dates={dates} />
        </>
      ) : (
        <div className="emptyMsg">当前范围缺少历史数据</div>
      )}
    </Tile>
  )
}
export function Products() {
  const { r, go } = useDash(),
    [pick, set] = useState(''),
    drops = bigDrop(r),
    list = (drops.length ? drops : unchecked(r)).slice(0, 4)
  const g = list.find((x) => key(x) === pick) || list[0],
    sim = r.mode === 'demo'
  return (
    <Tile
      cls="productPanel"
      title={
        <>
          商品异常{' '}
          <span className="countHot">
            {drops.length
              ? drops.filter((x) => x.change! <= -30).length + ' 款跌幅 ≥ 30%'
              : unchecked(r).length + ' 款待核基数'}
          </span>
        </>
      }
      tools={<Link onClick={() => go('products')}>全部下滑</Link>}
      foot={sim ? '按减少金额排序 · 已过滤新品及低基数' : '基数不全仅作线索，未计入异常'}
      action={() => (g ? go('item', key(g)) : go('products'))}
      more="单品分析"
    >
      {g ? (
        <div className="productBody">
          <div className="plotPart">
            <button className="productFocus" onClick={() => go('item', key(g))}>
              <span>{short(g)}</span>
              <ArrowUpRight />
            </button>
            <div className="plotShop">
              <Logo name={g.s.p} />
              {g.s.name}
            </div>
            <div className="plotV">
              {cash(g.value)}
              <Change value={g.change} />
            </div>
            {g.days ? (
              <Trend
                day={r.day}
                small
                cls="itemPlot"
                series={[{ name: short(g), data: g.days, color: '#397dcc' }]}
              />
            ) : (
              <Chart
                cls="itemPlot"
                label="成交下降"
                pick={(i) => set(key(list[i]))}
                option={{
                  grid: { top: 5, bottom: 3, left: 4, right: 4 },
                  tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' },
                  xAxis: { type: 'category', data: list.map(short), show: false },
                  yAxis: { show: false },
                  series: [
                    {
                      type: 'bar',
                      name: '跌幅 %',
                      data: list.map((a) => ({
                        value: a.change,
                        itemStyle: { color: a.id === g.id ? '#ce5944' : '#eaa696' },
                      })),
                    },
                  ],
                }}
              />
            )}
            <div className="plotHint">{sim ? '近 7 日成交金额' : '单品较前日降幅 · 平台原值'}</div>
          </div>
          <div className="lossList">
            {list.map((x) => (
              <button key={key(x)} onClick={() => set(key(x))} className={x === g ? 'picked' : ''}>
                <Logo name={x.s.p} />
                <div className="identity">
                  <b title={x.title}>{short(x)}</b>
                  <small title={x.s.name}>{x.s.name}</small>
                </div>
                {sim && <b>−{fmt(x.prior! - x.value)}</b>}
                <Change value={x.change} />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="emptyMsg">没有满足条件的下滑商品</div>
      )}
    </Tile>
  )
}
export function storeOrder(r: Report, n: number) {
  const a = r.shops.filter((x) => x.sales != null)
  if (n === 1 || n === 2)
    return a
      .filter((x) => x.change != null && (n === 1 ? x.change > 0 : x.change < 0))
      .sort((x, y) => (n === 1 ? -1 : 1) * (x.sales! - x.before! - (y.sales! - y.before!)))
  if (n === 3)
    return a
      .filter((x) => x.visitBefore && x.visitors! < x.visitBefore)
      .sort((x, y) => x.visitors! / x.visitBefore! - y.visitors! / y.visitBefore!)
  return a.sort((x, y) => y.sales! - x.sales!)
}
export function Stores() {
  const { r, go } = useDash(),
    [n, set] = useState(0)
  const rows = storeOrder(r, n)
  const teams = [...new Set(rows.map((x) => x.team))]
    .filter(Boolean)
    .map((name) => {
      const s = rows.filter((x) => x.team === name)
      return {
        name,
        sales: total(s.map((x) => x.sales)),
        count: s.length,
        orders: total(s.map((x) => x.orders)),
      }
    })
    .sort((a, b) => b.sales! - a.sales!)
  return (
    <Tile
      cls="storesTile"
      title="店铺经营"
      tools={<Seg labels={['综合', '涨', '跌', '流量', '分组']} value={n} set={set} />}
      foot="综合分仅限同平台比较"
      action={() => go('stores', undefined, n)}
      more="全部"
    >
      <div className="storeFour colNames">
        {(n === 4
          ? ['运营组', 'GMV', '订单数', '店数']
          : ['店铺', n === 3 ? 'UV' : 'GMV', '较前日', '综合分']
        ).map((k) => (
          <span key={k}>{k}</span>
        ))}
      </div>
      <div className="compactrows">
        {n !== 4
          ? rows.slice(0, 4).map((s) => (
              <button className="storeFour" key={s.idx} onClick={() => go('store', s.idx)}>
                <Name s={s} />
                <b>{n === 3 ? fmt(s.visitors, 0) : cash(s.sales)}</b>
                <span>
                  <Change value={n === 3 ? delta(s.visitors, s.visitBefore) : s.change} />
                </span>
                <span>{fmt(s.rank?.score, 1)}</span>
              </button>
            ))
          : teams.slice(0, 4).map((x) => (
              <button key={x.name} className="storeFour" onClick={() => go('stores', x.name, 4)}>
                <span>{x.name}</span>
                <b>{cash(x.sales)}</b>
                <span>{fmt(x.orders, 0)}</span>
                <span>{x.count}</span>
              </button>
            ))}
        {!(n === 4 ? teams : rows).length && <div className="emptyMsg">暂无可比记录</div>}
      </div>
    </Tile>
  )
}
