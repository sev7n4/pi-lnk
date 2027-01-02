import { describe, expect, it, vi } from 'vitest'
import {
	CHAIN_STAGE_IDS,
	STORYBOARD_SCRIPT_VERSION,
	decideChainStep,
	deliveryPlanDigest,
	serializeStoryboardScriptToTable,
	validateChainPlan,
	validateDeliveryPlan,
	type ChainPlan,
	type ChainStageId,
	type StoryboardScript,
} from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CreationChainService } from './creation-chain.service'

const HEADER = '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|'
const TABLE = [
	HEADER,
	SEP,
	'| V01·S01 | [0-3s] 车厢全景推近 | MS | 平视 | 主体 | static | 3s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
	'| V01·S02 | [0-4s] 手机滑落 | MS | 平视 | 主体 | static | 4s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
	'| S03 | [0-5s] 苏晚抬头 | MS | 平视 | 主体 | static | 5s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
].join('\n')
const INVALID_TABLE = [
	HEADER,
	SEP,
	'| S01 | [0-3s] 甲 | MS | 平视 | 主体 | static | 5s | 变化 | 调度 | 静默 | 雨夜冷光·锚点 |',
].join('\n')

const TIMELINE_EXPORT = {
	fileName: 'drama-s6',
	resolution: '720p' as const,
	format: 'mp4' as const,
	volume: 1,
	muted: false,
	keepFullAudioTail: true,
}

const ANCHOR: Record<ChainStageId, ChainPlan['stages'][number]['outputAnchor']> = {
	S1: 'story_row', S2: 'outline_text', S3: 'episode_synopsis_text', S4: 'script_text_frozen',
	S5: 'storyboard_table', S6: 'delivery_plan', S7: 'degrade_delivery',
}
const plan: ChainPlan = {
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

interface FakeState {
	chain: Record<string, unknown>
	stages: Array<Record<string, any>>
	canvas: { nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>; edges: unknown[] }
	stagedActions: string | null
	sessionUpdates: number
}

function makeState(through: ChainStageId): FakeState {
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
		stagedActions: null,
		sessionUpdates: 0,
	}
}

function makePrisma(s: FakeState) {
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
			findUnique: vi.fn(async () => ({ id: 'session-1', userId: 'owner-1', canvasData: JSON.stringify(s.canvas), stagedActions: s.stagedActions })),
			update: vi.fn(async ({ data }: { data: { canvasData?: string } }) => {
				s.sessionUpdates += 1
				if (data.canvasData) s.canvas = JSON.parse(data.canvasData)
				return { id: 'session-1' }
			}),
		},
	}
	return { ...tx, $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) }
}

function injectS5(
	svc: CreationChainService,
	overrides: Partial<{
		table: string
		content: string
		assetNodeIds: string[]
		nodeBindings: Record<string, string>
		script: StoryboardScript
	}> = {},
) {
	const table = overrides.table ?? TABLE
	svc.setStageDirective('chain-1', 'S5', {
		nodeId: 'node-S5',
		content: overrides.content ?? table,
		storyboard: {
			table,
			modelKey: 'seedance-2.0',
			assetNodeIds: overrides.assetNodeIds ?? ['asset-v01', 'asset-s03'],
			nodeBindings: overrides.nodeBindings ?? { V01: 'asset-v01', S03: 'asset-s03' },
			...(overrides.script ? { script: overrides.script } : {}),
		},
	})
}

function withAssets(s: FakeState) {
	s.canvas.nodes.push(
		{ id: 'asset-v01', type: 'image', position: { x: 0, y: 0 }, data: { role: '基准卡' } },
		{ id: 'asset-s03', type: 'image', position: { x: 0, y: 0 }, data: { role: '静帧' } },
	)
}

describe('CreationChainService P1 (S5 机检 + S6 确定性编译)', () => {
	it('S5 缺机检输入（无 storyboard）⇒ repair「storyboard_input_missing」，不得只凭正文标 done（AC-4）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		svc.setStageDirective('chain-1', 'S5', { nodeId: 'node-S5', content: TABLE })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_input_missing' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S5 镜头表 Σbeat ≠ 时长 ⇒ needs_repair 且零画布写入（AC-4）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc, { table: INVALID_TABLE })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_table_invalid' })
		expect(s.sessionUpdates).toBe(0)
		expect(s.chain.state).toBe('needs_repair')
	})

	it('S5 directive 声明的镜头表与落库正文不一致 ⇒ repair「storyboard_table_drift」（机检输入不得与正文漂移）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		// 正文是合法镜头表，但 directive 声明的镜头表是漂移版 ⇒ 必须判漂移，不得静默采信其一
		injectS5(svc, { table: INVALID_TABLE, content: TABLE })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_table_drift' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S5 绑定目标不在资产清单内 ⇒ needs_repair（AC-4 / 裁决 4 禁自动付费补图）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc, { assetNodeIds: ['asset-v01'] })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_asset_anchor_missing' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S6 自报「结构合法但内容漂移」的 deliveryPlan ⇒ needs_repair 且零 deliveryPlan 落库（AC-5 变异可证伪）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })

		// 结构合法（validateDeliveryPlan PASS）但时长被改 ⇒ digest 与确定性重算不同
		const drifted = {
			version: 1,
			kind: 'simple',
			goal: '剧情七步链路交付计划',
			confirmKind: 'execution',
			preflight: { checks: [] },
			clips: [{ role: 'V01', durationSec: 99, beats: ['[0-3s] 甲'], modelKey: 'seedance-2.0', nodeId: 'asset-v01', audio: 'none' }],
			timeline: {
				title: '剧情七步链路交付计划',
				sourceNodeIds: ['asset-v01'],
				export: TIMELINE_EXPORT,
			},
			budget: { estimatedSeconds: 99 },
			repairPolicy: 'auto_then_ask',
		}
		expect(validateDeliveryPlan(drifted).ok).toBe(true)
		svc.setStageDirective('chain-1', 'S6', {
			nodeId: 'node-S6',
			deliveryPlan: drifted,
			compilePlan: { modelKey: 'seedance-2.0', timelineExport: TIMELINE_EXPORT },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S6', reason: 'delivery_plan_drift' })
		expect(s.canvas.nodes.find((n) => n.id === 'node-S6')).toBeUndefined()
	})

	it('S6 自报结构非法的 deliveryPlan ⇒ needs_repair（AC-5）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })

		svc.setStageDirective('chain-1', 'S6', {
			nodeId: 'node-S6',
			deliveryPlan: { fake: 'self-reported' },
			compilePlan: { modelKey: 'seedance-2.0', timelineExport: TIMELINE_EXPORT },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S6', reason: 'delivery_plan_drift' })
		expect(s.canvas.nodes.find((n) => n.id === 'node-S6')).toBeUndefined()
	})

	it('S6 modelKey 与 S5 不一致 ⇒ repair「model_key_mismatch」（duration.max 口径不得漂移）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })

		svc.setStageDirective('chain-1', 'S6', {
			nodeId: 'node-S6',
			compilePlan: { modelKey: 'seedance-1.5', timelineExport: TIMELINE_EXPORT },
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'repair', stageId: 'S6', reason: 'model_key_mismatch' })
		expect(s.canvas.nodes.find((n) => n.id === 'node-S6')).toBeUndefined()
	})

	it('S5 资产清单为空且无绑定 ⇒ repair「storyboard_asset_anchor_missing」（空清单不得放行）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc, { assetNodeIds: [], nodeBindings: {} })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_asset_anchor_missing' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S5 资产节点不存在且无绑定 ⇒ repair「storyboard_asset_anchor_missing」（存在性独立生效）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc, { assetNodeIds: ['missing-asset'], nodeBindings: {} })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_asset_anchor_missing' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S5 资产节点类型非 image/text ⇒ repair「storyboard_asset_anchor_missing」（类型独立生效）', async () => {
		const s = makeState('S5')
		withAssets(s)
		s.canvas.nodes.push({ id: 'asset-bad', type: 'video', position: { x: 0, y: 0 }, data: {} })
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc, { assetNodeIds: ['asset-bad'], nodeBindings: {} })
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_asset_anchor_missing' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('S6 确定性编译：DeliveryPlan 落库、hash=deliveryPlanDigest、下一 tick advance（AC-5 / §6.1）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never)
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })

		svc.setStageDirective('chain-1', 'S6', {
			nodeId: 'node-S6',
			compilePlan: { modelKey: 'seedance-2.0', timelineExport: TIMELINE_EXPORT },
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S6' })
		const s6 = s.stages.find((x) => x.stageId === 'S6')!
		const planNode = s.canvas.nodes.find((n) => n.id === 'node-S6')!
		expect(planNode.data.deliveryPlan).toBeDefined()
		expect(s6.artifactHash).toBe(deliveryPlanDigest(planNode.data.deliveryPlan as never))
		// ⭐ clips[] 与镜头表逐行对齐（硬编码期望，不与桩编译器自比）：分组 V01 合并为一段 7s，裸镜 S03 一镜一节点
		const clips = (planNode.data.deliveryPlan as { clips: Array<{ role: string; durationSec: number; nodeId?: string }> }).clips
		expect(clips.map((c) => c.role)).toEqual(['V01', 'S03'])
		expect(clips.map((c) => c.durationSec)).toEqual([7, 5])
		expect(clips.map((c) => c.nodeId)).toEqual(['asset-v01', 'asset-s03'])
		expect((planNode.data.deliveryPlan as { timeline: { sourceNodeIds: string[] } }).timeline.sourceNodeIds)
			.toEqual(['asset-v01', 'asset-s03'])
		expect(validateChainPlan(plan).ok).toBe(true)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.stages.find((s) => s.stageId === 'S6')?.artifactHash)
			.toBe(deliveryPlanDigest(planNode.data.deliveryPlan as never))
		// S6 锚点核验通过 ⇒ 首个未完成阶段推进到 S7 硬门（不再停在 S6）
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'handoff', stageId: 'S7' })
	})

	it('S5 自动重跑零 runGenerate 调用（裁决 4 付费隔离）', async () => {
		const runSpy = vi.fn()
		const s = makeState('S5')
		for (const row of s.stages) {
			if (CHAIN_STAGE_IDS.indexOf(row.stageId) < CHAIN_STAGE_IDS.indexOf('S5')) {
				row.status = 'done'
				row.artifactNodeId = `node-${row.stageId}`
				row.artifactHash = `hash-${row.stageId}`
			}
		}
		s.stages.find((x) => x.stageId === 'S5')!.status = 'stale'
		s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount = 0
		withAssets(s)
		const prisma = makePrisma(s)
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy })
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		expect(runSpy).not.toHaveBeenCalled()
		expect(s.stages.find((x) => x.stageId === 'S5')!.autoRerunCount).toBe(1)
	})
})

describe('CreationChainService S5 机检 · 结构化分镜脚本（AC-5）', () => {
	function scriptFixture(): StoryboardScript {
		const beat = (startSec: number, endSec: number, action: string) => ({
			startSec,
			endSec,
			action,
			lighting: '冷蓝荧光',
			camera: '固定机位中景',
			dialogue: [],
			sound: [],
		})
		return {
			version: STORYBOARD_SCRIPT_VERSION,
			episode: 1,
			durationSec: 12,
			aspectRatio: '16:9',
			units: [
				{ unitId: '01', durationSec: 7, beats: [beat(0, 3, '车厢全景推近'), beat(3, 7, '手机滑落')] },
				{ unitId: '02', durationSec: 5, beats: [beat(0, 5, '苏晚抬头')] },
			],
		}
	}

	function withScriptAssets(s: FakeState) {
		s.canvas.nodes.push(
			{ id: 'asset-v01', type: 'image', position: { x: 0, y: 0 }, data: { role: '基准卡' } },
			{ id: 'asset-v02', type: 'image', position: { x: 0, y: 0 }, data: { role: '基准卡' } },
		)
	}

	it('script 合法且与 table/content 逐字一致 ⇒ 通过机检并 dispatch', async () => {
		const script = scriptFixture()
		const table = serializeStoryboardScriptToTable(script)
		const s = makeState('S5')
		withScriptAssets(s)
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc, {
			script,
			table,
			content: table,
			assetNodeIds: ['asset-v01', 'asset-v02'],
			nodeBindings: { V01: 'asset-v01', V02: 'asset-v02' },
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })
	})

	it('script 违反规则（时间线缺口）⇒ repair「storyboard_script_invalid」且零画布写入', async () => {
		const script = scriptFixture()
		script.units[0]!.beats[1]!.startSec = 4
		const table = serializeStoryboardScriptToTable(scriptFixture())
		const s = makeState('S5')
		withScriptAssets(s)
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc, {
			script,
			table,
			content: table,
			assetNodeIds: ['asset-v01', 'asset-v02'],
			nodeBindings: { V01: 'asset-v01', V02: 'asset-v02' },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_script_invalid' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('script 与 table 漂移（改 script 不改 table）⇒ repair「storyboard_form_table_drift」', async () => {
		const script = scriptFixture()
		const table = serializeStoryboardScriptToTable(script)
		script.units[0]!.beats[0]!.action = '改过的动作描述'
		const s = makeState('S5')
		withScriptAssets(s)
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc, {
			script,
			table,
			content: table,
			assetNodeIds: ['asset-v01', 'asset-v02'],
			nodeBindings: { V01: 'asset-v01', V02: 'asset-v02' },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_form_table_drift' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('script 与 table 一致但 content 被改 ⇒ repair「storyboard_form_table_drift」', async () => {
		const script = scriptFixture()
		const table = serializeStoryboardScriptToTable(script)
		const s = makeState('S5')
		withScriptAssets(s)
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc, {
			script,
			table,
			content: `${table}\n\n手改补注`,
			assetNodeIds: ['asset-v01', 'asset-v02'],
			nodeBindings: { V01: 'asset-v01', V02: 'asset-v02' },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_form_table_drift' })
	})

	it('只有 table 无 script ⇒ 旧路径行为不变（dispatch）', async () => {
		const s = makeState('S5')
		withAssets(s)
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc)
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })
	})
})

describe('CreationChainService S5 机检 · 剧本忠实度硬门（2027-01-02，缺陷 D1）', () => {
	const EP_SCRIPT_TITLE = 'EP01 剧本 · 杯盏之间'
	const EP_SCRIPT = ['EP01 剧本', '林晚：我们离婚吧。'].join('\n')
	const row = (audio: string) =>
		`| V01·S01 | [0-3s] 施压：提出离婚 | MS | 平视 | 林晚 | static | 3s | 把协议推过去 | 两人对峙 | ${audio} | 雨夜冷光·协议在桌 |`
	const tableWith = (audio: string) => [HEADER, SEP, row(audio)].join('\n')

	function stateWithScript() {
		const s = makeState('S5')
		withAssets(s)
		s.canvas.nodes.push({
			id: 'node-ep01-script',
			type: 'text',
			position: { x: 0, y: 0 },
			data: { title: EP_SCRIPT_TITLE, content: EP_SCRIPT },
		})
		return s
	}

	it('镜头表漏掉剧本台词（Audio 写静默）⇒ repair「storyboard_fidelity_invalid」且零画布写入', async () => {
		const s = stateWithScript()
		const svc = new CreationChainService(makePrisma(s) as never)
		injectS5(svc, {
			table: tableWith('静默'),
			content: tableWith('静默'),
			assetNodeIds: ['asset-v01'],
			nodeBindings: { V01: 'asset-v01' },
		})
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S5', reason: 'storyboard_fidelity_invalid' })
		expect(s.sessionUpdates).toBe(0)
	})

	it('镜头表把剧本台词逐字写进 Audio ⇒ 通过机检并 dispatch', async () => {
		const s = stateWithScript()
		const svc = new CreationChainService(makePrisma(s) as never)
		const good = tableWith('林晚：我们离婚吧。')
		injectS5(svc, {
			table: good,
			content: good,
			assetNodeIds: ['asset-v01'],
			nodeBindings: { V01: 'asset-v01' },
		})
		expect(await svc.tick('chain-1')).toMatchObject({ kind: 'dispatch', stageId: 'S5' })
	})
})
