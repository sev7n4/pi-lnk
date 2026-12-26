// scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED_OP_TYPES, ALLOWED_NODE_TYPES, MAX_OPS, validateOps, verifyOpsApplied } from './canvas.mjs'

const canvas = (nodes = [], edges = []) => ({ nodes, edges })
const n = (id, data = {}) => ({ id, type: 'image', position: { x: 0, y: 0 }, data })

test('op 类型白名单：侧车与视口 op 被拒', () => {
  assert.ok(!ALLOWED_OP_TYPES.has('set_groups'))
  assert.ok(!ALLOWED_OP_TYPES.has('set_composition_run_group'))
  assert.ok(!ALLOWED_OP_TYPES.has('set_viewport'))
  assert.throws(() => validateOps([{ type: 'set_groups', payload: { groups: [] } }]), /set_groups/)
})

test('nodeType 白名单：已下线 / 有意不支持的类型被拒', () => {
  assert.deepEqual([...ALLOWED_NODE_TYPES].sort(), ['audio', 'image', 'text', 'video'])
  for (const bad of ['shot', 'prompt', 'group', 'sceneComposer', 'mediaInput', 'videoComposition', 'worldModel']) {
    assert.throws(() => validateOps([{ type: 'add_node', payload: { id: 'x', nodeType: bad } }]), /nodeType/)
  }
})

test('ops 数量上限 200', () => {
  const ops = Array.from({ length: MAX_OPS + 1 }, (_, i) => ({ type: 'remove_node', payload: { id: `n${i}` } }))
  assert.throws(() => validateOps(ops), /200/)
})

test('add_node 必须带 id', () => {
  assert.throws(() => validateOps([{ type: 'add_node', payload: { nodeType: 'image' } }]), /id/)
})

test('合法 ops 原样返回', () => {
  const ops = [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 't' } } }]
  assert.deepEqual(validateOps(ops), ops)
})

test('全部落地：verified === submitted', () => {
  const before = canvas([], [])
  const after = canvas([n('n1', { title: 't' })], [])
  const ops = [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 't' } } }]
  const r = verifyOpsApplied(before, after, ops)
  assert.deepEqual(r, { submitted: 1, expected: 1, verified: 1, mismatches: [] })
})

test('update_node 目标不存在 → node_not_found（服务端 onSkipped 不进响应）', () => {
  const r = verifyOpsApplied(canvas([], []), canvas([], []), [
    { type: 'update_node', payload: { id: 'ghost', data: { title: 'x' } } },
  ])
  assert.equal(r.verified, 0)
  assert.deepEqual(r.mismatches, [{ type: 'update_node', id: 'ghost', reason: 'node_not_found' }])
})

test('服务端剥掉的服务端专属字段 → data_not_applied', () => {
  const before = canvas([n('n1', { status: 'idle' })], [])
  const after = canvas([n('n1', { status: 'idle', title: 'new' })], [])
  const r = verifyOpsApplied(before, after, [
    { type: 'update_node', payload: { id: 'n1', data: { title: 'new', status: 'generating' } } },
  ])
  assert.equal(r.verified, 0)
  assert.equal(r.mismatches[0].reason, 'data_not_applied')
  assert.deepEqual(r.mismatches[0].keys, ['status'])
})

test('add_edge 未落地 → edge_not_found', () => {
  const r = verifyOpsApplied(canvas([n('a'), n('b')], []), canvas([n('a'), n('b')], []), [
    { type: 'add_edge', payload: { id: 'e1', source: 'a', target: 'b' } },
  ])
  assert.equal(r.mismatches[0].reason, 'edge_not_found')
})

test('remove_node 仍存在 → node_still_present', () => {
  const r = verifyOpsApplied(canvas([n('n1')], []), canvas([n('n1')], []), [
    { type: 'remove_node', payload: { id: 'n1' } },
  ])
  assert.equal(r.mismatches[0].reason, 'node_still_present')
})

test('remove_edge 仍存在 → edge_still_present', () => {
  const e = { id: 'e1', source: 'a', target: 'b' }
  const r = verifyOpsApplied(canvas([], [e]), canvas([], [e]), [
    { type: 'remove_edge', payload: { id: 'e1', source: 'a', target: 'b' } },
  ])
  assert.equal(r.mismatches[0].reason, 'edge_still_present')
})

test('混合批次：verified < submitted 且逐条给明细', () => {
  const after = canvas([n('n1', { title: 'ok' })], [])
  const r = verifyOpsApplied(canvas([], []), after, [
    { type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 'ok' } } },
    { type: 'update_node', payload: { id: 'ghost', data: {} } },
  ])
  assert.equal(r.submitted, 2)
  assert.equal(r.expected, 2)
  assert.equal(r.verified, 1)
  assert.equal(r.mismatches.length, 1)
})

test('remove_edge 按 payload.id 核对（服务端 applier 以 id 删边，source->target 匹配会谎报成功）', () => {
  const e = { id: 'e1', source: 'a', target: 'b' }
  const r = verifyOpsApplied(canvas([], [e]), canvas([], [e]), [
    { type: 'remove_edge', payload: { id: 'e1' } },
  ])
  assert.equal(r.verified, 0)
  assert.equal(r.mismatches[0].reason, 'edge_still_present')
})

test('remove_edge 缺 id 被拒绝（服务端静默 no-op）', () => {
  assert.throws(() => validateOps([{ type: 'remove_edge', payload: { source: 'a', target: 'b' } }]), /id/)
})

test('add_node 的 data 字段也参与回读核对（服务端对 add_node 同样剥离 server-owned keys）', () => {
  const r = verifyOpsApplied(canvas([], []), canvas([n('n1', { title: 'ok' })], []), [
    { type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 'ok', status: 'generating' } } },
  ])
  assert.equal(r.verified, 0)
  assert.equal(r.mismatches[0].reason, 'data_not_applied')
  assert.deepEqual(r.mismatches[0].keys, ['status'])
})
