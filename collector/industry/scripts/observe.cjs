const { chromium } = (() => {
  for (const mod of ['playwright-core', '../../node_modules/playwright-core', '../../../frontend/node_modules/playwright-core']) {
    try {
      return require(mod)
    } catch {}
  }
  throw Error('未找到 playwright-core')
})()
const fs = require('fs'),
  path = require('path')
const { tryReloginOnce, openBitProfile, closeBitProfileIfOwned } = require('./bit_auth.cjs')
const { CAPTURE_FOLDER: root, INDUSTRY_WORD: word, BUSINESS_DAY: day } = process.env
const bitApiUrl = (process.env.BIT_API_URL || 'http://127.0.0.1:54345').replace(/\/$/, '')
const envBitSeq = process.env.BIT_SEQ ? Number(process.env.BIT_SEQ) : null
const envBitName = process.env.BIT_NAME || ''
const autoOpen = process.env.AUTO_OPEN_WINDOW !== '0'
const config = JSON.parse(process.env.TARGET_CONFIG || '{}')
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const today = (n) =>
  new Date(Date.now() - n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
const windowText = day.replaceAll('-', '/') + '-' + day.replaceAll('-', '/')
const dest = path.join(root, 'result.json')
const now = () => new Date().toISOString()
async function check(p, host) {
  if (
    new URL(p.url()).hostname !== host ||
    /安全验证|请完成验证|请先登录|请重新登录|访问频繁|访问受限|滑块验证|登录后查看|请登录后继续|扫码登录|系统繁忙|权限不足/.test(
      await p.locator('body').innerText(),
    )
  )
    throw Error('ACCESS')
}
async function goto(p, url) {
  const status = await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 23500 })
  if (!status?.ok()) throw Error('ACCESS')
  await pause(3200)
  const plat = url.includes('jd.com') ? 'jd' : url.includes('jinritemai') ? 'douyin' : 'tmall'
  await tryReloginOnce(p, plat, url)
  await check(p, new URL(url).hostname)
}
async function connect(n) {
  const seq = envBitSeq || n
  const expectedName = envBitName || { 4: '淘宝', 5: '抖音', 6: '京东' }[n] || ''
  let prof
  try {
    prof = await openBitProfile({ bitApiUrl, bitSeq: seq, bitName: expectedName, autoOpen })
  } catch {
    throw Error('ACCESS')
  }
  const b = await chromium.connectOverCDP('http://127.0.0.1:' + Number(prof.port), {
    timeout: 14000,
    noDefaults: true,
  })
  return { ctx: b.contexts()[0], prof }
}
async function dyKeyword(p) {
  const { dateAndQuery, verifyPage } = require('./compass.cjs')
  const result = { day, word, kind: 'keyword', products: [], words: [] }
  for (const mode of ['product', 'search']) {
    if (mode === 'search') await pause(8500)
    await dateAndQuery(p, mode)
    await verifyPage(p)
    const info = await p.evaluate(
      ({ mode, word }) => {
        const body = document.body.innerText
        const rows = [...document.querySelectorAll('tbody tr')]
          .filter((e) => e.offsetWidth)
          .map((tr) => ({
            cells: [...tr.querySelectorAll('td')].map((x) => x.innerText.trim()),
            img: tr.querySelector('img')?.src?.split('?')[0] || '',
          }))
        const parsed = []
        for (const { cells: a, img } of rows) {
          if (mode === 'product' && a.length === 8 && a[1].includes('价格带')) {
            const title = a[1].split('\n')[0]
            if (title && a[2] && a[0] && /^\d+$/.test(a[0]))
              parsed.push({
                index: Number(a[0]),
                title,
                shop: a[2],
                price: a[1].split('价格带').at(-1).trim(),
                amount: a[3],
                clicks: a[4],
                sales: a[5],
                conversion: a[6],
                image: /^https:\/\/[a-z0-9-]+\.ecombdimg\.com\//.test(img) ? img : '',
              })
          }
          if (mode === 'search' && a.length === 13 && a[2].includes(word)) {
            const read = (k) => {
              const lines = a[k].split('\n')
              return lines[1] === '-' ? lines.slice(0, 3).join('') : lines[0]
            }
            parsed.push({
              index: parsed.length + 1,
              term: a[2].split('\n')[0],
              people: read(4),
              amount: read(5),
              conversion: read(9),
            })
          }
        }
        return {
          period: body.match(/\d{4}\/\d\d\/\d\d\s*-\s*\d{4}\/\d\d\/\d\d/)?.[0].replace(/\s/g, ''),
          category: document.querySelector('.aurora-select-content-value')?.innerText,
          query: document.querySelector(
            mode === 'product'
              ? 'input[placeholder*="按回车键搜索"]'
              : 'input[placeholder="可搜索词名称"]',
          )?.value,
          rows: parsed,
          noData: /暂无数据|暂无结果|暂无相关|无搜索结果|未找到|暂无符合|没有找到|共0条/.test(body),
        }
      },
      { mode, word },
    )
    if (
      info.period !== windowText ||
      !info.category?.includes('卫浴用具') ||
      info.query !== word ||
      (!info.rows.length && !info.noData)
    )
      throw Error('SCOPE')
    result[mode === 'product' ? 'products' : 'words'] = info.rows
  }
  return result
}
async function follow(p) {
  const { goods_id: id, platform, shop, title, shop_id } = config
  if (!/^\d+$/.test(id)) throw Error('MISMATCH')
  const result = { id, platform, time: now(), day, shop, kind: 'watch', reviews: [], pictures: [] }
  if (platform === '京东') {
    const { detail, comments } = require('./jd_item.cjs')
    await goto(p, 'https://item.jd.com/' + id + '.html')
    const d = await detail(p)
    if (d.id !== id || !d.title || !d.price) throw Error('MISMATCH')
    Object.assign(result, {
      title: d.title,
      price: d.price,
      specs: d.options,
      metric: d.reviewCount,
      tags: d.tags,
      scope: '详情页评价量',
    })
    result.pictures = await p.evaluate(() =>
      [
        ...new Set(
          [...document.images]
            .filter(
              (e) =>
                e.naturalWidth >= 240 &&
                e.naturalHeight >= 240 &&
                e.closest(
                  '.preview-wrap,.specifications-panel-content,[class*="detail-content"],[class*="detailContent"]',
                ),
            )
            .map((e) => e.currentSrc?.split(/[?#]/)[0])
            .filter((x) => /^https:\/\/[\w.-]+\.360buyimg.com\//.test(x)),
        ),
      ].slice(0, 9),
    )
    const more = p.getByText('全部评价', { exact: true }).filter({ visible: true })
    if ((await more.count()) !== 1) {
      result.limits = '无评价入口'
      return result
    }
    await pause(8000)
    await more.click()
    await pause(2350)
    await check(p, 'item.jd.com')
    const current = p.locator('[class*="_skuSelect_"]').filter({ hasText: /^当前商品$/ })
    if ((await current.count()) !== 1) {
      result.limits = '无法锁定 SKU'
      return result
    }
    if (!(await current.evaluate((x) => x.className.includes('_active_')))) {
      await current.click()
      await pause(2200)
    }
    await check(p, 'item.jd.com')
    const latest = p.getByText('最新', { exact: true }).filter({ visible: true })
    if ((await latest.count()) === 1) {
      await pause(6800)
      await latest.click()
      await pause(2400)
    }
    for (const tag of ['差评', '中评']) {
      const button = p
        .locator('[class*="_tag-name_"]')
        .filter({ hasText: new RegExp('^' + tag + '$') })
      if ((await button.count()) !== 1) continue
      await pause(8200)
      await button.click()
      await pause(2500)
      await check(p, 'item.jd.com')
      const subset = await comments(p)
      if (subset.id !== id || subset.tab !== tag) throw Error('MISMATCH')
      for (const r of subset.rows) result.reviews.push({ ...r, tag })
    }
    result.limits = result.reviews.length ? '当前 SKU 可见中差评样本' : '当前 SKU 未见中差评正文'
  } else if (platform === '抖音') {
    const { verifyPage } = require('./compass.cjs')
    if (!/^\d+$/.test(shop_id)) throw Error('MISMATCH')
    await goto(
      p,
      'https://compass.jinritemai.com/shop/chance/rank-product/detail?product_id=' +
        id +
        '&product_shop_id=' +
        shop_id,
    )
    await verifyPage(p)
    const item = await p.evaluate(() => {
      const v = document.body.innerText
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean)
      const field = (a, b) =>
        v.includes(a) && v.indexOf(b) > v.indexOf(a)
          ? v.slice(v.indexOf(a) + 1, v.indexOf(b)).join('')
          : ''
      return {
        title: field('竞品详情', '首次上架'),
        shop: field('店铺', '类目'),
        metric: field('30天差评率', '最低到手价'),
        price: v
          .slice(v.indexOf('最低到手价') + 1, v.indexOf('最低到手价') + 7)
          .join('')
          .match(/^[¥￥]\s*[0-9,.]+/)?.[0],
        pictures: [...document.images]
          .filter((e) => e.offsetWidth > 65 && e.src.includes('.ecombdimg.com/'))
          .slice(0, 1)
          .map((e) => e.src.split(/[?#]/)[0]),
        specs: [...document.querySelectorAll('tbody tr')]
          .filter((e) => e.offsetWidth)
          .map((e) => e.querySelector('td')?.innerText.trim())
          .filter(Boolean)
          .slice(0, 5),
      }
    })
    const params = new URL(p.url()).searchParams
    if (
      !item.title ||
      item.shop !== shop ||
      params.get('product_id') !== id ||
      params.get('product_shop_id') !== shop_id ||
      !/^\d+(?:\.\d+)?%$/.test(item.metric)
    )
      throw Error('MISMATCH')
    Object.assign(result, item, {
      scope: '30天差评率',
      limits: '仅可见概览与规格，不含昨日详情及评价正文',
    })
  } else {
    const read = require('./search_cards.cjs')
    await goto(p, 'https://s.taobao.com/search?q=' + encodeURIComponent(title))
    const list = await read(p, '综合', title)
    const x = list.rows.find(
      (x) => x.kind === '商品直链' && x.platform === platform && x.goods_id === id && x.shop === shop,
    )
    if (!x) return { ...result, missing: true, limits: '标题回查未命中相同商品号，不推断下架' }
    Object.assign(result, {
      title: x.title,
      price: x.price_note + x.price,
      metric: x.sales,
      scope: '搜索展示量',
      pictures: x.image ? [x.image] : [],
      limits: '仅授权列表，无详情及评价正文',
    })
  }
  return result
}
async function run() {
  if (!root || day !== today(1)) throw Error('SCOPE')
  const n =
    config.kind === 'keyword' || config.platform === '抖音' ? 5 : config.platform === '京东' ? 6 : 4
  const { ctx, prof } = await connect(n)
  const p = await ctx.newPage()
  p.setDefaultTimeout(9000)
  try {
    const data = config.kind === 'keyword' ? await dyKeyword(p) : await follow(p)
    if (today(1) !== day) throw Error('SCOPE')
    fs.writeFileSync(dest + '.tmp', JSON.stringify({ ...data, time: now() }), { mode: 0o600 })
    fs.renameSync(dest + '.tmp', dest)
  } finally {
    await p.close({ runBeforeUnload: false }).catch(() => {})
    await closeBitProfileIfOwned({ bitApiUrl, profile: prof })
  }
}
run()
  .then(() => process.exit(0))
  .catch((e) => {
    if (process.env.OBSERVE_DIAG) console.error(e.message.split('\n')[0].slice(0, 86))
    console.error(
      /ACCESS|验证|登录|权限|频繁|服务不可用|fetch failed|未运行|限流/.test(e.message)
        ? 'ACCESS'
        : e.message.includes('MISMATCH')
          ? 'MISMATCH'
          : 'SCOPE',
    )
    process.exit(1)
  })
