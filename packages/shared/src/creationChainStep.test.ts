import { describe, expect, it } from 'vitest'
import {
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_LENGTH_PROFILES,
	CHAIN_STAGE_IDS,
	type ChainExecutionFacts,
	type ChainPlan,
} from './creationChain'
import { chainPlanDigest } from './creationChain.server'
import { decideChainStep, SELF_HEALING_DETAILS } from './creationChainStep'

const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [],
		outputAnchor: 'outline_text',
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: [],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
	length: CHAIN_LENGTH_PROFILES.drama_short,
}
const digest = chainPlanDigest(plan)

const facts = (over: Partial<ChainExecutionFacts> = {}): ChainExecutionFacts => ({
	planDigest: digest,
	state: 'running',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({ stageId, status: 'pending', autoRerunCount: 0 })),
	pendingScriptFreezeApproved: false,
	...over,
})

describe('decideChainStep', () => {
	it('AC-1 缺产物锚点 ⇒ repair，不推进', () => {
		const f = facts({ stages: [
			{ stageId: 'S1', status: 'done', autoRerunCount: 0 },
			...CHAIN_STAGE_IDS.slice(1).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
		] })
		expect(decideChainStep(plan, f, digest).kind).toBe('repair')
	})

	it('AC-2 S2 锚点齐、S3 与 S2 同节点 ⇒ repair（一集一节点）', () => {
		const f = facts({ stages: [
			{ stageId: 'S1', status: 'done', artifactNodeId: 'n1', artifactHash: 'h1', autoRerunCount: 0 },
			{ stageId: 'S2', status: 'done', artifactNodeId: 'n2', artifactHash: 'h2', autoRerunCount: 0 },
			{ stageId: 'S3', status: 'done', artifactNodeId: 'n2', artifactHash: 'h2', autoRerunCount: 0 },
			...CHAIN_STAGE_IDS.slice(3).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
		] })
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'repair', stageId: 'S3' })
	})

	it('AC-3（2027-01-01 翻转）：S4 冻结闸改「完成闸」⇒ shared 不再前置 handoff，改为 dispatch 交服务端发现后判', () => {
		// 旧判据「S4 pending 且未批准 ⇒ handoff script_freeze_required」在逐集流水线下是假绿前提：
		// S4 的 S3 要到 N 集梗概齐才 done，此刻 EP_N 尚未写、用户也没看到定稿 ⇒ 闸抢在事实前面。
		// 新语义：shared 只派发；服务端在发现到「集号 complete」之后才征冻结确认（规格 D4/D5）。
		const f = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId < 'S4' ? 'done' as const : 'pending' as const,
				artifactNodeId: stageId < 'S4' ? `n${stageId}` : undefined,
				artifactHash: stageId < 'S4' ? `h${stageId}` : undefined,
				autoRerunCount: 0,
			})),
			pendingScriptFreezeApproved: false,
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
	})

	it('S7 hard_execute 前置闸保留：未确认仍 handoff execution_confirm_required', () => {
		const f = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId === 'S7' ? 'pending' as const : 'done' as const,
				artifactNodeId: stageId === 'S7' ? undefined : `n${stageId}`,
				artifactHash: stageId === 'S7' ? undefined : `h${stageId}`,
				confirmed: stageId !== 'S7',
				autoRerunCount: 0,
			})),
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({
			kind: 'handoff',
			stageId: 'S7',
			reason: 'execution_confirm_required',
		})
	})

	it('AC-11 S1 软门不进入 awaiting_user', () => {
		const d = decideChainStep(plan, facts(), digest)
		expect(d.kind).not.toBe('handoff')
	})

	it('AC-12 非付费 stale 阶段有界自动重跑，达上界转 repair 且零后续派发', () => {
		// firstIncomplete 自 S1 起扫描：S1–S4 须为 done 且产物锚点互异，才能到达 stale S5。
		const base = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId <= 'S4' ? 'done' as const : stageId === 'S5' ? 'stale' as const : 'pending' as const,
				artifactNodeId: stageId <= 'S4' || stageId === 'S5' ? `n${stageId}` : undefined,
				artifactHash: stageId <= 'S4' || stageId === 'S5' ? `h${stageId}` : undefined,
				autoRerunCount: stageId === 'S5' ? CHAIN_AUTO_RERUN_MAX - 1 : 0,
			})),
		})
		expect(decideChainStep(plan, base, digest)).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		const atLimit = facts({
			stages: base.stages.map((s) => s.stageId === 'S5' ? { ...s, autoRerunCount: CHAIN_AUTO_RERUN_MAX } : s),
		})
		expect(decideChainStep(plan, atLimit, digest)).toMatchObject({ kind: 'repair', stageId: 'S5' })
	})

	it('AC-7 / AC-12 S7 永不自动重跑', () => {
		const f = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId === 'S7' ? 'stale' as const : 'done' as const,
				artifactNodeId: `n${stageId}`,
				artifactHash: `h${stageId}`,
				autoRerunCount: 0,
			})),
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'handoff', stageId: 'S7' })
	})

	it('planDigest 不匹配 ⇒ repair（FR-B3）', () => {
		expect(decideChainStep(plan, facts(), 'deadbeefdead')).toMatchObject({ kind: 'repair' })
	})

	it('spec §5.3 needs_repair 交回用户后不自动重试（非门阶段亦 noop）', () => {
		const f = facts({
			state: 'needs_repair',
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(1).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'noop' })
	})

	it('spec §6.2 非门阶段 failed ⇒ repair(stage_failed)，不落入 dispatch', () => {
		const f = facts({
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'failed', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(2).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'stage_failed' })
	})

	it('AC-2 / Important 6：S3 artifactNodeIds 全集与 S2 相交 ⇒ repair', () => {
		const f = facts({
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'done', artifactNodeId: 'nOutline', artifactHash: 'hS2', autoRerunCount: 0 },
				{ stageId: 'S3', status: 'done', artifactNodeIds: ['nEp1', 'nOutline'], artifactHash: 'hS3', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(3).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 's3_not_independent_from_s2' })
	})

	it('AC-2 / Important 6：S3 artifactNodeIds 与别的阶段产物节点相交 ⇒ repair', () => {
		const f = facts({
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'done', artifactNodeId: 'nS2', artifactHash: 'hS2', autoRerunCount: 0 },
				{ stageId: 'S3', status: 'done', artifactNodeIds: ['nEp1', 'nEp2'], artifactHash: 'hS3', autoRerunCount: 0 },
				{ stageId: 'S4', status: 'done', artifactNodeId: 'nEp2', artifactHash: 'hS4', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(4).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest))
			.toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'artifact_node_conflict_S4' })
	})

	it('Critical 1：S4 / S7 硬门阶段 stale 恒 handoff（不自动重跑，需 confirm 端点清 stale）', () => {
		for (const stageId of ['S4', 'S7'] as const) {
			const f = facts({
				stages: CHAIN_STAGE_IDS.map((id) => ({
					stageId: id,
					status: id === stageId ? 'stale' as const : 'done' as const,
					artifactNodeId: `n${id}`,
					artifactHash: `h${id}`,
					autoRerunCount: 0,
					staleFromStage: 'S2',
				})),
			})
			expect(decideChainStep(plan, f, digest)).toMatchObject({
				kind: 'handoff',
				stageId,
				reason: stageId === 'S4' ? 'script_freeze_reconfirm_required' : 'execution_confirm_required',
			})
		}
	})
})

/**
 * ⭐ 2026-12-29 用户裁决：废止 30 分钟墙钟判死，改用活性事实 + 可逆自愈（spec §4.2）。
 */
describe('decideChainStep · 活性判活与可逆自愈（2026-12-29 裁决）', () => {
	it('自愈判据 1：墙钟常量已废止（不存在 30 分钟判死分支）', () => {
		const f = facts()
		expect(decideChainStep(plan, f, digest))
			.toMatchObject({ kind: 'dispatch', stageId: 'S1' })
	})

	it('自愈判据 2：needs_repair + stage_artifact_timeout + 产物已就位 ⇒ 重新判定（可自愈）', () => {
		const f = facts({
			state: 'needs_repair',
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'pending', autoRerunCount: 0, detail: 'stage_artifact_timeout' },
				...CHAIN_STAGE_IDS.slice(2).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
	})

	it('自愈判据 3：awaiting_user + stage_artifact_stalled ⇒ 重新判定（产物到位可自愈）', () => {
		const f = facts({
			state: 'awaiting_user',
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'pending', autoRerunCount: 0, detail: 'stage_artifact_stalled' },
				...CHAIN_STAGE_IDS.slice(2).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
	})

	it('自愈判据 4（护栏）：needs_repair + plan_digest_mismatch ⇒ 仍 noop', () => {
		const f = facts({ state: 'needs_repair', stages: [
			{ stageId: 'S1', status: 'pending', autoRerunCount: 0, detail: 'plan_digest_mismatch' },
			...CHAIN_STAGE_IDS.slice(1).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
		] })
		expect(decideChainStep(plan, f, 'deadbeefdead')).toMatchObject({ kind: 'repair', reason: 'plan_digest_mismatch' })
	})

	it('自愈判据 5（护栏）：awaiting_user 硬门交回（script_freeze_required）⇒ 仍 noop', () => {
		const f = facts({ state: 'awaiting_user' })
		// S1 为软门，先让 S1..S3 done，S4 为硬门
		f.stages = CHAIN_STAGE_IDS.map((stageId) => ({
			stageId,
			status: stageId === 'S4' ? 'pending' as const : 'done' as const,
			artifactNodeId: stageId === 'S4' ? undefined : `n${stageId}`,
			artifactHash: stageId === 'S4' ? undefined : `h${stageId}`,
			autoRerunCount: 0,
			...(stageId === 'S4' ? { detail: 'script_freeze_required' } : {}),
		}))
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'noop' })
	})

	it('自愈判据 6：自愈闭集精确列出五类可逆原因，不含硬门/真失败', () => {
		expect(SELF_HEALING_DETAILS).toEqual([
			'stage_artifact_timeout',
			'stage_artifact_stalled',
			'script_freeze_projection_failed',
			'script_not_frozen',
			'script_modified_after_freeze',
		])
	})
})
