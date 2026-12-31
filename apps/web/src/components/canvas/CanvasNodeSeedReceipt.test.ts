import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, type Component } from 'vue'
import { createPinia } from 'pinia'

/**
 * Seed-Audio 变换回执 UI 回归锁（规格 2026-12-31 §8.7 / AC-9）。
 *
 * ① 无回执 ⇒ 节点卡零 Seed 变换元素（负向）；
 * ② 有回执 ⇒ 锚点卡摘要「分轨 · N 轨」/「翻配 · 语种 · 成片 + N 轨」+ 定位派生按钮；
 * ③ 派生音轨节点角标「轨 N · 类型」；翻配成片角标「翻配成片」+ 字幕下载；
 * ④ 锚点 ⓘ 打开检查器时透传 `assetMeta.seedAudioTransform`。
 */

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 's1' } }) }))

vi.mock('@vue-flow/core', () => ({
  Handle: defineComponent({
    name: 'Handle',
    setup: (_, { slots }) => () => h('div', { class: 'mock-handle' }, slots.default?.()),
  }),
  Position: { Top: 'top', Bottom: 'bottom' },
  useNode: () => ({ id: 'node-1' }),
}))

vi.mock('@/components/canvas/NeoBaseNode.vue', () => ({
  default: defineComponent({
    name: 'NeoBaseNode',
    setup: (_, { slots }) => () => h('div', { class: 'mock-base-node' }, slots.default?.()),
  }),
}))

vi.mock('@/components/canvas/NodeTaskCornerActions.vue', () => ({
  default: defineComponent({ name: 'NodeTaskCornerActions', setup: () => () => null }),
}))

vi.mock('@/components/canvas/NodeStatusInfoButton.vue', () => ({
  default: defineComponent({
    name: 'NodeStatusInfoButton',
    emits: ['inspect'],
    setup(_, { emit }) {
      return () => h('button', { class: 'mock-inspect-btn', onClick: () => emit('inspect') }, 'inspect')
    },
  }),
}))

vi.mock('@/components/canvas/VideoTimelineCard.vue', () => ({
  default: defineComponent({ name: 'VideoTimelineCard', setup: () => () => null }),
}))

vi.mock('@/components/canvas/NodePendingPrompt.vue', () => ({
  default: defineComponent({ name: 'NodePendingPrompt', setup: () => () => null }),
}))

vi.mock('@/components/media/MediaInfoSummary.vue', () => ({
  default: defineComponent({ name: 'MediaInfoSummary', setup: () => () => null }),
}))

vi.mock('@/composables/useNodeMediaUpload', () => ({
  useNodeMediaUpload: () => ({
    accept: '*/*',
    dragOver: { value: false },
    rejectFlash: { value: false },
    fileInput: { value: null },
    openPicker: vi.fn(),
    onFileChange: vi.fn(),
    onDragOver: vi.fn(),
    onDragLeave: vi.fn(),
    onDrop: vi.fn(),
  }),
}))

vi.mock('@/composables/useNodeMediaInfoFooter', () => ({
  useNodeMediaInfoFooter: () => ({ applyDurationSec: vi.fn() }),
}))

const mocks = vi.hoisted(() => ({
  openInspector: vi.fn(),
  locateCanvasNodes: vi.fn(async () => {}),
  downloadMediaFile: vi.fn(async () => {}),
}))
const { openInspector, locateCanvasNodes, downloadMediaFile } = mocks
vi.mock('@/composables/useMediaInspector', () => ({
  useMediaInspector: () => ({
    openInspector: mocks.openInspector,
    locateCanvasNodes: mocks.locateCanvasNodes,
  }),
}))

vi.mock('@/composables/useCanvasMedia', () => ({
  downloadMediaFile: mocks.downloadMediaFile,
  isUpstreamMediaUrl: () => false,
  mediaDownloadName: (_url: string, _kind: string, fallback?: string) => fallback ?? 'file',
  UPSTREAM_MEDIA_DOWNLOAD_HINT: 'hint',
}))

vi.mock('@/composables/useAssetLibrary', () => ({
  saveAssetToLibrary: vi.fn(),
}))

vi.mock('@/services/api-base', () => ({
  getApiBaseUrl: () => 'http://localhost:3001',
  resolveMediaUrl: (u: string) => u,
}))

vi.mock('@/composables/useCapabilities', () => ({
  useCapabilities: () => ({ videoTimelineRenderEnabled: { value: false } }),
}))

vi.mock('@/composables/useVideoTimelineEdit', () => ({
  requestTimelineRender: vi.fn(),
}))

import CanvasNodeAudio from './CanvasNodeAudio.vue'
import CanvasNodeVideo from './CanvasNodeVideo.vue'

function mountNode(comp: Component, data: Record<string, unknown>) {
  return mount(comp, {
    props: { id: 'node-1', data: data as never },
    global: { plugins: [createPinia()] },
  })
}

const separateReceipt = {
  taskType: 'separate_audio',
  recordId: 'rec-sep',
  tracks: [
    { index: 1, url: '/files/t1.mp3', type: '人声' },
    { index: 2, url: '/files/t2.mp3', type: '伴奏' },
    { index: 3, url: '/files/t3.mp3', type: '鼓' },
  ],
  derivedNodeIds: ['n1', 'n2', 'n3'],
  mainUrl: '/files/t1.mp3',
}

beforeEach(() => {
  openInspector.mockClear()
  locateCanvasNodes.mockClear()
  downloadMediaFile.mockClear()
})
afterEach(() => {
  openInspector.mockClear()
  locateCanvasNodes.mockClear()
  downloadMediaFile.mockClear()
})

describe('CanvasNodeAudio：Seed-Audio 变换回执', () => {
  it('无回执 ⇒ 节点卡零 Seed 变换元素（负向）', () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/a.mp3',
      status: 'completed',
      generationRecordId: 'g1',
    })
    expect(w.find('[data-testid="seed-audio-receipt"]').exists()).toBe(false)
    expect(w.find('[data-testid="seed-audio-locate-derived"]').exists()).toBe(false)
    expect(w.find('[data-testid="seed-audio-track-badge"]').exists()).toBe(false)
    w.unmount()
  })

  it('非法回执（缺 taskType）⇒ 同样零 Seed 变换元素', () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/a.mp3',
      status: 'completed',
      seedAudioTransform: { tracks: [{ url: '/files/t1.mp3' }] },
    })
    expect(w.find('[data-testid="seed-audio-receipt"]').exists()).toBe(false)
    w.unmount()
  })

  it('分轨锚点回执 ⇒ 摘要「分轨 · 3 轨」+ 定位派生按钮触发 locateCanvasNodes', async () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/a.mp3',
      status: 'completed',
      seedAudioTransform: separateReceipt,
    })
    const receipt = w.find('[data-testid="seed-audio-receipt"]')
    expect(receipt.exists(), '摘要条必须渲染').toBe(true)
    expect(receipt.text()).toContain('分轨 · 3 轨')
    const locateBtn = w.find('[data-testid="seed-audio-locate-derived"]')
    expect(locateBtn.exists(), '定位派生按钮必须渲染').toBe(true)
    await locateBtn.trigger('click')
    expect(locateCanvasNodes).toHaveBeenCalledTimes(1)
    expect(locateCanvasNodes).toHaveBeenCalledWith(['n1', 'n2', 'n3'])
    w.unmount()
  })

  it('翻配锚点回执 ⇒ 摘要含语种与成片 + 轨数', () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/a.mp3',
      status: 'completed',
      audioTransform: { taskType: 'dubbing_video', targetLanguage: 'ja' },
      seedAudioTransform: {
        taskType: 'dubbing_video',
        videoNodeId: 'nv',
        videoUrl: '/files/dub.mp4',
        tracks: [{ index: 1, url: '/files/t1.mp3' }, { index: 2, url: '/files/t2.mp3' }],
        derivedNodeIds: ['nv', 't1', 't2'],
      },
    })
    expect(w.find('[data-testid="seed-audio-receipt"]').text()).toContain(
      '翻配 · 日语 · 成片 + 2 轨',
    )
    w.unmount()
  })

  it('派生音轨节点 ⇒ 角标「轨 1 · 人声」', () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/t1.mp3',
      status: 'completed',
      trackIndex: 1,
      trackType: '人声',
    })
    const badge = w.find('[data-testid="seed-audio-track-badge"]')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toBe('轨 1 · 人声')
    w.unmount()
  })

  it('点击 ⓘ ⇒ openInspector 透传 assetMeta.seedAudioTransform 与 audioTransform', async () => {
    const w = mountNode(CanvasNodeAudio, {
      url: '/files/a.mp3',
      status: 'completed',
      generationRecordId: 'g1',
      seedAudioTransform: separateReceipt,
      audioTransform: { taskType: 'separate_audio', sourceNodeId: 'src-1' },
    })
    await w.find('.neo-media-inspector-btn').trigger('click')
    expect(openInspector).toHaveBeenCalledTimes(1)
    const payload = openInspector.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.assetMeta).toEqual({
      seedAudioTransform: separateReceipt,
      audioTransform: { taskType: 'separate_audio', sourceNodeId: 'src-1' },
    })
    w.unmount()
  })
})

describe('CanvasNodeVideo：Seed-Audio 翻配成片', () => {
  it('普通视频节点（无 seed 字段）⇒ 无角标、无字幕条、且不渲染占位块（负向 + v-if 链回归）', () => {
    const w = mountNode(CanvasNodeVideo, {
      url: '/files/a.mp4',
      status: 'completed',
      generationRecordId: 'g1',
    })
    expect(w.find('[data-testid="seed-audio-dubbing-badge"]').exists()).toBe(false)
    expect(w.find('[data-testid="seed-audio-subtitle-links"]').exists()).toBe(false)
    expect(w.find('.neo-node-placeholder').exists(), '有 url 时不得渲染占位块').toBe(false)
    w.unmount()
  })

  it('翻配成片 ⇒ 「翻配成片」角标 + 字幕下载按钮，点击触发下载', async () => {
    const w = mountNode(CanvasNodeVideo, {
      url: '/files/dub.mp4',
      status: 'completed',
      seedAudioTaskType: 'dubbing_video',
      subtitlesUrl: '/files/sub.srt',
      subtitlesSourceUrl: '/files/src.srt',
    })
    const badge = w.find('[data-testid="seed-audio-dubbing-badge"]')
    expect(badge.exists(), '角标必须渲染').toBe(true)
    expect(badge.text()).toContain('翻配成片')
    const links = w.find('[data-testid="seed-audio-subtitle-links"]')
    expect(links.exists()).toBe(true)
    expect(w.find('[data-testid="seed-audio-subtitle-subtitles"]').exists()).toBe(true)
    expect(w.find('[data-testid="seed-audio-subtitle-subtitles-source"]').exists()).toBe(true)
    await w.find('[data-testid="seed-audio-subtitle-subtitles"]').trigger('click')
    expect(downloadMediaFile).toHaveBeenCalledTimes(1)
    const [url, name] = downloadMediaFile.mock.calls[0] as unknown as [string, string]
    expect(url).toBe('/files/sub.srt')
    expect(name).toBe('翻配字幕')
    w.unmount()
  })

  it('无字幕 URL ⇒ 不渲染字幕条（不渲染空容器）', () => {
    const w = mountNode(CanvasNodeVideo, {
      url: '/files/dub.mp4',
      status: 'completed',
      seedAudioTaskType: 'dubbing_video',
    })
    expect(w.find('[data-testid="seed-audio-dubbing-badge"]').exists()).toBe(true)
    expect(w.find('[data-testid="seed-audio-subtitle-links"]').exists()).toBe(false)
    w.unmount()
  })
})
