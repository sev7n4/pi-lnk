import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import {
  CANVAS_CHARACTER_CARD_BINDINGS_KEY,
  CANVAS_CHARACTER_CARD_EDIT_KEY,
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
    useNode: () => ({ id: 'cc-node-1' }),
    useVueFlow: () => ({ updateNodeData: vi.fn() }),
  }
})

import CanvasNodeCharacterCard from './CanvasNodeCharacterCard.vue'

function mountNode(currentVersionNo: number | null = 1) {
  const actions = {
    editTurnaround: vi.fn(),
    editVoice: vi.fn(),
    upgradeNodeVersion: vi.fn(),
    resolveCurrentVersionNo: vi.fn(() => currentVersionNo),
  }
  const w = mount(CanvasNodeCharacterCard, {
    props: {
      id: 'cc-node-1',
      data: {
        characterCardId: 'cc-1',
        characterCardVersionId: 'v1',
        versionNo: 1,
        turnaroundUrl: 'https://cdn.example.com/v1.png',
        voiceProfileId: 'vp-1',
        label: '简宁',
      },
    },
    global: {
      provide: {
        [CANVAS_CHARACTER_CARD_BINDINGS_KEY as symbol]: ref([]),
        [CANVAS_CHARACTER_CARD_EDIT_KEY as symbol]: actions,
      },
    },
  })
  return { w, actions }
}

describe('CanvasNodeCharacterCard — 编辑态与版本升级', () => {
  it('⭐ 常态零编辑按钮；hover 显现图像/音色两个独立入口，且都在画面区之外（C6 零遮挡）', async () => {
    const { w, actions } = mountNode()
    expect(w.find('[data-testid="cc-node-edit-turnaround"]').exists()).toBe(false)
    await w.find('.cc-node').trigger('mouseenter')
    const bar = w.find('[data-testid="cc-node-edit-bar"]')
    expect(bar.exists()).toBe(true)
    expect(w.find('.cc-node-media').find('[data-testid="cc-node-edit-bar"]').exists()).toBe(false)
    await w.find('[data-testid="cc-node-edit-turnaround"]').trigger('click')
    await w.find('[data-testid="cc-node-edit-voice"]').trigger('click')
    expect(actions.editTurnaround).toHaveBeenCalledWith('cc-1', 'cc-node-1')
    expect(actions.editVoice).toHaveBeenCalledWith('cc-1', 'cc-node-1')
  })

  it('⭐ 判别式：角色卡当前版本高于节点定格版本才显示「升级此节点」，点击不改绑定', async () => {
    const same = mountNode(1)
    expect(same.w.find('[data-testid="cc-node-upgrade-version"]').exists()).toBe(false)

    const newer = mountNode(3)
    const btn = newer.w.find('[data-testid="cc-node-upgrade-version"]')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toContain('v3')
    await btn.trigger('click')
    expect(newer.actions.upgradeNodeVersion).toHaveBeenCalledWith('cc-node-1', 'cc-1')
  })

  it('无编辑契约注入时不渲染编辑条或升级按钮（独立渲染降级）', async () => {
    const w = mount(CanvasNodeCharacterCard, {
      props: { id: 'cc-node-1', data: { characterCardId: 'cc-1', versionNo: 1 } },
    })
    await w.find('.cc-node').trigger('mouseenter')
    expect(w.find('[data-testid="cc-node-edit-bar"]').exists()).toBe(false)
    expect(w.find('[data-testid="cc-node-upgrade-version"]').exists()).toBe(false)
  })
})
