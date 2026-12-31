import { describe, expect, it, vi } from 'vitest'
import {
  SEED_AUDIO_DUBBING_TIMEOUT_MS,
  SEED_AUDIO_GENERATION_TIMEOUT_MS,
  SEED_AUDIO_GENERATION_TASKS,
  SEED_AUDIO_MODEL_ID,
  SEED_AUDIO_TRANSFORM_TASKS,
  buildSeedAudioRequestBody,
  parseSeedAudioResponse,
  transloadSeedAudioArtifacts,
  type SeedAudioResult,
} from './seed-audio-provider'

describe('Seed-Audio 1.5 请求体构造（四类互斥任务 + 官方参数契约）', () => {
  it('T2A：纯文本 → content 只有 text，不带任何参考素材与 audio_config', () => {
    const body = buildSeedAudioRequestBody({
      taskType: 'text_to_audio',
      prompt: '一段钢琴前奏',
      outputFormat: 'mp3',
    })
    expect(body.model).toBe(SEED_AUDIO_MODEL_ID)
    expect(body.content).toEqual([{ type: 'text', text: '一段钢琴前奏' }])
    expect(body.audio_config).toBeUndefined()
    expect(body.dubbing_config).toBeUndefined()
  })

  it('T2A 拒绝参考素材（禁静默丢弃）', () => {
    expect(() =>
      buildSeedAudioRequestBody({ taskType: 'text_to_audio', prompt: 'x', audioUrls: ['https://a.mp3'] }),
    ).toThrow(/text_to_audio/)
  })

  it('reference_audio：每段参考带 role，最多 6 段', () => {
    const body = buildSeedAudioRequestBody({
      taskType: 'reference_audio',
      prompt: '用这两个音色对话',
      audioUrls: ['https://a.mp3', 'speaker://abc'],
    })
    expect(body.content).toEqual([
      { type: 'text', text: '用这两个音色对话' },
      { type: 'audio_url', audio_url: { url: 'https://a.mp3' }, role: 'reference_audio' },
      { type: 'audio_url', audio_url: { url: 'speaker://abc' }, role: 'reference_audio' },
    ])
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'reference_audio',
        prompt: 'x',
        audioUrls: Array.from({ length: 7 }, (_, i) => `https://a${i}.mp3`),
      }),
    ).toThrow(/最多 6/)
  })

  it('reference_image 不能与音频/视频参考同时传入', () => {
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'reference_image',
        prompt: 'x',
        imageUrl: 'https://a.png',
        audioUrls: ['https://a.mp3'],
      }),
    ).toThrow(/互斥/)
  })

  it('reference_video 可附 role=reference_audio 的音频参考，且允许 include.video_url', () => {
    const body = buildSeedAudioRequestBody({
      taskType: 'reference_video',
      prompt: '给视频配音',
      videoUrl: 'https://v.mp4',
      audioUrls: ['https://a.mp3'],
      include: ['video_url', 'subtitles.srt'],
    })
    expect(body.content).toEqual([
      { type: 'text', text: '给视频配音' },
      { type: 'video_url', video_url: { url: 'https://v.mp4' }, role: 'reference_video' },
      { type: 'audio_url', audio_url: { url: 'https://a.mp3' }, role: 'reference_audio' },
    ])
    expect(body.include).toEqual(['video_url', 'subtitles.srt'])
  })

  it('separate_audio：恰好 1 段音频 + 必填 prompt，禁传图片/视频/视频输出', () => {
    const ok = buildSeedAudioRequestBody({
      taskType: 'separate_audio',
      prompt: '拆出人声/鼓/贝斯/其他',
      audioUrls: ['https://mix.mp3'],
    })
    expect(ok.content).toEqual([
      { type: 'text', text: '拆出人声/鼓/贝斯/其他' },
      { type: 'audio_url', audio_url: { url: 'https://mix.mp3' }, role: 'separate_audio' },
    ])
    expect(ok.audio_config).toBeUndefined()
    expect(() =>
      buildSeedAudioRequestBody({ taskType: 'separate_audio', prompt: 'x', audioUrls: [] }),
    ).toThrow(/恰好传 1 段/)
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'separate_audio',
        prompt: 'x',
        audioUrls: ['https://a.mp3', 'https://b.mp3'],
      }),
    ).toThrow(/恰好传 1 段/)
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'separate_audio',
        prompt: 'x',
        audioUrls: ['https://a.mp3'],
        include: ['video_url'],
      }),
    ).toThrow(/video_url/)
  })

  it('分轨/翻配禁传 speech_rate/loudness_rate/pitch_rate 与 audio_config（翻配连样本率都不发）', () => {
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'separate_audio',
        prompt: 'x',
        audioUrls: ['https://a.mp3'],
        audioConfig: { speechRate: 10 },
      }),
    ).toThrow(/speech_rate/)
    const separate = buildSeedAudioRequestBody({
      taskType: 'separate_audio',
      prompt: 'x',
      audioUrls: ['https://a.mp3'],
      audioConfig: { sampleRate: 44100 },
    })
    expect(separate.audio_config).toEqual({ sample_rate: 44100 })

    const dub = buildSeedAudioRequestBody({
      taskType: 'dubbing_video',
      videoUrl: 'https://v.mp4',
      dubbingConfig: { targetLanguage: 'en' },
      audioConfig: { sampleRate: 44100 },
    })
    expect(dub.audio_config).toBeUndefined()
    expect(dub.include).toBeUndefined()
  })

  it('dubbing_video：禁传 prompt/音频/图片；必须 target_language；custom_subtitle 与 glossaries 互斥', () => {
    const ok = buildSeedAudioRequestBody({
      taskType: 'dubbing_video',
      videoUrl: 'https://v.mp4',
      dubbingConfig: {
        targetLanguage: 'en',
        glossaries: [{ source: '画布', target: 'canvas' }, { source: '超级画布' }],
        dialogueEnhancement: 'high',
        loudnessMode: 'adaptive',
      },
      include: ['subtitles.srt', 'subtitles_source.srt', 'video_url'],
    })
    expect(ok.content).toEqual([
      { type: 'video_url', video_url: { url: 'https://v.mp4' }, role: 'dubbing_video' },
    ])
    expect(ok.dubbing_config).toEqual({
      target_language: 'en',
      glossaries: [{ source: '画布', target: 'canvas' }, { source: '超级画布' }],
      dialogue_enhancement: 'high',
      loudness_mode: 'adaptive',
    })
    expect(ok.include).toEqual(['subtitles.srt', 'subtitles_source.srt', 'video_url'])
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'dubbing_video',
        prompt: '禁止',
        videoUrl: 'https://v.mp4',
        dubbingConfig: { targetLanguage: 'en' },
      }),
    ).toThrow(/禁止传提示词/)
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'dubbing_video',
        videoUrl: 'https://v.mp4',
        dubbingConfig: { targetLanguage: 'en', customSubtitleUrl: 'https://s.srt', glossaries: [{ source: 'a' }] },
      }),
    ).toThrow(/互斥/)
    expect(() =>
      buildSeedAudioRequestBody({
        taskType: 'dubbing_video',
        videoUrl: 'https://v.mp4',
        dubbingConfig: { targetLanguage: 'en', glossaries: Array.from({ length: 21 }, (_, i) => ({ source: `s${i}` })) },
      }),
    ).toThrow(/最多 20/)
  })

  it('任务集合划分：生成类 4 个 / 变换类 2 个，互不重叠', () => {
    expect(SEED_AUDIO_GENERATION_TASKS).toEqual([
      'text_to_audio',
      'reference_audio',
      'reference_image',
      'reference_video',
    ])
    expect(SEED_AUDIO_TRANSFORM_TASKS).toEqual(['separate_audio', 'dubbing_video'])
    for (const t of SEED_AUDIO_TRANSFORM_TASKS) {
      expect(SEED_AUDIO_GENERATION_TASKS).not.toContain(t)
    }
  })

  it('超时预算独立：翻配 15min > 生成 10min（不得退回 45s 默认）', () => {
    expect(SEED_AUDIO_GENERATION_TIMEOUT_MS).toBeGreaterThanOrEqual(600_000)
    expect(SEED_AUDIO_DUBBING_TIMEOUT_MS).toBeGreaterThan(SEED_AUDIO_GENERATION_TIMEOUT_MS)
  })
})

describe('Seed-Audio 1.5 响应解析（严格形状，拒绝半成品）', () => {
  const base = {
    id: 'req_1',
    content: {
      audios: [{ url: 'https://ark/audios/1.mp3', type: 'track', description: '人声' }],
      subtitles: [{ format: 'srt', url: 'https://ark/sub/1.srt' }],
      subtitles_source: [{ format: 'srt', url: 'https://ark/sub/src.srt' }],
      video_url: 'https://ark/video/1.mp4',
    },
    usage: { duration_ms: 90_000, final_duration_ms: 88_000 },
  }

  it('多产物全量解析（audios / subtitles / subtitles_source / video_url / usage）', () => {
    const r = parseSeedAudioResponse(base)
    expect(r.requestId).toBe('req_1')
    expect(r.audios).toEqual([
      { url: 'https://ark/audios/1.mp3', type: 'track', description: '人声' },
    ])
    expect(r.subtitles).toEqual([{ format: 'srt', url: 'https://ark/sub/1.srt' }])
    expect(r.subtitlesSource).toEqual([{ format: 'srt', url: 'https://ark/sub/src.srt' }])
    expect(r.videoUrl).toBe('https://ark/video/1.mp4')
    expect(r.usage).toEqual({ durationMs: 90_000, finalDurationMs: 88_000 })
  })

  it('缺 usage.duration_ms ⇒ 显式抛错（计费依据不可缺）', () => {
    expect(() => parseSeedAudioResponse({ ...base, usage: {} })).toThrow(/duration_ms/)
  })

  it('缺任何音频产物 url ⇒ 显式抛错（不返回半成品）', () => {
    expect(() =>
      parseSeedAudioResponse({ ...base, content: { ...base.content, audios: [{}] } }),
    ).toThrow(/缺少 url/)
    expect(() => parseSeedAudioResponse({ ...base, content: { ...base.content, audios: [] } })).toThrow(
      /未返回任何音频/,
    )
  })

  it('上游 error 对象 ⇒ 原样带出 code/message（可判读）', () => {
    expect(() => parseSeedAudioResponse({ error: { code: '402', message: 'insufficient' } })).toThrow(
      /402.*insufficient/,
    )
  })
})

describe('产物转存（24h 上游 URL 必须全部换成自存储 URL）', () => {
  const result: SeedAudioResult = {
    requestId: 'req_2',
    audios: [
      { url: 'https://ark/a1.mp3', type: 'vocal' },
      { url: 'https://ark/a2.mp3', type: 'drums' },
    ],
    subtitles: [{ format: 'srt', url: 'https://ark/s.srt' }],
    subtitlesSource: [{ format: 'srt', url: 'https://ark/s_src.srt' }],
    videoUrl: 'https://ark/v.mp4',
    usage: { durationMs: 120_000 },
  }

  it('逐件下载并经 sink 转存，结果零上游 URL 残留且保留元数据', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
    const saved: Array<{ fileName: string; mimeType: string }> = []
    const out = await transloadSeedAudioArtifacts(
      result,
      {
        save: async ({ fileName, mimeType }) => {
          saved.push({ fileName, mimeType })
          return { url: `https://cdn.example/${fileName}` }
        },
      },
      { fetchImpl: fetchImpl as never },
    )
    expect(out.audios).toEqual([
      { url: 'https://cdn.example/seed-audio-1.mp3', type: 'vocal' },
      { url: 'https://cdn.example/seed-audio-2.mp3', type: 'drums' },
    ])
    expect(out.subtitles[0]?.url).toBe('https://cdn.example/seed-audio-subtitle-1.srt')
    expect(out.subtitlesSource[0]?.url).toBe('https://cdn.example/seed-audio-source-subtitle-1.srt')
    expect(out.videoUrl).toBe('https://cdn.example/seed-audio-video.mp4')
    expect(saved.length).toBe(5)
    expect(JSON.stringify(out)).not.toContain('https://ark/')
  })

  it('任一产物转存失败 ⇒ 整单抛错（绝不返回半自有半上游的混合结果）', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('a2')) return new Response('nope', { status: 404 })
      return new Response(new Uint8Array([1]), { status: 200 })
    })
    await expect(
      transloadSeedAudioArtifacts(result, { save: async () => ({ url: 'https://cdn/x' }) }, { fetchImpl: fetchImpl as never }),
    ).rejects.toThrow(/转存失败 404/)
  })
})
