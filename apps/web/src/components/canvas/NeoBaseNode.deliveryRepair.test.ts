import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import {
  CANVAS_DELIVERY_REPAIR_OPEN_KEY,
  CANVAS_NODE_ADD_AGENT_KEY,
  CANVAS_NODE_CLICK_GUARD_KEY,
  CANVAS_NODE_OPEN_CONTEXT_MENU_KEY,
  CANVAS_NODE_RENAME_KEY,
} from '@/composables/canvasNodeActions'

vi.mock('@vue-flow/core', async () => {
  const { defineComponent, h } = await import('vue')
  const Handle = defineComponent({
    name: 'Handle',
    setup: (_, { slots }) => () => h('div', { class: 'mock-handle' }, slots.default?.()),
  })
  return {
    Handle,
    Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
    useNode: () => ({ id: 'node-1' }),
    useVueFlow: () => ({ updateNodeData: vi.fn() }),
  }
})

import NeoBaseNode from './NeoBaseNode.vue'

/**
 * A2-3 · 节点外壳上的「交付待处理」徽标（真渲染）。
 *
 * ⭐ 为什么这条判据重要：**交回件挂在画布节点的 data 里** ⇒ 徽标是用户在画布上
 * **唯一**能看见「系统把决定权交回来了」的入口（对话侧是 turn 绑定、看不到）。
 * ⇒ 徽标消失 = 用户永久零感知（悬挂 1）。
 */

const handoffExec = {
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
    ],
    autoTried: [],
  },
}

function mountNode(data: Record<string, unknown>, provideOpen = true) {
  const openRepairCard = vi.fn()
  const w = mount(NeoBaseNode, {
    props: { nodeType: 'image', data },
    global: {
      provide: {
        [CANVAS_NODE_RENAME_KEY as symbol]: vi.fn(),
        [CANVAS_NODE_ADD_AGENT_KEY as symbol]: vi.fn(),
        [CANVAS_NODE_OPEN_CONTEXT_MENU_KEY as symbol]: vi.fn(),
        [CANVAS_NODE_CLICK_GUARD_KEY as symbol]: { markSuppressed: vi.fn() },
        ...(provideOpen
          ? { [CANVAS_DELIVERY_REPAIR_OPEN_KEY as symbol]: openRepairCard }
          : {}),
      },
    },
  })
  return { w, openRepairCard }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('NeoBaseNode：交付待处理徽标（A2-3）', () => {
  it('节点带交回件 ⇒ 渲染「需你处理」徽标', () => {
    const { w } = mountNode({ deliveryExecution: handoffExec })
    expect(w.find('[data-testid="node-delivery-repair-badge"]').exists()).toBe(true)
    w.unmount()
  })

  it('点击徽标 ⇒ 请求打开修复卡片（带节点 id）', async () => {
    const { w, openRepairCard } = mountNode({ deliveryExecution: handoffExec })
    await w.find('[data-testid="node-delivery-repair-badge"]').trigger('click')
    expect(openRepairCard).toHaveBeenCalledWith('node-1')
    w.unmount()
  })

  it('普通节点（无 deliveryExecution）⇒ 无徽标（既有节点视觉零变化）', () => {
    const { w } = mountNode({ status: 'completed' })
    expect(w.find('[data-testid="node-delivery-repair-badge"]').exists()).toBe(false)
    w.unmount()
  })

  it('⭐ 非法交回件 ⇒ 无徽标（fail-closed：宁可无提示，也不渲染半份交回件）', () => {
    const { w } = mountNode({ deliveryExecution: { state: 'running', handoff: { stepKey: 'x' } } })
    expect(w.find('[data-testid="node-delivery-repair-badge"]').exists()).toBe(false)
    w.unmount()
  })

  it('没有提供打开回调（只读页/回放页）⇒ 无徽标（不渲染点了没反应的按钮）', () => {
    const { w } = mountNode({ deliveryExecution: handoffExec }, false)
    expect(w.find('[data-testid="node-delivery-repair-badge"]').exists()).toBe(false)
    w.unmount()
  })
})
