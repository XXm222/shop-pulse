import { useEffect, useState } from 'react'
import { App, Button, Drawer, Empty, Form, Input, InputNumber, Result, Select, Spin, Switch, Tag, Tooltip } from 'antd'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { readCsrfToken, redirectToLogin, useAuth } from './auth'
import { CollectionTabs } from './CollectionTabs'
import { LoadingStatus } from './BoardLoading'
import './intelCollection.css'

type Task = {
  key: string
  name: string
  enabled: boolean
  start_minute: number
  weekday: number | null
  line: string
  product_lines: string[]
  revision: number
  retries: number
  retry_minutes: number
  notify_failure: boolean
  next_at: string | null
  last_at: string | null
}
type Limit = { line: string; name: string; revision: number; collection: number | null }
type Progress = {
  key: string
  name: string
  line: string
  line_name: string
  accepted: number
  target: number | null
  rounds?: number
  note: string
  terms: string[]
}
type Receipt = {
  id: number
  finished_at: string
  connector: string
  received: number
  added: number
  failed: boolean
  round_number: number | null
}
type Batch = {
  id: string
  task: string
  status: string
  scheduled: boolean
  last_at: string
  local?: boolean
  stopping?: boolean
  added: number | null
  reviews: number | null
  error?: string
  retry?: string
}
type Rules = { revision: number; enabled: boolean; extra_rules: string; template: string }
type Provider = {
  key: 'volc' | 'deepseek' | 'tikhub' | 'onebound'
  name: string
  kind: 'search_ai' | 'ecommerce_api'
  platforms: string[]
  capabilities: string[]
  pricing_note: string
  env_keys: string[]
  mode: 'direct_key' | 'rd_gateway' | 'unconfigured'
  configured: boolean
  enabled: boolean
  daily_limit: number
  revision: number
  calls: number
  succeeded: number
  failed: number
  items: number
  avg_ms: number
  last_error: string
}
type Board = {
  offline?: boolean
  active: boolean
  owner: string
  conflict: boolean
  day: string
  today: string
  asOf: string
  agent: Rules
  limits: Limit[]
  tasks: Task[]
  progress: Progress[]
  receipts: Receipt[]
  events: Batch[]
  providers?: Provider[]
  competitor_brands?: string[]
  domestic_stats?: { total: number; domestic: number; overseas: number }
}
type Trace = {
  id: number
  scope: string
  rules: Rules
  queries: { primary: string; supplement: string; sites: string[] }[]
  records: { title: string; text: string; url: string; source: string }[]
}
type Edit =
  | { type: 'plan'; row: Task }
  | { type: 'limit'; row: Limit }
  | { type: 'rules'; row: Rules }
  | { type: 'provider_limit'; row: Provider }
const modeLabel: Record<Provider['mode'], { text: string; color: string }> = {
  direct_key: { text: '直连 Key', color: 'green' },
  rd_gateway: { text: '研发网关', color: 'cyan' },
  unconfigured: { text: '待配置 Key', color: 'default' },
}
const url = '/api/industry/collection'
const labels: Record<string, string> = {
  done: '已完成',
  queued: '等待执行',
  running: '执行中',
  paused: '已暂停',
  error: '失败',
  web_archive: '每日联网采集',
  feedback: '用户评价增量归档',
}
const clock = (m: number) =>
  [Math.floor(m / 60), m % 60].map((v) => String(v).padStart(2, '0')).join(':')
const week = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const nameOf = (x: string) => x.replace(/^细分采集 · /, '')
async function api<T>(path: string, signal?: AbortSignal, body?: object): Promise<T> {
  const res = await fetch(url + path, {
    signal,
    cache: 'no-store',
    method: body ? 'POST' : 'GET',
    headers: body
      ? { 'Content-Type': 'application/json', 'X-CSRFToken': readCsrfToken('industry_monitor') }
      : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  if (res.status === 401) redirectToLogin()
  if (!res.ok) {
    const msg = (await res.json().catch(() => ({}))).detail
    throw Error(typeof msg === 'string' ? msg : '操作失败，请核对输入或网络')
  }
  return res.json()
}
function Editor({
  edit,
  limits,
  busy,
  close,
  send,
}: {
  edit: Edit
  limits: Limit[]
  busy: boolean
  close: () => void
  send: (v: object) => Promise<void>
}) {
  const plan = edit.type === 'plan' ? edit.row : null
  const defaults = plan
    ? {
        ...plan,
        time: clock(plan.start_minute),
        weekday: plan.weekday ?? -1,
        product_lines: plan.product_lines.length ? plan.product_lines : plan.line ? [plan.line] : [],
      }
    : edit.row
  const save = (v: Record<string, any>) => {
    const payload = { action: edit.type, revision: edit.row.revision }
    if (plan) {
      const [h, m] = v.time.split(':').map(Number)
      return send({
        ...payload,
        key: plan.key,
        start_minute: h * 60 + m,
        weekday: v.weekday < 0 ? null : v.weekday,
        enabled: v.enabled,
        product_lines: v.product_lines || [],
        retries: v.retries,
        retry_minutes: v.retry_minutes,
        notify_failure: plan.notify_failure,
      })
    }
    if (edit.type === 'limit')
      return send({ ...payload, line: edit.row.line, collection: v.collection ?? null })
    if (edit.type === 'provider_limit')
      return send({
        ...payload,
        provider: edit.row.key,
        daily_limit: v.daily_limit ?? 0,
        enabled: v.enabled,
      })
    return send({ ...payload, enabled: v.enabled, extra_rules: v.extra_rules || '' })
  }
  return (
    <Drawer
      open
      onClose={close}
      title={
        plan?.name ||
        (edit.type === 'limit'
          ? edit.row.name + ' · 每日目标'
          : edit.type === 'provider_limit'
            ? edit.row.name + ' · 每日调用配额'
            : '采集审核规则')
      }
      size={500}
    >
      <Form layout="vertical" initialValues={defaults} onFinish={save}>
        {edit.type === 'plan' && (
          <>
            <Form.Item name="enabled" label="启用本机定时任务" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name="weekday" label="执行周期">
              <Select options={['每天', ...week].map((label, i) => ({ label, value: i - 1 }))} />
            </Form.Item>
            <Form.Item
              name="time"
              label="执行时间（北京时间）"
              rules={[{ required: true, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ }]}
            >
              <Input type="time" />
            </Form.Item>
            <Form.Item name="product_lines" label="产品线" extra="留空代表全部产品线">
              <Select
                allowClear
                mode="multiple"
                maxCount={edit.row.key === 'feedback' ? 1 : limits.length}
                options={limits.map((r) => ({ value: r.line, label: r.name }))}
              />
            </Form.Item>
            <Form.Item name="retries" label="最多重试次数" rules={[{ required: true }]}>
              <InputNumber min={0} max={8} precision={0} />
            </Form.Item>
            <Form.Item name="retry_minutes" label="重试间隔（分钟）" rules={[{ required: true }]}>
              <InputNumber min={1} max={240} precision={0} />
            </Form.Item>
          </>
        )}
        {edit.type === 'limit' && (
          <Form.Item
            name="collection"
            label="每个细分类目的每日目标"
            extra="留空默认 10 条，填 0 暂停该产品线。只影响后续新批次。"
          >
            <InputNumber min={0} max={2147483647} precision={0} />
          </Form.Item>
        )}
        {edit.type === 'provider_limit' && (
          <>
            <Form.Item name="enabled" label="启用此 API 通道" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              name="daily_limit"
              label="每日调用次数上限"
              extra={edit.row.pricing_note + ' · 环境变量：' + edit.row.env_keys.join(' / ')}
              rules={[{ required: true }]}
            >
              <InputNumber min={0} max={100000} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </>
        )}
        {edit.type === 'rules' && (
          <>
            <Form.Item name="enabled" valuePropName="checked" label="允许新批次联网采集">
              <Switch />
            </Form.Item>
            <Form.Item
              name="extra_rules"
              label="补充审核要求"
              extra="对新批次生效。已开始的批次和后续补采沿用原审核版本。"
            >
              <Input.TextArea rows={5} showCount maxLength={4000} />
            </Form.Item>
            <details className="icDetails">
              <summary>查看当前完整审核要求 · 第 {edit.row.revision} 版</summary>
              {edit.row.template}
            </details>
          </>
        )}
        <Button type="primary" loading={busy} htmlType="submit">
          保存到本机
        </Button>
      </Form>
    </Drawer>
  )
}

export default function IntelCollection() {
  const { user, config } = useAuth()
  const { message, modal } = App.useApp()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const day = params.get('day') || ''
  const [data, set] = useState<Board>(),
    [error, fail] = useState(''),
    [rev, refresh] = useState(0),
    [busy, wait] = useState(false),
    [saving, save] = useState(false)
  const [edit, change] = useState<Edit>(),
    [filter, choose] = useState(''),
    [receipt, open] = useState<number>(),
    [trace, details] = useState<Trace>(),
    [traceError, report] = useState('')
  const admin = user?.role === 'admin' || (config != null && !config.auth_enabled)
  useEffect(() => {
    if (!admin) return
    const c = new AbortController()
    wait(true)
    fail('')
    api<Board>(day ? '?day=' + day : '', c.signal)
      .then((r) => {
        if (!c.signal.aborted) set(r)
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
      .finally(() => {
        if (!c.signal.aborted) wait(false)
      })
    return () => c.abort()
  }, [day, rev, admin])
  useEffect(() => {
    if (!receipt) return
    const c = new AbortController()
    details(undefined)
    report('')
    api<Trace>('?receipt=' + receipt, c.signal)
      .then((r) => {
        if (!c.signal.aborted) details(r)
      })
      .catch((e) => {
        if (!c.signal.aborted) report(e.message)
      })
    return () => c.abort()
  }, [receipt])
  const reload = () => refresh((x) => x + 1)
  useEffect(() => {
    if (busy || error || !data?.events.some((e) => e.local && ['running', 'queued'].includes(e.status)))
      return
    const id = setTimeout(reload, 20000)
    return () => clearTimeout(id)
  }, [busy, error, data])
  async function send(command: object) {
    save(true)
    try {
      await api('/actions', undefined, command)
      change(undefined)
      message.success('本机任务已更新')
      reload()
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      save(false)
    }
  }
  if (!admin) return <Result status="403" title="情报采集管理仅限行业监控管理员" />
  const header = (
    <div className="icToolbar">
      <h1>采集管理</h1>
      <CollectionTabs intel />
      <div style={{ flex: 1 }} />
      {data && (
        <>
          <small>更新于 {data.asOf.slice(5, 16)}</small>
          <input
            aria-label="采集日"
            type="date"
            max={data.today}
            value={day || data.today}
            onChange={(e) => {
              choose('')
              set(undefined)
              setParams({ view: 'history', source: 'intel', day: e.target.value })
            }}
          />
        </>
      )}
      <Button icon={<RefreshCw size={14} />} loading={busy} onClick={reload}>
        刷新
      </Button>
      <Button onClick={() => navigate('/industry?view=intel')}>行业情报</Button>
    </div>
  )
  if (error || !data)
    return (
      <div>
        {header}
        <div className="icLoading">
          {error ? (
            <Result status="warning" title={error} extra={<Button onClick={reload}>重试</Button>} />
          ) : (
            <LoadingStatus text="正在读取采集计划和归档回执" />
          )}
        </div>
      </div>
    )
  const today = data.day === data.today
  const can = data.active && !data.conflict
  const progress = data.progress.filter((r) => r.target != null && r.target > 0)
  const receipts = data.receipts.filter((r) => !filter || nameOf(r.connector) === filter)
  const total = (key: 'received' | 'added') => data.receipts.reduce((v, r) => v + r[key], 0)
  const target = progress.reduce((v, r) => v + r.target!, 0)
  const accepted = progress.reduce((v, r) => v + r.accepted, 0)
  const done = progress.filter((r) => r.accepted >= r.target!).length
  const state = data.offline
    ? '共享库离线 · 仅显示本机计划'
    : data.conflict
      ? '研发侧仍启用 · 已阻止重复采集'
      : data.active
        ? '本机调度运行中'
        : '本机未接管'
  return (
    <div className="icBoard">
      {header}
      <div className="icMetrics">
        {[
          ['达标类目', progress.length ? done + ' / ' + progress.length : '—'],
          ['有效入库 / 目标', target ? accepted + ' / ' + target : '—'],
          ['取回资料', total('received') + ' 条'],
          ['新增原文', total('added') + ' 条'],
          [
            '国内一手占比',
            data.domestic_stats && data.domestic_stats.total > 0
              ? `${data.domestic_stats.domestic} / ${data.domestic_stats.total} (${((data.domestic_stats.domestic / data.domestic_stats.total) * 100).toFixed(1)}%)`
              : data.receipts.length + ' 份',
          ],
        ].map(([label, v]) => (
          <div key={label}>
            {label}
            <b>{data.offline && label !== '国内一手占比' ? '—' : v}</b>
          </div>
        ))}
      </div>
      {!!data.providers?.length && (
        <section className="icProviders">
          <div className="icHead">
            <h2>API 采集通道与配额</h2>
            <small>
              {data.competitor_brands?.length
                ? '已联动竞品品牌：' + data.competitor_brands.slice(0, 8).join(' / ')
                : '并发检索（4路×8条）· 竞品品牌自动注入'}
            </small>
          </div>
          <div className="icProviderGrid">
            {data.providers.map((p) => {
              const badge = modeLabel[p.mode]
              const ratio = p.daily_limit > 0 ? Math.min(100, (p.calls / p.daily_limit) * 100) : 0
              return (
                <div key={p.key} className={'icProviderCard' + (p.configured && p.enabled ? '' : ' icMuted')}>
                  <div className="icProviderTop">
                    <strong>{p.name}</strong>
                    <Tag color={p.enabled ? badge.color : 'orange'} style={{ marginInlineEnd: 0 }}>
                      {p.enabled ? badge.text : '已禁用'}
                    </Tag>
                  </div>
                  <Tooltip title={p.pricing_note}>
                    <div className="icProviderPlats">{p.platforms.slice(0, 5).join(' · ')}</div>
                  </Tooltip>
                  <div className="icProviderFoot">
                    <span title={p.last_error || ''}>
                      今日 <b>{p.calls}</b> / {p.daily_limit} 次
                      {p.avg_ms > 0 ? ` · ${p.avg_ms}ms` : ''}
                      {p.failed > 0 ? ` · 失败 ${p.failed}` : ''}
                    </span>
                    <Button
                      size="small"
                      type="link"
                      disabled={!can}
                      onClick={() => change({ type: 'provider_limit', row: p })}
                    >
                      配额
                    </Button>
                  </div>
                  <div className="icProviderBar">
                    <i style={{ width: ratio + '%' }} />
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      )}
      <div className="icPlans">
        <section>
          <div className="icHead">
            <h2>采集计划</h2>
            <span className={can && !data.offline ? 'icOk' : 'icWarn'}>{state}</span>
          </div>
          {data.tasks
            .filter((t) => labels[t.key])
            .map((t) => (
              <div className="icPlan" key={t.key}>
                <strong>{t.name}</strong>
                <span>
                  {t.weekday === null ? '每天' : week[t.weekday]} {clock(t.start_minute)}
                </span>
                <span className={t.enabled ? 'icOk' : ''}>{t.enabled ? '已启用' : '已暂停'}</span>
                <small>{t.next_at ? '下次 ' + t.next_at.slice(5, 16) : '未排期'}</small>
                <Button
                  size="small"
                  type="link"
                  disabled={!can}
                  onClick={() => change({ type: 'plan', row: t })}
                >
                  配置
                </Button>
                <Button
                  size="small"
                  disabled={
                    !can ||
                    !today ||
                    data.offline ||
                    saving ||
                    data.events.some(
                      (e) => (e.task === t.key && e.status === 'done') || (e.task === t.key && e.local),
                    ) ||
                    (t.key === 'web_archive' && !data.agent.enabled)
                  }
                  onClick={() =>
                    modal.confirm({
                      title: '立即执行' + t.name + '？',
                      content: '使用今天的任务名额，联网检索会使用已配置的服务额度。',
                      okText: '执行',
                      cancelText: '取消',
                      onOk: () => send({ action: 'run', key: t.key }),
                    })
                  }
                >
                  执行
                </Button>
              </div>
            ))}
        </section>
        <section>
          <div className="icHead">
            <h2>执行记录</h2>
            <small>{data.day} · 北京时间</small>
          </div>
          <div className="icScroll">
            {data.events.map((e) => (
              <div key={e.id} className="icEvent">
                <span>{e.last_at.slice(11, 19)}</span>
                <strong>{labels[e.task]}</strong>
                <span>{e.local ? '本机' : '研发历史'}</span>
                <span className={e.status === 'done' ? 'icOk' : 'icWarn'} title={e.error || e.retry}>
                  {e.stopping ? '正在暂停' : labels[e.status] || '待核实'}
                </span>
                {e.local && today && e.status !== 'done' ? (
                  <Button
                    type="link"
                    size="small"
                    disabled={saving || e.stopping || !can}
                    onClick={() =>
                      send({
                        action: ['queued', 'running'].includes(e.status) ? 'pause' : 'resume',
                        event: e.id,
                      })
                    }
                  >
                    {['queued', 'running'].includes(e.status) ? '暂停' : '继续'}
                  </Button>
                ) : (
                  <b>新增 {e.reviews ?? e.added ?? '—'}</b>
                )}
              </div>
            ))}
            {!data.events.length && <small>当日暂无执行记录</small>}
          </div>
        </section>
      </div>
      <div className="icBottom">
        <section>
          <div className="icHead">
            <h2>细分类目进度</h2>
            <Button type="link" size="small" onClick={() => change({ type: 'rules', row: data.agent })}>
              审核规则 · {data.agent.enabled ? '第 ' + data.agent.revision + ' 版' : '已暂停'}
            </Button>
          </div>
          <div className="icGrid icScope icLabel">
            <span>产品线</span>
            <span>细分类目</span>
            <span>有效入库 / 目标</span>
            <span>轮次</span>
            <span>目标设置</span>
          </div>
          <div className="icScroll">
            {data.offline && (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="连接恢复后刷新类目进度" />
            )}
            {data.progress.map((r) => (
              <div className={'icGrid icScope' + (filter === r.name ? ' icChosen' : '')} key={r.key}>
                <span>{r.line_name}</span>
                <button
                  className="icLink"
                  title={r.terms.join(' / ')}
                  onClick={() => choose(filter === r.name ? '' : r.name)}
                >
                  {r.name}
                </button>
                <div className="icBar">
                  <i>
                    <i
                      style={{
                        width: Math.min(100, r.target ? (r.accepted / r.target) * 100 : 0) + '%',
                      }}
                    />
                  </i>
                  <b>
                    {r.accepted} / {r.target ?? '—'}
                  </b>
                </div>
                <span>{r.rounds ?? '—'}</span>
                <Button
                  disabled={!can}
                  type="link"
                  size="small"
                  onClick={() =>
                    change({ type: 'limit', row: data.limits.find((x) => x.line === r.line)! })
                  }
                >
                  调整
                </Button>
              </div>
            ))}
          </div>
          <small>点击类目查看对应回执。调整目标对同一产品线下的每个类目生效。</small>
        </section>
        <section>
          <div className="icHead">
            <h2>检索与归档回执</h2>
            {filter ? (
              <Button size="small" onClick={() => choose('')}>
                {filter} ×
              </Button>
            ) : (
              <small>按归档时间倒序 · {receipts.length} 份</small>
            )}
          </div>
          <div className="icGrid icReceipt icLabel">
            <span>时间</span>
            <span>细分类目</span>
            <span>轮次</span>
            <span>取回</span>
            <span>新增</span>
            <span>详情</span>
          </div>
          <div className="icScroll">
            {receipts.map((r) => (
              <button key={r.id} className="icGrid icReceipt" onClick={() => open(r.id)}>
                <span>{r.finished_at.slice(11, 19)}</span>
                <span>{nameOf(r.connector)}</span>
                <span>{r.round_number ?? '—'}</span>
                <span>{r.received}</span>
                <b className={r.failed ? 'icWarn' : 'icOk'}>{r.failed ? '异常' : r.added}</b>
                <ChevronRight size={14} />
              </button>
            ))}
            {!receipts.length && (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={data.offline ? '共享资料库暂时不可用' : '当日暂无回执'}
              />
            )}
          </div>
          <small>取回资料经来源审核、去重和目标限额筛选后入库。</small>
        </section>
      </div>
      {edit && (
        <Editor
          edit={edit}
          limits={data.limits}
          busy={saving}
          close={() => change(undefined)}
          send={send}
        />
      )}
      <Drawer open={!!receipt} onClose={() => open(undefined)} title={'采集回执 #' + receipt} size={620}>
        {traceError ||
          (!trace || trace.id !== receipt ? (
            <Spin />
          ) : (
            <article className="icTrace">
              <h3>{trace.scope || '采集记录'}</h3>
              <h4>检索词 · {trace.queries.length} 组</h4>
              {trace.queries.map((q, i) => (
                <p key={i}>
                  {q.primary}
                  <br />
                  {q.supplement}
                  <br />
                  {q.sites?.join(' · ')}
                </p>
              ))}
              <h4>归档原文 · {trace.records.length} 条</h4>
              {trace.records.map((r, i) => (
                <p key={i}>
                  {r.text}
                  <br />
                  <a href={r.url} target="_blank" rel="noreferrer">
                    {r.source} ↗
                  </a>
                </p>
              ))}
              {trace.rules.template && (
                <details className="icDetails">
                  <summary>本批审核规则 · 第 {trace.rules.revision} 版</summary>
                  {trace.rules.template}
                </details>
              )}
            </article>
          ))}
      </Drawer>
    </div>
  )
}
