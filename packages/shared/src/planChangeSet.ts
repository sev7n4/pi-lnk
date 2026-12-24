/**
 * D2 承诺变更集协议与执行对账（spec docs/superpowers/specs/2026-12-23-d2-plan-change-preview-design.md）。
 *
 * 单一真相：形状是 `CanvasAction` 的 5 类意图 op 子集，**不另造节点/边方言**；
 * 服务端专属节点 data 键名单是 `sessions-canvas-patch.ts` / `canvasDiff.ts` 既有名单的
 * 下沉（三处接线到同一集合，消除既有两份常量漂移风险）。
 *
 * 对账口径：只比对承诺声明的意图维度（op 类型 + 目标 id + 边连通性 + 声明的 data 键），
 * 服务端派生字段回写（status/url/generationRecordId/deliveryExecution 等）在归一阶段剔除，
 * 否则生成完成回写会让对账 100% 假红。
 */
import { z } from 'zod'
import { NODE_TYPES, type CanvasAction } from './agentContract'

/** 服务端单一写者拥有的节点 data 键：客户端 PATCH 与承诺变更集均不得写入。 */
export const SERVER_OWNED_NODE_DATA_KEYS: ReadonlySet<string> = new Set([
  'status',
  'generationRecordId',
  'generationStartedAt',
  'errorMessage',
  'proposalEpoch',
  'digest',
  'digestVersion',
  'source',
  'stale',
  'contentHash',
  'version',
  'assetId',
  'pinnedVersion',
  'derivedFrom',
  'deliveryExecution',
  'deliveryPlan',
  // 视频时间线草稿由 agent/服务端通过 video_timeline_edit 单一写者维护；
  // 浏览器只读展示 data.timeline，旧画布整份式 PATCH 回拉会把服务端修好的
  // 6 轨 durationSec 覆盖回 null ⇒ 纳入禁写键，双端（client diff / server PATCH）同步阻断。
  'timeline',
])

export const PLAN_CHANGE_OP_TYPES = [
  'add_node',
  'update_node',
  'remove_node',
  'add_edge',
  'remove_edge',
] as const

export type PlanChangeOpType = (typeof PLAN_CHANGE_OP_TYPES)[number]

/** 承诺变更条数上界：超限不渲染变更区块（fail-soft，不阻塞确认卡）。 */
export const PLAN_CHANGE_MAX_ACTIONS = 40

const PositionSchema = z.object({ x: z.number(), y: z.number() })

export const PlanChangeActionSchema = z.object({
  type: z.enum(PLAN_CHANGE_OP_TYPES),
  payload: z.object({
    id: z.string().optional(),
    nodeType: z.string().optional(),
    position: PositionSchema.optional(),
    data: z.record(z.unknown()).optional(),
    source: z.string().optional(),
    target: z.string().optional(),
  }),
})

export type PlanChangeAction = z.infer<typeof PlanChangeActionSchema>

export const PlanChangeSetSchema = z.array(PlanChangeActionSchema).max(PLAN_CHANGE_MAX_ACTIONS)
export type PlanChangeSet = z.infer<typeof PlanChangeSetSchema>

export type PlanChangeValidationResult =
  | { ok: true; changes: PlanChangeAction[]; createdIds: string[] }
  | { ok: false; reason: string }

function stripServerOwnedData(
  data: Record<string, unknown> | undefined,
  forbidden: ReadonlySet<string> = SERVER_OWNED_NODE_DATA_KEYS,
): { data?: Record<string, unknown>; stripped: boolean } {
  if (!data) return { stripped: false }
  const cleaned: Record<string, unknown> = {}
  let stripped = false
  for (const [k, v] of Object.entries(data)) {
    if (forbidden.has(k)) {
      stripped = true
      continue
    }
    cleaned[k] = v
  }
  return stripped ? { data: Object.keys(cleaned).length ? cleaned : undefined, stripped: true } : { data, stripped: false }
}

/** 承诺静默剥离服务端专属字段（与 sanitizeClientOps 口径一致）。 */
export function sanitizePlanChangeAction(action: PlanChangeAction): PlanChangeAction {
  if (action.type !== 'add_node' && action.type !== 'update_node') return action
  const { data } = stripServerOwnedData(action.payload.data)
  const { data: _ignored, ...rest } = action.payload
  return {
    type: action.type,
    payload: {
      ...rest,
      ...(data ? { data } : {}),
    },
  }
}

/**
 * 静态校验承诺集：op 白名单（schema 层）、必填字段、nodeType 白名单、
 * 引用闭包（现有节点 ∪ 承诺内新建 id）、派生字段净化。
 */
export function validatePlanChangeSet(
  raw: unknown,
  existingNodeIds: ReadonlySet<string>,
  existingEdgeIds?: ReadonlySet<string>,
): PlanChangeValidationResult {
  const parsed = PlanChangeSetSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, reason: 'changes schema invalid' }

  const createdIds: string[] = []
  for (const a of parsed.data) {
    if (a.type === 'add_node') {
      if (!a.payload.id) return { ok: false, reason: 'add_node requires payload.id' }
      if (!a.payload.nodeType || !NODE_TYPES.includes(a.payload.nodeType as (typeof NODE_TYPES)[number])) {
        return { ok: false, reason: 'add_node requires whitelisted nodeType' }
      }
      if (createdIds.includes(a.payload.id)) return { ok: false, reason: 'duplicate created node id' }
      createdIds.push(a.payload.id)
    }
  }
  const known = new Set([...existingNodeIds, ...createdIds])
  for (const a of parsed.data) {
    const p = a.payload
    if ((a.type === 'update_node' || a.type === 'remove_node') && (!p.id || !known.has(p.id))) {
      return { ok: false, reason: `${a.type} references unknown node id` }
    }
    if (a.type === 'add_edge' && (!p.source || !p.target || !known.has(p.source) || !known.has(p.target))) {
      return { ok: false, reason: 'add_edge references unknown node id' }
    }
    if (a.type === 'remove_edge' && !p.id) return { ok: false, reason: 'remove_edge requires payload.id' }
    if (a.type === 'remove_edge' && existingEdgeIds && !existingEdgeIds.has(p.id!)) {
      return { ok: false, reason: 'remove_edge references unknown edge id' }
    }
  }
  return { ok: true, changes: parsed.data.map(sanitizePlanChangeAction), createdIds }
}

/** 意图键：对账匹配的最小身份（op 类型 + 目标 id / 边连通性）。 */
export function planChangeIntentKey(action: { type: string; payload: Record<string, unknown> }): string {
  const p = action.payload
  if (action.type === 'add_edge') return `add_edge|${String(p.source ?? '')}->${String(p.target ?? '')}`
  if (action.type === 'add_node' || action.type === 'update_node' || action.type === 'remove_node' || action.type === 'remove_edge') {
    return `${action.type}|${String(p.id ?? '')}`
  }
  return `${action.type}|`
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return false
  if (typeof a !== 'object') return false
  return JSON.stringify(a) === JSON.stringify(b)
}

export type PlanReconciliationDeviationKind = 'promised_only' | 'landed_extra' | 'field_mismatch'

export interface PlanReconciliationDeviation {
  kind: PlanReconciliationDeviationKind
  op: string
  targetId: string
  detail?: string
}

export interface PlanReconciliation {
  status: 'matched' | 'deviated'
  promised: number
  landed: number
  matched: number
  deviations: PlanReconciliationDeviation[]
}

/** 生成完成回写的媒体结果字段（仅对账归一过滤，不扩大既有客户端禁写名单）。 */
const SERVER_DERIVED_RESULT_KEYS: ReadonlySet<string> = new Set([
  'url',
  'mediaUrl',
  'thumbnailUrl',
  'duration',
  'width',
  'height',
])

/** 把实际落库动作归一为意图项；纯服务端派生字段回写返回 null（不计入落地动作）。 */
function normalizeActualAction(action: CanvasAction): { key: string; payload: Record<string, unknown> } | null {
  if (!(PLAN_CHANGE_OP_TYPES as readonly string[]).includes(action.type)) return null
  const p = action.payload as Record<string, unknown>
  if (action.type === 'add_node' || action.type === 'update_node') {
    const derived = action.type === 'update_node'
      ? new Set([...SERVER_OWNED_NODE_DATA_KEYS, ...SERVER_DERIVED_RESULT_KEYS])
      : SERVER_OWNED_NODE_DATA_KEYS
    const { data } = stripServerOwnedData(p.data as Record<string, unknown> | undefined, derived)
    const hasIntent = data || p.position !== undefined || p.nodeType !== undefined
    if (!hasIntent) return null // 纯服务端派生字段回写（生成完成 status/url 等）
    const { data: _ignored, ...rest } = p
    return { key: planChangeIntentKey({ type: action.type, payload: p }), payload: { ...rest, ...(data ? { data } : {}) } }
  }
  return { key: planChangeIntentKey({ type: action.type, payload: p }), payload: p }
}

/**
 * 承诺 vs 实际落库动作的意图维度对账。
 * 不采信模型自报；只比对承诺声明的 data 键与位置，忽略服务端派生字段。
 */
export function reconcilePlanCommitment(
  promised: PlanChangeSet,
  actual: CanvasAction[],
): PlanReconciliation {
  const promisedMap = new Map<string, PlanChangeAction>()
  for (const a of promised) promisedMap.set(planChangeIntentKey(a), a)
  const actualList = actual
    .map(normalizeActualAction)
    .filter((x): x is { key: string; payload: Record<string, unknown> } => x !== null)
  const actualMap = new Map<string, Record<string, unknown>>()
  for (const a of actualList) actualMap.set(a.key, a.payload)

  const deviations: PlanReconciliationDeviation[] = []
  let matched = 0
  for (const [key, p] of promisedMap) {
    const a = actualMap.get(key)
    if (!a) {
      deviations.push({ kind: 'promised_only', op: p.type, targetId: String(p.payload.id ?? `${p.payload.source ?? ''}->${p.payload.target ?? ''}`) })
      continue
    }
    const pData = (p.payload.data ?? {}) as Record<string, unknown>
    const aData = (a.data ?? {}) as Record<string, unknown>
    const mismatchedKeys = Object.keys(pData).filter((k) => !deepEqual(pData[k], aData[k]))
    if (p.payload.position && !deepEqual(p.payload.position, a.position)) mismatchedKeys.push('position')
    if (p.payload.nodeType && p.payload.nodeType !== a.nodeType) mismatchedKeys.push('nodeType')
    if (mismatchedKeys.length > 0) {
      deviations.push({
        kind: 'field_mismatch',
        op: p.type,
        targetId: String(p.payload.id ?? `${p.payload.source ?? ''}->${p.payload.target ?? ''}`),
        detail: mismatchedKeys.join(','),
      })
    } else {
      matched += 1
    }
  }
  for (const [key, a] of actualMap) {
    if (!promisedMap.has(key)) {
      deviations.push({ kind: 'landed_extra', op: String(a.type ?? ''), targetId: String(a.id ?? `${a.source ?? ''}->${a.target ?? ''}`) })
    }
  }
  return {
    status: deviations.length === 0 ? 'matched' : 'deviated',
    promised: promisedMap.size,
    landed: actualMap.size,
    matched,
    deviations,
  }
}
