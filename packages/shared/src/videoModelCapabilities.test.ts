/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { resolveVideoModelCapabilities } from './videoModelCapabilities'
import { resolveAgnesNativeMode, SEEDANCE_20_GATEWAYS } from './videoModelProfiles'

describe('resolveVideoModelCapabilities', () => {
  it('agnes-video: keyframes yes, firstLast strict no, no V/A/audio', () => {
    const c = resolveVideoModelCapabilities('agnes-video-v2.0', 'agnes-video-v2.0')
    expect(c.supportsKeyframes).toBe(true)
    expect(c.supportsFirstLastFrame).toBe(false)
    expect(c.supportsVideoRef).toBe(false)
    expect(c.supportsAudioRef).toBe(false)
    expect(c.supportsGenerateAudio).toBe(false)
    expect(c.firstLastFrameLabel).toBe('关键帧过渡')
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
    expect(c.supportsAudioRef).toBe(false)
    expect(c.minDuration).toBe(4)
    expect(c.maxDuration).toBe(12)
    expect(c.maxImageRefs).toBe(5)
    expect(c.allowedResolutions).toEqual(['720p'])
    expect(c.allowedAspectRatios).toContain('21:9')
  })

  it('seedance standard: firstLast, V/A, audio, 4K', () => {
    const c = resolveVideoModelCapabilities('seedance-2.0', SEEDANCE_20_GATEWAYS.standard)
    expect(c.supportsFirstLastFrame).toBe(true)
    expect(c.supportsVideoRef).toBe(true)
    expect(c.supportsGenerateAudio).toBe(true)
    expect(c.allowedResolutions).toContain('4k')
    expect(c.firstLastFrameLabel).toBe('严格首尾帧')
  })

  it('official H3 P1 exposes reference-to-video and Seedance does not', () => {
    const h3 = resolveVideoModelCapabilities('minimax-h3')
    expect(h3.supportsVideoRef).toBe(true)
    expect(h3.supportsAudioRef).toBe(true)
    expect(h3.supportsReferenceToVideo).toBe(true)
    expect(h3.maxImageRefs).toBe(9)
    expect(h3.maxVideoRefs).toBe(3)
    expect(h3.maxAudioRefs).toBe(3)

    const seedance = resolveVideoModelCapabilities('seedance-2.0-min')
    expect(seedance.supportsVideoRef).toBe(true)
    expect(seedance.supportsReferenceToVideo).toBe(false)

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
