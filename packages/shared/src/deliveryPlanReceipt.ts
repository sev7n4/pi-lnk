/**
 * 执行收据投影（Delivery Receipt）——把**权威**交付计划投影成前端可渲染的收据视图。
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md FR-2（执行收据）+ AC6（变更须重新确认）。
 *
 * ⭐ 为什么是「投影」而不是「拼装」：
 * - 收据的权威内容是 `DeliveryPlan`（用户确认的对象）；
 * - 前端**不得**从散落的节点字段反推一个「看起来像计划」的东西再展示
 *   ⇒ 那会让用户确认到的东西与系统执行的东西不是同一个（FR-2 的实质失败）。
 * - ⇒ 本模块只做**只读投影**：条数 / 每条 role+时长+beats / 模型清单 / 分辨率 /
 *   音频策略 / 时间线 / 预算 / 关键字段指纹。**不造任何数**。
 *
 * ⭐ 口径纪律：
 * - **fail-closed**：传入的计划若不合法 ⇒ 返回 `null`（不渲染收据），
 *   绝不返回「尽力而为的部分收据」（部分收据 = 让用户误以为看到了完整计划）。
 * - **禁造数**：`totalDurationSec` 是计划内各 clip 时长之和（计划里写死的目标值），
 *   不是对真实成片时长的估算；预算缺失就是缺失（`undefined`），不填 0。
 * - **指纹**：直接复用 `deliveryPlanDigest`（只盯关键字段）⇒ 关键字段变了指纹就变
 *   ⇒ 上层可判定「计划已变更，必须重新确认」（AC6）。
 */

import {
  DELIVERY_PLAN_VERSION,
  deliveryPlanDigest,
  validateDeliveryPlan,
  type DeliveryAudioStrategy,
  type DeliveryPlan,
  type DeliveryTimelinePlan,
} from './deliveryPlan'

/** 单条镜头在收据中的只读投影。 */
export interface DeliveryReceiptClip {
  role: string
  durationSec: number
  /** beat 分段条数（0 = 计划未给 beats）。 */
  beatsCount: number
  /** beat 分段原文（计划未给时为 undefined）。 */
  beats?: string[]
  modelKey: string
  /** 参考素材数量（引用的是画布节点 id，本层只暴露数量，不外泄节点 id 列表）。 */
  refCount: number
  audio?: DeliveryAudioStrategy
}

/** 执行收据视图（FR-2 的展示口径）。 */
export interface DeliveryReceipt {
  /** 视频条数。 */
  clipCount: number
  /** 计划内各 clip 目标时长之和（秒）。 */
  totalDurationSec: number
  clips: DeliveryReceiptClip[]
  /** 去重后的模型清单（保持首次出现顺序）。 */
  models: string[]
  /** 去重后的音频策略（保持首次出现顺序）。 */
  audioStrategies: DeliveryAudioStrategy[]
  /** 画幅/分辨率。 */
  resolution: DeliveryTimelinePlan['export']['resolution']
  format: 'mp4' | 'mov'
  /** 最终产物文件名（时间线标题 + 导出文件名）。 */
  fileName: string
  timelineTitle: string
  /** 预计消耗（积分）。计划未给 ⇒ undefined（不显示，不填 0）。 */
  estimatedCost?: number
  /** 预计耗时（秒）。计划未给 ⇒ undefined。 */
  estimatedSeconds?: number
  /** 关键字段指纹（AC6 变更检测用）。 */
  digest: string
}

function uniqueInOrder<T>(values: T[]): T[] {
  const seen = new Set<T>()
  const out: T[] = []
  for (const v of values) {
    if (seen.has(v)) continue
    seen.add(v)
    out.push(v)
  }
  return out
}

/**
 * 把交付计划投影为执行收据。
 *
 * ⭐ fail-closed：计划不合法 ⇒ 返回 `null`（调用方据此**不渲染**收据区）。
 */
export function deliveryPlanReceipt(plan: DeliveryPlan | null | undefined): DeliveryReceipt | null {
  if (!plan) return null
  const v = validateDeliveryPlan(plan)
  if (!v.ok) return null
  const p = v.plan

  const clips: DeliveryReceiptClip[] = p.clips.map((c) => ({
    role: c.role,
    durationSec: c.durationSec,
    beatsCount: Array.isArray(c.beats) ? c.beats.length : 0,
    ...(c.beats !== undefined ? { beats: [...c.beats] } : {}),
    modelKey: c.modelKey,
    refCount: Array.isArray(c.refNodeIds) ? c.refNodeIds.length : 0,
    ...(c.audio !== undefined ? { audio: c.audio } : {}),
  }))

  const totalDurationSec = clips.reduce((sum, c) => sum + c.durationSec, 0)

  return {
    clipCount: clips.length,
    totalDurationSec,
    clips,
    models: uniqueInOrder(clips.map((c) => c.modelKey)),
    audioStrategies: uniqueInOrder(
      clips.map((c) => c.audio).filter((a): a is DeliveryAudioStrategy => a !== undefined),
    ),
    resolution: p.timeline.export.resolution,
    format: p.timeline.export.format,
    fileName: p.timeline.export.fileName,
    timelineTitle: p.timeline.title,
    ...(p.budget.estimatedCost !== undefined ? { estimatedCost: p.budget.estimatedCost } : {}),
    ...(p.budget.estimatedSeconds !== undefined ? { estimatedSeconds: p.budget.estimatedSeconds } : {}),
    digest: deliveryPlanDigest(p),
  }
}

/**
 * 计划版本（暴露给前端做契约断言：node data 上的计划版本必须被本层认识）。
 *
 * 为什么要这一行：node data 上的 `deliveryPlan` 是**外部写入**的 JSON，
 * 版本不认识时必须当作「没有计划」⇒ 不渲染收据（而不是尽力解析）。
 */
export const DELIVERY_RECEIPT_PLAN_VERSION = DELIVERY_PLAN_VERSION
