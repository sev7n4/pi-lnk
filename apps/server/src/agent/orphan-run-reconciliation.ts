/**
 * 孤儿回合消息对账（2027-01-02，spec
 * `docs/superpowers/specs/2027-01-02-orphan-turn-message-reconciliation-design.md`）——纯函数。
 *
 * ## 要解决什么
 *
 * assistant 消息唯一写者是 owner 流（`finalizeTurn` + D2 finally 前缀兜底），而
 * finally 只在**进程存活**时可达。api 容器被重建（deploy `compose up`）时在跑回合的
 * owner 随进程死亡 ⇒ 该回合在 pi-runtime 上继续跑完，但 Nest 侧 assistant 消息
 * **零落库** ⇒ 刷新后历史里两条 user 消息直接相连（2027-01-02 E2E R2 实证）。
 *
 * 既有等价物 `projectOutOfTurnRuns` 救不了这个形态（spec §2.2）：
 * - 触发面窄：只挂 reaper / late-notify 钩子，chat run 不产生 generation 终态；
 * - 因果断据不可满足：acceptor 只记账自己见到 `agent_start` 的 run，而其订阅
 *   `live:true` 不重放 ⇒ 订阅前已开始的 run 永远无起点。
 *
 * ## 本模块做什么（v1 = 账本重建）
 *
 * 从 `AgentEvent` 账本（DB，append-only，带 `runId` 列 + `@@index([threadId, runId])`）
 * 重建孤儿 run 的助手消息快照：
 * - 正文：`text` 事件经 `textPersister` 段折叠后以**完整段**进账本（带 gSeq）⇒
 *   按 gSeq 拼接即 assistantText；
 * - 执行事件：`tool_call`/`tool_result`/`turn_usage`/`error` 等行还原为
 *   `PersistedExecutionEvent`（与读时 enrichment `ledgerRowToPersistedEvent` 同源形状）；
 * - 终态：`error` 命中 ⇒ failed；无正向终态证据 ⇒ `truncated`（不谎称收束）。
 *
 * 落库复用 `finalizeTurn` 唯一收束点（runId 透传），`(threadId, runId)` 唯一索引
 * 是防重的**数据库不变式**（owner 竞态窗口下双写者只活一个）。
 *
 * ## 刻意不做（v1 边界，spec §4.2）
 *
 * - 不重建 toolCalls / linkedOutputs / 画布实体：账本事件是 UI 投影，
 *   `extractCanvasActions` 需要裸 `PiRuntimeEvent`，重建会冒充全量（N4）；
 * - 不做 lane 重放/live 再挂：runtime buffer `BUFFER_LIMIT=500` 溢出丢最旧 ⇒
 *   长回合 `agent_start` 大概率已丢，因果围栏必然丢弃（不可靠路径不进 v1）；
 * - 不处理 api 与 runtime 同时死亡（run 本就死了，非本缺陷范畴）。
 *
 * ## 纯函数边界
 *
 * 本文件只放纯函数（无 IO、无 Nest 依赖）；IO 编排（扫描 / 落库）在
 * `agent.service.ts` 的 `scanOrphanRuns`。输入形状取 `PersistedExecutionEvent`
 * （`@lnkpi/shared`）与本文件的 `OrphanScanRow`，**不 import agent.service**
 * （那里会 import 本文件 ⇒ 环）。
 */
import type { PersistedExecutionEvent } from '@lnkpi/shared'

/** 扫描阶段的最小账本行投影（phase 1 只取分组/过滤所需字段，不取 data 大字段）。 */
export interface OrphanScanRow {
	threadId: string
	runId: string
	type: string
	ts: number
}

/** 一个孤儿 run 候选（扫描输出；落库前还要过 findTurnByRunId 复查）。 */
export interface OrphanRunCandidate {
	threadId: string
	runId: string
	/** 该 run 最后一条账本事件的 epoch ms（quiet 判据与日志用）。 */
	lastEventAt: number
	/** 账本事件数（诊断用；0 不可能——分组只从行来）。 */
	eventCount: number
}

/** 扫描参数（默认值见 `ORPHAN_SCAN_DEFAULTS`）。 */
export interface SelectOrphanRunsOptions {
	/** quiet 窗口：最后事件距 now 超过它才视为「已静默可重建」。 */
	quietMs: number
}

export const ORPHAN_SCAN_DEFAULTS = {
	/** 10min：owner 存活的 run 极少静默这么久（观测最长空窗 165s）；保守防抢写。 */
	quietMs: 10 * 60_000,
	/** 扫描窗：只看最近 24h 的账本行（更老的孤儿由历史部署遗留，价值低且全表扫描贵）。 */
	windowMs: 24 * 60 * 60_000,
	/** boot 后首扫延迟（等 DB/prisma 与 runtime 侧稳定）。 */
	firstScanDelayMs: 45_000,
	/** 周期扫描间隔。 */
	scanIntervalMs: 10 * 60_000,
} as const

/**
 * 从扫描行中选出孤儿 run 候选。
 *
 * 判据（三条缺一不可）：
 * 1. `runId` 非空（分组合法性）；
 * 2. `(threadId, runId)` **不在** `existingKeys` —— 已有 AgentMessage 行的 run
 *    已被 owner 记账，绝不能重建（AC-2）；
 * 3. quiet：该 run 最后一条事件距 `now` ≥ `quietMs` —— 在跑的 run 等它静默后再
 *    处理（下一轮扫描自然捞回）；同时这是防「抢写还在跑的 run 前缀」的主闸。
 */
export function selectOrphanRuns(
	rows: readonly OrphanScanRow[],
	existingKeys: ReadonlySet<string>,
	now: number,
	opts: SelectOrphanRunsOptions = ORPHAN_SCAN_DEFAULTS,
): OrphanRunCandidate[] {
	const last = new Map<string, { threadId: string; runId: string; lastEventAt: number; eventCount: number }>()
	for (const row of rows) {
		if (!row.runId) continue
		const key = `${row.threadId}|${row.runId}`
		if (existingKeys.has(key)) continue
		const cur = last.get(key)
		if (!cur) {
			last.set(key, { threadId: row.threadId, runId: row.runId, lastEventAt: row.ts, eventCount: 1 })
		} else {
			cur.eventCount += 1
			if (row.ts > cur.lastEventAt) cur.lastEventAt = row.ts
		}
	}
	const out: OrphanRunCandidate[] = []
	for (const cur of last.values()) {
		if (now - cur.lastEventAt < opts.quietMs) continue
		out.push(cur)
	}
	return out
}

/** 重建输出的快照（`finalizeTurn` 的直接输入形态）。 */
export interface ReconstructedSnapshot {
	assistantText: string
	/** metadata.executionEvents 兼容集（工具行 / error / usage；text 行不入——正文已拼接）。 */
	executionEvents: PersistedExecutionEvent[]
	/** 账本含 error 行 ⇒ true（日志/指标用；不伪造 turn_settled 失败卡）。 */
	failed: boolean
	/** 有正向终态证据（error 或 turn_usage 收尾）⇒ true；否则落库须标 truncated。 */
	sawTerminalEvent: boolean
}

/**
 * 从账本事件重建孤儿 run 快照。
 *
 * 判据（spec §4.2 表）：
 * - assistantText = `type==='text'` 事件按 gSeq 序拼 `data.text`（段折叠保证非 delta）。
 *   排序键是 **gSeq**（会话级权威序号）而非数组到达序——AC-1 变异点（打乱 gSeq 必须改变输出）。
 * - executionEvents 只保留兼容集类型（tool_call/tool_result/turn_usage/error），原样透传。
 * - 终态：`error` 命中 ⇒ failed=true、sawTerminalEvent=true；否则末位是 `turn_usage`
 *   （回合末位事件）⇒ sawTerminalEvent=true；两者皆无 ⇒ sawTerminalEvent=false
 *   （落库侧标 truncated——不谎称收束）。
 * - 空账本/无任何行 ⇒ 返回 null（不造假记录，对齐 D2 第 3 条「既没内容又没跑起来不落库」）。
 */
export function reconstructSnapshotFromLedger(
	events: readonly PersistedExecutionEvent[],
): ReconstructedSnapshot | null {
	if (!events.length) return null
	const sorted = [...events]
		.filter((ev) => typeof ev.gSeq === 'number')
		.sort((a, b) => (a.gSeq as number) - (b.gSeq as number))
	if (!sorted.length) return null

	const KEEP_TYPES = new Set(['tool_call', 'tool_result', 'turn_usage', 'error'])
	const executionEvents: PersistedExecutionEvent[] = []
	let text = ''
	let failed = false
	for (const ev of sorted) {
		if (ev.type === 'text') {
			const t = typeof ev.data === 'object' && ev.data !== null && 'text' in (ev.data as Record<string, unknown>)
				? String((ev.data as { text?: unknown }).text ?? '')
				: ''
			text += t
			continue
		}
		if (ev.type === 'error') failed = true
		if (KEEP_TYPES.has(ev.type)) executionEvents.push(ev)
	}
	const sawTerminalEvent = failed || sorted[sorted.length - 1]?.type === 'turn_usage'
	return { assistantText: text, executionEvents, failed, sawTerminalEvent }
}
