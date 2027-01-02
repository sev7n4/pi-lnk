/**
 * 孤儿回合消息对账——service 级判据（spec AC-4/AC-5 + 防重三层）。
 *
 * ⭐ 判据打在真实行为出口：
 *   ① 孤儿候选 ⇒ 走 finalizeTurn 且 runId 透传、metadata.reconciled='ledger'（AC-4）；
 *   ② 已有 AgentMessage 行 ⇒ 候选被过滤，finalizeTurn 零调用（防重之一）；
 *   ③ 活跃 owner thread ⇒ 跳过（AC-5，防抢写前缀顶掉完整文本）；
 *   ④ findTurnByRunId 复查命中 ⇒ no-op（防重之二——扫描期 owner 刚落库的竞态窗口）。
 */
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { AgentService } from './agent.service'

type Db = Record<string, unknown>

function buildPrisma(input: {
	/** phase 1 账本扫描行（AgentEvent.findMany） */
	scanRows?: Array<{ threadId: string; runId: string | null; type: string; ts: Date }>
	/** 已有 assistant 行（AgentMessage.findMany） */
	existingMessages?: Array<{ threadId: string; runId: string | null }>
	/** phase 2 全量账本行（按候选再查） */
	ledgerRows?: Array<{
		runId: string | null
		gSeq: number
		sSeq: number
		type: string
		data: string
		ts: Date
		messageIndex: number
	}>
	/** findFirst（findTurnByRunId 复查） */
	findFirstResult?: unknown
	thread?: { sessionId: string; session: { userId: string } | null } | null
}): Db {
	const rows = input.scanRows ?? []
	return {
		agentEvent: {
			findMany: vi.fn((args: { where?: { threadId?: string } }) =>
				args?.where?.threadId ? (input.ledgerRows ?? []) : rows,
			),
		},
		agentMessage: {
			findMany: vi.fn().mockResolvedValue(input.existingMessages ?? []),
			findFirst: vi.fn().mockResolvedValue(input.findFirstResult ?? null),
		},
		agentThread: {
			findUnique: vi.fn().mockResolvedValue(input.thread ?? null),
		},
	} as never
}

function buildService(prisma: Db): AgentService {
	const service = new AgentService(
		prisma as never,
		{ createFromAgent: vi.fn() } as never,
		{ resolveForGeneration: vi.fn() } as never,
		undefined, undefined, undefined, undefined, undefined, undefined, undefined,
	)
	return service
}

const OLD_TS = new Date(Date.now() - 11 * 60_000) // quiet(10min) 之外

describe('scanOrphanRuns（孤儿回合消息对账）', () => {
	it('AC-4：孤儿候选 ⇒ finalizeTurn 落库，runId 透传 + reconciled 标记 + 正文按账本拼接', async () => {
		const prisma = buildPrisma({
			scanRows: [
				{ threadId: 't1', runId: 'run-1', type: 'text', ts: OLD_TS },
				{ threadId: 't1', runId: 'run-1', type: 'turn_usage', ts: OLD_TS },
			],
			ledgerRows: [
				{ runId: 'run-1', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: '你好，' }), ts: OLD_TS, messageIndex: 0 },
				{ runId: 'run-1', gSeq: 20, sSeq: 2, type: 'text', data: JSON.stringify({ text: '世界' }), ts: OLD_TS, messageIndex: 0 },
				{ runId: 'run-1', gSeq: 30, sSeq: 3, type: 'turn_usage', data: JSON.stringify({}), ts: OLD_TS, messageIndex: 0 },
			],
			thread: { sessionId: 's1', session: { userId: 'u1' } },
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		const r = await service.scanOrphanRuns()
		expect(r.persisted).toBe(1)
		expect(finalize).toHaveBeenCalledTimes(1)
		const call = finalize.mock.calls[0] as unknown[]
		expect(call[0]).toBe('s1') // sessionId
		expect(call[1]).toBe('t1') // threadId
		expect(call[2]).toBe('u1') // userId
		expect(call[3]).toBe('你好，世界') // assistantText = text 段按 gSeq 拼接
		const opts = call[5] as { runId?: string; runStarted?: boolean; sawTerminalEvent?: boolean; metadata?: { reconciled?: string; truncated?: boolean } }
		expect(opts.runId).toBe('run-1')
		expect(opts.runStarted).toBe(true)
		expect(opts.sawTerminalEvent).toBe(true) // turn_usage 收尾 ⇒ 不标 truncated
		expect(opts.metadata?.reconciled).toBe('ledger')
		expect(opts.metadata?.truncated).toBeUndefined() // 键不出现纪律
	})

	it('AC-3b：无终态证据的孤儿 ⇒ metadata.truncated=true（不谎称收束）', async () => {
		const prisma = buildPrisma({
			scanRows: [{ threadId: 't1', runId: 'run-x', type: 'text', ts: OLD_TS }],
			ledgerRows: [
				{ runId: 'run-x', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: '前缀' }), ts: OLD_TS, messageIndex: 0 },
				{ runId: 'run-x', gSeq: 20, sSeq: 2, type: 'tool_call', data: JSON.stringify({ name: 'get_node' }), ts: OLD_TS, messageIndex: 0 },
			],
			thread: { sessionId: 's1', session: { userId: 'u1' } },
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		await service.scanOrphanRuns()
		const opts = (finalize.mock.calls[0] as unknown[])[5] as { metadata?: { truncated?: boolean }; sawTerminalEvent?: boolean }
		expect(opts.sawTerminalEvent).toBe(false)
		expect(opts.metadata?.truncated).toBe(true)
	})

	it('防重之一：已有 AgentMessage 行的 runId 不进候选（finalizeTurn 零调用）', async () => {
		const prisma = buildPrisma({
			scanRows: [{ threadId: 't1', runId: 'run-1', type: 'text', ts: OLD_TS }],
			existingMessages: [{ threadId: 't1', runId: 'run-1' }],
			// ⚠️ 提供全量账本行：若候选过滤被变异删除，本测试必须因 finalizeTurn 被调用而红
			//（否则「空账本重建返回 null」会遮蔽判据——vacuously 通过）。
			ledgerRows: [
				{ runId: 'run-1', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: 'x' }), ts: OLD_TS, messageIndex: 0 },
			],
			thread: { sessionId: 's1', session: { userId: 'u1' } },
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		const r = await service.scanOrphanRuns()
		expect(r.persisted).toBe(0)
		expect(finalize).not.toHaveBeenCalled()
	})

	it('AC-5：活跃 owner thread 的候选被跳过', async () => {
		const prisma = buildPrisma({
			scanRows: [{ threadId: 't1', runId: 'run-1', type: 'text', ts: OLD_TS }],
			ledgerRows: [
				{ runId: 'run-1', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: 'x' }), ts: OLD_TS, messageIndex: 0 },
			],
			thread: { sessionId: 's1', session: { userId: 'u1' } },
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		const active = (service as unknown as { activeOwnerThreads: Set<string> }).activeOwnerThreads
		active.add('t1')
		const r = await service.scanOrphanRuns()
		expect(r.skipped).toBeGreaterThan(0)
		expect(finalize).not.toHaveBeenCalled()
		active.delete('t1')
	})

	it('防重之二：findTurnByRunId 复查命中 ⇒ no-op（扫描期 owner 刚落库的竞态窗口）', async () => {
		const prisma = buildPrisma({
			scanRows: [{ threadId: 't1', runId: 'run-1', type: 'text', ts: OLD_TS }],
			findFirstResult: { id: 'm1' },
			// 同上：不给桩留「空账本重建 null」的遮蔽通道——复查被变异删除时本测试必须红
			ledgerRows: [
				{ runId: 'run-1', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: 'x' }), ts: OLD_TS, messageIndex: 0 },
			],
			thread: { sessionId: 's1', session: { userId: 'u1' } },
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		const r = await service.scanOrphanRuns()
		expect(r.persisted).toBe(0)
		expect(finalize).not.toHaveBeenCalled()
	})

	it('thread 缺失（已被级联删除）⇒ 跳过不落库', async () => {
		const prisma = buildPrisma({
			scanRows: [{ threadId: 't-gone', runId: 'run-1', type: 'text', ts: OLD_TS }],
			ledgerRows: [
				{ runId: 'run-1', gSeq: 10, sSeq: 1, type: 'text', data: JSON.stringify({ text: 'x' }), ts: OLD_TS, messageIndex: 0 },
			],
			thread: null,
		})
		const service = buildService(prisma)
		const finalize = vi
			.spyOn(service as unknown as { finalizeTurn: (...a: unknown[]) => Promise<unknown> }, 'finalizeTurn')
			.mockResolvedValue([])
		const r = await service.scanOrphanRuns()
		expect(r.persisted).toBe(0)
		expect(finalize).not.toHaveBeenCalled()
	})
})
