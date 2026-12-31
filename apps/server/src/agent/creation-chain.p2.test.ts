import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	CHAIN_STAGE_IDS,
	decideChainStep,
	deliveryPlanDigest,
	type ChainPlan,
	type ChainStageId,
	type DeliveryPlan,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CreationChainService } from './creation-chain.service'

const ANCHOR: Record<ChainStageId, ChainPlan['stages'][number]['outputAnchor']> = {
	S1: 'story_row', S2: 'outline_text', S3: 'episode_synopsis_text', S4: 'script_text_frozen',
	S5: 'storyboard_table', S6: 'delivery_plan', S7: 'degrade_delivery',
}
export const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId, idx) => ({
		stageId,
		inputAnchor: idx === 0 ? ['brief'] : [ANCHOR[CHAIN_STAGE_IDS[idx - 1]!]],
		outputAnchor: ANCHOR[stageId],
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: idx === 0 ? [] : [CHAIN_STAGE_IDS[idx - 1]!],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

export const DELIVERY_PLAN: DeliveryPlan = {
	version: 1,
	kind: 'simple',
	goal: '剧情七步链路交付计划',
	confirmKind: 'execution',
	preflight: { checks: [] },
	clips: [{ role: 'S01', durationSec: 3, beats: ['[0-3s] 甲'], modelKey: 'seedance-2.0', nodeId: 'asset-s01', audio: 'none' }],
	timeline: {
		title: '剧情七步链路交付计划',
		sourceNodeIds: ['asset-s01'],
		export: { fileName: 'drama', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
	},
	budget: { estimatedSeconds: 3 },
	repairPolicy: 'auto_then_ask',
}

export const DEGRADE_RECEIPT = '逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，未出片。'
export const QC_REPORT = '审片报告：逐镜素材与镜头表一致；渲染开关未启用，未出片。'
/** 说明单缺「未出片」正向标记（禁词也没命中 ⇒ 只有正向断言能抓住）。 */
export const RECEIPT_WITHOUT_NO_FILM = '逐镜素材 + timeline 草稿 + 说明单。'
/** 说明单声称已出片（禁词命中）。 */
export const RECEIPT_CLAIMED_FILM = '逐镜素材 + timeline 草稿 + 说明单；已出片。'
/** markdown 加粗变体：`**未出片**` 仍算命中无片标记。 */
export const RECEIPT_MARKDOWN_NO_FILM = '逐镜素材 + timeline 草稿 + 说明单；渲染开关未启用，**未出片**。'
/** N2：说明单里塞一句「待审片」——说明单**不得**用它自证「审片报告已交付」。 */
export const RECEIPT_SELF_CERTIFIED = '逐镜素材 + timeline 草稿 + 说明单；本批次待审片；未出片。'
/** N2：第二个无关产物（无审片标记 / 无禁词 / 有无片标记）。 */
export const UNRELATED_PRODUCT = '逐镜素材补充说明：素材齐备；未出片。'
/**
 * W-N1：审片报告正文**罗列三要素**（真实审片报告完全可能这么写），
 * 且它排在说明单**之前** ⇒ 波 2 的「排除首个三要素下标」会误伤（合法交付被判 repair）。
 */
export const REVIEW_LISTING_ELEMENTS = '审片报告：已核对逐镜素材 + timeline 草稿 + 说明单；未出片。'
/** N3：渲染开时的成片节点（无说明单、无三要素）。 */
export const FILM_NODE = '成片节点：drama-s01.mp4（720p / mp4）。'
/** N3：渲染开时的第二个成片节点（同样不含审片标记）。 */
export const FILM_NODE_2 = '成片节点：drama-s02.mp4（720p / mp4）。'
/** N3：渲染开时的审片报告。 */
export const FILM_REVIEW = '审片报告：镜头表与成片一致，通过。'

export interface FakeState {
	chain: Record<string, any>
	stages: Array<Record<string, any>>
	canvas: { nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>; edges: unknown[] }
	sessionUpdates: number
}

export function makeState(through: ChainStageId): FakeState {
	const stop = CHAIN_STAGE_IDS.indexOf(through)
	return {
		chain: {
			id: 'chain-1', sessionId: 'session-1', storyId: null, format: 'drama_short',
			planJson: JSON.stringify(plan), planDigest: chainPlanDigest(plan), state: 'running', currentStage: through,
		},
		stages: CHAIN_STAGE_IDS.map((stageId, i) => ({
			id: `stage-${stageId}`, chainId: 'chain-1', stageId,
			status: i < stop ? 'done' : 'pending',
			artifactNodeId: i < stop ? `node-${stageId}` : null,
			artifactNodeIds: null,
			artifactHash: i < stop ? `hash-${stageId}` : null,
			staleFromStage: null, autoRerunCount: 0, confirmed: i < stop, detail: null,
		})),
		canvas: { nodes: [], edges: [] },
		sessionUpdates: 0,
	}
}

export function makePrisma(s: FakeState) {
	const tx = {
		creationChain: {
			findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (s.chain.id === where.id ? { ...s.chain } : null)),
			update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { Object.assign(s.chain, data); return { ...s.chain } }),
		},
		creationChainStage: {
			findMany: vi.fn(async () => s.stages.map((x) => ({ ...x }))),
			findUnique: vi.fn(async ({ where }: { where: { chainId_stageId: { stageId: string } } }) =>
				s.stages.find((x) => x.stageId === where.chainId_stageId.stageId) ?? null),
			updateMany: vi.fn(async ({ where, data }: { where: { stageId: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.stageId === where.stageId)
				if (row) Object.assign(row, data)
				return { count: row ? 1 : 0 }
			}),
			update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.id === where.id)
				if (row) Object.assign(row, data)
				return { ...row }
			}),
			upsert: vi.fn(async ({ where, create, update }: { where: { chainId_stageId: { stageId: string } }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
				const row = s.stages.find((x) => x.stageId === where.chainId_stageId.stageId)
				if (row) {
					if (typeof update.autoRerunCount === 'object' && update.autoRerunCount) {
						row.autoRerunCount += 1
						delete update.autoRerunCount
					}
					Object.assign(row, update)
					return { ...row }
				}
				const created = { id: `stage-${create.stageId}`, chainId: 'chain-1', ...create }
				s.stages.push(created)
				return { ...created }
			}),
		},
		pendingInterruption: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
		story: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) },
		session: {
			findUnique: vi.fn(async () => ({ id: 'session-1', userId: 'owner-1', canvasData: JSON.stringify(s.canvas), stagedActions: null })),
			update: vi.fn(async ({ data }: { data: { canvasData?: string } }) => {
				s.sessionUpdates += 1
				if (data.canvasData) s.canvas = JSON.parse(data.canvasData)
				return { id: 'session-1' }
			}),
		},
	}
	return { ...tx, $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) }
}

export function withS6Plan(s: FakeState, deliveryPlan: unknown = DELIVERY_PLAN) {
	s.canvas.nodes.push({
		id: 'node-S6', type: 'text', position: { x: 0, y: 0 },
		data: { deliveryPlan },
	})
	s.stages.find((x) => x.stageId === 'S6')!.artifactHash = deliveryPlanDigest(DELIVERY_PLAN)
}

export function injectS7(svc: CreationChainService, receipt = DEGRADE_RECEIPT, qc = QC_REPORT) {
	svc.setStageDirective('chain-1', 'S7', {
		nodes: [
			{ nodeId: 'node-S7', content: receipt },
			{ nodeId: 'node-qc', content: qc },
		],
	})
}

describe('CreationChainService P2 (S7 降级交付与审片报告)', () => {
	const prevRenderEnv = process.env.VIDEO_TIMELINE_RENDER_ENABLED
	beforeEach(() => { delete process.env.VIDEO_TIMELINE_RENDER_ENABLED })
	afterEach(() => {
		if (prevRenderEnv === undefined) delete process.env.VIDEO_TIMELINE_RENDER_ENABLED
		else process.env.VIDEO_TIMELINE_RENDER_ENABLED = prevRenderEnv
	})

	it('S6 DeliveryPlan 锚点缺失 ⇒ S7 needs_repair 且 runner.tick 零调用（AC-6 / AC-1）', async () => {
		const s = makeState('S7')
		const prisma = makePrisma(s)
		const tick = vi.fn()
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_delivery_plan_anchor' })
		expect(tick).not.toHaveBeenCalled()
	})

	it('S7 硬门②已确认 + 合法 S6 锚点 ⇒ 复用 DeliveryRunnerService.tick 并落降级说明单/审片报告（AC-6 / AC-8）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true, decision: { kind: 'noop' } }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(start).toHaveBeenCalledWith({ sessionId: 'session-1', userId: 'owner-1', nodeId: 'node-S7' })
		expect(tick).toHaveBeenCalledTimes(1)
		const receipt = s.canvas.nodes.find((n) => n.id === 'node-S7')!
		const qc = s.canvas.nodes.find((n) => n.id === 'node-qc')!
		expect(receipt.data.content).toBe(DEGRADE_RECEIPT)
		expect(receipt.data.deliveryPlan).toEqual(DELIVERY_PLAN)
		expect(qc.data.content).toBe(QC_REPORT)
		expect(s.stages.find((x) => x.stageId === 'S7')!.artifactNodeIds).toBe(JSON.stringify(['node-S7', 'node-qc']))
	})

	it('渲染关时声称「已出片」⇒ needs_repair 且零 runner.tick（AC-8 诚实性）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn()
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, '逐镜素材 + timeline 草稿 + 说明单；已出片。')
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'degrade_honesty_violation' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.canvas.nodes.find((n) => n.id === 'node-S7')).toBeUndefined()
	})

	it('awaiting_user 经 POST /confirm 后下一 tick 即 dispatch（AC-6 / G-3）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const facts = await new CreationChainService(prisma as never).readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'handoff', stageId: 'S7' })
		const tick = vi.fn(async () => ({ ok: true, decision: { kind: 'noop' } }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.tick('chain-1')
		expect(s.chain.state).toBe('awaiting_user')
		await svc.confirmHardStage('chain-1', plan, 'S7')
		expect(s.chain.state).toBe('running')
		injectS7(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
	})
})

describe('F1 · S7 交付执行必须 fail-closed（返回值必须被检查）', () => {
	it('start 返回 ok:false ⇒ repair delivery_execution_start_failed、tick 零调用、S7 不是 done', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: false, reason: 'missing_delivery_plan' }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'delivery_execution_start_failed' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.chain.state).toBe('needs_repair')
		// ⭐ 核心缺陷形态：「S7 标 done 但交付从未执行」必须不可达。
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
	})

	it('tick 返回 ok:false ⇒ repair delivery_execution_tick_failed、S7 不是 done', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: false, error: 'plan_changed' }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'delivery_execution_tick_failed' })
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
	})

	it('未注入 runner/execution ⇒ repair delivery_execution_unavailable，绝不 dispatch、零画布写入', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'delivery_execution_unavailable' })
		expect(decision.kind).not.toBe('dispatch')
		expect(s.chain.state).toBe('needs_repair')
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
		expect(s.canvas.nodes.find((n) => n.id === 'node-S7')).toBeUndefined()
	})
})

describe('F2 / F3 / F4 · S7 锚点指纹、降级诚实性与审片报告', () => {
	it('F2：说明单缺「未出片」正向标记 ⇒ repair degrade_honesty_violation（禁词兜底抓不到）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, RECEIPT_WITHOUT_NO_FILM)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'degrade_honesty_violation' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
	})

	it('F2：markdown 加粗的「**未出片**」仍算命中 ⇒ 正常 dispatch（容错不许误伤）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, RECEIPT_MARKDOWN_NO_FILM)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
	})

	it('F3：S6 阶段行 artifactHash 是旧指纹 ⇒ repair delivery_plan_anchor_drift 且 runner.tick 零调用', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		// 画布节点上是新计划，S6 阶段行仍记着旧指纹 ⇒ 锚点漂移
		s.stages.find((x) => x.stageId === 'S6')!.artifactHash = 'stale-fingerprint'
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'delivery_plan_anchor_drift' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
	})

	it('F4：只给 1 个产物（说明单）⇒ repair missing_review_report', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		svc.setStageDirective('chain-1', 'S7', { nodes: [{ nodeId: 'node-S7', content: DEGRADE_RECEIPT }] })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_review_report' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
	})

	it('F4：给 2 个产物但都没有审片标记 ⇒ repair missing_review_report', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		svc.setStageDirective('chain-1', 'S7', {
			nodes: [
				{ nodeId: 'node-S7', content: DEGRADE_RECEIPT },
				{ nodeId: 'node-qc', content: '说明单补充：逐镜素材齐备，未出片。' },
			],
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_review_report' })
		expect(tick).not.toHaveBeenCalled()
	})

	it('F4：正常 2 产物（说明单 + 审片报告）⇒ dispatch 且 artifactNodeIds = 两个节点 id', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(s.stages.find((x) => x.stageId === 'S7')!.artifactNodeIds).toBe(JSON.stringify(['node-S7', 'node-qc']))
	})
})

describe('F7 / F9 · 审片报告半边禁词与付费调用时序', () => {
	it('F7：禁词出现在审片报告里（说明单干净）⇒ repair degrade_honesty_violation 且零落库', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, DEGRADE_RECEIPT, '审片报告：逐镜素材与镜头表一致；已出片。')
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'degrade_honesty_violation' })
		expect(tick).not.toHaveBeenCalled()
		// 零落库：画布不得出现 S7 产物节点
		expect(s.canvas.nodes.find((n) => n.id === 'node-S7')).toBeUndefined()
		expect(s.canvas.nodes.find((n) => n.id === 'node-qc')).toBeUndefined()
	})

	it('F9：渲染关 + 说明单声称「已出片」⇒ repair 且 paid.runGenerate 零调用（付费在全部校验之后）', async () => {
		const runSpy = vi.fn()
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy }, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, RECEIPT_CLAIMED_FILM)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'degrade_honesty_violation' })
		expect(runSpy).not.toHaveBeenCalled()
	})
})

describe('N2 / N3 · 审片报告自证与渲染开关口径', () => {
	const prevRenderEnv = process.env.VIDEO_TIMELINE_RENDER_ENABLED
	beforeEach(() => { delete process.env.VIDEO_TIMELINE_RENDER_ENABLED })
	afterEach(() => {
		if (prevRenderEnv === undefined) delete process.env.VIDEO_TIMELINE_RENDER_ENABLED
		else process.env.VIDEO_TIMELINE_RENDER_ENABLED = prevRenderEnv
	})

	it('N2：说明单带「审片」二字 + 第二个无关产物 ⇒ repair missing_review_report（说明单不得自证）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, RECEIPT_SELF_CERTIFIED, UNRELATED_PRODUCT)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_review_report' })
		expect(tick).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
		expect(s.canvas.nodes.find((n) => n.id === 'node-S7')).toBeUndefined()
	})

	it('N3：渲染开时无说明单、只有成片节点 + 审片报告 ⇒ dispatch（不是 repair）', async () => {
		process.env.VIDEO_TIMELINE_RENDER_ENABLED = 'true'
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, FILM_NODE, FILM_REVIEW)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(start).toHaveBeenCalledWith({ sessionId: 'session-1', userId: 'owner-1', nodeId: 'node-S7' })
		expect(tick).toHaveBeenCalledTimes(1)
		expect(s.stages.find((x) => x.stageId === 'S7')!.artifactNodeIds).toBe(JSON.stringify(['node-S7', 'node-qc']))
	})

	it('N3：渲染开时仍要求审片报告（2 个成片节点均无审片标记 ⇒ repair missing_review_report）', async () => {
		process.env.VIDEO_TIMELINE_RENDER_ENABLED = 'true'
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		// ⚠️ 必须给 **2 个**产物（都不含审片标记）：只给 1 个会先命中「产物数 < 2」短路 ⇒
		//    断言落不到「审片报告必需」这条判定上（波 2 复审 W-N2：原用例恒真于短路）。
		svc.setStageDirective('chain-1', 'S7', {
			nodes: [
				{ nodeId: 'node-S7', content: FILM_NODE },
				{ nodeId: 'node-S7-2', content: FILM_NODE_2 },
			],
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S7', reason: 'missing_review_report' })
		// 交付执行零调用（连 start 都不能发生）
		expect(start).not.toHaveBeenCalled()
		expect(tick).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).not.toBe('done')
		expect(s.canvas.nodes.find((n) => n.id === 'node-S7')).toBeUndefined()
	})

	it('N3：渲染开时不套用降级文案口径（成片节点含「已渲染成片」且无「未出片」标记 ⇒ 仍 dispatch）', async () => {
		process.env.VIDEO_TIMELINE_RENDER_ENABLED = 'true'
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		injectS7(svc, '成片节点：drama-s01.mp4（720p / mp4），已渲染成片。', FILM_REVIEW)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
	})

	it('W-N1：不误伤（渲染关：审片报告节点排在说明单之前、正文罗列三要素 ⇒ dispatch）', async () => {
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		// ⚠️ 审片报告排在**前面**，且正文罗列了三要素（真实审片报告完全可能这么写）。
		//    波 2 的「排除首个三要素下标」会把审片报告当成说明单 ⇒ 合法交付被判 repair（W-N1 回归）。
		svc.setStageDirective('chain-1', 'S7', {
			nodes: [
				{ nodeId: 'node-qc', content: REVIEW_LISTING_ELEMENTS },
				{ nodeId: 'node-S7', content: DEGRADE_RECEIPT },
			],
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).toBe('done')
		expect(s.canvas.nodes.find((n) => n.id === 'node-qc')!.data.content).toBe(REVIEW_LISTING_ELEMENTS)
	})

	it('W-N1：不误伤（渲染开：审片报告节点排在前面、正文罗列三要素 ⇒ dispatch）', async () => {
		process.env.VIDEO_TIMELINE_RENDER_ENABLED = 'true'
		const s = makeState('S7')
		withS6Plan(s)
		const prisma = makePrisma(s)
		const tick = vi.fn(async () => ({ ok: true }))
		const start = vi.fn(async () => ({ ok: true }))
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never, { start } as never)
		await svc.confirmHardStage('chain-1', plan, 'S7')
		svc.setStageDirective('chain-1', 'S7', {
			nodes: [
				{ nodeId: 'node-qc', content: REVIEW_LISTING_ELEMENTS },
				{ nodeId: 'node-S7', content: FILM_NODE },
			],
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
		expect(s.stages.find((x) => x.stageId === 'S7')!.status).toBe('done')
	})
})
