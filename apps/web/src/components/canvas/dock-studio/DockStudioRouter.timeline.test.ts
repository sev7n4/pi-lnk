import { describe, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import DockStudioRouter from './DockStudioRouter.vue'
import VideoDockPanel from './panels/VideoDockPanel.vue'
import DockStudioToolbar from '../DockStudioToolbar.vue'
import type { VideoTimeline } from '@lnkpi/shared'

const timeline: VideoTimeline = {
  version: 1,
  clipCount: 1,
  trackOrder: ['v1'],
  tracks: [{ nodeId: 'v1', type: 'video', title: '镜头1', url: '/u/a.mp4', durationSec: 2, startSec: 0 }],
  export: { fileName: '成片.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: false },
}

describe('时间线节点不弹视频 studio（单一工作台）', () => {
  it('DockStudioRouter 对带 timeline 的 video 节点零渲染任何 dock 面板', () => {
    const w = shallowMount(DockStudioRouter, {
      props: { node: { id: 'vt_1', type: 'video', data: { timeline } } as never, upstream: {} as never },
    })
    expect(w.findComponent(VideoDockPanel).exists()).toBe(false)
    expect(w.html()).not.toMatch(/dock-panel|dock-toolbar/i)
    w.unmount()
  })

  it('普通 video 节点仍路由到 VideoDockPanel，不回归', () => {
    const w = shallowMount(DockStudioRouter, {
      props: { node: { id: 'v1', type: 'video', data: { url: '/u/a.mp4' } } as never, upstream: {} as never },
    })
    expect(w.findComponent(VideoDockPanel).exists()).toBe(true)
    w.unmount()
  })

  it('DockStudioToolbar 对时间线节点隐藏整个 dock（单击零出现视频 studio）', () => {
    const w = shallowMount(DockStudioToolbar, {
      props: { node: { id: 'vt_1', type: 'video', data: { timeline } } as never, upstream: {} as never },
    })
    expect(w.find('[data-testid="dock-body"]').exists()).toBe(false)
    w.unmount()
  })
})
