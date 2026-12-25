export const kinds = { feedback: '用户原声', competitor: '竞品资料', industry: '行业动态' }
export type RecordRow = {
  dates: string[]
  kind: keyof typeof kinds
  line: string
  source: string
  country: string
  title: string
  text: string
  url: string
  pains: string[]
  words: string[]
}
export type Archive = { asOf: string; rows: RecordRow[] }

export type Item = RecordRow & { themes: string[]; site: string }
const rules: Record<string, RegExp> = {
  尺寸适配:
    /尺寸|大小|尺码|合身|偏大|偏小|太小|太大|够大|\bsiz(?:e|ing|es)\b|\bfit(?:s|ted|ting)?\b|too (?:big|small|large)/i,
  舒适度: /舒适|舒服|硌|柔软|偏硬|太硬|软垫|comfort|cushion|soft\b|padding|padded/i,
  耐用性:
    /耐用|破损|破了|坏了|断裂|裂开|磨损|开线|开胶|durab|sturdy|\bbroke\b|broken|torn|ripped|tear\b|fell apart|lasted|puncture/i,
  收纳便携: /收纳|收起|折叠|便携|携带|占空间|好收|fold|portable|storage|carry|pack away|compact/i,
  安装操作:
    /安装|组装|拆装|操作|拆卸|搭建|搭好|install|assembl|set.?up|put together|easy to use|take down/i,
  支撑稳定:
    /稳固|支撑|稳定|摇晃|不稳|塌陷|塌了|倾倒|翻倒|stabil|stable\b|sturdy|support|collaps|wobbl|tipp?ed over/i,
  防漏密封:
    /密封|漏气|漏水|渗水|漏風|洩漏|leak|air.?tight|loses air|lost air|hold air|deflat(?:ed|es) (?:in|overnight)/i,
  清洁维护: /清洗|洗涤|清洁|打理|发霉|晾干|不容易干|clean|wash|mildew|mold|mould|drying/i,
}
export const themes = Object.keys(rules)
const brands = new Map<string, string>([
  ['amazon', '亚马逊'],
  ['walmart', '沃尔玛'],
  ['jd', '京东'],
  ['taobao', '淘宝'],
  ['decathlon', '迪卡侬'],
  ['xiaohongshu', '小红书'],
  ['chewy', 'Chewy'],
  ['smzdm', '什么值得买'],
  ['petfairasia', '亚洲宠物展'],
  ['lazada', 'Lazada'],
  ['ebay', 'eBay'],
  ['douban', '豆瓣'],
])

function siteName(source: string) {
  const host = source.toLowerCase().replace(/^www\./, '')
  const parts = host.split('.')
  const suffix = parts.at(-1)?.length === 2 && ['com', 'co'].includes(parts.at(-2) ?? '') ? 3 : 2
  return brands.get(parts.at(-suffix) || host) || host
}

export function prepare(rows: RecordRow[]): Item[] {
  return rows.map((r) => ({
    ...r,
    site: siteName(r.source),
    themes: themes.filter((t) => rules[t].test(r.text)),
  }))
}

export const plus = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
export const day = (s: string) => s.slice(5).replace('-', '/')
export const num = (n: number) => n.toLocaleString('zh-CN')
export const pct = (n: number, d: number) => (d ? ((n * 100) / d).toFixed(1) + '%' : '—')
export const st = (r: Item) => r.dates.at(-1) || ''
export const days = (rows: Item[], dates: string[]) =>
  dates.map((d) => rows.reduce((n, x) => n + Number(x.dates.includes(d)), 0))

// Count a record once in each requested period, even when it was archived on several days.
export function periodRows(rows: Item[], start: string, end: string, line: string, source: string) {
  const scoped: Item[] = []
  for (const x of rows) {
    if ((line && x.line !== line) || (source && x.source !== source)) continue
    const dates = x.dates.filter((d) => d >= start && d <= end)
    if (dates.length) scoped.push({ ...x, dates })
  }
  return scoped.sort((a, b) => st(b).localeCompare(st(a)))
}
export function groups(rows: Item[], keys: (x: Item) => string[]) {
  const map = new Map<string, Item[]>()
  for (const r of rows)
    for (const k of new Set(keys(r))) {
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(r)
    }
  return [...map.entries()].sort((a, b) => b[1].length - a[1].length)
}

// Fixed monitoring priorities from the approved design. Use actual counts and fall back to other active themes.
const priorities = [
  ['充气家具', '防漏密封', '优先核对接缝和充气口的密封表现。'],
  ['洗浴用品', '收纳便携', '对照折叠后尺寸，核实小浴室能否存放。'],
  ['宠物用品', '舒适度', '核对垫层厚度和支撑结构。'],
]
export function highlights(feedback: Item[], competitors: Item[], single: boolean) {
  const topics = groups(feedback, (r) => [r.line])
    .flatMap(([line, all]) =>
      themes.map((topic) => {
        const hits = all.filter((x) => x.themes.includes(topic))
        const priority = priorities.findIndex((x) => x[0] === line && x[1] === topic)
        const preferred = !single && hits.length >= 3 && priority !== -1
        const others = competitors.filter((x) => x.line === line && x.themes.includes(topic))
        const note = preferred
          ? priorities[priority][2]
          : others.length
            ? num(others.length) + ' 条同线竞品资料提及这一主题。'
            : '可结合原文核对用户使用场景。'
        return { line, topic, all, hits, note, order: preferred ? priority : priorities.length }
      }),
    )
    .filter((x) => x.hits.length)
    .sort((a, b) => a.order - b.order || b.hits.length - a.hits.length)
  if (single) return topics.slice(0, 3)
  const unique = topics.filter((x, i) => topics.findIndex((y) => y.line === x.line) === i)
  return [...new Set([...unique, ...topics])].slice(0, 3)
}

export function overview(sample: Item[]) {
  const feedback = sample.filter((x) => x.kind === 'feedback')
  const competitors = sample.filter((x) => x.kind === 'competitor')
  const news = sample.filter((x) => x.kind === 'industry')
  const tagged = feedback.filter((x) => x.pains.length)
  const comparable = feedback.length > 0 && competitors.length > 0
  const diff = themes
    .map((theme) => {
      const user = feedback.filter((x) => x.themes.includes(theme)),
        product = competitors.filter((x) => x.themes.includes(theme))
      const delta = comparable
        ? (user.length / feedback.length - product.length / competitors.length) * 100
        : 0
      return { theme, user, product, delta }
    })
    .sort((a, b) => b.delta - a.delta)
  const sites = groups(feedback, (x) => [x.site])
  const pieces: [string, Item[]][] =
    sites.length <= 6 ? sites : [...sites.slice(0, 5), ['其他', sites.slice(5).flatMap((x) => x[1])]]
  return {
    feedback,
    competitors,
    news,
    tagged,
    comparable,
    diff,
    pieces,
    pain: groups(tagged, (x) => x.pains),
  }
}

export function matrix(rows: Item[], single: boolean, dates: string[], count: boolean) {
  const buckets: { label: string; items: Item[] }[] = []
  if (!single) {
    for (const [label, items] of groups(rows, (x) => [x.line])) buckets.push({ label, items })
  } else {
    const size = Math.ceil(dates.length / 7)
    for (let stop = dates.length; stop > 0; stop -= size) {
      const first = dates[Math.max(0, stop - size)],
        last = dates[stop - 1]
      const items = rows.filter((x) => x.dates.some((d) => d >= first && d <= last))
      buckets.push({ label: first === last ? day(first) : day(first) + '–' + day(last), items })
    }
  }
  const grid = buckets.map((b) => ({
    ...b,
    cells: themes.map((theme) => {
      const hits = b.items.filter((x) => x.themes.includes(theme))
      return { theme, hits, value: count ? hits.length : (hits.length / (b.items.length || 1)) * 100 }
    }),
  }))
  return { grid, peak: Math.max(1, ...grid.flatMap((b) => b.cells.map((x) => x.value))) }
}

// Surface recent evidence from different lines and sources without pinning example text.
export function examples(rows: Item[], bySite = false) {
  const key = (x: Item) => (bySite ? x.source : x.line)
  const selected = new Map<string, Item>()
  const priority = (x: Item) => Number(x.pains.length > 0) * 2 + Number(/[一-龥]/.test(x.text))
  for (const r of rows) {
    const prev = selected.get(key(r))
    if (!prev || (!bySite && priority(r) > priority(prev))) selected.set(key(r), r)
  }
  const candidates = [...selected.values()].sort(
    (a, b) => (bySite ? 0 : priority(b) - priority(a)) || st(b).localeCompare(st(a)),
  )
  return [...new Set([...candidates, ...rows])].slice(0, 4)
}
