export type Amount = number | null | undefined
export interface Product {
  id: string
  title: string
  value: number
  qty: number
  unit: string
  kind: string
  uv: number
  prior?: number
  days?: number[]
  change?: number
  rule: string
  streak: number
  hist?: number[]
  code?: string
  familyName?: string
  age?: number
  spend: Amount
  adNet: Amount
  buyers?: number
  visitors?: number
  refund?: number
  paidRefund?: number
  prevRate?: number
  cr?: number
  stock?: number
  cart?: number
  collect?: number[] | number
  carts?: number[]
  organic?: number[]
  negative: number
  rated: number
  uvBefore?: number
  buyerBefore?: number
  beforeSpend?: number
}
export interface Ad {
  id: string
  title: string
  cost: Amount
  net: Amount
  gross: Amount
  click: number
  purchases?: number
}
export interface Shop {
  idx: number
  id: string
  name: string
  p: string
  team: string
  sales: Amount
  ad: Amount
  refund: Amount
  state: string
  orders: Amount
  visitors: Amount
  buyers: Amount
  live: Amount
  reviews: Amount
  score: string
  prod: Product[]
  streak: number
  rank?: { n?: number; peers: number; score: number; parts: number[] }
  series?: Record<string, number[]>
  curve?: number[]
  delta?: number
  scoreItems?: { key: string; series: number[]; delta: number }[]
  people?: Record<string, string>[]
  channels?: Record<string, string>[]
  quality: string
  why?: string
  extra: Record<string, string>
  change?: number
  before?: number
  visitBefore?: number
  buyerBefore?: number
  intent?: number
  intentBefore?: number
  expose?: number
  exposeBefore?: number
  adRevenue: Amount
  adDetail?: Ad[]
  results?: { roi?: number | string }
  roiPrior?: number
  budget?: number
  paidRefund: Amount
  refRate: Amount
  refunds?: number[]
  baseMoney: Amount
  orderRefund: Amount
  netPay: Amount
  profit: Amount
  cogs: Amount
  delivery: Amount
  fees: Amount
  shopRate: Amount
  postTime?: string
  url?: string
  conv?: { reach: string; conv: string; unit: string }
}
export type Item = Product & { s: Shop }
export type AdRow = Ad & { s: Shop }
export interface Review {
  index?: number
  at: string
  level: number | null
  text: string | null
  shop: number
  title: string
  desc: string
  id: string
  ref?: string
  reason?: string
  pending?: boolean
}
export interface Issue {
  id: string
  version: number
  shop: number
  label: string
  type: string
  why: string
  phase: number
  action: string
  owner: string
  note: string
  verify: string
  log: Array<{
    at: string
    owner: string
    previous: number
    phase: number
    note: string
    verify: string
  }>
}
export interface Dataset {
  mode: 'demo' | 'real'
  day: string
  shops: number
}
export interface Effect {
  key: string
  impact: number
  previous: number
  current: number
  change: number
}
export interface Report {
  day: string
  mode: Dataset['mode']
  platforms: string[]
  teams: string[]
  shops: Shop[]
  reviews: Review[]
  issues: Issue[]
  history?: Record<string, number[]>
  effects: Effect[]
  people?: Record<string, string>[]
  channels?: Record<string, string>[]
  summary: {
    sales: Amount
    orders: Amount
    ad: Amount
    net: Amount
    paidCount: number
    adCount: number
    active: number
    roi: Amount
    refund: Amount
    refundRate: Amount
    bad: Amount
    reviewRate: Amount
    unknown: number
    affected: number
    open: number
  }
}
export interface View {
  type: string
  key?: string | number
  tab?: number
}
export type Go = (type: string, key?: string | number, tab?: number) => void
export type Command = { action: string; owner: string; note: string; verify: string }
export const phases = ['待认领', '处理中', '待复查', '已关闭']
export function fmt(n: Amount, d = 2) {
  return n == null || !Number.isFinite(n)
    ? '—'
    : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })
}
export const cash = (n: Amount) => (n == null ? '—' : '¥' + fmt(n))
export const pct = (n: Amount) => (n == null ? '—' : fmt(n * 100, 1) + '%')
export const ratio = (a: Amount, b: Amount) => (a == null || !b ? null : a / b)
export const total = (v: Amount[]) =>
  v.some((n) => n != null) ? v.reduce<number>((t, n) => t + Math.round((n ?? 0) * 100), 0) / 100 : null
export const delta = (v: Amount, last: Amount) => (v == null || !last ? null : 100 * (v / last - 1))
export const key = (i: Item) => i.s.idx + '~' + i.id
export const shopOf = (r: Report, i: number) => r.shops.find((s) => s.idx === i)!
export const items = (r: Report) => r.shops.flatMap((s) => s.prod.map((g) => ({ ...g, s })))
export const ads = (r: Report) =>
  r.shops
    .flatMap((s) => (s.adDetail || []).map((g) => ({ ...g, s })))
    .filter((g) => Number(g.cost) > 0)
    .sort((a, b) => Number(b.cost) - Number(a.cost))
export const bigDrop = (r: Report) =>
  items(r)
    .filter((g) => g.rule === '可比' && Number(g.change) < 0)
    .sort((a, b) => b.prior! - b.value - (a.prior! - a.value))
export const unchecked = (r: Report) =>
  items(r)
    .filter((g) => g.rule === '基数待核' && Number(g.change) < 0)
    .sort((a, b) => a.change! - b.change!)
export const highTraffic = (r: Report) =>
  items(r)
    .filter((g) => g.kind === '访客数' && g.uv >= 100 && !g.value)
    .sort((a, b) => b.uv - a.uv)
export const streaks = (r: Report) =>
  [
    ...r.shops.map((s) => ({
      name: s.name,
      days: s.streak,
      path: 'store',
      id: s.idx,
      values: s.series?.成交 || [],
      s,
    })),
    ...items(r)
      .filter((g) => g.rule === '可比')
      .map((i) => ({
        name: i.title,
        days: i.streak,
        path: 'item',
        id: key(i),
        values: i.hist || [],
        s: i.s,
      })),
  ]
    .filter((v) => v.days >= 3)
    .sort((a, b) => b.days - a.days)
export const roll = (s: Shop) => s.change ?? null
export const short = (g: { id: string; title: string }) => g.title.slice(0, 12)
export function signals(g: Item) {
  const rising = (a?: number[]) => a && a.length >= 3 && a[2] > a[1] && a[1] > a[0]
  const hits: string[] = []
  if (
    g.kind === '访客数' &&
    g.uvBefore &&
    g.uv >= g.uvBefore * 1.1 &&
    g.spend != null &&
    g.spend <= g.value * 0.15
  )
    hits.push('流量增且低投入')
  if (g.cr != null && g.s.shopRate != null && g.cr / 100 >= g.s.shopRate * 1.15)
    hits.push('转化高于店均')
  if (rising(g.carts) || rising(Array.isArray(g.collect) ? g.collect : undefined))
    hits.push('加购或收藏连增')
  if (rising(g.organic)) hits.push('自然成交连增')
  if (
    g.spend &&
    Number(g.adNet) / g.spend >= 2 &&
    g.spend < g.value * 0.25 &&
    Number(g.stock) > g.qty * 2
  )
    hits.push('有放量空间')
  const risk =
    g.paidRefund == null || !g.rated
      ? null
      : g.paidRefund / g.value <= 0.12 && g.negative / g.rated <= 0.05
  return {
    hits,
    risk,
    ready: hits.length >= 2 && risk === true && g.kind === '访客数' && g.uv >= 30 && g.value >= 100,
  }
}
export const opportunities = (r: Report) =>
  items(r)
    .filter((g) => g.kind === '访客数' && g.value >= 100 && g.uv >= 30)
    .map((g) => ({ ...g, ...signals(g) }))
    .filter((g) => g.hits.length && g.risk !== false)
    .sort(
      (a, b) => Number(b.ready) - Number(a.ready) || b.hits.length - a.hits.length || b.value - a.value,
    )
export const platforms = ['天猫', '拼多多', '抖音', '京东', '淘宝']
export const familyMetrics = ['GMV', '转化率', '净 ROI', '退款率', '差评率']
export function metric(a: Item[], n: number) {
  if (!a.length) return null
  if (!n) return total(a.map((x) => x.value))
  const pairs = a
    .map(
      (x) =>
        [
          [x.buyers, x.visitors],
          [x.adNet, x.spend],
          [x.paidRefund, x.value],
          [x.negative, x.rated],
        ][n - 1],
    )
    .filter(([x, y]) => x != null && y != null)
  return ratio(total(pairs.map((p) => p[0])), total(pairs.map((p) => p[1])))
}
export const mfmt = (v: Amount, n: number) => (!n ? fmt(v, 0) : n === 2 ? fmt(v) : pct(v))
export function families(r: Report) {
  const grouped = new Map<string, Item[]>()
  for (const x of items(r)) if (x.code) grouped.set(x.code, [...(grouped.get(x.code) || []), x])
  return [...grouped]
    .map(([code, list]) => ({
      code,
      list,
      name: list[0].familyName!,
      sales: metric(list, 0)!,
      by: platforms.map((p) => list.filter((x) => x.s.p === p)),
    }))
    .filter((g) => g.by.filter((l) => l.length).length > 1)
    .sort((a, b) => b.sales - a.sales)
}
export function issuesFor(r: Report) {
  const ordered = r.issues.filter((x) => x.phase !== 3).sort((a, b) => b.phase - a.phase)
  const top: Issue[] = []
  for (const i of ordered) if (!top.some((t) => t.type === i.type)) top.push(i)
  return [...top, ...ordered.filter((i) => !top.includes(i))].slice(0, 3)
}
export const refundKeys = ['尺寸不符', '质量问题', '异味', '运输破损', '不再需要', '其他']
export function reasonList(r: Report) {
  return refundKeys
    .map((name, i) => ({ name, i, amount: total(r.shops.map((s) => s.refunds?.[i])) }))
    .filter((x) => x.amount != null)
    .sort((a, b) => b.amount! - a.amount!)
}
export type Diagnosis = { name: string; short: string; detail: string; score: number; view: View }
export function diagnoses(r: Report) {
  const out: Diagnosis[] = []
  const put = (
    name: string,
    short: string,
    detail: string,
    score: number,
    type: string,
    k?: string | number,
  ) => out.push({ name, short, detail, score, view: { type, key: k } })
  const st = streaks(r)[0],
    t = highTraffic(r)[0],
    g = bigDrop(r)[0],
    risk = unchecked(r)[0],
    promo = ads(r).filter((a) => a.net === 0)
  if (st)
    put(
      '持续',
      st.name + '连续 ' + st.days + ' 天成交下滑',
      '累计变化 ' +
        fmt(delta(st.values.at(-1), st.values.at(-1 - st.days)), 1) +
        '%，优先核对流量、推广与库存。',
      st.days >= 7 ? 119 : Math.min(91, 55 + st.days * 6),
      st.path,
      st.id,
    )
  if (t)
    put(
      '转化',
      short(t) + '有 ' + fmt(t.uv, 0) + ' 名访客，未成交',
      t.s.name + ' · 检查可售规格、运费、价格和下单路径。',
      t.uv >= 800 ? 115 : t.uv >= 500 ? 96 : 68,
      'item',
      key(t),
    )
  const bad = r.reviews.filter((x) => x.reason && Number(x.level) <= 2)
  const topic = [...new Set(bad.map((x) => x.reason!))]
    .map((k) => ({ k, a: bad.filter((x) => x.reason === k) }))
    .sort((a, b) => b.a.length - a.a.length)[0]
  if (topic)
    put(
      '差评',
      topic.k +
        '占差评 ' +
        pct(topic.a.length / bad.length) +
        '，涉及 ' +
        new Set(topic.a.map((x) => x.shop)).size +
        ' 家店',
      '优先核实商品规格与原文，勿由单条反馈直接判责。',
      Math.min(117, 82 + topic.a.length * 3),
      'reviews',
      topic.k,
    )
  if (r.effects.length) {
    const e = r.effects.slice().sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))[0]
    put(
      '归因',
      '成交变化 ' + cash(total(r.effects.map((x) => x.impact))) + '，' + e.key + '影响最大',
      '按流量、转化率、客单价依次计算贡献。',
      99,
      'funnel',
    )
  }
  if (g)
    put(
      '商品',
      short(g) + '减少 ' + cash(g.prior! - g.value),
      g.s.name + ' · 核对该商品前后两日差异。',
      Math.min(111, 65 + (g.prior! - g.value) / 120),
      'item',
      key(g),
    )
  const scoreDrops = r.shops
    .filter((s) => s.delta != null && s.delta < 0)
    .sort((a, b) => a.delta! / (a.p === '抖音' ? 100 : 5) - b.delta! / (b.p === '抖音' ? 100 : 5))
  if (scoreDrops.length) {
    const worst = scoreDrops[0]
    put(
      '评分',
      scoreDrops.length +
        ' 家店评分下降，' +
        worst.name +
        (worst.curve ? ' ' + worst.curve[5] + ' → ' + worst.curve[6] : ''),
      '核查商品体验、物流、客服及售后分项下滑原因。',
      Math.min(104, 76 + scoreDrops.length),
      'scores',
      worst.idx,
    )
  }
  if (risk)
    put(
      '待核',
      short(risk) + '有 ' + risk.uv + ' 名访客，仅成交 ' + risk.qty + risk.unit,
      '前日基数待核，暂不计入正式异常。',
      77,
      'item',
      key(risk),
    )
  if (promo.length)
    put(
      '投放',
      promo.length + ' 款零净成交，花费 ' + cash(total(promo.map((x) => x.cost))),
      '查看单品推广成本，核查退款和归因延迟。',
      Number(total(promo.map((x) => x.cost))) >= 100 ? 95 : 70,
      'ads',
      2,
    )
  const offer = opportunities(r)[0]
  if (offer)
    put(
      '机会',
      short(offer) + ' · ' + offer.hits[0],
      offer.ready ? '符合预览试投条件，可先小额验证。' : '仍需核对风险与质量。',
      offer.ready ? 78 : 60,
      'item',
      key(offer),
    )
  for (const s of r.shops)
    if (s.why && r.mode === 'real') {
      if (s.p === '天猫' && s.refund) {
        const top = s.prod
          .filter((p) => Number(p.refund) > 0)
          .sort((a, b) => b.refund! - a.refund!)
          .slice(0, 2)
        if (top.length)
          put(
            '退款',
            top.length +
              ' 款商品占天猫当日退款的 ' +
              pct(ratio(total(top.map((x) => x.refund)), s.refund)),
            s.why,
            74,
            'store',
            s.idx,
          )
      }
      if (s.p === '抖音') put('品质', s.why, s.quality, 74, 'store', s.idx)
    }
  if (r.shops.some((s) => s.state !== '完整'))
    put('缺数', '部分店铺数据不全', '核对登录和权限。', 65, 'health')
  return out.sort((a, b) => b.score - a.score)
}
export function hasMultiDaySeries(r: Report) {
  return r.mode === 'demo' || r.shops.some((s) => (s.series?.成交?.length || 0) >= 1 || s.sales != null)
}
export function trends(r: Report, n: number, size: number) {
  const keys = ['成交', '推广', '退款'],
    k = keys[n] || keys[0]
  const fallbackField = (s: Shop) => (k === '成交' ? s.sales : k === '推广' ? s.ad : s.refund)
  const getSeries = (s: Shop) => {
    const arr = s.series?.[k]
    if (arr && arr.length) return arr
    const v = fallbackField(s)
    return v != null ? [v] : []
  }
  const maxLen = r.shops.reduce((m, s) => Math.max(m, getSeries(s).length), 0)
  const win = Math.min(size, maxLen)
  const series = platforms
    .map((p) => {
      const set = r.shops.filter((s) => s.p === p && getSeries(s).length > 0)
      if (!set.length || !win) return { name: p, data: [] as number[] }
      return {
        name: p,
        data: Array.from({ length: win }, (_, i) => {
          const offsetFromEnd = win - 1 - i
          const vals = set
            .map((s) => {
              const arr = getSeries(s)
              const idx = arr.length - 1 - offsetFromEnd
              return idx >= 0 ? arr[idx] : null
            })
            .filter((v): v is number => v != null)
          return vals.length ? vals.reduce((a, b) => a + b, 0) : 0
        }),
      }
    })
    .filter((x) => x.data.length)
  const last = series[0]?.data.length || 0
  const dates = Array.from({ length: last }, (_, i) => dayLabel(r.day, last - i - 1))
  return { keys, k, series, dates, totals: dates.map((_, i) => total(series.map((s) => s.data[i]))!) }
}

export const dayLabel = (day: string, offset: number) =>
  new Date(Date.parse(day) - offset * 86400000).toISOString().slice(5, 10).replace('-', '/')
