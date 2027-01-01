import { describe, expect, it, vi } from 'vitest'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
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

interface FakeStageRow {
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

/** 剧情项目行（P3-M1 入口硬分流的机器判据：session 归属某个 Story 项目）。 */
interface FakeStoryRow {
	id: string
	sessionId: string | null
	title: string
	/** S1 锚点 hash 的输入之一（生产 schema 里 `synopsis` 非空、default ""）。 */
	synopsis?: string
	episodeCount: number
}

interface Harness {
	prisma: Record<string, unknown>
	ctrl: CreationChainController
	svc: CreationChainService
	chains: FakeChainRow[]
	stories: FakeStoryRow[]
	stages: FakeStageRow[]
	runner: { register: ReturnType<typeof vi.fn> }
	createChain: ReturnType<typeof vi.fn>
	createStages: ReturnType<typeof vi.fn>
	sessionLookup: ReturnType<typeof vi.fn>
	gate: { status: string; questionsJson: string | null; answerJson: string | null } | null
}

/** 单链内存假 Prisma：写操作仅由 spy 记账，绝不静默落库；支持 $transaction 与硬门确认。 */
function makeHarness(
	sessions: Array<{ id: string; userId: string }>,
	chains: FakeChainRow[] = [],
	stories: FakeStoryRow[] = [],
): Harness {
	const stages: FakeStageRow[] = []
	const runner = { register: vi.fn() }
	const h = {} as Harness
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
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<FakeChainRow> }) => {
				const row = chains.find((c) => c.id === where.id)
				if (!row) throw new Error('chain not found')
				Object.assign(row, data)
				return { ...row }
			}),
		},
		creationChainStage: {
			findMany: vi.fn(async ({ where }: { where: { chainId?: string } }) =>
				stages.filter((x) => !where.chainId || x.chainId === where.chainId).map((x) => ({ ...x }))),
			createMany: vi.fn(async ({ data }: { data: Array<Partial<FakeStageRow>> }) => {
				for (const d of data) {
					stages.push({
						id: `stage-${d.stageId}`,
						chainId: '',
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
					} as FakeStageRow)
				}
				return { count: data.length }
			}),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
				const row = stages.find((x) => x.id === where.id)
				if (!row) throw new Error('stage not found')
				Object.assign(row, data)
				return { ...row }
			}),
			updateMany: vi.fn(async ({ where, data }: { where: { chainId: string; stageId?: string }; data: Record<string, unknown> }) => {
				let count = 0
				for (const row of stages) {
					if (row.chainId === where.chainId && (!where.stageId || row.stageId === where.stageId)) {
						Object.assign(row, data)
						count++
					}
				}
				return { count }
			}),
		},
		pendingInterruption: { findFirst: vi.fn(async () => h.gate), findMany: vi.fn(async () => (h.gate ? [h.gate] : [])) },
		story: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				stories.find((s) => s.id === where.id) ?? null),
			findFirst: vi.fn(async ({ where }: { where: { sessionId?: string } }) =>
				stories.find((s) => s.sessionId === where.sessionId) ?? null),
		},
		session: { findUnique: vi.fn() },
	}
	const sessionLookup = vi.fn(async ({ where }: { where: { id: string } }) => {
		const found = sessions.find((s) => s.id === where.id)
		return found ? { id: found.id, userId: found.userId } : null
	})
	tx.session.findUnique = sessionLookup
	const prisma = {
		...tx,
		$transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
	}
	const svc = new CreationChainService(prisma as never)
	Object.assign(h, {
		prisma,
		ctrl: new CreationChainController(prisma as never, svc, runner as never),
		svc,
		chains,
		stories,
		stages,
		runner,
		createChain: tx.creationChain.create,
		createStages: tx.creationChainStage.createMany,
		sessionLookup,
		gate: null,
	})
	return h
}

function seedChain(h: Harness, over: Partial<FakeChainRow> = {}, stageStatus: Partial<Record<string, string>> = {}) {
	const plan = { format: 'drama_short', stages: [], gates: {} }
	const row: FakeChainRow = {
		id: 'chain-1',
		sessionId: 'session-1',
		storyId: null,
		format: 'drama_short',
		planJson: JSON.stringify(plan),
		planDigest: 'digest-1',
		state: 'running',
		currentStage: 'S1',
		...over,
	}
	h.chains.push(row)
	for (const stageId of CHAIN_STAGE_IDS) {
		h.stages.push({
			id: `stage-${stageId}`,
			chainId: row.id,
			stageId,
			status: stageStatus[stageId] ?? 'done',
			artifactNodeId: `node-${stageId}`,
			artifactNodeIds: stageId === 'S3' ? JSON.stringify(['node-S3-ep1', 'node-S3-ep2']) : null,
			artifactHash: `hash-${stageId}`,
			staleFromStage: null,
			autoRerunCount: 0,
			confirmed: true,
			detail: null,
		})
	}
	return row
}

describe('CreationChainController · GET 默认只读 / ?create=true 显式建链（Important 3 / AC-9）', () => {
	it('商业/纯生成画布 GET 无链返回 null（HTTP 200）且零 CreationChain 行，仍执行属主校验', async () => {
		const h = makeHarness([{ id: 'session-commercial', userId: 'owner-1' }])
		const view = await h.ctrl.getBySession('session-commercial', owner)
		expect(view).toBeNull()
		expect(h.chains).toHaveLength(0)
		expect(h.createChain).not.toHaveBeenCalled()
		expect(h.createStages).not.toHaveBeenCalled()
		expect(h.sessionLookup).toHaveBeenCalledWith({ where: { id: 'session-commercial' }, select: { userId: true } })
	})

	it('N 个故事批量只读查询（均无链）：全部返回 null，零写库', async () => {
		const n = 8
		const sessions = Array.from({ length: n }, (_, i) => ({ id: `session-${i}`, userId: 'owner-1' }))
		const h = makeHarness(sessions)
		const views = await Promise.all(sessions.map((s) => h.ctrl.getBySession(s.id, owner)))
		expect(views).toEqual(Array(n).fill(null))
		expect(h.sessionLookup).toHaveBeenCalledTimes(n)
		expect(h.chains).toHaveLength(0)
		expect(h.createChain).not.toHaveBeenCalled()
	})

	it('?create=true 才在 $transaction 内建链 + 7 阶段 + runner.register，重复请求幂等复用', async () => {
		const h = makeHarness(
			[{ id: 'session-1', userId: 'owner-1' }],
			[],
			[{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		)
		const first = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(first?.id).toBe('chain-session-1')
		expect(h.chains).toHaveLength(1)
		expect(h.stages).toHaveLength(7)
		expect(h.createChain).toHaveBeenCalledTimes(1)
		expect(h.createStages).toHaveBeenCalledTimes(1)
		expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
		expect(h.runner.register).toHaveBeenCalledWith('chain-session-1')
		// P3-M1 C2：建链行落 storyId（Story 项目归属）
		expect(h.createChain.mock.calls[0]![0].data.storyId).toBe('story-1')
		const second = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(second?.id).toBe('chain-session-1')
		expect(h.createChain).toHaveBeenCalledTimes(1)
	})

	it('并发建链撞 sessionId 唯一索引 ⇒ 幂等复用胜出者（P2002）', async () => {
		const h = makeHarness(
			[{ id: 'session-1', userId: 'owner-1' }],
			[],
			[{ id: 'story-1', sessionId: 'session-1', title: '某剧', episodeCount: 1 }],
		)
		const winner: FakeChainRow = {
			id: 'chain-winner',
			sessionId: 'session-1',
			storyId: null,
			format: 'drama_short',
			planJson: '{}',
			planDigest: 'digest-1',
			state: 'running',
			currentStage: 'S1',
		}
		h.createChain.mockRejectedValueOnce({ code: 'P2002', meta: { target: ['sessionId'] } })
		const view = await h.ctrl.getBySession('session-1', owner, 'true').catch(async () => {
			h.chains.push(winner)
			return h.ctrl.getBySession('session-1', owner, 'true')
		})
		expect(view?.id).toBe('chain-winner')
		expect(h.runner.register).toHaveBeenCalledWith('chain-winner')
	})

	it('已有链时默认只读 / ?create=false 均正常返回链视图与 7 阶段事实，且零写库', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'awaiting_user', currentStage: 'S4' })
		for (const create of [undefined, 'false']) {
			const view = await h.ctrl.getBySession('session-1', owner, create)
			expect(view?.id).toBe('chain-1')
			expect(view?.stages.map((s) => s.stageId)).toEqual([...CHAIN_STAGE_IDS])
		}
		expect(h.createChain).not.toHaveBeenCalled()
	})

	it('只读模式保留越权/不存在校验（非 owner 403、会话不存在 404）且零写库', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		await expect(h.ctrl.getBySession('session-1', intruder)).rejects.toThrow('此画布不属于当前账号')
		await expect(h.ctrl.getBySession('session-missing', owner, 'true')).rejects.toThrow('会话不存在')
		expect(h.createChain).not.toHaveBeenCalled()
	})
})

describe('CreationChainController · 影响面预览与显式确认分离（Critical 2）', () => {
	it('preview / 旧 /impact 均零写库，返回 affectedNodeIds 含 S3 两集节点', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		const before = h.stages.map((x) => ({ ...x }))
		const preview = await h.ctrl.previewChainImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(preview.affectedNodeIds).toContain('node-S3-ep1')
		expect(preview.affectedNodeIds).toContain('node-S3-ep2')
		expect(preview.autoRerunStages).toContain('S3')
		expect(h.stages).toEqual(before)
		expect(h.prisma.$transaction).not.toHaveBeenCalled()
		const legacy = await h.ctrl.legacyImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(legacy.autoRerunStages).toEqual(preview.autoRerunStages)
		expect(h.stages).toEqual(before)
		expect(h.prisma.$transaction).not.toHaveBeenCalled()
	})

	it('impact/confirm 才标 stale 并 runner.register；终态拒绝', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		const impact = await h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(impact.affectedStages).toContain('S3')
		expect(h.stages.find((x) => x.stageId === 'S3')?.staleFromStage).toBe('S2')
		expect(h.runner.register).toHaveBeenCalledWith('chain-1')
		h.chains[0]!.state = 'completed'
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner)).rejects.toThrow('chain is terminal')
	})

	it('非 running 态无证据重置被拒绝；awaiting_user 带显式证据可恢复（Minor 15）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'awaiting_user' })
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner)).rejects.toThrow('requires_evidence')
		const impact = await h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2', evidence: 'impact_reconfirmed' }, owner)
		expect(impact.affectedStages).toContain('S3')
		expect(h.chains[0]!.state).toBe('running')
	})

	it('F5：needs_repair 无证据被拒绝（既有判据不得被放宽）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'needs_repair' })
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, owner))
			.rejects.toThrow('chain_state_needs_repair_requires_evidence')
		expect(h.chains[0]!.state).toBe('needs_repair')
	})

	it('F5：needs_repair 带**非法**证据（旧动作 kind）被拒绝 ⇒ chain_reentry_evidence_invalid', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'needs_repair' })
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2', evidence: 'impact_confirm' }, owner))
			.rejects.toThrow('chain_reentry_evidence_invalid')
		expect(h.chains[0]!.state).toBe('needs_repair')
	})

	it('F5：needs_repair 带**合法**前置条件名证据被接受（修复重入路径存在）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'needs_repair' })
		const impact = await h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2', evidence: 'impact_reconfirmed' }, owner)
		expect(impact.affectedStages).toContain('S3')
		expect(h.chains[0]!.state).toBe('running')
	})

	it('越权拒绝：preview / confirm 均比对 session.userId（403 / 404）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		for (const call of [
			() => h.ctrl.previewChainImpact('chain-1', { fromStage: 'S2' }, intruder),
			() => h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2' }, intruder),
		]) {
			await expect(call()).rejects.toThrow('此画布不属于当前账号')
		}
		expect(h.stages.every((x) => x.staleFromStage === null)).toBe(true)
	})
})

describe('CreationChainController · POST /confirm 硬门恢复（Critical 1）', () => {
	it('S4 未经冻结批准 ⇒ 400，批准后才清 stale / running / register', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'awaiting_user', currentStage: 'S4' }, { S4: 'stale' })
		h.stages.find((x) => x.stageId === 'S4')!.staleFromStage = 'S2'
		await expect(h.ctrl.confirmHardStage('chain-1', { stageId: 'S4' }, owner))
			.rejects.toThrow('script_freeze_approval_required')
		h.gate = {
			status: 'answered',
			questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
			answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
		}
		const res = await h.ctrl.confirmHardStage('chain-1', { stageId: 'S4' }, owner)
		expect(res).toEqual({ stageId: 'S4', state: 'running' })
		const s4 = h.stages.find((x) => x.stageId === 'S4')!
		expect(s4.staleFromStage).toBeNull()
		expect(s4.status).toBe('pending')
		expect(h.chains[0]!.state).toBe('running')
		expect(h.runner.register).toHaveBeenCalledWith('chain-1')
	})

	it('S7 设 confirmed=true、清 stale、running 并 register；拒绝非法 stageId 与越权', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h, { state: 'awaiting_user', currentStage: 'S7' }, { S7: 'stale' })
		h.stages.find((x) => x.stageId === 'S7')!.staleFromStage = 'S4'
		h.stages.find((x) => x.stageId === 'S7')!.confirmed = false
		const res = await h.ctrl.confirmHardStage('chain-1', { stageId: 'S7' }, owner)
		expect(res).toEqual({ stageId: 'S7', state: 'running' })
		const s7 = h.stages.find((x) => x.stageId === 'S7')!
		expect(s7.confirmed).toBe(true)
		expect(s7.staleFromStage).toBeNull()
		expect(h.runner.register).toHaveBeenCalledWith('chain-1')
		await expect(h.ctrl.confirmHardStage('chain-1', { stageId: 'S2' }, owner)).rejects.toThrow('stageId must be S4 or S7')
		await expect(h.ctrl.confirmHardStage('chain-1', { stageId: 'S7' }, intruder)).rejects.toThrow('此画布不属于当前账号')
	})
})

/**
 * P3-M3 补全 D16 · **S1 建链即完成**（缺口 B）。
 *
 * ⭐ 判据（代码契约 SSOT + 建链门 + 上位规格 §5.3）：
 *   - 代码契约：`CHAIN_STAGE_OUTPUT_ANCHOR.S1 = 'story_row'` 且 `CHAIN_STAGE_INPUT_ANCHOR.S2 = ['story_row']`
 *     ⇒ **S1 的产出就是 Story 行**（不是画布节点）；
 *   - 建链门已保证「本用户的 Story 归属本 session」⇒ Story 行**必然存在**（就绪判据）；
 *   - 上位规格 §5.3「S1 软门**不进入** `awaiting_user`，仅展示确认卡并继续推进」⇒ S1 不阻断推进。
 * ⇒ 裁决：**建链成功时把 S1 直接标 `done`**（锚点 = 计划契约的 S1 输出锚点；hash = Story 行确定性摘要），
 *   链从 **S2** 开始推进 ⇒ 第一 tick 不再必然撞 `missing_stage_directive`。
 */
describe('P3-M3 补全 D16 · S1 建链即完成（链从 S2 开始推进）', () => {
	it('D16 判据 5：建链后 S1 行 done（锚点 = story_row + hash 非空）+ currentStage = S2，其余 6 阶段仍 pending', async () => {
		const h = makeHarness(
			[{ id: 'session-1', userId: 'owner-1' }],
			[],
			[{ id: 'story-1', sessionId: 'session-1', title: '某剧', synopsis: '一句话梗概', episodeCount: 3 }],
		)
		const view = await h.ctrl.getBySession('session-1', owner, 'true')
		expect(view?.id).toBe('chain-session-1')

		// ① S1 行 = done + 锚点（story_row）+ 非空 hash + confirmed
		const s1 = h.stages.find((x) => x.stageId === 'S1')!
		expect(s1.status).toBe('done')
		expect(s1.artifactNodeId).toBe('story_row')
		expect(s1.artifactHash).toBeTruthy()
		expect(s1.confirmed).toBe(true)
		expect(s1.autoRerunCount).toBe(0)
		expect(s1.staleFromStage).toBeNull()
		expect(s1.detail).toBeNull()
		// ② 链从 S2 开始推进
		expect(h.chains[0]!.currentStage).toBe('S2')
		expect(view?.currentStage).toBe('S2')
		// ③ 其余 6 个阶段仍 pending
		const others = h.stages.filter((x) => x.stageId !== 'S1')
		expect(others).toHaveLength(6)
		expect(others.every((x) => x.status === 'pending')).toBe(true)
		expect(others.every((x) => x.artifactNodeId === null && x.artifactHash === null)).toBe(true)
		// ④ hash = Story 行的确定性摘要（`computeArtifactHash`，⛔ 不新造 hash 算法）
		expect(s1.artifactHash).toBe(h.svc.computeArtifactHash(JSON.stringify({
			title: '某剧',
			synopsis: '一句话梗概',
			episodeCount: 3,
		})))
		// ⑤ 锚点 id **取自计划契约**（shared 常量口径），不是硬编码字面量
		const plan = JSON.parse(h.chains[0]!.planJson) as { stages: Array<{ stageId: string; outputAnchor: string }> }
		expect(plan.stages.find((s) => s.stageId === 'S1')?.outputAnchor).toBe('story_row')
		expect(s1.artifactNodeId).toBe(plan.stages.find((s) => s.stageId === 'S1')?.outputAnchor)
		// ⑥ 同事务（建链与 S1 标记同属一个 $transaction ⇒ 失败一起回滚 ⇒ 零半成品链）
		expect(h.prisma.$transaction).toHaveBeenCalledTimes(1)
		expect(h.createChain).toHaveBeenCalledTimes(1)
		expect(h.createStages).toHaveBeenCalledTimes(1)
	})

	it('D16：S1 锚点不流入用户可见的**影响面**（chainImpact 闭包不含 S1 ⇒ affectedNodeIds 无 story_row）', async () => {
		const h = makeHarness(
			[{ id: 'session-1', userId: 'owner-1' }],
			[],
			[{ id: 'story-1', sessionId: 'session-1', title: '某剧', synopsis: '', episodeCount: 3 }],
		)
		await h.ctrl.getBySession('session-1', owner, 'true')
		// 建链后的阶段事实：S1 done + 锚点 story_row，其余 pending
		for (const stageId of CHAIN_STAGE_IDS) {
			const row = h.stages.find((x) => x.stageId === stageId)!
			if (stageId === 'S1') {
				row.status = 'done'
				row.artifactNodeId = 'story_row'
				row.artifactHash = 'hash-S1'
			}
		}
		// 影响面预览：任何 fromStage 的闭包都**不含 S1** ⇒ affectedNodeIds 绝不含 story_row
		for (const fromStage of ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'] as const) {
			const preview = await h.ctrl.previewChainImpact('chain-session-1', { fromStage }, owner)
			expect(preview.affectedStages, `fromStage=${fromStage} 的影响面闭包不得含 S1`).not.toContain('S1')
			expect(preview.affectedNodeIds, `fromStage=${fromStage} 的影响面节点不得含 story_row`).not.toContain('story_row')
		}
	})
})

describe('CreationChainController · 集内影响面 episode 参数（P2-a，spec 2027-01-01-per-episode-impact-rerun-design.md D1）', () => {
	it('parse 层：episode 形态非法（0 / 负数 / 非整数 / 非数值串）⇒ 400 episode_invalid，service 未触、runner 未 register', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		for (const episode of [0, -1, 1.5, 'abc']) {
			await expect(h.ctrl.previewChainImpact('chain-1', { fromStage: 'S3', episode }, owner))
				.rejects.toThrow('episode_invalid')
		}
		expect(h.runner.register).not.toHaveBeenCalled()
		// episode 缺省（undefined / 空串）⇒ 走整段语义，不报错
		const preview = await h.ctrl.previewChainImpact('chain-1', { fromStage: 'S2' }, owner)
		expect(preview.episodeScoped).toBeUndefined()
	})

	it('episode 打在非逐集阶段（S2）⇒ ChainEpisodeError 映射 400 episode_not_scopable（runner 未 register）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S2', episode: 1 }, owner))
			.rejects.toThrow('episode_not_scopable')
		await expect(h.ctrl.previewChainImpact('chain-1', { fromStage: 'S2', episode: 1 }, owner))
			.rejects.toThrow('episode_not_scopable')
		expect(h.runner.register).not.toHaveBeenCalled()
		expect(h.stages.every((x) => x.staleFromStage === null)).toBe(true)
	})

	it('episode 越界（链无 Story ⇒ episodeCount 0）⇒ 400 episode_out_of_range（runner 未 register）', async () => {
		const h = makeHarness([{ id: 'session-1', userId: 'owner-1' }])
		seedChain(h)
		await expect(h.ctrl.previewChainImpact('chain-1', { fromStage: 'S3', episode: 2 }, owner))
			.rejects.toThrow('episode_out_of_range')
		await expect(h.ctrl.confirmChainImpact('chain-1', { fromStage: 'S4', episode: 1 }, owner))
			.rejects.toThrow('episode_out_of_range')
		expect(h.runner.register).not.toHaveBeenCalled()
	})
})
