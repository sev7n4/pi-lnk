/**
 * 交付执行器**纯逻辑层**（A4b-2）：给定「计划 + 事务 + 画布事实」⇒ 下一步决策。
 *
 * 规格：2026-12-11-delivery-execution-runner-design.md §2.2 / §2.3 / FR-B9..FR-B14。
 *
 * ⭐ 为什么分纯逻辑层（与 A4b 的 S1/S2 同范式）：
 * 执行器的判定（哪一步该派发 / 哪一步有终态 / 是否防重）是**业务正确性**所在，
 * 必须能被完整单测 + 变异自检覆盖，不能埋在 Nest 服务的 IO 里。
 * ⇒ 本文件**不碰 IO**：不读 DB、不调 service、不写画布，只做判定。
 *
 * ⭐ 口径纪律：
 * - **禁造数**：节点 id、export 值、失败原因都来自输入/计划；缺失即拒绝，不填默认值；
 * - **fail-closed**：授权不通过、节点缺失 ⇒ 返回 `failed` 决策（上层置 needs_repair）；
 * - **不重试**：失败即终态，自愈归交付物 3。
 */
import type { DeliveryExecution, DeliveryExecutionStepKey } from './deliveryExecution'
import { deliveryExecutionPlanMatches } from './deliveryExecution'
import type { TimelineOp, TimelineExport } from './canvas/videoTimeline'
import type { DeliveryPlan } from './deliveryPlan'

/** 单节点状态（从画布 `node.data.status` 读，不是模型自述）。 */
export type RunnerNodeStatus = 'completed' | 'error' | 'failed' | 'fallback_pending' | 'generating' | 'pending_confirm' | 'draft' | string

export interface RunnerDraftView {
	nodeId: string
	status: string
	proposalKind?: string
	/** 已有一条 queued/generating 的 render 记录 ⇒ 不得再调 render()（防重，AC-B13）。 */
	renderQueued: boolean
	/** 已实际写回的 export（用于判定 export 写回是否生效，AC-B11）。 */
	exportSnapshot?: TimelineExport
}

export interface RunnerInput {
	plan: DeliveryPlan
	execution: DeliveryExecution
	/** 各节点当前 status，键 = node id（从画布 SSOT 读）。 */
	nodeStatuses: Record<string, string>
	/** 草稿节点视图（timeline 步产出）。 */
	draft?: RunnerDraftView
	/** 本事务授权范围（deliveryPlanScope 的产物）—— 范围外节点一律不派发（FR-B11）。 */
	authorizedNodeIds: readonly string[]
}

/** 派发动作（R3 按 type 调既有 service，不新建链路）。 */
export type RunnerAction =
	| { type: 'generate'; nodeIds: string[] }
	| { type: 'timeline_create' }
	| { type: 'export_writeback'; nodeId: string; export: TimelineExport }
	| { type: 'trim'; nodeId: string; ops: TimelineOp[] }
	| { type: 'render_propose'; nodeId: string }
	| { type: 'render'; nodeId: string }

export type RunnerDecision =
	| { kind: 'noop' }
	| { kind: 'advance'; step: DeliveryExecutionStepKey; status: 'done' | 'failed'; detail?: string }
	| { kind: 'dispatch'; step: DeliveryExecutionStepKey; action: RunnerAction }

/**
 * 恢复判定输入（`needs_repair` 事务 + 画布事实）。
 *
 * ⭐ 与 `RunnerInput` 同构但**刻意分开**：
 * 恢复判定是「事务能不能复活」的判定，语义与「下一步该做什么」不同，
 * 且恢复**不得**携带任何派发动作（禁造动作 ⇒ 恢复路径不可能产生付费生成）。
 */
export interface RunnerResumeInput {
	plan: DeliveryPlan
	execution: DeliveryExecution
	/** 各节点当前 status，键 = node id（从画布 SSOT 读）。 */
	nodeStatuses: Record<string, string>
	/** 当前计划指纹（推进/恢复前必须比对，FR-B3）。 */
	currentPlanDigest: string
}

/** 恢复判定结果：`resume` 表示可恢复（由上层调 `resumeDeliveryExecution`）。 */
export type RunnerResumeDecision = { kind: 'resume' } | { kind: 'noop' }

/** 已从 A4b-1 步骤推导保证：trim 步存在 ⇔ trims 非空。 */
export function timelineTrimOps(plan: DeliveryPlan): TimelineOp[] {
	return (plan.timeline.trims ?? []).map((t) => ({
		op: 'trim',
		node_id: t.nodeId,
		source_in_sec: t.sourceInSec,
		source_out_sec: t.sourceOutSec,
	}))
}

/**
 * 计划 export → 时间线 `set_export` op（逐字段显式映射）。
 *
 * ⚠️ 契约形状不同（禁自造）：计划的 `TimelineExport` 是 camelCase，
 * `applyTimelineOps` 的 `set_export` 是 snake_case（`file_name` / `keep_full_audio_tail`）。
 */
export function exportWritebackOps(exp: TimelineExport): TimelineOp[] {
	return [
		{
			op: 'set_export',
			file_name: exp.fileName,
			resolution: exp.resolution,
			format: exp.format,
			volume: exp.volume,
			muted: exp.muted,
			keep_full_audio_tail: exp.keepFullAudioTail,
		},
	]
}

/** 计划 export 是否已完整写回草稿（逐字段，AC-B11）。 */
export function exportMatches(exp: TimelineExport, actual: TimelineExport | undefined): boolean {
	if (!actual) return false
	return (
		actual.fileName === exp.fileName &&
		actual.resolution === exp.resolution &&
		actual.format === exp.format &&
		actual.volume === exp.volume &&
		actual.muted === exp.muted &&
		actual.keepFullAudioTail === exp.keepFullAudioTail
	)
}

const GENERATE_TERMINAL_SUCCESS = 'completed'
const GENERATE_TERMINAL_FAILURE = new Set(['error', 'failed'])
/** 已在执行中/等待外部处理 ⇒ 不重复派发（幂等，FR-B12）。 */
const GENERATE_INFLIGHT = new Set(['generating', 'fallback_pending'])

/**
 * ⭐ 恢复次数的**唯一口径**（恢复事实写在既有 `detail` 字段里 ⇒ 零新字段）。
 *
 * ⚠️ 格式必须写死（`resume#N`），不得用自由文本猜测 ⇒ 解析失败即视为 0 次。
 */
const RESUME_COUNT_PREFIX = 'resume#'
const RESUME_MAX_COUNT = 3

/**
 * 从既有 `detail` 字段解析恢复次数（缺失/不可解析 ⇒ 0，禁造数）。
 *
 * ⚠️ 只读**失败步**的 detail：恢复计数写在被恢复的那一步上，
 * 读其他步 ⇒ 可能取到无关的 `resume#N` 文本（口径漂移）。
 */
export function deliveryResumeCount(exec: DeliveryExecution): number {
	const failedStep = exec.steps.find((s) => s.status === 'failed')
	const detail = failedStep?.detail
	if (!detail) return 0
	const idx = detail.indexOf(RESUME_COUNT_PREFIX)
	if (idx < 0) return 0
	const raw = detail.slice(idx + RESUME_COUNT_PREFIX.length).split(/[\s,;]/)[0]
	const n = Number.parseInt(raw, 10)
	if (Number.isInteger(n) && n >= 0) return n
	return 0
}

/**
 * ⭐ 生成步「全齐 completed」的唯一口径（R2 与 generate 步判定**必须同源**）。
 *
 * ⚠️ 为什么必须同源：恢复（R2）保证「恢复时不产生新生成」，
 * 而 generate 步的「全齐 completed 才 done」保证「恢复后立即判定完成」。
 * 两者若各写一份 ⇒ 口径漂移 ⇒ 可能在恢复后派发出新的付费生成（越界）。
 */
export function allClipsCompleted(plan: DeliveryPlan, nodeStatuses: Record<string, string>): boolean {
	const ids = plan.clips.map((c) => c.nodeId)
	if (ids.length === 0) return false
	// ⚠️ 缺 nodeId ⇒ 不可判定 ⇒ 不算完成（不造节点、不猜）
	if (ids.some((id) => !id)) return false
	return ids.every((id) => nodeStatuses[id as string] === GENERATE_TERMINAL_SUCCESS)
}

/**
 * 主决策：第一个 `pending`/`running` 的步骤决定当前动作。
 *
 * ⭐ 每步都可被重复 tick：判定必须是**幂等**的（已 done 的步骤被跳过，
 * 同一动作重复触发不产生新副作用），具体防重语义见 §2.3。
 */
export function decideRunnerStep(input: RunnerInput): RunnerDecision {
	const { plan, execution, nodeStatuses, draft, authorizedNodeIds } = input
	if (execution.state !== 'running') return { kind: 'noop' }

	const step = execution.steps.find((s) => s.status === 'pending' || s.status === 'running')
	if (!step) return { kind: 'noop' }

	switch (step.key) {
		case 'generate': {
			const nodeIds = plan.clips.map((c) => c.nodeId)
			// 不造节点：缺 id ⇒ 立刻失败（不猜、不新建）
			if (nodeIds.some((id) => !id)) {
				return { kind: 'advance', step: 'generate', status: 'failed', detail: '缺少镜头节点 id' }
			}
			const ids = nodeIds as string[]
			const statuses = ids.map((id) => nodeStatuses[id])
			// 任一失败 ⇒ 整步失败（fail-closed）
			const failedId = ids.find((_, i) => GENERATE_TERMINAL_FAILURE.has(statuses[i]))
			if (failedId) {
				return {
					kind: 'advance',
					step: 'generate',
					status: 'failed',
					detail: `镜头节点生成失败:${failedId}`,
				}
			}
			// ⭐ 全齐 completed 才算 done（可变量传导锁：任一 completed 不算）
			// ⚠️ 口径与恢复判定（R2）**同源**（`allClipsCompleted`）——
			//   两处各写一份 ⇒ 口径漂移 ⇒ 可能在恢复后派发出新的付费生成（越界）。
			if (allClipsCompleted(plan, nodeStatuses)) {
				return { kind: 'advance', step: 'generate', status: 'done' }
			}
			// 未启动 + 在授权范围内 ⇒ 派发（fallback_pending/generating 已在途，跳过）
			const pending = ids.filter(
				(id, i) =>
					!GENERATE_INFLIGHT.has(statuses[i]) &&
					statuses[i] !== GENERATE_TERMINAL_SUCCESS &&
					authorizedNodeIds.includes(id),
			)
			if (pending.length === 0) return { kind: 'noop' }
			return { kind: 'dispatch', step: 'generate', action: { type: 'generate', nodeIds: pending } }
		}

		case 'timeline': {
			// 幂等：草稿已产出 ⇒ 跳过 create，转 export 写回（若还没写回）
			if (execution.draftNodeId) {
				if (draft && !exportMatches(plan.timeline.export, draft.exportSnapshot)) {
					return {
						kind: 'dispatch',
						step: 'timeline',
						action: { type: 'export_writeback', nodeId: execution.draftNodeId, export: plan.timeline.export },
					}
				}
				return { kind: 'advance', step: 'timeline', status: 'done' }
			}
			return { kind: 'dispatch', step: 'timeline', action: { type: 'timeline_create' } }
		}

		case 'trim': {
			if (!execution.draftNodeId) {
				return { kind: 'advance', step: 'trim', status: 'failed', detail: '草稿节点缺失' }
			}
			return {
				kind: 'dispatch',
				step: 'trim',
				action: { type: 'trim', nodeId: execution.draftNodeId, ops: timelineTrimOps(plan) },
			}
		}

		case 'render': {
			if (!execution.draftNodeId) {
				return { kind: 'advance', step: 'render', status: 'failed', detail: '草稿节点缺失' }
			}
			const st = draft?.status
			if (st === GENERATE_TERMINAL_SUCCESS) return { kind: 'advance', step: 'render', status: 'done' }
			if (st === 'failed' || st === 'error') {
				return { kind: 'advance', step: 'render', status: 'failed', detail: `渲染失败:${execution.draftNodeId}` }
			}
			// ⭐ 防重：已有 queued/generating 记录 ⇒ 不再 render()（AC-B13）
			if (draft?.renderQueued) return { kind: 'noop' }
			// render 前置：必须先 propose-render 置 proposalKind（渲染端点不会自动 propose）
			if (draft && (draft.status !== 'pending_confirm' || draft.proposalKind !== 'video_timeline_render')) {
				return { kind: 'dispatch', step: 'render', action: { type: 'render_propose', nodeId: execution.draftNodeId } }
			}
			return { kind: 'dispatch', step: 'render', action: { type: 'render', nodeId: execution.draftNodeId } }
		}
	}
}

/**
 * 恢复判定：`needs_repair` 事务能否复活。
 *
 * ⭐ 采纳 A1（缺陷单 2026-12-12 §6.2）：**只恢复「失败原因已被外部消除」的步**——
 * 失败步的失败原因在画布事实里已不复存在（如镜头节点已被用户重试成功 ⇒ `completed`）
 * ⇒ 恢复时**视频已存在** ⇒ 恢复本身**不产生任何新的付费生成**，也不越过用户确认边界。
 *
 * ⭐ 与 `decideRunnerStep` 的分工：
 * - `decideRunnerStep` 决定「下一步做什么」（只认 `running`）⇒ **不放松任何执行语义**；
 * - 本函数只决定「事务能不能复活」⇒ **不携带任何派发动作**（禁造动作）。
 *
 * 判据（对应规格 R1..R7）：
 * - R1：仅 `needs_repair` 且失败步为 `generate`（其他步的失败原因不可由画布事实判定）；
 * - R2：恢复条件 = **全部** clip 已 `completed`（与 generate 步同口径 `allClipsCompleted`）；
 * - R3：clip 仍 failed 但可重新派发时**不**恢复（那属自动重试，归 A2，需预算上界）；
 * - R4：计划指纹必须一致（`plan_changed` ⇒ 关键字段变更须重新确认）；
 * - R5：恢复次数有界（上限 3，超出 ⇒ 保持 `needs_repair`，防无限恢复循环）；
 * - R6：不可判定的失败（缺 nodeId / 非 generate 步）不恢复；
 * - R7：恢复事实由 `resumeDeliveryExecution` 落进既有 `detail` 字段。
 */
export function decideRunnerResume(input: RunnerResumeInput): RunnerResumeDecision {
	const { plan, execution, nodeStatuses, currentPlanDigest } = input

	// R1：只处理 needs_repair；已 running / completed ⇒ 不恢复（幂等：恢复后再次判定即 noop）
	if (execution.state !== 'needs_repair') return { kind: 'noop' }

	// R1：失败步必须是 generate（timeline/render 的失败原因不可由画布事实判定 ⇒ 交回用户）
	const failedStep = execution.steps.find((s) => s.status === 'failed')
	if (!failedStep || failedStep.key !== 'generate') return { kind: 'noop' }

	// R4：计划指纹守卫（关键字段变更必须重新确认，FR-B3）
	if (!deliveryExecutionPlanMatches(execution, currentPlanDigest)) return { kind: 'noop' }

	// R5：恢复次数上界（防无限恢复循环）
	if (deliveryResumeCount(execution) >= RESUME_MAX_COUNT) return { kind: 'noop' }

	// R2 + R6：恢复条件 = 全部 clip 已 completed（缺 nodeId ⇒ 不可判定 ⇒ 不恢复）
	// ⚠️ 与 `decideRunnerStep` 的 generate 步判定**同源**（`allClipsCompleted`）。
	if (!allClipsCompleted(plan, nodeStatuses)) return { kind: 'noop' }

	return { kind: 'resume' }
}
