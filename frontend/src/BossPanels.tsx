import { useState } from 'react'
import { Chart, Ring } from './Charts'
import { useDash, Tile, Logo, Seg, Change } from './ui'
import { cash, fmt, pct, ratio, total, platforms, items, short, key, highTraffic } from './model'
import type { Shop } from './model'

const compactCash = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 10000) return '¥' + (n / 10000).toFixed(1) + '万'
  return '¥' + fmt(n, 0)
}
const shortMoney = (n: number | null | undefined) => {
  if (n == null || !Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 10000) return (n / 10000).toFixed(1) + '万'
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + 'k'
  return fmt(n, 0)
}

export function CompanyPnl() {
  const { r, go } = useDash(),
    [tab, setTab] = useState(0)

  const sales = r.summary.sales ?? 0
  const net = r.summary.net ?? 0
  const ad = r.summary.ad ?? 0
  const paidRef = total(r.shops.map((s) => s.paidRefund)) ?? 0
  const cogs = total(r.shops.map((s) => s.cogs)) ?? 0
  const opsFee =
    total(
      r.shops.map((s) =>
        s.delivery != null || s.fees != null ? (s.delivery ?? 0) + (s.fees ?? 0) : null,
      ),
    ) ?? 0
  const profit = total(r.shops.map((s) => s.profit))
  const hasProfit = profit != null
  const profitMargin = ratio(profit, r.summary.sales)
  const netRate = ratio(r.summary.net, r.summary.sales)
  const adRate = ratio(r.summary.ad, r.summary.sales)

  const profitSlices = [
    { name: '预估利润', value: Math.max(0, profit ?? 0), raw: profit ?? 0, color: '#078a6a' },
    { name: '货品成本', value: cogs, raw: cogs, color: '#4c7ea8' },
    { name: '推广消耗', value: ad, raw: ad, color: '#d68438' },
    { name: '匹配退款', value: paidRef, raw: paidRef, color: '#cf5a45' },
    { name: '履约平台', value: opsFee, raw: opsFee, color: '#8a72a6' },
  ].filter((x) => x.value > 0)

  const fallbackRef = paidRef || (r.summary.refund ?? 0)
  const realKeep = Math.max(0, (net || Math.max(0, sales - fallbackRef)) - ad)
  const fallbackSlices = [
    { name: '净额扣推广', value: realKeep, raw: realKeep, color: '#078a6a' },
    { name: '推广消耗', value: ad, raw: ad, color: '#d68438' },
    { name: '匹配退款', value: fallbackRef, raw: fallbackRef, color: '#cf5a45' },
  ].filter((x) => x.value > 0)

  const slices = hasProfit ? profitSlices : fallbackSlices
  const sliceTotal = slices.reduce((a, b) => a + b.value, 0) || 1

  const marginShops = r.shops
    .filter((s) => s.sales != null && s.sales >= 500 && s.profit != null)
    .map((s) => ({ s, margin: s.profit! / s.sales!, adPct: ratio(s.ad, s.sales) }))
    .sort((a, b) => a.margin - b.margin)
  const lowMarginCount = marginShops.filter((x) => x.margin < 0.12).length

  const platPnl = platforms
    .map((name) => {
      const list = r.shops.filter((s) => s.p === name && s.sales != null)
      const sSum = total(list.map((s) => s.sales))
      const pSum = total(list.map((s) => s.profit))
      const aSum = total(list.map((s) => s.ad))
      return {
        name,
        count: list.length,
        sales: sSum ?? 0,
        profit: pSum,
        margin: ratio(pSum, sSum),
        adPct: ratio(aSum, sSum),
      }
    })
    .filter((x) => x.count > 0)
    .sort((a, b) => b.sales - a.sales)

  return (
    <Tile
      cls="pnlPanel"
      title="公司经营损益"
      tools={<Seg labels={['损益', '低利预警', '平台']} value={tab} set={setTab} />}
      foot={
        hasProfit
          ? '估利 ' + compactCash(profit) + ' · 费比 ' + pct(adRate) + ' · 退率 ' + pct(r.summary.refundRate)
          : '净额 ' + compactCash(r.summary.net) + ' · 费比 ' + pct(adRate) + ' · 退率 ' + pct(r.summary.refundRate)
      }
      action={() => go('profit')}
      more="利润明细"
    >
      {tab === 0 ? (
        <div className="ringblock pnlRing">
          <Ring
            values={slices}
            center={hasProfit ? pct(profitMargin) : pct(netRate ?? ratio(realKeep, sales))}
            caption={hasProfit ? '预估净利率' : '净额留存率'}
            pick={() => go('profit')}
          />
          <div className="rlegend">
            {slices.map((x) => (
              <button key={x.name} onClick={() => go('profit')} title={x.name + ' ' + cash(x.raw)}>
                <i style={{ background: x.color }} />
                <span>{x.name}</span>
                <b>{compactCash(x.raw)}</b>
                <span>{pct(sales > 0 ? x.raw / sales : x.value / sliceTotal)}</span>
              </button>
            ))}
          </div>
        </div>
      ) : tab === 1 ? (
        <>
          <div className="bossBar">
            <span>
              低利店(&lt;12%) <b className={lowMarginCount ? 'badInk' : ''}>{lowMarginCount} 家</b>
            </span>
            <span className="spacer" />
            <small>成交 / 预估利 / 利润率</small>
          </div>
          <div className="bossRows">
            {marginShops.slice(0, 4).map(({ s, margin }) => (
              <button
                key={s.idx}
                className="bossRow lowRow"
                onClick={() => go('store', s.idx)}
                title={s.name + ' · 成交 ' + cash(s.sales) + ' · 估利 ' + cash(s.profit)}
              >
                <Logo name={s.p} />
                <span className="bName">{s.name}</span>
                <b>{compactCash(s.sales)}</b>
                <em>{compactCash(s.profit)}</em>
                <span className={'mPill ' + (margin < 0.1 ? 'bad' : 'warn')}>{pct(margin)}</span>
              </button>
            ))}
            {!marginShops.length && <div className="emptyMsg">待配置 SKU 成本后自动计算低利预警</div>}
          </div>
        </>
      ) : (
        <>
          <div className="bossBar">
            <span>{platPnl.length} 大平台损益</span>
            <span className="spacer" />
            <small>成交 / 估利 / 利润率 / 费比</small>
          </div>
          <div className="bossRows">
            {platPnl.map((p) => (
              <button key={p.name} className="bossRow platPnlRow" onClick={() => go('profit')}>
                <Logo name={p.name} />
                <span className="bName">{p.name}</span>
                <b>{compactCash(p.sales)}</b>
                <em>{compactCash(p.profit)}</em>
                <span className="goodInk">{pct(p.margin)}</span>
                <small>{pct(p.adPct)}</small>
              </button>
            ))}
          </div>
        </>
      )}
    </Tile>
  )
}

export { ChatQcSummaryTile } from './ChatTrendTile'

export function InventoryRisk() {
  const { r, go } = useDash(),
    sim = r.mode === 'demo',
    [rawTab, setTab] = useState(0)
  const tab = sim ? rawTab : Math.min(rawTab, 1)

  if (!sim) {
    const zeroList = highTraffic(r)
    const topSales = items(r)
      .filter((g) => g.value > 0)
      .sort((a, b) => b.value - a.value)
    const chartList = zeroList.slice(0, 4)
    return (
      <Tile
        cls="stockPanel"
        title="商品动销与流量风险"
        tools={<Seg labels={['高流未成', '核心动销']} value={tab} set={setTab} />}
        foot={
          tab === 0
            ? '实采缺库存字段 · 百人未成交 ' + zeroList.length + ' 款'
            : '实采头部动销单品 · 按昨日成交排序'
        }
        action={() => go('products', undefined, tab === 0 ? 2 : 3)}
        more="商品明细"
      >
        {tab === 0 ? (
          chartList.length ? (
            <div className="stockOverview">
              <Chart
                cls="stockChart"
                label="高流量未成交访客分布"
                pick={(i) => chartList[i] && go('item', key(chartList[i]))}
                option={{
                  tooltip: { trigger: 'axis', confine: true, renderMode: 'richText' },
                  grid: { left: 8, right: 8, top: 20, bottom: 20 },
                  xAxis: {
                    type: 'category',
                    data: chartList.map((x) => short(x).slice(0, 5)),
                    axisLine: { lineStyle: { color: '#d5e1e5' } },
                    axisTick: { show: false },
                    axisLabel: { fontSize: 10, color: '#4c626d', interval: 0 },
                  },
                  yAxis: { show: false },
                  series: [
                    {
                      name: '访客数',
                      type: 'bar',
                      barMaxWidth: 26,
                      label: {
                        show: true,
                        position: 'top',
                        fontSize: 10,
                        fontWeight: 600,
                        color: '#b83d25',
                      },
                      data: chartList.map((x) => ({
                        value: x.uv,
                        itemStyle: { color: '#d66852', borderRadius: [3, 3, 0, 0] },
                      })),
                    },
                  ],
                }}
              />
              <div className="stockAlertList">
                {zeroList.slice(0, 2).map((g) => (
                  <button key={key(g)} className="stockRow" onClick={() => go('item', key(g))}>
                    <Logo name={g.s.p} />
                    <div className="sInfo">
                      <b title={g.title}>{short(g)}</b>
                      <small>{g.s.name}</small>
                    </div>
                    <em>{fmt(g.uv, 0)} 访</em>
                    <span className="mPill bad">0 成交</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="emptyMsg">暂无百人未成交商品</div>
          )
        ) : (
          <div className="bossRows">
            {topSales.slice(0, 4).map((g) => (
              <button key={key(g)} className="bossRow stockDetailRow" onClick={() => go('item', key(g))}>
                <Logo name={g.s.p} />
                <span className="bName" title={g.title}>{short(g)}</span>
                <b>{compactCash(g.value)}</b>
                <em>{g.qty}{g.unit}</em>
                <small>{fmt(g.uv, 0)}访</small>
              </button>
            ))}
          </div>
        )}
      </Tile>
    )
  }

  const allStock = items(r).filter((g) => g.stock != null)
  const urgent = allStock
    .filter((g) => g.qty > 0 && g.stock! <= g.qty * 3)
    .sort((a, b) => b.value - a.value)
  const warn = allStock.filter((g) => g.qty > 0 && g.stock! > g.qty * 3 && g.stock! <= g.qty * 7)
  const healthy = allStock.filter((g) => g.qty > 0 && g.stock! > g.qty * 7)
  const stagnant = allStock
    .filter((g) => g.qty === 0 && g.stock! > 0)
    .sort((a, b) => (b.stock ?? 0) - (a.stock ?? 0))

  const urgentSales = total(urgent.map((g) => g.value))
  const stagnantUnits = total(stagnant.map((g) => g.stock))
  const buckets = [
    { name: '≤3天急缺', count: urgent.length, color: '#cf4e38', toTab: 1 },
    { name: '4-7天预警', count: warn.length, color: '#d68438', toTab: 1 },
    { name: '>7天充足', count: healthy.length, color: '#078a6a', toTab: 0 },
    { name: '零动销', count: stagnant.length, color: '#7c93a3', toTab: 2 },
  ]

  return (
    <Tile
      cls="stockPanel"
      title="全公司库存与断货预警"
      tools={<Seg labels={['总览', '急缺爆品', '滞销积压']} value={tab} set={setTab} />}
      foot={
        tab === 2
          ? '有库存零动销 ' + stagnant.length + ' 款 · 积压 ' + fmt(stagnantUnits, 0) + ' 件'
          : '急缺 ' + urgent.length + ' 款 · 涉及日销 ' + compactCash(urgentSales)
      }
      action={() => go('products', undefined, 3)}
      more="商品明细"
    >
      {tab === 0 ? (
        allStock.length ? (
          <div className="stockOverview">
            <Chart
              cls="stockChart"
              label="全公司商品库存天数分布"
              pick={(i) => buckets[i] && setTab(buckets[i].toTab)}
              option={{
                tooltip: {
                  trigger: 'axis',
                  axisPointer: { type: 'shadow' },
                  confine: true,
                  renderMode: 'richText',
                  backgroundColor: '#17323c',
                  textStyle: { color: '#fff', fontSize: 12 },
                  formatter: (arr: { name: string; value: number }[]) => {
                    const p = arr[0]
                    return p ? p.name + '：' + p.value + ' 款（占 ' + pct(p.value / allStock.length) + '）' : ''
                  },
                },
                grid: { left: 8, right: 8, top: 20, bottom: 20 },
                xAxis: {
                  type: 'category',
                  data: buckets.map((b) => b.name),
                  axisLine: { lineStyle: { color: '#d5e1e5' } },
                  axisTick: { show: false },
                  axisLabel: { fontSize: 10, color: '#465d68', interval: 0 },
                },
                yAxis: { show: false },
                series: [
                  {
                    type: 'bar',
                    barMaxWidth: 28,
                    label: {
                      show: true,
                      position: 'top',
                      distance: 4,
                      fontSize: 11,
                      fontWeight: 600,
                      color: '#223e49',
                    },
                    data: buckets.map((b) => ({
                      value: b.count,
                      itemStyle: { color: b.color, borderRadius: [3, 3, 0, 0] },
                    })),
                  },
                ],
              }}
            />
            <div className="stockAlertList">
              {urgent.slice(0, 2).map((g) => {
                const days = g.stock! / g.qty
                return (
                  <button
                    key={key(g)}
                    className="stockRow"
                    onClick={() => go('item', key(g))}
                    title={g.title + ' · 库存 ' + g.stock + ' 件 / 日销 ' + g.qty + ' 件'}
                  >
                    <Logo name={g.s.p} />
                    <div className="sInfo">
                      <b>{short(g)}</b>
                      <small>{g.s.name} · 余{g.stock}件/日销{g.qty}</small>
                    </div>
                    <strong>{compactCash(g.value)}</strong>
                    <span className={'mPill ' + (days <= 1.2 ? 'bad' : 'warn')}>
                      {days.toFixed(1)}天
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="emptyMsg">暂无库存监控数据</div>
        )
      ) : tab === 1 ? (
        <>
          <div className="bossBar">
            <span>
              急缺(≤3天) <b className="badInk">{urgent.length} 款</b>
            </span>
            <span className="spacer" />
            <small>日销额 / 余件 / 可售天数</small>
          </div>
          <div className="bossRows">
            {urgent.slice(0, 4).map((g) => {
              const days = g.stock! / g.qty
              return (
                <button
                  key={key(g)}
                  className="bossRow stockUrgRow"
                  onClick={() => go('item', key(g))}
                  title={g.title + '（' + g.s.name + '）'}
                >
                  <Logo name={g.s.p} />
                  <span className="bName">{short(g)}</span>
                  <b>{compactCash(g.value)}</b>
                  <em>{g.stock}件</em>
                  <span className={'mPill ' + (days <= 1.2 ? 'bad' : 'warn')}>
                    {days.toFixed(1)}天
                  </span>
                </button>
              )
            })}
            {!urgent.length && <div className="emptyMsg">暂无 3 天内断货风险商品</div>}
          </div>
        </>
      ) : (
        <>
          <div className="bossBar">
            <span>
              零动销积压 <b>{stagnant.length} 款</b>
            </span>
            <span className="spacer" />
            <small>昨日访客 / 积压件数</small>
          </div>
          <div className="bossRows">
            {stagnant.slice(0, 4).map((g) => (
              <button
                key={key(g)}
                className="bossRow stockStagRow"
                onClick={() => go('item', key(g))}
                title={g.title + '（' + g.s.name + '）'}
              >
                <Logo name={g.s.p} />
                <span className="bName">{short(g)}</span>
                <em>{fmt(g.uv, 0)} 访</em>
                <span className="mPill warn">{fmt(g.stock, 0)} 件</span>
              </button>
            ))}
            {!stagnant.length && <div className="emptyMsg">暂无有库存零动销商品</div>}
          </div>
        </>
      )}
    </Tile>
  )
}

const quadMeta = [
  { id: 0, name: '主力高产', color: '#078a6a', cls: 'qGood' },
  { id: 1, name: '高产预警', color: '#cf4e38', cls: 'qWarn' },
  { id: 2, name: '潜力放量', color: '#3b7fc4', cls: 'qGrow' },
  { id: 3, name: '尾部观察', color: '#b58336', cls: 'qTail' },
]

export function ShopQuadrant() {
  const { r, go } = useDash(),
    [tab, setTab] = useState(0),
    [focusQ, setFocusQ] = useState(1)

  const hasProfit = r.shops.some((s) => s.sales != null && s.sales > 0 && s.profit != null)
  const shopRoi = (s: Shop) => {
    if (s.results?.roi != null && Number.isFinite(Number(s.results.roi))) return Number(s.results.roi)
    if (s.ad != null && s.ad > 0 && s.sales != null) return s.sales / s.ad
    return null
  }
  const shopMarginPct = (s: Shop) => {
    if (s.sales == null || s.sales <= 0) return null
    if (s.profit != null) return (s.profit / s.sales) * 100
    // Before SKU cost is configured, fall back to net retention after refund & ad spend so scatter works identically
    const baseNet = s.netPay != null ? s.netPay : s.sales - (s.refund ?? 0)
    const kept = baseNet - (s.ad ?? 0)
    return (kept / s.sales) * 100
  }

  type Point = { s: Shop; x: number; y: number; q: number }
  const rawPoints = r.shops
    .filter((s) => {
      if (s.sales == null || s.sales <= 0) return false
      if (tab === 0) return shopMarginPct(s) != null
      if (tab === 1) return shopRoi(s) != null
      return s.change != null
    })
    .map((s) => ({
      s,
      x: s.sales!,
      y:
        tab === 0
          ? Number(shopMarginPct(s)!.toFixed(1))
          : tab === 1
            ? Number(shopRoi(s)!.toFixed(2))
            : Number(s.change!.toFixed(1)),
    }))

  const avgX = rawPoints.length
    ? rawPoints.reduce((a, b) => a + b.x, 0) / rawPoints.length
    : 0
  const benchY =
    tab === 0
      ? rawPoints.length
        ? rawPoints.reduce((a, b) => a + b.y, 0) / rawPoints.length
        : 18
      : tab === 1
        ? Number(r.summary.roi ?? 2.5)
        : 0

  const points: Point[] = rawPoints.map((p) => ({
    ...p,
    q: p.x >= avgX ? (p.y >= benchY ? 0 : 1) : p.y >= benchY ? 2 : 3,
  }))

  const byQuad = [0, 1, 2, 3].map((q) =>
    points
      .filter((p) => p.q === q)
      .sort((a, b) => (q === 1 ? a.y - b.y || b.x - a.x : b.x - a.x)),
  )
  const activeQ = byQuad[focusQ].length ? focusQ : byQuad.findIndex((a) => a.length > 0)
  const shownList = activeQ >= 0 ? byQuad[activeQ].slice(0, 3) : []
  const yName = tab === 0 ? (hasProfit ? '利润率' : '净额留存率') : tab === 1 ? 'ROI' : '较前日'
  const fmtY = (v: number) => (tab === 1 ? v.toFixed(2) : (tab === 2 && v > 0 ? '+' : '') + v.toFixed(1) + '%')

  return (
    <Tile
      cls="quadPanel"
      title={
        <>
          全公司店铺健康象限 <span className="quadSub">{points.length} 家可比</span>
        </>
      }
      tools={<Seg labels={['利润率', 'ROI', '涨跌幅']} value={tab} set={setTab} />}
      foot={
        '基准线：均销 ' +
        shortMoney(avgX) +
        ' · ' +
        yName +
        ' ' +
        fmtY(benchY) +
        ' · 点击圆点直达店铺'
      }
      action={() => go('stores')}
      more="全部店铺"
    >
      {points.length ? (
        <div className="quadBody">
          <Chart
            cls="quadPlot"
            label="全公司店铺四象限分布"
            pick={(i) => points[i] && go('store', points[i].s.idx)}
            option={{
              tooltip: {
                trigger: 'item',
                confine: true,
                renderMode: 'richText',
                backgroundColor: '#17323c',
                textStyle: { color: '#fff', fontSize: 12 },
                formatter: (p: { dataIndex: number }) => {
                  const pt = points[p.dataIndex]
                  if (!pt) return ''
                  const s = pt.s
                  return (
                    s.name +
                    '（' +
                    s.p +
                    ' · ' +
                    s.team +
                    '）\nGMV ' +
                    cash(s.sales) +
                    ' · ' +
                    yName +
                    ' ' +
                    fmtY(pt.y) +
                    '\n估利 ' +
                    cash(s.profit) +
                    ' · ROI ' +
                    fmt(Number(s.results?.roi))
                  )
                },
              },
              grid: { left: 38, right: 20, top: 14, bottom: 22 },
              xAxis: {
                type: 'value',
                splitNumber: 3,
                axisLine: { lineStyle: { color: '#d5e1e5' } },
                axisLabel: {
                  fontSize: 10,
                  color: '#5b6f7b',
                  formatter: (n: number) => (n >= 10000 ? n / 10000 + '万' : n >= 1000 ? n / 1000 + 'k' : String(n)),
                },
                splitLine: { lineStyle: { type: 'dashed', color: '#e6eff2' } },
              },
              yAxis: {
                type: 'value',
                scale: true,
                splitNumber: 3,
                axisLabel: {
                  fontSize: 10,
                  color: '#5b6f7b',
                  formatter: (n: number) => (tab === 1 ? n + 'x' : n + '%'),
                },
                splitLine: { lineStyle: { type: 'dashed', color: '#e6eff2' } },
              },
              series: [
                {
                  type: 'scatter',
                  symbolSize: (val: number[], params: { dataIndex: number }) => {
                    const pt = points[params.dataIndex]
                    const base = Math.max(7, Math.min(15, 6 + Math.sqrt((val[0] || 0) / 180)))
                    return pt && pt.q === activeQ ? base + 2 : base
                  },
                  data: points.map((pt) => ({
                    value: [pt.x, pt.y],
                    itemStyle: {
                      color: quadMeta[pt.q].color,
                      opacity: pt.q === activeQ ? 0.92 : 0.42,
                      borderColor: '#fff',
                      borderWidth: pt.q === activeQ ? 1.2 : 0.5,
                    },
                  })),
                  markLine: {
                    silent: true,
                    symbol: 'none',
                    lineStyle: { type: 'dashed', color: '#9eb1bc', width: 1 },
                    label: { show: false },
                    data: [{ xAxis: avgX }, { yAxis: benchY }],
                  },
                },
              ],
            }}
          />
          <div className="quadSide">
            <div className="quadGrid">
              {quadMeta.map((qm) => (
                <button
                  key={qm.id}
                  className={'quadChip ' + qm.cls + (activeQ === qm.id ? ' on' : '')}
                  onClick={() => setFocusQ(qm.id)}
                >
                  <span>
                    <i style={{ background: qm.color }} />
                    {qm.name}
                  </span>
                  <b>{byQuad[qm.id].length}</b>
                </button>
              ))}
            </div>
            <div className="quadList">
              {shownList.map(({ s, y }) => (
                <button key={s.idx} className="quadItem" onClick={() => go('store', s.idx)}>
                  <Logo name={s.p} />
                  <div className="qInfo">
                    <b title={s.name}>{s.name}</b>
                    <small>{s.team} · {compactCash(s.sales)}</small>
                  </div>
                  <strong className={activeQ === 1 ? 'badInk' : activeQ === 0 ? 'goodInk' : ''}>
                    {tab === 2 ? <Change value={y} /> : fmtY(y)}
                  </strong>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="emptyMsg">暂无足够店铺数据生成四象限</div>
      )}
    </Tile>
  )
}
