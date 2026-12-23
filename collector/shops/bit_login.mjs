/**
 * Shared BitBrowser connection & standard username/password form re-login helper.
 *
 * STRICT SAFETY RULE:
 * - Only fills standard username/password login forms when a session has expired.
 * - NEVER attempts to solve, click through, wait out, or bypass CAPTCHAs,
 *   sliders, SMS codes, QR verifications, or anti-bot risk challenges.
 * - On any verification challenge, immediately returns { status: 'needs_manual_verify' }.
 */

import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'

export const EXIT_OK = 0
export const EXIT_MANUAL_VERIFY = 10
export const EXIT_AUTH_FAILED = 11
export const EXIT_BIT_UNAVAILABLE = 12
export const EXIT_MANUAL_LOGIN = 13

const CAPTCHA_OR_2FA_RE =
  /滑块|拖动|安全验证|请完成验证|图形验证码|短信验证码|获取验证码|手机验证|扫码登录|扫码验证|二次验证|身份验证|风险检测|人机验证|captcha|verify/i

const AUTH_ERROR_RE =
  /账号或密码错误|用户名或密码错误|密码错误|密码不正确|账号不存在|账号已被锁定|账号异常|登录失败/i

/**
 * Read single-use credentials JSON from stdin (never passed via argv or env).
 */
export function readStdinCredentials() {
  try {
    if (process.stdin.isTTY) return null
    const raw = fs.readFileSync(0, 'utf8').trim()
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && (parsed.account || parsed.password)) {
      return { account: String(parsed.account || ''), password: String(parsed.password || '') }
    }
  } catch {}
  return null
}

/**
 * Resolve BitBrowser local API and open/find CDP debugging port by bit_seq.
 *
 * Follows official BitBrowser Local API spec:
 * - POST /health check before operations
 * - POST /browser/list with exact `seq` (avoids 100-item pageSize cap)
 * - POST /browser/pids/alive + /browser/ports to confirm real live process
 * - POST /browser/open with `queue: true` & `ignoreDefaultUrls: true`
 * - Automatic /browser/closing/reset recovery when a dead window is stuck in closing/opening state
 * - Returns `openedByUs: true` when this call launched a previously closed window
 */
export async function checkBitHealth(bitApiUrl = 'http://127.0.0.1:54345') {
  try {
    const res = await fetch(`${bitApiUrl.replace(/\/$/, '')}/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(5000),
    })
    const data = await res.json()
    return Boolean(data?.success)
  } catch {
    return false
  }
}

export async function openBitProfile({
  bitApiUrl = 'http://127.0.0.1:54345',
  bitSeq,
  bitName = '',
  autoOpen = true,
  ignoreDefaultUrls = true,
}) {
  const baseApi = bitApiUrl.replace(/\/$/, '')
  const healthy = await checkBitHealth(baseApi)
  if (!healthy) {
    throw Object.assign(new Error('BitBrowser 客户端未启动或本地接口不可用（/health 失败）'), {
      code: EXIT_BIT_UNAVAILABLE,
    })
  }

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
    if (!data?.success) {
      throw Object.assign(new Error(`BitBrowser 接口失败: ${route}${data?.msg ? ` (${data.msg})` : ''}`), {
        code: EXIT_BIT_UNAVAILABLE,
      })
    }
    return data.data
  }

  // Use exact `seq` filter so lookups work even when there are >100 profiles
  const listRes = await api('list', { page: 0, pageSize: 20, seq: Number(bitSeq) })
  let matches = (listRes?.list || []).filter((p) => Number(p.seq) === Number(bitSeq))
  if (matches.length > 1 && bitName) {
    matches = matches.filter((p) => p.name === bitName)
  }
  if (matches.length !== 1) {
    throw Object.assign(
      new Error(`未找到唯一 BitBrowser ${bitSeq} 号窗口${bitName ? `(${bitName})` : ''}`),
      { code: EXIT_BIT_UNAVAILABLE },
    )
  }
  const profile = matches[0]

  // Check both live PIDs and debugging ports so stale port entries don't fool us
  const [aliveMap, ports] = await Promise.all([
    rawApi('pids/alive', { ids: [profile.id] }).then((r) => (r?.success ? r.data || {} : {})).catch(() => ({})),
    api('ports'),
  ])
  const isAlive = Boolean(aliveMap && aliveMap[profile.id])
  let port = isAlive && ports ? ports[profile.id] : null
  let openedByUs = false

  if (!port) {
    if (!autoOpen) {
      throw Object.assign(new Error(`BitBrowser ${bitSeq} 号窗口未开启（已配置不自动拉起）`), {
        code: EXIT_BIT_UNAVAILABLE,
      })
    }
    const openBody = { id: profile.id, queue: true, ignoreDefaultUrls: Boolean(ignoreDefaultUrls) }
    let openRes = await rawApi('open', openBody)
    if (!openRes?.success && /打开中|关闭中|opening|closing/i.test(String(openRes?.msg || ''))) {
      // Confirm no live process exists before resetting stale closing state per BitBrowser docs
      const checkAlive = await rawApi('pids/alive', { ids: [profile.id] }).catch(() => null)
      if (!checkAlive?.data?.[profile.id]) {
        await rawApi('closing/reset', { id: profile.id }).catch(() => null)
        await wait(1500)
        openRes = await rawApi('open', openBody)
      }
    }
    if (!openRes?.success) {
      throw Object.assign(
        new Error(`BitBrowser ${bitSeq} 号窗口打开失败${openRes?.msg ? `: ${openRes.msg}` : ''}`),
        { code: EXIT_BIT_UNAVAILABLE },
      )
    }
    const opened = openRes.data
    port = opened?.http ? String(opened.http).split(':').pop() : null
    openedByUs = true
  }
  if (!port || !Number.isInteger(Number(port))) {
    throw Object.assign(new Error(`BitBrowser ${bitSeq} 号调试端口不可用`), { code: EXIT_BIT_UNAVAILABLE })
  }
  return { id: profile.id, seq: Number(profile.seq), name: profile.name, port: Number(port), openedByUs }
}

/**
 * Close a BitBrowser window ONLY if it was auto-opened by this collector run.
 * Waits >=5s per official BitBrowser docs so the Chromium process exits cleanly before reuse.
 */
export async function closeBitProfileIfOwned({
  bitApiUrl = 'http://127.0.0.1:54345',
  profile,
  cooldownMs = 5200,
}) {
  if (!profile?.openedByUs || !profile?.id) return false
  const baseApi = bitApiUrl.replace(/\/$/, '')
  try {
    await fetch(`${baseApi}/browser/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: profile.id }),
      signal: AbortSignal.timeout(15000),
    })
    if (cooldownMs > 0) await wait(cooldownMs)
    return true
  } catch {
    return false
  }
}

const LOGIN_SELECTORS = {
  pdd: {
    tabTexts: ['账号登录', '密码登录'],
    userSelectors: ['input[placeholder*="账号"]', 'input[placeholder*="手机"]', 'input[type="text"]'],
    passSelectors: ['input[type="password"]'],
    submitTexts: ['登录'],
    agreeSelectors: ['input[type="checkbox"]'],
  },
  tmall: {
    tabTexts: ['密码登录', '账号密码登录'],
    userSelectors: ['#fm-login-id', 'input[name="fm-login-id"]', 'input[placeholder*="账号"]', 'input[type="text"]'],
    passSelectors: ['#fm-login-password', 'input[name="fm-login-password"]', 'input[type="password"]'],
    submitTexts: ['登录', '登 录'],
    agreeSelectors: ['input[type="checkbox"]'],
  },
  douyin: {
    tabTexts: ['邮箱登录', '密码登录', '账号密码登录'],
    userSelectors: ['input[name="email"]', 'input[placeholder*="邮箱"]', 'input[type="email"]', 'input[placeholder*="手机号"]', 'input[placeholder*="账号"]', 'input[type="text"]'],
    passSelectors: ['input[type="password"]', 'input[placeholder*="密码"]'],
    submitTexts: ['登录'],
    agreeSelectors: ['input[type="checkbox"]'],
  },
  jd: {
    tabTexts: ['密码登录', '账户登录'],
    userSelectors: ['#loginname', 'input[name="loginname"]', 'input[type="text"]'],
    passSelectors: ['#nloginpwd', 'input[name="nloginpwd"]', 'input[type="password"]'],
    submitTexts: ['登录', '登 录'],
    agreeSelectors: ['input[type="checkbox"]'],
  },
}

/**
 * On Douyin's `fxg.jinritemai.com/login/common` "请选择店铺" screen, match and click
 * the exact shop card (`index_roleItem` -> `index_introName`) by `targetShopName`.
 */
export async function selectDouyinShop(evalFn, targetShopName) {
  const target = String(targetShopName || '').trim()
  if (!target) {
    return { status: 'needs_manual_verify', message: '抖店进入「请选择店铺」页面但未配置目标平台店铺名称' }
  }
  const pick = await evalFn((expected) => {
    const body = document.body?.innerText || ''
    if (!body.includes('请选择店铺')) return { onPicker: false }
    const norm = (s) => String(s || '').replace(/\s+/g, '').trim()
    const want = norm(expected)
    const cards = [...document.querySelectorAll('div[class*="index_roleItem"]')]
    const available = []
    for (const card of cards) {
      const nameEl = card.querySelector('div[class*="index_introName"]')
      const title = (nameEl?.innerText || '').trim()
      if (title) available.push(title)
      if (title && norm(title) === want) {
        card.scrollIntoView({ block: 'center' })
        card.click()
        return { onPicker: true, clicked: true, matched: title, available }
      }
    }
    // Fallback if Douyin renames CSS module class: match exact text node inside clickable ancestor
    for (const el of document.querySelectorAll('*')) {
      if (el.children.length) continue
      const t = (el.innerText || '').trim()
      if (t && norm(t) === want) {
        let cur = el
        for (let i = 0; i < 4 && cur; i++) {
          if (getComputedStyle(cur).cursor === 'pointer') {
            cur.scrollIntoView({ block: 'center' })
            cur.click()
            return { onPicker: true, clicked: true, matched: t, available }
          }
          cur = cur.parentElement
        }
      }
    }
    return { onPicker: true, clicked: false, available }
  }, target)

  if (!pick?.onPicker) return { status: 'not_picker', message: '' }
  if (!pick.clicked) {
    const names = (pick.available || []).join('、') || '无'
    return {
      status: 'needs_manual_verify',
      message: `抖店「请选择店铺」列表未找到「${target}」（当前可选：${names}）`,
    }
  }
  await wait(3800)
  const after = await evalFn(() => ({
    url: location.href,
    text: (document.body?.innerText || '').slice(0, 1200),
  }))
  if (CAPTCHA_OR_2FA_RE.test(after?.text || '') || /captcha|verify|punish/i.test(after?.url || '')) {
    return { status: 'needs_manual_verify', message: '选择抖店店铺后触发验证，请在 Bit 窗口人工完成' }
  }
  if (/\/login\b|passport/i.test(after?.url || '')) {
    return { status: 'needs_manual_verify', message: `已点击店铺「${target}」但仍停留在登录页，请人工确认` }
  }
  return { status: 'ok', message: `已自动选择抖店店铺「${pick.matched}」` }
}

/**
 * Execute standard username/password form fill on a CDP eval function or Playwright Page.
 * Returns { status: 'ok' | 'needs_manual_verify' | 'auth_failed' | 'needs_manual_login', message: string }.
 */
export async function attemptPasswordLogin(evalFn, platform, credentials, options = {}) {
  const targetShopName = options?.targetShopName || ''

  // 0. Douyin may already be on the post-login "请选择店铺" screen
  if (platform === 'douyin' && targetShopName) {
    const picked = await selectDouyinShop(evalFn, targetShopName)
    if (picked.status !== 'not_picker') return picked
  }

  if (!credentials?.account || !credentials?.password) {
    return { status: 'needs_manual_login', message: '登录已失效且未绑定本地账号密码，请先在采集器控制台录入或人工登录' }
  }
  const baseSpec = LOGIN_SELECTORS[platform] || LOGIN_SELECTORS.tmall
  const spec = {
    ...baseSpec,
    tabTexts:
      platform === 'douyin' && !String(credentials.account).includes('@')
        ? ['密码登录', '账号密码登录', '邮箱登录']
        : baseSpec.tabTexts,
  }

  // 1. Check if already blocked by CAPTCHA / SMS / QR before touching form
  const pre = await evalFn(() => ({
    text: (document.body?.innerText || '').slice(0, 1200),
    hasPwdInput: [...document.querySelectorAll('input[type="password"]')].some((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }),
  }))
  const preText = String(pre?.text || '')
  const hasPasswordOption = Boolean(pre?.hasPwdInput) || spec.tabTexts.some((t) => preText.includes(t))
  if (CAPTCHA_OR_2FA_RE.test(preText) && !hasPasswordOption) {
    return { status: 'needs_manual_verify', message: '登录页要求滑块/短信/扫码验证，请人工在 Bit 窗口完成' }
  }

  // 2a. Switch to email/password tab first and wait briefly so React mounts inputs
  const switched = await evalFn((tabTexts) => {
    const visible = (el) => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    for (const tabText of tabTexts) {
      const tab = [...document.querySelectorAll('.account-center-switch-button,a,button,span,div')].find(
        (el) => el.children.length <= 2 && visible(el) && el.innerText.trim() === tabText,
      )
      if (tab) {
        tab.click()
        return true
      }
    }
    return false
  }, spec.tabTexts)
  if (switched) await wait(600)

  // 2b. Fill account & password, tick agreement checkbox, click submit
  const fillRes = await evalFn(
    (s, acc, pwd) => {
      const visible = (el) => {
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }
      const setVal = (el, val) => {
        const proto = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
        proto?.set?.call(el, val)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      let userEl = null
      for (const sel of s.userSelectors) {
        const cand = [...document.querySelectorAll(sel)].find(visible)
        if (cand) {
          userEl = cand
          break
        }
      }
      let passEl = null
      for (const sel of s.passSelectors) {
        const cand = [...document.querySelectorAll(sel)].find(visible)
        if (cand) {
          passEl = cand
          break
        }
      }
      if (!userEl || !passEl) return { filled: false }
      setVal(userEl, acc)
      setVal(passEl, pwd)
      for (const sel of s.agreeSelectors) {
        const box = [...document.querySelectorAll(sel)].find((el) => visible(el) && !el.checked)
        if (box) box.click()
      }
      const btn = [...document.querySelectorAll('button,input[type="submit"],a')].find((el) => {
        if (!visible(el)) return false
        const t = (el.innerText || el.value || '').replace(/\s+/g, '')
        return s.submitTexts.some((x) => t === x.replace(/\s+/g, ''))
      })
      if (!btn) return { filled: false }
      btn.click()
      return { filled: true }
    },
    spec,
    credentials.account,
    credentials.password,
  )

  if (!fillRes?.filled) {
    return { status: 'needs_manual_verify', message: '未找到标准账密表单（可能需要扫码或短信登录），请人工处理' }
  }

  // 3. Wait briefly for navigation or Douyin shop picker
  await wait(4500)
  if (platform === 'douyin' && targetShopName) {
    const picked = await selectDouyinShop(evalFn, targetShopName)
    if (picked.status !== 'not_picker') return picked
  }

  const post = await evalFn(() => ({
    url: location.href,
    text: (document.body?.innerText || '').slice(0, 1500),
  }))
  const postUrl = String(post?.url || '')
  const postText = String(post?.text || '')

  if (AUTH_ERROR_RE.test(postText)) {
    return { status: 'auth_failed', message: '账号或密码错误，已暂停自动重试，请在控制台核对密码' }
  }
  if (CAPTCHA_OR_2FA_RE.test(postText) || /captcha|verify|punish/i.test(postUrl)) {
    return { status: 'needs_manual_verify', message: '提交登录后触发滑块/短信/扫码验证，请在 Bit 窗口人工完成' }
  }
  if (/login|passport/i.test(postUrl)) {
    return { status: 'needs_manual_verify', message: '提交后仍停留在登录页，请人工在 Bit 窗口确认' }
  }
  return { status: 'ok', message: '自动重登成功' }
}
