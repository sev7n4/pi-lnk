import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { CHAIN_LENGTH_PROFILES, CHAIN_STAGE_IDS, compileChainPlan, type ChainPlan } from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CreationChainService } from './creation-chain.service'

/** 旧版摘要归一化（只含 `{format, stages, gates}`）——既有链的落库摘要就是它算出来的。 */
function legacyChainPlanDigest(plan: { format: string; stages: unknown; gates: unknown }): string {
	const normalized = JSON.stringify({ format: plan.format, stages: plan.stages, gates: plan.gates })
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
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

/** 最小 prisma 替身：只覆盖 `tick()` 读到的面（链行 / 阶段行 / 冻结门 / Story 行）。 */
function makeFakePrisma(opts: { planJson: string; planDigest: string; stages?: Array<{ stageId: string; status: string }> }) {
	const chain: FakeChain = {
		id: 'chain-1',
		sessionId: 'session-1',
		storyId: null,
		format: 'drama_short',
		planJson: opts.planJson,
		planDigest: opts.planDigest,
		state: 'running',
		currentStage: 'S1',
	}
	const stages = CHAIN_STAGE_IDS.map((stageId, idx) => ({
		stageId,
		status: opts.stages?.find((s) => s.stageId === stageId)?.status ?? 'pending',
		artifactNodeId: `node-${stageId}`,
		artifactNodeIds: null,
		artifactHash: `hash-${stageId}`,
		staleFromStage: null,
		autoRerunCount: 0,
		confirmed: true,
		detail: null,
		_idx: idx,
	}))
	const prisma = {
		creationChain: {
			findUnique: async () => ({ ...chain }),
			update: async ({ data }: { data: Partial<FakeChain> }) => {
				Object.assign(chain, data)
				return { ...chain }
			},
		},
		creationChainStage: {
			findMany: async () => stages.map((s) => ({ ...s })),
			updateMany: async () => ({ count: 0 }),
		},
		pendingInterruption: { findFirst: async () => null },
		story: { findFirst: async () => null, findUnique: async () => null },
		$transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
	}
	return { prisma, chain }
}

describe('P3-M2 篇幅参数：服务端接线与既有链兼容', () => {
	it('AC-1：生产 compilePlan 两个 format 的阶段契约逐字段相同、篇幅参数不同（长片仅调篇幅参数）', () => {
		const svc = new CreationChainService({} as never)
		const short = svc.compilePlan('drama_short')
		const long = svc.compilePlan('drama_long')
		expect(short.stages).toEqual(long.stages)
		expect(short.gates).toEqual(long.gates)
		expect(short.length).toEqual(CHAIN_LENGTH_PROFILES.drama_short)
		expect(long.length).toEqual(CHAIN_LENGTH_PROFILES.drama_long)
		expect(short.length).not.toEqual(long.length)
	})

	it('C9 兼容：既有链（库内 planJson 无 length）tick 不报 plan_digest_mismatch（摘要与旧版归一化逐字节一致）', async () => {
		const legacyPlan = JSON.parse(JSON.stringify(compileChainPlan('drama_short'))) as Record<string, unknown>
		delete legacyPlan.length
		const { prisma } = makeFakePrisma({
			planJson: JSON.stringify(legacyPlan),
			planDigest: legacyChainPlanDigest(legacyPlan as { format: string; stages: unknown; gates: unknown }),
			stages: CHAIN_STAGE_IDS.map((stageId) => ({ stageId, status: 'done' })),
		})
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'complete' })
	})

	it('AC-2c：库内 planJson 与落库摘要不一致（仅 length 不同）⇒ plan_digest_mismatch ⇒ needs_repair', async () => {
		const legacyPlan = JSON.parse(JSON.stringify(compileChainPlan('drama_short'))) as Record<string, unknown>
		delete legacyPlan.length
		// 落库摘要按「带 length 的计划」算（与库内 planJson 只差 length）⇒ 摘要必须因此不同。
		const { prisma } = makeFakePrisma({
			planJson: JSON.stringify(legacyPlan),
			planDigest: chainPlanDigest({
				...(legacyPlan as unknown as ChainPlan),
				length: CHAIN_LENGTH_PROFILES.drama_short,
			}),
			stages: CHAIN_STAGE_IDS.map((stageId) => ({ stageId, status: 'done' })),
		})
		const svc = new CreationChainService(prisma as never)
		const decision = await svc.tick('chain-1')
		expect(decision).toMatchObject({ kind: 'repair', stageId: 'S1', reason: 'plan_digest_mismatch' })
	})
})
