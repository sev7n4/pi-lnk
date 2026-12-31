import { describe, expect, it } from 'vitest'
import {
  DEFAULT_FRAME_FPS,
  formatTimecode,
  frameNodeTitle,
  planFrameCapture,
  type FrameCaptureInput,
} from './videoFrameCapture'

const GOLDEN = { sourceDurationSec: 3, sourceFps: 25 }
const CLIP = { sourceInSec: 1, sourceOutSec: 2.5, timelineStartSec: 0, type: 'video' as const }

function plan(overrides: Partial<FrameCaptureInput>): ReturnType<typeof planFrameCapture> {
  return planFrameCapture({ ...GOLDEN, mode: 'first', ...overrides })
}

describe('planFrameCapture（帧时刻解析单一真相源，spec §6.2 golden）', () => {
  it('首帧 = 0（无 clip），尾帧 = 第 74 帧 2.96s（不是 EOF 3.00）', () => {
    expect(plan({ mode: 'first' })).toEqual({
      ok: true, atSec: 0, frameIndex: 0, frameDurationSec: 0.04, frameRateEstimated: false,
    })
    const last = plan({ mode: 'last' })
    expect(last).toEqual({
      ok: true, atSec: 2.96, frameIndex: 74, frameDurationSec: 0.04, frameRateEstimated: false,
    })
    expect(last.ok && last.atSec).not.toBe(3)
  })

  it('首帧/尾帧尊重裁剪入点出点（入点 ≠ 0）', () => {
    expect(plan({ mode: 'first', clip: CLIP })).toMatchObject({ ok: true, frameIndex: 25, atSec: 1 })
    expect(plan({ mode: 'last', clip: CLIP })).toMatchObject({ ok: true, frameIndex: 61, atSec: 2.44 })
  })

  it('mode=at 精确量化且幂等（含浮点边界 2.96）', () => {
    expect(plan({ mode: 'at', atSec: 2.96 })).toMatchObject({ ok: true, frameIndex: 74, atSec: 2.96 })
    expect(plan({ mode: 'at', atSec: 2.9600001 })).toEqual(plan({ mode: 'at', atSec: 2.96 }))
    expect(plan({ mode: 'at', atSec: NaN })).toEqual({ ok: false, error: 'invalid_at_sec' })
    expect(plan({ mode: 'at', atSec: 3.0 })).toEqual({ ok: false, error: 'invalid_at_sec' })
    expect(plan({ mode: 'at', atSec: -0.1 })).toEqual({ ok: false, error: 'invalid_at_sec' })
  })

  it('mode=current scope=source 与 scope=timeline 结果一致', () => {
    const visualClips = [
      { ...CLIP, nodeId: 'v1', timelineEndSec: 1.5 },
      { nodeId: 'img1', type: 'image' as const, sourceInSec: 0, sourceOutSec: 1, timelineStartSec: 1.5, timelineEndSec: 2.5 },
    ]
    const source = plan({ mode: 'current', scope: 'source', clip: CLIP, playheadSec: 0.6 })
    const timeline = plan({ mode: 'current', scope: 'timeline', visualClips, playheadSec: 0.6 })
    expect(source).toEqual(timeline)
    expect(source).toMatchObject({ ok: true, frameIndex: 40, atSec: 1.6 })
  })

  it('播放头落在图片或空隙 ⇒ playhead_not_on_video（不返回最近片段）', () => {
    const visualClips = [
      { ...CLIP, nodeId: 'v1', timelineEndSec: 1.5 },
      { nodeId: 'img1', type: 'image' as const, sourceInSec: 0, sourceOutSec: 1, timelineStartSec: 1.5, timelineEndSec: 2.5 },
    ]
    expect(plan({ mode: 'current', scope: 'timeline', visualClips, playheadSec: 1.8 }))
      .toEqual({ ok: false, error: 'playhead_not_on_video' })
    expect(plan({ mode: 'current', scope: 'timeline', visualClips, playheadSec: 9 }))
      .toEqual({ ok: false, error: 'playhead_not_on_video' })
    expect(plan({ mode: 'current', scope: 'source', clip: CLIP }))
      .toEqual({ ok: false, error: 'missing_playhead' })
  })

  it('fps 缺失或非法 ⇒ frameRateEstimated=true 且用 1/25', () => {
    const p = planFrameCapture({ mode: 'last', sourceDurationSec: 3 })
    expect(p).toEqual({
      ok: true, atSec: 2.96, frameIndex: 74, frameDurationSec: 1 / DEFAULT_FRAME_FPS, frameRateEstimated: true,
    })
    expect(planFrameCapture({ mode: 'first', sourceDurationSec: 3, sourceFps: 0 }))
      .toMatchObject({ ok: true, frameRateEstimated: true })
    expect(planFrameCapture({ mode: 'first', sourceDurationSec: 3, sourceFps: 30 }))
      .toMatchObject({ ok: true, frameDurationSec: 1 / 30, frameRateEstimated: false })
  })

  it('非法时长/裁剪 ⇒ invalid_source_duration / clip_out_of_range', () => {
    expect(planFrameCapture({ mode: 'first', sourceDurationSec: 0 }))
      .toEqual({ ok: false, error: 'invalid_source_duration' })
    expect(planFrameCapture({ mode: 'first', sourceDurationSec: NaN }))
      .toEqual({ ok: false, error: 'invalid_source_duration' })
    expect(plan({ mode: 'current', scope: 'source', clip: CLIP, playheadSec: 5 }))
      .toEqual({ ok: false, error: 'clip_out_of_range' })
  })
})

describe('frameNodeTitle / formatTimecode', () => {
  it('三模式标题与时间码格式', () => {
    expect(frameNodeTitle('镜头 A', 'first', 0)).toBe('镜头 A · 首帧')
    expect(frameNodeTitle('镜头 A', 'last', 2.96)).toBe('镜头 A · 尾帧')
    expect(frameNodeTitle('镜头 A', 'current', 3.2)).toBe('镜头 A · 00:03.20 帧')
    expect(formatTimecode(65.04)).toBe('01:05.04')
  })

  it('长标题截断后总长 ≤48 字', () => {
    const title = frameNodeTitle('非常长的标题'.repeat(20), 'at', 1)
    expect([...title].length).toBeLessThanOrEqual(48)
    expect(title.endsWith('· 00:01.00 帧')).toBe(true)
  })
})
