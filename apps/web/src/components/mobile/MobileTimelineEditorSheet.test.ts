import { afterEach, describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

const sheet = () => document.body.querySelector('[data-vt-mobile-editor]')
const inSheet = (sel: string) => document.body.querySelector(`[data-vt-mobile-editor] ${sel}`) as HTMLElement | null
const clickInSheet = (sel: string) => inSheet(sel)?.dispatchEvent(new MouseEvent('click', { bubbles: true }))

afterEach(() => {
  document.body.querySelectorAll('[data-vt-mobile-editor]').forEach((el) => el.remove())
})

describe('MobileTimelineEditorSheet（移动端 1:1 编辑浮层，复用唯一工作台）', () => {
  it('渲染同一个 VideoTimelineCard（compact + expanded），命中区恢复 14px', () => {
    const w = mount(MobileTimelineEditorSheet, { props: { node } })
    expect(sheet()).not.toBeNull()
    expect(inSheet('[data-vt-workbench]')?.classList.contains('vt-workbench--compact')).toBe(true)
    expect(inSheet('[data-tl-playhead]')?.getAttribute('style')).toContain('--tl-playhead-hit-width: 14px')
    expect(inSheet('[data-vt-preview]')).not.toBeNull()
    expect(inSheet('[data-vt-toolbar]')).not.toBeNull()
    expect(inSheet('.vt-mobile-editor__title')?.textContent).toBe('EP01 成片')
    w.unmount()
  })

  it('P0 层序：Teleport 到 body 且 z-index 高于 teleport 到 body 的 MobileTopBar', () => {
    const src = readFileSync(resolve(__dirname, 'MobileTimelineEditorSheet.vue'), 'utf8')
    const tokens = readFileSync(resolve(__dirname, '../../styles/design-tokens.css'), 'utf8')
    const chromeZ = Number(/--lnk-z-chrome:\s*(\d+)/.exec(tokens)?.[1])
    const sheetZ = Number(/z-index:\s*(\d+)/.exec(src)?.[1])
    expect(Number.isFinite(chromeZ) && Number.isFinite(sheetZ)).toBe(true)
    expect(sheetZ).toBeGreaterThan(chromeZ)

    const w = mount(MobileTimelineEditorSheet, { props: { node } })
    // 真实 Teleport：根节点必须是 body 直接子节点，不能困在 <main class="relative z-10"> 内
    expect(sheet()?.parentElement).toBe(document.body)
    w.unmount()
  })

  it('返回按钮 emit close；⤢ 进媒体全屏（expanded 态不再 emit expand）', async () => {
    const w = mount(MobileTimelineEditorSheet, {
      props: { node: { ...node, data: { ...node.data, url: '/u/final.mp4' } } },
    })
    clickInSheet('[data-vt-mobile-editor-back]')
    expect(w.emitted('close')).toHaveLength(1)
    clickInSheet('[data-vt-preview-fullscreen]')
    expect(previewMock).toHaveBeenCalledTimes(1)
    w.unmount()
    previewMock.mockClear()
  })

  it('导出复用 PC 同一条 requestTimelineRender 调用链', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const w = mount(MobileTimelineEditorSheet, { props: { node } })
    clickInSheet('[data-vt-export]')
    expect(renderMock).toHaveBeenCalledWith('sess-1', 'vt_1')
    w.unmount()
    renderMock.mockClear()
    confirmSpy.mockRestore()
  })

  it('非法 timeline 显示不可用提示，不渲染工作台（不猜不占位）', () => {
    const w = mount(MobileTimelineEditorSheet, {
      props: { node: { id: 'v3', type: 'video', data: { timeline: { version: 2, tracks: [] } } } },
    })
    expect(inSheet('[data-vt-workbench]')).toBeNull()
    expect(inSheet('.vt-mobile-editor__empty')?.textContent).toContain('时间线数据不可用')
    w.unmount()
  })
})
