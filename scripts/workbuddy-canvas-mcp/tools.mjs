// scripts/workbuddy-canvas-mcp/tools.mjs
import { ToolError } from './errors.mjs'
import { createClient } from './api.mjs'
import { buildWithinBytes, listNodesPayload, getNodePayload, outlinePayload, validateOps, verifyOpsApplied } from './canvas.mjs'
import {
  requireThreadId,
  summarizeThreadState,
  summarizeTurnEvents,
  summarizeLiveness,
  summarizeReconcile,
  parseSubmitResponse,
} from './turn.mjs'

export const INSTRUCTIONS = [
  '本服务器操作 pi-lnk 画布会话。画布「选中 = agent 的默认指代」：说「这个/这几个」时，必须把节点 id 放进 submit_agent_message 的 selectedNodeIds，否则画布 agent 收不到指代。',
  '创作回合是分钟级的：submit_agent_message 提交后立即返回，必须轮询 get_thread_state 与 get_turn_events 观察，禁止假设提交即完成；宿主工具超时仅 30–60s。',
  '确认卡只能由人批准：模型不得自行调用 answer_pending。',
  '写画布只走 patch_canvas_ops；返回的 verified < submitted 表示有 op 被服务端丢弃，必须读 mismatches 修正后重试，不要谎报成功。',
  '不要请求整份画布 JSON：用 list_nodes / get_node / get_canvas_outline。',
  '每次 submit_agent_message 都是一次真实 LLM 回合并消耗积分：不要重试、不要并发刷。',
].join('\n')

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const S = { type: 'string' }
const obj = (properties, required = []) => ({ type: 'object', properties, required })

export const TOOL_NAMES = [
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

function requireString(args, key, tool) {
  const v = args?.[key]
  if (typeof v !== 'string' || v.trim() === '') {
    throw new ToolError(`${tool} 的 ${key} 必须是非空字符串`, { tool, field: key })
  }
  return v.trim()
}

function optionalNumber(args, key, { min, max, fallback }) {
  const v = args?.[key]
  if (v === undefined || v === null) return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ToolError(`${key} 必须是 ${min}–${max} 的数字`, { field: key })
  }
  return Math.floor(n)
}

const SCHEMAS = {
  lnkpi_list_sessions: obj({}),
  lnkpi_list_nodes: obj({ sessionId: S, type: S, status: S, limit: { type: 'number' } }, ['sessionId']),
  lnkpi_get_node: obj({ sessionId: S, nodeId: S }, ['sessionId', 'nodeId']),
  lnkpi_get_canvas_outline: obj({ sessionId: S }, ['sessionId']),
  lnkpi_get_thread_state: obj({ threadId: S }, ['threadId']),
  lnkpi_patch_canvas_ops: obj(
    { sessionId: S, ops: { type: 'array', items: { type: 'object' } } },
    ['sessionId', 'ops'],
  ),
  lnkpi_submit_agent_message: obj(
    {
      sessionId: S,
      message: S,
      threadId: S,
      selectedNodeIds: { type: 'array', items: S },
      skillId: S,
      skillIds: { type: 'array', items: S },
      model: S,
      force: { type: 'boolean' },
      idempotencyKey: S,
    },
    ['sessionId', 'message'],
  ),
  lnkpi_get_turn_events: obj({ threadId: S, since: { type: 'number' }, limit: { type: 'number' } }, ['threadId']),
  lnkpi_get_turn_reconcile: obj({ threadId: S, sinceSeq: { type: 'number' } }, ['threadId']),
  lnkpi_get_pending_liveness: obj({ sessionId: S, threadId: S }, ['sessionId', 'threadId']),
  lnkpi_answer_pending: obj(
    {
      sessionId: S,
      threadId: S,
      callId: S,
      answers: { type: 'object' },
      decision: { type: 'string', enum: ['answer', 'decline'] },
      note: S,
    },
    ['sessionId', 'threadId', 'callId', 'answers'],
  ),
}

const DESCRIPTIONS = {
  lnkpi_list_sessions: '列出当前账号的画布会话（卡片字段，不含 canvasData）。',
  lnkpi_list_nodes: '按投影列出节点摘要（id/type/status/title/position/边数），输出恒 < 20KB；支持 type/status 过滤与 limit 分页（上限 200）。',
  lnkpi_get_node: '读取单个节点详情；内联大载荷（base64 等）会被替换为尺寸占位。',
  lnkpi_get_canvas_outline: '读取画布拓扑大纲（节点 id/type/状态、边、分组概览），不含节点 data。',
  lnkpi_get_thread_state: '读取线程状态：status / lastGSeq / pendingInterruption / subagentTasks。回合终态需与 get_turn_reconcile 互证。',

  lnkpi_patch_canvas_ops: '按 ops 写画布（唯一合法写通道）。返回 verified < submitted 表示有 op 未生效，见 mismatches。',
  lnkpi_submit_agent_message: '向画布 agent 提交创作意图，**立即返回**，不阻塞等终态；之后用 get_thread_state / get_turn_events 观察。',
  lnkpi_get_turn_events: '按 gSeq 游标读取回合事件增量；stalled=true 表示空且游标未推进（服务端既可能是 DB 异常被吞，也可能是真无新事件，需结合 get_thread_state 判断）。',
  lnkpi_get_turn_reconcile: '断流后对账查真入口，作回合终态的第二通道互证。',
  lnkpi_get_pending_liveness: '查询 runtime 是否仍有活跃阻塞等待。certainty=uncertain 表示「不可达或确有阻塞，无法确定」，不可读作「确有阻塞」。',
  lnkpi_answer_pending: '向阻塞中的确认卡提交回答。**仅限人工显式调用**，模型不得自行调用；threadId 必填。',
}

export function validateToolArgs(name, args) {
  if (!TOOL_NAMES.includes(name)) {
    throw new ToolError(`未知工具 ${name}；可用工具：${TOOL_NAMES.join(', ')}`, { tool: name })
  }
  const a = args ?? {}
  switch (name) {
    case 'lnkpi_list_sessions':
      return {}
    case 'lnkpi_list_nodes':
      requireString(a, 'sessionId', name)
      return {
        sessionId: a.sessionId.trim(),
        type: a.type,
        status: a.status,
        limit: optionalNumber(a, 'limit', { min: 1, max: 200, fallback: 50 }),
      }
    case 'lnkpi_get_node':
      return { sessionId: requireString(a, 'sessionId', name), nodeId: requireString(a, 'nodeId', name) }
    case 'lnkpi_get_canvas_outline':
      return { sessionId: requireString(a, 'sessionId', name) }
    case 'lnkpi_get_thread_state':
      return { threadId: requireThreadId(a, name) }
    case 'lnkpi_patch_canvas_ops':
      return { sessionId: requireString(a, 'sessionId', name), ops: validateOps(a.ops) }
    case 'lnkpi_submit_agent_message':
      return {
        sessionId: requireString(a, 'sessionId', name),
        message: requireString(a, 'message', name),
        threadId: typeof a.threadId === 'string' && a.threadId.trim() !== '' ? a.threadId.trim() : undefined,
        selectedNodeIds: Array.isArray(a.selectedNodeIds) ? a.selectedNodeIds.map(String) : undefined,
        skillId: a.skillId,
        skillIds: Array.isArray(a.skillIds) ? a.skillIds.map(String) : undefined,
        model: a.model,
        force: a.force === true ? true : undefined,
        idempotencyKey: a.idempotencyKey,
      }
    case 'lnkpi_get_turn_events':
      return {
        threadId: requireThreadId(a, name),
        since: optionalNumber(a, 'since', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }),
        limit: optionalNumber(a, 'limit', { min: 1, max: 500, fallback: 500 }),
      }
    case 'lnkpi_get_turn_reconcile':
      return { threadId: requireThreadId(a, name), sinceSeq: optionalNumber(a, 'sinceSeq', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) }
    case 'lnkpi_get_pending_liveness':
      return { sessionId: requireString(a, 'sessionId', name), threadId: requireThreadId(a, name) }
    case 'lnkpi_answer_pending': {
      const sessionId = requireString(a, 'sessionId', name)
      const threadId = requireThreadId(a, name)
      const callId = requireString(a, 'callId', name)
      const answers = a.answers
      if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
        throw new ToolError('answers 必须是 { key: string[] } 对象', { tool: name })
      }
      if (a.decision !== undefined && a.decision !== 'answer' && a.decision !== 'decline') {
        throw new ToolError('decision 只能是 answer 或 decline', { tool: name, decision: a.decision })
      }
      return {
        sessionId,
        threadId,
        callId,
        answers,
        decision: a.decision,
        note: a.note,
      }
    }
    default:
      throw new ToolError(`未知工具 ${name}`, { tool: name })
  }
}

export function createTools({ call, assertOwnership, fetchImpl, baseUrl, jwt, callRaw }) {
  const raw = callRaw ?? createClient({ baseUrl, jwt, fetchImpl }).callRaw
  const readCanvas = async (sessionId) => {
    await assertOwnership(sessionId)
    // GET /api/sessions/:id 返回会话包装体 { id, title, canvasData: { nodes, edges } }；
    // 投影与写后回读消费的是 canvasData 本身，不能把包装体当画布传下去。
    const session = await call(`/api/sessions/${encodeURIComponent(sessionId)}`)
    return session?.canvasData ?? {}
  }

  const defs = {
    lnkpi_list_sessions: {
      annotations: READ_ONLY,
      handler: async () => {
        const sessions = await call('/api/sessions')
        const list = Array.isArray(sessions) ? sessions : []
        return buildWithinBytes(
          (cap) => ({ sessions: list.slice(0, cap), total: list.length, truncated: list.length > cap }),
          { start: 200 },
        )
      },
    },
    lnkpi_list_nodes: {
      annotations: READ_ONLY,
      handler: async (a) => listNodesPayload(await readCanvas(a.sessionId), { type: a.type, status: a.status, limit: a.limit }),
    },
    lnkpi_get_node: {
      annotations: READ_ONLY,
      handler: async (a) => getNodePayload(await readCanvas(a.sessionId), a.nodeId),
    },
    lnkpi_get_canvas_outline: {
      annotations: READ_ONLY,
      handler: async (a) => outlinePayload(await readCanvas(a.sessionId)),
    },
    lnkpi_get_thread_state: {
      annotations: READ_ONLY,
      handler: async (a) => summarizeThreadState(await call(`/api/agent/threads/${encodeURIComponent(a.threadId)}/state`)),
    },
    lnkpi_patch_canvas_ops: {
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      handler: async (a) => {
        const before = await readCanvas(a.sessionId)
        const patch = await call(`/api/sessions/${encodeURIComponent(a.sessionId)}/canvas`, {
          method: 'PATCH',
          body: { ops: a.ops },
        })
        const after = await readCanvas(a.sessionId)
        const result = { ...verifyOpsApplied(before, after, a.ops), applied: patch?.applied ?? null }
        if (result.verified < result.expected) {
          throw new ToolError(
            `画布写未全部生效：submitted=${result.submitted} verified=${result.verified}；` +
              `未生效明细：${JSON.stringify(result.mismatches)}`,
            result,
          )
        }
        return result
      },
    },
    lnkpi_submit_agent_message: {
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      handler: async (a) => {
        const body = {
          sessionId: a.sessionId,
          message: a.message,
          ...(a.threadId === undefined ? {} : { threadId: a.threadId }),
          ...(a.selectedNodeIds === undefined ? {} : { selectedNodeIds: a.selectedNodeIds }),
          ...(a.skillId === undefined ? {} : { skillId: a.skillId }),
          ...(a.skillIds === undefined ? {} : { skillIds: a.skillIds }),
          ...(a.model === undefined ? {} : { model: a.model }),
          ...(a.force === undefined ? {} : { force: a.force }),
        }
        const { res, data } = await raw('/api/agent/chat/conversation', {
          method: 'POST',
          body,
          ...(a.idempotencyKey === undefined ? {} : { headers: { 'Idempotency-Key': a.idempotencyKey } }),
        })
        return parseSubmitResponse(res, { threadId: a.threadId, ackData: data })
      },
    },
    lnkpi_get_turn_events: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeTurnEvents(
          await call(`/api/agent/threads/${encodeURIComponent(a.threadId)}/events`, {
            query: { since: a.since, limit: a.limit },
          }),
          a.since,
        ),
    },
    lnkpi_get_turn_reconcile: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeReconcile(
          await call('/api/agent/chat/reconcile', { query: { threadId: a.threadId, sinceSeq: a.sinceSeq } }),
        ),
    },
    lnkpi_get_pending_liveness: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeLiveness(
          (await call(`/api/agent/sessions/${encodeURIComponent(a.sessionId)}/pending-liveness`, {
            query: { threadId: a.threadId },
          }))?.hasLivePending,
        ),
    },
    lnkpi_answer_pending: {
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      handler: async (a) =>
        call(`/api/agent/sessions/${encodeURIComponent(a.sessionId)}/answers`, {
          method: 'POST',
          body: {
            threadId: a.threadId,
            callId: a.callId,
            answers: a.answers,
            ...(a.decision === undefined ? {} : { decision: a.decision }),
            ...(a.note === undefined ? {} : { note: a.note }),
          },
        }),
    },
  }

  return TOOL_NAMES.map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    inputSchema: SCHEMAS[name],
    annotations: defs[name].annotations,
    handler: async (args) => defs[name].handler(validateToolArgs(name, args)),
  }))
}
