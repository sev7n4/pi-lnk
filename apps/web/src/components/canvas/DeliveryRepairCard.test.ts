import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import DeliveryRepairCard from './DeliveryRepairCard.vue'
import type { RepairHandoff, RepairOption } from '@lnkpi/shared'

/**
 * A2-3 · 修复项卡片判据（真渲染）。
 *
 * ⭐⭐ **本判据锁住的是「用户点了有没有反应」**：
 * - 每个渲染出来的按钮**必须**真的调服务端（点了不能没反应）；
 * - 失败时**必须**给出可读原因（不能一律「操作失败」）；
 * - 付费项**不得**渲染成按钮（服务端没有执行路径 ⇒ 点了必然没反应）。
 */

const rearm = vi.fn()
vi.mock('@/services/canvas-api', () => ({
	canvasApi: {
		rearmDeliveryExecution: (...args: unknown[]) => rearm(...args),
	},
}))

const zeroCost: RepairOption = {
	kind: 'retry_timeline_create',
	label: '重试创建时间线草稿',
	addsPayment: false,
	estimatedDuration: '秒级',
	expectedArtifact: '时间线草稿节点',
	reusePath: '执行器内部',
}

const paid: RepairOption = {
	kind: 'resubmit_generate',
	label: '重试生成',
	addsPayment: true,
	estimatedDuration: '分钟级',
	expectedArtifact: '新的素材节点',
	reusePath: '既有 retryNodeGeneration',
}

const handoff: RepairHandoff = {
	stepKey: 'timeline',
	stepStatus: 'failed',
	failureReason: 'unknown_node:X',
	errorCode: 'unknown',
	repairOptions: [zeroCost, paid],
	autoTried: [{ action: 'retry_timeline_create', attempt: 1, result: 'failed' }],
}

beforeEach(() => {
	rearm.mockReset()
})
afterEach(() => {
	document.body.innerHTML = ''
})

describe('A2-3 · DeliveryRepairCard', () => {
	it('渲染失败原因 + 已自动尝试的事实（用户有权知道系统先试过什么）', () => {
		const w = mount(DeliveryRepairCard, {
			props: { sessionId: 's1', nodeId: 'v1', handoff, options: [zeroCost] },
			attachTo: document.body,
		})
		expect(document.body.querySelector('[data-test="delivery-repair-reason"]')?.textContent).toContain(
			'unknown_node:X',
		)
		expect(
			document.body.querySelector('[data-test="delivery-repair-autotried"]')?.textContent,
		).toContain('已自动尝试 1 次')
		w.unmount()
	})

	it('⭐ 只渲染服务端可执行的选项（付费项不出现 ⇒ 点了不可能没反应）', () => {
		const w = mount(DeliveryRepairCard, {
			props: { sessionId: 's1', nodeId: 'v1', handoff, options: [zeroCost] },
			attachTo: document.body,
		})
		expect(
			document.body.querySelector('[data-test="delivery-repair-option-retry_timeline_create"]'),
		).not.toBeNull()
		expect(
			document.body.querySelector('[data-test="delivery-repair-option-resubmit_generate"]'),
		).toBeNull()
		w.unmount()
	})

	it('⭐ 点击选项 ⇒ 真的调服务端 ⇒ 成功时 emit done', async () => {
		rearm.mockResolvedValue({ data: { data: {} } })
		const w = mount(DeliveryRepairCard, {
			props: { sessionId: 's1', nodeId: 'v1', handoff, options: [zeroCost] },
			attachTo: document.body,
		})
		;(
			document.body.querySelector(
				'[data-test="delivery-repair-option-retry_timeline_create"]',
			) as HTMLElement
		).click()
		await nextTick()
		await nextTick()
		expect(rearm).toHaveBeenCalledWith('s1', 'v1', 'retry_timeline_create')
		expect(w.emitted('done')).toHaveLength(1)
		w.unmount()
	})

	it('⭐ 服务端拒绝 ⇒ 就地显示**精确**原因（不是「操作失败」这种空话）', async () => {
		rearm.mockRejectedValue({
			response: { data: { data: { reason: 'option_not_executable' } } },
		})
		const w = mount(DeliveryRepairCard, {
			props: { sessionId: 's1', nodeId: 'v1', handoff, options: [zeroCost] },
			attachTo: document.body,
		})
		;(
			document.body.querySelector(
				'[data-test="delivery-repair-option-retry_timeline_create"]',
			) as HTMLElement
		).click()
		await nextTick()
		await nextTick()
		const err = document.body.querySelector('[data-test="delivery-repair-error"]')?.textContent ?? ''
		expect(err).toContain('该修复方式当前没有可执行路径')
		expect(err).not.toContain('操作失败')
		expect(w.emitted('done')).toBeUndefined()
		w.unmount()
	})

	it('没有可执行选项 ⇒ 显示空态（而不是一个点了没反应的空按钮）', () => {
		const w = mount(DeliveryRepairCard, {
			props: { sessionId: 's1', nodeId: 'v1', handoff, options: [] },
			attachTo: document.body,
		})
		expect(document.body.querySelector('[data-test="delivery-repair-empty"]')).not.toBeNull()
		expect(document.body.querySelector('[data-test="delivery-repair-option-retry_timeline_create"]')).toBeNull()
		w.unmount()
	})
})
