/**
 * JD Merchant (京麦 / 商智) Adapter.
 * Connects to configured BitBrowser profile, supports standard password re-login
 * (halting immediately on CAPTCHA/SMS/QR), and writes yesterday's KPIs to 京麦.json / 任务.json.
 */
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import {
  openBitProfile,
  closeBitProfileIfOwned,
  readStdinCredentials,
  attemptPasswordLogin,
  EXIT_MANUAL_VERIFY,
  EXIT_AUTH_FAILED,
  EXIT_MANUAL_LOGIN,
} from '../../bit_login.mjs'

process.umask(0o077)
const cfg = JSON.parse(process.env.SHOP_CONFIG_JSON || '{}')
const creds = readStdinCredentials()
const now = (offset = 0) =>
  new Date(Date.now() + 28800000 + offset * 86400000).toISOString().slice(0, 19).replace('T', ' ')
const day = process.env.BUSINESS_DAY || now(-1).slice(0, 10)
const name = cfg.name || '京东店铺'
const shopId = String(cfg.shop_id || '')
const dir = process.env.OUTPUT_DIR || path.join('日报', day)
const bitSeq = Number(cfg.bit_seq || 6)
const bitName = cfg.bit_name || '京东'
const bitApiUrl = cfg.bit_api_url || 'http://127.0.0.1:54345'
const autoOpen = cfg.auto_open_window !== false

fs.mkdirSync(dir, { recursive: true })
const save = (k, d) => {
  const f = path.join(dir, `${k}.json`)
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(d, null, 2) + '\n')
  fs.renameSync(`${f}.tmp`, f)
}

async function main() {
  const prof = await openBitProfile({ bitApiUrl, bitSeq, bitName, autoOpen })
  const base = `http://127.0.0.1:${prof.port}`
  const tab = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((ok, no) => {
    ws.onopen = ok
    ws.onerror = no
  })
  let seq = 0
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      const timer = setTimeout(() => reject(new Error('浏览器失联')), 16000)
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data)
        if (msg.id !== id) return
        clearTimeout(timer)
        if (msg.error) reject(new Error('页面不可用'))
        else resolve(msg.result)
      }
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (fn, ...args) => {
    const r = await call('Runtime.evaluate', {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      returnByValue: true,
    })
    if (r.exceptionDetails) throw new Error('页面结构变化，请核对京麦/商智页面')
    return r.result.value
  }

  try {
    const homeUrl = 'https://shop.jd.com/jdm/home'
    await call('Page.navigate', { url: homeUrl })
    await wait(3000)
    const st = await evaluate(() => ({
      url: location.href,
      text: (document.body?.innerText || '').slice(0, 1200),
    }))
    if (/passport\.jd\.com|login/i.test(st.url) || /扫码登录|账户登录|请登录/.test(st.text)) {
      const lr = await attemptPasswordLogin(evaluate, 'jd', creds)
      if (lr.status === 'auth_failed') {
        console.error(lr.message)
        process.exit(EXIT_AUTH_FAILED)
      }
      if (lr.status === 'needs_manual_login') {
        console.error(lr.message)
        process.exit(EXIT_MANUAL_LOGIN)
      }
      if (lr.status !== 'ok') {
        console.error(lr.message)
        process.exit(EXIT_MANUAL_VERIFY)
      }
      await call('Page.navigate', { url: homeUrl })
      await wait(3000)
    }

    const snap = await evaluate((expectedName) => {
      const text = document.body?.innerText || ''
      const pick = (re) => text.match(re)?.[1]?.replaceAll(',', '') ?? null
      return {
        matched: !expectedName || text.includes(expectedName),
        成交金额: pick(/昨日[\s\S]{0,80}?成交金额[^\d]*([\d,.]+)/) || pick(/成交金额[^\d]*([\d,.]+)/),
        成交订单数: pick(/成交单量[^\d]*([\d,]+)/) || pick(/订单数[^\d]*([\d,]+)/),
        访客数: pick(/访客数[^\d]*([\d,]+)/),
        成交买家数: pick(/成交客户数[^\d]*([\d,]+)/),
        退款金额: pick(/退款金额[^\d]*([\d,.]+)/),
        推广花费: pick(/推广花费[^\d]*([\d,.]+)/) || pick(/京准通消耗[^\d]*([\d,.]+)/),
        店铺星级: pick(/店铺星级[^\d]*([\d.]+)/) || pick(/综合体验分[^\d]*([\d.]+)/),
      }
    }, name)

    if (!snap?.matched) {
      throw Object.assign(new Error(`京麦页面未匹配店铺名：${name}`), { code: EXIT_MANUAL_VERIFY })
    }

    save('京麦', {
      店铺: name,
      官方店号: shopId,
      业务日: day,
      采集时间: now(),
      数据: { 昨日经营: snap },
    })
    save('任务', {
      店铺: name,
      浏览器环境: `比特${bitSeq}号`,
      官方店号: shopId,
      平台: 'jd',
      业务日: day,
      开始时间: now(),
      结束时间: now(),
      任务: {
        京麦: {
          状态: snap.成交金额 ? '已读取' : '有待核项',
          完成: Boolean(snap.成交金额),
          说明: snap.成交金额 ? [] : ['京麦首页未读取到昨日成交额，请结合商智核对页面口径'],
        },
      },
    })
  } finally {
    ws.close()
    await fetch(`${base}/json/close/${tab.id}`).catch(() => {})
    await closeBitProfileIfOwned({ bitApiUrl, profile: prof })
  }
}

main().catch((e) => {
  console.error(e.message || String(e))
  process.exit(e.code || 2)
})
