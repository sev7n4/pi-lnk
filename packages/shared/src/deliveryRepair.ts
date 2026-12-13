/**
 * A2（交付物 3）· 交付事务失败自愈阶梯 —— **纯函数层**。
 *
 * 规格：docs/superpowers/specs/2026-12-12-delivery-repair-ladder-design.md §5 / §6
 *
 * ⭐ 本层只回答四个问题，**不执行任何动作**：
 *   1. 该不该自动修？（`repairPolicy` 语义）
 *   2. 修哪个动作？（动作清单分类：幂等 / 新增付费 / 是否改变交付语义）
 *   3. 还能不能修？（三重上界：次数 / 时长 / 成本）
 *   4. 修不了的话怎么交回？（结构化交回件 + 代价标注）
 *
 * ⚠️ 动作的**真实执行**（重置草稿状态、真排 render、真写画布）属 A2-2 服务端执行器。
 * 本层**不造数**：所有前置条件都要求**正向证据**（例如「草稿已重置」必须显式给出
 * `reentryReady.reset_draft_status === true`），缺失一律按「未就绪」处理。
 */
import type { DeliveryExecution, DeliveryExecutionState, DeliveryExecutionStepKey, DeliveryExecutionStepStatus } from './deliveryExecution'
import type { DeliveryPlan, DeliveryRepairPolicy } from './deliveryPlan'
import type { ErrorCode } from './generationDiagnostics'

/** 候选修复动作的种类（规格 §5.3 穷举表，新增动作必须先在 `REPAIR_ACTIONS` 登记）。 */
export type RepairActionKind =
	| 'retry_render'
	| 'retry_export_writeback'
	| 'retry_timeline_create'
	| 'retry_trim'
	| 'resubmit_generate'
	| 'degrade_spec'
	| 'degrade_content'

/** 重入前置条件（动作要能重入，外部必须先把状态备好）。 */
export type RepairReentry = 'reset_draft_status' | 'none'

export interface RepairActionSpec {
	kind: RepairActionKind
	label: string
	/** 幂等锚点：同一个锚点重复触发必须不产生新的副作用。 */
	idempotencyKey: string
	/** 幂等？否 ⇒ 只能交回用户点击。 */
	idempotent: boolean
	/** 是否新增付费？真 ⇒ 只能交回用户点击。 */
	addsPayment: boolean
	/** 是否改变交付语义（D-2 内容降级 = 真）？真 ⇒ 只能交回用户点击。 */
	altersSemantics: boolean
	/** 重入前置条件。 */
	reentry: RepairReentry
	/** 自动路径是否可执行（= 幂等 + 零付费 + 不改交付语义）。 */
	autoEligible: boolean
	/** 代价标注：预计耗时（交回件展示用）。 */
	estimatedDuration: string
	/** 代价标注：预期产物（交回件展示用）。 */
	expectedArtifact: string
	/** 代价标注：复用通路。 */
	reusePath: string
}

/**
 * ⭐ **动作清单是穷举的**（规格 §5.3 判据纪律）。
 *
 * 新增动作必须先在此登记并回答「幂等吗 / 新增付费吗 / 改变交付语义吗 / 重入前置是什么」——
 * 回答不了 ⇒ 不许进自动路径。
 */
export const REPAIR_ACTIONS: readonly RepairActionSpec[] = Object.freeze([
	{
		kind: 'retry_render',
		label: '重试渲染',
		idempotencyKey: 'draftNodeId + renderQueued',
		idempotent: true,
		addsPayment: false,
		altersSemantics: false,
		reentry: 'reset_draft_status',
		autoEligible: true,
		estimatedDuration: '秒级',
		expectedArtifact: '成片 mp4',
		reusePath: '执行器内部',
	},
	{
		kind: 'retry_timeline_create',
		label: '重试创建时间线草稿',
		idempotencyKey: 'draftNodeId 存在性',
		idempotent: true,
		addsPayment: false,
		altersSemantics: false,
		reentry: 'none',
		autoEligible: true,
		estimatedDuration: '秒级',
		expectedArtifact: '时间线草稿节点',
		reusePath: '执行器内部',
	},
	{
		kind: 'retry_export_writeback',
		label: '重试导出参数写回',
		idempotencyKey: 'planDigest + 同参数 edit',
		idempotent: true,
		addsPayment: false,
		altersSemantics: false,
		reentry: 'none',
		autoEligible: true,
		estimatedDuration: '秒级',
		expectedArtifact: '导出参数已写回草稿节点',
		reusePath: '执行器内部',
	},
	{
		kind: 'retry_trim',
		label: '重试裁剪',
		idempotencyKey: '同参数 edit',
		idempotent: true,
		addsPayment: false,
		altersSemantics: false,
		reentry: 'none',
		autoEligible: true,
		estimatedDuration: '秒级',
		expectedArtifact: '裁剪后的时间线',
		reusePath: '执行器内部',
	},
	{
		kind: 'resubmit_generate',
		label: '重试生成',
		idempotencyKey: '（无：付费动作不可自动）',
		idempotent: false,
		addsPayment: true,
		altersSemantics: false,
		reentry: 'none',
		autoEligible: false,
		estimatedDuration: '分钟级',
		expectedArtifact: '重新生成并续跑全链',
		reusePath: '既有 retryNodeGeneration',
	},
	{
		kind: 'degrade_spec',
		label: '规格降级（分辨率 / 码率 / 音量）',
		idempotencyKey: 'planDigest + export',
		idempotent: true,
		addsPayment: false,
		altersSemantics: false,
		reentry: 'none',
		autoEligible: true,
		estimatedDuration: '秒级',
		expectedArtifact: '降级成片（带降级标注）',
		reusePath: '执行器内部',
	},
	{
		kind: 'degrade_content',
		label: '按已有素材降级出片',
		idempotencyKey: 'planDigest + 降级集合',
		idempotent: true,
		addsPayment: false,
		altersSemantics: true,
		reentry: 'none',
		autoEligible: false,
		estimatedDuration: '秒级',
		expectedArtifact: '降级成片（内容有缺口，带降级标注）',
		reusePath: '执行器内部',
	},
])

/** 三重上界（规格 §5.4）。次数与 A1 的 `resume#N` **互不计数**。 */
export const REPAIR_MAX_COUNT = 3
export const REPAIR_MAX_TOTAL_MS = 10 * 60 * 1000
export const REPAIR_MAX_SINGLE_MS = 3 * 60 * 1000

/** 自愈计数前缀（写在既有 `detail` 字段 ⇒ 零新字段）。 */
const REPAIR_COUNT_PREFIX = 'repair#'

/**
 * 自愈重试次数（**事务级**：所有步的 `repair#N` 之和）。
 *
 * ⚠️ 为什么是「所有步之和」而不是「只读失败步」：
 * 次数上界是**事务级**的（§5.4「自动重试次数 < 3」）——
 * render 修过 2 次后失败转 timeline 步，timeline 的第 1 次自愈应当是**第 3 次**，
 * 若按步各自计数就会放行第 4、5 次 ⇒ 上界失效。
 * 且修复后该步已重置为 `pending`（不再是 failed）⇒ 只读失败步会把计数读丢。
 *
 * ⚠️ 只认 `repair#` 前缀 ⇒ A1 的 `resume#N` 绝不会被算进来（AC-C10）。
 */
export function deliveryRepairCount(exec: DeliveryExecution): number {
	let total = 0
	for (const step of exec.steps) {
		const detail = step.detail
		if (!detail) continue
		const re = new RegExp(`${REPAIR_COUNT_PREFIX}(\\d+)`, 'g')
		let m: RegExpExecArray | null
		while ((m = re.exec(detail)) !== null) {
			const n = Number.parseInt(m[1]!, 10)
			if (Number.isInteger(n) && n >= 0) total += n
		}
	}
	return total
}

/**
 * 事务是否仍受管辖（活跃集合）。
 *
 * ⭐ `awaiting_user` **必须**留在活跃集合：交回后事务若被摘除，
 * 用户选完没人推进 ⇒ 交回形同虚设（AC-C18）。
 */
export function isActiveDeliveryExecution(exec: DeliveryExecution): boolean {
	return exec.state === 'running' || exec.state === 'needs_repair' || exec.state === 'awaiting_user'
}

/* ------------------------------------------------------------------------- *
 * G-3：交回件超时兜底（**口径唯一**，下沉到 shared ⇒ 执行层不建第二份判定）
 * ------------------------------------------------------------------------- */

/**
 * ⭐ **交回件默认超时时长**：24 小时。
 *
 * ⚠️ **为什么是「停扫」而不是「终止」**（2026-12-13 用户拍板）：
 * 超时只让驱动**不再对这个事务做无谓的 tick**（每 5 秒一次 canvas 读取 + 守卫判定），
 * ⛔ **不改变事务状态**、⛔ **不撤销交回件**、⛔ **不摘出活跃集合** ⇒
 *   · 用户的修复项卡片**仍然显示、仍然可点**（卡片读画布 SSOT 的 `handoff` 字段）；
 *   · 用户点选后事务回 `running` ⇒ 因**从未被摘出活跃集合** ⇒
 *     下一个 tick（≤5s）即被推进 ⇒ **零「点了没反应」窗口**
 *     （若改为「超时即摘出集合」，则要等 `RECOVER_EVERY_TICKS=12`（60s）的恢复扫描
 *      才能重新纳入 ⇒ 直接违反 A2-3 的核心口径）。
 *
 * ⭐ 可配置：`DELIVERY_HANDOFF_TIMEOUT_MS`（部署侧 env）；非正数 ⇒ 回落本默认。
 */
export const DEFAULT_HANDOFF_TIMEOUT_MS = 24 * 60 * 60 * 1000

/**
 * 交回已等待的毫秒数；**非 `awaiting_user` 态 ⇒ `null`**（不在等用户 ⇒ 无从计时）。
 *
 * ⭐ 计时起点 = `handoffAt`（进入交回态的时刻）；**存量事务**（无 `handoffAt`）
 * ⇒ 回落 `updatedAt`（进入交回态时 `handoffDeliveryExecution` 会同步刷新它）。
 */
export function handoffElapsedMs(exec: DeliveryExecution, nowMs: number): number | null {
	if (exec.state !== 'awaiting_user') return null
	const started = exec.handoffAt ?? exec.updatedAt
	const startedMs = Date.parse(started)
	if (!Number.isFinite(startedMs)) return null
	return Math.max(0, nowMs - startedMs)
}

/**
 * 交回件是否已超时（到点仍未被用户处理）。
 *
 * ⭐ **只回答「还要不要继续空扫」**，不回答「事务该不该结束」——
 * 后者是产品语义（是否撤销交回件），本单**明确不做**（见 §2.2）。
 */
export function isHandoffExpired(
	exec: DeliveryExecution | undefined | null,
	nowMs: number,
	timeoutMs: number = DEFAULT_HANDOFF_TIMEOUT_MS,
): boolean {
	if (!exec) return false
	const elapsed = handoffElapsedMs(exec, nowMs)
	if (elapsed === null) return false
	const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_HANDOFF_TIMEOUT_MS
	return elapsed >= limit
}

/** 某一步对应的「重试类」候选动作（降级动作不在此列，它们不重试该步）。 */
export function repairActionsForStep(stepKey: DeliveryExecutionStepKey): RepairActionSpec[] {
	switch (stepKey) {
		case 'generate':
			return REPAIR_ACTIONS.filter((a) => a.kind === 'resubmit_generate')
		case 'timeline':
			return REPAIR_ACTIONS.filter((a) => a.kind === 'retry_timeline_create' || a.kind === 'retry_export_writeback')
		case 'trim':
			return REPAIR_ACTIONS.filter((a) => a.kind === 'retry_trim')
		case 'render':
			return REPAIR_ACTIONS.filter((a) => a.kind === 'retry_render')
		default:
			return []
	}
}

/** 交回件里的单个修复项（必带代价标注）。 */
export interface RepairOption {
	kind: RepairActionKind
	label: string
	/** 是否新增付费（用户点之前必须知道要花多少）。 */
	addsPayment: boolean
	/** 预计耗时。 */
	estimatedDuration: string
	/** 预期产物。 */
	expectedArtifact: string
	/** 复用通路（执行器内部 / 既有 retryNodeGeneration）。 */
	reusePath: string
}

/** 已自动尝试的事实（用户在交回前就发生过自动重试，必须知情）。 */
export interface AutoTriedFact {
	action: RepairActionKind
	attempt: number
	result: 'failed' | 'succeeded'
}

/** 结构化交回件（规格 §5.5 契约）。 */
export interface RepairHandoff {
	stepKey: DeliveryExecutionStepKey
	stepStatus: DeliveryExecutionStepStatus
	failureReason: string
	errorCode: ErrorCode
	/** 不得为空（空交回 ⇒ 用户无从下手）。 */
	repairOptions: RepairOption[]
	autoTried: AutoTriedFact[]
	degradedArtifact?: { note: string }
	/**
	 * ⭐⭐ **可替换的素材节点**（G-1「素材级重生成无通路」的零付费闭环）。
	 *
	 * ⚠️ **为什么是交回件的独立字段，而不是一个 `repairOption`**：
	 * `repairOptions` 是「**重新武装**（rearm）选项集」——点了会**推进事务**。
	 * 而「替换素材」是**前置动作**（用户先换素材，再点重试）⇒ 它不是 rearm 的一种
	 * ⇒ 混进 `repairOptions` 会让服务端白名单被迫为它开一个「不推进事务」的特例
	 * ⇒ 违反 A2-3 的「卡片只渲染服务端真能兑现的选项」纪律。
	 * ⇒ 独立字段：前端据此渲染「替换素材」入口，**替换本身零付费**。
	 *
	 * ⚠️ **口径**（判定层产出，服务端逐字段填 ⇒ 禁前端自造）：
	 * 只有「素材坏了」类场景才有意义 ⇒ **仅 `render` 步失败**时非空；
	 * 取值 = 计划里**进入时间线**且画布上真实存在的源节点 id（= 用户的 clip 素材）。
	 * 替换**不改** `nodeId` ⇒ 计划指纹不变 ⇒ 事务可继续推进。
	 */
	replaceableNodeIds?: string[]
}

export interface BuildRepairHandoffInput {
	stepKey: DeliveryExecutionStepKey
	stepStatus: DeliveryExecutionStepStatus
	failureReason: string
	errorCode: ErrorCode
	repairOptions: RepairOption[]
	autoTried: AutoTriedFact[]
	degradedArtifact?: { note: string }
	/** 见 `RepairHandoff.replaceableNodeIds`（G-1）。 */
	replaceableNodeIds?: string[]
}

export function buildRepairHandoff(input: BuildRepairHandoffInput): RepairHandoff {
	return {
		stepKey: input.stepKey,
		stepStatus: input.stepStatus,
		failureReason: input.failureReason,
		errorCode: input.errorCode,
		repairOptions: input.repairOptions.slice(),
		autoTried: input.autoTried.slice(),
		...(input.degradedArtifact ? { degradedArtifact: input.degradedArtifact } : {}),
		...(input.replaceableNodeIds && input.replaceableNodeIds.length > 0
			? { replaceableNodeIds: input.replaceableNodeIds.slice() }
			: {}),
	}
}

/** 动作规格 ⇒ 交回选项（逐字段搬运，不二次加工）。 */
function toRepairOption(action: RepairActionSpec): RepairOption {
	return {
		kind: action.kind,
		label: action.label,
		addsPayment: action.addsPayment,
		estimatedDuration: action.estimatedDuration,
		expectedArtifact: action.expectedArtifact,
		reusePath: action.reusePath,
	}
}

/**
 * 为失败步构造用户可选修复项（规格 §5.6）。
 *
 * ⭐⭐ **S-15 修复（2026-12-12 生产取证）：选项必须与失败步对齐**。
 *
 * ⚠️⚠️ **旧实现的缺陷**：对**所有**非 generate 步都塞 `retry_render`（+ 可选 degrade_content），
 *   而**执行器真能做的动作**是按步分化的（`repairActionsForStep`）：
 *   timeline → `retry_timeline_create` / `retry_export_writeback`；trim → `retry_trim`；
 *   render → `retry_render`；generate → `resubmit_generate`。
 *   ⇒ 旧实现会让「timeline 失败」的交回卡片给出「重试渲染」——**选项与可执行动作错配**
 *   ⇒ 用户点了没反应（正是 A2-3 要消灭的「悬挂」形态）。
 *
 * ⭐ **口径纪律**：本步候选**取自 `repairActionsForStep(stepKey)`**——与自动路径
 *   （`decideRepair` 第 7 步）**同一份动作清单** ⇒ 卡片上的每个选项 = 执行器真能做的事。
 *
 * ⭐ **跨步选项**（与本步无关，故单列）：
 *   - `degrade_content`（D-2 按已有素材降级出片）：改变交付语义 ⇒ 只能交回用户点选；
 *     仅当画布上存在其它可用素材时才有意义（`fallbackMaterialAvailable`）。
 *   - `resubmit_generate`（重试生成）：**新增付费** ⇒ 自动路径永不执行；
 *     人工点选时由**既有** `retryNodeGeneration` 通路兑现（禁新建重试通路）。
 */
export function buildRepairOptions(
	stepKey: DeliveryExecutionStepKey,
	input: { fallbackMaterialAvailable: boolean },
): RepairOption[] {
	const options: RepairOption[] = []
	// ① 本步的真实候选（付费项单独在 ③ 统一追加 —— 它的语义是跨步的「重跑全链」）
	for (const action of repairActionsForStep(stepKey)) {
		if (action.kind === 'resubmit_generate') continue
		options.push(toRepairOption(action))
	}
	// ② D-2 内容降级（跨步）：只在真有可用素材时出现
	if (input.fallbackMaterialAvailable) {
		const degradeContent = REPAIR_ACTIONS.find((a) => a.kind === 'degrade_content')!
		options.push(toRepairOption(degradeContent))
	}
	// ③ 付费项：重试生成（跨步）
	const resubmit = REPAIR_ACTIONS.find((a) => a.kind === 'resubmit_generate')!
	options.push(toRepairOption(resubmit))
	return options
}

/** 判定上下文（所有事实由调用方提供，本层不读环境、不造数）。 */
export interface RepairContext {
	exec: DeliveryExecution
	plan: DeliveryPlan
	policy: DeliveryRepairPolicy
	/** 当前计划指纹（与 `exec.planDigest` 不符 ⇒ 不得用旧计划执行）。 */
	currentPlanDigest: string
	/** 当前时间（ISO）——用于单次时长闸，禁真实等待。 */
	now: string
	/** 本事务累计自动修复时长（毫秒）。 */
	autoElapsedMs: number
	/** 本次自动动作的开始时间（毫秒闸）。 */
	singleActionStartedAt?: string
	/** 该步已有动作在跑（单飞锁）。 */
	stepInFlight: boolean
	/** render 是否已排队（幂等防重读侧锚点）。 */
	renderQueued: boolean
	/** 是否已有可用素材（D-2 内容降级可用性）。 */
	fallbackMaterialAvailable: boolean
	/** 可降的输出参数（D-1 规格降级）。 */
	degradableSpec?: { resolution?: string; note?: string } | null
	/**
	 * ⭐ **可替换的素材节点 id**（G-1）：由服务端**逐字段填入**（禁前端自造）。
	 * 只有 `render` 步失败且节点真实存在时非空（见 `RepairHandoff.replaceableNodeIds`）。
	 */
	replaceableNodeIds?: string[]
	/** 重入前置的**正向证据**（缺失 ⇒ 未就绪）。键 = 前置条件名。 */
	reentryReady?: Partial<Record<RepairReentry, boolean>>
	/** 已落库的草稿节点 id。 */
	draftNodeId?: string
	failureReason?: string
	errorCode?: ErrorCode
	autoTried?: AutoTriedFact[]
}

export type RepairDecision =
	| { kind: 'repair'; action: RepairActionSpec; stepKey: DeliveryExecutionStepKey; reason: string }
	| { kind: 'degrade'; action: RepairActionSpec; stepKey: DeliveryExecutionStepKey; degradedArtifact: { note: string }; reason: string }
	| { kind: 'handoff'; handoff: RepairHandoff; reason: string }
	| { kind: 'noop'; reason: string }

function parseMs(iso: string): number {
	const t = Date.parse(iso)
	return Number.isFinite(t) ? t : Number.NaN
}

/**
 * ⭐ 自愈判定（规格 §5.1 状态机 + §5.4 三重上界的可执行形式）。
 *
 * 判定顺序**不可倒置**（验收按图 1 逐条核对）：
 * 状态 → 指纹 → 失败步 → 策略 → 上界 → 单飞 → 动作 → 降级 → 交回。
 */
export function decideRepair(ctx: RepairContext): RepairDecision {
	// 1) 只有 needs_repair 事务才需要自愈。
	//    ⚠️ `awaiting_user` 也走这里 ⇒ 交回后不空转、不消耗计数（AC-C17）。
	if (ctx.exec.state !== 'needs_repair') {
		return { kind: 'noop', reason: 'state_not_needs_repair' }
	}
	// 2) 计划指纹不符 ⇒ 不得用旧计划执行（AC-C11）。
	if (ctx.exec.planDigest !== ctx.currentPlanDigest) {
		return { kind: 'noop', reason: 'plan_changed' }
	}
	// 3) 找失败步。
	const failedStep = ctx.exec.steps.find((s) => s.status === 'failed')
	if (!failedStep) {
		return { kind: 'noop', reason: 'no_failed_step' }
	}
	const stepKey = failedStep.key

	// 4) ask_only ⇒ 任何失败直接交回（AC-C2）。
	if (ctx.policy === 'ask_only') {
		return handoffDecision(ctx, stepKey, 'policy_ask_only')
	}

	// 5) 三重上界（任一条触发 ⇒ 停止自动路径并交回）。
	if (deliveryRepairCount(ctx.exec) >= REPAIR_MAX_COUNT) {
		return handoffDecision(ctx, stepKey, 'repair_count_exhausted')
	}
	if (ctx.autoElapsedMs >= REPAIR_MAX_TOTAL_MS) {
		return handoffDecision(ctx, stepKey, 'repair_time_exhausted')
	}
	if (ctx.singleActionStartedAt) {
		const started = parseMs(ctx.singleActionStartedAt)
		const now = parseMs(ctx.now)
		if (Number.isFinite(started) && Number.isFinite(now) && now - started >= REPAIR_MAX_SINGLE_MS) {
			return handoffDecision(ctx, stepKey, 'single_action_timeout')
		}
	}

	// 6) 单飞锁：同一 step 不得并发动作（AC-C12）。
	if (ctx.stepInFlight) {
		return { kind: 'noop', reason: 'step_in_flight' }
	}

	// 7) 选自动动作。
	const candidates = repairActionsForStep(stepKey).filter((a) => a.autoEligible)
	const ready = candidates.filter((a) => {
		// 7a) 重入前置必须已完成（正向证据；缺失 ⇒ 未就绪 ⇒ 不许重试，AC-C15）。
		// ⚠️ 键是**前置条件**（`a.reentry`）而非动作 kind —— 一个前置可能服务于多个动作。
		if (a.reentry !== 'none' && ctx.reentryReady?.[a.reentry] !== true) return false
		// 7b) render 幂等防重：已排队 ⇒ 不重复排（AC-C13）。
		if (a.kind === 'retry_render' && ctx.renderQueued) return false
		// 7c) timeline 条件幂等：草稿已落库 ⇒ 不得再创建（AC-C16）。
		if (a.kind === 'retry_timeline_create' && ctx.draftNodeId) return false
		// 7d) 反之：草稿未落库 ⇒ 无从写回，只能创建。
		if (a.kind === 'retry_export_writeback' && !ctx.draftNodeId) return false
		return true
	})

	if (ready.length > 0) {
		return { kind: 'repair', action: ready[0]!, stepKey, reason: 'auto_repair' }
	}

	// 8) 降级：D-1 规格降级可自动（不改变交付语义）；D-2 内容降级**永不自动**（AC-C20）。
	if (ctx.degradableSpec && ctx.degradableSpec.note) {
		const spec = REPAIR_ACTIONS.find((a) => a.kind === 'degrade_spec')!
		return {
			kind: 'degrade',
			action: spec,
			stepKey,
			degradedArtifact: { note: ctx.degradableSpec.note },
			reason: 'degrade_spec',
		}
	}

	// 9) 交回是**唯一出口**。
	return handoffDecision(ctx, stepKey, 'no_auto_action_available')
}

function handoffDecision(ctx: RepairContext, stepKey: DeliveryExecutionStepKey, reason: string): RepairDecision {
	const failedStep = ctx.exec.steps.find((s) => s.status === 'failed')
	const options = buildRepairOptions(stepKey, { fallbackMaterialAvailable: ctx.fallbackMaterialAvailable })
	const handoff = buildRepairHandoff({
		stepKey,
		stepStatus: failedStep?.status ?? 'failed',
		failureReason: ctx.failureReason ?? failedStep?.detail ?? '步骤执行失败',
		errorCode: ctx.errorCode ?? 'unknown',
		repairOptions: options,
		autoTried: ctx.autoTried ?? [],
		// ⭐ G-1：可替换素材节点（**只在 render 步**有意义 ⇒ 其它步一律不给）
		...(stepKey === 'render' && ctx.replaceableNodeIds && ctx.replaceableNodeIds.length > 0
			? { replaceableNodeIds: ctx.replaceableNodeIds }
			: {}),
	})
	return { kind: 'handoff', handoff, reason }
}

/**
 * ⭐⭐ 给失败步的 `detail` 追加 `repairAt=<ISO>`（**只追加一次** ⇒ 幂等）。
 *
 * ⚠️ 为什么幂等是硬要求：每次都追加 ⇒ 起点被刷新 ⇒ `autoElapsedMs` 恒为 0
 * ⇒ 总时长上界（`REPAIR_MAX_TOTAL_MS`）**永不触发**。
 *
 * ⭐ **为什么放在 shared（而不是服务层私有函数）**：
 * 服务层实现 + 测试替身各写一份 ⇒ 替身会与生产**漂移** ⇒
 * 「去掉幂等」这种变异**测不出来** ⇒ 判据假绿（本轮变异自检 M4 实证）。
 * ⇒ 纯函数下沉到 shared ⇒ 生产与替身**共用同一份** ⇒ 变异必红。
 */
export function ensureRepairAt(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	now: string,
): DeliveryExecution {
	const idx = exec.steps.findIndex((s) => s.key === key)
	if (idx < 0) return exec
	const current = exec.steps[idx]!
	const prior = current.detail ?? ''
	if (prior.includes('repairAt=')) return exec
	const steps = exec.steps.slice()
	steps[idx] = { ...current, detail: `${prior ? `${prior} ` : ''}repairAt=${now}` }
	return { ...exec, steps }
}

/**
 * ⭐⭐ **自愈恢复转移：本模块唯一打破步骤单调性的入口**（规格 §5.7）。
 *
 * ⚠️⚠️ **不复用 A1 的 `resumeDeliveryExecution`**：
 * A1 的入口语义是「外部原因消除 ⇒ **零动作**续跑」，已被生产真机验证；
 * A2 的入口是「内部主动发起修复动作」，守卫语义完全不同 ⇒ 必须独立入口，
 * 否则任一侧改动都可能破坏另一侧的已验证行为（变更面最小原则）。
 *
 * ⭐ 守卫（全部在此函数内，不散落）：
 * 1. 事务必须处于 `needs_repair`（幂等）；
 * 2. 目标步必须存在且当前为 `failed`（不打回已完成）；
 * 3. 次数上界由**调用方的判定层**保证（`decideRepair`），此处只负责计数与状态转移。
 *
 * ⭐ 恢复后该步重置为 `pending`（不是 `running`）：
 * 由既有 `decideRunnerStep` 重新判定，避免误派发。
 *
 * ⚠️ **零新字段**：自愈事实写在既有 `detail`（`repair#N` 前缀），
 * 且**保留** A1 的 `resume#N` ⇒ 两个计数互不污染（AC-C10）。
 */
export function repairDeliveryExecution(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	now?: string,
): DeliveryExecution {
	if (exec.state !== 'needs_repair') return exec
	const idx = exec.steps.findIndex((s) => s.key === key)
	if (idx < 0) return exec
	const current = exec.steps[idx]
	if (current.status !== 'failed') return exec

	const stamp = now ?? exec.updatedAt
	const steps = exec.steps.slice()
	const priorDetail = current.detail ?? ''
	const prevMatch = new RegExp(`${REPAIR_COUNT_PREFIX}(\\d+)`).exec(priorDetail)
	const count = (prevMatch ? Number.parseInt(prevMatch[1], 10) : 0) + 1
	// ⚠️ 保留既有 detail（含 A1 的 `resume#N`），只替换/追加 `repair#N`。
	const reason = priorDetail.includes(REPAIR_COUNT_PREFIX)
		? priorDetail.replace(new RegExp(`${REPAIR_COUNT_PREFIX}\\d+`), `${REPAIR_COUNT_PREFIX}${count}`)
		: `${priorDetail ? `${priorDetail} ` : ''}${REPAIR_COUNT_PREFIX}${count}`
	steps[idx] = { key, status: 'pending', detail: reason }
	// ⚠️⚠️ **必须清掉过期的交回件**（A2-2）：事务回到 `running` ⇒ 旧的 `handoff` 已失效
	// ⇒ 不清 ⇒ 前端会同时看到「正在自动修复」与一张过期的修复卡片 ⇒ **两个真相源**。
	const { handoff: _staleHandoff, ...rest } = exec
	return { ...rest, state: 'running', steps, updatedAt: stamp }
}

/**
 * ⭐ **交回转移**：`needs_repair → awaiting_user`（规格 §5.5，状态迁移）。
 *
 * ⚠️ 为什么必须有这个转移：留在 `needs_repair` ⇒ tick 每 5 秒把它当「待自动修复」
 * 再跑一轮 ⇒ 空转 + 白耗重试计数 + 提前触上界 ⇒ 交回形同虚设。
 */
export function handoffDeliveryExecution(
	exec: DeliveryExecution,
	key: DeliveryExecutionStepKey,
	detail?: string,
	now?: string,
): DeliveryExecution {
	if (exec.state !== 'needs_repair') return exec
	const idx = exec.steps.findIndex((s) => s.key === key)
	if (idx < 0) return exec
	const steps = exec.steps.slice()
	const current = steps[idx]!
	const priorDetail = current.detail ?? ''
	const nextDetail = detail ? (priorDetail ? `${priorDetail} ${detail}` : detail) : priorDetail
	steps[idx] = { key, status: current.status, ...(nextDetail ? { detail: nextDetail } : {}) }
	// ⭐ **写入交回时刻**（G-3 计时起点）：与 `handoff` 交回件同生命周期 ⇒
	//   重新武装时一并清除（见 `rearmDeliveryExecution`）。
	const stamp = now ?? exec.updatedAt
	return {
		...exec,
		state: 'awaiting_user' as DeliveryExecutionState,
		steps,
		handoffAt: stamp,
		updatedAt: stamp,
	}
}

/* ------------------------------------------------------------------------- *
 * A2-3：交回后的推进（用户点选 ⇒ 事务重新武装）
 * ------------------------------------------------------------------------- */

/**
 * ⭐⭐ **「重新武装」可执行动作白名单**（服务端**有真实执行路径**的动作）。
 *
 * ⚠️ 为什么必须有白名单，而不是「交回件里有的都算」：
 * - `resubmit_generate`（付费）：服务端**没有**付费执行路径 ⇒ 禁新增（自动路径新增付费恒等 0，
 *   且 §5.7 要求 A2 与 A1 严格隔离）⇒ 点它必须是**显式拒绝**，不是「点了没反应」。
 * - `degrade_content` / `degrade_spec`：服务端**没有**降级执行路径（`degradableSpec` 恒 undefined
 *   ⇒ 降级分支不可达）⇒ 放上去必然点了没反应 ⇒ 同样显式拒绝。
 * ⇒ 白名单 = 「服务端真能兑现的集合」⇒ **交回卡片上的每个按钮都必然有效**。
 */
export const REARM_EXECUTABLE_KINDS: readonly RepairActionKind[] = Object.freeze([
	'retry_render',
	'retry_timeline_create',
	'retry_export_writeback',
	'retry_trim',
])

/** 重新武装被拒的原因（**穷举**，前端可据此给出精确提示）。 */
export type RearmRejectReason =
	| 'not_awaiting_user'
	| 'no_handoff'
	| 'option_not_in_handoff'
	| 'option_not_executable'
	| 'step_not_found'
	| 'step_not_failed'

export type RearmResult =
	| { ok: true; execution: DeliveryExecution }
	| { ok: false; reason: RearmRejectReason }

/**
 * ⭐⭐⭐ **清除自愈计数窗口的标记**（`repair#N` 与 `repairAt=`）。
 *
 * ⚠️ **只清 A2 的标记，绝不碰 A1 的 `resume#N`**（两个计数互不污染，AC-C10）。
 * ⚠️ 失败原因等**语义内容必须保留**（用户与下一次交回都要看到）。
 */
function stripRepairWindowMarks(detail: string): string {
	return detail
		.replace(/repair#\d+/g, '')
		.replace(/repairAt=\S+/g, '')
		.replace(/[ \t]{2,}/g, ' ')
		.trim()
}

/**
 * ⭐⭐⭐ **重新武装**：用户点选了修复项 ⇒ 事务回到可推进状态（A2-3，规格 §5.3）。
 *
 * ⚠️⚠️ **这是本模块第三个打破步骤单调性的入口**（前两个：`resumeDeliveryExecution`（A1）、
 * `repairDeliveryExecution`（A2））⇒ 必须**独立入口**（§5.7 的隔离纪律：任一侧改动都不破坏另一侧
 * 已验证的行为）。
 *
 * ⭐ **守卫顺序（收口点早于消耗点）**：
 * 1. `state === 'awaiting_user'`（不在等用户 ⇒ 用户无从选择）；
 * 2. 交回件存在（否则「选项从哪来」无从追溯）；
 * 3. 选项**在交回件的 `repairOptions` 里**（用户不能自造动作）；
 * 4. 选项**在服务端可执行白名单里**（付费/降级 ⇒ 显式拒绝，不静默）；
 * 5. 失败步存在且为 `failed`（不打回已完成步）。
 *
 * ⭐⭐ **为什么必须重置自愈计数窗口**（`repair#N` 归零 + `repairAt=` 清除）：
 * 交回时事务的计数通常**已达上界**（`repair#3`）⇒ 若不清零，用户点完回到 `running`，
 * 下一次失败立刻又触发 `repair_count_exhausted` ⇒ **又交回** ⇒ **用户点了没反应**
 * （这正是「悬挂 2」要消灭的现象）。
 * ⇒ 语义定案：**用户主动选择 = 一轮新的自愈授权**（自动路径的次数上界只约束「自动」重试；
 * 用户显式点击不消耗自动预算）。付费仍然零新增（付费动作不在白名单里）。
 */
export function rearmDeliveryExecution(
	exec: DeliveryExecution,
	choiceKind: RepairActionKind,
	now?: string,
): RearmResult {
	if (exec.state !== 'awaiting_user') return { ok: false, reason: 'not_awaiting_user' }
	const handoff = exec.handoff
	if (!handoff) return { ok: false, reason: 'no_handoff' }
	if (!handoff.repairOptions.some((o) => o.kind === choiceKind)) {
		return { ok: false, reason: 'option_not_in_handoff' }
	}
	if (!REARM_EXECUTABLE_KINDS.includes(choiceKind)) {
		return { ok: false, reason: 'option_not_executable' }
	}
	const idx = exec.steps.findIndex((s) => s.key === handoff.stepKey)
	if (idx < 0) return { ok: false, reason: 'step_not_found' }
	const current = exec.steps[idx]!
	if (current.status !== 'failed') return { ok: false, reason: 'step_not_failed' }

	const stamp = now ?? exec.updatedAt
	const steps = exec.steps.map((s) => {
		if (!s.detail) return s
		const stripped = stripRepairWindowMarks(s.detail)
		return stripped ? { ...s, detail: stripped } : { key: s.key, status: s.status }
	})
	// 失败步重置为 `pending`（不是 `running`）⇒ 由既有 `decideRunnerStep` 重新判定，避免误派发。
	steps[idx] = { ...steps[idx]!, status: 'pending' }
	// ⛔ 必须清掉交回件（两个真相源）—— 与 `repairDeliveryExecution` 同纪律。
	// ⭐ 并清掉 `handoffAt`（G-3 计时起点）：它与交回件同生命周期 ⇒ 事务回 `running`
	//   后不再处于「等用户」态 ⇒ 计时必须一并结束（否则下一轮交回会继承旧起点）。
	const { handoff: _staleHandoff, handoffAt: _staleHandoffAt, ...rest } = exec
	return { ok: true, execution: { ...rest, state: 'running', steps, updatedAt: stamp } }
}

/**
 * ⭐⭐ **交回件的 fail-closed 解析器**（前端唯一读取口径）。
 *
 * ⚠️ 为什么放 shared 而不是前端各自解析：跨端契约一旦分叉就会出现「服务端说能重试、
 * 前端渲染成别的」⇒ 单一出口 ⇒ 零口径分叉。
 *
 * ⚠️ **fail-closed 语义**：任一字段不合法 ⇒ 返回 `undefined` ⇒ 调用方**整块不渲染**
 * （绝不尽力解析半份交回件 —— 半份交回件会让用户点了没反应）。
 */
export function parseRepairHandoff(raw: unknown): RepairHandoff | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const d = raw as Record<string, unknown>
	if (d.state !== 'awaiting_user') return undefined
	const h = d.handoff
	if (!h || typeof h !== 'object') return undefined
	const ho = h as Record<string, unknown>
	const stepKey = ho.stepKey
	if (stepKey !== 'generate' && stepKey !== 'timeline' && stepKey !== 'trim' && stepKey !== 'render') {
		return undefined
	}
	if (typeof ho.failureReason !== 'string' || !ho.failureReason.trim()) return undefined
	const rawOptions = Array.isArray(ho.repairOptions) ? ho.repairOptions : []
	if (rawOptions.length === 0) return undefined
	const options: RepairOption[] = []
	for (const item of rawOptions) {
		if (!item || typeof item !== 'object') return undefined
		const o = item as Record<string, unknown>
		if (typeof o.kind !== 'string') return undefined
		if (!REPAIR_ACTIONS.some((a) => a.kind === o.kind)) return undefined
		if (typeof o.label !== 'string' || !o.label.trim()) return undefined
		if (typeof o.addsPayment !== 'boolean') return undefined
		options.push({
			kind: o.kind as RepairActionKind,
			label: o.label,
			addsPayment: o.addsPayment,
			estimatedDuration: typeof o.estimatedDuration === 'string' ? o.estimatedDuration : '',
			expectedArtifact: typeof o.expectedArtifact === 'string' ? o.expectedArtifact : '',
			reusePath: typeof o.reusePath === 'string' ? o.reusePath : '',
		})
	}
	const autoTried: AutoTriedFact[] = []
	if (Array.isArray(ho.autoTried)) {
		for (const item of ho.autoTried) {
			if (!item || typeof item !== 'object') continue
			const a = item as Record<string, unknown>
			if (typeof a.action !== 'string') continue
			if (!REPAIR_ACTIONS.some((x) => x.kind === a.action)) continue
			if (typeof a.attempt !== 'number' || !Number.isInteger(a.attempt)) continue
			autoTried.push({
				action: a.action as RepairActionKind,
				attempt: a.attempt,
				result: a.result === 'succeeded' ? 'succeeded' : 'failed',
			})
		}
	}
	// ⭐ G-1：可替换素材节点。⚠️ **fail-closed**：字段存在但不是「非空字符串数组」
	//   ⇒ **整块交回件不解析**（与其它字段同一纪律）⇒ 宁可卡片不显示「替换素材」，
	//   也不显示一个点了会替换错节点的入口。
	let replaceableNodeIds: string[] | undefined
	if (ho.replaceableNodeIds !== undefined) {
		if (!Array.isArray(ho.replaceableNodeIds)) return undefined
		const ids: string[] = []
		for (const id of ho.replaceableNodeIds) {
			if (typeof id !== 'string' || !id.trim()) return undefined
			ids.push(id)
		}
		replaceableNodeIds = ids.length > 0 ? ids : undefined
	}
	return {
		stepKey,
		stepStatus: ho.stepStatus === 'failed' ? 'failed' : 'failed',
		failureReason: ho.failureReason,
		errorCode: (typeof ho.errorCode === 'string' ? ho.errorCode : 'unknown') as ErrorCode,
		repairOptions: options,
		autoTried,
		...(replaceableNodeIds ? { replaceableNodeIds } : {}),
	}
}
