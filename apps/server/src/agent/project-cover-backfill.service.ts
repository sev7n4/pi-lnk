import { Injectable, Logger } from '@nestjs/common'
import { isImageCoverUrl } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { VideoFrameCaptureService } from './video-frame-capture.service'

/**
 * 存量视频首帧回填（spec 2027-01-02-project-cover-frame-pipeline-design §4.1.2）。
 *
 * 纯筛选 + 逐条复用 `VideoFrameCaptureService.capture({ mode:'first' })`：
 * - 不新增任何画布写者，首帧节点由既有治理通道落库；
 * - 幂等键沿用 `findExistingFrame(sourceNodeId, sourceUrl, atSec)`；
 * - 单条失败 fail-soft，不中断批次。
 */
export interface BackfillRow {
  id: string
  userId: string
  canvasData: string | null
}

export interface BackfillTarget {
  sessionId: string
  userId: string
  nodeId: string
}

export interface BackfillSummary {
  total: number
  attempted: number
  succeeded: number
  deduped: number
  failed: number
  skipped: number
}

const DOWNLOADABLE_URL_RE = /^(?:https?:\/\/|\/api\/uploads\/)/i

export function selectBackfillTargets(rows: BackfillRow[]): BackfillTarget[] {
  const targets: BackfillTarget[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    let nodes: unknown[]
    try {
      const parsed = JSON.parse(row.canvasData ?? '{}') as { nodes?: unknown }
      nodes = Array.isArray(parsed?.nodes) ? parsed.nodes : []
    } catch {
      continue
    }
    const capturedSources = new Set<string>()
    for (const raw of nodes) {
      const node = raw as { id?: unknown; type?: unknown; data?: Record<string, unknown> } | null
      const fc = node?.data?.frameCapture as Record<string, unknown> | undefined
      if (typeof fc?.sourceNodeId === 'string' && fc.sourceNodeId) {
        capturedSources.add(fc.sourceNodeId)
      }
    }
    for (const raw of nodes) {
      const node = raw as { id?: unknown; type?: unknown; data?: Record<string, unknown> } | null
      if (!node || typeof node !== 'object' || node.type !== 'video') continue
      const nodeId = typeof node.id === 'string' ? node.id : ''
      const data = node.data
      if (!nodeId || !data || data.status !== 'completed') continue
      const url = typeof data.url === 'string' ? data.url.trim() : ''
      if (!DOWNLOADABLE_URL_RE.test(url)) continue
      if (typeof data.coverUrl === 'string' && isImageCoverUrl(data.coverUrl)) continue
      if (capturedSources.has(nodeId)) continue
      const key = `${row.id}:${nodeId}`
      if (seen.has(key)) continue
      seen.add(key)
      targets.push({ sessionId: row.id, userId: row.userId, nodeId })
    }
  }
  return targets
}

@Injectable()
export class ProjectCoverBackfillService {
  private readonly logger = new Logger(ProjectCoverBackfillService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly captureService: VideoFrameCaptureService,
  ) {}

  async runOnce(opts: { limit?: number; dryRun?: boolean } = {}): Promise<BackfillSummary> {
    const limit = Math.max(0, Math.floor(opts.limit ?? 50))
    const dryRun = opts.dryRun === true
    const rows = (await this.prisma.session.findMany({
      select: { id: true, userId: true, canvasData: true },
    })) as BackfillRow[]
    const targets = selectBackfillTargets(rows).slice(0, limit)
    const summary: BackfillSummary = {
      total: targets.length,
      attempted: 0,
      succeeded: 0,
      deduped: 0,
      failed: 0,
      skipped: dryRun ? targets.length : 0,
    }
    for (const target of targets) {
      if (dryRun) continue
      summary.attempted++
      try {
        const result = await this.captureService.capture({
          sessionId: target.sessionId,
          userId: target.userId,
          nodeId: target.nodeId,
          mode: 'first',
        })
        if (result.deduped) summary.deduped++
        else summary.succeeded++
      } catch (err) {
        summary.failed++
        this.logger.warn(
          `backfill_frame_failed sessionId=${target.sessionId} nodeId=${target.nodeId} err=${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
    return summary
  }
}
