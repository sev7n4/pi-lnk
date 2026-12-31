import 'reflect-metadata'
import { BadRequestException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { buildAudioTransformLaunch } from './audio-transform.launch'

/**
 * `buildAudioTransformLaunch` 共享校验纯函数（agent / 用户双入口同源口径）。
 * 判据打在「参数可判定即拒绝」与「派生参数组装」两条真实路径上。
 */
describe('buildAudioTransformLaunch', () => {
  it('separate_audio: prompt 必填并原样带出，不产出翻配 include / dubbingConfig', () => {
    const plan = buildAudioTransformLaunch({ taskType: 'separate_audio', prompt: '拆出人声与伴奏' })
    expect(plan).toEqual({
      taskType: 'separate_audio',
      prompt: '拆出人声与伴奏',
      includeVideo: false,
    })
  })

  it('separate_audio: 缺 prompt 时回退 anchorPrompt（agent 路径锚点 data.prompt）', () => {
    const plan = buildAudioTransformLaunch({
      taskType: 'separate_audio',
      anchorPrompt: '锚点上的拆分策略',
    })
    expect(plan.prompt).toBe('锚点上的拆分策略')
  })

  it('separate_audio: prompt 与 anchorPrompt 都为空 ⇒ 400', () => {
    expect(() => buildAudioTransformLaunch({ taskType: 'separate_audio' })).toThrow(BadRequestException)
    expect(() =>
      buildAudioTransformLaunch({ taskType: 'separate_audio', prompt: '   ' }),
    ).toThrow(BadRequestException)
  })

  it('dubbing_video: 禁传 prompt（模型自动识别台词并翻译）', () => {
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        prompt: '请翻译成日语',
      }),
    ).toThrow(/不接受提示词/)
  })

  it('dubbing_video: targetLanguage 必填且必须在 30 语种码表内（拒 BCP-47 全码）', () => {
    expect(() => buildAudioTransformLaunch({ taskType: 'dubbing_video' })).toThrow(/target_language/)
    expect(() =>
      buildAudioTransformLaunch({ taskType: 'dubbing_video', targetLanguage: 'zh-CN' }),
    ).toThrow(/target_language 非法/)
    expect(() =>
      buildAudioTransformLaunch({ taskType: 'dubbing_video', targetLanguage: 'ja-JP' }),
    ).toThrow(/target_language 非法/)
    const plan = buildAudioTransformLaunch({ taskType: 'dubbing_video', targetLanguage: 'ja' })
    expect(plan.dubbingConfig?.targetLanguage).toBe('ja')
  })

  it('dubbing_video: 默认 includeVideo=true ⇒ include 含 video_url，dubbingConfig 只带语种', () => {
    const plan = buildAudioTransformLaunch({ taskType: 'dubbing_video', targetLanguage: 'es-ES' })
    expect(plan.includeVideo).toBe(true)
    expect(plan.include).toEqual(['subtitles.srt', 'subtitles_source.srt', 'video_url'])
    expect(plan.dubbingConfig).toEqual({ targetLanguage: 'es-ES' })
  })

  it('dubbing_video: includeVideo=false ⇒ include 不含 video_url（仍出字幕）', () => {
    const plan = buildAudioTransformLaunch({
      taskType: 'dubbing_video',
      targetLanguage: 'en',
      includeVideo: false,
    })
    expect(plan.includeVideo).toBe(false)
    expect(plan.include).toEqual(['subtitles.srt', 'subtitles_source.srt'])
  })

  it('dubbing_video: 术语表与外部字幕 URL 互斥', () => {
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        glossary: [{ source: 'π', target: 'パイ' }],
        customSubtitleUrl: 'https://cdn.example/sub.srt',
      }),
    ).toThrow(/互斥/)
  })

  it('dubbing_video: 术语表 ≤ 20 对', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({ source: `s${i}`, target: `t${i}` }))
    const ok = buildAudioTransformLaunch({
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      glossary: twenty,
    })
    expect(ok.dubbingConfig?.glossaries).toHaveLength(20)
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        glossary: [...twenty, { source: 'x', target: 'y' }],
      }),
    ).toThrow(/最多 20/)
  })

  it('dubbing_video: 空 source 的术语表条目被过滤（不占配额）', () => {
    const plan = buildAudioTransformLaunch({
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      glossary: [{ source: '  ', target: 'x' }, { source: 'π', target: 'パイ' }],
    })
    expect(plan.dubbingConfig?.glossaries).toEqual([{ source: 'π', target: 'パイ' }])
  })

  it('dubbing_video: dialogueEnhancement / loudnessMode 枚举校验', () => {
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        dialogueEnhancement: 'ultra',
      }),
    ).toThrow(/dialogue_enhancement/)
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        loudnessMode: 'auto',
      }),
    ).toThrow(/loudness_mode/)
    const plan = buildAudioTransformLaunch({
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      dialogueEnhancement: 'high',
      loudnessMode: 'adaptive',
    })
    expect(plan.dubbingConfig).toMatchObject({
      dialogueEnhancement: 'high',
      loudnessMode: 'adaptive',
    })
  })

  it('outputFormat 枚举与 ogg_opus 采样率约束', () => {
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'separate_audio',
        prompt: 'p',
        outputFormat: 'flac',
      }),
    ).toThrow(/output_format 非法/)
    expect(() =>
      buildAudioTransformLaunch({
        taskType: 'separate_audio',
        prompt: 'p',
        outputFormat: 'ogg_opus',
        sampleRate: 44100,
      }),
    ).toThrow(/ogg_opus 仅支持 sample_rate=48000/)
    const ok = buildAudioTransformLaunch({
      taskType: 'separate_audio',
      prompt: 'p',
      outputFormat: 'ogg_opus',
      sampleRate: 48000,
    })
    expect(ok.outputFormat).toBe('ogg_opus')
    expect(ok.sampleRate).toBe(48000)
    expect(() =>
      buildAudioTransformLaunch({ taskType: 'separate_audio', prompt: 'p', sampleRate: 12345 }),
    ).toThrow(/sample_rate 非法/)
  })

  it('未知 taskType ⇒ 400（生成类任务不得走变换入口）', () => {
    expect(() => buildAudioTransformLaunch({ taskType: 'text_to_audio' })).toThrow(/task_type/)
  })
})
