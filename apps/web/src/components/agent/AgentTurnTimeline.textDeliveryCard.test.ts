import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import {
  CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY,
  MOBILE_NODE_OPEN_VIEWER_KEY,
} from '@/composables/canvasNodeActions'
import type { TimelinePart } from './turnTimeline'

/**
 * SSE 文本类产物长条卡接线判据（2026-12-29）：
 * 单击 ⇒ 既有阅读器；定位 ⇒ 既有 focusNode；编辑 ⇒ 同阅读器 + initialEdit；
 * 圆形＋号 ⇒ 复制产物正文到当前画布的新文本节点。
 */
const artifact = (over: Partial<Extract<TimelinePart, { kind: 'artifact' }>> = {}): TimelinePart => ({
  kind: 'artifact',
  id: `a-${over.nodeId ?? 't1'}`,
  nodeId: over.nodeId ?? 't1',
  nodeType: over.nodeType ?? 'text',
  title: over.title ?? '分镜表 v1',
  status: 'done',
  ...over,
} as TimelinePart)

const canvasNode = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, data })

function mountTimeline(opts: {
  viewer?: ReturnType<typeof vi.fn>
  createTextNode?: ReturnType<typeof vi.fn>
  nodes?: unknown[]
} = {}) {
  const provide: Record<symbol, unknown> = {}
  if (opts.viewer) provide[MOBILE_NODE_OPEN_VIEWER_KEY as symbol] = opts.viewer
  if (opts.createTextNode) {
    provide[CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY as symbol] = opts.createTextNode
  }
  return mount(AgentTurnTimeline, {
    props: {
      parts: [
        artifact({ nodeId: 't1', title: '分镜表 v1' }),
        artifact({ nodeId: 'i1', nodeType: 'image', title: '主视觉', url: 'https://x/a.png' }),
      ],
      canvasNodes: (opts.nodes ?? [
        canvasNode('t1', 'text', { content: '镜头一：撞杯泼酒', format: 'plain' }),
        canvasNode('i1', 'image', { url: 'https://x/a.png' }),
      ]) as never,
    },
    global: { provide },
    attachTo: document.body,
  })
}

describe('AgentTurnTimeline — 文本产物长条卡接线', () => {
  it('文本产物走长条卡，媒体产物仍走 96px 磁贴（零回归）', async () => {
    const w = mountTimeline()
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-tile-t1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-tile-i1"]').classes()).toContain('delivery-tile')
    expect(w.find('[data-test="delivery-locate-t1"]').exists()).toBe(true)
    w.unmount()
  })

  it('单击文本卡 ⇒ 既有阅读器 inject 命中，带节点本体、不带 initialEdit', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-tile-t1"]').trigger('click')
    expect(viewer).toHaveBeenCalledTimes(1)
    expect(viewer).toHaveBeenCalledWith({
      id: 't1',
      type: 'text',
      data: { content: '镜头一：撞杯泼酒', format: 'plain' },
    })
    expect(w.emitted('focusNode')).toBeUndefined()
    w.unmount()
  })

  it('定位按钮 ⇒ 既有 focusNode 行为不变', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-locate-t1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['t1']])
    expect(viewer).not.toHaveBeenCalled()
    w.unmount()
  })

  it('编辑按钮 ⇒ 同阅读器 + initialEdit:true（直接进入文本编辑模式）', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-edit-t1"]').trigger('click')
    expect(viewer).toHaveBeenCalledTimes(1)
    expect(viewer).toHaveBeenCalledWith({
      id: 't1',
      type: 'text',
      data: { content: '镜头一：撞杯泼酒', format: 'plain' },
      initialEdit: true,
    })
    w.unmount()
  })

  it('圆形＋号 ⇒ 把该文本产物正文复制到当前画布新文本节点', async () => {
    const createTextNode = vi.fn()
    const w = mountTimeline({ createTextNode })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-add-t1"]').trigger('click')
    expect(createTextNode).toHaveBeenCalledTimes(1)
    expect(createTextNode).toHaveBeenCalledWith({
      content: '镜头一：撞杯泼酒',
      format: 'plain',
      title: '分镜表 v1',
      sourceNodeId: 't1',
    })
    w.unmount()
  })
})
