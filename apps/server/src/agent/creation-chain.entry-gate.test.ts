import { describe, expect, it, vi } from 'vitest'
import { BadRequestException } from '@nestjs/common'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { CreationChainController } from './creation-chain.controller'
import { CreationChainService } from './creation-chain.service'

/**
 * P3-M1「入口硬分流」判据测试（spec 2026-12-28 P3 D3/D4/D8、AC-4/5/6/8）。
 *
 * 机器判据 = **该 session 归属某个 Story 项目**（结构性归属，不是关键词猜测）。
 * 本文件锁三件事：
 *  1. 无 Story 的 session 建链 ⇒ HTTP 400 **且 `creationChain.create` 零调用**（不是只看状态码）；
 *  2. 只读模式（`?create` 缺省）零回归：无链返回 null（200）且零写库；
 *  3. `format` 是闭集参数：非法 ⇒ 400 且零建链；合法 ⇒ 计划按该 format 编译；
 *     **已存在的链取库里的 format**（链内不可切换）。
 */

const owner = { user: { sub: 'owner-1' } }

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

interface FakeStoryRow {
	id: string
	sessionId: string | null
	title: string
	episodeCount: number
}

interface Harness {
	ctrl: CreationChainController
	chains: FakeChainRow[]
	stories: FakeStoryRow[]
	createChain: ReturnType<typeof vi.fn>
	createStages: ReturnType<typeof vi.fn>
	storyLookup: ReturnType<typeof vi.fn>
	runner: { register: ReturnType<typeof vi.fn> }
	transaction: ReturnType<typeof vi.fn>
}

/** 内存假 Prisma：写操作只由 spy 记账（不静默落库），`$transaction` 直通同一 client。 */
function makeHarness(opts: {
	sessions: Array<{ id: string; userId: string }>
	stories?: FakeStoryRow[]
	chains?: FakeChainRow[]
}): Harness {
	const chains = opts.chains ?? []
	const stories = opts.stories ?? []
	const runner = { register: vi.fn() }
	const tx = {
		creationChain: {
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) =>
				chains.find((c) => c.sessionId === where.sessionId) ?? null),
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				chains.find((c) => c.id === where.id) ?? null),
			create: vi.fn(async ({ data }: { data: Partial<FakeChainRow> }) => {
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
			}),
		},
		creationChainStage: {
			findMany: vi.fn(async () => []),
			createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
		},
		pendingInterruption: { findFirst: vi.fn(async () => null) },
		story: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				stories.find((s) => s.id === where.id) ?? null),
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) =>
				stories.find((s) => s.sessionId === where.sessionId) ?? null),
		},
		session: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
				const found = opts.sessions.find((s) => s.id === where.id)
				return found ? { id: found.id, userId: found.userId } : null
			}),
		},
	}
	const transaction = vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx))
	const prisma = { ...tx, $transaction: transaction }
	const svc = new CreationChainService(prisma as never)
	return {
		ctrl: new CreationChainController(prisma as never, svc, runner as never),
		chains,
		stories,
		createChain: tx.creationChain.create,
		createStages: tx.creationChainStage.createMany,
		storyLookup: tx.story.findFirst,
		runner,
		transaction,
	}
}

function seedChain(h: Harness, over: Partial<FakeChainRow> = {}): FakeChainRow {
	const row: FakeChainRow = {
		id: 'chain-1',
		sessionId: 'session-1',
		storyId: null,
		format: 'drama_short',
		planJson: '{}',
		planDigest: 'digest-1',
		state: 'running',
		currentStage: 'S1',
		...over,
	}
	h.chains.push(row)
	return row
}

async function expectBadRequest(promise: Promise<unknown>, reason: string): Promise<BadRequestException> {
	const err = await promise.then(
		() => null,
		(e: unknown) => e,
	)
	expect(err, '必须抛错（不得静默成功）').toBeInstanceOf(BadRequestException)
	const ex = err as BadRequestException
	expect(ex.getStatus(), '必须是 HTTP 400').toBe(400)
	expect(ex.message, '异常 message 必须含 reason token').toContain(reason)
	const body = ex.getResponse() as { reason?: string }
	expect(body.reason, '响应体必须带 reason 字段').toBe(reason)
	return ex
}

describe('P3-M1 C1 · 入口硬分流：无 Story 项目的 session 建链被拒且零 CreationChain 行', () => {
	it('无 Story 的 session + ?create=true ⇒ HTTP 400 且 creationChain.create 零调用', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-commercial', userId: 'owner-1' }] })
		await expectBadRequest(h.ctrl.getBySession('session-commercial', owner, 'true'), 'session_not_story_project')
		expect(h.createChain, '拒绝路径必须零 creationChain.create 调用').not.toHaveBeenCalled()
		expect(h.createStages, '拒绝路径必须零阶段行写入').not.toHaveBeenCalled()
		expect(h.chains, '拒绝路径必须零 CreationChain 行').toHaveLength(0)
		expect(h.transaction, '拒绝必须发生在事务内（并发建链也不漏行）').toHaveBeenCalledTimes(1)
		// 判据落在「事务内 + create 之前」：Story 查询与建链同属一个事务 client。
		expect(h.storyLookup).toHaveBeenCalledWith({ where: { sessionId: 'session-commercial' } })
	})

	it('无 Story + 无 ?create ⇒ HTTP 200 + 返回 null + 零写库（只读路径零回归）', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-commercial', userId: 'owner-1' }] })
		const view = await h.ctrl.getBySession('session-commercial', owner)
		expect(view).toBeNull()
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
		expect(h.chains).toHaveLength(0)
		expect(h.transaction, '只读模式不进事务').not.toHaveBeenCalled()
	})

	it('已存在的链照常返回：当前查不到 Story 也不 400（历史链必须可读）', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-1', userId: 'owner-1' }] })
		seedChain(h, { storyId: null })
		const view = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(view?.id).toBe('chain-1')
		expect(h.createChain, '已有链不得重建').not.toHaveBeenCalled()
		expect(h.chains).toHaveLength(1)
	})
})

describe('P3-M1 C2 · storyId 写入建链行', () => {
	it('有 Story 的 session + ?create=true ⇒ 建链成功且落库 storyId === story.id', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 3 }],
		})
		const view = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(view?.id).toBe('chain-session-1')
		expect(h.createChain).toHaveBeenCalledTimes(1)
		const data = h.createChain.mock.calls[0]![0].data as { storyId?: string; format?: string }
		expect(data.storyId, 'CreationChain.storyId 必须写入 Story.id').toBe('story-1')
		expect(view?.storyId).toBe('story-1')
	})
})

describe('P3-M1 C3 · format 是闭集参数（缺省 drama_short）', () => {
	it('?format=bogus ⇒ HTTP 400 且 creationChain.create 零调用', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		await expectBadRequest(
			h.ctrl.getBySession('session-1', owner, 'true', 'bogus'),
			'invalid_chain_format',
		)
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.chains).toHaveLength(0)
	})

	it('?format=drama_long ⇒ 建链成功且返回的 plan.format === drama_long', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		const view = await h.ctrl.getBySession('session-1', owner, 'true', 'drama_long')
		expect(view?.format).toBe('drama_long')
		expect((view?.plan as { format?: string }).format).toBe('drama_long')
		const data = h.createChain.mock.calls[0]![0].data as { format?: string }
		expect(data.format).toBe('drama_long')
	})

	it('缺省 format ⇒ drama_short（不再硬编码以外的分支）', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		const view = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(view?.format).toBe('drama_short')
		expect((view?.plan as { format?: string }).format).toBe('drama_short')
	})

	it('已存在的链 + 请求带 ?format=drama_long ⇒ 返回的 plan.format 仍等于库里的 format（链内不可切换）', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		seedChain(h, { format: 'drama_short', storyId: 'story-1' })
		const view = await h.ctrl.getBySession('session-1', owner, 'true', 'drama_long')
		expect((view?.plan as { format?: string }).format, '已有链取库里的 format').toBe('drama_short')
		expect(view?.format).toBe('drama_short')
		expect(h.createChain, '已有链不得因 format 参数重建').not.toHaveBeenCalled()
	})
})

describe('P3-M1 · 重复请求幂等（既有行为不得回归）', () => {
	it('已存在链时再请求 ?create=true ⇒ 不新建第二个链', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		const first = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(first?.id).toBe('chain-session-1')
		expect(h.chains).toHaveLength(1)
		expect(h.createChain).toHaveBeenCalledTimes(1)
		expect(h.createStages).toHaveBeenCalledTimes(1)
		const second = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(second?.id).toBe('chain-session-1')
		expect(h.createChain, '重复请求不得新建第二个链').toHaveBeenCalledTimes(1)
		expect(h.chains).toHaveLength(1)
	})

	it('建链时一次性创建 7 个阶段行', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		})
		await h.ctrl.getBySession('session-1', owner, 'true')
		const stageData = h.createStages.mock.calls[0]![0].data as Array<{ stageId: string }>
		expect(stageData.map((s) => s.stageId)).toEqual([...CHAIN_STAGE_IDS])
	})
})
