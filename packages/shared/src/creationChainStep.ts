import {
	CHAIN_AUTO_RERUN_ELIGIBLE,
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS,
	type ChainExecutionFacts,
	type ChainPlan,
	type ChainStageFact,
	type ChainStageId,
} from './creationChain'

export type ChainDecision =
	| { kind: 'noop' }
	| { kind: 'dispatch'; stageId: ChainStageId }
	| { kind: 'autoRerun'; stageId: ChainStageId }
	| { kind: 'handoff'; stageId: ChainStageId; reason: string }
	| { kind: 'repair'; stageId: ChainStageId; reason: string }
	| { kind: 'advance'; stageId: ChainStageId; status: 'done' }
	| { kind: 'complete' }

/** 收集阶段产物节点 id 全集（单 `artifactNodeId` + 多节点 `artifactNodeIds`）。 */
export function stageArtifactNodeIds(stage: ChainStageFact): string[] {
	const ids = new Set<string>()
	if (stage.artifactNodeId) ids.add(stage.artifactNodeId)
	for (const id of stage.artifactNodeIds ?? []) {
		if (typeof id === 'string' && id.trim()) ids.add(id)
	}
	return [...ids]
}

/** `done` 阶段的产物锚点核验：缺节点/hash 或 S3 与 S2 节点集相交 ⇒ 返回失败原因。 */
function anchorViolation(facts: ChainExecutionFacts, stage: ChainStageFact): string | undefined {
	if (stage.status !== 'done') return undefined
	const ids = stageArtifactNodeIds(stage)
	if (ids.length === 0 || !stage.artifactHash) return 'missing_artifact_anchor'
	if (stage.stageId === 'S3') {
		const s2 = facts.stages.find((s) => s.stageId === 'S2')
		if (s2) {
			const s2Ids = new Set(stageArtifactNodeIds(s2))
			if (ids.some((id) => s2Ids.has(id))) return 's3_not_independent_from_s2'
		}
		// S3 节点全集不得与任何别的阶段产物节点相交（AC-2 / Important 6）
		const conflict = facts.stages.find((other) =>
			other.stageId !== 'S3' && stageArtifactNodeIds(other).some((id) => ids.includes(id)))
		if (conflict) return `artifact_node_conflict_${conflict.stageId}`
	}
	return undefined
}

/** 自 S1 起选首个未完成或产物锚点核验不通过的阶段（核验不可跳过）。 */
function firstIncomplete(facts: ChainExecutionFacts): ChainStageFact | undefined {
	return facts.stages.find((s) => s.status !== 'done' || anchorViolation(facts, s) !== undefined)
}

/**
 * 等待超时判定（D15 补充裁决：**等待 + 上界后交回**）——**纯函数**：
 *
 * - **时钟只能由调用方传入**（`opts.nowMs`）⇒ 函数体内**绝不**调 `Date.now()`
 *   （否则同一 (plan, facts) 会随时间返回不同决策 ⇒ 不可测）；
 * - **计时基准 = 链级 `CreationChain.updatedAt`**（`facts.chainUpdatedAtMs`）：
 *   链的 `updatedAt` 在「上一阶段完成 / 链状态变化」时刷新 ⇒ **≈ 当前阶段进入等待的时刻**；
 *   等待态**零状态改动**（不写库）⇒ 等待期间链 `updatedAt` 不变 ⇒ 计时稳定；
 * - **缺省即不判超时**：`opts.nowMs` 或 `facts.chainUpdatedAtMs` 任一缺失 ⇒ 不判超时
 *   （向后兼容：既有调用点不传时钟也能编译 + 行为不变；纯函数可测）；
 * - **边界**：差值**恰好等于**上界 ⇒ **不**超时（严格 `>`，不是 `>=`）。
 */
function stageArtifactWaitTimedOut(facts: ChainExecutionFacts, nowMs: number | undefined): boolean {
	if (nowMs === undefined) return false
	const since = facts.chainUpdatedAtMs
	if (since === undefined) return false
	return nowMs - since > CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS
}

/** 纯逻辑：同一 (plan, facts, currentPlanDigest) 必返回同一决策；不碰 IO、不造数。
 *
 *  `opts.nowMs` = **调用方传入的当前时刻**（epoch ms）：⛔ 本函数内**绝不**取时钟
 *  （时钟只在服务端边界取）⇒ 缺省即「不判超时」（向后兼容 + 可测）。
 */
export function decideChainStep(
	plan: ChainPlan,
	facts: ChainExecutionFacts,
	currentPlanDigest: string,
	opts?: { nowMs?: number },
): ChainDecision {
	if (facts.planDigest !== currentPlanDigest) {
		return { kind: 'repair', stageId: 'S1', reason: 'plan_digest_mismatch' }
	}
	// needs_repair 交回用户后不自动重试：恢复由用户显式操作驱动（spec §5.3）。
	if (facts.state === 'awaiting_user' || facts.state === 'needs_repair' || facts.state === 'completed' || facts.state === 'cancelled') {
		return { kind: 'noop' }
	}
	const stage = firstIncomplete(facts)
	if (!stage) return { kind: 'complete' }
	const contract = plan.stages.find((c) => c.stageId === stage.stageId)
	if (!contract) return { kind: 'repair', stageId: stage.stageId, reason: 'missing_stage_contract' }

	// 阶段失败 ⇒ repair，禁止落入自动派发或自动重跑（spec §6.2 fail-closed）。
	if (stage.status === 'failed') {
		return { kind: 'repair', stageId: stage.stageId, reason: 'stage_failed' }
	}

	// ① 有界自动重跑只作用于非付费阶段；S4/S7 硬门阶段的 stale 保持 handoff，
	// 由 POST /confirm 清 stale 后下一 tick 才进入硬门检查（spec §6.2.3 / §6.2.4）。
	if (stage.status === 'stale') {
		const isGateStage = contract.confirmation === 'hard_freeze' || contract.confirmation === 'hard_execute'
		const eligible = !isGateStage && CHAIN_AUTO_RERUN_ELIGIBLE.includes(stage.stageId) && !contract.paid
		if (!eligible) {
			const reason = contract.confirmation === 'hard_freeze'
				? 'script_freeze_reconfirm_required'
				: contract.confirmation === 'hard_execute'
					? 'execution_confirm_required'
					: 'paid_or_gate_stage_needs_confirm'
			return { kind: 'handoff', stageId: stage.stageId, reason }
		}
		if (stage.autoRerunCount >= CHAIN_AUTO_RERUN_MAX) {
			return { kind: 'repair', stageId: stage.stageId, reason: 'auto_rerun_limit_reached' }
		}
		return { kind: 'autoRerun', stageId: stage.stageId }
	}

	// ② 产物锚点核验（缺失 / 无 hash / S3 与 S2 同节点 ⇒ repair）。
	if (stage.status === 'done') {
		const violation = anchorViolation(facts, stage)
		if (violation) return { kind: 'repair', stageId: stage.stageId, reason: violation }
		// `advance` 表示「当前阶段产物核验通过」，不提前跳阶段；下一 tick 由 firstIncomplete 选中下一阶段。
		return { kind: 'advance', stageId: stage.stageId, status: 'done' }
	}

	// ③ 硬门检查（S1 软门不挂起；S4 需 script_freeze 批准；S7 需执行确认）。
	//    ⚠️ **硬门 handoff 必须排在「等待超时」之前**：S4 未冻结 ⇒ handoff ⇒ 链进 `awaiting_user`
	//    ⇒ `decideChainStep` 下一 tick 直接 noop（终态）⇒ 永远撞不到超时判定（口径正确：交回 ≠ 等待）。
	if (contract.confirmation === 'hard_freeze' && !facts.pendingScriptFreezeApproved && !stage.confirmed) {
		return { kind: 'handoff', stageId: stage.stageId, reason: 'script_freeze_required' }
	}
	if (contract.confirmation === 'hard_execute' && !stage.confirmed) {
		return { kind: 'handoff', stageId: stage.stageId, reason: 'execution_confirm_required' }
	}

	// ④ ⭐ 等待上界（D15 补充裁决）：阶段「等产物」超过上界仍未沉淀 ⇒ 交回用户（`needs_repair`）。
	//    **优先级（位置纪律）**：排在摘要不符 / 终态 noop / failed / stale / done / 硬门 handoff **之后**
	//    （更强的信号优先）⇒ ⛔ 排在最终 `dispatch` **之前**（否则永远等不到超时判定）。
	//    ⚠️ 只对 `pending` 阶段生效（`pending` = 尚未沉淀、正在等；`done` 不是等待）。
	if (stage.status === 'pending' && stageArtifactWaitTimedOut(facts, opts?.nowMs)) {
		return { kind: 'repair', stageId: stage.stageId, reason: 'stage_artifact_timeout' }
	}
	return { kind: 'dispatch', stageId: stage.stageId }
}
