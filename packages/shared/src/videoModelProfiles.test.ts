import { describe, expect, it } from 'vitest'
import {
  clampVideoGenerationInput,
  isSeedance1x,
  resolveSeedance20Gateway,
  resolveVideoGatewayModelId,
  resolveVideoModelProfile,
} from './videoModelProfiles'

describe('resolveVideoModelProfile', () => {
  it('maps seedance-2.0-min to doubao-seedance-2.0-mini async multimodal', () => {
    const p = resolveVideoModelProfile('seedance-2.0-min', 'seedance-2.0-min')
    expect(p.gatewayModelId).toBe('doubao-seedance-2.0-mini')
    expect(p.responseMode).toBe('async_task')
    expect(p.maxImageRefs).toBe(9)
    expect(p.maxVideoRefs).toBe(3)
    expect(p.maxAudioRefs).toBe(3)
    expect(p.variantTag).toBe('mini')
  })

  it('maps agnes-video to agnes_poll pixel_frames', () => {
    const p = resolveVideoModelProfile('agnes-video-v2.0', 'agnes-video-v2.0')
    expect(p.responseMode).toBe('agnes_poll')
    expect(p.sizeWire).toBe('pixel_frames')
    expect(p.maxImageRefs).toBe(8)
  })

  it('maps agnes-video-2.5-flash to 720p seconds protocol', () => {
    const p = resolveVideoModelProfile('agnes-video-2.5-flash', 'agnes-video-2.5-flash')
    expect(p.responseMode).toBe('agnes_poll')
    expect(p.sizeWire).toBe('ratio_duration')
    expect(p.refWire).toBe('agnes_single_image')
    expect(p.minDuration).toBe(4)
    expect(p.maxDuration).toBe(12)
    expect(p.maxImageRefs).toBe(5)
    expect(p.maxVideoRefs).toBe(0)
    // 第4刀：官方 reference 模式 audios≤3
    expect(p.maxAudioRefs).toBe(3)
    expect(p.allowedResolutions).toEqual(['720p'])
    expect(p.allowedAspectRatios).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'])
  })

  it('resolves h3-max-turbo profile', () => {
    const p = resolveVideoModelProfile('h3-max-turbo', 'minimax/h3-max-turbo')
    expect(p.refWire).toBe('fal_h3_max')
    expect(p.sizeWire).toBe('ratio_duration')
    expect(p.responseMode).toBe('async_task')
    expect(p.gatewayModelId).toBe('minimax/h3-max-turbo')
    expect(p.minDuration).toBe(5)
    expect(p.maxDuration).toBe(15)
    expect(p.maxImageRefs).toBe(2)
    expect(p.maxVideoRefs).toBe(0)
    expect(p.maxAudioRefs).toBe(0)
    expect(p.allowedResolutions).toEqual(expect.arrayContaining(['480p', '768p']))
    expect(p.maxResolution).toBe('768p')
    expect(p.defaultGenerateAudio).toBe(true)
    expect(p.pollIntervalMs).toBe(2000)
    expect(p.maxPollMs).toBe(600_000)
  })

  it('resolves h3-max profile', () => {
    const p = resolveVideoModelProfile('h3-max', 'minimax/h3-max')
    expect(p.refWire).toBe('fal_h3_max')
    expect(p.sizeWire).toBe('ratio_duration')
    expect(p.responseMode).toBe('async_task')
    expect(p.gatewayModelId).toBe('minimax/h3-max')
    expect(p.maxImageRefs).toBe(2)
    expect(p.maxVideoRefs).toBe(0)
    expect(p.maxAudioRefs).toBe(0)
    expect(p.defaultGenerateAudio).toBe(true)
    expect(p.pollIntervalMs).toBe(2000)
    expect(p.maxPollMs).toBe(600_000)
    expect(p.allowedResolutions).toEqual(['480p', '768p'])
    expect(p.allowedAspectRatios).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'])
    expect(p.maxResolution).toBe('768p')
  })

  it('detects fal h3 max by modelKey or gateway before Agnes/Seedance fallbacks', () => {
    expect(resolveVideoModelProfile('h3-max-turbo', 'agnes-video-v2.0').refWire).toBe('fal_h3_max')
    expect(resolveVideoModelProfile('custom-key', 'minimax/h3-max').refWire).toBe('fal_h3_max')
  })

  it('resolves minimax-h3 profile', () => {
    const p = resolveVideoModelProfile('minimax-h3', 'MiniMax-H3')
    expect(p.refWire).toBe('minimax_h3_content')
    expect(p.sizeWire).toBe('ratio_duration')
    expect(p.responseMode).toBe('async_task')
    expect(p.minDuration).toBe(4)
    expect(p.maxDuration).toBe(15)
    expect(p.maxImageRefs).toBe(9)
    expect(p.maxVideoRefs).toBe(3)
    expect(p.maxAudioRefs).toBe(3)
    expect(p.allowedResolutions).toEqual(['768p', '2k'])
    expect(p.allowedAspectRatios).toEqual(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'])
    expect(p.gatewayModelId).toBe('MiniMax-H3')
    expect(p.defaultGenerateAudio).toBe(true)
    expect(p.pollIntervalMs).toBe(10_000)
    expect(p.maxPollMs).toBe(1_200_000)
    expect(p.maxResolution).toBe('2k')
  })

  it('detects official MiniMax H3 by modelKey or gateway before Agnes/Seedance/legacy', () => {
    expect(resolveVideoModelProfile('minimax-h3', 'agnes-video-v2.0').refWire).toBe('minimax_h3_content')
    expect(resolveVideoModelProfile('MINIMAX-H3', 'doubao-seedance-2.0').refWire).toBe('minimax_h3_content')
    expect(resolveVideoModelProfile('custom-key', 'MiniMax-H3').refWire).toBe('minimax_h3_content')
    expect(resolveVideoModelProfile('custom-key', 'minimax-h3').refWire).toBe('minimax_h3_content')
  })

  it('does not treat fal h3-max models as official MiniMax H3', () => {
    expect(resolveVideoModelProfile('h3-max', 'minimax/h3-max').refWire).toBe('fal_h3_max')
    expect(resolveVideoModelProfile('h3-max-turbo', 'minimax/h3-max-turbo').refWire).toBe('fal_h3_max')
    expect(resolveVideoModelProfile('minimax-h3-max', 'MiniMax-H3-Max').refWire).not.toBe(
      'minimax_h3_content',
    )
  })
})

describe('clampVideoGenerationInput', () => {
  it('downgrades seedance mini 1080p to 720p', () => {
    const profile = resolveVideoModelProfile('seedance-2.0-min', 'doubao-seedance-2.0-mini')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '1080p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('720p')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(true)
  })

  it('keeps seedance standard 1080p without downgrade', () => {
    const profile = resolveVideoModelProfile('seedance-2.0', 'doubao-seedance-2.0')
    expect(profile.variantTag).toBe('standard')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '1080p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('1080p')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(false)
  })

  it('downgrades seedance fast 1080p to 720p with droppedFields', () => {
    const profile = resolveVideoModelProfile('seedance-2.0-fast', 'doubao-seedance-2.0-fast')
    expect(profile.variantTag).toBe('fast')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '1080p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('720p')
    expect(r.droppedFields).toEqual([
      { field: 'resolution', reason: '1080p not on fast; use 720p' },
    ])
  })

  it('keeps seedance face 1080p without downgrade', () => {
    const profile = resolveVideoModelProfile('seedance-2.0-face', 'doubao-seedance-2.0-face')
    expect(profile.variantTag).toBe('face')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '1080p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('1080p')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(false)
  })

  it('downgrades fal h3 max 1080p and 4k to 768p', () => {
    const profile = resolveVideoModelProfile('h3-max-turbo', 'minimax/h3-max-turbo')
    const r1080 = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '1080p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r1080.resolution).toBe('768p')
    expect(r1080.droppedFields.some((d) => d.field === 'resolution')).toBe(true)

    const r4k = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '4k',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r4k.resolution).toBe('768p')
  })

  it('snaps omitted fal h3 max resolution from default 720p to 768p', () => {
    const profile = resolveVideoModelProfile('h3-max-turbo', 'minimax/h3-max-turbo')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(['480p', '768p']).toContain(r.resolution)
    expect(r.resolution).toBe('768p')
  })

  it('snaps explicit fal h3 max 720p to nearest allowed 768p', () => {
    const profile = resolveVideoModelProfile('h3-max', 'minimax/h3-max')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '720p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('768p')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(true)
  })

  it('clamps official MiniMax H3 4k to 2k', () => {
    const profile = resolveVideoModelProfile('minimax-h3', 'MiniMax-H3')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '4k',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(r.resolution).toBe('2k')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(true)
  })

  it('snaps official MiniMax H3 720p to nearest allowed 768p', () => {
    const profile = resolveVideoModelProfile('minimax-h3', 'MiniMax-H3')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      resolution: '720p',
      referenceImages: [],
      referenceVideos: [],
      referenceAudios: [],
    })
    expect(['768p', '2k']).toContain(r.resolution)
    expect(r.resolution).toBe('768p')
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(true)
  })
})

describe('zhipu cogvideox profile', () => {
  const refs = { referenceImages: [], referenceVideos: [], referenceAudios: [] }

  it('resolves cogvideox-flash to discrete 5/10s with no controllable ratio/resolution', () => {
    const p = resolveVideoModelProfile('cogvideox-flash', 'cogvideox-flash')
    expect(p.refWire).toBe('legacy_prompt_tags')
    expect(p.gatewayModelId).toBe('cogvideox-flash')
    expect(p.minDuration).toBe(5)
    expect(p.maxDuration).toBe(10)
    expect(p.allowedDurations).toEqual([5, 10])
    // 智谱侧无 aspectRatio/resolution 对应参数 → 空集 = 模型自动处理，UI 整组置灰
    expect(p.allowedAspectRatios).toEqual([])
    expect(p.allowedResolutions).toEqual([])
    expect(p.defaultGenerateAudio).toBe(false)
    expect(p.maxImageRefs).toBe(2)
    expect(p.maxVideoRefs).toBe(0)
    expect(p.maxAudioRefs).toBe(0)
  })

  it('detects cogvideox by gateway id as well', () => {
    expect(resolveVideoModelProfile('custom-key', 'cogvideox-3').minDuration).toBe(5)
  })

  it('clamps duration to nearest discrete tier and records the drop', () => {
    const profile = resolveVideoModelProfile('cogvideox-flash', 'cogvideox-flash')
    const r15 = clampVideoGenerationInput(profile, { duration: 15, ...refs })
    expect(r15.duration).toBe(10)
    expect(r15.droppedFields.some((d) => d.field === 'duration')).toBe(true)
    const r6 = clampVideoGenerationInput(profile, { duration: 6, ...refs })
    expect(r6.duration).toBe(5)
    const r8 = clampVideoGenerationInput(profile, { duration: 8, ...refs })
    expect(r8.duration).toBe(10)
  })

  it('keeps in-range discrete duration without drops', () => {
    const profile = resolveVideoModelProfile('cogvideox-flash', 'cogvideox-flash')
    const r = clampVideoGenerationInput(profile, { duration: 5, ...refs })
    expect(r.duration).toBe(5)
    expect(r.droppedFields.some((d) => d.field === 'duration')).toBe(false)
  })

  it('passes ratio/resolution through untouched when the model controls them', () => {
    const profile = resolveVideoModelProfile('cogvideox-flash', 'cogvideox-flash')
    const r = clampVideoGenerationInput(profile, {
      duration: 5,
      aspectRatio: '21:9',
      resolution: '1080p',
      ...refs,
    })
    expect(r.aspectRatio).toBe('21:9')
    expect(r.resolution).toBe('1080p')
    expect(r.droppedFields.some((d) => d.field === 'aspectRatio')).toBe(false)
    expect(r.droppedFields.some((d) => d.field === 'resolution')).toBe(false)
  })
})

describe('resolveVideoGatewayModelId', () => {
  it('rewrites seedance catalog id', () => {
    expect(resolveVideoGatewayModelId('seedance-2.0-min', 'seedance-2.0-min')).toBe(
      'doubao-seedance-2.0-mini',
    )
  })
})

describe('resolveSeedance20Gateway', () => {
  it('maps catalog modelKey seedance-2.0-min to mini gateway', () => {
    expect(resolveSeedance20Gateway('seedance-2.0-min', 'seedance-2.0-min')).toBe(
      'doubao-seedance-2.0-mini',
    )
  })

  it('maps BYOK gateway id doubao-seedance-2.0-fast without catalog entry', () => {
    expect(resolveSeedance20Gateway('doubao-seedance-2.0-fast', 'doubao-seedance-2.0-fast')).toBe(
      'doubao-seedance-2.0-fast',
    )
  })

  it('returns null for non-seedance models', () => {
    expect(resolveSeedance20Gateway('agnes-video-v2.0', 'agnes-video-v2.0')).toBeNull()
  })

  it('maps BytePlus base id doubao-seedance-2-0-260128 to mini gateway', () => {
    expect(
      resolveSeedance20Gateway('doubao-seedance-2-0-260128', 'doubao-seedance-2-0-260128'),
    ).toBe('doubao-seedance-2.0-mini')
  })
})

describe('isSeedance1x', () => {
  it('detects legacy 1.0 gateway ids', () => {
    expect(isSeedance1x('doubao-seedance-1-0-lite-i2v-250428')).toBe(true)
    expect(isSeedance1x('doubao-seedance-2.0-fast')).toBe(false)
  })
})

describe('resolveVideoGatewayModelId (extended)', () => {
  it('preserves fast gateway instead of rewriting to mini', () => {
    expect(
      resolveVideoGatewayModelId('seedance-2.0-fast', 'doubao-seedance-2.0-fast'),
    ).toBe('doubao-seedance-2.0-fast')
  })

  it('still maps seedance-2.0-min catalog key to mini', () => {
    expect(resolveVideoGatewayModelId('seedance-2.0-min', 'seedance-2.0-min')).toBe(
      'doubao-seedance-2.0-mini',
    )
  })
})

describe('resolveVideoModelProfile BYOK fast hint', () => {
  it('uses apimart_multimodal for BYOK fast gateway hint', () => {
    const p = resolveVideoModelProfile(
      'doubao-seedance-2.0-fast',
      'doubao-seedance-2.0-fast',
      { channelBaseUrl: 'https://api.apimart.ai/v1' },
    )
    expect(p.refWire).toBe('apimart_multimodal')
    expect(p.gatewayModelId).toBe('doubao-seedance-2.0-fast')
    expect(p.variantTag).toBe('fast')
  })

  it('uses apimart_multimodal for BytePlus mini id while preserving upstream gatewayModelId', () => {
    const p = resolveVideoModelProfile(
      'doubao-seedance-2-0-260128',
      'doubao-seedance-2-0-260128',
      { channelBaseUrl: 'https://api.apimart.ai/v1' },
    )
    expect(p.refWire).toBe('apimart_multimodal')
    expect(p.gatewayModelId).toBe('doubao-seedance-2-0-260128')
    expect(p.variantTag).toBe('mini')
  })
})

describe('第4刀：Agnes 参考媒体扩展（profile 能力位）', () => {
  it('flash：audios≤3 接入，videos 仍 0（官方 Flash 不支持 videos）', () => {
    const p = resolveVideoModelProfile('agnes-video-2.5-flash', 'agnes-video-2.5-flash')
    expect(p.maxAudioRefs).toBe(3)
    expect(p.maxVideoRefs).toBe(0)
    expect(p.maxImageRefs).toBe(5)
  })

  it('非Flash：videos≤1（对象数组通道）+ audios≤3 接入', () => {
    const p = resolveVideoModelProfile('agnes-video-2.5', 'agnes-video-2.5')
    expect(p.maxVideoRefs).toBe(1)
    expect(p.maxAudioRefs).toBe(3)
  })

  it('回归锁：agnes-video-v2.0 与 seedance-2.5 能力位不变', () => {
    expect(resolveVideoModelProfile('agnes-video-v2.0', 'agnes-video-v2.0').maxAudioRefs).toBe(0)
    expect(resolveVideoModelProfile('agnes-video-v2.0', 'agnes-video-v2.0').maxVideoRefs).toBe(0)
    const s = resolveVideoModelProfile('seedance-2.5', 'seedance-2.5')
    expect(s.maxVideoRefs).toBe(10)
    expect(s.maxAudioRefs).toBe(10)
  })
})
