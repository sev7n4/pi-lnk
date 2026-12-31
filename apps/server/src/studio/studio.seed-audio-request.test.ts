import { describe, it, expect } from 'vitest'
import { buildSeedAudioGenerationRequest } from './studio.service'

/**
 * Seed-Audio 1.5 参考素材装配（gap-1 回归锁）：
 * `attach_refs` 挂到节点上的画布 refs（image / video / audio 节点）经 toStudioRefs 进入
 * studio.generateAudio → 本纯函数，决定 `content[].role` 与 `@音频N` 的编号顺序。
 * 判据：ref 顺序 = `@音频N` 顺序；voice 归一 `speaker://`；image/video 单槽。
 */
describe('buildSeedAudioGenerationRequest（参考素材装配）', () => {
  it('audio refs 按 ref 顺序进 audioUrls，image / video 各自取第一条', () => {
    const req = buildSeedAudioGenerationRequest({
      taskType: 'reference_video',
      prompt: '参考视频和两段音频',
      refs: [
        { refKey: 'A1', mediaType: 'audio', label: '台词一', url: 'https://x/a1.mp3' },
        { refKey: 'V1', mediaType: 'video', label: '源视频', url: 'https://x/v.mp4' },
        { refKey: 'A2', mediaType: 'audio', label: '台词二', url: 'https://x/a2.mp3' },
        { refKey: 'A3', mediaType: 'audio', label: '空素材', url: '  ' },
      ],
    })
    expect(req.taskType).toBe('reference_video')
    expect(req.audioUrls).toEqual(['https://x/a1.mp3', 'https://x/a2.mp3'])
    expect(req.videoUrl).toBe('https://x/v.mp4')
    expect(req.imageUrl).toBeUndefined()
  })

  it('voice 裸 speaker id 归一 speaker://，已有前缀 / file:// 原样保留；追加在音频 refs 之后', () => {
    const withBare = buildSeedAudioGenerationRequest({
      taskType: 'reference_audio',
      prompt: '念一句',
      refs: [{ refKey: 'A1', mediaType: 'audio', label: '参考', url: 'https://x/ref.mp3' }],
      voice: 'zh_female_vv_uranus_bigtts',
    })
    expect(withBare.audioUrls).toEqual(['https://x/ref.mp3', 'speaker://zh_female_vv_uranus_bigtts'])

    const withPrefix = buildSeedAudioGenerationRequest({
      taskType: 'reference_audio',
      prompt: '念一句',
      voice: 'speaker://zh_female_xiaohe_uranus_bigtts',
    })
    expect(withPrefix.audioUrls).toEqual(['speaker://zh_female_xiaohe_uranus_bigtts'])

    const withFile = buildSeedAudioGenerationRequest({
      taskType: 'reference_audio',
      prompt: '念一句',
      voice: 'file://file-v-2026',
    })
    expect(withFile.audioUrls).toEqual(['file://file-v-2026'])
  })

  it('reference_image：只取 1 张 image（无 url 的 image ref 不占槽）', () => {
    const req = buildSeedAudioGenerationRequest({
      taskType: 'reference_image',
      prompt: '按人物特征匹配音色',
      refs: [
        { refKey: 'I1', mediaType: 'image', label: '没出图', url: '' },
        { refKey: 'I2', mediaType: 'image', label: '人物图', url: 'https://x/p.png' },
      ],
    })
    expect(req.imageUrl).toBe('https://x/p.png')
    expect(req.audioUrls).toBeUndefined()
    expect(req.videoUrl).toBeUndefined()
  })

  it('text_to_audio：无 refs 时不带素材字段；outputFormat 默认 mp3、watermark 缺省不写；speech_rate 等进 audioConfig', () => {
    const req = buildSeedAudioGenerationRequest({ taskType: 'text_to_audio', prompt: '雨夜，远处有钟声' })
    expect(req.audioUrls).toBeUndefined()
    expect(req.imageUrl).toBeUndefined()
    expect(req.videoUrl).toBeUndefined()
    expect(req.outputFormat).toBe('mp3')
    expect(req.watermark).toBeUndefined()

    const tuned = buildSeedAudioGenerationRequest({
      taskType: 'text_to_audio',
      prompt: '念一句',
      speechRate: 10,
      loudnessRate: -5,
      pitchRate: 2,
      sampleRate: 24000,
      watermark: false,
      include: ['subtitles.srt'],
    })
    expect(tuned.audioConfig).toEqual({ sampleRate: 24000, speechRate: 10, loudnessRate: -5, pitchRate: 2 })
    expect(tuned.watermark).toBe(false)
    expect(tuned.include).toEqual(['subtitles.srt'])
  })
})
