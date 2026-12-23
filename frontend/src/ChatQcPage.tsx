import { useSearchParams } from 'react-router-dom'
import { Fragment, useReducer, useRef, useEffect, useMemo, useState } from 'react'
import {
  App as AntdApp,
  Button,
  Empty,
  Input,
  Segmented,
  Select,
  Drawer,
  Popover,
  Spin,
  Switch,
  Tooltip,
} from 'antd'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock,
  Copy,
  MessageSquareText,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
  Headphones,
  UserRound,
  Flag,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChartColumn,
  Search,
  SlidersHorizontal,
  ArrowRight,
  ArrowLeft,
  Crosshair,
  Quote,
  Check,
} from 'lucide-react'
import { Chart } from './Charts'
import { Logo } from './ui'
import { readCsrfToken, redirectToLogin, useAuth, effectiveAppRole } from './auth'
import './chatQc.css'

interface ChatOverview {
  total_conversations: number
  total_messages: number
  analyzed_count: number
  risk_count: number
  risk_counts: Record<string, number>
  review_counts: Record<string, number>
  top_tags: { tag: string; count: number }[]
  shops: {
    shop_key: string
    shop_name: string
    platform: string
    conversations: number
    risk_count: number
    p0_count: number
  }[]
  agents: { agent_nick: string; conversations: number; risk_count: number; p0_count: number }[]
  available_days: string[]
  available_shops: { shop_key: string; shop_name: string; platform: string }[]
  ai_configured: boolean
}

interface ChatIssueItem {
  id: string
  shop_key: string
  shop_name: string
  platform: string
  business_day: string
  conversation_id: string
  buyer_nick: string
  agent_nicks: string[]
  message_count: number
  started_at: string
  ended_at: string
  risk_level: string | null
  issue_tags: string[]
  summary: string | null
  why_problem: string | null
  agent_mistakes: string | null
  recommended_reply: string | null
  rectification_action: string | null
  preview?: string
  buyer_quote: string | null
  agent_quote: string | null
  evidence_msg_ids: string[]
  engine: string | null
  review_status: string | null
  review_note: string | null
}

interface CleanedMessage {
  msg_id: string
  send_time: string
  sender: string
  role: string
  text: string
  image_urls: string[]
  is_noise: boolean
  is_quick_reply: boolean
}

interface ChatSessionDetail extends ChatIssueItem {
  cleaned_messages: CleanedMessage[]
  effective_count: number
  buyer_count: number
  agent_count: number
  robot_count: number
  tail_unanswered: boolean
  analysis: {
    risk_level: string
    issue_tags: string[]
    summary: string
    why_problem: string
    agent_mistakes: string
    recommended_reply: string
    rectification_action: string
    buyer_quote: string
    agent_quote: string
    evidence_msg_ids: string[]
    engine: string
    review_status: string
    review_note: string
  } | null
}

const RISK_LABEL: Record<string, string> = {
  P0: 'P0 严重',
  P1: 'P1 高风险',
  P2: 'P2 关注',
  ok: '正常',
}

const REVIEW_META: Record<string, { label: string; color: string }> = {
  pending: { label: '待复核', color: 'default' },
  confirmed: { label: '已确认', color: 'error' },
  false_positive: { label: '误判', color: 'default' },
  resolved: { label: '已整改', color: 'success' },
}

const PLATFORM_LABEL: Record<string, string> = {
  tmall: '天猫',
  taobao: '淘宝',
  pdd: '拼多多',
  douyin: '抖音',
  jd: '京东',
}

const TIP = {
  confine: true,
  renderMode: 'richText',
  backgroundColor: '#17323c',
  textStyle: { color: '#fff', fontSize: 12 },
  transitionDuration: 0,
}

async function chatApi<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  }
  if (options.method && options.method !== 'GET') {
    headers['Content-Type'] = 'application/json'
    const csrf = readCsrfToken('shop_monitor')
    if (csrf) headers['X-CSRFToken'] = csrf
  }
  const res = await fetch('/api/' + url, { ...options, headers })
  if (res.status === 401) {
    redirectToLogin()
    throw new Error('登录状态已过期')
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(typeof body?.detail === 'string' ? body.detail : `请求失败 ${res.status}`)
  }
  return res.json()
}

const ALL = { onlyRisk: false, riskLevel: '', reviewStatus: '', activeTag: '' }
function rowsPerPage() {
  const height = window.innerHeight
  return height < 780 ? 5 : height < 940 ? 6 : height < 1150 ? 7 : height < 1330 ? 8 : 9
}
const timeOf = (s: string) => s?.slice(11, 19) || '—'
const shortName = (s: string) => s?.split(/[:：]/).pop() || '未归属'
const agentName = (x: ChatIssueItem) => x.agent_nicks.map(shortName).join('、') || '未归属'
const buyer = (x: ChatIssueItem) => x.buyer_nick || '匿名买家'
const risky = (x: ChatIssueItem) => !!x.risk_level && x.risk_level !== 'ok'
const orderPattern = /\b(?:\d{6}-\d{10,22}|\d{15,24})\b/g
function previewText(text: string) {
  return text.replace(orderPattern, '[订单号]').replace(/\s+/g, ' ')
}
function grouped(messages: CleanedMessage[], evidence: Set<string>) {
  const groups: CleanedMessage[][] = []
  for (const m of messages) {
    const group = groups.at(-1),
      prev = group?.at(-1)
    if (
      group &&
      prev &&
      (m.role === 'agent' || m.role === 'robot') &&
      m.role === prev.role &&
      m.sender === prev.sender &&
      !m.is_noise &&
      !prev.is_noise &&
      m.text &&
      m.text === prev.text &&
      !m.image_urls?.length &&
      !prev.image_urls?.length &&
      !evidence.has(m.msg_id) &&
      !evidence.has(prev.msg_id) &&
      m.send_time.slice(0, 10) === prev.send_time.slice(0, 10) &&
      Date.parse(m.send_time) - Date.parse(prev.send_time) <= 300000
    )
      group.push(m)
    else groups.push([m])
  }
  return groups
}
function MessageContent({ text, important }: { text: string; important: boolean }) {
  const [open, setOpen] = useState(false)
  const parts = text.split(
    /(订单号\s*[:：]?\s*(?:\d{6}-\d{10,22}|\d{15,24})(?:[、,，\s]+(?:\d{6}-\d{10,22}|\d{15,24}))*(?:等\s*\d+\s*(?:单|笔))?)/g,
  )
  return (
    <>
      {parts.map((part, index) => {
        if (index % 2) {
          const ids = part.match(orderPattern) || []
          return (
            <div key={index}>
              <button className="qcLink" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? '收起订单号' : '查看原文中的 ' + ids.length + ' 个订单号'}
                {open ? <ChevronUp /> : <ChevronRight />}
              </button>
              {open && <div className="qcOrders">{part}</div>}
            </div>
          )
        }
        if (!important) return part
        return part
          .split(/(发票[^。！!（(]{0,40}未?开票|投诉|差评|申请介入|退款|举报|一直没回复|漏发)/g)
          .map((chunk, i) => (i % 2 ? <mark key={index + '-' + i}>{chunk}</mark> : chunk))
      })}
    </>
  )
}
function separator(prev: CleanedMessage | undefined, m: CleanedMessage) {
  if (!prev || prev.send_time?.slice(0, 10) !== m.send_time?.slice(0, 10))
    return <div className="qcSep">{m.send_time?.slice(0, 10)}</div>
  const mins = Math.floor((Date.parse(m.send_time) - Date.parse(prev.send_time)) / 60000)
  if (mins >= 30)
    return (
      <div className="qcSep">
        <Clock />
        {'间隔 ' +
          (mins >= 60 ? Math.floor(mins / 60) + ' 小时 ' : '') +
          (mins % 60 ? (mins % 60) + ' 分钟' : '')}
      </div>
    )
  return null
}

export default function ChatQcPage() {
  const { message } = AntdApp.useApp()
  const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', {
    timeZone: 'Asia/Shanghai',
  })
  const { user } = useAuth()
  const writable = !user || effectiveAppRole(user, 'shop_monitor') !== 'viewer'
  const [params] = useSearchParams()
  const requestedDay = params.get('day') || ''
  const [day, setDay] = useState(/^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : '')
  const [shopKey, setShopKey] = useState(params.get('shop') || '')
  const [filter, setFilter] = useState(ALL)
  const { riskLevel, reviewStatus, activeTag, onlyRisk } = filter
  const [chartTopTab, setChartTopTab] = useState<'ring' | 'tags'>('ring')
  const [rankMode, setRankMode] = useState<'agent' | 'shop'>('agent')
  const [stats, setStats] = useState(false)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(rowsPerPage)
  const firstScope = useRef(!day)
  const [revision, refresh] = useReducer((x) => x + 1, 0)
  const [overview, setOverview] = useState<ChatOverview | null>(null)
  const [issues, setIssues] = useState<ChatIssueItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [selectedId, select] = useState(params.get('session') || '')
  const [detail, setDetail] = useState<ChatSessionDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [showNoise, setShowNoise] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [showFilter, setShowFilter] = useState(false)
  const [focusMsg, setFocusMsg] = useState('')
  const [expandedGroups, setGroups] = useState<Set<string>>(new Set())
  const transcript = useRef<HTMLDivElement>(null)
  const queue = useRef<HTMLDivElement>(null)
  const edge = useRef<'first' | 'last' | ''>('')
  useEffect(() => {
    const resize = () => {
      const count = rowsPerPage()
      if (count !== pageSize) {
        const index = Math.max(
          0,
          issues.findIndex((x) => x.id === selectedId),
        )
        setPage(Math.floor((page * pageSize + index) / count))
        setPageSize(count)
      }
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [pageSize, page, selectedId, issues])
  const locked = !!busy
  const current = detail?.id === selectedId ? detail : null
  const analysis = current?.analysis
  const reviewNote = drafts[selectedId] ?? analysis?.review_note ?? ''
  const changeFilter = (f: typeof ALL) => {
    setFilter(f)
    setPage(0)
    setShowFilter(false)
    select('')
    edge.current = 'first'
  }
  function resetScope() {
    changeFilter(ALL)
    setSearch('')
    setQuery('')
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (search.trim() !== query) {
        setPage(0)
        setQuery(search.trim())
        edge.current = 'first'
      }
    }, 240)
    return () => clearTimeout(timer)
  }, [search, query])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const scope = new URLSearchParams()
    if (day) scope.set('day', day)
    if (shopKey) scope.set('shop_key', shopKey)
    const params = new URLSearchParams(scope)
    params.set('only_risk', String(onlyRisk))
    params.set('limit', String(pageSize))
    params.set('offset', String(page * pageSize))
    if (query) params.set('q', query)
    if (riskLevel) params.set('risk_level', riskLevel)
    if (reviewStatus) params.set('review_status', reviewStatus)
    if (activeTag) params.set('tag', activeTag)
    setLoading(true)
    setListError('')
    Promise.all([
      chatApi<ChatOverview>('chats/overview?' + scope, { signal }),
      chatApi<{ total: number; items: ChatIssueItem[] }>('chats/issues?' + params, { signal }),
    ])
      .then(([ov, ls]) => {
        if (signal.aborted) return
        if (firstScope.current) {
          firstScope.current = false
          if (ov.available_days.includes(yesterday)) {
            setDay(yesterday)
            return
          }
        }
        if (page > 0 && !ls.items.length) {
          setPage(Math.max(0, Math.ceil(ls.total / pageSize) - 1))
          return
        }
        setOverview(ov)
        setIssues(ls.items)
        setTotal(ls.total)
        const pick = edge.current
        select((previous) =>
          !pick && ls.items.some((x) => x.id === previous)
            ? previous
            : (pick === 'last' ? ls.items.at(-1) : ls.items[0])?.id || '',
        )
        edge.current = ''
        if (pick) queue.current?.scrollTo(0, 0)
      })
      .catch((e) => {
        if (!signal.aborted) {
          setListError(e.message)
          setIssues([])
          setTotal(0)
          setOverview(null)
          select('')
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [day, shopKey, query, riskLevel, reviewStatus, onlyRisk, activeTag, page, pageSize, revision])
  useEffect(() => {
    setDetail(null)
    setDetailError('')
    setFocusMsg('')
    setGroups(new Set())
    if (!selectedId) return
    const controller = new AbortController()
    chatApi<ChatSessionDetail>('chats/sessions/' + encodeURIComponent(selectedId), {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setDetail(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setDetailError(e.message)
      })
    return () => controller.abort()
  }, [selectedId, revision])
  useEffect(() => {
    transcript.current?.scrollTo(0, 0)
    queue.current
      ?.querySelector<HTMLElement>('[aria-current=true]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [current?.id])
  const write = async (action: string) => {
    if (locked || !writable || loading) return
    const batch = action === 'analyze',
      ai = action === 'ai'
    if (!batch && !current) return
    const url = batch
      ? 'chats/analyze'
      : 'chats/sessions/' + encodeURIComponent(selectedId) + (ai ? '/ai-analyze' : '/review')
    const body = batch
      ? { day: day || null, shop_key: shopKey || null, preserve_ai: true }
      : ai
        ? {}
        : { status: action, note: reviewNote }
    setBusy(action)
    try {
      const data = await chatApi<{ scanned: number; risk_count: number }>(url, {
        method: 'POST',
        body: JSON.stringify(body),
      })
      if (!batch && !ai)
        setDrafts((prev) => {
          const next = { ...prev }
          delete next[selectedId]
          return next
        })
      message.success(
        batch
          ? '已分析 ' + data.scanned + ' 通会话，发现 ' + data.risk_count + ' 通风险会话'
          : ai
            ? 'AI 精析已更新'
            : '复核结果已保存',
      )
      refresh()
    } catch (error) {
      message.error((error as Error).message)
    } finally {
      setBusy('')
    }
  }
  async function copyScript(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      message.success('已复制建议话术')
    } catch {
      message.info('请选中话术后手动复制')
    }
  }
  const rc = overview?.risk_counts || { P0: 0, P1: 0, P2: 0, ok: 0 }
  const ringEntries = useMemo(
    () => [
      { key: 'P0', name: 'P0 严重', value: rc.P0 || 0, color: '#c3482a' },
      { key: 'P1', name: 'P1 高风险', value: rc.P1 || 0, color: '#d98a2b' },
      { key: 'P2', name: 'P2 关注', value: rc.P2 || 0, color: '#4585c5' },
      { key: 'ok', name: '正常会话', value: rc.ok || 0, color: '#067d7a' },
    ],
    [rc.P0, rc.P1, rc.P2, rc.ok],
  )

  const ringOption = useMemo(
    () => ({
      tooltip: { ...TIP, trigger: 'item', formatter: '{b}：{c} 通 ({d}%)' },
      series: [
        {
          type: 'pie',
          radius: ['66%', '92%'],
          center: ['50%', '50%'],
          label: { show: false },
          itemStyle: { borderColor: '#fff', borderWidth: 2 },
          emphasis: { scale: true, scaleSize: 3 },
          data: ringEntries.map((e) => ({
            name: e.name,
            value: e.value,
            itemStyle: { color: e.color },
          })),
        },
      ],
    }),
    [ringEntries],
  )

  const reversedTags = useMemo(() => (overview?.top_tags || []).slice(0, 6).reverse(), [overview])
  const tagsOption = useMemo(
    () => ({
      tooltip: { ...TIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 96, right: 28, top: 8, bottom: 18 },
      xAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: { fontSize: 10, color: '#596471' },
        splitLine: { lineStyle: { type: 'dashed', color: '#e8eef1' } },
      },
      yAxis: {
        type: 'category',
        data: reversedTags.map((t) => t.tag),
        axisLine: { lineStyle: { color: '#d5e1e5' } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: '#1d2530', width: 88, overflow: 'truncate' },
      },
      series: [
        {
          name: '命中会话',
          type: 'bar',
          barMaxWidth: 14,
          data: reversedTags.map((t) => ({
            value: t.count,
            itemStyle: {
              color: t.tag === activeTag ? '#c3482a' : '#067d7a',
              borderRadius: [0, 4, 4, 0],
            },
          })),
          label: { show: true, position: 'right', fontSize: 11, color: '#1d2530' },
        },
      ],
    }),
    [reversedTags, activeTag],
  )

  const rankOption = useMemo(() => {
    const rows =
      rankMode === 'agent'
        ? (overview?.agents || []).slice(0, 6).map((a) => ({
            name: a.agent_nick.includes(':')
              ? a.agent_nick.split(':').pop() || a.agent_nick
              : a.agent_nick,
            ok: Math.max(0, a.conversations - a.risk_count),
            risk: Math.max(0, a.risk_count - a.p0_count),
            p0: a.p0_count,
          }))
        : (overview?.shops || []).slice(0, 6).map((s) => ({
            name: s.shop_name,
            ok: Math.max(0, s.conversations - s.risk_count),
            risk: Math.max(0, s.risk_count - s.p0_count),
            p0: s.p0_count,
          }))
    const ordered = rows.slice().reverse()
    return {
      tooltip: { ...TIP, trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 76, right: 16, top: 8, bottom: 18 },
      xAxis: {
        type: 'value',
        minInterval: 1,
        axisLabel: { fontSize: 10, color: '#596471' },
        splitLine: { lineStyle: { type: 'dashed', color: '#e8eef1' } },
      },
      yAxis: {
        type: 'category',
        data: ordered.map((r) => r.name),
        axisLine: { lineStyle: { color: '#d5e1e5' } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11, color: '#1d2530', width: 70, overflow: 'truncate' },
      },
      series: [
        {
          name: 'P0 严重',
          type: 'bar',
          stack: 'all',
          barMaxWidth: 13,
          itemStyle: { color: '#c3482a' },
          data: ordered.map((r) => r.p0),
        },
        {
          name: '一般风险',
          type: 'bar',
          stack: 'all',
          barMaxWidth: 13,
          itemStyle: { color: '#d98a2b' },
          data: ordered.map((r) => r.risk),
        },
        {
          name: '正常会话',
          type: 'bar',
          stack: 'all',
          barMaxWidth: 13,
          itemStyle: { color: '#cfe4e4', borderRadius: [0, 4, 4, 0] },
          data: ordered.map((r) => r.ok),
        },
      ],
    }
  }, [overview, rankMode])

  const riskRate =
    overview && overview.analyzed_count > 0
      ? ((overview.risk_count / overview.analyzed_count) * 100).toFixed(1) + '%'
      : '0.0%'
  const p01Count = (rc.P0 || 0) + (rc.P1 || 0)
  const pickRiskKey = (key: string) => {
    changeFilter({ ...ALL, riskLevel: key })
    setStats(false)
  }
  const pickTag = (tag: string) => {
    changeFilter({ ...ALL, onlyRisk: true, activeTag: tag })
    setStats(false)
  }
  const records = current?.cleaned_messages || []
  const hits = new Set(analysis?.evidence_msg_ids || [])
  const matched = records.filter((m) => hits.has(m.msg_id))
  const visible = records.filter((m) => showNoise || !m.is_noise || hits.has(m.msg_id))
  const groups = grouped(visible, hits)
  const evidence = matched.map((m) => ({
    m,
    label:
      (m.role === 'buyer' ? '买家原话 · ' : m.role === 'agent' ? '客服原话 · ' : '') +
      (previewText(m.text).split(/订单号/)[0] || '查看命中消息'),
  }))
  const reply =
    matched[0]?.role === 'buyer'
      ? records.slice(records.indexOf(matched[0]) + 1).find((m) => m.role === 'agent' && !m.is_noise)
      : undefined
  if (reply && !hits.has(reply.msg_id))
    evidence.push({ m: reply, label: '客服回应 · ' + previewText(reply.text) })
  const locate = (id: string) => {
    const node = Array.from(transcript.current?.querySelectorAll<HTMLElement>('[data-msg]') || []).find(
      (x) => x.dataset.msg === id,
    )
    node?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFocusMsg(id)
  }
  const position = issues.findIndex((x) => x.id === selectedId)
  const index = page * pageSize + position
  const canNext = index >= 0 && index + 1 < total
  const nextRisk = issues[position + 1]
    ? risky(issues[position + 1])
    : onlyRisk ||
      (!query && !riskLevel && !activeTag && !reviewStatus && index + 1 < (overview?.risk_count || 0))
  const flip = (n: number, last = false) => {
    edge.current = last ? 'last' : 'first'
    setPage(n)
  }
  const step = (delta: number) => {
    const next = issues[position + delta]
    if (next) select(next.id)
    else flip(page + delta, delta < 0)
  }
  const rv = overview?.review_counts
  const tab =
    reviewStatus === 'pending'
      ? 'pending'
      : onlyRisk || (riskLevel && riskLevel !== 'ok')
        ? 'risk'
        : 'all'
  const tabs = [
    ['all', '全部', overview?.total_conversations],
    ['risk', '风险', overview?.risk_count],
    ['pending', '待复核', rv?.pending],
  ] as const
  const filterLabel = [
    riskLevel === 'high' ? 'P0 / P1' : RISK_LABEL[riskLevel],
    reviewStatus !== 'pending' && REVIEW_META[reviewStatus]?.label,
    activeTag,
  ]
    .filter(Boolean)
    .join(' · ')
  const metrics = [
    {
      label: '已采集会话',
      value: overview?.total_conversations,
      note: (overview?.total_messages ?? 0) + ' 条消息',
      icon: MessageSquareText,
      filter: ALL,
    },
    {
      label: '风险会话',
      value: overview?.risk_count,
      note: '占比 ' + riskRate,
      icon: AlertTriangle,
      filter: { ...ALL, onlyRisk: true },
    },
    {
      label: '高危会话',
      value: p01Count,
      note: 'P0 ' + (rc.P0 || 0) + ' · P1 ' + (rc.P1 || 0),
      icon: ShieldAlert,
      filter: { ...ALL, riskLevel: 'high', onlyRisk: true },
    },
    {
      label: '待复核',
      value: rv?.pending,
      note: '已确认 ' + (rv?.confirmed || 0),
      icon: Clock,
      filter: { ...ALL, onlyRisk: true, reviewStatus: 'pending' },
    },
    {
      label: '已整改',
      value: rv?.resolved,
      note: '误判 ' + (rv?.false_positive || 0),
      icon: CheckCircle2,
      filter: { ...ALL, reviewStatus: 'resolved' },
    },
  ]
  const allDays = overview?.available_days || []
  const currentDay = day
  const msgNode = (m: CleanedMessage) => {
    const important = hits.has(m.msg_id)
    if (m.is_noise && !important)
      return (
        <div key={m.msg_id} className="qcNoise">
          {timeOf(m.send_time)}　{m.text}
        </div>
      )
    const right = m.role === 'agent' || m.role === 'robot'
    const Person = m.role === 'robot' ? Bot : right ? Headphones : UserRound
    const name = right
      ? (m.role === 'robot' ? '机器人' : '客服') +
        ' ' +
        shortName(m.sender || current?.agent_nicks[0] || '')
      : m.role === 'buyer'
        ? '买家 ' + (current ? buyer(current) : '')
        : '其他消息'
    return (
      <article
        key={m.msg_id}
        data-msg={m.msg_id}
        className={
          'qcMessage' +
          (right ? ' right' : '') +
          (important ? ' important' : '') +
          (focusMsg === m.msg_id ? ' located' : '')
        }
      >
        <span className="qcAvatar">
          <Person />
        </span>
        <div className="qcMsgBody">
          <div className="qcWho">
            <b>{name}</b>
            <time>{timeOf(m.send_time)}</time>
            {m.is_quick_reply && <small>快捷</small>}
          </div>
          <div className="qcBubble">
            {important && (
              <strong>
                <Flag size={14} fill="currentColor" />
                关键证据
              </strong>
            )}
            <MessageContent text={m.text} important={important} />
          </div>
        </div>
      </article>
    )
  }
  const status = analysis?.review_status ?? 'pending'
  const risk = analysis?.risk_level || ''
  const problem = risk && risk !== 'ok'
  const issueTitle =
    analysis?.engine === 'rules' &&
    problem &&
    analysis?.buyer_quote?.includes('发票') &&
    analysis.buyer_quote.includes('投诉')
      ? '发票延迟引发投诉'
      : analysis?.summary
  const fallback = detailError ? (
    <div className="qcFallback">
      {detailError}
      <Button onClick={refresh}>重新加载</Button>
    </div>
  ) : selectedId || loading ? (
    <div className="qcFallback">
      <Spin />
    </div>
  ) : (
    <div className="qcFallback">
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无选中会话" />
    </div>
  )
  return (
    <>
      <div className="title qcToolbar">
          <h1>客服质检与复盘</h1>
          <span className="day">
            {currentDay === yesterday ? '昨日' : currentDay ? '日报' : '全部日期'} ·{' '}
            {shopKey ? 1 : (overview?.shops.length ?? 0)} 家店
          </span>
          <div className="spacer" />
          <Select
            aria-label="业务日期"
            disabled={locked}
            value={day}
            onChange={(v) => {
              setDay(v)
              resetScope()
            }}
            options={[
              { value: '', label: '全部日期' },
              ...allDays.map((value) => ({ value, label: value })),
            ]}
          />
          <Select
            aria-label="店铺"
            disabled={locked}
            value={shopKey}
            popupMatchSelectWidth={false}
            onChange={(v) => {
              setShopKey(v)
              resetScope()
            }}
            options={[
              { value: '', label: '全部店铺' },
              ...(overview?.available_shops || []).map((s) => ({
                value: s.shop_key,
                label: (PLATFORM_LABEL[s.platform] || s.platform) + ' · ' + s.shop_name,
              })),
            ]}
          />
          <Button
            aria-label="刷新"
            disabled={locked}
            icon={<RefreshCw size={15} />}
            loading={loading}
            onClick={refresh}
          >
            <span className="qcRefreshText">刷新</span>
          </Button>
          <Button
            disabled={locked || !overview}
            icon={<ChartColumn size={16} />}
            onClick={() => setStats(true)}
          >
            质检统计
          </Button>
          <Button
            disabled={!writable || locked || loading || !overview?.total_conversations}
            loading={busy === 'analyze'}
            type="primary"
            icon={<Sparkles size={16} />}
            onClick={() => write('analyze')}
          >
            重新分析
          </Button>
        </div>
        <div className="workspace suite qcDesk">
          <div className="facts qcMetrics">
            {metrics.map(({ label, value, note, icon: Icon, filter: f }) => (
              <button
                key={label}
                disabled={locked}
                onClick={() => {
                  setSearch('')
                  setQuery('')
                  changeFilter(f)
                }}
              >
                <span>
                  <Icon />
                  {label}
                </span>
                <div>
                  <b>{overview ? (value ?? 0) : '—'}</b>
                  <small>{overview ? note : ''}</small>
                </div>
              </button>
            ))}
          </div>
          <div className="qcPanes">
            <section className="qcPanel qcList">
              <div className="qcHeading">
                <h2>会话列表</h2>
                <Popover
                  placement="bottomLeft"
                  trigger="click"
                  open={showFilter}
                  onOpenChange={setShowFilter}
                  content={
                    <div className="qcFilter">
                      <Select
                        aria-label="风险等级"
                        placeholder="风险等级"
                        allowClear
                        value={riskLevel || undefined}
                        options={[
                          ...Object.entries(RISK_LABEL).map(([value, label]) => ({ value, label })),
                          { label: 'P0 / P1 高危', value: 'high' },
                        ]}
                        onChange={(v) =>
                          changeFilter({
                            ...filter,
                            riskLevel: v || '',
                            onlyRisk: v === 'ok' ? false : onlyRisk,
                            reviewStatus: v === 'ok' && reviewStatus === 'pending' ? '' : reviewStatus,
                          })
                        }
                      />
                      <Select
                        aria-label="复核状态"
                        placeholder="复核状态"
                        allowClear
                        value={reviewStatus || undefined}
                        options={Object.entries(REVIEW_META).map(([value, r]) => ({
                          value,
                          label: r.label,
                        }))}
                        onChange={(v) =>
                          changeFilter({
                            ...filter,
                            reviewStatus: v || '',
                            onlyRisk: v === 'pending' || onlyRisk,
                            riskLevel: v === 'pending' && riskLevel === 'ok' ? '' : riskLevel,
                          })
                        }
                      />
                      <Select
                        aria-label="问题类型"
                        placeholder="问题类型"
                        allowClear
                        value={activeTag || undefined}
                        options={overview?.top_tags.map((t) => ({ label: t.tag, value: t.tag }))}
                        onChange={(v) => changeFilter({ ...filter, activeTag: v || '' })}
                      />
                      <Button onClick={resetScope}>清除筛选</Button>
                    </div>
                  }
                >
                  <Button
                    type="text"
                    disabled={locked}
                    aria-label="筛选会话"
                    icon={<SlidersHorizontal size={17} />}
                  />
                </Popover>
                <span>{total} 通</span>
              </div>
              <Input
                className="qcSearch"
                prefix={<Search size={16} />}
                placeholder="搜索买家、客服或关键词"
                allowClear
                maxLength={80}
                disabled={locked}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="qcTabs">
                {tabs.map(([key, label, n]) => (
                  <button
                    key={key}
                    aria-pressed={tab === key}
                    disabled={locked}
                    onClick={() =>
                      changeFilter({
                        ...ALL,
                        onlyRisk: key !== 'all',
                        reviewStatus: key === 'pending' ? 'pending' : '',
                      })
                    }
                  >
                    {label} {n ?? 0}
                  </button>
                ))}
              </div>
              {filterLabel && (
                <button className="qcClear" title="清除筛选" onClick={() => changeFilter(ALL)}>
                  {filterLabel}
                  <X size={14} />
                </button>
              )}
              <div
                className={'qcScroll qcQueue' + (issues.length === pageSize ? ' full' : '')}
                ref={queue}
              >
                {listError ? (
                  <div className="qcFallback">
                    {listError}
                    <Button onClick={refresh}>重试</Button>
                  </div>
                ) : loading && !issues.length ? (
                  <div className="qcFallback">
                    <Spin />
                  </div>
                ) : !issues.length ? (
                  <div className="qcFallback">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有符合条件的会话" />
                    <Button onClick={resetScope}>清除筛选</Button>
                  </div>
                ) : (
                  issues.map((x, i) => {
                    const text = previewText(
                      x.buyer_quote ||
                        x.preview ||
                        x.agent_quote ||
                        x.summary ||
                        x.message_count + ' 条消息',
                    )
                    const level = x.risk_level || ''
                    const rv =
                      x.review_status && x.review_status !== 'pending'
                        ? REVIEW_META[x.review_status]?.label
                        : null
                    return (
                      <Fragment key={x.id}>
                        {i > 0 && risky(issues[i - 1]) && !risky(x) && (
                          <div className="qcDivider">其他会话</div>
                        )}
                        <button
                          type="button"
                          className="qcRow"
                          aria-current={selectedId === x.id}
                          onClick={() => select(x.id)}
                          disabled={locked || loading}
                        >
                          <div className="qcShop">
                            <Logo name={PLATFORM_LABEL[x.platform] || x.platform} />
                            <b>{x.shop_name}</b>
                            <time title={x.ended_at}>
                              {!currentDay ? x.ended_at?.slice(5, 10) + ' ' : ''}
                              {x.ended_at?.slice(11, 16)}
                            </time>
                          </div>
                          <div className="qcMeta">
                            客服 {agentName(x)}　·　买家 {buyer(x)}
                          </div>
                          {(risky(x) || rv) && (
                            <div className="qcTags">
                              {risky(x) && (
                                <span className={'qcBadge ' + level}>{RISK_LABEL[level]}</span>
                              )}
                              {x.issue_tags[0] && <span className="qcTag">{x.issue_tags[0]}</span>}
                              {rv && <span className="qcTag">{rv}</span>}
                            </div>
                          )}
                          <div className="qcSnippet" title={text}>
                            {text}
                          </div>
                        </button>
                      </Fragment>
                    )
                  })
                )}
              </div>
              <div className="qcBottom qcPages">
                <Button
                  aria-label="上一页"
                  disabled={locked || loading || !page}
                  icon={<ChevronLeft size={17} />}
                  onClick={() => flip(page - 1)}
                />
                <span>
                  {total ? page * pageSize + 1 : 0} – {Math.min(total, (page + 1) * pageSize)} / {total}
                </span>
                <Button
                  aria-label="下一页"
                  disabled={locked || loading || (page + 1) * pageSize >= total}
                  icon={<ChevronRight size={17} />}
                  onClick={() => flip(page + 1)}
                />
              </div>
            </section>
            <section className="qcPanel qcChat">
              <div className="qcHeading">
                <h2>对话记录</h2>
                {current && <span className="qcCount">{current.effective_count} 条有效消息</span>}
                <div className="qcToggle">
                  显示系统消息
                  <Switch
                    size="small"
                    aria-label="显示系统消息"
                    checked={showNoise}
                    onChange={setShowNoise}
                  />
                </div>
              </div>
              {current ? (
                <>
                  <div className="qcChatInfo">
                    <span>
                      客服 {agentName(current)}　·　买家 {buyer(current)}
                    </span>
                    {!!matched.length && (
                      <button
                        className="qcLink"
                        onClick={() =>
                          locate(
                            matched[
                              (matched.findIndex((m) => m.msg_id === focusMsg) + 1) % matched.length
                            ].msg_id,
                          )
                        }
                      >
                        <Crosshair />
                        定位证据
                      </button>
                    )}
                  </div>
                  <div className="qcScroll qcTranscript" ref={transcript}>
                    {groups.map((group, i) => {
                      const m = group[0],
                        last = group[group.length - 1],
                        open = expandedGroups.has(m.msg_id)
                      return (
                        <Fragment key={m.msg_id}>
                          {separator(groups[i - 1]?.at(-1), m)}
                          {msgNode(m)}
                          {group.length > 1 && (
                            <>
                              <button
                                aria-expanded={open}
                                className="qcGroup"
                                onClick={() =>
                                  setGroups((prev) => {
                                    const next = new Set(prev)
                                    if (open) next.delete(m.msg_id)
                                    else next.add(m.msg_id)
                                    return next
                                  })
                                }
                              >
                                {open ? <ChevronUp /> : <ChevronDown />}
                                {open ? '收起' : '展开'} {group.length - 1} 条相同回复{' '}
                                <small>
                                  ({timeOf(group[1].send_time)} – {timeOf(last.send_time)})
                                </small>
                              </button>
                              {open && group.slice(1).map(msgNode)}
                            </>
                          )}
                        </Fragment>
                      )
                    })}
                    <div className="qcSep">
                      {!visible.length
                        ? '暂无有效消息'
                        : current.tail_unanswered
                          ? '末条买家消息未回复'
                          : '会话结束'}
                    </div>
                  </div>
                </>
              ) : (
                fallback
              )}
              <div className="qcBottom">
                <Button
                  icon={<ArrowLeft size={17} />}
                  disabled={locked || loading || index <= 0}
                  onClick={() => step(-1)}
                >
                  上一通
                </Button>
                <Button type="primary" disabled={locked || loading || !canNext} onClick={() => step(1)}>
                  {nextRisk ? '下一条风险会话' : '下一通'}
                  <ArrowRight size={17} />
                </Button>
              </div>
            </section>
            <section className="qcPanel qcReview">
              <div className="qcHeading">
                <h2>质检复盘</h2>
                <Tooltip
                  title={overview?.ai_configured ? '单独分析当前会话' : '尚未配置 AI，目前使用规则分析'}
                >
                  <span>
                    <Button
                      className="qcAction"
                      size="small"
                      icon={<Sparkles size={16} />}
                      loading={busy === 'ai'}
                      disabled={!current || !writable || !overview?.ai_configured || locked || loading}
                      onClick={() => write('ai')}
                    >
                      AI 精析
                    </Button>
                  </span>
                </Tooltip>
              </div>
              {!current ? (
                fallback
              ) : !analysis ? (
                <div className="qcFallback">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此会话尚未分析" />
                  <Button disabled={!writable || locked} onClick={() => write('analyze')}>
                    执行清洗分析
                  </Button>
                </div>
              ) : (
                <>
                  <div className="qcScroll qcDiagnosis" key={selectedId}>
                    <div className="qcBadges">
                      <span className={'qcBadge ' + risk}>{RISK_LABEL[risk]}</span>
                      {(problem || status !== 'pending') && (
                        <span className={'qcTag ' + status}>{REVIEW_META[status]?.label}</span>
                      )}
                      {analysis.engine === 'ai' && <span className="qcTag">AI 精析</span>}
                    </div>
                    <h3>{issueTitle}</h3>
                    {analysis.why_problem && <p>{analysis.why_problem}</p>}
                    {analysis.agent_mistakes && <p className="qcMistake">{analysis.agent_mistakes}</p>}
                    {evidence.length > 0 && (
                      <div className="qcEvidence">
                        <h4>诊断证据</h4>
                        {evidence.map(({ m, label }, i) => (
                          <button
                            key={m.msg_id}
                            className="qcProof"
                            title={label}
                            onClick={() => locate(m.msg_id)}
                          >
                            <b>{String(i + 1).padStart(2, '0')}</b>
                            <span>{label}</span>
                            <time>{timeOf(m.send_time)}</time>
                            <ChevronRight size={15} />
                          </button>
                        ))}
                      </div>
                    )}
                    {analysis.recommended_reply && (
                      <>
                        <h4>
                          建议话术
                          <button
                            type="button"
                            className="qcLink"
                            onClick={() => copyScript(analysis.recommended_reply)}
                          >
                            <Copy />
                            复制
                          </button>
                        </h4>
                        <div className="qcScript">
                          <Quote size={17} fill="currentColor" />
                          <span>{analysis.recommended_reply}</span>
                        </div>
                      </>
                    )}
                    {analysis.rectification_action && (
                      <>
                        <h4>整改建议</h4>
                        <p>{analysis.rectification_action}</p>
                      </>
                    )}
                    {!problem && !analysis.why_problem && (
                      <p>可对照完整对话，检查是否还有需要跟进的问题。</p>
                    )}
                  </div>
                  <div className="qcDecision">
                    <h4>主管复核{!writable && <small>仅查看</small>}</h4>
                    <Input.TextArea
                      aria-label="主管复核备注"
                      placeholder="请输入复核备注（选填）"
                      value={reviewNote}
                      maxLength={400}
                      readOnly={!writable || locked}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [current.id]: e.target.value }))}
                    />
                    <div className="qcButtons">
                      {[
                        ['confirmed', '确认问题'],
                        ['false_positive', '标为误判'],
                        ['resolved', '已整改'],
                      ].map(([key, title]) => (
                        <Button
                          key={key}
                          type={
                            key === 'confirmed' ? 'primary' : key === 'resolved' ? 'text' : 'default'
                          }
                          disabled={locked || !writable || loading}
                          loading={busy === key}
                          onClick={() => write(key)}
                        >
                          {status === key ? <Check size={14} /> : null}
                          {title}
                        </Button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </section>
          </div>
          <Drawer
            title="质检统计"
            size="min(560px,90vw)"
            open={stats}
            onClose={() => setStats(false)}
            destroyOnHidden
          >
            <div className="chatQcChartsCol">
              <div className="chatQcCard">
                <div className="chatQcCardHead">
                  <span className="chatQcCardTitle">
                    {chartTopTab === 'ring' ? '风险等级构成' : '高频问题类型'}
                  </span>
                  <Segmented
                    size="small"
                    value={chartTopTab}
                    onChange={(v) => setChartTopTab(v as 'ring' | 'tags')}
                    options={[
                      { value: 'ring', label: '风险构成' },
                      { value: 'tags', label: '问题类型' },
                    ]}
                  />
                </div>
                <div className="chatQcCardBody">
                  {chartTopTab === 'ring' ? (
                    overview && overview.analyzed_count > 0 ? (
                      <div className="chatQcRingWrap">
                        <div className="chatQcRingStage">
                          <Chart
                            label="风险等级分布"
                            option={ringOption}
                            pick={(idx) => {
                              const e = ringEntries[idx]
                              if (e) pickRiskKey(e.key)
                            }}
                          />
                          <div className="chatQcRingCenter">
                            <b>{riskRate}</b>
                            <span>风险占比</span>
                          </div>
                        </div>
                        <div className="chatQcLegendList">
                          {ringEntries.map((e) => (
                            <button
                              key={e.key}
                              type="button"
                              className={'chatQcLegendItem' + (riskLevel === e.key ? ' active' : '')}
                              onClick={() => pickRiskKey(e.key)}
                            >
                              <span className="chatQcLegendDot" style={{ background: e.color }} />
                              <span>{e.name}</span>
                              <span className="chatQcLegendVal">{e.value}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="chatQcEmptyBox">暂无分析数据</div>
                    )
                  ) : overview && overview.top_tags.length > 0 ? (
                    <div className="chatQcChartFill">
                      <Chart
                        label="高频问题类型"
                        option={tagsOption}
                        pick={(idx) => {
                          const t = reversedTags[idx]?.tag
                          if (t) pickTag(t)
                        }}
                      />
                    </div>
                  ) : (
                    <div className="chatQcEmptyBox">暂未命中风险规则</div>
                  )}
                </div>
              </div>

              <div className="chatQcCard">
                <div className="chatQcCardHead">
                  <span className="chatQcCardTitle">接待量与风险排行</span>
                  <Segmented
                    size="small"
                    value={rankMode}
                    onChange={(v) => setRankMode(v as 'agent' | 'shop')}
                    options={[
                      { value: 'agent', label: '按客服' },
                      { value: 'shop', label: '按店铺' },
                    ]}
                  />
                </div>
                <div className="chatQcCardBody">
                  {overview &&
                  (rankMode === 'agent' ? overview.agents.length > 0 : overview.shops.length > 0) ? (
                    <>
                      <div className="chatQcChartFill">
                        <Chart label="客服与店铺风险对比" option={rankOption} />
                      </div>
                      <div className="chatQcLegendInline">
                        <span>
                          <i style={{ background: '#c3482a' }} /> P0 严重
                        </span>
                        <span>
                          <i style={{ background: '#d98a2b' }} /> 一般风险
                        </span>
                        <span>
                          <i style={{ background: '#cfe4e4' }} /> 正常
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="chatQcEmptyBox">暂无对比数据</div>
                  )}
                </div>
              </div>
            </div>
          </Drawer>
        </div>
    </>
  )
}
