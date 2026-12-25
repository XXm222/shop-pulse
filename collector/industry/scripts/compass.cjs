const fsLocal = require('node:fs'),
  path = require('node:path')
function runtime() {
  for (const id of ['playwright-core', '../../frontend/node_modules/playwright-core']) {
    try {
      return require(id)
    } catch {}
  }
  throw Error('需要在采集器目录安装 playwright-core，请看使用说明')
}
const { chromium } = runtime()

const { openBitProfile, closeBitProfileIfOwned } = require('./bit_auth.cjs')
const bitApiUrl = (process.env.BIT_API_URL || 'http://127.0.0.1:54345').replace(/\/$/, '')
const bitSeqEnv = Number(process.env.BIT_SEQ || 5)
const bitNameEnv = process.env.BIT_NAME || '抖音'
const autoOpen = process.env.AUTO_OPEN_WINDOW !== '0'
async function connect(n) {
  const prof = await openBitProfile({ bitApiUrl, bitSeq: Number(n || bitSeqEnv), bitName: bitNameEnv, autoOpen })
  const b = await chromium.connectOverCDP('http://127.0.0.1:' + Number(prof.port), {
    timeout: 10000,
    noDefaults: true,
  })
  const ctx = b.contexts()[0]
  ctx._bitProfile = prof
  return ctx
}

const keyword = process.env.INDUSTRY_WORD
if (!keyword || !process.env.CAPTURE_FOLDER) throw Error('请从行业日报任务启动')
const day = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const windowText = day.replaceAll('-', '/') + '-' + day.replaceAll('-', '/')
if (day !== process.env.BUSINESS_DAY) throw Error('日期变化，停止运行')
const root = process.env.CAPTURE_FOLDER
const safe = (url) => url.split(/[?#]/)[0]
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const fs = {
  writeFileSync: (name, data) => {
    const file = path.join(root, path.basename(name))
    fsLocal.writeFileSync(file + '.tmp', data, { mode: 0o600 })
    fsLocal.renameSync(file + '.tmp', file)
  },
}

const readProducts = async ({ p, args, fs, safe, pause }) => {
  const data = await p.evaluate(() => {
    const a = [...document.querySelectorAll('tbody tr')]
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => td.innerText.trim()))
      .filter((a) => a.length === 8 && a[1].includes('价格带'))
    return {
      keyword: document.querySelector('input[placeholder*="按回车键搜索"]')?.value,
      period: document.body.innerText
        .match(/\d{4}\/\d\d\/\d\d\s*-\s*\d{4}\/\d\d\/\d\d/)?.[0]
        .replace(/\s/g, ''),
      category: document.querySelector('.aurora-select-content-value')?.innerText,
      rows: a.map(([index, goods, shop, amount, clicks, sales, conversion]) => ({
        index,
        title: goods.split('\n')[0],
        price: goods.split('价格带').at(-1).trim(),
        shop,
        amount,
        clicks,
        sales,
        conversion,
      })),
    }
  })
  console.log(data.keyword, data.period, data.category, data.rows.length, data.rows[0])
  if (
    !data.category?.includes('卫浴用具') ||
    data.rows.some((x) => !x.title.includes(keyword) || !x.shop || !x.sales) ||
    data.period !== windowText ||
    data.keyword !== keyword ||
    !data.rows.length ||
    data.rows.length > 10
  )
    throw Error('unexpected scope')
  fs.writeFileSync(
    'second/dy-rank.json',
    JSON.stringify({ ...data, source: safe(p.url()), time: new Date().toISOString() }, null, 2),
  )
  return data
}

const readEvidence = async ({ p, fs, safe, args }) => {
  const result = await p.evaluate(() => {
    const v = document.body.innerText
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    const parsePrice = (text) =>
      text.match(/^[¥￥]\s*[0-9][0-9,]*(?:\.[0-9]{1,2})?(?![\d.,])(?=\s*(?:[\u4e00-\u9fa5]|$))/)?.[0] ??
      null
    const field = (a, b) => v.slice(v.indexOf(a) + 1, v.indexOf(b)).join('')
    const id = new URL(location.href).searchParams
    const core = v.slice(v.indexOf('指标配置') + 1)
    const values = {}
    for (const k of [
      '用户支付金额',
      '商品曝光人数',
      '商品点击人数',
      '商品成交人数',
      '商品点击率（人数）',
      '商品点击-成交率（人数）',
      '商品曝光-成交率（人数）',
      '商品成交订单数',
      '商品成交件数',
      '投放贡献成交金额',
    ]) {
      const i = core.indexOf(k)
      if (i >= 0 && core[i + 2] === '-') values[k] = core.slice(i + 1, i + 4).join('')
    }
    return {
      id: id.get('product_id'),
      shopId: id.get('product_shop_id'),
      title: field('竞品详情', '首次上架'),
      listed: field('首次上架', '店铺'),
      shop: field('店铺', '类目'),
      category: field('类目', '30天差评率'),
      bad30: field('30天差评率', '最低到手价'),
      price: parsePrice(v.slice(v.indexOf('最低到手价') + 1, v.indexOf('最低到手价') + 7).join('')),
      period: document.body.innerText
        .match(/\d{4}\/\d\d\/\d\d\s*-\s*\d{4}\/\d\d\/\d\d/)?.[0]
        .replace(/\s/g, ''),
      values,
      skus: [...document.querySelectorAll('tbody tr')]
        .map((e) => e.querySelector('td')?.innerText.trim())
        .filter(Boolean)
        .slice(0, 5),
      restricted: v.find((x) => x.includes('部分数据已作隐藏')),
    }
  })
  if (
    !/^\d+$/.test(result.id) ||
    (!args[2] && !result.title.includes(keyword)) ||
    !result.bad30.endsWith('%') ||
    !result.price ||
    !/^\d{1,3}(?:\.\d+)?%$/.test(result.bad30) ||
    result.period !== windowText ||
    !result.values['用户支付金额'] ||
    (!args[2] && result.title !== args[0]) ||
    result.shop !== args[1] ||
    (args[2] && result.id !== args[2])
  )
    throw Error('wrong detail')
  if (args[2]) return result
  console.log('详情', result.id, result.bad30)
  fs.writeFileSync(
    'second/compass-' + result.id + '.json',
    JSON.stringify({ time: new Date().toISOString(), source: safe(p.url()), ...result }, null, 2),
  )
}

const readWords = async ({ p, fs, pause, safe }) => {
  const rows = []
  for (let i = 1; i <= 3; i++) {
    if (i > 1) {
      await pause(9000)
      await verifyPage(p)
      await p.locator('.aurora-pagination-item-' + i).click()
      await pause(2200)
    }
    const page = await p.evaluate((search) => {
      const t = document.body.innerText
      return {
        date: t.match(/\d{4}\/\d\d\/\d\d\s*-\s*\d{4}\/\d\d\/\d\d/)?.[0].replace(/\s/g, ''),
        category: document.querySelector('.aurora-select-content-value')?.innerText,
        total: Number(
          document
            .querySelector('.aurora-pagination')
            ?.innerText.match(/共\s*([0-9,]+)\s*条/)?.[1]
            ?.replaceAll(',', '') || 0,
        ),
        kw: document.querySelector('input[placeholder="可搜索词名称"]')?.value,
        items: [...document.querySelectorAll('tbody tr')]
          .map((tr) => [...tr.querySelectorAll('td')].map((e) => e.innerText.trim()))
          .filter((a) => a.length === 13 && a[2].includes(search))
          .map((a) => [
            a[1],
            a[2].split('\n')[0],
            ...[3, 4, 5, 6, 7, 9].map((k) => {
              const v = a[k].split('\n')
              return v[1] === '-' ? v.slice(0, 3).join('') : v[0]
            }),
          ]),
      }
    }, keyword)
    if (
      page.kw !== keyword ||
      page.date !== windowText ||
      !page.category?.includes('卫浴用具') ||
      !page.items.length ||
      page.items.length !== (page.total ? Math.min(10, page.total - (i - 1) * 10) : 10) ||
      ((i > 1 || page.items.length >= 4) &&
        Number(page.items.at(-1)[0]) !== rows.length + page.items.length)
    )
      throw Error(JSON.stringify([page.kw, page.date, page.items.length, page.items.at(-1)]))
    for (const [j, item] of page.items.entries()) {
      item[0] = j + 1 + (i - 1) * 10
      rows.push(item)
    }
    if (new Set(rows.map((x) => x[1])).size !== rows.length) throw Error('搜索结果重复，停止翻页')
    console.log('搜索词', rows.length)
    fs.writeFileSync(
      'second/dy-words.json',
      JSON.stringify(
        {
          source: safe(p.url()),
          date: page.date,
          category: page.category,
          time: new Date().toISOString(),
          rows,
        },
        null,
        2,
      ),
    )
    if (page.total && rows.length >= page.total) break
  }
}

async function verifyPage(p) {
  if (new URL(p.url()).hostname !== 'compass.jinritemai.com') throw Error('非电商罗盘页面，停止')
  const txt = await p.locator('body').innerText()
  if (/安全验证|请完成验证|访问频繁|请先登录|扫码登录|权限不足|请重新登录/.test(txt))
    throw Error('请由运营检查验证、登录或权限提示')
}
async function dateAndQuery(p, mode) {
  p.setDefaultTimeout(8500)
  const base = 'https://compass.jinritemai.com/shop/chance/rank-' + mode
  const resp = await p.goto(base, { waitUntil: 'domcontentloaded', timeout: 25000 })
  if (!resp?.ok()) throw Error('未能打开授权页')
  await pause(2400)
  await verifyPage(p)
  await p.getByText('近1天', { exact: true }).filter({ visible: true }).click()
  await pause(2300)
  await verifyPage(p)
  const input =
    mode === 'product'
      ? p.locator('input[placeholder*="按回车键搜索"]')
      : p.getByPlaceholder('可搜索词名称')
  await input.fill(keyword)
  await input.press('Enter')
  await pause(3200)
  await verifyPage(p)
}
async function run() {
  if (fsLocal.existsSync(path.join(root, '完成.json'))) {
    console.log(day, '已有记录，不重复访问。')
    return
  }
  const c = await connect(5)
  fsLocal.mkdirSync(root, { recursive: true })
  const lock = path.join(root, '运行中')
  fsLocal.writeFileSync(lock, '执行时请勿删除', { flag: 'wx' })
  try {
    const p = await c.newPage()
    try {
      await dateAndQuery(p, 'product')
      await verifyPage(p)
      const r = await readProducts({ p, fs, safe, pause, args: [] })
      await pause(8500)
      await verifyPage(p)
      const detail = p
        .locator('tbody tr')
        .filter({ hasText: r.rows[0].title })
        .first()
        .getByText('查看详情', { exact: true })
      const [q] = await Promise.all([p.waitForEvent('popup', { timeout: 13000 }), detail.click()])
      try {
        await q.waitForLoadState('domcontentloaded', { timeout: 16000 })
        await pause(4000)
        await verifyPage(q)
        await readEvidence({ p: q, fs, safe, args: [r.rows[0].title, r.rows[0].shop] })
      } finally {
        await q.close({ runBeforeUnload: false })
      }
      await pause(8600)
      await dateAndQuery(p, 'search')
      await readWords({ p, fs, pause, safe })
      fs.writeFileSync(
        '完成.json',
        JSON.stringify({ day, keyword, observedAt: new Date().toISOString(), rows: r.rows.length }),
      )
      console.log('完成', root)
    } finally {
      await p.close({ runBeforeUnload: false }).catch(() => {})
      await closeBitProfileIfOwned({ bitApiUrl, profile: c._bitProfile })
    }
  } finally {
    fsLocal.unlinkSync(lock)
  }
}
module.exports = { readEvidence, verifyPage, dateAndQuery, readProducts, readWords, connect }
if (require.main === module)
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(
        '本次已停止，请人工核对罗盘页面和日期。',
        err.message
          .split('\n')[0]
          .replace(/https?:\S+/g, '[地址省略]')
          .slice(0, 150),
      )
      process.exit(1)
    })
