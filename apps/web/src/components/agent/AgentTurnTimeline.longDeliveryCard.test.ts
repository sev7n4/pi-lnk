import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import {
  CANVAS_NODE_ADD_AGENT_KEY,
  MOBILE_NODE_OPEN_EDITOR_KEY,
  MOBILE_NODE_OPEN_VIEWER_KEY,
} from '@/composables/canvasNodeActions'
import type { TimelinePart } from './turnTimeline'

/**
 * SSE 文本 / 音频 / 图片 / 视频产物长条卡接线判据（2026-12-31 修订）：
 * 单击 ⇒ 既有阅读器；定位 ⇒ 既有 focusNode；编辑 ⇒ 文本同阅读器 + initialEdit / 媒体既有编辑浮层；
 * 对话气泡＋号 ⇒ 复用 CANVAS_NODE_ADD_AGENT_KEY 把该产物加入 composer 引用（不再复制新建画布节点）。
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
  editor?: ReturnType<typeof vi.fn>
  addToAgent?: ReturnType<typeof vi.fn>
  nodes?: unknown[]
  withAudio?: boolean
  withVideo?: boolean
} = {}) {
  const provide: Record<symbol, unknown> = {}
  if (opts.viewer) provide[MOBILE_NODE_OPEN_VIEWER_KEY as symbol] = opts.viewer
  if (opts.editor) provide[MOBILE_NODE_OPEN_EDITOR_KEY as symbol] = opts.editor
  if (opts.addToAgent) provide[CANVAS_NODE_ADD_AGENT_KEY as symbol] = opts.addToAgent
  return mount(AgentTurnTimeline, {
    props: {
      parts: [
        artifact({ nodeId: 't1', title: '分镜表 v1' }),
        ...(opts.withAudio ? [artifact({ nodeId: 'a1', nodeType: 'audio', title: '旁白 · 第 1 场' })] : []),
        artifact({ nodeId: 'i1', nodeType: 'image', title: '主视觉', url: 'https://x/a.png' }),
        ...(opts.withVideo ? [artifact({ nodeId: 'v1', nodeType: 'video', title: '镜头一 · 成片' })] : []),
      ],
      canvasNodes: (opts.nodes ?? [
        canvasNode('t1', 'text', { content: '镜头一：撞杯泼酒', format: 'plain' }),
        ...(opts.withAudio
          ? [canvasNode('a1', 'audio', {
              url: '/api/uploads/x/voice.mp3',
              durationMs: 65000,
              prompt: '温柔旁白',
              audioModel: 'seed-audio-1.0',
            })]
          : []),
        canvasNode('i1', 'image', {
          url: 'https://x/a.png',
          prompt: '霓虹街角',
          imageModel: 'seed-image-1.0',
          imageAspect: '16:9',
          imageResolution: '1K',
          imageCount: 1,
        }),
        ...(opts.withVideo
          ? [canvasNode('v1', 'video', {
              url: 'https://x/v.mp4',
              durationMs: 12000,
              prompt: '镜头缓缓推进',
              videoModel: 'seed-video-1.0',
              videoSettings: { aspectRatio: '16:9', duration: 5 },
            })]
          : []),
      ]) as never,
    },
    global: { provide },
    attachTo: document.body,
  })
}

/** ≤3 项默认全展开；>3 项默认展开最近 3 条 + 更多按钮。判据前置统一走「确保展开」。 */
async function ensureDeliveryExpanded(w: ReturnType<typeof mountTimeline>): Promise<void> {
  if (!w.find('[data-test="delivery-strip"]').exists()) {
    await w.find('[data-test="delivery-toggle"]').trigger('click')
  }
}

describe('AgentTurnTimeline — 文本产物长条卡接线', () => {
  it('文本与图片产物都走长条卡，定位按钮落在卡内', async () => {
    const w = mountTimeline()
    await ensureDeliveryExpanded(w)
    expect(w.find('[data-test="delivery-tile-t1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-tile-i1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-locate-t1"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-locate-i1"]').exists()).toBe(true)
    w.unmount()
  })

  it('单击文本卡 ⇒ 既有阅读器 inject 命中，带节点本体、不带 initialEdit', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer })
    await ensureDeliveryExpanded(w)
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
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-locate-t1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['t1']])
    expect(viewer).not.toHaveBeenCalled()
    w.unmount()
  })

  it('编辑按钮 ⇒ 同阅读器 + initialEdit:true（直接进入文本编辑模式）', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer })
    await ensureDeliveryExpanded(w)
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

  it('气泡＋号 ⇒ 把该文本产物节点加入 Agent 引用（不新建画布节点）', async () => {
    const addToAgent = vi.fn()
    const w = mountTimeline({ addToAgent })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-add-t1"]').trigger('click')
    expect(addToAgent).toHaveBeenCalledTimes(1)
    expect(addToAgent).toHaveBeenCalledWith('t1')
    expect(w.emitted('focusNode')).toBeUndefined()
    w.unmount()
  })
})

describe('AgentTurnTimeline — 音频产物长条卡接线（同步文本卡）', () => {
  it('音频产物走长条卡，定位按钮在卡内', async () => {
    const w = mountTimeline({ withAudio: true })
    await ensureDeliveryExpanded(w)
    expect(w.find('[data-test="delivery-tile-a1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-locate-a1"]').exists()).toBe(true)
    w.unmount()
  })

  it('单击音频卡 ⇒ 既有阅读器 inject 命中', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer, withAudio: true })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-tile-a1"]').trigger('click')
    expect(viewer).toHaveBeenCalledWith({
      id: 'a1',
      type: 'audio',
      data: {
        url: '/api/uploads/x/voice.mp3',
        durationMs: 65000,
        prompt: '温柔旁白',
        audioModel: 'seed-audio-1.0',
      },
    })
    w.unmount()
  })

  it('音频定位按钮 ⇒ 既有 focusNode 行为不变', async () => {
    const w = mountTimeline({ withAudio: true })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-locate-a1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['a1']])
    w.unmount()
  })

  it('音频编辑按钮 ⇒ 既有节点编辑浮层 inject 命中（PC 选中 + 移动 sheet）', async () => {
    const editor = vi.fn()
    const viewer = vi.fn()
    const w = mountTimeline({ editor, viewer, withAudio: true })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-edit-a1"]').trigger('click')
    expect(editor).toHaveBeenCalledTimes(1)
    expect(editor).toHaveBeenCalledWith({
      id: 'a1',
      type: 'audio',
      data: {
        url: '/api/uploads/x/voice.mp3',
        durationMs: 65000,
        prompt: '温柔旁白',
        audioModel: 'seed-audio-1.0',
      },
    })
    expect(viewer).not.toHaveBeenCalled()
    w.unmount()
  })

  it('音频气泡＋号 ⇒ 把该音频产物节点加入 Agent 引用', async () => {
    const addToAgent = vi.fn()
    const w = mountTimeline({ addToAgent, withAudio: true })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-add-a1"]').trigger('click')
    expect(addToAgent).toHaveBeenCalledTimes(1)
    expect(addToAgent).toHaveBeenCalledWith('a1')
    w.unmount()
  })
})

describe('AgentTurnTimeline — 图片 / 视频产物长条卡接线', () => {
  it('图片卡：单击阅读器、定位、编辑浮层、气泡＋号加入引用', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const addToAgent = vi.fn()
    const w = mountTimeline({ viewer, editor, addToAgent })
    await ensureDeliveryExpanded(w)

    expect(w.find('[data-test="delivery-tile-i1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-tile-i1"] [data-testid="delivery-tile-thumb"]').attributes('src')).toBe('https://x/a.png')
    expect(w.find('[data-test="delivery-tile-i1"] [data-testid="delivery-tile-play"]').exists()).toBe(false)
    await w.find('[data-test="delivery-tile-i1"]').trigger('click')
    expect(viewer).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', type: 'image' }))

    await w.find('[data-test="delivery-locate-i1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['i1']])

    await w.find('[data-test="delivery-edit-i1"]').trigger('click')
    expect(editor).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', type: 'image' }))

    await w.find('[data-test="delivery-add-i1"]').trigger('click')
    expect(addToAgent).toHaveBeenCalledTimes(1)
    expect(addToAgent).toHaveBeenCalledWith('i1')
    w.unmount()
  })

  it('视频卡：单击阅读器、定位、编辑浮层、气泡＋号加入引用', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const addToAgent = vi.fn()
    const w = mountTimeline({ viewer, editor, addToAgent, withVideo: true })
    await ensureDeliveryExpanded(w)

    expect(w.find('[data-test="delivery-tile-v1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-tile-v1"] [data-testid="delivery-tile-thumb"]').attributes('src')).toBe('https://x/v.mp4')
    expect(w.find('[data-test="delivery-tile-v1"] [data-testid="delivery-tile-play"]').exists()).toBe(true)
    await w.find('[data-test="delivery-tile-v1"]').trigger('click')
    expect(viewer).toHaveBeenCalledWith(expect.objectContaining({ id: 'v1', type: 'video' }))

    await w.find('[data-test="delivery-locate-v1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['v1']])

    await w.find('[data-test="delivery-edit-v1"]').trigger('click')
    expect(editor).toHaveBeenCalledWith(expect.objectContaining({ id: 'v1', type: 'video' }))

    await w.find('[data-test="delivery-add-v1"]').trigger('click')
    expect(addToAgent).toHaveBeenCalledTimes(1)
    expect(addToAgent).toHaveBeenCalledWith('v1')
    w.unmount()
  })
})

describe('AgentTurnTimeline — 未知类型产物接线兜底', () => {
  it('未知类型与已知产物同款长条卡，编辑与气泡＋号均降级为定位（无死按钮）', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const addToAgent = vi.fn()
    const w = mount(AgentTurnTimeline, {
      props: {
        parts: [artifact({ nodeId: 'u1', nodeType: 'mystery', title: '未知产物' })],
        canvasNodes: [canvasNode('u1', 'mystery', {})] as never,
      },
      global: {
        provide: {
          [MOBILE_NODE_OPEN_VIEWER_KEY as symbol]: viewer,
          [MOBILE_NODE_OPEN_EDITOR_KEY as symbol]: editor,
          [CANVAS_NODE_ADD_AGENT_KEY as symbol]: addToAgent,
        },
      },
      attachTo: document.body,
    })
    await ensureDeliveryExpanded(w)
    expect(w.find('[data-test="delivery-tile-u1"]').classes()).toContain('delivery-text-card')
    await w.find('[data-test="delivery-edit-u1"]').trigger('click')
    await w.find('[data-test="delivery-add-u1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['u1'], ['u1']])
    expect(viewer).not.toHaveBeenCalled()
    expect(editor).not.toHaveBeenCalled()
    expect(addToAgent).not.toHaveBeenCalled()
    w.unmount()
  })

  it('无注入通路时气泡＋号降级为定位（不留死按钮）', async () => {
    const w = mountTimeline()
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-add-t1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['t1']])
    w.unmount()
  })
})
