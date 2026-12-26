// scripts/workbuddy-canvas-mcp/tools.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { INSTRUCTIONS, TOOL_NAMES, createTools, validateToolArgs } from './tools.mjs'

const EXPECTED = [
  'lnkpi_list_sessions',
  'lnkpi_list_nodes',
  'lnkpi_get_node',
  'lnkpi_get_canvas_outline',
  'lnkpi_get_thread_state',
  'lnkpi_patch_canvas_ops',
  'lnkpi_submit_agent_message',
  'lnkpi_get_turn_events',
  'lnkpi_get_turn_reconcile',
  'lnkpi_get_pending_liveness',
  'lnkpi_answer_pending',
]

function deps(overrides = {}) {
  const calls = []
  const call = async (path, opts) => {
    calls.push({ path, opts })
    return overrides[path] ?? overrides['*'] ?? null
  }
  const assertOwnership = async (id) => {
    calls.push({ path: '__ownership__', id })
  }
  return { call, assertOwnership, calls, fetchImpl: overrides.fetchImpl, baseUrl: 'http://x', jwt: 'T' }
}

test('恰好 11 个工具且顺序固定', () => {
  assert.deepEqual(TOOL_NAMES, EXPECTED)
})

test('工具名合规（≤64 字符，仅 [A-Za-z0-9_-]）', () => {
  for (const n of TOOL_NAMES) {
    assert.ok(n.length <= 64)
    assert.match(n, /^[A-Za-z0-9_-]+$/)
  }
})

test('每个 inputSchema 是 object 且含 properties', () => {
  for (const t of createTools(deps())) {
    assert.equal(t.inputSchema.type, 'object', t.name)
    assert.equal(typeof t.inputSchema.properties, 'object', t.name)
  }
})

test('注解：读工具 readOnlyHint=true，写工具 false', () => {
  const byName = Object.fromEntries(createTools(deps()).map((t) => [t.name, t.annotations]))
  for (const n of ['lnkpi_list_sessions', 'lnkpi_list_nodes', 'lnkpi_get_node', 'lnkpi_get_canvas_outline', 'lnkpi_get_thread_state', 'lnkpi_get_turn_events', 'lnkpi_get_turn_reconcile', 'lnkpi_get_pending_liveness']) {
    assert.equal(byName[n].readOnlyHint, true, n)
  }
  assert.equal(byName.lnkpi_patch_canvas_ops.readOnlyHint, false)
  assert.equal(byName.lnkpi_patch_canvas_ops.destructiveHint, true)
  assert.equal(byName.lnkpi_submit_agent_message.openWorldHint, true)
  assert.equal(byName.lnkpi_answer_pending.destructiveHint, true)
})

test('instructions 前 512 字符独立成立（覆盖选中指代 / 异步轮询 / 确认门 / 写后校验 / 禁全量）', () => {
  const head = INSTRUCTIONS.slice(0, 512)
  assert.match(head, /selectedNodeIds/)
  assert.match(head, /submit_agent_message/)
  assert.match(head, /轮询|get_thread_state/)
  assert.match(head, /不得自行调用|人工/)
  assert.match(head, /verified/)
  assert.match(head, /list_nodes/)
})

test('validateToolArgs：answer_pending 缺 threadId 直接失败', () => {
  assert.throws(() => validateToolArgs('lnkpi_answer_pending', { sessionId: 's', callId: 'c', answers: {} }), /threadId/)
})

test('validateToolArgs：pending_liveness 缺 threadId 直接失败', () => {
  assert.throws(() => validateToolArgs('lnkpi_get_pending_liveness', { sessionId: 's' }), /threadId/)
})

test('validateToolArgs：未知工具抛 ToolError', () => {
  assert.throws(() => validateToolArgs('lnkpi_nope', {}), /未知工具/)
})

test('validateToolArgs：ops 超 200 拒绝', () => {
  const ops = Array.from({ length: 201 }, (_, i) => ({ type: 'remove_node', payload: { id: `n${i}` } }))
  assert.throws(() => validateToolArgs('lnkpi_patch_canvas_ops', { sessionId: 's', ops }), /200/)
})

test('list_nodes 的 limit 入参传入投影函数', async () => {
  const d = deps({ '/api/sessions/s1': { nodes: [], edges: [] } })
  const t = createTools(d).find((x) => x.name === 'lnkpi_list_nodes')
  const out = await t.handler({ sessionId: 's1', limit: 5 })
  assert.equal(out.limit, 5)
})

test('读画布工具必经归属前置校验，且顺序在读详情之前', async () => {
  const d = deps({ '/api/sessions/s1': { nodes: [{ id: 'n1', type: 'image', data: {} }], edges: [] } })
  const tools = createTools(d)
  const t = tools.find((x) => x.name === 'lnkpi_list_nodes')
  await t.handler({ sessionId: 's1' })
  assert.equal(d.calls[0].path, '__ownership__')
  assert.equal(d.calls[1].path, '/api/sessions/s1')
})

test('patch_canvas_ops 写后回读：verified < submitted ⇒ ToolError', async () => {
  let n = 0
  const call = async (path) => {
    if (path === '/api/sessions') return [{ id: 's1' }]
    if (path === '/api/sessions/s1' && n++ === 0) return { nodes: [], edges: [] } // before
    if (path === '/api/sessions/s1') return { nodes: [], edges: [] } // after：啥也没落地
    if (path === '/api/sessions/s1/canvas') return { applied: 1 }
    return null
  }
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_patch_canvas_ops')
  await assert.rejects(
    () => t.handler({ sessionId: 's1', ops: [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image' } }] }),
    /未全部生效|verified/,
  )
})

test('patch_canvas_ops 全部落地 ⇒ 返回 verified 摘要', async () => {
  let n = 0
  const call = async (path) => {
    if (path === '/api/sessions') return [{ id: 's1' }]
    if (path === '/api/sessions/s1' && n++ === 0) return { nodes: [], edges: [] }
    if (path === '/api/sessions/s1') return { nodes: [{ id: 'n1', type: 'image', data: {} }], edges: [] }
    if (path === '/api/sessions/s1/canvas') return { applied: 1 }
    return null
  }
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_patch_canvas_ops')
  const out = await t.handler({ sessionId: 's1', ops: [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image' } }] })
  assert.equal(out.verified, 1)
  assert.equal(out.submitted, 1)
})

test('get_turn_events 报 stalled', async () => {
  const call = async () => ({ events: [], nextCursor: 7 })
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_get_turn_events')
  const out = await t.handler({ threadId: 't1', since: 7 })
  assert.equal(out.stalled, true)
})

test('get_pending_liveness 把 true 报为 uncertain', async () => {
  const call = async () => ({ hasLivePending: true })
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_get_pending_liveness')
  const out = await t.handler({ sessionId: 's1', threadId: 't1' })
  assert.equal(out.certainty, 'uncertain')
})
