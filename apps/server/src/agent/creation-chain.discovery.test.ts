import { describe, expect, it, vi } from 'vitest'
import {
	CHAIN_LENGTH_PROFILES,
	CHAIN_STAGE_IDS,
	serializeStoryboardScriptToTable,
	validateChainPlan,
	type ChainPlan,
	type ChainStageId,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CHAIN_STALL_GRACE_MS, CreationChainService } from './creation-chain.service'
import { computeScriptFreezeHash, computeScriptFreezeManifestHash, ScriptFreezeProjectionService } from './script-freeze-projection.service'

/**
 * P3-M3 画布发现路径集成单测（AC-7 / AC-11 / AC-12 / D11 / D14 / C12–C16）。
 *
 * 覆盖点：
 * - 发现 ⇒ 阶段标 `done` + 锚点（`artifactNodeId` / `artifactNodeIds`）+ `artifactHash` 与既有口径一致；
 * - 旧形态（`EP01 归来 · 声纹追凶`）⇒ `needs_repair` + reason **精确**；
 * - S3 / S4 发现数 ≠ `Story.episodeCount`（>1 时）⇒ `needs_repair` + reason **精确**；
 * - S5 缺 `data.storyboard` ⇒ `needs_repair` + `missing_storyboard_anchor`；
 * - 发现路径**零画布写**（治理通道 outcome = `skipped_no_ops` + `session.canvasData` 未更新）；
 * - 既有 directive 路径**行为零变化**（回归红线）。
 */

// 治理通道 outcome 记录器：证明「发现路径」经 `transactGovernedCanvasOps` 的 build 回调
// 取快照后返回 null ⇒ outcome = `skipped_no_ops` ⇒ **零画布写**。
const { canvasOpOutcomes } = vi.hoisted(() => ({ canvasOpOutcomes: [] as string[] }))

vi.mock('../sessions/canvas-op-write', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../sessions/canvas-op-write')>()
	return {
		...actual,
		transactGovernedCanvasOps: async (...args: Parameters<typeof actual.transactGovernedCanvasOps>) => {
			const outcome = await actual.transactGovernedCanvasOps(...args)
			canvasOpOutcomes.push(outcome.outcome)
			return outcome
		},
	}
})

const OUTPUT_ANCHOR: Record<ChainStageId, ChainPlan['stages'][number]['outputAnchor']> = {
	S1: 'story_row', S2: 'outline_text', S3: 'episode_synopsis_text', S4: 'script_text_frozen',
	S5: 'storyboard_table', S6: 'delivery_plan', S7: 'degrade_delivery',
}

const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId, idx) => ({
		stageId,
		inputAnchor: idx === 0 ? ['brief'] : [OUTPUT_ANCHOR[CHAIN_STAGE_IDS[idx - 1]!]],
		outputAnchor: OUTPUT_ANCHOR[stageId],
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: idx === 0 ? [] : [CHAIN_STAGE_IDS[idx - 1]!],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
	length: CHAIN_LENGTH_PROFILES.drama_short,
}

const HEADER = '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|'
const TABLE = [
	HEADER,
	SEP,
	'| V01·S01 | [0-3s] 车厢全景推近 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
	'| V01·S02 | [0-4s] 手机滑落 | MS | 平视 | 主体 | static | 4s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
].join('\n')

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
	chain: {
		id: string
		sessionId: string
		storyId: string | null
		format: string
		planJson: string
		planDigest: string
		state: string
		currentStage: string
		/** 链级最后变更时刻（Prisma `DateTime`）＝**等待超时的计时基准**（零新字段：既有列）。 */
		updatedAt: Date
	}
	stages: FakeStage[]
	gate: { status: string; questionsJson: string | null; answerJson: string | null } | null
	/** 活性判活用：未过期的 ask_user 活门（status='pending'）。 */
	pendingGate: { status: string; expiresAt: Date; updatedAt: Date } | null
	lastEventAtMs: number | null
	sessionUpdatedAtMs: number
	story: { id: string; sessionId: string | null; title: string; episodeCount: number; contentHash: string | null; lockedVersion: number | null; lockedAt?: Date | null } | null
	canvas: { nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>; edges: unknown[] }
	stagedActions: string | null
	sessionUpdates: number
}

function makeFakePrisma(s: FakeState) {
	const tx = {
		creationChain: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
				s.chain.id === where.id ? { ...s.chain } : null),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
				Object.assign(s.chain, data)
				// 模拟 Prisma `@updatedAt`：链行每次写入都会刷新 `updatedAt`
				// ⇒ 等待超时的计时基准在「链状态变化 / 阶段完成」时重置。
				s.chain.updatedAt = new Date()
				return { ...s.chain }
			}),
		},
		creationChainStage: {
			findMany: vi.fn(async ({ where }: { where: { chainId: string } }) =>
				s.stages.filter((x) => x.chainId === where.chainId).map((x) => ({ ...x }))),
			updateMany: vi.fn(async ({ where, data }: { where: { chainId: string; stageId: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.chainId === where.chainId && x.stageId === where.stageId)
				if (row) Object.assign(row, data)
				return { count: row ? 1 : 0 }
			}),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.id === where.id)
				if (row) Object.assign(row, data)
				return row ? { ...row } : null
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
		},
		pendingInterruption: {
			findFirst: vi.fn(async ({ where }: { where?: { status?: string } } = {}) =>
				where?.status === 'pending' ? (s.pendingGate ? { ...s.pendingGate } : null)
					: (s.gate ? { ...s.gate } : null)),
			findMany: vi.fn(async () => (s.gate ? [{ ...s.gate }] : [])),
		},
		agentEvent: {
			findFirst: vi.fn(async () =>
				s.lastEventAtMs === null ? null : { ts: new Date(s.lastEventAtMs), createdAt: new Date(s.lastEventAtMs) }),
		},
		story: {
			findFirst: vi.fn(async () => (s.story ? { ...s.story } : null)),
			findUnique: vi.fn(async () => (s.story ? { ...s.story } : null)),
			update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
				if (s.story) Object.assign(s.story, data)
				return { ...s.story }
			}),
		},
		session: {
			findUnique: vi.fn(async () => ({
				id: s.chain.sessionId,
				userId: 'owner-1',
				canvasData: JSON.stringify(s.canvas),
				stagedActions: s.stagedActions,
				updatedAt: new Date(s.sessionUpdatedAtMs),
			})),
			update: vi.fn(async ({ data }: { data: { canvasData?: string } }) => {
				s.sessionUpdates += 1
				if (data.canvasData) s.canvas = JSON.parse(data.canvasData)
				return { id: s.chain.sessionId }
			}),
		},
	}
	const prisma = {
		...tx,
		$transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
	}
	return { prisma, tx }
}

function textNode(id: string, data: Record<string, unknown>, type = 'text') {
	return { id, type, position: { x: 0, y: 0 }, data }
}

/** 已完成到某阶段之前（该阶段自身 pending ⇒ 成为本 tick 的目标阶段）。 */
function doneThrough(stage: ChainStageId): Partial<Record<ChainStageId, string>> {
	const out: Partial<Record<ChainStageId, string>> = {}
	for (const id of CHAIN_STAGE_IDS) {
		if (CHAIN_STAGE_IDS.indexOf(id) < CHAIN_STAGE_IDS.indexOf(stage)) out[id] = 'done'
	}
	return out
}

function makeState(opts: {
	stageStatus?: Partial<Record<ChainStageId, string>>
	episodeCount?: number
	gate?: FakeState['gate']
	nodes?: FakeState['canvas']['nodes']
	/** 链级最后变更时刻（epoch ms，仅存量兼容；判活已改用活性事实）。 */
	chainUpdatedAtMs?: number
	pendingGate?: FakeState['pendingGate']
	lastEventAtMs?: number | null
	sessionUpdatedAtMs?: number
	story?: Partial<FakeState['story']>
} = {}): FakeState {
	const s: FakeState = {
		chain: {
			id: 'chain-1',
			sessionId: 'session-1',
			storyId: 'story-1',
			format: 'drama_short',
			planJson: JSON.stringify(plan),
			planDigest: chainPlanDigest(plan),
			state: 'running',
			currentStage: 'S1',
			updatedAt: new Date(opts.chainUpdatedAtMs ?? Date.now()),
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
		pendingGate: opts.pendingGate ?? null,
		lastEventAtMs: opts.lastEventAtMs ?? Date.now(),
		sessionUpdatedAtMs: opts.sessionUpdatedAtMs ?? Date.now(),
		story: {
			id: 'story-1',
			sessionId: 'session-1',
			title: '某剧',
			episodeCount: opts.episodeCount ?? 1,
			contentHash: null,
			lockedVersion: null,
			...opts.story,
		},
		canvas: { nodes: opts.nodes ?? [], edges: [] },
		stagedActions: null,
		sessionUpdates: 0,
	}
	return s
}

/** S3 的两集梗概节点（画布节点顺序 = EP01 → EP02）。 */
const EPISODE_NODES = [
	textNode('node-ep01-syn', { title: 'EP01 梗概 · 某剧', prompt: 'EP01 梗概 · 某剧', content: 'EP01 梗概正文' }),
	textNode('node-ep02-syn', { title: 'EP02 梗概 · 某剧', prompt: 'EP02 梗概 · 某剧', content: 'EP02 梗概正文' }),
]

/**
 * P3-M3 补全 · D15「等待语义」判据（缺口 A）。
 *
 * ⭐ 核心语义：产物**尚未沉淀** ⇒ **等待**（链保持 `running` + 阶段保持 `pending` +
 * `currentStage` 不变 ⇒ 返回 `noop` ⇒ **零状态改动**），**不是** `needs_repair`；
 * 只有**真异常**（有 directive 但不完整 / S6·S7 无执行器 / 旧形态 / 集数不符 /
 * S5 缺机检输入 / 快照不可用）才判死。
 *
 * ⚠️ 本 describe 排在既有发现用例**之前**（变异台架纪律）：
 *   M-P（把「发现不到 ⇒ 等待」改回「发现不到 ⇒ repair」）必须**首个**红在本块的判据 1；
 *   M-R（把「有 directive 但不完整 ⇒ repair」改成「也等待」）必须**首个**红在本块的判据 3b。
 */
describe('P3-M3 补全 D15 · 等待语义（产物未沉淀 ⇒ 等待，不判死）', () => {
	it('D15 判据 1：S2 画布上没有大纲节点 ⇒ 等待（链仍 running / S2 仍 pending / currentStage 不变 / 零 needs_repair）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		const decision = await svc.tick('chain-1')
		// ① 决策是 noop（**不是** repair / handoff）
		expect(decision).toMatchObject({ kind: 'noop' })
		// ② 链状态**零改动**：仍 running、currentStage 不变
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S2')
		// ③ 阶段仍 pending（**未被判死**），且没有任何产物锚点
		const s2 = s.stages.find((x) => x.stageId === 'S2')!
		expect(s2.status).toBe('pending')
		expect(s2.artifactNodeId).toBeNull()
		expect(s2.artifactHash).toBeNull()
		// ④ ⭐ 断言**没有**把链改成 needs_repair（判据打在缺陷真实发生的写点上）
		expect(prisma.creationChain.update).not.toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ state: 'needs_repair' }) }),
		)
		// ⑤ 零画布写（等待态绝不落画布）
		expect(s.sessionUpdates).toBe(0)
	})

	it('D15 判据 2：等待态下放入合规大纲节点 ⇒ 再 tick ⇒ S2 标 done（锚点 + hash 正确）且链推进到 S3', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		// ① 第一次 tick：画布上还没有大纲 ⇒ 等待（链仍 running / S2 仍 pending）
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('pending')

		// ② 用户在真实对话里把大纲产出到画布上（**真实节点**，不是模型自报）
		s.canvas.nodes.push(textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' }))

		// ③ 第二次 tick：发现路径发现 ⇒ S2 标 done ⇒ 链推进到 S3
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S2')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-outline')
		expect(row.artifactHash).toBe(svc.computeArtifactHash('大纲正文'))
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S3')
	})

	it('D15 判据 3a：S6 / S7 无 directive ⇒ 仍 needs_repair + reason 精确 missing_stage_directive（真缺执行器 ⇒ 判死）', async () => {
		// S6（可由 S5 确定性编译产出 ⇒ 不需画布发现 ⇒ 无 directive = 真缺执行器）
		{
			const s = makeState({ stageStatus: doneThrough('S6') })
			s.chain.currentStage = 'S6'
			const { prisma } = makeFakePrisma(s)
			const svc = new CreationChainService(prisma as never)
			const decision = await svc.tick('chain-1')
			expect(decision).toMatchObject({ kind: 'repair', stageId: 'S6', reason: 'missing_stage_directive' })
			expect(s.chain.state).toBe('needs_repair')
		}
		// S7（由 S6 计划 + 执行器产出 ⇒ 不需画布发现 ⇒ 无 directive = 真缺执行器）
		{
			const s = makeState({ stageStatus: doneThrough('S7') })
			s.chain.currentStage = 'S7'
			// S7 是硬门②：必须已确认才会被派发（否则是 handoff，不是本判据）
			s.stages.find((x) => x.stageId === 'S7')!.confirmed = true
			const { prisma } = makeFakePrisma(s)
			const svc = new CreationChainService(prisma as never)
			const decision = await svc.tick('chain-1')
			expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_stage_directive' })
			expect(s.chain.state).toBe('needs_repair')
		}
	})

	it('D15 判据 3b：有 directive 但内容不完整 ⇒ 仍 needs_repair + reason 精确 missing_stage_directive（真异常不放过）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// directive **存在**但没有 content ⇒ `resolveDirectiveTargets` 为空 ⇒ 真异常 ⇒ 判死（**不是**等待）
		svc.setStageDirective('chain-1', 'S2', { nodeId: 'node-S2' })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'missing_stage_directive' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).not.toBe('done')
	})
})

describe('P3-M3 画布发现路径（只核验、不代写）', () => {
	it('AC-7：发现 ⇒ 阶段标 done，锚点与 artifactHash 与既有口径一致（多节点按 nodeId 排序）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: EPISODE_NODES })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S3' })

		const row = s.stages.find((x) => x.stageId === 'S3')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBeNull()
		expect(JSON.parse(row.artifactNodeIds!)).toEqual(['node-ep01-syn', 'node-ep02-syn'])
		const expectedHash = svc.computeArtifactHash(JSON.stringify([
			['node-ep01-syn', 'EP01 梗概正文'],
			['node-ep02-syn', 'EP02 梗概正文'],
		]))
		expect(row.artifactHash).toBe(expectedHash)
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S4')
	})

	it('AC-7：多节点阶段的 artifactHash 按 nodeId 排序（与既有写路径口径逐字一致）', async () => {
		// 画布节点顺序与 nodeId 排序**相反** ⇒ hash 必须仍是排序后的确定性摘要。
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 2,
			nodes: [...EPISODE_NODES].reverse(),
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S3')!
		expect(row.status).toBe('done')
		expect(row.artifactHash).toBe(svc.computeArtifactHash(JSON.stringify([
			['node-ep01-syn', 'EP01 梗概正文'],
			['node-ep02-syn', 'EP02 梗概正文'],
		])))
	})

	it('AC-7：单节点阶段（S2）的发现 ⇒ artifactNodeId + 单节点 hash', async () => {
		const s = makeState({
			stageStatus: doneThrough('S2'),
			nodes: [textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S2')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-outline')
		expect(row.artifactNodeIds).toBeNull()
		expect(row.artifactHash).toBe(svc.computeArtifactHash('大纲正文'))
	})

	it('D11：双字段容错 —— title 被改写但 prompt 命中 ⇒ 仍算命中（服务端同口径）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 1,
			nodes: [textNode('node-rewritten', { title: '随手改的标题', prompt: 'EP01 梗概 · 某剧', content: 'EP01 梗概正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S3')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-rewritten')
	})

	it('AC-12：旧形态分集标题 ⇒ needs_repair + reason 精确（stage_artifact_legacy_ep_title），且不被当成 S3 产物', async () => {
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 1,
			nodes: [textNode('node-legacy', { title: 'EP01 归来 · 声纹追凶', content: '第一集正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'stage_artifact_legacy_ep_title' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).not.toBe('done')
		expect(s.stages.find((x) => x.stageId === 'S3')?.artifactNodeId).toBeNull()
	})

	it('AC-1（2027-01-01 翻转）：S3 只有 EP01（N=3）⇒ 逐集进行中 running（**不是** episode_count_mismatch）', async () => {
		// 旧判据「发现数 ≠ episodeCount ⇒ needs_repair」在逐集流水线下是假错：EP01 一写完就会被判死
		// （且 episode_count_mismatch 不在自愈闭集 ⇒ 永久卡死）。新语义见规格 D2/D3。
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 3, nodes: EPISODE_NODES })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		const row = s.stages.find((x) => x.stageId === 'S3')!
		expect(row.status).toBe('running')
		expect(row.detail).toBeNull()
		// 集号未齐 ⇒ 不写产物锚点（不能把半套梗概当 done）
		expect(row.artifactNodeId).toBeNull()
		expect(row.artifactHash).toBeNull()
	})

	it('AC-7 / AC-11：episodeCount ≤ 1（Prisma default）⇒ 不核验集数（不判假红）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 1, nodes: EPISODE_NODES })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).toBe('done')
	})

	it('C15：S5 缺 data.storyboard ⇒ needs_repair + missing_storyboard_anchor（不猜、不补）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			nodes: [textNode('node-sb', { title: '分镜脚本完整版本', manifestKey: 'storyboard_script', content: TABLE })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'missing_storyboard_anchor' })
		expect(s.stages.find((x) => x.stageId === 'S5')?.status).not.toBe('done')
	})

	it('C15：S5 机检输入从画布回读（data.storyboard）⇒ 发现路径也能把 S5 标 done', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			nodes: [
				textNode('asset-s01', { shotId: 'S01' }, 'image'),
				textNode('node-sb', {
					title: '分镜脚本完整版本',
					manifestKey: 'storyboard_script',
					content: TABLE,
					storyboard: { table: TABLE, modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { 'V01·S01': 'asset-s01' } },
				}),
			],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S5')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-sb')
		expect(row.artifactHash).toBe(svc.computeArtifactHash(TABLE))
	})

	it('C16：发现路径零画布写（治理通道 outcome=skipped_no_ops + session.canvasData 未更新 + 节点正文未改）', async () => {
		canvasOpOutcomes.length = 0
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: EPISODE_NODES })
		const canvasBefore = JSON.stringify(s.canvas)
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).toBe('done')
		// ① 治理通道 outcome = skipped_no_ops（build 返回 null ⇒ 零 op）
		expect(canvasOpOutcomes).toContain('skipped_no_ops')
		expect(canvasOpOutcomes).not.toContain('applied')
		// ② session.canvasData 未被写（session.update 零调用）
		expect(s.sessionUpdates).toBe(0)
		expect(prisma.session.update).not.toHaveBeenCalled()
		// ③ 画布快照逐字节未变（节点正文一字未改）
		expect(JSON.stringify(s.canvas)).toBe(canvasBefore)
	})

	it('回归红线：既有 directive 路径行为零变化（写路径照旧落画布，发现规则不介入）', async () => {
		canvasOpOutcomes.length = 0
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 1,
			// 画布上同时存在旧形态分集节点：directive 路径必须照旧（发现规则不得介入写路径）
			nodes: [textNode('node-legacy', { title: 'EP01 归来 · 声纹追凶', content: '旧形态正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S3', { nodeId: 'node-S3-directive', content: 'S3 梗概正文' })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S3' })
		const row = s.stages.find((x) => x.stageId === 'S3')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-S3-directive')
		expect(row.artifactHash).toBe(svc.computeArtifactHash('S3 梗概正文'))
		// 写路径照旧落画布（outcome=applied）⇒ 发现路径未接管
		expect(canvasOpOutcomes).toContain('applied')
		expect(s.sessionUpdates).toBe(1)
		expect(s.canvas.nodes.find((n) => n.id === 'node-S3-directive')?.data.content).toBe('S3 梗概正文')
	})

	it('硬门：S4 冻结未批准 ⇒ 发现路径不得把 S4 标 done（交回 script_freeze_required）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			nodes: [textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', content: 'EP01 剧本正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S4', reason: 'script_freeze_required' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
	})

	it('发现不是重跑：发现路径绝不推进 autoRerunCount', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: EPISODE_NODES })
		s.stages.find((x) => x.stageId === 'S3')!.autoRerunCount = 2
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		expect(s.stages.find((x) => x.stageId === 'S3')?.autoRerunCount).toBe(2)
	})

	it('发现不是重跑：stale 触发的 autoRerun 走发现路径时，autoRerunCount 保持不变（写路径会 +1）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: EPISODE_NODES })
		const s3 = s.stages.find((x) => x.stageId === 'S3')!
		s3.status = 'stale'
		s3.staleFromStage = 'S2'
		s3.autoRerunCount = 1
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'autoRerun', stageId: 'S3' })
		expect(s3.status).toBe('done')
		expect(s3.autoRerunCount).toBe(1)
	})

	it('D15：画布上无产物 ⇒ 等待（不再判死；链仍 running / S2 仍 pending / 零画布写）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('pending')
		expect(s.sessionUpdates).toBe(0)
	})

	it('计划与事实自洽：compilePlan 产出的计划仍可被 validateChainPlan 通过（禁改 M2 契约）', () => {
		const svc = new CreationChainService({} as never)
		expect(validateChainPlan(svc.compilePlan('drama_short')).ok).toBe(true)
		expect(Object.keys(svc.compilePlan('drama_short'))).not.toContain('episodeCount')
	})
})

/**
 * P3-M3 补全 D15 · 真异常**仍判死**（等待语义不得把它们一起放过）。
 *
 * ⚠️ 本 describe 排在既有发现用例**之后**、修复波用例**之前**（变异台架纪律）：
 *   M-K（旧形态误分类）/ M-L（集数核验被去掉）的目标红点用例在**本块之前** ⇒
 *   本块的用例在对应变异下**允许**变红（但不得抢先成为首个红点）。
 */
describe('P3-M3 补全 D15 · 真异常仍 repair（等待语义不得把它们一起放过）', () => {
	it('D15 判据 4a：旧形态分集标题 ⇒ 仍 needs_repair（不是等待）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 1,
			nodes: [textNode('node-legacy', { title: 'EP01 归来 · 声纹追凶', content: '第一集正文' })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'stage_artifact_legacy_ep_title' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).not.toBe('done')
	})

	it('D15 判据 4b（2027-01-01 改为真异常）：S3 集号重号（两个 EP01 节点）⇒ 仍 needs_repair（不是等待/进行中）', async () => {
		// 旧判据用「发现数 ≠ episodeCount」当异常；逐集后那只是 `partial`（进行中）。
		// 真异常改由集号集合的 `invalid` 判：重号 / 断号 / 超 N（规格 D2）。
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 3,
			nodes: [
				textNode('node-ep01-a', { title: 'EP01 梗概 · 某剧', content: 'EP01 梗概正文 A' }),
				textNode('node-ep01-b', { title: 'EP01 梗概 · 某剧', content: 'EP01 梗概正文 B' }),
			],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'episode_duplicate' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).not.toBe('done')
	})

	it('D15 判据 4c：S5 缺 data.storyboard ⇒ 仍 needs_repair + missing_storyboard_anchor（不是等待）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			nodes: [textNode('node-sb', { title: '分镜脚本完整版本', manifestKey: 'storyboard_script', content: TABLE })],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'missing_storyboard_anchor' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S5')?.status).not.toBe('done')
	})
})

/**
 * P3-M3 修复波：发现路径 S4 冻结投影（F-1）+ reason 精确化（F-2 / F-3）。
 *
 * ⭐ 核心不变量（**写路径既有口径**，发现路径必须逐字一致）：
 *   「**S4 标 done ⇒ `Story.contentHash` 非 null**」
 *   —— 写路径在事务内调 `projectOnTextWrite`，false 即抛错回滚；
 *      发现路径此前**完全不投影** ⇒ 链说「已冻结」而 Story 实际未锁 ⇒ 硬门语义失效。
 */
describe('P3-M3 修复波：发现路径 S4 冻结投影 + reason 精确化', () => {
	/** 已批准的剧本冻结门（`isScriptFreezeApproved` 真值形态）。 */
	const APPROVED_GATE = {
		status: 'answered',
		questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
		answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
	}
	/** S4 产物节点（画布真实节点，标题符合 `EP(\d{2}) 剧本 · <剧名>`）。 */
	const SCRIPT_NODE = () => textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', content: 'EP01 剧本正文' })

	it('F-1：Story 已由写路径锁定且指纹一致 ⇒ S4 标 done，发现路径零重复投影、零画布写', async () => {
		canvasOpOutcomes.length = 0
		const content = 'EP01 剧本正文'
		const s = makeState({
			stageStatus: doneThrough('S4'),
			gate: APPROVED_GATE,
			nodes: [SCRIPT_NODE()],
			story: { contentHash: computeScriptFreezeHash(content), lockedVersion: 1 },
		})
		const { prisma } = makeFakePrisma(s)
		const projection = new ScriptFreezeProjectionService(prisma as never)
		const spy = vi.spyOn(projection, 'projectOnTextWrite')
		const svc = new CreationChainService(prisma as never, {}, projection)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		// ① ⭐ 单一写者：发现路径绝不重新投影（原缺陷 C9 必红点）
		expect(spy).not.toHaveBeenCalled()
		expect(prisma.story.update).not.toHaveBeenCalled()
		// ② S4 标 done
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		// ③ 零画布写
		expect(s.sessionUpdates).toBe(0)
		expect(prisma.session.update).not.toHaveBeenCalled()
		expect(canvasOpOutcomes).toContain('skipped_no_ops')
		expect(canvasOpOutcomes).not.toContain('applied')
	})

	it('F-2：指纹不符（旧口径 v1 存量）⇒ script_modified_after_freeze（阶段事实零写）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			gate: APPROVED_GATE,
			nodes: [SCRIPT_NODE()],
			story: { contentHash: computeScriptFreezeHash('被改过的正文'), lockedVersion: 1 },
		})
		const { prisma, tx } = makeFakePrisma(s)
		const projection = new ScriptFreezeProjectionService(prisma as never)
		const spy = vi.spyOn(projection, 'projectOnTextWrite')
		const svc = new CreationChainService(prisma as never, {}, projection)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S4', reason: 'script_modified_after_freeze' })
		expect(spy).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
		expect(s.stages.find((x) => x.stageId === 'S4')?.detail).toBe('script_modified_after_freeze')
		expect(s.chain.state).toBe('needs_repair')
		expect(tx.creationChainStage.upsert).not.toHaveBeenCalled()
		expect(s.sessionUpdates).toBe(0)
	})

	it('AC-4（2027-01-01）：已批准但指纹未落 ⇒ running + script_finalize_pending（等待，不判 repair）', async () => {
		// 旧判据「未冻结 ⇒ repair(script_not_frozen)」在逐集流水线下会把「批准→确认→定稿写入」
		// 之间的每个 tick 抖成 needs_repair（F-5）。新语义：等待定稿写入，指纹落了下一 tick 即 done。
		const s = makeState({
			stageStatus: doneThrough('S4'),
			gate: APPROVED_GATE,
			nodes: [SCRIPT_NODE()],
			story: { contentHash: null, lockedVersion: null },
		})
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		const row = s.stages.find((x) => x.stageId === 'S4')!
		expect(row.status).toBe('running')
		expect(row.detail).toBe('script_finalize_pending')
		expect(s.chain.state).toBe('running')
		expect(tx.creationChainStage.upsert).not.toHaveBeenCalled()
		expect(s.sessionUpdates).toBe(0)

		// 定稿写入（写路径投影 v2 清单摘要）后：下一 tick 核验通过 ⇒ S4 done
		s.story!.contentHash = computeScriptFreezeManifestHash([{ episode: 1, content: 'EP01 剧本正文' }])
		s.story!.lockedVersion = 2
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		expect(s.stages.find((x) => x.stageId === 'S4')?.detail).toBeNull()
	})

	it('F-1：非 S4 阶段（S2 / S3 / S5）的发现路径零投影调用（冻结投影只属 S4 硬门）', async () => {
		// S2
		{
			const s = makeState({
				stageStatus: doneThrough('S2'),
				nodes: [textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' })],
			})
			const { prisma } = makeFakePrisma(s)
			const projection = new ScriptFreezeProjectionService(prisma as never)
			const spy = vi.spyOn(projection, 'projectOnTextWrite')
			const svc = new CreationChainService(prisma as never, {}, projection)
			await svc.tick('chain-1')
			expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('done')
			expect(spy).not.toHaveBeenCalled()
		}
		// S3
		{
			const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: EPISODE_NODES })
			const { prisma } = makeFakePrisma(s)
			const projection = new ScriptFreezeProjectionService(prisma as never)
			const spy = vi.spyOn(projection, 'projectOnTextWrite')
			const svc = new CreationChainService(prisma as never, {}, projection)
			await svc.tick('chain-1')
			expect(s.stages.find((x) => x.stageId === 'S3')?.status).toBe('done')
			expect(spy).not.toHaveBeenCalled()
		}
		// S5
		{
			const s = makeState({
				stageStatus: doneThrough('S5'),
				nodes: [
					textNode('asset-s01', { shotId: 'S01' }, 'image'),
					textNode('node-sb', {
						title: '分镜脚本完整版本',
						manifestKey: 'storyboard_script',
						content: TABLE,
						storyboard: { table: TABLE, modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { 'V01·S01': 'asset-s01' } },
					}),
				],
			})
			const { prisma } = makeFakePrisma(s)
			const projection = new ScriptFreezeProjectionService(prisma as never)
			const spy = vi.spyOn(projection, 'projectOnTextWrite')
			const svc = new CreationChainService(prisma as never, {}, projection)
			await svc.tick('chain-1')
			expect(s.stages.find((x) => x.stageId === 'S5')?.status).toBe('done')
			expect(spy).not.toHaveBeenCalled()
		}
	})

	it('F-3：stagedActions 在场（治理通道退让）⇒ reason 精确 canvas_snapshot_unavailable（与「画布无产物」可区分）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S2'),
			nodes: [textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' })],
		})
		s.stagedActions = '[{"type":"add_node"}]'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S2', reason: 'canvas_snapshot_unavailable' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.sessionUpdates).toBe(0)
	})

	it('F-3 回归红线：画布上确实没有产物 ⇒ 等待（与 canvas_snapshot_unavailable 的判死可区分）', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(s.sessionUpdates).toBe(0)
	})
})

/**
 * ⭐ 2026-12-29 用户裁决：**活性判活 + 可逆停滞**（废止 30 分钟墙钟判死，spec §4.2）。
 * 判据打在「发现不到产物」这条真实路径：活门/最近活动 ⇒ 等待；10 分钟无变化 ⇒ 交回用户；
 * 产物随后到位 ⇒ 下一 tick 自愈标 done（无需 impact/confirm 重入执行器死路）。
 */
describe('活性判活与可逆停滞（2026-12-29 裁决）', () => {
	it('活性判据 1：无活门 + 10 分钟无变化 ⇒ 交回 awaiting_user + stage_artifact_stalled（非判死）', async () => {
		const now = Date.now()
		const s = makeState({
			stageStatus: doneThrough('S2'),
			lastEventAtMs: now - 11 * 60 * 1000,
			sessionUpdatedAtMs: now - 11 * 60 * 1000,
		})
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S2', reason: 'stage_artifact_stalled' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(s.stages.find((x) => x.stageId === 'S2')?.detail).toBe('stage_artifact_stalled')
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('pending')
		expect(s.sessionUpdates).toBe(0)
	})

	it('活性判据 2：活门在场（agent 在等用户）⇒ 等待 noop，零状态改动', async () => {
		const now = Date.now()
		const s = makeState({
			stageStatus: doneThrough('S2'),
			lastEventAtMs: now - 60 * 60 * 1000,
			sessionUpdatedAtMs: now - 60 * 60 * 1000,
			pendingGate: { status: 'pending', expiresAt: new Date(now + 60 * 1000), updatedAt: new Date(now - 11 * 60 * 1000) },
		})
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const before = s.chain.updatedAt.getTime()

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(s.chain.updatedAt.getTime()).toBe(before)
		expect(s.sessionUpdates).toBe(0)
	})

	it('活性判据 3（边界）：恰好等于 10 分钟宽限 ⇒ 不判停滞（严格 >；时钟由调用方注入）', async () => {
		const now = Date.now()
		const at = now - CHAIN_STALL_GRACE_MS
		const s = makeState({ stageStatus: doneThrough('S2'), lastEventAtMs: at, sessionUpdatedAtMs: at })
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		expect(await svc.tick('chain-1', { nowMs: at + CHAIN_STALL_GRACE_MS })).toMatchObject({ kind: 'noop' })
		expect(s.chain.state).toBe('running')
		expect(await svc.tick('chain-1', { nowMs: at + CHAIN_STALL_GRACE_MS + 1 }))
			.toMatchObject({ kind: 'handoff', reason: 'stage_artifact_stalled' })
	})

	it('活性判据 4（端到端自愈）：停滞交回后产物到位 ⇒ 下一 tick 自动标 done + 链回 running（无需重入端点）', async () => {
		const now = Date.now()
		const s = makeState({
			stageStatus: doneThrough('S2'),
			lastEventAtMs: now - 11 * 60 * 1000,
			sessionUpdatedAtMs: now - 11 * 60 * 1000,
		})
		s.chain.currentStage = 'S2'
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'handoff', reason: 'stage_artifact_stalled' })
		expect(s.chain.state).toBe('awaiting_user')

		s.canvas.nodes.push(textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' }))
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
		const row = s.stages.find((x) => x.stageId === 'S2')!
		expect(row.status).toBe('done')
		expect(row.artifactNodeId).toBe('node-outline')
		expect(row.artifactHash).toBe(svc.computeArtifactHash('大纲正文'))
		expect(s.chain.currentStage).toBe('S3')
		expect(s.chain.state).toBe('running')
	})

	it('活性判据 5（存量兼容）：旧链 needs_repair + stage_artifact_timeout 且产物到位 ⇒ 自愈', async () => {
		const s = makeState({ stageStatus: doneThrough('S2') })
		s.chain.state = 'needs_repair'
		s.chain.currentStage = 'S2'
		s.stages.find((x) => x.stageId === 'S2')!.detail = 'stage_artifact_timeout'
		s.canvas.nodes.push(textNode('node-outline', { title: '全剧大纲 · 某剧', content: '大纲正文' }))
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S2' })
		expect(s.stages.find((x) => x.stageId === 'S2')?.status).toBe('done')
		expect(s.chain.state).toBe('running')
	})
})

/**
 * ⭐ 2027-01-01 逐集剧本流水线（spec `docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`
 * D1–D6 / AC-1/2/3/5/8）：发现路径的逐集语义。
 *
 * 核心不变量：
 * - 集号 `partial`（连续但未齐）= **进行中**（阶段/链 running，非 needs_repair，不写锚点）；
 * - 集号 `invalid`（重号 / 断号 / 超 N）= 真失败（repair，不进自愈闭集）；
 * - S4 冻结闸 = **完成闸**：集号 complete 才征确认（`script_freeze_required`）；
 * - 冻结 v2 清单摘要：改任意一集 ⇒ `script_modified_after_freeze`；
 * - partial 期间二次 tick 幂等（不写库、不刷 updatedAt）。
 */
describe('逐集剧本流水线（per-episode）：集号判定 / S4 完成闸 / v2 清单摘要', () => {
	const synNode = (ep: number, body = `EP0${ep} 梗概正文`) =>
		textNode(`node-ep0${ep}-syn`, { title: `EP0${ep} 梗概 · 某剧`, content: body })
	const scriptNode = (ep: number, body = `EP0${ep} 剧本正文`) =>
		textNode(`node-ep0${ep}-script`, { title: `EP0${ep} 剧本 · 某剧`, content: body })
	const APPROVED_GATE = {
		status: 'answered',
		questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
		answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
	}

	it('AC-1：S3 逐集累计 —— EP01 到位 running，EP02 到位后同 tick 标 done（一集一节点全集入锚）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: [synNode(1)] })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		const first = s.stages.find((x) => x.stageId === 'S3')!
		expect(first.status).toBe('running')
		expect(first.artifactNodeId).toBeNull()
		expect(s.chain.state).toBe('running')

		s.canvas.nodes.push(synNode(2))
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S3' })
		const done = s.stages.find((x) => x.stageId === 'S3')!
		expect(done.status).toBe('done')
		expect(JSON.parse(done.artifactNodeIds as string)).toEqual(['node-ep01-syn', 'node-ep02-syn'])
		expect(s.chain.currentStage).toBe('S4')
	})

	it('AC-2：集号断号（EP01 + EP03，缺 EP02）⇒ needs_repair + episode_sequence_gap', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 3, nodes: [synNode(1), synNode(3)] })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'episode_sequence_gap' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).not.toBe('done')
	})

	it('AC-2：EP05 当 N=2 ⇒ needs_repair + episode_exceeds_expected（不被缺口抢答）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 2, nodes: [synNode(1), synNode(5)] })
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S3', reason: 'episode_exceeds_expected' })
		expect(s.chain.state).toBe('needs_repair')
	})

	it('AC-3：S4 草稿只到 EP01（N=2）⇒ 不弹 script_freeze_required、不 done（running 进行中）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 2,
			nodes: [synNode(1), synNode(2), scriptNode(1)],
			story: { contentHash: null, lockedVersion: null },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'noop' })
		const row = s.stages.find((x) => x.stageId === 'S4')!
		expect(row.status).toBe('running')
		expect(row.detail).toBeNull()
		expect(s.chain.state).toBe('running')
		expect(s.chain.state).not.toBe('awaiting_user')
	})

	it('AC-3：S4 草稿写到 EP02（N=2）且未批准 ⇒ awaiting_user + script_freeze_required', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 2,
			nodes: [scriptNode(1), scriptNode(2)],
			story: { contentHash: null, lockedVersion: null },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S4', reason: 'script_freeze_required' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(s.stages.find((x) => x.stageId === 'S4')?.detail).toBe('script_freeze_required')
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
	})

	it('AC-5：v2 清单摘要 —— 冻结后改 EP02 一字 ⇒ script_modified_after_freeze（旧「任一命中即通过」的洞）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 2,
			gate: APPROVED_GATE,
			// EP01 正文原样，**只改 EP02**
			nodes: [scriptNode(1, 'EP01 剧本正文'), scriptNode(2, 'EP02 剧本正文（被改了一字）')],
			story: {
				contentHash: computeScriptFreezeManifestHash([
					{ episode: 1, content: 'EP01 剧本正文' },
					{ episode: 2, content: 'EP02 剧本正文' },
				]),
				lockedVersion: 2,
			},
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S4', reason: 'script_modified_after_freeze' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
	})

	it('AC-5：v2 清单摘要 —— 全 N 集与指纹一致 ⇒ S4 done（只读核验，零画布写）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 2,
			gate: APPROVED_GATE,
			nodes: [scriptNode(1), scriptNode(2)],
			story: {
				contentHash: computeScriptFreezeManifestHash([
					{ episode: 2, content: 'EP02 剧本正文' },
					{ episode: 1, content: 'EP01 剧本正文' },
				]),
				lockedVersion: 2,
			},
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		expect(s.sessionUpdates).toBe(0)
	})

	it('AC-5：v2 清单摘要 —— 少一集（EP02 被删）⇒ script_modified_after_freeze', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 2,
			gate: APPROVED_GATE,
			nodes: [scriptNode(1)],
			story: {
				contentHash: computeScriptFreezeManifestHash([
					{ episode: 1, content: 'EP01 剧本正文' },
					{ episode: 2, content: 'EP02 剧本正文' },
				]),
				lockedVersion: 2,
			},
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// 少一集 ⇒ 集号 partial（进行中）⇒ 尚未进入冻结核验：既不 done 也不判「被改」
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('running')

		// 只有「集号齐但摘要不符」才判被改（例：EP02 被改成另一段正文）
		s.canvas.nodes.push(scriptNode(2, 'EP02 被替换后的正文'))
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S4', reason: 'script_modified_after_freeze' })
	})

	it('AC-8：partial 二次 tick 幂等（行未变不写库、链 updatedAt 不刷新）', async () => {
		const s = makeState({ stageStatus: doneThrough('S3'), episodeCount: 3, nodes: [synNode(1)] })
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)

		await svc.tick('chain-1')
		expect(s.stages.find((x) => x.stageId === 'S3')?.status).toBe('running')
		const chainWrites = prisma.creationChain.update.mock.calls.length
		const stageWrites = tx.creationChainStage.updateMany.mock.calls.length
		const updatedAt = s.chain.updatedAt.getTime()

		await svc.tick('chain-1')
		expect(prisma.creationChain.update.mock.calls.length).toBe(chainWrites)
		expect(tx.creationChainStage.updateMany.mock.calls.length).toBe(stageWrites)
		expect(s.chain.updatedAt.getTime()).toBe(updatedAt)
	})

	it('AC-8（活性）：partial 且 agent 已收工超宽限 ⇒ awaiting_user + stage_artifact_stalled（自愈闭集内）', async () => {
		const now = Date.now()
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 3,
			nodes: [synNode(1)],
			lastEventAtMs: now - 11 * 60 * 1000,
			sessionUpdatedAtMs: now - 11 * 60 * 1000,
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'handoff', stageId: 'S3', reason: 'stage_artifact_stalled' })
		expect(s.chain.state).toBe('awaiting_user')
		expect(s.stages.find((x) => x.stageId === 'S3')?.detail).toBe('stage_artifact_stalled')
	})
})


/** detail 写点审计（spec §11 风险 1）：`episode_rerun` 的唯一写点 = applyEpisodeImpact（L616 附近）；
 *  清空/覆写点 = 阶段 done upsert（detail:null）、holdPartialStage（partial）、markRepair / updateStageDetail
 *  （repair/handoff reason）、confirmHardStage（pending 复位）——全部都是「内容已变/状态显式推进」语义，
 *  无「无条件清 detail」路径 ⇒ hold 判据不会被旁路静默失效（变异自检：删 hold ⇒ AC-5 hold 用例转红）。 */
describe('集内影响面与重跑（P2-a，spec 2027-01-01-per-episode-impact-rerun-design.md）', () => {
	const synNode = (ep: number, body = `EP0${ep} 梗概正文`) =>
		textNode(`node-ep0${ep}-syn`, { title: `EP0${ep} 梗概 · 某剧`, content: body })
	const scriptNode = (ep: number, body = `EP0${ep} 剧本正文`) =>
		textNode(`node-ep0${ep}-script`, { title: `EP0${ep} 剧本 · 某剧`, content: body })
	const APPROVED_GATE = {
		status: 'answered',
		questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
		answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
	}
	const SYN_IDS = ['node-ep01-syn', 'node-ep02-syn', 'node-ep03-syn']
	const SCRIPT_IDS = ['node-ep01-script', 'node-ep02-script', 'node-ep03-script']

	function anchorMultiRows(s: FakeState) {
		for (const row of s.stages) {
			if (row.stageId === 'S3') row.artifactNodeIds = JSON.stringify(SYN_IDS)
			if (row.stageId === 'S4') row.artifactNodeIds = JSON.stringify(SCRIPT_IDS)
		}
	}

	it('AC-3/AC-8：applyImpact(S3, episode=2) ⇒ 返回 episodeScoped + affectedNodeIds 恰为 [EP02 梗概, EP02 剧本]；S3+S4 = running+episode_rerun；锚点/计数/stale 不动；chain→running currentStage=S3', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
		})
		anchorMultiRows(s)
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const impact = await svc.applyImpact('chain-1', plan, 'S3', { episode: 2 })
		expect(impact.episodeScoped).toEqual({ episode: 2, downstreamUnscopedStages: ['S6', 'S7'] })
		// AC-8 判别式：恰为该集两节点，不含 EP01/EP03
		expect(impact.affectedNodeIds).toEqual(['node-ep02-syn', 'node-ep02-script'])
		for (const stageId of ['S3', 'S4'] as const) {
			const row = s.stages.find((x) => x.stageId === stageId)!
			expect(row.status).toBe('running')
			expect(row.detail).toBe('episode_rerun')
			expect(row.confirmed).toBe(false)
			// 锚点 / 计数 / stale 不动（D4：不走 stale/autoRerun 机制）
			expect(row.artifactHash).toBe(`hash-${stageId}`)
			expect(row.autoRerunCount).toBe(0)
			expect(row.staleFromStage).toBeNull()
		}
		// S5..S7 零写库（doneThrough('S5') 只做到 S4；S5 保持 pending = 未被触碰的直接证据）
		expect(s.stages.find((x) => x.stageId === 'S5')?.status).toBe('pending')
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S3')
		expect(tx.creationChainStage.update).toHaveBeenCalledTimes(2)
	})

	it('AC-8：preview(S4, episode=2) 零写库，affectedNodeIds 恰为 EP02 剧本节点（不含 EP01/EP03 与梗概）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
		})
		anchorMultiRows(s)
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const impact = await svc.previewImpact('chain-1', plan, 'S4', { episode: 2 })
		expect(impact.affectedStages).toEqual(['S4'])
		expect(impact.affectedNodeIds).toEqual(['node-ep02-script'])
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
	})

	it('AC-7：幂等 —— 目标行已 episode_rerun ⇒ 二次 confirm 零写库、返回同一影响面', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
		})
		anchorMultiRows(s)
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.applyImpact('chain-1', plan, 'S3', { episode: 2 })
		const writes = tx.creationChainStage.update.mock.calls.length
		const chainWrites = tx.creationChain.update.mock.calls.length
		const impact2 = await svc.applyImpact('chain-1', plan, 'S3', { episode: 2 })
		expect(impact2.affectedNodeIds).toEqual(['node-ep02-syn', 'node-ep02-script'])
		expect(tx.creationChainStage.update.mock.calls.length).toBe(writes)
		expect(tx.creationChain.update.mock.calls.length).toBe(chainWrites)
	})

	it('AC-2：400 reason 闭集 —— 非逐集阶段 / 越界 / 阶段未 done / 节点映射不到，各抛精确 reason', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'),
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
		})
		anchorMultiRows(s)
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await expect(svc.applyImpact('chain-1', plan, 'S2', { episode: 1 }))
			.rejects.toMatchObject({ reason: 'episode_not_scopable' })
		await expect(svc.previewImpact('chain-1', plan, 'S3', { episode: 4 }))
			.rejects.toMatchObject({ reason: 'episode_out_of_range' })
		// 阶段未 done：S4 从未 done ⇒ preview(S4, ep) 先拒（与 confirm 同款前置，防「预览可看、确认必拒」）
		const s2 = makeState({ stageStatus: doneThrough('S4'), episodeCount: 3, nodes: [synNode(1), synNode(2), synNode(3)] })
		anchorMultiRows(s2)
		const { prisma: p2 } = makeFakePrisma(s2)
		const svc2 = new CreationChainService(p2 as never)
		await expect(svc2.previewImpact('chain-1', plan, 'S4', { episode: 1 }))
			.rejects.toMatchObject({ reason: 'episode_stage_not_done' })
		// 节点映射不到：锚点指向画布不存在的 id
		const s3 = makeState({
			stageStatus: doneThrough('S5'),
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
		})
		anchorMultiRows(s3)
		s3.stages.find((x) => x.stageId === 'S4')!.artifactNodeIds = JSON.stringify(['ghost-ep02-script'])
		const { prisma: p3 } = makeFakePrisma(s3)
		const svc3 = new CreationChainService(p3 as never)
		await expect(svc3.previewImpact('chain-1', plan, 'S4', { episode: 2 }))
			.rejects.toMatchObject({ reason: 'episode_node_not_found' })
	})

	it('AC-5 hold（S3 路径）：confirm 后未改内容 ⇒ tick noop、行不变、链 updatedAt 不刷新；改 EP02 ⇒ 下一 tick done + detail 清空', async () => {
		const s = makeState({
			stageStatus: { ...doneThrough('S3') },
			episodeCount: 3,
			nodes: [synNode(1), synNode(2), synNode(3)],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// Phase 1：S3 发现 ⇒ done（写真实 artifactHash，与服务同口径）
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S3' })
		const s3row = s.stages.find((x) => x.stageId === 'S3')!
		expect(s3row.status).toBe('done')
		const frozenHash = s3row.artifactHash
		expect(frozenHash).toBeTruthy()
		// Phase 2：模拟 applyEpisodeImpact 落行（running + episode_rerun + confirmed=false，锚点不动）
		s3row.status = 'running'
		s3row.detail = 'episode_rerun'
		s3row.confirmed = false
		const updatedAtBefore = s.chain.updatedAt.getTime()
		expect(await svc.tick('chain-1')).toEqual({ kind: 'noop' })
		expect(s3row.status).toBe('running')
		expect(s3row.detail).toBe('episode_rerun')
		expect(s.chain.updatedAt.getTime()).toBe(updatedAtBefore)
		// Phase 3：用户/agent 重写 EP02 ⇒ 下一 tick 走既有路径 done + detail 清空 + hash 更新
		const ep2 = s.canvas.nodes.find((n) => n.id === 'node-ep02-syn')!
		ep2.data = { ...ep2.data, content: 'EP02 梗概正文（已按用户意见重写）' }
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S3' })
		expect(s3row.status).toBe('done')
		expect(s3row.detail).toBeNull()
		expect(s3row.artifactHash).not.toBe(frozenHash)
	})

	it('AC-5 hold 变异对照（S3 无产物）：发现不到 ⇒ 走既有 stalled/liveness 路径，不进 hold', async () => {
		const s = makeState({
			stageStatus: doneThrough('S3'),
			episodeCount: 3,
			nodes: [],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		s.stages.find((x) => x.stageId === 'S3')!.detail = 'episode_rerun'
		s.stages.find((x) => x.stageId === 'S3')!.status = 'running'
		// 最近有活动 ⇒ 等待（noop），而不是 repair
		expect(await svc.tick('chain-1')).toEqual({ kind: 'noop' })
		expect(s.stages.find((x) => x.stageId === 'S3')?.detail).toBe('episode_rerun')
	})

	it('AC-6：S4 已冻结 + 集内重写 EP02 ⇒ repair script_modified_after_freeze（复用 AC-5 闭环，零新 reason）⇒ 重批准+重写 ⇒ done + detail 清空', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 3,
			gate: APPROVED_GATE,
			nodes: [synNode(1), synNode(2), synNode(3), scriptNode(1), scriptNode(2), scriptNode(3)],
			story: {
				contentHash: computeScriptFreezeManifestHash([
					{ episode: 1, content: 'EP01 剧本正文' },
					{ episode: 2, content: 'EP02 剧本正文' },
					{ episode: 3, content: 'EP03 剧本正文' },
				]),
				lockedVersion: 2,
			},
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// Phase 1：S4 核验 done（只读，零写）
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		const s4row = s.stages.find((x) => x.stageId === 'S4')!
		expect(s4row.status).toBe('done')
		// Phase 2：模拟集内 confirm + 用户重写 EP02
		s4row.status = 'running'
		s4row.detail = 'episode_rerun'
		s4row.confirmed = false
		const ep2 = s.canvas.nodes.find((n) => n.id === 'node-ep02-script')!
		ep2.data = { ...ep2.data, content: 'EP02 剧本正文（按用户意见重写）' }
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S4', reason: 'script_modified_after_freeze' })
		expect(s4row.detail).toBe('script_modified_after_freeze')
		// Phase 3：重冻结闭环（新门批准 + 定稿投影写回摘要）⇒ done + detail 清空
		s.story!.contentHash = computeScriptFreezeManifestHash([
			{ episode: 1, content: 'EP01 剧本正文' },
			{ episode: 2, content: 'EP02 剧本正文（按用户意见重写）' },
			{ episode: 3, content: 'EP03 剧本正文' },
		])
		s.chain.state = 'running'
		s4row.status = 'running'
		s4row.detail = null
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s4row.status).toBe('done')
		expect(s4row.detail).toBeNull()
		expect(s.sessionUpdates).toBe(0)
	})
})

/**
 * P2-d（2027-01-01 用户裁决：方案 A）：v1 存量 Story 冻结**自愈升级 v2**。
 *
 * 升级写点 = `executeDiscoveredStage` S4 完成闸事务内、`verifyScriptFreeze` 之前
 * （收口点早于消耗点）：`lockedVersion===1` && 全集集号 `complete` && `episodeCount>1`
 * ⇒ 同事务升级 lockedVersion=2 + contentHash=当前全集 manifest（从**当前画布**计算
 * ⇒ 升级后即刻核验通过，不「升级即判被改」）。
 *
 * ⭐ 判据咬点纪律：升级写点打在「v1 存量真实走到 S4 核验」的路径上；
 *   变异自检（AC-3）：把 `story.lockedVersion === 1` 放开为 `>= 1` ⇒ AC-3 的
 *   「v2 零写库」用例必红（lockedAt 被刷新）⇒ 证明判据咬得住写点。
 */
describe('P2-d 方案 A：v1 存量自愈升级 v2（AC-1–AC-4）', () => {
	const APPROVED_GATE = {
		status: 'answered',
		questionsJson: JSON.stringify([{ intent: 'script_freeze' }]),
		answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
	}
	const EP01 = 'EP01 剧本正文'
	const EP02 = 'EP02 剧本正文'
	const EP03 = 'EP03 剧本正文'
	const THREE_EP_NODES = () => [
		textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', content: EP01 }),
		textNode('node-ep02-script', { title: 'EP02 剧本 · 某剧', content: EP02 }),
		textNode('node-ep03-script', { title: 'EP03 剧本 · 某剧', content: EP03 }),
	]
	const manifestOf = (eps: Array<[number, string]>) =>
		computeScriptFreezeManifestHash(eps.map(([episode, content]) => ({ episode, content })))

	it('AC-1：v1 + 3 集齐 + episodeCount=3 ⇒ 同事务升级 v2（lockedVersion=2 + manifest + lockedAt）且核验通过 done', async () => {
		canvasOpOutcomes.length = 0
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 3,
			gate: APPROVED_GATE,
			nodes: THREE_EP_NODES(),
			story: {
				contentHash: computeScriptFreezeHash(EP01), // v1 旧口径（只锚 EP01）
				lockedVersion: 1,
				lockedAt: new Date('2026-12-01T00:00:00Z'),
			},
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		// 升级后即刻核验通过（从当前画布算 manifest）⇒ S4 done，不是 repair
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		const row = s.stages.find((x) => x.stageId === 'S4')!
		expect(row.status).toBe('done')
		expect(row.detail).toBeNull()
		// 升级事实：lockedVersion=2 + contentHash=全 3 集 manifest（逐字段写死产出方）
		expect(s.story!.lockedVersion).toBe(2)
		expect(s.story!.contentHash).toBe(manifestOf([[1, EP01], [2, EP02], [3, EP03]]))
		expect(s.story!.lockedAt!.getTime()).toBeGreaterThan(new Date('2026-12-01T00:00:00Z').getTime()) // lockedAt 刷新（写点确实写了）
		expect(prisma.story.update).toHaveBeenCalledTimes(1)
		// 幂等：第二 tick 升级写点不再触发（===1 条件已不满足）⇒ update 仍恰 1 次
		await svc.tick('chain-1')
		expect(prisma.story.update).toHaveBeenCalledTimes(1)
	})

	it('AC-2a：v1 + 集号 partial（3 集只有 2 集）⇒ hold 不升级、保持 v1', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 3,
			gate: APPROVED_GATE,
			nodes: [
				textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', content: EP01 }),
				textNode('node-ep02-script', { title: 'EP02 剧本 · 某剧', content: EP02 }),
			],
			story: { contentHash: computeScriptFreezeHash(EP01), lockedVersion: 1 },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		// 草稿未齐 ⇒ 等待（不问冻结、不 done），且绝不升级
		expect(decision).toMatchObject({ kind: 'noop' })
		expect(prisma.story.update).not.toHaveBeenCalled()
		expect(s.story!.lockedVersion).toBe(1)
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).not.toBe('done')
	})

	it('AC-2b：v1 + episodeCount<=1（N 未知）⇒ 不升级、走 v1 旧口径核验（匹配 ⇒ done）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			// episodeCount 缺省 =1 ⇒ 无法构造可靠全集口径
			gate: APPROVED_GATE,
			nodes: [textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', content: EP01 })],
			story: { contentHash: computeScriptFreezeHash(EP01), lockedVersion: 1 },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		// 零升级写库：v1 旧口径「任一命中即通过」保留
		expect(prisma.story.update).not.toHaveBeenCalled()
		expect(s.story!.lockedVersion).toBe(1)
	})

	it('AC-3：v2 存量核验通过 ⇒ 零写库（升级写点只对 lockedVersion===1 生效；lockedAt 不刷新）', async () => {
		const lockedAt = new Date('2026-12-01T00:00:00Z')
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 3,
			gate: APPROVED_GATE,
			nodes: THREE_EP_NODES(),
			story: { contentHash: manifestOf([[1, EP01], [2, EP02], [3, EP03]]), lockedVersion: 2, lockedAt },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		// ⭐ AC-3 变异自检咬点：放开 `===1` 为 `>=1` ⇒ v2 也会走升级写点 ⇒ update 被调用 + lockedAt 变 ⇒ 本断言红
		expect(prisma.story.update).not.toHaveBeenCalled()
		expect(s.story!.lockedVersion).toBe(2)
		expect(s.story!.lockedAt).toBe(lockedAt)
	})

	it('AC-4：升级后改任一集（EP02）⇒ script_modified_after_freeze（A-3 语义闭合实证）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S4'),
			episodeCount: 3,
			gate: APPROVED_GATE,
			nodes: THREE_EP_NODES(),
			story: { contentHash: computeScriptFreezeHash(EP01), lockedVersion: 1 },
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// 第一 tick：升级 + done
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S4' })
		expect(s.stages.find((x) => x.stageId === 'S4')?.status).toBe('done')
		// 改 EP02 一字（v1 旧口径下 EP01 命中仍会假绿；v2 必须报）
		s.canvas.nodes = THREE_EP_NODES().map((n) =>
			n.data.title === 'EP02 剧本 · 某剧' ? textNode('node-ep02-script', { title: 'EP02 剧本 · 某剧', content: 'EP02 剧本正文（改）' }) : n,
		)
		// S4 重新成为目标阶段（回溯语义；done 的阶段决策不会重跑 S4 核验）
		const s4row = s.stages.find((x) => x.stageId === 'S4')!
		s4row.status = 'pending'
		s4row.detail = null
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S4', reason: 'script_modified_after_freeze' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S4')?.detail).toBe('script_modified_after_freeze')
		// 升级只发生一次（第二 tick 是核验，不是再升级）
		expect(prisma.story.update).toHaveBeenCalledTimes(1)
	})
})

/**
 * P2-b（S5 逐集化，spec 2027-01-01-p2b-storyboard-per-episode-design.md）：
 * S5 集号锚点 = `data.storyboard.script.episode`（等价物接线零新字段）；闭包含 S5 后
 * 级联语义校正 = 级联行集 ∩ {done 或 holding}；hold 全集口径（与 done hash 同口径）。
 */
describe('P2-b S5 集内影响面与重跑（AC-1–AC-5 + 旧形态零回归）', () => {
	// 机检合法的结构化分镜节点：script 合法（version/episode/units/时长档位 10s/aspectRatio 16:9）
	// + serialized == table == content（三源一致）+ assetNodeIds/nodeBindings 指向真实资产节点。
	const scriptOf = (ep: number, action: string) => ({
		version: 1 as const,
		episode: ep,
		durationSec: 10,
		aspectRatio: '16:9',
		units: [{
			unitId: '01',
			durationSec: 10,
			beats: [{ startSec: 0, endSec: 10, action, camera: '固定机位中景', lighting: '暖金主光', dialogue: [], sound: [] }],
		}],
	})
	const sbNode = (ep: number) => {
		const script = scriptOf(ep, `EP0${ep} 镜头`)
		const table = serializeStoryboardScriptToTable(script)
		return textNode(`node-ep0${ep}-sb`, {
			title: `EP0${ep} 分镜 · 某剧`,
			manifestKey: 'storyboard_script',
			content: table,
			storyboard: {
				table,
				modelKey: 'seedance-2.0',
				assetNodeIds: ['asset-s01'],
				nodeBindings: { 'V01·S01': 'asset-s01' },
				script,
			},
		})
	}
	const SB_IDS = ['node-ep01-sb', 'node-ep02-sb', 'node-ep03-sb']

	function makeS5Done() {
		const s = makeState({
			stageStatus: doneThrough('S6'), // S1–S5 done、S6 当前目标（pending）
			episodeCount: 3,
			nodes: [textNode('asset-s01', { shotId: 'S01' }, 'image'), sbNode(1), sbNode(2), sbNode(3)],
		})
		const row = s.stages.find((x) => x.stageId === 'S5')!
		row.artifactNodeIds = JSON.stringify(SB_IDS)
		return s
	}

	it('AC-1/AC-2：previewImpact(S5, episode=2) ⇒ affectedStages=[S5]（S6/S7 不级联）、affectedNodeIds 恰 [EP02 分镜]、downstreamUnscoped=[S6,S7]；零写库', async () => {
		const s = makeS5Done()
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const impact = await svc.previewImpact('chain-1', plan, 'S5', { episode: 2 })
		expect(impact.affectedStages).toEqual(['S5'])
		expect(impact.affectedNodeIds).toEqual(['node-ep02-sb'])
		expect(impact.episodeScoped).toEqual({ episode: 2, downstreamUnscopedStages: ['S6', 'S7'] })
		expect(tx.creationChainStage.update).not.toHaveBeenCalled()
	})

	it('AC-2：applyImpact(S5, episode=2) ⇒ S5 行 running+episode_rerun+confirmed=false、锚点/计数不动；S6/S7 零触碰；幂等二次零写库', async () => {
		const s = makeS5Done()
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		const impact = await svc.applyImpact('chain-1', plan, 'S5', { episode: 2 })
		expect(impact.affectedNodeIds).toEqual(['node-ep02-sb'])
		const row = s.stages.find((x) => x.stageId === 'S5')!
		expect(row.status).toBe('running')
		expect(row.detail).toBe('episode_rerun')
		expect(row.confirmed).toBe(false)
		expect(row.artifactHash).toBe('hash-S5') // 锚点不动（D4）
		expect(row.autoRerunCount).toBe(0)
		// S6 保持 pending（未被触碰的直接证据——doneThrough('S6') 下 S6 尚未 done）
		expect(s.stages.find((x) => x.stageId === 'S6')?.status).toBe('pending')
		expect(s.chain.state).toBe('running')
		expect(s.chain.currentStage).toBe('S5')
		expect(tx.creationChainStage.update).toHaveBeenCalledTimes(1)
		await svc.applyImpact('chain-1', plan, 'S5', { episode: 2 }) // 幂等重入
		expect(tx.creationChainStage.update).toHaveBeenCalledTimes(1)
	})

	it('AC-4：episode=3 但 EP03 分镜节点不在 S5 锚点行内 ⇒ 400 episode_node_not_found', async () => {
		const s = makeS5Done()
		const row = s.stages.find((x) => x.stageId === 'S5')!
		row.artifactNodeIds = JSON.stringify(['node-ep01-sb', 'node-ep02-sb']) // 锚点缺 EP03
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await expect(svc.previewImpact('chain-1', plan, 'S5', { episode: 3 })).rejects.toMatchObject({
			reason: 'episode_node_not_found',
		})
	})

	it('AC-4b：旧纯 markdown 分镜（缺 script）⇒ episode 请求 400 episode_node_not_found（fail-closed 不猜不补）', async () => {
		const s = makeState({
			stageStatus: doneThrough('S6'),
			nodes: [textNode('node-sb', {
				title: '分镜脚本完整版本',
				manifestKey: 'storyboard_script',
				content: TABLE,
				storyboard: { table: TABLE, modelKey: 'seedance-2.0', assetNodeIds: [], nodeBindings: {} },
			})],
		})
		const row = s.stages.find((x) => x.stageId === 'S5')!
		row.artifactNodeIds = JSON.stringify(['node-sb'])
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await expect(svc.previewImpact('chain-1', plan, 'S5', { episode: 1 })).rejects.toMatchObject({
			reason: 'episode_node_not_found',
		})
	})

	it('AC-5 hold 三相（S5）：confirm 后未改内容 ⇒ tick noop 行不变；改 EP02 内容+table ⇒ 下一 tick done+hash 更新', async () => {
		const s = makeS5Done()
		const { prisma, tx } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// 模拟 done 时真实全集 hash 口径（多节点排序数组——hold 与 done 必须同口径）
		const sorted = [...s.canvas.nodes].filter((n) => SB_IDS.includes(n.id))
			.sort((a, b) => a.id.localeCompare(b.id))
		const fullHash = svc.computeArtifactHash(JSON.stringify(sorted.map((n) => [n.id, n.data.content])))
		s.stages.find((x) => x.stageId === 'S5')!.artifactHash = fullHash
		await svc.applyImpact('chain-1', plan, 'S5', { episode: 2 })
		expect(s.stages.find((x) => x.stageId === 'S5')?.detail).toBe('episode_rerun')
		// 第一相：confirm 后未改内容 ⇒ hold noop（行零写、detail 保持）
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'noop' })
		expect(s.stages.find((x) => x.stageId === 'S5')?.detail).toBe('episode_rerun')
		expect(s.stages.find((x) => x.stageId === 'S5')?.status).toBe('running')
		// 第二相：改 EP02 分镜内容（script.action + serialize 重算 ⇒ content/table/script 三源一致——机检口径）
		const ep02 = s.canvas.nodes.find((n) => n.id === 'node-ep02-sb')!
		const newScript = scriptOf(2, 'EP02 集内重写镜头')
		const newTable = serializeStoryboardScriptToTable(newScript)
		ep02.data.content = newTable
		ep02.data.storyboard = { ...(ep02.data.storyboard as Record<string, unknown>), table: newTable, script: newScript }
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })
		const row = s.stages.find((x) => x.stageId === 'S5')!
		expect(row.status).toBe('done')
		expect(row.detail).toBeNull()
		// 第三相：hash 更新为新全集口径（含改后的 EP02）
		const resorted = [...s.canvas.nodes].filter((n) => SB_IDS.includes(n.id))
			.sort((a, b) => a.id.localeCompare(b.id))
		expect(row.artifactHash).toBe(svc.computeArtifactHash(JSON.stringify(resorted.map((n) => [n.id, n.data.content]))))
	})

	it('旧形态零回归：整段纯 markdown 分镜（零集号节点）⇒ 正常 tick 不进逐集判定、照旧 done', async () => {
		const s = makeState({
			stageStatus: doneThrough('S5'), // S5 是当前目标（pending）
			nodes: [
				textNode('asset-s01', { shotId: 'S01' }, 'image'),
				textNode('node-sb', {
					title: '分镜脚本完整版本',
					manifestKey: 'storyboard_script',
					content: TABLE,
					storyboard: { table: TABLE, modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { 'V01·S01': 'asset-s01' } },
				}),
			],
		})
		const { prisma } = makeFakePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.tick('chain-1')
		const row = s.stages.find((x) => x.stageId === 'S5')!
		expect(row.status).toBe('done') // 旧形态整段路径零回归
		expect(row.detail).toBeNull()
	})
})
