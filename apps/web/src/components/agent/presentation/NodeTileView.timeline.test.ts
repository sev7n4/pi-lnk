import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VideoTimeline } from '@lnkpi/shared'

// NodeTileView 保持纯渲染（零 store/router 依赖）；其 timeline 分支渲染的共享工作台
// 会调 store/router/submit，这里 mock 掉外部依赖，专测「分支接线 + compact 尺寸」本身。
vi.mock('@/stores/canvasEditor', () => ({ useCanvasEditorStore: () => ({ openMediaPreview: vi.fn() }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 's1' } }) }))
vi.mock('@/composables/useVideoTimelineEdit', () => ({
  submitTimelineOps: vi.fn().mockResolvedValue({ ok: true }),
  fetchTimelineSources: () => Promise.resolve([]),
}))
vi.mock('@/composables/useCapabilities', async () => {
  const { ref } = await import('vue')
  return {
    useCapabilities: () => ({
      videoTimelineRenderEnabled: ref(true),
      videoTimelineRenderDisabledReason: ref(''),
    }),
  }
})

import NodeTileView from './NodeTileView.vue'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 1,
  trackOrder: ['v1'],
  tracks: [
    { nodeId: 'v1', type: 'video', title: '镜头A', url: '/u/a.mp4', durationSec: 2, startSec: 0 },
  ],
  export: { fileName: '成片.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

describe('NodeTileView timeline 分支（与 PC 共用单一工作台）', () => {
  it('video 节点带 data.timeline ⇒ 渲染与 PC 相同的完整工作台（仅 compact 尺寸差异）', () => {
    const w = mount(NodeTileView, {
      props: { id: 'vt_1', type: 'video', data: { timeline, status: 'completed' } },
    })
    expect(w.find('[data-vt-workbench]').exists()).toBe(true)
    expect(w.find('[data-vt-workbench]').classes()).toContain('vt-workbench--compact')
    expect(w.find('[data-vt-preview]').exists()).toBe(true)
    expect(w.find('[data-vt-toolbar]').exists()).toBe(true)
    expect(w.findAll('[data-tl-clip]')).toHaveLength(1)
    expect(w.find('[data-tl-playhead]').exists()).toBe(true)
    expect(w.find('video.mobile-node-media').exists()).toBe(false)
    expect(w.find('.mobile-node-placeholder').exists()).toBe(false)
    w.unmount()
  })

  it('节点 videoSettings.aspectRatio 透传给预览窗画面框（9:16 → 0.5625）', () => {
    const w = mount(NodeTileView, {
      props: {
        id: 'vt_1', type: 'video',
        data: { timeline, status: 'completed', videoSettings: { aspectRatio: '9:16' } },
      },
    })
    expect(w.get('[data-vt-preview-frame]').attributes('style')).toContain('0.5625')
    w.unmount()
  })

  it('video 节点无 timeline（普通成片）⇒ 仍走 video 媒体分支，不回归', () => {
    const w = mount(NodeTileView, {
      props: { id: 'v2', type: 'video', data: { url: '/u/b.mp4', status: 'completed' } },
    })
    expect(w.find('video.mobile-node-media').exists()).toBe(true)
    expect(w.find('[data-vt-workbench]').exists()).toBe(false)
    w.unmount()
  })

  it('data.timeline 结构非法 ⇒ 守卫拒绝，不渲染工作台（不猜不占位）', () => {
    const w = mount(NodeTileView, {
      props: { id: 'v3', type: 'video', data: { timeline: { version: 2, tracks: [] }, status: 'completed' } },
    })
    expect(w.find('[data-vt-workbench]').exists()).toBe(false)
    w.unmount()
  })
})
