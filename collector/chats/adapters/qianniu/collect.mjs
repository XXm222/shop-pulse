/**
 * Tmall / Taobao Qianniu MTOP chat collector.
 * Ported from cs-qc-workbench@e658146f backend/app/qianniu_v2/{client,runner,session}.py.
 */

import { pathToFileURL } from 'node:url'
import {
  EXIT_AUTH_FAILED,
  EXIT_BIT_UNAVAILABLE,
  EXIT_MANUAL_LOGIN,
  EXIT_MANUAL_VERIFY,
  EXIT_OK,
  appendUniqueMessages,
  attemptPlaywrightLogin,
  buildMtopSign,
  chinaDayBoundsMs,
  closeBitProfileIfOwned,
  extractImageUrls,
  loadChromium,
  loadManifest,
  looksLikeCaptcha,
  looksLikeLogin,
  openBitProfile,
  parseJsonp,
  readAdapterEnv,
  readExistingMessageKeys,
  readStdinCredentials,
  saveManifest,
  sleepJitter,
  stableMsgId,
  toChinaIso,
  writeSummary,
} from '../common.mjs'

const GATEWAY = 'https://h5api.m.taobao.com/h5'
const APP_KEY = '12574478'
const CONVERSATION_API = 'mtop.taobao.wireless.amp2.paas.conversation.list'
const MESSAGE_API = 'mtop.taobao.wireless.amp2.im.paas.message.list'

export function extractQianniuAuth(cookies) {
  const tokenRaw = cookies.find((c) => c?.name === '_m_h5_tk' && c?.value)?.value || ''
  const token = String(tokenRaw).split('_')[0]
  const snRaw = cookies.find((c) => c?.name === 'sn' && c?.value)?.value || ''
  const snDecoded = snRaw ? decodeURIComponent(String(snRaw)) : ''
  const sellerNick = snDecoded ? (snDecoded.startsWith('cntaobao') ? snDecoded : `cntaobao${snDecoded}`) : ''
  return { token, sellerNick }
}

export function parseQianniuConversations(payload) {
  const rows = payload?.data?.result
  if (!Array.isArray(rows)) return []
  const refs = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const cid = String(typeof row.cid === 'object' ? row.cid?.appCid || '' : row.cid || '').trim()
    const userId = String(typeof row.userID === 'object' ? row.userID?.appUid || '' : row.userID || '').trim()
    if (cid && userId) {
      refs.push({ cid, userId, buyerNick: String(row.displayName || '').trim() })
    }
  }
  return refs
}

export function normalizeQianniuMessage(message, ref, sellerNick) {
  const sender = String(message?.senderName || '').trim()
  const contentRaw = message?.content
  const content = typeof contentRaw === 'string' ? contentRaw : JSON.stringify(contentRaw || '')
  let rawRole = 'unknown'
  if (sender && sellerNick && (sender.includes(sellerNick.replace(/^cntaobao/, '')) || sender.includes(':'))) {
    rawRole = 'agent'
  } else if (sender && sender !== 'system') {
    rawRole = 'buyer'
  }
  const { iso, ms } = toChinaIso(message?.sendTime)
  const rawMsgId = String(message?.messageId || message?.msgId || '').trim()
  const msgId = rawMsgId || stableMsgId(ref.cid, ms, sender, content)
  const imgs = extractImageUrls(content)
  let displayText = content
  if (content.startsWith('{')) {
    try {
      const parsed = JSON.parse(content)
      displayText = String(parsed.text || parsed.title || parsed.summary || '').trim()
      const extSender = parsed.extensions?.sender_nick || ''
      if (extSender && (extSender.includes(':') || extSender.includes('旗舰店') || extSender.includes('专营店'))) {
        rawRole = 'agent'
      }
    } catch {}
  }

  return {
    conversation_id: ref.cid,
    buyer_key: ref.userId,
    buyer_nick: ref.buyerNick,
    agent_nick: rawRole === 'agent' ? sender.replace(/^cntaobao/, '') : '',
    msg_id: msgId,
    send_time: iso,
    send_ts_ms: ms,
    sender: sender.replace(/^cntaobao/, ''),
    raw_role: rawRole,
    content_type: imgs.length > 0 ? 'image' : content.startsWith('{') ? 'card' : 'text',
    content,
    display_text: displayText || (imgs.length > 0 ? '[图片]' : ''),
    image_urls: imgs,
    raw_payload: {
      contentType: String(message?.contentType || ''),
      senderName: sender,
    },
  }
}

async function mtopRequest(cookies, token, api, dataObj, _retried = false) {
  const dataText = JSON.stringify(dataObj)
  const t = String(Date.now())
  const sign = buildMtopSign(token, t, APP_KEY, dataText)
  const callback = api === CONVERSATION_API ? 'mtopjsonp3' : 'mtopjsonp4'
  const qs = new URLSearchParams({
    jsv: '2.6.2',
    appKey: APP_KEY,
    t,
    sign,
    api,
    v: '1.0',
    type: 'jsonp',
    dataType: 'jsonp',
    callback,
    data: dataText,
  })
  const cookieHeader = cookies
    .filter((c) => c?.name && c?.value && /taobao\.com|tmall\.com/i.test(String(c.domain || '')))
    .map((c) => `${c.name}=${c.value}`)
    .join('; ')

  await sleepJitter(1200, 3000)
  const res = await fetch(`${GATEWAY}/${api}/1.0/?${qs.toString()}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Cookie: cookieHeader,
      Referer: 'https://market.m.taobao.com/',
      Accept: '*/*',
    },
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  const payload = parseJsonp(text)
  const retText = Array.isArray(payload?.ret) ? payload.ret.join(' ') : String(payload?.ret || '')
  if (retText.includes('FAIL_SYS_TOKEN_EXOIRED') || retText.includes('FAIL_SYS_TOKEN_EXPIRED')) {
    if (!_retried) {
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
      let newToken = ''
      const updated = [...cookies]
      for (const sc of setCookies) {
        const pair = sc.split(';')[0]
        const eq = pair.indexOf('=')
        if (eq > 0) {
          const name = pair.slice(0, eq).trim()
          const value = pair.slice(eq + 1).trim()
          if (name === '_m_h5_tk' || name === '_m_h5_tk_enc') {
            const idx = updated.findIndex((c) => c?.name === name && /taobao\.com|tmall\.com/i.test(String(c.domain || '')))
            if (idx >= 0) updated[idx] = { ...updated[idx], value }
            else updated.push({ name, value, domain: '.taobao.com' })
            if (name === '_m_h5_tk') newToken = value.split('_')[0]
          }
        }
      }
      if (newToken) {
        return await mtopRequest(updated, newToken, api, dataObj, true)
      }
    }
    throw Object.assign(new Error(`千牛 MTOP 令牌已过期且自动续期失败：${retText}`), { code: EXIT_MANUAL_LOGIN })
  }
  if (retText.includes('FAIL_SYS_SESSION_EXPIRED')) {
    throw Object.assign(new Error(`千牛登录态已过期：${retText}`), { code: EXIT_MANUAL_LOGIN })
  }
  if (looksLikeCaptcha(retText)) {
    throw Object.assign(new Error(`千牛触发风控验证：${retText}`), { code: EXIT_MANUAL_VERIFY })
  }
  if (!retText.startsWith('SUCCESS')) {
    if (looksLikeLogin(retText)) {
      throw Object.assign(new Error(`千牛需要重新登录：${retText}`), { code: EXIT_MANUAL_LOGIN })
    }
    throw new Error(`千牛接口异常：${retText}`)
  }
  return payload
}

async function main() {
  const { businessDay, outputDir, shopConfig, batchSize } = readAdapterEnv()
  const manifest = loadManifest(outputDir, {
    shopKey: shopConfig.shop_key,
    platform: shopConfig.platform || 'tmall',
    businessDay,
  })
  const seenKeys = readExistingMessageKeys(outputDir)
  manifest.message_count = seenKeys.size
  const completedSet = new Set(manifest.completed_cids)

  const credentials = readStdinCredentials()
  let browser
  let profile
  try {
    profile = await openBitProfile({
      bitApiUrl: shopConfig.bit_api_url,
      bitSeq: shopConfig.bit_seq,
      bitName: shopConfig.bit_name,
      autoOpen: shopConfig.auto_open_window !== false,
    })
    const chromium = loadChromium()
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${profile.port}`)
    const context = browser.contexts()[0]
    if (!context) throw Object.assign(new Error('未找到千牛浏览器上下文'), { code: EXIT_MANUAL_LOGIN })

    const ensureQianniuCookies = async (forceRelogin = false) => {
      let cks = await context.cookies()
      let auth = extractQianniuAuth(cks)
      if (!forceRelogin && auth.token && auth.sellerNick) {
        return { cookies: cks, ...auth }
      }
      const seedPage = await context.newPage()
      try {
        const workbenchUrl = 'https://myseller.taobao.com/home.htm/QnworkbenchHome/'
        await seedPage.goto(workbenchUrl, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {})
        await sleepJitter(2200, 3200)
        // If session expired and redirected to Taobao login, attempt standard password re-login
        if (looksLikeLogin(seedPage.url())) {
          await attemptPlaywrightLogin(seedPage, 'tmall', credentials, { targetUrl: workbenchUrl })
        }
        // Visit Qianniu IM web page to ensure _m_h5_tk and sn cookies are seeded
        await seedPage.goto('https://qn.taobao.com/home.htm/chat', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {})
        await sleepJitter(2500, 3500)
        if (looksLikeLogin(seedPage.url())) {
          await attemptPlaywrightLogin(seedPage, 'tmall', credentials, { targetUrl: 'https://qn.taobao.com/home.htm/chat' })
        }
        cks = await context.cookies()
        auth = extractQianniuAuth(cks)
      } finally {
        await seedPage.close().catch(() => {})
      }
      if (!auth.token || !auth.sellerNick) {
        throw Object.assign(
          new Error('缺少千牛必需 Cookie（_m_h5_tk 或 sn），请在 BitBrowser 窗口打开千牛网页聊天并核对登录态'),
          { code: EXIT_MANUAL_LOGIN }
        )
      }
      return { cookies: cks, ...auth }
    }

    let { cookies, token, sellerNick } = await ensureQianniuCookies(false)

    const dateKey = businessDay.replaceAll('-', '')
    let listPayload
    try {
      listPayload = await mtopRequest(cookies, token, CONVERSATION_API, {
        selfWwNick: null,
        targetWwNick: null,
        beginDate: dateKey,
        endDate: dateKey,
      })
    } catch (firstErr) {
      if (Number(firstErr?.code) === EXIT_MANUAL_LOGIN) {
        // Session expired mid-cookie: try automatic re-login once and retry MTOP request
        ;({ cookies, token, sellerNick } = await ensureQianniuCookies(true))
        listPayload = await mtopRequest(cookies, token, CONVERSATION_API, {
          selfWwNick: null,
          targetWwNick: null,
          beginDate: dateKey,
          endDate: dateKey,
        })
      } else {
        throw firstErr
      }
    }
    const conversations = parseQianniuConversations(listPayload)
    manifest.source_conversation_count = conversations.length

    if (conversations.length === 0) {
      manifest.status = 'empty_unverified'
      manifest.incomplete_reason = '千牛返回零会话，建议刷新登录态后复核'
      saveManifest(outputDir, manifest)
      writeSummary(outputDir, { status: manifest.status, message: manifest.incomplete_reason })
      process.exitCode = EXIT_OK
      return
    }

    const { end: dayEndCursor } = chinaDayBoundsMs(businessDay)
    const remainingRefs = conversations.filter((c) => !completedSet.has(c.cid))
    const batch = remainingRefs.slice(0, batchSize)
    let addedMessages = 0

    for (const ref of batch) {
      const allMsgs = []
      let cursor = dayEndCursor
      while (true) {
        const payload = await mtopRequest(cookies, token, MESSAGE_API, {
          userNick: sellerNick,
          cid: ref.cid,
          userId: ref.userId,
          cursor,
          forward: false,
          count: 100,
          needRecalledContent: true,
        })
        const data = payload?.data || {}
        const pageMsgs = Array.isArray(data.userMessages) ? data.userMessages : []
        allMsgs.push(...pageMsgs)
        const nextCursor = data.nextCursor
        if (pageMsgs.length === 0 || !nextCursor || String(nextCursor) === String(cursor) || pageMsgs.length < 100) {
          break
        }
        cursor = nextCursor
      }

      const normalized = allMsgs
        .filter((m) => m && typeof m === 'object')
        .map((m) => normalizeQianniuMessage(m, ref, sellerNick))
      addedMessages += appendUniqueMessages(outputDir, normalized, seenKeys)
      completedSet.add(ref.cid)

      manifest.completed_cids = Array.from(completedSet)
      manifest.message_count = seenKeys.size
      saveManifest(outputDir, manifest)
    }

    const left = conversations.filter((c) => !completedSet.has(c.cid)).length
    manifest.status = left > 0 ? 'partial' : 'completed'
    manifest.incomplete_reason = left > 0 ? `分批采集中，剩余 ${left} 通待下轮续采` : ''
    saveManifest(outputDir, manifest)
    writeSummary(outputDir, {
      status: manifest.status,
      source_conversation_count: conversations.length,
      completed_conversations: completedSet.size,
      remaining_conversations: left,
      message_count: seenKeys.size,
      added_messages: addedMessages,
      message: manifest.incomplete_reason || `千牛采集完成：${completedSet.size} 通 / ${seenKeys.size} 条消息`,
    })
    process.exitCode = EXIT_OK
  } catch (err) {
    const code = Number(err?.code) || 1
    const msg = String(err?.message || err)
    manifest.status =
      code === EXIT_MANUAL_VERIFY || code === EXIT_MANUAL_LOGIN || code === EXIT_AUTH_FAILED
        ? 'awaiting_verification'
        : 'error'
    manifest.incomplete_reason = msg
    manifest.completed_cids = Array.from(completedSet)
    manifest.message_count = seenKeys.size
    saveManifest(outputDir, manifest)
    writeSummary(outputDir, { status: manifest.status, message: msg })
    console.error(msg)
    process.exitCode = [EXIT_MANUAL_VERIFY, EXIT_AUTH_FAILED, EXIT_BIT_UNAVAILABLE, EXIT_MANUAL_LOGIN].includes(code)
      ? code
      : 1
  } finally {
    await browser?.close().catch(() => {})
    await closeBitProfileIfOwned({ bitApiUrl: shopConfig.bit_api_url, profile })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
