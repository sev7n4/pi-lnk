import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common'
import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'fs/promises'
import { createWriteStream } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { pipeline } from 'stream/promises'
import {
  clipDurationSec,
  frameNodeTitle,
  isVideoFrameCaptureEnabled,
  planFrameCapture,
  type FrameCaptureMode,
  type FrameCaptureScope,
  type FrameCaptureVisualClip,
  type VideoTimeline,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService, MAX_DOWNLOAD_BYTES, openDownloadStream } from '../media/media.service'
import { parsePngDimensions } from '../media/media-probe.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'

const execFileAsync = promisify(execFile)
const FFMPEG_TIMEOUT_MS = 30_000
const FFPROBE_TIMEOUT_MS = 30_000
const MAX_FRAME_BYTES = 10 * 1024 * 1024

export interface FrameCaptureInput {
  sessionId: string
  userId: string
  /** 画布上 type==='video' 且 data.url 非空的节点；不接受裸 URL。 */
  nodeId: string
  mode: FrameCaptureMode
  scope?: FrameCaptureScope
  atSec?: number
  playheadSec?: number
  /** 时间线草稿节点 id（scope='timeline' 或按片段裁剪时必填）。 */
  timelineNodeId?: string
  /** 选中片段 id（作用于选中片段的首帧/尾帧，与播放头无关）。 */
  clipNodeId?: string
}

export interface FrameCaptureResult {
  ok: true
  nodeId: string
  title: string
  atSec: number
  frameIndex: number
  frameRateEstimated: boolean
  deduped: boolean
  persistedUrl?: string
  width: number
  height: number
}

export interface FrameProbeResult {
  fps?: number
  width: number
  height: number
  durationSec: number
}

/** 可注入端口：单测替换 ffprobe / ffmpeg / 文件系统，生产默认走容器内的 ffmpeg 5.1.9。 */
export interface FrameCaptureRuntime {
  probe(localPath: string): Promise<FrameProbeResult>
  extract(localPath: string, atSec: number, outPath: string): Promise<void>
  uploadsRoot: string
  tempRoot: string
  newId(): string
  nowIso(): string
}

function parseFraction(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const [num, den] = raw.split('/')
  const n = Number(num)
  const d = den === undefined ? 1 : Number(den)
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0 || n <= 0) return undefined
  return n / d
}

export const defaultFrameCaptureRuntime: FrameCaptureRuntime = {
  async probe(localPath: string): Promise<FrameProbeResult> {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=r_frame_rate,width,height',
        '-show_entries', 'format=duration',
        '-of', 'json',
        localPath,
      ],
      { timeout: FFPROBE_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    )
    const json = JSON.parse(stdout) as {
      streams?: Array<{ r_frame_rate?: string; width?: number; height?: number }>
      format?: { duration?: string }
    }
    const stream = json.streams?.[0]
    const durationSec = Number(json.format?.duration)
    if (!stream || !Number.isFinite(durationSec) || durationSec <= 0) {
      throw new Error('ffprobe_no_video_stream')
    }
    return {
      fps: parseFraction(stream.r_frame_rate),
      width: Number(stream.width ?? 0),
      height: Number(stream.height ?? 0),
      durationSec,
    }
  },
  async extract(localPath: string, atSec: number, outPath: string): Promise<void> {
    // 输入后 seek：精确帧，不接受关键帧近似；F0 spike 已验证 25fps/3s 尾帧 2.96 稳定。
    await execFileAsync(
      'ffmpeg',
      ['-v', 'error', '-i', localPath, '-ss', atSec.toFixed(6), '-frames:v', '1', '-y', outPath],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    )
  },
  uploadsRoot: join(process.cwd(), 'uploads'),
  tempRoot: tmpdir(),
  newId: () => randomUUID(),
  nowIso: () => new Date().toISOString(),
}

type CanvasNode = { id: string; type: string; data: Record<string, unknown> }
type CanvasLike = { nodes: CanvasNode[]; edges: Array<{ id: string; source: string; target: string }> }

function parseCanvas(raw: string | null | undefined): CanvasLike {
  try {
    const parsed = JSON.parse(raw ?? '{}') as Partial<CanvasLike>
    return {
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    }
  } catch {
    return { nodes: [], edges: [] }
  }
}

/** 从既有 data.timeline 构造播放头命中所需的视觉片段区间（单一真相源 clipDurationSec）。 */
function visualClipsFromTimeline(timeline: VideoTimeline): FrameCaptureVisualClip[] {
  const order = new Map(timeline.trackOrder.map((id, i) => [id, i]))
  const sorted = timeline.tracks
    .filter((t) => t.type === 'video' || t.type === 'image')
    .sort((a, b) => (order.get(a.nodeId) ?? 0) - (order.get(b.nodeId) ?? 0))
  let cursor = 0
  return sorted.map((track) => {
    const durationSec = clipDurationSec(track)
    const clip: FrameCaptureVisualClip = {
      nodeId: track.nodeId,
      type: track.type as 'video' | 'image',
      sourceInSec: track.sourceInSec ?? 0,
      sourceOutSec: track.sourceOutSec ?? track.durationSec,
      timelineStartSec: cursor,
      timelineEndSec: cursor + durationSec,
    }
    cursor += durationSec
    return clip
  })
}

function findExistingFrame(
  canvas: CanvasLike,
  sourceNodeId: string,
  sourceUrl: string,
  atSec: number,
): CanvasNode | undefined {
  return canvas.nodes.find((n) => {
    const fc = n.data.frameCapture as Record<string, unknown> | undefined
    return (
      n.type === 'image' &&
      fc &&
      fc.sourceNodeId === sourceNodeId &&
      fc.sourceUrl === sourceUrl &&
      fc.atSec === atSec
    )
  })
}

@Injectable()
export class VideoFrameCaptureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly persist: PersistRemoteService,
    @Optional() readonly runtime: FrameCaptureRuntime = defaultFrameCaptureRuntime,
  ) {}

  async capture(input: FrameCaptureInput): Promise<FrameCaptureResult> {
    if (!isVideoFrameCaptureEnabled()) {
      throw new ServiceUnavailableException('视频帧截取能力未启用')
    }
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
    const sourceUrl = String(sourceNode.data.url ?? '').trim()
    if (!sourceUrl) throw new BadRequestException('unknown_video_node')

    // 归属 + SSRF 先于任何 IO；跨账号 / 伪造裸 URL / SSRF 目标一律拒绝。
    const downloadSource = await this.media.resolveDownloadSource(
      input.userId,
      sourceUrl,
      undefined,
      input.sessionId,
    )

    const jobId = this.runtime.newId()
    const tempDir = await mkdtemp(join(this.runtime.tempRoot, `vfc_${jobId}_`))
    try {
      const localPath = join(tempDir, 'source.mp4')
      if (downloadSource.kind === 'disk') {
        await copyFile(downloadSource.absPath, localPath)
      } else {
        const opened = await openDownloadStream(downloadSource)
        await pipeline(opened.body, createWriteStream(localPath))
      }
      const size = (await stat(localPath)).size
      if (size <= 0 || size > MAX_DOWNLOAD_BYTES) {
        throw new BadRequestException('invalid_video_file')
      }

      let probe: FrameProbeResult
      try {
        probe = await this.runtime.probe(localPath)
      } catch {
        throw new BadRequestException('ffprobe_failed')
      }

      const timelineNode = input.timelineNodeId
        ? canvas.nodes.find((n) => n.id === input.timelineNodeId && n.data.timeline)
        : undefined
      const timeline = timelineNode?.data.timeline as VideoTimeline | undefined
      const visualClips = timeline ? visualClipsFromTimeline(timeline) : undefined
      const hitClip = input.clipNodeId
        ? visualClips?.find((c) => c.nodeId === input.clipNodeId)
        : undefined
      const clip = hitClip
        ? {
            sourceInSec: hitClip.sourceInSec,
            sourceOutSec: hitClip.sourceOutSec,
            timelineStartSec: hitClip.timelineStartSec,
            type: hitClip.type,
          }
        : undefined

      const plan = planFrameCapture({
        mode: input.mode,
        scope: input.scope,
        sourceDurationSec: probe.durationSec,
        sourceFps: probe.fps,
        atSec: input.atSec,
        playheadSec: input.playheadSec,
        clip,
        visualClips,
      })
      if (!plan.ok) throw new BadRequestException(plan.error)

      const title = frameNodeTitle(String(sourceNode.data.title ?? sourceNode.id), input.mode, plan.atSec)
      // 幂等预检：命中即短路，不重复跑 ffmpeg / 落盘 / 建节点；
      // 事务内再查一次（findExistingFrame）防并发双写。
      const preExisting = findExistingFrame(canvas, sourceNode.id, sourceUrl, plan.atSec)
      if (preExisting) {
        return {
          ok: true,
          nodeId: preExisting.id,
          title: String(preExisting.data.title ?? title),
          atSec: plan.atSec,
          frameIndex: plan.frameIndex,
          frameRateEstimated: plan.frameRateEstimated,
          deduped: true,
          persistedUrl: String(preExisting.data.url ?? ''),
          width: Number((preExisting.data.mediaInfo as { width?: number } | undefined)?.width ?? 0),
          height: Number((preExisting.data.mediaInfo as { height?: number } | undefined)?.height ?? 0),
        }
      }
      const outPng = join(tempDir, 'frame.png')
      try {
        await this.runtime.extract(localPath, plan.atSec, outPng)
      } catch {
        throw new BadRequestException('frame_extraction_failed')
      }
      let png: Buffer
      try {
        const st = await stat(outPng)
        if (st.size <= 0 || st.size > MAX_FRAME_BYTES) throw new Error('frame_size_invalid')
        png = await readFile(outPng)
      } catch {
        // F0 spike 实证：EOF seek 时 ffmpeg 返回 0 却不产文件 ⇒ 必须校验产物真实存在且合法。
        throw new BadRequestException('frame_extraction_failed')
      }
      const dimensions = parsePngDimensions(png)
      if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) {
        throw new BadRequestException('frame_extraction_failed')
      }

      const userUploadDir = join(this.runtime.uploadsRoot, input.userId)
      await mkdir(userUploadDir, { recursive: true })
      const fileName = `vf_${jobId}.png`
      const publicUrl = `/api/uploads/${input.userId}/${fileName}`
      await copyFile(outPng, join(userUploadDir, fileName))

      const persisted = await this.persist.persistRemote({
        userId: input.userId,
        url: publicUrl,
        kind: 'image',
        label: title,
        sessionId: input.sessionId,
        sourceNodeId: sourceNode.id,
      })

      const frameNodeId = `vfnode_${jobId}`
      let dedupedExistingId: string | null = null
      let dedupedExistingUrl = ''
      const write = await transactGovernedCanvasOps(
        this.prisma,
        input.sessionId,
        (current) => {
          const existing = findExistingFrame(current, sourceNode.id, sourceUrl, plan.atSec)
          if (existing) {
            dedupedExistingId = existing.id
            dedupedExistingUrl = String(existing.data.url ?? '')
            return null
          }
          return {
            ops: [
              {
                type: 'add_node' as const,
                payload: {
                  id: frameNodeId,
                  nodeType: 'image',
                  position: { x: 960, y: 220 },
                  data: {
                    url: persisted.persistedUrl,
                    title,
                    status: 'completed',
                    mediaInfo: { width: dimensions.width, height: dimensions.height },
                    frameCapture: {
                      mode: input.mode,
                      scope: input.scope ?? 'source',
                      atSec: plan.atSec,
                      frameIndex: plan.frameIndex,
                      frameRateEstimated: plan.frameRateEstimated,
                      sourceNodeId: sourceNode.id,
                      sourceUrl,
                      timelineNodeId: input.timelineNodeId,
                      clipNodeId: input.clipNodeId,
                      capturedAt: this.runtime.nowIso(),
                    },
                  },
                },
              },
              { type: 'add_edge' as const, payload: { source: sourceNode.id, target: frameNodeId } },
            ],
          }
        },
        { onStaged: 'conflict' },
      )
      if (dedupedExistingId) {
        return {
          ok: true,
          nodeId: dedupedExistingId,
          title,
          atSec: plan.atSec,
          frameIndex: plan.frameIndex,
          frameRateEstimated: plan.frameRateEstimated,
          deduped: true,
          persistedUrl: dedupedExistingUrl,
          width: dimensions.width,
          height: dimensions.height,
        }
      }
      if (write.outcome !== 'applied') {
        throw new BadRequestException(`canvas_write_${write.outcome}`)
      }
      return {
        ok: true,
        nodeId: frameNodeId,
        title,
        atSec: plan.atSec,
        frameIndex: plan.frameIndex,
        frameRateEstimated: plan.frameRateEstimated,
        deduped: false,
        persistedUrl: persisted.persistedUrl,
        width: dimensions.width,
        height: dimensions.height,
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  }
}
