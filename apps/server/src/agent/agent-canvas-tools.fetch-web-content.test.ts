import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasData } from '@lnkpi/shared'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

const MEDIA_SNAPSHOT = {
  probe: false as const,
  assetId: 'asset-1',
  kind: 'video' as const,
  title: '测试视频',
  platform: 'bilibili',
  sourceUrl: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
  url: '/api/uploads/u1/clip.mp4',
  contentType: 'video/mp4',
  sizeBytes: 1234,
  durationSec: 185,
}

const TEXT_SNAPSHOT = {
  probe: false as const,
  assetId: 'asset-2',
  kind: 'text' as const,
  title: '测试小说',
  author: '作者甲',
  platform: 'fanqie',
  sourceUrl: 'https://fanqienovel.com/page/7373660003258862617',
  url: 'https://cdn.example/users/u1/assets/2027/book.md',
  contentType: 'text/markdown',
  sizeBytes: 2048,
  charCount: 12345,
  chapterCount: 0,
  format: 'markdown' as const,
  note: '仅书籍信息与目录',
}

/** 端点语义（规格 2027-01-01 §10.1）：add_to_canvas 调/不调、probe 不建节点、错误码透传。 */
describe('AgentCanvasToolsService.fetchWebContent / webTrending', () => {
  let canvas: CanvasData
  let sessionUpdate: ReturnType<typeof vi.fn>
  let webContentFetch: ReturnType<typeof vi.fn>
  let trending: ReturnType<typeof vi.fn>
  let persistRemote: ReturnType<typeof vi.fn>
  let svc: AgentCanvasToolsService
  let svcNoWebContent: AgentCanvasToolsService

  function buildService(withWebContent: boolean): AgentCanvasToolsService {
    const sessionFindUnique = vi.fn(async () => ({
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
    const prisma = {
      session: { findUnique: sessionFindUnique, update: sessionUpdate },
      userAiPreferences: { findUnique: vi.fn(async () => null) },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
    }
    return new AgentCanvasToolsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      { persistRemote } as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      withWebContent ? ({ fetchWebContent: webContentFetch } as never) : undefined,
      withWebContent ? ({ trending } as never) : undefined,
    )
  }

  beforeEach(() => {
    canvas = { nodes: [], edges: [] }
    persistRemote = vi.fn()
    webContentFetch = vi.fn()
    trending = vi.fn(async () => ({
      window: 'week',
      items: [],
      sourcesUsed: ['bilibili.popular'],
      degraded: [],
    }))
    svc = buildService(true)
    svcNoWebContent = buildService(false)
  })

  it('addToCanvas 缺省/false：返回成功快照但不建节点（session.update 不被调用）', async () => {
    webContentFetch.mockResolvedValue(MEDIA_SNAPSHOT)
    const res = await svc.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
    })
    expect(res).toMatchObject({ probe: false, assetId: 'asset-1', kind: 'video' })
    expect((res as { nodeId?: string }).nodeId).toBeUndefined()
    expect(sessionUpdate).not.toHaveBeenCalled()
    expect(webContentFetch).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', url: 'https://www.bilibili.com/video/BV1rv2rzpEYd' }),
    )
  })

  it('addToCanvas=true（媒体）：复用上传通路建节点，节点 url 用平台 URL 且不重复转存', async () => {
    webContentFetch.mockResolvedValue(MEDIA_SNAPSHOT)
    const res = await svc.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
      addToCanvas: true,
    })
    const nodeId = (res as { nodeId?: string }).nodeId
    expect(nodeId).toBeTruthy()
    expect(sessionUpdate).toHaveBeenCalledTimes(1)
    const node = canvas.nodes.find((n) => n.id === nodeId)
    expect(node?.type).toBe('video')
    expect(node?.data?.url).toBe('/api/uploads/u1/clip.mp4')
    // 平台上传地址（/api/uploads/<user>/<file>）命中 parseUploadRefPath ⇒ 零重复下载
    expect(persistRemote).not.toHaveBeenCalled()
  })

  it('addToCanvas=true（文本）：建 text 节点，只放摘要 + 全文文档 URL（正文不进 canvasData）', async () => {
    webContentFetch.mockResolvedValue(TEXT_SNAPSHOT)
    const res = await svc.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://fanqienovel.com/page/7373660003258862617',
      addToCanvas: true,
    })
    const nodeId = (res as { nodeId?: string }).nodeId
    expect(nodeId).toBeTruthy()
    const node = canvas.nodes.find((n) => n.id === nodeId)
    expect(node?.type).toBe('text')
    const data = node?.data as Record<string, unknown>
    expect(data.format).toBe('markdown')
    expect(data.status).toBe('completed')
    expect(String(data.content)).toContain('# 测试小说')
    expect(String(data.content)).toContain('全文文档：https://cdn.example/users/u1/assets/2027/book.md')
    expect(String(data.content)).toContain('字数：12345')
    // 摘要长度远小于整本（边界约束：正文只进文档产物）
    expect(String(data.content).length).toBeLessThan(500)
  })

  it('dry_run（probe:true）即便 addToCanvas=true 也不建节点、不返回 nodeId', async () => {
    webContentFetch.mockResolvedValue({
      probe: true,
      kind: 'video',
      title: '测试视频',
      platform: 'bilibili',
      sourceUrl: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
      formats: [{ quality: 'qn64', height: 720 }],
      needsLogin: true,
    })
    const res = await svc.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
      dryRun: true,
      addToCanvas: true,
    })
    expect(res).toMatchObject({ probe: true, kind: 'video' })
    expect((res as { nodeId?: string }).nodeId).toBeUndefined()
    expect(sessionUpdate).not.toHaveBeenCalled()
  })

  it('错误码透传：paid_chapter/needs_login/quota_exceeded 原样返回，不写画布', async () => {
    for (const code of ['paid_chapter', 'needs_login', 'quota_exceeded', 'too_large'] as const) {
      webContentFetch.mockResolvedValueOnce({ errorCode: code, message: 'x', hint: 'y' })
      const res = await svc.fetchWebContent({
        sessionId: 's1',
        userId: 'u1',
        url: 'https://example.com/a',
        addToCanvas: true,
      })
      expect(res).toEqual({ errorCode: code, message: 'x', hint: 'y' })
    }
    expect(sessionUpdate).not.toHaveBeenCalled()
  })

  it('服务未装配（无 WebContentService）→ not_configured 错误码（不抛裸异常）', async () => {
    const res = await svcNoWebContent.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
    })
    expect(res).toMatchObject({ errorCode: 'not_configured' })
  })

  it('webTrending 委托给 WebTrendingService；未装配时返回 not_configured 结果', async () => {
    const res = await svc.webTrending({ userId: 'u1', query: '短剧', window: 'today', limit: 5 })
    expect(trending).toHaveBeenCalledWith({ query: '短剧', window: 'today', limit: 5 })
    expect(res.sourcesUsed).toEqual(['bilibili.popular'])
    // 方案 B：runtime 检索结果 / 失败文案逐字透传，不在此处调 Tavily
    const searchResults = [{ title: 'A', url: 'https://site.example/a' }]
    await svc.webTrending({
      userId: 'u1',
      query: 'AI 视频',
      window: 'today',
      searchResults,
      searchError: 'tavily: http 432',
    })
    expect(trending).toHaveBeenLastCalledWith({
      query: 'AI 视频',
      window: 'today',
      searchResults,
      searchError: 'tavily: http 432',
    })
    const missing = await svcNoWebContent.webTrending({ userId: 'u1' })
    expect(missing).toMatchObject({ errorCode: 'not_configured', items: [] })
  })

  it('addToCanvas=true 建节点抛错时 fail-open：保留成功快照并在 note 说明', async () => {
    webContentFetch.mockResolvedValue({ ...TEXT_SNAPSHOT })
    // 让建节点失败：session 更新抛错
    sessionUpdate.mockRejectedValueOnce(new Error('db down'))
    const res = await svc.fetchWebContent({
      sessionId: 's1',
      userId: 'u1',
      url: 'https://fanqienovel.com/page/7373660003258862617',
      addToCanvas: true,
    })
    expect(res).toMatchObject({ probe: false, assetId: 'asset-2' })
    expect((res as { nodeId?: string }).nodeId).toBeUndefined()
    expect((res as { note?: string }).note).toContain('加入画布失败')
  })
})
