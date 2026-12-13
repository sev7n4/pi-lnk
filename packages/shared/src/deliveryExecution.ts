/**
 * 交付执行事务（Delivery Execution）——「以计划驱动执行」的状态机纯逻辑。
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2 / FR-B1..FR-B8。
 * 父计划：2026-12-10-one-confirm-video-chain.md §2 阶段 A / A4。
 *
 * ⭐ 为什么是「服务端以计划驱动」而不是「模型自己按计划走」：
 * 现状是 `propose_generation → run_video_generation → video_timeline_create →
 * video_timeline_edit → propose-render → render` 每一步都由**模型自由发起**
 * ⇒ 「用户确认的到底是什么」「执行是否按确认走」都**无法机械判定**（FR-2 §4.2 的实质失败）。
 * ⇒ 本模块把「下一步该做什么」变成**由计划推导**的纯函数，服务端据此推进。
 *
 * ⭐ 口径纪律：
 * - **禁造数**：本文件不生成任何业务数值；缺失的耗时/成本一律 `undefined`，不填 0。
 * - **fail-closed**：计划缺失/非法 ⇒ 上层不得建事务（本模块只接受已校验的 `DeliveryPlan`）。
 * - **不重试**：任一步失败 ⇒ `needs_repair`。**自愈阶梯归交付物 3**
 *   （父计划 §5：本交付物只负责产出结构化失败事实，不私写重试逻辑）。
 */
import type { DeliveryPlan } from './deliveryPlan'
// ⭐ 类型-only 循环导入（`deliveryRepair.ts` 也 import 本文件的类型）⇒ 运行期无环，TS 正常。
import type { RepairHandoff } from './deliveryRepair'

/** 事务状态：执行中 / 已完成 / 需修复。 */
/**
 * 事务状态。
 *
 * ⭐ `awaiting_user`（A2 / 交付物 3，2026-12-12 拍板 D-c1）：**交回待用户**态。
 * 交回时事务必须离开 `needs_repair` ⇒ 否则 tick 每 5 秒把它当「待自动修复」
 * 再跑一轮 ⇒ 空转 + 白耗重试计数 + 提前触上界 ⇒ 交回形同虚设。
 * 该态**仍属活跃集合**（`isActiveDeliveryExecution`）⇒ 用户选完后同一 tick 继续推进。
 */
export type DeliveryExecutionState = 'running' | 'completed' | 'needs_repair' | 'awaiting_user'

/** 事务步骤键。 */
export type DeliveryExecutionStepKey = 'generate' | 'timeline' | 'trim' | 'render'

/** 单步状态。 */
export type DeliveryExecutionStepStatus = 'pending' | 'running' | 'done' | 'failed'

export interface DeliveryExecutionStep {
	key: DeliveryExecutionStepKey
	status: DeliveryExecutionStepStatus
	/** 机器可读的补充说明（如「计划已变更」「缺少节点 id」）。可选——缺失不填 0。 */
	detail?: string
}

export interface DeliveryExecution {
	/** 事务 id（由计划指纹 + 会话确定性推导 ⇒ 同计划同会话天然幂等）。 */
	id: string
	/** 建事务时的计划指纹；推进前必须比对（AC6 / FR-B3）。 */
	planDigest: string
	state: DeliveryExecutionState
	steps: DeliveryExecutionStep[]
	/**
	 * A4b-2：`timeline` 步产出的草稿节点 id（后续 trim/render 步的锚点）。
	 *
	 * ⚠️ 草稿 id 是 `VideoTimelineService.create` 在运行时生成的 `vt_<uuid>`
	 * ⇒ 计划里不可能预置 ⇒ 只能在事务里记事实（禁造数）。
	 */
	draftNodeId?: string
	/**
	 * ⭐⭐ **A2-2：结构化交回件**（交回用户时落库，供前端渲染「修复项卡片」）。
	 *
	 * ⚠️ 为什么挂在事务上而不是新建节点字段：
	 * - 交回件是**事务状态的一部分**（「现在等用户决定什么」）⇒ 与 `state` 同生命周期；
	 * - 画布数据是 JSON ⇒ **零 migration**、零新表、零新接口；
	 * - 前端（A2-3）只需读 `node.data.deliveryExecution.handoff` ⇒ **单一读取点**。
	 *
	 * ⚠️ **生命周期**：只在 `awaiting_user` 态存在 ⇒ 事务被重新修复（回 `running`）时必须清除
	 * ⇒ 否则前端会同时看到「正在自动修复」和一张过期的修复卡片（**两个真相源**）。
	 */
	handoff?: RepairHandoff
	/**
	 * ⭐⭐ **进入交回态的时刻**（ISO）：G-3「交回件超时兜底」的计时起点。
	 *
	 * ⚠️ **为什么需要独立字段**（而不是复用 `updatedAt`）：`updatedAt` 是「事务任意写入的时刻」，
	 * 语义宽泛 ⇒ 任何一次写入都会把它推后 ⇒ 用它计时等于「每次写入就重新开始等」，
	 * 口径会随写入路径漂移 ⇒ 不可作为判据。
	 * ⇒ 本字段**只在交回时写一次**、在重新武装时清除 ⇒ 语义单一、口径稳定。
	 *
	 * ⚠️ **生命周期**：只在 `awaiting_user` 态存在（与 `handoff` 同生命周期）
	 * ⇒ 存量事务（无此字段）⇒ 计时起点回落 `updatedAt`（见 `handoffElapsedMs`）。
	 */
	handoffAt?: string
	createdAt: string
	updatedAt: string
}

/**
 * 由计划推导步骤序列（AC-B1）。
 *
 * ⭐ **步骤集合完全由计划决定**，不接受外部传入 ⇒
 * 调用方无法塞入「计划外步骤」，模型也无法插队（AC-B2）。
 *
 * 推导规则：
 * - `generate`：计划有 clip（成片必有 clip）⇒ 一步；
 * - `timeline`：计划有 `timeline.sourceNodeIds` ⇒ 一步；
 * - `trim`：**仅当** `timeline.trims` 非空 ⇒ 一步
 *   （空 trims 表示「按真实视频时长」，此时没有独立的裁剪动作 ⇒ 不造一步）；
 * - `render`：计划有 `timeline.export` ⇒ 一步。
 */
export function deliveryExecutionSteps(plan: DeliveryPlan): DeliveryExecutionStep[] {
	const steps: DeliveryExecutionStep[] = []
	if (plan.clips.length > 0) steps.push({ key: 'generate', status: 'pending' })
	if (plan.timeline.sourceNodeIds.length > 0) steps.push({ key: 'timeline', status: 'pending' })
	if ((plan.timeline.trims ?? []).length > 0) steps.push({ key: 'trim', status: 'pending' })
	steps.push({ key: 'render', status: 'pending' })
	return steps
}

/**
 * 事务 id（确定性 ⇒ 幂等）。
 *
 * ⚠️ 为什么不用随机 id：随机 id 会让「同一节点重复收到确认」产生**第二个事务**
 * ⇒ 两个事务并行推进同一步 ⇒ 重复生成/重复渲染（成本事故）。
 * ⇒ 确定性 id 让重复启动**复用**既有事务（FR-B8 / AC-B8）。
 */
export function deliveryExecutionId(planDigest: string, sessionId: string): string {
	return `dexec:${sessionId}:${planDigest}`
}

/** 建事务：状态 `running`，步骤全 `pending`。 */
export function startDeliveryExecution(
	plan: DeliveryPlan,
	planDigest: string,
	now: string,
	sessionId: string,
): DeliveryExecution {
	return {
		id: deliveryExecutionId(planDigest, sessionId),
		planDigest,
		state: 'running',
		steps: deliveryExecutionSteps(plan),
		createdAt: now,
		updatedAt: now,
	}
}

/**
 * 推进/标记某一步。
 *
 * ⭐ **单调性**：状态只能 `pending → running → done|failed`，
 * 已 `done`/`failed` 的步骤**不得**被改回 `pending`/`running`
 * ⇒ 重复调用是幂等的，不会把已完成的步骤打回去（FR-B8）。
 */
export function advanceDeliveryExecution(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	status: DeliveryExecutionStepStatus,
	detail?: string,
	now?: string,
): DeliveryExecution {
	const idx = exec.steps.findIndex((s) => s.key === key)
	if (idx < 0) return exec
	const current = exec.steps[idx]
	if (current.status === 'done' || current.status === 'failed') return exec
	const next: DeliveryExecutionStep = { key, status }
	if (detail !== undefined) next.detail = detail
	// ⭐⭐ **未显式传 detail 时必须保留既有 detail**（P0 修复，2026-12-12 生产取证）。
	//
	// ⚠️⚠️ **为什么这是 P0**：单调推进只该改 `status`，**不该顺手抹掉 step 里已记录的事实**
	//   （`resume#N`（A1 恢复计数）/ `repair#N`（A2 自愈计数）/ `repairAt=`（自动修复起点））。
	//   旧实现整体替换 step ⇒ 这些标记在**下一次失败**时被整体丢弃 ⇒
	//   `failDeliveryExecution` 的「标记合并」逻辑（在**新** detail 上找旧标记）合了个空 ⇒
	//   `deliveryRepairCount` 恒为 0 ⇒ `REPAIR_MAX_COUNT` / `REPAIR_MAX_TOTAL_MS` **永不触发**
	//   ⇒ 生产实证：事务在 `running ↔ needs_repair` 之间**无限震荡**（每 5s 一轮），
	//     `repair#` 恒为 1、`repairAt=` 每次被刷新 ⇒ 时长上界同样失效
	//     ⇒ render 步将变成**无界付费渲染**（成本事故），且交回永不发生（用户永远看不到提示）。
	//   ⇒ 本函数是「标记存活」的**唯一守门人**：保留既有 detail 是它的职责，不是例外。
	else if (current.detail !== undefined) next.detail = current.detail
	const steps = exec.steps.slice()
	steps[idx] = next
	return { ...exec, steps, updatedAt: now ?? exec.updatedAt }
}

/**
 * 全部步骤完成 ⇒ `completed`。
 *
 * ⚠️ **仍有未完成步骤时不得置 completed**（变异自检④）：
 * 否则「生成还没好」也会被报成「成片完成」⇒ 用户看到假完成（禁造数）。
 */
export function completeDeliveryExecution(exec: DeliveryExecution, now?: string): DeliveryExecution {
	const allDone = exec.steps.length > 0 && exec.steps.every((s) => s.status === 'done')
	if (!allDone) return exec
	return { ...exec, state: 'completed', updatedAt: now ?? exec.updatedAt }
}

/**
 * 任一步失败 ⇒ `needs_repair`。
 *
 * ⚠️ **不重试、不降级**（归交付物 3）。此处只置态并记事实。
 *
 * ⚠️ **恢复计数必须留存**：再次失败时 `detail` 会被新原因覆盖，
 * 若连同 `resume#N` 一起抹掉 ⇒ 恢复次数上界（R5）失效 ⇒ 可能无限恢复循环。
 * ⇒ 这里把上一轮的 `resume#N` 标记**合并**进新 detail（不动失败原因本身）。
 */
export function failDeliveryExecution(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	detail?: string,
	now?: string,
): DeliveryExecution {
	const idx = exec.steps.findIndex((s) => s.key === key)
	const steps = exec.steps.slice()
	if (idx >= 0) {
		const previous = exec.steps[idx].detail ?? ''
		// ⚠️ 计数标记必须**合并**而非覆盖：
		// 恢复计数 `resume#N`（A1）与自愈计数 `repair#N`（A2）都写在这一字段里，
		// 若失败时被新 detail 覆盖 ⇒ 计数归零 ⇒ 上界失效 ⇒ 可能无限恢复/自愈循环。
		// ⚠️⚠️ **时间戳标记 `repairAt=` 同样必须保留**（D-R4，2026-12-12）：
		// 它是「累计自动修复时长」的起点（`autoElapsedMs = now - 首个 repairAt`）
		// ⇒ 被覆盖 ⇒ 起点重置 ⇒ `autoElapsedMs` 恒为 0 ⇒ **总时长上界永不触发**
		// ⇒ 与「计数归零」是同一类失效（防线被静默抹平）。
		const markers = previous.match(/(?:resume|repair)#\d+|repairAt=\S+/g) ?? []
		const incoming = detail ?? ''
		const kept = markers.filter((m) => !incoming.includes(m))
		const merged = kept.length > 0 ? [incoming, ...kept].join(' ').trim() : detail
		const next: DeliveryExecutionStep = { key, status: 'failed' }
		if (merged !== undefined) next.detail = merged
		steps[idx] = next
	}
	return { ...exec, state: 'needs_repair', steps, updatedAt: now ?? exec.updatedAt }
}

/**
 * 计划指纹比对（FR-B3 / AC-B3）。
 *
 * 不一致 ⇒ 计划已被改写 ⇒ **不得继续执行**（关键字段变更必须重新确认）。
 */
export function deliveryExecutionPlanMatches(exec: DeliveryExecution, currentDigest: string): boolean {
	return exec.planDigest === currentDigest
}

/**
 * ⭐⭐ **恢复转移：本模块唯一打破步骤单调性的入口**（缺陷单 2026-12-12 §6.2 / A1）。
 *
 * ⚠️⚠️ 为什么它必须存在：
 * `advanceDeliveryExecution` 的单调性（`pending → running → done|failed`）是**正确性基石**
 * ——它保证「已完成的步骤不会被回退」「失败不会被静默抹平」。
 * 但 `needs_repair` 事务在**失败原因已被外部消除**（用户重试成功）后需要复活，
 * 而 `advance()` 无法把 `failed` 步改回 ⇒ 必须有一个**显式**的例外入口。
 *
 * ⭐ 这个例外的**唯一**守卫（全部在此函数内，不散落）：
 * 1. 事务必须处于 `needs_repair`（⇒ 幂等：已 running 的事务不再恢复）；
 * 2. 目标步必须存在且当前为 `failed`（⇒ 已 done/pending 的步拒绝）；
 * 3. 恢复次数必须未达上界（⇒ 防无限恢复循环，由调用方的判定层保证）。
 *
 * ⭐ 恢复后该步被重置为 **`pending`**（不是 `running`）：
 * `decideRunnerStep` 会取第一个 `pending`/`running` 的步 ⇒ 置 pending 后由**既有逻辑**
 * 重新判定该步（此时全部 clip 已 completed ⇒ 直接判 done，**不派发生成**）。
 * 若置为 `running` ⇒ 一旦判定条件有偏差就可能派发出新的付费生成（越界）。
 *
 * ⚠️ **零新字段**：恢复事实写在**既有** `DeliveryExecutionStep.detail` 字段里
 * （`resume#N` 固定前缀）⇒ 不新增字段、不做 migration。
 */
export function resumeDeliveryExecution(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	now?: string,
): DeliveryExecution {
	// 守卫 1：只恢复 needs_repair 事务
	if (exec.state !== 'needs_repair') return exec
	const idx = exec.steps.findIndex((s) => s.key === key)
	// 守卫 2：目标步必须存在且为 failed（已 done/pending 的步拒绝 ⇒ 不打回已完成）
	if (idx < 0) return exec
	const current = exec.steps[idx]
	if (current.status !== 'failed') return exec

	const stamp = now ?? exec.updatedAt
	const steps = exec.steps.slice()
	const priorDetail = current.detail ?? ''
	// 恢复次数：写在既有 detail 字段（格式固定，禁自由文本猜测）
	const prevMatch = /resume#(\d+)/.exec(priorDetail)
	const count = (prevMatch ? Number.parseInt(prevMatch[1], 10) : 0) + 1
	const reason = priorDetail.includes('resume#')
		? priorDetail.replace(/resume#\d+/, `resume#${count}`)
		: `${priorDetail ? `${priorDetail} ` : ''}resume#${count}`
	steps[idx] = { key, status: 'pending', detail: reason }
	return { ...exec, state: 'running', steps, updatedAt: stamp }
}
