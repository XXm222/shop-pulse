// Bit 4. Read only rendered search cards and official reports. Never visit a product page.
const fs = require('node:fs'),
  path = require('node:path')
const readList = require('./search_cards.cjs')
const { tryReloginOnce, openBitProfile, closeBitProfileIfOwned } = require('./bit_auth.cjs')
function library() {
  for (const mod of ['playwright-core', '../../node_modules/playwright-core', '../../../frontend/node_modules/playwright-core']) {
    try {
      return require(mod)
    } catch {}
  }
  throw Error('未找到 playwright-core')
}
const { chromium } = library()
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const { CAPTURE_FOLDER: folder, BUSINESS_DAY: day, INDUSTRY_WORD: word } = process.env
const bitApiUrl = (process.env.BIT_API_URL || 'http://127.0.0.1:54345').replace(/\/$/, '')
const bitSeq = Number(process.env.BIT_SEQ || 4)
const bitName = process.env.BIT_NAME || '淘宝'
const autoOpen = process.env.AUTO_OPEN_WINDOW !== '0'
const localDay = (offset) =>
  new Date(Date.now() - offset * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const category = '沐浴桶/沐浴盆'
const base = 'https://sycm.taobao.com/mc/free/'
async function bit(op, body = {}) {
  const response = await fetch(bitApiUrl + '/browser/' + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const x = await response.json()
  if (!x.success) throw Error('Bit unavailable')
  return x.data
}
async function check(p, host) {
  if (
    new URL(p.url()).hostname !== host ||
    /安全验证|扫码登录|请登录后|验证码登录|访问受限|访问频繁|请完成验证|登录失效|没有访问权限/.test(
      await p.locator('body').innerText(),
    )
  )
    throw Error('授权或页面验证受限')
}
async function navigate(p, url) {
  const r = await p.goto(url, { timeout: 24000, waitUntil: 'domcontentloaded' })
  if (!r?.ok()) throw Error('授权或页面验证受限')
  await wait(2300)
  await tryReloginOnce(p, 'tmall', url)
  await check(p, new URL(url).hostname)
}
const save = (doc) => {
  const file = path.join(folder, 'result.json')
  fs.writeFileSync(file + '.tmp', JSON.stringify(doc, null, 2), { mode: 0o600 })
  fs.renameSync(file + '.tmp', file)
}
async function lists(p) {
  if (!word || day !== localDay(0)) throw Error('快照日期或关键词不正确')
  await navigate(p, 'https://s.taobao.com/search?q=' + encodeURIComponent(word))
  const cards = p.locator('a[class*="doubleCardWrapper"]').first()
  await cards.waitFor()
  const normal = await readList(p, '综合', word)
  await wait(8400)
  await check(p, 's.taobao.com')
  await p.getByText('销量', { exact: true }).filter({ visible: true }).click()
  await wait(3000)
  await check(p, 's.taobao.com')
  await cards.waitFor()
  const sales = await readList(p, '销量', word)
  if (day !== localDay(0) || [normal, sales].some((d) => d.rows.filter((r) => r.position).length < 1))
    throw Error('快照异常')
  const signature = (x) => x.rows.map((r) => r.goods_id + '|' + r.sales).join()
  if (signature(normal) === signature(sales)) throw Error('销量排序没有确认更新')
  save({ day, word, normal, sales })
}
async function reportScope(p) {
  await check(p, 'sycm.taobao.com')
  const picker = p.locator('.common-picker-header:visible').first()
  await picker.waitFor()
  const selected = async () =>
    ((await picker.getAttribute('title')) || '').trim().split('>').at(-1).trim()
  if ((await selected()) !== category) {
    await picker.click()
    await p.locator('input[placeholder="请输入关键字"]:visible').fill('浴桶')
    await p.getByText(category, { exact: true }).filter({ visible: true }).click()
    await wait(1800)
  }
  if ((await selected()) !== category) throw Error('类目不匹配')
  if (!(await p.getByText('统计时间 ' + day, { exact: true }).count())) {
    await p.getByText('日', { exact: true }).filter({ visible: true }).click()
    await wait(1900)
  }
  await verifyWindow(p)
}
async function verifyWindow(p) {
  await check(p, 'sycm.taobao.com')
  const h = await p.locator('.common-picker-header:visible').first().getAttribute('title')
  const ds = (await p.locator('body').innerText()).match(
    /统计时间\s*(\d{4}-\d\d-\d\d(?:\s*~\s*\d{4}-\d\d-\d\d)?)/,
  )?.[1]
  if (!h?.trim().endsWith(category) || ds !== day || day !== localDay(1))
    throw Error('昨日日期或类目未确认')
}
async function reports(p) {
  if (day !== localDay(1)) throw Error('仅采昨天')
  await navigate(p, base + 'market_rank')
  await reportScope(p)
  console.log('已确认', day, p.url().split('?')[0])
  const batches = []
  for (const platform of ['淘宝', '天猫']) {
    const label = p.locator('label.ant-radio-wrapper').filter({ hasText: platform })
    await wait(3500)
    await label.click()
    await wait(2400)
    await verifyWindow(p)
    const checked = await p.locator('label.ant-radio-wrapper:has(input:checked)').allInnerTexts()
    if (
      !checked.some((x) => x.trim() === '交易总量') ||
      !checked.some((x) => x.trim() === '不限') ||
      !(await label.locator('input').isChecked())
    )
      throw Error('榜单筛选不符')
    const items = await p.evaluate(() =>
      [...document.querySelectorAll('tbody tr')]
        .filter((e) => e.querySelector('a[href*="item_redirect"]'))
        .map((e) => {
          const cells = [...e.querySelectorAll('td')],
            a = cells.map((x) => x.innerText.trim())
          if (cells.length !== 7) throw Error('商品表结构变化')
          const img = cells[1].querySelector('img')?.src || ''
          return {
            rank: a[0],
            title: a[1],
            keywords: a[2].replace(/\n/g, ' / '),
            shop: a[3],
            buyers: a[4],
            visitors: a[5],
            image: /^https:\/\/[\w.-]+\.alicdn\.com\//.test(img) ? img.split(/[?#]/)[0] : '',
          }
        })
        .slice(0, 10),
    )
    if (
      items.length !== 10 ||
      !items.every((x, i) => x.title && x.shop && (i < 3 || parseInt(x.rank) === i + 1))
    )
      throw Error('日榜非完整前十')
    console.log(platform, items.length)
    batches.push({ platform, day, time: new Date().toISOString(), items })
  }
  await wait(4800)
  await p.getByText('搜索排行', { exact: true }).filter({ visible: true }).first().click()
  await p.waitForURL('**/mc/free/search_rank**')
  await wait(2100)
  await reportScope(p)
  console.log('已确认', day, p.url().split('?')[0])
  const size = p.locator('.oui-page-size:visible').first()
  if (!(await size.innerText()).includes('50')) {
    await size
      .getByText(/^(10|20)$/)
      .first()
      .click()
    await p.getByText('50', { exact: true }).filter({ visible: true }).last().click()
    await wait(1900)
  }
  const words = []
  for (let i = 0; i < 2; i++) {
    if (i) {
      await wait(5500)
      await p.locator('.ant-pagination-next:visible').first().click()
      await wait(2000)
    }
    await verifyWindow(p)
    const rows = await p.evaluate(() =>
      [...document.querySelectorAll('tbody tr')]
        .map((e) => [...e.querySelectorAll('td')].map((x) => x.innerText.trim()))
        .filter((x) => x.length === 6 && x[5].includes('搜索分析'))
        .map((x) => x.slice(0, 5)),
    )
    const num = Number(await p.locator('.ant-pagination-item-active:visible').first().innerText())
    const ranked = rows
      .map((x, j) => [i === 0 && j < 3 && !x[0] ? j + 1 : Number(x[0]), ...x.slice(1)])
      .sort((x, y) => x[0] - y[0])
    if (num !== i + 1 || ranked.length !== 50 || ranked.some((r, j) => r[0] !== i * 50 + j + 1 || !r[1]))
      throw Error('搜索词榜分页未确认')
    console.log('已核实名次', num, ranked.length)
    words.push(...ranked)
  }
  if (new Set(words.map((x) => x[1])).size !== 100) throw Error('词榜重复')
  save({ category, day, time: new Date().toISOString(), batches, words })
}
async function main() {
  if (!folder || !day) throw Error('请从日报任务启动')
  const prof = await openBitProfile({ bitApiUrl, bitSeq, bitName, autoOpen })
  const b = await chromium.connectOverCDP('http://127.0.0.1:' + Number(prof.port), {
    timeout: 10000,
    noDefaults: true,
  })
  const p = await b.contexts()[0].newPage()
  p.setDefaultTimeout(8500)
  try {
    await (word ? lists(p) : reports(p))
  } finally {
    await p.close({ runBeforeUnload: false }).catch(() => {})
    await closeBitProfileIfOwned({ bitApiUrl, profile: prof })
  }
}
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e.message.split('\n')[0].replace(/https?:\S+/g, '[地址]'))
    process.exit(1)
  })
