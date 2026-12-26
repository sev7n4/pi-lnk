// scripts/workbuddy-canvas-mcp/turn.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  requireThreadId,
  summarizeThreadState,
  summarizeTurnEvents,
  summarizeLiveness,
  summarizeReconcile,
} from './turn.mjs'

test('requireThreadId 拒绝缺失与空白（本地 fail-closed）', () => {
  for (const bad of [undefined, null, '', '   ']) {
    assert.throws(() => requireThreadId({ threadId: bad }, 'lnkpi_answer_pending'), /threadId/)
  }
  assert.equal(requireThreadId({ threadId: ' t1 ' }, 'x'), 't1')
})

test('threadState 摘要暴露 pendingInterruption 与 subagentTasks', () => {
  const s = summarizeThreadState({
    status: 'in_progress',
    lastGSeq: 42,
    pendingInterruption: { callId: 'c1' },
    subagentTasks: [{ id: 'a' }, { id: 'b' }],
    interruption: null,
  })
  assert.equal(s.status, 'in_progress')
  assert.equal(s.lastGSeq, 42)
  assert.equal(s.hasPendingInterruption, true)
  assert.equal(s.subagentTaskCount, 2)
})

test('threadState 缺字段时安全降级', () => {
  const s = summarizeThreadState({})
  assert.equal(s.hasPendingInterruption, false)
  assert.equal(s.subagentTaskCount, 0)
  assert.equal(s.lastGSeq, null)
})

test('events 正常推进：stalled 为 false', () => {
  const s = summarizeTurnEvents({ events: [{ gSeq: 5, type: 'text_delta' }], nextCursor: 5 }, 4)
  assert.equal(s.stalled, false)
  assert.equal(s.nextCursor, 5)
})

test('events 空且游标未推进 ⇒ stalled（服务端 catch(() => []) 会静默吞 DB 异常）', () => {
  const s = summarizeTurnEvents({ events: [], nextCursor: 7 }, 7)
  assert.equal(s.stalled, true)
  assert.equal(s.events.length, 0)
})

test('events 空但游标推进 ⇒ 非 stalled', () => {
  const s = summarizeTurnEvents({ events: [], nextCursor: 9 }, 7)
  assert.equal(s.stalled, false)
})

test('liveness true 报告为不确定（服务端 catch → return true）', () => {
  assert.deepEqual(summarizeLiveness(true), { hasLivePending: true, certainty: 'uncertain' })
  assert.deepEqual(summarizeLiveness(false), { hasLivePending: false, certainty: 'confirmed' })
})

test('reconcile 原样透出关键字段', () => {
  const s = summarizeReconcile({ outcome: 'active', lastSeq: 12 })
  assert.equal(s.outcome, 'active')
  assert.equal(s.lastSeq, 12)
})
