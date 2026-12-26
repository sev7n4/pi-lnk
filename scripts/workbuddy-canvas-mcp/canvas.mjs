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

// ── 写侧（规格 §5.5 四条硬护栏）────────────────────────────────────────

/** 客户端可提交的 op 类型（收窄自 CanvasActionTypeSchema 的 8 类）。 */
export const ALLOWED_OP_TYPES = new Set(['add_node', 'update_node', 'remove_node', 'add_edge', 'remove_edge'])

/** NODE_TYPES 全集；prompt/group/shot/sceneComposer 已下线，另三类有意不支持（提交会被静默丢弃）。 */
export const ALLOWED_NODE_TYPES = new Set(['image', 'video', 'audio', 'text'])

export const MAX_OPS = 200

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

export function validateOps(ops) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new ToolError('ops 必须是非空数组', { tool: 'lnkpi_patch_canvas_ops' })
  }
  if (ops.length > MAX_OPS) {
    throw new ToolError(`ops 数量 ${ops.length} 超过上限 ${MAX_OPS}`, { submitted: ops.length, max: MAX_OPS })
  }
  for (const op of ops) {
    if (!isPlainObject(op) || typeof op.type !== 'string') {
      throw new ToolError('每个 op 必须是 { type, payload } 对象')
    }
    if (!ALLOWED_OP_TYPES.has(op.type)) {
      throw new ToolError(
        `op 类型 ${op.type} 不被允许；仅接受 ${[...ALLOWED_OP_TYPES].join(', ')}` +
          '（set_groups / set_composition_run_group 为全量替换侧车 op，set_viewport 无创作语义，均已本地禁用）',
        { type: op.type },
      )
    }
    if (!isPlainObject(op.payload)) {
      throw new ToolError(`op ${op.type} 的 payload 必须是对象`, { type: op.type })
    }
    if (op.type === 'add_node') {
      if (typeof op.payload.id !== 'string' || op.payload.id.trim() === '') {
        throw new ToolError('add_node 必须携带客户端生成的非空 payload.id（写后回读校验需要稳定标识）', {
          type: op.type,
        })
      }
      if (!ALLOWED_NODE_TYPES.has(op.payload.nodeType)) {
        throw new ToolError(
          `nodeType ${String(op.payload.nodeType)} 不被允许；仅接受 ${[...ALLOWED_NODE_TYPES].join(', ')}`,
          { nodeType: op.payload.nodeType },
        )
      }
    }
  }
  return ops
}

const indexById = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [x?.id, x]))
const edgeKey = (e) => `${e?.source}->${e?.target}`

/**
 * 写后回读校验（规格 §5.5 护栏 4）。
 * PATCH 响应 { applied: N } 的 N = sanitizeClientOps 之后的数量，**不等于实际生效数**；
 * droppedOps / strippedKeys / onSkipped 全只进 console.warn 与内存 metrics，不进响应。
 * 因此必须回读画布逐条核对。
 */
export function verifyOpsApplied(before, after, ops) {
  const afterNodes = indexById(after?.nodes)
  const afterEdges = Array.isArray(after?.edges) ? after.edges : []
  const mismatches = []
  let expected = 0

  for (const op of ops) {
    const p = op.payload ?? {}
    expected += 1
    if (op.type === 'add_node') {
      if (!afterNodes.has(p.id)) mismatches.push({ type: op.type, id: p.id, reason: 'node_not_found' })
    } else if (op.type === 'update_node') {
      const node = afterNodes.get(p.id)
      if (!node) {
        mismatches.push({ type: op.type, id: p.id ?? null, reason: 'node_not_found' })
        continue
      }
      if (isPlainObject(p.data)) {
        const missing = Object.keys(p.data).filter(
          (k) => JSON.stringify(node?.data?.[k]) !== JSON.stringify(p.data[k]),
        )
        if (missing.length) mismatches.push({ type: op.type, id: p.id, reason: 'data_not_applied', keys: missing })
      }
    } else if (op.type === 'remove_node') {
      if (afterNodes.has(p.id)) mismatches.push({ type: op.type, id: p.id, reason: 'node_still_present' })
    } else if (op.type === 'add_edge') {
      if (!afterEdges.some((e) => edgeKey(e) === edgeKey(p))) {
        mismatches.push({ type: op.type, id: p.id ?? edgeKey(p), reason: 'edge_not_found' })
      }
    } else if (op.type === 'remove_edge') {
      if (afterEdges.some((e) => edgeKey(e) === edgeKey(p))) {
        mismatches.push({ type: op.type, id: p.id ?? edgeKey(p), reason: 'edge_still_present' })
      }
    }
  }

  return { submitted: ops.length, expected, verified: expected - mismatches.length, mismatches }
}
