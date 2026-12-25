import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Segmented } from 'antd'
export function More({ click, children }: { click: () => void; children: ReactNode }) {
  return (
    <button className="more" onClick={click}>
      {children}
      <ChevronRight size={14} />
    </button>
  )
}
export function Switch({ list, n, set }: { list: string[]; n: number; set: (n: number) => void }) {
  return (
    <Segmented
      size="small"
      value={n}
      options={list.map((label, value) => ({ value, label }))}
      onChange={set}
    />
  )
}
