// Observe only the cards rendered on the first page of the authorised JD consumer window.
const fs = require('node:fs'),
  path = require('node:path')
const read = require('./jd_cards.cjs')
const { tryReloginOnce, openBitProfile, closeBitProfileIfOwned } = require('./bit_auth.cjs')
function runtime() {
  for (const mod of ['playwright-core', '../../node_modules/playwright-core', '../../../frontend/node_modules/playwright-core']) {
    try {
      return require(mod)
    } catch {}
  }
  throw Error('未找到 playwright-core')
}
const { chromium } = runtime()
const { CAPTURE_FOLDER: folder, BUSINESS_DAY: day, INDUSTRY_WORD: word } = process.env
const bitApiUrl = (process.env.BIT_API_URL || 'http://127.0.0.1:54345').replace(/\/$/, '')
const bitSeq = Number(process.env.BIT_SEQ || 6)
const bitName = process.env.BIT_NAME || '京东'
const autoOpen = process.env.AUTO_OPEN_WINDOW !== '0'
const wait = (n) => new Promise((r) => setTimeout(r, n))
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
async function bit(route, data = {}) {
  const r = await fetch(bitApiUrl + '/browser/' + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(15000),
  })
  const res = await r.json()
  if (!res.success) throw Error('Bit 不可用')
  return res.data
}
async function check(p, host) {
  if (
    new URL(p.url()).hostname !== host ||
    /登录后查看|安全验证|请完成验证|访问受限|验证码登录|扫码登录|访问频繁/.test(
      await p.locator('body').innerText(),
    )
  )
    throw Error('京东账号或访问权限需要核查')
}
async function run() {
  if (!word || !folder || day !== today()) throw Error('仅保存当前自然日的搜索快照')
  const prof = await openBitProfile({ bitApiUrl, bitSeq, bitName, autoOpen })
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + Number(prof.port), {
    timeout: 10000,
    noDefaults: true,
  })
  const p = await browser.contexts()[0].newPage()
  p.setDefaultTimeout(9000)
  try {
    const res = await p.goto('https://www.jd.com/', { waitUntil: 'domcontentloaded', timeout: 20000 })
    if (!res?.ok()) throw Error('京东首页未就绪')
    await tryReloginOnce(p, 'jd', 'https://www.jd.com/')
    await p.locator('.jd_pc_search_bar_react_search_input:visible').fill(word)
    await check(p, 'www.jd.com')
    await p.locator('button.jd_pc_search_bar_react_search_btn:visible').click()
    await p.waitForURL('https://search.jd.com/Search**')
    await p.locator('.plugin_goodsCardWrapper[data-sku]').first().waitFor()
    await wait(3200)
    const normal = await read(p, '综合', word)
    await wait(8500)
    await check(p, 'search.jd.com')
    await p
      .locator('[class*="_sort-tag-inner_"]')
      .filter({ hasText: /^销量$/ })
      .first()
      .click()
    await wait(3500)
    const sales = await read(p, '销量', word)
    const signature = (d) => d.rows.map((x) => x.goods_id).join()
    if (today() !== day || signature(normal) === signature(sales)) throw Error('未确认两次排序或已跨日')
    const file = path.join(folder, 'result.json')
    fs.writeFileSync(file + '.tmp', JSON.stringify({ day, word, normal, sales }, null, 2), {
      mode: 0o600,
    })
    fs.renameSync(file + '.tmp', file)
  } finally {
    await p.close({ runBeforeUnload: false }).catch(() => {})
    await closeBitProfileIfOwned({ bitApiUrl, profile: prof })
  }
}
run()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e.message.split('\n')[0].replace(/https?:\S+/g, '[地址]'))
    process.exit(1)
  })
