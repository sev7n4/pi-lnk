import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common'
import { ArrayMaxSize, IsArray, IsIn, IsNumber, IsObject, IsOptional, IsString } from 'class-validator'
import type { Request } from 'express'
import { AgentInternalGuard } from './agent-internal.guard'
import { AuthGuard } from '../auth/auth.guard'
import { VideoTimelineService, type TimelineResult } from './video-timeline.service'
import { VideoFrameCaptureService, type FrameCaptureResult } from './video-frame-capture.service'
import { VideoThumbnailService, type ThumbnailResult } from './video-thumbnail.service'
import type { TimelineOp } from '@lnkpi/shared'

type AuthedRequest = Request & { user: { sub: string; phone: string } }

/**
 * P1.2 浏览器编辑端点 DTO。ops 用 @IsArray + @IsObject 保留数组内容不被 whitelist 剥掉；
 * 每个 op 的具体语义由共享 reducer（@lnkpi/shared applyTimelineOps）校验，不在 DTO 层深校验。
 * 不声明 userId 字段——全局 ValidationPipe whitelist 会剥离任何 body 注入的 userId。
 */
export class VideoTimelineEditDto {
  @IsString()
  sessionId!: string

  @IsString()
  nodeId!: string

  @IsArray()
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  ops!: TimelineOp[]

  @IsOptional()
  @IsNumber()
  proposalEpoch?: number

  @IsOptional()
  @IsIn(['manual', 'agent'])
  source?: 'manual' | 'agent'
}

/**
 * 内部端点统一包络（2026-12-08，生产实证修复）。
 *
 * 根因：pi-runtime 的 `NestClient.post` 只认 `{code:0,message,data}` 包络
 * （`services/pi-runtime/src/tools/nest-client.ts`：`payload.code !== 0` ⇒ 抛 envelope 错）。
 * 本控制器此前**直接返回 service 结果**，于是 runtime 侧必然报
 * `nest /agent/internal/video-timeline/create code=undefined: empty envelope`——
 * **哪怕服务端已经把成片合成节点写进画布**（副作用已发生）⇒ 工具结果谎报失败
 * ⇒ 模型重试 ⇒ 用户画布上留下重复产物（生产实证：探针轮次 X1，2 个一模一样的成片节点）。
 *
 * 约定来源：`agent-canvas-tools.controller.ts`（83 处 `{code:0,message:'ok',data}`）——
 * 本修复是**对齐既有约定**，不是新造机制（第一原则② 接线优先于新建）。
 *
 * ⚠️ `data` **展平** service 的内层 `data`：runtime 工具是 `result({ok:true, ...data})`，
 *    展平后模型拿到的 `nodeId` 在**顶层**（与 `upsert_media_node` 等画布工具同构，
 *    也与 `skills/video-timeline-editing/SKILL.md`「返回值 `nodeId` 是草稿节点」一致）。
 * ⚠️ 业务失败**不被吞掉**：`ok:false` 时 `data = {ok:false, error}`，
 *    runtime 侧展开覆盖 `ok` ⇒ 模型仍看到 `{"ok":false,"error":"..."}`。
 *
 * ⚠️ 浏览器通道（`VideoTimelineBrowserController`）**不包络**：Web 端
 *    `useVideoTimelineEdit.ts` 按 `post.data as {ok?, error?, data?}` 直接读原始体，
 *    `api.ts` 响应拦截器不解包 ⇒ 给浏览器通道加包络会打断 Web。
 */
function envelope(r: TimelineResult): { code: number; message: string; data: Record<string, unknown> } {
  return {
    code: 0,
    message: 'ok',
    data: r.ok ? (r.data ?? {}) : { ok: false, error: r.error },
  }
}

/** 帧截取双通道共用 DTO：不接受裸 URL / userId，一律由服务端从画布解析。 */
export class VideoFrameCaptureDto {
  @IsString()
  sessionId!: string

  @IsString()
  nodeId!: string

  @IsIn(['first', 'last', 'current', 'at'])
  mode!: 'first' | 'last' | 'current' | 'at'

  @IsOptional()
  @IsIn(['source', 'timeline'])
  scope?: 'source' | 'timeline'

  @IsOptional()
  @IsNumber()
  atSec?: number

  @IsOptional()
  @IsNumber()
  playheadSec?: number

  @IsOptional()
  @IsString()
  timelineNodeId?: string

  @IsOptional()
  @IsString()
  clipNodeId?: string
}

function captureEnvelope(r: FrameCaptureResult): { code: number; message: string; data: FrameCaptureResult } {
  return { code: 0, message: 'ok', data: r }
}

@Controller('agent/internal')
@UseGuards(AgentInternalGuard)
export class VideoTimelineController {
  constructor(
    private readonly service: VideoTimelineService,
    private readonly frameCapture: VideoFrameCaptureService,
  ) {}

  @Post('video-timeline/create')
  async create(@Body() dto: { sessionId: string; userId: string; title: string; sourceNodeIds: string[] }) {
    return envelope(await this.service.create(dto))
  }

  @Post('video-timeline/edit')
  async edit(@Body() dto: { sessionId: string; userId: string; nodeId: string; ops: TimelineOp[]; save?: boolean }) {
    return envelope(await this.service.edit(dto))
  }

  @Post('video-timeline/propose-render')
  async proposeRender(@Body() dto: { sessionId: string; userId: string; nodeId: string }) {
    return envelope(await this.service.edit({ ...dto, ops: [{ op: 'request_render' }] }))
  }

  @Post('video-timeline/render')
  async render(@Body() dto: { sessionId: string; userId: string; nodeId: string }) {
    return envelope(await this.service.render(dto))
  }

  /** agent 通道：与浏览器端点共用 VideoFrameCaptureService，统一 {code:0,message,data} 包络。 */
  @Post('video-timeline/capture-frame')
  async captureFrame(@Body() dto: VideoFrameCaptureDto & { userId: string }) {
    return captureEnvelope(await this.frameCapture.capture(dto))
  }
}

@Controller('video-timeline')
export class VideoTimelineBrowserController {
  constructor(
    private readonly service: VideoTimelineService,
    private readonly frameCapture: VideoFrameCaptureService,
    private readonly thumbnails: VideoThumbnailService,
  ) {}

  /** P1.2：手工浮层编辑写回，与 agent 通道共用 service.edit()/共享 reducer/事务写治理。 */
  @Post('edit')
  @UseGuards(AuthGuard)
  edit(@Req() req: AuthedRequest, @Body() dto: VideoTimelineEditDto) {
    return this.service.edit({
      sessionId: dto.sessionId,
      userId: req.user.sub,
      nodeId: dto.nodeId,
      ops: dto.ops,
    })
  }

  @Post('propose-render')
  @UseGuards(AuthGuard)
  proposeRender(@Req() req: AuthedRequest, @Body() dto: { sessionId: string; nodeId: string }) {
    return this.service.edit({
      sessionId: dto.sessionId,
      userId: req.user.sub,
      nodeId: dto.nodeId,
      ops: [{ op: 'request_render' }],
    })
  }

  @Post('render')
  @UseGuards(AuthGuard)
  render(@Req() req: AuthedRequest, @Body() dto: { sessionId: string; nodeId: string }) {
    return this.service.render({ sessionId: dto.sessionId, userId: req.user.sub, nodeId: dto.nodeId })
  }

  /** 浏览器通道：不包络（与既有 edit/render 一致），userId 只取自 AuthGuard。 */
  @Post('capture-frame')
  @UseGuards(AuthGuard)
  captureFrame(@Req() req: AuthedRequest, @Body() dto: VideoFrameCaptureDto) {
    return this.frameCapture.capture({ ...dto, userId: req.user.sub })
  }

  /**
   * 浏览器通道：片段缩略图条雪碧图（派生预览物，非权威资产）。
   * 不写画布 / 不建 Material ⇒ 不进治理白名单；URL 只从画布节点取。
   */
  @Post('thumbnails')
  @UseGuards(AuthGuard)
  getThumbnails(@Req() req: AuthedRequest, @Body() dto: ThumbnailRequestDto): Promise<ThumbnailResult> {
    return this.thumbnails.thumbnails({
      sessionId: dto?.sessionId,
      userId: req.user.sub,
      nodeId: dto?.nodeId,
      sourceInSec: Number(dto?.sourceInSec),
      sourceOutSec: Number(dto?.sourceOutSec),
      count: Number(dto?.count),
    })
  }
}

interface ThumbnailRequestDto {
  sessionId: string
  nodeId: string
  sourceInSec: number
  sourceOutSec: number
  count: number
}
