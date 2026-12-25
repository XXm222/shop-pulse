import { useState } from 'react'
import { Button } from 'antd'
import { ArrowUpRight, ChevronRight, ScanSearch } from 'lucide-react'
import type { DemoSnapshot, Open, Row } from './Industry'
import { Switch, More } from './IndustryControls'
import { Chart, Trend, colors } from './Charts'
import { Logo } from './ui'
import './industryDemo.css'

export const categoryOptions = [
  { value: 'bath', label: '泡澡桶' },
  { value: 'foot', label: '泡脚桶' },
  { value: 'baby', label: '儿童浴盆' },
]
type Props = { data: DemoSnapshot; open: Open }
type Item = [
  string,
  number,
  string,
  string,
  number,
  number,
  number,
  number | '新上榜',
  string,
  string,
  number,
  number,
]
const products = (d: DemoSnapshot) => d.tables['竞品清单'].rows as Item[]
const fmt = (n: number) => n.toLocaleString('en-US')
const percent = (n: number) => n.toFixed(1) + '%'
const growth = (now: number, last: number) => (now / last - 1) * 100
const move = (x: Item) => (typeof x[7] === 'number' ? x[7] - x[1] : 0)
const difference = (n: number) => (n >= 0 ? '+' : '') + percent(n)
const sum = (list: Row[], col: number) => list.reduce((s, r) => s + Number(r[col]), 0)
const group = (d: DemoSnapshot, kind: string) => {
  const a = d.tables['评价原文'].rows.filter((r) => r[2] === kind)
  return (kind === '不足' ? d.topics : d.selling)
    .map((name) => ({ name, rows: a.filter((x) => x[7] === name) }))
    .sort((a, b) => b.rows.length - a.rows.length)
}
const tone = ['#cc5942', '#eb9456', '#5c89b2', '#9ab4c4']
const lastDays = (d: DemoSnapshot, n: number) => d.tables['每日走势'].rows.slice(-n * d.platforms.length)
function TotalTrend({ data: d, open }: Props) {
  const [metric, setMetric] = useState(0),
    [days, setDays] = useState(0)
  const rows = lastDays(d, days ? 30 : 7)
  const series = d.platforms.map((p, i) => ({
    name: p,
    color: colors[i],
    data: rows.filter((x) => x[1] === p).map((x) => Number(x[metric + 3])),
  }))
  return (
    <section className="demoTrend">
      <div className="mHead">
        <h2>五平台走势</h2>
        <Switch list={['销量', '成交额']} n={metric} set={setMetric} />
        <Switch list={['7天', '30天']} n={days} set={setDays} />
      </div>
      <div className="trendKeys">
        {series.map((s) => (
          <button
            key={s.name}
            onClick={() =>
              open(
                '每日走势',
                undefined,
                rows.filter((r) => r[1] === s.name),
                s.name + ' · 每日走势',
              )
            }
          >
            <i style={{ background: s.color }} />
            {s.name}
          </button>
        ))}
      </div>
      <Trend cls="rankLine" series={series} day={d.day} />
      <div className="mFoot">
        <span>样本合计 · {metric ? '元' : '件'} · 覆盖随上榜变化</span>
        <More click={() => open('每日走势', undefined, rows)}>逐日明细</More>
      </div>
    </section>
  )
}
export function DemoItem({ data: d, open, row }: Props & { row: Row }) {
  const [period, setPeriod] = useState(0)
  const id = String(row[8]),
    history = d.history[id].slice(period ? -30 : -7)
  const sales = history.filter((v): v is number => v != null)
  const reviews = d.tables['评价原文'].rows.filter((r) => r[5] === id)
  return (
    <div className="demoDetail">
      <div>
        <b>{row[2]} · 模拟销量（件）</b>
        <Switch list={['近 7 天', '近 30 天']} n={period} set={setPeriod} />
        <Button size="small" onClick={() => open('评价原文', undefined, reviews, '关联模拟评价')}>
          {reviews.length} 条评价
        </Button>
      </div>
      {sales.length === 1 ? (
        <p>昨日首次上榜，无更早的销量记录。</p>
      ) : (
        <Trend day={d.day} cls="demoHistory" series={[{ name: '模拟销量', data: sales }]} />
      )}
    </div>
  )
}
function Ranking({ data: d, open }: Props) {
  const [n, set] = useState(0),
    [i, pick] = useState(0),
    platform = d.platforms[n]
  const rows = products(d).filter((x) => x[0] === platform)
  const selected = rows[i]
  const change = (x: Item) => {
    const last = d.history[x[8]].at(-2)
    return last ? growth(x[5], last) : null
  }
  const shift = change(selected)
  return (
    <section className="marketRank demoRank">
      <div className="mHead">
        <h2>竞品表现</h2>
        <Switch
          list={d.platforms}
          n={n}
          set={(v) => {
            set(v)
            pick(0)
          }}
        />
      </div>
      <div className="competitors">
        <div className="selectedProduct">
          <button onClick={() => open('竞品清单', selected)}>
            <Logo name={platform} />
            昨日销量
            <ArrowUpRight size={13} />
          </button>
          <strong>{fmt(selected[5])} 件</strong>
          <div>
            <span>较前日</span>
            <b className={shift == null ? '' : shift < 0 ? 'fall' : 'rise'}>
              {shift == null ? '新上榜' : difference(shift)}
            </b>
          </div>
          <div>
            <span>价格</span>
            <b>¥{selected[4]}</b>
          </div>
          <div>
            <span>成交额</span>
            <b>¥{fmt(selected[6])}</b>
          </div>
        </div>
        <div className="marketRows">
          {rows.slice(0, 4).map((x, j) => (
            <button
              key={x[8]}
              className={i === j ? 'chosen' : ''}
              title={x[2]}
              onClick={() => (i === j ? open('竞品清单', x) : pick(j))}
            >
              <span>{j + 1}</span>
              <div>
                <b>{x[2]}</b>
                <small>{x[3]}</small>
              </div>
              <strong>{x[5]} 件</strong>
            </button>
          ))}
        </div>
      </div>
      <div className="mFoot">
        <span>按昨日销量排序</span>
        <More click={() => open('竞品清单', selected)}>单品走势</More>
        <More click={() => open('竞品清单', undefined, rows, platform + ' · 竞品榜')}>全部 20 款</More>
      </div>
    </section>
  )
}
function Reputation({ data: d, open }: Props) {
  const [n, set] = useState(0),
    kind = n ? '好评' : '不足',
    points = group(d, kind)
  const all = d.tables['评价原文'].rows.filter((x) => x[2] === kind)
  const pick = (i: number) => open('评价原文', undefined, points[i].rows, points[i].name + ' · ' + kind)
  const palette = n ? ['#127f79', '#5bafa6', '#6495c1', '#d1b066'] : tone
  return (
    <section className="marketReviews">
      <div className="mHead">
        <h2>竞品口碑</h2>
        <Switch list={['不足', '卖点']} n={n} set={set} />
      </div>
      <div className="mSub">
        五平台 · {all.length} 条{kind}反馈 · 每条计一个主因
      </div>
      <div className="feedbackBody">
        <div className="feedbackRing">
          <Chart
            cls="industryRing"
            label="评价原因分布"
            pick={pick}
            option={{
              color: palette,
              tooltip: {
                trigger: 'item',
                renderMode: 'richText',
                confine: true,
                formatter: '{b} · {c} 条',
              },
              series: [
                {
                  type: 'pie',
                  label: { show: false },
                  radius: ['70%', '94%'],
                  itemStyle: { borderColor: '#fff', borderWidth: 2 },
                  data: points.map((p) => ({ name: p.name, value: p.rows.length })),
                },
              ],
            }}
          />
          <div>
            <b>{Math.round((points[0].rows.length * 100) / all.length)}%</b>
            <small>{points[0].name}占比</small>
          </div>
        </div>
        <div className="mentions">
          {points.map((p, i) => (
            <button key={p.name} onClick={() => pick(i)}>
              <i style={{ background: palette[i] }} />
              <span>{p.name}</span>
              <b>{p.rows.length} 条</b>
              <small>{Math.round((100 * p.rows.length) / all.length)}%</small>
            </button>
          ))}
        </div>
      </div>
      <div className="mFoot">
        <span>按模拟评价分组</span>
        <More click={() => open('评价原文', undefined, all, kind + '反馈')}>查看原文</More>
      </div>
    </section>
  )
}
function Movers({ data: d, open }: Props) {
  const [n, set] = useState(0),
    list = products(d)
  const groups = [
    list.filter((x) => move(x) > 0).sort((a, b) => move(b) - move(a)),
    list.filter((x) => move(x) < 0).sort((a, b) => move(a) - move(b)),
    list.filter((x) => x[7] === '新上榜'),
  ]
  const labels = ['上升', '下降', '新上榜']
  return (
    <section className="movers">
      <div className="mHead">
        <h2>商品排名异动</h2>
        <Switch list={labels} n={n} set={set} />
      </div>
      <div className="moveStats">
        <b className="rise">↑ {groups[0].length} 款</b>
        <b className="fall">↓ {groups[1].length} 款</b>
        <span>新上榜 {groups[2].length} 款</span>
        <small>前日 → 昨日</small>
      </div>
      <div className="compactList">
        {groups[n].slice(0, 4).map((x) => (
          <button key={x[8]} title={x[2]} onClick={() => open('竞品清单', x)}>
            <Logo name={x[0]} />
            <span className="clipName">{x[2]}</span>
            <span>
              {n === 2 ? '—' : x[7]} → <b>{x[1]}</b>
            </span>
            <strong className={['rise', 'fall', 'debut'][n]}>
              {n === 2 ? '新上榜' : (n ? '↓ ' : '↑ ') + Math.abs(move(x))}
            </strong>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>同平台按日销量比较</span>
        <More click={() => open('竞品清单', undefined, groups[n], labels[n] + '商品')}>
          全部 {groups[n].length} 款
        </More>
      </div>
    </section>
  )
}
function Demand({ data: d, open }: Props) {
  const [n, set] = useState(0)
  const list = d.tables['搜索词库'].rows
    .slice()
    .sort((a, b) => Number(b[n ? 5 : 3]) - Number(a[n ? 5 : 3]))
  return (
    <section className="marketDemand">
      <div className="mHead">
        <h2>关键词热度</h2>
        <Switch list={['搜索人数', '增速']} n={n} set={set} />
      </div>
      <div className="mSub">
        {n ? '搜索人数较前日变化' : '昨日搜索人数 · 人'}
        <span className="mKey">前 5 词</span>
      </div>
      <div className="demandRows">
        {list.slice(0, 5).map((x) => (
          <button key={x[0]} title={String(x[0])} onClick={() => open('搜索词库', x)}>
            <span>{x[0]}</span>
            <div>
              <i
                style={{
                  width: (100 * Number(x[n ? 5 : 3])) / Number(list[0][n ? 5 : 3]) + '%',
                  background: n ? '#179882' : '#4382bc',
                }}
              />
            </div>
            <b>{n ? difference(Number(x[5])) : fmt(Number(x[3]))}</b>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>核心 20 词 · 长尾 80 词</span>
        <More click={() => open('搜索词库', undefined, list)}>全部 100 词</More>
      </div>
    </section>
  )
}

function Bands({ data: d, open }: Props) {
  const [n, set] = useState(0)
  const rows = products(d),
    labels = ['<60', '60–99', '100–149', '≥150']
  const groups = labels.map((_, i) =>
    rows.filter((x) => (x[4] < 60 ? 0 : x[4] < 100 ? 1 : x[4] < 150 ? 2 : 3) === i),
  )
  const values = groups.map((g) => (n ? sum(g, 5) : g.length))
  return (
    <section className="marketPrice">
      <div className="mHead">
        <h2>价格带分布</h2>
        <Switch list={['商品', '销量']} n={n} set={set} />
      </div>
      <div className="mSub">五平台 · {n ? '昨日销量（件）' : '商品数（款）'}</div>
      <Chart
        cls="priceBars"
        label="模拟商品按价格分组"
        pick={(i) => open('竞品清单', undefined, groups[i], labels[i] + ' 元')}
        option={{
          grid: { top: 20, bottom: 22, left: 1, right: 2 },
          tooltip: {
            trigger: 'item',
            renderMode: 'richText',
            formatter: '{b} 元 · {c} ' + (n ? '件' : '款'),
          },
          xAxis: {
            type: 'category',
            data: labels,
            axisLabel: { interval: 0, fontSize: 10 },
            axisLine: { lineStyle: { color: '#dee6e8' } },
            axisTick: { show: false },
          },
          yAxis: { type: 'value', show: false },
          series: [
            {
              type: 'bar',
              data: values.map((value) => ({
                value,
                itemStyle: {
                  color: value === Math.max(...values) ? '#137d83' : '#9abfcb',
                  borderRadius: [4, 4, 0, 0],
                },
              })),
              label: { show: true, position: 'top', fontSize: 11 },
              barWidth: '52%',
            },
          ],
        }}
      />
      <div className="mFoot">
        <span>按单价分组 · 元</span>
        <More click={() => open('竞品清单')}>全部商品</More>
      </div>
    </section>
  )
}
function PlatformGrid({ data: d, open }: Props) {
  const [n, set] = useState(0),
    rows = lastDays(d, 2),
    cur = rows.slice(-5)
  return (
    <section className="termMatrix">
      <div className="mHead">
        <h2>平台对比</h2>
        <Switch list={['销量', '金额']} n={n} set={set} />
      </div>
      <div className="matrixLabel">
        <span>平台</span>
        <span>{n ? '成交额' : '件数'}</span>
        <span>较前日</span>
      </div>
      <div className="compactList">
        {cur.map((x, i) => {
          const diff = growth(+x[3 + n], +rows[i][3 + n])
          return (
            <button
              key={i}
              onClick={() =>
                open(
                  '竞品清单',
                  undefined,
                  products(d).filter((g) => g[0] === x[1]),
                  x[1] + ' · 昨日榜单',
                )
              }
            >
              <span>
                <Logo name={String(x[1])} /> {x[1]}
              </span>
              <b>{n ? '¥' + (+x[4] / 10000).toFixed(1) + '万' : fmt(+x[3])}</b>
              <b className={diff < 0 ? 'fall' : 'rise'}>{difference(diff)}</b>
            </button>
          )
        })}
      </div>
      <div className="mFoot">
        <span>含新增样本</span>
        <More click={() => open('每日走势')}>看明细</More>
      </div>
    </section>
  )
}
function Features({ data: d, open }: Props) {
  const [n, set] = useState(0),
    rows = products(d)
  const features = [
    '折叠',
    '加厚',
    '保温',
    '家用',
    '便携',
    '防滑',
    '加热',
    '恒温',
    '深水',
    '自动',
    '宿舍',
    '加大',
    '旅行',
    '加高',
    '小户型',
    '轻便',
    '收纳',
    '带盖',
    '滚轮',
    '温显',
    '按摩',
  ]
  const groups = features
    .map((f) => {
      const hits = rows.filter((x) => x[2].includes(f))
      return { f, hits, v: n ? sum(hits, 5) : hits.length }
    })
    .sort((a, b) => b.v - a.v)
    .slice(0, 4)
  return (
    <section className="titleWords">
      <div className="mHead">
        <h2>主打卖点</h2>
        <Switch list={['款数', '销量']} n={n} set={set} />
      </div>
      <div className="compactList">
        {groups.map(({ f, hits, v }) => (
          <button key={f} onClick={() => open('竞品清单', undefined, hits, '标题含「' + f + '」')}>
            <span>{f}</span>
            <div className="miniTrack">
              <i style={{ width: (v * 100) / groups[0].v + '%' }} />
            </div>
            <b>
              {fmt(v)}
              {n ? ' 件' : ' 款'}
            </b>
            <small>{Math.round((100 * v) / (n ? sum(rows, 5) : rows.length))}%</small>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>标题提及 · 可重复</span>
        <More click={() => open('竞品清单')}>查看商品</More>
      </div>
    </section>
  )
}
function Voices({ data: d, open }: Props) {
  const [n, set] = useState(0),
    kind = n ? '好评' : '不足'
  const rows = group(d, kind)
    .filter((x) => x.rows.length > 0)
    .slice(0, 3)
  return (
    <section className="marketVoices">
      <div className="mHead">
        <h2>评价样本</h2>
        <Switch list={['不足', '好评']} n={n} set={set} />
      </div>
      <div className="compactList">
        {rows.map(({ name, rows }) => (
          <button key={name} title={String(rows[0][3])} onClick={() => open('评价原文', rows[0])}>
            <em className={n ? 'positive' : ''}>{name}</em>
            <span>{rows[0][3]}</span>
            <ChevronRight size={12} />
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>虚构评价示例</span>
        <More click={() => open('评价原文')}>全部评价</More>
      </div>
    </section>
  )
}
export function IndustryDemo({ data: d, open }: Props) {
  const props = { data: d, open },
    rows = products(d),
    words = d.tables['搜索词库'].rows,
    reviews = d.tables['评价原文'].rows
  const newItems = rows.filter((x) => x[7] === '新上榜')
  const same = rows.filter((x) => x[7] !== '新上榜')
  const before = same.reduce((s, g) => s + d.history[g[8]][28]!, 0)
  const diff = growth(sum(same, 5), before)
  const bad = reviews.filter((x) => x[2] === '不足')
  const hot = words.slice().sort((a, b) => +b[5] - +a[5])[0]
  const win = group(d, '不足')[0]
  const leader = rows.slice().sort((a, b) => b[5] - a[5])[0]
  const week = lastDays(d, 7)
  const rising = same.filter((x) => {
    const a = d.history[x[8]]
    return a[29]! > a[28]! && a[28]! > a[27]! && a[27]! > a[26]!
  })
  const hi = words.filter((x) => +x[5] >= 20)
  const kpis: [string, string, string, () => void][] = [
    [
      '样本成交额',
      '¥' + (sum(rows, 6) / 10000).toFixed(2) + '万',
      '五平台 · 昨日',
      () => open('每日走势', undefined, lastDays(d, 1)),
    ],
    ['样本销量', fmt(sum(rows, 5)) + ' 件', '昨日 · 100 款', () => open('竞品清单')],
    [
      '可比销量变化',
      difference(diff),
      same.length + ' 款 · 较前日',
      () => open('竞品清单', undefined, same, '两日均有样本'),
    ],
    ['近 7 日销量', fmt(sum(week, 3)) + ' 件', '含新上榜商品', () => open('每日走势', undefined, week)],
    [
      '昨日新上榜',
      newItems.length + ' 款',
      '按平台统计',
      () => open('竞品清单', undefined, newItems, '新上榜'),
    ],
    [
      '搜索增长 ≥20%',
      hi.length + ' 词',
      '共 ' + words.length + ' 个词',
      () => open('搜索词库', undefined, hi, '搜索增长 ≥20%'),
    ],
    ['模拟评价', fmt(reviews.length) + ' 条', '覆盖 ' + rows.length + ' 款', () => open('评价原文')],
    [
      '不足反馈占比',
      percent((100 * bad.length) / reviews.length),
      bad.length + ' 条不足反馈',
      () => open('评价原文', undefined, bad, '不足反馈'),
    ],
  ]
  const findings: [string, string, string, () => void][] = [
    [
      '需求',
      hot[0] + ' · 搜索人数 ' + difference(+hot[5]),
      '由 ' + fmt(+hot[2]) + ' 人增至 ' + fmt(+hot[3]) + ' 人，支付转化率 ' + percent(+hot[6]),
      () => open('搜索词库', hot),
    ],
    [
      '竞品',
      leader[2] + ' 昨日售出 ' + leader[5] + ' 件',
      leader[0] + ' · ' + leader[3] + ' · 单价 ¥' + leader[4],
      () => open('竞品清单', leader),
    ],
    [
      '改款',
      win.name + '是最集中的反馈问题',
      win.rows.length +
        ' 条，占不足反馈的 ' +
        percent((100 * win.rows.length) / bad.length) +
        '，可按规格核对。',
      () => open('评价原文', undefined, win.rows, win.name + '问题'),
    ],
  ]
  return (
    <>
      <div className="mKPIs demoMetrics">
        {kpis.map(([name, value, sub, click], i) => (
          <button key={name} onClick={click}>
            <span>{name}</span>
            <b className={i === 2 ? (diff < 0 ? 'fall' : 'rise') : ''}>{value}</b>
            <small>{sub}</small>
          </button>
        ))}
      </div>
      <div className="marketUpper">
        <section className="marketFindings">
          <div className="mHead">
            <h2>选品诊断</h2>
            <More click={() => open('数据覆盖')}>模拟口径</More>
          </div>
          <div className="findRows">
            {findings.map(([label, title, text, click]) => (
              <button key={label} onClick={click} title={title + ' · ' + text}>
                <span>{label}</span>
                <div>
                  <b>{title}</b>
                  <small>{text}</small>
                </div>
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
          <div className="mFoot">
            <span>连续 3 天销量上升 · {rising.length} 款</span>
            <More click={() => open('竞品清单', undefined, rising, '连续 3 天上升')}>查看商品</More>
          </div>
        </section>
        <Reputation {...props} />
        <Movers {...props} />
      </div>
      <div className="marketLower">
        <TotalTrend {...props} />
        <Ranking {...props} />
        <Demand {...props} />
      </div>
      <div className="marketExtra">
        <Bands {...props} />
        <Features {...props} />
        <PlatformGrid {...props} />
        <Voices {...props} />
      </div>
      <div className="marketBottom">
        <strong>
          <ScanSearch size={16} />
          各平台销量榜首
        </strong>
        {rows
          .filter((x) => x[1] === 1)
          .map((x) => (
            <button key={x[8]} title={x[2]} onClick={() => open('竞品清单', x)}>
              <Logo name={x[0]} />
              <span>{x[3]}</span>
              <ArrowUpRight size={13} />
            </button>
          ))}
      </div>
    </>
  )
}
