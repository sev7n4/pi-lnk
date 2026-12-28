import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import { CHAIN_STAGE_IDS, chainPlanDigest, type ChainImpact, type ChainStageId } from '@lnkpi/shared'
import { AuthGuard } from '../auth/auth.guard'
import { PrismaService } from '../prisma/prisma.service'
import { CreationChainService } from './creation-chain.service'

/** POST /creation-chains/:chainId/impact 仅允许从 S1..S6 回溯（S7 为终态，无下游）。 */
const IMPACT_FROM_STAGES: readonly ChainStageId[] = CHAIN_STAGE_IDS.slice(0, 6)

/**
 * 七步链读/回溯端点（Task 6 `creationChainApi` 消费）：
 * - `GET /api/creation-chains/:sessionId`：读会话已有链；无链则按 `compilePlan('drama_short')` 建链
 *   （画布按需使用）；`?create=false` 为只读模式：无链返回 `null`（HTTP 200）且零写库
 *   （故事列表等批量展示入口使用，浏览项目不得静默建链）；
 * - `POST /api/creation-chains/:chainId/impact`：用户确认影响面后调用 `applyImpact`。
 */
@Controller('creation-chains')
@UseGuards(AuthGuard)
export class CreationChainController {
	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Inject(CreationChainService) private readonly service: CreationChainService,
	) {}

	@Get(':sessionId')
	async getBySession(
		@Param('sessionId') sessionId: string,
		@Req() req: { user: { sub: string } },
		@Query('create') create?: string | boolean | { create?: boolean },
	) {
		if (!sessionId) throw new BadRequestException('sessionId required')
		// 只读模式也必须先做会话归属校验（404/403 与默认模式一致），绝不泄漏他人链路存在性
		const readOnly = create === 'false' || create === false || (typeof create === 'object' && create?.create === false)
		await this.assertSessionOwner(sessionId, req.user.sub)
		let chain = await this.prisma.creationChain.findFirst({
			where: { sessionId },
			orderBy: { createdAt: 'desc' },
		})
		if (!chain) {
			if (readOnly) return null
			const plan = this.service.compilePlan('drama_short')
			chain = await this.prisma.creationChain.create({
				data: {
					sessionId,
					format: 'drama_short',
					planJson: JSON.stringify(plan),
					planDigest: chainPlanDigest(plan),
					state: 'running',
					currentStage: 'S1',
				},
			})
			const createdChainId = chain.id
			await this.prisma.creationChainStage.createMany({
				data: CHAIN_STAGE_IDS.map((stageId) => ({ chainId: createdChainId, stageId, status: 'pending' })),
			})
		}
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

	@Post(':chainId/impact')
	async applyChainImpact(
		@Param('chainId') chainId: string,
		@Body() body: { fromStage?: unknown },
		@Req() req: { user: { sub: string } },
	): Promise<ChainImpact> {
		if (!chainId) throw new BadRequestException('chainId required')
		const fromStage = body?.fromStage
		if (typeof fromStage !== 'string' || !(IMPACT_FROM_STAGES as readonly string[]).includes(fromStage)) {
			throw new BadRequestException('fromStage must be one of S1..S6')
		}
		const chain = await this.prisma.creationChain.findUnique({ where: { id: chainId } })
		if (!chain) throw new BadRequestException('chain not found')
		await this.assertSessionOwner(chain.sessionId, req.user.sub)
		if (chain.state === 'completed' || chain.state === 'cancelled') {
			throw new BadRequestException('chain is terminal')
		}
		const plan = this.service.compilePlan(chain.format as 'drama_short' | 'drama_long')
		return this.service.applyImpact(chainId, plan, fromStage as ChainStageId)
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
}
