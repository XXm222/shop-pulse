async function readList(p, expected, word) {
  const clock = new Date().toISOString()
  const data = await p.evaluate(() => {
    const text = document.body.innerText
    if (/访问受限|安全验证|验证后继续|请完成验证|验证码登录|请登录后继续/.test(text)) return null
    const get = (x, cls) =>
      x.querySelector('[class^="' + cls + '--"],[class*=" ' + cls + '--"]')?.innerText?.trim() || ''
    const cards = [...document.querySelectorAll('a[class*="doubleCardWrapper"]')]
      .filter((e) => e.offsetWidth && e.offsetHeight)
      .sort((a, b) => {
        const r = a.getBoundingClientRect(),
          s = b.getBoundingClientRect()
        return Math.abs(r.top - s.top) > 8 ? r.top - s.top : r.left - s.left
      })
    const active = document
      .querySelector('.next-tabs-tab.active .next-tabs-tab-inner')
      ?.innerText?.trim()
    const seen = new Set()
    let count = 0
    const rows = cards.map((e, i) => {
      const u = new URL(e.href)
      const direct =
        u.protocol === 'https:' &&
        ['detail.tmall.com', 'item.taobao.com'].includes(u.hostname) &&
        u.pathname === '/item.htm'
      const label = direct ? (u.hostname === 'item.taobao.com' ? '淘宝' : '天猫') : ''
      const id =
        direct && /^\d{6,22}$/.test(u.searchParams.get('id') || '') ? u.searchParams.get('id') : ''
      const image = e.querySelector('img[class*="mainImg"]')?.src
      const title = get(e, 'title'),
        shop = get(e, 'shopNameText')
      const payer = get(e, 'realSales'),
        payInfo = get(e, 'innerPriceWrapper').replace(/\s+/g, '')
      const img =
        image && /^https:\/\/[a-z0-9.-]+\.alicdn\.com\//i.test(image) ? image.split(/[?#]/)[0] : ''
      const first = id && !seen.has(id)
      if (first) {
        seen.add(id)
        count++
      }
      return {
        slot: i + 1,
        position: first ? count : null,
        kind: direct
          ? id
            ? first
              ? '商品直链'
              : '重复展示'
            : '编号待核'
          : u.hostname === 'click.simba.taobao.com'
            ? '推广跳转'
            : '其他跳转',
        platform: label,
        goods_id: id,
        title,
        shop,
        price: payInfo ? '¥' + payInfo : '',
        price_note: get(e, 'priceDesc'),
        sales: payer,
        card_label: get(e, 'rankTitleWrapper').replace(/\n/g, ''),
        url: id ? u.origin + u.pathname + '?id=' + id : '',
        image: img,
      }
    })
    return {
      word: new URL(location.href).searchParams.get('q'),
      sort: active,
      page: Number(text.match(/(\d+)\s*\/\s*\d+/)?.[1]),
      rows,
    }
  })
  if (
    !data ||
    data.word !== word ||
    data.sort !== expected ||
    data.page !== 1 ||
    !data.rows.length ||
    !data.rows.some((x) => x.position && x.title && x.shop)
  )
    throw Error('列表不完整或查询范围变化，已停止')
  return { time: clock, source: 'https://s.taobao.com/search?q=' + encodeURIComponent(word), ...data }
}
module.exports = readList
