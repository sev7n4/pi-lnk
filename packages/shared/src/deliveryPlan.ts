/**
 * 交付计划对象（Delivery Plan）——「一句话一次确认成片链」的确认 SSOT。
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md §4.2 / FR-2 / FR-3 / AC6。
 *
 * ⭐ 为什么必须结构化（回代码核实后的真实缺口）：
 * 确认卡此前只有模型自由生成的自然语言 ⇒
 *   ① 无法机械校验「用户确认的到底是什么」；
 *   ② 无法保证「按计划执行、不得模型自由改写」；
 *   ③ 无法在关键字段（模型/素材/时长/音频）被改动时判定「必须重新确认」。
 * ⇒ 计划对象是**跨层共享的类型 + 校验 + 摘要**（放 shared 包，避免前后端各写一份口径）。
 *
 * ⭐ 口径纪律：
 * - **禁造数**：本文件不生成任何业务数值，只描述「用户确认了什么」。
 * - **fail-closed**：解析失败一律返回 `ok:false`，不返回「尽力而为的部分计划」
 *   （部分计划会让确认语义含混：用户以为确认了 A，系统执行了 A 的一部分）。
 * - **摘要只盯关键字段**：`goal` 等展示文案不参与摘要（改文案不应触发重新确认），
 *   但模型/素材/时长/音频/时间线/预算**必须**参与（AC6）。
 */

/**
 * ⭐ 复用上游既有契约（第一原则「吃满上游、不重复造轮子」）：
 * 交付计划的时间线导出参数与既有时间线契约 `TimelineExport` **逐字段同构**
 * （fileName/resolution/format/volume/muted/keepFullAudioTail）。
 * ⇒ 这里直接复用类型与分辨率白名单，不再平行定义第二份 —— 否则两份契约迟早漂移
 * （时间线加了字段而交付计划不跟 ⇒ 计划驱动的执行会写出不合法的导出参数）。
 */
import { TIMELINE_RESOLUTIONS, type TimelineExport, type TimelineResolution } from './canvas/videoTimeline'

/** 计划对象版本号。结构变更时必须递增并同步解析器。 */
export const DELIVERY_PLAN_VERSION = 1 as const

export type DeliveryPlanKind = 'simple' | 'complex'
export type DeliveryConfirmKind = 'execution' | 'plan'
export type DeliveryAudioStrategy = 'model' | 'none' | 'asset'
export type DeliveryRepairPolicy = 'auto_then_ask' | 'ask_only'

export interface DeliveryClip {
  /** 该镜头在成片中的角色（如 shot1 / B-roll），用于收据展示。 */
  role: string
  /** 目标时长（秒）。必须是正数——0 或负数一律非法。 */
  durationSec: number
  /** beat 分段（可空数组，但**存在时**必须覆盖时长，见 preflight 判定）。 */
  beats?: string[]
  /** 生成模型 key。必填——空串非法（预检要能定位真实模型）。 */
  modelKey: string
  /** 参考素材的画布节点 id。 */
  refNodeIds?: string[]
  /** 角色卡锁定版本 id（P2 可选向后兼容字段：S7 执行器据此解析不可变快照）。 */
  characterCardVersionIds?: string[]
  /** 音频策略。 */
  audio?: DeliveryAudioStrategy
  /** 已存在的画布节点 id（复用而非新建）。 */
  nodeId?: string
}

export interface DeliveryTimelinePlan {
  title: string
  /** 进入时间线的源节点 id。 */
  sourceNodeIds: string[]
  /** 显式裁剪区间（秒）。空数组表示「按真实视频时长」，**不得用默认值估算**（AC7）。 */
  trims?: Array<{ nodeId: string; sourceInSec: number; sourceOutSec: number }>
  /** 导出参数 = 既有时间线契约 `TimelineExport`（复用，非平行定义）。 */
  export: TimelineExport
}

export interface DeliveryBudget {
  /** 预计消耗（积分）。 */
  estimatedCost?: number
  currency?: 'credits' | 'points'
  /** 预计耗时（秒）。 */
  estimatedSeconds?: number
}

export interface DeliveryPreflight {
  /** 预检项的机器可读结论（由服务端预检写入，不信任模型自述）。 */
  checks?: Array<{ id: string; ok: boolean; detail?: string }>
  /** 预检整体是否通过。false ⇒ 不得进入执行事务。 */
  passed?: boolean
}

export interface DeliveryPlan {
  version: typeof DELIVERY_PLAN_VERSION
  kind: DeliveryPlanKind
  /** 用户可见目标（一句话复述）。展示用，不参与关键字段摘要。 */
  goal: string
  confirmKind: DeliveryConfirmKind
  preflight: DeliveryPreflight
  clips: DeliveryClip[]
  timeline: DeliveryTimelinePlan
  budget: DeliveryBudget
  repairPolicy: DeliveryRepairPolicy
}

const isFinitePositive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
const isNonEmptyString = (s: unknown): s is string => typeof s === 'string' && s.trim().length > 0

/**
 * 关键字段集合——**只有这些字段的变化才需要用户重新确认**（AC6）。
 *
 * 刻意**不含** `goal`：用户改一句措辞不应被当成「计划变了」。
 */
export const DELIVERY_PLAN_KEY_FIELDS = ['kind', 'clips', 'timeline', 'budget', 'confirmKind', 'repairPolicy'] as const

export type DeliveryPlanKeyField = (typeof DELIVERY_PLAN_KEY_FIELDS)[number]

/** 受控的关键字段投影（供摘要与变更检测使用）。 */
export function deliveryPlanKeyFields(plan: DeliveryPlan): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of DELIVERY_PLAN_KEY_FIELDS) {
    out[k] = (plan as unknown as Record<string, unknown>)[k]
  }
  return out
}

/**
 * 稳定序列化：对象键按字典序递归排序。
 *
 * 为什么不用 `JSON.stringify` 直接输出：键顺序不同 ⇒ 字符串不同 ⇒ 摘要抖动 ⇒
 * 「没改计划」被误判成「改了计划」⇒ 用户被无意义地重新打断。
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`
}

/**
 * 关键字段摘要（变更检测）。
 *
 * 用**长度前缀**拼接而非裸分隔符拼接：避免 `["a","b"]` 与 `["a,b"]` 撞摘要。
 */
export function deliveryPlanDigest(plan: DeliveryPlan): string {
  const canonical = stableStringify(deliveryPlanKeyFields(plan))
  let h = 0x811c9dc5
  const s = `v${DELIVERY_PLAN_VERSION}:${canonical}`
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(16).padStart(8, '0')}:${s.length}`
}

/** 校验失败的原因码（机器可读，便于落日志与指标）。 */
export type DeliveryPlanInvalidReason =
  | 'not_object'
  | 'bad_version'
  | 'bad_kind'
  | 'bad_confirm_kind'
  | 'bad_goal'
  | 'bad_preflight'
  | 'bad_clips'
  | 'bad_clip'
  | 'bad_duration'
  | 'bad_model_key'
  | 'bad_beats'
  | 'bad_ref_node_ids'
  | 'bad_audio'
  | 'bad_timeline'
  | 'bad_timeline_export'
  | 'bad_trims'
  | 'bad_budget'
  | 'bad_repair_policy'

export type DeliveryPlanValidation = { ok: true; plan: DeliveryPlan } | { ok: false; reason: DeliveryPlanInvalidReason }

const KINDS: ReadonlySet<string> = new Set(['simple', 'complex'])
const CONFIRM_KINDS: ReadonlySet<string> = new Set(['execution', 'plan'])
const REPAIR_POLICIES: ReadonlySet<string> = new Set(['auto_then_ask', 'ask_only'])
const AUDIO_STRATEGIES: ReadonlySet<string> = new Set(['model', 'none', 'asset'])

/** 分辨率白名单 = 既有时间线契约的分辨率表（单一来源，不再平行维护第二份）。 */
const isTimelineResolution = (v: unknown): v is TimelineResolution =>
  typeof v === 'string' && Object.prototype.hasOwnProperty.call(TIMELINE_RESOLUTIONS, v)

function validateClip(raw: unknown): DeliveryPlanInvalidReason | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'bad_clip'
  const c = raw as Record<string, unknown>
  if (!isNonEmptyString(c.role)) return 'bad_clip'
  if (!isFinitePositive(c.durationSec)) return 'bad_duration'
  if (!isNonEmptyString(c.modelKey)) return 'bad_model_key'
  if (c.beats !== undefined) {
    if (!Array.isArray(c.beats)) return 'bad_beats'
    if (!c.beats.every((b) => typeof b === 'string')) return 'bad_beats'
  }
  if (c.refNodeIds !== undefined) {
    if (!Array.isArray(c.refNodeIds)) return 'bad_ref_node_ids'
    if (!c.refNodeIds.every((n) => typeof n === 'string' && n.length > 0)) return 'bad_ref_node_ids'
  }
  if (c.audio !== undefined && !AUDIO_STRATEGIES.has(String(c.audio))) return 'bad_audio'
  return null
}

function validateTimeline(raw: unknown): DeliveryPlanInvalidReason | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'bad_timeline'
  const t = raw as Record<string, unknown>
  if (!Array.isArray(t.sourceNodeIds)) return 'bad_timeline'
  if (!t.sourceNodeIds.every((n) => typeof n === 'string' && n.length > 0)) return 'bad_timeline'
  if (t.trims !== undefined) {
    if (!Array.isArray(t.trims)) return 'bad_trims'
    for (const tr of t.trims) {
      if (typeof tr !== 'object' || tr === null) return 'bad_trims'
      const x = tr as Record<string, unknown>
      if (!isNonEmptyString(x.nodeId)) return 'bad_trims'
      if (!isFinitePositive(x.sourceInSec) && x.sourceInSec !== 0) return 'bad_trims'
      if (!isFinitePositive(x.sourceOutSec)) return 'bad_trims'
    }
  }
  const ex = t.export
  if (typeof ex !== 'object' || ex === null || Array.isArray(ex)) return 'bad_timeline_export'
  const e = ex as Record<string, unknown>
  if (!isNonEmptyString(e.fileName)) return 'bad_timeline_export'
  if (!isTimelineResolution(e.resolution)) return 'bad_timeline_export'
  if (e.format !== 'mp4' && e.format !== 'mov') return 'bad_timeline_export'
  if (typeof e.volume !== 'number' || !Number.isFinite(e.volume)) return 'bad_timeline_export'
  if (typeof e.muted !== 'boolean') return 'bad_timeline_export'
  if (typeof e.keepFullAudioTail !== 'boolean') return 'bad_timeline_export'
  return null
}

/**
 * 校验一份计划对象。
 *
 * ⭐ fail-closed：任何一项不合法 ⇒ 整体不合法，**不返回部分计划**。
 */
export function validateDeliveryPlan(raw: unknown): DeliveryPlanValidation {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'not_object' }
  const p = raw as Record<string, unknown>

  if (p.version !== DELIVERY_PLAN_VERSION) return { ok: false, reason: 'bad_version' }
  if (!KINDS.has(String(p.kind))) return { ok: false, reason: 'bad_kind' }
  if (!CONFIRM_KINDS.has(String(p.confirmKind))) return { ok: false, reason: 'bad_confirm_kind' }
  if (!isNonEmptyString(p.goal)) return { ok: false, reason: 'bad_goal' }
  if (!REPAIR_POLICIES.has(String(p.repairPolicy))) return { ok: false, reason: 'bad_repair_policy' }

  // preflight 是服务端 A5 预检的写入位，模型侧不应自填 ⇒ 缺失时由这里补空表，
  // 与「preflight 由服务端写入」的口径一致（不是模型自报通过）。
  const rawPreflight = p.preflight
  const preflight = rawPreflight === undefined ? { checks: [] } : rawPreflight
  if (typeof preflight !== 'object' || preflight === null || Array.isArray(preflight)) {
    return { ok: false, reason: 'bad_preflight' }
  }
  const pf = preflight as Record<string, unknown>
  if (pf.checks !== undefined) {
    if (!Array.isArray(pf.checks)) return { ok: false, reason: 'bad_preflight' }
    for (const c of pf.checks) {
      if (typeof c !== 'object' || c === null) return { ok: false, reason: 'bad_preflight' }
      const x = c as Record<string, unknown>
      if (!isNonEmptyString(x.id)) return { ok: false, reason: 'bad_preflight' }
      if (typeof x.ok !== 'boolean') return { ok: false, reason: 'bad_preflight' }
    }
  }
  if (pf.passed !== undefined && typeof pf.passed !== 'boolean') return { ok: false, reason: 'bad_preflight' }

  if (!Array.isArray(p.clips)) return { ok: false, reason: 'bad_clips' }
  for (const c of p.clips) {
    const bad = validateClip(c)
    if (bad) return { ok: false, reason: bad }
  }

  const tlBad = validateTimeline(p.timeline)
  if (tlBad) return { ok: false, reason: tlBad }

  if (typeof p.budget !== 'object' || p.budget === null || Array.isArray(p.budget)) {
    return { ok: false, reason: 'bad_budget' }
  }
  const b = p.budget as Record<string, unknown>
  if (b.estimatedCost !== undefined && (typeof b.estimatedCost !== 'number' || !Number.isFinite(b.estimatedCost) || b.estimatedCost < 0)) {
    return { ok: false, reason: 'bad_budget' }
  }
  if (b.estimatedSeconds !== undefined && (typeof b.estimatedSeconds !== 'number' || !Number.isFinite(b.estimatedSeconds) || b.estimatedSeconds < 0)) {
    return { ok: false, reason: 'bad_budget' }
  }

  const plan = rawPreflight === undefined ? { ...raw, preflight } : raw
  return { ok: true, plan: plan as DeliveryPlan }
}

/**
 * 归一化：把合法计划转成**自有属性 + 稳定字段序**的副本。
 *
 * 目的：后续层（前端渲染 / 日志 / 摘要）拿到的对象形状稳定，
 * 不会因上游 JSON 键序或多带字段而抖动。
 */
export function normalizeDeliveryPlan(plan: DeliveryPlan): DeliveryPlan {
  return {
    version: DELIVERY_PLAN_VERSION,
    kind: plan.kind,
    goal: plan.goal,
    confirmKind: plan.confirmKind,
    preflight: {
      checks: (plan.preflight?.checks ?? []).map((c) => ({ id: c.id, ok: c.ok, ...(c.detail !== undefined ? { detail: c.detail } : {}) })),
      ...(plan.preflight?.passed !== undefined ? { passed: plan.preflight.passed } : {}),
    },
    clips: plan.clips.map((c) => ({
      role: c.role,
      durationSec: c.durationSec,
      ...(c.beats !== undefined ? { beats: [...c.beats] } : {}),
      modelKey: c.modelKey,
      ...(c.refNodeIds !== undefined ? { refNodeIds: [...c.refNodeIds] } : {}),
      ...(c.audio !== undefined ? { audio: c.audio } : {}),
      ...(c.nodeId !== undefined ? { nodeId: c.nodeId } : {}),
    })),
    timeline: {
      title: plan.timeline.title,
      sourceNodeIds: [...plan.timeline.sourceNodeIds],
      ...(plan.timeline.trims !== undefined ? { trims: plan.timeline.trims.map((t) => ({ ...t })) } : {}),
      export: { ...plan.timeline.export },
    },
    budget: { ...plan.budget },
    repairPolicy: plan.repairPolicy,
  }
}

/** 解析 JSON 文本形式的计划。失败一律 `ok:false`，不抛。 */
export function parseDeliveryPlan(text: string): DeliveryPlanValidation {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'not_object' }
  }
  const v = validateDeliveryPlan(raw)
  if (!v.ok) return v
  return { ok: true, plan: normalizeDeliveryPlan(v.plan) }
}
