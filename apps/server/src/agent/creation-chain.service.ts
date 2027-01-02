import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import {
	CHAIN_PER_EPISODE_STAGES,
	CHAIN_REENTRY_PRECONDITIONS,
	CHAIN_STAGE_IDS,
	chainImpact,
	classifyEpisodeSet,
	checkDegradeDelivery,
	checkRequiredProducts,
	compileChainPlan,
	decideChainStep,
	deliveryPlanDigest,
	DISCOVERY_S3_SYNOPSIS_PATTERN,
	DISCOVERY_S4_SCRIPT_PATTERN,
	discoverStageArtifacts,
	discoveryNodeTitle,
	isVideoTimelineRenderEnabled,
	resolveVideoModelCapabilities,
	resolveEpisodeScriptForStoryboard,
	stageArtifactNodeIds,
	serializeStoryboardScriptToTable,
	storyboardEpisodeOf,
	storyboardToClips,
	validateChainPlan,
	validateDeliveryPlan,
	validateStoryboardFidelity,
	validateStoryboardScript,
	validateStoryboardTable,
	type CanvasAction,
	type CanvasData,
	type ChainExecutionFacts,
	type ChainFormat,
	type ChainImpact,
	type ChainLengthProfile,
	type ChainPlan,
	type ChainStageFact,
	type ChainStageId,
	type DeliveryPlan,
	type StoryboardScript,
	type TimelineExport,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { PrismaService } from '../prisma/prisma.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'
import { DeliveryExecutionService } from './delivery-execution.service'
import { DeliveryRunnerService } from './delivery-runner.service'
import { computeScriptFreezeManifestHash, gateHasScriptFreezeIntent, readScriptFreezeApproval, ScriptFreezeProjectionService, verifyScriptFreeze } from './script-freeze-projection.service'

/** S1 阶段 id（D16：S1 的完成判据 = Story 行就绪 ⇒ 建链即完成 ⇒ 链从 S2 开始推进）。 */
const S1_STAGE_ID = 'S1' as const
/** S1 的后继阶段 id（链从它开始推进）。 */
const S1_NEXT_STAGE_ID = CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(S1_STAGE_ID) + 1] ?? S1_STAGE_ID

/**
 * 剧情项目门的**唯一拒绝原因**（单一来源）：控制器与自动建链共用。
 */
export function storyProjectGateError(): BadRequestException {
	return new BadRequestException({
		reason: 'session_not_story_project',
		message: 'session_not_story_project：当前画布不属于任何剧情项目（Story），不得建立七步链路',
	})
}

/**
 * ⭐ 2026-12-29 用户裁决：**停滞宽限窗口**（10 分钟，禁造数）。
 * 仅在「agent 已收工 + 无活门 + 画布/事件账本均无变化」时才判停滞；
 * 废止原 30 分钟墙钟上界（spec `2026-12-29-creation-chain-auto-create-liveness-freeze-design.md` §4.2）。
 */
export const CHAIN_STALL_GRACE_MS = 10 * 60 * 1000

/**
 * 参数卡「单集格式 / 时长」题的**结构化判据**（生产 DB 实测：
 * 旧卡 `id='format'`，当前 `drama-script-writing` 步骤 1 动态生成 `id='duration'`）。
 * ⛔ 只读 `PendingInterruption.questionsJson` 的结构化题目/选项，绝不读用户提示词、不猜模型意图。
 */
const AUTO_CREATE_PARAM_QUESTION_IDS: readonly string[] = ['format', 'duration']
const AUTO_CREATE_PARAM_QUESTION_TEXT = /格式|时长|形式/
const AUTO_CREATE_PARAM_OPTION = /(?:60\s*[–-]\s*90|秒\/集|短剧|漫剧|短片|\d+\s*[-–]\s*\d+\s*min|\d+s)/i

function findParameterFormatQuestion(questions: unknown): { id: string } | null {
	if (!Array.isArray(questions)) return null
	for (const q of questions) {
		if (!q || typeof q !== 'object') continue
		const item = q as { id?: unknown; question?: unknown; options?: unknown }
		if (typeof item.id !== 'string' || !item.id.trim()) continue
		const idHit = AUTO_CREATE_PARAM_QUESTION_IDS.includes(item.id)
		const textHit = typeof item.question === 'string'
			&& AUTO_CREATE_PARAM_QUESTION_TEXT.test(item.question)
			&& Array.isArray(item.options)
			&& item.options.some((o) => o && typeof o === 'object'
				&& AUTO_CREATE_PARAM_OPTION.test(
					`${String((o as { label?: unknown }).label ?? '')} ${String((o as { value?: unknown }).value ?? '')}`,
				))
		if (idHit || textHit) return { id: item.id }
	}
	return null
}

/**
 * D6 复测补强（2027-01-02）：真实普通用户流程里，`drama-script-writing` 步骤 1 的参数卡
 * 并不总带 `format`/`duration` 题——生产实测 s1 首卡是 `subject`「短剧的题材/内容从哪来？」
 * + `scale`「篇幅/集数怎么定？」（超时），续卡 `genre`「选哪个原创题材方向？」被作答。
 * 只认 format 题 ⇒ 自动建链永不触发。故补一条**结构化戏剧信号**：本轮 answered 门的作答
 * 非空，且当前门或同线程近期门的题面/选项含 `短剧|漫剧|微短剧` 语义 ⇒ 视为短剧参数作答。
 * 仍只读 `PendingInterruption.questionsJson / answerJson`，不读用户提示词、不猜模型意图。
 */
const AUTO_CREATE_DRAMA_GATE_SIGNAL = /短剧|漫剧|微短剧/

/**
 * 回扫（rescueMissingChains）缺省窗口：与 `CreationChainRunner.RECOVER_LOOKBACK_MS` 同语义（2h）
 * ——更早的存量会话走显式建链门 `?create=true`（产品合法路径），不做全量历史回扫。
 */
const RESCUE_DEFAULT_LOOKBACK_MS = 2 * 60 * 60 * 1000
const RESCUE_DEFAULT_TAKE = 50

function questionsCarryDramaSignal(questions: unknown): boolean {
	if (!Array.isArray(questions)) return false
	for (const q of questions) {
		if (!q || typeof q !== 'object') continue
		const item = q as { question?: unknown; options?: unknown }
		if (typeof item.question === 'string' && AUTO_CREATE_DRAMA_GATE_SIGNAL.test(item.question)) return true
		if (!Array.isArray(item.options)) continue
		for (const o of item.options) {
			if (!o || typeof o !== 'object') continue
			const opt = o as { label?: unknown; value?: unknown; description?: unknown }
			const text = `${String(opt.label ?? '')} ${String(opt.value ?? '')} ${String(opt.description ?? '')}`
			if (AUTO_CREATE_DRAMA_GATE_SIGNAL.test(text)) return true
		}
	}
	return false
}

/**
 * ⭐ 2027-01-01（规格 D9 / 修 F-11）：参数卡「集数」结构化题（skill 步骤 1 约定题 id = `episode_count`）。
 * `Story.episodeCount` 是既有列（Prisma 缺省 1，此前只由 StoriesPage 创建时填）⇒
 * 不补写入源，逐集 `partial` 判定对「缺省 1」的链就是死代码。
 */
const AUTO_CREATE_EPISODE_QUESTION_ID = 'episode_count'
const AUTO_CREATE_EPISODE_QUESTION_TEXT = /集数|几集|多少集/

function findEpisodeCountQuestion(questions: unknown): { id: string } | null {
	if (!Array.isArray(questions)) return null
	for (const q of questions) {
		if (!q || typeof q !== 'object') continue
		const item = q as { id?: unknown; question?: unknown }
		if (typeof item.id !== 'string' || !item.id.trim()) continue
		if (item.id === AUTO_CREATE_EPISODE_QUESTION_ID) return { id: item.id }
		if (typeof item.question === 'string' && AUTO_CREATE_EPISODE_QUESTION_TEXT.test(item.question)) {
			return { id: item.id }
		}
	}
	return null
}

/**
 * 解析「集数」结构化答案：**只接受恰好一个整数**的答案（`8` / `8 集` / `12 集（推荐）`）；
 * 区间或多值（`8–12 集`）一律不写（区间不是确定的 N，猜了就是造数）；合法范围 2..99。
 * 解析不了 ⇒ 返回 null（调用方保持原值、不报错：AC-10）。
 */
export function parseEpisodeCountAnswer(questions: unknown, answers: unknown): number | null {
	const question = findEpisodeCountQuestion(questions)
	if (!question) return null
	if (!answers || typeof answers !== 'object') return null
	const raw = (answers as Record<string, unknown>)[question.id]
	const parts = Array.isArray(raw)
		? raw.map((v) => String(v ?? ''))
		: typeof raw === 'string' ? [raw] : []
	const text = parts.join(' ').trim()
	if (!text) return null
	const nums = [...new Set((text.match(/\d+/g) ?? []).map((v) => Number(v)))]
	if (nums.length !== 1) return null
	const n = nums[0]!
	return Number.isInteger(n) && n >= 2 && n <= 99 ? n : null
}

/** 链行形状（与 Prisma `CreationChain` 模型逐字段对齐，供控制器零额外读回消费）。 */
export interface CreationChainRow {
	id: string
	storyId: string | null
	sessionId: string
	format: string
	planJson: string
	planDigest: string
	state: string
	currentStage: string
	createdAt: Date
	updatedAt: Date
}

/** 付费执行器注入口：编排层绝不直接调用 run_*，仅 S7 经硬门②确认后的 dispatch 可透传。 */
export interface ChainPaidActions {
	runGenerate?: (...args: unknown[]) => Promise<unknown>
}

/** 阶段执行器（drama-* skill）产出注入口；本服务只做 IO 与合规 op 转换，绝不自行生成业务正文。
 *  `nodeId`/`content` 供单产物阶段（S1/S2/S4）便捷使用；
 *  `nodes` 供 S3「一集一节点」等多产物阶段锚定全集（AC-2 / Important 6）。 */
export interface ChainStoryboardDirective {
	/** S5 镜头表正文（与 directive.content 逐字一致，服务只做机检不生成正文） */
	table: string
	/** 目标模型 key，用于 resolveVideoModelCapabilities(...).maxDuration 真值 */
	modelKey: string
	gatewayModelId?: string
	/** 真实资产/基准卡画布节点 id 全集 */
	assetNodeIds: string[]
	/** 分组键（V01）/ 裸镜键（S03）→ 真实资产节点 id */
	nodeBindings?: Record<string, string>
}

/**
 * S5 机检输入元数据（`node.data.storyboard` 落库形态）——**directive 注入**与
 * **画布回读**两条来源同形 ⇒ 机检判定只有一份口径（`verifyStoryboardMachineCheck`）。
 */
export interface ChainStoryboardMeta {
	table?: string
	modelKey?: string
	gatewayModelId?: string
	/** 可选：分镜所属集号锚点（1..99；D2 契约，表单/agent 写入） */
	episode?: number
	assetNodeIds?: string[]
	nodeBindings?: Record<string, string>
	/** 可选：结构化分镜脚本（编辑面真源）。缺省 = 旧路径（纯 markdown 镜头表继续合法）。 */
	script?: StoryboardScript
}

export interface ChainS6CompileDirective {
	modelKey: string
	gatewayModelId?: string
	/** timeline.export 六字段真值；缺失即拒绝 */
	timelineExport: TimelineExport
	goal?: string
	/** 可选覆盖绑定（默认取 S5 storyboard.nodeBindings） */
	nodeBindings?: Record<string, string>
}

export interface ChainStageDirective {
	nodeId?: string
	content?: string
	nodes?: Array<{ nodeId: string; content: string }>
	/** S5 镜头表机检输入（由 drama-storyboard 执行器注入） */
	storyboard?: ChainStoryboardDirective
	/** S6 确定性编译输入（服务按 S5 真实落库镜头表重算，拒绝自报计划） */
	compilePlan?: ChainS6CompileDirective
	/** S6 可选自报计划：必须等于确定性重算结果，否则 delivery_plan_drift */
	deliveryPlan?: unknown
}

export class ChainStateEvidenceError extends Error {
	constructor(readonly state: string) {
		super(`chain_state_${state}_requires_evidence`)
	}
}

/** 修复重入证据键非法（D-R1：证据键必须是**前置条件名**闭集内的值，不是动作 kind）。 */
export class ChainReentryEvidenceError extends Error {
	constructor(readonly evidence: string) {
		super('chain_reentry_evidence_invalid')
	}
}

/** 集内影响面校验失败（spec 2027-01-01-per-episode-impact-rerun-design.md §6 reason 闭集）。
 *  控制器映射为 `BadRequestException(reason)`；reason ∈ episode_not_scopable / episode_out_of_range /
 *  episode_stage_not_done / episode_node_not_found（episode_invalid 在控制器 parse 层拦）。 */
export class ChainEpisodeError extends Error {
	constructor(public readonly reason: string) {
		super(reason)
	}
}

export class ChainConfirmError extends Error {
	constructor(readonly reason: string) {
		super(reason)
	}
}

/** 读取 `CreationChainStage.artifactNodeIds` 的 JSON 数组（SQLite 标量列表以 JSON 字符串存储）。 */
export function parseArtifactNodeIds(raw: unknown): string[] | undefined {
	if (typeof raw !== 'string' || !raw.trim()) return undefined
	try {
		const parsed = JSON.parse(raw)
		if (!Array.isArray(parsed)) return undefined
		const ids = parsed.filter((x): x is string => typeof x === 'string' && !!x.trim())
		return ids.length ? ids : undefined
	} catch {
		return undefined
	}
}

/**
 * 容错取 epoch ms（等待超时的计时基准 = **链级** `CreationChain.updatedAt`）：
 * - `Date` 实例（Prisma `DateTime` 真值）⇒ `getTime()`；
 * - 字符串（测试 fake / 序列化形态）⇒ `Date.parse()`；
 * - 其它（缺字段 / 非法值）⇒ `undefined`（⇒ **不判超时**，不误杀）。
 *
 * ⛔ **不得**直接 `chain.updatedAt.getTime()`：测试替身里 `updatedAt` 可能是字符串 ⇒ 会抛 TypeError。
 */
export function toEpochMs(value: unknown): number | undefined {
	if (value instanceof Date) {
		const t = value.getTime()
		return Number.isFinite(t) ? t : undefined
	}
	if (typeof value === 'string') {
		const t = Date.parse(value)
		return Number.isFinite(t) ? t : undefined
	}
	if (typeof value === 'number' && Number.isFinite(value)) return value
	return undefined
}

class ChainCanvasWriteError extends Error {
	constructor(readonly outcome: string) {
		super(`governed canvas write not applied: ${outcome}`)
	}
}

/** S4 冻结事实核验失败（唯一 producer 未落 Story.contentHash 或锚点被改）⇒ 事务回滚并 needs_repair。 */
class ChainFreezeProjectionError extends Error {
	constructor(readonly reason: string = 'script_freeze_projection_failed') {
		super(reason)
	}
}

/**
 * S4 已批准但冻结指纹尚未落（定稿写入还没发生）⇒ **等待态**（规格 D5，修 F-5），
 * 不是 repair：批准→确认→写入之间的 tick 撞 `script_not_frozen` 会把链抖成 needs_repair。
 */
class ChainFreezeFinalizePendingError extends Error {}

/** 写前指令/产物锚点守卫失败（如 S3 复用 S2 节点）⇒ 零画布写入并 needs_repair。 */
class ChainDirectiveError extends Error {
	constructor(readonly reason: string) {
		super(reason)
	}
}

/**
 * 七步链服务端 IO 层（spec §5.1 分层不变量）：
 * - 判定全下沉 shared（`validateChainPlan` / `chainImpact` / `decideChainStep`），本服务只做事实组装与合规 op 转换；
 * - 画布正文写入唯一通道 `transactGovernedCanvasOps`（事务 + op 语义 + stagedActions 守卫）；
 * - S4 冻结唯一 producer 仍是写定稿路径的 `ScriptFreezeProjectionService.projectOnTextWrite`；
 *   链侧只读核验 `verifyScriptFreeze`（2026-12-29 裁决，禁重复投影）；
 * - `autoRerunCount` 仅在实际派发 `autoRerun` 的事务内递增（`applyImpact` 只标 stale），保证 ≤3 次实际执行。
 */
@Injectable()
export class CreationChainService {
	/** 阶段执行器产出按 chainId 隔离，杜绝多链串扰（HTTP 注入端点 P1/P2 再接）。 */
	private readonly stageDirectives = new Map<string, Partial<Record<ChainStageId, ChainStageDirective>>>()

	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		@Optional() private readonly paid: ChainPaidActions = {},
		/** 保留构造位以兼容既有 DI 与测试位置参数；链侧已不再调用它（冻结唯一 producer 在写路径）。 */
		@Optional() private readonly scriptFreezeProjection?: ScriptFreezeProjectionService,
		/** S7 复用既有 4 步交付执行器（spec §5.2 / AC-6）；可选注入，测试替身可独立构造。 */
		@Optional() private readonly deliveryRunner?: DeliveryRunnerService,
		@Optional() private readonly deliveryExecution?: DeliveryExecutionService,
	) {}

	/** 显式指令注入口：仅由真实阶段执行器（drama-* skill）经本方法写入，服务不生成业务正文。 */
	setStageDirective(chainId: string, stageId: ChainStageId, directive: ChainStageDirective): void {
		if (!chainId) return
		let byStage = this.stageDirectives.get(chainId)
		if (!byStage) {
			byStage = {}
			this.stageDirectives.set(chainId, byStage)
		}
		byStage[stageId] = directive
	}

	getStageDirective(chainId: string, stageId: ChainStageId): ChainStageDirective | undefined {
		return this.stageDirectives.get(chainId)?.[stageId]
	}

	// ⭐ 返回类型收窄为「必带 length」：服务端新建链的类型面**必须**有篇幅参数
	//   （`ChainPlan.length` 之所以是可选的，是因为**既有链**落库 `planJson` 里确实没有它 ⇒ 类型面诚实）。
	//   ⚠️ 返回 `plan`（编译结果）而非 `v.plan`：`validateChainPlan` **只读不改**，两者是同一对象，
	//   但 `v.plan` 的类型是 `ChainPlan`（length 可选）⇒ 会把收窄类型丢掉。
	compilePlan(format: ChainFormat): ChainPlan & { length: ChainLengthProfile } {
		// 阶段契约与篇幅参数**同源于 shared**（禁两处各写一份）：P3-M2 起计划带 `length`
		// ⇒ drama_long 不再是死分支（AC-1：两个 format 的 stages/gates 逐字段相同，只差篇幅参数）。
		const plan = compileChainPlan(format)
		const v = validateChainPlan(plan)
		if (!v.ok) throw new Error(`invalid chain plan: ${v.errors.join('; ')}`)
		return plan
	}

	/** 锚点 hash 只从画布真实节点正文计算，禁模型自报。 */
	computeArtifactHash(content: string): string {
		return createHash('sha256').update(content.trim(), 'utf8').digest('hex').slice(0, 12)
	}

	/**
	 * ⭐ 2026-12-29 裁决：**建链单一 producer**（控制器 `?create=true` 与自动建链都走这里）。
	 * 事务内过「本用户的 Story 归属本 session」结构性门 ⇒ 零关键词猜测、零迁移；
	 * 同事务创建链 + 7 阶段行 + S1 直接标 `done`（currentStage=S2）。
	 * @returns 新建或已存在的链；`null` 表示不存在且无 Story（由调用方决定抛 400 还是静默）
	 */
	async createForSession(sessionId: string, userId: string, format: ChainFormat): Promise<CreationChainRow | null> {
		const existing = await this.prisma.creationChain?.findFirst?.({ where: { sessionId } })
		if (existing) return existing
		const plan = this.compilePlan(format)
		return this.prisma.$transaction(async (tx) => {
			const again = await tx.creationChain.findFirst({ where: { sessionId } })
			if (again) return again
			const story = await tx.story.findFirst({ where: { sessionId, userId } })
			if (!story) throw storyProjectGateError()
			const s1Contract = plan.stages.find((s) => s.stageId === S1_STAGE_ID)
			if (!s1Contract) throw new Error('chain_plan_missing_s1_contract')
			const s1ArtifactHash = this.computeArtifactHash(JSON.stringify({
				title: story.title,
				synopsis: story.synopsis ?? '',
				episodeCount: story.episodeCount,
			}))
			const created = await tx.creationChain.create({
				data: {
					sessionId,
					storyId: story.id,
					format,
					planJson: JSON.stringify(plan),
					planDigest: chainPlanDigest(plan),
					state: 'running',
					currentStage: S1_NEXT_STAGE_ID,
				},
			})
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
			return created
		})
	}

	/**
	 * D6（2027-01-02）：普通用户从「新建项目」（`POST /agent/canvas/create`）进入时画布没有 Story；
	 * 一旦作答了短剧参数卡（`format`/`duration` 结构化回答），短剧创作意图已明确 ⇒
	 * 自动补建 Story 归属本 session，后续 `createForSession` 才能建七步链。
	 * ⚠️ 不放开「显式建链」门：`createForSession` / `GET /creation-chains/:sessionId?create=true`
	 *   仍要求既有 Story（商业画布 400 session_not_story_project 语义不变）。
	 */
	private async ensureStoryForDramaParameterAnswer(sessionId: string, userId: string) {
		const existing = await this.prisma.story?.findFirst?.({ where: { sessionId, userId } })
		if (existing) return existing
		let title = ''
		try {
			const session = await this.prisma.session?.findUnique?.({
				where: { id: sessionId },
				select: { title: true },
			})
			const raw = (session as { title?: unknown } | null)?.title
			title = typeof raw === 'string' ? raw.trim() : ''
		} catch {
			title = ''
		}
		try {
			const created = await this.prisma.story?.create?.({
				data: {
					userId,
					title: title || '未命名项目',
					synopsis: '',
					sessionId,
					episodeCount: 1,
				},
			})
			return created ?? null
		} catch {
			// 并发双建/唯一约束失败：重查一次，查不到按无 Story 处理（不抛 500）
			return (await this.prisma.story?.findFirst?.({ where: { sessionId, userId } })) ?? null
		}
	}

	/**
	 * 自动建链触发点（2026-12-29 裁决 + 2027-01-02 D6 复测补强）：
	 * 用户在 `ask_user` 门作答（`status='answered'` 且作答非空），且满足下列任一结构化判据：
	 *   (a) `questionsJson` 存在「单集格式/时长」题（`id='format'|'duration'` 或题面+选项语义命中）
	 *       且该题答案非空（2026-12-29 原始唯一判据）；
	 *   (b) 本轮门或同线程近期门的题面/选项含 `短剧|漫剧|微短剧` 语义（D6 复测：普通用户
	 *       实际参数卡常是 `subject`/`scale`/`genre` 而不含 format 题，只认 (a) 会永不触发）；
	 *   (c) 本轮门或同线程近期门带 `intent: 'script_freeze'`（冻结确认卡的结构标识，复用
	 *       `gateHasScriptFreezeIntent`）。s3 实测普通用户路径的问答门题面/选项**全无**
	 *       「短剧」字样（agent 首轮甚至只回纯文本不出卡），仅凭 (a)(b) 仍会漏；冻结门
	 *       是短剧创作行至 S4 的确定性结构信号。
	 * ⛔ 只读 `PendingInterruption` 结构化字段，绝不读用户提示词、不猜模型意图。
	 * D6（2027-01-02）：无 Story 归属的普通新建项目在作答参数卡时自动补建 Story（见
	 * `ensureStoryForDramaParameterAnswer`）⇒ 普通用户从「新建项目」也能进入七步链。
	 * `format` 沿用 `parseChainFormat` 缺省 `drama_short`（不自造「短剧/漫剧/短片」臆测映射）。
	 * 新建链由 `CreationChainRunner.recover()`（≤60s）自动纳入活跃集合，零循环依赖。
	 */
	async autoCreateFromParameterAnswer(
		sessionId: string,
		userId: string,
		threadId?: string,
	): Promise<CreationChainRow | null> {
		const existing = await this.prisma.creationChain?.findFirst?.({ where: { sessionId } })
		const gate = await this.prisma.pendingInterruption?.findFirst?.({
			where: { threadId: threadId?.trim() || sessionId, status: 'answered' },
			orderBy: { createdAt: 'desc' },
		})
		if (!gate) return existing
		let questions: unknown
		let answers: unknown
		try {
			questions = JSON.parse(gate.questionsJson ?? '[]')
			answers = JSON.parse(gate.answerJson ?? '{}')
		} catch {
			return existing
		}
		const answerMap = answers && typeof answers === 'object' && !Array.isArray(answers)
			? (answers as Record<string, unknown>)
			: null
		if (!answerMap) return existing
		const hasAnyAnswer = Object.values(answerMap).some((v) =>
			Array.isArray(v)
				? v.some((x) => String(x ?? '').trim().length > 0)
				: typeof v === 'string' && v.trim().length > 0,
		)
		if (!hasAnyAnswer) return existing
		const formatQuestion = findParameterFormatQuestion(questions)
		const formatAnswer = formatQuestion ? answerMap[formatQuestion.id] : undefined
		let triggered = Array.isArray(formatAnswer) && formatAnswer.length > 0
		if (!triggered && questionsCarryDramaSignal(questions)) triggered = true
		if (!triggered && gateHasScriptFreezeIntent(gate.questionsJson ?? null)) triggered = true
		if (!triggered) {
			const threadKey = threadId?.trim() || gate.threadId?.trim() || sessionId
			const recentGates = (await this.prisma.pendingInterruption?.findMany?.({
				where: { threadId: threadKey },
				orderBy: { createdAt: 'desc' },
				take: 10,
			})) ?? []
			triggered = recentGates.some((row: { questionsJson?: string | null }) => {
				if (!row?.questionsJson) return false
				if (gateHasScriptFreezeIntent(row.questionsJson)) return true
				try {
					return questionsCarryDramaSignal(JSON.parse(row.questionsJson))
				} catch {
					return false
				}
			})
		}
		if (!triggered) return existing
		const story = await this.ensureStoryForDramaParameterAnswer(sessionId, userId)
		if (!story) return existing
		// ⭐ D9（2027-01-01）：先把参数卡「集数」写回 `Story.episodeCount` 再建链
		//   （S1 的 artifactHash 含 episodeCount ⇒ 必须**先更新后建链**，否则摘要用的还是缺省 1）。
		const episodeCount = parseEpisodeCountAnswer(questions, answers)
		if (episodeCount !== null && (story as { episodeCount?: number }).episodeCount !== episodeCount) {
			await this.prisma.story?.update?.({ where: { id: story.id }, data: { episodeCount } })
		}
		if (existing) return existing
		return this.createForSession(sessionId, userId, 'drama_short')
	}

	/**
	 * D6 残余缺口回扫（2027-01-02，规格 2027-01-02-creation-chain-rescue-scan-design）：
	 * 合格门作答可能发生在触发判据部署窗口之前（s3 实证：冻结门作答早于 #1244 部署），
	 * 且近期门遍历只在「下一次作答」时执行 ⇒ 此后再无作答的会话永远漏建链。
	 * 本方法由 runner 在 recover 节奏（≈60s）调用：有界扫描窗口内 answered 门 →
	 * threadId 映射 session（AgentThread 缺行退 threadId 本身，与 autoCreate 同口径）→
	 * 逐候选调用既有 `autoCreateFromParameterAnswer`（判据零复制、`createForSession` 单一 producer 不破）。
	 * ⛔ 本方法不写任何一条「什么算短剧意图」的判定；单候选失败 catch + warn 不炸整轮。
	 * @returns 本轮**新建**链数（扫前快照差集计数；`autoCreate` 对已有链也返回行，不能直接当新建数）。
	 */
	async rescueMissingChains(
		now: Date = new Date(),
		opts?: { lookbackMs?: number; take?: number },
	): Promise<number> {
		const lookbackMs = opts?.lookbackMs ?? RESCUE_DEFAULT_LOOKBACK_MS
		const take = opts?.take ?? RESCUE_DEFAULT_TAKE
		const cutoff = new Date(now.getTime() - lookbackMs)
		const gates = (await this.prisma.pendingInterruption?.findMany?.({
			where: { status: 'answered', updatedAt: { gte: cutoff } },
			orderBy: { updatedAt: 'desc' },
			take,
		})) ?? []
		const threadIds = [...new Set(gates.map((g) => String((g as { threadId?: string }).threadId ?? '')).filter(Boolean))]
		if (threadIds.length === 0) return 0
		const candidates: Array<{ sessionId: string; userId: string; threadId: string }> = []
		for (const threadId of threadIds) {
			const thread = await this.prisma.agentThread?.findUnique?.({ where: { id: threadId } })
			const sessionId =
				typeof (thread as { sessionId?: unknown } | null)?.sessionId === 'string' &&
				(thread as { sessionId: string }).sessionId.trim() !== ''
					? (thread as { sessionId: string }).sessionId
					: threadId
			const session = await this.prisma.session?.findUnique?.({ where: { id: sessionId } })
			const userId = (session as { userId?: unknown } | null)?.userId
			if (typeof userId !== 'string' || userId.trim() === '') continue
			candidates.push({ sessionId, userId, threadId })
		}
		if (candidates.length === 0) return 0
		// 扫前快照：只有「扫前无链」的会话在调用后拿到链才算新建（幂等可重入）。
		const before = new Set(
			((await this.prisma.creationChain?.findMany?.({
				where: { sessionId: { in: candidates.map((c) => c.sessionId) } },
				select: { sessionId: true },
			})) ?? []).map((row: { sessionId?: string }) => String(row.sessionId ?? '')),
		)
		let created = 0
		for (const candidate of candidates) {
			try {
				const row = await this.autoCreateFromParameterAnswer(
					candidate.sessionId,
					candidate.userId,
					candidate.threadId,
				)
				if (row && !before.has(candidate.sessionId)) created++
			} catch (err) {
				console.warn(`[creation-chain] rescue candidate failed session=${candidate.sessionId}`, err)
			}
		}
		return created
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
				artifactNodeIds: parseArtifactNodeIds(r?.artifactNodeIds),
				staleFromStage: r?.staleFromStage ?? undefined,
				artifactHash: r?.artifactHash ?? undefined,
				autoRerunCount: r?.autoRerunCount ?? 0,
				confirmed: r?.confirmed ?? r?.status === 'done',
				detail: r?.detail ?? undefined,
			}
		})
		// ⭐ D7（2027-01-01 / 修 F-4）：冻结批准事实**按 intent 查最近一条** script_freeze 门。
		//   逐集后已答门变多（C2 首集样片等）：取「最近一条已答门」会把已批准结论翻回 false
		//   ⇒ confirmHardStage('S4') 抛 script_freeze_approval_required、写路径拒绝投影。
		const pendingScriptFreezeApproved = await readScriptFreezeApproval(
			this.prisma.pendingInterruption,
			chain?.sessionId,
		)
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

	/** 纯只读影响面预览：零写库，映射所有受影响阶段的 artifactNodeId + artifactNodeIds。
	 *  spec 2027-01-01-per-episode-impact-rerun-design.md §5.1 D1 / §5.3 D3：
	 *  `opts.episode` 走集内分支（范围/阶段校验与 confirm 完全同款 ⇒ 预览可看 ⇒ 确认必可行）。 */
	async previewImpact(
		chainId: string,
		plan: ChainPlan,
		fromStage: ChainStageId,
		opts?: { episode?: number },
	): Promise<ChainImpact> {
		const impact = opts?.episode != null
			? this.episodeScopedImpact(plan, fromStage, opts.episode)
			: chainImpact(plan, fromStage)
		if (impact.episodeScoped) return this.previewEpisodeImpact(chainId, impact)
		const rows = (await this.prisma.creationChainStage?.findMany?.({ where: { chainId } })) ?? []
		const affectedNodeIds: string[] = []
		const seen = new Set<string>()
		for (const stageId of impact.affectedStages) {
			const row = rows.find((x) => x.stageId === stageId)
			if (!row) continue
			for (const id of stageArtifactNodeIds({
				stageId,
				status: 'done',
				artifactNodeId: row.artifactNodeId ?? undefined,
				artifactNodeIds: parseArtifactNodeIds(row.artifactNodeIds),
				autoRerunCount: 0,
			})) {
				if (seen.has(id)) continue
				seen.add(id)
				affectedNodeIds.push(id)
			}
		}
		return { ...impact, affectedNodeIds }
	}

	/**
	 * 集内 preview / confirm 共用的前置校验 + 节点映射（spec D3）：
	 * - 每个目标阶段行必须 `done` 或已处于 `running+episode_rerun`（幂等重入）⇒ 否则 `episode_stage_not_done`；
	 * - episode 范围锚 `Story.episodeCount`（E-3 权威值）⇒ 越界 `episode_out_of_range`；
	 * - 画布只读快照 + 复用 shared 既有 `DISCOVERY_S3_SYNOPSIS_PATTERN` / `DISCOVERY_S4_SCRIPT_PATTERN`
	 *   把 `artifactNodeIds` 映射到该集节点（E-1；不在本层重写生产匹配）⇒ 映射不到 `episode_node_not_found`。
	 */
	private async assertEpisodeScope(
		chainId: string,
		impact: ChainImpact,
	): Promise<{ nodeIds: string[]; stages: ChainStageId[] }> {
		const scope = impact.episodeScoped!
		const rows = (await this.prisma.creationChainStage?.findMany?.({ where: { chainId } })) ?? []
		// P2-b 级联语义校正：级联行集 = 闭包 ∩ {行 done 或 holding}（fromStage = 闭包首元素，恒在集内）。
		// 未 done 的下游**不级联也不 400**——它本来就会正常推进到新内容，无需标记；
		// 400 `episode_stage_not_done` 只对 fromStage 本身（目标阶段未完成 ⇒ 请求无效）。
		const fromStage = impact.affectedStages[0]!
		const isSettled = (stageId: ChainStageId) => {
			const row = rows.find((x) => x.stageId === stageId)
			return row?.status === 'done' || (row?.status === 'running' && row?.detail === 'episode_rerun')
		}
		const cascadeStages = impact.affectedStages.filter((s) => s === fromStage || isSettled(s))
		for (const stageId of cascadeStages) {
			const row = rows.find((x) => x.stageId === stageId)
			const done = row?.status === 'done'
			const holding = row?.status === 'running' && row?.detail === 'episode_rerun'
			if (!done && !holding) throw new ChainEpisodeError('episode_stage_not_done')
		}
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		const episodeCount = await this.readEpisodeCount(chainId, chain?.sessionId ?? '')
		if (episodeCount <= 0 || scope.episode > episodeCount) throw new ChainEpisodeError('episode_out_of_range')
		const snapshot = await this.readCanvasSnapshot(chain?.sessionId ?? '')
		if (snapshot.outcome !== 'ok') throw new ChainEpisodeError('episode_node_not_found')
		const padded = String(scope.episode).padStart(2, '0')
		const patterns: Partial<Record<ChainStageId, RegExp>> = {
			S3: DISCOVERY_S3_SYNOPSIS_PATTERN,
			S4: DISCOVERY_S4_SCRIPT_PATTERN,
		}
		const affectedNodeIds: string[] = []
		for (const stageId of cascadeStages) {
			const row = rows.find((x) => x.stageId === stageId)
			const ids = parseArtifactNodeIds(row?.artifactNodeIds) ?? []
			let hit = false
			for (const nodeId of ids) {
				const node = snapshot.canvas.nodes.find((n) => n.id === nodeId)
				if (stageId === 'S5') {
					// P2-b：S5 集号映射源 = `data.storyboard.script.episode`（唯一口径
					// `storyboardEpisodeOf`，与画布发现 `discoverS5` 共用——禁双真源）。
					const episode = storyboardEpisodeOf(node?.data as Record<string, unknown> | undefined)
					if (episode === scope.episode) {
						affectedNodeIds.push(nodeId)
						hit = true
					}
					continue
				}
				const pattern = patterns[stageId]!
				const title = node ? discoveryNodeTitle(node) : ''
				const m = title ? title.match(pattern) : null
				if (m?.[1] === padded) {
					affectedNodeIds.push(nodeId)
					hit = true
				}
			}
			if (!hit) throw new ChainEpisodeError('episode_node_not_found')
		}
		return { nodeIds: affectedNodeIds, stages: cascadeStages }
	}

	/** 集内 preview：只列该集节点（AC-8 判别式：恰为该集，不含邻集）。
	 *  ⭐ `affectedStages` 返回**实际级联行集**（未 done 下游剔除）——前端披露与 confirm 写行集同口径。 */
	private async previewEpisodeImpact(chainId: string, impact: ChainImpact): Promise<ChainImpact> {
		const { nodeIds, stages } = await this.assertEpisodeScope(chainId, impact)
		return { ...impact, affectedStages: stages, affectedNodeIds: nodeIds }
	}

	/** shared `chainImpact` 的集内 tripwire（plain Error）⇒ 服务层契约错误 `ChainEpisodeError` ⇒ 控制器 400。 */
	private episodeScopedImpact(plan: ChainPlan, fromStage: ChainStageId, episode: number): ChainImpact {
		try {
			return chainImpact(plan, fromStage, { episode })
		} catch (err) {
			if (err instanceof Error && err.message === 'episode_not_scopable') {
				throw new ChainEpisodeError('episode_not_scopable')
			}
			throw err
		}
	}

	/**
	 * 集内 confirm（spec D4/D5）：目标行 `running + detail='episode_rerun'`，**不**标 stale——
	 * - 锚点（`artifactNodeId(s)` / `artifactHash`）、`autoRerunCount`、`staleFromStage` 全部不动；
	 * - `confirmed` 复位 false：让 S4 完成闸在「批准事实丢失」时也能重新征询（冻结场景走 verify/AC-5 闭环）；
	 * - S3 集内 confirm 同时把 S4、S5（P2-b）置同款（闭包派生行集：梗概改了剧本/分镜必然要重写）；
	 * - 幂等：目标行已是 `running+episode_rerun` ⇒ 跳过写库；
	 * - 执行者 = agent 按用户改稿意图重写该集 + 下一 tick（D4 hold 防假完成），非 stale/autoRerun 机制。
	 */
	private async applyEpisodeImpact(
		chainId: string,
		plan: ChainPlan,
		fromStage: ChainStageId,
		episode: number,
	): Promise<ChainImpact> {
		const scoped = this.episodeScopedImpact(plan, fromStage, episode)
		const preview = await this.previewEpisodeImpact(chainId, scoped)
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		await this.runInTransaction(async (tx) => {
			const rows = await tx.creationChainStage.findMany({ where: { chainId } })
			// P2-b 级联语义校正：写行集与 assertEpisodeScope 的级联行集同口径——
			// 闭包 ∩ {行 done 或 holding}（fromStage 恒在）；未 done 下游不触碰（自然推进）。
			const isSettled = (stageId: string) => {
				const row = rows.find((x) => x.stageId === stageId)
				return row?.status === 'done' || (row?.status === 'running' && row?.detail === 'episode_rerun')
			}
			const writeStages = scoped.affectedStages.filter((s) => s === fromStage || isSettled(s))
			let anyRowUpdated = false
			for (const stageId of writeStages) {
				const row = rows.find((x) => x.stageId === stageId)
				if (!row) continue
				// 幂等（D5）：目标行已是 running+episode_rerun ⇒ 跳过（返回同一影响面、零行写）
				if (row.status === 'running' && row.detail === 'episode_rerun') continue
				await tx.creationChainStage.update({
					where: { id: row.id },
					data: { status: 'running', detail: 'episode_rerun', confirmed: false },
				})
				anyRowUpdated = true
			}
			// 链行只在「确有行变化」或「链不在 running（awaiting_user/needs_repair 凭证据重入）」时写
			// ⇒ 全幂等重入 = 零写库（AC-7）；非 running 态下即便行未变也要拉回 running（点了要有反应）。
			if (anyRowUpdated || chain?.state !== 'running') {
				await tx.creationChain.update({
					where: { id: chainId },
					data: { state: 'running', currentStage: scoped.affectedStages[0] ?? 'S1' },
				})
			}
		})
		return preview
	}

	/**
	 * 用户确认影响面后把受影响阶段标 stale（含真实受影响节点清单）。
	 * ⚠️ 计数裁决：本方法**不**递增 `autoRerunCount`；仅在 tick 实际派发 autoRerun 时事务级递增。
	 * ⚠️ 状态纪律：非 `running` 态拒绝无证据重置；`awaiting_user` / `needs_repair` 凭**合法前置条件名**
	 *   （`CHAIN_REENTRY_PRECONDITIONS` 闭集）恢复；`needs_repair` 重入时**重置自愈计数窗口**
	 *   （否则重入后立刻又撞 `auto_rerun_limit_reached` ⇒ 用户点了没反应）。
	 */
	async applyImpact(
		chainId: string,
		plan: ChainPlan,
		fromStage: ChainStageId,
		opts?: { evidence?: string; episode?: number },
	): Promise<ChainImpact> {
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		const reentry = chain?.state === 'needs_repair'
		if (chain?.state && chain.state !== 'running') {
			if (chain.state === 'awaiting_user' || chain.state === 'needs_repair') {
				const evidence = opts?.evidence?.trim()
				if (!evidence) throw new ChainStateEvidenceError(chain.state)
				if (!(CHAIN_REENTRY_PRECONDITIONS as readonly string[]).includes(evidence)) {
					throw new ChainReentryEvidenceError(evidence)
				}
			} else {
				throw new ChainStateEvidenceError(chain.state)
			}
		}
		if (opts?.episode != null) return this.applyEpisodeImpact(chainId, plan, fromStage, opts.episode)
		const preview = await this.previewImpact(chainId, plan, fromStage)
		await this.runInTransaction(async (tx) => {
			const rows = await tx.creationChainStage.findMany({ where: { chainId } })
			for (const stageId of preview.affectedStages) {
				const row = rows.find((x) => x.stageId === stageId)
				if (!row) continue
				await tx.creationChainStage.update({
					where: { id: row.id },
					data: {
						status: 'stale',
						staleFromStage: fromStage,
						confirmed: false,
						detail: null,
						// 重入（needs_repair）⇒ 自愈计数窗口重置（A2-3：用户主动选择 ⇒ 计数重置）。
						// `awaiting_user` 的常规影响面确认**不重置**（否则自动重跑上界永远达不到）。
						...(reentry ? { autoRerunCount: 0 } : {}),
					},
				})
			}
			await tx.creationChain.update({
				where: { id: chainId },
				data: { state: 'running', currentStage: preview.affectedStages[0] ?? 'S1' },
			})
		})
		return preview
	}

	/**
	 * 硬门阶段显式确认恢复（Critical 1）：
	 * - S4 必须已由 `isScriptFreezeApproved` 批准（经 readFacts().pendingScriptFreezeApproved 核验）；
	 * - S7 设 `confirmed=true`（付费阶段永不自动重跑，只有确认后才可 dispatch）；
	 * - 两者均清 `staleFromStage` 并把 status 复位为 pending，使下一 tick 进入硬门检查而非再落 stale handoff。
	 */
	async confirmHardStage(chainId: string, plan: ChainPlan, stageId: 'S4' | 'S7'): Promise<void> {
		const facts = await this.readFacts(chainId, plan, chainPlanDigest(plan))
		if (stageId === plan.gates.hardFreeze && !facts.pendingScriptFreezeApproved) {
			throw new ChainConfirmError('script_freeze_approval_required')
		}
		await this.runInTransaction(async (tx) => {
			await tx.creationChainStage.updateMany({
				where: { chainId, stageId },
				data: {
					status: 'pending',
					staleFromStage: null,
					detail: null,
					confirmed: stageId === plan.gates.hardExecute,
				},
			})
			await tx.creationChain.update({
				where: { id: chainId },
				data: { state: 'running', currentStage: stageId },
			})
		})
	}

	/** 单次推进：唯一判定入口 `decideChainStep`，处理全部 7 种决策。 */
	async tick(chainId: string, opts?: { nowMs?: number }): Promise<ReturnType<typeof decideChainStep>> {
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
				return this.executeDirective(chainId, chain.sessionId, v.plan, facts, decision, opts?.nowMs)
		}
	}

	private async executeDirective(
		chainId: string,
		sessionId: string,
		plan: ChainPlan,
		facts: ChainExecutionFacts,
		decision: Extract<ReturnType<typeof decideChainStep>, { kind: 'dispatch' | 'autoRerun' }>,
		nowMs?: number,
	): Promise<ReturnType<typeof decideChainStep>> {
		const stageId = decision.stageId
		const directive = this.stageDirectives.get(chainId)?.[stageId]
		// S6 的 deliveryPlan 落 node.data.deliveryPlan，不要求 directive.content 自报正文。
		const baseTargets = this.resolveDirectiveTargets(directive)
		const targets = baseTargets.length ? baseTargets
			: stageId === 'S6' && directive?.nodeId?.trim() && (directive.compilePlan || directive.deliveryPlan)
				? [{ nodeId: directive.nodeId, content: directive.content ?? '' }]
				: []
		if (!targets.length) {
			// ⭐ D15（等待语义）：这里有**两种**「没有 targets」，判据**不同**：
			// ① `directive` **存在**但内容不完整（nodeId / content 缺一）⇒ **真异常** ⇒ 判死
			//    （reason 沿用 `missing_stage_directive`：执行器已被派发却给不出完整产物 ⇒ 不可自愈）；
			// ② `directive` **不存在**（生产常态：阶段产物由**用户在真实对话里产出到画布上**，
			//    服务端没有进程内 directive）⇒ 走画布发现路径（M3）⇒ 发现不到 ⇒ **等待**（不是判死）。
			// ⚠️ 发现路径**只核验、不代写**：零画布 op（build 返回 null ⇒ skipped_no_ops）。
			//    既有 directive 路径**完全保留**（上方分支不动 ⇒ P0–P2 回归红线）。
			if (directive) {
				return this.markRepair(chainId, stageId, 'missing_stage_directive')
			}
			return this.executeDiscoveredStage(chainId, sessionId, plan, facts, decision, nowMs)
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
		// S7 交付执行前置条件（fail-closed）：缺执行器 ⇒ 绝不静默跳过交付执行。
		// 判定放在**画布事务内**（S7 锚点/诚实性校验之后）⇒ 缺依赖时零画布写入、阶段不可能被标 done；
		// 放在锚点校验之后 ⇒ 「锚点缺失」仍是更强的失败信号（回归红线：missing_delivery_plan_anchor）。
		const isS7Dispatch = stageId === plan.gates.hardExecute && decision.kind === 'dispatch'

		try {
			await this.runInTransaction(async (tx) => {
				// 把 transactGovernedCanvasOps 绑定到外层 tx：画布 op 写、S4 冻结投影、
				// 阶段 upsert 与 autoRerunCount 递增同事务原子落库（无嵌套事务）。
				const scoped = {
					$transaction: (fn: (client: Prisma.TransactionClient) => Promise<unknown>) => fn(tx),
				} as unknown as Pick<PrismaService, '$transaction'>
				let compiledPlan: DeliveryPlan | undefined
				const outcome = await transactGovernedCanvasOps(scoped, sessionId, (canvas) => {
				// S5 镜头表机检（AC-4）：**无条件**执行——机检输入缺失即 repair，
				// 绝不允许「只给正文就标 done」绕过 validateStoryboardTable。
				// ⚠️ 与 P3-M3 的**画布发现路径共用同一口径**（`verifyStoryboardMachineCheck`）
				//    ⇒ 两条路径的判定绝不各写一份（禁双真值）。
				if (stageId === 'S5') {
					const reason = this.verifyStoryboardMachineCheck(
						canvas,
						targets[0]?.content ?? '',
						directive?.storyboard,
					)
					if (reason) throw new ChainDirectiveError(reason)
				}
					// S6 确定性编译（AC-5）：只读 S5 真实落库镜头表 + 真实画布资产节点，
					// 任何 directive 自报 deliveryPlan 必须与重算 digest 相等。
					if (stageId === 'S6' && (directive?.compilePlan || directive?.deliveryPlan)) {
						const cp = directive.compilePlan
						const s5 = facts.stages.find((s) => s.stageId === 'S5')
						const s5NodeId = s5?.artifactNodeId ?? s5?.artifactNodeIds?.[0]
						const s5Table = s5NodeId ? this.canvasNodeContent(canvas, s5NodeId) : undefined
						// 机检输入随 S5 产物落库（data.storyboard）⇒ 跨进程重启后仍可恢复，
						// 绝不依赖内存里的 directive（进程重启即失 ⇒ 必 repair）。
						const s5Meta = s5NodeId
							? canvas.nodes.find((n) => n.id === s5NodeId)?.data?.storyboard as ChainStoryboardMeta | undefined
							: undefined
						if (!cp || !s5Meta?.modelKey || !s5Table) {
							throw new ChainDirectiveError('missing_s5_storyboard_anchor')
						}
						if ((s5Meta.table ?? '').trim() !== s5Table.trim()) {
							throw new ChainDirectiveError('storyboard_table_drift')
						}
						if (cp.modelKey !== s5Meta.modelKey) throw new ChainDirectiveError('model_key_mismatch')
						const assets = canvas.nodes.filter((n) => (s5Meta.assetNodeIds ?? []).includes(n.id))
						const compiled = storyboardToClips({
							storyboardTable: s5Table,
							assets,
							nodeBindings: cp.nodeBindings ?? s5Meta.nodeBindings,
							modelKey: s5Meta.modelKey,
							gatewayModelId: s5Meta.gatewayModelId,
							timelineExport: cp.timelineExport,
							goal: cp.goal,
						})
						if (!compiled.ok) throw new ChainDirectiveError('storyboard_compile_failed')
						if (directive.deliveryPlan !== undefined) {
							const reported = validateDeliveryPlan(directive.deliveryPlan)
							if (!reported.ok || deliveryPlanDigest(reported.plan) !== deliveryPlanDigest(compiled.plan)) {
								throw new ChainDirectiveError('delivery_plan_drift')
							}
						}
						if (directive.content && directive.content.trim() !== compiled.plan.goal) {
							throw new ChainDirectiveError('delivery_plan_content_conflict')
						}
						compiledPlan = compiled.plan
					}
					// S7 降级交付（AC-6 / AC-8）：必须从 S6 真实落库 DeliveryPlan 接线，
					// 渲染关时核验说明单三要素与「不得声称已出片」诚实性；渲染开时只核验
					// 「≥2 产物 + 审片报告」（渲染开没有说明单节点，禁词/无片标记口径不适用）。
					let s7Plan: DeliveryPlan | undefined
					if (stageId === plan.gates.hardExecute) {
						const s6 = facts.stages.find((s) => s.stageId === 'S6')
						const s6NodeId = s6?.artifactNodeId ?? s6?.artifactNodeIds?.[0]
						const persisted = s6NodeId ? canvas.nodes.find((n) => n.id === s6NodeId)?.data?.deliveryPlan : undefined
						const checked = validateDeliveryPlan(persisted)
						if (!checked.ok) throw new ChainDirectiveError('missing_delivery_plan_anchor')
						s7Plan = checked.plan
						// S6 锚点指纹比对（spec §5.2「指纹不匹配一律 needs_repair」）：
						// 画布上被改过的 S6 计划不得流入 S7。
						if (!s6) throw new ChainDirectiveError('missing_delivery_plan_anchor')
						if (s6.artifactHash !== deliveryPlanDigest(checked.plan)) {
							throw new ChainDirectiveError('delivery_plan_anchor_drift')
						}
						// 产物结构核验与诚实性核验共用 shared 单一口径，**按渲染态组合调用**：
						//  - 渲染关 ⇒ 完整口径（≥2 产物 + 说明单三要素 + 审片报告（配对：不得由说明单自证）
						//    + 无禁词 + 每个产物有无片标记）；
						//  - 渲染开 ⇒ 只要「≥2 产物 + 审片报告」（spec §5.2：渲染开时**没有说明单节点**，
						//    交付物是 timeline 草稿 + 成片节点 + 审片报告 ⇒ 三要素说明单与降级文案口径都不适用）。
						const contents = targets.map((t) => t.content)
						const verdict = isVideoTimelineRenderEnabled()
							? checkRequiredProducts(contents)
							: checkDegradeDelivery(contents)
						if (!verdict.ok) throw new ChainDirectiveError(verdict.reason)
						// 缺交付执行器 ⇒ fail-closed（绝不「标 done 但交付从未执行」）。
						if (isS7Dispatch && (!this.deliveryRunner || !this.deliveryExecution)) {
							throw new ChainDirectiveError('delivery_execution_unavailable')
						}
					}
					// 写前锚点守卫（AC-2 / AC-1）：禁止复用任何其他阶段的产物节点（含多节点全集）；
					// S3 必须存在独立 S2 锚点且全部节点与 S2 不相交（否则先覆盖 S2 正文）。
					const s2 = facts.stages.find((s) => s.stageId === 'S2')
					const s2NodeIds = new Set(s2 ? stageArtifactNodeIds(s2) : [])
					if (stageId === 'S3' && s2NodeIds.size === 0) {
						throw new ChainDirectiveError('missing_s2_artifact_anchor')
					}
					const targetIds = new Set<string>()
					for (const target of targets) {
						if (targetIds.has(target.nodeId)) throw new ChainDirectiveError('artifact_node_duplicate')
						targetIds.add(target.nodeId)
						if (stageId === 'S3' && s2NodeIds.has(target.nodeId)) {
							throw new ChainDirectiveError('artifact_node_conflict_S2')
						}
						const conflict = facts.stages.find((s) =>
							s.stageId !== stageId && stageArtifactNodeIds(s).includes(target.nodeId))
						if (conflict) {
							throw new ChainDirectiveError(`artifact_node_conflict_${conflict.stageId}`)
						}
						if (canvas.nodes.some((n) => n.id === target.nodeId && n.type !== 'text')) {
							throw new ChainDirectiveError('artifact_node_type_mismatch')
						}
					}
					const ops: CanvasAction[] = targets.map((target, idx) => ({
						type: canvas.nodes.some((n) => n.id === target.nodeId) ? 'update_node' : 'add_node',
						payload: {
							id: target.nodeId,
							nodeType: 'text',
							data: {
								...(target.content ? { content: target.content } : {}),
								...(compiledPlan || (s7Plan && idx === 0) ? { deliveryPlan: compiledPlan ?? s7Plan } : {}),
								// S5 机检输入随产物落库 ⇒ S6 与跨进程恢复都能从画布 SSOT 回读。
								...(stageId === 'S5' && directive?.storyboard
									? {
										storyboard: {
											table: targets[0]?.content ?? '',
											modelKey: directive.storyboard.modelKey,
											gatewayModelId: directive.storyboard.gatewayModelId,
											assetNodeIds: directive.storyboard.assetNodeIds ?? [],
											nodeBindings: directive.storyboard.nodeBindings ?? {},
										},
									}
									: {}),
							},
						},
					}))
					return { ops }
				}, { onStaged: 'skip' })
				if (outcome.outcome !== 'applied') throw new ChainCanvasWriteError(outcome.outcome)
				// hash 只从落库后的真实画布节点正文计算，禁 directive 自报（acceptor 守卫可能拒绝合并）。
				const contents = targets.map((target) => {
					const content = this.canvasNodeContent(outcome.canvas, target.nodeId)
					if (!compiledPlan && (content === undefined || content.trim() !== target.content.trim())) {
						throw new ChainDirectiveError('canvas_artifact_mismatch')
					}
					return { nodeId: target.nodeId, content: content ?? '' }
				})
				const nodeIds = contents.map((c) => c.nodeId)
				if (stageId === plan.gates.hardFreeze) {
					// ⭐ 2026-12-29 裁决：写定稿路径是唯一冻结 producer；链只读核验事实，绝不重复投影。
					// 2027-01-01（规格 D6）：核验入参带集号；directive 注入路径无集号来源 ⇒
					// 从落库后的画布按 nodeId 回填（回填不到 ⇒ episode 缺省 ⇒ v2 摘要不通过；
					// 只影响注入路径，生产发现路径拿的是 discovery.found 自带集号）。
					const story = await tx.story.findFirst({ where: { sessionId } })
					const episodeByNode = new Map(
						discoverStageArtifacts(outcome.canvas, 'S4').found
							.filter((f) => typeof f.episode === 'number')
							.map((f) => [f.nodeId, f.episode!] as const),
					)
					const failure = verifyScriptFreeze(
						story,
						contents.map((c) => ({ episode: episodeByNode.get(c.nodeId), content: c.content })),
						0,
					)
					if (failure) throw new ChainFreezeProjectionError(failure)
				}
				let artifactHash: string
				if (compiledPlan) {
					// S6：DeliveryPlan 取 deliveryPlanDigest（spec §6.1），从落库节点回读并比对重算结果。
					const persisted = outcome.canvas.nodes.find((n) => n.id === nodeIds[0])?.data?.deliveryPlan
					const checked = validateDeliveryPlan(persisted)
					if (!checked.ok || deliveryPlanDigest(checked.plan) !== deliveryPlanDigest(compiledPlan)) {
						throw new ChainDirectiveError('canvas_artifact_mismatch')
					}
					artifactHash = deliveryPlanDigest(checked.plan)
				} else {
					// 单节点保持与既有 Story.contentHash 口径一致；多节点按 id 排序做确定性摘要（spec §6.1）。
					artifactHash = contents.length === 1
						? this.computeArtifactHash(contents[0]!.content)
						: this.computeArtifactHash(JSON.stringify(
							[...contents].sort((a, b) => a.nodeId.localeCompare(b.nodeId))
								.map((c) => [c.nodeId, c.content]),
						))
				}
				const singleNodeId = nodeIds.length === 1 ? nodeIds[0]! : null
				const multiNodeIds = nodeIds.length > 1 ? JSON.stringify(nodeIds) : null
				await tx.creationChainStage.upsert({
					where: { chainId_stageId: { chainId, stageId } },
					create: {
						chainId,
						stageId,
						status: 'done',
						artifactNodeId: singleNodeId,
						artifactNodeIds: multiNodeIds,
						artifactHash,
						confirmed: true,
						autoRerunCount: decision.kind === 'autoRerun' ? 1 : 0,
						staleFromStage: null,
						detail: null,
					},
					update: {
						status: 'done',
						artifactNodeId: singleNodeId,
						artifactNodeIds: multiNodeIds,
						artifactHash,
						confirmed: true,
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
			const reason = err instanceof ChainCanvasWriteError ? `canvas_${err.outcome}`
				: err instanceof ChainFreezeProjectionError ? err.reason
				: err instanceof ChainDirectiveError ? err.reason
				: 'stage_execution_failed'
			return this.markRepair(chainId, stageId, reason)
		}
		// S7 经硬门②确认后的 dispatch 才复用既有 DeliveryExecution 4 步 tick；
		// autoRerun 永不可达 S7（CHAIN_AUTO_RERUN_ELIGIBLE 不含 S7）。
		// ⚠️ fail-closed：`start` / `tick` 都是「返 {ok:false} 而不抛异常」的契约，
		//    返回值必须被检查；否则「交付从未执行」也会把 S7 标 done。
		if (isS7Dispatch) {
			const runner = this.deliveryRunner!
			const execution = this.deliveryExecution!
			let session: { userId?: string | null } | null | undefined
			try {
				session = await this.prisma.session?.findUnique?.({
					where: { id: sessionId },
					select: { userId: true },
				})
			} catch {
				return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_start_failed')
			}
			const userId = session?.userId
			if (!userId) return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_start_failed')
			const nodeId = targets[0]!.nodeId
			let started: { ok?: boolean } | undefined
			try {
				started = await execution.start({ sessionId, userId, nodeId })
			} catch {
				// start 抛 ForbiddenException / NotFoundException 等 ⇒ 归入 start 失败。
				return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_start_failed')
			}
			if (!started?.ok) {
				return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_start_failed')
			}
			let ticked: { ok?: boolean } | undefined
			try {
				ticked = await runner.tick({ sessionId, userId, nodeId })
			} catch {
				return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_tick_failed')
			}
			if (!ticked?.ok) {
				return this.markRepairAfterDeliveryFailure(chainId, stageId, 'delivery_execution_tick_failed')
			}
			// 付费隔离：仅 S7 经确认后的 dispatch 可透传付费执行器；autoRerun 与 S5 永不调用 run_*。
			// ⚠️ 位置纪律：付费调用放在**全部校验与交付执行之后** ⇒ 校验必然失败的 S7 不会先付费。
			if (this.paid.runGenerate) {
				await this.paid.runGenerate({ chainId, stageId })
			}
		}
		return decision
	}

	/**
	 * P3-M3 画布发现路径（spec D5 / D11 / D14；plan C12–C16）：
	 *
	 * ⭐ 存在理由：生产上阶段产物由**用户在真实对话里产出到画布上** ⇒ 服务端拿不到
	 * 「进程内 directive」（进程一重启就丢 ⇒ 链建起来即坏：永远撞 `missing_stage_directive`）。
	 *
	 * 硬性纪律：
	 * - **只核验、不代写**：本路径**零画布 op**（发现到的节点正文一字不改）⇒
	 *   `session.canvasData` 完全不写（`transactGovernedCanvasOps` 的 build 返回 `null`
	 *   ⇒ outcome = `skipped_no_ops`）⇒ 治理门禁白名单零新增。
	 * - **画布快照走既有治理通道**（`transactGovernedCanvasOps` 的 build 回调拿快照）
	 *   ⇒ 不新造「只读旁路」（改服务端画布读 ⇒ 必须走治理合规通道）。
	 * - **发现不是重跑** ⇒ 绝不推进 `autoRerunCount`。
	 * - ⭐⭐ **D15 等待语义**：产物**尚未沉淀**（画布上发现不到）⇒ **等待**（链保持 `running` +
	 *   阶段保持 `pending` + `currentStage` 不变 ⇒ 返回 `noop` ⇒ 零状态改动），
	 *   **不是** `needs_repair`；只有**真异常**（旧形态 / 集数不符 / S5 缺机检输入 /
	 *   快照不可用 / S6·S7 无执行器）才判死。
	 * - **旧形态 fail-closed**（D14）：发现到 `EP(\d{2}) <集标题> · <剧名>` ⇒
	 *   `stage_artifact_legacy_ep_title`（**不得**静默当 S3/S4：旧形态只有一层分集节点 ⇒
	 *   结构上也分不出 S3/S4 ⇒ 误分类会把「剧本」当「梗概」⇒ S4 冻结锚到梗概节点）。
	 * - **集数 SSOT = `Story.episodeCount` 既有列**（禁模型自报 / 禁 directive 自报 / 禁造数）。
	 * - **S4 是硬门（2027-01-01 起为「完成闸」）**：集号集合 `complete` 之后冻结未批准 ⇒
	 *   发现路径**不得**把 S4 标 done（`script_freeze_required` 交回）；`partial` 期间不问、不 done；
	 *   已批准但定稿指纹未落 ⇒ `running` + `script_finalize_pending`（等待，不判 repair）。
	 * - ⭐ **S4 冻结投影与写路径逐字一致**（F-1）：S4 标 done ⇒ `Story.contentHash` 非 null
	 *   （沿用既有唯一 producer `ScriptFreezeProjectionService.projectOnTextWrite`，禁另写一份 hash 逻辑）。
	 *   投影与阶段事实 upsert **同事务** ⇒ 投影失败 ⇒ 一起回滚 ⇒ 零半成品；
	 *   失败 reason 精确为 `script_freeze_projection_failed`（F-2，与写路径同一口径）。
	 */
	private async executeDiscoveredStage(
		chainId: string,
		sessionId: string,
		plan: ChainPlan,
		facts: ChainExecutionFacts,
		decision: Extract<ReturnType<typeof decideChainStep>, { kind: 'dispatch' | 'autoRerun' }>,
		nowMs?: number,
	): Promise<ReturnType<typeof decideChainStep>> {
		const stageId = decision.stageId
		// ①（2027-01-01 规格 D4/D5）S4 冻结闸**不再是进入闸**：判定下移到 discovery 之后
		//    （集号 complete 才征确认，见下方 ⑤'）⇒ 草稿未齐时不抢答、也不把 S4 标 done。
		// ② 画布快照（**零写**：build 返回 null ⇒ skipped_no_ops ⇒ canvasData 完全不写）。
		//    ⭐ F-3：快照取不到（治理通道退让 `skipped_staged` / 会话不存在）⇒ **独立 reason**
		//    `canvas_snapshot_unavailable`——「staged 退让」是**可恢复**状态（staged 应用后即可发现），
		//    与「画布上确实没有产物」（`missing_stage_directive`）不是一回事 ⇒ 必须可区分。
		const snapshot = await this.readCanvasSnapshot(sessionId)
		if (snapshot.outcome !== 'ok') {
			return this.markRepair(chainId, stageId, 'canvas_snapshot_unavailable')
		}
		const canvas = snapshot.canvas
		// ③ 纯发现（shared）：产物锚点与正文**只来自画布真实节点**。
		const discovery = discoverStageArtifacts(canvas, stageId)
		// S1 / S6 / S7 不需发现 ⇒ 「不需发现」与「发现不到」必须**区分开**（D14 三态）。
		if (discovery.outcome === 'not_discoverable') {
			// - **S6 / S7**：真缺执行器（既无 directive 也无「可发现」的产物形态）⇒ 判死；
			// - **S1**：建链时即完成（D16）⇒ **不应**走到这里；仍走到 ⇒ 只能是**既有链**
			//   （S1 未在建链时标完成）⇒ 判死并给**明确 reason**（便于定位「这条链是旧链」）。
			return this.markRepair(
				chainId,
				stageId,
				stageId === 'S1' ? 's1_not_completed_at_creation' : 'missing_stage_directive',
			)
		}
		if (discovery.legacyEpisodeTitles.length) {
			return this.markRepair(chainId, stageId, 'stage_artifact_legacy_ep_title')
		}
		if (discovery.missingStoryboard) {
			return this.markRepair(chainId, stageId, 'missing_storyboard_anchor')
		}
		if (!discovery.found.length) {
			// ⭐ 2026-12-29 裁决：判据打在「发现不到产物」这条真实路径上，用**活性事实**判活，
			//    废止原 30 分钟墙钟判死。活门在场 / 最近有活动 ⇒ 等待（零状态改动）；
			//    agent 已收工且 10 分钟无变化 ⇒ **交回用户**（awaiting_user + stage_artifact_stalled，非判死）。
			//    ⇒ 产物随后到位时，shared 自愈准入允许重新判定并自动标 done（见 SELF_HEALING_DETAILS）。
			const liveness = await this.readLiveness(sessionId, nowMs ?? Date.now())
			if (liveness.stalled) {
				const stageFact = facts.stages.find((x) => x.stageId === stageId)
				if (facts.state === 'awaiting_user' && stageFact?.detail === 'stage_artifact_stalled') {
					return { kind: 'noop' } // 已是停滞交回态 ⇒ 零写库、不刷 updatedAt
				}
				await this.updateChainState(chainId, 'awaiting_user', stageId)
				await this.updateStageDetail(chainId, stageId, 'stage_artifact_stalled')
				return { kind: 'handoff', stageId, reason: 'stage_artifact_stalled' }
			}
			return { kind: 'noop' }
		}
		// ③' 集内重跑 hold（spec 2027-01-01-per-episode-impact-rerun-design.md D4；P2-b 校正注记）：
		//    阶段 detail=episode_rerun 且当前内容摘要 == 上次 `artifactHash` ⇒ **noop hold**（防「确认即假完成」）。
		//    ⭐ 口径纪律：摘要必须与 done 时 `artifactHash` **同口径**（该阶段全部产物节点的
		//    单节点 hash / 多节点排序数组 hash）⇒ S5 集内重跑**不做按集过滤**——按集 hash 与
		//    done 全集 hash 口径不一致 ⇒ 永不相等 ⇒ hold 防线失效（confirm 后未改内容也会被判「已改」）。
		//    全集口径天然涵盖集内语义：confirm 未改 ⇒ 相等 ⇒ noop；改了任一集 ⇒ 不等 ⇒ 走既有路径。
		//    内容已变 ⇒ 不在此清 detail（done / holdPartialStage / markRepair 路径都会覆写 detail）⇒ 走既有路径。
		{
			const stageFact = facts.stages.find((x) => x.stageId === stageId)
			if (stageFact?.detail === 'episode_rerun') {
				const sorted = [...discovery.found].sort((a, b) => a.nodeId.localeCompare(b.nodeId))
				const currentHash = sorted.length === 1
					? this.computeArtifactHash(sorted[0]!.content)
					: this.computeArtifactHash(JSON.stringify(sorted.map((f) => [f.nodeId, f.content])))
				if (stageFact.artifactHash && currentHash === stageFact.artifactHash) {
					return { kind: 'noop' }
				}
			}
		}
		// ④ 集号集合判定（S3 / S4 / S5；2027-01-01 规格 D2/D3 + P2-b D4）：SSOT = `Story.episodeCount`。
		//    唯一口径 `classifyEpisodeSet`（shared）：`invalid` 才判死；`partial` = 逐集进行中（running）。
		//    `episodeCount <= 1`（N 未知）⇒ 走旧整段语义（连续前缀非空即 complete，不假红）。
		//    S5（P2-b）：仅当画布存在结构化分镜节点（带 `script.episode`）才启用逐集判定；
		//    旧纯 markdown 整段形态（零集号节点）⇒ 跳过 ⇒ 走既有整段语义（零交付语义收紧）。
		let episodeCount = 0
		const s5Episodic = stageId === 'S5' ? discovery.found.filter((f) => f.episode != null) : []
		const classifyStages = stageId === 'S3' || stageId === 'S4' || (stageId === 'S5' && s5Episodic.length > 0)
		if (classifyStages) {
			episodeCount = await this.readEpisodeCount(chainId, sessionId)
			const episodeInputs = stageId === 'S5' ? s5Episodic : discovery.found
			const verdict = classifyEpisodeSet(
				episodeInputs.map((f) => ({ episode: f.episode })),
				episodeCount,
			)
			if (verdict.kind === 'invalid') {
				return this.markRepair(chainId, stageId, verdict.reason)
			}
			if (verdict.kind === 'partial') {
				return this.holdPartialStage(chainId, sessionId, stageId, facts, nowMs)
			}
		}
		// ⑤' S4 **完成闸**（规格 D5）：集号 complete 之后才征冻结确认 —— 草稿未齐不问、不 done。
		if (stageId === plan.gates.hardFreeze) {
			const stageFact = facts.stages.find((s) => s.stageId === stageId)
			if (!facts.pendingScriptFreezeApproved && !stageFact?.confirmed) {
				await this.updateChainState(chainId, 'awaiting_user', stageId)
				await this.updateStageDetail(chainId, stageId, 'script_freeze_required')
				return { kind: 'handoff', stageId, reason: 'script_freeze_required' }
			}
		}
		// ⑤ S5 机检输入**从画布回读**（`data.storyboard`，P1 落库元数据）⇒ 无需 directive 注入。
		if (stageId === 'S5') {
			try {
				const nodeId = discovery.found[0]!.nodeId
				const meta = canvas.nodes.find((n) => n.id === nodeId)?.data?.storyboard as ChainStoryboardMeta | undefined
				const reason = this.verifyStoryboardMachineCheck(canvas, discovery.found[0]!.content, meta)
				if (reason) return this.markRepair(chainId, stageId, reason)
			} catch (err) {
				return this.markRepair(chainId, stageId, err instanceof ChainDirectiveError ? err.reason : 'stage_execution_failed')
			}
		}
		// ⑥ 核验路径：只更新**阶段事实**（锚点 + hash + done）⇒ 零画布 op、零节点正文改写。
		try {
			await this.runInTransaction(async (tx) => {
				const contents = discovery.found.map((f) => ({ nodeId: f.nodeId, content: f.content }))
				const nodeIds = contents.map((c) => c.nodeId)
				// ⭐ 2026-12-29 裁决：S4 冻结**单一写者 + 读事实**。
				//    写定稿路径（`agent-canvas-tools.service.ts`）是唯一冻结 producer；
				//    发现路径**只读核验** `Story.lockedVersion` + `contentHash` 是否与当前发现的定稿正文一致，
				//    ⛔ 绝不调用 `projectOnTextWrite` 强制再投影（已锁必返 false ⇒ 必然误判死）。
				//    ⇒ 天然幂等，且顺带获得「冻结后被篡改」检测（script_modified_after_freeze）。
				if (stageId === plan.gates.hardFreeze) {
					let story = await tx.story.findFirst({ where: { sessionId } })
					// ⭐ P2-d（2027-01-01 用户裁决：方案 A）：v1 存量 tick 核验时**自愈升级 v2**。
					//    `lockedVersion===1` 且全集集号 complete 且 `episodeCount>1` ⇒ 同事务升级：
					//    lockedVersion=2 + contentHash=当前全集 manifest（从**当前画布**计算
					//    ⇒ 升级后即刻核验通过，不会「升级即判被改」）。
					//    语义收紧 = A-3 修复覆盖存量（升级后改任一集 ⇒ script_modified_after_freeze）；
					//    集号不齐（④ 已挡 partial/invalid）与 `episodeCount<=1`（N 未知，无法构造全集口径）
					//    ⇒ 不升级、保持 v1 旧行为；单向升级（2 不回 1）；v2 链路零变化（条件 `===1` 硬锚，
					//    变异自检：放开为 `>=1` ⇒ AC-3 v2 零写用例必红）。
					if (story && story.lockedVersion === 1 && story.contentHash != null && episodeCount > 1) {
						const manifestEpisodes = contents
							.map((c, idx) => ({ episode: discovery.found[idx]?.episode, content: c.content }))
							.filter((e): e is { episode: number; content: string } => typeof e.episode === 'number')
						const upgradeVerdict = classifyEpisodeSet(
							manifestEpisodes.map((e) => ({ episode: e.episode })),
							episodeCount,
						)
						if (upgradeVerdict.kind === 'complete') {
							const manifestHash = computeScriptFreezeManifestHash(manifestEpisodes)
							await tx.story.update({
								where: { id: story.id },
								data: { lockedVersion: 2, contentHash: manifestHash, lockedAt: new Date(nowMs ?? Date.now()) },
							})
							// 升级即生效：本事务内核验按 v2 新指纹比对（值同步，避免再读）。
							story = { ...story, lockedVersion: 2, contentHash: manifestHash }
						}
					}
					// v2 清单摘要核验：发现集号（discovery.found[].episode）+ N 一起传入（规格 D6）。
					const failure = verifyScriptFreeze(
						story,
						contents.map((c, idx) => ({ episode: discovery.found[idx]?.episode, content: c.content })),
						episodeCount,
					)
					if (failure === 'script_not_frozen') {
						// ⭐ D5（修 F-5）：已批准但指纹尚未落（定稿写入还没发生）⇒ **等待**，不判 repair。
						throw new ChainFreezeFinalizePendingError()
					}
					if (failure) throw new ChainFreezeProjectionError(failure)
				}
				// ⭐ hash 口径与既有 directive 路径**逐字一致**（多节点按 nodeId 排序做确定性摘要）
				//    ⇒ 否则 S3 / S4 多节点阶段的 hash 与写路径不一致 ⇒ `anchorViolation` 误判。
				const artifactHash = contents.length === 1
					? this.computeArtifactHash(contents[0]!.content)
					: this.computeArtifactHash(JSON.stringify(
						[...contents].sort((a, b) => a.nodeId.localeCompare(b.nodeId))
							.map((c) => [c.nodeId, c.content]),
					))
				const singleNodeId = nodeIds.length === 1 ? nodeIds[0]! : null
				const multiNodeIds = nodeIds.length > 1 ? JSON.stringify(nodeIds) : null
				await tx.creationChainStage.upsert({
					where: { chainId_stageId: { chainId, stageId } },
					create: {
						chainId,
						stageId,
						status: 'done',
						artifactNodeId: singleNodeId,
						artifactNodeIds: multiNodeIds,
						artifactHash,
						confirmed: true,
						// 发现**不是重跑** ⇒ 计数从 0 起，绝不继承「重跑」语义。
						autoRerunCount: 0,
						staleFromStage: null,
						detail: null,
					},
					update: {
						status: 'done',
						artifactNodeId: singleNodeId,
						artifactNodeIds: multiNodeIds,
						artifactHash,
						confirmed: true,
						// ⚠️ **不**推进 autoRerunCount（发现不是重跑）⇒ update 里刻意不出现该字段。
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
			if (err instanceof ChainFreezeFinalizePendingError) {
				return this.holdFinalizePending(chainId, stageId, facts)
			}
			// ⭐ F-2：冻结投影失败必须映射到**自己的 reason**（与写路径逐字一致），
			//    否则会被报成 `stage_execution_failed` ⇒ reason 语义错 ⇒ 上层/用户拿到错误的可执行原因。
			const reason = err instanceof ChainFreezeProjectionError ? err.reason
				: err instanceof ChainDirectiveError ? err.reason
				: 'stage_execution_failed'
			return this.markRepair(chainId, stageId, reason)
		}
		return decision
	}

	/**
	 * 逐集 `partial`（集号连续但未齐）⇒ 阶段与链保持 **running**（规格 D3）：
	 * - 先过活性判活（既有口径）：停滞 ⇒ `awaiting_user` + `stage_artifact_stalled`（自愈闭集内）；
	 * - 有活动 ⇒ 保持 running；**仅当状态变化时写库**（5s tick 不得刷 updatedAt 与写放大，AC-8）。
	 */
	private async holdPartialStage(
		chainId: string,
		sessionId: string,
		stageId: ChainStageId,
		facts: ChainExecutionFacts,
		nowMs?: number,
	): Promise<ReturnType<typeof decideChainStep>> {
		const stageFact = facts.stages.find((x) => x.stageId === stageId)
		const liveness = await this.readLiveness(sessionId, nowMs ?? Date.now())
		if (liveness.stalled) {
			if (facts.state === 'awaiting_user' && stageFact?.detail === 'stage_artifact_stalled') {
				return { kind: 'noop' as const }
			}
			await this.updateChainState(chainId, 'awaiting_user', stageId)
			await this.updateStageDetail(chainId, stageId, 'stage_artifact_stalled')
			return { kind: 'handoff' as const, stageId, reason: 'stage_artifact_stalled' }
		}
		const stageChanged = stageFact?.status !== 'running' || (stageFact?.detail ?? null) !== null
		if (stageChanged) {
			await this.prisma.creationChainStage?.updateMany?.({
				where: { chainId, stageId },
				data: { status: 'running', detail: null },
			})
		}
		if (facts.state !== 'running') await this.updateChainState(chainId, 'running', stageId)
		return { kind: 'noop' as const }
	}

	/**
	 * S4 已批准、定稿指纹尚未落（`contentHash == null`）⇒ **等待态**（规格 D5 / AC-4）：
	 * 阶段与链保持 running + `detail='script_finalize_pending'`（非 repair），
	 * 等写路径首次定稿写入把 v2 清单摘要落到 `Story.contentHash` 后，下一 tick 核验通过即 done。
	 */
	private async holdFinalizePending(
		chainId: string,
		stageId: ChainStageId,
		facts: ChainExecutionFacts,
	): Promise<ReturnType<typeof decideChainStep>> {
		const stageFact = facts.stages.find((x) => x.stageId === stageId)
		const settled = facts.state === 'running'
			&& stageFact?.status === 'running'
			&& stageFact?.detail === 'script_finalize_pending'
		if (settled) return { kind: 'noop' as const }
		await this.prisma.creationChainStage?.updateMany?.({
			where: { chainId, stageId },
			data: { status: 'running', detail: 'script_finalize_pending' },
		})
		if (facts.state !== 'running') await this.updateChainState(chainId, 'running', stageId)
		return { kind: 'noop' as const }
	}

	/**
	 * 画布快照（**零写**读取）：走既有治理通道 `transactGovernedCanvasOps`，
	 * `build` 回调取快照后**返回 null** ⇒ outcome = `skipped_no_ops` ⇒ `session.canvasData` 完全不写。
	 * ⛔ 不新造绕过治理通道的画布读取函数（改服务端画布面 ⇒ 必须走合规通道）。
	 * ⚠️ stagedActions 在场时通道直接退让（`skipped_staged`）⇒ 拿不到快照 ⇒ fail-closed
	 *   （**不再**按「画布上无产物」处理 ⇒ 独立 reason，见下）。
	 * ⭐ F-3：快照取不到有**两种成因**（治理通道退让 / 会话不存在）⇒ 三态返回，
	 *    调用方据此给**独立 reason**（`canvas_snapshot_unavailable`），
	 *    与「画布上确实没有产物」（`missing_stage_directive`）区分开。
	 */
	private async readCanvasSnapshot(sessionId: string): Promise<
		| { outcome: 'ok'; canvas: CanvasData }
		| { outcome: 'staged' }
		| { outcome: 'missing_session' }
	> {
		let snapshot: CanvasData | undefined
		const outcome = await transactGovernedCanvasOps(
			this.prisma,
			sessionId,
			(canvas) => {
				snapshot = canvas
				return null
			},
			{ onStaged: 'skip' },
		)
		if (outcome.outcome === 'skipped_no_ops' && snapshot) return { outcome: 'ok', canvas: snapshot }
		if (outcome.outcome === 'skipped_staged') return { outcome: 'staged' }
		return { outcome: 'missing_session' }
	}

	/**
	 * ⭐ 活性判活（2026-12-29 裁决，spec §4.2）：从**既有三份账本**推导 agent 是否还可能产出，
	 * 零新字段 / 零迁移 / 零新增心跳机制。
	 * - `PendingInterruption`（`status='pending'` 且 `expiresAt > now`）= 活门（agent 在等用户）⇒ 不判停滞；
	 * - `AgentEvent`（最新 `ts`/`createdAt`）= agent 最后一次产出活动；
	 * - `Session.updatedAt` = 画布最后一次写入；
	 * - 过期门的 `updatedAt` = 用户收到「问题过期」的时刻（停滞宽限从此处起算）。
	 * 仅当 `!liveGate && now - max(上述活动) > CHAIN_STALL_GRACE_MS` 才判停滞。
	 */
	private async readLiveness(sessionId: string, nowMs: number): Promise<{
		liveGate: boolean
		lastActivityAtMs: number | undefined
		stalled: boolean
	}> {
		const [pendingGate, lastEvent, session] = await Promise.all([
			this.prisma.pendingInterruption?.findFirst?.({
				where: { threadId: sessionId, status: 'pending' },
				orderBy: { createdAt: 'desc' },
			}) ?? Promise.resolve(null),
			this.prisma.agentEvent?.findFirst?.({
				where: { threadId: sessionId },
				orderBy: { gSeq: 'desc' },
				select: { ts: true, createdAt: true },
			}) ?? Promise.resolve(null),
			this.prisma.session?.findUnique?.({
				where: { id: sessionId },
				select: { updatedAt: true },
			}) ?? Promise.resolve(null),
		])
		const gate = pendingGate as { expiresAt?: Date; updatedAt?: Date } | null
		const expiresAtMs = gate ? toEpochMs(gate.expiresAt) : undefined
		const liveGate = expiresAtMs !== undefined && expiresAtMs > nowMs
		const expiredGateAtMs = gate && !liveGate ? toEpochMs(gate.updatedAt) : undefined
		const ev = lastEvent as { ts?: Date; createdAt?: Date } | null
		const sess = session as { updatedAt?: Date } | null
		const lastActivityAtMs = [
			toEpochMs(ev?.ts),
			toEpochMs(ev?.createdAt),
			toEpochMs(sess?.updatedAt),
			expiredGateAtMs,
		].reduce<number | undefined>((max, v) =>
			(v !== undefined && (max === undefined || v > max) ? v : max), undefined)
		const stalled = !liveGate && lastActivityAtMs !== undefined && nowMs - lastActivityAtMs > CHAIN_STALL_GRACE_MS
		return { liveGate, lastActivityAtMs, stalled }
	}

	/**
	 * 计划集数 SSOT = `Story.episodeCount`（**既有列**，零迁移、零新字段）。
	 * ⛔ 禁造数：不得从模型自报 / directive / 计划里取集数（`ChainPlan` 内**不存在** `episodeCount` 键）。
	 * 取不到 Story 行 ⇒ 视为「未知」（0）⇒ 不做集数核验（不判假红）。
	 */
	private async readEpisodeCount(chainId: string, sessionId: string): Promise<number> {
		const chain = await this.prisma.creationChain?.findUnique?.({ where: { id: chainId } })
		const story = chain?.storyId
			? (await this.prisma.story?.findUnique?.({ where: { id: chain.storyId } }))
				?? (await this.prisma.story?.findFirst?.({ where: { sessionId } }))
			: await this.prisma.story?.findFirst?.({ where: { sessionId } })
		const raw = (story as { episodeCount?: number } | null | undefined)?.episodeCount
		return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
	}

	/**
	 * S5 镜头表机检（**唯一口径**）：directive 注入路径与画布发现路径共用。
	 * 返回失败原因；`undefined` = 通过。
	 */
	private verifyStoryboardMachineCheck(
		canvas: CanvasData,
		table: string,
		sb: ChainStoryboardMeta | undefined,
	): string | undefined {
		if (!sb?.modelKey) return 'storyboard_input_missing'
		if (!table.trim()) return 'storyboard_table_missing'
		const capabilities = resolveVideoModelCapabilities(sb.modelKey, sb.gatewayModelId)
		// 2026-12-31：结构化分镜脚本存在时先校验脚本本身，再比对「序列化串 == table == content」
		//（单一真源防漂移：任一不等即 storyboard_form_table_drift）；无 script 时两步跳过 ⇒ 旧路径逐字节不变。
		if (sb.script) {
			if (!validateStoryboardScript(sb.script, capabilities).ok) return 'storyboard_script_invalid'
			const serialized = serializeStoryboardScriptToTable(sb.script).trim()
			if (serialized !== table.trim() || (sb.table ? sb.table.trim() !== serialized : false)) {
				return 'storyboard_form_table_drift'
			}
		}
		if (!validateStoryboardTable(table, { maxDuration: capabilities.maxDuration }).ok) return 'storyboard_table_invalid'
		if (sb.table && sb.table.trim() !== table.trim()) return 'storyboard_table_drift'
		// 2027-01-02（缺陷 D1/D4/D5）：与 agent 写入硬门共用同一确定性内容契约。
		// 分镜表必须把对应集剧本的台词逐字还原进 Audio 列 + 逐行工艺项过关；
		// 集剧本从画布数据解析（storyboard.episode / script.episode 为锚点，不按标题猜）。
		const scriptNodes = canvas.nodes.map((n) => {
			const d = (n.data ?? {}) as Record<string, unknown>
			return {
				id: n.id,
				type: String(n.type ?? ''),
				title: typeof d.title === 'string' ? d.title : '',
				content: typeof d.content === 'string' ? d.content : '',
			}
		})
		const hintEpisode =
			typeof sb.episode === 'number' && Number.isInteger(sb.episode)
				? sb.episode
				: typeof sb.script?.episode === 'number' && Number.isInteger(sb.script.episode)
					? sb.script.episode
					: null
		const resolution = resolveEpisodeScriptForStoryboard(scriptNodes, { episode: hintEpisode })
		if (resolution.kind === 'missing_episode' || resolution.kind === 'ambiguous') {
			return 'storyboard_fidelity_invalid'
		}
		const fidelity = validateStoryboardFidelity(table, {
			maxDuration: capabilities.maxDuration,
			scriptText: resolution.kind === 'found' ? resolution.content : undefined,
			// 结构化分镜脚本（编辑面真源）序列化表：景别/角度/主体为占位 `—`，逐行工艺项由
			// validateStoryboardScript 在脚本层校验；此处仍校验 11 列 / 时间轴 / 台词覆盖。
			skipTechnique: Boolean(sb.script),
		})
		if (!fidelity.ok) return 'storyboard_fidelity_invalid'
		const assetIds = new Set(sb.assetNodeIds ?? [])
		if (!assetIds.size) return 'storyboard_asset_anchor_missing'
		for (const id of assetIds) {
			const node = canvas.nodes.find((n) => n.id === id)
			if (!node || (node.type !== 'image' && node.type !== 'text')) return 'storyboard_asset_anchor_missing'
		}
		for (const bound of Object.values(sb.nodeBindings ?? {})) {
			if (!assetIds.has(bound)) return 'storyboard_asset_anchor_missing'
		}
		return undefined
	}

	/** 单产物 `nodeId`/`content` 便捷字段与多产物 `nodes` 全集统一归一。 */
	private resolveDirectiveTargets(directive?: ChainStageDirective): Array<{ nodeId: string; content: string }> {
		if (!directive) return []
		if (directive.nodes?.length) {
			return directive.nodes.filter((n) => n?.nodeId?.trim() && n?.content?.trim())
		}
		return directive.nodeId?.trim() && directive.content?.trim()
			? [{ nodeId: directive.nodeId, content: directive.content }]
			: []
	}

	private canvasNodeContent(canvas: CanvasData, nodeId: string): string | undefined {
		const raw = canvas.nodes.find((n) => n.id === nodeId)?.data?.content
		return typeof raw === 'string' ? raw : undefined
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

	/**
	 * S7 交付执行失败（`start` / `tick` 返回 ok=false 或抛异常）专用：
	 * 画布事务已把 S7 标 `done` ⇒ 必须回落为 `failed`，
	 * 否则核心缺陷形态「**S7 标 done 但交付从未执行**」依然可达。
	 * 回落为 `failed`（而非 `pending`）⇒ 绝不自动重试（fail-closed）；
	 * 用户经 `POST /confirm`（S7）显式确认后才重新派发。
	 */
	private async markRepairAfterDeliveryFailure(chainId: string, stageId: ChainStageId, reason: string) {
		await this.prisma.creationChainStage?.updateMany?.({
			where: { chainId, stageId },
			data: { status: 'failed' },
		})
		return this.markRepair(chainId, stageId, reason)
	}
}
