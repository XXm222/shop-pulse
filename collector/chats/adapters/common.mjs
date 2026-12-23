/**
 * Shared helpers for customer service chat adapters.
 * Reuses BitBrowser CDP management & exit codes from collector/shops/bit_login.mjs.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

export function loadChromium() {
  const candidates = [
    'playwright-core',
    path.resolve(__dirname, '../../node_modules/playwright-core'),
    path.resolve(__dirname, '../../../frontend/node_modules/playwright-core'),
  ]
  for (const mod of candidates) {
    try {
      return require(mod).chromium
    } catch {}
  }
  throw new Error('未找到 playwright-core，请在 collector/ 或 frontend/ 目录安装依赖')
}

export {
  EXIT_OK,
  EXIT_MANUAL_VERIFY,
  EXIT_AUTH_FAILED,
  EXIT_BIT_UNAVAILABLE,
  EXIT_MANUAL_LOGIN,
  openBitProfile,
  closeBitProfileIfOwned,
  readStdinCredentials,
  attemptPasswordLogin,
  selectDouyinShop,
} from '../../shops/bit_login.mjs'

import {
  EXIT_AUTH_FAILED as _EXIT_AUTH_FAILED,
  EXIT_MANUAL_LOGIN as _EXIT_MANUAL_LOGIN,
  EXIT_MANUAL_VERIFY as _EXIT_MANUAL_VERIFY,
  attemptPasswordLogin as _attemptPasswordLogin,
} from '../../shops/bit_login.mjs'

const CAPTCHA_RE =
  /滑块|拖动|安全验证|请完成验证|图形验证码|短信验证码|人机验证|风险检测|captcha|verify|FAIL_SYS_USER_VALIDATE|FAIL_SYS_ILLEGAL_ACCESS/i

const LOGIN_RE =
  /登录|login|passport|FAIL_SYS_SESSION_EXPIRED|SESSION_EXPIRED|请先登录|未登录/i

const IMAGE_URL_RE = /https?:\/\/[^\s"'<>]+|\/\/[^\s"'<>]+/gi

export function readAdapterEnv() {
  const businessDay = String(process.env.BUSINESS_DAY || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDay)) {
    throw new Error(`Invalid BUSINESS_DAY: ${businessDay}`)
  }
  const outputDir = String(process.env.OUTPUT_DIR || '').trim()
  if (!outputDir) {
    throw new Error('Missing OUTPUT_DIR')
  }
  const shopConfig = JSON.parse(String(process.env.SHOP_CONFIG_JSON || '{}'))
  fs.mkdirSync(outputDir, { recursive: true })
  return {
    businessDay,
    outputDir,
    shopConfig,
    batchSize: Math.max(1, Math.min(200, Number(shopConfig.batch_size || 20))),
  }
}

export function chinaDayBoundsMs(businessDay) {
  const start = new Date(`${businessDay}T00:00:00.000+08:00`).getTime()
  const end = new Date(`${businessDay}T23:59:59.999+08:00`).getTime()
  return { start, end }
}

export function toChinaIso(tsValue) {
  if (tsValue === null || tsValue === undefined || tsValue === '') return { iso: '', ms: null }
  let num = Number(tsValue)
  if (!Number.isFinite(num)) {
    const parsed = Date.parse(String(tsValue))
    if (!Number.isFinite(parsed)) return { iso: String(tsValue), ms: null }
    num = parsed
  }
  // Convert seconds to milliseconds if needed
  if (num > 0 && num < 1e11) num = Math.round(num * 1000)
  const dt = new Date(num + 8 * 3600 * 1000)
  const iso = dt.toISOString().replace('Z', '+08:00')
  return { iso, ms: Math.round(num) }
}

export function stableMsgId(convId, tsMs, sender, content) {
  const seed = `${convId}|${tsMs ?? ''}|${sender || ''}|${content || ''}`
  return 'gen_' + crypto.createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 24)
}

export function extractImageUrls(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value || '')
  const out = []
  const matches = text.match(IMAGE_URL_RE) || []
  for (const raw of matches) {
    const url = raw.startsWith('//') ? `https:${raw}` : raw
    if (/\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(url) || /img|image|pic|avatar/i.test(url)) {
      if (!out.includes(url)) out.push(url)
    }
  }
  return out.slice(0, 20)
}

export function looksLikeCaptcha(text) {
  return CAPTCHA_RE.test(String(text || ''))
}

export function looksLikeLogin(text) {
  return LOGIN_RE.test(String(text || ''))
}

export function loadManifest(outputDir, { shopKey, platform, businessDay }) {
  const file = path.join(outputDir, 'manifest.json')
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        parsed.completed_cids = Array.isArray(parsed.completed_cids) ? parsed.completed_cids : []
        parsed.uploaded_cids = Array.isArray(parsed.uploaded_cids) ? parsed.uploaded_cids : []
        parsed.failed_cids = parsed.failed_cids && typeof parsed.failed_cids === 'object' ? parsed.failed_cids : {}
        return parsed
      }
    } catch {}
  }
  return {
    shop_key: shopKey,
    platform,
    business_day: businessDay,
    status: 'partial',
    source_conversation_count: null,
    completed_cids: [],
    uploaded_cids: [],
    failed_cids: {},
    message_count: 0,
    incomplete_reason: '',
    run_ts: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }
}

export function saveManifest(outputDir, manifest) {
  manifest.updated_at = new Date().toISOString()
  const file = path.join(outputDir, 'manifest.json')
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

export function writeSummary(outputDir, summary) {
  const file = path.join(outputDir, 'summary.json')
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(summary, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
}

export function readExistingMessageKeys(outputDir) {
  const file = path.join(outputDir, 'messages.jsonl')
  const keys = new Set()
  if (!fs.existsSync(file)) return keys
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (obj.conversation_id && obj.msg_id) {
        keys.add(`${obj.conversation_id}::${obj.msg_id}`)
      }
    } catch {}
  }
  return keys
}

export function appendUniqueMessages(outputDir, messages, seenKeys) {
  const file = path.join(outputDir, 'messages.jsonl')
  const toWrite = []
  for (const msg of messages) {
    if (!msg.conversation_id || !msg.msg_id) continue
    const key = `${msg.conversation_id}::${msg.msg_id}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    toWrite.push(JSON.stringify(msg))
  }
  if (toWrite.length > 0) {
    fs.appendFileSync(file, toWrite.join('\n') + '\n', 'utf8')
  }
  return toWrite.length
}

export async function sleepJitter(minMs, maxMs) {
  const ms = Math.round(minMs + Math.random() * Math.max(0, maxMs - minMs))
  await new Promise((resolve) => setTimeout(resolve, ms))
}

export function md5Hex(input) {
  return crypto.createHash('md5').update(String(input), 'utf8').digest('hex')
}

export function buildMtopSign(token, timestampMs, appKey, dataText) {
  return md5Hex(`${token}&${timestampMs}&${appKey}&${dataText}`)
}

export function parseJsonp(text) {
  const raw = String(text || '').trim()
  const start = raw.indexOf('(')
  const end = raw.lastIndexOf(')')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Invalid JSONP response')
  }
  return JSON.parse(raw.slice(start + 1, end))
}

/**
 * Playwright wrapper around `attemptPasswordLogin` (supports both top frame and login iframes
 * like Taobao's `havanalogin.taobao.com/mini_login.htm`).
 *
 * Strictly halts with EXIT_MANUAL_VERIFY on CAPTCHA/slider/SMS/QR/popup challenges,
 * EXIT_AUTH_FAILED on wrong password, or EXIT_MANUAL_LOGIN when no local credentials exist.
 */
export async function attemptPlaywrightLogin(
  page,
  platform,
  credentials,
  { targetUrl = '', targetShopName = '' } = {},
) {
  // Pick the active login frame (Taobao/Tmall often renders the form inside havanalogin iframe)
  const pickLoginFrame = () => {
    const sub = page
      .frames()
      .find(
        (f) =>
          f !== page.mainFrame() &&
          /havanalogin|mini_login|login\.taobao|login\.tmall|passport/i.test(f.url()),
      )
    return sub || page.mainFrame()
  }

  const evalInFrame = async (fn, ...args) => {
    const frame = pickLoginFrame()
    // Pass string expression so Playwright evaluates via CDP Runtime.evaluate (immune to strict page CSP unsafe-eval)
    const expr = `(${fn.toString()})(...${JSON.stringify(args)})`
    return await frame.evaluate(expr)
  }

  const res = await _attemptPasswordLogin(evalInFrame, platform, credentials, { targetShopName })
  if (res.status === 'ok') {
    if (targetUrl) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
      await sleepJitter(1800, 2800)
    }
    return true
  }
  if (res.status === 'auth_failed') {
    throw Object.assign(new Error(res.message), { code: _EXIT_AUTH_FAILED })
  }
  if (res.status === 'needs_manual_login') {
    throw Object.assign(new Error(res.message), { code: _EXIT_MANUAL_LOGIN })
  }
  throw Object.assign(new Error(res.message), { code: _EXIT_MANUAL_VERIFY })
}
