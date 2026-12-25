import LiveMarket, { type LiveData } from './LiveMarket'
import IndustryIntel from './IndustryIntel'
import IntelCollection from './IntelCollection'
import SearchPositions from './SearchPositions'
import IndustryLibrary from './IndustryLibrary'
import { industryPage } from './routes'
import { BoardSkeleton, LoadingStatus, Refresh } from './BoardLoading'
import { redirectToLogin } from './auth'
import { UserMenu } from './UserMenu'
import { useState, useEffect, useMemo } from 'react'
import { useSearchParams } from 'react-router-dom'
import { More, Switch } from './IndustryControls'
import { IndustryDemo, DemoItem, categoryOptions } from './IndustryDemo'
import { Button, Drawer, Table, Input, Result, Segmented, Space, Select } from 'antd'
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  CalendarDays,
  Search,
  ScanSearch,
  BookOpen,
} from 'lucide-react'
import { FoldButton, Sidebar } from './Sidebar'
import { Logo } from './ui'
import { Chart } from './Charts'
import brand from './brand.json'
import './industry.css'

type Cell = string | number
export type Row = Cell[]
type Source = { head: string[]; rows: Row[]; note: string }
type Base = { day: string; observed: string; category: string; tables: Record<string, Source> }
export type DemoSnapshot = Base & {
  mode: 'demo'
  dates: string[]
  history: Record<string, (number | null)[]>
  platforms: string[]
  topics: string[]
  selling: string[]
}
type Snapshot = (Base & { mode?: 'real' }) | DemoSnapshot
type Panel = { name: string; row?: Row; rows?: Row[]; label?: string }
export type Open = (name: string, row?: Row, rows?: Row[], label?: string) => void
const channels = ['抖音', '拼多多', '天猫', '淘宝', '京东']
const topics = ['气味', '支撑稳定', '渗水', '用水量']
const period = (key: string) =>
  key === '京东'
    ? '12/16 · 搜索位置快照'
    : key === '拼多多'
      ? '12/16 观察 · 近 7 日综合榜'
      : '12/15 · ' + (key === '抖音' ? '商品总榜搜索结果' : '交易总量日榜')
function save(file: string, content: string, type: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type }))
  a.download = file
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function csv(title: string, cols: string[], rows: Row[]) {
  const s = [cols, ...rows]
    .map((r) =>
      r
        .map(
          (v) =>
            '"' +
            String(v)
              .replace(/^\s*[=+@-]/, "'$&")
              .replaceAll('"', '""') +
            '"',
        )
        .join(','),
    )
    .join('\r\n')
  save(title + '.csv', '\ufeff' + s, 'text/csv;charset=utf-8')
}
const range = (v: Cell) =>
  String(v)
    .replace(/\s*[~\-]\s*/g, '–')
    .replace(/–¥/, '–')
    .replace(/￥/g, '¥')
const fmt = (x: Cell) =>
  /^https:\/\//.test(String(x)) ? (
    <a href={String(x)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
      打开来源 ↗
    </a>
  ) : x === '' ? (
    '—'
  ) : (
    x
  )
const num = (s: string) => Number(s.replace(/[,¥￥万]/g, '')) * (s.includes('万') ? 10000 : 1)
const bounds = (v: Cell) => range(v).split('–').map(num)
const top = (t: Snapshot['tables'], platform: string) => t[platform + '商品'].rows
const idOf = (platform: string, row: Row) =>
  String(row[platform === '抖音' ? 8 : platform === '拼多多' ? 9 : 7] || '')
const sourceOf = (platform: string) =>
  platform === '京东'
    ? '京东详情'
    : platform === '拼多多'
      ? '拼多多详情'
      : platform === '抖音'
        ? '抖音详情'
        : '淘天详情'
function associated(t: Snapshot['tables'], channel: string, row: Row) {
  const id = idOf(channel, row),
    source = sourceOf(channel)
  if (!id) return []
  return t[source].rows.filter(
    (r) => channel === '抖音' || r.includes(id) || String(r[3]).endsWith('=' + id),
  )
}
function Evidence({
  panel,
  t,
  open,
  demo,
}: {
  panel: Panel
  t: Snapshot['tables']
  open: Open
  demo?: DemoSnapshot
}) {
  const { name, row, rows, label } = panel,
    table = t[name]
  const [q, set] = useState('')
  const hits = (rows || table.rows).filter((r) =>
    r.join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  const channel = channels.find((p) => name === p + '商品'),
    id = channel && row ? idOf(channel, row) : ''
  const data = channel && row && id ? associated(t, channel, row) : []
  const reviews = id ? t['评价原文'].rows.filter((x) => x[5] === id) : []
  const specs = id ? t['淘天规格'].rows.filter((x) => x[2] === id) : []
  const isDetail = !!row
  return (
    <div className="industryEvidence">
      <div className="proofNote">{table.note}</div>
      {!demo && name === '数据覆盖' && !row && (
        <Space wrap style={{ marginTop: 16 }}>
          {['抖音商机', '商机分期', '跨平台同词', '淘天规格'].map((k) => {
            const target = k === '跨平台同词' ? '同词对照' : k
            return (
              <Button key={k} onClick={() => open(target)}>
                {k} · {t[target].rows.length}
              </Button>
            )
          })}
        </Space>
      )}
      <div className="proofTools">
        {!isDetail && (
          <Input
            prefix={<Search size={15} />}
            placeholder="搜索本表"
            allowClear
            value={q}
            onChange={(e) => set(e.target.value)}
          />
        )}
        <span>{isDetail ? '单条证据' : '共 ' + hits.length + ' 条'}</span>
        <Button
          onClick={() =>
            csv(
              (demo ? '模拟数据-' + demo.category + '-' : '') + (label || name),
              demo ? ['数据来源', ...table.head] : table.head,
              demo ? (row ? [row] : hits).map((x) => ['模拟数据', ...x]) : row ? [row] : hits,
            )
          }
          icon={<ArrowDownToLine size={15} />}
        >
          导出
        </Button>
      </div>
      {row ? (
        <>
          {demo && name === '竞品清单' && <DemoItem data={demo} row={row} open={open} />}
          {demo && name === '评价原文' && (
            <Button
              onClick={() =>
                open(
                  '竞品清单',
                  t['竞品清单'].rows.find((x) => x[8] === row[5]),
                )
              }
            >
              查看关联商品
            </Button>
          )}
          <dl>
            {table.head.map((h, i) => (
              <div key={h}>
                <dt>{h}</dt>
                <dd>{fmt(row[i])}</dd>
              </div>
            ))}
          </dl>
          {channel && !id && <p>尚未核实该条的官方商品号，仅保留榜单信息。</p>}
          {channel && id && (
            <>
              <h3>{data.length ? '已核商品详情' : '已核 SKU，暂无详情样本'}</h3>
              <Space wrap>
                {reviews.length > 0 && (
                  <Button onClick={() => open('评价原文', undefined, reviews, '关联评价')}>
                    评价原文 · {reviews.length} 条
                  </Button>
                )}
                {specs.length > 0 && (
                  <Button onClick={() => open('淘天规格', undefined, specs, '关联规格')}>
                    规格 · {specs.length} 项
                  </Button>
                )}
              </Space>
              {channel === '抖音' ? (
                <>
                  <p>同一商品两处显示的件数区间不同，以下保留详情页口径。</p>
                  <dl>
                    {data.map((x) => (
                      <div key={x[0]}>
                        <dt>{x[0]}</dt>
                        <dd>
                          {fmt(x[1])}　<small>{x[2]}</small>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </>
              ) : (
                data.map((r, i) => (
                  <dl key={i}>
                    {r.map((v, j) => (
                      <div key={j}>
                        <dt>{t[sourceOf(channel)].head[j]}</dt>
                        <dd>{fmt(v)}</dd>
                      </div>
                    ))}
                  </dl>
                ))
              )}
            </>
          )}
        </>
      ) : (
        <Table<Row>
          size="small"
          rowKey={(r) => String(table.rows.indexOf(r))}
          scroll={{ x: Math.max(760, table.head.length * 128) }}
          dataSource={hits}
          pagination={{ pageSize: 10, showSizeChanger: false, hideOnSinglePage: true }}
          columns={table.head.map((title, i) => ({
            title,
            key: i,
            width: /原文|标题|备注|规格|说明|限制|机会名称|^商品$|^店铺$/.test(title) ? 230 : undefined,
            render: (_, x) => fmt(x[i]),
          }))}
          onRow={(r) => ({
            className: 'proofRow',
            tabIndex: 0,
            onClick: () => open(name, r),
            onKeyDown: (e) => {
              if (e.key === 'Enter') open(name, r)
            },
          })}
        />
      )}
    </div>
  )
}

function Demand({ t, open }: { t: Snapshot['tables']; open: Open }) {
  const [n, set] = useState(0)
  const name = n ? '淘天搜索' : '抖音搜索',
    a = t[name].rows.slice(1, 6)
  const data = a.map((x) => {
    const [low, high] = bounds(x[n ? 4 : 3])
    return { x, low, high }
  })
  const max = Math.max(...data.map((x) => x.high))
  return (
    <section className="marketDemand">
      <div className="mHead">
        <h2>关联搜索词</h2>
        <Switch list={['抖音', '淘天']} n={n} set={set} />
      </div>
      <div className="mSub">
        12/15 · {n ? '搜索人气' : '搜索人数'}区间{' '}
        <span className="mKey">
          <i />
          下限
          <i />
          至上限
        </span>
      </div>
      <div className="demandRows">
        {data.map(({ x, low, high }) => (
          <button key={x[1]} title={String(x[1])} onClick={() => open(name, x)}>
            <span>{x[1]}</span>
            <div>
              <i style={{ width: (100 * low) / max + '%' }} />
              <em style={{ width: (100 * (high - low)) / max + '%' }} />
            </div>
            <b>{range(x[n ? 4 : 3])}</b>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>不含主词「泡澡桶」</span>
        <More click={() => open(name)}>全部 {t[name].rows.length} 词</More>
      </div>
    </section>
  )
}
function band(price: Cell) {
  const x = Number(String(price).match(/[\d.]+/)?.[0])
  return x < 60 ? 0 : x < 100 ? 1 : x < 150 ? 2 : 3
}
function Price({ t, open }: { t: Snapshot['tables']; open: Open }) {
  const [n, set] = useState(0),
    channel = n ? '抖音' : '拼多多'
  const rows = top(t, channel),
    labels = ['<60', '60–99', '100–149', '≥150']
  const groups = labels.map((_, i) => rows.filter((r) => band(r[n ? 3 : 4]) === i))
  const peak = groups.reduce((a, b) => (a.length > b.length ? a : b))
  const pick = (i: number) =>
    open(channel + '商品', undefined, groups[i], channel + ' · ' + labels[i] + ' 元')
  return (
    <section className="marketPrice">
      <div className="mHead">
        <h2>价格带分布</h2>
        <Switch list={['拼多多', '抖音']} n={n} set={set} />
      </div>
      <div className="mSub">
        {n ? '12/15 · 按价格带下限' : '12/16 · 按榜单展示价'} · {rows.length} 个榜位
      </div>
      <Chart
        label="价格分布，单位元"
        cls="priceBars"
        pick={pick}
        option={{
          grid: { top: 22, bottom: 23, left: 2, right: 3 },
          tooltip: {
            trigger: 'item',
            confine: true,
            renderMode: 'richText',
            formatter: '{b} 元　{c} 个榜位',
          },
          xAxis: {
            type: 'category',
            data: labels,
            axisTick: { show: false },
            axisLine: { lineStyle: { color: '#dde5e9' } },
            axisLabel: { interval: 0, color: '#5a697b', fontSize: 11 },
          },
          yAxis: { type: 'value', show: false },
          series: [
            {
              type: 'bar',
              barWidth: '48%',
              barMaxWidth: 54,
              data: groups.map((g) => ({
                value: g.length,
                itemStyle: { color: g === peak ? '#137d83' : '#a6c7ce', borderRadius: [4, 4, 0, 0] },
              })),
              label: { show: true, position: 'top', fontSize: 12, fontWeight: 600, color: '#223849' },
            },
          ],
        }}
      />
      <div className="mFoot">
        <span>单位 · 元</span>
        <More click={() => open(channel + '商品')}>查看样本</More>
      </div>
    </section>
  )
}
type Props = { t: Snapshot['tables']; open: Open }
function Ranking({ t, open }: Props) {
  const [n, set] = useState(0),
    [picked, pick] = useState(0)
  const c = channels[n],
    rows = top(t, c),
    row = rows[picked]
  const price = n === 0 ? range(row[3]) : n === 1 ? range(row[4]) : row[1]
  const names = ['支付金额', '热卖指数', '支付买家数', '支付买家数', '页面已售']
  const show = (r: Row) => open(c + '商品', r)
  const stats =
    c === '京东'
      ? [
          ['展示价格', row[5]],
          ['综合位置', row[0] || '—'],
          ['销量位置', row[1] || '—'],
        ]
      : n === 0
        ? [
            ['商品价格带', price],
            ['成交件数', range(row[6])],
            ['点击成交率', range(row[7])],
          ]
        : n === 1
          ? [
              ['榜单展示价', price],
              ['页面销售量', row[5] || row[6]],
              ['24h 拼单', String(row[7]).replace('24小时内', '').replace('拼单', '') || '—'],
            ]
          : [
              ['排名变化', price],
              ['访客数', range(row[5])],
              ['首个关键词', String(row[6]).split(' / ')[0]],
            ]
  return (
    <section className="marketRank">
      <div className="mHead">
        <h2>竞品表现</h2>
        <Switch
          list={channels}
          n={n}
          set={(i) => {
            set(i)
            pick(0)
          }}
        />
      </div>
      <div className="competitors">
        <div className="selectedProduct">
          <button title="打开当前商品详情" onClick={() => show(row)}>
            <Logo name={c} />
            {names[n]}
            <ArrowUpRight size={13} />
          </button>
          <strong>{n === 1 ? String(row[2]).replace('热卖指数', '') : range(row[4]) || '—'}</strong>
          {stats.map(([k, v]) => (
            <div key={k}>
              <span>{k}</span>
              <b>{v}</b>
            </div>
          ))}
        </div>
        <div className="marketRows">
          {rows.slice(0, 4).map((r, i) => {
            const title = String(r[n < 2 ? 1 : 2]),
              shop =
                n === 0 ? r[2] : n === 1 ? associated(t, c, r)[0]?.[0] || r[8] || '店铺未核实' : r[3]
            return (
              <button
                key={r[0]}
                className={picked === i ? 'chosen' : ''}
                title={title + ' · ' + shop}
                aria-pressed={picked === i}
                onClick={() => (picked === i ? show(r) : pick(i))}
              >
                <span>{i + 1}</span>
                <div>
                  <b>{title}</b>
                  <small>{shop}</small>
                </div>
                <strong>{n === 1 ? String(r[2]).replace('热卖指数', '') : range(r[4]) || '—'}</strong>
              </button>
            )
          })}
        </div>
      </div>
      <div className="mFoot">
        <span>{period(c)}</span>
        <More click={() => show(row)}>单品明细</More>
        <More click={() => open(c + '商品')}>全部 {rows.length} 条</More>
      </div>
    </section>
  )
}
function Reputation({ t, open }: Props) {
  const [n, set] = useState(0)
  const count = t['评价原文'].rows.filter((x) => x[1] === '欧巢旗舰店' && x[2] === '不足').length
  const points = n
    ? t['评价标签'].rows.slice(5, 9).map((x) => ({
        label: String(x[0]),
        value: Number(String(x[1]).match(/\d+/)?.[0]),
        target: '评价标签',
      }))
    : topics.map((label) => ({ label, value: t[label + '提及'].rows.length, target: label + '提及' }))
  const colors = ['#cc5840', '#e89550', '#5387b6', '#99b8c8']
  const first = points[0].value
  return (
    <section className="marketReviews">
      <div className="mHead">
        <h2>竞品口碑</h2>
        <Switch list={['不足', '卖点']} n={n} set={set} />
      </div>
      <div className="mSub">
        <Logo name="拼多多" />
        欧巢旗舰店 · {n ? '平台评价标签' : '首屏 ' + count + ' 张「不足」评价卡'}
      </div>
      <div className={'feedbackBody ' + (n ? 'showTags' : '')}>
        {!n && (
          <div className="feedbackRing">
            <Chart
              cls="industryRing"
              label="气味提及卡片占比"
              pick={(i) =>
                i === 0
                  ? open('气味提及')
                  : open(
                      '评价原文',
                      undefined,
                      t['评价原文'].rows.filter(
                        (x) =>
                          x[1] === '欧巢旗舰店' &&
                          x[2] === '不足' &&
                          !t['气味提及'].rows.some((y) => y[3] === x[3]),
                      ),
                      '未提及气味的评价卡',
                    )
              }
              option={{
                tooltip: {
                  trigger: 'item',
                  confine: true,
                  renderMode: 'richText',
                  formatter: '{b} {c} 张',
                },
                series: [
                  {
                    type: 'pie',
                    radius: ['72%', '94%'],
                    label: { show: false },
                    itemStyle: { borderColor: '#fff', borderWidth: 2 },
                    data: [
                      { name: '提及气味', value: first, itemStyle: { color: colors[0] } },
                      { name: '未提及气味', value: count - first, itemStyle: { color: '#dae5eb' } },
                    ],
                  },
                ],
              }}
            />
            <div>
              <b>{Math.round((first * 100) / count)}%</b>
              <small>提及气味</small>
            </div>
          </div>
        )}
        <div className="mentions">
          {points.map((x, i) => (
            <button key={x.label} onClick={() => open(x.target)}>
              {!n && <i style={{ background: colors[i] }} />}
              <span>{x.label}</span>
              {n !== 0 && (
                <div>
                  <i style={{ width: (x.value * 100) / first + '%', background: '#198981' }} />
                </div>
              )}
              <b>
                {x.value.toLocaleString('en-US')} {n ? '次' : '张'}
              </b>
              {!n && <small>{Math.round((100 * x.value) / count)}%</small>}
            </button>
          ))}
        </div>
      </div>
      <div className="mFoot">
        <span>{n ? '平台标签允许重叠' : '主题可重叠 · 仅限该样本'}</span>
        <More click={() => open(n ? '评价标签' : '评价原文')}>{n ? '查看标签' : '查看原文'}</More>
      </div>
    </section>
  )
}
function Movers({ t, open }: Props) {
  const [n, set] = useState(0)
  const c = ['淘宝', '天猫'][n],
    rows = top(t, c)
  const shift = (r: Row) =>
    Number(String(r[1]).match(/\d+/)?.[0] || 0) * (String(r[1]).startsWith('降') ? -1 : 1)
  const ups = rows.filter((r) => shift(r) > 0),
    downs = rows.filter((r) => shift(r) < 0),
    fresh = rows.filter((r) => r[1] === '新上榜')
  const sorted = [...rows]
    .filter((r) => shift(r) !== 0 || fresh.includes(r))
    .sort((a, b) => Math.abs(shift(b)) - Math.abs(shift(a)))
  const visible = [...sorted.slice(0, 4 - Math.min(1, fresh.length)), ...fresh.slice(0, 1)]
  return (
    <section className="movers">
      <div className="mHead">
        <h2>商品排名异动</h2>
        <Switch list={['淘宝', '天猫']} n={n} set={set} />
      </div>
      <div className="moveStats">
        <b className="rise">↑ {ups.length} 款</b>
        <b className="fall">↓ {downs.length} 款</b>
        <span>新上榜 {fresh.length} 款</span>
        <small>前次 → 本次</small>
      </div>
      <div className="compactList">
        {visible.map((r) => {
          const d = shift(r),
            current = Number(r[0])
          return (
            <button title={String(r[2])} key={current} onClick={() => open(c + '商品', r)}>
              <Logo name={c} />
              <span className="clipName">{r[3]}</span>
              <span className="oldRank" title="前次名次由榜单升降幅推算">
                {d ? current + d : '—'} → <b>{current}</b>
              </span>
              <strong className={d === 0 ? 'debut' : d < 0 ? 'fall' : 'rise'}>
                {d === 0 ? '新上榜' : (d < 0 ? '↓ ' : '↑ ') + Math.abs(d)}
              </strong>
            </button>
          )
        })}
      </div>
      <div className="mFoot">
        <span>12/15 · 交易总量榜前 10</span>
        <More click={() => open(c + '商品')}>全部排名</More>
      </div>
    </section>
  )
}
function Popularity({ t, open }: Props) {
  const [n, set] = useState(0),
    rows = top(t, '拼多多')
  const vals = rows.map((x) =>
    n ? num(String(x[4]).replace('券后', '')) : Number(String(x[2]).replace('热卖指数', '')),
  )
  const metric = n ? '展示价' : '热卖指数'
  return (
    <section className="popularity">
      <div className="mHead">
        <h2>拼多多畅销榜</h2>
        <Switch list={['指数', '价格']} n={n} set={set} />
      </div>
      <div className="mSub">
        <Logo name="拼多多" />近 7 日综合排名
        <span className="popKey">
          {metric}
          {n ? '（元）' : ''}
        </span>
      </div>
      <Chart
        cls="rankLine"
        label={'按榜位展示' + metric}
        pick={(i) => open('拼多多商品', rows[i])}
        option={{
          tooltip: {
            trigger: 'axis',
            renderMode: 'richText',
            confine: true,
            formatter: (a: { dataIndex: number }[]) => {
              const i = a[0].dataIndex
              return (
                '第 ' +
                (i + 1) +
                ' 名　' +
                rows[i][2] +
                '　' +
                rows[i][4] +
                '\n' +
                String(rows[i][1]).slice(0, 20)
              )
            },
          },
          grid: { left: 44, top: 10, bottom: 22, right: 18 },
          xAxis: {
            type: 'category',
            data: rows.map((x) => String(x[0])),
            boundaryGap: false,
            axisLabel: {
              fontSize: 10,
              interval: (i: number) => !i || (i + 1) % 5 === 0,
              formatter: (x: string) => '#' + x,
            },
            axisTick: { show: false },
            axisLine: { lineStyle: { color: '#dfe7ec' } },
          },
          yAxis: {
            type: 'value',
            scale: true,
            splitNumber: 3,
            axisLabel: { fontSize: 10 },
            splitLine: { lineStyle: { type: 'dashed', color: '#dce6ee' } },
          },
          series: [
            {
              type: 'line',
              name: metric,
              data: vals,
              symbol: 'circle',
              showAllSymbol: true,
              symbolSize: 4.5,
              lineStyle: { width: 2 },
              itemStyle: { color: n ? '#2c76b7' : '#097f7b' },
              areaStyle: { opacity: 0.065 },
            },
          ],
        }}
      />
      <div className="mFoot">
        <span>12/16 观察 · 横轴为榜位</span>
        <More click={() => open('拼多多商品')}>榜单明细</More>
      </div>
    </section>
  )
}
function Terms({ t, open }: Props) {
  const [n, set] = useState(0),
    c = n ? '拼多多' : '抖音',
    rows = top(t, c)
  const words = ['折叠', '家用', '加厚', '成人', '儿童', '保温', '充气', '免安装']
    .map((word) => ({ word, hits: rows.filter((r) => String(r[1]).includes(word)) }))
    .sort((a, b) => b.hits.length - a.hits.length)
    .slice(0, 4)
  return (
    <section className="titleWords">
      <div className="mHead">
        <h2>主打卖点</h2>
        <Switch list={['抖音', '拼多多']} n={n} set={set} />
      </div>
      <div className="compactList">
        {words.map(({ word, hits }) => (
          <button
            key={word}
            onClick={() => open(c + '商品', undefined, hits, c + ' · 标题含「' + word + '」')}
          >
            <span>{word}</span>
            <div className="miniTrack">
              <i style={{ width: (100 * hits.length) / rows.length + '%' }} />
            </div>
            <b>{hits.length} 款</b>
            <small>{Math.round((100 * hits.length) / rows.length)}%</small>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>标题提及 · {rows.length} 个榜位</span>
        <More click={() => open(c + '商品')}>查看商品</More>
      </div>
    </section>
  )
}
function Matrix({ t, open }: Props) {
  const [n, set] = useState(0)
  const src = t['同词对照'].rows
  return (
    <section className="termMatrix">
      <div className="mHead">
        <h2>跨平台同词</h2>
        <Switch list={['转化', '搜索']} n={n} set={set} />
      </div>
      <div className="matrixLabel">
        <span>搜索词</span>
        <span>淘天{n ? '人气' : '支付'}</span>
        <span>抖音{n ? '人数' : '点击成交'}</span>
      </div>
      <div className="compactList">
        {src.slice(0, 4).map((r) => (
          <button key={r[0]} onClick={() => open('同词对照', r)}>
            <span>{r[0]}</span>
            <b>{range(r[n ? 1 : 2])}</b>
            <b>{range(r[n ? 3 : 5])}</b>
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>12/15 · 分平台口径</span>
        <More click={() => open('同词对照')}>全部 {src.length} 组</More>
      </div>
    </section>
  )
}
function Voices({ t, open }: Props) {
  const [n, set] = useState(0)
  const groups =
    n === 2
      ? ['好评', '中评', '差评'].map((label) => ({
          label,
          row: t['评价原文'].rows.find((x) => x[0] === '京东' && x[2] === label)!,
        }))
      : n
        ? ['天猫', '淘宝', '拼多多'].map((p) => ({
            label: p,
            row: t['评价原文'].rows.find(
              (x) => x[0] === p && x[2] !== '不足' && (p !== '拼多多' || x[1] === '远浴官方旗舰店'),
            )!,
          }))
        : ['气味', '支撑稳定', '渗水'].map((label) => ({ label, row: t[label + '提及'].rows[0] }))
  return (
    <section className="marketVoices">
      <div className="mHead">
        <h2>评价原声</h2>
        <Switch list={['不足', '跨店', '京东']} n={n} set={set} />
      </div>
      <div className="compactList">
        {groups.map(({ label, row }) => (
          <button key={label} title={String(row[3])} onClick={() => open('评价原文', row)}>
            {n === 1 ? (
              <Logo name={String(row[0])} />
            ) : (
              <em className={label === '好评' ? 'positive' : ''}>{label}</em>
            )}
            <span>{row[3]}</span>
            <ChevronRight size={12} />
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>{n === 2 ? '京东京造 · 当前规格' : n ? '各取一条评价样本' : '欧巢 · 首屏不足反馈'}</span>
        <More click={() => open('评价原文')}>全部原文</More>
      </div>
    </section>
  )
}
function Findings({ t, open }: { t: Snapshot['tables']; open: Open }) {
  const tag = t['同词对照'].rows.find((r) => r[0] === '儿童泡澡桶')!
  const pdd = top(t, '拼多多').filter((r) => band(r[4]) === 0)
  const concepts: [string, string, string, () => void][] = [
    [
      '需求',
      '儿童泡澡桶的淘天支付转化率为 ' + range(tag[2]),
      '同平台主词「泡澡桶」为 ' + range(t['同词对照'].rows[0][2]) + '，可进一步验证儿童款。',
      () => open('同词对照'),
    ],
    [
      '定价',
      '拼多多前 20 个榜位中，' + pdd.length + ' 个低于 60 元',
      '建议比较基础款与带盖、加厚款的配置差异。',
      () => open('拼多多商品', undefined, pdd, '拼多多 · 低于 60 元'),
    ],
    [
      '改款',
      '优先核查桶身材料气味与支撑稳定性',
      '查看欧巢「不足」反馈，核对同规格是否反复出现。',
      () => open('气味提及'),
    ],
  ]
  return (
    <section className="marketFindings">
      <div className="mHead">
        <h2>选品诊断</h2>
        <More click={() => open('商机分期')}>商机对照</More>
      </div>
      <div className="findRows">
        {concepts.map(([type, name, desc, click]) => (
          <button onClick={click} key={type}>
            <span>{type}</span>
            <div>
              <b>{name}</b>
              <small title={desc}>{desc}</small>
            </div>
            <ChevronRight size={15} />
          </button>
        ))}
      </div>
      <div className="mFoot">
        <span>仅代表跟踪样本</span>
        <More click={() => open('同词对照')}>跨平台同词对照</More>
      </div>
    </section>
  )
}
function RealMarket({ t, open }: Props) {
  const matches = useMemo(
    () =>
      channels.flatMap((c) =>
        top(t, c)
          .filter((x) => idOf(c, x) && associated(t, c, x).length > 0)
          .map((x) => ({
            channel: c,
            row: x,
            shop: c === '抖音' ? x[2] : c === '拼多多' ? associated(t, c, x)[0][0] : x[3],
          })),
      ),
    [t],
  )
  const keyWord = t['抖音搜索'].rows[0],
    pdd = top(t, '拼多多')[0]
  const fresh = top(t, '淘宝').filter((r) => r[1] === '新上榜')
  const kpis: [string, Cell, string, () => void][] = [
    ['搜索用户支付金额', range(keyWord[4]), '抖音 · 泡澡桶', () => open('抖音搜索', keyWord)],
    ['搜索人数', range(keyWord[3]), '抖音 · 泡澡桶', () => open('抖音搜索')],
    ['搜索人气', range(t['淘天搜索'].rows[0][4]), '淘天 · 泡澡桶', () => open('淘天搜索')],
    ['搜索点击成交率', range(keyWord[7]), '抖音 · 泡澡桶', () => open('抖音搜索', keyWord)],
    ['榜首商品总售', String(pdd[5]).replace('总售', ''), '拼多多 · 欧巢', () => open('拼多多商品', pdd)],
    [
      '淘宝新上榜',
      fresh.length + ' 款',
      '交易总量榜前 10',
      () => open('淘宝商品', undefined, fresh, '淘宝新上榜'),
    ],
    ['跨平台同词', t['同词对照'].rows.length + ' 组', '淘天与抖音', () => open('同词对照')],
    ['评价样本', t['评价原文'].rows.length + ' 组', '5 款 · 去重后', () => open('评价原文')],
  ]
  return (
    <>
      {' '}
      <div className="mKPIs">
        {kpis.map(([name, num, sub, click]) => (
          <button key={name} onClick={click}>
            <span>{name}</span>
            <b>{num}</b>
            <small>{sub}</small>
          </button>
        ))}
      </div>
      <div className="marketUpper">
        <Findings t={t} open={open} />
        <Reputation t={t} open={open} />
        <Movers t={t} open={open} />
      </div>
      <div className="marketLower">
        <Popularity t={t} open={open} />
        <Ranking t={t} open={open} />
        <Demand t={t} open={open} />
      </div>
      <div className="marketExtra">
        <Price t={t} open={open} />
        <Terms t={t} open={open} />
        <Matrix t={t} open={open} />
        <Voices t={t} open={open} />
      </div>
      <div className="marketBottom">
        <strong>
          <ScanSearch size={16} />
          详情样本 · {matches.length} 款
        </strong>
        {matches.map(({ channel, row, shop }) => (
          <button key={idOf(channel, row)} onClick={() => open(channel + '商品', row)}>
            <Logo name={channel} />
            <span>{shop}</span>
            <ArrowUpRight size={13} />
          </button>
        ))}
      </div>
    </>
  )
}
export function Market({
  data,
  category,
  choose,
  refresh,
  demo = data?.mode === 'demo',
}: {
  data?: Snapshot
  category: string
  choose: (category: string) => void
  refresh?: () => void
  demo?: boolean
}) {
  const t = data?.tables,
    [stack, setStack] = useState<Panel[]>([])
  const open: Open = (name, row, rows, label) => setStack((a) => [...a, { name, row, rows, label }])
  const current = stack.at(-1)
  return (
    <div className="workspace market">
      <div className="mToolbar">
        <h1>行业总览</h1>
        {demo ? (
          <>
            <Select aria-label="演示品类" value={category} onChange={choose} options={categoryOptions} />
            <small className="dayNote">近 30 日 · 12/15 截止</small>
          </>
        ) : (
          <>
            <span>{data?.category ?? '沐浴桶 / 沐浴盆'}</span>
            <small className="dayNote">12/15 日榜 · 12/16 快照</small>
          </>
        )}
        <div className="fill" />
        {!data ? (
          <LoadingStatus text="正在加载行业数据" />
        ) : (
          <span className="coverageBtn">
            {demo ? (
              '5 个平台 · 100 款竞品 · 全部模拟'
            ) : (
              <>
                <i />5 个平台 · 日报与快照分列
              </>
            )}
          </span>
        )}
        {refresh && <Refresh busy={!data} refresh={refresh} />}
        <Button disabled={!data} icon={<BookOpen size={14} />} onClick={() => open('数据覆盖')}>
          样本与口径
        </Button>
        <Button
          icon={<ArrowDownToLine size={14} />}
          disabled={!data}
          onClick={() =>
            data &&
            save(
              (data.mode === 'demo' ? '模拟数据-' + data.category + '-' : '浴桶行业观察-') +
                data.observed +
                '.json',
              JSON.stringify(data, null, 2),
              'application/json',
            )
          }
        >
          导出数据
        </Button>
      </div>
      {!data || !t ? (
        <BoardSkeleton industry />
      ) : (
        <>
          {demo && data.mode === 'demo' ? (
            <IndustryDemo data={data} open={open} />
          ) : (
            <RealMarket t={t} open={open} />
          )}
          <Drawer
            destroyOnHidden
            open={!!current}
            size="min(1000px,94vw)"
            title={
              <Space>
                {stack.length > 1 && (
                  <Button
                    type="text"
                    icon={<ArrowLeft size={14} />}
                    onClick={() => setStack((a) => a.slice(0, -1))}
                  >
                    返回
                  </Button>
                )}
                {current?.label || current?.name}
              </Space>
            }
            onClose={() => setStack([])}
            extra={
              <small>
                {data.category}　·　{data.mode === 'demo' ? '模拟数据' : '实采快照'}
              </small>
            }
          >
            {stack.map((v, i) => (
              <div key={v.name + i} hidden={i !== stack.length - 1}>
                <Evidence panel={v} open={open} t={t} demo={data.mode === 'demo' ? data : undefined} />
              </div>
            ))}
          </Drawer>
        </>
      )}
    </div>
  )
}

export default function Industry({ expanded, toggle }: { expanded: boolean; toggle: () => void }) {
  const [params, navigate] = useSearchParams()
  const { view, title } = industryPage(params.get('view'))
  const collectIntel = view === 'history' && params.get('source') === 'intel'
  const demo = !view && params.get('mode') === 'demo'
  const category =
    categoryOptions.find((x) => x.value === params.get('category'))?.value || categoryOptions[0].value
  const live = !view && !demo && params.get('mode') !== 'sample'
  const selectedDay = params.get('day')
  const url = live
    ? '/api/industry/library/live' + (selectedDay ? '?day=' + encodeURIComponent(selectedDay) : '')
    : demo
      ? '/api/industry/demo?category=' + category
      : '/api/industry/overview'
  const [result, set] = useState<{ url: string; data?: Snapshot | LiveData }>()
  const [fallbackFrom, setFallbackFrom] = useState<string | null>(null)
  const [revision, retry] = useState(0)
  const refresh = () => {
    set(undefined)
    retry((v) => v + 1)
  }
  const data = result?.url === url ? result.data : undefined
  const error = result?.url === url && !data
  const choose = (category: string) => navigate({ mode: 'demo', category })
  useEffect(() => {
    if (view) return
    const c = new AbortController()
    fetch(url, { signal: c.signal })
      .then((r) => {
        if (r.status === 401) {
          redirectToLogin()
          throw Error('401')
        }
        if (!r.ok) throw Error()
        return r.json()
      })
      .then((payload) => {
        if (c.signal.aborted) return
        if (live && !selectedDay) {
          const livePayload = payload as LiveData
          const empty =
            !livePayload.ranks?.length &&
            !livePayload.terms?.length &&
            !livePayload.positions?.length &&
            !livePayload.voices?.length
          if (empty && livePayload.latest_data_day && livePayload.latest_data_day !== livePayload.day) {
            setFallbackFrom(livePayload.day)
            navigate({ day: livePayload.latest_data_day }, { replace: true })
            return
          }
        }
        set({ url, data: payload })
      })
      .catch(() => {
        if (!c.signal.aborted) set({ url })
      })
    return () => c.abort()
  }, [url, revision, view, live, selectedDay, navigate])
  return (
    <>
      <header>
        <FoldButton expanded={expanded} toggle={toggle} />
        <img src={brand.mark} width="28" alt="" />
        <b>ShopPulse</b>
        <i />
        行业监控
        <ChevronRight />
        <span className="currentIndustryPage">{title}</span>
        <div className="spacer" />
        {view ? (
          <span className="ok">{collectIntel ? '情报采集 · 本机执行' : view === 'intel' ? '研发资料库 · 公开来源' : '实采资料库 · 本机'}</span>
        ) : (
          <>
            {demo && <span className="sample">模拟数据</span>}
            <Segmented
              aria-label="行业数据模式"
              value={demo ? 'demo' : live ? 'live' : 'real'}
              options={[
                { label: '每日实采', value: 'live' },
                { label: '首轮快照', value: 'real' },
                { label: '5 平台演示', value: 'demo' },
              ]}
              onChange={(m) => {
                setFallbackFrom(null)
                if (m === 'demo') choose(category)
                else navigate(m === 'real' ? { mode: 'sample' } : {})
              }}
            />
            <i />
            <CalendarDays />
            观察日 {data?.observed ?? '—'}
          </>
        )}
        <UserMenu scope="industry_monitor" />
      </header>
      <Sidebar
        type="industry"
        industryView={view}
        expanded={expanded}
        filters={{ mode: 'demo', platform: '', team: '' }}
      />
      <main className="industryFrame" aria-busy={!view && !data && !error}>
        {view ? (
          collectIntel ? (
            <IntelCollection />
          ) : view === 'intel' ? (
            <IndustryIntel />
          ) : view === 'positions' ? (
            <SearchPositions />
          ) : (
            <IndustryLibrary key={view} view={view} />
          )
        ) : error ? (
          <Result
            status="warning"
            title="行业数据暂时不可用"
            extra={
              <Button aria-label="重试" onClick={refresh}>
                重试
              </Button>
            }
          />
        ) : live ? (
          <LiveMarket
            data={data as LiveData | undefined}
            fallbackFrom={fallbackFrom}
            refresh={refresh}
            key={url}
            selectDay={(d) => {
              setFallbackFrom(null)
              navigate({ day: d })
            }}
          />
        ) : (
          <Market
            key={url}
            demo={demo}
            data={data as Snapshot | undefined}
            category={category}
            choose={choose}
            refresh={refresh}
          />
        )}
      </main>
    </>
  )
}
