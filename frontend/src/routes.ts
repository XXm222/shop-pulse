import { createContext } from 'react'
import {
  LayoutDashboard,
  PanelsTopLeft,
  Newspaper,
  ListOrdered,
  Library,
  Tags,
  History,
  MessagesSquare,
  Store,
  Package,
  Megaphone,
  RotateCcw,
  ListChecks,
  Database,
  Headphones,
} from 'lucide-react'
import type { View } from './model'

export const industryPages = [
  { view: '', title: '行业总览', icon: PanelsTopLeft },
  { view: 'intel', title: '行业情报', icon: Newspaper },
  { view: 'products', title: '竞品库', icon: Library },
  { view: 'positions', title: '搜索排名', icon: ListOrdered },
  { view: 'keywords', title: '关键词管理', icon: Tags },
  { view: 'history', title: '采集管理', icon: History },
]

export const industryPage = (view: string | null) =>
  industryPages.find((x) => x.view === view) ?? industryPages[0]

interface Section {
  path: string
  name: string
  heading: string
  icon: typeof Store
  tabs: Record<string, string>
}

export const sections: Section[] = [
  { path: '/', name: '总览', heading: '多店经营监控', icon: LayoutDashboard, tabs: { home: '总览' } },
  {
    path: '/reputation',
    name: '口碑',
    heading: '店铺口碑',
    icon: MessagesSquare,
    tabs: { reviews: '评价明细', scores: '评分异动' },
  },
  {
    path: '/stores',
    name: '店铺',
    heading: '店铺经营',
    icon: Store,
    tabs: { stores: '店铺对比', trend: '平台趋势', funnel: '流量与归因', profit: '净额与利润' },
  },
  {
    path: '/products',
    name: '商品',
    heading: '商品经营',
    icon: Package,
    tabs: { products: '商品分析', matrix: '跨平台同款' },
  },
  { path: '/ads', name: '推广', heading: '推广效率', icon: Megaphone, tabs: { ads: '推广明细' } },
  { path: '/refunds', name: '退款', heading: '退款分析', icon: RotateCcw, tabs: { refund: '退款明细' } },
  { path: '/chats', name: '客服', heading: '客服质检', icon: Headphones, tabs: { chats: '客服质检' } },
  {
    path: '/tasks',
    name: '待办',
    heading: '异常跟进',
    icon: ListChecks,
    tabs: { queue: '处理清单', streak: '持续恶化', diagnose: '经营诊断' },
  },
  {
    path: '/data',
    name: '数据',
    heading: '数据管理',
    icon: Database,
    tabs: { health: '采集状态', help: '统计口径' },
  },
]

export type Filters = { mode: string; platform: string; team: string; day?: string }

export function sectionOf(type: string) {
  return sections.find((s) => Object.hasOwn(s.tabs, type))
}

export function toPage(v: View, f: Filters) {
  const section = sectionOf(v.type)!
  const p = new URLSearchParams({ mode: f.mode })
  if (f.day) p.set('day', f.day)
  if (f.platform) p.set('platform', f.platform)
  const team = v.type === 'stores' && v.key ? String(v.key) : f.team
  if (team && f.mode === 'demo') p.set('team', team)
  if (v.type !== Object.keys(section.tabs)[0]) p.set('view', v.type)
  const tab = v.type === 'ads' && v.key != null ? Number(v.key) : v.tab
  if (tab != null && !(v.type === 'stores' && v.key)) p.set('tab', String(tab))
  if (v.key != null && v.key !== '' && ['queue', 'reviews', 'trend', 'health'].includes(v.type))
    p.set('filter', String(v.key))
  return section.path + '?' + p
}

export function parseLocation(path: string, search: string) {
  const p = new URLSearchParams(search)
  const section = sections.find((s) => s.path === (path.replace(/\/$/, '') || '/')) || sections[0]
  const mode = p.get('mode') === 'real' ? 'real' : 'demo'
  const rawDay = p.get('day') || ''
  const day = /^\d{4}-\d{2}-\d{2}$/.test(rawDay) ? rawDay : ''
  const filters = {
    mode,
    platform: p.get('platform') || '',
    team: mode === 'demo' ? p.get('team') || '' : '',
    day,
  }
  const asked = p.get('view') || ''
  const type = Object.hasOwn(section.tabs, asked) ? asked : Object.keys(section.tabs)[0]
  const max: Record<string, number> = {
    scores: 2,
    stores: 4,
    trend: 2,
    products: 4,
    matrix: 4,
    ads: 6,
    refund: 3,
    queue: 4,
    diagnose: 1,
  }
  const defaults: Record<string, number> = { queue: 4, refund: mode === 'real' ? 1 : 0 }
  const input = Number(p.get('tab'))
  const tab =
    p.has('tab') && Number.isInteger(input) && input >= (type === 'queue' ? -1 : 0) && input <= max[type]
      ? input
      : (defaults[type] ?? 0)
  const key =
    type === 'trend'
      ? mode === 'demo' && p.get('filter') === '30'
        ? 30
        : 7
      : ['reviews', 'health', 'queue'].includes(type)
        ? p.get('filter') || undefined
        : undefined
  return { section, filters, view: { type, tab, key }, params: p }
}

export const PageContext = createContext<null | {
  params: URLSearchParams
  change: (patch: Record<string, string>, replace?: boolean) => void
}>(null)
