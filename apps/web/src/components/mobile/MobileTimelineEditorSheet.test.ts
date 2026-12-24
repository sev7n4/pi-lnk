import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { VideoTimeline } from '@lnkpi/shared'

const previewMock = vi.fn()
const renderMock = vi.fn().mockResolvedValue(undefined)
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 'sess-1' } }) }))
vi.mock('@/stores/canvasEditor', () => ({ useCanvasEditorStore: () => ({ openMediaPreview: previewMock }) }))
vi.mock('@/composables/useVideoTimelineEdit', () => ({
  submitTimelineOps: vi.fn().mockResolvedValue({ ok: true }),
  fetchTimelineSources: () => Promise.resolve([]),
  requestTimelineRender: (...a: unknown[]) => renderMock(...a),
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

import MobileTimelineEditorSheet from './MobileTimelineEditorSheet.vue'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 1,
  trackOrder: ['v1'],
  tracks: [
    { nodeId: 'v1', type: 'video', title: '镜头A', url: '/u/a.mp4', durationSec: 2, startSec: 0 },
  ],
  export: { fileName: '成片.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

const node = { id: 'vt_1', type: 'video', data: { timeline, status: 'completed', label: 'EP01 成片' } }

describe('MobileTimelineEditorSheet（移动端 1:1 编辑浮层，复用唯一工作台）', () => {
  it('渲染同一个 VideoTimelineCard（compact + expanded），命中区恢复 14px', () => {
    const w = mount(MobileTimelineEditorSheet, { props: { node } })
    expect(w.find('[data-vt-mobile-editor]').exists()).toBe(true)
    expect(w.find('[data-vt-workbench]').classes()).toContain('vt-workbench--compact')
    expect(w.get('[data-tl-playhead]').attributes('style')).toContain('--tl-playhead-hit-width: 14px')
    expect(w.find('[data-vt-preview]').exists()).toBe(true)
    expect(w.find('[data-vt-toolbar]').exists()).toBe(true)
    expect(w.get('.vt-mobile-editor__title').text()).toBe('EP01 成片')
    w.unmount()
  })

  it('返回按钮 emit close；⤢ 进媒体全屏（expanded 态不再 emit expand）', async () => {
    const w = mount(MobileTimelineEditorSheet, {
      props: { node: { ...node, data: { ...node.data, url: '/u/final.mp4' } } },
    })
    await w.get('[data-vt-mobile-editor-back]').trigger('click')
    expect(w.emitted('close')).toHaveLength(1)
    await w.get('[data-vt-preview-fullscreen]').trigger('click')
    expect(previewMock).toHaveBeenCalledTimes(1)
    w.unmount()
    previewMock.mockClear()
  })

  it('导出复用 PC 同一条 requestTimelineRender 调用链', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const w = mount(MobileTimelineEditorSheet, { props: { node } })
    await w.get('[data-vt-export]').trigger('click')
    expect(renderMock).toHaveBeenCalledWith('sess-1', 'vt_1')
    w.unmount()
    renderMock.mockClear()
    confirmSpy.mockRestore()
  })

  it('非法 timeline 显示不可用提示，不渲染工作台（不猜不占位）', () => {
    const w = mount(MobileTimelineEditorSheet, {
      props: { node: { id: 'v3', type: 'video', data: { timeline: { version: 2, tracks: [] } } } },
    })
    expect(w.find('[data-vt-workbench]').exists()).toBe(false)
    expect(w.get('.vt-mobile-editor__empty').text()).toContain('时间线数据不可用')
    w.unmount()
  })
})
