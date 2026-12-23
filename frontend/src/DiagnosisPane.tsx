import { useContext } from 'react'
import { Button, Empty, Segmented } from 'antd'
import {
  ArrowUpRight,
  ChevronRight,
  ClipboardList,
  Lightbulb,
  TrendingDown,
  ShoppingBag,
  MessageSquareWarning,
  ChartNoAxesCombined,
  Megaphone,
  Database,
  Package,
  RotateCcw,
  Star,
} from 'lucide-react'
import { PageContext } from './routes'
import { useDash, Name, Change } from './ui'
import { Chart, Trend } from './Charts'
import { Reviews, Scores, Products, changed } from './Highlights'
import {
  bigDrop,
  cash,
  delta,
  diagnoses,
  fmt,
  items,
  key,
  ratio,
  pct,
  short,
  total,
  ads,
  phases,
  signals,
  type Diagnosis,
  type Report,
  type View,
} from './model'

const labels: Record<string, [string, typeof Package]> = {
  持续: ['持续下滑', TrendingDown],
  转化: ['流量转化', ShoppingBag],
  差评: ['差评集中', MessageSquareWarning],
  归因: ['成交归因', ChartNoAxesCombined],
  投放: ['无效推广', Megaphone],
  商品: ['商品下滑', Package],
  评分: ['评分异动', Star],
  机会: ['增长机会', Lightbulb],
  缺数: ['数据缺口', Database],
  退款: ['退款集中', RotateCcw],
  品质: ['商品品质', MessageSquareWarning],
  待核: ['基数待核', ChartNoAxesCombined],
}
type Pair = [string, string | number]
type Evidence = {
  title: string
  label: string
  stats: Pair[]
  series?: number[]
  rows?: [string, string, string, View?][]
  caption: string
  action: string
}
function explain(d: Diagnosis, r: Report): Evidence {
  const { type, key: id } = d.view
  const g = items(r).find((i) => key(i) === id),
    s = g?.s ?? (type === 'store' ? r.shops.find((s) => s.idx === id) : undefined)
  if (d.name === '持续' && (g || s)) {
    const days = g?.streak ?? s!.streak,
      values = (g?.hist ?? s?.series?.成交 ?? []).slice(-days - 1)
    return {
      title: d.short,
      label: g ? '查看商品' : '查看店铺',
      stats: [
        ['下滑前成交', cash(values[0])],
        ['昨日成交', cash(values.at(-1))],
        ['累计减少', cash(values[0] - values.at(-1)!)],
        ['累计跌幅', pct(ratio(values[0] - values.at(-1)!, values[0]))],
      ],
      series: values,
      caption: '连续下滑期间的成交金额 · 元',
      action: '对照下滑起点前后的访客、转化和推广变化，再核对可售库存。',
    }
  }
  if (g) {
    const compare: [string, string, string][] = [
      ['访客数', fmt(g.uvBefore, 0), fmt(g.uv, 0)],
      ['买家数', fmt(g.buyerBefore, 0), fmt(g.buyers, 0)],
      ['推广消耗', cash(g.beforeSpend), cash(g.spend)],
      ['成交金额', cash(g.prior), cash(g.value)],
    ]
    return {
      title: d.short,
      label: '查看单品',
      stats: [
        [g.kind, fmt(g.uv, 0)],
        ['成交金额', cash(g.value)],
        ['转化率', pct(ratio(g.cr, 100))],
        ['可售库存', fmt(g.stock, 0)],
      ],
      caption: g.days && d.name !== '转化' ? '近 7 日成交金额 · 元' : '经营指标　 /　 前日 → 昨日',
      series: d.name !== '转化' ? g.days : undefined,
      rows: compare,
      action:
        d.name === '机会' ? signals(g).hits.join('、') + '。' + d.detail : d.detail.split(' · ').at(-1)!,
    }
  }
  if (type === 'reviews') {
    const a = r.reviews.filter((x) => x.reason === id)
    return {
      title: d.short,
      label: '查看原文',
      stats: [
        ['相关差评', a.length + ' 条'],
        ['涉及店铺', new Set(a.map((x) => x.shop)).size + ' 家'],
        ['涉及商品', new Set(a.map((x) => x.shop + '~' + x.id)).size + ' 款'],
        ['待跟进', a.filter((x) => x.pending).length + ' 条'],
      ],
      caption: '相关评价原文',
      rows: a.map((x) => [
        x.title,
        x.text || '未填写文字',
        x.at.slice(11, 16),
        { type: 'review', key: r.reviews.indexOf(x) },
      ]),
      action: d.detail,
    }
  }
  if (type === 'funnel')
    return {
      title: d.short,
      label: '查看漏斗',
      caption: 'GMV 变化分解 · 元',
      stats: r.effects.map((e) => [e.key + '影响', cash(e.impact)]),
      rows: r.effects.map((e) => [
        e.key,
        e.key === '转化率'
          ? pct(e.previous) + ' → ' + pct(e.current)
          : fmt(e.previous, e.key === '访客数' ? 0 : 2) +
            ' → ' +
            fmt(e.current, e.key === '访客数' ? 0 : 2),
        fmt(e.change, 1) + '%',
      ]),
      action: '优先查看影响金额最大的环节，按店铺复核变化。金额分解只能说明贡献大小。',
    }
  if (type === 'scores') {
    const list = changed(r),
      down = list.filter((x) => x.delta! < 0),
      up = list.filter((x) => x.delta! > 0)
    const worst = down[0]
    return {
      title: d.short,
      label: '变动明细',
      stats: [
        ['评分下降', down.length + ' 家'],
        ['评分上升', up.length + ' 家'],
        ['异动合计', list.length + ' 家'],
        ['最大降幅', worst ? (worst.p === '抖音' ? String(worst.delta) : fmt(worst.delta, 2)) : '—'],
      ],
      caption: '评分下降店铺 · 按同平台降幅排序',
      rows: down.slice(0, 8).map((x) => [
        x.name,
        x.scoreItems
          ?.filter((y) => y.delta)
          .map((y) => y.key + (y.delta > 0 ? '↑' : '↓'))
          .join('　') || x.p,
        x.curve ? x.curve[5] + ' → ' + x.curve[6] : x.score,
        { type: 'scores', key: x.idx },
      ]),
      action: d.detail,
    }
  }
  if (type === 'ads') {
    const a = ads(r).filter((x) => x.net === 0)
    return {
      title: d.short,
      label: '查看推广',
      stats: [
        ['花费合计', cash(total(a.map((x) => x.cost)))],
        ['涉及店铺', new Set(a.map((x) => x.s.idx)).size + ' 家'],
        ['涉及商品', a.length + ' 款'],
      ],
      caption: '零净成交商品 · 按消耗排序',
      rows: a.map((x) => [
        short(x),
        x.s.name,
        cash(x.cost),
        { type: 'item', key: x.s.idx + '~' + x.id },
      ]),
      action: d.detail,
    }
  }
  if (s)
    return {
      title: d.short,
      label: '查看店铺',
      caption: '店铺数据',
      stats: [
        ['成交金额', cash(s.sales)],
        ['当日退款', cash(s.refund)],
        ['店铺评分', s.score],
      ],
      rows: Object.entries(s.extra).map(([k, x]) => [k, '', x]),
      action: d.detail,
    }
  const gaps = r.shops.filter((s) => s.state !== '完整')
  return {
    title: d.short,
    label: '查看采集',
    caption: '待补采店铺',
    stats: [
      ['应采店铺', r.shops.length + ' 家'],
      ['完整', r.shops.length - gaps.length + ' 家'],
      ['待补采', gaps.length + ' 家'],
    ],
    rows: gaps.map((s) => [s.name, s.team, s.state, { type: 'store', key: s.idx }]),
    action: d.detail,
  }
}
export default function DiagnosisPane() {
  const { r, show, go } = useDash(),
    { params, change } = useContext(PageContext)!
  const mode = params.get('tab') === '1' ? 1 : 0
  const list = diagnoses(r),
    selected = list.find((x) => x.name === params.get('focus')) || list[0]
  const drops = bigDrop(r),
    scoreChanges = changed(r)
  const switcher = (
    <div className="diagSwitch">
      <Segmented
        value={mode}
        options={[
          { label: '诊断清单 (' + list.length + ')', value: 0 },
          { label: '差评 · 评分 · 商品异常', value: 1 },
        ]}
        onChange={(v) => change({ tab: String(v) }, true)}
      />
      <div className="diagMeta">
        <span>确认差评 <b>{fmt(r.summary.bad, 0)}</b> 条</span>
        <span>评分异动 <b>{scoreChanges.length}</b> 家</span>
        <span>商品下滑 <b>{drops.length}</b> 款</span>
      </div>
    </div>
  )
  if (mode === 1) {
    return (
      <div className="diagWrap">
        {switcher}
        <div className="diagBoards">
          <Reviews />
          <Scores />
          <Products />
        </div>
      </div>
    )
  }
  if (!selected) return <Empty description="当前范围没有可展示的诊断" />
  const detail = explain(selected, r),
    g = items(r).find((x) => key(x) === selected.view.key),
    s =
      g?.s ??
      (selected.view.type === 'store' ? r.shops.find((x) => x.idx === selected.view.key) : undefined)
  const related = g ? r.issues.find((x) => x.shop === g.s.idx && x.action === 'sku:' + g.id) : undefined
  const end = detail.series?.at(-1)
  return (
    <div className="diagWrap">
      {switcher}
      <div className="desk">
        <div className="digest">
          <div className="digestHead">
            <b>
              诊断清单 <span>{list.length}</span>
            </b>
            <small>按优先级排序</small>
          </div>
          <div className="digestList">
            {list.map((x, i) => {
              const [label, Icon] = labels[x.name] || [x.name, Package]
              return (
                <button
                  key={x.name}
                  className={x === selected ? 'chosen' : ''}
                  aria-pressed={x === selected}
                  onClick={() => change({ focus: x.name }, true)}
                >
                  <span className={'kind ' + (i < 2 ? 'urgent' : x.name === '机会' ? 'growth' : '')}>
                    <Icon size={16} />
                    {label}
                  </span>
                  <strong>{x.short}</strong>
                  <ChevronRight size={16} />
                </button>
              )
            })}
          </div>
        </div>
        <div className="evidence" key={selected.name}>
          <div className="caseHeading">
            <div>
              <small>
                {s ? <Name s={s} /> : labels[selected.name]?.[0] || selected.name}　·　{r.day}
              </small>
              <h2>{detail.title}</h2>
            </div>
            <Button type="primary" onClick={() => show(selected.view)}>
              {detail.label}
              <ArrowUpRight size={16} />
            </Button>
          </div>
          <div className="caseNumbers">
            {detail.stats.map(([label, value]) => (
              <div key={label}>
                <span>{label}</span>
                <b>{value}</b>
              </div>
            ))}
          </div>
          <div className="evidenceTitle">
            <b>{detail.caption}</b>
            {detail.series && (
              <span>
                较前日 <Change value={delta(end, detail.series.at(-2))} />
              </span>
            )}
          </div>
          {detail.series ? (
            <Trend
              day={r.day}
              cls="evidencePlot"
              series={[{ name: '成交金额', data: detail.series, color: '#2479aa' }]}
            />
          ) : selected.view.type === 'funnel' ? (
            <Chart
              label="金额影响"
              cls="evidencePlot"
              option={{
                tooltip: { trigger: 'axis', renderMode: 'richText' },
                grid: { top: 12, bottom: 26, left: 60, right: 64 },
                xAxis: { type: 'value' },
                yAxis: { type: 'category', inverse: true, data: r.effects.map((x) => x.key) },
                series: [
                  {
                    type: 'bar',
                    barMaxWidth: 30,
                    data: r.effects.map((e) => ({
                      value: e.impact,
                      itemStyle: { color: e.impact < 0 ? '#d76a4e' : '#138b80' },
                    })),
                  },
                ],
              }}
            />
          ) : (
            <div className="evidenceRows">
              {detail.rows?.map(([name, a, b, v], i) => (
                <button key={i} disabled={!v} onClick={() => v && show(v)}>
                  <b>{name}</b>
                  <span>{a}</span>
                  <strong>{b}</strong>
                  {v && <ChevronRight size={14} />}
                </button>
              ))}
            </div>
          )}
          <div className="nextStep">
            <div>
              <b>
                <ClipboardList size={17} />
                建议核查
              </b>
              <p>{detail.action}</p>
            </div>
            {related && (
              <Button onClick={() => go('issue', related.id)}>{phases[related.phase]} · 处理记录</Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
