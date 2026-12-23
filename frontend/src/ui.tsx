import { createContext, useContext, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Segmented } from 'antd'
import brand from './brand.json'
import type { Report, Go, Shop, Issue, Command, View } from './model'
export const Context = createContext<{
  r: Report
  go: Go
  show: (v: View) => void
  back: () => void
  update: (i: Issue, c: Command) => Promise<void>
}>(null!)
export const useDash = () => useContext(Context)
export function Logo({ name }: { name: string }) {
  return <img alt={name} src={brand[name as keyof typeof brand]} className="platform" />
}
export function Name({ s }: { s: Shop }) {
  return (
    <span className="shopname" title={s.name}>
      <Logo name={s.p} />
      {s.name}
    </span>
  )
}
export function Link({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button className="link" onClick={onClick}>
      {children}
      <ChevronRight size={14} />
    </button>
  )
}
export function Seg({
  labels,
  value,
  set,
}: {
  labels: string[]
  value: number
  set: (n: number) => void
}) {
  return (
    <Segmented
      size="small"
      value={value}
      options={labels.map((label, i) => ({ label, value: i }))}
      onChange={set}
    />
  )
}
export function Tile({
  cls,
  title,
  tools,
  children,
  foot,
  action,
  more = '明细',
}: {
  cls: string
  title: ReactNode
  tools?: ReactNode
  children: ReactNode
  foot?: ReactNode
  action?: () => void
  more?: string
}) {
  return (
    <section className={'tile ' + cls}>
      <div className="tilehead">
        <h2>{title}</h2>
        {tools}
      </div>
      {children}
      {(foot || action) && (
        <div className="miniFoot">
          <span className="truncate">{foot}</span>
          <div className="spacer" />
          {action && <Link onClick={action}>{more}</Link>}
        </div>
      )}
    </section>
  )
}
export function Change({
  value,
  unit = '%',
  digits = 1,
}: {
  value?: number | null
  unit?: string
  digits?: number
}) {
  return value == null ? (
    <span>—</span>
  ) : (
    <strong className={value < 0 ? 'badInk' : value > 0 ? 'goodInk' : ''}>
      {value === 0 ? '持平' : (value < 0 ? '↓ ' : '↑ ') + Math.abs(value).toFixed(digits) + unit}
    </strong>
  )
}
export const storeLabels = ['综合', '增长', '下滑', '流量', '分组']
export const adLabels = ['店铺', '商品', '无效', '下滑', '超预算', '低净投产', '成交成本']
export const refLabels = ['原因', '店铺', '商品', '异动']
export const productLabels = ['异常下滑', '增长机会', '流量转化', '核心贡献', '全部商品']
export const stageLabels = ['商品', '差评', '推广', '评分', '采集', '退款', '品质']
