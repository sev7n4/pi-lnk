import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import { useDeliveryHandoff } from './useDeliveryHandoff'

/**
 * A2-3 · 交回件读取层（画布侧）判据。
 *
 * ⭐ 本层的两条硬纪律：
 * 1. **fail-closed**：任一字段不合法 ⇒ 整块不产出（绝不尽力解析半份交回件 ——
 *    半份交回件会让用户点了没反应）。
 * 2. **可执行选项过滤**：卡片上的每个按钮都必须服务端真能兑现
 *    （付费 / 降级项进 `unsupportedOptions`，不渲染成按钮）。
 */

function nodeWith(exec: unknown) {
	return [{ id: 'v1', data: { deliveryExecution: exec } }]
}

const validExec = {
	state: 'awaiting_user',
	handoff: {
		stepKey: 'timeline',
		stepStatus: 'failed',
		failureReason: 'unknown_node:X',
		errorCode: 'unknown',
		repairOptions: [
			{
				kind: 'retry_timeline_create',
				label: '重试创建时间线草稿',
				addsPayment: false,
				estimatedDuration: '秒级',
				expectedArtifact: '时间线草稿节点',
				reusePath: '执行器内部',
			},
			{
				kind: 'resubmit_generate',
				label: '重试生成',
				addsPayment: true,
				estimatedDuration: '分钟级',
				expectedArtifact: '新的素材节点',
				reusePath: '既有 retryNodeGeneration',
			},
		],
		autoTried: [{ action: 'retry_timeline_create', attempt: 1, result: 'failed' }],
	},
}

describe('A2-3 · useDeliveryHandoff', () => {
	it('合法交回件 ⇒ 产出条目；付费项被隔离到 unsupportedOptions（不渲染成按钮）', () => {
		const nodes = ref(nodeWith(validExec))
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(1)
		expect(handoffs.value[0]!.nodeId).toBe('v1')
		expect(handoffs.value[0]!.options.map((o) => o.kind)).toEqual(['retry_timeline_create'])
		expect(handoffs.value[0]!.unsupportedOptions.map((o) => o.kind)).toEqual(['resubmit_generate'])
	})

	it('状态不是 awaiting_user ⇒ 不产出（交回件只在交回态存在）', () => {
		const nodes = ref(nodeWith({ ...validExec, state: 'running' }))
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(0)
	})

	it('repairOptions 为空 ⇒ 不产出（空交回 ⇒ 用户无从下手）', () => {
		const nodes = ref(
			nodeWith({ ...validExec, handoff: { ...validExec.handoff, repairOptions: [] } }),
		)
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(0)
	})

	it('失败原因为空 ⇒ 不产出（fail-closed：宁可整块不渲染，也不渲染半份）', () => {
		const nodes = ref(
			nodeWith({ ...validExec, handoff: { ...validExec.handoff, failureReason: '   ' } }),
		)
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(0)
	})

	it('未登记的动作 kind ⇒ 不产出（口径漂移 ⇒ 整块不认）', () => {
		const nodes = ref(
			nodeWith({
				...validExec,
				handoff: {
					...validExec.handoff,
					repairOptions: [{ kind: 'not_a_real_action', label: 'x', addsPayment: false }],
				},
			}),
		)
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(0)
	})

	it('节点没有 deliveryExecution ⇒ 不产出（普通节点零影响）', () => {
		const nodes = ref([{ id: 'v1', data: { status: 'completed' } }])
		const { handoffs } = useDeliveryHandoff(nodes)
		expect(handoffs.value).toHaveLength(0)
	})

	it('pendingNodeIds 给出待处理节点集合', () => {
		const nodes = ref([...nodeWith(validExec), { id: 'v2', data: {} }])
		const { pendingNodeIds } = useDeliveryHandoff(nodes)
		expect([...pendingNodeIds.value]).toEqual(['v1'])
	})
})
