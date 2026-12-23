/**
 * Douyin Feige (pigeon.jinritemai.com) chat collector.
 * Ported from cs-qc-workbench@e658146f backend/app/feige_downloader.py.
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
  chinaDayBoundsMs,
  closeBitProfileIfOwned,
  extractImageUrls,
  loadChromium,
  loadManifest,
  looksLikeCaptcha,
  looksLikeLogin,
  openBitProfile,
  readAdapterEnv,
  readExistingMessageKeys,
  readStdinCredentials,
  saveManifest,
  sleepJitter,
  stableMsgId,
  toChinaIso,
  writeSummary,
} from '../common.mjs'

const WORKSPACE_URL = 'https://im.jinritemai.com/pc_seller_v2/main/workspace'
const CONVERSATION_API = 'https://pigeon.jinritemai.com/backstage/fuzzySearchConversation?PIGEON_BIZ_TYPE=2&_pms=1'
const PAGE_SIZE = 25
const MAX_CONVERSATIONS = 2000

export function buildFeigeRequestBody(businessDay, page = 1) {
  const { start, end } = chinaDayBoundsMs(businessDay)
  return {
    evaluationTypeList: [],
    commentType: [],
    sessionTypeList: [],
    conversation_server_type: [],
    page,
    size: PAGE_SIZE,
    evaluationLabelList: [],
    workTimeType: 0,
    isFirstResolutionConversation: false,
    inquiryOrderTypes: [],
    isInquiryOrders: [-1, 0, 1],
    turn2_labor_type_agg: [],
    conversationEvaluationType: [],
    robot_evaluation_type: [],
    humanEvaluationType: [],
    conv_source: [],
    dispatch_group_id: [],
    startTime: start,
    endTime: end,
    startSceneTypeList: [1, 2, 3, 4, 5, 8, 0],
    endSceneTypeList: [1, 2, 6, 7, 8, 9, 10, 11],
    staffQuery: '',
    conversationId: '',
    content: '',
  }
}

export function mapFeigeRole(message) {
  const ext = message?.ext && typeof message.ext === 'object' ? message.ext : {}
  const senderRole = String(ext.sender_role ?? message?.sender_role ?? message?.role ?? '').trim()
  if (senderRole === '1' || senderRole === 'buyer' || message?.from === 'buyer') return 'buyer'
  if (senderRole === '3' || senderRole === 'robot' || message?.is_robot === true) return 'robot'
  if (senderRole === '2' || senderRole === 'seller' || senderRole === 'agent') return 'agent'
  if (senderRole === '0' || senderRole === 'system') return 'system'
  return 'unknown'
}

export function normalizeFeigeConversation(conversation, shopName) {
  const convId = String(conversation?.conversationId || conversation?.conversation_id || conversation?.id || '').trim()
  if (!convId) return { convId: '', messages: [] }
  const buyerNick = String(conversation?.userName || '买家').trim()
  const buyerKey = String(conversation?.userId || convId).trim()
  const staffNick = String(conversation?.staffName || shopName || '客服').trim()
  const chats = Array.isArray(conversation?.chats) ? conversation.chats : []

  const messages = []
  for (const m of chats) {
    if (!m || typeof m !== 'object') continue
    const ext = m.ext && typeof m.ext === 'object' ? m.ext : {}
    let content = String(m.content || '').trim()
    if (!content) {
      for (const k of ['hint_content', 'customer_hint', 'cs_special_content', 'hint_content_customer']) {
        if (ext[k]) {
          content = String(ext[k]).trim()
          break
        }
      }
    }
    if (!content) {
      content = `[${ext.type || '飞鸽消息'}]`
    }
    const role = mapFeigeRole(m)
    const { iso, ms } = toChinaIso(m.create_time ?? m.sendTime ?? m.timestamp)
    const sender = role === 'buyer' ? buyerNick : role === 'agent' || role === 'robot' ? staffNick : '系统'
    const rawMsgId = String(m.ServerMessageId || m.msg_id || m.msgId || m.id || m.index_in_conversation || '').trim()
    const msgId = rawMsgId || stableMsgId(convId, ms, sender, content)
    const imgs = extractImageUrls(content)
    const msgTypeRaw = String(m.msg_type || ext.type || '').toLowerCase()
    const contentType = imgs.length > 0 || msgTypeRaw.includes('image') ? 'image' : role === 'system' ? 'system' : 'text'

    messages.push({
      conversation_id: convId,
      buyer_key: buyerKey,
      buyer_nick: buyerNick,
      agent_nick: role === 'agent' ? staffNick : '',
      msg_id: msgId,
      send_time: iso,
      send_ts_ms: ms,
      sender,
      raw_role: role,
      content_type: contentType,
      content,
      display_text: contentType === 'image' ? '[图片]' : content,
      image_urls: imgs,
      raw_payload: {
        msg_type: m.msg_type ?? '',
        ext_type: ext.type ?? '',
        sender_role: ext.sender_role ?? m.sender_role ?? '',
        quick_reply: m.quickReply ?? m.quick_reply ?? ext.quickReply ?? null,
      },
    })
  }
  return { convId, messages }
}

async function main() {
  const { businessDay, outputDir, shopConfig } = readAdapterEnv()
  const manifest = loadManifest(outputDir, {
    shopKey: shopConfig.shop_key,
    platform: shopConfig.platform || 'douyin',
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
    if (!context) throw Object.assign(new Error('未找到抖店浏览器上下文'), { code: EXIT_MANUAL_LOGIN })

    let page = context.pages().find((p) => p.url().includes('jinritemai.com'))
    if (!page) {
      page = await context.newPage()
      await page.goto(WORKSPACE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    } else if (!page.url().includes('im.jinritemai.com')) {
      await page.goto(WORKSPACE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    }
    await sleepJitter(1200, 1800)

    let relogged = false
    const tryDouyinRelogin = async () => {
      if (relogged) {
        throw Object.assign(new Error('抖店飞鸽自动重登后仍无法访问，请人工检查验证弹窗'), { code: EXIT_MANUAL_VERIFY })
      }
      relogged = true
      if (!looksLikeLogin(page.url())) {
        await page.goto('https://fxg.jinritemai.com/login/common', { waitUntil: 'domcontentloaded', timeout: 25000 })
        await sleepJitter(1800, 2600)
      }
      await attemptPlaywrightLogin(page, 'douyin', credentials, {
        targetUrl: WORKSPACE_URL,
        targetShopName: shopConfig.name || '',
      })
    }

    const currentUrl = page.url()
    let pageText = await page.evaluate(() => document.body?.innerText?.slice(0, 1200) || '').catch(() => '')
    if (looksLikeLogin(currentUrl) || pageText.includes('请选择店铺')) {
      await tryDouyinRelogin()
      pageText = await page.evaluate(() => document.body?.innerText?.slice(0, 1200) || '').catch(() => '')
    }
    if (looksLikeCaptcha(pageText)) {
      throw Object.assign(new Error('飞鸽页面检测到验证/滑块/弹窗提示，请人工处理'), { code: EXIT_MANUAL_VERIFY })
    }

    let pageNum = 1
    let total = 0
    let fetched = 0
    let addedMessages = 0
    let addedConvs = 0

    while (fetched < MAX_CONVERSATIONS) {
      const body = buildFeigeRequestBody(businessDay, pageNum)
      const payload = await page.evaluate(
        async ({ apiUrl, reqBody }) => {
          const res = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(reqBody),
          })
          return { status: res.status, json: await res.json().catch(() => null), text: res.ok ? '' : await res.text().catch(() => '') }
        },
        { apiUrl: CONVERSATION_API, reqBody: body }
      )

      if (payload.status === 401 || payload.status === 403) {
        if (!relogged) {
          await tryDouyinRelogin()
          continue
        }
        throw Object.assign(new Error(`飞鸽接口返回 HTTP ${payload.status}，请重新登录`), { code: EXIT_MANUAL_LOGIN })
      }
      const dataObj = payload.json
      if (!dataObj || typeof dataObj !== 'object') {
        if (looksLikeCaptcha(payload.text)) {
          throw Object.assign(new Error('飞鸽接口触发安全验证'), { code: EXIT_MANUAL_VERIFY })
        }
        throw new Error(`飞鸽接口返回非 JSON（HTTP ${payload.status}）`)
      }
      if (dataObj.code !== 0) {
        const msg = String(dataObj.msg || dataObj.message || '未知错误')
        if (looksLikeCaptcha(msg)) throw Object.assign(new Error(`飞鸽需人工验证：${msg}`), { code: EXIT_MANUAL_VERIFY })
        if (looksLikeLogin(msg)) {
          if (!relogged) {
            await tryDouyinRelogin()
            continue
          }
          throw Object.assign(new Error(`飞鸽登录失效：${msg}`), { code: EXIT_MANUAL_LOGIN })
        }
        throw new Error(`飞鸽会话查询失败：${msg}`)
      }

      const rawData = dataObj.data || []
      const list = Array.isArray(rawData) ? rawData : rawData.conversations || rawData.list || []
      total = Number(dataObj.total || list.length || 0)
      manifest.source_conversation_count = total

      if (list.length === 0) break

      for (const conv of list) {
        fetched += 1
        const { convId, messages } = normalizeFeigeConversation(conv, shopConfig.name)
        if (!convId) continue
        if (!completedSet.has(convId)) {
          addedMessages += appendUniqueMessages(outputDir, messages, seenKeys)
          completedSet.add(convId)
          addedConvs += 1
        }
      }

      manifest.completed_cids = Array.from(completedSet)
      manifest.message_count = seenKeys.size
      saveManifest(outputDir, manifest)

      if (fetched >= total || list.length < PAGE_SIZE) break
      pageNum += 1
      await sleepJitter(500, 1200)
    }

    manifest.status = total === 0 && completedSet.size === 0 ? 'empty_unverified' : 'completed'
    manifest.incomplete_reason = manifest.status === 'empty_unverified' ? '平台返回零会话，建议人工核对登录态与当天是否有接待' : ''
    saveManifest(outputDir, manifest)
    writeSummary(outputDir, {
      status: manifest.status,
      source_conversation_count: total,
      completed_conversations: completedSet.size,
      added_conversations: addedConvs,
      message_count: seenKeys.size,
      added_messages: addedMessages,
      message: manifest.incomplete_reason || `飞鸽采集完成：${completedSet.size} 通 / ${seenKeys.size} 条消息`,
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
