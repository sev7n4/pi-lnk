/**
 * 缺口 C 轨道 B（回合外终态简报送达兜底）判据测试。
 *
 * ⚠️ **mock 纪律**（`late-generation-notify.ts` 文件头「运行层失守」注记的同族坑）：
 * mock prisma 若把 `where` 整个绕开（`findMany: async () => records`），则
 * 「查询层写错」永远测不出来。本文件的 mock **真实模拟 Prisma 的 where 语义**，
 * 特别是 SQLite/Prisma 的三值逻辑：**`NOT CONTAINS` 对 NULL 不命中**
 * （`NULL LIKE '%x%'` = NULL ⇒ `NOT NULL` = NULL ⇒ 行被排除）⇒
 * 「metadata 为 NULL 的记录」必须靠 `OR: [{ metadata: null }]` 单列才能捞到。
 */
import { describe, expect, it } from 'vitest'
import {
	deliverOutOfTurnFallback,
	buildFallbackContent,
	isFallbackCandidate,
	defaultFallbackBatch,
	defaultFallbackMaxAgeMs,
	defaultFallbackMinAgeMs,
	outOfTurnFallbackEnabled,
	type OutOfTurnFallbackPrisma,
} from './out-of-turn-fallback'
import { isBriefPendingOutcome } from './pi-runtime/late-generation-notify'

const NOW = Date.parse('2026-12-09T12:00:00.000Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

type Rec = {
	id: string
	type: string
	status: string
	url: string | null
	sessionId: string | null
	nodeId: string | null
	metadata: string | null
	updatedAt: number
}

/** 模拟 Prisma 的 `contains` / `not contains`（含 NULL 的三值逻辑）。 */
function containsMatch(value: string | null, needle: string): boolean | null {
	if (value === null) return null // SQL: NULL LIKE ... = NULL
	return value.includes(needle)
}

function matchesWhere(rec: Rec, where: Record<string, any>): boolean {
	for (const [key, cond] of Object.entries(where)) {
		if (key === 'OR') {
			const branches = cond as Record<string, any>[]
			if (!branches.some((b) => matchesWhere(rec, b))) return false
			continue
		}
		if (key === 'status' && cond && typeof cond === 'object' && 'in' in cond) {
			if (!(cond as { in: string[] }).in.includes(rec.status)) return false
			continue
		}
		if ((key === 'sessionId' || key === 'nodeId') && cond && typeof cond === 'object' && 'not' in cond) {
			// `{ not: null }` = IS NOT NULL ⇒ 保留非空值。
			if ((cond as { not: unknown }).not === null && rec[key] === null) return false
			continue
		}
		if (key === 'updatedAt') {
			const c = cond as { gte?: number; lt?: number }
			if (c.gte !== undefined && rec.updatedAt < c.gte) return false
			if (c.lt !== undefined && rec.updatedAt >= c.lt) return false
			continue
		}
		if (key === 'metadata') {
			if (cond === null) {
				if (rec.metadata !== null) return false
				continue
			}
			const c = cond as { contains?: string; not?: { contains: string } }
			if (c.contains !== undefined) {
				if (containsMatch(rec.metadata, c.contains) !== true) return false
				continue
			}
			if (c.not?.contains !== undefined) {
				// ⭐ 三值逻辑：NULL ⇒ NOT(NULL) = NULL ⇒ 行不命中（SQL 语义）。
				if (containsMatch(rec.metadata, c.not.contains) !== false) return false
				continue
			}
		}
	}
	return true
}

function makePrisma(
	records: Rec[],
	opts?: { threads?: Record<string, string>; existingFingerprints?: string[] },
) {
	const updated: Array<{ id: string; metadata: string }> = []
	const created: Array<Record<string, any>> = []
	const threads = opts?.threads ?? {}
	const existing = opts?.existingFingerprints ?? []
	const prisma = {
		generationRecord: {
			findMany: async ({ where, take }: { where: Record<string, any>; take?: number }) => {
				const sorted = [...records].sort((a, b) => a.updatedAt - b.updatedAt)
				const hit = sorted.filter((r) => matchesWhere(r, where))
				return hit.slice(0, take ?? hit.length).map((r) => ({
					id: r.id,
					type: r.type,
					status: r.status,
					url: r.url,
					sessionId: r.sessionId,
					nodeId: r.nodeId,
					metadata: r.metadata,
				}))
			},
			update: async ({ where, data }: { where: { id: string }; data: { metadata: string } }) => {
				updated.push({ id: where.id, metadata: data.metadata })
				return {}
			},
		},
		agentThread: {
			findFirst: async ({ where }: { where: { sessionId: string } }) =>
				threads[where.sessionId] ? { id: threads[where.sessionId] } : null,
		},
		agentMessage: {
			aggregate: async () => ({ _max: { seq: 0 } }),
			findFirst: async ({ where }: { where: { threadId: string; metadata: { contains: string } } }) => {
				const needle = where.metadata.contains
				const found = existing.find((f) => f.includes(needle.replace(/"/g, '')))
				return found ? { id: 'existing-msg' } : null
			},
			create: async ({ data }: { data: Record<string, any> }) => {
				created.push(data)
				return { id: `msg-${created.length}` }
			},
		},
	} as unknown as OutOfTurnFallbackPrisma
	return { prisma, updated, created }
}

const silentLogger = { warn: () => undefined, log: () => undefined }

function rec(overrides: Partial<Rec> = {}): Rec {
	return {
		id: 'rec-1',
		type: 'video',
		status: 'completed',
		url: 'https://x/v.mp4',
		sessionId: 'canvas-1',
		nodeId: 'node-1',
		metadata: JSON.stringify({ providerSource: 'user' }),
		updatedAt: NOW - 2 * DAY,
		...overrides,
	}
}

describe('deliverOutOfTurnFallback · C1 落库', () => {
	it('超 24h 未送达的终态记录 ⇒ 落库一条 role=user + [系统事件·] 前缀的 AgentMessage', async () => {
		const { prisma, created } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.scanned).toBe(1)
		expect(r.delivered).toBe(1)
		expect(created).toHaveLength(1)
		expect(created[0].role).toBe('user')
		expect(created[0].content.startsWith('[系统事件·生成完成]')).toBe(true)
		expect(created[0].threadId).toBe('canvas-1:main')
		expect(created[0].sessionId).toBe('canvas-1')
	})

	it('C2：metadata 不设 outOfTurn、runId 不设（不冒充 agent 回合）', async () => {
		const { prisma, created } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		const meta = JSON.parse(created[0].metadata)
		expect(meta.outOfTurn).toBeUndefined()
		expect(meta.outOfTurnFallback.recordId).toBe('rec-1')
		expect(created[0].runId).toBeUndefined()
	})

	it('C7：文案以 [系统事件· 开头 ⇒ 命中前端既有系统事件判据（前端零改动）', async () => {
		const { prisma, created } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(created[0].content.startsWith('[系统事件·')).toBe(true)
	})

	it('失败终态 ⇒ 文案用 [系统事件·生成失败]（不是"生成完成"）', async () => {
		const { prisma, created } = makePrisma(
			[rec({ status: 'failed', metadata: JSON.stringify({ errorCode: 'provider_500', userMessage: '上游超时' }) })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(created[0].content.startsWith('[系统事件·生成失败]')).toBe(true)
		expect(created[0].content).toContain('provider_500')
	})
})

describe('deliverOutOfTurnFallback · C3/C4 marker 互斥', () => {
	it('C3：落库后 marker = system-event:<recordId> ⇒ 轨道 A 的 truthy 判据会跳过', async () => {
		const { prisma, updated } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(updated).toHaveLength(1)
		const meta = JSON.parse(updated[0].metadata)
		expect(meta.agentTurnNotified).toBe('system-event:rec-1')
		expect(Boolean(meta.agentTurnNotified)).toBe(true)
	})

	it('C4：marker 对 L1 不再是 pending（isBriefPendingOutcome === false）', async () => {
		const { prisma, updated } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		const meta = JSON.parse(updated[0].metadata)
		expect(isBriefPendingOutcome(meta.agentTurnNotified)).toBe(false)
	})

	it('marker 非 pending（delivered）⇒ 预筛直接排除（不进候选集，不重复捞）', async () => {
		const { prisma, created, updated } = makePrisma(
			[rec({ metadata: JSON.stringify({ agentTurnNotified: 'delivered' }) })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.scanned).toBe(0)
		expect(r.delivered).toBe(0)
		expect(r.skipped).toBe(0)
		expect(created).toHaveLength(0)
		expect(updated).toHaveLength(0)
	})

	it('undeliverable:* 的记录（轨道 A 已封顶放弃）⇒ 恰恰最该兜底 ⇒ 落库并改写 marker', async () => {
		const { prisma, created, updated } = makePrisma(
			[rec({ metadata: JSON.stringify({ agentTurnNotified: 'undeliverable:session-gone' }) })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.delivered).toBe(1)
		expect(created).toHaveLength(1)
		expect(JSON.parse(updated[0].metadata).agentTurnNotified).toBe('system-event:rec-1')
	})
})

describe('deliverOutOfTurnFallback · C5 幂等', () => {
	it('同一 record 重复扫描 ⇒ 不重复落库（幂等查重命中 ⇒ 只补 marker）', async () => {
		const { prisma, created, updated } = makePrisma([rec()], { threads: { 'canvas-1': 'canvas-1:main' } })
		await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(created).toHaveLength(1)
		expect(updated).toHaveLength(1)

		// 第二轮：marker 写失败 ⇒ 记录仍无 marker ⇒ 会被重捞；靠幂等查重保证不重复落库。
		const second = makePrisma([rec()], {
			threads: { 'canvas-1': 'canvas-1:main' },
			existingFingerprints: ['recordId:rec-1'],
		})
		const r = await deliverOutOfTurnFallback(second.prisma, silentLogger, { now: NOW })
		expect(r.delivered).toBe(0)
		expect(r.skipped).toBe(1)
		expect(second.created).toHaveLength(0)
		expect(second.updated).toHaveLength(1)
	})
})

describe('deliverOutOfTurnFallback · C6 fail-soft', () => {
	it('落库失败 ⇒ warn 且不崩（failed=1，其余记录继续处理）', async () => {
		const { prisma } = makePrisma(
			[rec({ id: 'rec-bad' }), rec({ id: 'rec-ok' })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const warns: string[] = []
		const failing: OutOfTurnFallbackPrisma = {
			...prisma,
			agentMessage: {
				...prisma.agentMessage,
				create: async ({ data }: { data: Record<string, any> }) => {
					if (data.metadata.includes('rec-bad')) throw new Error('db down')
					return { id: 'msg-x' }
				},
			},
		} as unknown as OutOfTurnFallbackPrisma
		const r = await deliverOutOfTurnFallback(failing, { warn: (m: string) => warns.push(m), log: () => undefined }, {
			now: NOW,
		})
		expect(r.failed).toBe(1)
		expect(warns.length).toBeGreaterThan(0)
		expect(r.delivered).toBe(1)
	})

	it('扫描抛错 ⇒ 降级返回 0 条，不抛错', async () => {
		const prisma = {
			generationRecord: {
				findMany: async () => {
					throw new Error('query failed')
				},
				update: async () => ({}),
			},
		} as unknown as OutOfTurnFallbackPrisma
		const warns: string[] = []
		const r = await deliverOutOfTurnFallback(prisma, { warn: (m: string) => warns.push(m), log: () => undefined }, {
			now: NOW,
		})
		expect(r.scanned).toBe(0)
		expect(r.delivered).toBe(0)
		expect(warns.length).toBe(1)
	})
})

describe('deliverOutOfTurnFallback · 选取面边界', () => {
	it('metadata 为 NULL 的记录也能被捞到（NOT CONTAINS 对 NULL 不命中 ⇒ 必须单列 OR 段）', async () => {
		const { prisma, created } = makePrisma([rec({ metadata: null })], { threads: { 'canvas-1': 'canvas-1:main' } })
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.scanned).toBe(1)
		expect(r.delivered).toBe(1)
		expect(created).toHaveLength(1)
	})

	it('未超 24h 的记录不被捞（与轨道 A 的 L1 窗口互斥）', async () => {
		const { prisma, created } = makePrisma(
			[rec({ updatedAt: NOW - 2 * HOUR })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.scanned).toBe(0)
		expect(created).toHaveLength(0)
	})

	it('超过 30 天的记录不被捞（防历史大回填）', async () => {
		const { prisma, created } = makePrisma(
			[rec({ updatedAt: NOW - 40 * DAY })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.scanned).toBe(0)
		expect(created).toHaveLength(0)
	})

	it('用户主动取消（errorCode=cancelled）⇒ 跳过且不落 marker（不污染补投语义）', async () => {
		const { prisma, created, updated } = makePrisma(
			[rec({ status: 'failed', metadata: JSON.stringify({ errorCode: 'cancelled' }) })],
			{ threads: { 'canvas-1': 'canvas-1:main' } },
		)
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.delivered).toBe(0)
		expect(r.skipped).toBe(1)
		expect(created).toHaveLength(0)
		expect(updated).toHaveLength(0)
	})

	it('无 agent 线程 ⇒ 落 no-thread marker（无人消费，防每轮白占配额）', async () => {
		const { prisma, created, updated } = makePrisma([rec()], { threads: {} })
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW })
		expect(r.delivered).toBe(0)
		expect(r.skipped).toBe(1)
		expect(created).toHaveLength(0)
		expect(JSON.parse(updated[0].metadata).agentTurnNotified).toBe('system-event:no-thread')
	})

	it('每轮上限生效（batch 限制 ⇒ 存量分批消化）', async () => {
		const many = Array.from({ length: 25 }, (_, i) => rec({ id: `rec-${i}`, updatedAt: NOW - 2 * DAY - i * 1000 }))
		const { prisma, created } = makePrisma(many, { threads: { 'canvas-1': 'canvas-1:main' } })
		const r = await deliverOutOfTurnFallback(prisma, silentLogger, { now: NOW, batch: 10 })
		expect(r.scanned).toBe(10)
		expect(created).toHaveLength(10)
	})
})

describe('兜底模块 · 配置与文案', () => {
	it('isFallbackCandidate：无 marker ⇒ 候选（第二道防线的可达单测）', () => {
		expect(isFallbackCandidate({})).toBe(true)
		expect(isFallbackCandidate({ providerSource: 'user' })).toBe(true)
	})

	it('isFallbackCandidate：undeliverable:* ⇒ 候选（轨道 A 已封顶，最该兜底）', () => {
		expect(isFallbackCandidate({ agentTurnNotified: 'undeliverable:session-gone' })).toBe(true)
	})

	it('isFallbackCandidate：终态 marker（delivered/suppressed/no-thread/system-event:*）⇒ 非候选', () => {
		expect(isFallbackCandidate({ agentTurnNotified: 'delivered' })).toBe(false)
		expect(isFallbackCandidate({ agentTurnNotified: 'suppressed:tool-wait-active' })).toBe(false)
		expect(isFallbackCandidate({ agentTurnNotified: 'no-thread' })).toBe(false)
		expect(isFallbackCandidate({ agentTurnNotified: 'system-event:rec-1' })).toBe(false)
	})

	it('isFallbackCandidate：用户主动取消 ⇒ 非候选', () => {
		expect(isFallbackCandidate({ errorCode: 'cancelled' })).toBe(false)
		expect(isFallbackCandidate({ agentTurnNotified: 'undeliverable:session-gone', errorCode: 'cancelled' })).toBe(false)
	})

	it('默认配置：min=24h / max=30d / batch=10', () => {
		expect(defaultFallbackMinAgeMs()).toBe(24 * HOUR)
		expect(defaultFallbackMaxAgeMs()).toBe(30 * DAY)
		expect(defaultFallbackBatch()).toBe(10)
	})

	it('flag 默认开，显式 false 才关', () => {
		const prev = process.env.OUT_OF_TURN_FALLBACK_ENABLED
		delete process.env.OUT_OF_TURN_FALLBACK_ENABLED
		expect(outOfTurnFallbackEnabled()).toBe(true)
		process.env.OUT_OF_TURN_FALLBACK_ENABLED = 'false'
		expect(outOfTurnFallbackEnabled()).toBe(false)
		if (prev === undefined) delete process.env.OUT_OF_TURN_FALLBACK_ENABLED
		else process.env.OUT_OF_TURN_FALLBACK_ENABLED = prev
	})

	it('文案只含事实字段（不臆造）', () => {
		const c = buildFallbackContent(
			{ id: 'r1', type: 'video', status: 'completed', url: 'https://x/v.mp4', nodeId: 'n1' },
			{},
		)
		expect(c).toContain('video'.length > 0 ? '视频' : '')
		expect(c).toContain('node=n1')
		expect(c).toContain('record=r1')
		expect(c).toContain('https://x/v.mp4')
	})
})
