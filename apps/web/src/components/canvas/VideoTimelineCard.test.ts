import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import type { VideoTimeline } from '@lnkpi/shared'

const previewMock = vi.fn()
const submitOps = vi.fn().mockResolvedValue({ ok: true })
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { sessionId: 'sess-1' } }) }))
vi.mock('@/stores/canvasEditor', () => ({ useCanvasEditorStore: () => ({ openMediaPreview: previewMock }) }))
vi.mock('@/composables/useVideoTimelineEdit', () => ({
  submitTimelineOps: (...a: unknown[]) => submitOps(...a),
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

import VideoTimelineCard from './VideoTimelineCard.vue'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 2,
  trackOrder: ['v1', 'i1'],
  tracks: [
    { nodeId: 'v1', type: 'video', title: '镜头1', url: '/api/uploads/u1/a.mp4', durationSec: 2, startSec: 0, sourceInSec: 0, sourceOutSec: 2 },
    { nodeId: 'i1', type: 'image', title: '图1', url: '/api/uploads/u1/b.png', durationSec: 3, startSec: 0 },
    { nodeId: 'a1', type: 'audio', title: '配乐', url: '/api/uploads/u1/c.wav', durationSec: 4, startSec: 0, audioTrackIndex: 0 },
  ],
  export: { fileName: '成片.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

function mountCard(opts: {
  t?: VideoTimeline
  renderEnabled?: boolean
  compact?: boolean
  expanded?: boolean
  finalVideoUrl?: string
  sources?: Array<{ nodeId: string; type: string; title?: string; url?: string }>
} = {}) {
  return mount(VideoTimelineCard, {
    props: {
      nodeId: 'vt_1',
      timeline: opts.t ?? timeline,
      renderEnabled: opts.renderEnabled ?? true,
      compact: opts.compact ?? false,
      expanded: opts.expanded ?? false,
      finalVideoUrl: opts.finalVideoUrl,
      sources: opts.sources,
    },
    attachTo: document.body,
  })
}
const tick = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => { document.body.innerHTML = ''; previewMock.mockClear(); submitOps.mockClear() })

describe('VideoTimelineCard 单一工作台（PC 与移动端共用）', () => {
  it('单一 UI 结构：上沿预览窗 + 图标工具条 + V1/A1/A2 多轨 + 贯穿播放头', () => {
    const w = mountCard()
    expect(w.find('[data-vt-workbench]').exists()).toBe(true)
    expect(w.find('[data-vt-preview]').exists()).toBe(true)
    expect(w.find('[data-vt-toolbar]').exists()).toBe(true)
    expect(w.get('.vt-timeline-head').text()).toContain('V1')
    expect(w.get('.vt-timeline-head').text()).toContain('A1')
    expect(w.get('.vt-timeline-head').text()).toContain('A2')
    expect(w.find('[data-tl-playhead]').exists()).toBe(true)
    expect(w.findAll('[data-tl-clip]')).toHaveLength(2)
    expect(w.findAll('.tl-ruler-tick').length).toBeGreaterThan(2)
    // 坐标同源：ruler / V1 / A1 / A2 / 播放头在同一内容层，轨道头标签列独立在外，杜绝 x 错位
    const content = w.get('[data-vt-timeline-content]')
    expect(content.find('[data-tl-ruler]').exists()).toBe(true)
    expect(content.find('[data-vt-visual-row]').exists()).toBe(true)
    expect(content.findAll('[data-tl-audio-row]')).toHaveLength(2)
    expect(content.find('[data-tl-playhead]').exists()).toBe(true)
    expect(content.findAll('.tl-audio-label')).toHaveLength(0)
    w.unmount()
  })

  it('compact 仅加尺寸 class：DOM 结构与选择器集合与 PC 完全一致', () => {
    const pc = mountCard()
    const compact = mountCard({ compact: true })
    expect(compact.classes()).toContain('vt-workbench--compact')
    expect(pc.classes()).not.toContain('vt-workbench--compact')
    const keys = (el: Element) => Array.from(el.querySelectorAll('[data-vt-toolbar] button, [data-vt-preview] button, [data-tl-clip]'))
      .map((n) => n.getAttribute('data-vt-split') || n.getAttribute('data-vt-remove') || n.getAttribute('data-vt-preview-play') || n.getAttribute('data-node-id') || n.tagName)
    expect(keys(compact.element)).toEqual(keys(pc.element))
    pc.unmount()
    compact.unmount()
  })

  it('预览窗角标与 25fps 帧级时间码：草稿非合成、成片标成片预览', () => {
    const draft = mountCard()
    expect(draft.get('[data-vt-preview-badge]').text()).toContain('片段预览 · 非合成')
    expect(draft.get('[data-vt-preview-time]').text()).toContain('00:00:00 / 00:05:00')
    expect(draft.get('[data-vt-preview-video]').attributes('src')).toBe('/api/uploads/u1/a.mp4')
    draft.unmount()
    const final = mountCard({ finalVideoUrl: '/u/final.mp4' })
    expect(final.get('[data-vt-preview-badge]').text()).toBe('成片预览')
    expect(final.get('[data-vt-preview-video]').attributes('src')).toBe('/u/final.mp4')
    final.unmount()
  })

  it('▶ 仅就地播放预览窗视频，不跳沉浸播放器；全屏图标才调 openMediaPreview', async () => {
    const w = mountCard()
    const video = w.get('[data-vt-preview-video]').element as HTMLVideoElement
    const play = vi.fn().mockResolvedValue(undefined)
    video.play = play
    await w.get('[data-vt-preview-play]').trigger('click')
    expect(play).toHaveBeenCalledTimes(1)
    expect(previewMock).not.toHaveBeenCalled()
    await w.get('[data-vt-preview-fullscreen]').trigger('click')
    expect(previewMock).toHaveBeenCalledTimes(1)
    expect(previewMock.mock.calls[0]![0]).toMatchObject({ kind: 'video', nodeId: 'vt_1', url: '/api/uploads/u1/a.mp4' })
    w.unmount()
  })

  it('所有工具条按钮纯图标（内联 SVG），禁用态均有具体原因', () => {
    const w = mountCard()
    const buttons = w.findAll('[data-vt-toolbar] button')
    expect(buttons.length).toBeGreaterThanOrEqual(15)
    for (const btn of buttons) {
      expect(btn.find('svg').exists(), '按钮须内联 SVG').toBe(true)
      expect(btn.text().trim(), '图标按钮不得有文字').toBe('')
      expect(btn.attributes('title')?.trim().length, '禁用/启用均须非空 title').toBeGreaterThan(2)
    }
    expect(w.get('[data-vt-split]').attributes('title')).toContain('先选中一个片段')
    expect(w.get('[data-vt-export]').attributes('title')).toBe('导出成片')
    w.unmount()
  })

  it('坏数据态：durationSec=null 时显示异常提示，不渲染黑轨', () => {
    const bad: VideoTimeline = {
      ...timeline,
      tracks: timeline.tracks.map((t) => (t.type === 'video' ? { ...t, durationSec: null as unknown as number } : t)),
    }
    const w = mountCard({ t: bad })
    expect(w.get('[data-vt-bad-data]').text()).toContain('时间线数据异常')
    expect(w.findAll('[data-tl-clip]')).toHaveLength(0)
    w.unmount()
  })

  it('手势隔离：根可拖且阻止 click 冒泡到移动壳，交互控件 nodrag + pointerdown.stop', () => {
    const w = mountCard()
    const root = w.get('[data-vt-workbench]')
    expect(root.classes()).not.toContain('nodrag')
    // 移动端壳长按/点击绑定在瓦片根外：click 到达 document 须被本组件 .stop 拦住
    let outerClick = false
    const listener = () => { outerClick = true }
    document.body.addEventListener('click', listener)
    root.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    document.body.removeEventListener('click', listener)
    expect(outerClick).toBe(false)
    for (const sel of ['[data-vt-preview-play]', '[data-vt-toolbar]', '[data-vt-timeline-scroll]']) {
      const el = w.get(sel)
      expect(el.classes(), `${sel} 须 nodrag`).toContain('nodrag')
      let bubbled = false
      const pListener = () => { bubbled = true }
      w.element.addEventListener('pointerdown', pListener)
      el.trigger('pointerdown')
      w.element.removeEventListener('pointerdown', pListener)
      expect(bubbled, `${sel} pointerdown 须被拦截`).toBe(false)
    }
    w.unmount()
  })

  it('渲染未启用时导出按钮禁用并说明具体原因', () => {
    const w = mountCard({ renderEnabled: false })
    const btn = w.get('[data-vt-export]')
    expect(btn.attributes('disabled')).toBeDefined()
    expect(btn.attributes('title')).toContain('渲染未启用')
    w.unmount()
  })

  it('渲染启用时点击导出发出 request-render', async () => {
    const w = mountCard()
    await w.get('[data-vt-export]').trigger('click')
    expect(w.emitted('request-render')).toHaveLength(1)
    w.unmount()
  })

  it('选中片段→分割→撤销→重做→保存：提交源内坐标 split op', async () => {
    const w = mountCard()
    w.findAll('[data-tl-clip]')[0]!.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await tick()
    const ruler = w.get('[data-tl-ruler]').element
    ruler.getBoundingClientRect = () => ({ left: 0, top: 0, width: 9999, height: 18, right: 9999, bottom: 18, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    const seekEv = new Event('pointerdown', { bubbles: true })
    Object.defineProperty(seekEv, 'clientX', { value: 24 })
    Object.defineProperty(seekEv, 'pointerId', { value: 1 })
    ruler.dispatchEvent(seekEv) // 1s
    await tick()
    w.get('[data-vt-split]').trigger('click')
    await tick()
    expect(w.findAll('[data-tl-clip]')).toHaveLength(3)
    expect(w.get('[data-vt-summary]').text()).toContain('1 项待提交操作')
    w.get('[data-vt-undo]').trigger('click')
    await tick()
    expect(w.findAll('[data-tl-clip]')).toHaveLength(2)
    w.get('[data-vt-redo]').trigger('click')
    await tick()
    expect(w.findAll('[data-tl-clip]')).toHaveLength(3)
    w.get('[data-vt-commit]').trigger('click')
    await tick()
    expect(submitOps).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      nodeId: 'vt_1',
      ops: [{ op: 'split', node_id: 'v1', at_sec: 1 }],
    })
    w.unmount()
  })

  it('trim 手柄与音频按钮均映射到真实 TimelineOp', async () => {
    // 先用无音频轨的 timeline，避免 add_audio 与既有 A1 片段重叠被 reducer 拒绝
    const noAudio: VideoTimeline = { ...timeline, tracks: timeline.tracks.filter((t) => t.type !== 'audio') }
    const w = mountCard({ t: noAudio, sources: [{ nodeId: 'bgm', type: 'audio', title: '配乐', url: '/u/bgm.wav' }] })
    w.findAll('[data-tl-clip]')[0]!.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await tick()
    w.get('[data-tl-trim-in]').trigger('click')
    await tick()
    w.get('[data-vt-audio-add]').trigger('click')
    await tick()
    w.get('[data-vt-audio-vol-up]').trigger('click')
    await tick()
    w.get('[data-vt-commit]').trigger('click')
    await tick()
    const ops = submitOps.mock.calls[0]![0] as { ops: Array<Record<string, unknown>> }
    expect(ops.ops).toContainEqual({ op: 'trim', node_id: 'v1', source_in_sec: 0.5, source_out_sec: 2 })
    expect(ops.ops.some((o) => o.op === 'add_audio' && o.node_id === 'bgm')).toBe(true)
    expect(ops.ops.some((o) => o.op === 'set_volume' && o.node_id === 'bgm')).toBe(true)
    w.unmount()
  })

  it('缩放按钮改变共享坐标系但不写 op（长片段下 contentWidth 同步变化）', async () => {
    const long: VideoTimeline = {
      ...timeline,
      tracks: timeline.tracks.map((t) => (t.type === 'video' ? { ...t, durationSec: 40, sourceOutSec: 40 } : t)),
    }
    const w = mountCard({ t: long })
    const before = w.get('[data-vt-timeline-content]').attributes('style')
    w.get('[data-vt-zoom-in]').trigger('click')
    await tick()
    expect(w.get('[data-vt-zoom]').text()).toBe('1.5×')
    expect(w.get('[data-vt-timeline-content]').attributes('style')).not.toBe(before)
    expect(w.get('[data-vt-summary]').text()).toContain('暂无未提交操作')
    w.unmount()
  })

  it('预览窗单层卡片：工作台不叠描边/底色，画面框不按遗留比例造内嵌卡片', () => {
    const src = readFileSync(resolve(__dirname, 'VideoTimelineCard.vue'), 'utf8')
    const block = (selector: string) => {
      const i = src.indexOf(`\n${selector} {`)
      expect(i).toBeGreaterThan(-1)
      return src.slice(i, src.indexOf('\n}', i))
    }
    const workbench = block('.vt-workbench')
    expect(workbench).not.toMatch(/^\s*(border|background|border-radius):/m)
    const frame = block('.vt-preview__frame')
    expect(frame).not.toMatch(/^\s*(aspect-ratio|border-radius|background|margin):/m)
    expect(frame).toContain('width: 100%')
    expect(frame).toContain('height: 100%')
    expect(src).not.toContain('previewFrameStyle')
  })

  it('A：工作台基类 flex 纵向约束（PC/移动共享），compact 工具条单行横滑（不增删 DOM）', () => {
    const src = readFileSync(resolve(__dirname, 'VideoTimelineCard.vue'), 'utf8')
    const block = (selector: string) => {
      const i = src.indexOf(`\n${selector} {`)
      expect(i).toBeGreaterThan(-1)
      return src.slice(i, src.indexOf('\n}', i))
    }
    const workbench = block('.vt-workbench')
    expect(workbench).toMatch(/display:\s*flex/)
    expect(workbench).toMatch(/flex-direction:\s*column/)
    expect(workbench).toMatch(/height:\s*100%/)
    expect(workbench).toMatch(/min-height:\s*0/)
    expect(block('.vt-preview')).toMatch(/flex:\s*1 1 auto/)
    for (const selector of ['.vt-toolbar', '.vt-timeline', '.vt-status']) {
      expect(block(selector)).toMatch(/flex:\s*0 0 auto/)
    }
    expect(block('.vt-workbench--compact')).not.toMatch(/display:\s*flex/)
    const compactToolbar = block('.vt-workbench--compact .vt-toolbar')
    expect(compactToolbar).toMatch(/flex-wrap:\s*nowrap/)
    expect(compactToolbar).toMatch(/overflow-x:\s*auto/)
    expect(compactToolbar).toMatch(/touch-action:\s*pan-x/)
  })

  it('PC 轨道区不被预览窗挤出节点：V1 + A1/A2 的 flex 约束落在基类而非 compact 特例', () => {
    const src = readFileSync(resolve(__dirname, 'VideoTimelineCard.vue'), 'utf8')
    const workbench = src.slice(src.indexOf('.vt-workbench {'), src.indexOf('.vt-workbench--compact {'))
    expect(workbench).toMatch(/height:\s*100%/)
    expect(workbench).toMatch(/flex-direction:\s*column/)
    // 反回归：预览窗不得失去弹性伸缩，否则按视频固有比例撑高并顶掉 A1/A2
    expect(workbench).not.toMatch(/flex:\s*0 0 auto[\s\S]*\.vt-preview/)
    expect(workbench).not.toContain('aspect-ratio')
    const compact = src.slice(src.indexOf('.vt-workbench--compact {'))
    expect(compact).not.toContain('.vt-workbench--compact .vt-preview')
    expect(compact).not.toContain('.vt-workbench--compact .vt-timeline')
  })

  it('C：缩放态 compact 播放头命中区反向补偿 36px，1:1/PC 恢复 14px', () => {
    const zoomed = mountCard({ compact: true })
    expect(zoomed.get('[data-tl-playhead]').attributes('style')).toContain('--tl-playhead-hit-width: 36px')
    zoomed.unmount()
    const full = mountCard({ compact: true, expanded: true })
    expect(full.get('[data-tl-playhead]').attributes('style')).toContain('--tl-playhead-hit-width: 14px')
    full.unmount()
    const pc = mountCard()
    expect(pc.get('[data-tl-playhead]').attributes('style')).toContain('--tl-playhead-hit-width: 14px')
    pc.unmount()
  })

  it('B：compact 非 expanded 时 ⤢ emit expand，不进媒体全屏；expanded 时恢复媒体全屏', async () => {
    const zoomed = mountCard({ compact: true, finalVideoUrl: '/u/final.mp4' })
    await zoomed.get('[data-vt-preview-fullscreen]').trigger('click')
    expect(zoomed.emitted('expand')).toHaveLength(1)
    expect(previewMock).not.toHaveBeenCalled()
    zoomed.unmount()

    const full = mountCard({ compact: true, expanded: true, finalVideoUrl: '/u/final.mp4' })
    await full.get('[data-vt-preview-fullscreen]').trigger('click')
    expect(full.emitted('expand')).toBeUndefined()
    expect(previewMock).toHaveBeenCalledTimes(1)
    full.unmount()
  })
})
