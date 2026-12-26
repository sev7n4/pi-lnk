/**
 * 缺口 C · 轨道 B：回合外终态简报的「送达兜底」（Nest 侧直接落系统事件消息）。
 *
 * ## 为什么存在
 *
 * 轨道 A（`late-generation-notify.ts`）是**实时**通道：reaper 扫「最近 10min 进入终态」
 * 的记录 → pi-runtime 开一轮 agent 回合 → 模型主动向用户简报 → 简报落 AgentMessage。
 * 它有两条硬约束（生产实证，规格 §3.1）：
 *
 * 1. **窗口**：L1 补投只捞 `updatedAt >= now - 24h` ⇒ 用户离开超过 24h 再回来，
 *    补投**连尝试都不做**（生产实证：同一批 8 个视频，用户离开 26.8h 后回来，全部落窗外）。
 * 2. **触发点**：L1 只在**用户发言**时被触发（prompt 被接受之后）⇒ 仅打开会话不发言
 *    永远不补投。
 *
 * ⇒ 「用户回来仍收不到」是可复现的批量丢失，比「用户不回来」更该修。
 *
 * ## 做什么
 *
 * 超龄（>24h）且**轨道 A 已彻底放弃**的终态记录，由 Nest 侧**直接**落一条
 * `role='user'` + `[系统事件·` 前缀的 `AgentMessage` ⇒ 用户下次打开会话即见。
 *
 * ⭐ **零 LLM / 零 runtime 会话依赖 / 前端零改动**：
 * - 零 LLM：不跑 agent 回合（每条 pending 跑一轮 = N 次 LLM + 画布工具核实）；
 * - 零 runtime 依赖：BYOK 离线会话在 runtime `ensureLoaded` 的**平台默认身份预检**下
 *   恒 404（apiKey 不落盘是安全红线，改不了）⇒ 轨道 A 对 BYOK 会话**结构性不可达**；
 * - 前端零改动：`isUserSystemEvent` = `role==='user'` && 文本命中 `[系统事件·` 前缀
 *   （既有判据，`agentMessageRender.ts`）⇒ 直接渲染为「系统」标签 + 事件态卡片。
 *
 * ## 与轨道 A 的互斥（三条腿互不干扰）
 *
 * - **选取面互斥**：轨道 A = 终态后 10min 回看窗；轨道 B = `now-30d < updatedAt < now-24h`
 *   ⇒ 两者在时间上不可能同时命中同一条记录（24h ≫ 10min）。
 * - **marker 互斥**：轨道 B 落 `agentTurnNotified = 'system-event:<recordId>'` ⇒
 *   - 轨道 A 的 `if (meta.agentTurnNotified) continue` ⇒ 跳过（truthy）；
 *   - L1 的「未标记」查询（`metadata NOT CONTAINS 'agentTurnNotified'`）⇒ 不命中；
 *   - L1 的 `undeliverable:` 段查询 ⇒ 不命中；
 *   - `isBriefPendingOutcome('system-event:*')` ⇒ false（终态，非 pending）。
 * - **落库幂等**：marker 写失败时下一轮会重扫 ⇒ 落库前先按 `recordId` 查既有兜底消息，
 *   命中则只补 marker 不重复落库（见 C5）。
 *
 * ## 刻意不做
 *
 * - ❌ 不新增消息 role（复用 `role='user'` + 前缀约定）；
 * - ❌ 不做前端改动；
 * - ❌ 不做主动推送（Push/邮件/站内信）—— 后端零基础设施，独立立项评估（规格 §7）。
 * - ❌ 不改 runtime 的 `ensureLoaded` 身份预检（apiKey 不落盘 = 安全红线）。
 *
 * 纯函数模块（不持 Nest DI token）：reaper（studio 模块）直接 import，绕开
 * studio ↔ agent 的模块环（同 `late-generation-notify.ts` 的纪律）。
 */
import type { Prisma } from '@prisma/client'
import { runWithMessageSeq, type MessageSeqDb } from './agent-message-seq'
import { sanitizeAgentMessageContent } from './agentMessageSanitize'
import { isBriefPendingOutcome } from './pi-runtime/late-generation-notify'

/**
 * 兜底扫描的 prisma 最小面。
 *
 * ⭐ 与 `late-generation-notify.ts` 同款纪律：**类型接回 prisma 真源**
 * （`Prisma.GenerationRecordWhereInput` 等）⇒ 字段名写错在 tsc 阶段就报错，
 * 而不是等生产静默失联（该文件头「第三层防线」注记）。
 */
export interface OutOfTurnFallbackPrisma {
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
				select: Prisma.AgentThreadSelect
			},
		): Promise<{ id: string } | null>
	}
	agentMessage: {
		aggregate(args: {
			_max: { seq: true }
			where: { threadId: string }
		}): Promise<{ _max: { seq: number | null } }>
		findFirst(
			args: Omit<Prisma.AgentMessageFindFirstArgs, 'where' | 'select'> & {
				where: Prisma.AgentMessageWhereInput
				select: Prisma.AgentMessageSelect
			},
		): Promise<{ id: string } | null>
		create(args: Prisma.AgentMessageCreateArgs): Promise<{ id: string }>
	}
}

/** 兜底落库结果（供调用方记日志/指标）。 */
export interface OutOfTurnFallbackResult {
	/** 本轮捞到的候选记录数。 */
	scanned: number
	/** 本轮实际落库（送达）的条数。 */
	delivered: number
	/** 跳过（已被标记 / 无目标 / 已取消 / 无线程 / 消息已存在）的条数。 */
	skipped: number
	/** 落库或标记失败（下一轮重试）的条数。 */
	failed: number
}

/** feature flag：默认开（修复即生效）；关掉即回到「只有轨道 A」的现状。 */
export function outOfTurnFallbackEnabled(): boolean {
	return process.env.OUT_OF_TURN_FALLBACK_ENABLED !== 'false'
}

function positiveNumber(raw: string | undefined, fallback: number): number {
	const n = Number(raw)
	return Number.isFinite(n) && n > 0 ? n : fallback
}

/** 轨道 A 的 L1 补投窗口（默认 24h）⇒ 兜底只捞比它更旧的记录，两者互斥。 */
export function defaultFallbackMinAgeMs(): number {
	return positiveNumber(process.env.OUT_OF_TURN_FALLBACK_MIN_AGE_HOURS, 24) * 3_600_000
}

/** 兜底回填上限（默认 30 天）⇒ 防止历史存量一次性刷屏。 */
export function defaultFallbackMaxAgeMs(): number {
	return positiveNumber(process.env.OUT_OF_TURN_FALLBACK_MAX_AGE_HOURS, 720) * 3_600_000
}

/** 每轮落库上限（默认 10 条）⇒ 存量分批消化。 */
export function defaultFallbackBatch(): number {
	return positiveNumber(process.env.OUT_OF_TURN_FALLBACK_BATCH, 10)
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

/** 生成类型 → 文案用词（与 `late-generation-notify.ts` 的 kindLabel 同款口径）。 */
function kindLabel(type: string): string {
	if (type.startsWith('video')) return '视频'
	if (type.startsWith('audio')) return '音频'
	if (type.startsWith('text')) return '文案'
	return '图片'
}

/**
 * 兜底消息文案（事实全部取自 GenerationRecord 事实列，无臆造）。
 *
 * ⚠️ 前缀 `[系统事件·` 是**前端既有判据**（`isSystemEventText`）⇒ 成功/失败分文案
 * 但都命中同一前缀 ⇒ 前端零改动。
 */
export function buildFallbackContent(
	rec: { id: string; type: string; status: string; url: string | null; nodeId: string | null },
	meta: Record<string, unknown>,
): string {
	const kind = kindLabel(rec.type)
	const head = `node=${rec.nodeId ?? 'unknown'} record=${rec.id}`
	if (rec.status === 'completed') {
		const url = rec.url ? ` 产物：${rec.url}` : ''
		return `[系统事件·生成完成] ${kind}已生成完成（${head}）。${url}`.trim()
	}
	const reason = typeof meta.errorCode === 'string' && meta.errorCode ? meta.errorCode : 'unknown'
	const detail = typeof meta.userMessage === 'string' && meta.userMessage ? ` detail=${meta.userMessage}` : ''
	return `[系统事件·生成失败] ${kind}生成失败（${head} reason=${reason}${detail}）。`
}

/** 兜底消息的幂等指纹（写入 metadata，落库前用它查重）。 */
function fallbackFingerprint(recordId: string): string {
	return `"recordId":"${recordId}"`
}

/**
 * 兜底候选判定（**第二道防线**）。
 *
 * ⭐ **可达性说明（勿误读为主路径）**：查询层的预筛（`OR` 三段）已经是本判定的
 * **超集** —— 能进候选集的记录必然满足本判定 ⇒ 主流程里的这道判定在当前预筛下
 * **不可达**（典型的「埋点不可达 ⇒ 假阴性」陷阱，此处显式标注而非假装它是主路径）。
 * 保留它的理由：预筛是 SQL 层的 `contains` **子串**匹配（可能误命中），一旦预筛与
 * 内存判定口径漂移，这道防线就是唯一的兜底 ⇒ 单独导出为纯函数以便**直接单测**
 * （可达），而不是让它躺在不可达分支里蒙混过关。
 *
 * 语义：
 * - marker 必须是 pending（无 marker 或 `undeliverable:*`）⇒ 与 L1 同一口径；
 * - 用户主动取消不是「待告知的终态」⇒ 排除。
 */
export function isFallbackCandidate(meta: Record<string, unknown>): boolean {
	if (!isBriefPendingOutcome(meta.agentTurnNotified)) return false
	if (meta.errorCode === 'cancelled') return false
	return true
}

/** 落 marker：与轨道 A 的 markNotified 同形（读-改-写 metadata）。 */
async function markFallback(
	prisma: OutOfTurnFallbackPrisma,
	recordId: string,
	meta: Record<string, unknown>,
	outcome: string,
): Promise<void> {
	await prisma.generationRecord.update({
		where: { id: recordId },
		data: {
			metadata: JSON.stringify({
				...meta,
				agentTurnNotified: outcome,
				agentTurnNotifiedAt: new Date().toISOString(),
			}),
		},
	})
}

/**
 * 单记录确定性落库出口（P1-b，2026-12-26）。
 *
 * 从轨道 B 主流程抽出，供两处复用：① 轨道 B 自身的超龄兜底；② 轨道 A 的
 * 「限流失败免 LLM」分流（`late-generation-notify.ts` 的 `deliverSystemEvent` 端口）。
 *
 * 语义与轨道 B 逐字节同形：幂等查重 → 清洗 → `runWithMessageSeq` 取号落库 → 落 marker。
 * **零 LLM、零 runtime 依赖**；marker `system-event:<recordId>` 落成后轨道 A / L1 全部短路。
 *
 * 返回值区分四种终态，便于调用方决定是否计数/是否重试：
 * - `delivered:true` ⇒ 消息已落库（`reason:'mark-failed'` 表示消息在、marker 未落，靠幂等查重兜底）；
 * - `delivered:false` + `already-exists` / `empty-content` ⇒ 确定性终态，调用方应落 marker 防重扫；
 * - `delivered:false` + `write-failed` ⇒ **不落 marker**，下一轮重试。
 */
export async function deliverSystemEventForRecord(
	prisma: OutOfTurnFallbackPrisma,
	logger: { warn(msg: string): unknown; log(msg: string): unknown },
	input: {
		rec: { id: string; type: string; status: string; url: string | null; sessionId: string | null; nodeId: string | null }
		meta: Record<string, unknown>
		threadId: string
		now?: number
	},
): Promise<{
	delivered: boolean
	reason?: 'already-exists' | 'empty-content' | 'write-failed' | 'mark-failed'
}> {
	const { rec, meta, threadId } = input
	const now = input.now ?? Date.now()
	// 幂等（C5）：marker 写失败时下一轮会重扫 ⇒ 落库前先查本 record 的既有兜底消息。
	try {
		const existing = await prisma.agentMessage.findFirst({
			where: { threadId, metadata: { contains: fallbackFingerprint(rec.id) } },
			select: { id: true },
		})
		if (existing) {
			try {
				await markFallback(prisma, rec.id, meta, `system-event:${rec.id}`)
			} catch (err) {
				logger.warn(`[out-of-turn-fallback] ${rec.type} ${rec.id} 补 marker 失败: ${errMessage(err)}`)
			}
			return { delivered: false, reason: 'already-exists' }
		}
	} catch (err) {
		logger.warn(`[out-of-turn-fallback] ${rec.type} ${rec.id} 幂等查重失败（下轮重试）: ${errMessage(err)}`)
		return { delivered: false, reason: 'write-failed' }
	}

	const content = sanitizeAgentMessageContent('user', buildFallbackContent(rec, meta))
	if (!content) return { delivered: false, reason: 'empty-content' }

	try {
		await runWithMessageSeq(prisma as unknown as MessageSeqDb, threadId, (seq) =>
			prisma.agentMessage.create({
				data: {
					sessionId: rec.sessionId as string,
					threadId,
					role: 'user',
					content,
					seq,
					// ⚠️ 不设 `metadata.outOfTurn`（那是 agent 回合产出的标记）、
					// 不设 `runId`（无对应 run）⇒ 不冒充 agent 产出（C2）。
					metadata: JSON.stringify({
						outOfTurnFallback: { recordId: rec.id, at: new Date(now).toISOString() },
					}),
				},
			}),
		)
	} catch (err) {
		// 不落 marker ⇒ 下一轮重试（fail-soft，绝不崩主链）。
		logger.warn(`[out-of-turn-fallback] ${rec.type} ${rec.id} 落库失败（下轮重试）: ${errMessage(err)}`)
		return { delivered: false, reason: 'write-failed' }
	}

	try {
		await markFallback(prisma, rec.id, meta, `system-event:${rec.id}`)
	} catch (err) {
		// 消息已落但 marker 未落 ⇒ 下一轮会重扫，靠幂等查重保证不重复落库。
		logger.warn(
			`[out-of-turn-fallback] ${rec.type} ${rec.id} 落 marker 失败（下轮靠幂等查重补写）: ${errMessage(err)}`,
		)
		return { delivered: true, reason: 'mark-failed' }
	}
	logger.log(`[out-of-turn-fallback] ${rec.type} ${rec.id} node=${rec.nodeId} → thread=${threadId} 系统事件已落库`)
	return { delivered: true }
}

/**
 * 回合外终态简报的送达兜底（轨道 B）。
 *
 * 返回本轮统计。**fail-soft**：任何一条记录处理失败只 warn，不抛错 ⇒ 绝不崩 reaper 主链。
 */
export async function deliverOutOfTurnFallback(
	prisma: OutOfTurnFallbackPrisma,
	logger: { warn(msg: string): unknown; log(msg: string): unknown },
	opts?: { minAgeMs?: number; maxAgeMs?: number; batch?: number; now?: number },
): Promise<OutOfTurnFallbackResult> {
	const now = opts?.now ?? Date.now()
	const minAgeMs = opts?.minAgeMs ?? defaultFallbackMinAgeMs()
	const maxAgeMs = opts?.maxAgeMs ?? defaultFallbackMaxAgeMs()
	const batch = opts?.batch ?? defaultFallbackBatch()
	const result: OutOfTurnFallbackResult = { scanned: 0, delivered: 0, skipped: 0, failed: 0 }

	let records: Awaited<ReturnType<OutOfTurnFallbackPrisma['generationRecord']['findMany']>>
	try {
		// ⭐ 选取面（三段 OR，与 L1 的 pending 判定同构）：
		// ① metadata 为 NULL（`NOT CONTAINS` 对 NULL 不命中 ⇒ 必须单列，否则漏捞）；
		// ② 无任何 agentTurnNotified 键（从未被轨道 A 碰过）；
		// ③ marker 是 `undeliverable:*`（轨道 A 已封顶放弃 —— **恰恰是最该兜底的那批**）。
		//
		// ⚠️ 查询层只是**预筛**：`contains` 是子串匹配，可能误命中；真正的判定在内存里
		// 用 `isBriefPendingOutcome`（与 L1 同一函数 ⇒ 口径单一）做。
		records = await prisma.generationRecord.findMany({
			where: {
				status: { in: ['completed', 'failed'] },
				sessionId: { not: null },
				nodeId: { not: null },
				// 时间窗：比轨道 A 的 L1 窗口（24h）更旧 ⇒ 与轨道 A 选取面互斥。
				updatedAt: { gte: new Date(now - maxAgeMs), lt: new Date(now - minAgeMs) },
				OR: [
					{ metadata: null },
					{ metadata: { not: { contains: 'agentTurnNotified' } } },
					{ metadata: { contains: '"agentTurnNotified":"undeliverable:' } },
				],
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
		logger.warn(`[out-of-turn-fallback] 扫描失败（本轮跳过）: ${errMessage(err)}`)
		return result
	}

	result.scanned = records.length
	for (const rec of records) {
		const meta = parseMeta(rec.metadata)
		// 第二道防线（当前不可达，见 isFallbackCandidate 的可达性说明）：
		// marker 非 pending（已被轨道 A 处理过）⇒ 跳过。
		if (!isFallbackCandidate(meta)) {
			result.skipped += 1
			continue
		}
		if (!rec.sessionId || !rec.nodeId) {
			result.skipped += 1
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
			// 查询失败 ≠ 无线程：落 no-thread 会永久跳过重扫 ⇒ 这里不落 marker，下轮重试。
			logger.warn(`[out-of-turn-fallback] ${rec.type} ${rec.id} 查询 agent 线程失败（下轮重试）: ${errMessage(err)}`)
			result.failed += 1
			continue
		}
		if (!thread) {
			// 无线程 = 该画布从未开过对话 ⇒ 永远没人消费（与轨道 A 的 no-thread 同款语义）
			// ⇒ 落 marker 防重扫（否则每轮白占 take 配额）。
			try {
				await markFallback(prisma, rec.id, meta, 'system-event:no-thread')
				result.skipped += 1
			} catch (err) {
				logger.warn(`[out-of-turn-fallback] ${rec.type} ${rec.id} 落 no-thread 标记失败: ${errMessage(err)}`)
				result.failed += 1
			}
			continue
		}

		// 落库 + marker 收敛到单记录出口（P1-b）：轨道 B 与轨道 A 的限流失败分流共用同一实现，
		// 避免两处写方漂移。计数口径与旧实现逐项对齐（见各分支注释）。
		const outcome = await deliverSystemEventForRecord(prisma, logger, { rec, meta, threadId: thread.id, now })
		if (outcome.delivered) {
			// 旧实现：消息已落但 marker 未落 ⇒ 计 failed（下一轮靠幂等查重补写）。
			if (outcome.reason === 'mark-failed') result.failed += 1
			else result.delivered += 1
			continue
		}
		// 幂等命中 / 内容清洗为空 ⇒ 确定性终态（出口已补 marker，记录自然滑出窗口）⇒ skipped。
		if (outcome.reason === 'write-failed') {
			result.failed += 1
			continue
		}
		result.skipped += 1
	}
	return result
}
