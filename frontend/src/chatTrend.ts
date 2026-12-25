import type { Report } from './model'

export type RiskCase = {
  id: string
  shop_name: string
  platform: string
  risk_level: string
  issue_tags: string[]
  buyer_quote: string | null
  summary: string | null
  agent_quote?: string
  shop_key?: string
}
type Agent = { agent_nick: string; conversations: number; risk_count: number; p0_count: number }
type Overview = {
  analyzed_count: number
  total_conversations: number
  total_messages: number
  risk_count: number
  risk_counts: Record<string, number>
  review_counts: Record<string, number>
  top_tags: { tag: string; count: number }[]
  agents: Agent[]
  available_days: string[]
  available_shops: { shop_key: string; platform: string }[]
}
export type ChatDay = {
  day: string
  count: number
  messages: number
  risks: number
  rate: number | null
  p0: number
  p1: number
  p2: number
  pending: number
  resolved: number
  staff: number
  staffCapped?: boolean
}
export type TrendData = {
  dates: string[]
  days: (ChatDay | null)[]
  issues: RiskCase[]
  tags: Overview['top_tags']
  agents: Agent[]
  scope?: string
}
export const platformName = (p: string) =>
  ({ tmall: '天猫', taobao: '淘宝', pdd: '拼多多', douyin: '抖音', jd: '京东' })[p] || p
const datesEnding = (end: string) =>
  Array.from({ length: 7 }, (_, i) =>
    new Date(Date.parse(end) + (i - 6) * 86400000).toISOString().slice(0, 10),
  )
const ratio = (risks: number, count: number) => (count ? (100 * risks) / count : null)

// Dashboard-only examples. No sample IDs are sent to the real conversation API.
export function exampleTrend(r: Report): TrendData {
  const dates = datesEnding(r.day)
  const shops = r.shops
  const days = dates.map((day, i) => {
    const count = Math.round([22, 26, 19, 29, 25, 32, 28][i] * shops.length)
    const risks = Math.round(count * [0.043, 0.061, 0.039, 0.084, 0.057, 0.068, 0.05][i])
    const p0 = [0, 0, 0, 1, 0, 1, 0][i] && risks > 2 ? 1 : 0
    const p1 = Math.min(risks - p0, Math.max(1, Math.round(risks * 0.22)))
    const pending = Math.round(risks * 0.35)
    return {
      day,
      count,
      messages: Math.round(count * 6.92),
      risks,
      rate: ratio(risks, count),
      p0,
      p1,
      p2: risks - p0 - p1,
      pending,
      resolved: Math.floor(risks * 0.45),
      staff: Math.max(1, Math.ceil(shops.length * 0.6)),
    }
  })
  const last = days[6]
  const examples = [
    ['开票延迟', '发票已经催了好几次，今天还不能开我就申请平台介入。', '亲，这边再帮您催一下。'],
    ['疑似漏回', '这个尺寸的浴桶折起来多厚？卫生间只有十厘米的缝。', ''],
  ]
  const issues = examples.slice(0, Math.min(2, last.risks)).map(([tag, quote, reply], i) => {
    const shop = shops[i % shops.length]
    return {
      id: 'sample-' + i,
      shop_name: shop.name,
      platform: shop.p,
      risk_level: i && last.p2 ? 'P2' : 'P1',
      issue_tags: [tag],
      buyer_quote: quote,
      agent_quote: reply,
      summary: tag,
    }
  })
  const tags = ['疑似漏回', '回复不完整', '投诉升级', '答非所问'].map((tag, i) => ({
    tag,
    count: Math.floor(last.risks * [0.4, 0.3, 0.2, 0.1][i]),
  }))
  tags[0].count += last.risks - tags.reduce((a, t) => a + t.count, 0)
  const agents = ['安安', '佳音', '倩倩', '艾希'].slice(0, last.staff).map((agent_nick, i) => {
    const conversations =
      last.staff > 5
        ? Math.round((last.count / last.staff) * [1.65, 1.26, 1.52, 1.05][i])
        : Math.floor(last.count / last.staff) + Number(i < last.count % last.staff)
    const risk_count = Math.min(
      conversations,
      last.staff > 5
        ? Math.ceil((last.risks / last.staff) * [2.75, 2.1, 1.8, 1.1][i])
        : Math.floor(last.risks / last.staff) + Number(i < last.risks % last.staff),
    )
    return { agent_nick, conversations, risk_count, p0_count: 0 }
  })
  return { dates, days, issues, tags: tags.filter((t) => t.count), agents }
}

async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch('/api/chats/' + path, { signal })
  if (!res.ok) throw Error('客服质检暂时不可用')
  return res.json()
}

// Align 7-day chat trend with the selected sales snapshot date when viewing history,
// while still falling back to the latest collected chat day if sales is ahead of chat.
export async function readTrend(
  signal: AbortSignal,
  platform: string,
  targetDay?: string,
): Promise<TrendData | null> {
  const meta = await get<Overview>('overview', signal)
  const matches = meta.available_shops.filter((s) => platformName(s.platform) === platform)
  if (platform && !matches.length) return null
  const scope = platform && matches.length === 1 ? matches[0].shop_key : undefined
  const suffix = scope ? '&shop_key=' + encodeURIComponent(scope) : ''
  const available = meta.available_days
  if (!available.length) return null
  const anchor =
    targetDay && (available.includes(targetDay) || targetDay <= available[0])
      ? targetDay
      : available[0]
  const dates = datesEnding(anchor)
  const summaries = await Promise.all(
    dates.map((day) =>
      available.includes(day) ? get<Overview>('overview?day=' + day + suffix, signal) : null,
    ),
  )
  const days = summaries.map((s, i) => {
    if (!s?.total_conversations) return null
    const { P0: p0 = 0, P1: p1 = 0, P2: p2 = 0 } = s.risk_counts
    return {
      day: dates[i],
      count: s.analyzed_count,
      messages: s.total_messages,
      risks: s.risk_count,
      rate: ratio(s.risk_count, s.analyzed_count),
      p0,
      p1,
      p2,
      pending: s.review_counts.pending,
      resolved: s.review_counts.resolved,
      staff: s.agents.length,
      staffCapped: true,
    }
  })
  const latest = summaries[6]
  if (!days.some(Boolean)) return null
  const issues = latest?.risk_count
    ? (
        await get<{ items: RiskCase[] }>(
          'issues?only_risk=true&limit=2&day=' + dates[6] + suffix,
          signal,
        )
      ).items
    : []
  return { dates, days, issues, scope, tags: latest?.top_tags || [], agents: latest?.agents || [] }
}
