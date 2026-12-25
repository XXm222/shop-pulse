import { App, Button, Drawer, Empty, Input, Select, Segmented, Space, Table, Tag, Tooltip } from 'antd'
import { Download, ImageOff, Info, RefreshCw, Search, Star } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Logo } from './ui'
import { Journal, download, request, type Entry } from './IndustryLibrary'
import './searchPositions.css'

type Sort = 'general' | 'sales'
interface Reading {
  slot: number
  direct: number
  price: string
  text: string
  reviewCount?: string
  at: string
  tag: string
}
interface Rank {
  id: number
  entry: Entry
  thumb?: string | null
  thumb_url?: string | null
  goods_id: string
  title: string
  shop: string
  platform: string
  now: Partial<Record<Sort, Reading>>
  past: Partial<Record<Sort, Reading>>
}
interface Report {
  day: string
  previous: string | null
  keyword: number
  index: { id: number; platform: string; term: string; day: string }[]
  rows: Rank[]
  absent: number
}
const names = { general: '综合', sales: '销量' }
const bandMeta: Record<string, { label: string; min: number; max: number }> = {
  lt60: { label: '价格 ＜¥60', min: 0, max: 60 },
  '60-99': { label: '价格 ¥60–99', min: 60, max: 100 },
  '100-149': { label: '价格 ¥100–149', min: 100, max: 150 },
  ge150: { label: '价格 ≥¥150', min: 150, max: Infinity },
}
const parsePrice = (price?: string) => {
  const match = price?.replaceAll(',', '').match(/[¥￥]\s*([0-9.]+)/)
  return match ? Number(match[1]) : 0
}
const delta = (x: Rank, s: Sort) => (x.now[s] && x.past[s] ? x.past[s]!.slot - x.now[s]!.slot : null)

function Position({ x, s }: { x: Rank; s: Sort }) {
  const v = x.now[s],
    old = x.past[s],
    diff = delta(x, s)
  if (!v) return <>—</>
  return (
    <Tooltip
      title={
        '读取 ' +
        v.at.slice(0, 16).replace('T', ' ') +
        ' · 直链序号 ' +
        v.direct +
        (old ? ' · 上次位置 ' + old.slot : ' · 缺少可比位置')
      }
    >
      <span className="positionNumber">
        <b>#{v.slot}</b>
        {diff !== null && (
          <em className={diff > 0 ? 'up' : diff < 0 ? 'down' : ''}>
            {diff > 0 ? '↑ ' + diff : diff < 0 ? '↓ ' + -diff : '持平'}
          </em>
        )}
      </span>
    </Tooltip>
  )
}

export default function SearchPositions() {
  const [params, setParams] = useSearchParams(),
    [v, refresh] = useState(0),
    [response, show] = useState<Report>(),
    [error, fail] = useState(''),
    [busyId, setBusyId] = useState<number | null>(null),
    [journalVer, bumpJournal] = useState(0),
    { message } = App.useApp()
  const [filter, setFilter] = useState('全部'),
    [p, setP] = useState(
      ['天猫', '淘宝'].includes(params.get('platform') || '') ? params.get('platform')! : '全部平台',
    ),
    [query, set] = useState(params.get('q') || ''),
    [band, setBand] = useState(params.get('band') || ''),
    [selected, select] = useState<Rank>()

  useEffect(() => {
    const qParam = params.get('q')
    if (qParam != null) set(qParam)
    setBand(params.get('band') || '')
    const plat = params.get('platform') || ''
    if (['天猫', '淘宝'].includes(plat)) setP(plat)
  }, [params])

  const args = new URLSearchParams()
  for (const k of ['keyword', 'day']) if (params.get(k)) args.set(k, params.get(k)!)
  if (params.get('channel') === 'jd') args.set('channel', '京东')
  else if (params.get('channel') === 'pdd') args.set('channel', '拼多多')
  else if (params.get('channel') === 'douyin') args.set('channel', '抖音')
  const url = '/positions?' + args
  useEffect(() => {
    const c = new AbortController()
    show(undefined)
    fail('')
    select(undefined)
    request<Report>(url, 'GET', undefined, c.signal)
      .then((data) => {
        if (!c.signal.aborted) show(data)
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message)
      })
    return () => c.abort()
  }, [v, url])

  const a = response
  const all = a?.rows || []
  const terms = useMemo(() => {
    const raw = [...new Map(a?.index.map((o) => [o.id, o])).values()]
    const dupes = new Set(
      raw
        .map((o) => o.term)
        .filter((t, i, arr) => arr.indexOf(t) !== i),
    )
    return raw.map((o) => ({
      value: o.id,
      label: dupes.has(o.term) ? `${o.term} · ${o.platform}` : o.term,
    }))
  }, [a])
  const currentPlatform = a?.index.find((x) => x.id === a.keyword)?.platform || '淘天'
  const jd = currentPlatform !== '淘天'
  const label = terms.find((t) => t.value === a?.keyword)?.label || ''
  const by = useMemo(
    () => all.filter((x) => jd || p === '全部平台' || x.platform === p),
    [all, jd, p],
  )
  const both = (x: Rank) => Boolean(x.now.general && x.now.sales)
  const rows = useMemo(() => {
    const qLower = query.trim().toLowerCase()
    const bm = bandMeta[band]
    return by.filter((x) => {
      const okFilter =
        filter === '全部' ||
        (filter === '两榜都有'
          ? both(x)
          : filter === '仅综合'
            ? Boolean(x.now.general && !x.now.sales)
            : Boolean(x.now.sales && !x.now.general))
      if (!okFilter) return false
      if (bm) {
        const pv = parsePrice(x.now.general?.price || x.now.sales?.price)
        if (!pv || pv < bm.min || pv >= bm.max) return false
      }
      if (!qLower) return true
      return [x.title, x.shop, x.goods_id].join(' ').toLowerCase().includes(qLower)
    })
  }, [by, filter, query, band])

  async function toggleFollow(x: Rank) {
    if (!x.entry?.goods_id) {
      message.warning('该商品尚未核实商品号，请前往竞品库核实')
      return
    }
    setBusyId(x.id)
    try {
      const updated = await request<Entry>('/products/' + x.entry.id, 'PATCH', {
        version: x.entry.version,
        following: !x.entry.following,
      })
      show((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.id === x.id ? { ...r, entry: { ...r.entry, ...updated } } : r,
              ),
            }
          : prev,
      )
      select((prev) =>
        prev && prev.id === x.id ? { ...prev, entry: { ...prev.entry, ...updated } } : prev,
      )
      message.success(updated.following ? '已加入重点跟踪' : '已取消重点跟踪')
    } catch (e) {
      message.error((e as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  async function saveNote(row: Entry, note: string) {
    try {
      const updated = await request<Entry>('/products/' + row.id, 'PATCH', {
        note,
        version: row.version,
      })
      show((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.entry?.id === row.id ? { ...r, entry: { ...r.entry, ...updated } } : r,
              ),
            }
          : prev,
      )
      select((prev) =>
        prev && prev.entry?.id === row.id
          ? { ...prev, entry: { ...prev.entry, ...updated } }
          : prev,
      )
      bumpJournal((n) => n + 1)
      message.success('备注已保存')
    } catch (e) {
      message.error((e as Error).message)
    }
  }

  const sortCols = (s: Sort) => ({
    title: names[s] + '位置',
    width: 96,
    sorter: (x: Rank, y: Rank) => (x.now[s]?.slot ?? 999) - (y.now[s]?.slot ?? 999),
    render: (_: unknown, x: Rank) => <Position x={x} s={s} />,
  })

  const csv = () =>
    download(
      [
        [
          '快照日期',
          '关键词',
          '平台',
          '商品号',
          '商品',
          '店铺',
          '综合位置',
          '销量位置',
          '综合页价格',
          '销量页价格',
          jd ? '综合已售' : '付款原文',
          jd ? '销量页已售' : '收货原文',
          ...(jd ? ['销量页评价量'] : []),
          '对比日期',
          '综合变化',
          '销量变化',
        ],
        ...rows.map((x) => [
          a?.day,
          label,
          x.platform,
          x.goods_id,
          x.title,
          x.shop,
          x.now.general?.slot,
          x.now.sales?.slot,
          x.now.general?.price,
          x.now.sales?.price,
          x.now.general?.text,
          x.now.sales?.text,
          ...(jd ? [x.now.sales?.reviewCount] : []),
          a?.previous,
          delta(x, 'general'),
          delta(x, 'sales'),
        ]),
      ],
      (jd ? '京东-' : '淘天-') + label + '-搜索位置-' + a?.day,
    )

  const jump = (keyword: number, day?: string) => {
    setParams({ view: 'positions', keyword: String(keyword), ...(day ? { day } : {}) })
    setFilter('全部')
    set('')
    setBand('')
    setP('全部平台')
  }

  const clearBand = () => {
    setBand('')
    const next = new URLSearchParams(params)
    next.delete('band')
    setParams(next, { replace: true })
  }

  return (
    <div className="workspace library positionPage">
      <div className="libHeader">
        <h1>搜索排名</h1>
        <Segmented
          aria-label="搜索来源"
          value={jd ? '京东' : '淘天'}
          options={['淘天', '京东']}
          onChange={(val) => {
            const x =
              a?.index.find((o) => o.platform === val && o.term === label) ||
              a?.index.find((o) => o.platform === val)
            if (x) jump(x.id)
          }}
        />
        <Tag>消费者端 · 第 1 页</Tag>
        <div className="push" />
        <Tooltip title="重新读取当前数据，不启动采集" mouseEnterDelay={0.35}>
          <Button
            aria-label="重读排名"
            icon={<RefreshCw size={15} />}
            onClick={() => refresh((x) => x + 1)}
          />
        </Tooltip>
        <Select
          aria-label="搜索关键词"
          style={{ width: 185 }}
          showSearch
          optionFilterProp="label"
          options={terms.filter(
            (x) => a?.index.find((t) => t.id === x.value)?.platform === (jd ? '京东' : '淘天'),
          )}
          value={a?.keyword}
          onChange={(k) => jump(k)}
        />
        <Select
          aria-label="快照日期"
          style={{ width: 146 }}
          options={a?.index
            .filter((x) => x.id === a.keyword)
            .map((x) => ({ value: x.day, label: x.day }))}
          value={a?.day}
          onChange={(d) => jump(a!.keyword, d)}
        />
        {!jd && (
          <Select
            aria-label="筛选平台"
            style={{ width: 112 }}
            options={['全部平台', '淘宝', '天猫'].map((value) => ({
              value,
              label: value,
            }))}
            value={p}
            onChange={setP}
          />
        )}
      </div>
      <div className="libNumbers">
        {(
          [
            ['外部商品', by.length, '全部'],
            ['综合排序', by.filter((x) => x.now.general).length, '仅综合'],
            ['销量排序', by.filter((x) => x.now.sales).length, '仅销量'],
            ['两榜都有', by.filter(both).length, '两榜都有'],
            ['对比快照', a?.previous || '首日基线', null],
          ] as [string, string | number, string | null][]
        ).map(([k, val, targetFilter]) =>
          targetFilter ? (
            <button
              type="button"
              key={k}
              className={'libStatBtn' + (filter === targetFilter ? ' active' : '')}
              onClick={() => setFilter(targetFilter)}
            >
              <span>{k}</span>
              <b>{a ? val : '—'}</b>
            </button>
          ) : (
            <div key={k}>
              <span>{k}</span>
              <b>{a ? val : '—'}</b>
            </div>
          ),
        )}
      </div>
      <div className="libControls">
        <Segmented
          options={['全部', '两榜都有', '仅综合', '仅销量']}
          value={filter}
          onChange={setFilter}
        />
        {bandMeta[band] && (
          <Tag closable onClose={clearBand} color="cyan">
            {bandMeta[band].label}
          </Tag>
        )}
        <div className="push" />
        <Input
          value={query}
          prefix={<Search size={14} />}
          onChange={(e) => set(e.target.value)}
          allowClear
          placeholder="商品号、标题或店铺"
        />
        <small>共 {rows.length} 款</small>
        <Button icon={<Download size={14} />} onClick={csv} disabled={!rows.length}>
          导出对照
        </Button>
      </div>
      <div className="libList">
        <Table<Rank>
          className="libTable"
          tableLayout="fixed"
          rowKey="id"
          size="small"
          scroll={{ x: 1050 }}
          pagination={{ defaultPageSize: 20, showSizeChanger: true }}
          dataSource={rows}
          loading={!a && !error}
          locale={{ emptyText: <Empty description={error || '当前范围暂无搜索快照'} /> }}
          onRow={(x) => ({
            onClick: () => select(x),
            tabIndex: 0,
            onKeyDown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                select(x)
              }
            },
          })}
          columns={[
            {
              title: '商品 / 店铺',
              width: 310,
              ellipsis: true,
              render: (_, x) => (
                <div className="posProduct">
                  <div className="prodThumb">
                    {x.thumb_url || x.thumb ? (
                      <img
                        src={x.thumb_url || '/api/industry/library/images/' + x.thumb}
                        referrerPolicy="no-referrer"
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      <ImageOff size={15} aria-hidden="true" />
                    )}
                    <Logo name={x.platform} />
                  </div>
                  <div className="posMeta">
                    <b title={x.title}>{x.title}</b>
                    <small title={x.shop + ' ' + x.goods_id}>
                      {x.shop}　{x.goods_id}
                    </small>
                  </div>
                </div>
              ),
            },
            sortCols('general'),
            sortCols('sales'),
            {
              title: '综合页价格',
              width: 108,
              ellipsis: true,
              render: (_, x) => x.now.general?.price || '—',
            },
            {
              title: '销量页价格',
              width: 108,
              ellipsis: true,
              render: (_, x) => x.now.sales?.price || '—',
            },
            {
              title: jd ? '综合页 · 已售' : '综合页 · 付款',
              width: 108,
              ellipsis: true,
              render: (_, x) => x.now.general?.text || '—',
            },
            {
              title: jd ? '销量页 · 评价' : '销量页 · 收货',
              width: 108,
              ellipsis: true,
              render: (_, x) => (jd ? x.now.sales?.reviewCount : x.now.sales?.text) || '—',
            },
            {
              title: '操作',
              width: 108,
              render: (_, x) => (
                <Space size={2}>
                  <Tooltip title={x.entry?.following ? '取消重点跟踪' : '加入重点跟踪'}>
                    <Button
                      size="small"
                      type="text"
                      aria-label={x.entry?.following ? '取消跟踪' : '重点跟踪'}
                      aria-pressed={Boolean(x.entry?.following)}
                      loading={busyId === x.id}
                      icon={
                        <Star
                          size={14}
                          fill={x.entry?.following ? '#df9e24' : 'none'}
                          color={x.entry?.following ? '#d59720' : '#566d7c'}
                        />
                      }
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleFollow(x)
                      }}
                    />
                  </Tooltip>
                  <Button
                    type="link"
                    size="small"
                    onClick={(e) => {
                      e.stopPropagation()
                      select(x)
                    }}
                  >
                    查看
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </div>
      <div className="libInfo">
        <Info size={15} />
        {jd
          ? '京东首批可见卡片，位置含广告占位。已售、评价量分开，不能推算昨日销量。'
          : '仅代表该环境当次搜索。位置含推广占位，已排除推广跳转和已识别的关联商品。'}
        涨跌只比同词同排序，未出现记为「—」。
      </div>
      <Drawer
        title={'搜索记录 · ' + label}
        size="min(940px,94vw)"
        open={!!selected}
        onClose={() => select(undefined)}
        destroyOnHidden
      >
        {selected && (
          <>
            <div className="sourceBreak">
              {(['general', 'sales'] as Sort[]).map((s) => {
                const reading = selected.now[s]
                const detailLine = [reading?.price, reading?.text, reading?.reviewCount]
                  .filter(Boolean)
                  .join('　')
                return (
                  <div key={s}>
                    <span className="breakLabel">{names[s]}位置</span>
                    <div className="breakRank">
                      <Position x={selected} s={s} />
                    </div>
                    {detailLine && <p>{detailLine}</p>}
                    {reading?.tag && <small>{reading.tag}</small>}
                  </div>
                )
              })}
            </div>
            <Journal
              key={selected.id}
              row={{ ...selected.entry, hits: label }}
              kind="products"
              version={v + journalVer}
              save={saveNote}
            />
          </>
        )}
      </Drawer>
    </div>
  )
}
