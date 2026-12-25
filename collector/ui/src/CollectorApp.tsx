import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Alert,
  App as AntdApp,
  Badge,
  Button,
  Card,
  Checkbox,
  Col,
  Divider,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Layout,
  Menu,
  Popconfirm,
  Row,
  Segmented,
  Select,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { ColumnsType } from 'antd/es/table'
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Layers,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Smartphone,
  Store,
  Terminal,
  Trash2,
} from 'lucide-react'

const { Sider, Header, Content } = Layout
const { Title, Text } = Typography

interface ShopConfig {
  shop_key: string
  platform: string
  name: string
  shop_id: string
  team: string
  bit_seq: number
  bit_name: string
  credential_ref: string
  enabled: boolean
  auto_open_window?: boolean | null
  chat_enabled?: boolean
}

interface MobileIndustryConfig {
  enabled: boolean
  start_hour: number
  serial: string
  platforms: string[]
  keywords: string[]
  keyword_limit: number
  search_limit: number
  detail_limit: number
  max_reviews: number
  capture_thumbs: boolean
}

interface MobileDeviceInfo {
  serial: string
  state: string
  model: string
  android_version: string
  width: number
  height: number
  ready: boolean
}

interface MobilePlatformStatus {
  platform: string
  label: string
  day: string
  state: string
  searches: number
  details: number
  message: string
  updated_at: string
}

interface IndustryChannel {
  enabled: boolean
  bit_seq: number
  bit_name: string
  credential_ref: string
  auto_open_window?: boolean | null
}

interface ApiIntelProviderConfig {
  enabled: boolean
  daily_limit: number
  base_url: string
  model: string
}

interface ApiIntelCatalogItem {
  key: string
  name: string
  short: string
  kind: 'search_ai' | 'ecommerce_api'
  platforms: string[]
  default_daily_limit: number
  default_base_url: string
  default_model: string
  needs_secret: boolean
  env_key: string
  env_secret: string
  pricing_note: string
}

interface CollectorStateResponse {
  config: {
    node_id: string
    server_url: string
    bit_api_url: string
    schedule: {
      timezone: string
      start_hour: number
      cutoff_hhmm: string
      poll_interval_seconds: number
      heartbeat_interval_seconds: number
      auto_open_window: boolean
      max_concurrency?: number
      shop_stagger_seconds?: number
    }
    industry: {
      enabled: boolean
      channels: Record<string, IndustryChannel>
    }
    mobile_industry?: MobileIndustryConfig
    api_intel?: Record<string, ApiIntelProviderConfig>
    chat?: {
      enabled: boolean
      lookback_days: number
      batch_size_per_run: number
      partial_poll_interval_seconds: number
      upload_chunk_size: number
    }
    shops: ShopConfig[]
  }
  api_intel_catalog?: ApiIntelCatalogItem[]
  secrets_masked: {
    has_token: boolean
    token_masked: string
    credentials: Record<
      string,
      {
        account_masked: string
        has_account: boolean
        has_password: boolean
      }
    >
    api_keys?: Record<
      string,
      {
        has_key: boolean
        key_masked: string
        has_secret: boolean
        secret_masked: string
        source: string
      }
    >
  }
  status: {
    version: string
    node_id: string
    server_url: string
    daemon_running: boolean
    paused: boolean
    running_task: string
    running_chat_task?: string
    running_mobile_task?: string
    last_heartbeat_ok: boolean | null
    last_heartbeat_at: string | null
    last_heartbeat_error: string
    server_industry_enabled: boolean | null
    last_cycle_at: string | null
    outbox_pending: number
    shop_statuses: Record<
      string,
      {
        day: string
        name: string
        platform: string
        bit_seq: number
        state: string
        uploaded: boolean
        message: string
        updated_at: string
      }
    >
    chat_statuses?: Record<
      string,
      {
        day: string
        name: string
        platform: string
        bit_seq: number
        state: string
        status: string
        uploaded: boolean
        conversation_count: number
        message_count: number
        message: string
        updated_at: string
      }
    >
    mobile_status?: {
      last_run: string | null
      last_done_date?: string
      summary: string
      error: string
      device?: { serial?: string; model?: string; android_version?: string; width?: number; height?: number } | null
      platforms: Record<string, MobilePlatformStatus>
    }
    auth_guard: Record<
      string,
      {
        day: string
        state: string
        message: string
        updated_at: string
      }
    >
    logs: { time: string; level: string; message: string }[]
  }
  supported_platforms: { id: string; label: string; adapted: boolean }[]
}

const PLATFORM_META: Record<
  string,
  { label: string; short: string; bg: string; color: string; border: string }
> = {
  pdd: { label: '拼多多', short: '拼', bg: '#fff1f0', color: '#cf1322', border: '#ffccc7' },
  tmall: { label: '天猫', short: '猫', bg: '#fff0f6', color: '#c41d7f', border: '#ffadd2' },
  douyin: { label: '抖音', short: '抖', bg: '#f0f5ff', color: '#1d39c4', border: '#d6e4ff' },
  jd: { label: '京东', short: '京', bg: '#fff2e8', color: '#d4380d', border: '#ffbb96' },
  taobao: { label: '淘宝', short: '淘', bg: '#fff7e6', color: '#d46b08', border: '#ffd591' },
}

async function apiRequest<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`)
  }
  return data as T
}

export function CollectorApp() {
  const { message } = AntdApp.useApp()
  const [state, setState] = useState<CollectorStateResponse | null>(null)
  const [activeTab, setActiveTab] = useState<'shops' | 'industry' | 'settings' | 'logs'>('shops')
  const [industryMode, setIndustryMode] = useState<'mobile' | 'pc' | 'api'>('mobile')
  const [expandedChannel, setExpandedChannel] = useState<string | null>(null)
  const [expandedApiProvider, setExpandedApiProvider] = useState<string | null>(null)
  const [apiDrafts, setApiDrafts] = useState<
    Record<string, { enabled: boolean; daily_limit: number; base_url: string; model: string; api_key: string; api_secret: string }>
  >({})
  const [platformFilter, setPlatformFilter] = useState<string>('all')
  const [searchText, setSearchText] = useState('')
  const [logLevel, setLogLevel] = useState<string>('all')
  const [loadingAction, setLoadingAction] = useState<string | null>(null)

  // BitBrowser live profiles
  const [bitInfo, setBitInfo] = useState<{ ok: boolean; profiles: { seq: number; name: string; id: string }[] }>({
    ok: false,
    profiles: [],
  })

  // Mobile ADB devices & config draft
  const [mobileDevices, setMobileDevices] = useState<{
    ok: boolean
    adb_available?: boolean
    ready_count?: number
    devices: MobileDeviceInfo[]
    error?: string
  }>({ ok: false, devices: [] })
  const [mobileDraft, setMobileDraft] = useState<{
    enabled: boolean
    start_hour: number
    platforms: string[]
    keywords_text: string
    keyword_limit: number
    search_limit: number
    detail_limit: number
    max_reviews: number
    capture_thumbs: boolean
  }>({
    enabled: true,
    start_hour: 10,
    platforms: ['pdd', 'douyin', 'taobao', 'jd'],
    keywords_text: '',
    keyword_limit: 7,
    search_limit: 20,
    detail_limit: 2,
    max_reviews: 16,
    capture_thumbs: true,
  })

  // Shop Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editingShop, setEditingShop] = useState<ShopConfig | null>(null)
  const [shopKeyTouched, setShopKeyTouched] = useState(false)
  const [shopForm] = Form.useForm()
  const [settingsForm] = Form.useForm()

  // Channel form drafts
  const [channelDrafts, setChannelDrafts] = useState<
    Record<string, { enabled: boolean; bit_seq: number; bit_name: string; account: string; password: string }>
  >({})

  const loadState = useCallback(
    async (syncForms = false) => {
      try {
        const data = await apiRequest<CollectorStateResponse>('GET', '/api/state')
        setState(data)
        if (syncForms) {
          settingsForm.setFieldsValue({
            server_url: data.config.server_url,
            node_id: data.config.node_id,
            bit_api_url: data.config.bit_api_url,
            collector_api_token: '',
            start_hour: data.config.schedule.start_hour,
            poll_interval_seconds: data.config.schedule.poll_interval_seconds,
            auto_open_window: data.config.schedule.auto_open_window,
            max_concurrency: data.config.schedule.max_concurrency ?? 2,
            shop_stagger_seconds: data.config.schedule.shop_stagger_seconds ?? 15,
          })
          const drafts: typeof channelDrafts = {}
          for (const [chName, ch] of Object.entries(data.config.industry.channels || {})) {
            drafts[chName] = {
              enabled: ch.enabled,
              bit_seq: ch.bit_seq,
              bit_name: ch.bit_name || '',
              account: '',
              password: '',
            }
          }
          setChannelDrafts(drafts)
          const nextApiDrafts: Record<
            string,
            { enabled: boolean; daily_limit: number; base_url: string; model: string; api_key: string; api_secret: string }
          > = {}
          for (const item of data.api_intel_catalog || []) {
            const cur = data.config.api_intel?.[item.key]
            nextApiDrafts[item.key] = {
              enabled: Boolean(cur?.enabled),
              daily_limit: cur?.daily_limit ?? item.default_daily_limit,
              base_url: cur?.base_url || item.default_base_url,
              model: cur?.model || item.default_model,
              api_key: '',
              api_secret: '',
            }
          }
          setApiDrafts(nextApiDrafts)
          const mob = data.config.mobile_industry
          if (mob) {
            setMobileDraft({
              enabled: Boolean(mob.enabled),
              start_hour: Number(mob.start_hour ?? 10),
              platforms: Array.isArray(mob.platforms) && mob.platforms.length ? mob.platforms : ['pdd', 'douyin', 'taobao', 'jd'],
              keywords_text: (mob.keywords || []).join(', '),
              keyword_limit: Number(mob.keyword_limit ?? 7),
              search_limit: Number(mob.search_limit ?? 20),
              detail_limit: Number(mob.detail_limit ?? 2),
              max_reviews: Number(mob.max_reviews ?? 16),
              capture_thumbs: mob.capture_thumbs !== false,
            })
          }
        }
      } catch (err: any) {
        message.error(`读取采集器状态失败：${err.message}`)
      }
    },
    [message, settingsForm],
  )

  const loadBitProfiles = useCallback(async () => {
    try {
      const res = await apiRequest<{ ok: boolean; profiles: { seq: number; name: string; id: string }[] }>(
        'GET',
        '/api/bit/profiles',
      )
      setBitInfo(res)
    } catch {
      setBitInfo({ ok: false, profiles: [] })
    }
  }, [])

  const loadMobileDevices = useCallback(async () => {
    try {
      const res = await apiRequest<{
        ok: boolean
        adb_available?: boolean
        ready_count?: number
        devices: MobileDeviceInfo[]
        error?: string
      }>('GET', '/api/mobile/devices')
      setMobileDevices(res)
    } catch {
      setMobileDevices({ ok: false, devices: [], error: '检测失败' })
    }
  }, [])

  useEffect(() => {
    loadState(true)
    loadBitProfiles()
    loadMobileDevices()
    const timer = window.setInterval(() => loadState(false), 5000)
    return () => window.clearInterval(timer)
  }, [loadState, loadBitProfiles, loadMobileDevices])

  const handleSaveMobileConfig = async () => {
    setLoadingAction('save-mobile')
    try {
      await apiRequest('PUT', '/api/mobile/config', {
        enabled: mobileDraft.enabled,
        start_hour: mobileDraft.start_hour,
        platforms: mobileDraft.platforms,
        keywords: mobileDraft.keywords_text,
        keyword_limit: mobileDraft.keyword_limit,
        search_limit: mobileDraft.search_limit,
        detail_limit: mobileDraft.detail_limit,
        max_reviews: mobileDraft.max_reviews,
        capture_thumbs: mobileDraft.capture_thumbs,
      })
      message.success('手机真机采集配置已保存')
      await loadState(true)
    } catch (err: any) {
      message.error(`保存失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleRunMobile = async (platforms?: string[]) => {
    const key = platforms && platforms.length === 1 ? `run-mob-${platforms[0]}` : 'run-mob-all'
    setLoadingAction(key)
    try {
      const kws = mobileDraft.keywords_text
        .replace(/，/g, ',')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      await apiRequest('POST', '/api/actions/run-mobile', {
        platforms: platforms && platforms.length ? platforms : mobileDraft.platforms,
        keywords: kws.length ? kws : undefined,
      })
      message.success('已在后台启动手机真机采集，可在卡片状态或「运行日志」查看实时进度')
      await loadState(false)
    } catch (err: any) {
      message.error(`启动失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const adaptedSet = useMemo(() => {
    return new Set((state?.supported_platforms || []).filter((p) => p.adapted).map((p) => p.id))
  }, [state])

  const filteredShops = useMemo(() => {
    if (!state) return []
    const q = searchText.trim().toLowerCase()
    return state.config.shops.filter((s) => {
      if (platformFilter === 'other') {
        if (['pdd', 'tmall', 'douyin'].includes(s.platform)) return false
      } else if (platformFilter !== 'all' && s.platform !== platformFilter) {
        return false
      }
      if (q) {
        const hay = `${s.name} ${s.shop_key} ${s.team} ${s.bit_seq} ${s.shop_id} ${s.platform}`.toLowerCase()
        return hay.includes(q)
      }
      return true
    })
  }, [state, platformFilter, searchText])

  const occupiedBits = useMemo(() => {
    if (!state) return []
    const nums = new Set<number>()
    state.config.shops.filter((s) => s.enabled).forEach((s) => nums.add(s.bit_seq))
    Object.values(state.config.industry.channels || {})
      .filter((c) => c.enabled)
      .forEach((c) => nums.add(c.bit_seq))
    return Array.from(nums).sort((a, b) => a - b)
  }, [state])

  const openShopDrawer = (shop?: ShopConfig) => {
    setEditingShop(shop || null)
    setShopKeyTouched(Boolean(shop))
    loadBitProfiles()
    shopForm.resetFields()
    if (shop) {
      shopForm.setFieldsValue({
        platform: shop.platform,
        shop_key: shop.shop_key,
        name: shop.name,
        shop_id: shop.shop_id,
        team: shop.team || '默认组',
        bit_seq: shop.bit_seq,
        bit_name: shop.bit_name,
        enabled: shop.enabled,
        chat_enabled: shop.chat_enabled !== false,
        account: '',
        password: '',
      })
    } else {
      shopForm.setFieldsValue({
        platform: 'pdd',
        team: '默认组',
        enabled: true,
        chat_enabled: true,
      })
    }
    setDrawerOpen(true)
  }

  const handleSaveShop = async () => {
    try {
      const vals = await shopForm.validateFields()
      setLoadingAction('save-shop')
      await apiRequest('POST', '/api/shops', {
        ...vals,
        account: vals.account?.trim() || undefined,
        password: vals.password || undefined,
      })
      message.success('店铺与浏览器绑定已保存')
      setDrawerOpen(false)
      await loadState(false)
    } catch (err: any) {
      if (err?.errorFields) return
      message.error(`保存失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleDeleteShop = async (shopKey: string) => {
    try {
      await apiRequest('DELETE', `/api/shops/${encodeURIComponent(shopKey)}`)
      message.success('已移除该店铺配置')
      await loadState(false)
    } catch (err: any) {
      message.error(`删除失败：${err.message}`)
    }
  }

  const handleSaveApiProvider = async (provKey: string, provName: string) => {
    const draft = apiDrafts[provKey]
    if (!draft) return
    try {
      setLoadingAction(`api-${provKey}`)
      await apiRequest('PUT', `/api/industry/api-providers/${encodeURIComponent(provKey)}`, {
        enabled: draft.enabled,
        daily_limit: draft.daily_limit,
        base_url: draft.base_url.trim(),
        model: draft.model.trim(),
        api_key: draft.api_key.trim() || undefined,
        api_secret: draft.api_secret.trim() || undefined,
      })
      message.success(`${provName} 配置已保存（密钥以 0600 权限仅存本机）`)
      setApiDrafts((prev) => ({
        ...prev,
        [provKey]: { ...prev[provKey], api_key: '', api_secret: '' },
      }))
      await loadState(false)
    } catch (err: any) {
      message.error(`保存失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleTestApiProvider = async (provKey: string, provName: string) => {
    try {
      setLoadingAction(`test-api-${provKey}`)
      const res = await apiRequest<{ ok: boolean; message?: string; error?: string }>(
        'POST',
        '/api/actions/test-api-provider',
        { provider: provKey },
      )
      if (res.ok) message.success(`${provName}：${res.message || '连通正常'}`)
      else message.warning(`${provName}：${res.error || '测试未通过'}`)
      await loadState(false)
    } catch (err: any) {
      message.error(`测试异常：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleSaveChannel = async (name: string) => {
    const draft = channelDrafts[name]
    if (!draft) return
    try {
      setLoadingAction(`ch-${name}`)
      await apiRequest('PUT', `/api/industry/channels/${encodeURIComponent(name)}`, {
        enabled: draft.enabled,
        bit_seq: draft.bit_seq,
        bit_name: draft.bit_name,
        account: draft.account.trim() || undefined,
        password: draft.password || undefined,
      })
      message.success(`${name} 行业通道已保存`)
      setChannelDrafts((prev) => ({
        ...prev,
        [name]: { ...prev[name], account: '', password: '' },
      }))
      await loadState(false)
    } catch (err: any) {
      message.error(`保存失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleSaveSettings = async () => {
    try {
      const vals = await settingsForm.validateFields()
      setLoadingAction('save-settings')
      await apiRequest('PUT', '/api/settings', {
        server_url: vals.server_url,
        node_id: vals.node_id,
        bit_api_url: vals.bit_api_url,
        collector_api_token: vals.collector_api_token?.trim() || '',
        schedule: {
          start_hour: vals.start_hour,
          poll_interval_seconds: vals.poll_interval_seconds,
          auto_open_window: vals.auto_open_window,
          max_concurrency: vals.max_concurrency ?? 2,
          shop_stagger_seconds: vals.shop_stagger_seconds ?? 15,
        },
      })
      message.success('服务器与定时设置已保存')
      await loadState(true)
    } catch (err: any) {
      if (err?.errorFields) return
      message.error(`保存失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleTestConnection = async () => {
    try {
      setLoadingAction('test-conn')
      const res = await apiRequest<{ ok: boolean; error?: string }>('POST', '/api/actions/test-connection', {})
      if (res.ok) message.success('服务器连接成功，令牌校验通过')
      else message.warning(`连接失败：${res.error || '请检查地址或 Token'}`)
      await loadState(false)
    } catch (err: any) {
      message.error(`连接异常：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleTogglePause = async () => {
    if (!state) return
    const nextPaused = !state.status.paused
    try {
      setLoadingAction('pause')
      await apiRequest('POST', '/api/actions/toggle-pause', { paused: nextPaused })
      message.success(nextPaused ? '已暂停本地定时采集' : '已恢复本地定时采集')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleRunOnce = async (runShops: boolean, runIndustry: boolean, shopKey?: string) => {
    try {
      setLoadingAction(shopKey ? `run-${shopKey}` : runShops ? 'run-shops' : 'run-ind')
      await apiRequest('POST', '/api/actions/run-once', {
        run_shops: runShops,
        run_industry: runIndustry,
        shop_key: shopKey || undefined,
        force: Boolean(shopKey),
      })
      message.success(
        shopKey
          ? `已触发 ${shopKey} 单店日报与关联客服聊天补采`
          : runShops
            ? '已在后台启动全店日报与关联客服聊天采集，可在「运行日志」查看实时进度'
            : '已在后台启动行业采集，可在「运行日志」查看实时进度',
      )
      window.setTimeout(() => loadState(false), 1000)
    } catch (err: any) {
      message.error(`启动失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleRunChats = async (shopKey?: string) => {
    try {
      setLoadingAction(shopKey ? `chat-${shopKey}` : 'chat-all')
      await apiRequest('POST', '/api/actions/run-chats', {
        shop_key: shopKey || undefined,
      })
      message.success(shopKey ? `已触发 ${shopKey} 昨日聊天采集` : '已在后台启动客服聊天采集，可在「运行日志」查看进度')
      window.setTimeout(() => loadState(false), 1000)
    } catch (err: any) {
      message.error(`启动聊天采集失败：${err.message}`)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleClearChatHold = async (credRef: string) => {
    try {
      await apiRequest('POST', '/api/actions/clear-chat-auth', { credential_ref: credRef })
      message.success('已解除该店铺聊天风控锁定')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    }
  }

  const handleClearHold = async (credRef: string) => {
    try {
      await apiRequest('POST', '/api/actions/clear-auth-hold', { credential_ref: credRef })
      message.success('已解除人工验证锁定')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    }
  }

  const handleFlushOutbox = async () => {
    try {
      setLoadingAction('flush')
      const res = await apiRequest<{ sent: number; remaining: number }>('POST', '/api/actions/flush-outbox', {})
      message.success(`已重发 ${res.sent} 条，剩余 ${res.remaining} 条`)
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    } finally {
      setLoadingAction(null)
    }
  }

  const handleToggleShopEnabled = async (shopKey: string, enabled: boolean) => {
    try {
      await apiRequest('PATCH', `/api/shops/${encodeURIComponent(shopKey)}/enabled`, { enabled })
      message.success(enabled ? '已启用该店铺采集' : '已停用该店铺采集')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    }
  }

  const handleToggleChatEnabled = async (shopKey: string, chatEnabled: boolean) => {
    try {
      await apiRequest('PATCH', `/api/shops/${encodeURIComponent(shopKey)}/chat-enabled`, {
        chat_enabled: chatEnabled,
      })
      message.success(chatEnabled ? '已开启该店铺客服会话采集' : '已关闭该店铺客服会话采集')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    }
  }

  const handleToggleIndustryGlobal = async (checked: boolean) => {
    try {
      await apiRequest('PUT', '/api/settings', { industry_enabled: checked })
      message.success(checked ? '已开启行业自动同步' : '已关闭行业自动同步')
      await loadState(false)
    } catch (err: any) {
      message.error(err.message)
    }
  }

  const shopColumns: ColumnsType<ShopConfig> = [
    {
      title: '店铺与平台',
      dataIndex: 'name',
      key: 'name',
      width: 310,
      render: (_, record) => {
        const pm = PLATFORM_META[record.platform] || {
          label: record.platform,
          short: record.platform.slice(0, 1).toUpperCase(),
          bg: '#f1f5f9',
          color: '#334155',
          border: '#cbd5e1',
        }
        return (
          <Space size={12} align="center">
            <div
              className="collector-plat-avatar"
              style={{ background: pm.bg, color: pm.color, border: `1px solid ${pm.border}` }}
            >
              {pm.short}
            </div>
            <div>
              <Space size={6}>
                <Text strong>{record.name}</Text>
                {!adaptedSet.has(record.platform) && <Tag color="orange">待适配</Tag>}
              </Space>
              <div className="mono" style={{ color: '#64748b', marginTop: 2 }}>
                {pm.label} · {record.shop_key}
                {record.shop_id ? ` · #${record.shop_id}` : ''}
              </div>
            </div>
          </Space>
        )
      },
    },
    {
      title: '运营组',
      dataIndex: 'team',
      key: 'team',
      width: 110,
      render: (val) => <Text type="secondary">{val || '默认组'}</Text>,
    },
    {
      title: 'Bit 浏览器绑定',
      dataIndex: 'bit_seq',
      key: 'bit_seq',
      width: 145,
      render: (_, record) => (
        <div>
          <Tag
            icon={<Monitor size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />}
            style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontWeight: 600 }}
          >
            Bit #{record.bit_seq}
          </Tag>
          {record.bit_name && (
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{record.bit_name}</div>
          )}
        </div>
      ),
    },
    {
      title: '本地自动重登凭据',
      key: 'credential',
      width: 190,
      render: (_, record) => {
        const cred = state?.secrets_masked.credentials?.[record.credential_ref]
        if (cred?.has_password) {
          return (
            <Space size={6}>
              <Tag color="success">已绑定</Tag>
              <span className="mono" style={{ color: '#475569' }}>
                {cred.account_masked}
              </span>
            </Space>
          )
        }
        return <Tag>未录入账密</Tag>
      },
    },
    {
      title: '同步状态',
      key: 'status',
      width: 170,
      render: (_, record) => {
        const st = state?.status.shop_statuses?.[record.shop_key]
        const hold = state?.status.auth_guard?.[record.credential_ref]
        if (hold && (hold.state === 'needs_manual_verify' || hold.state === 'auth_failed')) {
          return (
            <div>
              <Tag color={hold.state === 'auth_failed' ? 'error' : 'warning'}>
                {hold.state === 'auth_failed' ? '账密错误' : '待人工验证'}
              </Tag>
              {hold.message && (
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{hold.message}</div>
              )}
            </div>
          )
        }
        if (st) {
          const color =
            st.state === '完整' ? 'success' : st.state === '部分' || st.state === '待人工验证' ? 'warning' : 'error'
          return (
            <div>
              <Tag color={color}>{st.state}</Tag>
              <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                {st.updated_at} {st.message}
              </div>
            </div>
          )
        }
        return record.enabled ? <Badge status="default" text="待采集" /> : <Badge status="default" text="已停用" />
      },
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      key: 'enabled',
      width: 72,
      render: (enabled: boolean, record) => (
        <Tooltip title="控制是否采集该店铺每日经营日报">
          <Switch
            size="small"
            checked={enabled}
            onChange={(checked) => handleToggleShopEnabled(record.shop_key, checked)}
          />
        </Tooltip>
      ),
    },
    {
      title: '客服会话',
      key: 'chat',
      width: 180,
      render: (_, record) => {
        const st = state?.status.chat_statuses?.[record.shop_key]
        const chatHold = state?.status.auth_guard?.[`chat:${record.credential_ref}`]
        const chatOn = Boolean(record.enabled && record.chat_enabled)
        return (
          <Space direction="vertical" size={3}>
            <Space size={8} align="center">
              <Tooltip title={record.enabled ? '独立控制是否采集该店铺客服会话（无权限账号可关闭）' : '请先启用店铺'}>
                <Switch
                  size="small"
                  checked={chatOn}
                  disabled={!record.enabled}
                  onChange={(checked) => handleToggleChatEnabled(record.shop_key, checked)}
                />
              </Tooltip>
              {!record.enabled ? (
                <Text type="secondary" style={{ fontSize: 12 }}>随店铺停用</Text>
              ) : !record.chat_enabled ? (
                <Text type="secondary" style={{ fontSize: 12 }}>不采会话</Text>
              ) : chatHold && chatHold.state !== 'ok' ? (
                <Tag color="warning" style={{ margin: 0 }}>待验证</Tag>
              ) : st ? (
                <Tag
                  color={st.status === 'completed' ? 'success' : st.status === 'partial' ? 'processing' : st.status === 'empty_unverified' ? 'warning' : 'error'}
                  style={{ margin: 0 }}
                >
                  {st.state}
                </Tag>
              ) : (
                <Text type="secondary" style={{ fontSize: 12 }}>待采集</Text>
              )}
            </Space>
            {chatOn && st && (
              <Text type="secondary" style={{ fontSize: 11 }}>
                {st.conversation_count}通 / {st.message_count}条
              </Text>
            )}
          </Space>
        )
      },
    },
    {
      title: '操作',
      key: 'actions',
      align: 'right',
      width: 280,
      render: (_, record) => {
        const hold = state?.status.auth_guard?.[record.credential_ref]
        const chatHold = state?.status.auth_guard?.[`chat:${record.credential_ref}`]
        return (
          <Space size={4}>
            {hold && (
              <Button size="small" onClick={() => handleClearHold(record.credential_ref)}>
                解除锁定
              </Button>
            )}
            {chatHold && chatHold.state !== 'ok' && (
              <Button size="small" onClick={() => handleClearChatHold(record.credential_ref)}>
                解除聊采锁
              </Button>
            )}
            <Tooltip title={!record.enabled || !record.chat_enabled ? '未开启客服会话采集' : '手动补采昨日客服聊天'}>
              <Button
                size="small"
                type="text"
                disabled={!record.enabled || !record.chat_enabled}
                loading={loadingAction === `chat-${record.shop_key}`}
                onClick={() => handleRunChats(record.shop_key)}
              >
                采聊天
              </Button>
            </Tooltip>
            <Button
              size="small"
              type="text"
              loading={loadingAction === `run-${record.shop_key}`}
              onClick={() => handleRunOnce(true, false, record.shop_key)}
            >
              补采
            </Button>
            <Button size="small" onClick={() => openShopDrawer(record)}>
              编辑 / 账密
            </Button>
            <Popconfirm
              title={`确认移除店铺 ${record.name}？`}
              description="仅从本地采集清单移除，不会删除服务器历史数据。"
              okText="移除"
              cancelText="取消"
              onConfirm={() => handleDeleteShop(record.shop_key)}
            >
              <Button size="small" type="text" danger icon={<Trash2 size={14} />} />
            </Popconfirm>
          </Space>
        )
      },
    },
  ]

  const filteredLogs = useMemo(() => {
    const raw = (state?.status.logs || []).slice().reverse()
    if (logLevel === 'all') return raw
    return raw.filter((l) => (l.level || 'info') === logLevel)
  }, [state, logLevel])

  const enabledShopCount = state ? state.config.shops.filter((s) => s.enabled).length : 0
  const totalShopCount = state ? state.config.shops.length : 0
  const enabledChannelCount = state
    ? Object.values(state.config.industry.channels || {}).filter((c) => c.enabled).length
    : 0

  const tabTitles: Record<typeof activeTab, string> = {
    shops: 'ShopPulse 本地采集器控制台',
    industry: '行业通道绑定与图床同步',
    settings: '远端服务器与定时设置',
    logs: '本地采集运行日志',
  }

  return (
    <Layout className="collector-shell">
      <Sider width={240} theme="light" className="collector-sider" breakpoint="lg" collapsedWidth={0}>
        <div className="collector-brand">
          <div className="collector-brand-mark">
            <Layers size={18} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 650, fontSize: 14.5, color: '#18222d', lineHeight: 1.25 }}>
              ShopPulse 本地采集器
            </div>
            <div style={{ marginTop: 2 }}>
              <Badge
                status={
                  state?.status.running_task || state?.status.running_chat_task
                    ? 'processing'
                    : state?.status.paused
                      ? 'warning'
                      : 'success'
                }
                text={
                  <span style={{ fontSize: 12, color: '#64748b' }}>
                    {state?.status.running_task || state?.status.running_chat_task
                      ? '任务执行中'
                      : state?.status.paused
                        ? '已暂停定时'
                        : '定时调度中'}
                  </span>
                }
              />
            </div>
          </div>
        </div>

        <Menu
          mode="inline"
          selectedKeys={[activeTab]}
          className="collector-sider-menu"
          onClick={({ key }) => setActiveTab(key as typeof activeTab)}
          items={[
            {
              key: 'shops',
              icon: <Store size={16} />,
              label: (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>店铺与浏览器</span>
                  <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                    {totalShopCount}
                  </Tag>
                </div>
              ),
            },
            {
              key: 'industry',
              icon: <Globe size={16} />,
              label: (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>行业通道</span>
                  <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                    {enabledChannelCount}
                  </Tag>
                </div>
              ),
            },
            {
              key: 'settings',
              icon: <Settings size={16} />,
              label: '同步与定时',
            },
            {
              key: 'logs',
              icon: <Terminal size={16} />,
              label: (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>运行日志</span>
                  <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
                    {state?.status.logs.length || 0}
                  </Tag>
                </div>
              ),
            },
          ]}
        />

        <div className="collector-sider-footer">
          <Card size="small" style={{ background: '#ffffff', borderColor: '#e6eaef' }}>
            <Space size={6} style={{ marginBottom: 4 }}>
              <ShieldCheck size={14} color="#00777a" />
              <Text strong style={{ fontSize: 12 }}>
                本机安全隔离
              </Text>
            </Space>
            <div style={{ fontSize: 11.5, color: '#64748b', lineHeight: 1.5 }}>
              账密与 Token 以 <span className="mono">0600</span> 仅存本机，不上传服务器；遇验证码立即停下待人工处理。
            </div>
          </Card>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              marginTop: 10,
              padding: '0 4px',
              fontSize: 11.5,
              color: '#64748b',
            }}
          >
            <span className="mono">{state?.config.node_id || 'mac-local'}</span>
            <span>127.0.0.1</span>
          </div>
        </div>
      </Sider>

      <Layout>
        <Header className="collector-header">
          <div style={{ minWidth: 0 }}>
            <Space size={10} align="center">
              <Title level={4} style={{ margin: 0, fontSize: 17, fontWeight: 650 }}>
                {tabTitles[activeTab]}
              </Title>
              {state?.status.running_task || state?.status.running_chat_task || state?.status.running_mobile_task ? (
                <Tag color="processing">
                  执行中 · {state.status.running_task || state.status.running_chat_task || state.status.running_mobile_task}
                </Tag>
              ) : (
                <Tag color={state?.status.paused ? 'warning' : 'success'}>
                  {state?.status.paused ? '已暂停定时' : '定时运行中'}
                </Tag>
              )}
            </Space>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
              <Space size={10} wrap>
                <span>目标服务器：{state?.config.server_url || '-'}</span>
                <span>·</span>
                <Badge
                  status={bitInfo.ok ? 'success' : 'default'}
                  text={
                    <span style={{ fontSize: 12, color: '#64748b' }}>
                      {bitInfo.ok ? `BitBrowser 已连接（${bitInfo.profiles.length} 个窗口）` : '未检测到本地 BitBrowser'}
                    </span>
                  }
                />
                <span>·</span>
                <Badge
                  status={(mobileDevices.ready_count || 0) > 0 ? 'success' : 'default'}
                  text={
                    <span style={{ fontSize: 12, color: '#64748b' }}>
                      {(mobileDevices.ready_count || 0) > 0
                        ? `ADB 手机已连接（${mobileDevices.devices.find((d) => d.ready)?.model || mobileDevices.devices[0]?.serial}）`
                        : '未连接 ADB 手机'}
                    </span>
                  }
                />
              </Space>
            </div>
          </div>

          <Space wrap size={8}>
            <Button
              icon={state?.status.paused ? <Play size={14} /> : <Pause size={14} />}
              loading={loadingAction === 'pause'}
              onClick={handleTogglePause}
            >
              {state?.status.paused ? '恢复定时' : '暂停定时'}
            </Button>
            <Button
              icon={<Activity size={14} />}
              loading={loadingAction === 'test-conn'}
              onClick={handleTestConnection}
            >
              测试连接
            </Button>
            {activeTab === 'shops' && (
              <>
                <Button loading={loadingAction === 'run-shops'} onClick={() => handleRunOnce(true, false)}>
                  采全店
                </Button>
                <Button type="primary" icon={<Plus size={15} />} onClick={() => openShopDrawer()}>
                  新增店铺
                </Button>
              </>
            )}
          </Space>
        </Header>

        <Content className="collector-content">
          {/* Status Overview Strip — shown only on the Shops workspace so other tabs stay focused */}
          {activeTab === 'shops' && (
          <Row gutter={[14, 14]} style={{ marginBottom: 18 }}>
            <Col xs={24} sm={12} xl={6}>
              <Card size="small" variant="outlined" style={{ height: '100%' }} styles={{ body: { padding: '14px 18px' } }}>
                <Statistic
                  title="已启用店铺 / 占用窗口"
                  value={enabledShopCount}
                  suffix={`/ ${totalShopCount} 店`}
                  valueStyle={{ fontSize: 22, fontWeight: 700 }}
                />
                <Space size={[4, 4]} wrap style={{ marginTop: 8 }}>
                  {occupiedBits.slice(0, 6).map((b) => (
                    <Tag key={b} style={{ marginInlineEnd: 0, fontFamily: 'ui-monospace, Menlo, monospace' }}>
                      Bit #{b}
                    </Tag>
                  ))}
                  {occupiedBits.length > 6 && <Tag>+{occupiedBits.length - 6}</Tag>}
                </Space>
              </Card>
            </Col>

            <Col xs={24} sm={12} xl={6}>
              <Card size="small" variant="outlined" style={{ height: '100%' }} styles={{ body: { padding: '14px 18px' } }}>
                <div style={{ fontSize: 13, color: '#64748b', marginBottom: 6 }}>远端服务器同步</div>
                <div style={{ minHeight: 33, display: 'flex', alignItems: 'center' }}>
                  {!state?.secrets_masked.has_token ? (
                    <Tag color="warning">未配置同步令牌</Tag>
                  ) : state.status.last_heartbeat_ok === true ? (
                    <Tag color="success">已连接</Tag>
                  ) : state.status.last_heartbeat_ok === false ? (
                    <Tag color="error">连接异常</Tag>
                  ) : (
                    <Tag>待探测</Tag>
                  )}
                </div>
                <Text type="secondary" ellipsis style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
                  {!state?.secrets_masked.has_token
                    ? '请在「同步与定时」填入 Token'
                    : state.status.last_heartbeat_ok
                      ? `最近心跳 ${state.status.last_heartbeat_at?.slice(11, 19) || '-'}`
                      : state.status.last_heartbeat_error || state.config.server_url}
                </Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} xl={6}>
              <Card size="small" variant="outlined" style={{ height: '100%' }} styles={{ body: { padding: '14px 18px' } }}>
                <div style={{ fontSize: 13, color: '#64748b', marginBottom: 6 }}>本地定时排班</div>
                <div style={{ minHeight: 33, display: 'flex', alignItems: 'center' }}>
                  <Tag color={state?.status.paused ? 'warning' : 'success'}>
                    {state?.status.paused ? '已暂停' : '运行中'}
                  </Tag>
                  <Tag color="cyan" style={{ marginLeft: 4 }}>
                    T-1 每日一次
                  </Tag>
                </div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
                  每日北京时间 {String(state?.config.schedule.start_hour ?? 8).padStart(2, '0')}:00 跑昨日店铺 + 客服，采完即停
                </Text>
              </Card>
            </Col>

            <Col xs={24} sm={12} xl={6}>
              <Card size="small" variant="outlined" style={{ height: '100%' }} styles={{ body: { padding: '14px 18px' } }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <Statistic
                    title="离线发件箱积压"
                    value={state?.status.outbox_pending || 0}
                    suffix="条"
                    valueStyle={{ fontSize: 22, fontWeight: 700 }}
                  />
                  <Button
                    size="small"
                    icon={<Send size={12} />}
                    disabled={!(state && state.status.outbox_pending > 0)}
                    loading={loadingAction === 'flush'}
                    onClick={handleFlushOutbox}
                  >
                    重发
                  </Button>
                </div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 6 }}>
                  断网自动本地缓存，恢复自动补传
                </Text>
              </Card>
            </Col>
          </Row>
          )}

          {/* Tab 1: Shops */}
          {activeTab === 'shops' && (
            <Card
              variant="outlined"
              title="多店铺采集清单（按 Bit 窗口号自动互斥）"
              extra={
                <Space wrap size={10}>
                  <Segmented
                    value={platformFilter}
                    onChange={(v) => setPlatformFilter(String(v))}
                    options={[
                      { label: '全部', value: 'all' },
                      { label: '拼多多', value: 'pdd' },
                      { label: '天猫', value: 'tmall' },
                      { label: '抖音', value: 'douyin' },
                      { label: '京东/淘宝', value: 'other' },
                    ]}
                  />
                  <Input.Search
                    allowClear
                    placeholder="搜索店铺名 / 唯一键 / 运营组 / Bit 编号"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    style={{ width: 270 }}
                  />
                </Space>
              }
              styles={{ body: { padding: 0 } }}
            >
              <Table<ShopConfig>
                rowKey="shop_key"
                columns={shopColumns}
                dataSource={filteredShops}
                pagination={filteredShops.length > 12 ? { pageSize: 12, showSizeChanger: true } : false}
                locale={{
                  emptyText: (
                    <Empty description="暂无匹配店铺，点击右上角「新增店铺」录入并绑定 Bit 浏览器编号" />
                  ),
                }}
              />
            </Card>
          )}

          {/* Tab 2: Industry Channels — Clean 3-Mode Workspace (Mobile ADB / PC BitBrowser / API Intel) */}
          {activeTab === 'industry' && (() => {
            const readyPhone = mobileDevices.devices.find((x) => x.ready)
            const mobileSummary = state?.status.mobile_status
            const pcChannels = Object.entries(state?.config.industry.channels || {})
            const pcEnabledCount = pcChannels.filter(([, ch]) => ch.enabled).length
            const apiCatalog = state?.api_intel_catalog || []
            const apiConfiguredCount = apiCatalog.filter(
              (item) => state?.secrets_masked.api_keys?.[item.key]?.has_key,
            ).length

            const mobilePlatformList = [
              { id: 'pdd', label: '拼多多', sub: '稳健档 · 5词/轮', badge: 'pdd' },
              { id: 'douyin', label: '抖音商城', sub: '稳健档 · 5词/轮', badge: 'douyin' },
              { id: 'taobao', label: '淘宝 / 天猫', sub: '稳健档 · 4词/轮', badge: 'taobao' },
              { id: 'jd', label: '京东', sub: '低频防风控 · 3词/轮', badge: 'jd' },
            ] as const

            return (
              <div>
                {/* Top Mode Switcher Bar */}
                <div className="industry-toolbar">
                  <Segmented
                    className="industry-mode-switch"
                    value={industryMode}
                    onChange={(v) => setIndustryMode(v as 'mobile' | 'pc' | 'api')}
                    options={[
                      {
                        value: 'mobile',
                        label: (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 500 }}>
                            <Smartphone size={14} />
                            <span>手机真机采集</span>
                            <Tag
                              bordered={false}
                              color={readyPhone ? 'success' : 'default'}
                              style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
                            >
                              {mobileDraft.platforms.length} 平台
                            </Tag>
                          </span>
                        ),
                      },
                      {
                        value: 'pc',
                        label: (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 500 }}>
                            <Monitor size={14} />
                            <span>PC 浏览器通道</span>
                            <Tag
                              bordered={false}
                              color={state?.config.industry.enabled ? 'cyan' : 'default'}
                              style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
                            >
                              {pcEnabledCount}/{pcChannels.length}
                            </Tag>
                          </span>
                        ),
                      },
                      {
                        value: 'api',
                        label: (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 13.5, fontWeight: 500 }}>
                            <Search size={14} />
                            <span>API 情报检索</span>
                            <Tag
                              bordered={false}
                              color={apiConfiguredCount > 0 ? 'success' : 'default'}
                              style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '18px' }}
                            >
                              {apiConfiguredCount}/{apiCatalog.length || 4}
                            </Tag>
                          </span>
                        ),
                      },
                    ]}
                  />

                  <Space size={10} wrap>
                    {industryMode === 'mobile' ? (
                      <>
                        <Button icon={<RefreshCw size={14} />} onClick={loadMobileDevices}>
                          检测手机
                        </Button>
                        <Button
                          type="primary"
                          icon={<Play size={14} />}
                          disabled={!mobileDraft.platforms.length || Boolean(state?.status.running_mobile_task)}
                          loading={loadingAction === 'run-mob-all'}
                          onClick={() => handleRunMobile()}
                        >
                          立即真机采集（{mobileDraft.platforms.length} 平台）
                        </Button>
                      </>
                    ) : industryMode === 'pc' ? (
                      <Button
                        type="primary"
                        icon={<Play size={14} />}
                        loading={loadingAction === 'run-ind'}
                        onClick={() => handleRunOnce(false, true)}
                      >
                        立即跑 PC 行业
                      </Button>
                    ) : (
                      <Button
                        icon={<ExternalLink size={14} />}
                        onClick={() => {
                          const base = (state?.config.server_url || 'http://127.0.0.1:8005').replace(/\/$/, '')
                          window.open(`${base}/industry?view=history&tab=intel`, '_blank', 'noopener,noreferrer')
                        }}
                      >
                        打开看板情报采集页
                      </Button>
                    )}
                  </Space>
                </div>

                {/* Mode 1: Mobile Real-Device ADB Workspace */}
                {industryMode === 'mobile' && (
                  <div className="industry-surface">
                    {/* Device & Schedule Header */}
                    <div className="industry-section">
                      <div className="industry-section-head">
                        <div>
                          <Space size={10} wrap align="center">
                            <span className="industry-section-title" style={{ fontSize: 15 }}>
                              ADB 真机四平台采集
                            </span>
                            {readyPhone ? (
                              <Tag color="success" style={{ marginInlineEnd: 0 }}>
                                {readyPhone.model || readyPhone.serial}
                                {readyPhone.android_version ? ` · Android ${readyPhone.android_version}` : ''}
                              </Tag>
                            ) : (
                              <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                                未检测到手机（请连接 USB 调试）
                              </Tag>
                            )}
                            {state?.status.running_mobile_task && (
                              <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                                {state.status.running_mobile_task}
                              </Tag>
                            )}
                            {mobileSummary?.last_done_date && (
                              <Text type="secondary" style={{ fontSize: 12 }}>
                                最近完成：{mobileSummary.last_done_date}
                                {mobileSummary.summary ? `（${mobileSummary.summary}）` : ''}
                              </Text>
                            )}
                          </Space>
                          <div className="industry-section-sub">
                            双排序排名 + 竞品详情与纯中差评 + WebP 主图 · 已启用拟人弧线滑动与随机冷却
                          </div>
                        </div>

                        <Space size={8}>
                          <Text type="secondary" style={{ fontSize: 12.5 }}>
                            每日 {String(mobileDraft.start_hour).padStart(2, '0')}:00 错峰定时
                          </Text>
                          <Switch
                            checked={mobileDraft.enabled}
                            onChange={(checked) => setMobileDraft((prev) => ({ ...prev, enabled: checked }))}
                          />
                        </Space>
                      </div>
                    </div>

                    {/* 4-Platform Clean Flat Strip (zero nested cards) */}
                    <div className="mobile-plat-strip">
                      {mobilePlatformList.map((item) => {
                        const pm = PLATFORM_META[item.badge]
                        const checked = mobileDraft.platforms.includes(item.id)
                        const ps = mobileSummary?.platforms?.[item.id]
                        const dotStatus =
                          ps?.state === '完成'
                            ? 'success'
                            : ps?.state === '采集中'
                              ? 'processing'
                              : ps?.state === '待人工验证'
                                ? 'warning'
                                : ps?.state === '异常'
                                  ? 'error'
                                  : 'default'
                        return (
                          <div
                            key={item.id}
                            className={`mobile-plat-cell${checked ? '' : ' is-muted'}`}
                          >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                              <Checkbox
                                checked={checked}
                                onChange={(e) => {
                                  const on = e.target.checked
                                  setMobileDraft((prev) => ({
                                    ...prev,
                                    platforms: on
                                      ? Array.from(new Set([...prev.platforms, item.id]))
                                      : prev.platforms.filter((x) => x !== item.id),
                                  }))
                                }}
                              >
                                <Space size={8}>
                                  <span
                                    className="collector-plat-avatar"
                                    style={{
                                      width: 24,
                                      height: 24,
                                      fontSize: 11.5,
                                      background: pm.bg,
                                      color: pm.color,
                                      border: `1px solid ${pm.border}`,
                                    }}
                                  >
                                    {pm.short}
                                  </span>
                                  <Text strong style={{ fontSize: 13.5 }}>
                                    {item.label}
                                  </Text>
                                </Space>
                              </Checkbox>
                              <Button
                                size="small"
                                type="link"
                                style={{ padding: '0 2px', height: 22 }}
                                disabled={Boolean(state?.status.running_mobile_task)}
                                loading={loadingAction === `run-mob-${item.id}`}
                                onClick={() => handleRunMobile([item.id])}
                              >
                                单跑
                              </Button>
                            </div>

                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <Badge
                                status={dotStatus as any}
                                text={
                                  <span style={{ fontSize: 12, color: '#334155' }}>
                                    {ps ? `${ps.state} ${ps.updated_at}` : '待运行'}
                                  </span>
                                }
                              />
                              <Text style={{ fontSize: 12, color: '#52606d' }}>
                                {ps ? `搜 ${ps.searches} · 详 ${ps.details}` : item.sub}
                              </Text>
                            </div>

                            {ps?.message && (
                              <Tooltip title={ps.message}>
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    color: '#64748b',
                                    marginTop: 6,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                  }}
                                >
                                  {ps.message}
                                </div>
                              </Tooltip>
                            )}
                          </div>
                        )
                      })}
                    </div>

                    {/* Clean 2-Row Settings Grid */}
                    <div className="industry-section">
                      <Row gutter={[16, 16]}>
                        <Col xs={24} lg={14}>
                          <div className="industry-field-label">
                            关键词范围（留空 = 自动跨品类轮巡服务端词库）
                          </div>
                          <Input
                            value={mobileDraft.keywords_text}
                            placeholder="留空按 7 大品类均衡轮巡；临时指定可逗号分隔"
                            onChange={(e) => setMobileDraft((prev) => ({ ...prev, keywords_text: e.target.value }))}
                          />
                        </Col>
                        <Col xs={12} lg={5}>
                          <div className="industry-field-label">每日错峰起点</div>
                          <InputNumber
                            min={0}
                            max={23}
                            style={{ width: '100%' }}
                            addonAfter=":00"
                            value={mobileDraft.start_hour}
                            onChange={(v) => setMobileDraft((prev) => ({ ...prev, start_hour: Number(v ?? 10) }))}
                          />
                        </Col>
                        <Col xs={12} lg={5}>
                          <div className="industry-field-label">商品主图</div>
                          <div style={{ height: 32, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Switch
                              size="small"
                              checked={mobileDraft.capture_thumbs}
                              onChange={(checked) => setMobileDraft((prev) => ({ ...prev, capture_thumbs: checked }))}
                            />
                            <Text style={{ fontSize: 12.5, color: '#475569' }}>WebP 裁剪上传</Text>
                          </div>
                        </Col>

                        <Col xs={12} sm={6}>
                          <div className="industry-field-label">每平台每日采词</div>
                          <InputNumber
                            min={1}
                            max={50}
                            style={{ width: '100%' }}
                            addonAfter="词"
                            value={mobileDraft.keyword_limit}
                            onChange={(v) => setMobileDraft((prev) => ({ ...prev, keyword_limit: Number(v ?? 5) }))}
                          />
                        </Col>
                        <Col xs={12} sm={6}>
                          <div className="industry-field-label">每排序抓排名</div>
                          <InputNumber
                            min={5}
                            max={60}
                            style={{ width: '100%' }}
                            addonAfter="名"
                            value={mobileDraft.search_limit}
                            onChange={(v) => setMobileDraft((prev) => ({ ...prev, search_limit: Number(v ?? 20) }))}
                          />
                        </Col>
                        <Col xs={12} sm={6}>
                          <div className="industry-field-label">详采关注竞品</div>
                          <InputNumber
                            min={0}
                            max={10}
                            style={{ width: '100%' }}
                            addonAfter="款"
                            value={mobileDraft.detail_limit}
                            onChange={(v) => setMobileDraft((prev) => ({ ...prev, detail_limit: Number(v ?? 2) }))}
                          />
                        </Col>
                        <Col xs={12} sm={6}>
                          <div className="industry-field-label">单品中差评上限</div>
                          <InputNumber
                            min={0}
                            max={40}
                            style={{ width: '100%' }}
                            addonAfter="条"
                            value={mobileDraft.max_reviews}
                            onChange={(v) => setMobileDraft((prev) => ({ ...prev, max_reviews: Number(v ?? 16) }))}
                          />
                        </Col>
                      </Row>
                    </div>

                    {/* Clean Footer Action Bar */}
                    <div className="industry-footer-bar">
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        每日 08:00 店铺采集完成后错峰执行；遇验证码或登录墙立即停下待人工处理。
                      </Text>
                      <Button loading={loadingAction === 'save-mobile'} onClick={handleSaveMobileConfig}>
                        保存手机配置
                      </Button>
                    </div>
                  </div>
                )}

                {/* Mode 2: PC BitBrowser Channels — Clean Collapsible Row List */}
                {industryMode === 'pc' && (
                  <div className="industry-surface">
                    <div className="industry-section">
                      <div className="industry-section-head">
                        <div>
                          <div className="industry-section-title" style={{ fontSize: 15 }}>
                            PC 浏览器行业通道（BitBrowser）
                          </div>
                          <div className="industry-section-sub">
                            自动同步服务器关键词与关注竞品；点击任意通道展开修改 Bit 窗口绑定或本机重登账密。
                          </div>
                        </div>
                        <Space size={8}>
                          <Text type="secondary" style={{ fontSize: 12.5 }}>
                            启用 PC 行业自动同步
                          </Text>
                          <Switch
                            checked={Boolean(state?.config.industry.enabled)}
                            onChange={handleToggleIndustryGlobal}
                          />
                        </Space>
                      </div>
                    </div>

                    {pcChannels.map(([name, ch]) => {
                      const draft = channelDrafts[name] || {
                        enabled: ch.enabled,
                        bit_seq: ch.bit_seq,
                        bit_name: ch.bit_name || '',
                        account: '',
                        password: '',
                      }
                      const cred = state?.secrets_masked.credentials?.[ch.credential_ref]
                      const badgeKey = name === '淘天' ? 'taobao' : name === '京东' ? 'jd' : 'douyin'
                      const pm = PLATFORM_META[badgeKey]
                      const isOpen = expandedChannel === name

                      return (
                        <div className="pc-channel-row" key={name}>
                          <div className="pc-channel-summary">
                            <Switch
                              size="small"
                              checked={draft.enabled}
                              onChange={(checked) => {
                                setChannelDrafts((prev) => ({
                                  ...prev,
                                  [name]: { ...draft, enabled: checked },
                                }))
                                if (!isOpen) setExpandedChannel(name)
                              }}
                            />

                            <Space size={10}>
                              <div
                                className="collector-plat-avatar"
                                style={{
                                  width: 28,
                                  height: 28,
                                  fontSize: 12,
                                  background: pm.bg,
                                  color: pm.color,
                                  border: `1px solid ${pm.border}`,
                                }}
                              >
                                {pm.short}
                              </div>
                              <Text strong style={{ fontSize: 14 }}>
                                {name} 行业通道
                              </Text>
                            </Space>

                            <Space size={8} style={{ minWidth: 0 }}>
                              <Tag className="mono" style={{ marginInlineEnd: 0 }}>
                                Bit #{draft.bit_seq}
                              </Tag>
                              <Text type="secondary" ellipsis style={{ fontSize: 13 }}>
                                {draft.bit_name || '未填写环境名称'}
                              </Text>
                            </Space>

                            <div>
                              {cred?.has_password ? (
                                <Tag color="success" style={{ marginInlineEnd: 0 }}>
                                  已绑定 {cred.account_masked}
                                </Tag>
                              ) : (
                                <Tag style={{ marginInlineEnd: 0 }}>未绑定重登账密</Tag>
                              )}
                            </div>

                            <Button
                              size="small"
                              type={isOpen ? 'default' : 'text'}
                              icon={isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                              onClick={() => setExpandedChannel(isOpen ? null : name)}
                            >
                              {isOpen ? '收起' : '配置'}
                            </Button>
                          </div>

                          {isOpen && (
                            <div className="pc-channel-editor">
                              <Form layout="vertical" size="middle">
                                <Row gutter={[14, 0]}>
                                  <Col xs={24} sm={6} md={4}>
                                    <Form.Item label="Bit 编号" style={{ marginBottom: 12 }}>
                                      <InputNumber
                                        min={1}
                                        style={{ width: '100%' }}
                                        value={draft.bit_seq}
                                        onChange={(v) =>
                                          setChannelDrafts((prev) => ({
                                            ...prev,
                                            [name]: { ...draft, bit_seq: Number(v || 1) },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                  <Col xs={24} sm={18} md={8}>
                                    <Form.Item label="环境名称" style={{ marginBottom: 12 }}>
                                      <Input
                                        value={draft.bit_name}
                                        onChange={(e) =>
                                          setChannelDrafts((prev) => ({
                                            ...prev,
                                            [name]: { ...draft, bit_name: e.target.value },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                  <Col xs={24} sm={12} md={6}>
                                    <Form.Item label="登录账号（留空不改）" style={{ marginBottom: 12 }}>
                                      <Input
                                        placeholder={cred?.account_masked || '自动重登用'}
                                        value={draft.account}
                                        onChange={(e) =>
                                          setChannelDrafts((prev) => ({
                                            ...prev,
                                            [name]: { ...draft, account: e.target.value },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                  <Col xs={24} sm={12} md={6}>
                                    <Form.Item label="登录密码（仅存本机）" style={{ marginBottom: 12 }}>
                                      <Input.Password
                                        placeholder="留空不修改"
                                        value={draft.password}
                                        onChange={(e) =>
                                          setChannelDrafts((prev) => ({
                                            ...prev,
                                            [name]: { ...draft, password: e.target.value },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingBottom: 12 }}>
                                  <Button size="small" onClick={() => setExpandedChannel(null)}>
                                    取消
                                  </Button>
                                  <Button
                                    size="small"
                                    type="primary"
                                    loading={loadingAction === `ch-${name}`}
                                    onClick={() => handleSaveChannel(name)}
                                  >
                                    保存 {name} 绑定
                                  </Button>
                                </div>
                              </Form>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Mode 3: API Intel Search Providers (Volcengine / DeepSeek / TikHub / OneBound) */}
                {industryMode === 'api' && (
                  <div className="industry-surface">
                    <div className="industry-section">
                      <div className="industry-section-head">
                        <div>
                          <div className="industry-section-title" style={{ fontSize: 15 }}>
                            API 情报检索与大模型精析通道
                          </div>
                          <div className="industry-section-sub">
                            配置火山豆包联网搜索、DeepSeek 结构化抽取、TikHub / 万邦 API Key（0600 权限仅存本机，保存后看板情报采集立即生效）。
                          </div>
                        </div>
                        <Tag color={apiConfiguredCount > 0 ? 'success' : 'default'} style={{ marginInlineEnd: 0 }}>
                          已配置 {apiConfiguredCount} / {apiCatalog.length} 个通道
                        </Tag>
                      </div>
                    </div>

                    {apiCatalog.map((item) => {
                      const curCfg = state?.config.api_intel?.[item.key]
                      const draft = apiDrafts[item.key] || {
                        enabled: Boolean(curCfg?.enabled),
                        daily_limit: curCfg?.daily_limit ?? item.default_daily_limit,
                        base_url: curCfg?.base_url || item.default_base_url,
                        model: curCfg?.model || item.default_model,
                        api_key: '',
                        api_secret: '',
                      }
                      const secretInfo = state?.secrets_masked.api_keys?.[item.key]
                      const isOpen = expandedApiProvider === item.key
                      const badgeBg = item.kind === 'search_ai' ? '#ecfeff' : '#f5f3ff'
                      const badgeColor = item.kind === 'search_ai' ? '#0e7490' : '#6d28d9'
                      const badgeBorder = item.kind === 'search_ai' ? '#a5f3fc' : '#ddd6fe'

                      return (
                        <div className="pc-channel-row" key={item.key}>
                          <div className="pc-channel-summary">
                            <Switch
                              size="small"
                              checked={draft.enabled}
                              onChange={(checked) => {
                                setApiDrafts((prev) => ({
                                  ...prev,
                                  [item.key]: { ...draft, enabled: checked },
                                }))
                                if (!isOpen) setExpandedApiProvider(item.key)
                              }}
                            />

                            <Space size={10}>
                              <div
                                className="collector-plat-avatar"
                                style={{
                                  width: 28,
                                  height: 28,
                                  fontSize: 11.5,
                                  background: badgeBg,
                                  color: badgeColor,
                                  border: `1px solid ${badgeBorder}`,
                                }}
                              >
                                {item.short}
                              </div>
                              <div>
                                <Text strong style={{ fontSize: 13.5, display: 'block', lineHeight: 1.3 }}>
                                  {item.name}
                                </Text>
                                <Text style={{ fontSize: 11.5, color: '#64748b' }}>
                                  {item.pricing_note}
                                </Text>
                              </div>
                            </Space>

                            <Space size={[4, 4]} wrap>
                              {item.platforms.slice(0, 4).map((p) => (
                                <Tag key={p} style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  {p}
                                </Tag>
                              ))}
                              {item.platforms.length > 4 && (
                                <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                                  +{item.platforms.length - 4}
                                </Tag>
                              )}
                            </Space>

                            <Space size={6} wrap>
                              {secretInfo?.has_key ? (
                                <Tag color="success" style={{ marginInlineEnd: 0 }}>
                                  已配置 {secretInfo.key_masked}
                                </Tag>
                              ) : (
                                <Tag style={{ marginInlineEnd: 0 }}>待配置 {item.env_key}</Tag>
                              )}
                              <Text style={{ fontSize: 12, color: '#52606d' }}>
                                {draft.daily_limit} 次/天
                              </Text>
                            </Space>

                            <Button
                              size="small"
                              type={isOpen ? 'default' : 'text'}
                              icon={isOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                              onClick={() => setExpandedApiProvider(isOpen ? null : item.key)}
                            >
                              {isOpen ? '收起' : '配置'}
                            </Button>
                          </div>

                          {isOpen && (
                            <div className="pc-channel-editor">
                              <Form layout="vertical" size="middle">
                                <Row gutter={[14, 0]}>
                                  <Col xs={24} md={item.needs_secret ? 6 : 8}>
                                    <Form.Item
                                      label={`${item.env_key}（留空不改）`}
                                      style={{ marginBottom: 12 }}
                                    >
                                      <Input.Password
                                        placeholder={secretInfo?.key_masked || '粘贴 API Key（仅存本机）'}
                                        value={draft.api_key}
                                        onChange={(e) =>
                                          setApiDrafts((prev) => ({
                                            ...prev,
                                            [item.key]: { ...draft, api_key: e.target.value },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                  {item.needs_secret && (
                                    <Col xs={24} md={6}>
                                      <Form.Item
                                        label={`${item.env_secret}（留空不改）`}
                                        style={{ marginBottom: 12 }}
                                      >
                                        <Input.Password
                                          placeholder={secretInfo?.secret_masked || '粘贴 API Secret'}
                                          value={draft.api_secret}
                                          onChange={(e) =>
                                            setApiDrafts((prev) => ({
                                              ...prev,
                                              [item.key]: { ...draft, api_secret: e.target.value },
                                            }))
                                          }
                                        />
                                      </Form.Item>
                                    </Col>
                                  )}
                                  <Col xs={24} md={item.key === 'deepseek' ? 7 : item.needs_secret ? 8 : 11}>
                                    <Form.Item label="接口地址 (Endpoint / Base URL)" style={{ marginBottom: 12 }}>
                                      <Input
                                        value={draft.base_url}
                                        onChange={(e) =>
                                          setApiDrafts((prev) => ({
                                            ...prev,
                                            [item.key]: { ...draft, base_url: e.target.value },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                  {item.key === 'deepseek' && (
                                    <Col xs={12} md={4}>
                                      <Form.Item label="模型名" style={{ marginBottom: 12 }}>
                                        <Input
                                          value={draft.model}
                                          onChange={(e) =>
                                            setApiDrafts((prev) => ({
                                              ...prev,
                                              [item.key]: { ...draft, model: e.target.value },
                                            }))
                                          }
                                        />
                                      </Form.Item>
                                    </Col>
                                  )}
                                  <Col xs={12} md={item.key === 'deepseek' ? 5 : item.needs_secret ? 4 : 5}>
                                    <Form.Item label="每日调用上限" style={{ marginBottom: 12 }}>
                                      <InputNumber
                                        min={0}
                                        max={100000}
                                        style={{ width: '100%' }}
                                        addonAfter="次"
                                        value={draft.daily_limit}
                                        onChange={(v) =>
                                          setApiDrafts((prev) => ({
                                            ...prev,
                                            [item.key]: { ...draft, daily_limit: Number(v ?? 0) },
                                          }))
                                        }
                                      />
                                    </Form.Item>
                                  </Col>
                                </Row>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingBottom: 12 }}>
                                  <Button
                                    size="small"
                                    icon={<Activity size={13} />}
                                    loading={loadingAction === `test-api-${item.key}`}
                                    onClick={() => handleTestApiProvider(item.key, item.name)}
                                  >
                                    测试连通
                                  </Button>
                                  <Button size="small" onClick={() => setExpandedApiProvider(null)}>
                                    取消
                                  </Button>
                                  <Button
                                    size="small"
                                    type="primary"
                                    loading={loadingAction === `api-${item.key}`}
                                    onClick={() => handleSaveApiProvider(item.key, item.name)}
                                  >
                                    保存配置
                                  </Button>
                                </div>
                              </Form>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}

          {/* Tab 3: Settings */}
          {activeTab === 'settings' && (
            <Card variant="outlined" title="远端网页服务器与本地定时配置">
              <Form form={settingsForm} layout="vertical" style={{ maxWidth: 820 }}>
                <Row gutter={18}>
                  <Col xs={24} md={14}>
                    <Form.Item
                      name="server_url"
                      label="网页服务器地址 (Server URL)"
                      rules={[{ required: true, message: '请输入服务器地址' }]}
                      extra="部署在服务器上的看板地址，例如 https://monitor.company.com 或 http://IP:8005"
                    >
                      <Input placeholder="https://monitor.company.com" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={10}>
                    <Form.Item
                      name="node_id"
                      label="本机节点标识 (Node ID)"
                      rules={[{ required: true, message: '请输入节点标识' }]}
                      extra="多台本地电脑共同采集几十家店时用于区分"
                    >
                      <Input placeholder="mac-office-01" />
                    </Form.Item>
                  </Col>
                </Row>

                <Row gutter={18}>
                  <Col xs={24} md={14}>
                    <Form.Item
                      name="collector_api_token"
                      label="采集器同步令牌 (COLLECTOR_API_TOKEN)"
                      extra={
                        state?.secrets_masked.has_token
                          ? `已保存本地令牌（${state.secrets_masked.token_masked}），留空表示保持不变`
                          : '尚未配置令牌，请填写与服务器环境变量 COLLECTOR_API_TOKEN 一致的密钥'
                      }
                    >
                      <Input.Password placeholder="留空保持当前已保存的令牌" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={10}>
                    <Form.Item
                      name="bit_api_url"
                      label="BitBrowser 本地接口"
                      rules={[{ required: true, message: '请输入 BitBrowser 接口地址' }]}
                    >
                      <Input placeholder="http://127.0.0.1:54345" />
                    </Form.Item>
                  </Col>
                </Row>

                <Divider orientation="left" plain>
                  定时采集与窗口策略
                </Divider>

                <Row gutter={18}>
                  <Col xs={24} md={6}>
                    <Form.Item
                      name="start_hour"
                      label="每日执行（北京时间）"
                      extra="默认每天 08:00 跑一次昨日店铺 + 客服，采完停止"
                    >
                      <InputNumber min={0} max={23} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={6}>
                    <Form.Item
                      name="poll_interval_seconds"
                      label="轮询间隔（秒）"
                      extra="默认 600 秒（10 分钟）"
                    >
                      <InputNumber min={60} max={7200} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={6}>
                    <Form.Item
                      name="max_concurrency"
                      label="跨平台并发窗口数"
                      extra="不同平台并行，同平台自动串行错峰"
                    >
                      <InputNumber min={1} max={6} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={6}>
                    <Form.Item
                      name="shop_stagger_seconds"
                      label="同平台店铺间隔（秒）"
                      extra="防风控错峰（默认 15s ± 随机抖动）"
                    >
                      <InputNumber min={0} max={300} style={{ width: '100%' }} />
                    </Form.Item>
                  </Col>
                </Row>
                <Row gutter={18}>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="auto_open_window"
                      label="自动拉起 Bit 窗口"
                      valuePropName="checked"
                      extra="未开启的 BitBrowser 窗口自动排队拉起，采完自动关闭释放内存；已手动开启的仅关临时标签页"
                    >
                      <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                    </Form.Item>
                  </Col>
                </Row>

                <Space style={{ marginTop: 8 }}>
                  <Button type="primary" loading={loadingAction === 'save-settings'} onClick={handleSaveSettings}>
                    保存全部设置
                  </Button>
                  <Button icon={<Activity size={14} />} loading={loadingAction === 'test-conn'} onClick={handleTestConnection}>
                    测试服务器连接
                  </Button>
                </Space>
              </Form>
            </Card>
          )}

          {/* Tab 4: Logs */}
          {activeTab === 'logs' && (
            <Card
              variant="outlined"
              title="本地采集器实时日志（最近 80 条）"
              extra={
                <Space>
                  <Segmented
                    size="small"
                    value={logLevel}
                    onChange={(v) => setLogLevel(String(v))}
                    options={[
                      { label: '全部', value: 'all' },
                      { label: 'INFO', value: 'info' },
                      { label: 'WARN', value: 'warn' },
                      { label: 'ERROR', value: 'error' },
                    ]}
                  />
                  <Tooltip title="复制全部日志">
                    <Button
                      size="small"
                      icon={<Copy size={13} />}
                      onClick={async () => {
                        const txt = (state?.status.logs || [])
                          .map((l) => `${l.time} [${(l.level || 'info').toUpperCase()}] ${l.message}`)
                          .join('\n')
                        try {
                          await navigator.clipboard.writeText(txt)
                          message.success('已复制到剪贴板')
                        } catch {
                          message.warning('复制失败，请手动选中')
                        }
                      }}
                    >
                      复制
                    </Button>
                  </Tooltip>
                  <Button size="small" icon={<RefreshCw size={13} />} onClick={() => loadState(false)}>
                    刷新
                  </Button>
                </Space>
              }
            >
              <div className="collector-log-box">
                {filteredLogs.length === 0 ? (
                  <div style={{ color: '#64748b', padding: '14px 0' }}>暂无匹配日志</div>
                ) : (
                  filteredLogs.map((l, idx) => (
                    <div className="collector-log-line" key={`${l.time}-${idx}`}>
                      <span className="collector-log-time">{l.time}</span>
                      <span className={`collector-log-${l.level || 'info'}`}>
                        [{(l.level || 'info').toUpperCase()}]
                      </span>
                      <span>{l.message}</span>
                    </div>
                  ))
                )}
              </div>
            </Card>
          )}
        </Content>
      </Layout>

      {/* Ant Design Drawer for Shop Add / Edit */}
      <Drawer
        title={editingShop ? `编辑店铺 · ${editingShop.name}` : '新增店铺并绑定浏览器'}
        open={drawerOpen}
        width={500}
        onClose={() => setDrawerOpen(false)}
        destroyOnHidden={false}
        extra={
          <Space>
            <Button onClick={() => setDrawerOpen(false)}>取消</Button>
            <Button type="primary" loading={loadingAction === 'save-shop'} onClick={handleSaveShop}>
              保存绑定
            </Button>
          </Space>
        }
      >
        <Form
          form={shopForm}
          layout="vertical"
          onValuesChange={(changed, all) => {
            if (!editingShop && !shopKeyTouched && (changed.platform !== undefined || changed.shop_id !== undefined)) {
              const sid = String(all.shop_id || '').trim()
              if (all.platform && sid) {
                shopForm.setFieldValue('shop_key', `${all.platform}:${sid}`)
              }
            }
          }}
        >
          {bitInfo.ok && bitInfo.profiles.length > 0 && (
            <Form.Item label="快速从本地 BitBrowser 选取窗口（自动填充编号与环境名）">
              <Select
                allowClear
                showSearch
                placeholder="选择一个正在管理的 Bit 窗口…"
                optionFilterProp="label"
                options={bitInfo.profiles.map((p) => ({
                  value: p.seq,
                  label: `Bit #${p.seq} · ${p.name || '未命名窗口'}`,
                }))}
                onChange={(seq) => {
                  const found = bitInfo.profiles.find((p) => p.seq === seq)
                  if (found) {
                    shopForm.setFieldsValue({ bit_seq: found.seq, bit_name: found.name })
                  }
                }}
              />
            </Form.Item>
          )}
          <Row gutter={12}>
            <Col span={13}>
              <Form.Item
                name="platform"
                label="所属平台"
                rules={[{ required: true, message: '请选择平台' }]}
              >
                <Select
                  options={[
                    { value: 'pdd', label: '拼多多（pdd · 已适配）' },
                    { value: 'tmall', label: '天猫（tmall · 已适配）' },
                    { value: 'taobao', label: '淘宝（taobao · 已适配）' },
                    { value: 'douyin', label: '抖店 / 抖音（douyin · 已适配）' },
                    { value: 'jd', label: '京东（jd · 已适配）' },
                  ]}
                />
              </Form.Item>
            </Col>
            <Col span={11}>
              <Form.Item
                name="bit_seq"
                label="Bit 浏览器编号"
                rules={[{ required: true, message: '请填写浏览器编号' }]}
              >
                <InputNumber min={1} style={{ width: '100%' }} placeholder="如 3 / 4 / 5" />
              </Form.Item>
            </Col>
          </Row>

          <Form.Item
            name="name"
            label="店铺名称（须与平台商家后台显示一致）"
            rules={[{ required: true, message: '请输入店铺名称' }]}
          >
            <Input placeholder="例如：示例品牌官方旗舰店" />
          </Form.Item>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item
                name="shop_key"
                label="店铺唯一键 (shop_key)"
                rules={[{ required: true, message: '请输入唯一键，如 tmall:shop02' }]}
              >
                <Input
                  disabled={Boolean(editingShop)}
                  placeholder="如 tmall:shop02"
                  onChange={() => setShopKeyTouched(true)}
                />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="shop_id" label="官方店铺 ID（可选）">
                <Input placeholder="拼多多 / 抖店填写店号" />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="team" label="所属运营组">
                <Input placeholder="默认组 / 华东一组" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="bit_name" label="Bit 窗口名称（可选核对）">
                <Input placeholder="如 拼多多 / 淘宝 / 抖音" />
              </Form.Item>
            </Col>
          </Row>

          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="enabled" label="启用每日店铺日报采集" valuePropName="checked">
                <Switch checkedChildren="已启用" unCheckedChildren="已停用" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="chat_enabled" label="采集客服会话（质检）" valuePropName="checked">
                <Switch checkedChildren="采会话" unCheckedChildren="不采集" />
              </Form.Item>
            </Col>
          </Row>

          <Divider orientation="left" plain>
            本地自动重登凭据（仅存本机 0600 文件）
          </Divider>

          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 14 }}
            message="登录失效时仅尝试一次标准账密登录；遇到滑块、短信或扫码验证立即停下提示人工。"
          />

          <Form.Item name="account" label="登录账号 / 手机号">
            <Input placeholder="留空表示保持当前已保存账号" />
          </Form.Item>

          <Form.Item
            name="password"
            label="登录密码"
            extra={
              editingShop && state?.secrets_masked.credentials?.[editingShop.credential_ref]?.has_password
                ? `当前已绑定 ${state.secrets_masked.credentials[editingShop.credential_ref].account_masked}，留空不修改`
                : '绝不上传服务器、不写入日志'
            }
          >
            <Input.Password placeholder="留空表示保持当前已保存密码" />
          </Form.Item>
        </Form>
      </Drawer>
    </Layout>
  )
}
