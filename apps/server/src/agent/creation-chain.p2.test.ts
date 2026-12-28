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
		pendingInterruption: { findFirst: vi.fn(async () => null) },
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
		const svc = new CreationChainService(prisma as never, {}, undefined, { tick } as never)
		await svc.tick('chain-1')
		expect(s.chain.state).toBe('awaiting_user')
		await svc.confirmHardStage('chain-1', plan, 'S7')
		expect(s.chain.state).toBe('running')
		injectS7(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S7' })
	})
})
