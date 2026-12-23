/**
 * Reusable CDP Network JSON response capture & anti-risk guard helper.
 *
 * - Strictly passive: observes only the browser's own XHR/Fetch responses (zero extra requests).
 * - Automatic risk brake: detects HTTP 429 or platform anti-bot/punish/captcha endpoints
 *   so adapters halt immediately before triggering further rate-limits.
 * - Human pacing: randomized jitter waits instead of robotic fixed intervals.
 */

import { setTimeout as delay } from 'node:timers/promises'

const RISK_URL_RE = /(?:captcha|punish|baxia|waf_verify|sec_check|antispam|verify_slide|risk_verify)/i

export function humanWait(minMs = 1800, maxMs = 3400) {
  const lo = Math.max(200, Number(minMs) || 1500)
  const hi = Math.max(lo, Number(maxMs) || lo + 1200)
  const ms = lo + Math.floor(Math.random() * (hi - lo + 1))
  return delay(ms)
}

export class CdpNetworkTap {
  constructor(sendFn) {
    this._send = sendFn
    this._pending = new Map()
    this._captured = []
    this._enabled = false
    this._riskSignal = null
  }

  async enable() {
    if (this._enabled) return
    await this._send('Network.enable', { maxTotalBufferSize: 20 * 1024 * 1024 })
    this._enabled = true
  }

  onEvent(method, params) {
    if (method === 'Network.responseReceived') {
      const { requestId, response, type } = params || {}
      const mime = String(response?.mimeType || '').toLowerCase()
      const url = String(response?.url || '')
      const status = Number(response?.status || 0)

      // Passive risk-control / rate-limit detector (never bypasses; triggers immediate brake)
      if (status === 429) {
        this._riskSignal = { status, url: url.split('?')[0], reason: 'HTTP 429 请求过于频繁', at: Date.now() }
        return
      }
      if ((type === 'XHR' || type === 'Fetch' || type === 'Document') && RISK_URL_RE.test(url)) {
        this._riskSignal = { status, url: url.split('?')[0], reason: '触发平台风控/验证接口', at: Date.now() }
        return
      }

      if (
        (type === 'XHR' || type === 'Fetch' || mime.includes('json')) &&
        status >= 200 &&
        status < 300 &&
        !url.endsWith('.js') &&
        !url.endsWith('.css')
      ) {
        this._pending.set(requestId, {
          url,
          status,
          mime,
          at: Date.now(),
        })
      }
    } else if (method === 'Network.loadingFinished') {
      const meta = this._pending.get(params?.requestId)
      if (!meta) return
      this._pending.delete(params.requestId)
      this._fetchBody(params.requestId, meta)
    } else if (method === 'Network.loadingFailed') {
      this._pending.delete(params?.requestId)
    }
  }

  getRiskSignal() {
    return this._riskSignal
  }

  clearRiskSignal() {
    this._riskSignal = null
  }

  async _fetchBody(requestId, meta) {
    try {
      const res = await this._send('Network.getResponseBody', { requestId })
      if (!res?.body) return
      const text = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body
      const trimmed = text.trim()
      if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return
      const json = JSON.parse(trimmed)
      this._captured.push({ ...meta, json })
      if (this._captured.length > 300) this._captured.shift()
    } catch {
      // Body evicted or non-JSON; ignore safely
    }
  }

  clear() {
    this._captured = []
    this._pending.clear()
  }

  list() {
    return this._captured.slice()
  }

  findLatest(urlPattern, predicate = null) {
    for (let i = this._captured.length - 1; i >= 0; i--) {
      const entry = this._captured[i]
      const urlMatch = typeof urlPattern === 'string' ? entry.url.includes(urlPattern) : urlPattern.test(entry.url)
      if (!urlMatch) continue
      if (!predicate || predicate(entry.json, entry)) return entry
    }
    return null
  }
}
