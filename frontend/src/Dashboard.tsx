import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Bar } from './Charts'
import { useDash, Tile, Link, Logo, Seg, refLabels, Change } from './ui'
import {
  key,
  ads,
  pct,
  cash,
  fmt,
  phases,
  ratio,
  delta,
  issuesFor,
  short,
  opportunities,
  streaks,
  highTraffic,
  families,
  platforms,
  metric,
  mfmt,
  familyMetrics,
  reasonList,
  total,
  items,
  shopOf,
} from './model'
import type { Report } from './model'
import { Metrics, Diagnostic, Trends, Stores } from './Highlights'
import { CompanyPnl, ChatQcSummaryTile, ShopQuadrant } from './BossPanels'

export const adSet = (r: Report, n: number) =>
  ads(r).filter((x) =>
    n === 2
      ? x.net === 0
      : n === 5
        ? Number(x.net) > 0 && Number(x.net) < Number(x.cost)
        : n === 6
          ? Number(x.purchases) > 0
          : true,
  )
export const adStores = (r: Report, n: number) =>
  r.shops
    .filter(
      (s) =>
        Number(s.ad) > 0 &&
        s.results?.roi != null &&
        (n !== 3 || Number(s.results.roi) < Number(s.roiPrior)) &&
        (n !== 4 || Number(s.ad) > Number(s.budget)),
    )
    .sort((a, b) => Number(a.results?.roi) - Number(b.results?.roi))
function Ads() {
  const { r, go } = useDash(),
    [n, set] = useState(2),
    zero = adSet(r, 2),
    sum = total(zero.map((x) => x.cost))
  const prices = (
    n === 0 || n === 3
      ? adStores(r, n).map((s) => ({
          s,
          title: s.name,
          cost: s.ad,
          ratio: Number(s.results?.roi),
          prior: s.roiPrior,
          gid: '',
        }))
      : adSet(r, n).map((x) => ({
          s: x.s,
          title: short(x),
          cost: x.cost,
          ratio: ratio(x.net, x.cost),
          prior: null,
          gid: x.s.idx + '~' + x.id,
        }))
  ).slice(0, 3)
  const max = Math.max(1, ...prices.map((x) => Number(x.cost)))
  return (
    <Tile
      cls="adPanel"
      title="推广效率"
      tools={<Seg labels={['店铺', '商品', '无效', '下滑']} value={n} set={set} />}
      foot={['花费 / ROI', '花费 / 净 ROI', '花费 / 净 ROI', '花费 / ROI 变化'][n]}
      action={() => go('ads', undefined, n)}
    >
      <div className="noticeV">
        {sum ? (
          <>
            <b>{zero.length} 款</b>零净成交 · 花费 <b>{cash(sum)}</b>
          </>
        ) : (
          '暂无可核实的零净成交花费'
        )}
      </div>
      <div className="compactrows">
        {prices.map((x) => (
          <button
            key={x.gid || x.s.idx}
            className="adRank"
            onClick={() => (x.gid ? go('item', x.gid) : go('store', x.s.idx))}
          >
            <Logo name={x.s.p} />
            <span title={x.title}>{x.title}</span>
            <Bar color="#299d98" amount={(100 * Number(x.cost)) / max} />
            <b>{cash(x.cost)}</b>
            {n === 3 ? <Change value={delta(x.ratio, x.prior)} /> : <em>{fmt(x.ratio)}</em>}
          </button>
        ))}
        {!prices.length && <div className="emptyMsg">未取得对应明细</div>}
      </div>
    </Tile>
  )
}
export function refundProducts(r: Report, n: number) {
  return items(r)
    .filter((x) =>
      n === 3
        ? x.paidRefund != null &&
          x.value > 0 &&
          x.prevRate != null &&
          x.paidRefund / x.value - x.prevRate >= 0.08
        : Number(x.refund) > 0,
    )
    .sort((a, b) =>
      n === 3
        ? b.paidRefund! / b.value - b.prevRate! - (a.paidRefund! / a.value - a.prevRate!)
        : Number(b.refund) - Number(a.refund),
    )
}
function Returns() {
  const { r, go } = useDash(),
    [n, set] = useState(0),
    shops = r.shops.filter((x) => x.orderRefund != null)
  const rows =
    n === 0
      ? reasonList(r).map((x) => ({
          name: x.name,
          a: x.amount,
          id: x.i,
          fn: () => go('reason', x.i),
          rate: null,
        }))
      : n === 1
        ? r.shops
            .filter((x) => x.refund != null)
            .sort((a, b) => b.refund! - a.refund!)
            .map((x) => ({
              name: x.name,
              a: x.refund,
              id: x.idx,
              fn: () => go('store', x.idx),
              rate: null,
            }))
        : refundProducts(r, n).map((g) => ({
            name: short(g),
            a: g.refund,
            id: key(g),
            fn: () => go('item', key(g)),
            rate: n === 3 ? g.paidRefund! / g.value - g.prevRate! : null,
          }))
  const sum = total(rows.map((x) => x.a))
  return (
    <Tile
      cls="returnBox"
      title="退款分析"
      tools={<Seg labels={refLabels} value={n} set={set} />}
      foot={
        n === 3
          ? '支付日退款率上升 ≥ 8 个百分点'
          : '按退款日统计 · 金额及占比'
      }
      action={() => go('refund', undefined, n)}
    >
      <div className="callout">
        当日 <b>{cash(r.summary.refund)}</b> · {shops.length !== r.shops.length ? '已知 ' : ''}
        {fmt(total(shops.map((x) => x.orderRefund)), 0)} 单{' '}
        {shops.length !== r.shops.length ? '（' + shops.length + ' 店）' : ''}
      </div>
      <div className="returnRanks">
        {rows.slice(0, n ? 4 : 6).map((x) => (
          <button key={x.id} onClick={x.fn} className={'returnRank ' + (n ? 'returnStore' : '')}>
            <span title={x.name}>{x.name}</span>
            <Bar amount={(100 * Number(x.a)) / (rows[0].a || 1)} />
            <b>{cash(x.a)}</b>
            <em>{x.rate == null ? pct(ratio(x.a, sum)) : '+' + fmt(100 * x.rate, 1) + '点'}</em>
          </button>
        ))}
        {!rows.length && <div className="emptyMsg">暂无可核实明细</div>}
      </div>
    </Tile>
  )
}
export function MatrixTable({ n, full = false }: { n: number; full?: boolean }) {
  const { r, go } = useDash(),
    list = families(r),
    cols = platforms.map((p, j) => ({ p, j })).filter(({ p }) => r.shops.some((s) => s.p === p))
  if (!list.length) return <div className="emptyMsg">暂无跨平台同款映射</div>
  return (
    <table className="modelgrid">
      <thead>
        <tr>
          <th>公司款名</th>
          {cols.map((c) => (
            <th key={c.p}>{c.p}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {list.slice(0, full ? undefined : 4).map((g) => {
          const vals = cols.map((c) => metric(g.by[c.j], n)),
            best = vals.filter((x) => x != null).sort((a, b) => (n > 2 ? a - b : b - a))[0]
          return (
            <tr
              key={g.code}
              onClick={() => go('family', g.code)}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter') go('family', g.code)
              }}
            >
              <td title={g.code}>
                {full ? g.code + ' ' : ''}
                {g.name}
              </td>
              {vals.map((v, i) => (
                <td
                  key={i}
                  className={v === best ? 'strongcell' : ''}
                  title={v == null ? '无匹配数据' : n ? mfmt(v, n) : cash(v)}
                >
                  {mfmt(v, n)}
                </td>
              ))}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
function Matrix() {
  const { go } = useDash(),
    [n, set] = useState(0)
  return (
    <Tile
      cls="analysisBlock models"
      title="同款对比"
      tools={<Seg labels={['GMV', '转化', 'ROI', '退款', '差评']} value={n} set={set} />}
      foot={n === 0 ? 'GMV · 元' : familyMetrics[n]}
      action={() => go('matrix', undefined, n)}
      more="完整矩阵"
    >
      <MatrixTable n={n} />
    </Tile>
  )
}
function Work() {
  const { r, go } = useDash(),
    pending = issuesFor(r)
  return (
    <Tile
      cls="taskPanel"
      title="优先跟进"
      tools={<Link onClick={() => go('queue', 'all', -1)}>全部记录</Link>}
      foot="指派 · 处理 · 复查"
      action={() => go('queue')}
      more={'未关闭 ' + r.summary.open + ' 项'}
    >
      <div className="phaseRibbon">
        {phases.slice(0, 3).map((l, i) => (
          <button key={l} onClick={() => go('queue', 'all', i)}>
            {l} <b>{r.issues.filter((x) => x.phase === i).length}</b>
          </button>
        ))}
      </div>
      <div className="compactrows">
        {pending.map((x) => (
          <button key={x.id} className="taskEntry" onClick={() => go('issue', x.id)}>
            <Logo name={shopOf(r, x.shop).p} />
            <span title={x.label}>{x.label}</span>
            <em>{x.owner || '待指派'}</em>
            <b className={'priority ' + ['red', 'orange', 'green'][x.phase]}>{phases[x.phase]}</b>
          </button>
        ))}
        {!pending.length && <div className="emptyMsg">没有未关闭事项</div>}
      </div>
    </Tile>
  )
}
export default function Dashboard() {
  const { r, go } = useDash()
  const shortcuts: [string, string, () => void][] = [
    ['流量漏斗', '成交归因', () => go('funnel')],
    ['增长机会', opportunities(r).length + ' 款', () => go('products', undefined, 1)],
    ['百人未成交', highTraffic(r).length + ' 款', () => go('products', undefined, 2)],
    ['核心商品', '贡献排行', () => go('products', undefined, 3)],
    ['持续恶化', streaks(r).length + ' 项', () => go('streak')],
    ['采集缺口', r.shops.filter((x) => x.state !== '完整').length + ' 家', () => go('health')],
  ]
  if (!r.summary.active)
    return (
      <div className="emptyMsg">
        没有可用数据。<Link onClick={() => go('health')}>查看采集缺口</Link>
      </div>
    )
  return (
    <>
      <Metrics />
      <div className="screenRow commandRow">
        <Diagnostic />
        <CompanyPnl />
        <ChatQcSummaryTile />
      </div>
      <div className="screenRow monitorRow">
        <Trends />
        <ShopQuadrant />
        <Stores />
      </div>
      <div className="screenRow responseRow">
        <Ads />
        <Returns />
        <Matrix />
        <Work />
      </div>
      <div className="bottomStrip">
        {shortcuts.map(([title, value, fn]) => (
          <button key={title} className="shortcut" onClick={fn}>
            <span>{title}</span>
            <b>{value}</b>
            <ArrowUpRight size={14} />
          </button>
        ))}
      </div>
    </>
  )
}
