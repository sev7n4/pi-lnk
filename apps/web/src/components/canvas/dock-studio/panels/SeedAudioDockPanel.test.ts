import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { encodeChannelModel } from '@lnkpi/shared'
import type { EditableFlowNode } from '@/composables/useSelectedNodeEditor'
import type { NodeRef } from '@/composables/useNodeRefs'
import { studioApi } from '@/services/studio-api'
import SeedAudioDockPanel from './SeedAudioDockPanel.vue'

const SEED_MODEL = encodeChannelModel('ch_byok', 'doubao-seed-audio-1-5')

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { sessionId: 's1' } }),
}))

vi.mock('@/composables/useProviderBootstrap', () => ({
  useProviderBootstrap: () => ({
    allChannels: ref([{ id: 'ch_byok', name: 'BYOK' }]),
    preferences: ref({ selectableAudioModels: [SEED_MODEL], defaultAudioModel: SEED_MODEL }),
  }),
}))

vi.mock('@/composables/useModelProviderSettings', () => ({
  useModelProviderSettings: () => ({
    getConfig: () => ({ apiKey: '', baseUrl: '', model: SEED_MODEL }),
  }),
}))

vi.mock('@/components/canvas/dock-studio/shared/useDockLocalImageUpload', () => ({
  useDockLocalMediaUpload: () => ({
    inputRef: ref(null),
    uploading: ref(false),
    uploadError: ref(''),
    pick: vi.fn(),
    onFileChange: vi.fn(),
  }),
  useDockLocalImageUpload: () => ({
    inputRef: ref(null),
    uploading: ref(false),
    uploadError: ref(''),
    pick: vi.fn(),
    onFileChange: vi.fn(),
  }),
}))

vi.mock('@/services/studio-api', () => ({
  studioApi: {
    startAudioTransform: vi.fn(),
  },
}))

function createNode(data: Record<string, unknown> = {}): EditableFlowNode {
  return {
    id: 'audio-anchor',
    type: 'audio',
    position: { x: 0, y: 0 },
    data: { audioModel: SEED_MODEL, audioKind: 'design', ...data },
  }
}

function audioRef(id: string, key: string, url = 'https://cdn.example/a.mp3'): NodeRef {
  return {
    refId: id,
    refKey: key,
    mediaType: 'audio',
    sourceKind: 'edge',
    label: '参考音频',
    preview: url,
    payload: { url },
    sourceNodeId: `node-${id}`,
  }
}

function videoRef(id: string, key: string, url = 'https://cdn.example/v.mp4'): NodeRef {
  return {
    refId: id,
    refKey: key,
    mediaType: 'video',
    sourceKind: 'edge',
    label: '源视频',
    preview: url,
    payload: { url },
    sourceNodeId: `node-${id}`,
  }
}

function imageRef(id: string, key: string): NodeRef {
  return {
    refId: id,
    refKey: key,
    mediaType: 'image',
    sourceKind: 'edge',
    label: '参考图',
    preview: 'https://cdn.example/i.png',
    payload: { url: 'https://cdn.example/i.png' },
    sourceNodeId: `node-${id}`,
  }
}

function mountPanel(node: EditableFlowNode, refs: NodeRef[] = []) {
  return mount(SeedAudioDockPanel, {
    props: { node, upstream: {} as never, refs },
  })
}

function allPatches(wrapper: ReturnType<typeof mountPanel>) {
  const patches: Record<string, unknown>[] = []
  for (const call of wrapper.emitted('patch') ?? []) patches.push(call[0] as Record<string, unknown>)
  return patches
}

function findTaskChip(wrapper: ReturnType<typeof mountPanel>, task: string) {
  return wrapper.find(`button[data-task="${task}"]`)
}

async function clickTask(wrapper: ReturnType<typeof mountPanel>, task: string) {
  const chip = findTaskChip(wrapper, task)
  expect(chip.exists(), `找不到任务 chip ${task}`).toBe(true)
  await chip.trigger('click')
}

function generateButtonDisabled(wrapper: ReturnType<typeof mountPanel>): boolean {
  return wrapper.findComponent({ name: 'DockGenerateButton' }).props('disabled') === true
}

function reasonsText(wrapper: ReturnType<typeof mountPanel>): string {
  const el = wrapper.find('[data-testid="seed-audio-reasons"]')
  return el.exists() ? el.text() : ''
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(studioApi.startAudioTransform).mockResolvedValue({
    data: { anchorNodeId: 'audio-new-1', status: 'generating' },
  } as never)
})

describe('SeedAudioDockPanel · 任务 chips 与上传 accept（AC-2）', () => {
  it('六个任务 chip 齐全，生成四类与变换两类之间有分隔', () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'text_to_audio' }))
    const chips = wrapper.findAll('button[data-task]')
    expect(chips.map((c) => c.attributes('data-task'))).toEqual([
      'text_to_audio',
      'reference_audio',
      'reference_image',
      'reference_video',
      'separate_audio',
      'dubbing_video',
    ])
    expect(wrapper.find('.seed-audio-task-divider').exists()).toBe(true)
  })

  it('切任务后 `+` 上传的 accept 随之变化 / 文生音频隐藏上传', async () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'reference_audio' }))
    const fileInput = () => wrapper.find('input[type="file"]')
    expect(fileInput().attributes('accept')).toBe('audio/*')
    expect(wrapper.find('.dock-ref-strip__add').exists()).toBe(true)

    await clickTask(wrapper, 'reference_image')
    expect(fileInput().attributes('accept')).toBe('image/*')

    await clickTask(wrapper, 'reference_video')
    expect(fileInput().attributes('accept')).toBe('video/*')

    await clickTask(wrapper, 'text_to_audio')
    expect(wrapper.find('.dock-ref-strip__add').exists()).toBe(false)
  })
})

describe('SeedAudioDockPanel · 校验与置灰（AC-3 / AC-4）', () => {
  it('参考音频空提示词 ⇒ 提示条有原因且生成按钮置灰', () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'reference_audio' }), [audioRef('a1', 'A1')])
    expect(generateButtonDisabled(wrapper)).toBe(true)
    expect(reasonsText(wrapper)).toMatch(/请输入提示词/)
  })

  it('参考音频有提示词 + 1 个音频 ⇒ 可生成', () => {
    const wrapper = mountPanel(
      createNode({ audioTaskType: 'reference_audio', prompt: '雨夜钢琴' }),
      [audioRef('a1', 'A1')],
    )
    expect(generateButtonDisabled(wrapper)).toBe(false)
    expect(reasonsText(wrapper)).toBe('')
  })

  it('参考音频 6 个 ref + 已选音色（占 1 名额）⇒ 阻断', () => {
    const refs = Array.from({ length: 6 }, (_, i) => audioRef(`a${i}`, `A${i + 1}`))
    const wrapper = mountPanel(
      createNode({
        audioTaskType: 'reference_audio',
        prompt: 'p',
        audioVoice: 'zh_female_vv_uranus_bigtts',
      }),
      refs,
    )
    expect(generateButtonDisabled(wrapper)).toBe(true)
    expect(reasonsText(wrapper)).toMatch(/最多 6 个/)
  })

  it('参考图片挂了音频 ref ⇒ 阻断', () => {
    const wrapper = mountPanel(
      createNode({ audioTaskType: 'reference_image', prompt: 'p' }),
      [imageRef('i1', 'I1'), audioRef('a1', 'A1')],
    )
    expect(generateButtonDisabled(wrapper)).toBe(true)
    expect(reasonsText(wrapper)).toMatch(/不支持音频\/视频/)
  })
})

describe('SeedAudioDockPanel · 音频编号与 @音频N mention（AC-4 / AC-5）', () => {
  it('音频芯片按序显示「音频1 / 音频2」；点击音频芯片插入 @音频1；图片芯片不提供 mention', async () => {
    const refs = [audioRef('a1', 'A1'), imageRef('i1', 'I1'), audioRef('a2', 'A2')]
    const wrapper = mountPanel(
      createNode({ audioTaskType: 'reference_audio', prompt: '' }),
      refs,
    )
    const chips = wrapper.findAll('.dock-ref-chip')
    expect(chips).toHaveLength(3)
    expect(chips[0].find('.dock-ref-chip__role').text()).toBe('音频1')
    expect(chips[2].find('.dock-ref-chip__role').text()).toBe('音频2')

    await chips[0].trigger('click')
    const patches = allPatches(wrapper)
    expect(patches.some((p) => p.prompt === '@音频1 ')).toBe(true)

    const before = allPatches(wrapper).length
    await chips[1].trigger('click')
    expect(allPatches(wrapper).length).toBe(before)
  })
})

describe('SeedAudioDockPanel · 生成提交与参数透传（AC-6）', () => {
  it('提交 patch 含 taskType 与任务参数；watermark 未开时不带 true', async () => {
    const wrapper = mountPanel(
      createNode({
        audioTaskType: 'reference_audio',
        prompt: '雨夜钢琴',
        audioVoice: 'zh_female_vv_uranus_bigtts',
        audioOutputFormat: 'wav',
        audioSampleRate: 24000,
        audioSpeechRate: 8,
      }),
      [audioRef('a1', 'A1')],
    )
    await wrapper.findComponent({ name: 'DockGenerateButton' }).trigger('click')
    const patches = allPatches(wrapper)
    const submit = patches.at(-1)!
    expect(submit).toMatchObject({
      prompt: '雨夜钢琴',
      audioTaskType: 'reference_audio',
      audioKind: 'design',
      audioModel: SEED_MODEL,
      audioVoice: 'zh_female_vv_uranus_bigtts',
      audioOutputFormat: 'wav',
      audioSampleRate: 24000,
      audioSpeechRate: 8,
      audioWatermark: false,
    })
    expect(wrapper.emitted('generate')).toHaveLength(1)
  })

  it('切到 ogg_opus 自动把采样率固定为 48000 并写回 patch', async () => {
    const wrapper = mountPanel(
      createNode({ audioTaskType: 'text_to_audio', prompt: 'p', audioSampleRate: 44100 }),
    )
    await wrapper.find('[data-testid="seed-audio-output-format"]').setValue('ogg_opus')
    const last = allPatches(wrapper).at(-1)!
    expect(last).toMatchObject({ audioOutputFormat: 'ogg_opus', audioSampleRate: 48000 })
  })

  it('展开参数抽屉后生成类显示语速/响度/音高与水印开关', async () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'text_to_audio', prompt: 'p' }))
    expect(wrapper.find('[data-testid="seed-audio-watermark"]').exists()).toBe(false)
    await wrapper.find('[data-testid="seed-audio-params-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="seed-audio-watermark"]').exists()).toBe(true)
    expect(wrapper.text()).toMatch(/语速/)
  })
})

describe('SeedAudioDockPanel · 变换态（AC-7）', () => {
  it('翻配：默认勾选成片视频，提交 DTO 含目标语种/includeVideo，并 emit transformStarted', async () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'dubbing_video' }), [
      videoRef('v1', 'V1'),
    ])
    // 未选语种 ⇒ 阻断
    expect(
      wrapper.find('[data-testid="seed-audio-transform-start"]').attributes('disabled'),
    ).toBeDefined()
    expect(reasonsText(wrapper)).toMatch(/请选择目标语种/)

    await wrapper.find('[data-testid="seed-audio-target-language"]').setValue('ja')
    expect(wrapper.find('[data-testid="seed-audio-include-video"]').element).toHaveProperty(
      'checked',
      true,
    )
    const btn = wrapper.find('[data-testid="seed-audio-transform-start"]')
    expect(btn.attributes('disabled')).toBeUndefined()
    expect(btn.text()).toContain('开始翻配（派生新节点）')

    await btn.trigger('click')
    await vi.waitFor(() => expect(studioApi.startAudioTransform).toHaveBeenCalled())
    expect(studioApi.startAudioTransform).toHaveBeenCalledWith({
      sessionId: 's1',
      sourceNodeId: 'node-v1',
      taskType: 'dubbing_video',
      model: SEED_MODEL,
      outputFormat: 'mp3',
      targetLanguage: 'ja',
      includeVideo: true,
    })
    expect(wrapper.emitted('transformStarted')).toEqual([['audio-new-1']])
    expect(wrapper.find('[data-testid="seed-audio-notice"]').text()).toContain('已创建任务节点')
  })

  it('翻配关闭成片开关 ⇒ includeVideo:false；术语表与外部字幕 URL 互斥置灰', async () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'dubbing_video' }), [
      videoRef('v1', 'V1'),
    ])
    await wrapper.find('[data-testid="seed-audio-target-language"]').setValue('en')
    await wrapper.find('[data-testid="seed-audio-include-video"]').setValue(false)
    await wrapper.find('[data-testid="seed-audio-subtitle-url"]').setValue(
      'https://cdn.example/sub.srt',
    )
    // 外部字幕 URL 有内容 ⇒ 术语表加词对按钮置灰
    const addBtn = wrapper.find('.seed-audio-glossary-add')
    expect(addBtn.attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="seed-audio-transform-start"]').trigger('click')
    await vi.waitFor(() => expect(studioApi.startAudioTransform).toHaveBeenCalled())
    expect(studioApi.startAudioTransform).toHaveBeenCalledWith(
      expect.objectContaining({
        includeVideo: false,
        targetLanguage: 'en',
        customSubtitleUrl: 'https://cdn.example/sub.srt',
      }),
    )
  })

  it('分轨：源默认选中当前 audio 节点；拆分策略必填，提交 DTO 含 prompt', async () => {
    const wrapper = mountPanel(
      createNode({
        audioTaskType: 'separate_audio',
        title: '人声样本',
        url: 'https://cdn.example/current.mp3',
      }),
    )
    const startBtn = () => wrapper.find('[data-testid="seed-audio-transform-start"]')
    expect(startBtn().text()).toContain('开始分轨（派生新节点）')
    expect(startBtn().attributes('disabled')).toBeDefined()
    expect(reasonsText(wrapper)).toMatch(/拆分策略/)

    const textarea = wrapper.find('textarea')
    await textarea.setValue('人声与伴奏')
    expect(startBtn().attributes('disabled')).toBeUndefined()
    await startBtn().trigger('click')
    await vi.waitFor(() => expect(studioApi.startAudioTransform).toHaveBeenCalled())
    expect(studioApi.startAudioTransform).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        sourceNodeId: 'audio-anchor',
        taskType: 'separate_audio',
        prompt: '人声与伴奏',
      }),
    )
  })

  it('变换态不渲染参考素材条与提示词输入区', () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'dubbing_video' }), [
      videoRef('v1', 'V1'),
    ])
    expect(wrapper.find('.dock-ref-strip').exists()).toBe(false)
    expect(wrapper.find('.prompt-input-section').exists()).toBe(false)
    expect(wrapper.text()).toMatch(/翻配不传提示词/)
  })
})

describe('SeedAudioDockPanel · 底部动作条（用户 2027-01-01 裁决）', () => {
  it('不渲染积分徽标、不含 BYOK / 积分文案', () => {
    const wrapper = mountPanel(createNode({ audioTaskType: 'text_to_audio', prompt: 'p' }))
    expect(wrapper.findComponent({ name: 'DockCreditBadge' }).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('BYOK')
    expect(wrapper.text()).not.toContain('积分')
  })
})
