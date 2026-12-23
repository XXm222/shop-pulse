/**
 * Pinduoduo (mms.pinduoduo.com/mms-chat/search) chat collector.
 * Ported from cs-qc-workbench@e658146f backend/app/pdd_downloader.py.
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

const HOME_URL = 'https://mms.pinduoduo.com/mms-chat/search?msfrom=mms_sidenav'
const CONVERSATION_PATH = '/latitude/search/message/getMessagesUsers'
const MESSAGE_PATH = '/latitude/search/message/getMessages'

function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k]
  }
  return ''
}

export function normalizePddMessage(message, conversation, userInfo, shopName) {
  const convId = String(pick(conversation, 'convId', 'conversationId', 'uid', 'id')).trim()
  const rawContent = String(pick(message, 'content', 'msgContent', 'text', 'body')).trim()
  const msgType = String(pick(message, 'type', 'contentType', 'msgType'))
  let content = rawContent
  if (msgType === '41' && content && !content.startsWith('[')) content = `[系统] ${content}`

  let rawRole = 'unknown'
  if (msgType === '41') rawRole = 'system'
  else if (message?.direction === false) rawRole = 'buyer'
  else if (message?.direction === true) rawRole = 'agent'

  const buyerNick = String(pick(userInfo, 'nickname', 'nick', 'userNick') || pick(conversation, 'nickname', 'nick', 'userNick') || '').trim()
  const buyerKey = String(pick(userInfo, 'uid', 'userId') || pick(conversation, 'uid', 'userId', 'buyerId') || '').trim()
  const agentNick = String(pick(message, 'csname', 'senderName', 'senderNick', 'fromName') || shopName || '').trim()
  const sender = rawRole === 'buyer' ? buyerNick : agentNick
  const { iso, ms } = toChinaIso(pick(message, 'ts', 'sendTime', 'msgTime', 'time', 'timestamp', 'createdAt'))
  const rawMsgId = String(pick(message, 'msgId', 'messageId', 'id', 'mid', 'uuid')).trim()
  const msgId = rawMsgId || stableMsgId(convId, ms, sender, content)
  const imgs = extractImageUrls(content)
  const contentType = rawRole === 'system' ? 'system' : imgs.length > 0 ? 'image' : 'text'

  return {
    conversation_id: convId,
    buyer_key: buyerKey,
    buyer_nick: buyerNick,
    agent_nick: rawRole === 'agent' ? agentNick : '',
    msg_id: msgId,
    send_time: iso,
    send_ts_ms: ms,
    sender,
    raw_role: rawRole,
    content_type: contentType,
    content,
    display_text: contentType === 'image' ? '[图片]' : content,
    image_urls: imgs,
    raw_payload: {
      type: msgType,
      direction: message?.direction ?? null,
      quick_reply: pick(message, 'quickReply', 'quick_reply', 'isQuickReply'),
    },
  }
}

async function dismissOverlay(page) {
  for (const label of ['知道了', '我知道了', '跳过', '关闭']) {
    const btn = page.getByRole('button', { name: label }).first()
    if (await btn.isVisible({ timeout: 300 }).catch(() => false)) {
      await btn.click().catch(() => {})
    }
  }
  // Hide floating PDD order-alert toast that can sit directly over the date-range picker
  await page
    .evaluate(() => {
      for (const sel of ['#umd_kits_home_entry', '[class*="MsgList_"]', '[class*="MsgItem_"]']) {
        for (const el of document.querySelectorAll(sel)) {
          el.style.pointerEvents = 'none'
          el.style.display = 'none'
        }
      }
    })
    .catch(() => {})
}

async function selectDateOnPage(page, businessDay) {
  await dismissOverlay(page)
  const rangeInput = page.locator('input[placeholder*="开始时间"], input[class*="RPR_input_"]').first()
  if (await rangeInput.isVisible({ timeout: 2000 }).catch(() => false)) {
    const current = await rangeInput.inputValue().catch(() => '')
    const expected = `${businessDay} ~ ${businessDay}`
    if (current.trim() === expected) return true

    const dayNum = String(Number(businessDay.slice(-2)))
    const cells = page.locator('td[class*="RPR_tdDay_"]:not([class*="RPR_disabled_"])').filter({
      hasText: new RegExp(`^\\s*${dayNum}\\s*$`),
    })
    if ((await cells.count()) === 0) {
      await rangeInput.click({ force: true })
      await sleepJitter(350, 550)
    }

    const cellCount = await cells.count()
    if (cellCount >= 1) {
      const target = cells.nth(cellCount - 1)
      await target.click()
      await sleepJitter(200, 350)
      await target.click()
      await sleepJitter(300, 500)
      const after = await rangeInput.inputValue().catch(() => '')
      if (after.trim() === expected || after.includes(businessDay)) return true
    }
    return false
  }

  const inputs = page.locator('input[placeholder*="开始日期"], input[placeholder*="日期"], .ant-picker-input input, .beast-datepicker-input')
  const count = await inputs.count()
  if (count >= 1) {
    for (const idx of [0, 1]) {
      if (idx >= count) break
      const input = inputs.nth(idx)
      if (!(await input.isVisible({ timeout: 1000 }).catch(() => false))) continue
      await input.click().catch(() => {})
      await input.fill(businessDay).catch(() => {})
      await input.press('Enter').catch(() => {})
      await sleepJitter(250, 450)
    }
  }
  const rangeText = await page.evaluate(() => {
    const vals = Array.from(document.querySelectorAll('input')).map((el) => el.value || '').filter(Boolean)
    return vals.join(' ')
  })
  return rangeText.includes(businessDay)
}

async function main() {
  const { businessDay, outputDir, shopConfig, batchSize } = readAdapterEnv()
  const manifest = loadManifest(outputDir, {
    shopKey: shopConfig.shop_key,
    platform: 'pdd',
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
    if (!context) throw Object.assign(new Error('未找到拼多多浏览器上下文'), { code: EXIT_MANUAL_LOGIN })

    let page = context.pages().find((p) => p.url().includes('mms.pinduoduo.com'))
    if (!page) {
      page = await context.newPage()
      await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    } else if (!page.url().includes('mms-chat/search')) {
      await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    }
    await sleepJitter(1200, 1800)

    if (looksLikeLogin(page.url()) && !page.url().includes('mms-chat')) {
      await attemptPlaywrightLogin(page, 'pdd', credentials, { targetUrl: HOME_URL })
    }
    if (looksLikeLogin(page.url()) && !page.url().includes('mms-chat')) {
      throw Object.assign(new Error('拼多多自动重登后仍停留在登录页，请人工处理'), { code: EXIT_MANUAL_VERIFY })
    }
    const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 1200) || '').catch(() => '')
    if (looksLikeCaptcha(bodyText)) {
      throw Object.assign(new Error('拼多多页面检测到安全验证/弹窗，请人工处理'), { code: EXIT_MANUAL_VERIFY })
    }

    await dismissOverlay(page)
    await page.getByRole('button', { name: '查询' }).waitFor({ timeout: 15000 })

    const dateOk = await selectDateOnPage(page, businessDay)
    if (!dateOk) {
      // Proceed only if the user already has the date selected or report clear reason
      throw new Error(`拼多多页面未能切换到日期 ${businessDay}，请确认该日期在平台保留期内`)
    }

    const [listRes] = await Promise.all([
      page.waitForResponse((res) => res.url().includes(CONVERSATION_PATH), { timeout: 30000 }),
      page.getByRole('button', { name: '查询' }).click(),
    ])
    const listPayload = await listRes.json().catch(() => ({}))
    const listResult = listPayload?.result || listPayload?.data || listPayload || {}
    const conversations = Array.isArray(listResult.convUsers) ? listResult.convUsers : []
    manifest.source_conversation_count = conversations.length

    if (conversations.length === 0) {
      manifest.status = 'empty_unverified'
      manifest.incomplete_reason = '拼多多查询返回零会话，建议人工核对日期与登录态'
      saveManifest(outputDir, manifest)
      writeSummary(outputDir, { status: manifest.status, message: manifest.incomplete_reason })
      process.exitCode = EXIT_OK
      return
    }

    const rows = page.locator('div.user-item')
    let processedInBatch = 0
    let addedMessages = 0
    let remaining = 0

    for (let i = 0; i < conversations.length; i += 1) {
      const conv = conversations[i]
      const convId = String(pick(conv, 'convId', 'conversationId', 'uid', 'id')).trim()
      if (!convId || completedSet.has(convId)) continue
      if (processedInBatch >= batchSize) {
        remaining += 1
        continue
      }

      if (i >= (await rows.count())) {
        throw new Error('拼多多页面会话列表行数与接口结果不一致，请刷新重试')
      }

      const [msgRes] = await Promise.all([
        page.waitForResponse((res) => res.url().includes(MESSAGE_PATH), { timeout: 30000 }),
        rows.nth(i).click(),
      ])
      const msgPayload = await msgRes.json().catch(() => ({}))
      const msgResult = msgPayload?.result || msgPayload?.data || msgPayload || {}
      const contentList = Array.isArray(msgResult.contentList) ? msgResult.contentList : []
      const userInfo = msgResult.userInfo && typeof msgResult.userInfo === 'object' ? msgResult.userInfo : {}

      const normalized = contentList
        .filter((m) => m && typeof m === 'object')
        .map((m) => normalizePddMessage(m, conv, userInfo, shopConfig.name))
        .filter((m) => m.conversation_id && m.msg_id && m.content)

      addedMessages += appendUniqueMessages(outputDir, normalized, seenKeys)
      completedSet.add(convId)
      processedInBatch += 1

      manifest.completed_cids = Array.from(completedSet)
      manifest.message_count = seenKeys.size
      saveManifest(outputDir, manifest)

      if (processedInBatch < batchSize && i < conversations.length - 1) {
        await sleepJitter(2000, 3500)
      }
    }

    manifest.status = remaining > 0 ? 'partial' : 'completed'
    manifest.incomplete_reason = remaining > 0 ? `分批采集中，剩余约 ${remaining} 通待下轮续采` : ''
    saveManifest(outputDir, manifest)
    writeSummary(outputDir, {
      status: manifest.status,
      source_conversation_count: conversations.length,
      completed_conversations: completedSet.size,
      remaining_conversations: remaining,
      message_count: seenKeys.size,
      added_messages: addedMessages,
      message: manifest.incomplete_reason || `拼多多采集完成：${completedSet.size} 通 / ${seenKeys.size} 条消息`,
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
