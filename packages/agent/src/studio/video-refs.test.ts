import { describe, expect, it } from 'vitest'
import { buildVideoReferenceBundle, inferVideoScenario } from './video-refs'
import { deriveFrameAuthority } from './video-refs'
import { parseMaterialMeta } from '@lnkpi/shared'

describe('buildVideoReferenceBundle', () => {
  it('merges referenceImageUrl as I1 when refs empty', () => {
    const b = buildVideoReferenceBundle([], 'https://cdn/a.png')
    expect(b.images).toEqual([{ refKey: 'I1', url: 'https://cdn/a.png', label: '参考图' }])
    expect(inferVideoScenario(b, 'image_to_video')).toBe('S2')
  })

  it('detects S6 when video refs present', () => {
    const b = buildVideoReferenceBundle([
      { refKey: 'I1', mediaType: 'image', url: 'https://cdn/i.png' },
      { refKey: 'V1', mediaType: 'video', url: 'https://cdn/v.mp4' },
    ])
    expect(inferVideoScenario(b)).toBe('S6')
  })

  it('detects S5 first_last with two images and mode', () => {
    const b = buildVideoReferenceBundle([
      { refKey: 'I1', mediaType: 'image', url: 'https://cdn/1.png' },
      { refKey: 'I2', mediaType: 'image', url: 'https://cdn/2.png' },
    ])
    expect(inferVideoScenario(b, 'first_last_frame')).toBe('S5')
  })
})

describe('deriveFrameAuthority（P2 authority 生产者：只消费 adapter 帧角色赋值事实）', () => {
  it("frameRoles='first_last' ⇒ firstFrame+lastFrame 均 primary", () => {
    expect(deriveFrameAuthority('first_last')).toEqual({
      firstFrame: { level: 'primary' },
      lastFrame: { level: 'primary' },
    })
  })

  it("frameRoles='first' ⇒ 仅 firstFrame primary", () => {
    expect(deriveFrameAuthority('first')).toEqual({ firstFrame: { level: 'primary' } })
  })

  it('未赋帧角色（undefined / 未知串）⇒ undefined（禁造数）', () => {
    expect(deriveFrameAuthority(undefined)).toBeUndefined()
    expect(deriveFrameAuthority('none')).toBeUndefined()
    expect(deriveFrameAuthority('first_last_frame')).toBeUndefined()
    expect(deriveFrameAuthority('')).toBeUndefined()
  })

  it('派生结果必须过 D-1 schema（parseMaterialMeta 往返），未知维度/非法 level 不可能产出', () => {
    for (const roles of ['first_last', 'first'] as const) {
      const a = deriveFrameAuthority(roles)
      expect(a).toBeDefined()
      const r = parseMaterialMeta(JSON.stringify({ authority: a, model: 'x', chargedPoints: 1 }))
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.value.authority).toEqual(a)
    }
  })
})
