import { describe, expect, it } from 'vitest'
import {
	classifyEpisodeSet,
	discoverStageArtifacts,
	type CanvasData,
	type CanvasNode,
} from './index'

/**
 * P3-M3 画布发现器单测（AC-7 / AC-11 / AC-12 / D11 / D14）。
 *
 * 夹具取**生产真实形态**：
 * - S2 大纲：`全剧大纲 · 《无声反击》`（生产 34 个画布命中）；
 * - S3/S4 新约定：`EP01 梗概 · 某剧` / `EP01 剧本 · 某剧`（skill 当前约定）；
 * - S3/S4 旧形态：`EP01 归来 · 声纹追凶`（生产 29/52 个画布；中间是**集标题**）。
 */
function textNode(id: string, data: Record<string, unknown>, type: CanvasNode['type'] = 'text'): CanvasNode {
	return { id, type, position: { x: 0, y: 0 }, data }
}

function canvasOf(nodes: CanvasData['nodes']): CanvasData {
	return { nodes, edges: [] }
}

const NEW_CONVENTION_NODES: CanvasData['nodes'] = [
	textNode('node-outline', { title: '全剧大纲 · 《无声反击》', prompt: '全剧大纲 · 《无声反击》', content: '大纲正文' }),
	textNode('node-ep01-syn', { title: 'EP01 梗概 · 某剧', prompt: 'EP01 梗概 · 某剧', content: 'EP01 梗概正文' }),
	textNode('node-ep02-syn', { title: 'EP02 梗概 · 某剧', prompt: 'EP02 梗概 · 某剧', content: 'EP02 梗概正文' }),
	textNode('node-ep01-script', { title: 'EP01 剧本 · 某剧', prompt: 'EP01 剧本 · 某剧', content: 'EP01 剧本正文' }),
]

describe('P3-M3 画布发现器（discoverStageArtifacts）', () => {
	it('AC-7：S2/S3/S4 按 skill 命名约定回读产物（S2 一个、S3 一集一节点、S4 一集一节点）', () => {
		const canvas = canvasOf(NEW_CONVENTION_NODES)
		const s2 = discoverStageArtifacts(canvas, 'S2')
		expect(s2.outcome).toBe('discovered')
		expect(s2.found.map((f) => f.nodeId)).toEqual(['node-outline'])

		const s3 = discoverStageArtifacts(canvas, 'S3')
		expect(s3.outcome).toBe('discovered')
		expect(s3.found.map((f) => f.nodeId)).toEqual(['node-ep01-syn', 'node-ep02-syn'])
		expect(s3.found.map((f) => f.episode)).toEqual([1, 2])
		expect(s3.found.map((f) => f.content)).toEqual(['EP01 梗概正文', 'EP02 梗概正文'])

		const s4 = discoverStageArtifacts(canvas, 'S4')
		expect(s4.outcome).toBe('discovered')
		expect(s4.found.map((f) => f.nodeId)).toEqual(['node-ep01-script'])
		expect(s4.found[0]?.episode).toBe(1)
	})

	it('AC-7：剧名后缀（· <剧名>）不参与匹配 ⇒ 换剧名不破发现', () => {
		const canvas = canvasOf([
			textNode('a', { title: '全剧大纲 · 另一个剧名', content: '正文' }),
			textNode('b', { title: 'EP07 梗概 · 另一个剧名', content: '正文' }),
		])
		expect(discoverStageArtifacts(canvas, 'S2').found.map((f) => f.nodeId)).toEqual(['a'])
		expect(discoverStageArtifacts(canvas, 'S3').found.map((f) => f.nodeId)).toEqual(['b'])
	})

	it('AC-11：空正文节点不计入产物（空节点不算产物）', () => {
		const canvas = canvasOf([
			textNode('empty', { title: '全剧大纲 · 某剧', content: '   ' }),
			textNode('no-content', { title: '全剧大纲 · 某剧' }),
			textNode('ok', { title: '全剧大纲 · 某剧', content: '真正文' }),
		])
		const s2 = discoverStageArtifacts(canvas, 'S2')
		expect(s2.found.map((f) => f.nodeId)).toEqual(['ok'])
	})

	it('AC-11：非 text 节点不计入产物', () => {
		const canvas = canvasOf([
			textNode('img', { title: '全剧大纲 · 某剧', content: '正文' }, 'image'),
			textNode('ok', { title: '全剧大纲 · 某剧', content: '正文' }),
		])
		expect(discoverStageArtifacts(canvas, 'S2').found.map((f) => f.nodeId)).toEqual(['ok'])
	})

	it('集号必须是两位：EP1 / EP001 不匹配（既不进 S3/S4，也不算旧形态）', () => {
		const canvas = canvasOf([
			textNode('one', { title: 'EP1 梗概 · 某剧', content: '正文' }),
			textNode('three', { title: 'EP001 梗概 · 某剧', content: '正文' }),
			textNode('one-legacy', { title: 'EP1 归来 · 声纹追凶', content: '正文' }),
		])
		const s3 = discoverStageArtifacts(canvas, 'S3')
		expect(s3.outcome).toBe('not_found')
		expect(s3.found).toEqual([])
		expect(s3.legacyEpisodeTitles).toEqual([])
	})

	it('AC-12：旧形态分集标题（EP01 归来 · 声纹追凶）不进 S3/S4，而是单独报出（fail-closed 依据）', () => {
		const canvas = canvasOf([
			textNode('outline', { title: '全剧大纲·声纹追凶', content: '大纲正文' }),
			textNode('legacy', { title: 'EP01 归来 · 声纹追凶', content: '第一集正文' }),
			textNode('legacy2', { title: 'EP02 声纹追凶 · 归来', content: '第二集正文' }),
		])
		const s3 = discoverStageArtifacts(canvas, 'S3')
		expect(s3.found).toEqual([])
		expect(s3.legacyEpisodeTitles).toEqual(['EP01 归来 · 声纹追凶', 'EP02 声纹追凶 · 归来'])
		const s4 = discoverStageArtifacts(canvas, 'S4')
		expect(s4.found).toEqual([])
		expect(s4.legacyEpisodeTitles).toHaveLength(2)
	})

	it('AC-12：旧形态**不靠 edges 兜底分类**（无连线的旧形态画布也必须报出）', () => {
		const canvas: CanvasData = {
			nodes: [
				textNode('outline', { title: '全剧大纲·声纹追凶', content: '大纲正文' }),
				textNode('ep01', { title: 'EP01 归来 · 声纹追凶', content: '正文' }),
			],
			edges: [],
		}
		expect(discoverStageArtifacts(canvas, 'S3').legacyEpisodeTitles).toHaveLength(1)
		expect(discoverStageArtifacts(canvas, 'S3').found).toEqual([])
	})

	it('D11 双字段容错：只有 prompt 没有 title 时也能发现', () => {
		const canvas = canvasOf([
			textNode('prompt-only', { prompt: '全剧大纲 · 某剧', content: '正文' }),
		])
		expect(discoverStageArtifacts(canvas, 'S2').found.map((f) => f.nodeId)).toEqual(['prompt-only'])
	})

	it('D11 双字段容错：title 被改写但 prompt 命中 ⇒ 仍算命中（两个字段都试）', () => {
		const canvas = canvasOf([
			textNode('rewritten', { title: '随手改的标题', prompt: 'EP01 梗概 · 某剧', content: '正文' }),
		])
		const s3 = discoverStageArtifacts(canvas, 'S3')
		expect(s3.found.map((f) => f.nodeId)).toEqual(['rewritten'])
		expect(s3.found[0]?.episode).toBe(1)
	})

	it('S5 数据驱动：按 data.storyboard 发现，标题不固定也能发现（绝不按标题）', () => {
		const canvas = canvasOf([
			textNode('sb', {
				title: '分镜脚本完整版本',
				manifestKey: 'storyboard_script',
				content: '| Shot ID | Beat | 时长 |',
				storyboard: { table: '| Shot ID | Beat | 时长 |', modelKey: 'seedance-2.0', assetNodeIds: ['asset-s01'], nodeBindings: { S01: 'asset-s01' } },
			}),
			textNode('other', { title: '随便什么标题', content: '不是镜头表' }),
		])
		const s5 = discoverStageArtifacts(canvas, 'S5')
		expect(s5.outcome).toBe('discovered')
		expect(s5.found.map((f) => f.nodeId)).toEqual(['sb'])
		expect(s5.missingStoryboard).toBe(false)
	})

	it('S5 缺机检输入锚点（data.storyboard）⇒ missingStoryboard（上层据此 fail-closed）', () => {
		const canvas = canvasOf([
			textNode('sb-no-meta', { title: '分镜脚本完整版本', manifestKey: 'storyboard_script', content: '镜头表正文' }),
		])
		const s5 = discoverStageArtifacts(canvas, 'S5')
		expect(s5.outcome).toBe('not_found')
		expect(s5.found).toEqual([])
		expect(s5.missingStoryboard).toBe(true)
	})

	it('S1 / S6 / S7 返回「不需发现」语义（与「发现不到」严格区分）', () => {
		const canvas = canvasOf(NEW_CONVENTION_NODES)
		for (const stageId of ['S1', 'S6', 'S7'] as const) {
			const r = discoverStageArtifacts(canvas, stageId)
			expect(r.outcome).toBe('not_discoverable')
			expect(r.found).toEqual([])
		}
		// 「发现不到」是另一个态（不得冒充「不需发现」）。
		expect(discoverStageArtifacts(canvasOf([]), 'S3').outcome).toBe('not_found')
	})
})

/**
 * `classifyEpisodeSet` 单测（规格 `2027-01-01-per-episode-script-pipeline-design.md` D2 / AC-2）。
 * 变异自检：删「重复判定」⇒ duplicate 用例必红；删「缺口判定」⇒ gap 用例必红；
 * 把「超出期望」挪到缺口之后 ⇒ `EP05 当 N=2` 用例必红（会退化成 gap）。
 */
describe('classifyEpisodeSet（集号集合唯一口径）', () => {
	const eps = (...list: number[]) => list.map((episode) => ({ episode }))

	it('无集号项 ⇒ empty（非 S3/S4 产物 / 空画布）', () => {
		expect(classifyEpisodeSet([], 3)).toEqual({ kind: 'empty' })
		expect(classifyEpisodeSet([{ episode: undefined }, {}], 3)).toEqual({ kind: 'empty' })
	})

	it('全齐且连续 ⇒ complete（乱序输入也成立，输出升序）', () => {
		expect(classifyEpisodeSet(eps(2, 1, 3), 3)).toEqual({ kind: 'complete', present: [1, 2, 3] })
	})

	it('连续前缀不足 ⇒ partial + missing（逐集进行中，不是失败）', () => {
		expect(classifyEpisodeSet(eps(1), 3)).toEqual({ kind: 'partial', present: [1], missing: [2, 3] })
		expect(classifyEpisodeSet(eps(1, 2), 3)).toEqual({ kind: 'partial', present: [1, 2], missing: [3] })
	})

	it('同集号重复 ⇒ invalid:episode_duplicate（重号不可骗过）', () => {
		expect(classifyEpisodeSet(eps(1, 1), 2)).toEqual({ kind: 'invalid', reason: 'episode_duplicate' })
		expect(classifyEpisodeSet(eps(1, 2, 2), 3)).toEqual({ kind: 'invalid', reason: 'episode_duplicate' })
	})

	it('缺口 / 不从 1 起 ⇒ invalid:episode_sequence_gap（漏集不可骗过）', () => {
		expect(classifyEpisodeSet(eps(1, 3), 3)).toEqual({ kind: 'invalid', reason: 'episode_sequence_gap' })
		expect(classifyEpisodeSet(eps(2, 3), 3)).toEqual({ kind: 'invalid', reason: 'episode_sequence_gap' })
	})

	it('AC-2：EP05 当 N=2 ⇒ invalid:episode_exceeds_expected（先于缺口判定）', () => {
		expect(classifyEpisodeSet(eps(5), 2)).toEqual({ kind: 'invalid', reason: 'episode_exceeds_expected' })
		expect(classifyEpisodeSet(eps(1, 5), 2)).toEqual({ kind: 'invalid', reason: 'episode_exceeds_expected' })
	})

	it('N 未知（expected ≤ 1）⇒ 非空连续前缀即 complete（旧整段行为不假红）', () => {
		expect(classifyEpisodeSet(eps(1), 1)).toEqual({ kind: 'complete', present: [1] })
		expect(classifyEpisodeSet(eps(1), 0)).toEqual({ kind: 'complete', present: [1] })
		expect(classifyEpisodeSet(eps(1, 2), 0)).toEqual({ kind: 'complete', present: [1, 2] })
		// N 未知时仍拒绝重号 / 缺口（结构非法与「未知 N」是两回事）
		expect(classifyEpisodeSet(eps(1, 1), 0)).toEqual({ kind: 'invalid', reason: 'episode_duplicate' })
		expect(classifyEpisodeSet(eps(1, 3), 0)).toEqual({ kind: 'invalid', reason: 'episode_sequence_gap' })
	})
})

/**
 * P2-b（S5 逐集化）：`discoverS5` episode 派生（spec `2027-01-01-p2b-storyboard-per-episode-design.md` D1）。
 * 集号唯一来源 = `data.storyboard.script.episode`（结构化分镜真源、零新字段）；
 * 缺 script / 非法集号 ⇒ undefined ⇒ 整段形态（fail-closed 由服务端 400 兜住）。
 */
describe('P2-b discoverS5 episode 派生（storyboardEpisodeOf 唯一口径）', () => {
	const sbNode = (id: string, data: Record<string, unknown>) => textNode(id, { content: '镜头表正文', ...data })

	it('结构化分镜节点 ⇒ found[].episode = script.episode（1..99 合法整数才填）', () => {
		const canvas = canvasOf([
			sbNode('sb-ep1', { storyboard: { table: 't1', script: { version: 1, episode: 1, durationSec: 60, aspectRatio: '9:16', units: [] } } }),
			sbNode('sb-ep2', { storyboard: { table: 't2', script: { version: 1, episode: 2, durationSec: 60, aspectRatio: '9:16', units: [] } } }),
		])
		const r = discoverStageArtifacts(canvas, 'S5')
		expect(r.outcome).toBe('discovered')
		expect(r.found.map((f) => f.episode)).toEqual([1, 2])
	})

	it('缺 script（旧纯 markdown 整段形态）⇒ episode undefined', () => {
		const canvas = canvasOf([sbNode('sb-legacy', { storyboard: { table: 't', modelKey: 'seedance-2.0' } })])
		const r = discoverStageArtifacts(canvas, 'S5')
		expect(r.found).toHaveLength(1)
		expect(r.found[0]!.episode).toBeUndefined()
	})

	it('D8：缺 script 但有顶层 episode（agent 白名单写入形态）⇒ 同口径派生；script.episode 优先', () => {
		// 顶层 fallback（upsert_media_node storyboard.episode）
		const c1 = canvasOf([sbNode('sb-top', { storyboard: { table: 't', modelKey: 'seedance-2.0', episode: 2 } })])
		expect(discoverStageArtifacts(c1, 'S5').found[0]!.episode).toBe(2)
		// script.episode 优先于顶层（表单真源不被 agent 顶层值覆盖）
		const c2 = canvasOf([sbNode('sb-both', {
			storyboard: { episode: 3, script: { version: 1, episode: 1, durationSec: 60, aspectRatio: '9:16', units: [] } },
		})])
		expect(discoverStageArtifacts(c2, 'S5').found[0]!.episode).toBe(1)
		// 顶层非法集号 ⇒ undefined
		const c3 = canvasOf([sbNode('sb-bad-top', { storyboard: { episode: 0 } })])
		expect(discoverStageArtifacts(c3, 'S5').found[0]!.episode).toBeUndefined()
	})

	it('非法集号（0 / 100 / 非整数 / 非数值）⇒ episode undefined（不猜、不补）', () => {
		for (const bad of [0, 100, 1.5, '2', null]) {
			const canvas = canvasOf([sbNode('sb-bad', { storyboard: { script: { episode: bad } } })])
			expect(discoverStageArtifacts(canvas, 'S5').found[0]!.episode).toBeUndefined()
		}
	})

	it('混合形态（结构化 + 旧 markdown 并存）⇒ 各节点独立派生，互不污染', () => {
		const canvas = canvasOf([
			sbNode('sb-ep1', { storyboard: { script: { episode: 1 } } }),
			sbNode('sb-legacy', { storyboard: { table: 't' } }),
		])
		const r = discoverStageArtifacts(canvas, 'S5')
		expect(r.found.map((f) => [f.nodeId, f.episode])).toEqual([['sb-ep1', 1], ['sb-legacy', undefined]])
	})
})
