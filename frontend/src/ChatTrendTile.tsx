import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Drawer } from 'antd'
import { Chart } from './Charts'
import { useDash, Logo, Tile, Seg } from './ui'
import {
  exampleTrend,
  readTrend,
  platformName,
  type ChatDay,
  type TrendData,
  type RiskCase,
} from './chatTrend'

const rateText = (value: number | null) => (value == null ? '—' : value.toFixed(1) + '%')
const md = (date: string) => date.slice(5).replace('-', '/')
const teal = '#138e89',
  orange = '#dc781f',
  red = '#d04435'
function trendOption(data: TrendData) {
  const { days, dates } = data
  const maxRate = Math.max(1, ...days.map((x) => x?.rate ?? 0))
  const step = Math.min(25, Math.ceil(maxRate / 4))
  const peak = Math.max(1, ...days.map((x) => x?.count || 0))
  const unit = 10 ** Math.floor(Math.log10(peak / 4))
  const countStep = Math.max(1, Math.ceil(peak / 4 / unit) * unit)
  return {
    grid: { left: 32, right: 34, top: 9, bottom: 19 },
    tooltip: {
      trigger: 'axis',
      renderMode: 'richText',
      confine: true,
      backgroundColor: '#19363e',
      textStyle: { color: '#fff', fontSize: 12 },
      padding: 8,
      transitionDuration: 0,
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(15,132,132,.07)' } },
      formatter: (args: { dataIndex: number }[]) => {
        const i = args[0]?.dataIndex
        if (i == null) return ''
        const d = days[i]
        if (!d) return dates[i] + '  暂无数据'
        return [
          d.day,
          '已质检 ' + d.count + ' 通    风险 ' + d.risks + ' 通 · ' + rateText(d.rate),
          'P0 ' + d.p0 + '    P1 ' + d.p1 + '    P2 ' + d.p2,
          '客服 ' +
            (d.staff === 15 && d.staffCapped ? '≥15' : d.staff) +
            ' 人    待复核 ' +
            d.pending +
            '    已整改 ' +
            d.resolved,
        ].join('\n')
      },
    },
    xAxis: {
      type: 'category',
      data: dates.map(md),
      axisLine: { lineStyle: { color: '#dbe3eb' } },
      axisTick: { show: false },
      axisLabel: { color: '#596879', fontSize: 10, interval: 0, margin: 6 },
    },
    yAxis: [
      {
        type: 'value',
        min: 0,
        max: countStep * 4,
        interval: countStep * 2,
        axisLabel: {
          fontSize: 10,
          margin: 4,
          color: '#607485',
          formatter: (v: number) => (v >= 1000 ? Number((v / 1000).toFixed(2)) + 'k' : String(v)),
        },
        splitLine: { lineStyle: { type: 'dashed', color: '#dde7eb' } },
      },
      {
        type: 'value',
        min: 0,
        max: step * 4,
        interval: step * 2,
        axisLabel: { fontSize: 10, margin: 4, color: '#9b612e', formatter: '{value}%' },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: '已质检会话',
        type: 'bar',
        barWidth: '42%',
        barMaxWidth: 28,
        data: days.map((x) => x?.count ?? null),
        itemStyle: { color: '#76bdb7', borderRadius: [3, 3, 0, 0] },
        emphasis: { itemStyle: { color: teal } },
      },
      {
        name: '风险率',
        type: 'line',
        symbol: 'circle',
        symbolSize: 6.5,
        connectNulls: false,
        yAxisIndex: 1,
        lineStyle: { width: 2.2, color: orange },
        itemStyle: { color: orange, borderColor: '#fff', borderWidth: 1.3 },
        data: days.map((x) =>
          x?.p0
            ? {
                value: x.rate,
                symbolSize: 9,
                itemStyle: { color: red, borderColor: '#fff', borderWidth: 1.6 },
              }
            : (x?.rate ?? null),
        ),
      },
    ],
  }
}

function breakdown(data: TrendData, agents: boolean) {
  const list = agents
    ? data.agents
        .slice(0, 4)
        .map((x) => ({
          name: x.agent_nick.split(':').pop() || x.agent_nick,
          ok: x.conversations - x.risk_count,
          risk: x.risk_count,
        }))
    : data.tags.slice(0, 5).map((x) => ({ name: x.tag, ok: 0, risk: x.count }))
  return {
    grid: { left: 95, right: 37, top: 2, bottom: 2 },
    tooltip: { trigger: 'axis', confine: true, renderMode: 'richText', axisPointer: { type: 'shadow' } },
    xAxis: { type: 'value', show: false },
    yAxis: {
      type: 'category',
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { fontSize: 11, width: 85, overflow: 'truncate', color: '#425567' },
      data: list.map((x) => x.name),
    },
    series: [
      ...(agents
        ? [
            {
              type: 'bar',
              stack: 'qty',
              name: '其他会话',
              data: list.map((x) => x.ok),
              barMaxWidth: 13,
              itemStyle: { color: '#83c7c0' },
            },
          ]
        : []),
      {
        type: 'bar',
        stack: 'qty',
        name: agents ? '风险' : '命中会话',
        data: list.map((x) => x.risk),
        barMaxWidth: 13,
        itemStyle: { color: agents ? orange : teal, borderRadius: [0, 3, 3, 0] },
        label: {
          show: true,
          position: 'right',
          fontSize: 11,
          color: '#293942',
          formatter: ({ dataIndex: i }: { dataIndex: number }) => String(list[i].ok + list[i].risk),
        },
      },
    ],
  }
}

export function ChatQcSummaryTile() {
  const { r } = useDash(),
    navigate = useNavigate(),
    [params] = useSearchParams()
  const demo = r.mode === 'demo'
  const platform = params.get('platform') || ''
  const [tab, setTab] = useState(0)
  const [load, setLoad] = useState<{ data?: TrendData | null; failed?: boolean }>({})
  const [preview, setPreview] = useState<RiskCase | ChatDay>()
  const [retry, reload] = useState(0)
  useEffect(() => {
    if (demo) return
    const c = new AbortController()
    setLoad({})
    readTrend(c.signal, platform, r.day)
      .then((data) => {
        if (!c.signal.aborted) setLoad({ data })
      })
      .catch(() => {
        if (!c.signal.aborted) setLoad({ failed: true })
      })
    return () => c.abort()
  }, [r, demo, platform, retry])
  const data = useMemo(
    () => (demo ? (r.shops.length ? exampleTrend(r) : null) : load.data),
    [demo, r, load],
  )
  const today = data?.days[6],
    previous = data?.days[5]
  const delta = today?.rate != null && previous?.rate != null ? today.rate - previous.rate : null
  const deltaText =
    delta == null
      ? '—'
      : Math.abs(delta) < 0.05
        ? '持平'
        : (delta > 0 ? '↑' : '↓') + Math.abs(delta).toFixed(1)
  function open(day?: string, issue?: RiskCase) {
    const qs = new URLSearchParams({ mode: r.mode })
    if (day) qs.set('day', day)
    if (issue) qs.set('session', issue.id)
    if (issue?.shop_key || data?.scope) qs.set('shop', issue?.shop_key || data?.scope || '')
    navigate('/chats?' + qs)
  }
  function pickDay(i: number) {
    const point = data?.days[i]
    if (!point) return
    if (demo) setPreview(point)
    else open(point.day)
  }
  const showCases = data?.issues || []
  const active = data?.days.filter((x) => x?.rate != null).length || 0
  const foot = data
    ? (demo ? '模拟 · ' : data.scope ? '' : '全店 · ') +
      md(data.dates[6]) +
      (today ? ' 已质检 ' + today.count + ' 通 · 风险 ' + today.risks + ' 通' : ' 暂无样本')
    : '客服质检'
  const legend = (
    <span className="chatLegend">
      <span>已质检会话</span>
      <span>风险率</span>
      {data?.days.some((x) => x?.p0) && <span>P0 严重</span>}
      <small>{active < 7 ? '近 7 日 · 有数据 ' + active + ' 天' : '近 7 日'}</small>
    </span>
  )
  return (
    <>
      <Tile
        cls="bossTile chatQcTile"
        title="客服回复质检"
        tools={<Seg labels={['质检趋势', '问题类型', '客服排行']} value={tab} set={setTab} />}
        foot={
          data && tab === 0 ? (
            <>
              <span className="chatFootSummary">{foot}</span>
              <span className="chatSmallLegend">{legend}</span>
            </>
          ) : (
            foot
          )
        }
        action={() => open(demo ? undefined : today?.day)}
        more="质检工作台"
      >
        {load.failed && !demo ? (
          <button className="emptyMsg" onClick={() => reload((v) => v + 1)}>
            读取失败，点击重试
          </button>
        ) : !data ? (
          <div className="emptyMsg">{data === null ? '暂无质检会话' : '正在加载质检数据…'}</div>
        ) : (
          <div className={'chatTileBody ' + (tab === 0 ? 'trend' : 'breakdown')}>
            <div className="phaseRibbon">
              <span>
                风险率 <b className={today?.risks ? 'badInk' : ''}>{rateText(today?.rate ?? null)}</b>
              </span>
              <span title="风险率较前一自然日的变化，单位为百分点">
                较前日{' '}
                <b className={delta == null ? '' : delta > 0 ? 'badInk' : delta < 0 ? 'goodInk' : ''}>
                  {deltaText}
                  {deltaText !== '持平' && delta != null ? ' 个百分点' : ''}
                </b>
              </span>
              <span title="P0 严重与 P1 高风险会话">
                高危{' '}
                <b className={today?.p0 || today?.p1 ? 'badInk' : ''}>
                  {today ? today.p0 + today.p1 : '—'}
                </b>
              </span>
              <span>
                待复核 <b>{today?.pending ?? '—'}</b>
              </span>
            </div>
            {tab === 0 ? (
              <>
                {legend}
                <Chart
                  key={JSON.stringify(data.days) + platform}
                  cls="chatPlot"
                  label="近7日已质检会话量与风险率"
                  option={trendOption(data)}
                  pick={pickDay}
                />
                <div className="chatIssueList">
                  {showCases.map((x) => (
                    <button
                      key={x.id}
                      className="chatIssueRow"
                      onClick={() => (demo ? setPreview(x) : open(today?.day, x))}
                      title={x.shop_name + ' · ' + (x.issue_tags?.[0] || x.summary || '')}
                    >
                      <Logo name={platformName(x.platform)} />
                      <b>{x.shop_name}</b>
                      <span className={'caseLevel ' + x.risk_level}>{x.risk_level}</span>
                      <span className="caseTag">{x.issue_tags?.[0] || x.summary}</span>
                      <span className="caseQuote">
                        {x.buyer_quote?.replace(/\b(?:\d{6}-\d{10,22}|\d{15,24})\b/g, '[订单号]') ||
                          '查看会话'}
                      </span>
                    </button>
                  ))}
                  {!showCases.length && (
                    <small>{today?.count ? '当日未发现风险会话' : '当日暂无已质检会话'}</small>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="bossBar">
                  {tab === 1
                    ? '按命中会话数排序 · 同一会话可命中多项'
                    : '按风险会话数排序 · 青色其他 / 橙色风险'}
                </div>
                {(tab === 1 ? data.tags : data.agents).length ? (
                  <Chart
                    key={'group' + tab + platform}
                    label={tab === 1 ? '高频问题' : '客服接待与风险'}
                    cls="chatPlot"
                    option={breakdown(data, tab === 2)}
                  />
                ) : (
                  <div className="emptyMsg">当日暂无记录</div>
                )}
              </>
            )}
          </div>
        )}
      </Tile>
      <Drawer
        title={preview && 'day' in preview ? '每日质检明细 · 模拟' : '风险会话原文 · 模拟'}
        open={!!preview}
        onClose={() => setPreview(undefined)}
        size={460}
      >
        {preview &&
          ('day' in preview ? (
            <>
              <h3>
                {preview.day}　风险率 {rateText(preview.rate)}
              </h3>
              <p>
                已质检 {preview.count} 通，风险会话 {preview.risks} 通。
              </p>
              <p>
                P0 严重 {preview.p0} 通，P1 高风险 {preview.p1} 通，P2 关注 {preview.p2} 通。
              </p>
              <p>
                接待客服 {preview.staff} 人，待复核 {preview.pending} 通，已整改 {preview.resolved} 通。
              </p>
            </>
          ) : (
            <>
              <h3>
                {preview.shop_name} · {preview.risk_level} {preview.summary}
              </h3>
              <p>买家</p>
              <blockquote style={{ margin: 0, padding: 16, background: '#fff5ee' }}>
                {preview.buyer_quote}
              </blockquote>
              <p>客服</p>
              <blockquote style={{ margin: 0, padding: 16, background: '#e8f6f5' }}>
                {preview.agent_quote || '当前记录未见后续回复'}
              </blockquote>
            </>
          ))}
      </Drawer>
    </>
  )
}
