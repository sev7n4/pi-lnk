/**
 * A2-3 · 交付事务「交回件」的画布侧读取层。
 *
 * ⭐⭐ **为什么必须有这一层（而不是各组件自己读 `node.data.deliveryExecution`）**：
 * 1. **fail-closed**：交回件字段多、来源是服务端写入的 JSON ⇒ 任一字段不合法就必须
 *    **整块不渲染**（绝不尽力解析半份交回件 ⇒ 半份会让用户点了没反应）。
 *    口径由 shared 的 `parseRepairHandoff` 承担（跨端单一口径，零分叉）。
 * 2. **可执行选项过滤**：卡片上出现的每个按钮都必须**服务端真能兑现**
 *    （服务端白名单 `REARM_EXECUTABLE_KINDS`）⇒ 付费项 / 降级项不出现
 *    ⇒ 消灭「点了没反应」这个悬挂形态。
 */
import { computed, type Ref } from 'vue'
import {
	REARM_EXECUTABLE_KINDS,
	parseRepairHandoff,
	type RepairHandoff,
	type RepairOption,
} from '@lnkpi/shared'

/** 一个节点上的交回件（已 fail-closed 过滤）。 */
export interface DeliveryHandoffEntry {
	nodeId: string
	handoff: RepairHandoff
	/** 该节点上**服务端可执行**的选项（= 用户真正能点的按钮）。 */
	options: RepairOption[]
	/** 交回件里存在、但服务端没有执行路径的选项（付费 / 降级）⇒ 前端不渲染成按钮。 */
	unsupportedOptions: RepairOption[]
}

/**
 * 从画布节点列表里解析出全部「待用户处理」的交回件。
 *
 * ⚠️ 泛型 `T extends { id: string }`：画布节点的 `data` 类型在各调用点不同
 * （`EditableFlowNode` / `ProposalCanvasNode` / …）⇒ 用泛型避免 `Ref` 不变性带来的类型摩擦。
 */
export function useDeliveryHandoff<T extends { id: string }>(
	nodes: Ref<T[] | null | undefined>,
) {
	const handoffs = computed<DeliveryHandoffEntry[]>(() => {
		const out: DeliveryHandoffEntry[] = []
		for (const node of nodes.value ?? []) {
			const data = (node as { data?: unknown }).data
			if (!data || typeof data !== 'object') continue
			const raw = (data as Record<string, unknown>).deliveryExecution
			if (!raw) continue
			// ⭐ fail-closed：解析不出来 ⇒ 当作没有交回件（不渲染半份）
			const handoff = parseRepairHandoff(raw)
			if (!handoff) continue
			const options = handoff.repairOptions.filter((o) =>
				REARM_EXECUTABLE_KINDS.includes(o.kind),
			)
			const unsupportedOptions = handoff.repairOptions.filter(
				(o) => !REARM_EXECUTABLE_KINDS.includes(o.kind),
			)
			out.push({ nodeId: node.id, handoff, options, unsupportedOptions })
		}
		return out
	})

	/** 待处理节点 id 集合（画布级提示条用）。 */
	const pendingNodeIds = computed(() => new Set(handoffs.value.map((h) => h.nodeId)))

	return { handoffs, pendingNodeIds }
}
