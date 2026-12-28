import { createHash } from 'node:crypto'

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

export function chainPlanDigest(plan: ChainPlan): string {
	const normalized = JSON.stringify({ format: plan.format, stages: plan.stages, gates: plan.gates })
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}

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
	}
	return errors.length ? { ok: false, errors } : { ok: true, plan: p as ChainPlan }
}

export function chainImpact(plan: ChainPlan, fromStage: ChainStageId): ChainImpact {
	const idx = CHAIN_STAGE_IDS.indexOf(fromStage)
	const affectedStages = CHAIN_STAGE_IDS.slice(idx + 1)
	const eligible = new Set<string>(CHAIN_AUTO_RERUN_ELIGIBLE)
	const autoRerunStages: ChainStageId[] = []
	const manualConfirmStages: ChainStageId[] = []
	// 自动重跑不得越过硬门①（S4 剧本冻结）：一旦受影响集合包含 S4，
	// S4 及其下游一律进入 manualConfirmStages，重新冻结后方可推进。
	let blockedByHardGate = false
	for (const stageId of affectedStages) {
		const contract = plan.stages.find((c) => c.stageId === stageId)
		if (contract?.confirmation === 'hard_freeze' || contract?.confirmation === 'hard_execute') {
			blockedByHardGate = true
		}
		if (!blockedByHardGate && eligible.has(stageId) && !contract?.paid) {
			autoRerunStages.push(stageId)
		} else {
			manualConfirmStages.push(stageId)
		}
	}
	return {
		affectedStages,
		affectedNodeIds: [],
		autoRerunStages,
		manualConfirmStages,
		requireReconfirm: manualConfirmStages.includes('S4') || manualConfirmStages.includes('S7'),
	}
}
