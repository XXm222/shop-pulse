import { useEffect, useRef } from 'react'
import * as ec from 'echarts/core'
import { LineChart, BarChart, PieChart, ScatterChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, MarkLineComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
ec.use([LineChart, BarChart, PieChart, ScatterChart, GridComponent, TooltipComponent, MarkLineComponent, SVGRenderer])
type ChartProps = {
  option: ec.EChartsCoreOption
  label: string
  pick?: (index: number) => void
  cls?: string
}
export function Chart({ option, label, pick, cls }: ChartProps) {
  const ref = useRef<HTMLDivElement>(null),
    instance = useRef<ec.ECharts | undefined>(undefined),
    cb = useRef(pick)
  const latest = useRef(option)
  latest.current = option
  const previous = useRef('')
  function draw(chart: ReturnType<typeof ec.init>, value: ec.EChartsCoreOption) {
    // A parent render (for example opening details) should not restart a chart.
    const signature = JSON.stringify(value, (_k, v) => (typeof v === 'function' ? String(v) : v))
    if (signature === previous.current) return
    const initial = !previous.current
    previous.current = signature
    const motion = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    chart.setOption(
      {
        ...value,
        animation: motion,
        animationEasing: 'cubicOut',
        animationEasingUpdate: 'cubicOut',
        animationDuration: cls === 'spark' ? 360 : 610,
        animationDelay: initial ? 90 : 0,
        animationDurationUpdate: 310,
      },
      initial ? { notMerge: true } : { replaceMerge: ['series'] },
    )
  }
  useEffect(() => {
    const el = ref.current!
    const observer = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return
      if (instance.current) {
        instance.current.resize()
        return
      }
      const chart = ec.init(el, undefined, { renderer: 'svg' })
      instance.current = chart
      chart.on('click', (p) => cb.current?.(p.dataIndex))
      draw(chart, latest.current)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      instance.current?.dispose()
      instance.current = undefined
      previous.current = ''
    }
  }, [])
  useEffect(() => {
    if (instance.current) draw(instance.current, option)
  }, [option])
  return (
    <div className={'ec ' + (cls || '')}>
      <div ref={ref} role="img" aria-label={label} />
    </div>
  )
}
const tip = {
  confine: true,
  renderMode: 'richText',
  trigger: 'axis',
  backgroundColor: '#17323c',
  textStyle: { color: '#fff', fontSize: 12 },
  transitionDuration: 0,
}
export const colors = ['#067d7a', '#4585c5', '#c47f24', '#936ba3', '#667f91', '#c65e43']
export function Trend({
  series,
  dates = [],
  mini = false,
  small = false,
  cls,
  day,
}: {
  series: { name: string; data: number[]; color?: string }[]
  dates?: string[]
  mini?: boolean
  small?: boolean
  cls?: string
  day: string
}) {
  const len = series[0]?.data.length || 0
  const evidence = cls === 'evidencePlot'
  const labels = dates.length
    ? dates
    : Array.from({ length: len }, (_, i) =>
        new Date(Date.parse(day) - (len - i - 1) * 86400000)
          .toISOString()
          .slice(5, 10)
          .replace('-', '/'),
      )
  return (
    <Chart
      cls={cls}
      label={series.map((s) => s.name).join(' / ')}
      option={{
        grid: mini
          ? { left: 3, top: 4, bottom: 4, right: 4 }
          : evidence
            ? { left: 54, right: 37, top: 35, bottom: 30 }
            : { left: small ? 7 : 49, right: small ? 9 : 19, top: 11, bottom: 21 },
        tooltip: mini ? { show: false } : tip,
        xAxis: {
          show: !mini,
          type: 'category',
          boundaryGap: evidence,
          data: labels,
          axisLine: { lineStyle: { color: '#d5e1e5' } },
          axisTick: { show: false },
          axisLabel: {
            fontSize: evidence ? 12 : 10,
            interval: small ? 2 : len > 10 ? 5 : 0,
            showMaxLabel: true,
            hideOverlap: true,
          },
        },
        yAxis: {
          show: !mini,
          type: 'value',
          scale: mini || small || evidence,
          axisLabel: {
            show: !small,
            fontSize: evidence ? 12 : 10,
            formatter: (n: number) => (n >= 10000 ? n / 10000 + '万' : n.toLocaleString()),
          },
          splitNumber: evidence ? 4 : 3,
          splitLine: { lineStyle: { type: 'dashed', color: '#dfe9ee' } },
        },
        series: series.map((s, i) => ({
          name: s.name,
          type: 'line',
          data: s.data,
          symbol: 'circle',
          showSymbol: len < 15,
          symbolSize: mini
            ? (_: number, info: { dataIndex: number }) => (info.dataIndex === len - 1 ? 4 : 0)
            : 5,
          lineStyle: { width: mini ? 1.8 : 2.4 },
          areaStyle: evidence
            ? {
                color: new ec.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: 'rgba(55,141,175,.2)' },
                  { offset: 1, color: 'rgba(55,141,175,.015)' },
                ]),
              }
            : small
              ? { opacity: 0.08 }
              : undefined,
          label:
            evidence && len <= 10
              ? {
                  show: true,
                  position: 'top',
                  distance: 9,
                  color: '#335978',
                  fontWeight: 600,
                  fontSize: 12,
                  formatter: (p: { value: number }) => p.value.toFixed(2),
                }
              : undefined,
          itemStyle: { color: s.color || colors[i] },
        })),
      }}
    />
  )
}
export function Ring({
  values,
  center,
  caption,
  pick,
}: {
  values: { name: string; value: number; color: string }[]
  center: string
  caption: string
  pick: (index: number) => void
}) {
  return (
    <div className="circlebox">
      <Chart
        label={caption}
        pick={pick}
        cls="wheel"
        option={{
          tooltip: { ...tip, trigger: 'item', formatter: '{b}  {c}  ({d}%)' },
          series: [
            {
              type: 'pie',
              radius: ['68%', '94%'],
              label: { show: false },
              stillShowZeroSum: false,
              emphasis: { scaleSize: 2 },
              itemStyle: { borderWidth: 1.5, borderColor: '#fff' },
              data: values.map((x) => ({ ...x, itemStyle: { color: x.color } })),
            },
          ],
        }}
      />
      <div className="centerTxt">
        <b>{center}</b>
        <span>{caption}</span>
      </div>
    </div>
  )
}
export function Bar({ amount, color = '#d38052' }: { amount: number; color?: string }) {
  return (
    <Chart
      label={amount.toFixed(1) + '%'}
      cls="track"
      option={{
        grid: { left: 0, right: 0, top: 0, bottom: 0 },
        xAxis: { show: false, min: 0, max: 100 },
        yAxis: { type: 'category', show: false, data: [''] },
        series: [
          {
            type: 'bar',
            barWidth: '100%',
            silent: true,
            data: [amount],
            itemStyle: { color, borderRadius: 2 },
          },
        ],
      }}
    />
  )
}
