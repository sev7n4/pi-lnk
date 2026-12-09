import { describe, expect, it } from 'vitest'
import { isVideoTimelineRenderEnabled, VIDEO_TIMELINE_RENDER_ENV } from './videoTimelineRenderCapability'

/**
 * 渲染能力开关口径锁（spec 2026-12-09-video-export-runtime-capability-design §5.1/§7）。
 *
 * ⭐ 本文件锁的是**口径**，不是当前生产值：
 * 「后端开、前端关」的假失败正是口径漂移导致的，故必须钉死「只认字面量 'true'」。
 */
describe('isVideoTimelineRenderEnabled（渲染能力开关单一口径）', () => {
  it("只认字面量 'true' ⇒ 其余一律未启用", () => {
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: 'true' })).toBe(true)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: 'false' })).toBe(false)
    // ⚠️ 不得顺手放宽成宽松布尔解析（会造出反向的「后端关、前端开」假失败）
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: '1' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: 'TRUE' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: 'True' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: ' true' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: 'true ' })).toBe(false)
    expect(isVideoTimelineRenderEnabled({ [VIDEO_TIMELINE_RENDER_ENV]: '' })).toBe(false)
  })

  it('缺变量 ⇒ 未启用（fail-closed）', () => {
    expect(isVideoTimelineRenderEnabled({})).toBe(false)
  })

  it('环境变量名固定为 VIDEO_TIMELINE_RENDER_ENABLED（改名须同步三处消费方）', () => {
    expect(VIDEO_TIMELINE_RENDER_ENV).toBe('VIDEO_TIMELINE_RENDER_ENABLED')
  })
})
