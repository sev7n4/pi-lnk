import { describe, expect, it, vi } from 'vitest'
import { captureVideoFrame, parseTimecodeInput } from './useVideoFrameCapture'

const postSpy = vi.fn()
vi.mock('@/services/api', () => ({ api: { post: (...a: unknown[]) => postSpy(...a) } }))

describe('useVideoFrameCapture（浏览器端点契约）', () => {
  it('时间码 mm:ss.ff 解析严格，拒绝非法格式', () => {
    expect(parseTimecodeInput('00:02.40')).toBe(2.4)
    expect(parseTimecodeInput('01:05.04')).toBe(65.04)
    expect(parseTimecodeInput('00:02.4')).toBe(2.4)
    for (const bad of ['2.4', '00:60.00', '00:02.400', 'abc', '']) {
      expect(parseTimecodeInput(bad)).toBeNull()
    }
  })

  it('请求只带 mode/时刻/节点 id，成功回读服务端事实', async () => {
    postSpy.mockResolvedValueOnce({
      data: { ok: true, nodeId: 'vf_1', title: '镜头1 · 尾帧', atSec: 2.96, frameIndex: 74, frameRateEstimated: false, deduped: false, width: 320, height: 180 },
    })
    const res = await captureVideoFrame({ sessionId: 's1', nodeId: 'v1', mode: 'last', playheadSec: 0.6 })
    expect(postSpy.mock.calls[0]![0]).toBe('/video-timeline/capture-frame')
    expect(res.ok).toBe(true)
    expect(res.result?.frameIndex).toBe(74)
  })

  it('能力位关闭 503 ⇒ 具体错误，不假报成功', async () => {
    postSpy.mockRejectedValueOnce({ response: { status: 503, data: { message: '视频帧截取能力未启用' } } })
    const res = await captureVideoFrame({ sessionId: 's1', nodeId: 'v1', mode: 'first' })
    expect(res).toEqual({ ok: false, error: '视频帧截取能力未启用' })
  })
})
