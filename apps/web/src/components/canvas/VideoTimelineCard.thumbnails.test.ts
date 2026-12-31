import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VideoTimeline } from '@lnkpi/shared'

const fetchThumbSpy = vi.fn()
const capState = vi.hoisted(() => ({ state: null as null | { enabled: boolean } }))

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 'sess-1' } }) }))
vi.mock('@/stores/canvasEditor', () => ({ useCanvasEditorStore: () => ({ openMediaPreview: vi.fn() }) }))
vi.mock('@/composables/useVideoTimelineEdit', () => ({
  submitTimelineOps: vi.fn().mockResolvedValue({ ok: true }),
  fetchTimelineSources: () => Promise.resolve([]),
}))
vi.mock('@/services/video-timeline-thumbnails', () => ({
  fetchVideoThumbnailStrip: (...a: unknown[]) => fetchThumbSpy(...a),
}))
vi.mock('@/composables/useCapabilities', async () => {
  const { computed, reactive, ref } = await import('vue')
  const state = reactive({ enabled: false })
  capState.state = state
  return {
    useCapabilities: () => ({
      videoTimelineRenderEnabled: ref(true),
      videoTimelineRenderDisabledReason: ref(''),
      videoFrameCaptureEnabled: ref(true),
      videoFrameCaptureDisabledReason: ref(''),
      videoThumbnailStripEnabled: computed(() => state.enabled),
    }),
  }
})

import VideoTimelineCard from './VideoTimelineCard.vue'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 1,
  trackOrder: ['v1'],
  tracks: [
    { nodeId: 'v1', type: 'video', title: '镜头1', url: '/api/uploads/u1/a.mp4', durationSec: 4, startSec: 0, sourceInSec: 0, sourceOutSec: 4 },
  ],
  export: { fileName: '成片.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

function mountCard() {
  return mount(VideoTimelineCard, {
    props: { nodeId: 'vt_1', timeline, sources: [] },
    attachTo: document.body,
  })
}
const tick = () => new Promise((r) => setTimeout(r, 0))

afterEach(() => {
  document.body.innerHTML = ''
  fetchThumbSpy.mockReset()
  if (capState.state) capState.state.enabled = false
})

describe('VideoTimelineCard 片段缩略图条（spec 2026-12-31-video-timeline-thumbnail-strip §9）', () => {
  it('AC1：能力位关闭 ⇒ **零请求**，且无色块之外的缩略图层', async () => {
    capState.state!.enabled = false
    fetchThumbSpy.mockResolvedValue({ url: '/api/uploads/u1/thumbnails/x.jpg', tileCount: 4, tileWidthPx: 160, tileHeightPx: 90, fromSec: 0, toSec: 4 })
    const w = mountCard()
    await tick()
    await tick()
    expect(fetchThumbSpy).not.toHaveBeenCalled()
    expect(w.find('[data-tl-clip-thumb]').exists()).toBe(false)
    w.unmount()
  })

  it('能力位开启 + 服务端返回 url ⇒ 片段块出现缩略图层（铺满 + 背景图）', async () => {
    capState.state!.enabled = true
    fetchThumbSpy.mockResolvedValue({
      url: '/api/uploads/u1/thumbnails/abc.jpg',
      tileCount: 4,
      tileWidthPx: 160,
      tileHeightPx: 90,
      fromSec: 0,
      toSec: 4,
    })
    const w = mountCard()
    await tick()
    await tick()
    expect(fetchThumbSpy).toHaveBeenCalledTimes(1)
    expect(fetchThumbSpy.mock.calls[0][0]).toMatchObject({
      sessionId: 'sess-1',
      nodeId: 'v1',
      sourceInSec: 0,
      sourceOutSec: 4,
    })
    const layer = w.find('[data-tl-clip-thumb]')
    expect(layer.exists()).toBe(true)
    expect((layer.element as HTMLElement).style.backgroundImage).toContain('/api/uploads/u1/thumbnails/abc.jpg')
    // 标题仍在（叠加而非替换）
    expect(w.find('.tl-clip-title').exists()).toBe(true)
    w.unmount()
  })

  it('AC8：服务端返回 null（失败/降级）⇒ 退回色块，不渲染缩略图层，标题仍在', async () => {
    capState.state!.enabled = true
    fetchThumbSpy.mockResolvedValue(null)
    const w = mountCard()
    await tick()
    await tick()
    expect(fetchThumbSpy).toHaveBeenCalledTimes(1)
    expect(w.find('[data-tl-clip-thumb]').exists()).toBe(false)
    expect(w.find('.tl-clip-title').exists()).toBe(true)
    w.unmount()
  })
})
