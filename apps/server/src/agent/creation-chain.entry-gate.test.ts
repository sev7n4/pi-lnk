import { describe, expect, it, vi } from 'vitest'
import { BadRequestException } from '@nestjs/common'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { CreationChainController } from './creation-chain.controller'
import { CreationChainService } from './creation-chain.service'

/**
 * P3-M1「入口硬分流」判据测试（spec 2026-12-28 P3 D3/D4/D8、AC-4/5/6/8）+ 复审修复波（F1/F2/F3）。
 *
 * 机器判据 = **该 session 归属某个 Story 项目**（结构性归属，不是关键词猜测）。
 * 本文件锁六件事：
 *  1. 无 Story 的 session 建链 ⇒ HTTP 400 **且 `creationChain.create` 零调用**（不是只看状态码）；
 *  2. 只读模式（`?create` 缺省）零回归：无链返回 null（200）且零写库；
 *  3. `format` 是闭集参数：非法 ⇒ 400 且零建链；合法 ⇒ 计划按该 format 编译；
 *     **已存在的链取库里的 format**（链内不可切换）。
 *  4. ⭐ F1：`format` 闭集校验**只在建链路径** —— 读路径 / 已有链**完全不看** `?format=`；
 *  5. ⭐ F2：P2002 兜底分支**也必须过剧情项目门**（查不到 ⇒ 400，且不返回那条链）；
 *  6. ⭐ F3：判据 = 「**本用户的** Story 归属本 session」（带 userId 过滤 ⇒ 与 web 判据同源）。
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
	/** Story 属主（P3-M1 复审 F3：判据只看**本用户的** Story）。 */
	userId: string
	title: string
	episodeCount: number
}

interface Harness {
	ctrl: CreationChainController
	chains: FakeChainRow[]
	stories: FakeStoryRow[]
	createChain: ReturnType<typeof vi.fn>
	createStages: ReturnType<typeof vi.fn>
	findChain: ReturnType<typeof vi.fn>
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
		pendingInterruption: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
		story: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				stories.find((s) => s.id === where.id) ?? null),
			// ⚠️ F3：where 可能带 `userId`（判据 = 「**本用户的** Story 归属本 session」）。
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string; userId?: string } }) =>
				stories.find((s) =>
					s.sessionId === where.sessionId
					&& (where.userId === undefined || s.userId === where.userId),
				) ?? null),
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
		findChain: tx.creationChain.findFirst,
		storyLookup: tx.story.findFirst,
		runner,
		transaction,
	}
}

/** 属主为 `owner-1` 的剧情项目（默认 fixture）。 */
function storyOf(sessionId: string, over: Partial<FakeStoryRow> = {}): FakeStoryRow {
	return {
		id: `story-${sessionId}`,
		sessionId,
		userId: 'owner-1',
		title: '某剧',
		episodeCount: 1,
		...over,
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
		// ⚠️ 这里只断言「按 sessionId 查 Story」（事务归属 + 查询维度）；
		//    **userId 过滤**（F3 判据同源）由下方 F3 用例**行为级**锁定（比形状断言更强）。
		expect(h.storyLookup).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ sessionId: 'session-commercial' }) }),
		)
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

describe('P3-M1 复审 F3 · 判据同源：只看「本用户的」Story 归属本 session', () => {
	// ⚠️ 位置约束：本 describe 排在 C1 之后、F1/F2 之前 ——
	//    M-A 变异（Story 门放行）必须先红在 C1 的「无 Story ⇒ 400」用例上；
	//    M-J 变异（删掉服务端门的 userId 过滤）必须**首个**红在本用例上。
	it('Story 属主 ≠ 会话属主 ⇒ 建链被拒（400 session_not_story_project，零建链）', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			// Story 行存在，但属主是**别的用户** ⇒ web 的 `GET /api/stories`（服务端同样带 userId 过滤）
			// 看不到它 ⇒ web 与服务端必须给出**同一个**结论（不建链）。
			stories: [{ id: 'story-others', sessionId: 'session-1', userId: 'other-user', title: '他人剧', episodeCount: 1 }],
		})
		await expectBadRequest(h.ctrl.getBySession('session-1', owner, 'true'), 'session_not_story_project')
		expect(h.createChain, '判据必须按 userId 过滤（不得给别人的 Story 建链）').not.toHaveBeenCalled()
		expect(h.createStages, '拒绝路径必须零阶段行写入').not.toHaveBeenCalled()
		expect(h.chains, '拒绝路径必须零 CreationChain 行').toHaveLength(0)
	})
})

describe('P3-M1 复审 F1 · format 闭集校验只在建链路径（读路径 / 已有链完全不看 format）', () => {
	// ⚠️ 本 describe 放在 C3 之前：M-H 变异（把 parseChainFormat 挪回链查找之前）必须让本用例**首个变红**。
	it('只读模式 + 非法 ?format=bogus ⇒ HTTP 200 + null（纯读请求不得 400）', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-commercial', userId: 'owner-1' }] })
		const view = await h.ctrl.getBySession('session-commercial', owner, undefined, 'bogus')
		expect(view, '纯读请求带非法 format 必须仍返回 null（不得 400）').toBeNull()
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
		expect(h.transaction, '只读模式不进事务').not.toHaveBeenCalled()
	})

	it('已有链 + 非法 ?format=bogus ⇒ HTTP 200 + 返回体 format 等于库里的值（已有链忽略请求参数）', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-1', userId: 'owner-1' }] })
		seedChain(h, { format: 'drama_short', storyId: 'story-1' })
		const view = await h.ctrl.getBySession('session-1', owner, 'true', 'bogus')
		expect(view, '已有链 + 非法 format 必须仍返回该链（不得 400）').not.toBeNull()
		expect(view?.format, '已有链一律取库里的 format').toBe('drama_short')
		expect((view?.plan as { format?: string }).format).toBe('drama_short')
		expect(h.createChain, '已有链不得重建').not.toHaveBeenCalled()
		expect(h.chains).toHaveLength(1)
	})
})

describe('P3-M1 复审 F2 · P2002 兜底分支也必须过剧情项目门（纵深防御）', () => {
	it('无 Story + create 抛 P2002 ⇒ HTTP 400 session_not_story_project 且不返回那条链', async () => {
		const h = makeHarness({ sessions: [{ id: 'session-1', userId: 'owner-1' }] })
		// 模拟并发方抢先建链成功：事务以 P2002 拒绝，随后链行可见（= 兜底分支会取到它）。
		h.transaction.mockImplementation(async () => {
			h.chains.push({
				id: 'chain-others',
				sessionId: 'session-1',
				storyId: null,
				format: 'drama_short',
				planJson: '{}',
				planDigest: 'digest-others',
				state: 'running',
				currentStage: 'S1',
			})
			throw { code: 'P2002' }
		})
		await expectBadRequest(h.ctrl.getBySession('session-1', owner, 'true'), 'session_not_story_project')
		expect(h.chains, '链行仍存在（并发方建的），但本请求绝不得返回它').toHaveLength(1)
		// 校验口径与事务内建链门**完全一致**（含 F3 的 userId 过滤）。
		expect(h.storyLookup).toHaveBeenCalledWith({ where: { sessionId: 'session-1', userId: 'owner-1' } })
	})
})

describe('P3-M1 C2 · storyId 写入建链行', () => {
	it('有 Story 的 session + ?create=true ⇒ 建链成功且落库 storyId === story.id', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 3 }],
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
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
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
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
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
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
		})
		const view = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(view?.format).toBe('drama_short')
		expect((view?.plan as { format?: string }).format).toBe('drama_short')
	})

	it('已存在的链 + 请求带 ?format=drama_long ⇒ 返回的 plan.format 仍等于库里的 format（链内不可切换）', async () => {
		const h = makeHarness({
			sessions: [{ id: 'session-1', userId: 'owner-1' }],
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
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
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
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
			stories: [{ id: 'story-1', sessionId: 'session-1', userId: 'owner-1', title: '某剧', episodeCount: 1 }],
		})
		await h.ctrl.getBySession('session-1', owner, 'true')
		const stageData = h.createStages.mock.calls[0]![0].data as Array<{ stageId: string }>
		expect(stageData.map((s) => s.stageId)).toEqual([...CHAIN_STAGE_IDS])
	})
})
