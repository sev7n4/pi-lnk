import { describe, expect, it, vi } from 'vitest'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { CreationChainService } from './creation-chain.service'
import { CreationChainRunner } from './creation-chain.runner'

/**
 * D6 残余缺口回扫（2027-01-02，规格 2027-01-02-creation-chain-rescue-scan-design）：
 * 「合格门作答发生在触发判据部署窗口之前、且线程内此后再无作答」的会话（s3 实证形态）
 * 由 runner 周期回扫补建。判据零新增——回扫只做候选筛选与既有 `autoCreateFromParameterAnswer` 接线。
 */

const FREEZE_GATE = {
	threadId: 'thread-1',
	status: 'answered',
	questionsJson: JSON.stringify([
		{
			id: 'plan_confirm',
			intent: 'script_freeze',
			question: '是否按此方案执行？',
			options: [{ label: '开始执行', value: 'execute' }],
		},
	]),
	answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

const PLAN_CONFIRM_GATE = {
	threadId: 'thread-1',
	status: 'answered',
	questionsJson: JSON.stringify([
		{
			id: 'plan_confirm',
			question: '是否按此方案执行？',
			options: [{ label: '开始执行', value: 'execute' }],
		},
	]),
	answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

function fixture(opts: {
	gates?: Array<Record<string, unknown>>
	currentGate?: Record<string, unknown> | null
	threadMap?: Record<string, string | null>
	sessionsWithChain?: string[]
	chainCreateThrowsForSession?: string
} = {}) {
	const threadMap = opts.threadMap ?? { 'thread-1': 'session-1' }
	const gates = opts.gates ?? [{ ...FREEZE_GATE }]
	// 已建链登记表：create 后回放给 findFirst，保证同一替身上多次 rescue 幂等（与真库一致）。
	const chainsBySession = new Map<string, Record<string, unknown>>(
		(opts.sessionsWithChain ?? []).map((sessionId) => [sessionId, { id: 'chain-existing', sessionId }]),
	)
	const created = {
		id: 'chain-auto',
		sessionId: 'session-x',
		storyId: 'story-auto',
		format: 'drama_short',
		planJson: '',
		planDigest: '',
		state: 'running',
		currentStage: 'S2',
	}
	const createdStages: Array<Record<string, unknown>> = []
	let storyRow: Record<string, unknown> | null = null
	const tx = {
		creationChain: {
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) => {
				return chainsBySession.get(String(where?.sessionId)) ?? null
			}),
			create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				// ⚠️ 故障注入点选在这里：tx.creationChain.create 的异常**不被 autoCreate 内部吞掉**
				//   （ensureStory 会吞 story.create 的错 ⇒ 打不到 rescue 的单候选 catch 边界）。
				if (opts.chainCreateThrowsForSession === String(data?.sessionId)) {
					throw new Error('db hiccup')
				}
				chainsBySession.set(String(data.sessionId), Object.assign(created, data))
				return created
			}),
		},
		creationChainStage: {
			createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
				createdStages.push(...data)
				return { count: data.length }
			}),
		},
		story: {
			findFirst: vi.fn(async () => storyRow),
			create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				storyRow = { id: 'story-auto', ...data }
				return storyRow
			}),
			update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				if (storyRow) Object.assign(storyRow, data)
				return { id: storyRow?.id ?? 'story-auto' }
			}),
		},
		session: {
			// autoCreate 的 ensureStory 用它取标题
			findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => {
				const id = String(where?.id)
				if (id === 'thread-1' && !('session-1' in threadMap || threadMap['thread-1'])) return null
				if (id.startsWith('session-')) return { userId: 'owner-1', title: '某剧' }
				return null
			}),
		},
		pendingInterruption: {
			findFirst: vi.fn(async () => opts.currentGate ?? gates[0] ?? null),
			findMany: vi.fn(async () => gates),
		},
	}
	const prisma = {
		...tx,
		pendingInterruption: {
			...tx.pendingInterruption,
			findMany: tx.pendingInterruption.findMany,
			findFirst: tx.pendingInterruption.findFirst,
		},
		agentThread: {
			findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => {
				const sid = threadMap[String(where?.id)]
				if (sid === undefined) return null
				return sid === null ? null : { sessionId: sid }
			}),
		},
		session: {
			findUnique: vi.fn(async ({ where }: { where: { id?: string } }) => {
				const id = String(where?.id)
				return id.startsWith('session-') ? { userId: 'owner-1', title: '某剧' } : null
			}),
		},
		creationChain: {
			findFirst: tx.creationChain.findFirst,
			findMany: vi.fn(async () =>
				[...chainsBySession.keys()].map((sessionId) => ({ sessionId })),
			),
			create: tx.creationChain.create,
		},
		$transaction: vi.fn(async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx)),
	}
	return { prisma, tx, created, createdStages }
}

describe('CreationChainService.rescueMissingChains（D6 回扫）', () => {
	it('C1（s3 实证形态）：窗口内 answered script_freeze 门 + AgentThread 映射 + 无链 ⇒ 回扫建链、返回 1、S1 done/cur=S2', async () => {
		const { prisma, tx, created, createdStages } = fixture()
		const svc = new CreationChainService(prisma as never)

		const created_ = await svc.rescueMissingChains(new Date('2027-01-02T06:04:00Z'))
		expect(created_).toBe(1)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
		expect(created.currentStage).toBe('S2')
		expect(created.state).toBe('running')
		expect(createdStages).toHaveLength(CHAIN_STAGE_IDS.length)
		expect(createdStages[0]).toMatchObject({ stageId: 'S1', status: 'done', confirmed: true })
	})

	it('C3（有界窗口）：扫描 where 带 updatedAt >= now - lookback（缺省 2h，可覆盖）', async () => {
		const { prisma, tx } = fixture()
		const svc = new CreationChainService(prisma as never)
		const now = new Date('2027-01-02T06:04:00Z')
		await svc.rescueMissingChains(now)
		const call = tx.pendingInterruption.findMany.mock.calls[0]![0] as {
			where: { updatedAt: { gte: Date } }
		}
		expect(call.where.updatedAt.gte.getTime()).toBe(now.getTime() - 2 * 60 * 60 * 1000)

		const now2 = new Date('2027-01-02T06:04:00Z')
		await svc.rescueMissingChains(now2, { lookbackMs: 60_000, take: 7 })
		const call2 = tx.pendingInterruption.findMany.mock.calls[1]![0] as {
			where: { updatedAt: { gte: Date } }
			take: number
		}
		expect(call2.where.updatedAt.gte.getTime()).toBe(now2.getTime() - 60_000)
		expect(call2.take).toBe(7)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('C2（幂等）：候选会话已有链 ⇒ 返回 0、零 create', async () => {
		const { prisma, tx } = fixture({
			sessionsWithChain: ['session-1'],
			currentGate: { ...FREEZE_GATE },
		})
		const svc = new CreationChainService(prisma as never)
		expect(await svc.rescueMissingChains()).toBe(0)
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})

	it('C4（零误建）：threadId 无 AgentThread 映射且按 threadId 查无 Session ⇒ 跳过、不触发 autoCreate', async () => {
		const { prisma, tx } = fixture({ threadMap: { 'thread-1': null } })
		const svc = new CreationChainService(prisma as never)
		expect(await svc.rescueMissingChains()).toBe(0)
		expect(tx.creationChain.create).not.toHaveBeenCalled()
		expect(tx.pendingInterruption.findFirst).not.toHaveBeenCalled()
	})

	it('C5（隔离）：候选一建链抛错 ⇒ 候选二仍建链、返回部分计数', async () => {
		const { prisma, tx } = fixture({
			gates: [{ ...FREEZE_GATE }, { ...FREEZE_GATE, threadId: 'thread-2' }],
			currentGate: { ...FREEZE_GATE },
			threadMap: { 'thread-1': 'session-1', 'thread-2': 'session-2' },
			chainCreateThrowsForSession: 'session-1',
		})
		const svc = new CreationChainService(prisma as never)
		expect(await svc.rescueMissingChains()).toBe(1)
		// session-1 的 create 被调用且抛错（打中 rescue 单候选 catch）；session-2 随后成功。
		expect(tx.creationChain.create).toHaveBeenCalledTimes(2)
		expect(
			(tx.creationChain.create.mock.calls[0]![0] as { data: { sessionId: string } }).data.sessionId,
		).toBe('session-1')
		expect(
			(tx.creationChain.create.mock.calls[1]![0] as { data: { sessionId: string } }).data.sessionId,
		).toBe('session-2')
	})

	it('C6（零猜测）：窗口内只有非 qualifying 门（plan_confirm 无 intent 无短剧语义）⇒ 返回 0、零 create', async () => {
		const { prisma, tx } = fixture({
			gates: [{ ...PLAN_CONFIRM_GATE }],
			currentGate: { ...PLAN_CONFIRM_GATE },
		})
		const svc = new CreationChainService(prisma as never)
		expect(await svc.rescueMissingChains()).toBe(0)
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})
})

describe('CreationChainRunner 回扫接线（recover 节奏）', () => {
	function runnerFixture(rescue: () => Promise<number>) {
		const service = {
			tick: vi.fn(async () => ({ kind: 'noop' })),
			rescueMissingChains: vi.fn(rescue),
		}
		const prisma = {
			creationChain: {
				findMany: vi.fn(async () => []),
				findUnique: vi.fn(async () => null),
			},
		}
		const runner = new CreationChainRunner(prisma as never, service as never)
		return { runner, service }
	}

	it('C7a：首 tick 即回扫（部署窗口漏建在重启后首个 tick 补建）', async () => {
		const { runner, service } = runnerFixture(async () => 0)
		await runner.tickOnce()
		expect(service.rescueMissingChains).toHaveBeenCalledTimes(1)
	})

	it('C7b：非 recover tick（2–11）不回扫，第 12 tick 再回扫', async () => {
		const { runner, service } = runnerFixture(async () => 0)
		for (let i = 0; i < 11; i++) await runner.tickOnce()
		expect(service.rescueMissingChains).toHaveBeenCalledTimes(1)
		await runner.tickOnce()
		expect(service.rescueMissingChains).toHaveBeenCalledTimes(2)
	})

	it('C7c：回扫抛错被吞掉（warn），tickOnce 正常完成不炸', async () => {
		const { runner, service } = runnerFixture(async () => {
			throw new Error('rescue boom')
		})
		await expect(runner.tickOnce()).resolves.toBeUndefined()
		expect(service.rescueMissingChains).toHaveBeenCalledTimes(1)
	})
})
