import { useNavigate } from 'react-router-dom'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { App, Button, Drawer, Empty, Input, Pagination, Result, Select, Popover } from 'antd'
import {
  ArrowUpRight,
  ChevronRight,
  RefreshCw,
  Search,
  BookOpen,
  SlidersHorizontal,
  Info,
  Armchair,
  Bath,
  PawPrint,
  Layers,
} from 'lucide-react'
import { readCsrfToken, redirectToLogin, useAuth } from './auth'
import { BoardSkeleton } from './BoardLoading'
import { Chart } from './Charts'
import { Seg } from './ui'
import './industryIntel.css'

import {
  day,
  num,
  pct,
  st,
  kinds,
  themes,
  days,
  plus,
  periodRows,
  prepare,
  overview,
  highlights,
  examples,
  matrix,
  type Archive,
  type Item,
} from './intelModel'
const teal = '#00877e',
  blue = '#5386cc',
  deep = '#172c3a',
  pink = '#d46c51'
const tone = [teal, blue, '#efac50', '#8c79c0', '#66b6ba', '#c5d4de']
const endpoint = '/api/industry/intelligence'
const common = new Set(
  '不会 不用 就是 真的 东西 这个 可以 一直 好像 商品 还有 然后 一些 比较 不是 非常 因为 没有 觉得 时候 已经 但是 我们 自己 还是 一个 到了 他们 已经 with your have they this from very that about just would also only them some when much more even after really were will what well their other been like there these which into than good first little just great easy'.split(
    ' ',
  ),
)
function rank(rows: Item[], field: 'line' | 'source' | 'pains' | 'words', english = false) {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const labels = row[field]
    for (const word of typeof labels === 'string' ? [labels] : labels) {
      if (
        field === 'words' &&
        (common.has(word) || !(english ? /^[a-z]{4,}$/ : /[\u4e00-\u9fff]/).test(word))
      )
        continue
      counts.set(word, (counts.get(word) || 0) + 1)
    }
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'),
  )
}
async function request(sync = false, signal?: AbortSignal) {
  const r = await fetch(endpoint + (sync ? '/sync' : ''), {
    signal,
    cache: 'no-store',
    method: sync ? 'POST' : 'GET',
    headers: sync ? { 'X-CSRFToken': readCsrfToken('industry_monitor') } : {},
  })
  if (r.status === 401) redirectToLogin()
  if (!r.ok) throw Error((await r.json().catch(() => ({}))).detail || '行业情报读取失败')
  return r.json()
}
export default function IndustryIntel() {
  const { user, config } = useAuth()
  const navigate = useNavigate()
  const { message } = App.useApp()
  const [data, setData] = useState<Archive>()
  const [error, fail] = useState('')
  const [busy, working] = useState(false)
  const [revision, reload] = useState(0)
  useEffect(() => {
    const c = new AbortController()
    fail('')
    request(false, c.signal)
      .then((result) => {
        if (!c.signal.aborted) setData(result)
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
    return () => c.abort()
  }, [revision])
  async function sync() {
    working(true)
    try {
      const result = await request(true)
      setData(await request())
      fail('')
      message.success('已同步 ' + num(result.count) + ' 条公开资料')
    } catch (e) {
      message.error(e instanceof Error ? e.message : '同步失败')
    } finally {
      working(false)
    }
  }
  const action =
    user?.role === 'admin' || (config != null && !config.auth_enabled) ? (
      <>
        <Button onClick={() => navigate('/industry?view=history&source=intel')}>采集管理</Button>
        <Button loading={busy} icon={<RefreshCw size={14} />} onClick={sync}>
          同步情报
        </Button>
      </>
    ) : null
  if (error && !data)
    return (
      <Result
        status="warning"
        title={error}
        extra={
          <>
            <Button onClick={() => reload((v) => v + 1)}>重试</Button> {action}
          </>
        }
      />
    )
  if (!data) return <BoardSkeleton industry />
  return <IntelBoard key={data.asOf} data={data} action={action} />
}

function Spark({ d, c }: { d: number[]; c: string }) {
  const min = Math.min(...d),
    max = Math.max(...d),
    p = d.map((x, i) => [
      d.length === 1 ? 92 : (i * 91) / (d.length - 1) + 1,
      32 - ((x - min) / Math.max(1, max - min)) * 25,
    ])
  return (
    <svg viewBox="0 0 96 40" className="viSpark" aria-hidden="true">
      <defs>
        <linearGradient id={'g' + c.slice(1)} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor={c} stopOpacity=".22" />
          <stop offset="1" stopColor={c} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={'1,39 ' + p.join(' ') + ' 92,39'} fill={'url(#g' + c.slice(1) + ')'} />
      <polyline fill="none" stroke={c} points={p.join(' ')} strokeWidth="1.85" strokeLinejoin="round" />
      <circle cx={92} cy={p.at(-1)![1]} r="2.6" fill={c} />
    </svg>
  )
}

type Node = React.ReactNode
function Btn({ children, fn }: { children: Node; fn: () => void }) {
  return (
    <button className="more" onClick={fn}>
      {children}
      <ChevronRight size={14} />
    </button>
  )
}
function Box({
  title,
  extra,
  children,
  cls = '',
  subtitle,
}: {
  title: string
  extra?: Node
  children: Node
  cls?: string
  subtitle?: string
}) {
  return (
    <section className={cls}>
      <div className="hd">
        <h2>{title}</h2>
        {subtitle && <small>{subtitle}</small>}
        <i />
        {extra}
      </div>
      {children}
    </section>
  )
}
type Detail = { title: string; rows: Item[]; tab?: number }
function Evidence({ detail }: { detail: Detail }) {
  const [q, setQuery] = useState(''),
    [page, go] = useState(1),
    [tab, choose] = useState(detail.tab || 0)
  const [filter, setFilter] = useState<{ field: 'words' | 'source' | 'pains'; word: string }>()
  const normalized = q.trim().toLowerCase()
  const items = useMemo(
    () =>
      detail.rows.filter(
        (r) =>
          (!filter ||
            (filter.field === 'source'
              ? r.source === filter.word
              : r[filter.field].includes(filter.word))) &&
          (!normalized ||
            [r.text, r.title, r.line, r.site, r.source, ...r.pains, ...r.themes]
              .join(' ')
              .toLowerCase()
              .includes(normalized)),
      ),
    [normalized, detail, filter],
  )
  const field = tab === 3 ? 'source' : tab === 4 ? 'pains' : 'words'
  const ranked = useMemo(
    () =>
      tab
        ? rank(detail.rows, field, tab === 2).filter((r) => r.name.toLowerCase().includes(normalized))
        : [],
    [detail, normalized, field, tab],
  )
  const total = tab ? ranked.length : items.length,
    size = tab ? 12 : 8
  function reset() {
    go(1)
    setQuery('')
    setFilter(undefined)
  }
  return (
    <div className="viEvidence">
      <div className="viSelector">
        <Seg
          labels={['原文', '中文热词', '英文热词', '来源网站', '痛点标签']}
          value={tab}
          set={(i) => {
            reset()
            choose(i)
          }}
        />
        {filter && (
          <Button size="small" onClick={reset}>
            {filter.word} ×
          </Button>
        )}
      </div>
      <Input
        allowClear
        prefix={<Search size={16} />}
        value={q}
        placeholder={tab ? '搜索当前列表' : '搜索原文、主题、产品线或来源'}
        onChange={(e) => {
          setQuery(e.target.value)
          go(1)
        }}
      />
      <div className="viMatches" key={page + ':' + tab + ':' + q + ':' + filter?.word}>
        {tab
          ? ranked.slice((page - 1) * size, page * size).map((r) => (
              <button
                key={r.name}
                onClick={() => {
                  reset()
                  choose(0)
                  setFilter({ field, word: r.name })
                }}
              >
                <span>{r.name}</span>
                <div>
                  <i style={{ width: (r.count / ranked[0].count) * 100 + '%' }} />
                </div>
                <b>{num(r.count)} 条</b>
                <ChevronRight size={15} />
              </button>
            ))
          : items.slice((page - 1) * size, page * size).map((r, i) => (
              <article key={i}>
                <div>
                  <b>
                    {r.line} · {kinds[r.kind]}
                  </b>
                  　{r.source}　{r.dates.join('、')}
                </div>
                {r.title && r.title !== r.text && <h4>{r.title}</h4>}
                <p>{r.text}</p>
                <div className="viTags">
                  {r.pains.map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                  {r.themes.map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                  {/^https?:\/\//i.test(r.url) && (
                    <a target="_blank" rel="noopener noreferrer" href={r.url}>
                      查看原始网页 <ArrowUpRight size={14} />
                    </a>
                  )}
                </div>
              </article>
            ))}
        {!total && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前范围没有匹配资料" />}
      </div>
      <Pagination
        size="small"
        total={total}
        showTotal={(v) => '共 ' + num(v) + ' 条'}
        pageSize={size}
        showSizeChanger={false}
        current={page}
        onChange={go}
      />
    </div>
  )
}

function Notes({ asOf }: { asOf: string }) {
  return (
    <div className="viNotes">
      <h3>资料范围</h3>
      <p>
        研发资料库 {asOf} 快照，保留近 90
        天公开资料。按产品线、来源、记录标识和类型去重。日期取归档日，趋势逐日统计，期间总量跨日去重。归档量仅反映当前收录范围。
      </p>
      <h3>关注主题</h3>
      <p>
        通过中英文关键词匹配原文。同一条原文中的同一主题只计一次，允许一条原文涉及多个主题。正面、负面描述都会计入。点击色块可以查看原文。
      </p>
      <h3>本期重点</h3>
      <p>
        跨产品线时优先展示有至少 3
        条反馈提及的充气家具密封、洗浴用品收纳和宠物用品舒适度。其余按提及条数补足。选定产品线后按提及条数排序。核对建议仅供参考。
      </p>
      <h3>提及率差异</h3>
      <p>
        用户反馈中提及主题的条数除以反馈总数，减去竞品资料中提及主题的条数除以竞品资料总数。差值用未舍入的比例计算，单位为百分点。任一方无样本时不计算差异。
      </p>
      <h3>痛点与来源</h3>
      <p>
        痛点只统计研发平台已标注的用户反馈。顶部小图展示所选周期内最近 14 天的每日记录数，选择近 7
        天时展示 7 天。反馈来源按品牌合并地区站点，其他网站按域名展示。
      </p>
    </div>
  )
}
function IntelBoard({ data, action }: { data: Archive; action: Node }) {
  const [line, L] = useState(''),
    [period, P] = useState(2),
    [len, T] = useState(1),
    [unit, U] = useState(0),
    [list, show] = useState<Detail>(),
    [mode, M] = useState(0),
    [tab, B] = useState(0)
  const [notes, explain] = useState(false),
    [source, chooseSource] = useState('')
  const cutoff = data.asOf.slice(0, 10)
  const [end, chooseEnd] = useState(cutoff)
  const rows = useMemo(() => prepare(data.rows), [data.rows])
  const lines = useMemo(() => rank(rows, 'line').map((r) => r.name), [rows])
  const sources = useMemo(
    () => rank(rows, 'source').map((r) => ({ value: r.name, label: r.name })),
    [rows],
  )
  const duration = [7, 14, 30, 90][period]
  const dates = useMemo(
    () =>
      Array.from({ length: duration }, (_, i) => plus(end, 1 - duration + i)).filter(
        (d) => d >= plus(cutoff, -89),
      ),
    [duration, end, cutoff],
  )
  const sample = useMemo(
    () => periodRows(rows, dates[0], end, line, source),
    [rows, dates, line, source, end],
  )
  const { feedback, competitors, news, tagged, comparable, diff, pieces, pain } = useMemo(
    () => overview(sample),
    [sample],
  )
  const maxGap = Math.max(...diff.map((x) => Math.abs(x.delta)), 1)
  const observations = useMemo(
    () => highlights(feedback, competitors, !!line),
    [feedback, competitors, line],
  )
  const voices = tab ? competitors : feedback
  const excerpts = useMemo(() => examples(voices), [voices])
  const articles = useMemo(() => examples(news, true), [news])
  const heatRows = mode ? competitors : feedback
  const { grid, peak } = useMemo(
    () => matrix(heatRows, !!line, dates, !!unit),
    [heatRows, line, dates, unit],
  )
  const inspect = (title: string, rows: Item[], tab = 0) => show({ title, rows, tab })
  const sparkDates = dates.slice(-14),
    chartDates = dates.slice(len ? -14 : -7)
  const metrics: [string, Item[], string, string][] = [
    [
      '情报总量',
      sample,
      teal,
      new Set(sample.map((x) => x.line)).size +
        ' 条产品线 · ' +
        new Set(sample.map((x) => x.source)).size +
        ' 个网站',
    ],
    ['用户反馈', feedback, blue, '占全部情报 ' + pct(feedback.length, sample.length)],
    ['竞品资料', competitors, '#6475c5', '占全部情报 ' + pct(competitors.length, sample.length)],
    ['行业动态', news, '#c38436', new Set(news.map((x) => x.source)).size + ' 个来源网站'],
    ['已标注痛点的反馈', tagged, pink, '涉及 ' + pain.length + ' 类痛点'],
  ]
  const reset = () => {
    L('')
    P(2)
    T(1)
    chooseEnd(cutoff)
    chooseSource('')
  }
  const filterPanel = (
    <div className="viFilters">
      <label>截止归档日</label>
      <Select
        aria-label="截止归档日"
        value={end}
        options={Array.from({ length: 90 }, (_, i) => ({ value: plus(cutoff, -i) }))}
        onChange={chooseEnd}
      />
      <label>来源网站</label>
      <Select
        showSearch
        aria-label="来源网站"
        value={source}
        options={[{ value: '', label: '全部来源' }, ...sources]}
        onChange={chooseSource}
      />
      <Button onClick={reset}>重置全部筛选</Button>
    </div>
  )
  const hasFilters = source || end !== cutoff
  return (
    <div className="workspace intelBoard">
      <div className="viToolbar">
        <h1>行业情报</h1>
        {hasFilters ? (
          <button className="viReset" onClick={reset} title="清除筛选">
            {source || '截至 ' + day(end)} ×
          </button>
        ) : (
          <span title={data.asOf}>
            更新于 {day(cutoff)} {data.asOf.slice(11, 16)}
          </span>
        )}
        <i />
        <Seg labels={['近 7 天', '近 14 天', '近 30 天', '近 90 天']} value={period} set={P} />
        <Select
          className="viLine"
          aria-label="产品线"
          value={line}
          options={[
            { value: '', label: '全部产品线' },
            ...lines.map((value) => ({ value, label: value })),
          ]}
          onChange={L}
        />
        <Popover trigger="click" placement="bottomRight" content={filterPanel}>
          <Button
            aria-label="日期及来源筛选"
            title="日期及来源筛选"
            icon={<SlidersHorizontal size={15} />}
          />
        </Popover>
        {action}
        <Button onClick={() => explain(true)} icon={<BookOpen size={15} />}>
          统计口径
        </Button>
        <Button type="primary" icon={<Search size={15} />} onClick={() => inspect('情报原文', sample)}>
          检索原文
        </Button>
      </div>
      <section className="viMetrics">
        {metrics.map(([label, a, color, note], idx) => (
          <button key={label} onClick={() => inspect(label, a)}>
            <div className="kt">
              {label}
              <ChevronRight size={12} />
            </div>
            <b style={{ color: idx === 0 ? teal : idx === 4 ? pink : deep }}>
              {num(a.length)} <em>条</em>
            </b>
            <small>{note}</small>
            <Spark d={days(a, sparkDates)} c={color} />
          </button>
        ))}
      </section>
      {!sample.length ? (
        <div className="viEmpty">
          <Empty description="当前范围暂无归档资料">
            <Button onClick={reset}>重置筛选</Button>
          </Empty>
        </div>
      ) : (
        <>
          <div className="upper">
            <Box
              title="本期重点"
              cls="viFocus"
              extra={<Btn fn={() => inspect('用户反馈', feedback)}>核对原文</Btn>}
            >
              {observations.map(({ line, topic, all, hits, note }, i) => {
                const Icon =
                  (
                    { 充气家具: Armchair, 洗浴用品: Bath, 宠物用品: PawPrint } as Record<
                      string,
                      typeof Layers
                    >
                  )[line] || Layers
                return (
                  <button
                    className="ins"
                    key={line + topic}
                    onClick={() => inspect(line + ' · ' + topic, hits)}
                  >
                    <span className={'signal s' + i}>
                      <Icon size={18} />
                    </span>
                    <div>
                      <strong>
                        {line} · {topic}
                      </strong>
                      <p>
                        {hits.length} / {all.length} 条反馈提及，占 <b>{pct(hits.length, all.length)}</b>
                      </p>
                      <small>{note}</small>
                    </div>
                    <i />
                    <ChevronRight size={15} />
                  </button>
                )
              })}
              {!observations.length && <small className="viBlank">当前反馈未匹配关注主题</small>}
            </Box>
            <Box
              title="归档趋势"
              extra={
                dates.length > 7 ? (
                  <Seg labels={['7 天', '14 天']} value={len} set={T} />
                ) : (
                  <small>近 {dates.length} 天</small>
                )
              }
              cls="trend"
            >
              <div className="viLegend">
                <span>
                  <u style={{ background: teal }} />
                  用户反馈
                </span>
                <span>
                  <u style={{ background: blue }} />
                  竞品资料
                </span>
                <span>
                  <u style={{ background: '#efb469' }} />
                  行业动态
                </span>
                <i />
                单位 · 条
              </div>
              <Chart
                cls="plot"
                label="用户反馈、竞品资料和行业动态归档趋势"
                pick={(i) =>
                  inspect(
                    chartDates[i] + ' 归档',
                    sample.filter((x) => x.dates.includes(chartDates[i])),
                  )
                }
                option={{
                  grid: { top: 15, left: 34, right: 18, bottom: 29 },
                  tooltip: { trigger: 'axis', renderMode: 'richText', confine: true },
                  xAxis: {
                    type: 'category',
                    data: chartDates.map(day),
                    axisLine: { lineStyle: { color: '#dce4ec' } },
                    axisTick: { show: false },
                    axisLabel: { color: '#627487', fontSize: 11.5, margin: 10 },
                  },
                  yAxis: {
                    type: 'value',
                    minInterval: 1,
                    splitNumber: 4,
                    axisLabel: { color: '#627487', fontSize: 11.5 },
                    splitLine: { lineStyle: { type: 'dashed', color: '#e4ebf1' } },
                  },
                  series: [feedback, competitors, news].map((x, i) => ({
                    name: ['用户反馈', '竞品资料', '行业动态'][i],
                    type: i === 2 ? 'bar' : 'line',
                    data: days(x, chartDates),
                    barWidth: '42%',
                    smooth: 0.23,
                    symbol: 'circle',
                    symbolSize: 5.5,
                    lineStyle: { width: 2.4 },
                    itemStyle: { color: [teal, blue, '#efb469'][i], borderRadius: 3 },
                    areaStyle: i
                      ? undefined
                      : {
                          color: {
                            type: 'linear',
                            x: 0,
                            y: 0,
                            x2: 0,
                            y2: 1,
                            colorStops: [
                              { offset: 0, color: '#00897b38' },
                              { offset: 1, color: '#00897b03' },
                            ],
                          },
                        },
                  })),
                }}
              />
            </Box>
            <Box
              title="用户反馈来源"
              extra={<Btn fn={() => inspect('用户反馈', feedback, 3)}>全部来源</Btn>}
            >
              {feedback.length ? (
                <div className="ringBody">
                  <div className="ring">
                    <Chart
                      cls="plot"
                      label="按来源网站汇总用户反馈"
                      pick={(i) => inspect(pieces[i][0] + ' · 用户反馈', pieces[i][1])}
                      option={{
                        color: tone,
                        tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
                        series: [
                          {
                            type: 'pie',
                            radius: ['67%', '90%'],
                            padAngle: 1.5,
                            itemStyle: { borderRadius: 2 },
                            label: { show: false },
                            data: pieces.map(([name, r]) => ({ name, value: r.length })),
                          },
                        ],
                      }}
                    />
                    <div>
                      <b>{num(feedback.length)}</b>
                      <small>反馈总量</small>
                    </div>
                  </div>
                  <div className="siteList">
                    {pieces.map(([k, a], i) => (
                      <button key={k} onClick={() => inspect(k + ' · 用户反馈', a)}>
                        <u style={{ background: tone[i] }} />
                        <span title={k}>{k}</span>
                        <i />
                        <b>{a.length}</b>
                        <small>{pct(a.length, feedback.length)}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <small className="viBlank">当前范围暂无用户反馈</small>
              )}
              <footer>按网站品牌合并各地区站点</footer>
            </Box>
          </div>
          <div className="middle">
            <Box
              title={line ? line + ' · 关注主题变化' : '产品线关注热力图'}
              cls="hot"
              extra={
                <>
                  <Seg labels={['用户反馈', '竞品资料']} value={mode} set={M} />
                  <Seg labels={['提及率', '条数']} value={unit} set={U} />
                </>
              }
            >
              {heatRows.length ? (
                <div
                  className="matrix"
                  style={{
                    gridTemplateRows: 'repeat(' + (Math.min(7, grid.length) + 1) + ',minmax(0,1fr))',
                  }}
                >
                  <span>{line ? '归档日期' : '产品线'}</span>
                  <span>样本</span>
                  {themes.map((t) => (
                    <span key={t}>{t}</span>
                  ))}
                  {grid.map(({ label, items, cells }) => (
                    <Fragment key={label}>
                      <button
                        title={line ? '查看该时段资料' : '查看该产品线'}
                        onClick={() => (line ? inspect(label + ' · ' + line, items) : L(label))}
                      >
                        {label}
                      </button>
                      <span className="count">{items.length}</span>
                      {cells.map(({ theme, hits, value }) => {
                        const z = value / peak
                        return (
                          <button
                            key={theme}
                            className="viTile"
                            disabled={!items.length}
                            title={label + ' · ' + theme + ' · ' + hits.length + ' 条'}
                            onClick={() => inspect(label + ' · ' + theme, hits)}
                            style={{
                              background: value
                                ? 'rgba(0,135,125,' + (0.055 + z * 0.92) + ')'
                                : '#f3f6f8',
                              color: z > 0.61 ? '#fff' : value ? '#114544' : '#7b8d99',
                            }}
                          >
                            {!items.length ? '—' : unit ? num(value) : value.toFixed(1) + '%'}
                          </button>
                        )
                      })}
                    </Fragment>
                  ))}
                </div>
              ) : (
                <small className="viBlank">当前范围没有{mode ? '竞品资料' : '用户反馈'}</small>
              )}
              <footer>
                按中英文关键词匹配，提及不等于投诉。
                <i />低 <s /> 高
              </footer>
            </Box>
            <Box
              title="用户与竞品提及率差异"
              cls="gaps"
              extra={
                <button aria-label="提及率口径" onClick={() => explain(true)}>
                  <Info size={15} />
                </button>
              }
            >
              <div className="glist">
                <div className="gline ghd">
                  <span>主题</span>
                  <span>用户反馈</span>
                  <span>竞品资料</span>
                  <span>提及率差值</span>
                  <span>百分点</span>
                </div>
                {diff.map(({ theme, user, product, delta }) => (
                  <button
                    key={theme}
                    className="gline"
                    onClick={() => inspect(theme + ' · 双方资料', [...user, ...product])}
                  >
                    <span>{theme}</span>
                    <span>{pct(user.length, feedback.length)}</span>
                    <span>{pct(product.length, competitors.length)}</span>
                    <div className="rail">
                      <u
                        style={{
                          width: (Math.abs(delta) / maxGap) * 48 + '%',
                          background: delta > 0 ? teal : blue,
                          [delta > 0 ? 'left' : 'right']: '50%',
                        }}
                      />
                    </div>
                    <b style={{ color: delta > 0 ? teal : delta < 0 ? '#416fad' : '#738494' }}>
                      {!comparable ? '—' : (delta > 0 ? '+' : '') + delta.toFixed(1)}
                    </b>
                  </button>
                ))}
              </div>
              <footer>
                <u style={{ background: blue }} />
                竞品提得更多
                <i />
                <u style={{ background: teal }} />
                用户提得更多
              </footer>
            </Box>
          </div>
          <div className="lower">
            <Box
              title="已标注痛点"
              extra={<Btn fn={() => inspect('已标注痛点', tagged, 4)}>全部 {pain.length} 类</Btn>}
            >
              <div className="pain">
                {pain.slice(0, 5).map(([k, a]) => {
                  const count = new Set(a.map((x) => x.line)).size
                  return (
                    <button key={k} onClick={() => inspect(k, a)}>
                      <span title={k}>{k}</span>
                      <div>
                        <u style={{ width: (a.length / pain[0][1].length) * 100 + '%' }} />
                      </div>
                      <b>{a.length} 条</b>
                      <small>{count === 1 ? a[0].line : count + ' 条产品线'}</small>
                    </button>
                  )
                })}
                {!pain.length && <small className="viBlank">当前范围暂无痛点标注</small>}
              </div>
              <footer>仅统计已标注的 {tagged.length} 条反馈，标签可重叠</footer>
            </Box>
            <Box
              title="情报原文"
              extra={
                <>
                  <Seg labels={['用户原声', '竞品资料']} value={tab} set={B} />
                  <Btn fn={() => inspect(tab ? '竞品资料' : '用户原声', voices)}>更多</Btn>
                </>
              }
            >
              <div className="orig">
                {excerpts.map((x, i) => (
                  <button key={i} onClick={() => inspect(x.line + ' · ' + x.site, [x])}>
                    <span className={x.pains.length ? 'tag warm' : 'tag'}>
                      {x.pains[0] || x.themes[0] || x.line}
                    </span>
                    <div>
                      <strong title={x.text}>{x.text}</strong>
                      <small>
                        {x.line}　·　{x.site}　·　{day(st(x))}
                      </small>
                    </div>
                    <ChevronRight size={14} />
                  </button>
                ))}
                {!excerpts.length && <small className="viBlank">当前范围暂无相关原文</small>}
              </div>
            </Box>
            <Box
              title="行业动态"
              subtitle="按归档日"
              extra={<Btn fn={() => inspect('行业动态', news)}>更多</Btn>}
            >
              <div className="orig news">
                {articles.map((x, i) => (
                  <button key={i} onClick={() => inspect('行业动态', [x])}>
                    <time>{day(st(x))}</time>
                    <div>
                      <strong title={x.title || x.text}>{x.title || x.text}</strong>
                      <small>
                        {x.line}　·　{x.site}
                      </small>
                    </div>
                    <ArrowUpRight size={14} />
                  </button>
                ))}
                {!articles.length && <small className="viBlank">当前范围暂无动态</small>}
              </div>
            </Box>
          </div>
        </>
      )}
      <Drawer
        open={!!list || notes}
        size="min(670px,94vw)"
        title={notes ? '统计口径' : list?.title}
        onClose={() => {
          show(undefined)
          explain(false)
        }}
        destroyOnHidden
      >
        {notes ? <Notes asOf={data.asOf} /> : list ? <Evidence detail={list} /> : null}
      </Drawer>
    </div>
  )
}
