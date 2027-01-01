/**
 * P3-M3 画布发现器（spec `docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`
 * D5 / D11 / D14；plan `docs/superpowers/plans/2026-12-28-seven-step-chain-p3.md` C12）。
 *
 * ⭐ 存在理由：生产上阶段产物是**用户在真实对话里产出到画布上**的，服务端拿不到
 * 「进程内 directive」（进程一重启就丢 ⇒ 链建起来即坏：永远撞 `missing_stage_directive`）。
 * ⇒ 本模块把「从画布真实节点回读阶段产物」的判定下沉为**纯函数**（零 IO、零写），
 * 服务端只负责**核验**（不代写）。
 *
 * 契约要点（逐条对应 spec）：
 * - **D11 标题双字段容错**：`data.title` 优先、`data.prompt` 兜底；**匹配时两个字段都试**
 *   （任一命中即命中）⇒ 避免「标题被改写后突然发现不到产物」。
 *   ⛔ **不得**复用平台的 `nodeTitle()`（它 = `title ?? label ?? name`，**不含 prompt** 兜底）。
 * - **前缀 + 结构化分隔**：剧名后缀（`· <剧名>`）不参与匹配 ⇒ 换剧名不破发现。
 * - **只认 `type === 'text'` 且 `data.content` 非空**（AC-11）：空节点 / 非文本节点不算产物。
 * - **集号两位**：`EP(\d{2})` ⇒ 1..99；`EP1` / `EP001` **不匹配**。
 * - ⭐⭐ **D14 旧形态 fail-closed**：生产 52 个含分集节点的画布里 29 个是旧形态
 *   （`EP01 归来 · 声纹追凶`，中间是**集标题**，不含 `梗概`/`剧本` 字面量）
 *   ⇒ 按字面量匹配会命中 0 个节点 ⇒ 伪装成「画布上还没产物」，实为**规则写错（假绿）**；
 *   且旧形态画布**只有一层**分集节点 ⇒ 结构上也分不出 S3/S4（误分类比找不到更糟：
 *   会把「剧本」当「梗概」⇒ S4 冻结锚到梗概节点）。
 *   ⇒ 旧形态**单独报出**（`legacyEpisodeTitles`），由上层给可执行失败原因，**绝不**当 S3/S4。
 *   ⛔ **不得**靠 edges 兜底分类 S3/S4（旧形态 EP→EP 无连线）。
 * - **S5 一律数据驱动**（`data.storyboard` 机检输入落库元数据），⛔ **绝不按标题**
 *   （生产镜头表节点标题是 `分镜脚本完整版本` / `manifestKey:"storyboard_script"`，不固定）。
 * - **S1 / S6 / S7 不需发现**（S1 走 `Story` 行；S6 由 S5 确定性编译；S7 由 S6 计划 + 执行器）
 *   ⇒ 必须与「发现不到」**区分开**（上层要能分辨「不需发现」与「画布上真没有」）。
 */
import type { ChainStageId } from './creationChain'
// type-only：CanvasData 定义在 barrel（index.ts），仅类型引用，编译后擦除，不产生运行时循环
import type { CanvasData } from './index'

/** S2 大纲节点的标题**名**部分（skill §输出物分层：`全剧大纲 · <剧名>`；生产 34 个画布命中）。
 *  ⚠️ 标题**必须**后接结构化分隔符（`·`）才算命中 ⇒ 剧名后缀不参与匹配（换剧名不破发现）。 */
export const DISCOVERY_S2_OUTLINE_NAME = '全剧大纲'
/** S2 分隔符（`·` = U+00B7）：**结构化分隔**必需 ⇒ 剧名后缀不参与匹配。 */
export const DISCOVERY_OUTLINE_SEPARATOR = '·'
/** S3 分集梗概标题：`EP(\d{2}) 梗概 · <剧名>`（skill 当前约定；集号固定两位）。 */
export const DISCOVERY_S3_SYNOPSIS_PATTERN = /^EP(\d{2})\s+梗概\s*·\s*/
/** S4 单集剧本标题：`EP(\d{2}) 剧本 · <剧名>`（skill 当前约定）。 */
export const DISCOVERY_S4_SCRIPT_PATTERN = /^EP(\d{2})\s+剧本\s*·\s*/
/** 旧形态分集节点前缀：`EP(\d{2}) <集标题> · <剧名>`（生产真实形态）。 */
export const DISCOVERY_LEGACY_EP_PATTERN = /^EP(\d{2})\s/
/** S5 机检输入锚点（`node.data.storyboard`）—— P1 落库元数据，跨进程可恢复。 */
export const DISCOVERY_STORYBOARD_KEY = 'storyboard'

export interface DiscoveredArtifact {
	/** 画布真实节点 id（阶段产物锚点）。 */
	nodeId: string
	/** 节点正文（`node.data.content` 原文；hash 口径与既有路径逐字一致）。 */
	content: string
	/** S3 / S4 / S5 的集号（1..99）；其余阶段无此字段。S5 来源 = `data.storyboard.script.episode`（P2-b）。 */
	episode?: number
}

/**
 * 集号集合判定（spec `docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`
 * D2 / §5.2）。**唯一口径**：链发现校验（S3/S4）、S4 完成闸、冻结清单摘要三处共用本函数
 * （禁各写一份「集数是否齐」）。
 *
 * 逐集流水线下 S3/S4 是「逐集累计」的：`partial` = 进行中（不是失败），`invalid` 才是真失败。
 * 判定序（实施时按 AC-2 校正过一次，见规格 §5.2 注）：
 *   ① 无集号项 ⇒ `empty`；
 *   ② 同集号重复 ⇒ `invalid:episode_duplicate`；
 *   ③ `expected > 1` 且存在 `episode > expected` ⇒ `invalid:episode_exceeds_expected`
 *      （**先于**缺口判定：`EP05 当 N=2` 必须报「超出期望集数」而不是被缺口抢答）；
 *   ④ 排序后不构成「从 1 起的连续整数」⇒ `invalid:episode_sequence_gap`；
 *   ⑤ `expected > 1`：长度等于 expected ⇒ `complete`，否则 `partial`（`missing` = 前缀之后的集号）；
 *   ⑥ `expected <= 1`（N 未知）⇒ 非空连续前缀即 `complete`（保旧整段行为不假红）。
 */
export interface EpisodeSetInput {
	/** 集号（1..99）；缺省项被忽略（非 S3/S4 产物无集号）。 */
	episode?: number
}

export type EpisodeSetVerdict =
	| { kind: 'empty' }
	| { kind: 'partial'; present: number[]; missing: number[] }
	| { kind: 'complete'; present: number[] }
	| { kind: 'invalid'; reason: 'episode_duplicate' | 'episode_sequence_gap' | 'episode_exceeds_expected' }

export function classifyEpisodeSet(items: readonly EpisodeSetInput[], expected: number): EpisodeSetVerdict {
	const episodes = items
		.map((it) => it?.episode)
		.filter((e): e is number => typeof e === 'number' && Number.isInteger(e) && e >= 1)
	if (episodes.length === 0) return { kind: 'empty' }
	const present = [...episodes].sort((a, b) => a - b)
	if (new Set(present).size !== present.length) return { kind: 'invalid', reason: 'episode_duplicate' }
	const exp = typeof expected === 'number' && Number.isFinite(expected) && expected > 1 ? Math.floor(expected) : 0
	if (exp > 0 && present[present.length - 1]! > exp) {
		return { kind: 'invalid', reason: 'episode_exceeds_expected' }
	}
	for (let i = 0; i < present.length; i++) {
		if (present[i] !== i + 1) return { kind: 'invalid', reason: 'episode_sequence_gap' }
	}
	if (exp <= 0 || present.length === exp) return { kind: 'complete', present }
	const missing: number[] = []
	for (let e = present.length + 1; e <= exp; e++) missing.push(e)
	return { kind: 'partial', present, missing }
}

/**
 * 发现结果的三态（**必须区分「不需发现」与「发现不到」**）：
 * - `discovered`：找到合规产物（`found` 非空）；
 * - `not_discoverable`：该阶段**不需**画布发现（S1 / S6 / S7）⇒ 上层按「无指令」既有语义处理；
 * - `not_found`：该阶段需发现，但画布上**没有**合规产物。
 */
export type DiscoveryOutcome = 'discovered' | 'not_discoverable' | 'not_found'

export interface DiscoveryResult {
	outcome: DiscoveryOutcome
	/** 合规产物（text 节点 + 正文非空）。 */
	found: DiscoveredArtifact[]
	/**
	 * ⭐ 旧形态分集标题（D14）：`EP(\d{2}) <集标题> · <剧名>`。
	 * 非空 ⇒ **必须** fail-closed（不得静默当 S3/S4）⇒ 上层给 `stage_artifact_legacy_ep_title`。
	 */
	legacyEpisodeTitles: string[]
	/**
	 * S5 机检输入锚点缺失：画布上有镜头表节点（`data.storyboard` 或 storyboard 标记）
	 * 但**没有**可用的机检输入 / 正文 ⇒ 上层给 `missing_storyboard_anchor`（**不猜、不补**）。
	 */
	missingStoryboard: boolean
}

/** 节点 data（宽松取；存量脏数据可能缺该键）。 */
function nodeData(node: CanvasData['nodes'][number]): Record<string, unknown> {
	return (node.data ?? {}) as Record<string, unknown>
}

/**
 * D11 标题双字段容错：**返回待匹配的候选标题列表**（`data.title` 优先、`data.prompt` 兜底）。
 * ⛔ 不复用平台的 `nodeTitle()`（不含 prompt 兜底 ⇒ 会漏掉「只写了 prompt」的节点）。
 */
export function discoveryTitleCandidates(node: CanvasData['nodes'][number]): string[] {
	const data = nodeData(node)
	const title = String(data.title ?? '').trim()
	const prompt = String(data.prompt ?? '').trim()
	if (title && prompt) return title === prompt ? [title] : [title, prompt]
	if (title) return [title]
	if (prompt) return [prompt]
	return []
}

/** 规范标题值（`title` 优先、`prompt` 兜底）——诊断/展示用。 */
export function discoveryNodeTitle(node: CanvasData['nodes'][number]): string {
	return discoveryTitleCandidates(node)[0] ?? ''
}

/** 只认 `type === 'text'` 且 `data.content` 非空（AC-11：空节点不算产物）。 */
function isTextArtifact(node: CanvasData['nodes'][number]): boolean {
	if (node.type !== 'text') return false
	const content = nodeData(node).content
	return typeof content === 'string' && content.trim().length > 0
}

function nodeContent(node: CanvasData['nodes'][number]): string {
	const content = nodeData(node).content
	return typeof content === 'string' ? content : ''
}

/** S2 前缀匹配：`全剧大纲` + 结构化分隔符（`·`）⇒ 剧名后缀不参与匹配。 */
function matchS2(title: string): boolean {
	if (!title.startsWith(DISCOVERY_S2_OUTLINE_NAME)) return false
	const rest = title.slice(DISCOVERY_S2_OUTLINE_NAME.length)
	return rest.trimStart().startsWith(DISCOVERY_OUTLINE_SEPARATOR)
}

/** S3 / S4 前缀匹配（解析集号）。 */
function matchEpisodeTitle(title: string, pattern: RegExp): number | undefined {
	const m = pattern.exec(title)
	if (!m) return undefined
	const episode = Number(m[1])
	// 集号必须是 1..99（`EP00` 不是合法集号 ⇒ 不认）。
	return Number.isInteger(episode) && episode >= 1 && episode <= 99 ? episode : undefined
}

/** 旧形态判定：`EP(\d{2}) ` 前缀但**不符合**新约定（S3 / S4 前缀）⇒ 旧形态（生产真实形态）。 */
function isLegacyEpisodeTitle(title: string): boolean {
	if (!DISCOVERY_LEGACY_EP_PATTERN.test(title)) return false
	return !DISCOVERY_S3_SYNOPSIS_PATTERN.test(title) && !DISCOVERY_S4_SCRIPT_PATTERN.test(title)
}

/**
 * P2-b（S5 逐集化）：S5 产物节点集号**唯一派生口径**——优先 `data.storyboard.script.episode`
 * （结构化分镜真源，表单编辑面维护）；缺省读 `data.storyboard.episode` 顶层
 * （agent 按集产出/重写经 `upsert_media_node` 白名单写入的锚点——D8，两来源同口径 1..99）。
 * 旧纯 markdown 路径（两者皆缺）⇒ undefined ⇒ 整段形态（带 episode 请求时服务端
 * 400 `episode_not_scopable` fail-closed，不猜、不补）。
 *
 * ⭐ 禁双真源：画布发现（`discoverS5`）与服务端集内校验（`assertEpisodeScope` S5 分支）
 *   共用本函数，集号判定绝不各写一份。
 */
export function storyboardEpisodeOf(data: Record<string, unknown> | undefined): number | undefined {
	const meta = data?.[DISCOVERY_STORYBOARD_KEY]
	if (!meta || typeof meta !== 'object') return undefined
	const m = meta as { script?: { episode?: unknown }; episode?: unknown }
	const raw = m.script?.episode !== undefined ? m.script.episode : m.episode
	return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 99 ? raw : undefined
}

/** S5 的「镜头表节点」数据标记（⛔ **绝不按标题**）。 */
function isStoryboardMarked(node: CanvasData['nodes'][number]): boolean {
	const data = nodeData(node)
	const manifestKey = data.manifestKey
	if (typeof manifestKey !== 'string') return false
	return manifestKey.toLowerCase().includes('storyboard')
}

/** S5 发现：**数据驱动**（`data.storyboard` 机检输入存在）；标题不固定 ⇒ 绝不按标题匹配。 */
function discoverS5(nodes: CanvasData['nodes']): DiscoveryResult {
	const found: DiscoveredArtifact[] = []
	let missingStoryboard = false
	for (const node of nodes) {
		const data = nodeData(node)
		const hasMeta = !!data[DISCOVERY_STORYBOARD_KEY] && typeof data[DISCOVERY_STORYBOARD_KEY] === 'object'
		if (!hasMeta && !isStoryboardMarked(node)) continue
		// 有机检输入锚点（或 storyboard 标记）但**不是**合规产物（类型不对 / 正文为空）
		// ⇒ fail-closed：报 `missing_storyboard_anchor`（不猜、不补）。
		if (!hasMeta || !isTextArtifact(node)) {
			missingStoryboard = true
			continue
		}
		// P2-b：集号派生走唯一口径 `storyboardEpisodeOf`（见其注释）。
		found.push({ nodeId: node.id, content: nodeContent(node), episode: storyboardEpisodeOf(data) })
	}
	return {
		outcome: found.length ? 'discovered' : 'not_found',
		found,
		legacyEpisodeTitles: [],
		missingStoryboard,
	}
}

/**
 * 画布发现（纯函数、零 IO、零写）。
 *
 * @param canvas 画布快照（`CanvasData`；来自治理通道的只读快照）
 * @param stageId 目标阶段（S1 / S6 / S7 ⇒ `not_discoverable`）
 */
export function discoverStageArtifacts(canvas: CanvasData, stageId: ChainStageId): DiscoveryResult {
	const nodes = canvas?.nodes ?? []
	// S1（Story 行）/ S6（由 S5 确定性编译）/ S7（由 S6 计划 + 执行器）**不需发现**。
	if (stageId === 'S1' || stageId === 'S6' || stageId === 'S7') {
		return { outcome: 'not_discoverable', found: [], legacyEpisodeTitles: [], missingStoryboard: false }
	}
	if (stageId === 'S5') return discoverS5(nodes)

	const found: DiscoveredArtifact[] = []
	const legacyEpisodeTitles: string[] = []
	for (const node of nodes) {
		const titles = discoveryTitleCandidates(node)
		if (!titles.length) continue
		// ⭐ D14 旧形态诊断**先于** S3/S4 归类：旧形态**绝不**当 S3/S4（误分类比找不到更糟）。
		if (stageId === 'S3' || stageId === 'S4') {
			if (titles.some(isLegacyEpisodeTitle)) {
				legacyEpisodeTitles.push(titles[0]!)
				continue
			}
		}
		let episode: number | undefined
		let matched = false
		for (const title of titles) {
			if (stageId === 'S2') {
				if (matchS2(title)) { matched = true; break }
				continue
			}
			const pattern = stageId === 'S3' ? DISCOVERY_S3_SYNOPSIS_PATTERN : DISCOVERY_S4_SCRIPT_PATTERN
			const ep = matchEpisodeTitle(title, pattern)
			if (ep !== undefined) { episode = ep; matched = true; break }
		}
		if (!matched) continue
		// 只认 text 节点 + 正文非空（AC-11）。
		if (!isTextArtifact(node)) continue
		found.push(episode === undefined
			? { nodeId: node.id, content: nodeContent(node) }
			: { nodeId: node.id, content: nodeContent(node), episode })
	}
	return {
		outcome: found.length ? 'discovered' : 'not_found',
		found,
		legacyEpisodeTitles,
		missingStoryboard: false,
	}
}
