import { describe, expect, it } from 'vitest'
import {
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_LENGTH_PROFILES,
	CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS,
	CHAIN_STAGE_IDS,
	type ChainExecutionFacts,
	type ChainPlan,
} from './creationChain'
import { chainPlanDigest } from './creationChain.server'
import { decideChainStep } from './creationChainStep'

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

	it('AC-3 / AC-11 S4 未冻结 ⇒ handoff（awaiting_user），不写定稿', () => {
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
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'handoff', stageId: 'S4' })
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
 * P3-M3 补全波 · D15 补充裁决：**等待 + 上界后交回**（等待超时 ⇒ `needs_repair`）。
 *
 * ⭐ **计时基准 = 链级 `CreationChain.updatedAt`**（`facts.chainUpdatedAtMs`）⇒ **零新字段 / 零迁移**。
 * ⛔ **不能用 stage 级 `updatedAt`**（`CreationChainStage.updatedAt` = 该**阶段行**最后写入时刻）：
 * S3 完成后 S4 那一行仍是**建链时刻** ⇒ 若前面阶段花了 40 分钟，S4 一进入等待就「已超时 40 分钟」⇒ 误判。
 * ⏱️ **纯函数性**：时钟**只能**由调用方传入（`opts.nowMs`）⇒ 函数体内绝不取时钟；
 * `opts.nowMs` 缺省 ⇒ **不判超时**（向后兼容 + 可测）。
 */
describe('decideChainStep · 等待上界（D15 补充裁决：等待 + 上界后交回）', () => {
	/** 链级最后变更时刻（epoch ms）= 等待起点的计时基准（任意固定值即可，禁造数只针对产品常量）。 */
	const SINCE = 1_700_000_000_000
	/** 等待时长**恰好等于**上界（边界）⇒ 不超时。 */
	const AT_LIMIT = CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS
	/** 等待时长**超过**上界 ⇒ 超时。 */
	const OVER_LIMIT = CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS + 1

	it('上界判据 1：pending 阶段等待超过上界 ⇒ repair + reason 精确 stage_artifact_timeout', () => {
		const f = facts({ chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + OVER_LIMIT }))
			.toMatchObject({ kind: 'repair', stageId: 'S1', reason: 'stage_artifact_timeout' })
	})

	it('上界判据 2：pending 阶段等待未超过上界 ⇒ 仍 dispatch（不误杀）', () => {
		const f = facts({ chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + AT_LIMIT - 1 }))
			.toMatchObject({ kind: 'dispatch', stageId: 'S1' })
	})

	it('上界判据 3（边界）：等待差值恰好等于上界 ⇒ 不超时（严格 > 而非 >=）', () => {
		const f = facts({ chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + AT_LIMIT }))
			.toMatchObject({ kind: 'dispatch', stageId: 'S1' })
	})

	it('上界判据 4（向后兼容）：opts.nowMs 缺省 ⇒ 不判超时（仍 dispatch）', () => {
		// 既有调用点（3 参）必须**行为不变** ⇒ 缺省即「不判超时」。
		const f = facts({ chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'dispatch', stageId: 'S1' })
	})

	it('上界判据 5（向后兼容）：facts.chainUpdatedAtMs 缺省 ⇒ 不判超时', () => {
		const f = facts()
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + OVER_LIMIT }))
			.toMatchObject({ kind: 'dispatch', stageId: 'S1' })
	})

	it('上界判据 6（优先级）：终态链（awaiting_user）+ 超时条件 ⇒ noop（不是 repair）', () => {
		const f = facts({ state: 'awaiting_user', chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + OVER_LIMIT })).toMatchObject({ kind: 'noop' })
	})

	it('上界判据 7（优先级）：done 阶段 + 超时条件 ⇒ 走 done 分支（不是 stage_artifact_timeout）', () => {
		// ⚠️ 既有实现里 `firstIncomplete` 只选「非 done」或「done 但锚点核验不通过」的阶段
		// ⇒ `advance` 分支当前**不可达** ⇒ 可观测的优先级断言 = **超时判定不得抢占 done 分支**。
		const f = facts({
			chainUpdatedAtMs: SINCE,
			stages: [
				// done 但缺 hash ⇒ 锚点核验不通过（⇒ 被 firstIncomplete 选中 ⇒ 走 done 分支）
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(1).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		const d = decideChainStep(plan, f, digest, { nowMs: SINCE + OVER_LIMIT })
		expect(d).toMatchObject({ kind: 'repair', stageId: 'S1', reason: 'missing_artifact_anchor' })
		expect((d as { reason?: string }).reason).not.toBe('stage_artifact_timeout')
	})

	it('上界判据 8（优先级）：stale 阶段 + 超时条件 ⇒ 仍走自动重跑分支（不是 repair）', () => {
		const f = facts({
			chainUpdatedAtMs: SINCE,
			stages: [
				{ stageId: 'S1', status: 'done', artifactNodeId: 'nS1', artifactHash: 'hS1', autoRerunCount: 0 },
				{ stageId: 'S2', status: 'stale', staleFromStage: 'S1', autoRerunCount: 0 },
				...CHAIN_STAGE_IDS.slice(2).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
			],
		})
		expect(decideChainStep(plan, f, digest, { nowMs: SINCE + OVER_LIMIT }))
			.toMatchObject({ kind: 'autoRerun', stageId: 'S2' })
	})

	it('上界判据 9（优先级）：planDigest 不符 + 超时条件 ⇒ plan_digest_mismatch（不是 timeout）', () => {
		const f = facts({ chainUpdatedAtMs: SINCE })
		expect(decideChainStep(plan, f, 'deadbeefdead', { nowMs: SINCE + OVER_LIMIT }))
			.toMatchObject({ kind: 'repair', stageId: 'S1', reason: 'plan_digest_mismatch' })
	})
})
