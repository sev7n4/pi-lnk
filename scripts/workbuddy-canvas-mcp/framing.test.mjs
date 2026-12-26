// scripts/workbuddy-canvas-mcp/framing.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_MESSAGE_BYTES, encodeMessage, createLineDecoder } from './framing.mjs'

function collect() {
  const messages = []
  const errors = []
  const push = createLineDecoder({ onMessage: (m) => messages.push(m), onError: (e) => errors.push(e) })
  return { messages, errors, push }
}

test('单行 JSON 解析为消息', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
  assert.deepEqual(messages, [{ jsonrpc: '2.0', id: 1, method: 'ping' }])
})

test('容忍 CRLF 行尾', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n')
  assert.equal(messages.length, 1)
})

test('跳过空行', () => {
  const { messages, push } = collect()
  push('\n\n   \n{"jsonrpc":"2.0","id":2,"method":"ping"}\n')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, 2)
})

test('跨 chunk 半行拼接', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":3,')
  push('"method":"ping"}\n')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, 3)
})

test('非法 JSON 报错且不影响后续行', () => {
  const { messages, errors, push } = collect()
  push('not-json\n{"jsonrpc":"2.0","id":4,"method":"ping"}\n')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, -32700)
  assert.equal(messages.length, 1)
})

test('超 16MB 单行报错而非静默截断', () => {
  const { messages, errors, push } = collect()
  push('x'.repeat(MAX_MESSAGE_BYTES + 10) + '\n')
  assert.equal(messages.length, 0)
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /exceeds/)
})

test('未闭合缓冲超限也报错并清空', () => {
  const { errors, push } = collect()
  push('y'.repeat(MAX_MESSAGE_BYTES + 10))
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /exceeds/)
})

test('encodeMessage 以单个换行结尾', () => {
  assert.equal(encodeMessage({ a: 1 }), '{"a":1}\n')
})
