/**
 * Playwright-compatible standard username/password form re-login helper for industry scripts.
 *
 * STRICT SAFETY RULE:
 * - Never attempts to solve, click through, wait out, or bypass CAPTCHAs, sliders, SMS, or QR checks.
 * - Immediately exits with code 10 (needs_manual_verify) or 11 (auth_failed) so the runner pauses only this channel.
 */
const fs = require('node:fs')

const CAPTCHA_OR_2FA_RE =
  /滑块|拖动|安全验证|请完成验证|图形验证码|短信验证码|获取验证码|手机验证|扫码登录|扫码验证|二次验证|身份验证|风险检测|人机验证|captcha|verify/i
const AUTH_ERROR_RE =
  /账号或密码错误|用户名或密码错误|密码错误|密码不正确|账号不存在|账号已被锁定|账号异常|登录失败/i

let _cachedCreds = undefined
function readStdinCredentials() {
  if (_cachedCreds !== undefined) return _cachedCreds
  _cachedCreds = null
  try {
    if (!process.stdin.isTTY) {
      const raw = fs.readFileSync(0, 'utf8').trim()
      if (raw) {
        const obj = JSON.parse(raw)
        if (obj && typeof obj === 'object' && obj.account && obj.password) {
          _cachedCreds = { account: String(obj.account), password: String(obj.password) }
        }
      }
    }
  } catch {}
  return _cachedCreds
}

const SELECTORS = {
  tmall: {
    tabTexts: ['密码登录', '账号密码登录'],
    userSelectors: ['#fm-login-id', 'input[name="fm-login-id"]', 'input[placeholder*="账号"]', 'input[type="text"]'],
    passSelectors: ['#fm-login-password', 'input[name="fm-login-password"]', 'input[type="password"]'],
    submitTexts: ['登录', '登 录'],
  },
  douyin: {
    tabTexts: ['密码登录', '账号密码登录'],
    userSelectors: ['input[placeholder*="手机号"]', 'input[placeholder*="邮箱"]', 'input[placeholder*="账号"]', 'input[type="text"]'],
    passSelectors: ['input[type="password"]'],
    submitTexts: ['登录'],
  },
  jd: {
    tabTexts: ['密码登录', '账户登录'],
    userSelectors: ['#loginname', 'input[name="loginname"]', 'input[type="text"]'],
    passSelectors: ['#nloginpwd', 'input[name="nloginpwd"]', 'input[type="password"]'],
    submitTexts: ['登录', '登 录'],
  },
}

async function tryReloginOnce(page, platform, returnUrl) {
  const curUrl = page.url()
  if (!/login|passport/i.test(curUrl)) return false
  const creds = readStdinCredentials()
  if (!creds) return false
  const spec = SELECTORS[platform] || SELECTORS.tmall
  const preText = await page.locator('body').innerText().catch(() => '')
  if (CAPTCHA_OR_2FA_RE.test(preText.slice(0, 1200)) && !preText.includes('密码登录')) {
    console.error('登录页需要滑块/短信/扫码人工验证')
    process.exit(10)
  }
  const filled = await page.evaluate(
    ({ s, acc, pwd }) => {
      const visible = (el) => {
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }
      for (const tabText of s.tabTexts) {
        const tab = [...document.querySelectorAll('a,button,span,div')].find(
          (el) => !el.children.length && visible(el) && el.innerText.trim() === tabText,
        )
        if (tab) {
          tab.click()
          break
        }
      }
      const setVal = (el, val) => {
        const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
        proto?.set?.call(el, val)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      let userEl = null
      for (const sel of s.userSelectors) {
        const c = [...document.querySelectorAll(sel)].find(visible)
        if (c) { userEl = c; break }
      }
      let passEl = null
      for (const sel of s.passSelectors) {
        const c = [...document.querySelectorAll(sel)].find(visible)
        if (c) { passEl = c; break }
      }
      if (!userEl || !passEl) return false
      setVal(userEl, acc)
      setVal(passEl, pwd)
      const box = [...document.querySelectorAll('input[type="checkbox"]')].find((el) => visible(el) && !el.checked)
      if (box) box.click()
      const btn = [...document.querySelectorAll('button,input[type="submit"],a')].find((el) => {
        if (!visible(el)) return false
        const t = (el.innerText || el.value || '').replace(/\s+/g, '')
        return s.submitTexts.some((x) => t === x.replace(/\s+/g, ''))
      })
      if (!btn) return false
      btn.click()
      return true
    },
    { s: spec, acc: creds.account, pwd: creds.password },
  )
  if (!filled) {
    console.error('未找到标准账密登录表单，需人工处理')
    process.exit(10)
  }
  await new Promise((r) => setTimeout(r, 4500))
  const postUrl = page.url()
  const postText = await page.locator('body').innerText().catch(() => '')
  if (AUTH_ERROR_RE.test(postText.slice(0, 1500))) {
    console.error('行业通道账号或密码错误，请在采集器控制台核对')
    process.exit(11)
  }
  if (CAPTCHA_OR_2FA_RE.test(postText.slice(0, 1500)) || /login|passport|captcha|verify/i.test(postUrl)) {
    console.error('登录后触发滑块/短信/扫码验证，请在 Bit 窗口人工完成')
    process.exit(10)
  }
  if (returnUrl) {
    await page.goto(returnUrl, { waitUntil: 'domcontentloaded', timeout: 22000 })
    await new Promise((r) => setTimeout(r, 2500))
  }
  return true
}

async function checkBitHealth(bitApiUrl = 'http://127.0.0.1:54345') {
  try {
    const res = await fetch(`${bitApiUrl.replace(/\/$/, '')}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(5000),
    })
    const data = await res.json()
    return Boolean(data && data.success)
  } catch {
    return false
  }
}

async function openBitProfile({
  bitApiUrl = 'http://127.0.0.1:54345',
  bitSeq,
  bitName = '',
  autoOpen = true,
  ignoreDefaultUrls = true,
}) {
  const baseApi = bitApiUrl.replace(/\/$/, '')
  const healthy = await checkBitHealth(baseApi)
  if (!healthy) throw new Error('BitBrowser 客户端未启动或本地接口不可用（/health 失败）')

  const rawApi = async (route, body = {}) => {
    const res = await fetch(`${baseApi}/browser/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
    return await res.json()
  }
  const api = async (route, body = {}) => {
    const data = await rawApi(route, body)
    if (!data || !data.success) throw new Error(`BitBrowser 接口失败: ${route}${data && data.msg ? ` (${data.msg})` : ''}`)
    return data.data
  }

  const listRes = await api('list', { page: 0, pageSize: 20, seq: Number(bitSeq) })
  let matches = (listRes?.list || []).filter((p) => Number(p.seq) === Number(bitSeq))
  if (matches.length > 1 && bitName) matches = matches.filter((p) => p.name === bitName)
  if (matches.length !== 1) throw new Error(`未找到唯一 Bit ${bitSeq} 号窗口`)
  const profile = matches[0]

  const [aliveMap, ports] = await Promise.all([
    rawApi('pids/alive', { ids: [profile.id] }).then((r) => (r && r.success ? r.data || {} : {})).catch(() => ({})),
    api('ports'),
  ])
  const isAlive = Boolean(aliveMap && aliveMap[profile.id])
  let port = isAlive && ports ? ports[profile.id] : null
  let openedByUs = false

  if (!port) {
    if (!autoOpen) throw new Error(`Bit ${bitSeq} 未运行（已配置不自动拉起）`)
    const openBody = { id: profile.id, queue: true, ignoreDefaultUrls: Boolean(ignoreDefaultUrls) }
    let openRes = await rawApi('open', openBody)
    if (!openRes?.success && /打开中|关闭中|opening|closing/i.test(String(openRes?.msg || ''))) {
      const checkAlive = await rawApi('pids/alive', { ids: [profile.id] }).catch(() => null)
      if (!checkAlive?.data?.[profile.id]) {
        await rawApi('closing/reset', { id: profile.id }).catch(() => null)
        await new Promise((r) => setTimeout(r, 1500))
        openRes = await rawApi('open', openBody)
      }
    }
    if (!openRes?.success) throw new Error(`Bit ${bitSeq} 打开失败${openRes?.msg ? `: ${openRes.msg}` : ''}`)
    port = openRes.data?.http ? String(openRes.data.http).split(':').pop() : null
    openedByUs = true
  }
  if (!port || !Number.isInteger(Number(port))) throw new Error(`Bit ${bitSeq} 调试端口不可用`)
  return { id: profile.id, seq: Number(profile.seq), name: profile.name, port: Number(port), openedByUs }
}

async function closeBitProfileIfOwned({ bitApiUrl = 'http://127.0.0.1:54345', profile, cooldownMs = 5200 }) {
  if (!profile?.openedByUs || !profile?.id) return false
  try {
    await fetch(`${bitApiUrl.replace(/\/$/, '')}/browser/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: profile.id }),
      signal: AbortSignal.timeout(15000),
    })
    if (cooldownMs > 0) await new Promise((r) => setTimeout(r, cooldownMs))
    return true
  } catch {
    return false
  }
}

module.exports = { readStdinCredentials, tryReloginOnce, checkBitHealth, openBitProfile, closeBitProfileIfOwned }
