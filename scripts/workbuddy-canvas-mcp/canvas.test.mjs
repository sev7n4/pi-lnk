// scripts/workbuddy-canvas-mcp/canvas.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MODEL_FACING_MAX_BYTES,
  buildWithinBytes,
  listNodesPayload,
  getNodePayload,
  outlinePayload,
} from './canvas.mjs'

const node = (id, extra = {}) => ({
  id,
  type: 'image',
  position: { x: 1, y: 2 },
  data: { status: 'idle', title: `T-${id}`, ...extra },
})

test('listNodesPayload 只回摘要字段，不含原始 data', () => {
  const canvas = { nodes: [node('n1'), node('n2', { secret: 'do-not-leak' })], edges: [] }
  const p = listNodesPayload(canvas, {})
  assert.deepEqual(p.nodes.map((n) => n.id), ['n1', 'n2'])
  assert.equal(p.total, 2)
  assert.equal(p.truncated, false)
  assert.ok(!JSON.stringify(p).includes('do-not-leak'))
  assert.equal(p.nodes[0].edgeCount, 0)
})

test('listNodesPayload 统计边数', () => {
  const canvas = { nodes: [node('n1'), node('n2')], edges: [{ id: 'e1', source: 'n1', target: 'n2' }] }
  const p = listNodesPayload(canvas, {})
  assert.equal(p.nodes.find((n) => n.id === 'n1').edgeCount, 1)
  assert.equal(p.nodes.find((n) => n.id === 'n2').edgeCount, 1)
})

test('listNodesPayload 支持 type / status 过滤', () => {
  const canvas = {
    nodes: [node('n1'), { ...node('n2'), type: 'video', data: { status: 'generating' } }],
    edges: [],
  }
  assert.equal(listNodesPayload(canvas, { type: 'video' }).total, 1)
  assert.equal(listNodesPayload(canvas, { status: 'generating' }).total, 1)
})

test('listNodesPayload 遵守调用方 limit 上限', () => {
  const canvas = { nodes: Array.from({ length: 10 }, (_, i) => node(`n${i}`)), edges: [] }
  const p = listNodesPayload(canvas, { limit: 3 })
  assert.equal(p.nodes.length, 3)
  assert.equal(p.total, 10)
  assert.equal(p.truncated, true)
  assert.equal(p.limit, 3)
})

test('listNodesPayload 输出恒 < 20KB（上千节点自动收窄并标注 truncated）', () => {
  const canvas = { nodes: Array.from({ length: 5000 }, (_, i) => node(`n${i}`)), edges: [] }
  const p = listNodesPayload(canvas, {})
  assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= MODEL_FACING_MAX_BYTES)
  assert.equal(p.total, 5000)
  assert.equal(p.truncated, true)
  assert.ok(p.nodes.length < 5000)
})

test('getNodePayload 剥离内联大载荷为尺寸占位', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(100_000)
  const canvas = { nodes: [node('n1', { url: big })], edges: [] }
  const p = getNodePayload(canvas, 'n1')
  const s = JSON.stringify(p)
  assert.ok(Buffer.byteLength(s, 'utf8') < MODEL_FACING_MAX_BYTES)
  assert.ok(!s.includes('AAAAAAAAAA'))
  assert.equal(p.node.data.url.__omitted, 'inline-payload')
  assert.ok(p.node.data.url.bytes > 100_000)
})

test('getNodePayload 节点不存在抛 ToolError', () => {
  assert.throws(() => getNodePayload({ nodes: [], edges: [] }, 'nope'), /不存在/)
})

test('outlinePayload 不含节点 data，只回拓扑', () => {
  const canvas = {
    nodes: [node('n1', { secret: 'x' })],
    edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    groups: [{ id: 'g1', nodeIds: ['n1'] }],
  }
  const p = outlinePayload(canvas)
  assert.equal(p.nodeCount, 1)
  assert.deepEqual(p.nodes, [{ id: 'n1', type: 'image', status: 'idle' }])
  assert.deepEqual(p.edges, [{ id: 'e1', source: 'n1', target: 'n2' }])
  assert.deepEqual(p.groups, [{ id: 'g1', nodeIds: ['n1'] }])
  assert.ok(!JSON.stringify(p).includes('"x"'))
})

test('outlinePayload 超大画布降级为计数并标注 truncated', () => {
  const canvas = {
    nodes: Array.from({ length: 20000 }, (_, i) => node(`n${i}`)),
    edges: Array.from({ length: 20000 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` })),
  }
  const p = outlinePayload(canvas)
  assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= MODEL_FACING_MAX_BYTES)
  assert.equal(p.nodeCount, 20000)
  assert.equal(p.truncated, true)
})

test('buildWithinBytes 在 floor 之下回落到 limit=0', () => {
  const p = buildWithinBytes((limit) => ({ items: Array.from({ length: limit }, () => 'x'.repeat(5000)) }), {
    start: 64,
    floor: 1,
  })
  assert.ok(Buffer.byteLength(JSON.stringify(p, null, 2), 'utf8') <= MODEL_FACING_MAX_BYTES)
})

test('投影预算按 pretty 打印文本计算（模型可见文本恒 ≤20KB）', () => {
  const canvas = { nodes: Array.from({ length: 5000 }, (_, i) => node(`n${i}`)), edges: [] }
  for (const p of [listNodesPayload(canvas, {}), outlinePayload(canvas)]) {
    assert.ok(Buffer.byteLength(JSON.stringify(p, null, 2), 'utf8') <= MODEL_FACING_MAX_BYTES)
  }
})

test('outlinePayload 超大分组也受 20KB 预算约束', () => {
  const canvas = {
    nodes: Array.from({ length: 20000 }, (_, i) => node(`n${i}`)),
    edges: [],
    groups: Array.from({ length: 500 }, (_, i) => ({ id: `g${i}`, nodeIds: [`n${i}`] })),
  }
  const p = outlinePayload(canvas)
  assert.ok(Buffer.byteLength(JSON.stringify(p, null, 2), 'utf8') <= MODEL_FACING_MAX_BYTES)
  assert.equal(p.truncated, true)
})
