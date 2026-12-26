// scripts/workbuddy-canvas-mcp/errors.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  JSON_RPC_ERROR_CODES,
  ProtocolError,
  ToolError,
  classifyError,
  toToolResult,
  toErrorResult,
} from './errors.mjs'

test('入参/业务类错误走 isError result，不降级为协议错误', () => {
  const c = classifyError(new ToolError('ops 超限', { submitted: 201 }))
  assert.equal(c.kind, 'tool')
  assert.equal(c.message, 'ops 超限')
  assert.deepEqual(c.details, { submitted: 201 })
})

test('形状类错误走协议错误并保留 code', () => {
  const c = classifyError(new ProtocolError(JSON_RPC_ERROR_CODES.invalidParams, 'name required'))
  assert.equal(c.kind, 'protocol')
  assert.equal(c.code, -32602)
})

test('未知异常一律 -32603 且不泄露内部细节', () => {
  const c = classifyError(new Error('connect ECONNREFUSED 10.0.0.1 token=abc'))
  assert.equal(c.kind, 'protocol')
  assert.equal(c.code, JSON_RPC_ERROR_CODES.internalError)
  assert.equal(c.message, 'internal error')
  assert.ok(!c.message.includes('abc'))
})

test('成功结果同时给文本与 structuredContent', () => {
  const r = toToolResult({ applied: 2 })
  assert.equal(r.content[0].type, 'text')
  assert.equal(r.content[0].text, JSON.stringify({ applied: 2 }, null, 2))
  assert.deepEqual(r.structuredContent, { applied: 2 })
  assert.equal(r.isError, undefined)
})

test('错误结果 isError 为 true 且文本可读', () => {
  const r = toErrorResult('threadId 必填', { tool: 'lnkpi_answer_pending' })
  assert.equal(r.isError, true)
  assert.equal(r.content[0].text, 'threadId 必填')
  assert.deepEqual(r.structuredContent, { error: 'threadId 必填', tool: 'lnkpi_answer_pending' })
})

test('成功结果超过 20KB pretty 预算时给出可行动 isError，而非让宿主中间截断', () => {
  const r = toToolResult({ items: Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, title: 'x'.repeat(200) })) })
  assert.equal(r.isError, true)
  assert.match(r.content[0].text, /20KB/)
  assert.equal(r.structuredContent.__budgetExceeded, true)
})
