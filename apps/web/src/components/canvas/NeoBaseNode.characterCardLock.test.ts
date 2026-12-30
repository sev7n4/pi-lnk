import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { CANVAS_CHARACTER_CARD_BINDINGS_KEY } from '@/composables/canvasNodeActions'
import type { CharacterCardBindingFact } from '@/utils/characterCardBindings'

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
 * ⭐⭐ C6 裁决判据：**锁标记在节点标题栏内，画面上零浮层**。
 *
 * 背景：第 5 轮稿面把「🔒 简宁 v3」做成浮在分镜缩略图上的胶囊，
 * 用户实测反馈**遮挡画面**（视频节点的核心信息就是画面）⇒ 取消浮层，
 * 改放节点外部的标题栏（`neo-node-external-title`）。
 *
 * 这条判据钉住两件事：
 * ① 锁标记存在（绑定事实可见）；
 * ② 它**不在节点主体内**（不遮挡画面）—— 后者靠「锁标记不在 `.neo-node` 内」断言。
 */

function fact(over: Partial<CharacterCardBindingFact> = {}): CharacterCardBindingFact {
  return {
    id: 'b1',
    nodeId: 'node-1',
    slot: 'primary',
    cardVersionId: 'v3',
    cardId: 'c1',
    cardName: '简宁',
    boundVersionNo: 3,
    currentVersionNo: 3,
    stale: false,
    sourceNodeId: 'cc1',
    edgeId: 'e-cc1-node-1',
    status: 'active',
    ...over,
  }
}

function mountNode(facts: CharacterCardBindingFact[] | null) {
  return mount(NeoBaseNode, {
    props: { nodeType: 'image', data: { status: 'completed' } },
    global: {
      provide: {
        [CANVAS_CHARACTER_CARD_BINDINGS_KEY as symbol]: ref(facts ?? []),
      },
    },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('NeoBaseNode：角色卡锁标记（C6 · 零遮挡）', () => {
  it('本节点被角色卡锁定 ⇒ 标题栏渲染锁标记（含版本号）', () => {
    const w = mountNode([fact()])
    const badge = w.find('[data-testid="node-character-card-lock"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('v3')
    w.unmount()
  })

  it('⭐ 锁标记在**节点主体之外**（标题栏内）⇒ 画面零遮挡', () => {
    const w = mountNode([fact()])
    const badge = w.find('[data-testid="node-character-card-lock"]')
    // 锁标记必须不在 `.neo-node`（节点主体＝画面）内部
    expect(badge.element.closest('.neo-node')).toBeNull()
    w.unmount()
  })

  it('版本落后 ⇒ 锁标记转琥珀（is-stale）', () => {
    const w = mountNode([fact({ boundVersionNo: 1, currentVersionNo: 3, stale: true })])
    expect(w.find('[data-testid="node-character-card-lock"]').classes()).toContain('is-stale')
    w.unmount()
  })

  it('多角色锁定 ⇒ 显示数量', () => {
    const w = mountNode([fact(), fact({ id: 'b2', slot: 'cast:男主' })])
    expect(w.find('[data-testid="node-character-card-lock"]').text()).toContain('2')
    w.unmount()
  })

  it('绑定的是别的节点 ⇒ 本节点无锁标记', () => {
    const w = mountNode([fact({ nodeId: 'other-node' })])
    expect(w.find('[data-testid="node-character-card-lock"]').exists()).toBe(false)
    w.unmount()
  })

  it('无绑定事实（未注入 / 只读页）⇒ 无锁标记，既有节点视觉零变化', () => {
    const w = mountNode(null)
    expect(w.find('[data-testid="node-character-card-lock"]').exists()).toBe(false)
    w.unmount()
  })

  it('tooltip 含角色名与版本（纯图标语义靠悬停补齐）', () => {
    const w = mountNode([fact()])
    const title = w.find('[data-testid="node-character-card-lock"]').attributes('title')
    expect(title).toContain('简宁')
    expect(title).toContain('v3')
    w.unmount()
  })
})
