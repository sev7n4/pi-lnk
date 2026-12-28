import { describe, expect, it, vi } from 'vitest'
import {
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_STAGE_IDS,
	chainPlanDigest,
	decideChainStep,
	validateChainPlan,
	type ChainPlan,
	type ChainStageId,
} from '@lnkpi/shared'
import { CreationChainService } from './creation-chain.service'
import { CreationChainRunner } from './creation-chain.runner'
import { CreationChainController } from './creation-chain.controller'
import { ScriptFreezeProjectionService } from './script-freeze-projection.service'

const OUTPUT_ANCHOR: Record<ChainStageId, ChainPlan['stages'][number]['outputAnchor']> = {
	S1: 'story_row',
	S2: 'outline_text',
	S3: 'episode_synopsis_text',
	S4: 'script_text_frozen',
	S5: 'storyboard_table',
	S6: 'delivery_plan',
	S7: 'degrade_delivery',
}

const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [OUTPUT_ANCHOR[CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(stageId) - 1]]],
		outputAnchor: OUTPUT_ANCHOR[stageId],
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: stageId === 'S1' ? [] : [CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(stageId) - 1]],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

interface FakeChain {
	id: string
	sessionId: string
	storyId: string | null
	format: string
	planJson: string
	planDigest: string
	state: string
	currentStage: string
}

interface FakeStage {
	id: string
	chainId: string
	stageId: string
	status: string
	artifactNodeId: string | null
	artifactHash: string | null
	staleFromStage: string | null
	autoRerunCount: number
	detail: string | null
}

interface FakeState {
	chain: FakeChain
	stages: FakeStage[]
	gate: { status: string; questionsJson: string | null; answerJson: string | null } | null
	story: { contentHash: string | null; lockedVersion: number | null } | null
	canvas: { nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>; edges: unknown[] }
	stagedActions: string | null
	transactionCalls: number
	sessionUpdates: number
}

function makeFakePrisma(s: FakeState) {
	const tx = {
		creationChain: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				s.chain.id === where.id ? { ...s.chain } : null),
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) =>
				!where.sessionId || s.chain.sessionId === where.sessionId ? { ...s.chain } : null),
			findMany: vi.fn(async () => [{ ...s.chain }]),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<FakeChain> }) => {
				Object.assign(s.chain, data)
				return { ...s.chain }
			}),
			create: vi.fn(async ({ data }: { data: Partial<FakeChain> }) => {
				Object.assign(s.chain, { id: 'chain-1', ...data })
				return { ...s.chain }
			}),
		},
		creationChainStage: {
			findUnique: vi.fn(async ({ where }: { where: { chainId_stageId: { chainId: string; stageId: string } } }) =>
				s.stages.find((x) => x.chainId === where.chainId_stageId.chainId && x.stageId === where.chainId_stageId.stageId) ?? null),
			findMany: vi.fn(async ({ where }: { where: { chainId?: string } }) =>
				s.stages.filter((x) => !where.chainId || x.chainId === where.chainId).map((x) => ({ ...x }))),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.id === where.id)
				if (!row) throw new Error('stage not found')
				Object.assign(row, data)
				return { ...row }
			}),
			updateMany: vi.fn(async ({ where, data }: { where: { chainId: string; stageId: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.chainId === where.chainId && x.stageId === where.stageId)
				if (row) Object.assign(row, data)
				return { count: row ? 1 : 0 }
			}),
			upsert: vi.fn(async ({
				where, create, update,
			}: {
				where: { chainId_stageId: { chainId: string; stageId: string } }
				create: Partial<FakeStage>
				update: Record<string, unknown>
			}) => {
				const row = s.stages.find((x) =>
					x.chainId === where.chainId_stageId.chainId && x.stageId === where.chainId_stageId.stageId)
				if (row) {
					if (typeof update.autoRerunCount === 'object' && update.autoRerunCount) {
						row.autoRerunCount += 1
						delete (update as Record<string, unknown>).autoRerunCount
					}
					Object.assign(row, update)
					return { ...row }
				}
				const created = {
					id: `stage-${create.stageId}`,
					chainId: where.chainId_stageId.chainId,
					stageId: where.chainId_stageId.stageId,
					status: 'pending',
					artifactNodeId: null,
					artifactHash: null,
					staleFromStage: null,
					autoRerunCount: 0,
					detail: null,
					...create,
				} as FakeStage
				s.stages.push(created)
				return { ...created }
			}),
			create: vi.fn(async ({ data }: { data: Partial<FakeStage> }) => {
				const created = {
					id: `stage-${data.stageId}`,
					chainId: 'chain-1',
					stageId: 'S1',
					status: 'pending',
					artifactNodeId: null,
					artifactHash: null,
					staleFromStage: null,
					autoRerunCount: 0,
					detail: null,
					...data,
				} as FakeStage
				s.stages.push(created)
				return { ...created }
			}),
			createMany: vi.fn(async ({ data }: { data: Array<Partial<FakeStage>> }) => {
				for (const d of data) {
					s.stages.push({
						id: `stage-${d.stageId}`,
						chainId: 'chain-1',
						stageId: 'S1',
						status: 'pending',
						artifactNodeId: null,
						artifactHash: null,
						staleFromStage: null,
						autoRerunCount: 0,
						detail: null,
						...d,
					} as FakeStage)
				}
				return { count: data.length }
			}),
		},
		pendingInterruption: {
			findFirst: vi.fn(async () => s.gate ? { ...s.gate } : null),
		},
		story: {
			findFirst: vi.fn(async () => s.story ? { ...s.story } : null),
			findUnique: vi.fn(async () => s.story ? { ...s.story } : null),
			update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				if (s.story) Object.assign(s.story, data)
				return { ...s.story }
			}),
		},
		session: {
			findUnique: vi.fn(async () => ({
				canvasData: JSON.stringify(s.canvas),
				stagedActions: s.stagedActions,
			})),
			update: vi.fn(async ({ data }: { data: { canvasData?: string } }) => {
				s.sessionUpdates += 1
				if (data.canvasData) s.canvas = JSON.parse(data.canvasData)
				return { ...s, id: s.chain.sessionId }
			}),
		},
	}
	const prisma = {
		...tx,
		$transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => {
			s.transactionCalls += 1
			return fn(tx)
		}),
	}
	return { prisma, tx }
}

function makeState(opts: {
	stageStatus?: Partial<Record<ChainStageId, string>>
	state?: string
	gate?: FakeState['gate']
	story?: FakeState['story']
} = {}): FakeState {
	const s: FakeState = {
		chain: {
			id: 'chain-1',
			sessionId: 'session-1',
			storyId: null,
			format: 'drama_short',
			planJson: JSON.stringify(plan),
			planDigest: chainPlanDigest(plan),
			state: opts.state ?? 'running',
			currentStage: 'S1',
		},
		stages: CHAIN_STAGE_IDS.map((stageId, i) => ({
			id: `stage-${stageId}`,
			chainId: 'chain-1',
			stageId,
			status: opts.stageStatus?.[stageId] ?? 'pending',
			artifactNodeId: opts.stageStatus?.[stageId] === 'done' ? `node-${stageId}` : null,
			artifactHash: opts.stageStatus?.[stageId] === 'done' ? `hash-${stageId}` : null,
			staleFromStage: null,
			autoRerunCount: 0,
			detail: null,
		})),
		gate: opts.gate ?? null,
		story: opts.story ?? null,
		canvas: { nodes: [], edges: [] },
		stagedActions: null,
		transactionCalls: 0,
		sessionUpdates: 0,
	}
	return s
}

function doneThrough(stage: ChainStageId): Partial<Record<ChainStageId, string>> {
	const out: Partial<Record<ChainStageId, string>> = {}
	for (const id of CHAIN_STAGE_IDS) {
		if (CHAIN_STAGE_IDS.indexOf(id) < CHAIN_STAGE_IDS.indexOf(stage)) out[id] = 'done'
	}
	return out
}

describe('CreationChainService (S1-S4)', () => {
	it('compilePlan 产出严格校验通过的 7 阶段计划，format 仅限闭集', () => {
		const svc = new CreationChainService({} as never)
		expect(validateChainPlan(svc.compilePlan('drama_short')).ok).toBe(true)
		expect(validateChainPlan(svc.compilePlan('drama_long')).ok).toBe(true)
		expect(() => svc.compilePlan('commercial_ugc' as never)).toThrow()
	})

	it('未冻结时 S4 不写定稿正文且 Story.contentHash 保持 null（AC-3 / AC-11）', async () => {
		const prisma = {
			creationChain: { findUnique: vi.fn().mockResolvedValue({ id: 'chain-1', sessionId: 'session-1', planDigest: chainPlanDigest(plan), state: 'running' }) },
			creationChainStage: {
				findMany: vi.fn().mockResolvedValue(CHAIN_STAGE_IDS.map((stageId) => ({
					stageId,
					status: CHAIN_STAGE_IDS.indexOf(stageId) < 3 ? 'done' : 'pending',
					artifactNodeId: CHAIN_STAGE_IDS.indexOf(stageId) < 3 ? `node-${stageId}` : null,
					artifactHash: CHAIN_STAGE_IDS.indexOf(stageId) < 3 ? `hash-${stageId}` : null,
					autoRerunCount: 0,
				}))),
			},
			pendingInterruption: { findFirst: vi.fn().mockResolvedValue(null) },
			story: { findFirst: vi.fn().mockResolvedValue({ contentHash: null }) },
		}
		const svc = new CreationChainService(prisma as never)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.pendingScriptFreezeApproved).toBe(false)
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'handoff', stageId: 'S4' })
		expect(prisma.story.findFirst).toHaveBeenCalled()
	})

	it('回溯 S2 后 S4 不自动派发、run_* 零调用，且 applyImpact 只标 stale 不递增计数（AC-7 / AC-12 / 计数裁决）', async () => {
		const runSpy = vi.fn()
		const s = makeState({ stageStatus: doneThrough('S7') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy })
		const impact = await svc.applyImpact('chain-1', plan, 'S2')
		expect(runSpy).not.toHaveBeenCalled()
		expect(impact.autoRerunStages).toContain('S3')
		expect(impact.manualConfirmStages).toContain('S4')
		for (const row of s.stages) {
			if (impact.affectedStages.includes(row.stageId)) {
				expect(row.status).toBe('stale')
				expect(row.staleFromStage).toBe('S2')
				expect(row.autoRerunCount).toBe(0)
			}
		}
	})

	it('tick：S4 未冻结 ⇒ awaiting_user、零画布写入、Story.contentHash 保持 null（AC-3）', async () => {
		const s = makeState({ stageStatus: doneThrough('S4') })
		s.story = { contentHash: null, lockedVersion: null }
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.stageDirectives.S4 = { nodeId: 'node-script', content: '未冻结不得写入的剧本正文' }
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S4' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(s.sessionUpdates).toBe(0)
		expect(s.story.contentHash).toBeNull()
	})

	it('tick：S4 冻结批准后经合规通道写正文并投影 Story 指纹（AC-3 / 治理白名单）', async () => {
		const s = makeState({ stageStatus: doneThrough('S4') })
		s.story = { contentHash: null, lockedVersion: null }
		s.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		const { prisma } = makeFakePrisma(s)
		const projection = new ScriptFreezeProjectionService(prisma as never)
		const svc = new CreationChainService(prisma as never, {}, projection)
		svc.stageDirectives.S4 = { nodeId: 'node-script', content: 'EP01 剧本正文（已冻结）' }
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.sessionUpdates).toBe(1)
		expect(s.canvas.nodes.some((n) => n.id === 'node-script' && n.data.content === 'EP01 剧本正文（已冻结）')).toBe(true)
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		expect(s.stages.find((x) => x.stageId === 'S4')?.artifactHash).toBe(svc.computeArtifactHash('EP01 剧本正文（已冻结）'))
		expect(s.story?.contentHash).toBe(svc.computeArtifactHash('EP01 剧本正文（已冻结）'))
	})

	it('tick：autoRerun 事务级递增 autoRerunCount，达上界转 needs_repair 且零后续写入（AC-12 / 计数裁决）', async () => {
		const s = makeState({ stageStatus: { ...doneThrough('S3'), S3: 'stale', S4: 'stale', S5: 'stale', S6: 'stale', S7: 'stale' } })
		const s3 = s.stages.find((x) => x.stageId === 'S3')!
		s3.staleFromStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.stageDirectives.S3 = { nodeId: 'node-S3-rerun', content: 'S3 分集梗概重跑正文' }
		for (let i = 1; i <= CHAIN_AUTO_RERUN_MAX; i++) {
			const decision = await svc.tick('chain-1')
			expect(decision).toMatchObject({ kind: 'autoRerun', stageId: 'S3' })
			expect(s3.autoRerunCount).toBe(i)
			s3.status = 'stale'
		}
		const before = s.sessionUpdates
		const exceeded = await svc.tick('chain-1')
		expect(exceeded).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'auto_rerun_limit_reached' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.sessionUpdates).toBe(before)
	})

	it('tick：S5 自动重跑零 run_* 付费生图调用，S7 stale 永不自动重跑（AC-7 / AC-12）', async () => {
		const runSpy = vi.fn()
		const s = makeState({ stageStatus: { ...doneThrough('S6'), S5: 'stale', S6: 'stale', S7: 'stale' } })
		s.stages.find((x) => x.stageId === 'S5')!.staleFromStage = 'S4'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy })
		svc.stageDirectives.S5 = { nodeId: 'node-S5-rerun', content: 'S5 镜头表文本重跑' }
		svc.stageDirectives.S7 = { nodeId: 'node-S7', content: '不得自动派发的正文' }
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		expect(runSpy).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S5')?.autoRerunCount).toBe(1)

		const s5 = s.stages.find((x) => x.stageId === 'S5')!
		s5.status = 'done'
		s5.artifactNodeId = 'node-S5-rerun'
		s5.artifactHash = svc.computeArtifactHash('S5 镜头表文本重跑')
		const s6 = s.stages.find((x) => x.stageId === 'S6')!
		s6.status = 'done'
		s6.artifactNodeId = 'node-S6'
		s6.artifactHash = 'hash-S6'
		s.stages.find((x) => x.stageId === 'S7')!.staleFromStage = 'S6'
		const s7 = await svc.tick('chain-1')
		expect(s7).toMatchObject({ kind: 'handoff', stageId: 'S7' })
		expect(runSpy).not.toHaveBeenCalled()
	})

	it('tick：缺执行器指令 ⇒ needs_repair 不写画布（fail-closed / 无自造正文）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'missing_stage_directive' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.sessionUpdates).toBe(0)
	})

	it('tick：awaiting_user / needs_repair 恒 noop，不自动重试（G-3）', async () => {
		for (const state of ['awaiting_user', 'needs_repair'] as const) {
			const s = makeState({ stageStatus: doneThrough('S4'), state })
			const { prisma } = makeFakePrisma(s)
			const svc = new CreationChainService(prisma as never)
			const decision = await svc.tick('chain-1')
			expect(decision).toEqual({ kind: 'noop' })
			expect(s.sessionUpdates).toBe(0)
		}
	})

	it('tick：planDigest 漂移 ⇒ repair S1 / plan_digest_mismatch（AC-10）', async () => {
		const s = makeState({ stageStatus: doneThrough('S7') })
		s.chain.planDigest = 'stale-digest'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S1', reason: 'plan_digest_mismatch' })
		expect(s.chain.state).toBe('needs_repair')
	})
})

describe('CreationChainRunner (活跃集合纪律)', () => {
	it('awaiting_user / needs_repair 不摘除，completed / cancelled 才摘除', async () => {
		const s = makeState({ stageStatus: doneThrough('S4') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const runner = new CreationChainRunner(prisma as never, svc)

		runner.register('chain-1')
		await runner.tickOnce()
		expect(runner.activeEntries()).toContain('chain-1') // awaiting_user

		s.chain.state = 'needs_repair'
		await runner.tickOnce()
		expect(runner.activeEntries()).toContain('chain-1') // needs_repair

		s.chain.state = 'completed'
		await runner.tickOnce()
		expect(runner.activeEntries()).not.toContain('chain-1')

		runner.register('chain-1')
		s.chain.state = 'cancelled'
		await runner.tickOnce()
		expect(runner.activeEntries()).not.toContain('chain-1')
	})

	it('recover 只恢复非终态链，不把 completed / cancelled 拉回活跃集合', async () => {
		const s = makeState()
		const { prisma, tx } = makeFakePrisma(s)
		tx.creationChain.findMany = vi.fn(async () => [
			{ id: 'c-running', state: 'running' },
			{ id: 'c-wait', state: 'awaiting_user' },
			{ id: 'c-repair', state: 'needs_repair' },
			{ id: 'c-done', state: 'completed' },
			{ id: 'c-cancel', state: 'cancelled' },
		])
		const runner = new CreationChainRunner(prisma as never, new CreationChainService(prisma as never))
		const found = await runner.recover()
		expect(found).toBe(3)
		expect(runner.activeEntries().sort()).toEqual(['c-repair', 'c-running', 'c-wait'])
	})
})

describe('CreationChainController', () => {
	it('GET 无链时按 compilePlan(drama_short) 建链，重复 GET 幂等复用', async () => {
		const s = makeState()
		s.stages = []
		const chainCreated = { ...s.chain }
		Object.assign(s.chain, { id: undefined })
		// 模拟「尚无链」：findFirst 返回 null，create 填回 s.chain
		const { prisma } = makeFakePrisma(s)
		prisma.creationChain.findFirst = vi.fn(async () => null)
		prisma.creationChain.create = vi.fn(async ({ data }: { data: Partial<FakeChain> }) => {
			Object.assign(s.chain, chainCreated, data)
			return { ...s.chain }
		})
		const svc = new CreationChainService(prisma as never)
		const ctrl = new CreationChainController(prisma as never, svc)
		const first = await ctrl.getBySession('session-1')
		expect(first.planDigest).toBe(chainPlanDigest(plan))
		expect(s.stages).toHaveLength(CHAIN_STAGE_IDS.length)
		prisma.creationChain.findFirst = vi.fn(async () => ({ ...s.chain }))
		const second = await ctrl.getBySession('session-1')
		expect(second.id).toBe('chain-1')
		expect(prisma.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('POST impact 校验 fromStage S1..S6 并调用 applyImpact', async () => {
		const s = makeState({ stageStatus: doneThrough('S7') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const ctrl = new CreationChainController(prisma as never, svc)
		const impact = await ctrl.applyChainImpact('chain-1', { fromStage: 'S2' })
		expect(impact.autoRerunStages).toContain('S3')
		expect(s.stages.find((x) => x.stageId === 'S3')?.staleFromStage).toBe('S2')
		await expect(ctrl.applyChainImpact('chain-1', { fromStage: 'S7' })).rejects.toThrow()
		await expect(ctrl.applyChainImpact('chain-1', { fromStage: 'S9' as never })).rejects.toThrow()
	})
})
