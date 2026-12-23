import { useContext } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { Empty } from 'antd'
import { sections, toPage, PageContext, type Filters } from './routes'
import { useDash, Logo } from './ui'
import { Chart, Trend, colors } from './Charts'
import Details from './Details'
import { adSet, adStores, refundProducts } from './Dashboard'
import { changed, storeOrder } from './Highlights'
import {
  items,
  trends,
  fmt,
  cash,
  pct,
  total,
  ratio,
  short,
  key,
  opportunities,
  bigDrop,
  unchecked,
  highTraffic,
  families,
  phases,
  reasonList,
  type Report,
  type View,
  type Shop,
} from './model'

type Figure = [string, string | number, View?, boolean?]
type Entry = { name: string; value: number; label: string; target?: View; store?: Shop; sub?: string }
type Analysis = {
  facts: Figure[]
  distribution: string
  series: Entry[]
  focus: string
  list: Entry[]
  empty?: string
}
const target = (type: string, tab?: number, key?: View['key']) => ({ type, tab, key })
const count = (xs: string[], type: string) =>
  [...new Set(xs)]
    .map((name) => {
      const value = xs.filter((x) => x === name).length
      return { name, value, label: String(value), target: target(type, undefined, name) }
    })
    .sort((a, b) => b.value - a.value)
const shopLink = (s: Shop, value: number, label: string, sub?: string): Entry => ({
  store: s,
  name: s.name,
  value,
  label,
  sub,
  target: target('store', undefined, s.idx),
})
function analysis(path: string, r: Report, v: View): Analysis {
  const { shops, summary: m, issues } = r,
    demo = r.mode === 'demo'
  const byPlatform = (field: 'sales' | 'ad' | 'refund') =>
    [...new Set(shops.map((x) => x.p))]
      .flatMap((p) => {
        const value = total(shops.filter((x) => x.p === p).map((x) => x[field]))
        return value == null
          ? []
          : [{ name: p, value, label: cash(value), target: target('platform', undefined, p) }]
      })
      .sort((a, b) => b.value - a.value)
  const pending = issues.filter((t) => t.phase !== 3)
  switch (path) {
    case '/reputation': {
      const changes = changed(r),
        down = changes.filter((x) => x.delta! < 0),
        up = changes.filter((x) => x.delta! > 0)
      const reasons = count(
        r.reviews.map(
          (x) => x.reason || (x.level == null ? '星级待核' : x.level === 5 ? '五星评价' : '确认差评'),
        ),
        'reviews',
      )
      const waiting = r.reviews.filter((x) => x.pending)
      const scores = v.type === 'scores'
      const reviewList = shops
        .flatMap((s) => {
          const a = r.reviews.filter((x) => x.shop === s.idx)
          return a.length
            ? [
                shopLink(
                  s,
                  a.length,
                  a.length + ' 条',
                  demo ? a.filter((x) => x.pending).length + ' 条待跟进' : s.p,
                ),
              ]
            : []
        })
        .sort((a, b) => b.value - a.value)
      return {
        facts: [
          ['确认差评', fmt(m.bad, 0), target('reviews', 0, demo ? '全部' : '确认差评'), !!m.bad],
          ['差评率', pct(m.reviewRate)],
          demo
            ? ['差评待跟进', waiting.length, target('reviews', 0, '待跟进')]
            : ['星级待核', m.unknown, target('reviews', 0, '星级待核')],
          ['评分下降', demo ? down.length + ' 家' : '—', target('scores', 2), !!down.length],
          ['评分上升', demo ? up.length + ' 家' : '—', target('scores', 1)],
        ],
        distribution: scores ? '评分下滑涉及的分项' : demo ? '差评原因分布' : '主评星级分布',
        series: scores
          ? count(
              down.flatMap((s) => s.scoreItems?.filter((x) => x.delta < 0).map((x) => x.key) || []),
              'scores',
            ).map((x) => ({ ...x, target: undefined }))
          : reasons,
        focus: scores ? '店铺评分 · 昨日' : demo ? '差评集中店铺' : '评价来源店铺',
        list: scores
          ? shops.filter((s) => s.score).map((s) => shopLink(s, 1, s.score, s.p))
          : reviewList,
        empty: scores ? '缺少可比的前日评分' : '当前范围暂无评价',
      }
    }
    case '/stores': {
      const declines = storeOrder(r, 2),
        growth = storeOrder(r, 1)
      return {
        facts: [
          ['成交金额', cash(m.sales), target('stores')],
          ['成交订单', fmt(m.orders, 0)],
          ['支付日净额', cash(m.net), target('profit')],
          ['成交增长', demo ? growth.length + ' 家' : '—', target('stores', 1)],
          ['成交下降', demo ? declines.length + ' 家' : '—', target('stores', 2), !!declines.length],
        ],
        distribution: '各平台成交占比',
        series: byPlatform('sales'),
        focus: declines.length ? '成交减少金额最高的店铺' : '店铺成交贡献',
        list: declines.length
          ? declines.map((s) =>
              shopLink(
                s,
                s.before! - s.sales!,
                '−' + cash(s.before! - s.sales!),
                fmt(s.change, 1) + '%',
              ),
            )
          : storeOrder(r, 0).map((s) =>
              shopLink(s, s.sales!, cash(s.sales), pct(ratio(s.sales, m.sales))),
            ),
      }
    }
    case '/products': {
      const goods = items(r),
        drops = bigDrop(r),
        checks = unchecked(r),
        zeros = highTraffic(r),
        group = families(r)
      const by = count(
        goods.map((x) => x.s.p),
        'platform',
      )
      return {
        facts: [
          ['商品总数', goods.length, target('products', 4)],
          [
            demo ? '可比下滑' : '基数待核',
            demo ? drops.length : checks.length,
            target('products', 0),
            true,
          ],
          ['增长机会', opportunities(r).length, target('products', 1)],
          ['百人未成交', zeros.length, target('products', 2), !!zeros.length],
          ['跨平台同款', group.length || (!demo ? '待关联' : 0), target('matrix')],
        ],
        distribution: '各平台商品数',
        series: by,
        focus: v.type === 'matrix' ? '同款成交贡献' : '高访客零成交商品',
        list:
          v.type === 'matrix'
            ? group.map((x) => ({
                name: x.name,
                sub: x.code,
                value: x.sales,
                label: cash(x.sales),
                target: target('family', undefined, x.code),
              }))
            : zeros.map((x) => ({
                name: short(x),
                store: x.s,
                sub: x.s.name,
                value: x.uv,
                label: x.uv + ' 人',
                target: target('item', undefined, key(x)),
              })),
        empty: v.type === 'matrix' ? '暂无跨平台匹配款号' : '暂无百人未成交商品',
      }
    }
    case '/ads': {
      const waste = adSet(r, 2),
        expense = total(waste.map((x) => x.cost))
      return {
        facts: [
          ['推广消耗', cash(m.ad), target('ads')],
          ['整体 ROI', fmt(m.roi), target('ads')],
          ['无效推广', waste.length + ' 款', target('ads', 2), !!waste.length],
          [
            '零净成交消耗',
            cash(expense ?? (r.shops.some((s) => s.adDetail?.length) ? 0 : null)),
            target('ads', 2),
          ],
          ['ROI 下滑', demo ? adStores(r, 3).length + ' 家' : '—', target('ads', 3)],
        ],
        distribution: '推广消耗占比',
        series: byPlatform('ad'),
        focus: '零净成交消耗排行',
        list: waste.map((x) => ({
          name: short(x),
          store: x.s,
          sub: x.s.name,
          value: Number(x.cost),
          label: cash(x.cost),
          target: target('item', undefined, x.s.idx + '~' + x.id),
        })),
        empty: '没有可核实的无效推广',
      }
    }
    case '/refunds': {
      const reasons = reasonList(r),
        products = refundProducts(r, 3),
        refunds = shops.filter((s) => s.refund != null).sort((a, b) => b.refund! - a.refund!)
      return {
        facts: [
          ['当日退款', cash(m.refund), target('refund', 1)],
          ['已知退款订单', fmt(total(shops.map((s) => s.orderRefund)), 0)],
          ['支付日退款率', pct(m.refundRate)],
          [
            '前三店退款占比',
            pct(ratio(total(refunds.slice(0, 3).map((x) => x.refund)), m.refund)),
            target('refund', 1),
          ],
          ['退款率异动', demo ? products.length + ' 款' : '—', target('refund', 3), !!products.length],
        ],
        distribution: reasons.length ? '原因占比 · 按退款金额' : '平台退款占比',
        series: reasons.length
          ? reasons.map((x) => ({
              name: x.name,
              value: x.amount!,
              label: cash(x.amount),
              target: target('reason', undefined, x.i),
            }))
          : byPlatform('refund'),
        focus: '退款集中店铺',
        list: refunds.map((s) => shopLink(s, s.refund!, cash(s.refund), pct(ratio(s.refund, m.refund)))),
      }
    }
    case '/tasks': {
      return {
        facts: [
          ['未关闭', pending.length, target('queue', 4), !!pending.length],
          ...phases.map((name, i): Figure => [
            name,
            issues.filter((t) => t.phase === i).length,
            target('queue', i),
          ]),
        ],
        distribution: '未关闭事项分类',
        series: count(
          pending.map((x) => x.type),
          'queue',
        ),
        focus: '待处理事项集中店铺',
        list: shops
          .map((s) => {
            const a = pending.filter((t) => t.shop === s.idx)
            return shopLink(
              s,
              a.length,
              a.length + ' 项',
              [...new Set(a.map((t) => t.type))].join(' · '),
            )
          })
          .filter((x) => x.value > 0)
          .sort((a, b) => b.value - a.value),
        empty: '暂无待处理事项',
      }
    }
    default: {
      const states = count(
        shops.map((s) => s.state),
        'health',
      )
      const missing = shops.filter((s) => s.state !== '完整')
      return {
        facts: [
          ['应采店铺', shops.length, target('health')],
          ...['完整', '缺字段', '未采集'].map((name, i): Figure => [
            name,
            shops.filter((s) => s.state === name).length,
            target('health', 0, name),
            i > 0 && shops.some((s) => s.state === name),
          ]),
          ['完整率', pct(ratio(shops.length - missing.length, shops.length))],
        ],
        distribution: '采集状态分布',
        series: states,
        focus: missing.length ? '优先补采' : '最近采集',
        list: (missing.length
          ? missing
          : [...shops].sort((a, b) => String(b.postTime).localeCompare(String(a.postTime)))
        ).map((s) => shopLink(s, 1, missing.length ? s.state : s.postTime || '—', s.team || s.p)),
      }
    }
  }
}

export function PageTabs({ type, filters }: { type: string; filters: Filters }) {
  const section = sections.find((x) => Object.hasOwn(x.tabs, type))
  if (
    !section ||
    section.path === '/' ||
    section.path === '/data' ||
    Object.keys(section.tabs).length === 1
  )
    return null
  return (
    <nav className="moduleTabs primaryTabs" aria-label="专题视图">
      {Object.entries(section.tabs).map(([k, label]) => (
        <Link key={k} aria-current={type === k ? 'page' : undefined} to={toPage({ type: k }, filters)}>
          {label}
        </Link>
      ))}
    </nav>
  )
}

function Highlights({ a, view, open }: { a: Analysis; view: View; open: (v?: View) => void }) {
  const { r } = useDash()
  const sum = a.series.reduce((t, x) => t + x.value, 0)
  const trend = trends(r, 0, 7)
  const stores = view.type === 'stores' && r.mode === 'demo' && trend.series.length > 0
  const wheel = view.type === 'reviews' || view.type === 'products'
  const ads = view.type === 'ads',
    refund = view.type === 'refund'
  const palette = refund ? ['#cf7141', '#db8756', '#dc996f', '#e7ae85', '#e8b69a', '#eccab3'] : colors
  const title = stores ? '近 7 日成交趋势' : a.distribution
  return (
    <div className={'summaryShelf shelf-' + view.type}>
      <div className="sheetFacts">
        {a.facts.map(([name, value, action, hot], i) => (
          <button
            key={name}
            className={hot ? 'negative' : ''}
            disabled={!action}
            onClick={() => open(action)}
          >
            <span>
              {name}
              {action && <ChevronRight size={13} />}
            </span>
            <strong>{value}</strong>
            {i === 0 && (
              <small>
                {
                  (
                    {
                      reviews: '按评价发表日',
                      scores: '按评价发表日',
                      stores: r.summary.active + ' 家有成交数据',
                      ads: r.shops.filter((s) => s.ad != null).length + ' 家有花费数据',
                      refund: '按退款发生日',
                      products: r.shops.length + ' 家店铺',
                      queue: r.summary.affected + ' 家涉及异常',
                    } as Record<string, string>
                  )[view.type]
                }
              </small>
            )}
          </button>
        ))}
      </div>
      <div className="shelfPlot">
        <div className="shelfTitle">
          <h2>{title}</h2>
          {stores ? (
            <button onClick={() => open(target('trend'))}>
              分平台查看 <ChevronRight size={13} />
            </button>
          ) : (
            <small>
              {ads
                ? '花费 / 归因 ROI'
                : refund
                  ? '金额 / 占比'
                  : view.type === 'scores'
                    ? '按分项统计'
                    : ''}
            </small>
          )}
        </div>
        {stores ? (
          <Trend
            day={r.day}
            series={[{ name: '总成交', data: trend.totals }]}
            dates={trend.dates}
            cls="shelfTrend"
          />
        ) : sum === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={a.empty || '暂无可比数据'} />
        ) : (
          <>
            {wheel && (
              <div className="shelfRing">
                <Chart
                  cls="shelfDonut"
                  label={title}
                  pick={(i) => open(a.series[i].target)}
                  option={{
                    color: colors,
                    tooltip: {
                      trigger: 'item',
                      confine: true,
                      renderMode: 'richText',
                      formatter: '{b}  {c}  ({d}%)',
                    },
                    series: [
                      {
                        type: 'pie',
                        radius: ['70%', '94%'],
                        label: { show: false },
                        itemStyle: { borderColor: '#fff', borderWidth: 2 },
                        data: a.series.map(({ name, value }) => ({ name, value })),
                      },
                    ],
                  }}
                />
                <div>
                  <b>{pct(a.series[0].value / sum)}</b>
                  <small>{a.series[0].name}</small>
                </div>
              </div>
            )}
            <div className={'shelfBars' + (wheel ? ' withRing' : '')}>
              {a.series.map((x, i) => {
                const matched = ads
                  ? r.shops.filter((s) => s.p === x.name && s.ad && s.adRevenue != null)
                  : []
                return (
                  <button key={x.name} disabled={!x.target} onClick={() => open(x.target)}>
                    {wheel && <i style={{ background: palette[i % palette.length] }} />}
                    <span>{x.name}</span>
                    {!wheel && (
                      <div>
                        <i
                          style={{
                            width: (100 * x.value) / Math.max(...a.series.map((v) => v.value)) + '%',
                            background: refund
                              ? palette[i]
                              : ads
                                ? '#378d9d'
                                : colors[i % colors.length],
                          }}
                        />
                      </div>
                    )}
                    <strong>{x.label}</strong>
                    <small>
                      {ads
                        ? fmt(
                            ratio(
                              total(matched.map((s) => s.adRevenue)),
                              total(matched.map((s) => s.ad)),
                            ),
                          )
                        : pct(x.value / sum)}
                    </small>
                  </button>
                )
              })}
            </div>
          </>
        )}
      </div>
      <div className="shelfTop">
        <div className="shelfTitle">
          <h2>{a.focus}</h2>
          <small>{a.list.length > 3 ? '前 3 名' : ''}</small>
        </div>
        {a.list.slice(0, 3).map((x, i) => (
          <button key={i} title={x.name} onClick={() => open(x.target)}>
            <span className="place">{i + 1}</span>
            {x.store && <Logo name={x.store.p} />}
            <span className="entity">
              {x.name}
              <small>{x.sub}</small>
            </span>
            <strong className={x.label.startsWith('−') ? 'warn' : ''}>{x.label}</strong>
            <ChevronRight size={13} />
          </button>
        ))}
        {!a.list.length && (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={a.empty || '暂无记录'} />
        )}
      </div>
    </div>
  )
}
export default function Workspace({
  view,
  section,
  filters,
}: {
  view: View
  section: (typeof sections)[number]
  filters: Filters
}) {
  const { r, show } = useDash(),
    { change } = useContext(PageContext)!
  const a = analysis(section.path, r, view),
    sum = a.series.reduce((n, x) => n + x.value, 0)
  const open = (v?: View) => {
    if (v?.type === 'platform')
      change({ platform: filters.platform === v.key ? '' : String(v.key), q: '' })
    else if (v) show(v)
  }
  if (section.path !== '/data') {
    const shelf = ['reviews', 'scores', 'stores', 'products', 'ads', 'refund', 'queue'].includes(
      view.type,
    )
    return (
      <div className={'workspace suite ' + (shelf ? 'hasShelf' : 'singleView')}>
        {shelf && <Highlights a={a} view={view} open={open} />}
        <div className={'details detailPage type-' + view.type}>
          <Details v={view} />
        </div>
      </div>
    )
  }
  const middle = '采集缺口',
    number = r.shops.filter((s) => s.state !== '完整').length + ' 家'
  const tabs = Object.entries(section.tabs)
  return (
    <div className="workspace">
      <div className="facts">
        {a.facts.map(([name, value, action, hot]) => (
          <button type="button" key={name} disabled={!action} onClick={() => open(action)}>
            <span>
              {name}
              {action && <ChevronRight size={13} />}
            </span>
            <b className={hot ? 'warn' : ''}>{value}</b>
          </button>
        ))}
      </div>
      <div className="pageBody">
        <div className="insights">
          <div className="panel distribution">
            <h2>{a.distribution}</h2>
            {sum > 0 ? (
              <>
                <div className="pieZone">
                  <Chart
                    cls="pagePie"
                    label={a.distribution}
                    pick={(i) => open(a.series[i].target)}
                    option={{
                      color: colors,
                      tooltip: {
                        trigger: 'item',
                        confine: true,
                        renderMode: 'richText',
                        formatter: '{b}  {c}  ({d}%)',
                      },
                      series: [
                        {
                          type: 'pie',
                          radius: ['63%', '90%'],
                          label: { show: false },
                          itemStyle: { borderColor: '#fff', borderWidth: 2 },
                          data: a.series.map(({ name, value }) => ({ name, value })),
                        },
                      ],
                    }}
                  />
                  <div className="pieCaption">
                    <b>{number}</b>
                    {middle}
                  </div>
                </div>
                <div className="legend">
                  {a.series.map((x, i) => (
                    <button key={x.name} disabled={!x.target} onClick={() => open(x.target)}>
                      <i style={{ background: colors[i % colors.length] }} />
                      {x.name}
                      <b>{x.label}</b>
                      <span>{pct(x.value / sum)}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={a.empty || '暂无可比数据'} />
            )}
          </div>
          <div className="panel focus">
            <h2>{a.focus}</h2>
            {a.list.slice(0, 5).map((x, i) => (
              <button key={i} title={x.name} onClick={() => open(x.target)}>
                {x.store ? <Logo name={x.store.p} /> : <span>{i + 1}</span>}
                <div>
                  <b>{x.name}</b>
                  <small>{x.sub}</small>
                </div>
                <strong>{x.label}</strong>
                <ChevronRight size={14} />
              </button>
            ))}
            {!a.list.length && (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={a.empty || '暂无记录'} />
            )}
          </div>
        </div>
        <div className="panel records">
          <div className="moduleTabs">
            {tabs.map(([type, label]) => (
              <Link
                key={type}
                aria-current={type === view.type ? 'page' : undefined}
                to={toPage({ type }, filters)}
              >
                {label}
              </Link>
            ))}
            <div className="spacer" />
          </div>
          <div className={'details detailPage type-' + view.type}>
            <Details v={view} />
          </div>
        </div>
      </div>
    </div>
  )
}
