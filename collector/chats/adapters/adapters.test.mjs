import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  appendUniqueMessages,
  buildMtopSign,
  chinaDayBoundsMs,
  parseJsonp,
  readExistingMessageKeys,
} from './common.mjs'
import { buildFeigeRequestBody, normalizeFeigeConversation } from './douyin/collect.mjs'
import { normalizePddMessage } from './pdd/collect.mjs'
import { extractQianniuAuth, parseQianniuConversations } from './qianniu/collect.mjs'

test('chinaDayBoundsMs covers exact +08:00 day', () => {
  const { start, end } = chinaDayBoundsMs('2026-12-20')
  assert.equal(end - start, 86400 * 1000 - 1)
})

test('buildMtopSign and parseJsonp match Qianniu v2 protocol', () => {
  const sign = buildMtopSign('tok123', '1700000000000', '12574478', '{"a":1}')
  assert.equal(sign.length, 32)
  const parsed = parseJsonp('mtopjsonp3({"ret":["SUCCESS::调用成功"],"data":{"result":[]}})')
  assert.deepEqual(parsed.data.result, [])
})

test('extractQianniuAuth decodes sn and extracts _m_h5_tk prefix', () => {
  const auth = extractQianniuAuth([
    { name: '_m_h5_tk', value: 'abc123_1700000' },
    { name: 'sn', value: encodeURIComponent('测试旗舰店:客服A') },
  ])
  assert.equal(auth.token, 'abc123')
  assert.equal(auth.sellerNick, 'cntaobao测试旗舰店:客服A')
})

test('parseQianniuConversations handles nested cid/userID', () => {
  const refs = parseQianniuConversations({
    data: {
      result: [
        { cid: { appCid: 'c1' }, userID: { appUid: 'u1' }, displayName: '买家甲' },
        { cid: 'c2', userID: 'u2', displayName: '买家乙' },
      ],
    },
  })
  assert.equal(refs.length, 2)
  assert.deepEqual(refs[0], { cid: 'c1', userId: 'u1', buyerNick: '买家甲' })
})

test('normalizeFeigeConversation maps roles and builds request body', () => {
  const body = buildFeigeRequestBody('2026-12-20', 2)
  assert.equal(body.page, 2)
  assert.equal(body.size, 25)
  const { convId, messages } = normalizeFeigeConversation(
    {
      conversationId: 'fg-1',
      userId: 'u-9',
      userName: '抖店买家',
      staffName: '小李',
      chats: [
        { ServerMessageId: 'm1', create_time: 1797732000, content: '什么时候发货', ext: { sender_role: '1' } },
        { ServerMessageId: 'm2', create_time: 1797732060, content: '今天发出', ext: { sender_role: '2' } },
      ],
    },
    '七澜家居'
  )
  assert.equal(convId, 'fg-1')
  assert.equal(messages[0].raw_role, 'buyer')
  assert.equal(messages[1].raw_role, 'agent')
  assert.equal(messages[1].agent_nick, '小李')
})

test('normalizePddMessage maps direction and system type 41', () => {
  const m1 = normalizePddMessage(
    { msgId: 'p1', direction: false, content: '在吗', ts: 1797732000000 },
    { convId: 'pc1', uid: 'pu1', nickname: '拼买家' },
    {},
    '澄川家居店'
  )
  assert.equal(m1.raw_role, 'buyer')
  const m2 = normalizePddMessage(
    { msgId: 'p2', type: 41, content: '系统提示', ts: 1797732001000 },
    { convId: 'pc1' },
    {},
    '澄川家居店'
  )
  assert.equal(m2.raw_role, 'system')
  assert.ok(m2.content.startsWith('[系统]'))
})

test('appendUniqueMessages deduplicates across repeated calls', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-adapter-'))
  try {
    const seen = readExistingMessageKeys(dir)
    const msg = { conversation_id: 'c1', msg_id: 'm1', content: 'hi' }
    assert.equal(appendUniqueMessages(dir, [msg, msg], seen), 1)
    assert.equal(appendUniqueMessages(dir, [msg], readExistingMessageKeys(dir)), 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
