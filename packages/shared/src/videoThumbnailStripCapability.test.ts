import { describe, expect, it } from 'vitest'
import { isVideoThumbnailStripEnabled, VIDEO_THUMBNAIL_STRIP_ENV } from './videoThumbnailStripCapability'
import { isVideoFrameCaptureEnabled } from './videoFrameCaptureCapability'
import { isVideoTimelineRenderEnabled } from './videoTimelineRenderCapability'

describe('isVideoThumbnailStripEnabled（独立能力位，fail-closed）', () => {
  it("只认字面量 'true'", () => {
    expect(isVideoThumbnailStripEnabled({ [VIDEO_THUMBNAIL_STRIP_ENV]: 'true' })).toBe(true)
    for (const raw of ['false', '1', 'TRUE', ' true', 'true ', '', undefined]) {
      expect(isVideoThumbnailStripEnabled({ [VIDEO_THUMBNAIL_STRIP_ENV]: raw })).toBe(false)
    }
    expect(isVideoThumbnailStripEnabled({})).toBe(false)
  })

  it('与 render / frameCapture 能力位完全独立（互不串联）', () => {
    expect(isVideoThumbnailStripEnabled({ VIDEO_TIMELINE_RENDER_ENABLED: 'true' })).toBe(false)
    expect(isVideoThumbnailStripEnabled({ VIDEO_FRAME_CAPTURE_ENABLED: 'true' })).toBe(false)
    expect(isVideoFrameCaptureEnabled({ VIDEO_THUMBNAIL_STRIP_ENABLED: 'true' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ VIDEO_THUMBNAIL_STRIP_ENABLED: 'true' })).toBe(false)
  })
})
