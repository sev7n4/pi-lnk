// scripts/workbuddy-canvas-mcp/turn.submit.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSubmitResponse, SUBMIT_LOCAL_TIMEOUT_MS } from './turn.mjs'

function res(contentType, body) {
  return { headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) }, ...body }
}

test('默认超时低于宿主 60s', () => {
  assert.ok(SUBMIT_LOCAL_TIMEOUT_MS < 60_000)
})

test('flag-on：application/json ⇒ ack 立即返回，不读流', async () => {
  let readCalled = false
  const r = res('application/json; charset=utf-8', {
    json: async () => ({ code: 0, message: 'ok', data: { threadId: 't9', runId: 'r1' } }),
    body: { getReader: () => { readCalled = true; throw new Error('must not read') } },
  })
  const out = await parseSubmitResponse(r, { threadId: 't-old' })
  assert.equal(out.mode, 'ack')
  assert.equal(out.threadId, 't9')
  assert.equal(readCalled, false)
})

test('flag-on：ack 无 threadId 时回落到入参', async () => {
  const r = res('application/json', { json: async () => ({ code: 0, message: 'ok', data: {} }) })
  const out = await parseSubmitResponse(r, { threadId: 't-old' })
  assert.equal(out.threadId, 't-old')
})

test('flag-off：SSE 到 done 帧 ⇒ terminal', async () => {
  const frames = [
    'data: {"type":"text_delta","data":{"text":"hi"}}\n\n',
    ': heartbeat\n\n',
    'data: {"type":"done","data":{}}\n\n',
  ]
  const r = res('text/event-stream', { body: readerOf(frames) })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.mode, 'sse')
  assert.equal(out.terminal, true)
  assert.equal(out.timedOut, false)
  assert.equal(out.frameCounts.text_delta, 1)
  assert.equal(out.frameCounts.done, 1)
  // 心跳是注释帧，不进 data 通道、不计入业务帧
  assert.equal(out.frameCounts.heartbeat, undefined)
})

test('flag-off：error 帧 ⇒ terminal 且带 error', async () => {
  const r = res('text/event-stream', {
    body: readerOf(['data: {"type":"error","data":{"message":"boom"}}\n\n']),
  })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.terminal, true)
  assert.equal(out.error, 'boom')
})

test('flag-off：超时 ⇒ timedOut 且不 terminal', async () => {
  const r = res('text/event-stream', { body: readerOf(['data: {"type":"text_delta","data":{}}\n\n'], true) })
  const out = await parseSubmitResponse(r, { threadId: 't1', timeoutMs: 20 })
  assert.equal(out.terminal, false)
  assert.equal(out.timedOut, true)
})

test('未知 content-type ⇒ ToolError', async () => {
  const r = res('text/html', { text: async () => '<html>' })
  await assert.rejects(() => parseSubmitResponse(r, { threadId: 't1' }), /content-type/)
})

test('幂等命中文本帧进入 notices，不谎报已新开回合', async () => {
  const r = res('text/event-stream', {
    body: readerOf([
      'data: {"type":"text_delta","data":{"text":"上一轮仍在处理中，请稍候…"}}\n\n',
      'data: [DONE]\n\n',
    ]),
  })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.notices.some((n) => n.type === 'text' && /上一轮仍在处理中/.test(n.text)), true)
})

test('turn_not_submitted 帧进入 notices 并标 submitted=false', async () => {
  const r = res('text/event-stream', {
    body: readerOf([
      'data: {"type":"turn_not_submitted","data":{"reason":"duplicate_intent","detail":{"status":"completed"}}}\n\n',
      'data: [DONE]\n\n',
    ]),
  })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.submitted, false)
  assert.equal(out.notices[0].type, 'turn_not_submitted')
  assert.equal(out.notices[0].reason, 'duplicate_intent')
})

function readerOf(frames, hang = false) {
  let i = 0
  return {
    getReader: () => ({
      read: async () => {
        if (i < frames.length) return { done: false, value: new TextEncoder().encode(frames[i++]) }
        if (hang) return new Promise(() => {})
        return { done: true, value: undefined }
      },
    }),
  }
}
