import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Optional, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import { CHAIN_STAGE_IDS, type ChainImpact, type ChainStageId } from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { AuthGuard } from '../auth/auth.guard'
import { PrismaService } from '../prisma/prisma.service'
import { ChainConfirmError, ChainReentryEvidenceError, ChainStateEvidenceError, CreationChainService } from './creation-chain.service'
import { CreationChainRunner } from './creation-chain.runner'

/** POST impact/preview|confirm 仅允许从 S1..S6 回溯（S7 为终态，无下游）。 */
const IMPACT_FROM_STAGES: readonly ChainStageId[] = CHAIN_STAGE_IDS.slice(0, 6)
const CONFIRM_STAGES = ['S4', 'S7'] as const
type ConfirmStageId = (typeof CONFIRM_STAGES)[number]

/**
 * 七步链读/确认/回溯端点（spec §6.2 / AC-9 / G-3）：
 * - `GET /api/creation-chains/:sessionId`：**默认只读**，无链返回 `null`（HTTP 200）且零写库；
 *   仅 `?create=true` 才在 `$transaction` 内建链 + 7 阶段 + `runner.register`（商业/纯生成画布绝不静默建链）；
 * - `POST /api/creation-chains/:chainId/impact/preview`：纯 `chainImpact` + `affectedNodeIds` 映射，零写库；
 *   旧 `POST /impact` 指向同一 preview，杜绝误调用写库；
 * - `POST /api/creation-chains/:chainId/impact/confirm`：用户显式确认后调用 `applyImpact` + `runner.register`；
 * - `POST /api/creation-chains/:chainId/confirm`：清 S4/S7 硬门 stale 并恢复 `running` + `runner.register`。
 */
@Controller('creation-chains')
@UseGuards(AuthGuard)
export class CreationChainController {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Inject(CreationChainService) private readonly service: CreationChainService,
		@Optional() private readonly runner?: CreationChainRunner,
	) {}

	@Get(':sessionId')
	async getBySession(
		@Param('sessionId') sessionId: string,
		@Req() req: { user: { sub: string } },
		@Query('create') create?: string | boolean | { create?: boolean },
	) {
		if (!sessionId) throw new BadRequestException('sessionId required')
		// 只读模式也必须先做会话归属校验（404/403 与建链模式一致），绝不泄漏他人链路存在性
		const createRequested = create === 'true' || create === true || (typeof create === 'object' && create?.create === true)
		await this.assertSessionOwner(sessionId, req.user.sub)
		let chain = await this.prisma.creationChain.findFirst({
			where: { sessionId },
			orderBy: { createdAt: 'desc' },
		})
		if (!chain && createRequested) {
			const plan = this.service.compilePlan('drama_short')
			try {
				chain = await this.prisma.$transaction(async (tx) => {
					const existing = await tx.creationChain.findFirst({ where: { sessionId } })
					if (existing) {
						this.runner?.register(existing.id)
						return existing
					}
					const created = await tx.creationChain.create({
						data: {
							sessionId,
							format: 'drama_short',
							planJson: JSON.stringify(plan),
							planDigest: chainPlanDigest(plan),
							state: 'running',
							currentStage: 'S1',
						},
					})
					await tx.creationChainStage.createMany({
						data: CHAIN_STAGE_IDS.map((stageId) => ({ chainId: created.id, stageId, status: 'pending' })),
					})
					this.runner?.register(created.id)
					return created
				})
			} catch (err) {
				// 并发建链撞 sessionId 唯一索引 ⇒ 幂等复用胜出者（Prisma P2002）
				if (!this.isUniqueViolation(err)) throw err
				chain = await this.prisma.creationChain.findFirst({ where: { sessionId } })
				if (!chain) throw err
				this.runner?.register(chain.id)
			}
		}
		if (!chain) return null
		this.runner?.register(chain.id)
		const plan = this.service.compilePlan(chain.format as 'drama_short' | 'drama_long')
		const facts = await this.service.readFacts(chain.id, plan, chain.planDigest)
		return {
			id: chain.id,
			sessionId: chain.sessionId,
			storyId: chain.storyId,
			format: chain.format,
			state: chain.state,
			currentStage: chain.currentStage,
			planDigest: chain.planDigest,
			plan,
			stages: facts.stages,
			facts,
		}
	}

	/** 纯只读影响面预览（零写库）。 */
	@Post(':chainId/impact/preview')
	async previewChainImpact(
		@Param('chainId') chainId: string,
		@Body() body: { fromStage?: unknown },
		@Req() req: { user: { sub: string } },
	): Promise<ChainImpact> {
		return this.runPreviewImpact(chainId, body, req.user.sub)
	}

	/** 旧 POST /impact 兼容别名：同样只做预览，零写库，杜绝误调用标 stale。 */
	@Post(':chainId/impact')
	async legacyImpact(
		@Param('chainId') chainId: string,
		@Body() body: { fromStage?: unknown },
		@Req() req: { user: { sub: string } },
	): Promise<ChainImpact> {
		return this.runPreviewImpact(chainId, body, req.user.sub)
	}

	private async runPreviewImpact(
		chainId: string,
		body: { fromStage?: unknown },
		userId: string,
	): Promise<ChainImpact> {
		const { chain, fromStage } = await this.assertImpactRequest(chainId, body, userId)
		const plan = this.service.compilePlan(chain.format as 'drama_short' | 'drama_long')
		return this.service.previewImpact(chainId, plan, fromStage)
	}

	/** 用户显式确认影响面后才真正标 stale，并立即纳入 runner 活跃集合（G-3 ≤5s）。 */
	@Post(':chainId/impact/confirm')
	async confirmChainImpact(
		@Param('chainId') chainId: string,
		@Body() body: { fromStage?: unknown; evidence?: unknown },
		@Req() req: { user: { sub: string } },
	): Promise<ChainImpact> {
		const { chain, fromStage } = await this.assertImpactRequest(chainId, body, req.user.sub)
		if (chain.state === 'completed' || chain.state === 'cancelled') {
			throw new BadRequestException('chain is terminal')
		}
		const evidence = typeof body?.evidence === 'string' ? body.evidence : undefined
		const plan = this.service.compilePlan(chain.format as 'drama_short' | 'drama_long')
		try {
			const impact = await this.service.applyImpact(chainId, plan, fromStage, { evidence })
			this.runner?.register(chain.id)
			return impact
		} catch (err) {
			if (err instanceof ChainStateEvidenceError) throw new BadRequestException(err.message)
			if (err instanceof ChainReentryEvidenceError) throw new BadRequestException(err.message)
			throw err
		}
	}

	/** 硬门阶段显式确认恢复（S4 需冻结批准，S7 需执行确认）。 */
	@Post(':chainId/confirm')
	async confirmHardStage(
		@Param('chainId') chainId: string,
		@Body() body: { stageId?: unknown },
		@Req() req: { user: { sub: string } },
	): Promise<{ stageId: ConfirmStageId; state: 'running' }> {
		if (!chainId) throw new BadRequestException('chainId required')
		const stageId = body?.stageId
		if (typeof stageId !== 'string' || !(CONFIRM_STAGES as readonly string[]).includes(stageId)) {
			throw new BadRequestException('stageId must be S4 or S7')
		}
		const chain = await this.assertChainOwner(chainId, req.user.sub)
		if (chain.state === 'completed' || chain.state === 'cancelled') {
			throw new BadRequestException('chain is terminal')
		}
		const plan = this.service.compilePlan(chain.format as 'drama_short' | 'drama_long')
		try {
			await this.service.confirmHardStage(chainId, plan, stageId as ConfirmStageId)
		} catch (err) {
			if (err instanceof ChainConfirmError) throw new BadRequestException(err.message)
			throw err
		}
		this.runner?.register(chain.id)
		return { stageId: stageId as ConfirmStageId, state: 'running' }
	}

	private async assertImpactRequest(
		chainId: string,
		body: { fromStage?: unknown },
		userId: string,
	): Promise<{ chain: NonNullable<Awaited<ReturnType<PrismaService['creationChain']['findUnique']>>>; fromStage: ChainStageId }> {
		if (!chainId) throw new BadRequestException('chainId required')
		const fromStage = body?.fromStage
		if (typeof fromStage !== 'string' || !(IMPACT_FROM_STAGES as readonly string[]).includes(fromStage)) {
			throw new BadRequestException('fromStage must be one of S1..S6')
		}
		const chain = await this.assertChainOwner(chainId, userId)
		return { chain, fromStage: fromStage as ChainStageId }
	}

	private async assertChainOwner(chainId: string, userId: string) {
		const chain = await this.prisma.creationChain.findUnique({ where: { id: chainId } })
		if (!chain) throw new BadRequestException('chain not found')
		await this.assertSessionOwner(chain.sessionId, userId)
		return chain
	}

	/** AuthGuard 只验签：会话归属必须逐端点比对 owner，防越权读写他人链路。 */
	private async assertSessionOwner(sessionId: string, userId: string): Promise<void> {
		const session = await this.prisma.session.findUnique({
			where: { id: sessionId },
			select: { userId: true },
		})
		if (!session) throw new NotFoundException('会话不存在')
		if (session.userId !== userId) throw new ForbiddenException('此画布不属于当前账号')
	}

	private isUniqueViolation(err: unknown): boolean {
		return typeof err === 'object' && err !== null
			&& 'code' in err && (err as { code?: unknown }).code === 'P2002'
	}
}
