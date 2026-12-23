import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { App, Button, Empty, Input, Select } from 'antd'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Database,
  ExternalLink,
  FileJson,
  Image as ImageIcon,
  Info,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  Terminal,
} from 'lucide-react'
import brand from './brand.json'
import { readCsrfToken } from './auth'
import { UserMenu } from './UserMenu'
import {
  API_ENDPOINTS,
  API_GROUPS,
  buildCodeSnippets,
  buildRequestUrl,
  type ApiEndpointDoc,
  type HttpMethod,
} from './apiDocsData'
import './apiDocs.css'

type CodeLang = 'curl' | 'python' | 'javascript'

interface TryResponse {
  status: number
  statusText: string
  elapsedMs: number
  sizeBytes: number
  contentType: string
  bodyText: string
  imageUrl?: string
  networkError?: string
}

function initialParamMap(params?: { name: string; defaultValue?: string }[]) {
  const out: Record<string, string> = {}
  for (const p of params ?? []) out[p.name] = p.defaultValue ?? ''
  return out
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function statusClass(code: number): string {
  if (code >= 200 && code < 300) return 's2'
  if (code >= 400 && code < 500) return 's4'
  return 's5'
}

function resolveInitialId(): string {
  const hash = window.location.hash.replace(/^#/, '').trim()
  if (hash && API_ENDPOINTS.some((e) => e.id === hash)) return hash
  return API_ENDPOINTS[0].id
}

export default function ApiDocs() {
  const { message, modal } = App.useApp()
  const [selectedId, setSelectedId] = useState<string>(resolveInitialId)
  const [query, setQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState<'ALL' | HttpMethod>('ALL')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [guideOpen, setGuideOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const [baseUrl, setBaseUrl] = useState(() => window.location.origin || 'http://127.0.0.1:8005')
  const [codeLang, setCodeLang] = useState<CodeLang>('curl')
  const [copiedKey, setCopiedKey] = useState('')

  const endpoint = useMemo(
    () => API_ENDPOINTS.find((e) => e.id === selectedId) ?? API_ENDPOINTS[0],
    [selectedId],
  )

  const [pathValues, setPathValues] = useState<Record<string, string>>(() =>
    initialParamMap(endpoint.pathParams),
  )
  const [queryValues, setQueryValues] = useState<Record<string, string>>(() =>
    initialParamMap(endpoint.queryParams),
  )
  const [bodyText, setBodyText] = useState<string>(() => endpoint.defaultBody ?? '')
  const [bodyError, setBodyError] = useState('')
  const [sending, setSending] = useState(false)
  const [response, setResponse] = useState<TryResponse | null>(null)
  const imageUrlRef = useRef<string | undefined>(undefined)
  const abortRef = useRef<AbortController | null>(null)

  const revokePreviewUrl = () => {
    if (imageUrlRef.current) {
      URL.revokeObjectURL(imageUrlRef.current)
      imageUrlRef.current = undefined
    }
  }

  const cancelInFlight = () => {
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
  }

  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash.replace(/^#/, '').trim()
      if (hash && API_ENDPOINTS.some((e) => e.id === hash)) setSelectedId(hash)
    }
    window.addEventListener('hashchange', onHash)
    return () => {
      window.removeEventListener('hashchange', onHash)
      cancelInFlight()
      revokePreviewUrl()
    }
  }, [])

  useEffect(() => {
    cancelInFlight()
    setSending(false)
    setPathValues(initialParamMap(endpoint.pathParams))
    setQueryValues(initialParamMap(endpoint.queryParams))
    setBodyText(endpoint.defaultBody ?? '')
    setBodyError('')
    revokePreviewUrl()
    setResponse(null)
  }, [endpoint])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return API_ENDPOINTS.filter((item) => {
      if (methodFilter !== 'ALL' && item.method !== methodFilter) return false
      if (!q) return true
      const groupTitle = API_GROUPS.find((g) => g.id === item.group)?.title ?? ''
      return (
        item.path.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        groupTitle.toLowerCase().includes(q)
      )
    })
  }, [query, methodFilter])

  const snippets = useMemo(
    () => buildCodeSnippets(endpoint, baseUrl, pathValues, queryValues, bodyText),
    [endpoint, baseUrl, pathValues, queryValues, bodyText],
  )

  const relativeRequestUrl = useMemo(
    () => buildRequestUrl(endpoint.path, pathValues, queryValues, ''),
    [endpoint.path, pathValues, queryValues],
  )

  function selectEndpoint(id: string) {
    setSelectedId(id)
    if (window.location.hash !== '#' + id) {
      window.history.replaceState(null, '', '/api-docs#' + id)
    }
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      message.success('已复制到剪贴板')
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? '' : curr)), 1600)
    } catch {
      message.error('复制失败，请手动选中复制')
    }
  }

  function formatBodyJson() {
    try {
      const parsed = JSON.parse(bodyText)
      setBodyText(JSON.stringify(parsed, null, 2))
      setBodyError('')
    } catch (e) {
      setBodyError('JSON 语法有误：' + (e instanceof Error ? e.message : '无法解析'))
    }
  }

  async function executeRequest(target: ApiEndpointDoc, reqUrl: string, payload?: string) {
    cancelInFlight()
    revokePreviewUrl()
    const controller = new AbortController()
    abortRef.current = controller
    setSending(true)
    const started = performance.now()
    try {
      const init: RequestInit = { method: target.method, signal: controller.signal }
      if (target.method !== 'GET') {
        const csrf = readCsrfToken('shop_monitor')
        init.headers = {
          'Content-Type': 'application/json',
          ...(csrf ? { 'X-CSRFToken': csrf } : {}),
        }
        init.body = payload ?? '{}'
      }
      const res = await fetch(reqUrl, init)
      const elapsedMs = Math.round(performance.now() - started)
      const contentType = res.headers.get('content-type') || ''

      if (contentType.startsWith('image/')) {
        const blob = await res.blob()
        if (controller.signal.aborted) return
        const objUrl = URL.createObjectURL(blob)
        imageUrlRef.current = objUrl
        setResponse({
          status: res.status,
          statusText: res.statusText || 'OK',
          elapsedMs,
          sizeBytes: blob.size,
          contentType,
          bodyText: '',
          imageUrl: objUrl,
        })
        return
      }

      const raw = await res.text()
      if (controller.signal.aborted) return
      const sizeBytes = new Blob([raw]).size
      let formatted = raw
      if (contentType.includes('application/json') || raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
        try {
          formatted = JSON.stringify(JSON.parse(raw), null, 2)
        } catch {
          formatted = raw
        }
      }
      setResponse({
        status: res.status,
        statusText: res.statusText || '',
        elapsedMs,
        sizeBytes,
        contentType,
        bodyText: formatted,
      })
    } catch (err) {
      if (controller.signal.aborted) return
      const elapsedMs = Math.round(performance.now() - started)
      setResponse({
        status: 0,
        statusText: 'NETWORK_ERROR',
        elapsedMs,
        sizeBytes: 0,
        contentType: '',
        bodyText: '',
        networkError: err instanceof Error ? err.message : '网络请求失败',
      })
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setSending(false)
      }
    }
  }

  function handleSendClick() {
    for (const p of endpoint.pathParams ?? []) {
      if (p.required && !(pathValues[p.name] ?? '').trim()) {
        message.warning(`请填写路径参数 ${p.name}`)
        return
      }
    }
    for (const q of endpoint.queryParams ?? []) {
      if (q.required && !(queryValues[q.name] ?? '').trim()) {
        message.warning(`请填写必填查询参数 ${q.name}`)
        return
      }
    }

    let normalizedPayload: string | undefined
    if (endpoint.method !== 'GET') {
      try {
        normalizedPayload = JSON.stringify(JSON.parse(bodyText || '{}'))
        setBodyError('')
      } catch (e) {
        setBodyError('JSON 格式无效，请修正后再发送：' + (e instanceof Error ? e.message : ''))
        return
      }
    }

    if (endpoint.mutates) {
      const targetDb =
        endpoint.mutates === 'sqlite'
          ? '本地 SQLite（backend/runtime/shop.sqlite3）'
          : endpoint.mutates === 'local' ? '本机研发看板快照' : '本机行业 PostgreSQL 数据库'
      modal.confirm({
        title: `确认执行写操作：${endpoint.method} ${endpoint.title}`,
        content: (
          <div>
            <p style={{ margin: '0 0 8px' }}>
              该请求会直接写入 <strong>{targetDb}</strong>，请确认参数无误后再继续。
            </p>
            <code className="apiDocsMono">{relativeRequestUrl}</code>
          </div>
        ),
        okText: '确认发送',
        cancelText: '取消',
        okButtonProps: { danger: true },
        onOk: () => executeRequest(endpoint, relativeRequestUrl, normalizedPayload),
      })
      return
    }

    void executeRequest(endpoint, relativeRequestUrl, normalizedPayload)
  }

  return (
    <div className="apiDocsRoot">
      <header className="apiDocsTopbar">
        <div className="apiDocsBrand">
          <img src={brand.mark} alt="" />
          <span className="apiDocsBrandTitle">ShopPulse</span>
          <span className="apiDocsBrandSub">API 接口文档</span>
          <span className="apiDocsCountPill">{API_ENDPOINTS.length} 个接口</span>
        </div>

        <div className="apiDocsBaseWrap">
          <span className="apiDocsBaseLabel">示例 Base URL</span>
          <Input
            size="small"
            className="apiDocsBaseInput"
            aria-label="示例 Base URL"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://127.0.0.1:8005"
          />
        </div>

        <div className="apiDocsTopLinks">
          <a className="apiDocsTopLink" href="/openapi.json" target="_blank" rel="noreferrer">
            <FileJson size={14} /> OpenAPI JSON
          </a>
          <a className="apiDocsTopLink" href="/docs" target="_blank" rel="noreferrer">
            <ExternalLink size={14} /> Swagger
          </a>
          <Link className="apiDocsTopLink apiDocsTopLinkPrimary" to="/">
            <ArrowLeft size={14} /> 返回看板
          </Link>
          <UserMenu />
        </div>
      </header>

      <div className="apiDocsShell">
        <aside className="apiDocsNav" aria-label="API 接口目录">
          <div className="apiDocsNavControls">
            <Input
              allowClear
              prefix={<Search size={14} style={{ color: '#8c96a4' }} />}
              placeholder="搜索路径、接口名或关键词…"
              aria-label="搜索接口"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="apiDocsMethodTabs" role="tablist" aria-label="按请求方法筛选">
              {(['ALL', 'GET', 'POST', 'PATCH', 'PUT'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={methodFilter === m}
                  className={methodFilter === m ? 'active' : ''}
                  onClick={() => setMethodFilter(m)}
                >
                  {m === 'ALL' ? '全部' : m}
                </button>
              ))}
            </div>
          </div>

          <div className="apiDocsNavList">
            {filtered.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的接口" />
            ) : (
              API_GROUPS.map((group) => {
                const items = filtered.filter((x) => x.group === group.id)
                if (!items.length) return null
                const isClosed = !!collapsed[group.id] && !query.trim()
                return (
                  <div key={group.id} className="apiDocsGroup">
                    <button
                      type="button"
                      className="apiDocsGroupHeader"
                      aria-expanded={!isClosed}
                      onClick={() =>
                        setCollapsed((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
                      }
                    >
                      <span className="apiDocsGroupTitle">
                        {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                        {group.title}
                      </span>
                      <span>{items.length}</span>
                    </button>
                    {!isClosed && (
                      <div className="apiDocsGroupItems">
                        {items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            data-endpoint-id={item.id}
                            aria-current={item.id === endpoint.id ? 'true' : undefined}
                            className={
                              'apiDocsNavItem' + (item.id === endpoint.id ? ' active' : '')
                            }
                            onClick={() => selectEndpoint(item.id)}
                          >
                            <span className="apiDocsNavItemTop">
                              <span className={`apiDocsMethodBadge method-${item.method}`}>
                                {item.method}
                              </span>
                              <span className="apiDocsNavItemName">{item.title}</span>
                            </span>
                            <span className="apiDocsNavItemPath">{item.path}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </aside>

        <main className="apiDocsMain">
          <section className="apiDocsGuideCard">
            <button
              type="button"
              className="apiDocsGuideToggle"
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen((v) => !v)}
            >
              <span className="apiDocsGuideToggleLeft">
                <Info size={15} style={{ color: '#00777a' }} />
                调用须知与约定
                <span className="apiDocsGuideHint">
                  本机访问限制 · 乐观锁 version · 常见错误码
                </span>
              </span>
              {guideOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {guideOpen && (
              <div className="apiDocsGuideBody">
                <div className="apiDocsGuideItem">
                  <strong>服务地址与 Host 限制</strong>
                  默认监听 <code>http://127.0.0.1:8005</code>，可通过环境变量 <code>ALLOWED_HOSTS</code> 与 <code>ALLOWED_ORIGINS</code> 配置生产域名。
                </div>
                <div className="apiDocsGuideItem">
                  <strong>乐观锁版本号（version）</strong>
                  异常待办状态流转采用乐观锁，提交前需先查最新 <code>version</code>；并发修改或版本过期将返回 <code>409 Conflict</code>。
                </div>
                <div className="apiDocsGuideItem">
                  <strong>异常待办状态机（phase）</strong>
                  <code>0 待指派</code> --assign--&gt; <code>1 处理中</code> --submit--&gt;{' '}
                  <code>2 待复查</code> --approve--&gt; <code>3 已关闭</code>；待复查可{' '}
                  <code>return</code> 退回处理中，已关闭可 <code>reopen</code> 重开。
                </div>
                <div className="apiDocsGuideItem">
                  <strong>存储与错误码</strong>
                  纯 SQLite 存储（<code>shop.sqlite3</code> 与 <code>chat_qc.sqlite3</code>），无需外部数据库；字段校验失败返回 <code>422</code>；禁止额外字段（<code>extra=&quot;forbid&quot;</code>）。
                </div>
              </div>
            )}
          </section>

          <section className="apiDocsGuideCard">
            <button
              type="button"
              className="apiDocsGuideToggle"
              aria-expanded={mcpOpen}
              onClick={() => setMcpOpen((v) => !v)}
            >
              <span className="apiDocsGuideToggleLeft">
                <Database size={15} style={{ color: '#00777a' }} />
                AI / MCP 数据服务接入（Streamable HTTP）
                <span className="apiDocsGuideHint">
                  {(baseUrl || 'http://127.0.0.1:8005').replace(/\/+$/, '')}/mcp · 5 个只读店铺监控工具
                </span>
              </span>
              {mcpOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {mcpOpen && (
              <div style={{ padding: '12px 16px 16px', borderTop: '1px solid #eef0f2', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: '#596471' }}>
                    给 Dify、Cursor、Antigravity 等 MCP 客户端使用：设置环境变量 <code>MCP_API_TOKEN</code> 后通过 Bearer Token 鉴权（未设置时默认仅放行本机）。全量只读，隔离账号密码表。
                  </span>
                  <Button
                    size="small"
                    icon={copiedKey === 'mcp-cfg' ? <Check size={13} /> : <Copy size={13} />}
                    onClick={() =>
                      copyText(
                        'mcp-cfg',
                        JSON.stringify(
                          {
                            mcpServers: {
                              'shop-pulse': {
                                type: 'streamable-http',
                                url: `${(baseUrl || 'http://127.0.0.1:8005').replace(/\/+$/, '')}/mcp`,
                                headers: { Authorization: 'Bearer <MCP_API_TOKEN>' },
                              },
                            },
                          },
                          null,
                          2,
                        ),
                      )
                    }
                  >
                    {copiedKey === 'mcp-cfg' ? '已复制' : '复制 MCP 配置'}
                  </Button>
                </div>
                <pre className="apiDocsPre">
                  {JSON.stringify(
                    {
                      mcpServers: {
                        'shop-pulse': {
                          type: 'streamable-http',
                          url: `${(baseUrl || 'http://127.0.0.1:8005').replace(/\/+$/, '')}/mcp`,
                          headers: { Authorization: 'Bearer <MCP_API_TOKEN>' },
                        },
                      },
                    },
                    null,
                    2,
                  )}
                </pre>
                <div style={{ fontSize: 12.5, color: '#596471', lineHeight: 1.7 }}>
                  <strong>已暴露 5 个只读工具：</strong>
                  <code>describe_data_catalog</code>（数据目录自发现）、
                  <code>list_shop_datasets</code>、<code>get_shop_dashboard</code>、
                  <code>search_shop_records</code>、<code>query_raw_shop_data</code>（店铺全量原始字段）。
                </div>
              </div>
            )}
          </section>

          <article className="apiDocsCard">
            <div className="apiDocsEndpointHead">
              <div className="apiDocsEndpointTitleRow">
                <h1>{endpoint.title}</h1>
                {endpoint.mutates && (
                  <span className="apiDocsFlag warn">
                    <ShieldAlert size={12} />
                    写入 {endpoint.mutates === 'sqlite' ? 'SQLite' : endpoint.mutates === 'local' ? '研发快照' : 'PostgreSQL'}
                  </span>
                )}
                {endpoint.requiresPg && (
                  <span className="apiDocsFlag info">
                    <Database size={12} /> 依赖 PostgreSQL
                  </span>
                )}
                {endpoint.binaryImage && (
                  <span className="apiDocsFlag teal">
                    <ImageIcon size={12} /> 返回二进制图片
                  </span>
                )}
              </div>

              <div className="apiDocsPathBar">
                <span className={`apiDocsMethodBadge large method-${endpoint.method}`}>
                  {endpoint.method}
                </span>
                <code className="apiDocsPathCode">{endpoint.path}</code>
                <Button
                  size="small"
                  icon={copiedKey === 'path' ? <Check size={13} /> : <Copy size={13} />}
                  onClick={() => copyText('path', endpoint.path)}
                >
                  {copiedKey === 'path' ? '已复制' : '复制路径'}
                </Button>
              </div>

              <p className="apiDocsSummary">{endpoint.summary}</p>
            </div>

            {endpoint.notes && endpoint.notes.length > 0 && (
              <ul className="apiDocsNotes">
                {endpoint.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}

            {endpoint.pathParams && endpoint.pathParams.length > 0 && (
              <section className="apiDocsSection">
                <div className="apiDocsSectionHead">
                  <h2>路径参数（Path）</h2>
                </div>
                <div className="apiDocsTableWrap">
                  <table className="apiDocsTable">
                    <thead>
                      <tr>
                        <th>参数名</th>
                        <th>类型</th>
                        <th>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoint.pathParams.map((p) => (
                        <tr key={p.name}>
                          <td>
                            <span className="apiDocsMono">{p.name}</span>
                            {p.required && <span className="apiDocsReq">必填</span>}
                          </td>
                          <td>
                            <span className="apiDocsType">{p.type}</span>
                          </td>
                          <td>{p.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {endpoint.queryParams && endpoint.queryParams.length > 0 && (
              <section className="apiDocsSection">
                <div className="apiDocsSectionHead">
                  <h2>查询参数（Query）</h2>
                </div>
                <div className="apiDocsTableWrap">
                  <table className="apiDocsTable">
                    <thead>
                      <tr>
                        <th>参数名</th>
                        <th>类型</th>
                        <th>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoint.queryParams.map((p) => (
                        <tr key={p.name}>
                          <td>
                            <span className="apiDocsMono">{p.name}</span>
                            {p.required && <span className="apiDocsReq">必填</span>}
                          </td>
                          <td>
                            <span className="apiDocsType">{p.type}</span>
                          </td>
                          <td>{p.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {endpoint.bodyFields && endpoint.bodyFields.length > 0 && (
              <section className="apiDocsSection">
                <div className="apiDocsSectionHead">
                  <h2>请求体（JSON Body）</h2>
                </div>
                <div className="apiDocsTableWrap">
                  <table className="apiDocsTable">
                    <thead>
                      <tr>
                        <th>字段</th>
                        <th>类型与约束</th>
                        <th>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoint.bodyFields.map((f) => (
                        <tr key={f.name}>
                          <td>
                            <span className="apiDocsMono">{f.name}</span>
                            {f.required && <span className="apiDocsReq">必填</span>}
                          </td>
                          <td>
                            <span className="apiDocsType">{f.type}</span>
                          </td>
                          <td>{f.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section className="apiDocsSection">
              <div className="apiDocsSectionHead">
                <h2>响应说明与示例</h2>
                <Button
                  size="small"
                  icon={copiedKey === 'resp-sample' ? <Check size={13} /> : <Copy size={13} />}
                  onClick={() => copyText('resp-sample', endpoint.responseExample)}
                >
                  {copiedKey === 'resp-sample' ? '已复制' : '复制示例'}
                </Button>
              </div>
              <p className="apiDocsSummary" style={{ marginBottom: 10 }}>
                {endpoint.responseSummary}
              </p>
              {endpoint.responseFields && endpoint.responseFields.length > 0 && (
                <div className="apiDocsTableWrap" style={{ marginBottom: 12 }}>
                  <table className="apiDocsTable">
                    <thead>
                      <tr>
                        <th>返回字段</th>
                        <th>类型</th>
                        <th>含义</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoint.responseFields.map((f) => (
                        <tr key={f.name}>
                          <td>
                            <span className="apiDocsMono">{f.name}</span>
                          </td>
                          <td>
                            <span className="apiDocsType">{f.type}</span>
                          </td>
                          <td>{f.description}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <pre className="apiDocsPre">{endpoint.responseExample}</pre>
            </section>

            <section className="apiDocsSection">
              <div className="apiDocsSectionHead">
                <h2>状态码说明</h2>
              </div>
              <div className="apiDocsTableWrap">
                <table className="apiDocsTable">
                  <thead>
                    <tr>
                      <th style={{ width: 96 }}>HTTP 状态码</th>
                      <th>含义与处理建议</th>
                    </tr>
                  </thead>
                  <tbody>
                    {endpoint.statusCodes.map((s) => (
                      <tr key={s.code}>
                        <td>
                          <span className={`apiDocsStatusPill ${statusClass(s.code)}`}>
                            {s.code}
                          </span>
                        </td>
                        <td>{s.meaning}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </article>
        </main>

        <section className="apiDocsRight" aria-label="代码示例与在线试调">
          <div className="apiDocsPanel">
            <div className="apiDocsPanelHead">
              <span className="apiDocsPanelTitle">
                <Code2 size={15} style={{ color: '#00777a' }} /> 调用代码
              </span>
              <div className="apiDocsLangTabs" role="tablist" aria-label="代码示例语言">
                {(
                  [
                    ['curl', 'curl'],
                    ['python', 'Python'],
                    ['javascript', 'JS'],
                  ] as const
                ).map(([lang, label]) => (
                  <button
                    key={lang}
                    type="button"
                    role="tab"
                    aria-selected={codeLang === lang}
                    className={codeLang === lang ? 'active' : ''}
                    onClick={() => setCodeLang(lang)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <Button
                size="small"
                icon={copiedKey === 'snippet' ? <Check size={13} /> : <Copy size={13} />}
                onClick={() => copyText('snippet', snippets[codeLang])}
              >
                {copiedKey === 'snippet' ? '已复制' : '复制'}
              </Button>
            </div>
            <div className="apiDocsPanelBody">
              <pre className="apiDocsPre" data-testid="code-snippet">
                {snippets[codeLang]}
              </pre>
            </div>
          </div>

          <div className="apiDocsPanel">
            <div className="apiDocsPanelHead">
              <span className="apiDocsPanelTitle">
                <Terminal size={15} style={{ color: '#00777a' }} /> 在线试调
              </span>
              <Button
                size="small"
                type="text"
                icon={<RotateCcw size={13} />}
                onClick={() => {
                  setPathValues(initialParamMap(endpoint.pathParams))
                  setQueryValues(initialParamMap(endpoint.queryParams))
                  setBodyText(endpoint.defaultBody ?? '')
                  setBodyError('')
                }}
              >
                重置参数
              </Button>
            </div>

            <div className="apiDocsPanelBody">
              <div className="apiDocsUrlPreview" title="实际向当前同源服务发起的请求地址">
                <span className={`apiDocsMethodBadge method-${endpoint.method}`}>
                  {endpoint.method}
                </span>
                <span>{relativeRequestUrl}</span>
              </div>

              {endpoint.pathParams && endpoint.pathParams.length > 0 && (
                <div className="apiDocsFieldGroup">
                  <span className="apiDocsFieldLabel">路径参数</span>
                  {endpoint.pathParams.map((p) => (
                    <div key={p.name} className="apiDocsInputRow">
                      <label htmlFor={`path-${p.name}`}>
                        <span className="apiDocsMono">{p.name}</span>
                        {p.required && <span className="apiDocsReq">必填</span>}
                      </label>
                      {p.options ? (
                        <Select
                          id={`path-${p.name}`}
                          size="small"
                          value={pathValues[p.name] ?? ''}
                          options={p.options.map((v) => ({ value: v, label: v }))}
                          onChange={(v) => setPathValues((prev) => ({ ...prev, [p.name]: v }))}
                        />
                      ) : (
                        <Input
                          id={`path-${p.name}`}
                          size="small"
                          value={pathValues[p.name] ?? ''}
                          placeholder={p.example || p.defaultValue || p.type}
                          onChange={(e) =>
                            setPathValues((prev) => ({ ...prev, [p.name]: e.target.value }))
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {endpoint.queryParams && endpoint.queryParams.length > 0 && (
                <div className="apiDocsFieldGroup">
                  <span className="apiDocsFieldLabel">查询参数</span>
                  {endpoint.queryParams.map((p) => (
                    <div key={p.name} className="apiDocsInputRow">
                      <label htmlFor={`query-${p.name}`}>
                        <span className="apiDocsMono">{p.name}</span>
                        {p.required && <span className="apiDocsReq">必填</span>}
                      </label>
                      {p.options ? (
                        <Select
                          id={`query-${p.name}`}
                          size="small"
                          value={queryValues[p.name] ?? ''}
                          options={p.options.map((v) => ({ value: v, label: v || '（不传）' }))}
                          onChange={(v) => setQueryValues((prev) => ({ ...prev, [p.name]: v }))}
                        />
                      ) : (
                        <Input
                          id={`query-${p.name}`}
                          size="small"
                          value={queryValues[p.name] ?? ''}
                          placeholder={p.example || p.defaultValue || '留空则不传'}
                          onChange={(e) =>
                            setQueryValues((prev) => ({ ...prev, [p.name]: e.target.value }))
                          }
                        />
                      )}
                    </div>
                  ))}
                </div>
              )}

              {endpoint.method !== 'GET' && (
                <div className="apiDocsFieldGroup">
                  <div className="apiDocsFieldLabel">
                    <span>请求体（application/json）</span>
                    <div className="apiDocsBodyActions">
                      <Button size="small" type="link" onClick={formatBodyJson}>
                        格式化
                      </Button>
                    </div>
                  </div>
                  <textarea
                    className="apiDocsTextarea"
                    aria-label="请求体 JSON"
                    spellCheck={false}
                    value={bodyText}
                    onChange={(e) => {
                      setBodyText(e.target.value)
                      if (bodyError) setBodyError('')
                    }}
                  />
                  {bodyError && (
                    <div className="apiDocsInlineError" role="alert">
                      {bodyError}
                    </div>
                  )}
                </div>
              )}

              <div className="apiDocsRunBar">
                {endpoint.mutates ? (
                  <span className="apiDocsMutateHint">
                    <AlertTriangle size={14} /> 写操作，发送前会二次确认
                  </span>
                ) : (
                  <span className="apiDocsBaseLabel">只读接口，安全试调</span>
                )}
                <Button
                  type="primary"
                  danger={!!endpoint.mutates}
                  loading={sending}
                  icon={<Play size={14} />}
                  onClick={handleSendClick}
                >
                  发送请求
                </Button>
              </div>

              {response && (
                <div className="apiDocsFieldGroup" data-testid="try-response">
                  <div className="apiDocsRespMeta">
                    {response.status > 0 ? (
                      <span className={`apiDocsStatusPill ${statusClass(response.status)}`}>
                        {response.status} {response.statusText}
                      </span>
                    ) : (
                      <span className="apiDocsStatusPill s5">请求失败</span>
                    )}
                    <span>{response.elapsedMs} ms</span>
                    {response.sizeBytes > 0 && <span>{formatBytes(response.sizeBytes)}</span>}
                    {response.bodyText && (
                      <Button
                        size="small"
                        type="text"
                        style={{ marginLeft: 'auto' }}
                        icon={copiedKey === 'resp-live' ? <Check size={13} /> : <Copy size={13} />}
                        onClick={() => copyText('resp-live', response.bodyText)}
                      >
                        {copiedKey === 'resp-live' ? '已复制' : '复制返回'}
                      </Button>
                    )}
                  </div>

                  {response.networkError ? (
                    <div className="apiDocsInlineError">{response.networkError}</div>
                  ) : response.imageUrl ? (
                    <div className="apiDocsImgWrap">
                      <img src={response.imageUrl} alt="归档图片预览" />
                    </div>
                  ) : (
                    <pre className="apiDocsPre apiDocsRespPre">
                      {response.bodyText || '（空响应）'}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
