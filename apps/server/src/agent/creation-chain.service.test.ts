import { describe, expect, it, vi } from 'vitest'
import {
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_LENGTH_PROFILES,
	CHAIN_STAGE_IDS,
	decideChainStep,
	validateChainPlan,
	type ChainPlan,
	type ChainStageId,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CreationChainService } from './creation-chain.service'
import { CreationChainRunner } from './creation-chain.runner'
import { CreationChainController } from './creation-chain.controller'
import { computeScriptFreezeHash, ScriptFreezeProjectionService } from './script-freeze-projection.service'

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
	// P3-M2：编译产出的计划带篇幅参数（进摘要）⇒ 夹具同步携带，否则摘要对不上。
	length: CHAIN_LENGTH_PROFILES.drama_short,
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
	artifactNodeIds: string | null
	artifactHash: string | null
	staleFromStage: string | null
	autoRerunCount: number
	confirmed: boolean
	detail: string | null
}

interface FakeState {
	chain: FakeChain
	stages: FakeStage[]
	gate: { status: string; questionsJson: string | null; answerJson: string | null } | null
	/** 多门场景（AC-6：C2 首集样片门叠在 script_freeze 门之后）——按 createdAt 倒序。 */
	gates?: Array<{ status: string; questionsJson: string | null; answerJson: string | null }>
	story: { id?: string; sessionId?: string | null; contentHash: string | null; lockedVersion: number | null } | null
	canvas: { nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>; edges: unknown[] }
	stagedActions: string | null
	userId: string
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
					artifactNodeIds: null,
					artifactHash: null,
					staleFromStage: null,
					autoRerunCount: 0,
					confirmed: false,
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
					artifactNodeIds: null,
					artifactHash: null,
					staleFromStage: null,
					autoRerunCount: 0,
					confirmed: false,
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
						artifactNodeIds: null,
						artifactHash: null,
						staleFromStage: null,
						autoRerunCount: 0,
						confirmed: false,
						detail: null,
						...d,
					} as FakeStage)
				}
				return { count: data.length }
			}),
		},
		pendingInterruption: {
			findFirst: vi.fn(async () => s.gate ? { ...s.gate } : null),
			findMany: vi.fn(async () => (s.gates ?? (s.gate ? [s.gate] : [])).map((g) => ({ ...g }))),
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
				id: s.chain.sessionId,
				userId: s.userId,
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
		stages: CHAIN_STAGE_IDS.map((stageId) => ({
			id: `stage-${stageId}`,
			chainId: 'chain-1',
			stageId,
			status: opts.stageStatus?.[stageId] ?? 'pending',
			artifactNodeId: opts.stageStatus?.[stageId] === 'done' ? `node-${stageId}` : null,
			artifactNodeIds: null,
			artifactHash: opts.stageStatus?.[stageId] === 'done' ? `hash-${stageId}` : null,
			staleFromStage: null,
			autoRerunCount: 0,
			confirmed: opts.stageStatus?.[stageId] === 'done',
			detail: null,
		})),
		gate: opts.gate ?? null,
		story: opts.story ?? null,
		canvas: { nodes: [], edges: [] },
		stagedActions: null,
		userId: 'owner-1',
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

/** 多链共享一个 service 时的 prisma 路由替身（按 chainId / sessionId 分发）。 */
function makeRoutedPrisma(states: FakeState[]) {
	const clients = states.map(makeFakePrisma)
	const pick = (key: unknown) =>
		(clients.find((_, i) => states[i].chain.id === key || states[i].chain.sessionId === key) ?? clients[0]).tx
	const tx = {
		creationChain: {
			findUnique: (args: { where: { id: string } }) => pick(args.where.id).creationChain.findUnique(args),
			update: (args: { where: { id: string }; data: Partial<FakeChain> }) => pick(args.where.id).creationChain.update(args),
		},
		creationChainStage: {
			findMany: (args: { where: { chainId: string } }) => pick(args.where.chainId).creationChainStage.findMany(args),
			updateMany: (args: { where: { chainId: string; stageId: string }; data: Record<string, unknown> }) =>
				pick(args.where.chainId).creationChainStage.updateMany(args),
			upsert: (args: {
				where: { chainId_stageId: { chainId: string; stageId: string } }
				create: Partial<FakeStage>
				update: Record<string, unknown>
			}) => pick(args.where.chainId_stageId.chainId).creationChainStage.upsert(args),
		},
		session: {
			findUnique: (args: { where: { id: string } }) => pick(args.where.id).session.findUnique(args),
			update: (args: { where: { id: string }; data: { canvasData?: string } }) => pick(args.where.id).session.update(args),
		},
		pendingInterruption: {
			findFirst: (args: { where: { threadId: string } }) => pick(args.where.threadId).pendingInterruption.findFirst(args),
			findMany: (args: { where: { threadId: string } }) => pick(args.where.threadId).pendingInterruption.findMany(args),
		},
		story: { findFirst: (args: { where: { sessionId: string } }) => pick(args.where.sessionId).story.findFirst(args) },
	}
	return { ...tx, $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) }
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
			pendingInterruption: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
			story: { findFirst: vi.fn().mockResolvedValue({ contentHash: null }) },
		}
		const svc = new CreationChainService(prisma as never)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.pendingScriptFreezeApproved).toBe(false)
		// 2027-01-01（规格 D4）：shared 不再对 S4 前置 handoff（改「完成闸」，由服务发现路径判）
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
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
		svc.setStageDirective('chain-1', 'S4', { nodeId: 'node-script', content: '未冻结不得写入的剧本正文' })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S4' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(s.sessionUpdates).toBe(0)
		expect(s.story.contentHash).toBeNull()
	})

	it('tick：S4 冻结批准后经合规通道写正文并投影 Story 指纹（AC-3 / 治理白名单）', async () => {
		const s = makeState({ stageStatus: doneThrough('S4') })
		s.story = { contentHash: computeScriptFreezeHash('EP01 剧本正文（已冻结）'), lockedVersion: 1 }
		s.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		const { prisma } = makeFakePrisma(s)
		const projection = new ScriptFreezeProjectionService(prisma as never)
		const spy = vi.spyOn(projection, 'projectOnTextWrite')
		const svc = new CreationChainService(prisma as never, {}, projection)
		svc.setStageDirective('chain-1', 'S4', { nodeId: 'node-script', content: 'EP01 剧本正文（已冻结）' })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.sessionUpdates).toBe(1)
		expect(s.canvas.nodes.some((n) => n.id === 'node-script' && n.data.content === 'EP01 剧本正文（已冻结）')).toBe(true)
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		expect(s.stages.find((x) => x.stageId === 'S4')?.artifactHash).toBe(svc.computeArtifactHash('EP01 剧本正文（已冻结）'))
		expect(spy).not.toHaveBeenCalled()
		// ⭐ 单一写者：链只核验已冻结事实，绝不重复投影
		expect(s.story?.contentHash).toBe(computeScriptFreezeHash('EP01 剧本正文（已冻结）'))
	})

	it('tick：autoRerun 事务级递增 autoRerunCount，达上界转 needs_repair 且零后续写入（AC-12 / 计数裁决）', async () => {
		const s = makeState({ stageStatus: { ...doneThrough('S3'), S3: 'stale', S4: 'stale', S5: 'stale', S6: 'stale', S7: 'stale' } })
		const s3 = s.stages.find((x) => x.stageId === 'S3')!
		s3.staleFromStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S3', { nodeId: 'node-S3-rerun', content: 'S3 分集梗概重跑正文' })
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
		// P1：S5 无条件机检 ⇒ 必须给合法镜头表 + 真实资产锚点，否则 fail-closed。
		const table = [
			'| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |',
			'|---|---|---|---|---|---|---|---|---|---|---|',
			'| S01 | [0-3s] 甲 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
		].join('\n')
		s.canvas.nodes.push({ id: 'asset-s01', type: 'image', position: { x: 0, y: 0 }, data: { shotId: 'S01' } })
		svc.setStageDirective('chain-1', 'S5', {
			nodeId: 'node-S5-rerun', content: table,
			storyboard: { table, modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { S01: 'asset-s01' } },
		})
		svc.setStageDirective('chain-1', 'S7', { nodeId: 'node-S7', content: '不得自动派发的正文' })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		expect(runSpy).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S5')?.autoRerunCount).toBe(1)

		const s5 = s.stages.find((x) => x.stageId === 'S5')!
		s5.status = 'done'
		s5.artifactNodeId = 'node-S5-rerun'
		s5.artifactHash = svc.computeArtifactHash(table)
		const s6 = s.stages.find((x) => x.stageId === 'S6')!
		s6.status = 'done'
		s6.artifactNodeId = 'node-S6'
		s6.artifactHash = 'hash-S6'
		s.stages.find((x) => x.stageId === 'S7')!.staleFromStage = 'S6'
		const s7 = await svc.tick('chain-1')
		expect(s7).toMatchObject({ kind: 'handoff', stageId: 'S7' })
		expect(runSpy).not.toHaveBeenCalled()
	})

	it('tick：缺执行器指令且画布无产物 ⇒ 等待（不判死）+ 不写画布（fail-closed / 无自造正文）', async () => {
		// ⚠️ P3-M3 补全 D15：产物**尚未沉淀** ⇒ **等待**（链仍 running / 阶段仍 pending），
		//    **不是** needs_repair（真异常 = 有 directive 但不完整 ⇒ 见 discovery 判据 3b）。
		//    fail-closed 不变：绝不代写正文、绝不写画布。
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S2')
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('pending')
		expect(prisma.creationChain.update).not.toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ state: 'needs_repair' }) }),
		)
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

	it('AC-6（2027-01-01）：C2 首集样片门答在 script_freeze 之后 ⇒ 冻结批准事实不回翻（按 intent 查）', async () => {
		// 旧读法是「最近一条已答门」⇒ C2 被答后 pendingScriptFreezeApproved 翻假，
		// confirmHardStage('S4') 会抛 script_freeze_approval_required（F-4）。
		const freezeGate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		const c2Gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ id: 'c2_continue', question: '第 1 集就按这个风格和节奏往下写吗？', options: [] }]),
			answerJson: JSON.stringify({ c2_continue: ['继续写'] }),
		}
		const s = makeState({ stageStatus: doneThrough('S4') })
		s.gate = c2Gate
		s.gates = [c2Gate, freezeGate]
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.pendingScriptFreezeApproved).toBe(true)
		await expect(svc.confirmHardStage('chain-1', plan, 'S4')).resolves.toBeUndefined()
	})

	it('AC-6 反向：最近一条 script_freeze 门带 note（refine）⇒ 不算批准（用户后来改了主意）', async () => {
		const s = makeState({ stageStatus: doneThrough('S4') })
		s.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '把结局改掉' }),
		}
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.pendingScriptFreezeApproved).toBe(false)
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

describe('CreationChainService fix round 1（冻结投影 / S3 写前守卫 / 真实节点 hash / 链隔离）', () => {
	it('S4 冻结事实核验失败（未冻结 / 锚点被改）⇒ 精确 reason 回滚 needs_repair，且零重复投影（Finding 1）', async () => {
		for (const [story, reason] of [
			[{ contentHash: null, lockedVersion: null }, 'script_not_frozen'],
			[{ contentHash: computeScriptFreezeHash('被改过的正文'), lockedVersion: 1 }, 'script_modified_after_freeze'],
		] as const) {
			const s = makeState({ stageStatus: doneThrough('S4') })
			s.story = { ...story }
			s.gate = {
				status: 'answered',
				questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
				answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
			}
			const { prisma, tx } = makeFakePrisma(s)
			const projection = new ScriptFreezeProjectionService(prisma as never)
			const spy = vi.spyOn(projection, 'projectOnTextWrite')
			const svc = new CreationChainService(prisma as never, {}, projection)
			svc.setStageDirective('chain-1', 'S4', { nodeId: 'node-script', content: 'EP01 剧本正文' })

			const decision = await svc.tick('chain-1')
			expect(decision).toMatchObject({ kind: 'repair', stageId: 'S4', reason })
			expect(spy).not.toHaveBeenCalled()
			expect(tx.creationChainStage.upsert).not.toHaveBeenCalled()
			expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
			expect(s.stages.find((x) => x.stageId === 'S4')?.detail).toBe(reason)
			expect(s.chain.state).toBe('needs_repair')
		}
	})

	it('S3 与 S2 同 nodeId ⇒ 写前 fail-closed，零画布写且 S2 正文不被覆盖（Finding 2）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3') })
		s.canvas.nodes.push({ id: 'node-S2', type: 'text', position: { x: 0, y: 0 }, data: { content: 'S2 全剧大纲正文' } })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S3', { nodeId: 'node-S2', content: 'S3 分集梗概（非法复用 S2 节点）' })

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'artifact_node_conflict_S2' })
		expect(s.sessionUpdates).toBe(0)
		expect(s.canvas.nodes.find((n) => n.id === 'node-S2')?.data.content).toBe('S2 全剧大纲正文')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).not.toBe('done')
	})

	it('复用后续阶段产物节点或覆盖非 text 节点 ⇒ 写前 fail-closed', async () => {
		const s = makeState({ stageStatus: { S1: 'done', S2: 'stale', S3: 'done', S4: 'done', S5: 'done', S6: 'done', S7: 'done' } })
		s.stages.find((x) => x.stageId === 'S2')!.staleFromStage = 'S1'
		const s2Node = s.stages.find((x) => x.stageId === 'S2')!
		s2Node.artifactNodeId = 'node-S2'
		s2Node.artifactHash = 'hash-S2'
		s.canvas.nodes.push({ id: 'node-S3', type: 'text', position: { x: 0, y: 0 }, data: { content: 'S3 分集梗概正文' } })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S2', { nodeId: 'node-S3', content: 'S2 大纲重跑（非法复用 S3 节点）' })
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'artifact_node_conflict_S3' })
		expect(s.sessionUpdates).toBe(0)
		expect(s.canvas.nodes.find((n) => n.id === 'node-S3')?.data.content).toBe('S3 分集梗概正文')

		const s2 = makeState({ stageStatus: doneThrough('S2') })
		s2.canvas.nodes.push({ id: 'node-S2-new', type: 'image', position: { x: 0, y: 0 }, data: {} })
		const fake2 = makeFakePrisma(s2)
		const svc2 = new CreationChainService(fake2.prisma as never)
		svc2.setStageDirective('chain-1', 'S2', { nodeId: 'node-S2-new', content: 'S2 大纲正文' })
		expect(await svc2.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'artifact_node_type_mismatch' })
		expect(s2.sessionUpdates).toBe(0)
	})

	it('artifactHash 取自 outcome.canvas 真实节点正文（非 directive.trim 自报，Finding 2）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const content = 'S2 全剧大纲正文  '
		svc.setStageDirective('chain-1', 'S2', { nodeId: 'node-S2-new', content })

		const hashSpy = vi.spyOn(svc, 'computeArtifactHash')
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
		const realContent = s.canvas.nodes.find((n) => n.id === 'node-S2-new')?.data.content
		expect(realContent).toBe(content)
		// 传入 hash 计算的是画布真实节点原文（含尾部空白），而非 directive.content.trim()
		expect(hashSpy).toHaveBeenCalledWith(content)
		expect(hashSpy).not.toHaveBeenCalledWith(content.trim())
		expect(s.stages.find((x) => x.stageId === 'S2')?.artifactHash).toBe(svc.computeArtifactHash(realContent as string))
	})

	it('stageDirectives 按 chainId 隔离：两条链指令不串扰（Finding 4 / controller 裁决）', async () => {
		const s1 = makeState({ stageStatus: doneThrough('S2') })
		const s2 = makeState({ stageStatus: doneThrough('S2') })
		s2.chain.id = 'chain-2'
		s2.chain.sessionId = 'session-2'
		s2.stages.forEach((row) => { row.chainId = 'chain-2' })
		const prisma = makeRoutedPrisma([s1, s2])
		const svc = new CreationChainService(prisma as never)

		svc.setStageDirective('chain-1', 'S2', { nodeId: 'chain1-node-S2', content: '链一 S2 大纲' })
		svc.setStageDirective('chain-2', 'S2', { nodeId: 'chain2-node-S2', content: '链二 S2 大纲' })
		expect(svc.getStageDirective('chain-1', 'S2')?.content).toBe('链一 S2 大纲')
		expect(svc.getStageDirective('chain-2', 'S2')?.content).toBe('链二 S2 大纲')

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
		expect(await svc.tick('chain-2')).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
		expect(s1.canvas.nodes.map((n) => [n.id, n.data.content])).toEqual([['chain1-node-S2', '链一 S2 大纲']])
		expect(s2.canvas.nodes.map((n) => [n.id, n.data.content])).toEqual([['chain2-node-S2', '链二 S2 大纲']])
		expect(s1.stages.find((x) => x.stageId === 'S2')?.artifactHash).toBe(svc.computeArtifactHash('链一 S2 大纲'))
		expect(s2.stages.find((x) => x.stageId === 'S2')?.artifactHash).toBe(svc.computeArtifactHash('链二 S2 大纲'))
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
	const owner = { user: { sub: 'owner-1' } }
	const intruder = { user: { sub: 'intruder-2' } }

	it('GET 默认只读；?create=true 才按 compilePlan(drama_short) 建链并 register，重复幂等', async () => {
		const s = makeState()
		s.stages = []
		// P3-M1 入口硬分流：建链入口 = 「session 归属某个 Story 项目」⇒ 必须有 Story 行。
		s.story = { id: 'story-1', sessionId: 'session-1', contentHash: null, lockedVersion: null }
		const chainCreated = { ...s.chain }
		Object.assign(s.chain, { id: undefined })
		const { prisma } = makeFakePrisma(s)
		const runner = { register: vi.fn() }
		prisma.creationChain.findFirst = vi.fn(async () => null)
		prisma.creationChain.create = vi.fn(async ({ data }: { data: Partial<FakeChain> }) => {
			Object.assign(s.chain, chainCreated, data)
			return { ...s.chain }
		})
		const svc = new CreationChainService(prisma as never)
		const ctrl = new CreationChainController(prisma as never, svc, runner as never)
		expect(await ctrl.getBySession('session-1', owner)).toBeNull()
		expect(prisma.creationChain.create).not.toHaveBeenCalled()
		const first = await ctrl.getBySession('session-1', owner, 'true')
		expect(first.planDigest).toBe(chainPlanDigest(plan))
		expect(s.stages).toHaveLength(CHAIN_STAGE_IDS.length)
		expect(runner.register).toHaveBeenCalledWith('chain-1')
		prisma.creationChain.findFirst = vi.fn(async () => ({ ...s.chain }))
		const second = await ctrl.getBySession('session-1', owner, 'true')
		expect(second.id).toBe('chain-1')
		expect(prisma.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('preview 校验 fromStage S1..S6 且零写库；impact/confirm 才调用 applyImpact', async () => {
		const s = makeState({ stageStatus: doneThrough('S7') })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const ctrl = new CreationChainController(prisma as never, svc)
		const before = s.stages.map((x) => ({ ...x }))
		const preview = await ctrl.previewChainImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(preview.autoRerunStages).toContain('S3')
		expect(s.stages).toEqual(before)
		const impact = await ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(impact.autoRerunStages).toContain('S3')
		expect(s.stages.find((x) => x.stageId === 'S3')?.staleFromStage).toBe('S2')
		await expect(ctrl.previewChainImpact('chain-1', { fromStage: 'S7' }, owner)).rejects.toThrow()
		await expect(ctrl.confirmChainImpact('chain-1', { fromStage: 'S9' as never }, owner)).rejects.toThrow()
	})

	it('越权拒绝：GET / preview / confirm 均比对 session.userId，非 owner 403、会话不存在 404（Finding 3）', async () => {
		const s = makeState({ stageStatus: doneThrough('S7') })
		const { prisma, tx } = makeFakePrisma(s)
		tx.session.findUnique = vi.fn(async () => ({ id: 'session-1', userId: 'owner-1' }))
		const svc = new CreationChainService(prisma as never)
		const ctrl = new CreationChainController(prisma as never, svc)

		await expect(ctrl.getBySession('session-1', intruder)).rejects.toThrow('此画布不属于当前账号')
		await expect(ctrl.previewChainImpact('chain-1', { fromStage: 'S2' }, intruder)).rejects.toThrow('此画布不属于当前账号')
		await expect(ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, intruder)).rejects.toThrow('此画布不属于当前账号')
		expect(s.stages.every((x) => x.staleFromStage === null)).toBe(true)

		tx.session.findUnique = vi.fn(async () => null)
		await expect(ctrl.getBySession('session-1', owner)).rejects.toThrow('会话不存在')
		await expect(ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner)).rejects.toThrow('会话不存在')
	})
})

describe('Critical 1 端到端服务集成：S4/S7 确认恢复，无 awaiting_user 死锁', () => {
	it('GET → preview → confirm impact → S4 stale → confirm（带冻结批准）→ 连续 tick 穿过 S4；S7 零 run_* 且 autoRerunCount ≤ 3', async () => {
		const runSpy = vi.fn()
		const s = makeState({ stageStatus: doneThrough('S7') })
		s.story = { contentHash: computeScriptFreezeHash('EP01 剧本定稿（重冻结）'), lockedVersion: 1 }
		// P1/P2 接线后的真实夹具：资产节点 + 合法镜头表 + 确定性 DeliveryPlan + 降级说明单
		const table = [
			'| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |',
			'|---|---|---|---|---|---|---|---|---|---|---|',
			'| S01 | [0-3s] 甲 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
		].join('\n')
		const timelineExport = {
			fileName: 'drama-s6', resolution: '720p' as const, format: 'mp4' as const,
			volume: 1, muted: false, keepFullAudioTail: true,
		}
		s.canvas.nodes.push(
			{ id: 'asset-s01', type: 'image', position: { x: 0, y: 0 }, data: { shotId: 'S01' } },
		)
		const { prisma, tx } = makeFakePrisma(s)
		tx.session.findUnique = vi.fn(async () => ({
			id: 'session-1',
			userId: 'owner-1',
			canvasData: JSON.stringify(s.canvas),
			stagedActions: s.stagedActions,
		}))
		const projection = new ScriptFreezeProjectionService(prisma as never)
		// S7 交付执行是 fail-closed 的硬依赖（缺执行器 ⇒ needs_repair）⇒ 夹具必须注入交付执行替身。
		const deliveryRunner = { tick: vi.fn(async () => ({ ok: true, decision: { kind: 'noop' } })) }
		const deliveryExecution = { start: vi.fn(async () => ({ ok: true })) }
		const svc = new CreationChainService(
			prisma as never,
			{ runGenerate: runSpy },
			projection,
			deliveryRunner as never,
			deliveryExecution as never,
		)
		const runner = new CreationChainRunner(prisma as never, svc)
		const ctrl = new CreationChainController(prisma as never, svc, runner)
		svc.setStageDirective('chain-1', 'S4', { nodeId: 'node-S4', content: 'EP01 剧本定稿（重冻结）' })
		svc.setStageDirective('chain-1', 'S5', {
			nodeId: 'node-S5-new', content: table,
			storyboard: { table, modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { S01: 'asset-s01' } },
		})
		svc.setStageDirective('chain-1', 'S6', {
			nodeId: 'node-S6-new',
			compilePlan: { modelKey: 'seedance-2.0', timelineExport },
		})
		svc.setStageDirective('chain-1', 'S7', {
			nodes: [
				{ nodeId: 'node-S7-new', content: '逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，未出片。' },
				{ nodeId: 'node-qc-new', content: '审片报告：逐镜素材一致，未出片。' },
			],
		})

		const view = await ctrl.getBySession('session-1', { user: { sub: 'owner-1' } })
		expect(view?.id).toBe('chain-1')
		const before = s.stages.map((x) => ({ ...x }))
		const preview = await ctrl.previewChainImpact('chain-1', { fromStage: 'S3' }, { user: { sub: 'owner-1' } })
		expect(preview.affectedStages).toContain('S4')
		expect(s.stages).toEqual(before)

		const impact = await ctrl.confirmChainImpact('chain-1', { fromStage: 'S3' }, { user: { sub: 'owner-1' } })
		expect(impact.affectedStages).toContain('S4')
		expect(s.stages.find((x) => x.stageId === 'S4')?.staleFromStage).toBe('S3')
		expect(s.stages.find((x) => x.stageId === 'S7')?.staleFromStage).toBe('S3')

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', stageId: 'S4', reason: 'script_freeze_reconfirm_required' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(runner.activeEntries()).toContain('chain-1')
		await expect(ctrl.confirmHardStage('chain-1', { stageId: 'S4' }, { user: { sub: 'owner-1' } }))
			.rejects.toThrow('script_freeze_approval_required')

		s.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		expect(await ctrl.confirmHardStage('chain-1', { stageId: 'S4' }, { user: { sub: 'owner-1' } }))
			.toEqual({ stageId: 'S4', state: 'running' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.staleFromStage).toBeNull()

		const decisions = []
		for (let i = 0; i < 3; i++) {
			decisions.push(await svc.tick('chain-1'))
			expect(s.chain.state).not.toBe('awaiting_user')
		}
		expect(decisions.some((d) => d.kind === 'dispatch' && d.stageId === 'S4')).toBe(true)
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		expect(s.story?.contentHash).toBe(svc.computeArtifactHash('EP01 剧本定稿（重冻结）'))
		// S7 未经 confirm 永不自动派发、零 run_* 调用；所有阶段 autoRerunCount ≤ 3
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', stageId: 'S7', reason: 'execution_confirm_required' })
		expect(runSpy).not.toHaveBeenCalled()
		for (const row of s.stages) expect(row.autoRerunCount).toBeLessThanOrEqual(CHAIN_AUTO_RERUN_MAX)
		// S7 显式确认后才允许付费执行器
		expect(await ctrl.confirmHardStage('chain-1', { stageId: 'S7' }, { user: { sub: 'owner-1' } }))
			.toEqual({ stageId: 'S7', state: 'running' })
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(runSpy).toHaveBeenCalledTimes(1)
	})
})

describe('Important 6：S3 两集梗概 → 两独立 text 节点，S4 消费全集，影响面含两节点', () => {
	it('S3 nodes 落两独立节点且 artifactNodeIds 存全集，S4 逐集消费，S2 回溯影响面含两节点', async () => {
		const s = makeState({ stageStatus: doneThrough('S7') })
		s.story = { contentHash: computeScriptFreezeHash('消费 ep1-synopsis 的完整剧本'), lockedVersion: 1 }
		s.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		s.canvas.nodes.push(
			{ id: 'node-S2', type: 'text', position: { x: 0, y: 0 }, data: { content: 'S2 全剧大纲' } },
		)
		const s3Row = s.stages.find((x) => x.stageId === 'S3')!
		s3Row.artifactNodeId = null
		const { prisma, tx } = makeFakePrisma(s)
		tx.session.findUnique = vi.fn(async () => ({
			id: 'session-1',
			userId: 'owner-1',
			canvasData: JSON.stringify(s.canvas),
			stagedActions: s.stagedActions,
		}))
		const projection = new ScriptFreezeProjectionService(prisma as never)
		const svc = new CreationChainService(prisma as never, {}, projection)

		// S3 重跑：一集一节点，两个独立 text 节点
		s3Row.status = 'stale'
		s3Row.staleFromStage = 'S2'
		svc.setStageDirective('chain-1', 'S3', {
			nodes: [
				{ nodeId: 'ep1-synopsis', content: 'EP01 梗概：开场反转钩子' },
				{ nodeId: 'ep2-synopsis', content: 'EP02 梗概：身份揭露钩子' },
			],
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S3' })
		expect(JSON.parse(s3Row.artifactNodeIds!)).toEqual(['ep1-synopsis', 'ep2-synopsis'])
		expect(s.canvas.nodes.filter((n) => n.type === 'text').map((n) => n.id))
			.toContain('ep1-synopsis')
		expect(s.canvas.nodes.map((n) => n.id)).toContain('ep2-synopsis')
		expect(s3Row.artifactHash).toBe(svc.computeArtifactHash(JSON.stringify([
			['ep1-synopsis', 'EP01 梗概：开场反转钩子'],
			['ep2-synopsis', 'EP02 梗概：身份揭露钩子'],
		])))

		// 还原 S3 done 并让 S4 消费全集（两集剧本节点）
		s3Row.status = 'done'
		const s4Row = s.stages.find((x) => x.stageId === 'S4')!
		s4Row.status = 'stale'
		s4Row.staleFromStage = 'S3'
		s4Row.confirmed = true
		await svc.confirmHardStage('chain-1', plan, 'S4')
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		const s3Fact = facts.stages.find((x) => x.stageId === 'S3')!
		expect(s3Fact.artifactNodeIds).toEqual(['ep1-synopsis', 'ep2-synopsis'])
		expect(s3Fact.artifactNodeId).toBeUndefined()
		svc.setStageDirective('chain-1', 'S4', {
			nodes: s3Fact.artifactNodeIds!.map((id, i) => ({ nodeId: `script-${i + 1}`, content: `消费 ${id} 的完整剧本` })),
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.canvas.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['script-1', 'script-2']))

		// 从 S2 回溯：受影响节点清单包含 S3 的两个梗概节点
		s4Row.status = 'done'
		const impact = await svc.previewImpact('chain-1', plan, 'S2')
		expect(impact.affectedNodeIds).toContain('ep1-synopsis')
		expect(impact.affectedNodeIds).toContain('ep2-synopsis')
	})

	it('S3 多节点与 S2 节点相交 ⇒ 写前 fail-closed，零画布写入', async () => {
		const s = makeState({ stageStatus: doneThrough('S3') })
		s.canvas.nodes.push({ id: 'node-S2', type: 'text', position: { x: 0, y: 0 }, data: { content: 'S2 大纲' } })
		const s3Row = s.stages.find((x) => x.stageId === 'S3')!
		s3Row.status = 'stale'
		s3Row.staleFromStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S3', {
			nodes: [
				{ nodeId: 'ep1-new', content: 'EP01 梗概' },
				{ nodeId: 'node-S2', content: '非法覆盖 S2 大纲' },
			],
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'artifact_node_conflict_S2' })
		expect(s.sessionUpdates).toBe(0)
		expect(s.canvas.nodes.find((n) => n.id === 'node-S2')?.data.content).toBe('S2 大纲')
	})
})
