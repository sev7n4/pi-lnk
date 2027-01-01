/** Web-safe 纯逻辑（零 node 内建依赖）；node:crypto 版 chainPlanDigest 见
 * ./creationChain.server.ts（subpath export，barrel 不 re-export）。 */
export const CHAIN_STAGE_IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] as const
export type ChainStageId = (typeof CHAIN_STAGE_IDS)[number]
export type ChainFormat = 'drama_short' | 'drama_long'
export type ChainArtifactKind =
	| 'brief' | 'story_row' | 'outline_text' | 'episode_synopsis_text'
	| 'script_text_frozen' | 'storyboard_table' | 'delivery_plan' | 'degrade_delivery'
export type ChainConfirmation = 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
export type ChainExecutionState = 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'
export type ChainStageStatus = 'pending' | 'running' | 'done' | 'stale' | 'failed'

export interface ChainStageContract {
	stageId: ChainStageId
	inputAnchor: readonly ChainArtifactKind[]
	outputAnchor: ChainArtifactKind
	confirmation: ChainConfirmation
	paid: boolean
	dependsOn: readonly ChainStageId[]
}

/** 篇幅参数（spec P3 D1）：**skill 散文是 SSOT**，这里是机读镜像；
 *  双向钉死由门禁 `scripts/verify-drama-length-profile-contract.ts` 负责（skill 改 ⇒ 门禁红）。 */
export interface ChainLengthProfile {
	/** 单集时长目标区间（秒）；长片侧不约束单集时长 ⇒ 缺省 */
	episodeDurationSec?: { min: number; max: number }
	/** 单集字数目标区间（中文字）；短剧侧约束 */
	episodeChars?: { min: number; max: number }
	/** 三幕占比（长片侧）；缺省 = 不约束 */
	actRatios?: readonly number[]
	/** 全剧最少可视化 beat（长片侧） */
	minVisualBeats?: number
}

/** 篇幅参数常量（数值逐字取自 `skills/drama-script-writing/SKILL.md` 散文，禁造数）：
 *  - 短剧：单集 60–90 秒 / 单集 150–220 字；
 *  - 长剧集：三幕 25% / 50% / 25% / 全剧至少 9 个可视化 beat。
 *  ⛔ 卡点集数（一卡 8–12 集 / 二卡 26–30 集）是**卡点位置**不是单剧总集数 ⇒ 不进本表；
 *  ⛔ 实际集数是 `Story.episodeCount` 既有列的实例值 ⇒ 不进本表（禁造数 + 禁双真值）。 */
export const CHAIN_LENGTH_PROFILES: Record<ChainFormat, ChainLengthProfile> = {
	drama_short: {
		episodeDurationSec: { min: 60, max: 90 },
		episodeChars: { min: 150, max: 220 },
	},
	drama_long: {
		actRatios: [0.25, 0.5, 0.25],
		minVisualBeats: 9,
	},
}

export interface ChainPlan {
	format: ChainFormat
	stages: ChainStageContract[]
	gates: { soft: 'S1'; hardFreeze: 'S4'; hardExecute: 'S7' }
	/** 篇幅参数（约束区间，来自 skill 散文 SSOT）：进计划 ⇒ 进摘要 ⇒ 链内不可切换（AC-2a）。
	 *  ⚠️ **类型面可选**（可选 ⇒ 诚实）：既有链（落库 `planJson` 无 `length`）在运行时**确实缺** length，
	 *  若这里写成必填就是「类型谎报」⇒ 将来消费方写 `plan.length.episodeDurationSec.min` 会在旧链上拿到
	 *  `undefined` 而 TS 不拦 ⇒ 运行时崩。
	 *  ⛔ 消费方**不得**直接读 `plan.length` ⇒ 一律走 `resolveChainLength(plan)`（唯一安全读入口，见下）。 */
	length?: ChainLengthProfile
}

export interface ChainStageFact {
	stageId: ChainStageId
	status: ChainStageStatus
	artifactNodeId?: string
	/** S3「一集一节点」等多产物阶段的锚点节点全集（spec §5.2 / AC-2）。 */
	artifactNodeIds?: string[]
	staleFromStage?: string
	artifactHash?: string
	autoRerunCount: number
	confirmed?: boolean
	/** 阶段失败/停滞精确原因（内存 facts；取自既有 `CreationChainStage.detail`，零迁移）。 */
	detail?: string
}

export interface ChainExecutionFacts {
	planDigest: string
	state: ChainExecutionState
	stages: ChainStageFact[]
	storyContentHash?: string
	storyLockedVersion?: number
	pendingScriptFreezeApproved: boolean
}

/** 逐集层阶段闭集（spec 2027-01-01-per-episode-impact-rerun-design.md §5.2；P2-b 扩 S5）：
 *  S3/S4 一集一节点（`EPnn 梗概` / `EPnn 剧本`）；S5 集号来源 = `data.storyboard.script.episode`
 *  （spec `2027-01-01-p2b-storyboard-per-episode-design.md` D1）；S1/S2/S6/S7 无逐集载体。 */
export const CHAIN_PER_EPISODE_STAGES: readonly ChainStageId[] = ['S3', 'S4', 'S5']

/** 集内作用域附加字段（spec §5.2 / §5.6）：episode 请求专属；`downstreamUnscopedStages`
 *  是「受影响但无法按集切割」的整段下游（P2-b 后 S5 已逐集化 ⇒ 收窄为 S6/S7），
 *  服务端**不**标 stale，只显式披露（D6）。 */
export interface ChainEpisodeScope {
	episode: number
	downstreamUnscopedStages: ChainStageId[]
}

export interface ChainImpact {
	affectedStages: ChainStageId[]
	affectedNodeIds: string[]
	autoRerunStages: ChainStageId[]
	manualConfirmStages: ChainStageId[]
	requireReconfirm: boolean
	episodeScoped?: ChainEpisodeScope
}

export const CHAIN_AUTO_RERUN_MAX = 3
export const CHAIN_AUTO_RERUN_ELIGIBLE: readonly ChainStageId[] = ['S2', 'S3', 'S5', 'S6']

/** 修复重入证据键（D-R1：必须是**前置条件名**，不是动作 kind）。
 *  'impact_reconfirmed' = 事实态「影响面已重新确认」，对应 POST /api/creation-chains/:id/impact/confirm 的用户显式确认。 */
export const CHAIN_REENTRY_PRECONDITIONS = ['impact_reconfirmed'] as const
export type ChainReentryPrecondition = (typeof CHAIN_REENTRY_PRECONDITIONS)[number]

/** §5.2 每阶段唯一输出产物锚点类型（spec §8.1 校验依据）。 */
const CHAIN_STAGE_OUTPUT_ANCHOR: Record<ChainStageId, ChainArtifactKind> = {
	S1: 'story_row',
	S2: 'outline_text',
	S3: 'episode_synopsis_text',
	S4: 'script_text_frozen',
	S5: 'storyboard_table',
	S6: 'delivery_plan',
	S7: 'degrade_delivery',
}
/** §5.2 每阶段输入产物锚点类型（spec §8.1 校验依据）。 */
const CHAIN_STAGE_INPUT_ANCHOR: Record<ChainStageId, readonly ChainArtifactKind[]> = {
	S1: ['brief'],
	S2: ['story_row'],
	S3: ['outline_text'],
	S4: ['episode_synopsis_text'],
	S5: ['script_text_frozen'],
	S6: ['storyboard_table'],
	S7: ['delivery_plan'],
}
const CHAIN_STAGE_INDEX = new Map<string, number>(CHAIN_STAGE_IDS.map((id, i) => [id, i]))

/** 编译链计划（spec P3 D2 / C7）：**两个 format 的阶段契约逐字段完全相同**，只差 `length`
 *  ⇒ 长片仅调篇幅参数（AC-1）。服务端 `CreationChainService.compilePlan` 委托本函数，
 *  避免阶段契约在两处各写一份（双真值）。
 *  ⚠️ 返回类型收窄为 `ChainPlan & { length: ChainLengthProfile }` ⇒ **新编译出来的计划在类型面
 *  必须带 length**（生产侧唯一构造器 ⇒ 新链不会缺）；而 `ChainPlan` 本身仍把 length 标成可选
 *  （既有链落库无 length ⇒ 类型面诚实）。 */
export function compileChainPlan(format: ChainFormat): ChainPlan & { length: ChainLengthProfile } {
	const length = CHAIN_LENGTH_PROFILES[format]
	if (!length) throw new Error(`invalid chain format: ${String(format)}`)
	const plan: ChainPlan & { length: ChainLengthProfile } = {
		format,
		stages: CHAIN_STAGE_IDS.map((stageId, idx) => ({
			stageId,
			inputAnchor: idx === 0 ? ['brief'] : [CHAIN_STAGE_OUTPUT_ANCHOR[CHAIN_STAGE_IDS[idx - 1]]],
			outputAnchor: CHAIN_STAGE_OUTPUT_ANCHOR[stageId],
			confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
			paid: stageId === 'S7',
			dependsOn: idx === 0 ? [] : [CHAIN_STAGE_IDS[idx - 1]],
		})),
		gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
		length,
	}
	return plan
}

/** 篇幅参数（`length`）的**唯一安全读入口**：消费方**不得**直接读 `plan.length`
 *  （`ChainPlan.length` 类型面可选 ⇒ 直接解引用会拿到 `undefined`）。
 *  - **有** `length`（新链）⇒ 原样返回（计划自带的约束优先）；
 *  - **无** `length`（既有链：落库 `planJson` 无该字段）⇒ 回落到 `CHAIN_LENGTH_PROFILES[plan.format]`
 *    （同 format 的 skill 散文 SSOT ⇒ 旧链也能拿到正确篇幅约束；**禁造数**：不新造常量、不硬编码单一值）；
 *  - `plan.format` 非法（不是 `drama_short` / `drama_long`）⇒ **抛错**（不返回 undefined、不瞎猜默认）。
 *  ⛔ 本函数**只读不写**：绝不把回落值写回 plan —— 写入会改摘要 ⇒ 既有链全部变 `needs_repair`
 *  （`validateChainPlan` 同理：不得补齐 length）。 */
export function resolveChainLength(plan: ChainPlan): ChainLengthProfile {
	const fallback = CHAIN_LENGTH_PROFILES[plan.format]
	if (!fallback) throw new Error(`resolveChainLength: invalid chain format: ${String(plan.format)}`)
	return plan.length ?? fallback
}

/** 结构化等值（不依赖键序）：用于 `length` 的逐字段等价判定。 */
function sameStructure(a: unknown, b: unknown): boolean {
	if (a === b) return true
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false
		return a.every((x, i) => sameStructure(x, b[i]))
	}
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		const ka = Object.keys(a as object).sort()
		const kb = Object.keys(b as object).sort()
		if (ka.join(',') !== kb.join(',')) return false
		return ka.every((k) => sameStructure(
			(a as Record<string, unknown>)[k],
			(b as Record<string, unknown>)[k],
		))
	}
	return false
}

/** `length` 必须是 `CHAIN_LENGTH_PROFILES[format]` 的**等价物**（逐字段 + 键存在性）：
 *  不接受自造区间，也不接受混入别的 format 的约束（spec D2 / C8）。 */
function lengthProfileErrors(actual: unknown, expected: ChainLengthProfile): string[] {
	if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return ['length must be object']
	const a = actual as Record<string, unknown>
	const e = expected as unknown as Record<string, unknown>
	const errors: string[] = []
	for (const key of Object.keys(e)) {
		if (!(key in a)) {
			errors.push(`length.${key} missing`)
			continue
		}
		if (!sameStructure(a[key], e[key])) {
			errors.push(`length.${key} must equal ${JSON.stringify(e[key])}`)
		}
	}
	for (const key of Object.keys(a)) {
		if (!(key in e)) errors.push(`length.${key} is not allowed for this format`)
	}
	return errors
}

export function validateChainPlan(raw: unknown): { ok: true; plan: ChainPlan } | { ok: false; errors: string[] } {
	const errors: string[] = []
	if (!raw || typeof raw !== 'object') return { ok: false, errors: ['plan must be object'] }
	const p = raw as Partial<ChainPlan>
	if (p.format !== 'drama_short' && p.format !== 'drama_long') errors.push('format must be drama_short | drama_long')
	if (!Array.isArray(p.stages) || p.stages.map((s) => s?.stageId).join(',') !== CHAIN_STAGE_IDS.join(',')) {
		errors.push('stages must be exactly S1..S7 in order')
	}
	const gates = p.gates
	if (gates?.soft !== 'S1' || gates?.hardFreeze !== 'S4' || gates?.hardExecute !== 'S7') {
		errors.push('gates must be S1 soft + S4 hardFreeze + S7 hardExecute')
	}
	// 篇幅参数校验：**只在 length 存在时比对** ⇒ 既有链（落库 planJson 无 length）保持放行（兼容）。
	// ⛔ **不得**在这里补齐/填充 `length`（哪怕回落值）⇒ 补齐会改掉摘要 ⇒ 既有链全部变 `needs_repair`。
	//    需要篇幅参数的消费方走 `resolveChainLength(plan)`（读取侧回落，零写入）。
	if (p.length !== undefined && (p.format === 'drama_short' || p.format === 'drama_long')) {
		errors.push(...lengthProfileErrors(p.length, CHAIN_LENGTH_PROFILES[p.format]))
	}
	for (const s of Array.isArray(p.stages) ? p.stages : []) {
		const expected = s?.stageId === 'S1' ? 'soft'
			: s?.stageId === 'S4' ? 'hard_freeze'
			: s?.stageId === 'S7' ? 'hard_execute' : 'none'
		if (s?.confirmation !== expected) errors.push(`${s?.stageId}: confirmation must be ${expected}`)
		if (s?.paid !== (s?.stageId === 'S7')) errors.push(`${s?.stageId}: paid flag mismatch`)
		const stageIndex = CHAIN_STAGE_INDEX.get(s?.stageId)
		const expectedOutput = stageIndex !== undefined ? CHAIN_STAGE_OUTPUT_ANCHOR[s.stageId] : undefined
		if (expectedOutput !== undefined && s.outputAnchor !== expectedOutput) {
			errors.push(`${s.stageId}: outputAnchor must be ${expectedOutput}`)
		}
		const expectedInput = stageIndex !== undefined ? CHAIN_STAGE_INPUT_ANCHOR[s.stageId] : undefined
		if (expectedInput !== undefined && (!Array.isArray(s?.inputAnchor)
			|| s.inputAnchor.join(',') !== expectedInput.join(','))) {
			errors.push(`${s?.stageId}: inputAnchor must be [${expectedInput.join(', ')}]`)
		}
		if (!Array.isArray(s?.dependsOn)) {
			errors.push(`${s?.stageId}: dependsOn must be array`)
		} else if (stageIndex !== undefined) {
			for (const dep of s.dependsOn) {
				const depIndex = CHAIN_STAGE_INDEX.get(dep)
				if (depIndex === undefined || depIndex >= stageIndex) {
					errors.push(`${s.stageId}: dependsOn must reference earlier stage in S1..S7`)
				}
			}
		}
	}
	return errors.length ? { ok: false, errors } : { ok: true, plan: p as ChainPlan }
}

/** spec §6.2 / §8.4：沿 ChainPlan.dependsOn 反向边做传递闭包 BFS（不假设阶段线性）。
 *  spec 2027-01-01-per-episode-impact-rerun-design.md §5.2：`opts.episode` 走集内作用域（D2）——
 *  只作用于逐集层闭包（S3k→S4k），执行者是「agent 重写该集 + 下一 tick」，不走 stale/autoRerun；
 *  无 episode 时行为与原实现逐字段相同（回归面为零）。episode 范围校验在服务端（§5.1 D1）。 */
export function chainImpact(plan: ChainPlan, fromStage: ChainStageId, opts?: { episode?: number }): ChainImpact {
	if (opts?.episode != null) return chainEpisodeImpact(plan, fromStage, opts.episode)
	const dependents = new Map<ChainStageId, ChainStageId[]>()
	for (const contract of plan.stages) {
		for (const dep of contract.dependsOn) {
			const list = dependents.get(dep) ?? []
			list.push(contract.stageId)
			dependents.set(dep, list)
		}
	}
	const reachable = new Set<ChainStageId>()
	const queue: ChainStageId[] = [fromStage]
	for (let head = 0; head < queue.length; head++) {
		for (const next of dependents.get(queue[head]!) ?? []) {
			if (reachable.has(next)) continue
			reachable.add(next)
			queue.push(next)
		}
	}
	const affectedStages = CHAIN_STAGE_IDS.filter((s) => reachable.has(s))
	const eligible = new Set<string>(CHAIN_AUTO_RERUN_ELIGIBLE)
	// 若闭包含 S4，S4 本身不进入自动重跑集合；下游 S5/S6 仍可自动重跑。
	const autoRerunStages = affectedStages.filter((s) =>
		eligible.has(s) && !plan.stages.find((c) => c.stageId === s)?.paid,
	)
	const autoSet = new Set(autoRerunStages)
	const manualConfirmStages = affectedStages.filter((s) => !autoSet.has(s))
	return {
		affectedStages,
		affectedNodeIds: [],
		autoRerunStages,
		manualConfirmStages,
		requireReconfirm: manualConfirmStages.includes('S4') || manualConfirmStages.includes('S7'),
	}
}

/** 集内作用域（spec §5.2 D2）：逐集层闭包 = 整段闭包 ∩ CHAIN_PER_EPISODE_STAGES ∪ {fromStage}。
 *  `downstreamUnscopedStages` 从整段闭包**派生**（不是硬编码 ['S5','S6','S7']），
 *  P2-b 把 S5 逐集化后本函数自动收窄。fromStage 不在逐集层 ⇒ 防御性 tripwire
 *  （服务端 D1 校验应先拦 400 `episode_not_scopable`，走到这里是契约破损）。 */
function chainEpisodeImpact(plan: ChainPlan, fromStage: ChainStageId, episode: number): ChainImpact {
	if (!(CHAIN_PER_EPISODE_STAGES as readonly string[]).includes(fromStage)) {
		throw new Error('episode_not_scopable')
	}
	const whole = chainImpact(plan, fromStage)
	const perEpisode = new Set<string>(CHAIN_PER_EPISODE_STAGES)
	const affectedStages = [fromStage, ...whole.affectedStages.filter((s) => perEpisode.has(s) && s !== fromStage)]
	const downstreamUnscopedStages = whole.affectedStages.filter((s) => !affectedStages.includes(s))
	return {
		affectedStages,
		affectedNodeIds: [],
		autoRerunStages: [],
		manualConfirmStages: [],
		requireReconfirm: fromStage === 'S4',
		episodeScoped: { episode, downstreamUnscopedStages },
	}
}
