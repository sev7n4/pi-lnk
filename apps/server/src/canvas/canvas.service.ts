import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import { randomUUID } from 'crypto'
import { UNTITLED_PROJECT_TITLE, isImageCoverUrl } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { UploadService } from '../upload/upload.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'
// 2026-10-25：封面抽取抽到 `canvas-cover.ts`，与 `SessionsService.findAll` 共用同一口径。
import { readCover } from './canvas-cover'
import { loadTitleContext, resolveProjectTitle } from './canvas-title'

const COVER_UPLOAD_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** MIME 与文件头魔数双校验：拒绝把 .mp4 / HTML 伪装成图片上传为封面。 */
export function isRenderableUploadImage(file: {
  buffer: Buffer
  mimetype: string
}): boolean {
  const mime = (file.mimetype ?? '').toLowerCase()
  if (!COVER_UPLOAD_MIMES.has(mime)) return false
  const b = file.buffer
  if (!Buffer.isBuffer(b) || b.length < 12) return false
  if (mime === 'image/png') {
    return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
  if (mime === 'image/gif') return b.subarray(0, 4).toString('ascii') === 'GIF8'
  // WebP: RIFF....WEBP
  return b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP'
}

@Injectable()
export class CanvasService {
  private readonly logger = new Logger(CanvasService.name)

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(UploadService) private readonly uploadService?: UploadService,
  ) {}

  /** 列表返回卡片元数据（id/title/时间戳）+ A3 封面字段。
   *
   *  2026-10-19 修复：全量返回 canvasData 时 165 个项目可达 2.3MB（下载 6s+），
   *  移动端抽屉项目区长时间空白。**响应体**仍只返回元数据 + 几个 URL 字符串，
   *  原始 canvasData 不出服务端（DB 层读它只为在服务端解析出封面）。
   *
   *  A3（2026-10-22）：移动端「回访作品带」需要封面图与产物节点 id ——
   *  用真实产物图做封面，辨识度远高于纯文字卡（默认封面在多个画布间完全相同，
   *  用户认不出哪个是自己做过的）。 */
  async list(userId: string) {
    const rows = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
        canvasData: true,
        pinnedCoverNodeId: true,
      },
    })
    const titleContext = await loadTitleContext(this.prisma, rows.map((r) => r.id))
    return rows.map((row) => {
      const cover = readCover(row.canvasData, row.pinnedCoverNodeId)
      return {
        id: row.id,
        title: resolveProjectTitle(row, titleContext),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        coverUrl: cover.coverUrl,
        coverNodeId: cover.coverNodeId,
        pinnedCoverNodeId: row.pinnedCoverNodeId ?? null,
      }
    })
  }

  async create(userId: string, title?: string) {
    const now = new Date()
    return this.prisma.session.create({
      data: {
        userId,
        title: title?.trim() || UNTITLED_PROJECT_TITLE,
        createdAt: now,
      },
    })
  }

  async update(id: string, userId: string, data: { title?: string; canvasData?: string }) {
    const session = await this.prisma.session.findFirst({ where: { id, userId } })
    if (!session) throw new NotFoundException('Session not found')
    // P1-C C2②（规格 §4.2）：整份 PUT 的 canvasData 写入已关闭——画布数据唯一合法
    // 落库通道是 `PATCH /sessions/:id/canvas`。PUT 带 canvasData ⇒ 忽略（返回 200，
    // title 照常落库），打点 canvas_put_rejected 留痕观测残留调用方。
    if (data.canvasData !== undefined) {
      let nodes = -1
      try {
        const next = JSON.parse(data.canvasData) as { nodes?: unknown[] } | null
        nodes = Array.isArray(next?.nodes) ? next.nodes.length : -1
      } catch {
        // 坏 JSON 同样拒绝，nodes=-1 留痕即可
      }
      this.logger.warn(`canvas_put_rejected sessionId=${id} nodes=${nodes}`)
    }
    return this.prisma.session.update({ where: { id }, data: { title: data.title } })
  }

  /**
   * 自定义项目封面（spec §5.2 / §6.2 第 0 层）：只写 `Session.pinnedCoverNodeId` 指针，
   * 绝不触碰 `canvasData`（避开 P1-C 治理面与丢更新窗口）；节点删除后自动降级到自动封面。
   */
  async setCover(id: string, userId: string, coverNodeId: string | null) {
    const session = await this.prisma.session.findFirst({
      where: { id, userId },
      select: { id: true, canvasData: true },
    })
    if (!session) throw new NotFoundException('Session not found')

    if (coverNodeId !== null) {
      const target = typeof coverNodeId === 'string' ? coverNodeId.trim() : ''
      if (!target) throw new BadRequestException('cover node is not a renderable image')
      let nodes: unknown[] = []
      try {
        const parsed = JSON.parse(session.canvasData ?? '{}') as { nodes?: unknown }
        if (Array.isArray(parsed?.nodes)) nodes = parsed.nodes
      } catch {
        throw new BadRequestException('cover node is not a renderable image')
      }
      const node = nodes.find(
        (raw) => raw && typeof raw === 'object' && (raw as { id?: unknown }).id === target,
      ) as { data?: Record<string, unknown> } | undefined
      const data = node?.data
      const isRenderable =
        data &&
        typeof data === 'object' &&
        data.status === 'completed' &&
        [data.url, data.coverUrl].some(
          (u) => typeof u === 'string' && isImageCoverUrl(u),
        )
      if (!isRenderable) throw new BadRequestException('cover node is not a renderable image')
    }

    return this.prisma.session.update({
      where: { id },
      data: { pinnedCoverNodeId: coverNodeId },
    })
  }

  /**
   * 上传本地图片作为项目封面（spec 2027-01-02-project-cover-frame-pipeline §4.3）。
   *
   * 复用既有上传落盘 + 治理写通道 + `pinnedCoverNodeId` 指针：上传图先成为画布图片节点，
   * 再置顶为封面；零 schema 变更、零事务外 read-modify-write。
   */
  async uploadCover(
    id: string,
    userId: string,
    file: { buffer: Buffer; originalname: string; mimetype: string },
  ) {
    await this.assertSessionOwned(id, userId)
    if (!this.uploadService) throw new BadRequestException('上传能力未配置')
    if (!isRenderableUploadImage(file)) {
      throw new BadRequestException('仅支持 PNG/JPEG/WebP/GIF 图片')
    }
    const saved = await this.uploadService.saveUserFile(
      userId,
      file.buffer,
      file.originalname,
      file.mimetype,
    )
    const coverNodeId = `cover_${randomUUID().slice(0, 12)}`
    const write = await transactGovernedCanvasOps(
      this.prisma,
      id,
      () => ({
        ops: [
          {
            type: 'add_node' as const,
            payload: {
              id: coverNodeId,
              nodeType: 'image' as const,
              position: { x: 960, y: 220 },
              data: {
                url: saved.url,
                title: '上传的项目封面',
                status: 'completed',
                coverUpload: true,
              },
            },
          },
        ],
      }),
      { onStaged: 'conflict' },
    )
    if (write.outcome !== 'applied') {
      throw new BadRequestException(`canvas_write_${write.outcome}`)
    }
    await this.setCover(id, userId, coverNodeId)
    return { coverUrl: saved.url, coverNodeId, pinnedCoverNodeId: coverNodeId }
  }

  /** SP-D（ADR-0014）：浏览器侧连线端点（connect-nodes）的属主校验，与 update 同口径。 */
  async assertSessionOwned(id: string, userId: string) {
    const session = await this.prisma.session.findFirst({
      where: { id, userId },
      select: { id: true },
    })
    if (!session) throw new NotFoundException('Session not found')
  }
}
