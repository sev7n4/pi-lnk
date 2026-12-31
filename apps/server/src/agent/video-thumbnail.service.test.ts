import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { VideoThumbnailService, type ThumbnailRuntime } from './video-thumbnail.service'

/** 最小合法 JPEG 头（FF D8 + SOF0 带宽高 + FF D9），供 parseJpegDimensions 真校验。 */
function buildJpeg(width: number, height: number): Buffer {
  const buf = Buffer.alloc(20)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0
  buf.writeUInt16BE(0x0011, 4)
  buf[6] = 0x08
  buf.writeUInt16BE(height, 7)
  buf.writeUInt16BE(width, 9)
  buf[11] = 0xff
  buf[12] = 0xd9
  return buf
}

const VIDEO_NODE = { id: 'v1', type: 'video', data: { url: '/api/uploads/u1/a.mp4', title: '镜头一' } }
const IMAGE_NODE = { id: 'i1', type: 'image', data: { url: '/api/uploads/u1/b.png' } }
const SOURCE_URL = '/api/uploads/u1/a.mp4'

function fakeDeps(
  opts: {
    nodes?: Array<{ id: string; type: string; data: Record<string, unknown> }>
    /** 自定义渲染产物；默认按 count*160 × 90 写一张合法 JPEG。 */
    render?: (input: { count: number; tileWidthPx: number; outPath: string }) => Promise<void>
  } = {},
) {
  const session = { canvasData: JSON.stringify({ nodes: opts.nodes ?? [VIDEO_NODE] }) }
  const prisma = {
    session: {
      findFirst: async ({ where }: { where: { userId: string } }) => (where.userId === 'u1' ? session : null),
    },
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'vtu-test-'))
  writeFileSync(join(tempRoot, 'dummy.mp4'), Buffer.from('fake-video-bytes'))
  const uploadsRoot = mkdtempSync(join(tmpdir(), 'vtu-uploads-'))
  let idSeq = 0
  const renderSpy = vi.fn(async (input: { count: number; tileWidthPx: number; outPath: string }) => {
    if (opts.render) return opts.render(input)
    const { writeFile } = await import('fs/promises')
    await writeFile(input.outPath, buildJpeg(input.count * input.tileWidthPx, 90))
  })
  const probeSpy = vi.fn(async () => ({ durationSec: 30 }))
  const runtime: ThumbnailRuntime = {
    probe: probeSpy,
    renderSprite: renderSpy,
    uploadsRoot,
    tempRoot,
    newId: () => `id${++idSeq}`,
  }
  const media = {
    resolveDownloadSource: vi.fn(async (_userId: string, url: string) => {
      if (url !== SOURCE_URL) throw new Error('forbidden')
      return { kind: 'disk' as const, absPath: join(tempRoot, 'dummy.mp4'), filename: 'a.mp4' }
    }),
  }
  return {
    service: new VideoThumbnailService(prisma as never, media as never, runtime),
    renderSpy,
    probeSpy,
    media,
    uploadsRoot,
    cleanup: () => {
      rmSync(tempRoot, { recursive: true, force: true })
      rmSync(uploadsRoot, { recursive: true, force: true })
    },
  }
}

const INPUT = { sessionId: 's1', userId: 'u1', nodeId: 'v1', sourceInSec: 3, sourceOutSec: 12, count: 6 }

describe('VideoThumbnailService（spec 2026-12-31-video-timeline-thumbnail-strip-design §9）', () => {
  const saved = process.env.VIDEO_THUMBNAIL_STRIP_ENABLED
  beforeEach(() => {
    process.env.VIDEO_THUMBNAIL_STRIP_ENABLED = 'true'
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.VIDEO_THUMBNAIL_STRIP_ENABLED
    else process.env.VIDEO_THUMBNAIL_STRIP_ENABLED = saved
  })

  it('AC1：能力位关闭 ⇒ 503，且零渲染、零探针、零下载解析', async () => {
    delete process.env.VIDEO_THUMBNAIL_STRIP_ENABLED
    const deps = fakeDeps()
    try {
      await expect(deps.service.thumbnails(INPUT)).rejects.toMatchObject({ status: 503 })
      expect(deps.renderSpy).not.toHaveBeenCalled()
      expect(deps.probeSpy).not.toHaveBeenCalled()
      expect(deps.media.resolveDownloadSource).not.toHaveBeenCalled()
    } finally {
      deps.cleanup()
    }
  })

  it('生成雪碧图：返回 url + 联数 + 宽高 = count×TILE_W，并落缓存文件', async () => {
    const deps = fakeDeps()
    try {
      const r = await deps.service.thumbnails(INPUT)
      expect(r).toMatchObject({ tileCount: 6, tileWidthPx: 160, tileHeightPx: 90, fromSec: 3, toSec: 12 })
      expect(r.url).toMatch(/^\/api\/uploads\/u1\/thumbnails\/[0-9a-f]{32}\.jpg$/)
      expect(deps.renderSpy).toHaveBeenCalledTimes(1)
      const files = readdirSync(join(deps.uploadsRoot, 'u1', 'thumbnails'))
      expect(files).toHaveLength(1)
      expect(existsSync(join(deps.uploadsRoot, 'u1', 'thumbnails', files[0]))).toBe(true)
    } finally {
      deps.cleanup()
    }
  })

  it('AC3/AC4：同参第二次请求命中缓存 ⇒ 不重跑 ffmpeg、不重探针、返回同一 URL', async () => {
    const deps = fakeDeps()
    try {
      const first = await deps.service.thumbnails(INPUT)
      const second = await deps.service.thumbnails(INPUT)
      expect(second.url).toBe(first.url)
      expect(deps.renderSpy).toHaveBeenCalledTimes(1)
      expect(deps.probeSpy).toHaveBeenCalledTimes(1)
      // 命中路径连素材解析都不做（零下载）
      expect(deps.media.resolveDownloadSource).toHaveBeenCalledTimes(1)
    } finally {
      deps.cleanup()
    }
  })

  it('AC6：逐帧微调入出点（3.04 / 11.99）落回同一缓存 key ⇒ 仍命中', async () => {
    const deps = fakeDeps()
    try {
      const base = await deps.service.thumbnails(INPUT)
      const micro = await deps.service.thumbnails({ ...INPUT, sourceInSec: 3.04, sourceOutSec: 11.99 })
      expect(micro.url).toBe(base.url)
      expect(deps.renderSpy).toHaveBeenCalledTimes(1)
    } finally {
      deps.cleanup()
    }
  })

  it('AC2：产物宽度不等于 count×TILE_W ⇒ 报错且不落缓存文件', async () => {
    const deps = fakeDeps({
      render: async ({ outPath }) => {
        const { writeFile } = await import('fs/promises')
        await writeFile(outPath, buildJpeg(320, 90)) // 应为 960 宽
      },
    })
    try {
      await expect(deps.service.thumbnails(INPUT)).rejects.toMatchObject({ status: 400 })
      expect(existsSync(join(deps.uploadsRoot, 'u1', 'thumbnails'))).toBe(false)
    } finally {
      deps.cleanup()
    }
  })

  it('AC2：渲染器没产出文件（ffmpeg 退出码 0 但不产文件的老坑）⇒ 报错且不落缓存', async () => {
    const deps = fakeDeps({ render: async () => undefined })
    try {
      await expect(deps.service.thumbnails(INPUT)).rejects.toMatchObject({ status: 400 })
      expect(existsSync(join(deps.uploadsRoot, 'u1', 'thumbnails'))).toBe(false)
    } finally {
      deps.cleanup()
    }
  })

  it('AC5：非本人会话 ⇒ 403', async () => {
    const deps = fakeDeps()
    try {
      await expect(deps.service.thumbnails({ ...INPUT, userId: 'u2' })).rejects.toMatchObject({ status: 403 })
    } finally {
      deps.cleanup()
    }
  })

  it('AC5：节点不存在 ⇒ 400 unknown_video_node；非视频节点 ⇒ unsupported_source_type', async () => {
    const deps = fakeDeps({ nodes: [VIDEO_NODE, IMAGE_NODE] })
    try {
      await expect(deps.service.thumbnails({ ...INPUT, nodeId: 'nope' })).rejects.toThrow('unknown_video_node')
      await expect(deps.service.thumbnails({ ...INPUT, nodeId: 'i1' })).rejects.toThrow('unsupported_source_type:image')
    } finally {
      deps.cleanup()
    }
  })

  it('AC7：非法区间 ⇒ 400 invalid_range（在读库之前就拒绝）', async () => {
    const deps = fakeDeps()
    try {
      await expect(
        deps.service.thumbnails({ ...INPUT, sourceInSec: 5, sourceOutSec: 5 }),
      ).rejects.toThrow('invalid_range')
      expect(deps.renderSpy).not.toHaveBeenCalled()
    } finally {
      deps.cleanup()
    }
  })
})
