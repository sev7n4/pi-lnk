/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { resolveVideoModelCapabilities } from './videoModelCapabilities'
import {
  resolveAgnesNativeMode,
  resolveNativeVideoMode,
  SEEDANCE_20_GATEWAYS,
} from './videoModelProfiles'
import type { VideoModelCapabilities } from './videoModelCapabilities'

describe('resolveVideoModelCapabilities', () => {
  it('agnes-video: keyframes yes, firstLast strict no, no V/A/audio', () => {
    const c = resolveVideoModelCapabilities('agnes-video-v2.0', 'agnes-video-v2.0')
    expect(c.supportsKeyframes).toBe(true)
    expect(c.supportsFirstLastFrame).toBe(false)
    expect(c.supportsVideoRef).toBe(false)
    expect(c.supportsAudioRef).toBe(false)
    expect(c.supportsGenerateAudio).toBe(false)
    expect(c.firstLastFrameLabel).toBe('关键帧过渡')
    // v2.0 无 reference 能力：单图仍走旧 i2v wire（非 2.5 的 reference）
    expect(c.supportsFirstFrame).toBe(false)
    expect(c.singleImageNativeMode).toBe('i2v')
  })

  it('agnes-video-2.5-flash: 4–12s, 720p only, keyframes + reference + first-last chip, no V/A', () => {
    const c = resolveVideoModelCapabilities('agnes-video-2.5-flash', 'agnes-video-2.5-flash')
    expect(c.supportsKeyframes).toBe(true)
    // 2026-12-03：2.5 原生支持 reference（≤5 图）与 keyframe（首尾），两者都要在 UI 可达
    expect(c.supportsReferenceToVideo).toBe(true)
    expect(c.supportsFirstLastFrame).toBe(true)
    // 语义是「关键帧过渡」而非 Seedance 的「严格首尾帧」
    expect(c.firstLastFrameLabel).toBe('关键帧过渡')
    expect(c.supportsVideoRef).toBe(false)
    // 第4刀：官方 reference 模式 audios≤3
    expect(c.supportsAudioRef).toBe(true)
    expect(c.minDuration).toBe(4)
    expect(c.maxDuration).toBe(12)
    expect(c.maxImageRefs).toBe(5)
    expect(c.allowedResolutions).toEqual(['720p'])
    expect(c.allowedAspectRatios).toContain('21:9')
    // 第1刀：单图首帧能力与单图原生模式语义位
    expect(c.supportsFirstFrame).toBe(true)
    expect(c.singleImageNativeMode).toBe('reference')
  })

  it('seedance standard: firstLast, V/A, audio, 4K', () => {
    const c = resolveVideoModelCapabilities('seedance-2.0', SEEDANCE_20_GATEWAYS.standard)
    expect(c.supportsFirstLastFrame).toBe(true)
    expect(c.supportsVideoRef).toBe(true)
    expect(c.supportsGenerateAudio).toBe(true)
    expect(c.allowedResolutions).toContain('4k')
    expect(c.firstLastFrameLabel).toBe('严格首尾帧')
    expect(c.supportsFirstFrame).toBe(true)
    expect(c.singleImageNativeMode).toBe('i2v')
  })

  it('official H3 P1 exposes reference-to-video and Seedance does not', () => {
    const h3 = resolveVideoModelCapabilities('minimax-h3')
    expect(h3.supportsVideoRef).toBe(true)
    expect(h3.supportsAudioRef).toBe(true)
    expect(h3.supportsReferenceToVideo).toBe(true)
    expect(h3.maxImageRefs).toBe(9)
    expect(h3.maxVideoRefs).toBe(3)
    expect(h3.maxAudioRefs).toBe(3)
    expect(h3.supportsFirstFrame).toBe(true)
    expect(h3.singleImageNativeMode).toBe('i2v')

    const seedance = resolveVideoModelCapabilities('seedance-2.0-min')
    expect(seedance.supportsVideoRef).toBe(true)
    // D5.5（第3刀）：上游文档证实 2.0 支持 omni reference（reference_image≤9），错误声明已修正
    expect(seedance.supportsReferenceToVideo).toBe(true)

    const fal = resolveVideoModelCapabilities('h3-max-turbo')
    expect(fal.supportsReferenceToVideo).toBe(false)
    expect(fal.supportsVideoRef).toBe(false)
  })

  it('capabilities hide video/audio refs for fal h3 max', () => {
    const c = resolveVideoModelCapabilities('h3-max-turbo')
    expect(c.supportsVideoRef).toBe(false)
    expect(c.supportsAudioRef).toBe(false)
    expect(c.supportsFirstLastFrame).toBe(true)
    expect(c.supportsKeyframes).toBe(false)
    expect(c.supportsGenerateAudio).toBe(true)
    expect(c.supports4K).toBe(false)
    expect(c.allowedResolutions).toEqual(['480p', '768p'])
    expect(c.minDuration).toBe(5)
    expect(c.firstLastFrameLabel).toBe('严格首尾帧')
    expect(c.keyframesLabel).not.toBe('关键帧过渡')
  })
})

// 2026-12-03：agnes 2.5 原生模式判据（单一真相源，adapter/provider 共同消费）。
// 核心：显式首尾帧优先（fail-closed 不被图数覆盖），其余有图走 reference、无图走 text。
describe('resolveAgnesNativeMode', () => {
  it('无图 → text，modeReason 标注 fallback', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'text_to_video', imageCount: 0 })
    expect(r.nativeMode).toBe('text')
    expect(r.reason).toBe('fallback:text')
  })

  it('单图默认 → reference（不再隐式关键帧）', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'image_to_video', imageCount: 1 })
    expect(r.nativeMode).toBe('reference')
    expect(r.reason).toBe('count:single_image')
  })

  it('两图默认 image_to_video → reference（S4 多图参考，生产缺陷根治点）', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'image_to_video', imageCount: 2 })
    expect(r.nativeMode).toBe('reference')
    expect(r.reason).toBe('count:multi_image')
  })

  it('三图默认 → reference，reason 同为 multi_image', () => {
    expect(resolveAgnesNativeMode({ videoMode: 'image_to_video', imageCount: 3 }).nativeMode).toBe('reference')
    expect(resolveAgnesNativeMode({ videoMode: 'image_to_video', imageCount: 3 }).reason).toBe('count:multi_image')
  })

  it('显式 first_last_frame + 2 图 → keyframe（fail-closed，不被图数覆盖成 reference）', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'first_last_frame', imageCount: 2 })
    expect(r.nativeMode).toBe('keyframe')
    expect(r.reason).toBe('explicit:first_last_frame')
  })

  it('显式 reference_to_video + 2 图 → reference（显式参考不被覆盖成 keyframe）', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'reference_to_video', imageCount: 2 })
    expect(r.nativeMode).toBe('reference')
    expect(r.reason).toBe('explicit:reference_to_video')
  })

  it('显式 first_last_frame 但图数≠2 → keyframe 仍保留意图，reason 标注容量待 UI 拦截', () => {
    const r = resolveAgnesNativeMode({ videoMode: 'first_last_frame', imageCount: 3 })
    expect(r.nativeMode).toBe('keyframe')
    expect(r.reason).toBe('explicit:first_last_frame')
  })
})

// 第1刀：统一选模判据（A.4 五级判据 + fail-closed 能力门）
describe('resolveNativeVideoMode', () => {
  const agnes25 = resolveVideoModelCapabilities('agnes-video-2.5-flash', 'agnes-video-2.5-flash')
  const h3 = resolveVideoModelCapabilities('minimax-h3')
  const seedance = resolveVideoModelCapabilities('seedance-2.0', SEEDANCE_20_GATEWAYS.standard)
  const agnes20 = resolveVideoModelCapabilities('agnes-video-v2.0', 'agnes-video-v2.0')
  const fal = resolveVideoModelCapabilities('h3-max-turbo')

  const base = (c: VideoModelCapabilities) => ({
    capabilities: c,
    counts: { images: 0, videos: 0, audios: 0 },
  })

  describe('L1 显式模式（过能力门，不支持 fail-closed）', () => {
    it('显式 first_last_frame + 支持 → keyframe（agnes）/ first_last（seedance），reason=explicit', () => {
      const a = resolveNativeVideoMode({ ...base(agnes25), explicitMode: 'first_last_frame', counts: { images: 2, videos: 0, audios: 0 } })
      expect(a.nativeMode).toBe('keyframe')
      expect(a.reason).toBe('explicit:first_last_frame')
      expect(a.supported).toBe(true)

      const s = resolveNativeVideoMode({ ...base(seedance), explicitMode: 'first_last_frame', counts: { images: 2, videos: 0, audios: 0 } })
      expect(s.nativeMode).toBe('first_last')
      expect(s.reason).toBe('explicit:first_last_frame')
    })

    it('显式 reference_to_video 但模型无参考能力 → fail-closed（supported:false + 可操作 error）', () => {
      const r = resolveNativeVideoMode({ ...base(agnes20), explicitMode: 'reference_to_video', counts: { images: 2, videos: 0, audios: 0 } })
      expect(r.supported).toBe(false)
      expect(r.error).toMatch(/不支持.*参考|reference/i)
    })

    it('显式 text_to_video → text，reason=explicit:text_to_video', () => {
      const r = resolveNativeVideoMode({ ...base(h3), explicitMode: 'text_to_video' })
      expect(r.nativeMode).toBe('text')
      expect(r.reason).toBe('explicit:text_to_video')
      expect(r.supported).toBe(true)
    })
  })

  describe('L2 role hints（first/last 与 reference 互斥）', () => {
    it('first_frame + last_frame → first_last/keyframe', () => {
      const r = resolveNativeVideoMode({
        ...base(seedance),
        roleHints: { firstFrame: true, lastFrame: true },
        counts: { images: 2, videos: 0, audios: 0 },
      })
      expect(r.nativeMode).toBe('first_last')
      expect(r.reason).toBe('role:first_last_frame')
    })

    it('reference role → reference', () => {
      const r = resolveNativeVideoMode({
        ...base(h3),
        roleHints: { reference: true },
        counts: { images: 2, videos: 0, audios: 0 },
      })
      expect(r.nativeMode).toBe('reference')
      expect(r.reason).toBe('role:reference')
    })

    it('first_frame + reference 同时出现 → conflict，fail-closed', () => {
      const r = resolveNativeVideoMode({
        ...base(h3),
        roleHints: { firstFrame: true, reference: true },
        counts: { images: 2, videos: 0, audios: 0 },
      })
      expect(r.supported).toBe(false)
      expect(r.error).toMatch(/互斥|conflict/i)
    })
  })

  describe('L3 语义 hints', () => {
    it('referenceConsistency → reference（过能力门）', () => {
      const r = resolveNativeVideoMode({
        ...base(h3),
        semanticHints: { referenceConsistency: true },
        counts: { images: 2, videos: 0, audios: 0 },
      })
      expect(r.nativeMode).toBe('reference')
      expect(r.reason).toBe('semantic:reference_consistency')
    })

    it('transition → first_last/first_last', () => {
      const r = resolveNativeVideoMode({
        ...base(seedance),
        semanticHints: { transition: true },
        counts: { images: 2, videos: 0, audios: 0 },
      })
      expect(r.nativeMode).toBe('first_last')
      expect(r.reason).toBe('semantic:transition')
    })

    it('audioReference 但模型无音频参考能力 → fail-closed', () => {
      const r = resolveNativeVideoMode({
        ...base(resolveVideoModelCapabilities('agnes-video-v2.0', 'agnes-video-v2.0')),
        semanticHints: { audioReference: true },
        counts: { images: 1, videos: 0, audios: 1 },
      })
      expect(r.supported).toBe(false)
      expect(r.error).toMatch(/音频|audio/i)
    })
  })

  describe('L4 数量兜底', () => {
    it('0 媒体 → text，reason=count:empty', () => {
      const r = resolveNativeVideoMode({ ...base(h3) })
      expect(r.nativeMode).toBe('text')
      expect(r.reason).toBe('count:empty')
    })

    it('单图：agnes2.5 → reference（singleImageNativeMode），h3 → i2v', () => {
      const a = resolveNativeVideoMode({ ...base(agnes25), counts: { images: 1, videos: 0, audios: 0 } })
      expect(a.nativeMode).toBe('reference')
      expect(a.reason).toBe('count:single_image')

      const h = resolveNativeVideoMode({ ...base(h3), counts: { images: 1, videos: 0, audios: 0 } })
      expect(h.nativeMode).toBe('i2v')
      expect(h.reason).toBe('count:single_image')
    })

    it('2 图默认 → reference', () => {
      const r = resolveNativeVideoMode({ ...base(h3), counts: { images: 2, videos: 0, audios: 0 } })
      expect(r.nativeMode).toBe('reference')
      expect(r.reason).toBe('count:multi_image')
    })

    it('有视频 + 支持视频参考 → reference', () => {
      const r = resolveNativeVideoMode({ ...base(h3), counts: { images: 1, videos: 1, audios: 0 } })
      expect(r.nativeMode).toBe('reference')
    })
  })

  describe('agnes 委托一致性（单一真相源，不重复造）', () => {
    const agnesCases = [
      { videoMode: 'text_to_video' as const, imageCount: 0 },
      { videoMode: 'image_to_video' as const, imageCount: 1 },
      { videoMode: 'image_to_video' as const, imageCount: 2 },
      { videoMode: 'first_last_frame' as const, imageCount: 2 },
      { videoMode: 'reference_to_video' as const, imageCount: 2 },
    ]
    it.each(agnesCases)('$videoMode + $imageCount 图 → 与 resolveAgnesNativeMode 同结果', (input) => {
      const delegated = resolveAgnesNativeMode(input)
      const unified = resolveNativeVideoMode({
        ...base(agnes25),
        explicitMode: input.videoMode,
        counts: { images: input.imageCount, videos: 0, audios: 0 },
      })
      expect(unified.nativeMode).toBe(delegated.nativeMode)
      expect(unified.reason).toBe(delegated.reason)
    })
  })

  it('fal h3 max 显式 reference_to_video → fail-closed，不静默降级到 keyframes', () => {
    const r = resolveNativeVideoMode({
      ...base(fal),
      explicitMode: 'reference_to_video',
      counts: { images: 2, videos: 0, audios: 0 },
    })
    expect(r.supported).toBe(false)
  })
})

describe('seedance-2.5 任务接入（第3刀）', () => {
  it('seedance-2.5: 容量 30/10/10、4K/30s、taskTypes 四值、draft 支持', () => {
    const c = resolveVideoModelCapabilities('seedance-2.5', 'seedance-2.5')
    expect(c.maxImageRefs).toBe(30)
    expect(c.maxVideoRefs).toBe(10)
    expect(c.maxAudioRefs).toBe(10)
    expect(c.maxDuration).toBe(30)
    expect(c.allowedResolutions).toContain('4k')
    expect(c.supportedTaskTypes).toEqual(['auto', 'reference', 'edit', 'extend'])
    expect(c.supportsDraftPreview).toBe(true)
    expect(c.supportsFirstFrame).toBe(true)
    expect(c.supportsFirstLastFrame).toBe(true)
    expect(c.supportsReferenceToVideo).toBe(true)
    expect(c.singleImageNativeMode).toBe('i2v')
  })

  it('seedance-2.5-flash: 仅 480p/720p，参考上限 10图/5视频/5音频（2026-12-07 对齐 APIMart 契约），taskTypes 四值', () => {
    const c = resolveVideoModelCapabilities('seedance-2.5-flash', 'seedance-2-5-flash')
    expect(c.allowedResolutions).toEqual(['480p', '720p'])
    expect(c.allowedResolutions).not.toContain('4k')
    expect(c.allowedResolutions).not.toContain('1080p')
    expect(c.supportedTaskTypes).toEqual(['auto', 'reference', 'edit', 'extend'])
    expect(c.maxImageRefs).toBe(10)
    expect(c.maxVideoRefs).toBe(5)
    expect(c.maxAudioRefs).toBe(5)
  })

  it('seedance-2.0 家族 supportsReferenceToVideo=true（D5.5 上游文档修正）', () => {
    for (const [mk, gw] of [
      ['seedance-2.0', SEEDANCE_20_GATEWAYS.standard],
      ['seedance-2.0-min', SEEDANCE_20_GATEWAYS.mini],
      ['seedance-2.0-fast', SEEDANCE_20_GATEWAYS.fast],
      ['seedance-2.0-face', SEEDANCE_20_GATEWAYS.face],
    ] as const) {
      const c = resolveVideoModelCapabilities(mk, gw)
      expect(c.supportsReferenceToVideo).toBe(true)
      // 2.0 无任务类型与 draft 能力（fail-closed 门）
      expect(c.supportedTaskTypes ?? []).toEqual([])
      expect(c.supportsDraftPreview).toBe(false)
    }
  })

  it('fal h3 max / agnes-2.0 无 taskTypes 与 draft', () => {
    expect(resolveVideoModelCapabilities('h3-max-turbo').supportedTaskTypes ?? []).toEqual([])
    expect(resolveVideoModelCapabilities('h3-max-turbo').supportsDraftPreview).toBe(false)
    expect(resolveVideoModelCapabilities('agnes-video-v2.0').supportedTaskTypes ?? []).toEqual([])
  })
})

describe('resolveNativeVideoMode taskType 分派（edit/extend）', () => {
  const seedance25 = resolveVideoModelCapabilities('seedance-2.5', 'doubao-seedance-2.5')
  const seedance20 = resolveVideoModelCapabilities('seedance-2.0', SEEDANCE_20_GATEWAYS.standard)
  const base25 = { capabilities: seedance25, counts: { images: 0, videos: 1, audios: 0 } }

  it('seedance-2.5 + taskType=edit → nativeMode=edit/task:edit', () => {
    const r = resolveNativeVideoMode({ ...base25, taskType: 'edit' })
    expect(r.supported).toBe(true)
    expect(r.nativeMode).toBe('edit')
    expect(r.reason).toBe('task:edit')
  })

  it('seedance-2.5 + taskType=extend → nativeMode=extend/task:extend', () => {
    const r = resolveNativeVideoMode({ ...base25, taskType: 'extend' })
    expect(r.supported).toBe(true)
    expect(r.nativeMode).toBe('extend')
    expect(r.reason).toBe('task:extend')
  })

  it('seedance-2.5 + taskType=reference → reference', () => {
    const r = resolveNativeVideoMode({ ...base25, taskType: 'reference' })
    expect(r.supported).toBe(true)
    expect(r.nativeMode).toBe('reference')
  })

  it('seedance-2.0 + taskType=edit → fail-closed（无 supportedTaskTypes）', () => {
    const r = resolveNativeVideoMode({
      capabilities: seedance20,
      counts: { images: 0, videos: 1, audios: 0 },
      taskType: 'edit',
    })
    expect(r.supported).toBe(false)
    expect(r.error).toContain('不支持')
  })

  it('H3 + taskType=edit → fail-closed', () => {
    const h3 = resolveVideoModelCapabilities('minimax-h3', 'minimax-h3')
    const r = resolveNativeVideoMode({
      capabilities: h3,
      counts: { images: 0, videos: 1, audios: 0 },
      taskType: 'edit',
    })
    expect(r.supported).toBe(false)
  })

  it('D5.5：seedance-2.0 显式 reference_to_video → 放行 reference', () => {
    const r = resolveNativeVideoMode({
      capabilities: seedance20,
      explicitMode: 'reference_to_video',
      counts: { images: 2, videos: 0, audios: 0 },
    })
    expect(r.supported).toBe(true)
    expect(r.nativeMode).toBe('reference')
    expect(r.reason).toBe('explicit:reference_to_video')
  })

  it('D5.5：seedance-2.0 2 图 image_to_video count 兜底 → reference（对齐 agnes 多图语义）', () => {
    const r = resolveNativeVideoMode({
      capabilities: seedance20,
      counts: { images: 2, videos: 0, audios: 0 },
    })
    expect(r.supported).toBe(true)
    expect(r.nativeMode).toBe('reference')
    expect(r.reason).toBe('count:multi_image')
  })
})

describe('第4刀：Agnes 参考媒体扩展（capabilities 联动）', () => {
  it('flash：supportsAudioRef 变 true，supportsVideoRef 仍 false', () => {
    const c = resolveVideoModelCapabilities('agnes-video-2.5-flash', 'agnes-video-2.5-flash')
    expect(c.supportsAudioRef).toBe(true)
    expect(c.supportsVideoRef).toBe(false)
    expect(c.maxAudioRefs).toBe(3)
  })

  it('非Flash：supportsVideoRef + supportsAudioRef 变 true', () => {
    const c = resolveVideoModelCapabilities('agnes-video-2.5', 'agnes-video-2.5')
    expect(c.supportsVideoRef).toBe(true)
    expect(c.supportsAudioRef).toBe(true)
  })
})
