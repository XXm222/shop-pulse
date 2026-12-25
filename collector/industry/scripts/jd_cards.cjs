async function read(p, expected, word) {
  const time = new Date().toISOString()
  const view = await p.evaluate(() => {
    const url = new URL(location.href)
    const s = document.body.innerText
    if (
      url.hostname !== 'search.jd.com' ||
      /请完成验证|访问受限|滑块验证|登录后查看|安全验证|验证码登录|京东APP扫码登录/.test(s)
    )
      return null
    const strips = [
      ...document.querySelectorAll(
        '[class*="trigger-wrap-button__active"],[class*="sort-tag-button__active"],[class*="sort-tag__active"]',
      ),
    ].map((e) => e.innerText.trim())
    const cards = [...document.querySelectorAll('.plugin_goodsCardWrapper[data-sku]')].filter(
      (x) => x.offsetWidth > 0,
    )
    const seen = new Set()
    let pos = 0
    const rows = cards.map((e, i) => {
      const clean = (v) => (v || '').trim()
      const text = e.innerText.split('\n').map(clean).filter(Boolean)
      const pick = (selector) => clean(e.querySelector(selector)?.innerText)
      const id = e.getAttribute('data-sku')
      const title = pick('[class*="goods_title_container"]').replace(/\n/g, ' ')
      const shop = pick('[class*="_name_"] [class*="_limit_"]')
      const price = pick('[class^="_price_"]').replace(/\s/g, '')
      const sales = text.find((x) => /^已售/.test(x)) || ''
      const review_count = text.find((x) => /^[\d,.万wW+]+条评价$/.test(x)) || ''
      const note =
        text.find((x) =>
          /^(到手价|补贴到手价|券后价|预估到手价|预估价|补贴价|券后|活动价|预售价)$/.test(x),
        ) || ''
      const ad = text.includes('广告')
      const image = e.querySelector('img')?.src?.split(/[?#]/)[0] || ''
      const kind = ad
        ? '广告'
        : !/^\d{6,22}$/.test(id) || !title || !shop
          ? '资料待核'
          : seen.has(id)
            ? '重复展示'
            : process.env.OWN_SHOP_PATTERN && new RegExp(process.env.OWN_SHOP_PATTERN, 'i').test(shop)
              ? '关联店待核'
              : '商品直链'
      if (kind === '商品直链') {
        seen.add(id)
        pos++
      }
      return {
        slot: i + 1,
        position: kind === '商品直链' ? pos : null,
        kind,
        goods_id: id,
        title,
        shop,
        price,
        price_note: note,
        sales,
        review_count,
        card_label: text.find((x) => /好评$|榜·第\d+名/.test(x)) || '',
        image: /^https:\/\/[\w.-]+\.360buyimg\.com\//.test(image) ? image : '',
        url: 'https://item.jd.com/' + id + '.html',
        platform: '京东',
      }
    })
    return {
      word: url.searchParams.get('keyword'),
      page: Number(s.match(/(?:^|\n)(\d+)\s*\/\s*\d+(?:\n|$)/)?.[1]),
      strips,
      rows,
    }
  })
  if (
    !view ||
    view.word !== word ||
    !view.strips.includes(expected) ||
    view.page !== 1 ||
    !view.rows.length
  )
    throw Error('核实筛选 ' + JSON.stringify([view?.word, view?.strips, view?.page, view?.rows.length]))
  return { word, sort: expected, page: 1, time, rows: view.rows }
}
module.exports = read
