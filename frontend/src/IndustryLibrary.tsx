import { CollectionTabs } from './CollectionTabs'
import { useEffect, useMemo, useState, type Key } from 'react'
import { readCsrfToken, redirectToLogin } from './auth'
import {
  App,
  Image,
  Button,
  Drawer,
  Modal,
  Form,
  Input,
  Select,
  Table,
  Tag,
  Space,
  Descriptions,
  Tabs,
  Empty,
  Spin,
  Alert,
  Segmented,
  Popconfirm,
  Tooltip,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  Plus,
  RefreshCw,
  Search,
  History,
  ExternalLink,
  Star,
  Database,
  ChevronRight,
  Clock3,
  ArrowDownToLine,
  ImageOff,
  AlertTriangle,
} from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { Logo } from './ui'
import './library.css'

import { industryPage } from './routes'
export interface Entry {
  id: number
  version: number
  category: number
  platform: string
  goods_id?: string
  sku: string
  title: string
  shop: string
  url: string
  image: string
  thumb?: string | null
  thumb_url?: string | null
  specs: string[]
  note: string
  following: boolean
  hits: string
  reviews: number
  first_seen: string
  last_seen: string
  term: string
  tier: string
  status: string
  scope: string
  metric: string
  conversion?: string | null
  has_positions?: boolean
  metric_day?: string
  day: string
  price: string
  ranking: number
  observed_at: string
}
interface Job {
  id: number
  day: string
  platform: string
  status: string
  term?: string
  detail: string
  started_at: string
  finished_at: string
}
interface Stat {
  day: string
  scope: string
  platform: string
  products: number
  words: number
  reviews: number
  records: number
  latest: string
}
interface FailedMediaItem {
  id: number
  platform: string
  shop: string
  title: string
  purpose: string
  attempts: number
  reason: string
  checked_at: string
}
interface PlanRow {
  platform: string
  total: number
  core: number
  rotation: number
  done: number
  watch_done: number
  watch_total: number
  gaps: number
}
interface Summary {
  categories: { id: number; name: string }[]
  platforms: string[]
  scheduled: boolean
  scheduler?: {
    active: boolean
    enabled: boolean
    running: boolean
    next_at: string | null
    last_at: string | null
    failure: string | null
    mode?: 'local' | 'remote' | 'disabled'
    online?: boolean
    last_heartbeat_at?: string | null
    nodes?: { node_id: string; hostname: string; online: boolean; last_seen_at: string; configured_shops: number }[]
  }
  days: Stat[]
  runs: Job[]
  supported: string
  backups: number
  yesterday: string
  work_day?: string
  media?: { total: number; stored: number; failed: number; covered: number }
  failed_media?: FailedMediaItem[]
  plan?: PlanRow[]
}
interface RecordRow {
  id: number
  kind: string
  scope: string
  term?: string
  title?: string
  day: string
  observed_at: string
  source_key: string
  ranking: number
  price: string
  metric: string
  raw: unknown
}
interface Version {
  recorded: string
  before_data: Entry | null
  after_data: Entry
}
type HistoryData = {
  records: RecordRow[]
  versions: Version[]
  pictures: { sha?: string | null; url?: string | null; purpose: string; captured: string }[]
  states: {
    source: string
    captured: string
    payload: { 标题: string; 价格: string; 规格?: string[]; 主图?: string }
  }[]
  tracking: { day: string; message: string; state: string }[]
}
const names: Record<string, string> = {
  queued: '待采集',
  blocked: '入口暂停',
  pending: '待确认',
  active: '已启用',
  paused: '已停用',
  running: '采集中',
  gap: '缺数据',
  error: '采集失败',
  skipped: '未排程',
  ok: '已入库',
  imported: '已导入',
}
const stamp = (value?: string) => (value ? value.slice(0, 16).replace('T', ' ') : '—')
const opts = (a: string[]) => a.map((value) => ({ value, label: names[value] || value }))
const fmtRange = (v?: string | null) => (v ? v.replace(/\s*[-~]\s*/g, '–') : '—')
const parsePriceNum = (v?: string) => {
  const m = v?.replaceAll(',', '').match(/[¥￥]\s*([0-9.]+)/)
  return m ? Number(m[1]) : -1
}
const matchPlatform = (rowPlatform: string, selected: string) =>
  !selected ||
  rowPlatform === selected ||
  (selected === '淘天' && ['淘宝', '天猫'].includes(rowPlatform))

const state = (v: string) => {
  const tone = ['ok', 'active', 'imported'].includes(v)
    ? 'ok'
    : ['error', 'blocked'].includes(v)
      ? 'err'
      : ['gap', 'pending'].includes(v)
        ? 'warn'
        : 'muted'
  return <span className={'statusTag ' + tone}>{names[v] || v}</span>
}
const platform = (v: string) => (
  <span className="libPlatform">
    {v === '淘天' ? (
      <>
        <Logo name="淘宝" />
        <Logo name="天猫" />
      </>
    ) : (
      <Logo name={v} />
    )}
    {v}
  </span>
)
const safe = (x: unknown) => (x == null || x === '' ? '—' : String(x))
export async function request<T>(
  path = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const headers: Record<string, string> = {}
  if (body) headers['content-type'] = 'application/json'
  if (method !== 'GET') {
    const csrf = readCsrfToken('industry_monitor')
    if (csrf) headers['X-CSRFToken'] = csrf
  }
  const res = await fetch('/api/industry/library' + path, {
    method,
    signal,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) {
    redirectToLogin()
    throw Error('登录状态已过期，请重新登录')
  }
  const a = await res.json().catch(() => null)
  if (!res.ok) throw Error(typeof a?.detail === 'string' ? a.detail : '请求失败，请检查输入和数据库连接')
  return a
}
export function download(rows: unknown[][], title: string) {
  const text = rows
    .map((row) =>
      row
        .map(
          (x) =>
            '"' +
            String(x ?? '')
              .replace(/^\s*[+=@-]/, "'$&")
              .replaceAll('"', '""') +
            '"',
        )
        .join(','),
    )
    .join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }))
  a.download = title + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
function useRead<T>(path: string | null, v: number) {
  const [out, set] = useState<{ path: string; v: number; value?: T; error?: string }>()
  useEffect(() => {
    if (path == null) return
    const c = new AbortController()
    request<T>(path, 'GET', undefined, c.signal)
      .then((value) => {
        if (!c.signal.aborted) set({ path, v, value })
      })
      .catch((e) => {
        if (!c.signal.aborted) set({ path, v, error: e.message })
      })
    return () => c.abort()
  }, [path, v])
  if (!out || out.path !== path) return undefined
  return { ...out, stale: out.v !== v }
}

export function Journal({
  row,
  kind,
  version,
  initialTab = 'records',
  save,
}: {
  row: Entry
  kind: string
  version: number
  initialTab?: string
  save?: (r: Entry, note: string) => void | Promise<void>
}) {
  const [reload, reloadArchive] = useState(0)
  const { message } = App.useApp()
  const [busy, setBusy] = useState(false)
  const [savingNote, setSavingNote] = useState(false)
  const [input, edit] = useState('')
  const answer = useRead<HistoryData>('/history/' + kind + '/' + row.id, version + reload)
  async function ingest() {
    try {
      setBusy(true)
      const parsed = JSON.parse(input)
      const r = await request<{ added: number; changed: boolean }>(
        '/item/' + row.id + '/supplement',
        'POST',
        parsed,
      )
      message.success('新增 ' + r.added + ' 条评价' + (r.changed ? '，已保存规格版本' : ''))
      edit('')
      reloadArchive((i) => i + 1)
    } catch (e) {
      message.error(e instanceof SyntaxError ? '请检查 JSON 格式' : (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const [filter, choose] = useState('全部'),
    [note, set] = useState(row.note || '')
  useEffect(() => {
    set(row.note || '')
  }, [row.id, row.note])
  const handleSaveNote = async () => {
    if (!save || note === (row.note || '') || savingNote) return
    setSavingNote(true)
    try {
      await save(row, note)
    } finally {
      setSavingNote(false)
    }
  }
  const prod = kind === 'products'
  if (!answer) return <Spin />
  if (!answer.value) return <Alert type="error" title={answer.error} />
  const { records, versions, pictures = [], states = [], tracking = [] } = answer.value
  const shown = records.filter((x) => filter === '全部' || x.kind === filter)
  const cols: ColumnsType<RecordRow> = [
    {
      title: '业务日 / 快照',
      render: (_, x) => (
        <div>
          {x.day || '观察快照'}
          <div className="histSmall">{stamp(x.observed_at)} 读取</div>
        </div>
      ),
    },
    { title: '来源类型', dataIndex: 'kind' },
    { title: '指标口径', dataIndex: 'scope' },
    { title: '榜位', dataIndex: 'ranking', render: safe },
    { title: '指标原文', dataIndex: 'metric', render: safe },
    { title: '价格', dataIndex: 'price', render: safe },
  ]
  const rows = (
    <>
      <div className="journalTools">
        <Select
          aria-label="筛选历史来源类型"
          value={filter}
          style={{ width: 170 }}
          options={opts(['全部', ...new Set(records.map((x) => x.kind))])}
          onChange={choose}
        />
        <span>共 {shown.length} 条</span>
        <Button
          size="small"
          icon={<ArrowDownToLine size={14} />}
          onClick={() =>
            download(
              [
                ['业务日', '观察时间', '分类', '口径', '指标', '价格', '榜位', '原始记录'],
                ...shown.map((x) => [
                  x.day,
                  x.observed_at,
                  x.kind,
                  x.scope,
                  x.metric,
                  x.price,
                  x.ranking,
                  JSON.stringify(x.raw),
                ]),
              ],
              '历史-' + row.id,
            )
          }
        >
          导出历史
        </Button>
      </div>
      <Table<RecordRow>
        dataSource={shown}
        rowKey="id"
        size="small"
        columns={cols}
        scroll={{ x: 720 }}
        pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
        expandable={{
          expandRowByClick: true,
          expandedRowRender: (x) => (
            <>
              <small>{x.source_key}</small>
              <pre className="evidenceText">{JSON.stringify(x.raw, null, 2)}</pre>
            </>
          ),
        }}
      />
    </>
  )
  return (
    <div className="libJournal">
      <h3>
        {platform(row.platform)}　{prod ? row.title : row.term}
      </h3>
      {prod ? (
        <>
          <Descriptions
            bordered
            size="small"
            column={2}
            items={[
              { key: 'id', label: '商品号', children: row.goods_id || '待核实' },
              { key: 'shop', label: '店铺', children: safe(row.shop) },
              { key: 'first', label: '首次观察', children: stamp(row.first_seen) },
              { key: 'last', label: '最近观察', children: stamp(row.last_seen) },
              { key: 'word', label: '命中词', children: row.hits || '未记录' },
              { key: 'sku', label: '规格标识', children: row.sku || '商品级' },
            ]}
          />
          <Space>
            {row.url && (
              <a href={row.url} target="_blank" rel="noreferrer">
                商品来源 <ExternalLink size={13} />
              </a>
            )}
            {row.image && (
              <a href={row.image} target="_blank" rel="noreferrer">
                主图来源 <ExternalLink size={13} />
              </a>
            )}
          </Space>
          {save && (
            <Space.Compact block>
              <Input
                placeholder="添加跟踪备注（按回车保存）"
                value={note}
                onChange={(e) => set(e.target.value)}
                onPressEnter={handleSaveNote}
                maxLength={500}
              />
              <Button
                loading={savingNote}
                disabled={note === (row.note || '')}
                onClick={handleSaveNote}
              >
                保存备注
              </Button>
            </Space.Compact>
          )}
        </>
      ) : (
        <p>
          {state(row.status)} {row.tier} · {row.tier === 'L1' ? '每日 10:00' : '每 3 日轮巡'}　
          {row.scope} {fmtRange(row.metric)}
        </p>
      )}
      <Tabs
        defaultActiveKey={initialTab}
        items={[
          { key: 'records', label: '历史观察 (' + records.length + ')', children: rows },
          ...(prod
            ? [
                {
                  key: 'specs',
                  label: '图片与规格 (' + pictures.length + ')',
                  children: (
                    <>
                      <Image.PreviewGroup>
                        <Space wrap align="start">
                          {pictures.map((x, i) => {
                            const src = x.url || (x.sha ? '/api/industry/library/images/' + x.sha : '')
                            return src ? (
                              <div key={i}>
                                <Image
                                  src={src}
                                  referrerPolicy="no-referrer"
                                  width={126}
                                  height={126}
                                  style={{ objectFit: 'contain' }}
                                  alt={x.purpose}
                                />
                                <div>
                                  {x.purpose} · {stamp(x.captured).slice(5)}
                                </div>
                              </div>
                            ) : null
                          })}
                        </Space>
                      </Image.PreviewGroup>
                      {states.length ? (
                        states.map((x, i) => (
                          <div key={i} style={{ padding: '13px 0', borderBottom: '1px solid #e1e9ee' }}>
                            <b>
                              {stamp(x.captured)}　{x.source}　{x.payload.价格}
                            </b>
                            <p>{x.payload.标题}</p>
                            {x.payload.规格?.length
                              ? x.payload.规格.map((v, j) => <Tag key={j}>{String(v)}</Tag>)
                              : '规格未提供'}
                          </div>
                        ))
                      ) : row.specs.length ? (
                        row.specs.map((s) => <p key={s}>{s}</p>)
                      ) : (
                        <Empty description="暂无规格" />
                      )}
                    </>
                  ),
                },
                {
                  key: 'review',
                  label: '评价原文',
                  children: records.some((x) => x.kind === '评价') ? (
                    records
                      .filter((x) => x.kind === '评价')
                      .map((x) => {
                        const a = x.raw as Record<string, string>
                        return (
                          <div
                            key={x.id}
                            style={{ padding: '12px 0', borderBottom: '1px solid #e1e9ee' }}
                          >
                            <Tag>{a.筛选 || '未判定'}</Tag>
                            {a.规格}　{stamp(x.observed_at)} 收录　
                            {a.页面日期原文 && '页面标注 ' + a.页面日期原文}
                            <p>{a.原文}</p>
                          </div>
                        )
                      })
                  ) : (
                    <Empty description="未采到评价正文" />
                  ),
                },
                {
                  key: 'tracking',
                  label: '回查记录',
                  children: tracking.length ? (
                    tracking.map((x) => (
                      <p key={x.day}>
                        {x.day}　{state(x.state)} {x.message}
                      </p>
                    ))
                  ) : (
                    <Empty description="尚无回查任务" />
                  ),
                },
                ...(row.goods_id && row.platform !== '拼多多'
                  ? [
                      {
                        key: 'import',
                        label: '高级 · 授权补录',
                        children: (
                          <>
                            <p>
                              仅粘贴已获授权的资料，请先去掉个人信息。按商品号和平台校验，规格为完整列表，评价按规格和正文去重。日期保留原文。
                            </p>
                            <Button
                              onClick={() =>
                                edit(
                                  JSON.stringify(
                                    {
                                      platform: row.platform,
                                      goods_id: row.goods_id,
                                      specs: [],
                                      reviews: [{ tag: '未判定', date: '', spec: '', text: '' }],
                                    },
                                    null,
                                    2,
                                  ),
                                )
                              }
                            >
                              填入当前商品模板
                            </Button>
                            <Input.TextArea
                              style={{ margin: '12px 0' }}
                              rows={11}
                              placeholder="粘贴 JSON，tag 支持好评、中评、差评、未判定"
                              value={input}
                              onChange={(e) => edit(e.target.value)}
                            />
                            <Button
                              type="primary"
                              loading={busy}
                              disabled={!input.trim()}
                              onClick={ingest}
                            >
                              核对并入库
                            </Button>
                          </>
                        ),
                      },
                    ]
                  : []),
              ]
            : []),
          {
            key: 'changes',
            label: '变更记录',
            children: versions.map((x) => (
              <p key={x.after_data.version}>
                {stamp(x.recorded)}　版本 {x.after_data.version}　{x.before_data ? '变更' : '创建'}　
                {prod
                  ? (x.after_data.following ? '重点跟踪' : '普通记录') + '　' + (x.after_data.note || '')
                  : x.after_data.tier + ' ' + names[x.after_data.status]}
              </p>
            )),
          },
        ]}
      />
    </div>
  )
}

export default function IndustryLibrary({ view }: { view: string }) {
  const [params, nav] = useSearchParams()
  const prod = view === 'products',
    logs = view === 'history'
  const [v, update] = useState(0),
    [q, search] = useState(params.get('q') || ''),
    [tab, setTab] = useState('全部'),
    [tier, level] = useState('全部分层'),
    [historyTab, setHistoryTab] = useState('days'),
    [jobFilter, setJobFilter] = useState('全部'),
    [jobQuery, setJobQuery] = useState(''),
    [showFailedMedia, setShowFailedMedia] = useState(false)
  const [keys, pick] = useState<Key[]>([]),
    [modal, show] = useState(''),
    [focused, focus] = useState<number>(),
    [focusedItem, setFocusedItem] = useState<Entry>(),
    [saving, setSaving] = useState(false),
    [busyId, setBusyId] = useState<number | null>(null),
    [journalVer, bumpJournal] = useState(0)
  const [patches, setPatches] = useState<Record<number, Partial<Entry>>>({})
  const { message } = App.useApp(),
    [form] = Form.useForm()
  const info = useRead<Summary>('', v),
    meta = info?.value
  useEffect(() => {
    if (!logs) return
    const timer=window.setInterval(()=>{if (!document.hidden) update(n=>n+1)},30000)
    return ()=>window.clearInterval(timer)
  },[logs])
  const cat =
    meta?.categories.find((x) => String(x.id) === params.get('category')) || meta?.categories[0]
  const day = params.get('day') || '',
    p = params.get('platform') || ''
  const dataPath =
    cat && !logs ? '/' + view + '?category=' + cat.id + (day ? '&day=' + day : '') : null
  const data = useRead<Entry[]>(dataPath, v)

  useEffect(() => {
    setPatches({})
  }, [dataPath, v])

  const all = useMemo(() => {
    const raw = data?.value || []
    if (!Object.keys(patches).length) return raw
    return raw.map((row) => (patches[row.id] ? { ...row, ...patches[row.id] } : row))
  }, [data?.value, patches])

  function reset() {
    pick([])
    search('')
    setTab('全部')
    level('全部分层')
    focus(undefined)
    setFocusedItem(undefined)
  }
  function go(patch: Record<string, string>) {
    const a = new URLSearchParams(params)
    for (const [k, x] of Object.entries(patch))
      if (x) a.set(k, x)
      else a.delete(k)
    reset()
    nav(a)
  }
  const refresh = () => {
    update((n) => n + 1)
    pick([])
  }
  async function mutate(path: string, payload: unknown, method = 'POST') {
    setSaving(true)
    try {
      const result = await request<{ created?: number; skipped?: number; id?: number }>(
        path,
        method,
        payload,
      )
      message.success(
        result.created == null
          ? '已保存'
          : '新增 ' + result.created + ' 个词，跳过重复 ' + result.skipped + ' 个',
      )
      show('')
      refresh()
      if (path === '/categories') go({ category: String(result.id), day: '', platform: '' })
      if (path === '/products' || (method === 'POST' && path === '/keywords'))
        go({ platform: '', day: '' })
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  async function patchProductInPlace(
    x: Entry,
    payload: { following?: boolean; note?: string },
    successMsg: string,
  ) {
    setBusyId(x.id)
    try {
      const updated = await request<Entry>(
        '/products/' + x.id,
        'PATCH',
        { version: x.version, ...payload },
      )
      setPatches((prev) => ({
        ...prev,
        [x.id]: {
          ...(prev[x.id] || {}),
          following: updated.following,
          note: updated.note,
          version: updated.version,
        },
      }))
      setFocusedItem((prev) => (prev && prev.id === x.id ? { ...prev, ...updated } : prev))
      bumpJournal((n) => n + 1)
      message.success(successMsg)
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  async function openProductById(id: number) {
    try {
      const entry = await request<Entry>('/item/' + id)
      setFocusedItem(entry)
      focus(id)
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const scope = useMemo(() => all.filter((x) => matchPlatform(x.platform, p)), [all, p])
  const active = useMemo(() => scope.filter((x) => x.status === 'active' || x.following), [scope])
  const days = useMemo(
    () =>
      (meta?.days || []).filter(
        (x) => matchPlatform(x.platform, p) && (!day || day === x.day),
      ),
    [meta?.days, p, day],
  )
  const ex = useMemo(
    () =>
      (meta?.runs || []).filter(
        (x) => matchPlatform(x.platform, p) && (!day || day === x.day),
      ),
    [meta?.runs, p, day],
  )
  const problemRuns = useMemo(
    () => ex.filter((x) => ['gap', 'error', 'blocked'].includes(x.status)),
    [ex],
  )
  const filteredJobs = useMemo(() => {
    const jq = jobQuery.trim().toLowerCase()
    return ex.filter((x) => {
      if (jobFilter === '仅看异常与缺口' && !['gap', 'error', 'blocked'].includes(x.status))
        return false
      if (jobFilter === '正常入库' && !['ok', 'imported'].includes(x.status)) return false
      if (!jq) return true
      return [x.term, x.platform, x.detail, names[x.status] || x.status]
        .join(' ')
        .toLowerCase()
        .includes(jq)
    })
  }, [ex, jobFilter, jobQuery])

  const filtered = useMemo(() => {
    const qLower = q.toLowerCase().trim()
    return scope.filter(
      (x) =>
        (tab === '全部' ||
          (prod
            ? tab === '已核号'
              ? !!x.goods_id
              : tab === '待核实'
                ? !x.goods_id
                : x.following
            : names[x.status] === tab)) &&
        (tier === '全部分层' || x.tier === tier) &&
        (!qLower ||
          [x.title, x.shop, x.goods_id, x.hits, x.note, x.term, x.sku]
            .join(' ')
            .toLowerCase()
            .includes(qLower)),
    )
  }, [scope, tab, prod, tier, q])

  if (!meta && info?.error)
    return (
      <div className="workspace library">
        {logs && <CollectionTabs />}
        <Alert type="error" title={info.error} action={<Button onClick={refresh}>重新连接</Button>} />
      </div>
    )
  if (!meta || !cat || (!logs && !data))
    return (
      <div className="workspace library">
        {logs && <CollectionTabs />}
        <Spin />
      </div>
    )

  const selection = filtered.filter((x) => keys.includes(x.id))
  const hiddenSelectedCount = keys.length - selection.length
  const expanded = focusedItem || all.find((x) => x.id === focused)
  const canRun = (x: Entry) =>
    ['淘天', '京东', '抖音'].includes(x.platform) && cat.name === meta.supported

  const mediaInfo = meta.media || { total: 0, stored: 0, failed: 0, covered: 0 }
  const failedMedia = meta.failed_media || []
  const planRows = meta.plan || []
  const scheduler=meta.scheduler
  const nextCheck=scheduler?.next_at?.slice(5,16).replace('T',' ')
  const isRemote=scheduler?.mode==='remote'
  const scheduleLabel=!scheduler?.active?'未运行':isRemote&&!scheduler.online?'采集器离线':!scheduler.enabled?'已暂停':scheduler.running?'采集中':scheduler.failure?'待重试':'已启用'
  const scheduleNote=!scheduler?.active?'此实例未启动调度':isRemote&&!scheduler.online?'等待本地采集器上线':!scheduler.enabled?'已暂停后续批次':scheduler.running?'本轮结束后更新':nextCheck?'下次检查 '+nextCheck:'等待检查'

  type StatCard = [string, string | number, string?, (() => void)?, boolean?, boolean?]
  const stats: StatCard[] = logs
    ? [
        ['最新完整日', meta.days[0]?.day || meta.yesterday, '业务日报 / 快照', undefined, false, false],
        [
          '异常与缺口任务',
          problemRuns.length + ' 项',
          '点击筛选异常记录',
          () => {
            setHistoryTab('events')
            setJobFilter(problemRuns.length ? '仅看异常与缺口' : '全部')
          },
          historyTab === 'events' && jobFilter === '仅看异常与缺口',
          problemRuns.length > 0,
        ],
        [
          '图片归档',
          mediaInfo.stored + ' / ' + mediaInfo.total,
          '覆盖 ' +
            mediaInfo.covered +
            ' 款' +
            (mediaInfo.failed ? ' · 未成功 ' + mediaInfo.failed + ' 条' : ''),
          mediaInfo.failed > 0 ? () => setShowFailedMedia(true) : undefined,
          false,
          mediaInfo.failed > 0,
        ],
        [
          '程序内采集 · 每日 10:00',
          scheduleLabel,
          scheduleNote,
          undefined,
          false,
          false,
        ],
      ]
    : prod
      ? [
          ['竞品及候选', scope.length, undefined, () => setTab('全部'), tab === '全部'],
          [
            '已核商品号',
            scope.filter((x) => x.goods_id).length,
            undefined,
            () => setTab('已核号'),
            tab === '已核号',
          ],
          [
            '待核实',
            scope.filter((x) => !x.goods_id).length,
            undefined,
            () => setTab('待核实'),
            tab === '待核实',
          ],
          ['重点跟踪', active.length, undefined, () => setTab('重点跟踪'), tab === '重点跟踪'],
          ['关联评价', scope.reduce((n, x) => n + (x.reviews || 0), 0)],
        ]
      : [
          ['分平台词条', scope.length, undefined, () => setTab('全部'), tab === '全部'],
          ['已启用', active.length, undefined, () => setTab('已启用'), tab === '已启用'],
          ['可自动采集', active.filter(canRun).length],
          [
            '待确认',
            scope.filter((x) => x.status === 'pending').length,
            undefined,
            () => setTab('待确认'),
            tab === '待确认',
          ],
          [
            '已停用',
            scope.filter((x) => x.status === 'paused').length,
            undefined,
            () => setTab('已停用'),
            tab === '已停用',
          ],
        ]

  function dialog(kind: string, x?: Entry) {
    form.resetFields()
    form.setFieldsValue({
      category: cat!.id,
      platform: p || '抖音',
      tier: 'L2',
      status: 'pending',
      ...x,
      terms: '',
      candidate: x?.id,
    })
    show(kind)
  }
  async function edit(patch: { tier?: string; status?: string }, rows = selection) {
    if (!rows.length) return
    setSaving(true)
    try {
      await request(
        '/keywords',
        'PATCH',
        {
          ids: rows.map((x) => x.id),
          versions: Object.fromEntries(rows.map((x) => [x.id, x.version])),
          ...patch,
        },
      )
      setPatches((prev) => {
        const next = { ...prev }
        for (const r of rows) {
          const changed =
            (patch.tier && patch.tier !== r.tier) || (patch.status && patch.status !== r.status)
          if (changed) {
            next[r.id] = {
              ...(next[r.id] || {}),
              ...(patch.tier ? { tier: patch.tier } : {}),
              ...(patch.status ? { status: patch.status } : {}),
              version: r.version + 1,
            }
          }
        }
        return next
      })
      bumpJournal((n) => n + 1)
      if (patch.tier && rows.length === 1) {
        message.success(
          patch.tier === 'L1'
            ? '已调整为 L1 核心（每日 10:00 采集）'
            : '已调整为 L2 长尾（每 3 日轮巡）',
        )
      } else {
        message.success('已更新 ' + rows.length + ' 项')
      }
      pick([])
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const changeFollow = (x: Entry) =>
    patchProductInPlace(
      x,
      { following: !x.following },
      x.following ? '已取消重点跟踪' : '已加入重点跟踪',
    )
  const categoryControl = (
    <Select
      aria-label="选择行业品类"
      style={{ minWidth: 165 }}
      value={cat.id}
      options={meta.categories.map((x) => ({ label: x.name, value: x.id }))}
      onChange={(id) => go({ category: String(id), day: '' })}
    />
  )
  const col: ColumnsType<Entry> = prod
    ? [
        {
          title: '商品 / 店铺',
          width: 300,
          ellipsis: true,
          render: (_, x) => (
            <button
              type="button"
              className="libName"
              onClick={() => {
                setFocusedItem(undefined)
                focus(x.id)
              }}
              title={x.title}
            >
              <span className="prodThumb">
                {x.thumb_url || x.thumb ? (
                  <img
                    src={x.thumb_url || '/api/industry/library/images/' + x.thumb}
                    referrerPolicy="no-referrer"
                    alt=""
                    loading="lazy"
                  />
                ) : (
                  <ImageOff size={15} aria-hidden="true" />
                )}
              </span>
              <span className="libNameBody">
                <b>{x.title}</b>
                <small>
                  {x.shop || '店铺待核'}　{x.goods_id || '候选 #' + x.id}
                  {x.sku && <span className="skuChip">{x.sku}</span>}
                </small>
              </span>
            </button>
          ),
        },
        { title: '平台', dataIndex: 'platform', render: platform, width: 84 },
        {
          title: '最近榜位',
          dataIndex: 'ranking',
          width: 82,
          sorter: (a, b) => (a.ranking || 999) - (b.ranking || 999),
          render: safe,
        },
        {
          title: '最近可用指标',
          width: 170,
          ellipsis: true,
          render: (_, x) => (
            <span className="twoLine">
              {x.metric || '暂无观察'}
              {x.metric && (
                <small className="libMeta">
                  {x.metric_day ? '业务日 ' + x.metric_day : '仅观察快照'}
                </small>
              )}
            </span>
          ),
        },
        {
          title: '展示价格',
          dataIndex: 'price',
          width: 114,
          ellipsis: true,
          sorter: (a, b) => parsePriceNum(a.price) - parsePriceNum(b.price),
          render: (val) =>
            val?.includes('优惠前') ? (
              <span title={val}>
                {val.split('优惠前')[0].replace('平台加补后', '')}
                <small className="libMeta">平台加补后</small>
              </span>
            ) : (
              safe(val)
            ),
        },
        {
          title: '评价',
          dataIndex: 'reviews',
          width: 68,
          sorter: (a, b) => (a.reviews || 0) - (b.reviews || 0),
          render: (n, x) => (
            <Button
              type="link"
              size="small"
              onClick={() => {
                setFocusedItem(undefined)
                focus(x.id)
              }}
            >
              {n || '—'}
            </Button>
          ),
        },
        {
          title: '最近观察',
          dataIndex: 'last_seen',
          sorter: (a, b) => (a.last_seen || '').localeCompare(b.last_seen || ''),
          render: stamp,
          width: 132,
        },
        {
          title: '管理',
          width: 146,
          render: (_, x) => (
            <Space size={4}>
              {!x.goods_id ? (
                <Button size="small" onClick={() => dialog('核实候选', x)}>
                  核实商品号
                </Button>
              ) : (
                <Button
                  size="small"
                  type="text"
                  aria-pressed={x.following}
                  loading={busyId === x.id}
                  icon={
                    <Star
                      size={14}
                      fill={x.following ? '#df9e24' : 'none'}
                      color={x.following ? '#d59720' : '#566d7c'}
                    />
                  }
                  onClick={() => changeFollow(x)}
                >
                  {x.following ? '已跟踪' : '跟踪'}
                </Button>
              )}
              <Button
                size="small"
                type="link"
                onClick={() => {
                  setFocusedItem(undefined)
                  focus(x.id)
                }}
              >
                历史
              </Button>
            </Space>
          ),
        },
      ]
    : [
        {
          title: '搜索词',
          dataIndex: 'term',
          width: 175,
          render: (text, x) => (
            <Button
              type="link"
              onClick={() => {
                setFocusedItem(undefined)
                focus(x.id)
              }}
            >
              {text}
            </Button>
          ),
        },
        { title: '平台', dataIndex: 'platform', render: platform, width: 96 },
        {
          title: '层级',
          dataIndex: 'tier',
          width: 92,
          render: (x) => (x === 'L1' ? 'L1 核心' : 'L2 长尾'),
        },
        { title: '状态', dataIndex: 'status', render: state, width: 88 },
        {
          title: '采集安排',
          width: 102,
          render: (_, x) =>
            x.status !== 'active'
              ? '未排程'
              : !canRun(x)
                ? '待接来源'
                : x.tier === 'L1'
                  ? '每日 10:00'
                  : '每 3 日轮巡',
        },
        {
          title: '榜位',
          dataIndex: 'ranking',
          width: 72,
          render: safe,
          sorter: (a, b) => (a.ranking || 999) - (b.ranking || 999),
        },
        {
          title: '最近搜索指标',
          width: 140,
          render: (_, x) =>
            x.scope ? (
              <span>
                {fmtRange(x.metric)}
                <small className="libMeta">{x.scope}</small>
              </span>
            ) : (
              '—'
            ),
        },
        {
          title: '转化率',
          dataIndex: 'conversion',
          width: 102,
          render: (val) => fmtRange(val),
        },
        { title: '记录日期', dataIndex: 'day', render: safe, width: 106 },
        {
          title: '管理',
          width: 218,
          render: (_, x) => (
            <Space size={2}>
              {x.has_positions && (
                <Link className="libInlineLink" to={'/industry?view=positions&keyword=' + x.id}>
                  看排名
                </Link>
              )}
              <Button
                type="link"
                size="small"
                onClick={() => edit({ tier: x.tier === 'L1' ? 'L2' : 'L1' }, [x])}
              >
                {x.tier === 'L1' ? '转长尾' : '转核心'}
              </Button>
              <Popconfirm
                title={
                  x.status === 'active'
                    ? '停止未来任务，保留全部历史？'
                    : canRun(x)
                      ? '按该词层级参与自动采集？'
                      : '该平台暂无自动来源，仍标为启用？'
                }
                onConfirm={() => edit({ status: x.status === 'active' ? 'paused' : 'active' }, [x])}
              >
                <Button size="small" type="link">
                  {x.status === 'active' ? '停用' : '启用'}
                </Button>
              </Popconfirm>
              <Button
                type="link"
                size="small"
                onClick={() => {
                  setFocusedItem(undefined)
                  focus(x.id)
                }}
              >
                历史
              </Button>
            </Space>
          ),
        },
      ]

  const title = industryPage(view).title
  const daySelect = (
    <Select
      aria-label="筛选日期"
      style={{ minWidth: 140 }}
      value={day || '全部日期'}
      options={opts(['全部日期', ...new Set(meta.days.map((x) => x.day))])}
      onChange={(d) => go({ day: d === '全部日期' ? '' : d })}
    />
  )
  const types = meta.platforms.filter((x) => !prod || x !== '淘天')
  const logTable = (
    <>
      <div className="libControls" style={{ marginBottom: 10 }}>
        <Segmented
          options={['全部', '仅看异常与缺口', '正常入库']}
          value={jobFilter}
          onChange={setJobFilter}
        />
        <div className="push" />
        <Input
          placeholder="搜索词条、平台或说明"
          prefix={<Search size={14} />}
          allowClear
          value={jobQuery}
          onChange={(e) => setJobQuery(e.target.value)}
        />
        <small>共 {filteredJobs.length} 条</small>
      </div>
      <Table<Job>
        className="libTable"
        rowKey="id"
        size="small"
        dataSource={filteredJobs}
        pagination={{
          defaultPageSize: 20,
          showSizeChanger: true,
          pageSizeOptions: [10, 20, 50, 100],
          showTotal: (n) => '共 ' + n + ' 条',
        }}
        columns={[
          { title: '记录日期', dataIndex: 'day', width: 110 },
          { title: '平台', dataIndex: 'platform', render: platform, width: 105 },
          { title: '入口词', dataIndex: 'term', render: safe, width: 160 },
          { title: '结果', dataIndex: 'status', render: state, width: 96 },
          { title: '核对时间', dataIndex: 'started_at', render: stamp, width: 145 },
          { title: '说明', dataIndex: 'detail' },
        ]}
      />
    </>
  )
  const dailyTable = (
    <Table<Stat>
      className="libTable"
      rowKey={(s) => s.day + s.platform + s.scope}
      size="small"
      dataSource={days}
      pagination={{ pageSize: 12, hideOnSinglePage: true }}
      columns={[
        { title: '日期', dataIndex: 'day', width: 112 },
        { title: '类型', dataIndex: 'scope', width: 100 },
        { title: '来源', dataIndex: 'platform', render: platform, width: 105 },
        { title: '商品及候选', dataIndex: 'products', width: 100 },
        { title: '词条', dataIndex: 'words', width: 80 },
        { title: '评价样本', dataIndex: 'reviews', width: 92 },
        { title: '观察行数', dataIndex: 'records', width: 92 },
        { title: '最近观察', dataIndex: 'latest', render: stamp, width: 148 },
        {
          title: '查看',
          width: 190,
          render: (_, x) => (
            <Space size={10}>
              {!!x.products && (
                <Link
                  to={
                    '/industry?view=products&day=' +
                    x.day +
                    '&platform=' +
                    encodeURIComponent(x.platform)
                  }
                >
                  竞品库
                </Link>
              )}
              {x.scope === '观察快照' && ['淘宝', '天猫', '京东'].includes(x.platform) && (
                <Link
                  to={
                    '/industry?view=positions&day=' +
                    x.day +
                    (x.platform === '京东'
                      ? '&channel=jd'
                      : '&platform=' + encodeURIComponent(x.platform))
                  }
                >
                  搜索排名
                </Link>
              )}
              {!!x.words && (
                <Link
                  to={
                    '/industry?view=keywords&day=' +
                    x.day +
                    '&platform=' +
                    encodeURIComponent(x.platform)
                  }
                >
                  关键词管理
                </Link>
              )}
            </Space>
          ),
        },
      ]}
    />
  )
  const submit = async () => {
    let x
    try {
      x = await form.validateFields()
    } catch {
      return
    }
    if (modal === '新增品类') return mutate('/categories', { name: x.name })
    if (prod)
      return mutate('/products', {
        ...x,
        shop_id: x.shop_id || undefined,
        category: cat.id,
        candidate: form.getFieldValue('candidate'),
        version: form.getFieldValue('version'),
      })
    const terms = x.terms
      .split(/[，,;；\n]+/)
      .map((s: string) => s.trim())
      .filter(Boolean)
    return mutate('/keywords', { ...x, category: cat.id, terms })
  }
  return (
    <div className="workspace library">
      <div className="libHeader">
        <h1>{title}</h1>
        {logs && <CollectionTabs />}
        {!logs && categoryControl}
        {!logs && (
          <Button type="text" icon={<Plus size={15} />} onClick={() => dialog('新增品类')}>
            新增品类
          </Button>
        )}
        <div className="push" />
        {logs && scheduler?.active && (
          <Popconfirm title={scheduler.enabled?'暂停自动采集？':'恢复自动采集？'}
            description={scheduler.enabled?'当前单项完成后暂停，历史记录保留。':'程序会按北京时间继续检查当天未完成的任务。'}
            onConfirm={()=>mutate('/schedule',{enabled:!scheduler.enabled},'PATCH')}
            okText={scheduler.enabled?'暂停':'恢复'} cancelText="取消">
            <Button loading={saving} type={scheduler.enabled?'default':'primary'}>{scheduler.enabled?'暂停自动采集':'恢复自动采集'}</Button>
          </Popconfirm>
        )}
        <Tooltip title="重新读取当前数据，不启动采集" mouseEnterDelay={0.35}>
          <Button
            aria-label="刷新资料库"
            loading={Boolean(data?.stale || info?.stale)}
            icon={<RefreshCw size={14} />}
            onClick={refresh}
          />
        </Tooltip>
        {daySelect}
        <Select
          aria-label="筛选来源"
          style={{ minWidth: 120 }}
          value={p || '全部平台'}
          options={opts(['全部平台', ...types])}
          onChange={(val) => go({ platform: val === '全部平台' ? '' : val })}
        />
        {!logs && (
          <Button
            type="primary"
            icon={<Plus size={15} />}
            onClick={() => dialog(prod ? '新增竞品' : '批量添加关键词')}
          >
            {prod ? '新增竞品' : '添加关键词'}
          </Button>
        )}
      </div>
      <div className="libNumbers">
        {stats.map(([key, val, sub, onClick, isActive, isAlert]) =>
          onClick ? (
            <button
              type="button"
              key={key}
              className={
                'libStatBtn' + (isActive ? ' active' : '') + (isAlert ? ' alert' : '')
              }
              onClick={onClick}
            >
              <span>{key}</span>
              <b>{val}</b>
              {sub && <small>{sub}</small>}
            </button>
          ) : (
            <div key={key} className={isAlert ? 'alert' : ''}>
              <span>{key}</span>
              <b>{val}</b>
              {sub && <small>{sub}</small>}
            </div>
          ),
        )}
      </div>
      {logs ? (
        <>
          {!!planRows.length && (
            <div className="historyPlanGrid">
              {planRows.map((pl) => (
                <div key={pl.platform} className="historyPlanCard">
                  <div className="planHead">
                    {platform(pl.platform)}
                    <small>{meta.work_day || meta.yesterday} 当日排程</small>
                  </div>
                  <div className="planMetrics">
                    <span>
                      词任务完成 <b>{pl.done} / {pl.core + pl.rotation}</b>
                    </span>
                    <span>
                      固定回查 <b>{pl.watch_done} / {pl.watch_total}</b>
                    </span>
                    {pl.gaps > 0 && <em className="planGap">异常 {pl.gaps} 项</em>}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className={'libInfo' + (problemRuns.length ? ' libInfoWarn' : '')}>
            {problemRuns.length ? <AlertTriangle size={16} /> : <Clock3 size={16} />}
            <span>
              {isRemote
                ? `由本地采集器定时同步上传（${scheduler?.online ? '在线' : '离线'}${scheduler?.last_heartbeat_at ? ' · 最近心跳 ' + stamp(scheduler.last_heartbeat_at).slice(5) : ''}）。北京时间 10:00 起每 10 分钟检查。`
                : `看板服务运行时自动采集，关闭网页不影响任务。北京时间 10:00 起每 10 分钟检查，已备份 ${meta.backups} 份。`}
              {scheduler?.failure && ' 上次调度异常，详见日志。'}
              {problemRuns.length > 0 && ' 请在任务记录中核对异常。'}
            </span>
            {mediaInfo.failed > 0 && (
              <>
                <div className="push" />
                <Button size="small" onClick={() => setShowFailedMedia(true)}>
                  查看未成功图片 ({mediaInfo.failed})
                </Button>
              </>
            )}
          </div>
          <div className="libList">
            <Tabs
              activeKey={historyTab}
              onChange={setHistoryTab}
              items={[
                { key: 'days', label: '每日留存', children: dailyTable },
                {
                  key: 'events',
                  label:
                    '任务记录' + (problemRuns.length ? '（异常 ' + problemRuns.length + '）' : ''),
                  children: logTable,
                },
              ]}
            />
          </div>
        </>
      ) : (
        <>
          <div className="libControls">
            <Segmented
              options={
                prod ? ['全部', '重点跟踪', '已核号', '待核实'] : ['全部', '已启用', '待确认', '已停用']
              }
              value={tab}
              onChange={(x) => {
                setTab(x)
                pick([])
              }}
            />
            {!prod && (
              <Select
                aria-label="筛选层级"
                style={{ minWidth: 118 }}
                value={tier}
                options={[
                  { value: '全部分层', label: '全部分层' },
                  { value: 'L1', label: 'L1 核心' },
                  { value: 'L2', label: 'L2 长尾' },
                ]}
                onChange={(t) => {
                  level(t)
                  pick([])
                }}
              />
            )}
            <div className="push" />
            <Input
              placeholder={prod ? '商品号、店铺、标题、备注' : '搜索关键词'}
              prefix={<Search size={15} />}
              allowClear
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <small>共 {filtered.length} 条</small>
            <Button
              icon={<ArrowDownToLine size={14} />}
              onClick={() =>
                download(
                  prod
                    ? [
                        [
                          '平台',
                          '商品号',
                          '商品',
                          '店铺',
                          '规格',
                          '跟踪',
                          '价格',
                          '口径与原文',
                          '最近观察',
                          '备注',
                        ],
                        ...filtered.map((x) => [
                          x.platform,
                          x.goods_id,
                          x.title,
                          x.shop,
                          x.sku,
                          x.following ? '是' : '否',
                          x.price,
                          x.metric,
                          x.last_seen,
                          x.note,
                        ]),
                      ]
                    : [
                        ['词条', '平台', '层级', '状态', '业务日', '口径', '原文', '转化率'],
                        ...filtered.map((x) => [
                          x.term,
                          x.platform,
                          x.tier,
                          names[x.status],
                          x.day,
                          x.scope,
                          x.metric,
                          x.conversion || '',
                        ]),
                      ],
                  title || view,
                )
              }
            >
              导出
            </Button>
          </div>
          {!prod && selection.length > 0 && (
            <div className="libBatchBar" role="region" aria-label="批量操作">
              <strong>已选 {selection.length} 项</strong>
              {hiddenSelectedCount > 0 && (
                <small>（当前筛选外另有 {hiddenSelectedCount} 项未纳入本次操作）</small>
              )}
              <Space size={8}>
                {(
                  [
                    ['L1', '转核心 (L1)'],
                    ['L2', '转长尾 (L2)'],
                    ['active', '启用'],
                    ['paused', '停用'],
                  ] as [string, string][]
                ).map(([k, label]) => (
                  <Popconfirm
                    key={k}
                    title={'确认批量将所选 ' + selection.length + ' 项设为「' + label + '」？保留全部历史。'}
                    onConfirm={() => edit(k.startsWith('L') ? { tier: k } : { status: k })}
                  >
                    <Button size="small" loading={saving}>
                      {label}
                    </Button>
                  </Popconfirm>
                ))}
              </Space>
              <Button size="small" type="link" onClick={() => pick([])}>
                清空已选
              </Button>
            </div>
          )}
          <div className="libList">
            {data?.error ? (
              <Alert type="error" title={data.error} />
            ) : (
              <Table<Entry>
                className="libTable"
                tableLayout="fixed"
                columns={col}
                dataSource={filtered}
                size="small"
                rowKey="id"
                scroll={{ x: 1080 }}
                rowSelection={
                  prod
                    ? undefined
                    : { selectedRowKeys: keys, onChange: pick, preserveSelectedRowKeys: true }
                }
                pagination={{
                  defaultPageSize: 20,
                  showSizeChanger: true,
                  pageSizeOptions: [10, 20, 50, 100],
                  showTotal: (n) => '共 ' + n + ' 条',
                }}
              />
            )}
          </div>
          <div className="libInfo">
            <Database size={15} />
            {prod
              ? '浴桶已核号星标商品每日回查。淘天仅查列表，抖音需店铺号，京东按 SKU。未命中不代表下架，拼多多不排程。'
              : '浴桶类目 · 淘天与京东采集搜索快照，抖音采集昨日榜。L1 核心词每日 10:00，L2 长尾词每 3 日轮巡，待确认词不执行。'}
            <div className="push" />
            <Link to="/industry?view=history">
              采集记录 <ChevronRight size={14} />
            </Link>
          </div>
        </>
      )}
      <Modal
        open={!!modal}
        title={modal}
        onCancel={() => show('')}
        onOk={submit}
        destroyOnHidden
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
      >
        <Form layout="vertical" form={form} preserve={false} style={{ marginTop: 18 }}>
          {modal === '新增品类' ? (
            <Form.Item name="name" label="品类名称" rules={[{ required: true, whitespace: true }]}>
              <Input maxLength={48} />
            </Form.Item>
          ) : (
            <>
              <p>当前品类　{cat.name}</p>
              <Form.Item name="platform" label="平台" rules={[{ required: true }]}>
                <Select disabled={modal === '核实候选'} options={opts(types)} />
              </Form.Item>
              {prod ? (
                <>
                  <Form.Item
                    name="title"
                    label="商品标题"
                    rules={[{ required: true, whitespace: true }]}
                  >
                    <Input maxLength={220} />
                  </Form.Item>
                  <Form.Item name="shop" label="所属店铺" rules={[{ required: true, whitespace: true }]}>
                    <Input maxLength={90} />
                  </Form.Item>
                  <Form.Item
                    name="goods_id"
                    label="官方商品号"
                    rules={[
                      { required: true, pattern: /^[A-Za-z0-9_-]{1,64}$/, message: '请输入有效商品号' },
                    ]}
                  >
                    <Input placeholder="从商品链接或后台复制，如 100241824548" />
                  </Form.Item>
                  <Form.Item noStyle shouldUpdate={(a, b) => a.platform !== b.platform}>
                    {({ getFieldValue }) =>
                      getFieldValue('platform') === '抖音' ? (
                        <Form.Item
                          name="shop_id"
                          label="抖音店铺号（固定回查需要）"
                          preserve={false}
                          rules={[{ pattern: /^[0-9]{1,24}$/, message: '请填写数字店铺号' }]}
                        >
                          <Input maxLength={24} placeholder="抖音罗盘店铺详情页的纯数字 ID" />
                        </Form.Item>
                      ) : null
                    }
                  </Form.Item>
                  <Form.Item name="sku" label="规格标识（选填）">
                    <Input maxLength={120} placeholder="如 折叠款 80cm 阳光橘" />
                  </Form.Item>
                  <Form.Item name="url" label="官方商品链接（选填）">
                    <Input placeholder="仅保存规范 HTTPS 链接，不保存临时参数" />
                  </Form.Item>
                  {modal === '核实候选' && (
                    <Alert
                      showIcon
                      type="info"
                      title="请核对平台、店铺与规格。确认后，原榜位历史将关联到此商品。"
                    />
                  )}
                </>
              ) : (
                <>
                  <Form.Item
                    name="terms"
                    label="关键词（每行一个，或用逗号分隔）"
                    rules={[{ required: true, whitespace: true }]}
                  >
                    <Input.TextArea rows={5} />
                  </Form.Item>
                  <Form.Item name="tier" label="采集层级">
                    <Segmented
                      options={[
                        { label: 'L1 核心词', value: 'L1' },
                        { label: 'L2 长尾词', value: 'L2' },
                      ]}
                    />
                  </Form.Item>
                  <Form.Item name="status" label="初始状态">
                    <Select options={opts(['pending', 'active', 'paused'])} />
                  </Form.Item>
                  <small>相同品类和平台自动跳过重复词。淘天与京东记录当时位置；抖音读取昨日数据。</small>
                </>
              )}
            </>
          )}
        </Form>
      </Modal>
      <Drawer
        open={showFailedMedia}
        title={'图片未成功明细 (' + failedMedia.length + ')'}
        size="min(760px,94vw)"
        destroyOnHidden
        onClose={() => setShowFailedMedia(false)}
      >
        {failedMedia.length ? (
          <div className="failedMediaList">
            {failedMedia.map((f, i) => (
              <div key={f.id + '-' + i} className="failedMediaRow">
                <div className="failedMediaHead">
                  {platform(f.platform)}
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      setShowFailedMedia(false)
                      openProductById(f.id)
                    }}
                  >
                    {f.title}
                  </Button>
                </div>
                <small>
                  {f.shop || '店铺待核'} · {f.purpose} · 已尝试 {f.attempts} 次 ·{' '}
                  {stamp(f.checked_at)}
                </small>
                {f.reason && <div className="failedMediaReason">{f.reason}</div>}
              </div>
            ))}
          </div>
        ) : (
          <Empty description="当前无未成功图片" />
        )}
      </Drawer>
      <Drawer
        open={!!expanded}
        title={
          <Space>
            <History size={17} />
            {prod || focusedItem ? '竞品档案' : '关键词历史'}
          </Space>
        }
        size="min(900px,94vw)"
        destroyOnHidden
        onClose={() => {
          focus(undefined)
          setFocusedItem(undefined)
        }}
      >
        {expanded && (
          <Journal
            row={expanded}
            version={v + journalVer}
            kind={focusedItem ? 'products' : view}
            save={(x, note) => patchProductInPlace(x, { note }, '备注已保存')}
          />
        )}
      </Drawer>
    </div>
  )
}
