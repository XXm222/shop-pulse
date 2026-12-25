import { useState, type ReactNode } from 'react'
import { Tooltip } from 'antd'
import {
  ChevronDown,
  MonitorDot,
  PanelLeftClose,
  PanelLeftOpen,
  TrendingUp,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { industryPages, sections, toPage, sectionOf, type Filters } from './routes'
import './sidebar.css'

export function FoldButton({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const label = expanded ? '收起导航' : '展开导航'
  const Icon = expanded ? PanelLeftClose : PanelLeftOpen
  return (
    <Tooltip title={label} placement="bottom" mouseEnterDelay={0.45}>
      <button
        className="foldButton"
        type="button"
        aria-label={label}
        aria-controls="businessNav"
        aria-expanded={expanded}
        onClick={toggle}
      >
        <Icon />
      </button>
    </Tooltip>
  )
}

function NavGroup({
  id,
  label,
  icon: Icon,
  storageKey,
  expanded,
  active,
  children,
}: {
  id: string
  label: string
  icon: typeof MonitorDot
  storageKey: string
  expanded: boolean
  active: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(storageKey) !== 'closed'
    } catch {
      return true
    }
  })
  function toggleGroup() {
    setOpen(!open)
    try {
      localStorage.setItem(storageKey, open ? 'closed' : 'open')
    } catch {
      /* Keep state in memory */
    }
  }
  return (
    <div className="navGroup">
      <Tooltip placement="right" title={expanded ? null : (open ? '收起' : '展开') + label}>
        <button
          type="button"
          aria-controls={id}
          aria-expanded={open}
          aria-label={label}
          className={'monitorToggle' + (!open && active ? ' selected' : '')}
          onClick={toggleGroup}
        >
          <Icon aria-hidden="true" />
          {expanded && <span>{label}</span>}
          <ChevronDown aria-hidden="true" className="groupChevron" />
        </button>
      </Tooltip>
      <div id={id} className="navChildren" hidden={!open}>
        {children}
      </div>
    </div>
  )
}

export function Sidebar({
  expanded,
  filters,
  type,
  industryView = '',
}: {
  expanded: boolean
  filters: Filters
  type: string
  industryView?: string
}) {
  const isIndustry = type === 'industry'
  const current = isIndustry ? '/industry' : (sectionOf(type)?.path ?? '/')
  function entry(to: string, label: string, Icon: typeof MonitorDot, selected: boolean) {
    return (
      <div key={to} className={'navLine' + (selected ? ' selected' : '')}>
        <Tooltip placement="right" title={expanded ? null : label} mouseEnterDelay={0.15}>
          <Link
            to={to}
            aria-label={label}
            aria-current={selected ? 'page' : undefined}
            className={'nav' + (selected ? ' active' : '')}
          >
            <Icon aria-hidden="true" />
            {expanded && <span>{label}</span>}
          </Link>
        </Tooltip>
      </div>
    )
  }
  const shopLink = ({ path, tabs, icon, heading }: (typeof sections)[number]) =>
    entry(
      toPage({ type: Object.keys(tabs)[0] }, filters),
      path === '/' ? '经营总览' : heading,
      icon,
      !isIndustry && current === path,
    )
  return (
    <aside id="businessNav" aria-label="业务导航">
      <NavGroup
        id="shopSections"
        label="店铺监控"
        icon={MonitorDot}
        storageKey="shop-pulse.group"
        expanded={expanded}
        active={!isIndustry && current !== '/data'}
      >
        {sections.filter((s) => s.path !== '/data').map(shopLink)}
      </NavGroup>
      <NavGroup
        id="industrySections"
        label="行业监控"
        icon={TrendingUp}
        storageKey="shop-pulse.industry"
        expanded={expanded}
        active={isIndustry}
      >
        {industryPages.map(({ view, title, icon }) =>
          entry(
            view ? '/industry?view=' + view : '/industry',
            title,
            icon,
            isIndustry && industryView === view,
          ),
        )}
      </NavGroup>
      <div className="navGroup">{sections.filter((s) => s.path === '/data').map(shopLink)}</div>
    </aside>
  )
}
