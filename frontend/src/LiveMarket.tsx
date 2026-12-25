import { useRef, useState, type ReactNode } from 'react'
import { Button, Select, Drawer, App, Space, Tag } from 'antd'
import { ArrowDownToLine, BookOpen, Clock3 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { Logo } from './ui'
import { More, Switch } from './IndustryControls'
import { BoardSkeleton, LoadingStatus, Refresh } from './BoardLoading'
import { Chart } from './Charts'
import { Journal, request, type Entry } from './IndustryLibrary'
import './live.css'

type Product = {
  id: number
  platform: string
  title: string
  shop: string
  price: string
  metric: string
  term: string
  rank: number
  amount: string
  movement: string
  conversion: string
  scope: string
  state: string
  body: string
  spec: string
  tag: string
  pics: number
  reviews: number
  message: string
}
type Term = {
  term: string
  platform: string
  metric: string
  conversion: string
  rank: number
  amount: string
}
type PosMover = {
  id: number
  platform: string
  shop: string
  title: string
  term: string
  prev_rank: number
  rank: number
  delta: number
}
export type FailedMedia = {
  id: number
  platform: string
  shop: string
  title: string
  purpose: string
  attempts: number
  reason: string
  checked_at: string
}
export type LiveData = {
  day: string
  observed: string
  category: string
  categories?: { id: number; name: string }[]
  latest_data_day?: string | null
  dates: string[]
  watch: Product[]
  positions: Product[]
  pos_movers?: PosMover[]
  ranks: Product[]
  voices: Product[]
  terms: Term[]
  distinct: number
  work: { title: string; platform: string; state: string; kind: string; message: string }[]
  plan: { platform: string; total: number; core: number; rotation: number; done: number }[]
  media: { total: number; stored: number; covered: number; failed: number }
  failed_media?: FailedMedia[]
}
type Mover = {
  id: number
  platform: string
  shop: string
  title: string
  prev: number | null
  rank: number
  delta: number
  kind: 'up' | 'down' | 'new'
  source: string
}

const fmt = (v?: string) => v?.replace(/\s*[-~]\s*/g, '–') || '—'
const md = (d: string) => d.slice(5).replace('-', '/')
const parsePrice = (price?: string) => {
  const match = price?.replaceAll(',', '').match(/[¥￥]\s*([0-9.]+)/)
  return match ? Number(match[1]) : 0
}
const parseNum = (raw: string) => {
  const clean = raw.replaceAll(',', '').trim()
  const m = clean.match(/([0-9.]+)\s*(万)?/)
  if (!m) return 0
  return Number(m[1]) * (m[2] ? 10000 : 1)
}
const parseRange = (v?: string): [number, number] => {
  if (!v) return [0, 0]
  const parts = v.split(/[-~–]/).map(parseNum).filter((n) => n > 0)
  if (!parts.length) return [0, 0]
  return parts.length >= 2 ? [parts[0], Math.max(parts[0], parts[1])] : [parts[0], parts[0]]
}
const status: Record<string, string> = {
  ok: '已核对',
  gap: '缺口',
  running: '采集中',
  queued: '待采集',
  blocked: '入口暂停',
  error: '失败',
  skipped: '跳过',
}
const voiceClass = (tag?: string) =>
  tag === '好评'
    ? 'tag-pos'
    : tag === '中评'
      ? 'tag-mid'
      : tag === '差评'
        ? 'tag-neg'
        : 'tag-none'

const REVIEW_TOPICS: { name: string; color: string; words: string[] }[] = [
  { name: '气味', color: '#cc5942', words: ['味道', '气味', '塑料味', '异味', '刺鼻', '臭', '通风', '熏'] },
  { name: '做工材质', color: '#eb9456', words: ['做工', '材质', '结实', '厚实', '支撑', '支架', '质量', '稳', '硬'] },
  { name: '保温体验', color: '#5c89b2', words: ['保温', '锁温', '水温', '暖', '舒服', '泡澡', '泡起来'] },
  { name: '空间折叠', color: '#128982', words: ['折叠', '收纳', '空间', '尺寸', '安装', '方便', '占地', '充气'] },
  { name: '排水漏水', color: '#8ea6b8', words: ['排水', '漏水', '渗水', '塞子', '放水', '下水'] },
]

function extractMovers(d: LiveData): Mover[] {
  const list: Mover[] = []
  const seen = new Set<string>()
  for (const r of d.ranks) {
    const mv = (r.movement || '').trim()
    if (!mv || mv.includes('持平')) continue
    let kind: Mover['kind'] | null = null
    let delta = 0
    let prev: number | null = null
    const m = mv.match(/(升|降)\s*(\d+)/)
    if (m) {
      const n = Number(m[2])
      if (m[1] === '升') {
        kind = 'up'
        delta = n
        prev = r.rank + n
      } else {
        kind = 'down'
        delta = -n
        prev = Math.max(1, r.rank - n)
      }
    } else if (mv.includes('新上榜')) {
      kind = 'new'
      delta = 0
      prev = null
    }
    if (!kind) continue
    const k = r.platform + '-' + r.id
    if (seen.has(k)) continue
    seen.add(k)
    list.push({
      id: r.id,
      platform: r.platform,
      shop: r.shop,
      title: r.title,
      prev,
      rank: r.rank,
      delta,
      kind,
      source: '商品榜',
    })
  }
  for (const pm of d.pos_movers || []) {
    const k = pm.platform + '-' + pm.id
    if (seen.has(k)) continue
    seen.add(k)
    list.push({
      id: pm.id,
      platform: pm.platform,
      shop: pm.shop,
      title: pm.title,
      prev: pm.prev_rank,
      rank: pm.rank,
      delta: pm.delta,
      kind: pm.delta > 0 ? 'up' : 'down',
      source: '搜索位',
    })
  }
  return list.sort((a, b) => {
    const score = (x: Mover) =>
      x.kind === 'up' ? 2000 + x.delta : x.kind === 'new' ? 1000 - x.rank : Math.abs(x.delta)
    return score(b) - score(a)
  })
}

function Card({
  title,
  cls,
  action,
  foot,
  more,
  children,
  go,
}: {
  title: string
  cls?: string
  action?: ReactNode
  foot: string
  more: string
  children: ReactNode
  go: () => void
}) {
  return (
    <section className={cls}>
      <div className="mHead">
        <h2>{title}</h2>
        {action}
      </div>
      <div className="liveBody">{children}</div>
      <div className="mFoot">
        <span title={foot}>{foot}</span>
        <More click={go}>{more}</More>
      </div>
    </section>
  )
}
const none = <small className="liveEmpty">本期暂无对应样本</small>
function Content({
  d,
  fallbackFrom,
  selectDay,
  detail,
  info,
}: {
  d: LiveData
  fallbackFrom?: string | null
  selectDay: (day: string) => void
  detail: (id: number, tab?: string) => void
  info: (focus?: 'failed') => void
}) {
  const nav = useNavigate()
  const go = (view: string, day?: string) => () =>
    nav('/industry?view=' + view + (day ? '&day=' + day : ''))
  const [channel, setChannel] = useState(0),
    [rankTabChoice, setRank] = useState<number | null>(null),
    [focus, setFocus] = useState(0),
    [wordTabChoice, setWord] = useState<number | null>(null),
    [voice, setVoice] = useState(0),
    [voiceTopicFilter, setVoiceTopicFilter] = useState<string | null>(null),
    [reputationTabChoice, setReputationTab] = useState<number | null>(null),
    [rightCardTabChoice, setRightCardTab] = useState<number | null>(null)

  const tday = md(d.day),
    obs = md(d.observed)
  const find = (p: string, t: string) => d.terms.find((x) => x.platform === p && x.term === t)
  const dy = find('抖音', '泡澡桶'),
    tao = find('淘天', '泡澡桶')

  // Smart platform auto-pick for 竞品表现 so non-empty platforms show immediately
  const opts = ['抖音', '天猫', '淘宝']
  const defaultRankTab = Math.max(
    0,
    opts.findIndex((p) => d.ranks.some((x) => x.platform === p)),
  )
  const rankTab = rankTabChoice ?? defaultRankTab
  const ranks = d.ranks.filter((x) => x.platform === opts[rankTab])
  const lists = [...new Set(ranks.map((x) => x.term))].sort(
    (a, b) => Number(b === '泡澡桶') - Number(a === '泡澡桶'),
  )
  const [q, setQ] = useState('泡澡桶')
  const keyword = lists.includes(q) ? q : lists[0]
  const top = ranks.filter((x) => x.term === keyword)
  const current = top[focus] || top[0]

  // Price bands
  const platform = ['京东', '天猫', '淘宝'][channel]
  const rows = d.positions.filter((x) => x.platform === platform)
  const prices = rows.map((x) => parsePrice(x.price)).filter((x) => x > 0)
  const bands = [0, 60, 100, 150].map(
    (v, i) => prices.filter((x) => x >= v && x < [60, 100, 150, Infinity][i]).length,
  )
  const allPrices = d.positions.map((x) => parsePrice(x.price)).filter((x) => x > 0)
  const allUnder100 = allPrices.filter((x) => x < 100).length
  const allPriceMin = allPrices.length ? Math.min(...allPrices) : 0

  // Search demand with dual-tone range bars & smart default platform
  const wordPlatforms = ['淘天', '抖音']
  const defaultWordTab = Math.max(
    0,
    wordPlatforms.findIndex((p) => d.terms.some((x) => x.platform === p)),
  )
  const wordTab = wordTabChoice ?? defaultWordTab
  const terms = d.terms
    .filter((x) => x.platform === wordPlatforms[wordTab])
    .sort((a, b) => a.rank - b.rank)
  const topTerms = terms.slice(0, 5)
  const termMax = Math.max(1, ...topTerms.map((t) => parseRange(t.metric)[1]))

  const common = d.terms
    .filter((x) => x.platform === '淘天' && find('抖音', x.term))
    .sort((a, b) => a.rank - b.rank)

  // Review topics & sentiment groups
  const groups = ['好评', '中评', '差评', '未判定']
  const counts = groups.map(
    (g, i) =>
      d.voices.filter((x) => (i === 3 ? !groups.slice(0, 3).includes(x.tag) : x.tag === g)).length,
  )
  const topicStats = REVIEW_TOPICS.map((t) => ({
    ...t,
    count: d.voices.filter((x) => t.words.some((w) => (x.body || '').includes(w))).length,
  }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count)
  const repTab = reputationTabChoice ?? (topicStats.length ? 0 : 1)

  const filteredVoices = d.voices.filter((x) => {
    if (voice && x.tag !== ['', '差评', '好评'][voice]) return false
    if (voiceTopicFilter) {
      const t = REVIEW_TOPICS.find((rt) => rt.name === voiceTopicFilter)
      if (t && !t.words.some((w) => (x.body || '').includes(w))) return false
    }
    return true
  })

  // Real movers (from 商品榜 排名变化 + 搜索位多日对比)
  const movers = extractMovers(d)
  const upCount = movers.filter((m) => m.kind === 'up').length
  const downCount = movers.filter((m) => m.kind === 'down').length
  const newCount = movers.filter((m) => m.kind === 'new').length
  const rightTab = rightCardTabChoice ?? (movers.length ? 0 : 1)

  const gaps = d.work.filter((x) => ['gap', 'blocked', 'error'].includes(x.state))
  const useTerm = go('keywords', d.day),
    lib = go('products'),
    pos = () =>
      nav(
        '/industry?view=positions&day=' +
          d.observed +
          (platform === '京东' ? '&channel=jd' : '&platform=' + platform),
      ),
    posWithQuery = (queryTerm: string) => () =>
      nav('/industry?view=positions&day=' + d.observed + '&q=' + encodeURIComponent(queryTerm)),
    posWithBand = (bandIndex: number) => {
      const bandKeys = ['lt60', '60-99', '100-149', 'ge150']
      nav(
        '/industry?view=positions&day=' +
          d.observed +
          (platform === '京东' ? '&channel=jd' : '&platform=' + platform) +
          '&band=' +
          bandKeys[bandIndex],
      )
    },
    history = go('history')
  const termLink = (t: string) => () =>
    nav('/industry?view=keywords&day=' + d.day + '&q=' + encodeURIComponent(t))
  const kpis: [string, string | number, string, () => void, string?][] = [
    ['搜索用户支付金额', fmt(dy?.amount), '抖音 · 泡澡桶', useTerm, 'kpi-primary'],
    ['搜索人数', fmt(dy?.metric), '抖音 · 泡澡桶', useTerm],
    ['搜索人气', fmt(tao?.metric), '淘天 · 泡澡桶', useTerm],
    ['点击成交率', fmt(dy?.conversion), '抖音 · 泡澡桶', useTerm],
    ['商品榜位', d.ranks.length + ' 个', tday + ' · 按查询分列', go('products', d.day)],
    ['列表商品', d.positions.length + ' 款', obs + ' · 已核号去重', pos],
    ['固定跟踪', d.watch.length + ' 款', '四平台名单 · 不含拼多多', lib],
    [
      '收录评价',
      d.voices.length + ' 条',
      obs + ' · 按采集日' + (counts[2] ? ' · 差评 ' + counts[2] : ''),
      go('products', d.observed),
      counts[2] > 0 ? 'kpi-alert' : undefined,
    ],
  ]
  const highlights = ['折叠', '加厚', '保温', '大人', '家用', '儿童', '充气', '恒温', '双人', '加高']
    .map((t) => ({ t, n: d.positions.filter((x) => x.title.includes(t)).length }))
    .sort((a, b) => b.n - a.n)
  const child = find('淘天', '儿童泡澡桶')
  const ref = d.watch.find((x) => x.state === 'ok' && x.platform === '抖音')
  const isEmpty = !d.ranks.length && !d.terms.length && !d.positions.length && !d.voices.length
  const topTopic = topicStats[0]
  const topTopicPct =
    topTopic && d.voices.length ? Math.round((100 * topTopic.count) / d.voices.length) : 0

  return (
    <>
      {!fallbackFrom && isEmpty && (
        <div className="liveNotice warn" role="status">
          <Clock3 size={15} />
          <span>
            业务日 <b>{d.day}</b> 暂无采集样本（看板服务运行时每日 10:00 起采集，进度见采集记录）。
          </span>
          <div className="liveNoticeActions">
            {d.latest_data_day && d.latest_data_day !== d.day && (
              <Button size="small" type="primary" onClick={() => selectDay(d.latest_data_day!)}>
                切回最新有数日 {d.latest_data_day}
              </Button>
            )}
            <Button size="small" onClick={history}>
              查看采集记录
            </Button>
          </div>
        </div>
      )}
      <div className="mKPIs">
        {kpis.map(([k, v, s, fn, cls]) => (
          <button key={k} className={cls || ''} onClick={fn}>
            <span>{k}</span>
            <b>{v}</b>
            <small>{s}</small>
          </button>
        ))}
      </div>
      <div className="marketUpper">
        <Card
          title="选品观察"
          cls="marketFindings"
          action={<More click={useTerm}>关键词管理</More>}
          foot={tday + ' 日榜 · ' + obs + ' 列表'}
          more="样本口径"
          go={() => info()}
        >
          {[
            [
              '需求',
              child?.conversion
                ? '儿童泡澡桶支付转化率 ' + fmt(child.conversion)
                : '儿童泡澡桶缺少转化样本',
              '淘天主词「泡澡桶」支付转化率 ' + fmt(tao?.conversion),
              useTerm,
            ],
            [
              '价格',
              allPrices.length
                ? '全平台列表起价 ¥' + allPriceMin + '，低于百元 ' + allUnder100 + ' 款'
                : '暂无可核列表价',
              allPrices.length
                ? '共 ' + allPrices.length + ' 款有价商品，按搜索展示价统计'
                : '前往采集记录排查当期任务',
              allPrices.length ? pos : history,
            ],
            [
              '口碑',
              topTopic
                ? '评价正文 ' + topTopicPct + '% 提及「' + topTopic.name + '」'
                : ref
                  ? ref.shop + ' · ' + ref.metric
                  : '当日收到 ' + counts[2] + ' 条差评样本',
              topTopic
                ? '共 ' + d.voices.length + ' 条实采评价 · 差评 ' + counts[2] + ' 条'
                : ref
                  ? '该款近 30 天差评率，未取得评价正文'
                  : '仅限平台明确标为差评的样本',
              topTopic
                ? () => setVoiceTopicFilter((cur) => (cur === topTopic.name ? null : topTopic.name))
                : ref
                  ? () => detail(ref.id)
                  : lib,
            ],
          ].map(([a, b, c, f]) => (
            <button className="liveLine finding" key={String(a)} onClick={f as () => void}>
              <em>{String(a)}</em>
              <span>
                <b>{String(b)}</b>
                <small>{String(c)}</small>
              </span>
              ›
            </button>
          ))}
        </Card>
        <Card
          title="竞品口碑"
          action={<Switch list={['主题', '评价']} n={repTab} set={setReputationTab} />}
          foot={
            repTab === 0
              ? '按正文关键词统计，主题可重叠 · 点击可筛原声'
              : '当日入库去重后 · 未标好差评单列'
          }
          more="评价样本"
          go={go('products', d.observed)}
        >
          {d.voices.length ? (
            repTab === 0 && topicStats.length ? (
              <div className="voiceGrid topicMode">
                <div>
                  <Chart
                    cls="livePie"
                    label="评价主题构成"
                    pick={(i) => {
                      const t = topicStats[i]
                      if (t) setVoiceTopicFilter((cur) => (cur === t.name ? null : t.name))
                    }}
                    option={{
                      color: topicStats.map((t) => t.color),
                      tooltip: { trigger: 'item', formatter: '{b}：{c} 条' },
                      series: [
                        {
                          type: 'pie',
                          radius: ['66%', '88%'],
                          label: { show: false },
                          data: topicStats.slice(0, 4).map((t) => ({ name: t.name, value: t.count })),
                        },
                      ],
                    }}
                  />
                  <strong>
                    {topTopicPct}%
                    <small>提及{topTopic.name}</small>
                  </strong>
                </div>
                <div className="topicLegend">
                  {topicStats.slice(0, 4).map((t) => (
                    <button
                      key={t.name}
                      className={'topicRow' + (voiceTopicFilter === t.name ? ' active' : '')}
                      onClick={() =>
                        setVoiceTopicFilter((cur) => (cur === t.name ? null : t.name))
                      }
                    >
                      <i style={{ background: t.color }} />
                      <span>{t.name}</span>
                      <b>{t.count} 条</b>
                      <small>{Math.round((100 * t.count) / d.voices.length)}%</small>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="voiceGrid">
                <div>
                  <Chart
                    cls="livePie"
                    label="评价样本构成"
                    option={{
                      color: ['#128982', '#efb259', '#d75542', '#acc1cf'],
                      tooltip: { trigger: 'item' },
                      series: [
                        {
                          type: 'pie',
                          radius: ['66%', '88%'],
                          label: { show: false },
                          data: groups.map((name, i) => ({ name, value: counts[i] })),
                        },
                      ],
                    }}
                  />
                  <strong>
                    {d.voices.length}
                    <small>条样本</small>
                  </strong>
                </div>
                <div className="sentimentLegend">
                  {groups.map((g, i) => (
                    <span key={g}>
                      <i />
                      {g}
                      <b>{counts[i]} 条</b>
                      <small>{Math.round((100 * counts[i]) / d.voices.length)}%</small>
                    </span>
                  ))}
                </div>
              </div>
            )
          ) : (
            none
          )}
        </Card>
        <Card
          title={rightTab === 0 ? '商品排名异动' : '固定竞品跟踪'}
          cls="liveMoversCard"
          action={<Switch list={['排名异动', '固定跟踪']} n={rightTab} set={setRightCardTab} />}
          foot={
            rightTab === 0
              ? tday + ' 商品榜与 ' + obs + ' 搜索位变化'
              : '四平台 ' + d.watch.length + ' 款 · 价格取观察日'
          }
          more={rightTab === 0 ? '搜索排名' : '竞品库'}
          go={rightTab === 0 ? pos : lib}
        >
          {rightTab === 0 ? (
            movers.length ? (
              <>
                <div className="liveMoveStats">
                  <span className="rise">↑ {upCount} 款</span>
                  <span className="fall">↓ {downCount} 款</span>
                  {newCount > 0 && <span className="debut">新上榜 {newCount} 款</span>}
                  <small>前次 → 本次</small>
                </div>
                {movers.slice(0, 4).map((m) => (
                  <button
                    key={m.platform + '-' + m.id}
                    className="liveLine moverLine"
                    onClick={() => detail(m.id)}
                    title={m.shop + ' · ' + m.title}
                  >
                    <Logo name={m.platform} />
                    <span>
                      <b>{m.shop || m.title}</b>
                      <small>{m.title}</small>
                    </span>
                    <small className="moverPair">
                      {m.prev ?? '—'} → {m.rank}
                    </small>
                    <strong className={m.kind === 'up' ? 'rise' : m.kind === 'down' ? 'fall' : 'debut'}>
                      {m.kind === 'up' ? '↑ ' + m.delta : m.kind === 'down' ? '↓ ' + -m.delta : '新上榜'}
                    </strong>
                  </button>
                ))}
              </>
            ) : (
              none
            )
          ) : d.watch.length ? (
            d.watch.slice(0, 4).map((x) => (
              <button
                key={x.id}
                className="liveLine"
                onClick={() => detail(x.id)}
                title={x.message || x.title}
              >
                <Logo name={x.platform} />
                <span>
                  <b>{x.shop}</b>
                  <small>{x.title}</small>
                </span>
                <b>{x.price || '—'}</b>
                <em>{x.state === 'gap' ? '未命中' : status[x.state] || '未回查'}</em>
              </button>
            ))
          ) : (
            none
          )}
        </Card>
      </div>
      <div className="marketLower">
        <Card
          title="搜索价格带"
          action={<Switch list={['京东', '天猫', '淘宝']} n={channel} set={setChannel} />}
          foot={obs + ' · ' + prices.length + ' 款展示价 / 元（点击柱条筛选）'}
          more="搜索排名"
          go={pos}
        >
          {prices.length ? (
            <Chart
              label="展示价分布"
              cls="liveBars"
              pick={posWithBand}
              option={{
                tooltip: { trigger: 'axis' },
                grid: { top: 26, left: 6, right: 6, bottom: 24 },
                xAxis: {
                  type: 'category',
                  data: ['＜60', '60–99', '100–149', '≥150'],
                  axisTick: { show: false },
                  axisLabel: { fontSize: 11, color: '#4c6070' },
                  axisLine: { lineStyle: { color: '#dbe4eb' } },
                },
                yAxis: { show: false },
                series: [
                  {
                    type: 'bar',
                    barMaxWidth: 40,
                    cursor: 'pointer',
                    data: bands.map((v) => ({
                      value: v,
                      itemStyle: {
                        color: v === Math.max(...bands) ? '#128184' : '#a4c9ce',
                        borderRadius: [4, 4, 0, 0],
                      },
                    })),
                    label: { show: true, position: 'top', fontSize: 11, color: '#273a48' },
                  },
                ],
              }}
            />
          ) : (
            none
          )}
        </Card>
        <Card
          title="竞品表现"
          action={
            <Switch
              list={opts}
              n={rankTab}
              set={(n) => {
                setRank(n)
                setFocus(0)
              }}
            />
          }
          foot={tday + ' · ' + (rankTab ? '支付买家数' : '成交件数') + ' · 再次点击选中项可开档案'}
          more="全部榜位"
          go={go('products', d.day)}
        >
          {current ? (
            <div className="liveRank">
              <div className="liveRankSummary">
                <div className="rankTopLabel">
                  <Logo name={current.platform} />
                  {lists.length > 1 ? (
                    <Select
                      aria-label="选择榜单关键词"
                      size="small"
                      value={keyword}
                      options={lists.map((value) => ({ value, label: value }))}
                      onChange={(x) => {
                        setQ(x)
                        setFocus(0)
                      }}
                    />
                  ) : (
                    <span>{rankTab ? '日支付买家数' : '日支付金额'}</span>
                  )}
                </div>
                <strong>{fmt(rankTab ? current.metric : current.amount)}</strong>
                <div className="rankKV">
                  <span>{rankTab ? '排名变化' : '商品价格带'}</span>
                  <b>{rankTab ? current.movement || '持平' : fmt(current.price)}</b>
                </div>
                {!rankTab && (
                  <div className="rankKV">
                    <span>成交件数</span>
                    <b>{fmt(current.metric)}</b>
                  </div>
                )}
                {current.conversion && (
                  <div className="rankKV">
                    <span>转化率</span>
                    <b>{fmt(current.conversion)}</b>
                  </div>
                )}
                <More click={() => detail(current.id)}>单品档案</More>
              </div>
              <div>
                {top.slice(0, 4).map((x, i) => (
                  <button
                    className={'liveLine ' + (current === x ? 'chosen' : '')}
                    key={x.id}
                    onClick={() => (current === x ? detail(x.id) : setFocus(i))}
                  >
                    <small>{x.rank}</small>
                    <span>
                      <b>{x.title}</b>
                      <small>{x.shop}</small>
                    </span>
                    <b>{fmt(x.metric)}</b>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            none
          )}
        </Card>
        <Card
          title="搜索需求"
          action={<Switch list={wordPlatforms} n={wordTab} set={setWord} />}
          foot={
            tday +
            ' · ' +
            (wordTab ? '搜索人数' : '搜索人气') +
            '区间（鼠标悬浮看转化率）'
          }
          more="关键词管理"
          go={useTerm}
        >
          {topTerms.length ? (
            <>
              <div className="liveRangeKey">
                <small>{tday} · {wordTab ? '搜索人数区间' : '搜索人气区间'}</small>
                <span className="mKey">
                  <i /> 下限 <i /> 至上限
                </span>
              </div>
              <div className="liveDemandRows">
                {topTerms.map((t) => {
                  const [lo, hi] = parseRange(t.metric)
                  const loPct = (100 * lo) / termMax
                  const spanPct = Math.max(0, (100 * (hi - lo)) / termMax)
                  return (
                    <button
                      className="liveLine liveDemandRow"
                      key={t.term}
                      title={t.term + ' · ' + fmt(t.metric) + (t.conversion ? ' · 转化率 ' + fmt(t.conversion) : '')}
                      onClick={termLink(t.term)}
                    >
                      <span className="demandTerm">{t.term}</span>
                      <span className="demandTrack">
                        <i style={{ width: loPct + '%' }} />
                        <em style={{ width: spanPct + '%' }} />
                      </span>
                      <b>{fmt(t.metric)}</b>
                    </button>
                  )
                })}
              </div>
            </>
          ) : (
            none
          )}
        </Card>
      </div>

      <div className="marketExtra">
        <Card
          title="标题卖点"
          action={<small>{d.positions.length} 款</small>}
          foot={obs + ' · 商品标题提及，点击带词筛选排名'}
          more="查看商品"
          go={pos}
        >
          {d.positions.length
            ? highlights.slice(0, 4).map((x) => (
                <button className="liveLine" key={x.t} onClick={posWithQuery(x.t)}>
                  {x.t}
                  <span className="liveTrack">
                    <i style={{ width: (100 * x.n) / d.positions.length + '%' }} />
                  </span>
                  <b>{x.n} 款</b>
                </button>
              ))
            : none}
        </Card>
        <Card
          title="跨平台同词"
          action={<small>转化率</small>}
          foot="淘天支付 / 抖音点击成交"
          more={common.length + ' 组'}
          go={useTerm}
        >
          {common.length ? (
            <>
              <small className="liveMatrix">
                <span>搜索词</span>
                <span>淘天</span>
                <span>抖音</span>
              </small>
              {common.slice(0, 4).map((x) => (
                <button className="liveLine liveMatrix" key={x.term} onClick={termLink(x.term)}>
                  <span>{x.term}</span>
                  <b>{fmt(x.conversion)}</b>
                  <b>{fmt(find('抖音', x.term)?.conversion)}</b>
                </button>
              ))}
            </>
          ) : (
            none
          )}
        </Card>
        <Card
          title="评价原声"
          action={
            <div className="voiceHeadActions">
              {voiceTopicFilter && (
                <button
                  type="button"
                  className="topicChipClear"
                  onClick={() => setVoiceTopicFilter(null)}
                >
                  {voiceTopicFilter} ×
                </button>
              )}
              <Switch list={['全部', '差评', '好评']} n={voice} set={setVoice} />
            </div>
          }
          foot={obs + ' 收录 · 发布日期见原文'}
          more="商品档案"
          go={lib}
        >
          {filteredVoices.length
            ? filteredVoices.slice(0, 3).map((x, i) => (
                <button
                  key={i}
                  title={x.body}
                  className="liveLine quote"
                  onClick={() => detail(x.id, 'review')}
                >
                  <em className={voiceClass(x.tag)}>{x.tag || '未判定'}</em>
                  <span>
                    <b className="quoteBody">{x.body}</b>
                    <small>
                      {x.shop} · {x.spec || x.title}
                    </small>
                  </span>
                </button>
              ))
            : none}
        </Card>
        <Card
          title="采集进度"
          action={<More click={() => info()}>任务明细</More>}
          foot={'分批异常 ' + gaps.length + ' 项 · 分母按当前计划'}
          more="记录"
          go={history}
        >
          <small className="liveMatrix">
            <span>入口</span>
            <span>词任务完成</span>
            <span>回查命中</span>
          </small>
          {d.plan.map((x) => {
            const count = (kind: string) =>
              d.work.filter((w) => w.platform === x.platform && w.kind === kind && w.state === 'ok')
                .length
            return (
              <button className="liveLine liveMatrix" key={x.platform} onClick={() => info()}>
                <span>{x.platform}</span>
                <b>
                  {x.done} / {x.core + x.rotation}
                </b>
                <b>
                  {count('watch')} /{' '}
                  {
                    d.watch.filter(
                      (r) =>
                        (['淘宝', '天猫'].includes(r.platform) ? '淘天' : r.platform) === x.platform,
                    ).length
                  }
                </b>
              </button>
            )
          })}
        </Card>
      </div>
      <div className="marketBottom">
        <strong>当前资料库</strong>
        <button onClick={go('keywords')}>
          启用词 <b>{d.distinct} 个</b>
        </button>
        <button onClick={lib}>
          固定竞品 <b>{d.watch.length} 款</b>
        </button>
        <button onClick={() => info()}>
          图片归档{' '}
          <b>
            {d.media.stored} / {d.media.total}
          </b>
        </button>
        <button onClick={() => info()}>
          已覆盖 <b>{d.media.covered} 款</b>
        </button>
        <button onClick={() => info('failed')}>
          图片未成功 <b className={d.media.failed > 0 ? 'warn' : ''}>{d.media.failed} 条</b>
        </button>
      </div>
    </>
  )
}
export default function LiveMarket({
  data: d,
  fallbackFrom,
  refresh,
  selectDay,
}: {
  data?: LiveData
  fallbackFrom?: string | null
  refresh: () => void
  selectDay: (x: string) => void
}) {
  const nav = useNavigate()
  const [open, setOpen] = useState(false),
    [drawerFocus, setDrawerFocus] = useState<'all' | 'failed'>('all'),
    [item, set] = useState<Entry>(),
    [initialTab, setTab] = useState('records'),
    [journalVer, bumpJournal] = useState(0),
    reqRef = useRef(0),
    { message } = App.useApp()
  async function detail(id: number, tab = 'records') {
    const seq = ++reqRef.current
    setTab(tab)
    try {
      const entry = await request<Entry>('/item/' + id)
      if (seq !== reqRef.current) return
      set(entry)
      setOpen(true)
    } catch {
      if (seq === reqRef.current) message.error('商品读取失败，请刷新')
    }
  }
  async function saveNote(row: Entry, note: string) {
    try {
      const updated = await request<Entry>('/products/' + row.id, 'PATCH', {
        note,
        version: row.version,
      })
      set((prev) => (prev && prev.id === row.id ? { ...prev, ...updated } : prev))
      bumpJournal((x) => x + 1)
      message.success('备注已保存')
    } catch (e) {
      message.error((e as Error).message)
    }
  }
  function info(focus?: 'failed') {
    set(undefined)
    setDrawerFocus(focus === 'failed' ? 'failed' : 'all')
    setOpen(true)
  }
  function save() {
    if (!d) return
    const a = document.createElement('a')
    a.download = '行业实采-' + d.day + '.json'
    a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }))
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }
  const categories = d?.categories || []
  const currentCat = categories.find((c) => c.name === d?.category)
  return (
    <div className="workspace market live">
      <div className="mToolbar">
        <h1>行业总览</h1>
        {categories.length > 1 && currentCat ? (
          <Select
            aria-label="切换行业品类"
            size="small"
            style={{ minWidth: 148 }}
            value={currentCat.id}
            options={categories.map((c) => ({ value: c.id, label: c.name }))}
            onChange={(id) => {
              if (id !== currentCat.id) nav('/industry?view=products&category=' + id)
            }}
          />
        ) : (
          <span>{d?.category || '沐浴桶 / 沐浴盆'}</span>
        )}
        {d ? (
          <Select
            style={{ width: '10.6em', minWidth: 156 }}
            size="small"
            aria-label="业务日"
            value={d.day}
            onChange={selectDay}
            options={d.dates.map((value) => ({ value, label: value + ' 日榜' }))}
          />
        ) : (
          <LoadingStatus text="正在读取实采库" />
        )}
        {d && <small>{md(d.observed)} 观察快照</small>}
        {d && fallbackFrom && fallbackFrom !== d.day && (
          <span className="liveFallbackPill" role="status">
            <Clock3 size={13} />
            {md(fallbackFrom)} 未采集，已展示最新有数日
            <button type="button" onClick={() => nav('/industry?view=history')}>
              采集进度
            </button>
            <button type="button" onClick={() => selectDay(fallbackFrom)}>
              仍看 {md(fallbackFrom)}
            </button>
          </span>
        )}
        <div className="fill" />
        <small>淘宝 · 天猫 · 抖音 · 京东</small>
        <Refresh busy={!d} refresh={refresh} />
        <Button disabled={!d} onClick={() => info()} icon={<BookOpen size={14} />}>
          样本与口径
        </Button>
        <Button disabled={!d} onClick={save} icon={<ArrowDownToLine size={14} />}>
          导出数据
        </Button>
      </div>
      {!d ? (
        <BoardSkeleton industry />
      ) : (
        <Content
          d={d}
          fallbackFrom={fallbackFrom}
          selectDay={selectDay}
          detail={detail}
          info={info}
        />
      )}
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        size="min(92vw,920px)"
        title={
          item
            ? '竞品档案'
            : drawerFocus === 'failed'
              ? '图片未成功明细'
              : '数据来源与采集进度'
        }
        destroyOnHidden
      >
        {item ? (
          <Journal
            initialTab={initialTab}
            key={item.id}
            kind="products"
            row={item}
            version={journalVer}
            save={saveNote}
          />
        ) : drawerFocus === 'failed' && d ? (
          d.failed_media?.length ? (
            <>
              <p>
                当前图片已归档 {d.media.stored} / {d.media.total} 条（覆盖 {d.media.covered} 款），以下{' '}
                {d.failed_media.length} 条尝试拉取未成功。点击商品标题可打开竞品档案核对图片与来源：
              </p>
              {d.failed_media.map((f, i) => (
                <div key={f.id + '-' + i} style={{ borderTop: '1px solid #e8edf0', padding: '10px 0' }}>
                  <Space wrap>
                    <Tag>{f.platform}</Tag>
                    <Button
                      type="link"
                      size="small"
                      style={{ padding: 0 }}
                      onClick={() => detail(f.id, 'specs')}
                    >
                      {f.title}
                    </Button>
                    <small style={{ color: '#5c7182' }}>
                      {f.shop} · {f.purpose} · 尝试 {f.attempts} 次
                    </small>
                  </Space>
                  {f.reason && <div style={{ color: '#9c3a20', fontSize: 12 }}>{f.reason}</div>}
                </div>
              ))}
            </>
          ) : (
            <p>当前无未成功图片。</p>
          )
        ) : (
          d && (
            <>
              <h3>报表与观察日期</h3>
              <p>
                {d.day}{' '}
                为抖音罗盘、淘天生意参谋业务日。抖音取卫浴用具类目下的检索结果，淘天取沐浴桶类目榜。不同平台的转化率分别展示，不合并计算。
              </p>
              <p>
                {d.observed}{' '}
                为搜索、价格、评价的观察日。列表按商品号取最近一次可见记录，位置含推广。京东无昨日成交日报。评价只代表可见样本，按商品、规格和正文去重，未标明的评价不推断情绪。
              </p>
              <h3>采集计划与资料库</h3>
              <p>
                看板服务运行期间，每日 10:00 起按批次执行。暂停、恢复和任务明细请前往{' '}
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0 }}
                  onClick={() => {
                    setOpen(false)
                    nav('/industry?view=history')
                  }}
                >
                  采集记录
                </Button>{' '}
                集中查看。
              </p>
              {d.plan.map((x) => (
                <p key={x.platform}>
                  {x.platform}　每日 {x.core} 词 · 每 3 日轮采 {x.total - x.core} 词
                </p>
              ))}
              <p>
                图片已归档 {d.media.stored} / {d.media.total} 条（覆盖 {d.media.covered} 款），失败{' '}
                {d.media.failed} 条。
              </p>
              {!!d.failed_media?.length && (
                <>
                  <h3>图片未成功明细 · {d.failed_media.length} 条</h3>
                  {d.failed_media.map((f, i) => (
                    <div key={f.id + '-' + i} style={{ borderTop: '1px solid #e8edf0', padding: '10px 0' }}>
                      <Space wrap>
                        <Tag>{f.platform}</Tag>
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: 0 }}
                          onClick={() => detail(f.id, 'specs')}
                        >
                          {f.title}
                        </Button>
                        <small style={{ color: '#5c7182' }}>
                          {f.shop} · {f.purpose} · 尝试 {f.attempts} 次
                        </small>
                      </Space>
                      {f.reason && <div style={{ color: '#9c3a20', fontSize: 12 }}>{f.reason}</div>}
                    </div>
                  ))}
                </>
              )}
              <h3>分批任务 · {d.work.length} 项</h3>
              {d.work.map((x, i) => (
                <div key={i} style={{ borderTop: '1px solid #e8edf0', padding: '12px 0' }}>
                  <Space>
                    <Tag>{x.platform}</Tag>
                    {status[x.state]}　{x.title}
                  </Space>
                  <div>{x.message}</div>
                </div>
              ))}
            </>
          )
        )}
      </Drawer>
    </div>
  )
}
