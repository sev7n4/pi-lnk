import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Optional, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import { CHAIN_STAGE_IDS, type ChainFormat, type ChainImpact, type ChainStageId } from '@lnkpi/shared'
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
 * 建链 `format` 闭集（spec P3 D4）：篇幅参数**不是题材策略**，只有短剧 / 长剧集两档。
 * ⛔ 闭集外一律 400（`invalid_chain_format`）+ 零写库 —— 不做「就近归一化」，
 *    也不接受空串（`?format=` 视为非法，避免调用方以为已显式指定）。
 */
const CHAIN_FORMATS: readonly ChainFormat[] = ['drama_short', 'drama_long']

/** S1 阶段 id（D16：S1 的完成判据 = Story 行就绪 ⇒ 建链即完成 ⇒ 链从 S2 开始推进）。 */
const S1_STAGE_ID = 'S1' as const
/** S1 的**后继**阶段 id（链从它开始推进）。 */
const S1_NEXT_STAGE_ID = CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(S1_STAGE_ID) + 1] ?? S1_STAGE_ID

/**
 * 解析建链请求的 `format` 参数。
 * - 缺省（undefined / null）⇒ `drama_short`；
 * - 闭集内 ⇒ 原值；
 * - 其余（空串 / 其它字面量）⇒ `BadRequestException`（HTTP 400，reason=`invalid_chain_format`）。
 */
function parseChainFormat(raw: unknown): ChainFormat {
	if (raw === undefined || raw === null) return 'drama_short'
	if (typeof raw === 'string' && (CHAIN_FORMATS as readonly string[]).includes(raw)) {
		return raw as ChainFormat
	}
	throw new BadRequestException({
		reason: 'invalid_chain_format',
		message: `invalid_chain_format：format 必须是 ${CHAIN_FORMATS.join(' / ')}`,
	})
}

/**
 * 剧情项目门的**唯一拒绝原因**（单一来源）：
 * 事务内建链门与 P2002 兜底门（事务外）必须口径完全一致 ⇒ 同一工厂函数产出。
 */
function storyProjectGateError(): BadRequestException {
	return new BadRequestException({
		reason: 'session_not_story_project',
		message: 'session_not_story_project：当前画布不属于任何剧情项目（Story），不得建立七步链路',
	})
}

/**
 * 七步链读/确认/回溯端点（spec §6.2 / AC-9 / G-3）：
 * - `GET /api/creation-chains/:sessionId`：**默认只读**，无链返回 `null`（HTTP 200）且零写库；
 *   仅 `?create=true` 才在 `$transaction` 内建链 + 7 阶段 + `runner.register`；
 * - ⭐ **P3-M1 入口硬分流**（spec P3 D3/D4/D8、AC-4/5/6/8）：
 *   - 建链的唯一合法入口 = 「该 session 归属某个 `Story` 项目」⇒ 判据落在**事务内、
 *     `creationChain.create` 之前**，查不到 ⇒ HTTP 400（reason=`session_not_story_project`）
 *     且**零 `CreationChain` 行**（商业 / 纯生成画布绝不建链）；
 *   - `?format=` 是**闭集**篇幅参数（`drama_short` / `drama_long`，缺省 `drama_short`），
 *     非法值 ⇒ 400（reason=`invalid_chain_format`）+ 零建链；
 *     ⚠️ **该校验只发生在建链路径上**（P3-M1 复审 F1）：纯读请求带非法 `?format=` 仍 200，
 *       已存在的链也**完全忽略** `?format=`（链内不可切换 ⇒ 取库里的 format）；
 *   - **已存在的链一律取库里的 `format`**（链内不可切换），读路径不因「当前查不到 Story」而 400；
 * - ⭐⭐ **P3-M3 补全 D16（S1 建链即完成）**：建链事务内把 **S1 直接写成 `done`**
 *   （锚点 = 计划契约里的 S1 输出锚点 = Story 行；hash = Story 行的确定性摘要），
 *   链的 `currentStage` 从 S1 改为 **S2** ⇒ 链从 S2 开始推进，S1 不再是第一 tick 的必然撞点；
 *   ⚠️ 同事务 ⇒ 失败一起回滚 ⇒ 零半成品链；⛔ 零 schema 变更 / 零迁移；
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
		@Query('format') format?: string,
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
			// ⚠️ P3-M1 复审 F1：`format` 闭集校验**只在建链路径上**执行。
			//    读路径（无 create / 已有链）完全不看 `format` ⇒ 纯读请求带非法 format 不再 400。
			//    门仍在 create 之前 ⇒ 非法 format ⇒ 400 + 零 `creationChain.create`。
			const requestedFormat = parseChainFormat(format)
			const plan = this.service.compilePlan(requestedFormat)
			try {
				chain = await this.prisma.$transaction(async (tx) => {
					const existing = await tx.creationChain.findFirst({ where: { sessionId } })
					if (existing) {
						this.runner?.register(existing.id)
						return existing
					}
					// ⭐ P3-M1 C1 入口硬分流（唯一防线）：建链入口 = 「session 归属某个 Story 项目」。
					//    判据落在**事务内、create 之前** ⇒ 拒绝时事务回滚，零 CreationChain 行（并发也不漏行）。
					//    判据是**结构性归属**，不是关键词猜测，也不让模型判断「这是不是剧情」。
					// ⚠️ P3-M1 复审 F3：判据 = 「**本用户的** Story 归属本 session」（带 userId 过滤），
					//    与 web 的 `GET /api/stories`（服务端同样带 userId 过滤）口径一致 ⇒ 判据同源。
					const story = await tx.story.findFirst({ where: { sessionId, userId: req.user.sub } })
					if (!story) {
						throw storyProjectGateError()
					}
					// ⭐⭐ D16（S1 完成判据）：**S1 的产出就是 Story 行**（代码契约 SSOT：
					//    `CHAIN_STAGE_OUTPUT_ANCHOR.S1 = 'story_row'` 且 `CHAIN_STAGE_INPUT_ANCHOR.S2 = ['story_row']`）
					//    ⇒ **建链成功即把 S1 标 `done`**，链从 S2 开始推进。
					//    依据：① 代码契约（见上）；② 建链门已保证「本用户的 Story 归属本 session」
					//    ⇒ Story 行**必然存在**（就绪判据 = Story 行存在，不看 `Story.status`
					//    —— 该列全仓无写入方 ⇒ 不可作判据）；③ 上位规格 §5.3「S1 软门**不进入**
					//    `awaiting_user`，仅展示确认卡并继续推进」⇒ S1 不阻断推进。
					// ⚠️ 锚点 id 取**计划契约**里的 S1 输出锚点（shared 常量口径）⇒ 禁硬编码字面量。
					const s1Contract = plan.stages.find((s) => s.stageId === S1_STAGE_ID)
					if (!s1Contract) throw new Error('chain_plan_missing_s1_contract')
					// hash = Story 行的确定性摘要（`title` / `synopsis` / `episodeCount`）
					// ⇒ 用既有 `computeArtifactHash`（⛔ 不新造 hash 算法）。
					const s1ArtifactHash = this.service.computeArtifactHash(JSON.stringify({
						title: story.title,
						synopsis: story.synopsis ?? '',
						episodeCount: story.episodeCount,
					}))
					const created = await tx.creationChain.create({
						data: {
							sessionId,
							// P3-M1 C2：storyId 落库（消掉「CreationChain.storyId 从不写入」的空字段缺陷）。
							storyId: story.id,
							format: requestedFormat,
							planJson: JSON.stringify(plan),
							planDigest: chainPlanDigest(plan),
							state: 'running',
							// ⭐ D16：S1 随建链完成 ⇒ 链从 **S1 的后继**开始推进。
							currentStage: S1_NEXT_STAGE_ID,
						},
					})
					// ⚠️ 同事务 ⇒ S1 标记失败会连同建链一起回滚 ⇒ 零半成品链（无「有链但 S1 悬空」）。
					await tx.creationChainStage.createMany({
						data: CHAIN_STAGE_IDS.map((stageId) => (stageId === S1_STAGE_ID
							? {
								chainId: created.id,
								stageId,
								status: 'done',
								artifactNodeId: s1Contract.outputAnchor,
								artifactHash: s1ArtifactHash,
								confirmed: true,
								autoRerunCount: 0,
								staleFromStage: null,
								detail: null,
							}
							: { chainId: created.id, stageId, status: 'pending' })),
					})
					this.runner?.register(created.id)
					return created
				})
			} catch (err) {
				// 并发建链撞 sessionId 唯一索引 ⇒ 幂等复用胜出者（Prisma P2002）
				if (!this.isUniqueViolation(err)) throw err
				chain = await this.prisma.creationChain.findFirst({ where: { sessionId } })
				if (!chain) throw err
				// ⭐ P3-M1 复审 F2：P2002 兜底分支**也必须过剧情项目门**（纵深防御）。
				//    事务已回滚 ⇒ 校验必须在**事务外**做（this.prisma），口径与事务内建链门完全一致
				//    （含 F3 的 userId 过滤）⇒ 查不到 ⇒ 400，且**不返回那条链**。
				await this.assertStoryProjectOwner(sessionId, req.user.sub)
				this.runner?.register(chain.id)
			}
		}
		if (!chain) return null
		this.runner?.register(chain.id)
		// 已存在的链：**一律取库里的 format**（请求里的 ?format= 不改写既有链 ⇒ 链内不可切换）。
		const plan = this.service.compilePlan(chain.format as ChainFormat)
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

	/**
	 * 剧情项目门（**事务外**版本）：判据与事务内建链门**完全一致**（含 userId 过滤）——
	 * 「本用户的 Story 归属本 session」。查不到 ⇒ 400（reason=`session_not_story_project`）。
	 * ⛔ 绝不返回任何链（纵深防御：P2002 兜底路径也不得绕过门）。
	 */
	private async assertStoryProjectOwner(sessionId: string, userId: string): Promise<void> {
		const story = await this.prisma.story.findFirst({ where: { sessionId, userId } })
		if (!story) throw storyProjectGateError()
	}

	private isUniqueViolation(err: unknown): boolean {
		return typeof err === 'object' && err !== null
			&& 'code' in err && (err as { code?: unknown }).code === 'P2002'
	}
}
