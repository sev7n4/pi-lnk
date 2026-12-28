import { describe, expect, it } from 'vitest'
import {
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
