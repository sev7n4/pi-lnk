/**
 * G-1a：可替换素材节点的**口径层**（服务端）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-delivery-material-replace-contract-design.md §G-1a。
 *
 * ⭐⭐ **为什么口径层要独立判据**（而不是只测 shared 的透传）：
 * 口径 = 「哪些素材节点可被零付费替换」，它是**事实**而非搬运 ⇒ 若口径写错
 * （例如把 timeline/trim 步也给、或给出画布上不存在的节点）⇒ 用户会看到一个
 * **替换不存在的素材**的入口 ⇒ 点了没反应。
 * ⇒ 判据直接打在 `replaceableMaterialNodeIds` 这个**生产函数**上。
 *
 * ⭐⭐ **草稿状态是第二条硬门槛**（2026-12-13 实施时回代码核实追加）：
 * render 步失败的事实来源 = 草稿节点状态 ∈ {failed, error}（`decideRunnerStep`
 * 的 render 分支）⇒ 未产出任何成片 ⇒ 换素材安全。
 * ⛔ 草稿仍在 `generating` / `pending_confirm` ⇒ 渲染**已消费**旧素材
 * （`timelines.render()` 把 timeline **快照**进 generationRecord.metadata）
 * ⇒ 此时换素材只会造成「已排队渲染 vs 新素材」不一致 ⇒ 必须不给入口。
 */
import { describe, expect, it } from 'vitest'
import { buildRepairContext, replaceableMaterialNodeIds } from './delivery-runner.service'
import type { DeliveryExecution, DeliveryPlan } from '@lnkpi/shared'

const PLAN = {
	version: 1,
	kind: 'complex',
	goal: 'g',
	confirmKind: 'execution',
	preflight: { passed: true },
	clips: [
		{ role: 'shot1', durationSec: 12, modelKey: 'm1', nodeId: 'n1' },
		{ role: 'shot2', durationSec: 12, modelKey: 'm1', nodeId: 'n2' },
		{ role: 'shot3', durationSec: 12, modelKey: 'm1' }, // 无 nodeId（新建）
	],
	timeline: { title: 't', sourceNodeIds: ['n1', 'n2'], export: {} },
	budget: {},
	repairPolicy: 'auto_then_ask',
} as unknown as DeliveryPlan

const canvas = (ids: string[]) => ({
	nodes: ids.map((id) => ({ id, type: 'video', data: { status: 'completed' } })),
	edges: [],
})

/** 渲染已失败 ⇒ 换素材安全。 */
const DRAFT_FAILED = 'failed'

describe('G-1a · 可替换素材节点口径', () => {
	it('AC-D26-e · render 步 + 草稿已失败 ⇒ 给出「进入时间线且画布上真实存在」的 clip 节点', () => {
		expect(replaceableMaterialNodeIds(PLAN, canvas(['n1', 'n2']), 'render', DRAFT_FAILED)).toEqual(['n1', 'n2'])
		expect(replaceableMaterialNodeIds(PLAN, canvas(['n1', 'n2']), 'render', 'error')).toEqual(['n1', 'n2'])
	})

	it('AC-D26-f · ⛔ 非 render 步 ⇒ **一律为空**（双向断言：防「越界给出替换入口」）', () => {
		for (const stepKey of ['generate', 'timeline', 'trim', undefined]) {
			expect(
				replaceableMaterialNodeIds(PLAN, canvas(['n1', 'n2']), stepKey, DRAFT_FAILED),
				`stepKey=${String(stepKey)} 不得给出可替换节点`,
			).toEqual([])
		}
	})

	it('AC-D26-g · 画布上不存在的节点 ⇒ 不给出（防「替换不存在的素材」）', () => {
		expect(replaceableMaterialNodeIds(PLAN, canvas(['n1']), 'render', DRAFT_FAILED)).toEqual(['n1'])
		expect(replaceableMaterialNodeIds(PLAN, canvas([]), 'render', DRAFT_FAILED)).toEqual([])
	})

	it('AC-D26-h · 非 clip 的源节点（时间线里混入的其它节点）⇒ 不给出', () => {
		const plan = {
			...PLAN,
			timeline: { title: 't', sourceNodeIds: ['n1', 'nX'], export: {} },
		} as unknown as DeliveryPlan
		expect(replaceableMaterialNodeIds(plan, canvas(['n1', 'nX']), 'render', DRAFT_FAILED)).toEqual(['n1'])
	})

	it('AC-D26-i · ⛔ 草稿**未失败**（渲染已消费旧素材）⇒ 一律为空', () => {
		for (const draftStatus of ['generating', 'pending_confirm', 'completed', '', undefined]) {
			expect(
				replaceableMaterialNodeIds(PLAN, canvas(['n1', 'n2']), 'render', draftStatus),
				`draftStatus=${String(draftStatus)} 不得给出可替换节点`,
			).toEqual([])
		}
	})

	it('AC-D26-j · ⭐ **接线断言**：判定层真的把草稿状态透传进口径（防「口径写了但没接线」）', () => {
		const exec = {
			state: 'awaiting_user',
			steps: [{ key: 'render', status: 'failed', detail: '渲染失败' }],
			createdAt: '2026-12-13T00:00:00.000Z',
			updatedAt: '2026-12-13T00:00:00.000Z',
		} as unknown as DeliveryExecution

		const failed = buildRepairContext(PLAN, exec, canvas(['n1', 'n2']), {
			nodeId: 'vt1',
			status: 'failed',
			renderQueued: false,
		})
		expect(failed.replaceableNodeIds).toEqual(['n1', 'n2'])

		const generating = buildRepairContext(PLAN, exec, canvas(['n1', 'n2']), {
			nodeId: 'vt1',
			status: 'generating',
			renderQueued: true,
		})
		expect(generating.replaceableNodeIds).toEqual([])

		// ⛔ 草稿视图缺失 ⇒ 不猜 ⇒ 空（不得默认「可替换」）
		const noDraft = buildRepairContext(PLAN, exec, canvas(['n1', 'n2']), undefined)
		expect(noDraft.replaceableNodeIds).toEqual([])
	})
})
