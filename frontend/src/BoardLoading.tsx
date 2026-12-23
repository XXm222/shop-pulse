import { Button, Tooltip } from 'antd'
import { RotateCw } from 'lucide-react'
import './boardLoading.css'

export function LoadingStatus({ text }: { text: string }) {
  return (
    <span className="loadStatus" role="status" aria-live="polite">
      <span className="loadingPulse" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      {text}
    </span>
  )
}

export function Refresh({ busy, refresh }: { busy: boolean; refresh: () => void }) {
  return (
    <Tooltip title="重新读取当前数据，不启动采集">
      <Button
        aria-label="刷新看板"
        className="boardRefresh"
        disabled={busy}
        icon={<RotateCw size={15} />}
        onClick={refresh}
      />
    </Tooltip>
  )
}

const repeat = (n: number) => Array.from({ length: n }, (_, i) => i)
function SkeletonCard({ shape }: { shape: string }) {
  return (
    <div className={'ghostCard ghostSurface ghost-' + shape}>
      <div className="ghostHeader">
        <i />
        <i />
      </div>
      {shape === 'plot' ? (
        <svg viewBox="0 0 360 100" preserveAspectRatio="none" aria-hidden="true">
          <path fill="none" stroke="#edf1f4" strokeDasharray="5 4" d="M0 15H360 M0 48H360 M0 80H360" />
          <path fill="#f1f5f6" d="M0 69L60 45 120 59 180 30 240 43 300 14 360 22V100H0Z" />
          <path
            fill="none"
            stroke="#d4e5e6"
            strokeWidth="3"
            d="M0 69L60 45 120 59 180 30 240 43 300 14 360 22"
          />
        </svg>
      ) : shape === 'bars' ? (
        <div className="ghostBars">
          {[55, 92, 63, 37].map((v) => (
            <i key={v} style={{ height: v + '%' }} />
          ))}
        </div>
      ) : (
        <div className="ghostContent">
          {shape === 'ring' && <div className="ghostRing" />}
          <div className="ghostList">
            {repeat(shape === 'notes' ? 3 : 4).map((i) => (
              <div key={i}>
                <i />
                <i style={{ width: [52, 41, 58, 47][i] + '%' }} />
                <i />
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="ghostFoot">
        <i />
        <i />
      </div>
    </div>
  )
}
export function BoardSkeleton({
  industry = false,
  list = false,
}: {
  industry?: boolean
  list?: boolean
}) {
  const shapes = [
    ['notes', 'ring', 'list'],
    ['plot', 'list', 'list'],
    [industry ? 'bars' : 'list', 'list', 'list', 'notes'],
  ]
  if (list)
    return (
      <div aria-hidden="true" className="ghostSurface ghostSheet">
        {repeat(10).map((i) => (
          <i key={i} />
        ))}
      </div>
    )
  return (
    <>
      <div className="ghostKPIs ghostSurface" aria-hidden="true">
        {repeat(8).map((i) => (
          <div key={i}>
            <i />
            <i />
            <i />
          </div>
        ))}
      </div>
      {shapes.map((row, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={
            'ghostRow ' +
            (industry
              ? ['marketUpper', 'marketLower', 'marketExtra'][i]
              : ['screenRow commandRow', 'screenRow monitorRow', 'screenRow responseRow'][i])
          }
        >
          {row.map((shape, j) => (
            <SkeletonCard shape={shape} key={j} />
          ))}
        </div>
      ))}
      <div className="ghostBottom ghostSurface" aria-hidden="true">
        {repeat(6).map((i) => (
          <i key={i} />
        ))}
      </div>
    </>
  )
}
