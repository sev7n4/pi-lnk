import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasData } from '@lnkpi/shared'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

/**
 * P1-①（2026-12-31）：upload_media_to_canvas 导入外链后由服务端转存进平台存储并回写节点 URL。
 * 判据 D-7：转存调用参数 / 返回 URL 回填 / fail-open 保留原外链 / 非外链不触发转存。
 */
describe('uploadMediaToCanvas · 外链转存（P1-①，2026-12-31）', () => {
  let canvas: CanvasData
  let sessionFindUnique: ReturnType<typeof vi.fn>
  let sessionUpdate: ReturnType<typeof vi.fn>
  let persistRemote: ReturnType<typeof vi.fn>
  let svc: AgentCanvasToolsService

  beforeEach(() => {
    canvas = { nodes: [], edges: [] }
    sessionFindUnique = vi.fn(async () => ({
      id: 's1',
      userId: 'u1',
      canvasData: JSON.stringify(canvas),
      stagedActions: null,
      stagedAt: null,
    }))
    sessionUpdate = vi.fn(async ({ data }: { data: { canvasData?: string } }) => {
      if (data.canvasData) canvas = JSON.parse(data.canvasData) as CanvasData
      return { id: 's1', canvasData: data.canvasData }
    })
    persistRemote = vi.fn()
    const prisma = {
      session: { findUnique: sessionFindUnique, update: sessionUpdate },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
    }
    svc = new AgentCanvasToolsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { persistRemote } as never,
      {} as never,
      {} as never,
    )
  })

  it('外链 → add_node 落库后调用 persistRemote（replaceNodeUrl:true），返回转存后 URL 并回填 actions', async () => {
    persistRemote.mockResolvedValue({
      persistedUrl: '/api/uploads/u1/persisted.png',
      assetId: 'a1',
      storageTier: 'persisted',
    })

    const res = await svc.uploadMediaToCanvas({
      sessionId: 's1',
      userId: 'u1',
      mediaType: 'image',
      url: 'https://hima.auto/dam/hima-site/cn/zunjie/v800/images/hero/huawei-zunjie-v800-kv.jpg',
      title: '尊界 V800 三视图',
    })

    expect(persistRemote).toHaveBeenCalledTimes(1)
    expect(persistRemote).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        url: 'https://hima.auto/dam/hima-site/cn/zunjie/v800/images/hero/huawei-zunjie-v800-kv.jpg',
        kind: 'image',
        label: '尊界 V800 三视图',
        sessionId: 's1',
        sourceNodeId: res.nodeId,
        replaceNodeUrl: true,
      }),
    )
    expect(res.url).toBe('/api/uploads/u1/persisted.png')
    expect(res.persisted).toBe(true)
    expect((res.actions[0]?.payload.data as Record<string, unknown>).url).toBe(
      '/api/uploads/u1/persisted.png',
    )
    // 先 add_node 落库（persistRemote 的属主校验要求 URL 已在画布中）再转存
    expect(canvas.nodes.find((n) => n.id === res.nodeId)).toBeTruthy()
    expect(sessionUpdate).toHaveBeenCalledTimes(1)
  })

  it('persistRemote 抛错 → fail-open：节点保留原外链、照常返回不抛', async () => {
    persistRemote.mockRejectedValue(new Error('存储未启用'))

    const res = await svc.uploadMediaToCanvas({
      sessionId: 's1',
      userId: 'u1',
      mediaType: 'image',
      url: 'https://hima.auto/dam/x.jpg',
    })

    expect(res.persisted).toBe(false)
    expect(res.url).toBe('https://hima.auto/dam/x.jpg')
    expect((res.actions[0]?.payload.data as Record<string, unknown>).url).toBe(
      'https://hima.auto/dam/x.jpg',
    )
    expect(canvas.nodes).toHaveLength(1)
  })

  it('非外链（uploads 路径 / data URL）不触发转存', async () => {
    for (const url of ['/api/uploads/u1/a.png', 'data:image/png;base64,abc']) {
      const res = await svc.uploadMediaToCanvas({
        sessionId: 's1',
        userId: 'u1',
        mediaType: 'image',
        url,
      })
      expect(res.persisted).toBe(false)
      expect(res.url).toBe(url)
    }
    expect(persistRemote).not.toHaveBeenCalled()
  })
})
