import { Inject, Injectable, Optional } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import {
	CHAIN_STAGE_IDS,
	chainImpact,
	chainPlanDigest,
	decideChainStep,
	validateChainPlan,
	type CanvasAction,
	type ChainExecutionFacts,
	type ChainFormat,
	type ChainImpact,
	type ChainPlan,
	type ChainStageFact,
	type ChainStageId,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'
import { isScriptFreezeApproved, ScriptFreezeProjectionService } from './script-freeze-projection.service'

/** 付费执行器注入口：编排层绝不直接调用 run_*，仅 S7 经硬门②确认后的 dispatch 可透传。 */
export interface ChainPaidActions {
	runGenerate?: (...args: unknown[]) => Promise<unknown>
}

/** 阶段执行器（drama-* skill）产出注入口；本服务只做 IO 与合规 op 转换，绝不自行生成业务正文。 */
export interface ChainStageDirective {
	nodeId: string
	content: string
}

/** spec §5.2 每阶段唯一输出产物锚点（与 shared creationChain.ts 校验口径一致）。 */
const STAGE_OUTPUT_ANCHOR: Record<ChainStageId, ChainPlan['stages'][number]['outputAnchor']> = {
	S1: 'story_row',
	S2: 'outline_text',
	S3: 'episode_synopsis_text',
	S4: 'script_text_frozen',
	S5: 'storyboard_table',
	S6: 'delivery_plan',
	S7: 'degrade_delivery',
}

class ChainCanvasWriteError extends Error {
	constructor(readonly outcome: string) {
		super(`governed canvas write not applied: ${outcome}`)
	}
}

/**
 * 七步链服务端 IO 层（spec §5.1 分层不变量）：
 * - 判定全下沉 shared（`validateChainPlan` / `chainImpact` / `decideChainStep`），本服务只做事实组装与合规 op 转换；
 * - 画布正文写入唯一通道 `transactGovernedCanvasOps`（事务 + op 语义 + stagedActions 守卫）；
 * - S4 冻结唯一 producer 仍是 `ScriptFreezeProjectionService.isScriptFreezeApproved` / `projectOnTextWrite`；
 * - `autoRerunCount` 仅在实际派发 `autoRerun` 的事务内递增（`applyImpact` 只标 stale），保证 ≤3 次实际执行。
 */
@Injectable()
export class CreationChainService {
	stageDirectives: Partial<Record<ChainStageId, ChainStageDirective>> = {}

	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Optional() private readonly paid: ChainPaidActions = {},
		@Optional() private readonly scriptFreezeProjection?: ScriptFreezeProjectionService,
	) {}

	compilePlan(format: ChainFormat): ChainPlan {
		const plan: ChainPlan = {
			format,
			stages: CHAIN_STAGE_IDS.map((stageId, idx) => ({
				stageId,
				inputAnchor: idx === 0 ? ['brief'] : [STAGE_OUTPUT_ANCHOR[CHAIN_STAGE_IDS[idx - 1]]],
				outputAnchor: STAGE_OUTPUT_ANCHOR[stageId],
				confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
				paid: stageId === 'S7',
				dependsOn: idx === 0 ? [] : [CHAIN_STAGE_IDS[idx - 1]],
			})),
			gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
		}
		const v = validateChainPlan(plan)
		if (!v.ok) throw new Error(`invalid chain plan: ${v.errors.join('; ')}`)
		return v.plan
	}

	/** 锚点 hash 只从画布真实节点正文计算，禁模型自报。 */
	computeArtifactHash(content: string): string {
		return createHash('sha256').update(content.trim(), 'utf8').digest('hex').slice(0, 12)
	}

	async readFacts(chainId: string, plan: ChainPlan, digest: string): Promise<ChainExecutionFacts> {
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		const rows = (await this.prisma.creationChainStage?.findMany?.({ where: { chainId } })) ?? []
		const stages: ChainStageFact[] = CHAIN_STAGE_IDS.map((stageId) => {
			const r = rows.find((x) => x.stageId === stageId)
			return {
				stageId,
				status: (r?.status ?? 'pending') as ChainStageFact['status'],
				artifactNodeId: r?.artifactNodeId ?? undefined,
				artifactHash: r?.artifactHash ?? undefined,
				autoRerunCount: r?.autoRerunCount ?? 0,
				confirmed: r?.status === 'done',
			}
		})
		const gate = await this.prisma.pendingInterruption?.findFirst?.({
			where: { threadId: chain?.sessionId, status: 'answered' },
			orderBy: { createdAt: 'desc' },
		})
		const pendingScriptFreezeApproved = !!gate && isScriptFreezeApproved({
			status: gate.status,
			questionsJson: gate.questionsJson ?? null,
			answerJson: gate.answerJson ?? null,
		})
		const story = chain?.storyId
			? (await this.prisma.story?.findUnique?.({ where: { id: chain.storyId } }))
				?? (await this.prisma.story?.findFirst?.({ where: { sessionId: chain.sessionId } }))
			: await this.prisma.story?.findFirst?.({ where: { sessionId: chain?.sessionId } })
		return {
			planDigest: chain?.planDigest ?? digest,
			state: (chain?.state ?? 'running') as ChainExecutionFacts['state'],
			stages,
			storyContentHash: story?.contentHash ?? undefined,
			storyLockedVersion: story?.lockedVersion ?? undefined,
			pendingScriptFreezeApproved,
		}
	}

	/**
	 * 用户确认影响面后把受影响阶段标 stale（含真实受影响节点清单）。
	 * ⚠️ 计数裁决：本方法**不**递增 `autoRerunCount`；仅在 tick 实际派发 autoRerun 时事务级递增。
	 */
	async applyImpact(chainId: string, plan: ChainPlan, fromStage: ChainStageId): Promise<ChainImpact> {
		const impact = chainImpact(plan, fromStage)
		const affectedNodeIds: string[] = []
		await this.runInTransaction(async (tx) => {
			const rows = await tx.creationChainStage.findMany({ where: { chainId } })
			for (const stageId of impact.affectedStages) {
				const row = rows.find((x) => x.stageId === stageId)
				if (!row) continue
				if (row.artifactNodeId) affectedNodeIds.push(row.artifactNodeId)
				await tx.creationChainStage.update({
					where: { id: row.id },
					data: { status: 'stale', staleFromStage: fromStage, detail: null },
				})
			}
			await tx.creationChain.update({
				where: { id: chainId },
				data: { state: 'running', currentStage: impact.affectedStages[0] ?? 'S1' },
			})
		})
		return { ...impact, affectedNodeIds }
	}

	/** 单次推进：唯一判定入口 `decideChainStep`，处理全部 7 种决策。 */
	async tick(chainId: string): Promise<ReturnType<typeof decideChainStep>> {
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		if (!chain) return { kind: 'noop' }
		let v: ReturnType<typeof validateChainPlan>
		try {
			v = validateChainPlan(JSON.parse(chain.planJson))
		} catch {
			return this.markRepair(chainId, 'S1', 'invalid_plan_json')
		}
		if (!v.ok) return this.markRepair(chainId, 'S1', 'invalid_plan')

		const facts = await this.readFacts(chainId, v.plan, chain.planDigest)
		const decision = decideChainStep(v.plan, facts, chainPlanDigest(v.plan))
		switch (decision.kind) {
			case 'noop':
				return decision
			case 'complete':
				await this.updateChainState(chainId, 'completed')
				return decision
			case 'advance':
				await this.updateChainState(chainId, 'running', decision.stageId)
				return decision
			case 'handoff':
			case 'repair':
				await this.updateChainState(chainId, decision.kind === 'handoff' ? 'awaiting_user' : 'needs_repair', decision.stageId)
				await this.updateStageDetail(chainId, decision.stageId, decision.reason)
				return decision
			case 'dispatch':
			case 'autoRerun':
				return this.executeDirective(chainId, chain.sessionId, v.plan, facts, decision)
		}
	}

	private async executeDirective(
		chainId: string,
		sessionId: string,
		plan: ChainPlan,
		facts: ChainExecutionFacts,
		decision: Extract<ReturnType<typeof decideChainStep>, { kind: 'dispatch' | 'autoRerun' }>,
	): Promise<ReturnType<typeof decideChainStep>> {
		const stageId = decision.stageId
		const directive = this.stageDirectives[stageId]
		if (!directive || !directive.content.trim()) {
			return this.markRepair(chainId, stageId, 'missing_stage_directive')
		}
		// S4 冻结唯一 producer 守卫：未冻结不得写定稿正文（AC-3 / AC-11）。
		if (stageId === plan.gates.hardFreeze) {
			const stageFact = facts.stages.find((s) => s.stageId === stageId)
			if (!facts.pendingScriptFreezeApproved && !stageFact?.confirmed) {
				await this.updateChainState(chainId, 'awaiting_user', stageId)
				await this.updateStageDetail(chainId, stageId, 'script_freeze_required')
				return { kind: 'handoff', stageId, reason: 'script_freeze_required' }
			}
		}
		// 付费隔离：仅 S7 经确认后的 dispatch 可透传付费执行器；autoRerun 与 S5 永不调用 run_*。
		if (decision.kind === 'dispatch' && stageId === plan.gates.hardExecute && this.paid.runGenerate) {
			await this.paid.runGenerate({ chainId, stageId })
		}

		try {
			await this.runInTransaction(async (tx) => {
				// 把 transactGovernedCanvasOps 绑定到外层 tx：画布 op 写、S4 冻结投影、
				// 阶段 upsert 与 autoRerunCount 递增同事务原子落库（无嵌套事务）。
				const scoped = {
					$transaction: (fn: (client: Prisma.TransactionClient) => Promise<unknown>) => fn(tx),
				} as unknown as Pick<PrismaService, '$transaction'>
				const outcome = await transactGovernedCanvasOps(scoped, sessionId, (canvas) => {
					const exists = canvas.nodes.some((n) => n.id === directive.nodeId)
					const ops: CanvasAction[] = [{
						type: exists ? 'update_node' : 'add_node',
						payload: { id: directive.nodeId, nodeType: 'text', data: { content: directive.content } },
					}]
					return { ops }
				}, { onStaged: 'skip' })
				if (outcome.outcome !== 'applied') throw new ChainCanvasWriteError(outcome.outcome)
				if (stageId === plan.gates.hardFreeze && this.scriptFreezeProjection) {
					await this.scriptFreezeProjection.projectOnTextWrite(tx, sessionId, outcome.canvas, [directive.nodeId])
				}
				const artifactHash = this.computeArtifactHash(directive.content)
				await tx.creationChainStage.upsert({
					where: { chainId_stageId: { chainId, stageId } },
					create: {
						chainId,
						stageId,
						status: 'done',
						artifactNodeId: directive.nodeId,
						artifactHash,
						autoRerunCount: decision.kind === 'autoRerun' ? 1 : 0,
						staleFromStage: null,
						detail: null,
					},
					update: {
						status: 'done',
						artifactNodeId: directive.nodeId,
						artifactHash,
						...(decision.kind === 'autoRerun' ? { autoRerunCount: { increment: 1 } } : {}),
						staleFromStage: null,
						detail: null,
					},
				})
				const idx = CHAIN_STAGE_IDS.indexOf(stageId)
				await tx.creationChain.update({
					where: { id: chainId },
					data: { state: 'running', currentStage: CHAIN_STAGE_IDS[idx + 1] ?? stageId },
				})
			})
		} catch (err) {
			const reason = err instanceof ChainCanvasWriteError ? `canvas_${err.outcome}` : 'stage_execution_failed'
			return this.markRepair(chainId, stageId, reason)
		}
		return decision
	}

	private async runInTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
		if (typeof this.prisma.$transaction === 'function') {
			return this.prisma.$transaction(fn)
		}
		return fn(this.prisma as unknown as Prisma.TransactionClient)
	}

	private async updateChainState(chainId: string, state: string, currentStage?: ChainStageId): Promise<void> {
		await this.prisma.creationChain?.update?.({
			where: { id: chainId },
			data: { state, ...(currentStage ? { currentStage } : {}) },
		})
	}

	private async updateStageDetail(chainId: string, stageId: ChainStageId, detail: string): Promise<void> {
		await this.prisma.creationChainStage?.updateMany?.({
			where: { chainId, stageId },
			data: { detail },
		})
	}

	private async markRepair(chainId: string, stageId: ChainStageId, reason: string) {
		await this.updateChainState(chainId, 'needs_repair', stageId)
		await this.updateStageDetail(chainId, stageId, reason)
		return { kind: 'repair' as const, stageId, reason }
	}
}
