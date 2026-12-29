import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import {
  CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY,
  MOBILE_NODE_OPEN_EDITOR_KEY,
  MOBILE_NODE_OPEN_VIEWER_KEY,
} from '@/composables/canvasNodeActions'
import type { TimelinePart } from './turnTimeline'

/**
 * SSE 文本 / 音频 / 图片 / 视频产物长条卡接线判据（2026-12-29）：
 * 单击 ⇒ 既有阅读器；定位 ⇒ 既有 focusNode；编辑 ⇒ 文本同阅读器 + initialEdit / 媒体既有编辑浮层；
 * 圆形＋号 ⇒ 文本复制正文为新文本节点 / 媒体复制产物 url 等为同类型新节点。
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
  createTextNode?: ReturnType<typeof vi.fn>
  nodes?: unknown[]
  withAudio?: boolean
  withVideo?: boolean
} = {}) {
  const provide: Record<symbol, unknown> = {}
  if (opts.viewer) provide[MOBILE_NODE_OPEN_VIEWER_KEY as symbol] = opts.viewer
  if (opts.editor) provide[MOBILE_NODE_OPEN_EDITOR_KEY as symbol] = opts.editor
  if (opts.createTextNode) {
    provide[CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY as symbol] = opts.createTextNode
  }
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

describe('AgentTurnTimeline — 文本产物长条卡接线', () => {
  it('文本与图片产物都走长条卡，定位按钮落在卡内', async () => {
    const w = mountTimeline()
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-tile-t1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-tile-i1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-locate-t1"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-locate-i1"]').exists()).toBe(true)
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

describe('AgentTurnTimeline — 音频产物长条卡接线（同步文本卡）', () => {
  it('音频产物走长条卡，定位按钮在卡内', async () => {
    const w = mountTimeline({ withAudio: true })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-tile-a1"]').classes()).toContain('delivery-text-card')
    expect(w.find('[data-test="delivery-locate-a1"]').exists()).toBe(true)
    w.unmount()
  })

  it('单击音频卡 ⇒ 既有阅读器 inject 命中', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({ viewer, withAudio: true })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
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
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-locate-a1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['a1']])
    w.unmount()
  })

  it('音频编辑按钮 ⇒ 既有节点编辑浮层 inject 命中（PC 选中 + 移动 sheet）', async () => {
    const editor = vi.fn()
    const viewer = vi.fn()
    const w = mountTimeline({ editor, viewer, withAudio: true })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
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

  it('音频圆形＋号 ⇒ 复制产物 url/时长等字段为新音频节点', async () => {
    const createTextNode = vi.fn()
    const w = mountTimeline({ createTextNode, withAudio: true })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    await w.find('[data-test="delivery-add-a1"]').trigger('click')
    expect(createTextNode).toHaveBeenCalledTimes(1)
    expect(createTextNode).toHaveBeenCalledWith({
      nodeType: 'audio',
      media: {
        url: '/api/uploads/x/voice.mp3',
        durationMs: 65000,
        prompt: '温柔旁白',
        audioModel: 'seed-audio-1.0',
      },
      title: '旁白 · 第 1 场',
      sourceNodeId: 'a1',
    })
    w.unmount()
  })
})

describe('AgentTurnTimeline — 图片 / 视频产物长条卡接线', () => {
  it('图片卡：单击阅读器、定位、编辑浮层、＋号复制图片产物字段', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const createTextNode = vi.fn()
    const w = mountTimeline({ viewer, editor, createTextNode })
    await w.find('[data-test="delivery-toggle"]').trigger('click')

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
    expect(createTextNode).toHaveBeenCalledWith({
      nodeType: 'image',
      media: {
        url: 'https://x/a.png',
        prompt: '霓虹街角',
        imageModel: 'seed-image-1.0',
        imageAspect: '16:9',
        imageResolution: '1K',
        imageCount: 1,
      },
      title: '主视觉',
      sourceNodeId: 'i1',
    })
    w.unmount()
  })

  it('视频卡：单击阅读器、定位、编辑浮层、＋号复制视频产物字段', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const createTextNode = vi.fn()
    const w = mountTimeline({ viewer, editor, createTextNode, withVideo: true })
    await w.find('[data-test="delivery-toggle"]').trigger('click')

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
    expect(createTextNode).toHaveBeenCalledWith({
      nodeType: 'video',
      media: {
        url: 'https://x/v.mp4',
        durationMs: 12000,
        prompt: '镜头缓缓推进',
        videoModel: 'seed-video-1.0',
        videoSettings: { aspectRatio: '16:9', duration: 5 },
      },
      title: '镜头一 · 成片',
      sourceNodeId: 'v1',
    })
    w.unmount()
  })
})

describe('AgentTurnTimeline — 未知类型产物接线兜底', () => {
  it('未知类型与已知产物同款长条卡，编辑与＋号均降级为定位（无死按钮）', async () => {
    const viewer = vi.fn()
    const editor = vi.fn()
    const createTextNode = vi.fn()
    const w = mount(AgentTurnTimeline, {
      props: {
        parts: [artifact({ nodeId: 'u1', nodeType: 'mystery', title: '未知产物' })],
        canvasNodes: [canvasNode('u1', 'mystery', {})] as never,
      },
      global: {
        provide: {
          [MOBILE_NODE_OPEN_VIEWER_KEY as symbol]: viewer,
          [MOBILE_NODE_OPEN_EDITOR_KEY as symbol]: editor,
          [CANVAS_CREATE_TEXT_NODE_FROM_DELIVERY_KEY as symbol]: createTextNode,
        },
      },
      attachTo: document.body,
    })
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-tile-u1"]').classes()).toContain('delivery-text-card')
    await w.find('[data-test="delivery-edit-u1"]').trigger('click')
    await w.find('[data-test="delivery-add-u1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['u1'], ['u1']])
    expect(viewer).not.toHaveBeenCalled()
    expect(editor).not.toHaveBeenCalled()
    expect(createTextNode).not.toHaveBeenCalled()
    w.unmount()
  })
})
