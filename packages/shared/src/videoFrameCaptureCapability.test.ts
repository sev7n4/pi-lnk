import { describe, expect, it } from 'vitest'
import { isVideoFrameCaptureEnabled, VIDEO_FRAME_CAPTURE_ENV } from './videoFrameCaptureCapability'
import { isVideoTimelineRenderEnabled } from './videoTimelineRenderCapability'

describe('isVideoFrameCaptureEnabled（独立能力位，fail-closed）', () => {
  it("只认字面量 'true'", () => {
    expect(isVideoFrameCaptureEnabled({ [VIDEO_FRAME_CAPTURE_ENV]: 'true' })).toBe(true)
    for (const raw of ['false', '1', 'TRUE', ' true', 'true ', '', undefined]) {
      expect(isVideoFrameCaptureEnabled({ [VIDEO_FRAME_CAPTURE_ENV]: raw })).toBe(false)
    }
    expect(isVideoFrameCaptureEnabled({})).toBe(false)
  })

  it('与 VIDEO_TIMELINE_RENDER_ENABLED 完全独立', () => {
    expect(isVideoFrameCaptureEnabled({ VIDEO_TIMELINE_RENDER_ENABLED: 'true' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_FRAME_CAPTURE_ENV]: 'true' })).toBe(false)
    expect(
      isVideoFrameCaptureEnabled({ VIDEO_TIMELINE_RENDER_ENABLED: 'false', [VIDEO_FRAME_CAPTURE_ENV]: 'true' }),
    ).toBe(true)
  })
})
