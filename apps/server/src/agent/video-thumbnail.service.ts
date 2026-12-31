import { BadRequestException, ForbiddenException, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common'
import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import {
  expectedSpriteWidthPx,
  isVideoThumbnailStripEnabled,
  planThumbnailStrip,
  type ThumbnailStripPlan,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService, openDownloadStream } from '../media/media.service'
import { parseJpegDimensions } from '../media/media-probe.service'

const execFileAsync = promisify(execFile)

const FFMPEG_TIMEOUT_MS = 30_000
const FFPROBE_TIMEOUT_MS = 10_000
/** 源视频下载上限（与帧截取同量级，防大文件打爆临时盘）。 */
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
/** 单张雪碧图上限（正常 12 联 ~30KB）。 */
const MAX_SPRITE_BYTES = 1024 * 1024
/** 并发槽：把 ffmpeg 峰值钉死在 2 个进程（4 核机实测单进程 ~1.5s/片段）。 */
const MAX_CONCURRENT_RENDERS = 2
/** 排队超时（毫秒）：超时即放弃，前端退回色块。 */
const QUEUE_TIMEOUT_MS = 30_000

export interface ThumbnailInput {
  sessionId: string
  userId: string
  nodeId: string
  sourceInSec: number
  sourceOutSec: number
  count: number
}

export interface ThumbnailResult {
  url: string
  tileCount: number
  tileWidthPx: number
  tileHeightPx: number
  fromSec: number
  toSec: number
}

export interface ThumbnailSpriteInput {
  localPath: string
  fromSec: number
  toSec: number
  count: number
  tileWidthPx: number
  outPath: string
}

/** 可注入端口：单测替换 ffprobe / ffmpeg / 文件系统，生产默认走容器内 ffmpeg 5.1.9。 */
export interface ThumbnailRuntime {
  probe(localPath: string): Promise<{ durationSec: number }>
  renderSprite(input: ThumbnailSpriteInput): Promise<void>
  uploadsRoot: string
  tempRoot: string
  newId(): string
}

export const defaultThumbnailRuntime: ThumbnailRuntime = {
  async probe(localPath: string): Promise<{ durationSec: number }> {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'format=duration', '-of', 'json', localPath],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    )
    const json = JSON.parse(stdout) as { format?: { duration?: string } }
    const durationSec = Number(json.format?.duration)
    if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('ffprobe_no_duration')
    return { durationSec }
  },
  async renderSprite(input: ThumbnailSpriteInput): Promise<void> {
    const span = input.toSec - input.fromSec
    const fps = (input.count / span).toFixed(6)
    // -ss 在 -i 之前（输入前 seek）：缩略图是派生预览、非权威，允许近似帧；
    // 单进程一次解码出 count 联（实测 30s/720p 8 联 1.5s / 18KB，见规格 §12）。
    await execFileAsync(
      'ffmpeg',
      [
        '-v', 'error',
        '-ss', input.fromSec.toFixed(3),
        '-t', span.toFixed(3),
        '-i', input.localPath,
        '-vf', `fps=${fps},scale=${input.tileWidthPx}:-2,tile=${input.count}x1`,
        '-frames:v', '1',
        '-y', input.outPath,
      ],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    )
  },
  uploadsRoot: join(process.cwd(), 'uploads'),
  tempRoot: tmpdir(),
  newId: () => randomUUID(),
}

type CanvasNode = { id: string; type: string; data: Record<string, unknown> }
type CanvasLike = { nodes: CanvasNode[] }

function parseCanvas(raw: string | null | undefined): CanvasLike {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Partial<CanvasLike>
    return { nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [] }
  } catch {
    return { nodes: [] }
  }
}

@Injectable()
export class VideoThumbnailService {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    @Optional() readonly runtime: ThumbnailRuntime = defaultThumbnailRuntime,
  ) {}

  async thumbnails(input: ThumbnailInput): Promise<ThumbnailResult> {
    if (!isVideoThumbnailStripEnabled()) {
      throw new ServiceUnavailableException('视频缩略图能力未启用')
    }
    const requested = planThumbnailStrip({
      sourceInSec: input.sourceInSec,
      sourceOutSec: input.sourceOutSec,
      count: input.count,
    })
    if (!requested.ok) throw new BadRequestException(requested.error)
    const plan = requested.plan

    const session = await this.prisma.session.findFirst({
      where: { id: input.sessionId, userId: input.userId },
    })
    if (!session) throw new ForbiddenException('无权访问该画布')
    const canvas = parseCanvas(session.canvasData)
    const sourceNode = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!sourceNode) throw new BadRequestException('unknown_video_node')
    if (sourceNode.type !== 'video') {
      throw new BadRequestException(`unsupported_source_type:${sourceNode.type}`)
    }
    // URL 只从画布节点取（不接受客户端传 URL）：归属 + SSRF 校验由 resolveDownloadSource 兜底。
    const sourceUrl = String(sourceNode.data.url ?? '').trim()
    if (!sourceUrl) throw new BadRequestException('unknown_video_node')

    // 快路径：按**请求值**量化出的 key 直接查缓存 ⇒ 命中时零下载、零 ffprobe、零 ffmpeg。
    const requestKey = this.cacheKey(input.userId, sourceUrl, plan)
    const hit = await this.readCached(input.userId, requestKey, plan)
    if (hit) return hit

    const downloadSource = await this.media.resolveDownloadSource(
      input.userId,
      sourceUrl,
      undefined,
      input.sessionId,
    )

    const tempDir = await mkdtemp(join(this.runtime.tempRoot, `vtu_${this.runtime.newId()}_`))
    try {
      let localPath: string
      if (downloadSource.kind === 'disk') {
        localPath = downloadSource.absPath
      } else {
        localPath = join(tempDir, 'source.mp4')
        const opened = await openDownloadStream(downloadSource)
        await pipeline(opened.body, createWriteStream(localPath))
        const size = (await stat(localPath)).size
        if (size <= 0 || size > MAX_DOWNLOAD_BYTES) throw new BadRequestException('invalid_video_file')
      }

      let durationSec: number
      try {
        durationSec = (await this.runtime.probe(localPath)).durationSec
      } catch {
        throw new BadRequestException('ffprobe_failed')
      }

      // 探针拿到源时长后把越界区间夹回（规格 §6.1：key 先按请求值算，不依赖探针）。
      const planned = planThumbnailStrip({
        sourceInSec: input.sourceInSec,
        sourceOutSec: input.sourceOutSec,
        count: input.count,
        sourceDurationSec: durationSec,
      })
      if (!planned.ok) throw new BadRequestException(planned.error)
      const finalPlan = planned.plan
      const key = this.cacheKey(input.userId, sourceUrl, finalPlan)
      if (key !== requestKey) {
        const hitAfterClamp = await this.readCached(input.userId, key, finalPlan)
        if (hitAfterClamp) return hitAfterClamp
      }

      const outTemp = join(tempDir, 'sprite.jpg')
      const dims = await this.runWithSlot(async () => {
        try {
          await this.runtime.renderSprite({
            localPath,
            fromSec: finalPlan.fromSec,
            toSec: finalPlan.toSec,
            count: finalPlan.count,
            tileWidthPx: finalPlan.tileWidthPx,
            outPath: outTemp,
          })
        } catch {
          throw new BadRequestException('thumbnail_render_failed')
        }
        return this.validateSprite(outTemp, finalPlan)
      })

      const cacheDir = join(this.runtime.uploadsRoot, input.userId, 'thumbnails')
      await mkdir(cacheDir, { recursive: true })
      await copyFile(outTemp, join(cacheDir, `${key}.jpg`))

      return {
        url: `/api/uploads/${input.userId}/thumbnails/${key}.jpg`,
        tileCount: finalPlan.count,
        tileWidthPx: finalPlan.tileWidthPx,
        tileHeightPx: dims.height,
        fromSec: finalPlan.fromSec,
        toSec: finalPlan.toSec,
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }

  /** 产物硬校验（D-6 教训）：必须存在、非空、不超大、JPEG 合法且宽度恰为 count × tileW。 */
  private async validateSprite(path: string, plan: ThumbnailStripPlan): Promise<{ width: number; height: number }> {
    let buf: Buffer
    try {
      const st = await stat(path)
      if (st.size <= 0 || st.size > MAX_SPRITE_BYTES) throw new Error('sprite_size_invalid')
      buf = await readFile(path)
    } catch {
      throw new BadRequestException('thumbnail_render_failed')
    }
    const dims = parseJpegDimensions(buf)
    const expected = expectedSpriteWidthPx(plan)
    if (!dims || dims.width !== expected || dims.height <= 0) {
      throw new BadRequestException('thumbnail_render_failed')
    }
    return dims
  }

  private async readCached(
    userId: string,
    key: string,
    plan: ThumbnailStripPlan,
  ): Promise<ThumbnailResult | null> {
    const path = join(this.runtime.uploadsRoot, userId, 'thumbnails', `${key}.jpg`)
    let buf: Buffer
    try {
      const st = await stat(path)
      if (st.size <= 0 || st.size > MAX_SPRITE_BYTES) return null
      buf = await readFile(path)
    } catch {
      return null
    }
    const dims = parseJpegDimensions(buf)
    // 损坏 / 半截缓存自愈：尺寸对不上就当未命中重新生成。
    if (!dims || dims.width !== expectedSpriteWidthPx(plan) || dims.height <= 0) return null
    return {
      url: `/api/uploads/${userId}/thumbnails/${key}.jpg`,
      tileCount: plan.count,
      tileWidthPx: plan.tileWidthPx,
      tileHeightPx: dims.height,
      fromSec: plan.fromSec,
      toSec: plan.toSec,
    }
  }

  private cacheKey(userId: string, sourceUrl: string, plan: ThumbnailStripPlan): string {
    return createHash('sha1')
      .update([userId, sourceUrl, plan.fromSec, plan.toSec, plan.count, plan.tileWidthPx].join('|'))
      .digest('hex')
      .slice(0, 32)
  }

  private async runWithSlot<T>(fn: () => Promise<T>): Promise<T> {
    const acquired = await this.acquireWithTimeout(QUEUE_TIMEOUT_MS)
    if (!acquired) throw new BadRequestException('thumbnail_render_failed')
    try {
      return await fn()
    } finally {
      this.release()
    }
  }

  private acquireWithTimeout(ms: number): Promise<boolean> {
    if (this.active < MAX_CONCURRENT_RENDERS) {
      this.active++
      return Promise.resolve(true)
    }
    return new Promise<boolean>((resolve) => {
      let settled = false
      const waiter = () => {
        if (settled) return
        settled = true
        this.active++
        resolve(true)
      }
      this.waiters.push(waiter)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        const idx = this.waiters.indexOf(waiter)
        if (idx >= 0) this.waiters.splice(idx, 1)
        resolve(false)
      }, ms)
      // 不让计时器拖住进程退出 / 单测
      timer.unref?.()
    })
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1)
    const next = this.waiters.shift()
    if (next) next()
  }
}
