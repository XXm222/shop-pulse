async function detail(p) {
  const result = await p.evaluate(() => {
    const clean = (s) => s?.trim().replace(/[\u200B-\u200F]/g, '') || ''
    const value = (s) => clean(document.querySelector(s)?.innerText)
    const text = clean(document.body.innerText).split('\n').map(clean).filter(Boolean)
    const first = text.findIndex((e) => e.startsWith('买家评价('))
    const tags = []
    for (let i = first + 2; i < first + 26 && text[i]?.length < 15 && /^\d+$/.test(text[i + 1]); i += 2)
      tags.push([text[i], Number(text[i + 1])])
    const title = value('.sku-title-name'),
      offset = text.indexOf(title)
    return {
      id: location.pathname.match(/^\/(\d+)\.html$/)?.[1],
      title,
      reviewCount: value('.comment-title'),
      praise: first >= 0 ? text[first + 1] : '',
      tags,
      price: text.slice(offset + 1, offset + 7).find((t) => /^¥[0-9,.]+$/.test(t)),
      options: [...document.querySelectorAll('.specification-item-sku-text')]
        .filter((e) => e.offsetWidth)
        .map((e) => clean(e.innerText)),
    }
  })
  return { ...result, time: new Date().toISOString() }
}
async function comments(p) {
  const data = await p.evaluate(() => {
    const selected = document.querySelector('[class*="_skuSelect_"][class*="_active_"]')?.innerText
    const tab = document.querySelector('[class*="_tag-active_"] [class*="_tag-name_"]')?.innerText
    const clean = (s) =>
      s
        ?.replace(/[\u200B-\u200F]/g, '')
        .trim()
        .replace(/[0-9 -]{10,}|[\w.-]+@[\w.-]+/g, '[隐去]')
        .replace(/(微信|电话|手机号码|QQ|地址|订单号)[:：]?\S{2,}/gi, '[隐去]') || ''
    const rows = [...document.querySelectorAll('.jdc-pc-rate-card-content')]
      .filter((e) => e.offsetWidth)
      .map((el) => ({
        date: el.querySelector('.date')?.innerText.trim(),
        spec: clean(el.querySelector('.info')?.innerText),
        text: clean(el.querySelector('.jdc-pc-rate-card-main-desc')?.innerText),
      }))
      .filter((r) => r.text)
    return { id: location.pathname.match(/^\/(\d+)\.html$/)?.[1], selected, tab, rows }
  })
  if (!data.id || data.selected !== '当前商品' || !['全部', '好评', '中评', '差评'].includes(data.tab))
    throw Error('未确认商品和筛选')
  return { ...data, time: new Date().toISOString() }
}
module.exports = { comments, detail }
