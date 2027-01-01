import { describe, expect, it, vi } from 'vitest'
import {
  WebContentService,
  buildFetchedTextCanvasSummary,
  type WebContentServiceDeps,
} from './web-content.service'
import type { PersistLocalFileInput } from '../../assets/persist-remote.service'

const BODY =
  '这是一段用于测试网页正文抽取的长文本，包含足够多的字符以通过 Readability 与 200 字下限。'.repeat(15)
const ARTICLE_HTML = `<!doctype html><html><head><title>测试文章</title></head><body><article><h1>测试文章</h1><p>${BODY}</p></article></body></html>`

function htmlResponse(html: string, url = 'https://example.com/article') {
  const res = new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
  Object.defineProperty(res, 'url', { value: url })
  return res
}

function makeService(over: Partial<WebContentServiceDeps> = {}) {
  const persist = over.persist ?? vi.fn(async (input: PersistLocalFileInput) => ({
    persistedUrl: `https://cdn.example/users/${input.userId}/assets/2027/doc.md`,
    assetId: 'asset-1',
  }))
  const fetchImpl = over.fetchImpl ?? (vi.fn(async () => htmlResponse(ARTICLE_HTML)) as unknown as typeof fetch)
  const { persist: _persistPort, ...rest } = over
  const svc = new WebContentService({
    fetchImpl,
    now: () => 1_790_000_000_000,
    probeMedia: async () => ({ durationSec: 30, width: 1280, height: 720, codec: 'h264' }),
    ...rest,
    // 端口形态：{ persistLocalFile }（不是裸函数）
    persist: { persistLocalFile: persist } as never,
  })
  return { svc, persist, fetchImpl }
}

describe('WebContentService', () => {
  it('通用章节页成功：落 .md、返回快照（charCount/chapterCount/format）、元数据带来源与抓取时间', async () => {
    const { svc, persist } = makeService()
    const res = await svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article' })
    expect('errorCode' in res).toBe(false)
    expect(res.probe).toBe(false)
    if (res.probe !== false) throw new Error('expected success')
    expect(res.kind).toBe('text')
    expect(res.platform).toBe('web')
    expect(res.assetId).toBe('asset-1')
    expect(res.url).toContain('/users/u1/assets/')
    expect(res.contentType).toBe('text/markdown')
    expect(res.format).toBe('markdown')
    expect(res.charCount).toBeGreaterThan(200)
    expect(res.chapterCount).toBe(1)
    expect(persist).toHaveBeenCalledTimes(1)
    const arg = (persist as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0] as PersistLocalFileInput
    expect(arg.kind).toBe('text')
    expect(arg.ext).toBe('.md')
    expect(arg.contentType).toContain('text/markdown')
    expect(arg.metadata?.sourceUrl).toBe('https://example.com/article')
    expect(arg.metadata?.extractor).toBe('readability')
    expect(arg.metadata?.fetchedAt).toBe(new Date(1_790_000_000_000).toISOString())
    expect(arg.metadata?.charCount).toBe(res.charCount)
  })

  it('错误分类：抽不出 URL → invalid_url；YouTube → egress_blocked；起点 → unsupported_site；红果 → unsupported_site', async () => {
    const { svc, persist } = makeService()
    expect(await svc.fetchWebContent({ userId: 'u1', url: '没有链接的分享口令' })).toMatchObject({
      errorCode: 'invalid_url',
    })
    expect(await svc.fetchWebContent({ userId: 'u1', url: 'https://www.youtube.com/watch?v=abc' })).toMatchObject({
      errorCode: 'egress_blocked',
    })
    expect(await svc.fetchWebContent({ userId: 'u1', url: 'https://www.qidian.com/book/1' })).toMatchObject({
      errorCode: 'unsupported_site',
    })
    expect(await svc.fetchWebContent({ userId: 'u1', url: 'https://www.hongguoduanju.com/x' })).toMatchObject({
      errorCode: 'unsupported_site',
    })
    expect(persist).not.toHaveBeenCalled()
  })

  it('抖音链接 → needs_login（首期不托管 cookie，实测 403）', async () => {
    const { svc } = makeService()
    const res = await svc.fetchWebContent({ userId: 'u1', url: 'https://www.douyin.com/video/7693171939753331987' })
    expect(res).toMatchObject({ errorCode: 'needs_login' })
  })

  it('每用户 10 次/小时配额：成功计，超限返回 quota_exceeded；dry_run 不计次', async () => {
    const { svc, persist } = makeService({ hourlyLimit: 1 })
    const dry = await svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article', dryRun: true })
    expect(dry.probe).toBe(true)
    expect(persist).not.toHaveBeenCalled()
    expect(svc.quotaUsed('u1')).toBe(0)

    const ok = await svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article' })
    expect(ok.probe).toBe(false)
    expect(svc.quotaUsed('u1')).toBe(1)

    const blocked = await svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article' })
    expect(blocked).toMatchObject({ errorCode: 'quota_exceeded' })
    // 其他用户不受影响
    const other = await svc.fetchWebContent({ userId: 'u2', url: 'https://example.com/article' })
    expect(other.probe).toBe(false)
  })

  it('全局并发上限 1：进行中时第二路返回 quota_exceeded', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    let first = true
    const fetchImpl = vi.fn(async () => {
      if (first) {
        first = false
        await gate
      }
      return htmlResponse(ARTICLE_HTML)
    }) as unknown as typeof fetch
    const { svc } = makeService({ fetchImpl, maxConcurrency: 1 })
    const p1 = svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article' })
    // 等待第一路进入适配器（fetch 被调用）
    for (let i = 0; i < 20 && fetchImpl.mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5))
    }
    const second = await svc.fetchWebContent({ userId: 'u2', url: 'https://example.com/other' })
    expect(second).toMatchObject({ errorCode: 'quota_exceeded' })
    release()
    const firstRes = await p1
    expect(firstRes.probe).toBe(false)
  })

  it('存储未启用 → not_configured（不是裸异常）', async () => {
    const persist = vi.fn(async () => {
      throw new Error('存储未启用（OBJECT_STORAGE_DRIVER=none），无法持久化收藏')
    })
    const { svc } = makeService({ persist })
    const res = await svc.fetchWebContent({ userId: 'u1', url: 'https://example.com/article' })
    expect(res).toMatchObject({ errorCode: 'not_configured' })
  })

  it('直链媒体图片：ffprobe 结果合并、persistLocalFile(kind=image) 与成功快照字段', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(new Uint8Array([137, 80, 78, 71, 1, 2]), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '6' },
      }),
    ) as unknown as typeof fetch
    const persist = vi.fn(async (input: PersistLocalFileInput) => ({
      persistedUrl: `/api/uploads/${input.userId}/assets/2027/pic.png`,
      assetId: 'asset-img',
    }))
    const { svc } = makeService({ fetchImpl, persist })
    const res = await svc.fetchWebContent({ userId: 'u1', url: 'https://cdn.example/pic.png' })
    expect(res.probe).toBe(false)
    if (res.probe !== false) throw new Error('unexpected')
    expect(res.kind).toBe('image')
    expect(res.assetId).toBe('asset-img')
    expect(res.sizeBytes).toBe(6)
    expect(res.width).toBe(1280)
    expect(res.height).toBe(720)
    expect(res.contentType).toBe('image/png')
    expect((persist as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0].kind).toBe('image')
  })

  it('⭐ B 站 <=720p 实际下载：快照宽高取 ffprobe 实测而非 pagelist 标称分辨率', async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/x/player/pagelist')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: [{ cid: 111, page: 1, part: '高清原片', duration: 185, dimension: { width: 1920, height: 1080 } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.includes('/x/player/playurl')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { quality: 64, accept_quality: [64, 16], durl: [{ url: 'https://cdn.example/v.mp4' }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      })
    }) as unknown as typeof fetch
    const { svc } = makeService({
      fetchImpl,
      probeMedia: async () => ({ durationSec: 184.5, width: 1280, height: 720, codec: 'h264' }),
    })
    const res = await svc.fetchWebContent({
      userId: 'u1',
      url: 'https://www.bilibili.com/video/BV1rv2rzpEYd',
      quality: '<=720p',
    })
    expect(res.probe).toBe(false)
    if (res.probe !== false) throw new Error('unexpected')
    expect(res.width).toBe(1280)
    expect(res.height).toBe(720)
    expect(res.durationSec).toBe(184.5)
  })

  it('buildFetchedTextCanvasSummary：摘要含来源/字数/全文 URL，不内嵌正文', () => {
    const summary = buildFetchedTextCanvasSummary({
      probe: false,
      assetId: 'a1',
      kind: 'text',
      title: '测试书',
      author: '作者甲',
      platform: 'fanqie',
      sourceUrl: 'https://fanqienovel.com/page/1',
      url: 'https://cdn.example/book.md',
      contentType: 'text/markdown',
      sizeBytes: 100,
      charCount: 1234,
      chapterCount: 0,
      format: 'markdown',
      note: '仅目录',
    })
    expect(summary).toContain('# 测试书')
    expect(summary).toContain('作者：作者甲')
    expect(summary).toContain('字数：1234')
    expect(summary).toContain('全文文档：https://cdn.example/book.md')
    expect(summary).toContain('仅目录')
  })
})
