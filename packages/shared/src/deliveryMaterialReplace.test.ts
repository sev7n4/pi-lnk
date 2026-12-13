/**
 * G-1a：交回件的「可替换素材节点」契约（shared 纯函数层 + 口径层）。
 *
 * 规格：docs/superpowers/specs/2026-12-13-delivery-material-replace-contract-design.md §G-1a。
 *
 * ⭐ 本单只落**事实层**：服务端判定「哪些素材节点可被零付费替换」并写进交回件。
 *    ⛔ 不含替换端点与前端 UI（G-1b）⇒ 本单**零用户可见行为变更**、前端零改动。
 *
 * ⚠️ 判据纪律：
 *  · 夹具走**真实构造器**（`buildRepairHandoff` / `decideRepair`）⇒ 变异必红；
 *  · 「非 render 步不给」与「render 步给」**双向**断言（只写正向会假绿）。
 */
import { describe, expect, it } from 'vitest'
import type { DeliveryExecution } from './deliveryExecution'
import {
	buildRepairHandoff,
	decideRepair,
	parseRepairHandoff,
	type RepairContext,
} from './deliveryRepair'

function execAt(state: DeliveryExecution['state'], stepKey: 'generate' | 'timeline' | 'trim' | 'render'): DeliveryExecution {
	return {
		id: 'exec-1',
		planDigest: 'digest-1',
		state,
		steps: [
			{ key: 'generate', status: 'done' },
			{ key: 'timeline', status: 'done' },
			{ key: 'trim', status: 'done' },
			{ key: stepKey, status: 'failed', detail: 'boom' },
		],
		createdAt: '2026-12-12T00:00:00.000Z',
		updatedAt: '2026-12-12T00:00:00.000Z',
	}
}

function ctxFor(stepKey: 'generate' | 'timeline' | 'trim' | 'render', overrides: Partial<RepairContext> = {}): RepairContext {
	return {
		exec: execAt('needs_repair', stepKey),
		plan: {
			version: 1,
			kind: 'complex',
			goal: 'g',
			confirmKind: 'execution',
			preflight: { passed: true },
			clips: [{ role: 'shot1', durationSec: 12, modelKey: 'm1', nodeId: 'n1' }],
			timeline: {
				title: 't',
				sourceNodeIds: ['n1'],
				export: { fileName: 'a.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
			},
			budget: {},
			repairPolicy: 'auto_then_ask',
		} as RepairContext['plan'],
		policy: 'ask_only',
		currentPlanDigest: 'digest-1',
		now: '2026-12-12T00:00:00.000Z',
		autoElapsedMs: 0,
		stepInFlight: false,
		renderQueued: false,
		fallbackMaterialAvailable: false,
		...overrides,
	}
}

describe('G-1a · 可替换素材节点契约', () => {
	it('AC-D26-a · 交回件带 replaceableNodeIds ⇒ 交回件里原样带出', () => {
		const handoff = buildRepairHandoff({
			stepKey: 'render',
			stepStatus: 'failed',
			failureReason: '素材坏了',
			errorCode: 'unknown',
			repairOptions: [],
			autoTried: [],
			replaceableNodeIds: ['n1', 'n2'],
		})
		expect(handoff.replaceableNodeIds).toEqual(['n1', 'n2'])
	})

	it('AC-D26-b · 空数组 ⇒ **不产出**该字段（交回件保持最小）', () => {
		const handoff = buildRepairHandoff({
			stepKey: 'render',
			stepStatus: 'failed',
			failureReason: 'x',
			errorCode: 'unknown',
			repairOptions: [],
			autoTried: [],
			replaceableNodeIds: [],
		})
		expect('replaceableNodeIds' in handoff).toBe(false)
	})

	it('AC-D26-c · 判定层：**仅 render 步**交回时才带该字段', () => {
		// render 步 ⇒ 带
		const render = decideRepair(ctxFor('render', { replaceableNodeIds: ['n1'] }))
		expect(render.kind).toBe('handoff')
		if (render.kind === 'handoff') expect(render.handoff.replaceableNodeIds).toEqual(['n1'])

		// ⛔ 其它步 ⇒ 不带（双向断言：只测 render 会漏掉「越界给出替换入口」）
		for (const stepKey of ['generate', 'timeline', 'trim'] as const) {
			const d = decideRepair(ctxFor(stepKey, { replaceableNodeIds: ['n1'] }))
			expect(d.kind, `stepKey=${stepKey}`).toBe('handoff')
			if (d.kind === 'handoff') {
				expect(d.handoff.replaceableNodeIds, `stepKey=${stepKey} 不得带可替换节点`).toBeUndefined()
			}
		}
	})

	it('AC-D26-d · fail-closed 解析：字段非法 ⇒ **整块交回件不解析**', () => {
		const base = {
			state: 'awaiting_user',
			handoff: {
				stepKey: 'render',
				stepStatus: 'failed',
				failureReason: 'x',
				errorCode: 'unknown',
				repairOptions: [
					{ kind: 'retry_render', label: '重试渲染', addsPayment: false, estimatedDuration: '', expectedArtifact: '', reusePath: '' },
				],
				autoTried: [],
			},
		}
		// 合法
		expect(parseRepairHandoff({ ...base, handoff: { ...base.handoff, replaceableNodeIds: ['n1'] } })?.replaceableNodeIds).toEqual(['n1'])
		// 非法：非数组
		expect(parseRepairHandoff({ ...base, handoff: { ...base.handoff, replaceableNodeIds: 'n1' } })).toBeUndefined()
		// 非法：含非字符串
		expect(parseRepairHandoff({ ...base, handoff: { ...base.handoff, replaceableNodeIds: ['n1', 42] } })).toBeUndefined()
		// 非法：空串
		expect(parseRepairHandoff({ ...base, handoff: { ...base.handoff, replaceableNodeIds: ['  '] } })).toBeUndefined()
		// 字段缺失 ⇒ 正常解析（不产出该字段）
		expect(parseRepairHandoff(base)).toBeDefined()
		expect(parseRepairHandoff(base)?.replaceableNodeIds).toBeUndefined()
	})
})
