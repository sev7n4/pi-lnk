import { describe, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { encodeChannelModel } from '@lnkpi/shared'
import DockStudioRouter from './DockStudioRouter.vue'
import SeedAudioDockPanel from './panels/SeedAudioDockPanel.vue'
import AudioDockPanel from './panels/AudioDockPanel.vue'

function mountRouter(audioModel: string) {
  return shallowMount(DockStudioRouter, {
    props: {
      node: {
        id: 'audio-1',
        type: 'audio',
        position: { x: 0, y: 0 },
        data: { audioModel, audioKind: 'design' },
      } as never,
      upstream: {} as never,
    },
  })
}

describe('DockStudioRouter · Seed-Audio 面板分派（AC-1）', () => {
  it('目录条目声明 audioTasks 的 audio 节点 ⇒ SeedAudioDockPanel', () => {
    const w = mountRouter(encodeChannelModel('ch_byok', 'doubao-seed-audio-1-5'))
    expect(w.findComponent(SeedAudioDockPanel).exists()).toBe(true)
    expect(w.findComponent(AudioDockPanel).exists()).toBe(false)
    w.unmount()
  })

  it('未声明 audioTasks 的 audio 节点 ⇒ 既有 AudioDockPanel（不回归）', () => {
    const w = mountRouter(encodeChannelModel('platform', 'minimax-speech-2.8-hd'))
    expect(w.findComponent(SeedAudioDockPanel).exists()).toBe(false)
    expect(w.findComponent(AudioDockPanel).exists()).toBe(true)
    w.unmount()
  })
})
