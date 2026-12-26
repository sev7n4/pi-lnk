// scripts/workbuddy-canvas-mcp/canvas.mjs
import { ToolError } from './errors.mjs'

/** 上游 coding-agent 的 MCP_OUTPUT_MAX_BYTES：宿主按此阈值中间截断模型可见文本。 */
export const MODEL_FACING_MAX_BYTES = 20 * 1024

/** 内联载荷超过该字节数即视为「不该灌给模型」，替换为尺寸占位。 */
const INLINE_PAYLOAD_MIN_BYTES = 4096

const byteLength = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8')

export function buildWithinBytes(make, { maxBytes = MODEL_FACING_MAX_BYTES, start = 200, floor = 1 } = {}) {
  for (let limit = start; limit >= floor; limit = Math.floor(limit / 2)) {
    const payload = make(limit)
    if (byteLength(payload) <= maxBytes) return payload
  }
  return make(0)
}

const nodesOf = (canvas) => (Array.isArray(canvas?.nodes) ? canvas.nodes : [])
const edgesOf = (canvas) => (Array.isArray(canvas?.edges) ? canvas.edges : [])

function edgeCountMap(canvas) {
  const m = new Map()
  for (const e of edgesOf(canvas)) {
    for (const id of [e?.source, e?.target]) {
      if (typeof id === 'string') m.set(id, (m.get(id) ?? 0) + 1)
    }
  }
  return m
}

function shortTitle(data) {
  const raw = typeof data?.title === 'string' ? data.title : typeof data?.text === 'string' ? data.text : null
  return raw === null ? null : raw.slice(0, 120)
}

export function listNodesPayload(canvas, { type, status, limit } = {}) {
  const counts = edgeCountMap(canvas)
  const all = nodesOf(canvas)
    .map((n) => ({
      id: n?.id ?? null,
      type: n?.type ?? null,
      status: n?.data?.status ?? null,
      title: shortTitle(n?.data),
      position: n?.position ?? null,
      edgeCount: counts.get(n?.id) ?? 0,
    }))
    .filter((n) => (type === undefined || n.type === type) && (status === undefined || n.status === status))
  const requested = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 200
  return buildWithinBytes(
    (cap) => ({
      nodes: all.slice(0, cap),
      total: all.length,
      truncated: all.length > cap,
      limit: cap,
    }),
    { start: requested },
  )
}

function stripInlinePayloads(value) {
  if (typeof value === 'string') {
    if (value.length >= INLINE_PAYLOAD_MIN_BYTES) {
      return { __omitted: 'inline-payload', bytes: Buffer.byteLength(value, 'utf8') }
    }
    return value
  }
  if (Array.isArray(value)) return value.map(stripInlinePayloads)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripInlinePayloads(v)]))
  }
  return value
}

export function getNodePayload(canvas, nodeId) {
  const found = nodesOf(canvas).find((n) => n?.id === nodeId)
  if (!found) throw new ToolError(`节点 ${nodeId} 不存在于该画布`, { nodeId })
  const node = {
    id: found.id,
    type: found.type ?? null,
    position: found.position ?? null,
    data: stripInlinePayloads(found.data ?? {}),
  }
  return buildWithinBytes((limit) => {
    if (limit === 0) {
      return { node: { id: node.id, type: node.type, status: node.data?.status ?? null }, truncated: true }
    }
    return { node, truncated: false }
  })
}

export function outlinePayload(canvas) {
  const nodes = nodesOf(canvas)
  const edges = edgesOf(canvas)
  const full = () => ({
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes: nodes.map((n) => ({ id: n?.id ?? null, type: n?.type ?? null, status: n?.data?.status ?? null })),
    edges: edges.map((e) => ({ id: e?.id ?? null, source: e?.source ?? null, target: e?.target ?? null })),
    groups: Array.isArray(canvas?.groups)
      ? canvas.groups.map((g) => ({ id: g?.id ?? null, nodeIds: g?.nodeIds ?? [] }))
      : [],
  })
  const payload = full()
  if (byteLength(payload) <= MODEL_FACING_MAX_BYTES) return payload
  // 超大画布：只回计数 + 分组概览，提示改用 list_nodes 分页。
  return {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes: [],
    edges: [],
    groups: Array.isArray(canvas?.groups)
      ? canvas.groups.map((g) => ({ id: g?.id ?? null, nodeIds: g?.nodeIds ?? [] }))
      : [],
    truncated: true,
    hint: '画布过大，拓扑已省略；用 lnkpi_list_nodes 分页读取节点摘要',
  }
}
