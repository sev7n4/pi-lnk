/**
 * 回合外生成终态通报（2026-10-18 上游对齐，Nest→lane followUp）。
 *
 * 动机（#456 生产复测后的遗留缺口）：propose 终态等待有 13min cap、run_* HTTP 阻塞
 * 有端点超时——超过后生成继续在 Nest 侧跑，终态落地时**回合已经不在等**，模型与
 * 时间线都无从得知（前端画布对账只翻画布行，agent 侧零感知）。
 *
 * 通路：generation-reaper 每 5min 巡检扫「最近落终态 + 有画布会话 + 未通报」的记录 →
 * POST /sessions/:id/notify-generation → pi-runtime 裁决（工具仍在等 ⇒ 抑制；否则
 * 入 lane followUp，idle 由 drainQueued 空 prompt 兜底立刻开一轮，模型主动向用户简报）。
 *
 * 去重：metadata.agentTurnNotified 标记（durable，进程重启不重发）。reaper 扫描是
 * 唯一咽喉点——studio 各终态落点零改动，新增生成类型自动被覆盖。
 *
 * 纯函数模块（不持 Nest DI token）：reaper（studio 模块）直接 import，绕开
 * studio ↔ agent 的模块环（同 GenerationRecoveryService 的 Symbol 端口教训）。
 *
 * ⭐ **2026-10-21 补第三层防线（本 bug 的根因链）**
 *
 * 这个 bug（查 `GenerationRecord.updatedAt` 但该列不存在 ⇒ 每 5min 刷一次屏、
 * 「回合外终态通报」从 #459 合入起就没工作过）之所以能溜过两层防线，是因为：
 * 1. **类型层失守**：`LateNotifyPrisma` 是**手写**的最小面声明（为绕模块环而写）
 *    ⇒ 它的 `orderBy: { updatedAt: 'asc' | 'desc' }` 只是**字符串字面量**，
 *    prisma 的真实类型**根本没参与校验** ⇒ 写一个 DB 里不存在的列名，tsc 一声不吭；
 * 2. **运行层失守**：测试用 **mock prisma**（`findMany: async () => records`）
 *    ⇒ 查询参数被整个绕开 ⇒ 参数写错也测不出来。
 *
 * ⇒ 两层同时失效 ⇒ 缺陷直达生产。
 *
 * ⭐ 修法（**不加新抽象，只把类型接回真源**）：`LateNotifyPrisma` 的 prisma 侧签名
 * 改为从 **prisma 生成的类型**派生（`Prisma.GenerationRecordFindManyArgs` 等）⇒
 * 字段名写错 ⇒ **tsc 直接报错** ⇒ 第三层防线成立。
 * `import type` 是**纯类型**导入（编译后擦除）⇒ 零运行时依赖，不引入模块环。
 *
 * ⭐⭐ **2026-11-02 第二处同类字段名 bug（本次黑章鱼事件根因）**
 * 上一處把 `findMany` 接回了真源类型，但 `agentThread.findFirst` 的 `select` 仍手写
 * 成 `{ threadId: true }` —— 而 `AgentThread` 主键列是 **`id`**（不是 `threadId`，
 * schema:377 注释写明 `id String @id // threadId`）。Prisma 对该非法 select 抛校验错，
 * 被 `findFirst(...).catch(() => null)` 静默吞掉 ⇒ `thread` 恒为 null ⇒ 每条记录被
 * 永久标 `no-thread`（durable 去重键，永不重试）⇒ **回合外完成通知系统性失效**
 * （生产近 15h、跨多会话全部 no-thread）。
 * 修法：① select 取真实字段 `id`（接口 select 类型接回 `Prisma.AgentThreadSelect`
 *   做第三层防线）；② 去掉 `.catch(() => null)` 的静默吞错，改为 try/catch 区分
 *   「真·无线程」(→标 no-thread) 与「查询报错」(→warn + 下轮重试不落标记)，
 *   杜绝瞬时/确定性查询错误被固化成 no-thread。
 */
import type { Logger } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { redactProviderSnippet } from '@lnkpi/shared'

/**
 * 终态通报里携带的上游原文上限（P0，2026-12-31）。
 * 通报文案会进 agent 上下文（合并投递时按条累加），取 512 字符：常见上游 JSON 报错全貌够用，
 * 又不会把一次突发多条的通报撑成数 KB；完整 2048 字符片段仍在诊断抽屉里可查。
 */
const NOTIFY_PROVIDER_SNIPPET_MAX_LEN = 512

/** 与 pi-runtime GenerationTerminalNotice 通知载荷对齐（结构对齐，独立声明）。 */
export interface LateGenerationNotifyPayload {
	nodeId: string
	/**
	 * 终态三值（规格 2026-11-04-generation-terminal-projection §5.4）：cancelled
	 * 一等公民化——此前取消记录（metadata.errorCode=cancelled，record.status=failed）
	 * 被硬映射成 failed 通报，agent 复述「生成失败」、用户自己的取消被当故障播报。
	 */
	status: 'completed' | 'failed' | 'cancelled'
	recordId?: string
	kind?: string
	url?: string
	error?: string
	/**
	 * 失败时脱敏后的上游原始错误片段（P0，2026-12-31）。
	 * 此前通报只带 `meta.userMessage`（产品译文），模型看不到 `errorRaw` ⇒ 可被误译文案
	 * 锚定在错误方向（生产取证：2026-12-31 会话 ccb2e2e1798655581998，图生图被误译成
	 * 「一次只能生成 1 张」，agent 转向调画幅/分辨率）。
	 */
	providerSnippet?: string
	/** cancelled 时的退分事实（积分文案由 pi-runtime 侧拼装，Nest 只传事实字段）。 */
	refundedPoints?: number
}

/** 通报客户端的最小面（PiRuntimeClient 的结构子集，测试可注入假实现）。 */
export interface LateNotifyClient {
	notifyGeneration(
		sessionId: string,
		payload: LateGenerationNotifyPayload,
	): Promise<{ delivered: boolean; reason?: string }>
}

/**
 * 通报所需 prisma 最小面（PrismaService 的结构子集）。
 *
 * ⭐ **prisma 侧的签名从 prisma 生成的类型派生**（2026-10-21）——
 * 这样「查了一个 DB 里不存在的列」在 **tsc 阶段**就会报错，而不是等到生产刷屏。
 * 详见文件头「第三层防线」注记。
 *
 * - `FindManyArgs` / `FindFirstArgs`：用 prisma 的**真类型** ⇒ 字段名与形态受真源约束；
 * - `where` 保留 `Record<string, unknown>` 宽类型：调用点的过滤条件是**运行时拼装**的
 *   （`status.in` / `sessionId.not` / `updatedAt.gte`），保持宽类型免去噪音；
 *   但**字段名**本身由下面的 `Prisma.*WhereInput` 约束（见 `where` 的类型注记）。
 */
export interface LateNotifyPrisma {
	generationRecord: {
		findMany(
			args: Omit<Prisma.GenerationRecordFindManyArgs, 'where'> & {
				where: Prisma.GenerationRecordWhereInput
			},
		): Promise<
			Array<{
				id: string
				type: string
				status: string
				url: string | null
				sessionId: string | null
				nodeId: string | null
				metadata: string | null
			}>
		>
		update(args: { where: { id: string }; data: { metadata: string } }): Promise<unknown>
	}
	agentThread: {
		findFirst(
			args: Omit<Prisma.AgentThreadFindFirstArgs, 'where' | 'select'> & {
				where: Prisma.AgentThreadWhereInput
				// ⭐ 第三层防线（接回真源类型）：select 的类型来自 prisma 生成的
				// `AgentThreadSelect` ⇒ 写错字段名（如历史 bug 的 `threadId`）在 tsc 阶段
				// 直接报错，而不是等到生产把合法线程静默判成 no-thread。
				// AgentThread 的主键列就是 `id`（schema:377 注释 `id String @id // threadId`），
				// 即对外所称的 threadId；select 必须取 `id`，不能取不存在的 `threadId`。
				select: Prisma.AgentThreadSelect
			},
		): Promise<{ id: string } | null>
	}
}

export function piLateNotifyEnabled(): boolean {
	if (process.env.PI_RUNTIME_MODE?.trim().toLowerCase() === 'off') return false
	return !!process.env.PI_RUNTIME_URL?.trim()
}

/**
 * P1-a（2026-12-26）：失败原因是否属于「上游限流 / 配额」——这类失败**用户无可作为**，
 * 通报它只需要一句事实，不值得开一轮 LLM。
 *
 * ⚠️ 刻意**不复用** `packages/shared/src/quotaFailure.ts` 的 `parseQuotaFailure`：
 * 其正则是英文措辞（`rate.?limit` / `quota` / `429`），而生产视频失败文案是中文
 * 「上游生成服务限流，请稍后重试」⇒ 复用会**假阴性**（判据打在测不到的路上）。
 * 本谓词只判「是否限流类」，不解析恢复时刻（那仍归 `parseQuotaFailure`）。
 */
const RATE_LIMITED_REASON = /限流|配额|额度|\b429\b|rate.?limit|too many requests|quota/i

export function isRateLimitedFailureReason(text: string | undefined | null): boolean {
	if (typeof text !== 'string' || text.trim() === '') return false
	return RATE_LIMITED_REASON.test(text)
}

/** P1-a kill switch：默认 on；`PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED=false` 回退逐条 LLM 通报。 */
export function noLlmRateLimitedEnabled(): boolean {
	return process.env.PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED !== 'false'
}

/**
 * 确定性系统事件落库端口（P1-a）。
 *
 * 实现方 = `out-of-turn-fallback.ts` 的 `deliverSystemEventForRecord`（轨道 B 同源）。
 * **缺省不传 = P1-a 不生效**（逐字节旧行为），保证既有调用点零回归。
 */
export interface DeliverSystemEventPort {
	(input: {
		rec: { id: string; type: string; status: string; url: string | null; sessionId: string | null; nodeId: string | null }
		meta: Record<string, unknown>
		threadId: string
	}): Promise<{ delivered: boolean; reason?: string }>
}

/**
 * P1-a 分流：限流失败 ⇒ 走确定性系统事件（零 LLM 轮）。
 *
 * 返回 `{ handled }`：`handled=true` 表示本记录已落终态标记（不再重扫）；
 * `write-failed` ⇒ **不落标记**，下一轮重试（fail-soft）。
 *
 * ⚠️ 端口内部（`deliverSystemEventForRecord`）已落 marker；此处再落一次是**幂等**的
 * （同键同值 `system-event:<recordId>`），目的是让本模块成为**唯一标记写者**——
 * 端口可能被替换成不落标记的实现（测试替身/未来实现），不能把防重扫押在它身上。
 */
async function deliverDeterministicForRateLimited(
	prisma: LateNotifyPrisma,
	logger: { warn(msg: string): unknown; log(msg: string): unknown },
	rec: { id: string; type: string; status: string; url: string | null; sessionId: string | null; nodeId: string | null },
	meta: Record<string, unknown>,
	threadId: string,
	deliver: DeliverSystemEventPort,
): Promise<{ handled: boolean }> {
	try {
		const out = await deliver({ rec, meta, threadId })
		if (out.delivered || out.reason !== 'write-failed') {
			await markNotified(prisma, rec.id, meta, `system-event:${rec.id}`)
			logger.log(
				`[late-notify] ${rec.type} ${rec.id} node=${rec.nodeId} → thread=${threadId} ` +
					`限流失败走确定性系统事件（零 LLM）delivered=${out.delivered}${out.reason ? ` (${out.reason})` : ''}`,
			)
			return { handled: true }
		}
		logger.warn(`[late-notify] ${rec.type} ${rec.id} 确定性系统事件落库失败（下轮重试）`)
		return { handled: false }
	} catch (err) {
		logger.warn(`[late-notify] ${rec.type} ${rec.id} 确定性系统事件异常（下轮重试）: ${errMessage(err)}`)
		return { handled: false }
	}
}

/**
 * push 重试封顶（L3，spec §L3-2）：reaper 5min 一轮，6 次 ≈ 30min。
 * 到顶落 `undeliverable:session-gone` 停止刷屏——该 marker 对 L1（deferred push）
 * 仍视为 pending（会话复活后补投），只是 reaper 不再重试。
 */
export const LATE_NOTIFY_MAX_ATTEMPTS = 6

/**
 * L1 pending 判定（spec §L1）：marker 未设置 或 `undeliverable:*` ⇒ 待投递；
 * `delivered` / `suppressed:*`（工具仍在等，等待者自收）/ `no-target` / `no-thread`
 * （无人消费）均为终态处理。
 */
export function isBriefPendingOutcome(outcome: unknown): boolean {
	if (typeof outcome !== 'string' || !outcome) return true
	return outcome.startsWith('undeliverable:')
}

/** 通报失败/成功都要推进 attempts（L3 封顶计数）。 */
function nextAttemptCount(meta: Record<string, unknown>): number {
	const n = meta.agentTurnNotifyAttempts
	return typeof n === 'number' && Number.isFinite(n) ? n + 1 : 1
}

function parseMeta(raw: string | null | undefined): Record<string, unknown> {
	if (!raw) return {}
	try {
		const parsed = JSON.parse(raw) as unknown
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
	} catch {
		return {}
	}
}

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err)
}

/** 生成类型 → 通报文案用词（与 reaper 的 REAP_REASON_BY_TYPE 同族但更短）。 */
function kindLabel(type: string): string {
	if (type.startsWith('video')) return '视频'
	if (type.startsWith('audio')) return '音频'
	if (type.startsWith('text')) return '文案'
	return '图片'
}

/**
 * 终态记录 → 通报载荷（reaper scan 与 L1 deferred push 共用，零分叉）。
 * 失败原因取记录自带 userMessage；cancelled 一等公民化（规格 2026-11-04 §5.4）。
 */
export function buildNotifyPayload(
	rec: { id: string; type: string; status: string; url: string | null; nodeId: string },
	meta: Record<string, unknown>,
): LateGenerationNotifyPayload {
	const errorMessage =
		rec.status !== 'completed' && typeof meta.userMessage === 'string' && meta.userMessage
			? meta.userMessage
			: undefined
	const isCancelled = meta.errorCode === 'cancelled'
	// P0（2026-12-31）：失败（非取消）记录附带脱敏后的上游原文。
	// 数据源 = applyFailureDiagnosticMeta 已落库的 `metadata.errorRaw`（截断 8000 前缀）；
	// 脱敏复用 generationDiagnostics 的 redactProviderSnippet（Bearer / sk- / 邮箱 / 手机号 / 查询参数）。
	const errorRaw =
		rec.status !== 'completed' && !isCancelled && typeof meta.errorRaw === 'string'
			? meta.errorRaw.trim()
			: ''
	const providerSnippet = errorRaw
		? redactProviderSnippet(errorRaw, NOTIFY_PROVIDER_SNIPPET_MAX_LEN)
		: ''
	const refundedPoints =
		typeof meta.refundedPoints === 'number' && meta.refundedPoints > 0 ? meta.refundedPoints : undefined
	return {
		nodeId: rec.nodeId,
		status: rec.status === 'completed' ? 'completed' : isCancelled ? 'cancelled' : 'failed',
		...(rec.id ? { recordId: rec.id } : {}),
		kind: kindLabel(rec.type),
		...(rec.url ? { url: rec.url } : {}),
		...(rec.status !== 'completed' && errorMessage ? { error: errorMessage } : {}),
		...(providerSnippet ? { providerSnippet } : {}),
		...(isCancelled && refundedPoints ? { refundedPoints } : {}),
	}
}

/**
 * 单轮通报扫描：返回成功落标记的记录数（含 suppressed/no-thread 的标记——
 * 它们也是「已处理」，防止每轮重扫）。
 */
export async function notifyLateGenerationTerminals(
	prisma: LateNotifyPrisma,
	client: LateNotifyClient,
	logger: { warn(msg: string): unknown; log(msg: string): unknown },
	opts?: {
		lookbackMs?: number
		batch?: number
		/**
		 * 回合外投影记账者钩子（2026-11-02 天鹅事故 P0-A）。
		 *
		 * 背景：notify delivered 只保证「简报轮会在 pi 侧跑起来」（Layer 2 drain 修复
		 * PR #679），但该 run 不属于任何用户 turn ⇒ Nest 主流不存在 ⇒ 简报**零落库**
		 * （AgentMessage 是展示层 SSOT）⇒ 刷新/历史恢复永远看不到，在线旁听也归因混乱。
		 *
		 * 语义：仅在 `delivered: true` 后对**该线程**调用一次；实现方（AgentService，
		 * 经 reaper 的 outOfTurnProjectionHook 注入）挂短命事件订阅记账到 agent_end。
		 * fire-and-forget：本函数不 await、不感知其成败（投影失败只影响可见性，
		 * 不影响通报去重主链路）。
		 */
		onDelivered?: (threadId: string) => void
		/**
		 * 投影订阅**预挂**钩子（2026-11-03 蓝老虎复测 Layer 3：订阅时序竞态）。
		 *
		 * 生产实证（thread cmvzixb8k0018pc01ktoxthpy）：runtime 在 notify-generation
		 * handler 内同步启动 drain（followUp → void drainQueued → lane.prompt 通报文案），
		 * 简报轮 agent_start 在 notify **响应返回前**就已发出；而 Nest 侧 onDelivered
		 * 要等响应回来再经 prisma 归属查询才挂订阅（实测晚 ~500ms+）⇒ `from=now`
		 * 错过 agent_start ⇒ 因果围栏（只记账自己见到 agent_start 的 run）把简报轮
		 * 全部事件静默丢弃 ⇒ P0-A 形同虚设（简报在 pi transcript 里存在、Nest 永远不可见）。
		 *
		 * 语义：**在 client.notifyGeneration 之前**对该线程 await 调用一次——实现方
		 * （AgentService.armOutOfTurnProjection）挂事件订阅并等 SSE open，使被触发
		 * 简报轮的 agent_start 必然落在 from=now 窗口内（与主流「先订阅再 prompt」
		 * 同一严格时序，agent.service.ts:2394 同构注释）。
		 * fail-open：抛错只 warn、通报照发（退化回 onDelivered 后置订阅的旧行为，
		 * 最坏丢一次简报落库，不影响通报去重主链路）。
		 */
		onBeforeNotify?: (threadId: string) => Promise<void> | void
		/**
		 * P1-a（2026-12-26）：确定性系统事件落库端口。传入即启用「限流失败免 LLM」分流；
		 * **缺省不传 = 逐字节旧行为**（每条终态各开一轮 LLM）。
		 */
		deliverSystemEvent?: DeliverSystemEventPort
	},
): Promise<number> {
	// 回看窗：默认 10min（> reaper 5min 巡检间隔，覆盖窗口无缝；终态后 10min 内必被扫到）。
	const lookbackMs = opts?.lookbackMs ?? 10 * 60_000
	const batch = opts?.batch ?? 30
	// ⭐ 扫描失败**降级不崩**（2026-10-21）：坏查询（如列缺失）不该每 5min 在生产刷一次屏。
	// 判据：prisma 的参数校验错误是**确定性的**（重试无用）⇒ 降级 + 一次性告警即可。
	// ⚠️ 这里的 catch 正是本 bug 之前**没有**的东西 —— 少了它，一次列缺失会变成
	// 「每 5 分钟一条 error」的无限刷屏，把真正的错误淹没在噪音里。
	let records: Awaited<
		ReturnType<LateNotifyPrisma['generationRecord']['findMany']>
	>
	try {
		records = await prisma.generationRecord.findMany({
			where: {
				status: { in: ['completed', 'failed'] },
				sessionId: { not: null },
				updatedAt: { gte: new Date(Date.now() - lookbackMs) },
			},
			select: {
				id: true,
				type: true,
				status: true,
				url: true,
				sessionId: true,
				nodeId: true,
				metadata: true,
			},
			take: batch,
			orderBy: { updatedAt: 'asc' },
		})
	} catch (err) {
		logger.warn(
			`late_generation_scan_failed (degraded, skipped): ${
				err instanceof Error ? err.message : String(err)
			}`,
		)
		return 0
	}

	let handled = 0
	for (const rec of records) {
		const meta = parseMeta(rec.metadata)
		if (meta.agentTurnNotified) continue // 已通报过（durable 去重键）
		// 通报三大前提：有画布会话、有节点 id、会话上存在 agent 线程。
		if (!rec.sessionId || !rec.nodeId) {
			await markNotified(prisma, rec.id, meta, 'no-target')
			handled += 1
			continue
		}
		let thread: { id: string } | null
		try {
			thread = await prisma.agentThread.findFirst({
				where: { sessionId: rec.sessionId },
				orderBy: { updatedAt: 'desc' },
				select: { id: true },
			})
		} catch (err) {
			// 查询失败 ≠ 无线程：不落 no-thread 永久跳过重扫，下轮巡检重试即可，
			// 避免瞬时/确定性查询错误（如字段名写错）被 catch 吞掉后固化成 no-thread 导致通知永远失联。
			logger.warn(`[late-notify] ${rec.type} ${rec.id} 查询 agent 线程失败（下轮重试）: ${errMessage(err)}`)
			continue
		}
		if (!thread) {
			// 无 agent 线程 = 该画布从未开过对话 ⇒ 永远不会有人消费通报，落标记防重扫。
			await markNotified(prisma, rec.id, meta, 'no-thread')
			handled += 1
			continue
		}
		// 失败原因/cancelled 语义统一在 payload builder（reaper scan 与 L1 共用）。
		const payload = buildNotifyPayload({ ...rec, nodeId: rec.nodeId }, meta)
		// P1-a：限流/配额类失败 ⇒ 用户无可作为，通报只需一句事实 ⇒ 走确定性系统事件（零 LLM 轮）。
		// 生产实证（2026-12-26）：315 条回合外通报里 291 条是视频限流失败，每条各开一轮 LLM，
		// 占该会话 prompt token 的 62.5%，并把文本模型日配额一并打穿（跨能力级联）。
		if (
			opts?.deliverSystemEvent &&
			noLlmRateLimitedEnabled() &&
			payload.status === 'failed' &&
			isRateLimitedFailureReason(payload.error)
		) {
			const out = await deliverDeterministicForRateLimited(
				prisma,
				logger,
				{ ...rec, nodeId: rec.nodeId },
				meta,
				thread.id,
				opts.deliverSystemEvent,
			)
			if (out.handled) handled += 1
			continue
		}
		// ⭐ 订阅先于触发（Layer 3）：先让投影方把事件订阅挂上并等 SSE open，
		// 再发 notify——runtime 收到 notify 同步开简报轮，agent_start 必然落在
		// 订阅窗口内。arm 失败 fail-open（照常通报，退化回旧行为）。
		if (opts?.onBeforeNotify) {
			try {
				await opts.onBeforeNotify(thread.id)
			} catch (err) {
				logger.warn(`[late-notify] 投影订阅预挂失败（照常通报）: ${errMessage(err)}`)
			}
		}
		try {
			const result = await client.notifyGeneration(thread.id, payload)
			// delivered=false（工具仍在等）也是确定性结果，落标记防重发。
			// ⚠️ 会话不在这个 pi-runtime 实例（磁盘无/身份预检不过/BYOK 离线）是
			// **throw 404**（走下方 catch），不是 delivered:false——此处注释曾经
			// 写反过（2026-11-29 生产取证纠偏）。
			await markNotified(prisma, rec.id, meta, result.delivered ? 'delivered' : `suppressed:${result.reason ?? 'unknown'}`)
			handled += 1
			if (result.delivered) opts?.onDelivered?.(thread.id)
			logger.log(
				`[late-notify] ${rec.type} ${rec.id} node=${rec.nodeId} → thread=${thread.id} ` +
					`delivered=${result.delivered}${result.reason ? ` (${result.reason})` : ''}`,
			)
		} catch (err) {
			// L3 封顶（spec §L3-2）：投递失败推进计数，≥6 次落 `undeliverable:session-gone`
			// 停止每轮刷屏。该 marker 对 L1 deferred push 仍是 pending（会话复活后补投）。
			//
			// ⭐⭐ **缺口①（2026-12-08 生产实证修复）**：此前「未到封顶」分支**只 warn
			// 不写库** ⇒ 下一轮 `nextAttemptCount(meta)` 读回 `agentTurnNotifyAttempts
			// === undefined` ⇒ 恒返回 1 ⇒ 封顶分支永不可达 ⇒ 该记录被**无限重试**
			// （reaper 每 5min 一轮，永不停止）。生产实证：真实用户 video 记录
			// `cmxewf0e90044mk01lh1jxyd2` 连续 6 次失败，日志**每次都写「第 1 次」**。
			//
			// ⚠️ 推进计数时**只写 attempts，绝不写 `agentTurnNotified`**——后者是 L1
			// pending 判定的键（`isBriefPendingOutcome` 只认 `undeliverable:` 前缀为
			// pending）：写成别的值会让 L1 补投兜底跳过本记录 ⇒ 简报永久失联。
			const attempts = nextAttemptCount(meta)
			if (attempts >= LATE_NOTIFY_MAX_ATTEMPTS) {
				await markNotified(prisma, rec.id, meta, 'undeliverable:session-gone', attempts)
				handled += 1
				logger.warn(
					`[late-notify] ${rec.type} ${rec.id} 连续 ${attempts} 次投递失败 → 落 undeliverable 标记（L1 下一轮会话复活后补投）: ${errMessage(err)}`,
				)
			} else {
				// 未到封顶：推进计数并落库（下一轮必须读到本轮的值，否则计数归零 ⇒ 无限重试）。
				// 不落 `agentTurnNotified` ⇒ 该记录对 L1 仍是 pending（补投兜底不受影响）。
				await markAttempts(prisma, rec.id, meta, attempts)
				logger.warn(`[late-notify] ${rec.type} ${rec.id} 通报失败（第 ${attempts} 次，下轮重试）: ${errMessage(err)}`)
			}
		}
	}
	return handled
}

async function markNotified(
	prisma: LateNotifyPrisma,
	recordId: string,
	meta: Record<string, unknown>,
	outcome: string,
	attempts?: number,
): Promise<void> {
	await prisma.generationRecord.update({
		where: { id: recordId },
		data: {
			metadata: JSON.stringify({
				...meta,
				...(attempts !== undefined ? { agentTurnNotifyAttempts: attempts } : {}),
				agentTurnNotified: outcome,
				agentTurnNotifiedAt: new Date().toISOString(),
			}),
		},
	})
}

/**
 * 只推进封顶计数（缺口① 修复）。
 *
 * ⛔ **绝不写 `agentTurnNotified`**：它是 L1 pending 判定的键
 * （`isBriefPendingOutcome` 只把 `undeliverable:` 前缀当 pending），写成别的值
 * 会让「会话复活后补投」这条兜底腿跳过本记录 ⇒ 简报永久失联。
 * 「未送达」这件事由「没有 agentTurnNotified 键」本身表达，不需要额外标记。
 *
 * 写入会刷新 prisma 的 `@updatedAt` ⇒ 记录继续留在 reaper 的回看窗内
 * ⇒ 下一轮仍会被扫到并继续推进计数（这正是「6 次 ≈ 30min」封顶窗口的语义）；
 * 封顶后落 `undeliverable:` marker 短路 ⇒ 该记录自然滑出回看窗。
 */
async function markAttempts(
	prisma: LateNotifyPrisma,
	recordId: string,
	meta: Record<string, unknown>,
	attempts: number,
): Promise<void> {
	await prisma.generationRecord.update({
		where: { id: recordId },
		data: {
			metadata: JSON.stringify({
				...meta,
				agentTurnNotifyAttempts: attempts,
			}),
		},
	})
}

/** notifyPendingForSession 的可选参数。 */
export interface NotifyPendingOpts {
	/**
	 * 本轮对话线程 key（caller 在 turn 主块已持有；缺省按 sessionId findFirst 兜底）。
	 * 简报 followUp 落在用户**当前**线程上——比 reaper 的「最新线程」更贴近用户语境。
	 */
	threadId?: string
	/** 回看窗（毫秒）。缺省 24h（env `LATE_NOTIFY_INJECT_MAX_AGE_HOURS` 可调）。 */
	maxAgeMs?: number
	/** 与 reaper scan 同形：notify 前 arm 投影订阅（先订阅再触发的时序铁律）。 */
	onBeforeNotify?: (threadId: string) => Promise<void> | void
	/** 与 reaper scan 同形：delivered 后派发投影记账者。 */
	onDelivered?: (threadId: string) => void
	/** P1-a：确定性系统事件端口（与 reaper scan 同形；缺省 = 逐字节旧行为）。 */
	deliverSystemEvent?: DeliverSystemEventPort
}

/**
 * L1 store-and-forward（spec 2026-11-29-late-notify-store-forward §L1）：
 * 会话复活点（用户下一轮发言、turn 主块 prompt 被接受后）补投「未送达的终态简报」。
 *
 * 与 reaper scan 逐字节同形的投递链（thread → arm → notify → mark），
 * 差别仅在**选取面**：不看 10min lookback，而看「pending 且未过回看窗」——
 * reaper 已放弃（undeliverable 封顶）或当年静默丢失（marker 未设置）的记录
 * 都在此复活。先到先得：push（L2）若已 delivered，此处按 marker 跳过。
 *
 * 返回已处理的记录数。投递抛错不落 marker ⇒ 下一轮再试；调用方 fire-and-forget。
 */
export async function notifyPendingForSession(
	prisma: LateNotifyPrisma,
	client: LateNotifyClient,
	logger: { warn(msg: string): unknown; log(msg: string): unknown },
	sessionId: string,
	opts?: NotifyPendingOpts,
): Promise<number> {
	const maxAgeMs =
		opts?.maxAgeMs ??
		(Number(process.env.LATE_NOTIFY_INJECT_MAX_AGE_HOURS) > 0
			? Number(process.env.LATE_NOTIFY_INJECT_MAX_AGE_HOURS) * 3_600_000
			: 24 * 3_600_000)
	let records: Awaited<ReturnType<LateNotifyPrisma['generationRecord']['findMany']>>
	try {
		// ⭐ 过滤必须落在**查询层**（2026-11-29 生产探针实证）：活跃画布 24h 内常有
		// 几十条已通报记录，`take:10 asc` 整页被 delivered 占满 ⇒ 页外的 pending
		// 永远不可见（mock prisma 绕开 where，单测抓不到——本文件头「运行层失守」同族）。
		// 判定改由 SQL 承担：未标记（无 agentTurnNotified 键）∨ undeliverable（L3 封顶
		// 后 L1 仍视为 pending）两段查询合并；客户端 isBriefPendingOutcome 仍兜底。
		const baseWhere = {
			sessionId,
			status: { in: ['completed', 'failed'] },
			nodeId: { not: null },
			updatedAt: { gte: new Date(Date.now() - maxAgeMs) },
		}
		const select = { id: true, type: true, status: true, url: true, sessionId: true, nodeId: true, metadata: true }
		const [unmarked, undeliverable] = [
			await prisma.generationRecord.findMany({
				where: { ...baseWhere, metadata: { not: { contains: 'agentTurnNotified' } } },
				select,
				take: 10,
				orderBy: { updatedAt: 'asc' },
			}),
			await prisma.generationRecord.findMany({
				where: { ...baseWhere, metadata: { contains: '"agentTurnNotified":"undeliverable:' } },
				select,
				take: 10,
				orderBy: { updatedAt: 'asc' },
			}),
		]
		// 按 id 去重：两段查询语义上互斥，但两次查询间 metadata 可能被并发改写
		// （如 reaper 恰好落 delivered）造成同记录双入 —— 去重防重复简报。
		const seen = new Set<string>()
		records = [...unmarked, ...undeliverable].filter((r) => !seen.has(r.id) && seen.add(r.id))
	} catch (err) {
		logger.warn(`[late-notify] L1 pending 查询失败（本轮跳过）: ${errMessage(err)}`)
		return 0
	}
	const pending = records.filter((rec) => isBriefPendingOutcome(parseMeta(rec.metadata).agentTurnNotified))
	if (pending.length === 0) return 0

	let threadId = opts?.threadId
	if (!threadId) {
		const thread = await prisma.agentThread.findFirst({
			where: { sessionId },
			orderBy: { updatedAt: 'desc' },
			select: { id: true },
		})
		if (!thread) return 0 // 无线程 = 无人消费（理论不可达：L1 挂钩点就在对话轮内）
		threadId = thread.id
	}

	let handled = 0
	for (const rec of pending) {
		if (!rec.nodeId) continue
		const meta = parseMeta(rec.metadata)
		const payload = buildNotifyPayload({ ...rec, nodeId: rec.nodeId }, meta)
		// P1-a：与 reaper scan 同形分流（限流失败 ⇒ 确定性系统事件，零 LLM 轮）。
		if (
			opts?.deliverSystemEvent &&
			noLlmRateLimitedEnabled() &&
			payload.status === 'failed' &&
			isRateLimitedFailureReason(payload.error)
		) {
			const out = await deliverDeterministicForRateLimited(
				prisma,
				logger,
				{ ...rec, nodeId: rec.nodeId },
				meta,
				threadId,
				opts.deliverSystemEvent,
			)
			if (out.handled) handled += 1
			continue
		}
		if (opts?.onBeforeNotify) {
			try {
				await opts.onBeforeNotify(threadId)
			} catch (err) {
				logger.warn(`[late-notify] L1 投影订阅预挂失败（照常补投）: ${errMessage(err)}`)
			}
		}
		try {
			const result = await client.notifyGeneration(threadId, payload)
			await markNotified(prisma, rec.id, meta, result.delivered ? 'delivered' : `suppressed:${result.reason ?? 'unknown'}`)
			handled += 1
			if (result.delivered) opts?.onDelivered?.(threadId)
			logger.log(
				`[late-notify] L1 补投 ${rec.type} ${rec.id} node=${rec.nodeId} → thread=${threadId} ` +
					`delivered=${result.delivered}${result.reason ? ` (${result.reason})` : ''}`,
			)
		} catch (err) {
			// 不落 marker：下一轮 turn 复活后再试（会话可能恰好又离线/身份预检不过）。
			logger.warn(`[late-notify] L1 补投失败（下轮再试） ${rec.type} ${rec.id}: ${errMessage(err)}`)
		}
	}
	return handled
}
