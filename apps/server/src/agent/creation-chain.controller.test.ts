import { describe, expect, it, vi } from 'vitest'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { CreationChainController } from './creation-chain.controller'
import { CreationChainService } from './creation-chain.service'

const owner = { user: { sub: 'owner-1' } }
const intruder = { user: { sub: 'intruder-2' } }

interface FakeChainRow {
	id: string
	sessionId: string
	storyId: string | null
	format: string
	planJson: string
	planDigest: string
	state: string
	currentStage: string
}

interface Harness {
	prisma: Record<string, unknown>
	ctrl: CreationChainController
	createChain: ReturnType<typeof vi.fn>
	createStages: ReturnType<typeof vi.fn>
	sessionLookup: ReturnType<typeof vi.fn>
}

/**
 * 单链内存假 Prisma：写操作仅由 spy 记账，绝不静默落库；
 * 用于证明 `?create=false` 对「无链」与「N 个故事」都是零 creationChain / creationChainStage 写。
 */
function makeHarness(sessions: Array<{ id: string; userId: string }>, chains: FakeChainRow[] = []): Harness {
	const createChain = vi.fn(async ({ data }: { data: Partial<FakeChainRow> }) => {
		const row = {
			id: `chain-${data.sessionId}`,
			sessionId: '',
			storyId: null,
			format: 'drama_short',
			planJson: '',
			planDigest: '',
			state: 'running',
			currentStage: 'S1',
			...data,
		} as FakeChainRow
		chains.push(row)
		return { ...row }
	})
	const createStages = vi.fn(async ({ data }: { data: Array<{ chainId: string; stageId: string; status: string }> }) => ({
		count: data.length,
	}))
	const sessionLookup = vi.fn(async ({ where }: { where: { id: string } }) => {
		const found = sessions.find((s) => s.id === where.id)
		return found ? { id: found.id, userId: found.userId } : null
	})
	const prisma = {
		session: { findUnique: sessionLookup },
		creationChain: {
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) =>
				chains.find((c) => c.sessionId === where.sessionId) ?? null),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				chains.find((c) => c.id === where.id) ?? null),
			create: createChain,
		},
		creationChainStage: {
			findMany: vi.fn(async () => []),
			createMany: createStages,
		},
		pendingInterruption: { findFirst: vi.fn(async () => null) },
		story: {
			findUnique: vi.fn(async () => null),
			findFirst: vi.fn(async () => null),
		},
	}
	const svc = new CreationChainService(prisma as never)
	return { prisma, ctrl: new CreationChainController(prisma as never, svc), createChain, createStages, sessionLookup }
}

describe('CreationChainController · ?create=false 只读模式（Fix round 1）', () => {
	it('无链时 ?create=false 返回 null（HTTP 200）且零 creationChain / stage 写，仍执行属主校验', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		const view = await h.ctrl.getBySession('session-1', owner, 'false')
		expect(view).toBeNull()
		expect(h.sessionLookup).toHaveBeenCalledWith({ where: { id: 'session-1' }, select: { userId: true } })
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
	})

	it('N 个故事批量只读查询（均无链）：全部返回 null，零写库', async () => {
		const n = 8
		const sessions = Array.from({ length: n }, (_, i) => ({ id: `session-${i}`, userId: 'owner-1' }))
		const h = makeHarness(sessions)
		const views = await Promise.all(
			sessions.map((s) => h.ctrl.getBySession(s.id, owner, 'false')),
		)
		expect(views).toEqual(Array(n).fill(null))
		expect(h.sessionLookup).toHaveBeenCalledTimes(n)
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
	})

	it('已有链时 ?create=false 正常返回链视图与 7 阶段事实，且零写库', async () => {
		const existing: FakeChainRow = {
			id: 'chain-existing',
			sessionId: 'session-1',
			storyId: null,
			format: 'drama_short',
			planJson: '{}',
			planDigest: 'digest-1',
			state: 'awaiting_user',
			currentStage: 'S4',
		}
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }], [existing])
		const view = await h.ctrl.getBySession('session-1', owner, 'false')
		expect(view).not.toBeNull()
		expect(view?.id).toBe('chain-existing')
		expect(view?.stages.map((s) => s.stageId)).toEqual([...CHAIN_STAGE_IDS])
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
	})

	it('只读模式保留越权/不存在校验（非 owner 403、会话不存在 404）且零写库', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		await expect(h.ctrl.getBySession('session-1', intruder, 'false')).rejects.toThrow('此画布不属于当前账号')
		await expect(h.ctrl.getBySession('session-missing', owner, 'false')).rejects.toThrow('会话不存在')
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
	})

	it('默认模式（无 create 参数）仍为画布按需建链，不受只读参数影响', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		const view = await h.ctrl.getBySession('session-1', owner)
		expect(view?.id).toBe('chain-session-1')
		expect(h.createChain).toHaveBeenCalledTimes(1)
		expect(h.createStages).toHaveBeenCalledTimes(1)
	})
})
