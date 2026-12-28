/** Web-safe 纯逻辑（零 node 内建依赖）；node:crypto 版 chainPlanDigest 见
 * ./creationChain.server.ts（subpath export，barrel 不 re-export）。 */
export const CHAIN_STAGE_IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] as const
export type ChainStageId = (typeof CHAIN_STAGE_IDS)[number]
export type ChainFormat = 'drama_short' | 'drama_long'
export type ChainArtifactKind =
	| 'brief' | 'story_row' | 'outline_text' | 'episode_synopsis_text'
	| 'script_text_frozen' | 'storyboard_table' | 'delivery_plan' | 'degrade_delivery'
export type ChainConfirmation = 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
export type ChainExecutionState = 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'
export type ChainStageStatus = 'pending' | 'running' | 'done' | 'stale' | 'failed'

export interface ChainStageContract {
	stageId: ChainStageId
	inputAnchor: readonly ChainArtifactKind[]
	outputAnchor: ChainArtifactKind
	confirmation: ChainConfirmation
	paid: boolean
	dependsOn: readonly ChainStageId[]
}

export interface ChainPlan {
	format: ChainFormat
	stages: ChainStageContract[]
	gates: { soft: 'S1'; hardFreeze: 'S4'; hardExecute: 'S7' }
}

export interface ChainStageFact {
	stageId: ChainStageId
	status: ChainStageStatus
	artifactNodeId?: string
	/** S3「一集一节点」等多产物阶段的锚点节点全集（spec §5.2 / AC-2）。 */
	artifactNodeIds?: string[]
	staleFromStage?: string
	artifactHash?: string
	autoRerunCount: number
	confirmed?: boolean
}

export interface ChainExecutionFacts {
	planDigest: string
	state: ChainExecutionState
	stages: ChainStageFact[]
	storyContentHash?: string
	storyLockedVersion?: number
	pendingScriptFreezeApproved: boolean
}

export interface ChainImpact {
	affectedStages: ChainStageId[]
	affectedNodeIds: string[]
	autoRerunStages: ChainStageId[]
	manualConfirmStages: ChainStageId[]
	requireReconfirm: boolean
}

export const CHAIN_AUTO_RERUN_MAX = 3
export const CHAIN_AUTO_RERUN_ELIGIBLE: readonly ChainStageId[] = ['S2', 'S3', 'S5', 'S6']

/** 修复重入证据键（D-R1：必须是**前置条件名**，不是动作 kind）。
 *  'impact_reconfirmed' = 事实态「影响面已重新确认」，对应 POST /api/creation-chains/:id/impact/confirm 的用户显式确认。 */
export const CHAIN_REENTRY_PRECONDITIONS = ['impact_reconfirmed'] as const
export type ChainReentryPrecondition = (typeof CHAIN_REENTRY_PRECONDITIONS)[number]

/** §5.2 每阶段唯一输出产物锚点类型（spec §8.1 校验依据）。 */
const CHAIN_STAGE_OUTPUT_ANCHOR: Record<ChainStageId, ChainArtifactKind> = {
	S1: 'story_row',
	S2: 'outline_text',
	S3: 'episode_synopsis_text',
	S4: 'script_text_frozen',
	S5: 'storyboard_table',
	S6: 'delivery_plan',
	S7: 'degrade_delivery',
}
/** §5.2 每阶段输入产物锚点类型（spec §8.1 校验依据）。 */
const CHAIN_STAGE_INPUT_ANCHOR: Record<ChainStageId, readonly ChainArtifactKind[]> = {
	S1: ['brief'],
	S2: ['story_row'],
	S3: ['outline_text'],
	S4: ['episode_synopsis_text'],
	S5: ['script_text_frozen'],
	S6: ['storyboard_table'],
	S7: ['delivery_plan'],
}
const CHAIN_STAGE_INDEX = new Map<string, number>(CHAIN_STAGE_IDS.map((id, i) => [id, i]))

export function validateChainPlan(raw: unknown): { ok: true; plan: ChainPlan } | { ok: false; errors: string[] } {
	const errors: string[] = []
	if (!raw || typeof raw !== 'object') return { ok: false, errors: ['plan must be object'] }
	const p = raw as Partial<ChainPlan>
	if (p.format !== 'drama_short' && p.format !== 'drama_long') errors.push('format must be drama_short | drama_long')
	if (!Array.isArray(p.stages) || p.stages.map((s) => s?.stageId).join(',') !== CHAIN_STAGE_IDS.join(',')) {
		errors.push('stages must be exactly S1..S7 in order')
	}
	const gates = p.gates
	if (gates?.soft !== 'S1' || gates?.hardFreeze !== 'S4' || gates?.hardExecute !== 'S7') {
		errors.push('gates must be S1 soft + S4 hardFreeze + S7 hardExecute')
	}
	for (const s of Array.isArray(p.stages) ? p.stages : []) {
		const expected = s?.stageId === 'S1' ? 'soft'
			: s?.stageId === 'S4' ? 'hard_freeze'
			: s?.stageId === 'S7' ? 'hard_execute' : 'none'
		if (s?.confirmation !== expected) errors.push(`${s?.stageId}: confirmation must be ${expected}`)
		if (s?.paid !== (s?.stageId === 'S7')) errors.push(`${s?.stageId}: paid flag mismatch`)
		const stageIndex = CHAIN_STAGE_INDEX.get(s?.stageId)
		const expectedOutput = stageIndex !== undefined ? CHAIN_STAGE_OUTPUT_ANCHOR[s.stageId] : undefined
		if (expectedOutput !== undefined && s.outputAnchor !== expectedOutput) {
			errors.push(`${s.stageId}: outputAnchor must be ${expectedOutput}`)
		}
		const expectedInput = stageIndex !== undefined ? CHAIN_STAGE_INPUT_ANCHOR[s.stageId] : undefined
		if (expectedInput !== undefined && (!Array.isArray(s?.inputAnchor)
			|| s.inputAnchor.join(',') !== expectedInput.join(','))) {
			errors.push(`${s?.stageId}: inputAnchor must be [${expectedInput.join(', ')}]`)
		}
		if (!Array.isArray(s?.dependsOn)) {
			errors.push(`${s?.stageId}: dependsOn must be array`)
		} else if (stageIndex !== undefined) {
			for (const dep of s.dependsOn) {
				const depIndex = CHAIN_STAGE_INDEX.get(dep)
				if (depIndex === undefined || depIndex >= stageIndex) {
					errors.push(`${s.stageId}: dependsOn must reference earlier stage in S1..S7`)
				}
			}
		}
	}
	return errors.length ? { ok: false, errors } : { ok: true, plan: p as ChainPlan }
}

/** spec §6.2 / §8.4：沿 ChainPlan.dependsOn 反向边做传递闭包 BFS（不假设阶段线性）。 */
export function chainImpact(plan: ChainPlan, fromStage: ChainStageId): ChainImpact {
	const dependents = new Map<ChainStageId, ChainStageId[]>()
	for (const contract of plan.stages) {
		for (const dep of contract.dependsOn) {
			const list = dependents.get(dep) ?? []
			list.push(contract.stageId)
			dependents.set(dep, list)
		}
	}
	const reachable = new Set<ChainStageId>()
	const queue: ChainStageId[] = [fromStage]
	for (let head = 0; head < queue.length; head++) {
		for (const next of dependents.get(queue[head]!) ?? []) {
			if (reachable.has(next)) continue
			reachable.add(next)
			queue.push(next)
		}
	}
	const affectedStages = CHAIN_STAGE_IDS.filter((s) => reachable.has(s))
	const eligible = new Set<string>(CHAIN_AUTO_RERUN_ELIGIBLE)
	// 若闭包含 S4，S4 本身不进入自动重跑集合；下游 S5/S6 仍可自动重跑。
	const autoRerunStages = affectedStages.filter((s) =>
		eligible.has(s) && !plan.stages.find((c) => c.stageId === s)?.paid,
	)
	const autoSet = new Set(autoRerunStages)
	const manualConfirmStages = affectedStages.filter((s) => !autoSet.has(s))
	return {
		affectedStages,
		affectedNodeIds: [],
		autoRerunStages,
		manualConfirmStages,
		requireReconfirm: manualConfirmStages.includes('S4') || manualConfirmStages.includes('S7'),
	}
}
