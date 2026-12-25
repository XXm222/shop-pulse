import { BoardSkeleton, LoadingStatus, Refresh } from './BoardLoading'
import { Sidebar, FoldButton } from './Sidebar'
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { App, Button, ConfigProvider, Drawer, Select, Segmented, Result, Spin } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { CalendarDays, ChevronLeft, ChevronRight, ArrowDownToLine, ArrowLeft } from 'lucide-react'
import { BrowserRouter, useNavigate, useLocation } from 'react-router-dom'
import { industryPage, parseLocation, sectionOf, toPage, PageContext } from './routes'
import Workspace, { PageTabs } from './Workspace'
import './workspace.css'
import brand from './brand.json'
import { Context } from './ui'
import type { Report, View, Go, Dataset, Command, Issue } from './model'
import Industry from './Industry'
import Dashboard from './Dashboard'
import Details, { captions, download } from './Details'
import ChatQcPage from './ChatQcPage'
import { AuthProvider, readCsrfToken, redirectToLogin, useAuth } from './auth'
import { UserMenu } from './UserMenu'
import './dashboard.css'
import './polish.css'
import './suite.css'

const ApiDocs = lazy(() => import('./ApiDocs'))
const Login = lazy(() => import('./Login'))

const yesterday = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', {
  timeZone: 'Asia/Shanghai',
})
const container = document.getElementById('app')!
function resize() {
  const gutter = container.dataset.nav === 'wide' ? 112 : 0
  const w = innerWidth,
    h = innerHeight,
    z = Math.min(w / (1200 + gutter), h / 695, Math.max(1, Math.min(1.12, w / (1860 + gutter), h / 1040)))
  container.classList.toggle('short', h / z < 745)
  const style = document.documentElement.style
  style.setProperty('--zoom', String(z))
  style.setProperty('--vh', h / z + 'px')
  style.setProperty('--vw', w / z + 'px')
  style.setProperty('--font', Math.max(12.4, Math.min(15, (w / z - gutter) / 118, h / z / 68)) + 'px')
}
resize()
let resizeFrame = 0
window.addEventListener('resize', () => {
  if (resizeFrame) return
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0
    resize()
  })
})

async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch('/api/' + url, options)
  if (res.status === 401) {
    redirectToLogin()
    throw new Error('登录状态已过期，请重新登录')
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null)
    throw new Error(typeof body?.detail === 'string' ? body.detail : '请求失败 ' + res.status)
  }
  return res.json()
}

const choices = (a: string[], title: string) =>
  ['', ...a].map((value) => ({ value, label: value || title }))

function Root() {
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem('shop-pulse.nav') !== 'mini'
    } catch {
      return true
    }
  })
  useLayoutEffect(() => {
    const state = expanded ? 'wide' : 'mini'
    container.dataset.nav = state
    resize()
    try {
      localStorage.setItem('shop-pulse.nav', state)
    } catch {
      /* Keep in memory if storage is disabled. */
    }
  }, [expanded])

  const location = useLocation(),
    navigate = useNavigate()
  const { config: authConfig, user: authUser, loading: authLoading } = useAuth()
  const { filters, section, view, params } = parseLocation(location.pathname, location.search)
  const { mode, platform, team, day: requestedDay } = filters
  const cleanPath = location.pathname.replace(/\/$/, '')
  const industry = cleanPath === '/industry'
  const chatsPage = cleanPath === '/chats'
  const apiDocs = cleanPath === '/api-docs'
  const loginPage = cleanPath === '/login'
  const authBlocked = authLoading || (!!authConfig?.auth_enabled && !authUser)

  useLayoutEffect(() => {
    container.dataset.surface = loginPage ? 'login' : apiDocs ? 'api-docs' : industry ? 'industry' : 'shop'
    resize()
  }, [industry, apiDocs, loginPage])

  const [data, load] = useState<Dataset[]>([])
  const [result, report] = useState<{ path: string; data: Report }>(),
    [error, fail] = useState(''),
    [busy, loading] = useState(false)
  const [stack, nav] = useState<View[]>([]),
    current = stack.at(-1),
    [refresh, tick] = useState(0)
  const activeUserRef = authUser?.local_user_ref ?? ''

  useEffect(() => {
    load([])
    report(undefined)
    fail('')
    nav([])
  }, [activeUserRef])

  const modeDays = data.filter((x) => x.mode === mode).sort((a, b) => b.day.localeCompare(a.day))
  const d = (requestedDay ? modeDays.find((x) => x.day === requestedDay) : undefined) ?? modeDays[0]
  const dayIndex = d ? modeDays.findIndex((x) => x.day === d.day) : -1
  const prevDay = dayIndex >= 0 ? modeDays[dayIndex + 1] : undefined
  const nextDay = dayIndex > 0 ? modeDays[dayIndex - 1] : undefined
  const base = mode + '/' + d?.day + '/',
    path = base + 'dashboard?' + new URLSearchParams({ platform, team })
  const r = result?.path === path ? result.data : undefined
  const home = section.path === '/'

  function reload() {
    fail('')
    report(undefined)
    tick((x) => x + 1)
  }

  const pickDay = (next: string) => {
    const p = new URLSearchParams(params)
    p.set('mode', mode)
    p.delete('page')
    if (!next || next === modeDays[0]?.day) p.delete('day')
    else p.set('day', next)
    navigate({ pathname: location.pathname, search: p.toString() })
  }

  const change = (patch: Record<string, string>, replace = false) => {
    const p = new URLSearchParams(params)
    if (!('page' in patch)) p.delete('page')
    for (const [name, value] of Object.entries(patch))
      if (value) p.set(name, value)
      else p.delete(name)
    navigate({ pathname: location.pathname, search: p.toString() }, { replace })
  }
  const reset = () => navigate(toPage({ type: view.type }, { mode, team: '', platform: '', day: filters.day }))
  const show = (v: View) => {
    if (
      sectionOf(v.type) &&
      !(v.type === 'scores' && v.key != null) &&
      !(v.type === 'reviews' && String(v.key).startsWith('#'))
    ) {
      navigate(toPage(v, filters))
    } else nav((a) => [...a, v])
  }
  const back = () => nav((a) => a.slice(0, -1))

  useEffect(() => {
    nav([])
    if (loginPage) {
      document.title = '登录 · ShopPulse'
      return
    }
    if (apiDocs) {
      document.title = 'API 接口文档 · ShopPulse'
      return
    }
    const viewTitle = industryPage(new URLSearchParams(location.search).get('view')).title
    document.title = (industry ? viewTitle + ' · 行业监控' : section.heading) + ' · ShopPulse'
  }, [location.key, location.search, section, industry, apiDocs, loginPage])

  const go: Go = (type, key, tab) => show({ type, key, tab })

  useEffect(() => {
    if (industry || apiDocs || loginPage || authBlocked || data.length) return
    const c = new AbortController()
    api<Dataset[]>('datasets', { signal: c.signal })
      .then((rows) => {
        if (!c.signal.aborted) {
          if (!rows.length) fail('暂无可读取的数据集')
          else load(rows)
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
    return () => c.abort()
  }, [industry, apiDocs, loginPage, authBlocked, data.length])

  useEffect(() => {
    if (industry || apiDocs || loginPage || authBlocked || !d) return
    const controller = new AbortController()
    fail('')
    loading(true)
    api<Report>(path, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) report({ path, data: value })
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) loading(false)
      })
    return () => controller.abort()
  }, [path, refresh, d, industry, apiDocs, loginPage, authBlocked])

  async function update(t: Issue, c: Command) {
    const csrf = readCsrfToken('shop_monitor')
    await api(base + 'issues/' + encodeURIComponent(t.id) + '/transitions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRFToken': csrf } : {}),
      },
      body: JSON.stringify({ ...c, version: t.version }),
    })
    tick((x) => x + 1)
  }

  if (loginPage)
    return (
      <Suspense
        fallback={
          <div className="apiDocsBoot">
            <Spin size="large" />
            <span>正在加载登录页…</span>
          </div>
        }
      >
        <Login />
      </Suspense>
    )
  if (authBlocked)
    return (
      <div className="center">
        <Spin size="large" />
      </div>
    )
  if (apiDocs)
    return (
      <Suspense
        fallback={
          <div className="apiDocsBoot">
            <Spin size="large" />
            <span>正在加载 API 接口文档…</span>
          </div>
        }
      >
        <ApiDocs />
      </Suspense>
    )
  if (industry)
    return (
      <Industry
        expanded={expanded}
        toggle={() => setExpanded((x) => !x)}
      />
    )

  if (!chatsPage && (error || (data.length && !d)))
    return (
      <div className="center">
        <Result
          status="warning"
          title={mode === 'real' && data.length && !d ? '暂无实采数据' : '无法加载看板'}
          subTitle={
            mode === 'real' && data.length && !d
              ? '请先启动本地采集器上传实采数据，或切换到 50 店模拟数据体验。'
              : error || '没有对应数据集'
          }
          extra={
            mode === 'real' && data.length && !d ? (
              <Button
                type="primary"
                onClick={() => navigate(toPage({ type: view.type }, { mode: 'demo', team: '', platform: '' }))}
              >
                切换到模拟数据
              </Button>
            ) : (
              <Button aria-label="重试" onClick={() => window.location.reload()}>
                重试
              </Button>
            )
          }
        />
      </div>
    )

  const demo = mode === 'demo'
  const pending = !r || busy
  const meta = result?.data.mode === mode ? result.data : undefined

  return (
    <>
      <header>
        <FoldButton expanded={expanded} toggle={() => setExpanded((x) => !x)} />
        <img src={brand.mark} width="28" alt="" />
        <b>ShopPulse</b>
        <i />
        店铺监控 <ChevronRight /> {home ? '多店经营' : section.heading} <div className="spacer" />
        <span className={demo ? 'sample' : 'ok'}>{demo ? '模拟数据' : '实采快照'}</span>
        <Segmented
          value={mode}
          options={['real', 'demo'].map((value) => {
            const latest = [...data].reverse().find((x) => x.mode === value)
            const count = value === mode && d ? d.shops : latest?.shops
            return {
              value,
              label: (count ?? '—') + (value === 'real' ? ' 店实采' : ' 店模拟'),
            }
          })}
          onChange={(m) => {
            navigate(toPage({ type: view.type }, { mode: m, team: '', platform: '' }))
          }}
        />
        <i />
        <span className="daySwitcher" aria-label="切换业务日期">
          {modeDays.length > 1 && (
            <button
              type="button"
              className="dayStep"
              aria-label="前一天"
              disabled={!prevDay}
              onClick={() => prevDay && pickDay(prevDay.day)}
            >
              <ChevronLeft size={14} />
            </button>
          )}
          <CalendarDays />
          {modeDays.length > 1 && d ? (
            <Select
              size="small"
              variant="borderless"
              aria-label="选择业务日期"
              className="daySelect"
              popupMatchSelectWidth={false}
              value={d.day}
              options={modeDays.map((x) => ({
                value: x.day,
                label: x.day.replace('-', ' 年 ').replace('-', ' 月 ') + ' 日',
              }))}
              onChange={(val) => pickDay(val)}
            />
          ) : (
            <span>{d ? d.day.replace('-', ' 年 ').replace('-', ' 月 ') + ' 日' : '读取日期…'}</span>
          )}
          {modeDays.length > 1 && (
            <button
              type="button"
              className="dayStep"
              aria-label="后一天"
              disabled={!nextDay}
              onClick={() => nextDay && pickDay(nextDay.day)}
            >
              <ChevronRight size={14} />
            </button>
          )}
        </span>
        <UserMenu scope="shop_monitor" />
      </header>
      <Sidebar expanded={expanded} filters={filters} type={view.type} />
      <main className={home ? 'screen' : 'pageFrame'} aria-busy={!chatsPage && pending}>
        {chatsPage ? (
          <ChatQcPage />
        ) : (
          <>
            <div className="title">
              <h1>{section.heading}</h1>
              {r && (
                <span className="day">
                  {r.day === yesterday ? '昨日' : '日报'} · {r.shops.length} 家店
                </span>
              )}
              {pending && (
                <LoadingStatus text={r ? '正在更新' : home ? '正在加载经营数据' : '正在加载明细'} />
              )}
              <PageTabs type={view.type} filters={filters} />
              <div className="spacer" />
              {home && <Refresh busy={pending} refresh={reload} />}
              <Select
                aria-label="选择平台"
                value={platform}
                options={choices(meta?.platforms ?? [], '全部平台')}
                disabled={!meta}
                onChange={(platform) => change({ platform, filter: '', q: '' })}
              />
              {demo && (
                <Select
                  aria-label="选择运营组"
                  value={team}
                  options={choices(meta?.teams ?? [], '全部运营组')}
                  disabled={!meta}
                  onChange={(team) => change({ team, filter: '', q: '' })}
                />
              )}
              <Button onClick={reset}>重置筛选</Button>
              {home && (
                <Button
                  type="primary"
                  icon={<ArrowDownToLine size={15} />}
                  disabled={pending}
                  onClick={() => r && download(r)}
                >
                  导出明细
                </Button>
              )}
            </div>
            {!r ? (
              <BoardSkeleton list={!home} />
            ) : (
              <Context.Provider value={{ r, go, show, back, update }}>
                {home ? (
                  <Dashboard key={path} />
                ) : (
                  <PageContext.Provider value={{ params, change }}>
                    <Workspace key={path + view.type} view={view} section={section} filters={filters} />
                  </PageContext.Provider>
                )}
                <Drawer
                  open={!!current}
                  onClose={() => nav([])}
                  size="min(900px,94vw)"
                  destroyOnHidden
                  title={
                    <>
                      {stack.length > 1 && (
                        <Button type="text" onClick={back} icon={<ArrowLeft size={15} />}>
                          返回
                        </Button>
                      )}{' '}
                      {captions[current?.type || '']}
                    </>
                  }
                  extra={
                    <small>
                      {r.day}　{demo ? '模拟' : '实采'} · {platform || '全平台'} / {team || '全部组'} ·{' '}
                      {r.shops.length} 家
                    </small>
                  }
                >
                  {stack.map((v, i) => (
                    <div hidden={i !== stack.length - 1} key={i + '-' + v.type} className="details">
                      <Details v={v} />
                    </div>
                  ))}
                </Drawer>
              </Context.Provider>
            )}
          </>
        )}
      </main>
    </>
  )
}

createRoot(container).render(
  <ConfigProvider
    locale={zhCN}
    theme={{
      token: {
        colorPrimary: '#00777a',
        colorText: '#1d2530',
        colorBgBase: '#ffffff',
        colorBgContainer: '#ffffff',
        colorBgLayout: '#ffffff',
        colorBorder: '#e0e4e8',
        colorBorderSecondary: '#eef0f2',
        borderRadius: 6,
        fontFamily: '"Helvetica Neue",Arial,"PingFang SC",sans-serif',
      },
    }}
  >
    <App component={false}>
      <BrowserRouter>
        <AuthProvider>
          <Root />
        </AuthProvider>
      </BrowserRouter>
    </App>
  </ConfigProvider>,
)
