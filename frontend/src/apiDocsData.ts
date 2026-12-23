export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT'

export interface ApiParamDoc {
  name: string
  type: string
  required: boolean
  defaultValue?: string
  example?: string
  options?: string[]
  description: string
}

export interface ApiFieldDoc {
  name: string
  type: string
  required?: boolean
  description: string
}

export interface ApiStatusDoc {
  code: number
  meaning: string
}

export interface ApiEndpointDoc {
  id: string
  group: string
  method: HttpMethod
  path: string
  title: string
  summary: string
  notes?: string[]
  mutates?: 'sqlite' | 'local'
  requiresPg?: boolean
  binaryImage?: boolean
  pathParams?: ApiParamDoc[]
  queryParams?: ApiParamDoc[]
  bodyFields?: ApiFieldDoc[]
  defaultBody?: string
  responseSummary: string
  responseFields?: ApiFieldDoc[]
  responseExample: string
  statusCodes: ApiStatusDoc[]
}

export interface ApiGroupMeta {
  id: string
  title: string
  description: string
}

export const API_GROUPS: ApiGroupMeta[] = [
  { id: 'system', title: '系统基础', description: '服务探活与可用业务数据集发现' },
  { id: 'auth', title: '身份认证与账号', description: '本地账号密码登录、会话、改密与管理员账号维护' },
  { id: 'shop', title: '店铺经营监控', description: '多店日报看板、异常待办查询与状态流转' },
  { id: 'chats', title: '客服聊天与质检', description: '客服会话采集状态、风险质检总览、复盘整改与 AI 精析' },
  { id: 'collector', title: '本地采集器同步', description: '本地采集器心跳、单店日报与客服会话上传（Bearer Token 鉴权）' },
]

export const API_ENDPOINTS: ApiEndpointDoc[] = [
  {
    id: 'get-health',
    group: 'system',
    method: 'GET',
    path: '/api/health',
    title: '服务健康检查',
    summary: '检查后端 FastAPI 服务是否处于可用状态。',
    responseSummary: '返回固定服务标识与状态字符串。',
    responseFields: [
      { name: 'status', type: 'string', description: '服务状态，正常固定为 "ok"' },
      { name: 'service', type: 'string', description: '服务名，固定为 "shop-pulse"' },
    ],
    responseExample: JSON.stringify({ status: 'ok', service: 'shop-pulse' }, null, 2),
    statusCodes: [{ code: 200, meaning: '服务运行正常' }],
  },
  {
    id: 'get-datasets',
    group: 'system',
    method: 'GET',
    path: '/api/datasets',
    title: '获取可用经营数据集列表',
    summary: '列出后端已载入的模拟数据集与已上传的实采数据集。',
    responseSummary: '返回数据集摘要数组。',
    responseFields: [
      { name: '[].mode', type: '"real" | "demo"', description: '数据模式：real 为实采快照，demo 为模拟数据' },
      { name: '[].day', type: 'string (YYYY-MM-DD)', description: '业务日期' },
      { name: '[].shops', type: 'number', description: '该数据集包含的店铺数量' },
    ],
    responseExample: JSON.stringify([{ mode: 'demo', day: '2026-12-15', shops: 50 }], null, 2),
    statusCodes: [{ code: 200, meaning: '成功返回数据集清单' }],
  },
  {
    id: 'post-auth-login',
    group: 'auth',
    method: 'POST',
    path: '/api/auth/login',
    title: '本地账号密码登录',
    summary: '使用本地用户名和密码登录并下发 HttpOnly 会话 Cookie（sp_session）与 CSRF Cookie（sp_csrf）。',
    mutates: 'sqlite',
    defaultBody: JSON.stringify({ username: 'admin', password: 'Admin@123456' }, null, 2),
    responseSummary: '返回当前用户信息与 csrf_token。',
    responseExample: JSON.stringify({ username: 'admin', role: 'admin', csrf_token: '...' }, null, 2),
    statusCodes: [
      { code: 200, meaning: '登录成功' },
      { code: 401, meaning: '账号或密码错误' },
    ],
  },
  {
    id: 'get-dashboard',
    group: 'shop',
    method: 'GET',
    path: '/api/{mode}/{day}/dashboard',
    title: '获取店铺经营监控完整看板',
    summary: '按数据模式与业务日读取多店经营看板全量数据，支持按平台与运营组筛选。',
    pathParams: [
      { name: 'mode', type: '"real" | "demo"', required: true, defaultValue: 'demo', options: ['demo', 'real'], description: '数据模式' },
      { name: 'day', type: 'YYYY-MM-DD', required: true, defaultValue: '2026-12-15', description: '业务日期' },
    ],
    queryParams: [
      { name: 'platform', type: 'string', required: false, description: '平台筛选（如 天猫 / 拼多多 / 抖音）' },
      { name: 'team', type: 'string', required: false, description: '运营组筛选（仅 demo 模式生效）' },
    ],
    responseSummary: '返回汇总指标、归因分解、店铺明细、评价与异常列表。',
    responseExample: JSON.stringify({ mode: 'demo', day: '2026-12-15', summary: { sales: 219752.07 } }, null, 2),
    statusCodes: [
      { code: 200, meaning: '成功返回看板数据' },
      { code: 404, meaning: '对应日期数据集不存在' },
    ],
  },
  {
    id: 'post-issue-transition',
    group: 'shop',
    method: 'POST',
    path: '/api/{mode}/{day}/issues/{issue_id}/transitions',
    title: '流转异常待办处理阶段',
    summary: '采用乐观锁 version 推进异常待办状态（assign / submit / approve / return / reopen）。',
    mutates: 'sqlite',
    pathParams: [
      { name: 'mode', type: '"real" | "demo"', required: true, defaultValue: 'demo', options: ['demo', 'real'], description: '数据模式' },
      { name: 'day', type: 'YYYY-MM-DD', required: true, defaultValue: '2026-12-15', description: '业务日期' },
      { name: 'issue_id', type: 'string', required: true, defaultValue: 'demo_issue_1', description: '待办 ID' },
    ],
    defaultBody: JSON.stringify({ version: 0, action: 'assign', owner: '运营A', note: '', verify: '' }, null, 2),
    responseSummary: '返回更新后的待办对象与新版本号。',
    responseExample: JSON.stringify({ id: 'demo_issue_1', phase: 1, version: 1 }, null, 2),
    statusCodes: [
      { code: 200, meaning: '流转成功' },
      { code: 409, meaning: '版本冲突或状态不允许' },
    ],
  },
  {
    id: 'get-chats-overview',
    group: 'chats',
    method: 'GET',
    path: '/api/chats/overview',
    title: '获取客服质检总览与排行',
    summary: '返回指定日期/店铺的已质检会话量、风险率、P0/P1/P2 分布与客服/店铺排行。',
    queryParams: [
      { name: 'day', type: 'YYYY-MM-DD', required: false, description: '业务日期（留空取最新）' },
      { name: 'shop_key', type: 'string', required: false, description: '店铺唯一键筛选' },
    ],
    responseSummary: '返回质检 KPI、风险分布与 ai_configured 标记。',
    responseExample: JSON.stringify({ total_conversations: 120, analyzed_count: 120, ai_configured: false }, null, 2),
    statusCodes: [{ code: 200, meaning: '成功返回质检总览' }],
  },
  {
    id: 'get-chats-issues',
    group: 'chats',
    method: 'GET',
    path: '/api/chats/issues',
    title: '分页查询客服质检风险会话',
    summary: '按风险等级（P0/P1/P2/high）、复核状态、标签或关键词检索风险会话与复盘卡。',
    queryParams: [
      { name: 'day', type: 'YYYY-MM-DD', required: false, description: '业务日期' },
      { name: 'risk_level', type: 'string', required: false, options: ['high', 'P0', 'P1', 'P2', 'ok'], description: '风险等级' },
      { name: 'q', type: 'string', required: false, description: '买家/客服/对话全文关键词' },
    ],
    responseSummary: '返回分页风险会话清单。',
    responseExample: JSON.stringify({ total: 5, items: [] }, null, 2),
    statusCodes: [{ code: 200, meaning: '成功返回风险列表' }],
  },
  {
    id: 'post-collector-shop-reports',
    group: 'collector',
    method: 'POST',
    path: '/api/collector/shop-reports',
    title: '上传单店每日标准化经营日报',
    summary: '本地采集器通过 Authorization: Bearer <COLLECTOR_API_TOKEN> 上传单店日报，服务端自动聚合 7 日趋势与异常预警。',
    mutates: 'sqlite',
    defaultBody: JSON.stringify(
      {
        day: '2026-12-20',
        shop_key: 'pdd:demo_shop_1',
        name: '澄川家居拼多多店',
        platform: '拼多多',
        team: '运营一组',
        state: '完整',
        metrics: { sales: 3200.5, orders: 42, buyers: 40, ad: 500, refund: 120 },
      },
      null,
      2,
    ),
    responseSummary: '返回入库版本号与当日已聚合店铺数。',
    responseExample: JSON.stringify({ ok: true, shop_key: 'pdd:demo_shop_1', version: 1, assembled_shops: 1 }, null, 2),
    statusCodes: [
      { code: 200, meaning: '入库并聚合成功' },
      { code: 401, meaning: 'Bearer Token 无效' },
    ],
  },
  {
    id: 'post-collector-chat-sessions',
    group: 'collector',
    method: 'POST',
    path: '/api/collector/chat-sessions',
    title: '上传店铺客服聊天会话（入库即自动质检）',
    summary: '幂等分片上传店铺客服聊天会话，服务端自动清洗噪声并运行规则初筛质检。',
    mutates: 'sqlite',
    defaultBody: JSON.stringify(
      {
        node_id: 'collector-01',
        shop_key: 'pdd:demo_shop_1',
        platform: 'pdd',
        shop_name: '澄川家居拼多多店',
        business_day: '2026-12-20',
        collection_status: 'completed',
        conversations: [],
      },
      null,
      2,
    ),
    responseSummary: '返回入库会话数、新增消息数与单调采集状态。',
    responseExample: JSON.stringify({ ok: true, ingested_conversation_count: 1, inserted_messages: 2 }, null, 2),
    statusCodes: [
      { code: 200, meaning: '入库并完成规则质检' },
      { code: 401, meaning: 'Bearer Token 无效' },
    ],
  },
]

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function buildRequestUrl(
  pathTemplate: string,
  pathValues: Record<string, string>,
  queryValues: Record<string, string>,
  baseUrl = '',
): string {
  const resolvedPath = pathTemplate.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const val = (pathValues[name] ?? '').trim()
    return val ? encodeURIComponent(val) : `{${name}}`
  })
  const search = new URLSearchParams()
  for (const [k, v] of Object.entries(queryValues)) {
    const trimmed = v.trim()
    if (trimmed !== '') search.set(k, trimmed)
  }
  const qs = search.toString()
  const prefix = normalizeBaseUrl(baseUrl)
  return `${prefix}${resolvedPath}${qs ? '?' + qs : ''}`
}

function escapeSingleQuotes(text: string): string {
  return text.replace(/'/g, "'\\''")
}

export function buildCodeSnippets(
  endpoint: ApiEndpointDoc,
  baseUrl: string,
  pathValues: Record<string, string>,
  queryValues: Record<string, string>,
  bodyText: string,
): { curl: string; python: string; javascript: string } {
  const url = buildRequestUrl(
    endpoint.path,
    pathValues,
    queryValues,
    baseUrl || 'http://127.0.0.1:8005',
  )
  const hasBody = endpoint.method !== 'GET'
  const cleanBody = bodyText.trim() || endpoint.defaultBody || '{}'

  const curl = hasBody
    ? [
        `curl -X ${endpoint.method} '${escapeSingleQuotes(url)}' \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -d '${escapeSingleQuotes(cleanBody)}'`,
      ].join('\n')
    : `curl -sS '${escapeSingleQuotes(url)}'`

  let pythonPayload = cleanBody
  try {
    pythonPayload = JSON.stringify(JSON.parse(cleanBody), null, 2).replace(
      /"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b/g,
      (token) =>
        token === 'true' ? 'True' : token === 'false' ? 'False' : token === 'null' ? 'None' : token,
    )
  } catch {
    pythonPayload = cleanBody
  }

  const python = hasBody
    ? [
        'import requests',
        '',
        `url = ${JSON.stringify(url)}`,
        `payload = ${pythonPayload}`,
        `res = requests.${endpoint.method.toLowerCase()}(url, json=payload, timeout=10)`,
        'res.raise_for_status()',
        'print(res.json())',
      ].join('\n')
    : [
        'import requests',
        '',
        `url = ${JSON.stringify(url)}`,
        'res = requests.get(url, timeout=10)',
        'res.raise_for_status()',
        'print(res.json())',
      ].join('\n')

  const javascript = hasBody
    ? [
        `const res = await fetch(${JSON.stringify(url)}, {`,
        `  method: '${endpoint.method}',`,
        "  headers: { 'Content-Type': 'application/json' },",
        `  body: JSON.stringify(${cleanBody}),`,
        '})',
        'if (!res.ok) throw new Error(await res.text())',
        'const data = await res.json()',
        'console.log(data)',
      ].join('\n')
    : [
        `const res = await fetch(${JSON.stringify(url)})`,
        'if (!res.ok) throw new Error(`HTTP ${res.status}`)',
        'const data = await res.json()',
        'console.log(data)',
      ].join('\n')

  return { curl, python, javascript }
}
