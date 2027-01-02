import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

/**
 * P1 视频生成成功自动抽首帧（spec 2027-01-02-project-cover-frame-pipeline-design §4.1.1 / F-1 / F-2）。
 *
 * 判据打在真实漏斗 `waitVideoGeneration`，不重写生产逻辑：
 * - 成功终态以 mode='first' 调 VideoFrameCaptureService.capture；
 * - 失败/无 url 零调用；capture 抛错不改变主流程返回值。
 */
function build(waitResult: unknown, frameCapture?: { capture: ReturnType<typeof vi.fn> }) {
  const wait = vi.fn(async () => waitResult)
  const svc = new AgentCanvasToolsService(
    {} as never,
    {} as never,
    {} as never,
    { wait } as never,
    {} as never,
    {} as never,
    {} as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    frameCapture as never,
  )
  return { svc, wait }
}

const input = {
  sessionId: 's1',
  userId: 'u1',
  nodeId: 'video-1',
  generationRecordId: 'g1',
}

describe('waitVideoGeneration · 视频成功自动抽首帧（F-1 / F-2）', () => {
  it('F-1 成功且有 url ⇒ 以 mode=first 调 frameCapture.capture，入参逐字段一致', async () => {
    let resolveCapture!: () => void
    const done = new Promise<void>((r) => { resolveCapture = r })
    const capture = vi.fn(async () => { resolveCapture() })
    const { svc } = build({ status: 'completed', url: 'https://x/v.mp4', actions: [] }, { capture })

    const result = await svc.waitVideoGeneration(input)
    await done

    expect(result.status).toBe('completed')
    expect(capture).toHaveBeenCalledTimes(1)
    expect(capture).toHaveBeenCalledWith({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'video-1',
      mode: 'first',
    })
  })

  it('F-2 失败终态或无 url ⇒ capture 零调用', async () => {
    const capture = vi.fn(async () => undefined)
    const { svc } = build({ status: 'error', actions: [] }, { capture })
    const a = await svc.waitVideoGeneration(input)
    const { svc: svc2 } = build({ status: 'completed', actions: [] }, { capture })
    const b = await svc2.waitVideoGeneration(input)
    await Promise.resolve()
    await Promise.resolve()

    expect(a.status).toBe('error')
    expect(b.status).toBe('completed')
    expect(capture).not.toHaveBeenCalled()
  })

  it('F-2 capture 抛错 ⇒ fail-soft，主流程仍返回原成功结果', async () => {
    let called!: () => void
    const done = new Promise<void>((r) => { called = r })
    const capture = vi.fn(async () => { called(); throw new Error('ffmpeg failed') })
    const { svc } = build({ status: 'completed', url: 'https://x/v.mp4', actions: [] }, { capture })

    const result = await svc.waitVideoGeneration(input)
    await done

    expect(result.status).toBe('completed')
    expect(result.url).toBe('https://x/v.mp4')
    expect(capture).toHaveBeenCalledTimes(1)
  })
})
