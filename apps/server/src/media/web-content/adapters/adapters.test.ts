import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdapterRunContext } from './types'
import { DirectAdapter, mediaKindFromContentType } from './direct.adapter'
import {
  BilibiliAdapter,
  bilibiliQnForQuality,
  parseBilibiliBvid,
} from './bilibili.adapter'
import {
  FanqieAdapter,
  extractAssignedJson,
  isFanqieChapterLocked,
  parseFanqieBookState,
  parseFanqieReaderPage,
  puaRatio,
} from './fanqie.adapter'
import { HtmlChapterAdapter, extractReadableArticle } from './html-chapter.adapter'
import { WebContentError } from '../web-content.types'

let tmpDir: string
beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'lnkpi-web-fetch-test-'))
})
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true })
})

function makeCtx(over: Partial<AdapterRunContext> & { url: string }): AdapterRunContext {
  return {
    tmpDir,
    kind: 'auto',
    quality: 'best',
    chapters: 1,
    episode: 1,
    dryRun: false,
    now: () => 1_790_000_000_000,
    ...over,
  }
}

function jsonResponse(body: unknown, url = 'https://api.bilibili.com/x') {
  const res = new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
  Object.defineProperty(res, 'url', { value: url })
  return res
}

function htmlResponse(html: string, url = 'https://example.com/a') {
  const res = new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
  Object.defineProperty(res, 'url', { value: url })
  return res
}

describe('DirectAdapter', () => {
  it('content-type 为 text/html 时 fail-closed（empty_content），不把网页当媒体入库', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse('<html>hello</html>')) as unknown as typeof fetch
    const adapter = new DirectAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://example.com/pic.jpg', fetchImpl })),
    ).rejects.toMatchObject({ code: 'empty_content' })
  })

  it('image/png 直链：返回 file 与 contentType，扩展名按 MIME 归一', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    ) as unknown as typeof fetch
    const adapter = new DirectAdapter()
    const out = await adapter.run(makeCtx({ url: 'https://cdn.example/photo', fetchImpl }))
    expect(out.probe).toBe(false)
    if (out.probe !== false || out.kind === 'text') throw new Error('unexpected')
    expect(out.kind).toBe('image')
    expect(out.file.ext).toBe('.png')
    expect(out.file.contentType).toBe('image/png')
    expect(out.file.sizeBytes).toBe(4)
  })

  it('dry_run 返回 probe:true 且不下载', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'video/mp4', 'content-length': '3' },
      }),
    ) as unknown as typeof fetch
    const adapter = new DirectAdapter()
    const out = await adapter.run(
      makeCtx({ url: 'https://cdn.example/clip.mp4', fetchImpl, dryRun: true }),
    )
    expect(out.probe).toBe(true)
  })

  it('kind 与真实类型不符 → unsupported_site', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(new Uint8Array([1, 2]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    ) as unknown as typeof fetch
    const adapter = new DirectAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://cdn.example/pic', fetchImpl, kind: 'video' })),
    ).rejects.toMatchObject({ code: 'unsupported_site' })
  })

  it('mediaKindFromContentType 只认媒体类型', () => {
    expect(mediaKindFromContentType('image/webp')).toBe('image')
    expect(mediaKindFromContentType('video/mp4; charset=utf-8')).toBe('video')
    expect(mediaKindFromContentType('audio/mpeg')).toBe('audio')
    expect(mediaKindFromContentType('text/html')).toBeNull()
    expect(mediaKindFromContentType('application/json')).toBeNull()
  })
})

describe('BilibiliAdapter', () => {
  it('qn 映射与 bvid 解析', () => {
    expect(bilibiliQnForQuality('<=720p')).toBe(64)
    expect(bilibiliQnForQuality('best')).toBe(80)
    expect(parseBilibiliBvid('https://www.bilibili.com/video/BV1rv2rzpEYd?p=1')).toBe('BV1rv2rzpEYd')
    expect(parseBilibiliBvid('https://www.bilibili.com/video/bv1rv2rzpEYd')).toBe('BV1rv2rzpEYd')
    expect(parseBilibiliBvid('https://www.bilibili.com/bangumi/play/ep1')).toBeNull()
  })

  it('dry_run：走公开 pagelist + playurl，匿名 720p 标记 needsLogin 与 formats/episodes', async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/x/player/pagelist')) {
        return jsonResponse({
          code: 0,
          data: [{ cid: 111, page: 1, part: '测试视频标题', duration: 185, dimension: { width: 1280, height: 720 } }],
        })
      }
      if (url.includes('/x/player/playurl')) {
        return jsonResponse({
          code: 0,
          data: { quality: 64, accept_quality: [64, 16], durl: [{ url: 'https://cdn.example/v.mp4' }] },
        })
      }
      return jsonResponse({ code: -404, message: 'not found' })
    }) as unknown as typeof fetch
    const adapter = new BilibiliAdapter()
    const out = await adapter.run(
      makeCtx({ url: 'https://www.bilibili.com/video/BV1rv2rzpEYd', dryRun: true, fetchImpl }),
    )
    expect(out.probe).toBe(true)
    if (out.probe !== true) throw new Error('expected probe')
    expect(out.kind).toBe('video')
    expect(out.platform).toBe('bilibili')
    expect(out.title).toBe('测试视频标题')
    expect(out.durationSec).toBe(185)
    expect(out.needsLogin).toBe(true)
    expect(out.formats).toEqual([
      { quality: 'qn64', height: 720 },
      { quality: 'qn16', height: 360 },
    ])
    expect(out.episodes).toEqual([{ index: 1, title: '测试视频标题', durationSec: 185 }])
    // 不下载（dry_run）
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('⭐ 实际下载不回传 page.dimension（标称分辨率），宽高只由 ffprobe 实测给出', async () => {
    const fetchImpl = vi.fn(async (input: string | URL) => {
      const url = String(input)
      if (url.includes('/x/player/pagelist')) {
        return jsonResponse({
          code: 0,
          data: [{ cid: 111, page: 1, part: '测试视频标题', duration: 185, dimension: { width: 1920, height: 1080 } }],
        })
      }
      if (url.includes('/x/player/playurl')) {
        return jsonResponse({
          code: 0,
          data: { quality: 64, accept_quality: [64, 16], durl: [{ url: 'https://cdn.example/v.mp4' }] },
        })
      }
      return new Response(new Uint8Array([0, 0, 0, 8, 102, 116, 121, 112]), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      })
    }) as unknown as typeof fetch
    const adapter = new BilibiliAdapter()
    const out = await adapter.run(
      makeCtx({ url: 'https://www.bilibili.com/video/BV1rv2rzpEYd', quality: '<=720p', fetchImpl }),
    )
    expect(out.probe).toBe(false)
    if (out.probe !== false || out.kind === 'text') throw new Error('unexpected')
    expect(out.durationSec).toBe(185)
    expect('width' in out).toBe(false)
    expect('height' in out).toBe(false)
  })

  it('非视频 kind 明确拒绝（unsupported_site）', async () => {
    const adapter = new BilibiliAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://www.bilibili.com/video/BV1rv2rzpEYd', kind: 'text' })),
    ).rejects.toMatchObject({ code: 'unsupported_site' })
  })

  it('上游 -404 映射 invalid_url', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ code: -404, message: '啥都木有' })) as unknown as typeof fetch
    const adapter = new BilibiliAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://www.bilibili.com/video/BV1rv2rzpEYd', fetchImpl })),
    ).rejects.toMatchObject({ code: 'invalid_url' })
  })
})

/** 构造番茄书页 HTML（window.__INITIAL_STATE__ 赋值对象 + 尾部其他脚本）。 */
function fanqieBookHtml(): string {
  const state = {
    page: {
      bookName: '测试小说',
      authorName: '作者甲',
      abstract: '这是一本用于测试的小说。',
      wordNumber: 123456,
      chapterTotal: 3,
      chapterListWithVolume: [
        [
          { itemId: '1', title: '第一章 开端', realChapterOrder: '1', needPay: 0, isChapterLock: false },
          { itemId: '2', title: '第二章 锁章', realChapterOrder: '2', needPay: 5, isChapterLock: true },
          { itemId: '3', title: '第三章 免费', realChapterOrder: '3', isChapterLock: false, isPaidPublication: true },
        ],
      ],
    },
  }
  return `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)};window.__OTHER__={a:1};</script></body></html>`
}

describe('FanqieAdapter', () => {
  it('extractAssignedJson：花括号配对解析（不受后续脚本干扰）', () => {
    const parsed = extractAssignedJson('xx window.__INITIAL_STATE__ = {"page":{"bookName":"B","abstract":"含 } 的字符串"}};yy {z:1}', 'window.__INITIAL_STATE__') as {
      page: { bookName: string; abstract: string }
    }
    expect(parsed.page.bookName).toBe('B')
    expect(parsed.page.abstract).toBe('含 } 的字符串')
  })

  it('parseFanqieBookState：目录/锁章/排序解析正确，锁章字段 fail-closed', () => {
    const book = parseFanqieBookState(fanqieBookHtml())
    expect(book).not.toBeNull()
    expect(book!.bookName).toBe('测试小说')
    expect(book!.author).toBe('作者甲')
    expect(book!.wordNumber).toBe(123456)
    expect(book!.chapterTotal).toBe(3)
    expect(book!.chapters).toHaveLength(3)
    expect(book!.chapters[0]).toMatchObject({ index: 1, title: '第一章 开端', locked: false })
    expect(book!.chapters[1]).toMatchObject({ index: 2, locked: true })
    expect(book!.chapters[2]).toMatchObject({ index: 3, locked: true })
    expect(isFanqieChapterLocked({ isPaidStory: true })).toBe(true)
    expect(isFanqieChapterLocked({ needPay: 0 })).toBe(false)
  })

  it('书页 dry_run：返回 probe:true + 目录预览 + 字体混淆说明', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(fanqieBookHtml())) as unknown as typeof fetch
    const adapter = new FanqieAdapter()
    const out = await adapter.run(
      makeCtx({ url: 'https://fanqienovel.com/page/7373660003258862617', dryRun: true, fetchImpl }),
    )
    expect(out.probe).toBe(true)
    if (out.probe !== true) throw new Error('expected probe')
    expect(out.kind).toBe('text')
    expect(out.platform).toBe('fanqie')
    expect(out.title).toBe('测试小说')
    expect(out.chapterCount).toBe(3)
    expect(out.chapters?.map((c) => c.locked)).toEqual([false, true, true])
    expect(out.note).toContain('字体混淆')
  })

  it('书页实际抓取：产出 Markdown（书名/来源/简介/目录），章节数 0 + catalogCount', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(fanqieBookHtml())) as unknown as typeof fetch
    const adapter = new FanqieAdapter()
    const out = await adapter.run(
      makeCtx({ url: 'https://fanqienovel.com/page/7373660003258862617', fetchImpl }),
    )
    expect(out.probe).toBe(false)
    if (out.probe !== false || out.kind !== 'text') throw new Error('unexpected')
    expect(out.markdown).toContain('# 测试小说')
    expect(out.markdown).toContain('## 目录')
    expect(out.markdown).toContain('第二章 锁章（锁章/付费）')
    expect(out.chapterCount).toBe(0)
    expect(out.catalogCount).toBe(3)
    expect(out.note).toContain('字体混淆')
  })

  it('puaRatio / parseFanqieReaderPage：字体混淆章节判定 locked，适配器 fail-closed empty_content', async () => {
    const puaText = '\uE000\uE001\uE002\uE003汉字测试正文'
    expect(puaRatio(puaText)).toBeGreaterThan(0.02)
    const readerHtml = `<html><head><title>第1章 开端_测试小说</title></head><body><h1>第1章 开端</h1><div class="muye-reader-content">${'正文内容'.repeat(100)}${'\uE000\uE001\uE002'.repeat(20)}</div></body></html>`
    expect(parseFanqieReaderPage(readerHtml).locked).toBe(true)
    const fetchImpl = vi.fn(async () => htmlResponse(readerHtml)) as unknown as typeof fetch
    const adapter = new FanqieAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://fanqienovel.com/reader/7373660281324454425', fetchImpl })),
    ).rejects.toMatchObject({ code: 'empty_content' })
  })

  it('过短章节（<300 字）判 paid_chapter（fail-closed）', async () => {
    const readerHtml = `<html><body><h1>第2章</h1><div class="muye-reader-content">太短了</div></body></html>`
    const fetchImpl = vi.fn(async () => htmlResponse(readerHtml)) as unknown as typeof fetch
    const adapter = new FanqieAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://fanqienovel.com/reader/7373660281324454425', fetchImpl })),
    ).rejects.toMatchObject({ code: 'paid_chapter' })
  })
})

describe('HtmlChapterAdapter', () => {
  const bodyText =
    '这是一段用于测试通用网页章节抽取的长正文。'.repeat(20) +
    '故事继续发展，人物在风雪中前行，终于抵达山脚的小镇，并在客栈里听到了关于古道的传闻。'.repeat(5)
  const articleHtml = `<!doctype html><html><head><title>测试章节</title></head><body><nav>导航</nav><article><h1>测试章节</h1><p>${bodyText}</p><p>${bodyText}</p></article></body></html>`

  it('extractReadableArticle：抽取正文并识别同域「下一章」链接', () => {
    const html = `<!doctype html><html><body><article><h1>标题</h1><p>${bodyText}</p></article><a href="/chapter/2">下一章</a></body></html>`
    const out = extractReadableArticle(html, 'https://example.com/chapter/1')
    expect(out).not.toBeNull()
    expect(out!.markdown.length).toBeGreaterThan(200)
    expect(out!.nextUrl).toBe('https://example.com/chapter/2')
  })

  it('正常抓取：返回 markdown（含来源/抓取时间头）且不跟随外域链接', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(articleHtml, 'https://example.com/a')) as unknown as typeof fetch
    const adapter = new HtmlChapterAdapter()
    const out = await adapter.run(makeCtx({ url: 'https://example.com/a', fetchImpl }))
    expect(out.probe).toBe(false)
    if (out.probe !== false || out.kind !== 'text') throw new Error('unexpected')
    expect(out.platform).toBe('web')
    expect(out.chapterCount).toBe(1)
    expect(out.markdown).toContain('# 测试章节')
    expect(out.markdown).toContain('来源：https://example.com/a')
  })

  it('dry_run：只探测不落库（probe:true）', async () => {
    const fetchImpl = vi.fn(async () => htmlResponse(articleHtml, 'https://example.com/a')) as unknown as typeof fetch
    const adapter = new HtmlChapterAdapter()
    const out = await adapter.run(makeCtx({ url: 'https://example.com/a', fetchImpl, dryRun: true }))
    expect(out.probe).toBe(true)
  })

  it('正文过短 → empty_content', async () => {
    const shortHtml = '<!doctype html><html><head><title>空页</title></head><body><article><p>太短</p></article></body></html>'
    const fetchImpl = vi.fn(async () => htmlResponse(shortHtml, 'https://example.com/short')) as unknown as typeof fetch
    const adapter = new HtmlChapterAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://example.com/short', fetchImpl })),
    ).rejects.toMatchObject({ code: 'empty_content' })
  })

  it('返回非网页 content-type → unsupported_site', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ) as unknown as typeof fetch
    const adapter = new HtmlChapterAdapter()
    await expect(
      adapter.run(makeCtx({ url: 'https://example.com/api', fetchImpl })),
    ).rejects.toMatchObject({ code: 'unsupported_site' })
  })
})

describe('WebContentError 分类一致性', () => {
  it('错误对象携带 code', () => {
    const err = new WebContentError('needs_login', 'x')
    expect(err.code).toBe('needs_login')
  })
})
