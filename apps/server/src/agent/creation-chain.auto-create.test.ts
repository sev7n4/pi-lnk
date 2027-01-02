import { describe, expect, it, vi } from 'vitest'
import { CHAIN_STAGE_IDS } from '@lnkpi/shared'
import { chainPlanDigest } from '@lnkpi/shared/creationChain.server'
import { CreationChainService } from './creation-chain.service'

/**
 * ⭐ 2026-12-29 裁决（A7）：**自动建链唯一触发点 = skill 参数卡的 `format` 结构化回答**。
 * 判据打在「用户回答参数卡」这条真实路径，⛔ 不做用户提示词关键词猜测，AC-9「非短剧画布不静默建链」保持。
 */

function fixture(opts: {
	questions?: unknown
	answers?: unknown
	gateStatus?: string
	hasStory?: boolean
	existingChain?: boolean
	priorGates?: Array<{ questionsJson?: string | null }>
} = {}) {
	const chain = opts.existingChain ? { id: 'chain-existing', sessionId: 'session-1' } : null
	const created = {
		id: 'chain-auto',
		sessionId: 'session-1',
		storyId: 'story-1',
		format: 'drama_short',
		planJson: '',
		planDigest: '',
		state: 'running',
		currentStage: 'S2',
	}
	const createdStages: Array<Record<string, unknown>> = []
	let storyRow: Record<string, unknown> | null = opts.hasStory === false ? null : {
		id: 'story-1', sessionId: 'session-1', userId: 'owner-1',
		title: '某剧', synopsis: '', episodeCount: 3,
	}
	const gate = opts.gateStatus === undefined ? {
		threadId: 'session-1',
		status: 'answered',
		questionsJson: JSON.stringify(opts.questions ?? [
			{ id: 'genre', question: '类型？', options: [] },
			{ id: 'format', question: '单集格式？', options: [] },
		]),
		answerJson: JSON.stringify(opts.answers ?? { genre: ['悬疑'], format: ['短剧 60–90 秒/集'] }),
	} : null
	const tx = {
		creationChain: {
			findFirst: vi.fn(async () => chain),
			create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => Object.assign(created, data)),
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
				return { id: storyRow?.id ?? 'story-1' }
			}),
		},
		session: {
			findUnique: vi.fn(async () => ({ title: '某剧' })),
		},
		pendingInterruption: {
			findFirst: vi.fn(async () => gate),
			findMany: vi.fn(async () => opts.priorGates ?? []),
		},
	}
	const prisma = {
		...tx,
		$transaction: vi.fn(async (fn: (c: typeof tx) => Promise<unknown>) => fn(tx)),
	}
	return { prisma, tx, created, createdStages }
}

describe('CreationChainService.autoCreateFromParameterAnswer（2026-12-29 裁决）', () => {
	it('A7-1：参数卡 format 回答 + Story 归属 ⇒ 自动建链一次，S1 即 done、cur=S2、runner 由 recover 纳入', async () => {
		const { prisma, tx, created, createdStages } = fixture()
		const svc = new CreationChainService(prisma as never)

		const result = await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')
		expect(result?.id).toBe('chain-auto')
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
		expect(created.state).toBe('running')
		expect(created.currentStage).toBe('S2')
		expect(created.storyId).toBe('story-1')
		expect(createdStages).toHaveLength(CHAIN_STAGE_IDS.length)
		expect(createdStages[0]).toMatchObject({ stageId: 'S1', status: 'done', confirmed: true })
		expect(createdStages.slice(1).every((s) => s.status === 'pending')).toBe(true)
		expect(created.planDigest).toBe(chainPlanDigest(JSON.parse(created.planJson as string)))
	})

	it('A7-2（幂等）：已有链 ⇒ 零重复建链、零 create 调用', async () => {
		const { prisma, tx } = fixture({ existingChain: true })
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe('chain-existing')
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})

	it('A7-3（D6，2027-01-02）：无 Story 归属但已作答短剧参数卡 ⇒ 自动补建 Story 并建链（普通用户新建项目可达）', async () => {
		const { prisma, tx, created } = fixture({ hasStory: false })
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.create).toHaveBeenCalledTimes(1)
		expect(tx.story.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ userId: 'owner-1', sessionId: 'session-1', title: '某剧' }),
		})
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-4（零猜测）：非参数卡门（无 format 题 / format 答案空 / 门未 answered）⇒ 不建链', async () => {
		for (const opts of [
			{ questions: [{ id: 'genre', question: '类型？' }] },
			{ answers: { genre: ['悬疑'], format: [] } },
			{ gateStatus: 'pending' },
		]) {
			const { prisma, tx } = fixture(opts)
			const svc = new CreationChainService(prisma as never)
			expect(await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')).toBeNull()
			expect(tx.creationChain.create).not.toHaveBeenCalled()
		}
	})

	it('A7-5（threadId 口径）：runtime 会话键 threadId ≠ sessionId 时按 threadId 查门', async () => {
		const { prisma, tx } = fixture()
		const svc = new CreationChainService(prisma as never)
		await svc.autoCreateFromParameterAnswer('session-1', 'owner-1', 'session-1:thread-a')
		const call = tx.pendingInterruption.findFirst.mock.calls[0]![0] as { where: { threadId: string } }
		expect(call.where.threadId).toBe('session-1:thread-a')
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-6（生产实测当前卡）：id=duration（单集时长按哪种标准？60–90 秒/集 短剧…）⇒ 自动建链', async () => {
		const { prisma, tx, created } = fixture({
			questions: [
				{ id: 'genre', question: '《裁决落地取证》走什么题材方向？', options: [{ label: '法纪悬疑', value: '法纪悬疑' }] },
				{
					id: 'duration',
					question: '单集时长按哪种标准？',
					options: [
						{ label: '60–90 秒/集 快节奏短剧（推荐）', value: '60-90s' },
						{ label: '3–5 分钟/集 短剧', value: '3-5min' },
						{ label: '10–15 分钟/集 长剧集', value: '10-15min' },
					],
				},
				{ id: 'visual', question: '后续视觉走什么画风？', options: [] },
			],
			answers: { genre: ['法纪悬疑'], duration: ['60-90s'], visual: ['写实影视风'] },
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-8（D6 复测实测形态）：门仅 genre 被作答 + 同线程早前门含短剧语义 ⇒ 自动补建 Story 并建链', async () => {
		const { prisma, tx, created } = fixture({
			hasStory: false,
			questions: [
				{
					id: 'genre',
					question: '选哪个原创题材方向？（我按它写 logline 与大纲）',
					options: [{ label: '都市情感反转（推荐）', value: '都市情感反转：前女友回归挑衅' }],
				},
			],
			answers: { genre: ['都市情感反转：前女友回归挑衅'] },
			priorGates: [
				{
					questionsJson: JSON.stringify([
						{
							id: 'subject',
							question: '短剧的题材/内容从哪来？',
							options: [{ label: '原创短剧（推荐）', value: '我来原创一个题材' }],
						},
					]),
				},
			],
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.create).toHaveBeenCalledTimes(1)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-9（零误建）：门仅 genre 被作答 + 线程内无短剧/漫剧语义门 ⇒ 不建链、不建 Story', async () => {
		const { prisma, tx } = fixture({
			hasStory: false,
			questions: [
				{ id: 'genre', question: '类型？', options: [{ label: '商业广告', value: '商业广告' }] },
			],
			answers: { genre: ['商业广告'] },
			priorGates: [
				{
					questionsJson: JSON.stringify([
						{ id: 'style', question: '画面风格？', options: [{ label: '写实', value: '写实' }] },
					]),
				},
			],
		})
		const svc = new CreationChainService(prisma as never)
		expect(await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')).toBeNull()
		expect(tx.story.create).not.toHaveBeenCalled()
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})

	it('A7-10（D6 s3 实测形态）：作答门是 script_freeze 冻结确认（无任何「短剧」字样/无 format 题）⇒ 自动补建 Story 并建链', async () => {
		const { prisma, tx, created } = fixture({
			hasStory: false,
			questions: [
				{
					id: 'plan_confirm',
					intent: 'script_freeze',
					question: '是否按此方案执行？',
					options: [{ label: '开始执行', value: 'execute' }],
				},
			],
			answers: { plan_confirm: ['execute'] },
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.create).toHaveBeenCalledTimes(1)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-11（D6 s3 实测形态）：本轮门为 direction（无短剧词）被作答 + 同线程近期门含 script_freeze ⇒ 触发建链', async () => {
		const { prisma, tx, created } = fixture({
			hasStory: false,
			questions: [
				{
					id: 'ep01_storyboard_scope',
					question: 'EP01 分镜先做几个镜头？',
					options: [{ label: '按标准 8–12 镜', value: 'standard' }],
				},
			],
			answers: { ep01_storyboard_scope: ['standard'] },
			priorGates: [
				{
					questionsJson: JSON.stringify([
						{
							id: 'plan_confirm',
							intent: 'script_freeze',
							question: '是否按此方案执行？',
							options: [{ label: '开始执行', value: 'execute' }],
						},
					]),
				},
			],
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.create).toHaveBeenCalledTimes(1)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('A7-12（零误建）：plan_confirm 门无 script_freeze intent + 线程内无短剧语义/无 script_freeze 门 ⇒ 不建链、不建 Story', async () => {
		const { prisma, tx } = fixture({
			hasStory: false,
			questions: [
				{
					id: 'plan_confirm',
					question: '是否按此方案执行？',
					options: [{ label: '开始执行', value: 'execute' }],
				},
			],
			answers: { plan_confirm: ['execute'] },
			priorGates: [
				{
					questionsJson: JSON.stringify([
						{ id: 'style', question: '画面风格？', options: [{ label: '写实', value: '写实' }] },
					]),
				},
			],
		})
		const svc = new CreationChainService(prisma as never)
		expect(await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')).toBeNull()
		expect(tx.story.create).not.toHaveBeenCalled()
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})

	it('A7-7（D6）：duration 参数卡命中且无 Story ⇒ 同款自动补建 Story 并建链', async () => {
		const { prisma, tx, created } = fixture({
			questions: [{ id: 'duration', question: '单集时长按哪种标准？', options: [{ label: '60–90 秒/集 短剧', value: '60-90s' }] }],
			answers: { duration: ['60-90s'] },
			hasStory: false,
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.create).toHaveBeenCalledTimes(1)
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})
})

describe('CreationChainService.autoCreateFromParameterAnswer · AC-10 集数写回（D9）', () => {
	const episodeQuestion = { id: 'episode_count', question: '一共多少集？', options: [{ label: '8 集', value: '8' }] }
	const baseQuestions = [
		{ id: 'genre', question: '类型？', options: [] },
		{ id: 'format', question: '单集格式？', options: [] },
		episodeQuestion,
	]
	const baseAnswers = { genre: ['悬疑'], format: ['短剧 60–90 秒/集'] }

	it('AC-10a：回答 `episode_count = 8 集` ⇒ 写回 Story.episodeCount=8，且先写回后建链', async () => {
		const { prisma, tx, created } = fixture({
			questions: baseQuestions,
			answers: { ...baseAnswers, episode_count: ['8 集'] },
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe(created.id)
		expect(tx.story.update).toHaveBeenCalledTimes(1)
		expect(tx.story.update).toHaveBeenCalledWith({ where: { id: 'story-1' }, data: { episodeCount: 8 } })
		const updateOrder = tx.story.update.mock.invocationCallOrder[0]!
		const createOrder = tx.creationChain.create.mock.invocationCallOrder[0]!
		expect(updateOrder).toBeLessThan(createOrder)
	})

	it('AC-10b：区间/多值（`8–12 集`）不是确定的 N ⇒ 不写回、不报错，仍正常建链', async () => {
		const { prisma, tx } = fixture({
			questions: baseQuestions,
			answers: { ...baseAnswers, episode_count: ['8–12 集'] },
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe('chain-auto')
		expect(tx.story.update).not.toHaveBeenCalled()
		expect(tx.creationChain.create).toHaveBeenCalledTimes(1)
	})

	it('AC-10c：越界/非法（`1 集` / `100 集`）⇒ 不写回（合法范围 2..99）', async () => {
		for (const value of ['1 集', '100 集']) {
			const { prisma, tx } = fixture({
				questions: baseQuestions,
				answers: { ...baseAnswers, episode_count: [value] },
			})
			const svc = new CreationChainService(prisma as never)
			await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')
			expect(tx.story.update).not.toHaveBeenCalled()
		}
	})

	it('AC-10d：同值回填 ⇒ 不产生无谓写（episodeCount 已相等）', async () => {
		const { prisma, tx } = fixture({
			questions: baseQuestions,
			answers: { ...baseAnswers, episode_count: ['3'] },
		})
		const svc = new CreationChainService(prisma as never)
		await svc.autoCreateFromParameterAnswer('session-1', 'owner-1')
		expect(tx.story.update).not.toHaveBeenCalled()
	})

	it('AC-10e：已有链时仍回填集数（幂等建链 + 集数修正）', async () => {
		const { prisma, tx } = fixture({
			existingChain: true,
			questions: baseQuestions,
			answers: { ...baseAnswers, episode_count: ['12 集'] },
		})
		const svc = new CreationChainService(prisma as never)
		expect((await svc.autoCreateFromParameterAnswer('session-1', 'owner-1'))?.id).toBe('chain-existing')
		expect(tx.story.update).toHaveBeenCalledWith({ where: { id: 'story-1' }, data: { episodeCount: 12 } })
		expect(tx.creationChain.create).not.toHaveBeenCalled()
	})
})
