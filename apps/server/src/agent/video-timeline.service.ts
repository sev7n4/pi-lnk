import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common'
import { randomUUID } from 'crypto'
import {
  applyTimelineOps,
  isVideoTimelineRenderEnabled,
  validateTimeline,
  visualDurationSec,
  type TimelineOp,
  type VideoTimeline,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { MediaService } from '../media/media.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'

export interface TimelineResult {
  ok: boolean
  data?: Record<string, unknown>
  error?: string
  opIndex?: number
}

type CanvasLike = {
  nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>
  edges: Array<{ id: string; source: string; target: string }>
}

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

@Injectable()
export class VideoTimelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
    private readonly persist: PersistRemoteService,
  ) {}

  /**
   * 渲染能力是否启用。
   *
   * ⭐ 口径来源收敛到 `@lnkpi/shared` 的 `isVideoTimelineRenderEnabled`（单一来源）：
   * `AgentService.getCapabilities()` 下发给前端的布尔位与这里必须同源，
   * 否则会重演「后端开、前端关」的假失败（spec 2026-12-09-video-export-runtime-capability-design §5.1）。
   */
  private renderEnabled(): boolean {
    return isVideoTimelineRenderEnabled()
  }

  private async ownedSession(sessionId: string, userId: string) {
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, userId } })
    if (!session) throw new ForbiddenException('无权访问该画布')
    return session
  }

  async create(input: { sessionId: string; userId: string; title: string; sourceNodeIds: string[] }): Promise<TimelineResult> {
    if (!input.sourceNodeIds.length) return { ok: false, error: 'source_node_ids is required' }
    const session = await this.ownedSession(input.sessionId, input.userId)
    const canvas = parseCanvas(session.canvasData)
    const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]))
    const tracks: VideoTimeline['tracks'] = []
    for (const nodeId of input.sourceNodeIds) {
      const node = nodeMap.get(nodeId)
      if (!node) return { ok: false, error: `unknown_node:${nodeId}` }
      if (!['video', 'image', 'audio'].includes(node.type)) return { ok: false, error: `unsupported_node_type:${nodeId}` }
      const track: VideoTimeline['tracks'][number] = {
        nodeId,
        type: node.type as 'video' | 'image' | 'audio',
        title: String(node.data.title ?? nodeId).slice(0, 48),
        url: String(node.data.url ?? ''),
        durationSec: node.type === 'audio' ? 3 : 5,
        startSec: 0,
        durationEstimated: true,
      }
      if (node.type === 'audio') track.audioTrackIndex = 0
      tracks.push(track)
    }
    const visual = tracks.filter((x) => x.type === 'video' || x.type === 'image')
    const audio = tracks.filter((x) => x.type === 'audio')
    if (audio.length > 2) return { ok: false, error: 'audio_track_limit:2' }
    audio.forEach((track, i) => { track.audioTrackIndex = (i % 2) as 0 | 1 })

    const timeline: VideoTimeline = {
      version: 1,
      clipCount: visual.length,
      trackOrder: visual.map((x) => x.nodeId),
      tracks,
      export: {
        fileName: input.title || 'video_timeline',
        resolution: '1080p',
        format: 'mp4',
        volume: 1,
        muted: false,
        keepFullAudioTail: false,
      },
    }
    const draftId = `vt_${randomUUID()}`
    const result = await transactGovernedCanvasOps(this.prisma, input.sessionId, () => ({
      ops: [
        {
          type: 'add_node' as const,
          payload: { id: draftId, nodeType: 'video', position: { x: 900, y: 120 }, data: {} },
        },
        ...tracks.map((t) => ({ type: 'add_edge' as const, payload: { source: t.nodeId, target: draftId } })),
        {
          type: 'update_node' as const,
          payload: { id: draftId, data: { title: input.title, status: 'draft', timeline } },
        },
      ],
    }), { onStaged: 'conflict' })
    if (result.outcome !== 'applied') return { ok: false, error: `canvas_write_${result.outcome}` }
    return {
      ok: true,
      data: { nodeId: draftId, trackCount: visual.length, estimatedVisualDurationSec: visualDurationSec(timeline) },
    }
  }

  private async readDraft(sessionId: string, userId: string, nodeId: string): Promise<{
    ok: boolean
    timeline?: VideoTimeline
    epoch?: number
    nodes?: CanvasLike['nodes']
    error?: string
  }> {
    const session = await this.ownedSession(sessionId, userId)
    const canvas = parseCanvas(session.canvasData)
    const node = canvas.nodes.find((n) => n.id === nodeId)
    if (!node || node.type !== 'video' || !node.data.timeline) return { ok: false, error: 'timeline_draft_not_found' }
    return {
      ok: true,
      timeline: node.data.timeline as VideoTimeline,
      epoch: Number(node.data.proposalEpoch ?? 0),
      nodes: canvas.nodes,
    }
  }

  async edit(input: { sessionId: string; userId: string; nodeId: string; ops: TimelineOp[]; save?: boolean }): Promise<TimelineResult> {
    const read = await this.readDraft(input.sessionId, input.userId, input.nodeId)
    if (!read.ok) return read
    // 双通道同构：所有 op 语义下沉到 @lnkpi/shared 的 applyTimelineOps，浮层预览与服务端写回同一份。
    // sources 供 add_visual/add_audio 校验 node_id 真实存在且类型合法（禁裸 URL 注入）。
    const sources = (read.nodes ?? []).map((n) => ({
      nodeId: n.id,
      type: n.type,
      title: String(n.data.title ?? ''),
      url: String(n.data.url ?? ''),
    }))
    const reduced = applyTimelineOps(read.timeline!, input.ops, {
      sources,
      nextId: () => `vtseg_${randomUUID()}`,
    })
    if (!reduced.ok) return { ok: false, error: reduced.error, opIndex: reduced.opIndex }
    const timeline = reduced.timeline!
    const patch: Record<string, unknown> = { timeline }
    if (reduced.requestsRender) {
      Object.assign(patch, {
        status: 'pending_confirm',
        proposalKind: 'video_timeline_render',
        proposalEpoch: (read.epoch ?? 0) + 1,
      })
    }
    const result = await transactGovernedCanvasOps(this.prisma, input.sessionId, () => ({
      ops: [{ type: 'update_node', payload: { id: input.nodeId, data: patch } }],
    }), { onStaged: 'conflict' })
    if (result.outcome !== 'applied') return { ok: false, error: `canvas_write_${result.outcome}` }
    return {
      ok: true,
      data: {
        nodeId: input.nodeId,
        visualDurationSec: visualDurationSec(timeline),
        appliedOpCount: input.ops.length,
      },
    }
  }

  async render(input: { sessionId: string; userId: string; nodeId: string }): Promise<TimelineResult> {
    if (!this.renderEnabled()) {
      throw new ServiceUnavailableException('VIDEO_TIMELINE_RENDER_ENABLED=false，渲染能力未启用')
    }
    const session = await this.ownedSession(input.sessionId, input.userId)
    const node = parseCanvas(session.canvasData).nodes.find((n) => n.id === input.nodeId)
    if (!node || node.data.status !== 'pending_confirm' || node.data.proposalKind !== 'video_timeline_render') {
      throw new BadRequestException('渲染需要先获得用户确认')
    }
    const timeline = node.data.timeline as VideoTimeline
    const errors = validateTimeline(timeline)
    if (errors.length) throw new BadRequestException(errors.join(','))
    // ⭐ 同一草稿的在途渲染幂等：editly 单任务约十余分钟，重复提交只会堆积必败/重复产物。
    const inFlight = await this.prisma.generationRecord.findFirst({
      where: {
        type: 'video_timeline_render',
        sessionId: input.sessionId,
        nodeId: input.nodeId,
        status: { in: ['queued', 'generating'] },
      },
      orderBy: { createdAt: 'desc' },
    })
    if (inFlight) {
      return {
        ok: true,
        data: {
          generationRecordId: inFlight.id,
          draftNodeId: input.nodeId,
          status: inFlight.status,
          deduplicated: true,
        },
      }
    }
    const record = await this.prisma.generationRecord.create({
      data: {
        userId: input.userId,
        type: 'video_timeline_render',
        prompt: String(node.data.title ?? 'video timeline'),
        model: 'editly@0.14.2',
        status: 'queued',
        sessionId: input.sessionId,
        nodeId: input.nodeId,
        metadata: JSON.stringify({ timeline, createdAt: new Date().toISOString() }),
      },
    })
    return {
      ok: true,
      data: { generationRecordId: record.id, draftNodeId: input.nodeId, status: 'queued' },
    }
  }
}
