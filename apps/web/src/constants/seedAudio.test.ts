import { describe, expect, it } from 'vitest'
import {
  SEED_AUDIO_TASK_OPTIONS,
  SEED_AUDIO_TASK_RULES,
  SEED_AUDIO_PROMPT_MAX_CHARS,
  buildSeedAudioGenerateOptions,
  isSeedAudioGenerateTask,
  isSeedAudioTransformTask,
  parseSeedAudioTransformReceipt,
  seedAudioTrackBadge,
  seedAudioTransformSummary,
  validateSeedAudioTaskInput,
  type SeedAudioValidationRef,
} from './seedAudio'

const audio = (n = 1): SeedAudioValidationRef[] =>
  Array.from({ length: n }, () => ({ mediaType: 'audio' }))
const image = (n = 1): SeedAudioValidationRef[] =>
  Array.from({ length: n }, () => ({ mediaType: 'image' }))
const video = (n = 1): SeedAudioValidationRef[] =>
  Array.from({ length: n }, () => ({ mediaType: 'video' }))
const text = (): SeedAudioValidationRef[] => [{ mediaType: 'text' }]

const ok = (input: Parameters<typeof validateSeedAudioTaskInput>[0]) => {
  const r = validateSeedAudioTaskInput(input)
  expect(r.reasons).toEqual([])
  expect(r.ok).toBe(true)
}
const blocked = (
  input: Parameters<typeof validateSeedAudioTaskInput>[0],
  pattern?: RegExp,
) => {
  const r = validateSeedAudioTaskInput(input)
  expect(r.ok).toBe(false)
  expect(r.reasons.length).toBeGreaterThan(0)
  if (pattern) expect(r.reasons.join(' | ')).toMatch(pattern)
  return r
}

describe('SEED_AUDIO_TASK_OPTIONS / RULES', () => {
  it('六个任务齐全且分两组（4 生成 + 2 变换）', () => {
    expect(SEED_AUDIO_TASK_OPTIONS.map((o) => o.value)).toEqual([
      'text_to_audio',
      'reference_audio',
      'reference_image',
      'reference_video',
      'separate_audio',
      'dubbing_video',
    ])
    expect(SEED_AUDIO_TASK_OPTIONS.filter((o) => o.group === 'generate')).toHaveLength(4)
    expect(SEED_AUDIO_TASK_OPTIONS.filter((o) => o.group === 'transform')).toHaveLength(2)
    expect(isSeedAudioGenerateTask('text_to_audio')).toBe(true)
    expect(isSeedAudioTransformTask('dubbing_video')).toBe(true)
    expect(isSeedAudioTransformTask('text_to_audio')).toBe(false)
    expect(isSeedAudioGenerateTask('separate_audio')).toBe(false)
  })

  it('逐任务上传 accept 与音色显示规则（§7 表）', () => {
    expect(SEED_AUDIO_TASK_RULES.text_to_audio.acceptsUpload).toBeNull()
    expect(SEED_AUDIO_TASK_RULES.reference_audio.acceptsUpload).toBe('audio/*')
    expect(SEED_AUDIO_TASK_RULES.reference_image.acceptsUpload).toBe('image/*')
    expect(SEED_AUDIO_TASK_RULES.reference_video.acceptsUpload).toBe('video/*')
    expect(SEED_AUDIO_TASK_RULES.separate_audio.acceptsUpload).toBeNull()
    expect(SEED_AUDIO_TASK_RULES.dubbing_video.acceptsUpload).toBeNull()
    expect(SEED_AUDIO_TASK_RULES.reference_audio.showVoice).toBe(true)
    expect(SEED_AUDIO_TASK_RULES.reference_video.showVoice).toBe(true)
    expect(SEED_AUDIO_TASK_RULES.text_to_audio.showVoice).toBe(false)
    expect(SEED_AUDIO_TASK_RULES.reference_image.showVoice).toBe(false)
  })
})

describe('validateSeedAudioTaskInput · 生成四类（§7）', () => {
  it('text_to_audio：正例（有提示词无媒体 ref；文本 ref 不阻断）', () => {
    ok({ task: 'text_to_audio', prompt: '雨夜窗边的钢琴独奏' })
    ok({ task: 'text_to_audio', prompt: '雨夜窗边的钢琴独奏', refs: text() })
  })

  it('text_to_audio：反例（空提示词 / 任何媒体 ref）', () => {
    blocked({ task: 'text_to_audio', prompt: '   ' }, /提示词/)
    blocked({ task: 'text_to_audio', prompt: 'p', refs: audio() }, /不需要参考素材/)
    blocked({ task: 'text_to_audio', prompt: 'p', refs: image() }, /不需要参考素材/)
    blocked({ task: 'text_to_audio', prompt: 'p', refs: video() }, /不需要参考素材/)
  })

  it('reference_audio：正例（1–6 音频，或仅音色；音色占 1 名额）', () => {
    ok({ task: 'reference_audio', prompt: 'p', refs: audio(1) })
    ok({ task: 'reference_audio', prompt: 'p', refs: audio(6) })
    ok({ task: 'reference_audio', prompt: 'p', voice: 'zh_female_vv_uranus_bigtts' })
    ok({ task: 'reference_audio', prompt: 'p', refs: audio(5), voice: 'zh_female_vv_uranus_bigtts' })
  })

  it('reference_audio：反例（0 个 / 超 6 / 挂图片或视频 / 空提示词）', () => {
    blocked({ task: 'reference_audio', prompt: 'p' }, /至少 1 个参考音频/)
    blocked({ task: 'reference_audio', prompt: 'p', refs: audio(6), voice: 'v' }, /最多 6 个/)
    blocked({ task: 'reference_audio', prompt: 'p', refs: [...audio(1), ...image(1)] }, /不支持图片\/视频/)
    blocked({ task: 'reference_audio', prompt: 'p', refs: [...audio(1), ...video(1)] }, /不支持图片\/视频/)
    blocked({ task: 'reference_audio', prompt: '  ', refs: audio(1) }, /提示词/)
  })

  it('reference_image：正例（恰好 1 图）', () => {
    ok({ task: 'reference_image', prompt: 'p', refs: image(1) })
  })

  it('reference_image：反例（0 图 / 2 图 / 挂音频或视频）', () => {
    blocked({ task: 'reference_image', prompt: 'p' }, /恰好 1 张/)
    blocked({ task: 'reference_image', prompt: 'p', refs: image(2) }, /恰好 1 张/)
    blocked({ task: 'reference_image', prompt: 'p', refs: [...image(1), ...audio(1)] }, /不支持音频\/视频/)
    blocked({ task: 'reference_image', prompt: 'p', refs: [...image(1), ...video(1)] }, /不支持音频\/视频/)
  })

  it('reference_video：正例（恰好 1 视频；可带 ≤6 音频或音色；文本 ref 不阻断）', () => {
    ok({ task: 'reference_video', prompt: 'p', refs: video(1) })
    ok({ task: 'reference_video', prompt: 'p', refs: [...video(1), ...audio(6)] })
    ok({ task: 'reference_video', prompt: 'p', refs: [...video(1), ...audio(5)], voice: 'v' })
    ok({ task: 'reference_video', prompt: 'p', refs: [...video(1), ...text()] })
  })

  it('reference_video：反例（视频数 ≠ 1 / 挂图片 / 音频+音色 > 6 / 空提示词）', () => {
    blocked({ task: 'reference_video', prompt: 'p' }, /恰好 1 个参考视频/)
    blocked({ task: 'reference_video', prompt: 'p', refs: video(2) }, /恰好 1 个参考视频/)
    blocked({ task: 'reference_video', prompt: 'p', refs: [...video(1), ...image(1)] }, /不支持图片/)
    blocked(
      { task: 'reference_video', prompt: 'p', refs: [...video(1), ...audio(6)], voice: 'v' },
      /最多 6 个/,
    )
    blocked({ task: 'reference_video', prompt: '  ', refs: video(1) }, /提示词/)
  })

  it('stale ref 不计入校验（已失效引用不阻断）', () => {
    ok({
      task: 'text_to_audio',
      prompt: 'p',
      refs: [{ mediaType: 'image', stale: true }],
    })
  })

  it('提示词超 10000 字符阻断', () => {
    blocked(
      { task: 'text_to_audio', prompt: 'a'.repeat(SEED_AUDIO_PROMPT_MAX_CHARS + 1) },
      /不能超过 10000 字符/,
    )
    ok({ task: 'text_to_audio', prompt: 'a'.repeat(SEED_AUDIO_PROMPT_MAX_CHARS) })
  })
})

describe('validateSeedAudioTaskInput · 变换两类（§7）', () => {
  it('separate_audio：正例', () => {
    ok({
      task: 'separate_audio',
      sourceNodeId: 'n1',
      sourceNodeType: 'audio',
      prompt: '人声与钢琴伴奏',
    })
  })

  it('separate_audio：反例（源为空 / 源类型非 audio / 策略为空 / 策略超长）', () => {
    blocked({ task: 'separate_audio', prompt: 'p' }, /请选择要分轨的音频节点/)
    blocked(
      { task: 'separate_audio', sourceNodeId: 'n1', sourceNodeType: 'video', prompt: 'p' },
      /源节点必须是音频节点/,
    )
    blocked({ task: 'separate_audio', sourceNodeId: 'n1', sourceNodeType: 'audio' }, /拆分策略/)
    blocked(
      {
        task: 'separate_audio',
        sourceNodeId: 'n1',
        sourceNodeType: 'audio',
        prompt: 'a'.repeat(SEED_AUDIO_PROMPT_MAX_CHARS + 1),
      },
      /不能超过/,
    )
  })

  it('dubbing_video：正例（源视频 + 语种；术语表 / 外部字幕 URL 各自单独使用）', () => {
    ok({ task: 'dubbing_video', sourceNodeId: 'v1', sourceNodeType: 'video', targetLanguage: 'ja' })
    ok({
      task: 'dubbing_video',
      sourceNodeId: 'v1',
      sourceNodeType: 'video',
      targetLanguage: 'es-ES',
      glossary: [{ source: 'π', target: 'パイ' }],
    })
    ok({
      task: 'dubbing_video',
      sourceNodeId: 'v1',
      sourceNodeType: 'video',
      targetLanguage: 'en',
      customSubtitleUrl: 'https://cdn.example/sub.srt',
    })
    // 空 source 的术语表行不计数、不与外部字幕互斥
    ok({
      task: 'dubbing_video',
      sourceNodeId: 'v1',
      sourceNodeType: 'video',
      targetLanguage: 'en',
      glossary: [{ source: '   ', target: 'x' }],
      customSubtitleUrl: 'https://cdn.example/sub.srt',
    })
  })

  it('dubbing_video：反例（源为空 / 源类型非 video / 语种为空或非法 / 传提示词 / 术语表超限 / 互斥）', () => {
    blocked({ task: 'dubbing_video', targetLanguage: 'ja' }, /请选择要翻配的视频节点/)
    blocked(
      { task: 'dubbing_video', sourceNodeId: 'a1', sourceNodeType: 'audio', targetLanguage: 'ja' },
      /源节点必须是视频节点/,
    )
    blocked(
      { task: 'dubbing_video', sourceNodeId: 'v1', sourceNodeType: 'video' },
      /请选择目标语种/,
    )
    blocked(
      { task: 'dubbing_video', sourceNodeId: 'v1', sourceNodeType: 'video', targetLanguage: 'zh-CN' },
      /目标语种不在支持列表内/,
    )
    blocked(
      {
        task: 'dubbing_video',
        sourceNodeId: 'v1',
        sourceNodeType: 'video',
        targetLanguage: 'ja',
        prompt: '翻译成日语',
      },
      /不接受提示词/,
    )
    blocked(
      {
        task: 'dubbing_video',
        sourceNodeId: 'v1',
        sourceNodeType: 'video',
        targetLanguage: 'ja',
        glossary: Array.from({ length: 21 }, (_, i) => ({ source: `s${i}`, target: `t${i}` })),
      },
      /最多 20 个/,
    )
    blocked(
      {
        task: 'dubbing_video',
        sourceNodeId: 'v1',
        sourceNodeType: 'video',
        targetLanguage: 'ja',
        glossary: [{ source: 'π', target: 'パイ' }],
        customSubtitleUrl: 'https://cdn.example/sub.srt',
      },
      /互斥/,
    )
  })

  it('未知 / 未选任务 ⇒ 阻断', () => {
    blocked({ task: undefined, prompt: 'p' }, /请选择任务类型/)
    blocked({ task: 'foo', prompt: 'p' }, /请选择任务类型/)
  })
})

describe('buildSeedAudioGenerateOptions（§8.2）', () => {
  it('text_to_audio：带 taskType 与韵律参数，不输出 voice / watermark:false', () => {
    const options = buildSeedAudioGenerateOptions({
      audioTaskType: 'text_to_audio',
      audioVoice: 'zh_female_vv_uranus_bigtts',
      audioOutputFormat: 'wav',
      audioSampleRate: 24000,
      audioSpeechRate: 10,
      audioLoudnessRate: -5,
      audioPitchRate: 2,
      audioWatermark: false,
    })
    expect(options).toEqual({
      taskType: 'text_to_audio',
      outputFormat: 'wav',
      sampleRate: 24000,
      speechRate: 10,
      loudnessRate: -5,
      pitchRate: 2,
    })
    expect('voice' in (options ?? {})).toBe(false)
    expect('watermark' in (options ?? {})).toBe(false)
  })

  it('reference_audio：输出 voice；watermark=true 才输出', () => {
    const options = buildSeedAudioGenerateOptions({
      audioTaskType: 'reference_audio',
      audioVoice: 'zh_female_vv_uranus_bigtts',
      audioWatermark: true,
    })
    expect(options).toEqual({
      taskType: 'reference_audio',
      voice: 'zh_female_vv_uranus_bigtts',
      watermark: true,
    })
  })

  it('reference_image：不输出 voice（即使 data 残留 audioVoice）', () => {
    const options = buildSeedAudioGenerateOptions({
      audioTaskType: 'reference_image',
      audioVoice: 'zh_female_vv_uranus_bigtts',
    })
    expect(options).toEqual({ taskType: 'reference_image' })
  })

  it('reference_video：输出 voice 与韵律参数', () => {
    const options = buildSeedAudioGenerateOptions({
      audioTaskType: 'reference_video',
      audioVoice: 'en_male_tim_uranus_bigtts',
      audioPitchRate: -3,
    })
    expect(options).toEqual({
      taskType: 'reference_video',
      voice: 'en_male_tim_uranus_bigtts',
      pitchRate: -3,
    })
  })

  it('非法任务 / 未选 / 变换类 ⇒ null', () => {
    expect(buildSeedAudioGenerateOptions(undefined)).toBeNull()
    expect(buildSeedAudioGenerateOptions({})).toBeNull()
    expect(buildSeedAudioGenerateOptions({ audioTaskType: 'separate_audio' })).toBeNull()
    expect(buildSeedAudioGenerateOptions({ audioTaskType: 'dubbing_video' })).toBeNull()
    expect(buildSeedAudioGenerateOptions({ audioTaskType: 'nope' })).toBeNull()
  })
})


describe('parseSeedAudioTransformReceipt / seedAudioTransformSummary / seedAudioTrackBadge', () => {
  it('缺 taskType / 非对象 / 数组 ⇒ null（无回执不显示任何 Seed 变换元素）', () => {
    expect(parseSeedAudioTransformReceipt(undefined)).toBeNull()
    expect(parseSeedAudioTransformReceipt(null)).toBeNull()
    expect(parseSeedAudioTransformReceipt('x')).toBeNull()
    expect(parseSeedAudioTransformReceipt([])).toBeNull()
    expect(parseSeedAudioTransformReceipt({})).toBeNull()
    expect(parseSeedAudioTransformReceipt({ taskType: 'text_to_audio' })).toBeNull()
  })

  it('分轨回执：容错缺字段（tracks 非法项丢弃、缺 index 按序补）', () => {
    const r = parseSeedAudioTransformReceipt({
      taskType: 'separate_audio',
      recordId: 'rec-1',
      tracks: [
        { url: '/files/t1.mp3', type: '人声', description: '主唱' },
        { url: '', type: 'bgm' },
        'bad',
        { index: 5, url: '/files/t2.mp3' },
      ],
      derivedNodeIds: ['n1', '', 42, 'n2'],
    })
    expect(r).not.toBeNull()
    expect(r!.tracks).toEqual([
      { index: 1, url: '/files/t1.mp3', type: '人声', description: '主唱' },
      { index: 5, url: '/files/t2.mp3' },
    ])
    expect(r!.derivedNodeIds).toEqual(['n1', 'n2'])
    expect(r!.subtitles).toEqual([])
    expect(r!.subtitlesSource).toEqual([])
    expect(r!.recordId).toBe('rec-1')
  })

  it('翻配回执：保留成片/字幕/用量', () => {
    const r = parseSeedAudioTransformReceipt({
      taskType: 'dubbing_video',
      videoUrl: '/files/dub.mp4',
      videoNodeId: 'nv',
      subtitles: [{ url: '/files/a.srt', format: 'srt' }, { url: '' }],
      subtitlesSource: [{ url: '/files/s.srt' }],
      usage: { durationMs: 1000, finalDurationMs: 2400 },
      mainUrl: '/files/dub.mp4',
      tracks: [{ index: 1, url: '/files/track.mp3', type: '人声' }],
    })
    expect(r!.subtitles).toEqual([{ url: '/files/a.srt', format: 'srt' }])
    expect(r!.subtitlesSource).toEqual([{ url: '/files/s.srt' }])
    expect(r!.usage).toEqual({ durationMs: 1000, finalDurationMs: 2400 })
    expect(r!.videoUrl).toBe('/files/dub.mp4')
    expect(r!.videoNodeId).toBe('nv')
    expect(r!.mainUrl).toBe('/files/dub.mp4')
  })

  it('锚点摘要：分轨 → 「分轨 · N 轨」；无回执 ⇒ null', () => {
    const data = {
      seedAudioTransform: {
        taskType: 'separate_audio',
        tracks: [{ url: '/a.mp3' }, { url: '/b.mp3' }, { url: '/c.mp3' }],
      },
    }
    expect(seedAudioTransformSummary(data)).toBe('分轨 · 3 轨')
    expect(seedAudioTransformSummary({})).toBeNull()
    expect(seedAudioTransformSummary(undefined)).toBeNull()
    expect(seedAudioTransformSummary({ seedAudioTransform: { taskType: 'x' } })).toBeNull()
  })

  it('锚点摘要：翻配 → 「翻配 · 语种中文名 · 成片 + N 轨」；缺语种不拼空段', () => {
    const receipt = {
      taskType: 'dubbing_video',
      videoNodeId: 'nv',
      tracks: [{ url: '/a.mp3' }, { url: '/b.mp3' }],
    }
    expect(
      seedAudioTransformSummary({
        seedAudioTransform: receipt,
        audioTransform: { taskType: 'dubbing_video', targetLanguage: 'ja' },
      }),
    ).toBe('翻配 · 日语 · 成片 + 2 轨')
    expect(seedAudioTransformSummary({ seedAudioTransform: receipt })).toBe('翻配 · 成片 + 2 轨')
  })

  it('翻配无成片（includeVideo=false）→ 摘要不含「成片」', () => {
    const summary = seedAudioTransformSummary({
      seedAudioTransform: { taskType: 'dubbing_video', tracks: [{ url: '/a.mp3' }] },
      audioTransform: { targetLanguage: 'en' },
    })
    expect(summary).toBe('翻配 · 英语 · 1 轨')
    expect(summary).not.toContain('成片')
  })

  it('音轨角标：有 trackIndex 才显示；缺 trackType 只显轨号', () => {
    expect(seedAudioTrackBadge({ trackIndex: 1, trackType: '人声' })).toBe('轨 1 · 人声')
    expect(seedAudioTrackBadge({ trackIndex: 2 })).toBe('轨 2')
    expect(seedAudioTrackBadge({})).toBeNull()
    expect(seedAudioTrackBadge({ trackIndex: '1' })).toBeNull()
    expect(seedAudioTrackBadge(undefined)).toBeNull()
  })
})
