import DiagnosisPane from './DiagnosisPane'
import { PageContext } from './routes'
import { Download, Search, CircleHelp } from 'lucide-react'
import { useState, useContext, isValidElement, type ReactNode } from 'react'
import {
  Button,
  Tooltip,
  Input,
  Select,
  Space,
  Table,
  Empty,
  Alert,
  Tag,
  Descriptions,
  Card,
  Form,
  App,
  Timeline,
} from 'antd'
import {
  dayLabel,
  phases,
  cash,
  fmt,
  ratio,
  delta,
  pct,
  total,
  trends,
  shopOf,
  items,
  bigDrop,
  unchecked,
  opportunities,
  highTraffic,
  short,
  signals,
  key,
  reasonList,
  refundKeys,
  platforms,
  families,
  metric,
  mfmt,
  familyMetrics,
  streaks,
} from './model'
import type { Report, View, Issue, Shop, Item } from './model'
import { useDash, Name, Link, Change, Seg, adLabels, storeLabels, refLabels, productLabels } from './ui'
import { Trend, colors } from './Charts'
import { changed, storeOrder } from './Highlights'
import { MatrixTable, adStores, adSet, refundProducts } from './Dashboard'

export const captions: Record<string, string> = {
  diagnose: '昨日经营诊断',
  funnel: '流量转化与成交归因',
  profit: '支付日净额与经营利润',
  ads: '推广效率分析',
  refund: '退款分析',
  reason: '退款原因明细',
  stores: '店铺经营对比',
  store: '店铺经营明细',
  products: '商品经营分析',
  item: '单品经营分析',
  trend: '逐日趋势',
  matrix: '跨平台同款对比',
  family: '同款经营明细',
  reviews: '昨日评价原文',
  review: '评价原文与跟进',
  scores: '评分变动明细',
  queue: '异常处理',
  issue: '处理记录',
  health: '采集健康度',
  streak: '持续恶化',
  help: '统计口径',
  directory: '店铺与商品目录',
}

const rule =
  '同平台、当日五项完整且至少 3 店可比时，GMV、UV、推广 ROI、低退款率、平台评分分别按百分位加权 30、15、20、20、15 分。各平台之间不按原始分或综合分排序。'
const gap =
  '下滑榜排除上架不足 7 天、前日成交低于 100 元或买家少于 3 人的商品。缺少基数时只列为待核线索。'
const refundRule =
  '支付日净额与退款率共用同一组有支付基数和匹配退款金额的店铺。当日成功退款可能来自更早订单。'
const adRule =
  '店铺 ROI 按有归因的推广成交额合计除以匹配的花费合计。商品净 ROI 按推广净成交额除以花费。无效指有花费且净成交为零。'
function cellText(v: ReactNode): string {
  if (v == null) return ''
  if (Array.isArray(v)) return v.map(cellText).join(' ')
  if (
    isValidElement<{ s?: Shop; value?: number; unit?: string; children?: ReactNode; raw?: string }>(v)
  ) {
    const p = v.props
    if (p.raw) return p.raw
    if (p.s) return p.s.p + ' ' + p.s.name
    if (v.type === Change) return p.value == null ? '' : fmt(p.value, 2) + (p.unit ?? '%')
    return cellText(p.children)
  }
  return String(v)
}
function compare(a: ReactNode, b: ReactNode) {
  const x = cellText(a).replace(/[¥,%]/g, ''),
    y = cellText(b).replace(/[¥,%]/g, '')
  if (x && y && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) return Number(x) - Number(y)
  return x.localeCompare(y, 'zh-CN', { numeric: true })
}
type Row = { id: string | number; cells: ReactNode[]; view?: View; search?: string }
function row(
  id: string | number,
  cells: ReactNode[],
  type?: string,
  k?: string | number,
  search = '',
): Row {
  return { id, cells, view: type ? { type, key: k ?? id } : undefined, search }
}
function saveCSV(data: string[][], file: string) {
  const csv = data
    .map((r) => r.map((v) => '"' + v.replace(/^\s*[=+@-]/, "'$&").replaceAll('"', '""') + '"').join(','))
    .join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
  a.download = file + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 500)
}
export function download(r: Report) {
  saveCSV(
    [
      [
        '数据类型',
        '日期',
        '平台',
        '店铺',
        '官方店号或模拟编号',
        '运营组',
        'GMV',
        '订单',
        '成交人数',
        '推广费',
        '退款额',
        '评价数',
        '状态',
      ],
      ...r.shops.map((s) => [
        r.mode === 'demo' ? '模拟' : '实采',
        r.day,
        s.p,
        s.name,
        s.id,
        s.team,
        ...[s.sales, s.orders, s.buyers, s.ad, s.refund, s.reviews, s.state].map((x) => String(x ?? '')),
      ]),
    ],
    r.day + '-' + r.mode + '-店铺',
  )
}
function Grid({
  head,
  rows,
  search = false,
  tools,
}: {
  head: string[]
  rows: Row[]
  search?: boolean
  tools?: ReactNode
}) {
  const { show, r } = useDash(),
    page = useContext(PageContext),
    [text, set] = useState('')
  const query = search ? (page?.params.get('q') ?? text) : ''
  const size = [20, 50].find((n) => n === Number(page?.params.get('size'))) || 10
  const number = Math.max(Math.trunc(Number(page?.params.get('page')) || 1), 1)
  const list = rows.filter((x) =>
    [x.search, ...x.cells.map(cellText)].join(' ').toLowerCase().includes(query.toLowerCase().trim()),
  )
  return (
    <>
      <div className="gridTools">
        {tools}
        {search && (
          <Input
            allowClear
            prefix={<Search size={14} />}
            placeholder="搜索店铺、商品或关键词"
            value={query}
            onChange={(e) => (page ? page.change({ q: e.target.value }, true) : set(e.target.value))}
          />
        )}
        {page && (
          <>
            <span className="resultTotal">共 {list.length} 条</span>
            <Button
              icon={<Download size={14} />}
              disabled={!list.length}
              onClick={() =>
                saveCSV(
                  [head, ...list.map((x) => x.cells.map(cellText))],
                  r.day + '-' + r.mode + '-' + head.slice(0, 2).join('-'),
                )
              }
            >
              导出明细
            </Button>
          </>
        )}
      </div>
      <Table<Row>
        rowKey="id"
        className={page ? 'dataGrid' : ''}
        size="small"
        dataSource={list}
        tableLayout="auto"
        scroll={{ x: Math.max(head.length * 100, 490) }}
        pagination={
          list.length > 10
            ? {
                pageSizeOptions: [10, 20, 50],
                showSizeChanger: true,
                ...(page
                  ? {
                      current: Math.min(number, Math.ceil(list.length / size)),
                      pageSize: size,
                      onChange: (p: number, s: number) =>
                        page.change({ page: String(s === size ? p : 1), size: String(s) }),
                    }
                  : {}),
                defaultPageSize: 10,
                showTotal: page ? undefined : (n) => '共 ' + n + ' 条',
              }
            : false
        }
        onRow={(o) => ({
          className: o.view ? 'selectable' : '',
          onClick: () => o.view && show(o.view),
          tabIndex: o.view ? 0 : -1,
          onKeyDown: (e) => {
            if (e.key === 'Enter' && o.view) show(o.view)
          },
        })}
        columns={head.map((title, i) => ({
          title,
          key: i,
          render: (_, r) => r.cells[i] ?? '—',
          align:
            i === 0 || ['店铺', '商品 / 店铺', '分类', '运营组', '原因', '负责人'].includes(title)
              ? 'left'
              : 'right',
          sorter: (a, b) => compare(a.cells[i], b.cells[i]),
        }))}
      />
    </>
  )
}
function Stats({ data }: { data: Record<string, ReactNode> }) {
  return (
    <Descriptions
      size="small"
      bordered
      column={2}
      items={Object.entries(data).map(([label, children]) => ({
        key: label,
        label,
        children: children ?? '—',
      }))}
    />
  )
}
const note = (s: string) => <Alert type="info" showIcon title={s} />
const shopRow = (s: Shop, cells: ReactNode[]) =>
  row(s.idx, [<Name s={s} />, ...cells], 'store', s.idx, [s.name, s.id, s.p, s.team].join(' '))
const itemRow = (x: Item, cells: ReactNode[]) =>
  row(
    key(x),
    [short(x), <Name s={x.s} />, ...cells],
    'item',
    key(x),
    [x.title, x.id, x.s.name, x.s.p].join(' '),
  )
const headGoods = ['商品', '店铺']
function Evidence({ t }: { t: Issue }) {
  const { go } = useDash(),
    [a, v] = t.action.split(':')
  const onClick = () => {
    if (a === 'case') go('reviews', '#' + v)
    else if (a === 'sku') go('item', t.shop + '~' + v)
    else if (a === 'scDetail') go('scores', t.shop)
    else if (a === 'rr') go('refund', undefined, 2)
    else go('store', t.shop)
  }
  return <Link onClick={onClick}>查看原始依据</Link>
}
function Edit({ issue: t }: { issue: Issue }) {
  const { update, r } = useDash(),
    { message } = App.useApp()
  const [form] = Form.useForm(),
    [saving, set] = useState(false)
  const commit = async (action: string) => {
    try {
      const v = await form.validateFields()
      set(true)
      await update(t, { action, owner: v.owner, note: v.note ?? '', verify: v.verify ?? '' })
      message.success('已保存到本机数据库')
    } catch (e) {
      if (e instanceof Error) message.error(e.message)
    } finally {
      set(false)
    }
  }
  return (
    <>
      <h3>
        <Name s={shopOf(r, t.shop)} />　{t.label}
      </h3>
      <p>{t.why}</p>
      <Evidence t={t} />
      <Tag>{phases[t.phase]}</Tag>
      <Form layout="vertical" form={form} initialValues={t}>
        <Form.Item name="owner" label="负责人或运营组" rules={[{ required: true, whitespace: true }]}>
          <Input maxLength={40} />
        </Form.Item>
        <Form.Item
          name="note"
          label="处理措施与结果"
          rules={[{ required: t.phase === 1, whitespace: true }]}
        >
          <Input.TextArea rows={3} maxLength={500} readOnly={t.phase === 2} />
        </Form.Item>
        <Form.Item
          name="verify"
          label="复查人、结论与改善情况"
          rules={[{ required: t.phase === 2, whitespace: true }]}
        >
          <Input.TextArea maxLength={500} rows={2} disabled={t.phase !== 2} />
        </Form.Item>
        <Space>
          {t.phase === 2 && (
            <Button disabled={saving} onClick={() => commit('return')}>
              退回处理
            </Button>
          )}
          <Button
            type="primary"
            loading={saving}
            onClick={() => commit(['assign', 'submit', 'approve', 'reopen'][t.phase])}
          >
            {['指派并处理', '提交复查', '复查通过并关闭', '重新打开'][t.phase]}
          </Button>
        </Space>
      </Form>
      <h3>操作记录</h3>
      {t.log.length ? (
        <Timeline
          items={t.log
            .slice()
            .reverse()
            .map((e) => ({
              content: (
                <>
                  {new Date(e.at).toLocaleString('zh-CN')}　{e.owner}　{phases[e.previous]} →{' '}
                  {phases[e.phase]}
                  <br />
                  {e.verify || e.note}
                </>
              ),
            }))}
        />
      ) : (
        <p>尚无本地操作。</p>
      )}
    </>
  )
}
function Reviews({ v }: { v: View }) {
  const { r, go } = useDash(),
    page = useContext(PageContext),
    [q, set] = useState(''),
    [choice, select] = useState(String(v.key || '全部'))
  const f = page ? String(v.key || '全部') : choice
  const list = r.reviews.filter((x) => {
    const s = shopOf(r, x.shop)
    return (
      [s.p, s.name, x.id, x.desc, x.text, x.title, x.reason].join(' ').includes(q.trim()) &&
      (f === '全部' ||
        f === x.reason ||
        (f === '星级待核' && x.level == null) ||
        (f === '确认差评' && x.level != null && x.level <= 2) ||
        (f === '五星评价' && x.level === 5) ||
        (f === '待跟进' && x.pending) ||
        (f === '已跟进' && x.pending === false) ||
        f === '#' + x.index ||
        f === '@' + r.reviews.indexOf(x))
    )
  })
  const opts = [
    ...new Set([
      '全部',
      ...(r.reviews.map((x) => x.reason).filter(Boolean) as string[]),
      ...(r.mode === 'demo' ? ['待跟进', '已跟进'] : ['星级待核', '五星评价', '确认差评']),
      f,
    ]),
  ]
  if (page)
    return (
      <Grid
        head={['评价原文', '商品 / 店铺', '时间', '星级', '原因', '跟进状态']}
        search
        tools={
          <Select
            style={{ width: 148 }}
            value={f}
            onChange={(filter) => page.change({ filter, q: '' })}
            options={opts.map((value) => ({ value, label: value === '全部' ? '全部评价' : value }))}
          />
        }
        rows={list.map((x) => {
          const s = shopOf(r, x.shop),
            i = r.reviews.indexOf(x)
          return row(
            i,
            [
              <span className="comment">{x.text || '未填写文字评价'}</span>,
              <div className="reviewShop">
                <strong title={x.title}>{short(x)}</strong>
                <Name s={s} />
              </div>,
              x.at.slice(11, 16),
              <Tag color={x.level == null ? 'gold' : x.level <= 2 ? 'red' : 'green'}>
                {x.level == null ? '待核' : x.level + ' 星'}
              </Tag>,
              x.reason || '—',
              x.pending == null ? (
                '—'
              ) : (
                <span className={'state st' + (x.pending ? 0 : 3)}>
                  {x.pending ? '待跟进' : '已跟进'}
                </span>
              ),
            ],
            'review',
            i,
            x.id + x.title + x.desc + x.at,
          )
        })}
      />
    )
  return (
    <>
      {note(
        r.mode === 'demo'
          ? '以下为模拟差评。按原因和处理进度筛选。'
          : '按评价发表时间查询。缺少星级的主评不判定为好评或差评。',
      )}
      {v.type !== 'review' && (
        <Space.Compact block>
          <Select
            value={f}
            onChange={select}
            style={{ width: 165 }}
            options={opts.map((value) => ({ value, label: /^[#@]/.test(value) ? '关联记录' : value }))}
          />
          <Input
            value={q}
            allowClear
            placeholder="搜索店铺、商品、规格或原文"
            onChange={(e) => set(e.target.value)}
          />
        </Space.Compact>
      )}
      {v.type !== 'review' && <b>共 {list.length} 条</b>}
      {list.map((x, i) => {
        const s = shopOf(r, x.shop),
          issue = r.issues.find((t) => t.action === 'case:' + x.index)
        return (
          <Card
            size="small"
            key={i}
            title={<Name s={s} />}
            extra={
              <Tag color={x.level == null ? 'gold' : x.level <= 2 ? 'red' : 'green'}>
                {x.level == null ? '星级待核' : x.level + ' 星'}
              </Tag>
            }
          >
            <p>
              {x.at}　{x.reason}　{x.pending == null ? '' : x.pending ? '待跟进' : '已跟进'}
            </p>
            <blockquote>{x.text || '未填写文字评价'}</blockquote>
            <p>
              商品　{x.title}
              <br />
              编号　{x.id}
              <br />
              规格　{x.desc}
            </p>
            <Space>
              <Link onClick={() => go('item', x.shop + '~' + x.id)}>查看商品</Link>
              {issue && <Link onClick={() => go('issue', issue.id)}>处理记录</Link>}
              {s.url && (
                <a href={s.url} target="_blank" rel="noreferrer">
                  平台评价管理
                </a>
              )}
            </Space>
          </Card>
        )
      })}
      {!list.length && <Empty description="没有匹配评价" />}
    </>
  )
}
function ItemPanel({ g }: { g: Item }) {
  const { go, r } = useDash(),
    x = signals(g),
    family = families(r).find((z) => z.code === g.code)
  const match = r.reviews.filter((a) => a.id === g.id && a.shop === g.s.idx)
  return (
    <>
      <h3>{g.title}</h3>
      <div>
        <Name s={g.s} />
        　商品 ID {g.id}
      </div>
      <Stats
        data={{
          昨日成交: cash(g.value),
          较前日: <Change value={g.change} />,
          [g.kind]: fmt(g.uv, 0),
          转化率: pct(ratio(g.cr, 100)),
          店铺转化率: pct(g.s.shopRate),
          成交数量: g.qty + g.unit,
          加购件数: fmt(g.cart, 0),
          收藏人数: fmt(Array.isArray(g.collect) ? g.collect.at(-1) : g.collect, 0),
        }}
      />
      {note('单品下滑核验：' + g.rule + '。' + gap)}
      {g.days ? (
        <Trend day={r.day} series={[{ name: '成交金额', data: g.days }]} cls="largeChart" />
      ) : (
        note('缺连续 7 日单品记录，仅展示已取得的单日数据。')
      )}
      <Stats
        data={{
          推广花费: cash(g.spend),
          净ROI: fmt(ratio(g.adNet, g.spend)),
          当日退款: cash(g.refund),
          支付日退款率: pct(ratio(g.paidRefund, g.value)),
          有星级评价: g.rated,
          确认差评: g.rated ? g.negative : '—',
          可售库存: g.stock,
          公司款号: family ? (
            <Link onClick={() => go('family', g.code)}>{g.code}</Link>
          ) : (
            g.code || '待关联'
          ),
        }}
      />
      <h3>机会筛查</h3>
      <p>
        {x.hits.join('、') || '暂无确认信号'}。
        {x.ready ? '符合试投演示条件，建议小范围验证。' : '请先确认成交规模、售后风险和数据覆盖。'}
      </p>
      {g.carts && (
        <Grid
          head={['日期', '加购', '收藏', '自然成交']}
          rows={g.carts.map((n, i) =>
            row(i, [
              dayLabel(r.day, g.carts!.length - 1 - i),
              n,
              Array.isArray(g.collect) ? g.collect[i] : null,
              cash(g.organic?.[i]),
            ]),
          )}
        />
      )}
      {match.map((x) => (
        <blockquote key={x.at}>
          {x.at}　{x.text || '无文字主评'}
        </blockquote>
      ))}
      <Link onClick={() => go('store', g.s.idx)}>查看所属店铺</Link>
    </>
  )
}

export default function Details({ v }: { v: View }) {
  const { r, go } = useDash(),
    { type, key: k } = v
  const page = useContext(PageContext)
  const [localTab, localSet] = useState(
    v.tab ?? (type === 'queue' ? 4 : type === 'ads' ? Number(k) || 0 : 0),
  )
  const n = page ? (v.tab ?? 0) : localTab
  const set = (value: number) => (page ? page.change({ tab: String(value), q: '' }) : localSet(value))
  const [localCategory, localPick] = useState(String(k || 'all'))
  const category = page ? String(k || 'all') : localCategory
  const pick = (value: string) => (page ? page.change({ filter: value, q: '' }) : localPick(value))
  const tabs = (labels: string[], hint?: string) => (
    <div className="tableModes">
      <Seg labels={labels} value={n} set={set} />
      {hint && (
        <Tooltip title={hint} placement="bottomLeft">
          <button className="definition" aria-label="查看统计口径">
            <CircleHelp size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  )
  const shops = r.shops,
    all = items(r),
    empty = <Empty description="当前范围没有可用记录" />
  switch (type) {
    case 'review':
      return <Reviews v={{ type: 'reviews', key: '@' + k }} />
    case 'reviews':
      return <Reviews v={v} />
    case 'queue': {
      const a = r.issues.filter(
        (x) =>
          (category === 'all' || x.type === category) &&
          (n === -1 || (n === 4 ? x.phase !== 3 : x.phase === n)),
      )
      return (
        <>
          <Grid
            tools={
              <Space>
                <Select
                  style={{ width: 130 }}
                  value={category}
                  onChange={pick}
                  options={['all', ...new Set(r.issues.map((x) => x.type))].map((value) => ({
                    value,
                    label: value === 'all' ? '全部类型' : value,
                  }))}
                />
                <Select
                  style={{ width: 130 }}
                  value={n}
                  onChange={set}
                  options={['全部状态', ...phases, '未关闭'].map((label, i) => ({
                    label,
                    value: i - 1,
                  }))}
                />
              </Space>
            }
            search
            head={['事项', '店铺', '分类', '负责人', '状态']}
            rows={a.map((x) => {
              const s = shopOf(r, x.shop)
              return row(
                x.id,
                [
                  x.label,
                  <Name s={s} />,
                  x.type,
                  x.owner || '待指派',
                  <span className={'state st' + x.phase}>{phases[x.phase]}</span>,
                ],
                'issue',
                x.id,
                s.name + s.p + x.why,
              )
            })}
          />
        </>
      )
    }
    case 'issue': {
      const x = r.issues.find((t) => t.id === k)
      return x ? <Edit key={x.version} issue={x} /> : empty
    }
    case 'diagnose':
      return <DiagnosisPane />
    case 'funnel': {
      const a = shops.filter((s) => s.sales != null)
      return (
        <>
          {note(
            '按店铺汇总，访客和买家跨店不去重。金额依次替换访客数、转化率与客单价，属于算术分解，不能直接推断原因。',
          )}
          <Grid
            head={['环节', '前日', '昨日', '变化']}
            rows={['曝光', '访问', '意向', '支付买家'].map((t, i) => {
              const pre = total(
                  a.map((x) => [x.exposeBefore, x.visitBefore, x.intentBefore, x.buyerBefore][i]),
                ),
                now = total(a.map((x) => [x.expose, x.visitors, x.intent, x.buyers][i]))
              return row(i, [t, fmt(pre, 0), fmt(now, 0), <Change value={delta(now, pre)} />])
            })}
          />
          {r.effects.length ? (
            <>
              <h3>GMV 变化 {cash(total(r.effects.map((e) => e.impact)))}</h3>
              <Grid
                head={['因素', '前日', '昨日', '相对变化', '影响额']}
                rows={r.effects.map((x, i) => {
                  const f = i === 0 ? (a: number) => fmt(a, 0) : i === 1 ? pct : cash
                  return row(i, [
                    x.key,
                    f(x.previous),
                    f(x.current),
                    <Change value={x.change} />,
                    cash(x.impact),
                  ])
                })}
              />
            </>
          ) : (
            note('缺少同口径的两日数据，暂不拆解。')
          )}
        </>
      )
    }
    case 'scores': {
      const list = changed(r),
        s = list.find((x) => x.idx === k)
      if (s)
        return (
          <>
            <h3>
              <Name s={s} />　{s.score}
            </h3>
            <Trend day={r.day} series={[{ name: '店铺评分', data: s.curve! }]} cls="largeChart" />
            <Grid
              head={['分项', '前日', '昨日', '变化']}
              rows={(s.scoreItems || []).map((x) =>
                row(x.key, [
                  x.key,
                  x.series.at(-2),
                  x.series.at(-1),
                  <Change value={x.delta} digits={2} unit="" />,
                ]),
              )}
            />
            <Link onClick={() => go('store', s.idx)}>店铺明细</Link>
          </>
        )
      return (
        <>
          {tabs(['全部变化', '上升', '下降'], '仅显示评分发生变化的店铺。跨平台不直接比较分值。')}
          {list.length ? (
            <Grid
              search
              head={['店铺', '前日', '昨日', '变化', '异动分项']}
              rows={list
                .filter((x) => !n || (n === 1 ? x.delta! > 0 : x.delta! < 0))
                .map((x) =>
                  row(
                    x.idx,
                    [
                      <Name s={x} />,
                      x.curve?.at(-2),
                      x.curve?.at(-1),
                      <Change value={x.delta} digits={2} unit="" />,
                      x.scoreItems
                        ?.filter((y) => y.delta)
                        .map((y) => y.key + (y.delta > 0 ? '↑' : '↓'))
                        .join('、'),
                    ],
                    'scores',
                    x.idx,
                    x.name + x.p,
                  ),
                )}
            />
          ) : (
            <Empty description="无可比异动，单日评分请查看店铺明细" />
          )}
        </>
      )
    }
    case 'trend': {
      const t = trends(r, n, Number(k) || 7)
      return (
        <>
          <div className="trendControl">
            {tabs(t.keys)}
            {page && r.mode === 'demo' && (
              <Seg
                labels={['近 7 日', '近 30 日']}
                value={Number(k) === 30 ? 1 : 0}
                set={(i) => page.change({ filter: i ? '30' : '7' })}
              />
            )}
          </div>
          <div className="trendLegend">
            {t.series.map((x, i) => (
              <span key={x.name}>
                <i style={{ background: colors[i] }} />
                {x.name}
              </span>
            ))}
          </div>
          {t.series.length ? (
            <>
              <Trend day={r.day} series={t.series} dates={t.dates} cls="largeChart" />
              <Grid
                head={['日期', ...t.series.map((x) => x.name), '合计']}
                rows={t.dates.map((d, i) =>
                  row(i, [d, ...t.series.map((x) => fmt(x.data[i])), fmt(t.totals[i])]),
                )}
              />
            </>
          ) : (
            empty
          )}
        </>
      )
    }
    case 'directory':
    case 'stores': {
      const a = (type === 'directory' ? shops : storeOrder(r, n)).filter((s) => !k || s.team === k)
      return (
        <>
          {type === 'stores' && !k ? tabs(storeLabels, rule) : note(rule)}
          {n === 4 && !k ? (
            <Grid
              head={['运营组', '店铺数', '成交', '订单', '花费', '退款']}
              rows={[...new Set(a.map((x) => x.team))].filter(Boolean).map((t) => {
                const b = a.filter((s) => s.team === t)
                return row(
                  t,
                  [
                    t,
                    b.length,
                    cash(total(b.map((s) => s.sales))),
                    fmt(total(b.map((s) => s.orders)), 0),
                    cash(total(b.map((s) => s.ad))),
                    cash(total(b.map((s) => s.refund))),
                  ],
                  'stores',
                  t,
                )
              })}
            />
          ) : (
            <Grid
              search
              head={['店铺', '运营组', '成交', '较前日', '订单', '访客', '访客变化', '综合分', '状态']}
              rows={a.map((s) =>
                shopRow(s, [
                  s.team || '—',
                  cash(s.sales),
                  <Change value={s.change} />,
                  s.orders,
                  s.visitors,
                  <Change value={delta(s.visitors, s.visitBefore)} />,
                  fmt(s.rank?.score, 1),
                  s.state,
                ]),
              )}
            />
          )}
        </>
      )
    }
    case 'store': {
      const s = shopOf(r, Number(k))
      if (!s) return empty
      return (
        <>
          <h3>
            <Name s={s} />　{s.team}
          </h3>
          {s.why && note(s.why)}
          <Stats
            data={{
              店铺编号: s.id || '待确认',
              数据状态: s.state,
              成交: cash(s.sales),
              较前日: <Change value={s.change} />,
              订单: s.orders,
              访客: s.visitors,
              推广: cash(s.ad),
              '推广 ROI': fmt(ratio(s.adRevenue, s.ad)),
              退款: cash(s.refund),
              支付日退款率: pct(s.refRate),
              平台评分: s.score,
              综合分: s.rank ? fmt(s.rank.score, 1) + ' / ' + s.rank.peers + ' 家可比' : '样本不足',
              ...s.extra,
            }}
          />
          {s.series?.成交 && (
            <Trend
              day={r.day}
              series={[{ name: '成交', data: s.series.成交.slice(-7) }]}
              cls="largeChart"
            />
          )}
          {s.quality && note(s.quality)}
          {(() => {
            const shopPeople =
              s.people?.length
                ? s.people
                : s.p === '天猫' && r.shops.filter((x) => x.p === '天猫').length === 1
                  ? r.people
                  : undefined
            return shopPeople?.length ? (
              <>
                <h3>天猫客户转化</h3>
                <Grid
                  head={Object.keys(shopPeople[0])}
                  rows={shopPeople.map((x, i) => row(i, Object.values(x)))}
                />
              </>
            ) : null
          })()}
          {(() => {
            const shopChannels =
              s.channels?.length
                ? s.channels
                : s.p === '抖音' && r.shops.filter((x) => x.p === '抖音').length === 1
                  ? r.channels
                  : undefined
            return shopChannels?.length ? (
              <>
                <h3>抖音成交渠道</h3>
                <Grid
                  head={['载体', '金额', '占比']}
                  rows={shopChannels.map((x, i) => row(i, [x.载体, x.金额, x.占比]))}
                />
              </>
            ) : null
          })()}
          <Grid
            search
            head={['商品', '商品 ID', '流量', 'GMV', '数量']}
            rows={all
              .filter((g) => g.s === s)
              .map((g) =>
                row(
                  key(g),
                  [short(g), g.id, g.uv, cash(g.value), g.qty + g.unit],
                  'item',
                  key(g),
                  g.title,
                ),
              )}
          />
        </>
      )
    }
    case 'item': {
      const x = all.find((g) => key(g) === k)
      if (x) return <ItemPanel g={x} />
      const s = shops.find((x) => String(k).startsWith(x.idx + '~')),
        ad = s?.adDetail?.find((a) => s.idx + '~' + a.id === k)
      return s && ad ? (
        <>
          <Name s={s} />
          {ad.title}
          {note('仅有推广明细，尚未关联到商品日报。')}
          <Stats
            data={{ 花费: cash(ad.cost), 净成交: cash(ad.net), 点击: ad.click, 成交: cash(ad.gross) }}
          />
        </>
      ) : (
        empty
      )
    }
    case 'products': {
      const list =
        n === 0
          ? [...bigDrop(r), ...unchecked(r)]
          : n === 1
            ? opportunities(r)
            : n === 2
              ? highTraffic(r)
              : all.sort((a, b) => b.value - a.value)
      return (
        <>
          {tabs(
            productLabels,
            [
              gap,
              '成交至少 100 元、流量至少 30，结合转化、自然成交、收藏加购、推广和售后筛查。单品页可查看证据。',
              '至少 100 名访客，成交为零。点击次数不算访客。',
              '按昨日 GMV 排序，贡献以当前筛选的店铺 GMV 为分母。',
              '按店铺与商品 ID 联合定位。',
            ][n],
          )}
          <Grid
            search
            head={[
              ...headGoods,
              '成交',
              '变化',
              '流量',
              n === 1 ? '机会信号' : n === 3 ? '贡献' : '对比依据',
            ]}
            rows={list.map((x) =>
              itemRow(x, [
                cash(x.value),
                <Change value={x.change} />,
                x.uv,
                n === 1
                  ? signals(x).hits.join('、')
                  : n === 3
                    ? pct(ratio(x.value, r.summary.sales))
                    : x.rule,
              ]),
            )}
          />
        </>
      )
    }

    case 'ads':
      return (
        <>
          {tabs(adLabels, adRule)}
          {[0, 3, 4].includes(n) ? (
            <Grid
              search
              head={['店铺', '消耗', '预算', '归因成交', 'ROI', 'ROI 变化']}
              rows={adStores(r, n).map((x) =>
                shopRow(x, [
                  cash(x.ad),
                  cash(x.budget),
                  cash(x.adRevenue),
                  fmt(Number(x.results?.roi)),
                  <Change value={delta(Number(x.results?.roi), x.roiPrior)} />,
                ]),
              )}
            />
          ) : (
            <Grid
              search
              head={[...headGoods, '花费', '净成交', '净 ROI', '成交成本']}
              rows={adSet(r, n).map((x) =>
                row(
                  x.s.idx + '~' + x.id,
                  [
                    short(x),
                    <Name s={x.s} />,
                    cash(x.cost),
                    cash(x.net),
                    fmt(ratio(x.net, x.cost)),
                    cash(ratio(x.cost, x.purchases)),
                  ],
                  'item',
                  undefined,
                  x.s.name + x.title + x.id + x.s.p,
                ),
              )}
            />
          )}
        </>
      )
    case 'refund':
      return (
        <>
          {tabs(
            page ? ['原因分解', '店铺集中度', '商品集中度', '退款率异动'] : refLabels,
            n === 0 && r.mode === 'demo'
              ? '按退款发生日归集，每笔退款仅计入一个主因。点击上方原因查看该项的店铺占比。'
              : refundRule,
          )}
          {!n ? (
            r.mode === 'real' ? (
              note('实采日报缺少退款原因，请切换至店铺或商品。')
            ) : (
              <Grid
                search
                head={['店铺', '当日退款', ...refundKeys]}
                rows={shops
                  .filter((s) => s.refunds)
                  .sort((a, b) => Number(b.refund) - Number(a.refund))
                  .map((s) =>
                    shopRow(s, [cash(s.refund), ...refundKeys.map((_, i) => cash(s.refunds?.[i]))]),
                  )}
              />
            )
          ) : n === 1 ? (
            <Grid
              search
              head={['店铺', '当日退款', '占比', '单数', '支付日退款率']}
              rows={shops.map((s) =>
                shopRow(s, [
                  cash(s.refund),
                  pct(ratio(s.refund, r.summary.refund)),
                  s.orderRefund,
                  pct(s.refRate),
                ]),
              )}
            />
          ) : (
            <Grid
              search
              head={[...headGoods, '当日退款', '支付日退款率', '前日退款率']}
              rows={refundProducts(r, n).map((x) =>
                itemRow(x, [cash(x.refund), pct(ratio(x.paidRefund, x.value)), pct(x.prevRate)]),
              )}
            />
          )}
        </>
      )
    case 'reason':
      return (
        <>
          <h3>{reasonList(r).find((x) => x.i === k)?.name}</h3>
          <Grid
            search
            head={['店铺', '退款额', '占本店退款']}
            rows={shops
              .filter((x) => x.refunds)
              .sort((a, b) => b.refunds![Number(k)] - a.refunds![Number(k)])
              .map((x) =>
                shopRow(x, [cash(x.refunds![Number(k)]), pct(ratio(x.refunds![Number(k)], x.refund))]),
              )}
          />
        </>
      )
    case 'matrix':
      return (
        <>
          {tabs(familyMetrics)}
          {note('以公司款号匹配，按当前筛选合并各平台店铺。仅展示覆盖至少两个平台的款号。')}
          {families(r).length ? (
            <MatrixTable n={n} full />
          ) : (
            <Link onClick={() => go('products', undefined, 4)}>暂无跨平台匹配，查看商品明细</Link>
          )}
        </>
      )
    case 'family': {
      const g = families(r).find((x) => x.code === k)
      if (!g) return empty
      return (
        <>
          <h3>
            {g.code}　{g.name}　{cash(g.sales)}
          </h3>
          <Grid
            head={['平台', ...familyMetrics]}
            rows={g.by.map((a, i) =>
              row(i, [platforms[i], ...familyMetrics.map((_, j) => mfmt(metric(a, j), j))]),
            )}
          />
          <Grid
            search
            head={[...headGoods, '成交', '数量', '差评']}
            rows={g.list.map((x) => itemRow(x, [cash(x.value), x.qty + x.unit, x.negative]))}
          />
          {r.reviews
            .filter((x) => g.list.some((y) => y.id === x.id && y.s.idx === x.shop))
            .map((x) => (
              <Link key={x.index} onClick={() => go('reviews', '#' + x.index)}>
                {x.text}
              </Link>
            ))}
        </>
      )
    }
    case 'health':
      return (
        <>
          {note('当前读取已保存的日报快照。缺数不会自动重采。')}
          <Grid
            search
            head={['店铺', '状态', '更新时间', '店铺备注']}
            tools={
              page && (
                <Select
                  style={{ width: 140 }}
                  value={k || ''}
                  options={['', '完整', '缺字段', '未采集'].map((value) => ({
                    value,
                    label: value || '全部状态',
                  }))}
                  onChange={(filter) => page.change({ filter: String(filter) })}
                />
              )
            }
            rows={shops
              .filter((s) => !k || s.state === k)
              .map((s) => shopRow(s, [s.state, s.postTime, s.why || s.quality]))}
          />
        </>
      )
    case 'streak':
      return (
        <>
          {note('统计成交连续下滑至少 3 天的店铺或可比商品。')}
          <Grid
            search
            head={['对象', '店铺', '连续天数', '累计变化']}
            rows={streaks(r).map((x) =>
              row(
                x.path + x.id,
                [
                  x.name,
                  <Name s={x.s} />,
                  x.days,
                  <Change value={delta(x.values.at(-1), x.values.at(-1 - x.days))} />,
                ],
                x.path,
                x.id,
                x.s.name + x.s.p,
              ),
            )}
          />
        </>
      )
    case 'profit':
      return (
        <>
          {note(refundRule)}
          {note(
            '模拟经营利润为支付日净额扣除货品、履约、平台和推广费用后的估算。实采缺成本时不推算利润。',
          )}
          <Stats
            data={{
              支付日净额: cash(r.summary.net),
              预估经营利润: cash(total(shops.map((s) => s.profit))),
            }}
          />
          <Grid
            search
            head={['店铺', '支付基数', '匹配退款', '净额', '货品', '履约', '平台', '推广', '利润']}
            rows={shops.map((s) =>
              shopRow(
                s,
                [s.baseMoney, s.paidRefund, s.netPay, s.cogs, s.delivery, s.fees, s.ad, s.profit].map(
                  cash,
                ),
              ),
            )}
          />
        </>
      )
    case 'help':
      return (
        <>
          {Object.entries({
            统计范围:
              '以页头业务日为准，三店为实采快照，50 店为独立模拟。所有合计只计已取得的值，缺失显示横线。',
            '整体 ROI': adRule,
            评价: '差评率为当天一至二星主评条数除以有星级的主评条数。星级待核不计入分母。',
            异常: '仅统计所选业务日未关闭事项涉及的去重店铺，不含历史积压。',
            店铺综合分: rule,
            净额与退款: refundRule,
            商品下滑: gap,
            机会筛选:
              '至少两项机会信号、成交满 100、访客满 30，且支付日退款率不高于 12%、差评率不高于 5%，才标记可试投。以上为演示规则。',
          }).map(([t, s]) => (
            <Card key={t} size="small" title={t}>
              {s}
            </Card>
          ))}
        </>
      )
    default:
      return empty
  }
}
