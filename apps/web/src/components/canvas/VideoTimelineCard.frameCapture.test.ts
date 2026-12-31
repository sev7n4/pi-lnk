import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VideoTimeline } from '@lnkpi/shared'

const captureSpy = vi.fn()
const previewMock = vi.fn()
const submitOps = vi.fn().mockResolvedValue({ ok: true })
/** vi.hoisted：mock 工厂提升时也能拿到同一份可控状态，避免 TDZ 造成 ref 失联。 */
const capState = vi.hoisted(() => ({ state: null as null | { enabled: boolean; reason: string } }))

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 'sess-1' } }) }))
vi.mock('@/stores/canvasEditor', () => ({ useCanvasEditorStore: () => ({ openMediaPreview: previewMock }) }))
vi.mock('@/composables/useVideoTimelineEdit', () => ({
  submitTimelineOps: (...a: unknown[]) => submitOps(...a),
  fetchTimelineSources: () => Promise.resolve([]),
}))
vi.mock('@/composables/useVideoFrameCapture', async () => {
  const actual = await vi.importActual<typeof import('@/composables/useVideoFrameCapture')>('@/composables/useVideoFrameCapture')
  return { ...actual, captureVideoFrame: (...a: unknown[]) => captureSpy(...a) }
})
vi.mock('@/composables/useCapabilities', async () => {
  const { computed, reactive, ref } = await import('vue')
  // ⚠️ 能力位必须是 **reactive**：普通对象写入不会触发 computed 重算，
  // 而组件的 captureReady/captureDisabledReason 是 computed ⇒ 状态改了但 UI 不变。
  const state = reactive({ enabled: true, reason: '' })
  capState.state = state
  return {
    useCapabilities: () => ({
      videoTimelineRenderEnabled: ref(true),
      videoTimelineRenderDisabledReason: ref(''),
      videoFrameCaptureEnabled: computed(() => state.enabled),
      videoFrameCaptureDisabledReason: computed(() => state.reason),
    }),
  }
})

import VideoTimelineCard from './VideoTimelineCard.vue'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 2,
  trackOrder: ['v1', 'i1'],
  tracks: [
    { nodeId: 'v1', type: 'video', title: '镜头1', url: '/api/uploads/u1/a.mp4', durationSec: 2, startSec: 0, sourceInSec: 0, sourceOutSec: 2 },
    { nodeId: 'i1', type: 'image', title: '图1', url: '/api/uploads/u1/b.png', durationSec: 3, startSec: 0 },
  ],
  export: { fileName: '成片.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

function mountCard(compact = false) {
  return mount(VideoTimelineCard, {
    props: { nodeId: 'vt_1', timeline, compact, sources: [] },
    attachTo: document.body,
  })
}
const tick = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => {
  document.body.innerHTML = ''
  captureSpy.mockReset()
  previewMock.mockClear()
  if (capState.state) {
    capState.state.enabled = true
    capState.state.reason = ''
  }
})

describe('VideoTimelineCard 帧截取与帧级精修判据（spec §6.4 / §7.1 / AC8–AC11）', () => {
  it('能力位关闭 ⇒ 截当前帧与菜单禁用且 tooltip 给出具体原因（AC8）', () => {
    capState.state!.enabled = false
    capState.state!.reason = '服务端帧截取未启用'
    const w = mountCard()
    const current = w.get('[data-vt-capture-current]')
    const menu = w.get('[data-vt-capture-menu]')
    expect(current.attributes('disabled')).toBeDefined()
    expect(current.attributes('title')).toContain('服务端帧截取未启用')
    expect(menu.attributes('disabled')).toBeDefined()
    expect(menu.attributes('title')).toContain('服务端帧截取未启用')
    w.unmount()
  })

  it('播放头落在图片片段 ⇒ 截当前帧禁用且不拿相邻视频顶替（AC9）', async () => {
    const w = mountCard()
    // 通过时间轴 ruler 点击跳到 3s（图片片段 [2,5)），或直接设 range 值
    const seek = w.get('[data-vt-preview-seek]')
    await seek.setValue('3')
    await tick()
    // 预览切源防抖窗口 150ms（isSwitchingSource）须先复位，否则命中的是切源原因而非播放头原因。
    await new Promise((r) => setTimeout(r, 200))
    await w.vm.$nextTick()
    const current = w.get('[data-vt-capture-current]')
    expect(current.attributes('disabled')).toBeDefined()
    expect(current.attributes('title')).toContain('播放头不在视频片段上')
    w.unmount()
  })

  it('首帧入口只传 mode/playheadSec/timelineNodeId，不传裸 URL；成功显示回执', async () => {
    captureSpy.mockResolvedValue({
      ok: true,
      result: { ok: true, nodeId: 'vfnode_1', title: '镜头1 · 首帧', atSec: 0, frameIndex: 0, frameRateEstimated: false, deduped: false, persistedUrl: '/api/uploads/u1/vf_1.png', width: 320, height: 180 },
    })
    const w = mountCard()
    await w.get('[data-vt-capture-menu]').trigger('click')
    await w.get('[data-vt-capture-first]').trigger('click')
    await tick()
    expect(captureSpy).toHaveBeenCalledTimes(1)
    const req = captureSpy.mock.calls[0]![0] as Record<string, unknown>
    expect(req).toMatchObject({ sessionId: 'sess-1', nodeId: 'v1', mode: 'first', scope: 'timeline', timelineNodeId: 'vt_1' })
    expect(JSON.stringify(req)).not.toContain('/api/uploads/')
    expect(w.get('[data-vt-capture-receipt]').text()).toContain('镜头1 · 首帧')
    await w.get('[data-vt-capture-view]').trigger('click')
    expect(previewMock).toHaveBeenCalledWith(expect.objectContaining({ kind: 'image', nodeId: 'vfnode_1' }))
    w.unmount()
  })

  it('裁到播放头只发单 trim op（双通道同构，D-1 / AC11）', async () => {
    const w = mountCard()
    await w.get('[data-tl-clip][data-node-id="v1"]').trigger('click')
    const seek = w.get('[data-vt-preview-seek]')
    await seek.setValue('1')
    await tick()
    await w.get('[data-vt-crop-left]').trigger('click')
    const emitted = w.emitted('op') as Array<Array<{ op: string }>>
    expect(emitted).toHaveLength(1)
    expect(emitted[0]![0]!.op).toBe('trim')
    w.unmount()
  })

  it('compact 与 PC 的 DOM 选择器集合完全一致（移动端单一组件纪律）', () => {
    const pc = mountCard(false)
    const compact = mountCard(true)
    const selectors = (el: Element) => Array.from(el.querySelectorAll('[data-vt-toolbar] button, [data-vt-preview] button'))
      .map((n) => Array.from(n.attributes).filter((a) => a.name.startsWith('data-vt-') || a.name.startsWith('data-tl-')).map((a) => `${a.name}`).join('|'))
    expect(selectors(compact.element)).toEqual(selectors(pc.element))
    pc.unmount()
    compact.unmount()
  })
})
