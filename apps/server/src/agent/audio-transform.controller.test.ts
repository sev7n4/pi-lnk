import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { AudioTransformController } from './audio-transform.controller'

/**
 * 用户态变换控制器接线：userId 只取 `req.user.sub`（body 注入的 userId 不得穿透），
 * 且不包络 `{code,data}`（web axios 不解包，直接读 `{anchorNodeId,status}`）。
 */
describe('AudioTransformController', () => {
  it('start 转发 DTO 参数并以 req.user.sub 为 userId', async () => {
    const startUserAudioTransform = vi.fn().mockResolvedValue({
      anchorNodeId: 'audio-1-1',
      status: 'generating',
    })
    const controller = new AudioTransformController({
      startUserAudioTransform,
    } as unknown as ConstructorParameters<typeof AudioTransformController>[0])
    const req = { user: { sub: 'u-real', phone: '13800000000' } } as never
    const res = await controller.start(req, {
      sessionId: 's1',
      sourceNodeId: 'src-v',
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      includeVideo: true,
      // 企图注入他人 userId：控制器不得读它
      userId: 'u-evil',
    } as never)
    expect(res).toEqual({ anchorNodeId: 'audio-1-1', status: 'generating' })
    expect(startUserAudioTransform).toHaveBeenCalledWith({
      sessionId: 's1',
      userId: 'u-real',
      sourceNodeId: 'src-v',
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      includeVideo: true,
    })
  })
})
