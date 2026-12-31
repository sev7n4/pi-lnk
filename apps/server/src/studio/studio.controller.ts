import { BadRequestException, Body, Controller, ForbiddenException, Get, Inject, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import { Type } from 'class-transformer'
import { IsArray, ArrayMaxSize, IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator'
import { AuthGuard } from '../auth/auth.guard'
import { MediaProbeService } from '../media/media-probe.service'
import { createCancelFlag } from '../points/charge-session'
import { PrismaService } from '../prisma/prisma.service'
import { checkMediaProbeRateLimit } from './media-probe-rate-limit'
import { isAllowedMediaProbeUrl } from './media-probe-url.util'
import { ImageSliceService } from './image-slice.service'
import { StudioService } from './studio.service'
import { VideoGenerationOrchestrator } from './video-generation.orchestrator'
import { resolveVideoStartRequest, type VideoStartBody } from './video-generation-request.util'
import { IMAGE2_EDIT_SIZES, IMAGE_EDIT_MODEL_KEYS } from '@lnkpi/shared'
import type { CanvasData } from '@lnkpi/shared'

class StudioRefDto {
  @IsString()
  refKey!: string

  @IsString()
  mediaType!: string

  @IsOptional()
  @IsString()
  label?: string

  @IsOptional()
  @IsString()
  text?: string

  @IsOptional()
  @IsString()
  url?: string
}

class CanvasScopeFields {
  @IsOptional()
  @IsString()
  sessionId?: string

  @IsOptional()
  @IsString()
  nodeId?: string
}

class GenerateImageDto extends CanvasScopeFields {
  @IsString()
  prompt!: string

  @IsOptional()
  @IsString()
  model?: string

  @IsOptional()
  @IsString()
  aspectRatio?: string

  @IsOptional()
  @IsString()
  resolution?: string

  @IsOptional()
  @IsNumber()
  count?: number

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StudioRefDto)
  refs?: StudioRefDto[]

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedKeys?: string[]
}

class GenerateVideoDto extends CanvasScopeFields {
  @IsString()
  prompt!: string

  @IsOptional()
  @IsString()
  model?: string

  @IsOptional()
  @IsNumber()
  duration?: number

  @IsOptional()
  @IsString()
  aspectRatio?: string

  @IsOptional()
  @IsString()
  resolution?: string

  @IsOptional()
  @IsString()
  crop?: string

  @IsOptional()
  @IsString()
  referenceImageUrl?: string

  @IsOptional()
  @IsString()
  videoMode?: string

  @IsOptional()
  @IsString()
  /** 第3刀：Seedance 2.5 任务类型（auto/reference/edit/extend）。 */
  videoTaskType?: string

  @IsOptional()
  @IsBoolean()
  /** 第3刀：样片两阶段（draft=true，仅 Seedance 2.5）。 */
  draft?: boolean

  @IsOptional()
  @IsBoolean()
  generateAudio?: boolean

  @IsOptional()
  @IsNumber()
  seed?: number

  @IsOptional()
  @IsString()
  negativePrompt?: string

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StudioRefDto)
  refs?: StudioRefDto[]

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedKeys?: string[]
}

export class GenerateAudioDto extends CanvasScopeFields {
  @IsString()
  text!: string

  @IsOptional()
  @IsString()
  model?: string

  @IsOptional()
  @IsString()
  voice?: string

  @IsOptional()
  @IsString()
  emotion?: string

  @IsOptional()
  @IsString()
  language?: string

  @IsOptional()
  @IsNumber()
  speed?: number

  @IsOptional()
  @IsNumber()
  volume?: number

  @IsOptional()
  @IsNumber()
  pitch?: number

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StudioRefDto)
  refs?: StudioRefDto[]

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedKeys?: string[]

  @IsOptional()
  @IsString()
  kind?: string

  @IsOptional()
  @IsArray()
  roles?: Array<{ role: string; voice: string }>

  @IsOptional()
  @IsArray()
  scripts?: Array<{ role?: string; text: string }>

  @IsOptional()
  @IsString()
  instruction?: string

  @IsOptional()
  @IsString()
  caption?: string

  @IsOptional()
  @IsString()
  lyrics?: string

  @IsOptional()
  @IsBoolean()
  instrumental?: boolean

  // ── Seed-Audio 1.5 显式任务参数（service options 类型已具备，此前 DTO/controller 漏传） ──
  @IsOptional()
  @IsString()
  taskType?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  include?: string[]

  @IsOptional()
  @IsBoolean()
  watermark?: boolean

  @IsOptional()
  @IsString()
  outputFormat?: string

  @IsOptional()
  @IsNumber()
  sampleRate?: number

  @IsOptional()
  @IsNumber()
  speechRate?: number

  @IsOptional()
  @IsNumber()
  loudnessRate?: number

  @IsOptional()
  @IsNumber()
  pitchRate?: number
}

class GenerateTextDto extends CanvasScopeFields {
  @IsString()
  prompt!: string

  @IsOptional()
  @IsString()
  model?: string

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StudioRefDto)
  refs?: StudioRefDto[]

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedKeys?: string[]

  @IsOptional()
  @IsBoolean()
  thinking?: boolean

  @IsOptional()
  @IsIn(['high', 'max'])
  thinkingEffort?: 'high' | 'max'
}

// 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
// GeneratePromptDto（prompt/model/guideSceneId/refs/mentionedKeys）与
// @Post('prompt/generate') 端点曾定义于此；studio.service 的 generatePrompt 同批删。

class ImageVariationDto extends CanvasScopeFields {
  @IsString()
  prompt!: string

  @IsOptional()
  @IsString()
  basePrompt?: string

  @IsOptional()
  @IsString()
  model?: string
}

/**
 * 扩图起止尺寸。宽容校验（2026-09-26 线上故障）：
 * 旧前端 bundle 在扩图链路发过 `outpaintTo: { width, height: null }`（NaN 经
 * JSON.stringify 变 null / undefined 丢 key），严格 IsNumber 直接 400
 * 「must be a number conforming to the specified constraints」，用户侧表现为
 * 重绘/扩图/元素编辑全部不可用。改为宽容：缺失/ null 放行（service 兜底回
 * baseDims），数字字符串由 @Type(() => Number) 收敛，其余非法值依旧拒绝。
 */
export class ImageEditDimsDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  width?: number

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  height?: number
}

export class ImageEditDto extends CanvasScopeFields {
  @IsString()
  prompt!: string

  @IsString()
  imageUrl!: string

  @IsString()
  maskUrl!: string

  @IsOptional()
  @IsIn([...IMAGE_EDIT_MODEL_KEYS])
  model?: string

  @IsOptional()
  @IsIn([...IMAGE2_EDIT_SIZES])
  size?: string

  @IsOptional()
  @IsIn(['inpaint', 'outpaint'])
  mode?: 'inpaint' | 'outpaint'

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  referenceImageUrls?: string[]

  @IsOptional()
  @ValidateNested()
  @Type(() => ImageEditDimsDto)
  outpaintFrom?: { width: number; height: number }

  @IsOptional()
  @ValidateNested()
  @Type(() => ImageEditDimsDto)
  outpaintTo?: { width: number; height: number }

  @IsOptional()
  @IsString()
  parentRecordId?: string

  @IsOptional()
  @IsString()
  parentVersionId?: string
}

class SegmentPointDto {
  @IsNumber()
  x!: number

  @IsNumber()
  y!: number

  @IsOptional()
  @IsIn([0, 1])
  label?: 0 | 1
}

class SegmentBoxDto {
  @IsNumber()
  x1!: number

  @IsNumber()
  y1!: number

  @IsNumber()
  x2!: number

  @IsNumber()
  y2!: number
}

/** 分割提示公共字段：旧单点 x/y 与新 points/box/dilate 并存，向后兼容。 */
class SegmentPromptFields {
  @IsOptional()
  @IsNumber()
  x?: number

  @IsOptional()
  @IsNumber()
  y?: number

  @IsOptional()
  @IsIn([0, 1])
  label?: 0 | 1

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => SegmentPointDto)
  @ArrayMaxSize(16)
  points?: SegmentPointDto[]

  @IsOptional()
  @ValidateNested()
  @Type(() => SegmentBoxDto)
  box?: SegmentBoxDto

  @IsOptional()
  @IsNumber()
  @Min(-64)
  @Max(64)
  dilate?: number
}

class ImageSegmentDto extends SegmentPromptFields {
  @IsString()
  imageUrl!: string
}

class ImageMattingDto {
  @IsString()
  imageUrl!: string
}

class ElementRecognizeDto extends SegmentPromptFields {
  @IsString()
  imageUrl!: string

  @IsOptional()
  @IsString()
  model?: string
}

class ImageSliceDto {
  @IsString()
  @IsNotEmpty()
  sourceUrl!: string

  @IsNumber()
  cols!: number

  @IsNumber()
  rows!: number

  @IsString()
  @IsNotEmpty()
  sessionId!: string
}

@Controller('studio')
export class StudioController {
  constructor(
    @Inject(StudioService) private readonly studioService: StudioService,
    @Inject(VideoGenerationOrchestrator) private readonly videoOrchestrator: VideoGenerationOrchestrator,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(MediaProbeService) private readonly mediaProbeService: MediaProbeService,
    @Inject(ImageSliceService) private readonly imageSliceService: ImageSliceService,
  ) {}

  private parseCanvas(raw: string | null | undefined): CanvasData {
    if (!raw) return { nodes: [], edges: [] }
    try {
      return JSON.parse(raw) as CanvasData
    } catch {
      return { nodes: [], edges: [] }
    }
  }

  @Get('generations')
  @UseGuards(AuthGuard)
  async list(
    @Req() req: { user: { sub: string } },
    @Query('type') type?: string,
    @Query('sessionId') sessionId?: string,
  ) {
    const data = await this.studioService.listGenerations(req.user.sub, type, sessionId)
    return { code: 0, message: 'ok', data }
  }

  @Post('text/generate')
  @UseGuards(AuthGuard)
  async generateText(
    @Req() req: { user: { sub: string }; on(event: string, cb: () => void): void; aborted?: boolean },
    @Body() dto: GenerateTextDto,
  ) {
    const cancel = createCancelFlag(req)
    const data = await this.studioService.generateText(
      req.user.sub,
      dto.prompt,
      dto.model,
      dto.refs,
      dto.mentionedKeys,
      cancel,
      dto.thinking,
      dto.thinkingEffort,
      { sessionId: dto.sessionId, nodeId: dto.nodeId },
    )
    return { code: 0, message: 'ok', data }
  }

  // 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
  // @Post('prompt/generate')（→ studioService.generatePrompt，GeneratePromptDto：
  // prompt/model/guideSceneId/refs/mentionedKeys/sessionId/nodeId）曾定义于此；
  // studio.service 的 generatePrompt 同批删。文案生成走 text/generate。

  @Post('image/variation')
  @UseGuards(AuthGuard)
  async imageVariation(
    @Req() req: { user: { sub: string }; on(event: string, cb: () => void): void; aborted?: boolean },
    @Body() dto: ImageVariationDto,
  ) {
    const cancel = createCancelFlag(req)
    const data = await this.studioService.generateImageVariation(
      req.user.sub,
      dto.prompt,
      dto.basePrompt,
      dto.model,
      cancel,
      { sessionId: dto.sessionId, nodeId: dto.nodeId },
    )
    return { code: 0, message: 'ok', data }
  }

  @Post('image/edit')
  @UseGuards(AuthGuard)
  async editImage(
    @Req() req: { user: { sub: string }; on(event: string, cb: () => void): void; aborted?: boolean },
    @Body() dto: ImageEditDto,
  ) {
    const cancel = createCancelFlag(req)
    const data = await this.studioService.editImage(
      req.user.sub,
      {
        prompt: dto.prompt,
        imageUrl: dto.imageUrl,
        maskUrl: dto.maskUrl,
        model: dto.model,
        size: dto.size,
        mode: dto.mode,
        referenceImageUrls: dto.referenceImageUrls,
        sessionId: dto.sessionId,
        nodeId: dto.nodeId,
        parentRecordId: dto.parentRecordId,
        parentVersionId: dto.parentVersionId,
      },
      cancel,
    )
    return { code: 0, message: 'ok', data }
  }

  @Post('image/segment')
  @UseGuards(AuthGuard)
  async segmentImage(
    @Req() req: { user: { sub: string } },
    @Body() dto: ImageSegmentDto,
  ) {
    const data = await this.studioService.segmentImage(req.user.sub, {
      imageUrl: dto.imageUrl,
      x: dto.x,
      y: dto.y,
      label: dto.label,
      points: dto.points,
      box: dto.box,
      dilate: dto.dilate,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('image/matting')
  @UseGuards(AuthGuard)
  async mattingImage(
    @Req() req: { user: { sub: string } },
    @Body() dto: ImageMattingDto,
  ) {
    const data = await this.studioService.mattingImage(req.user.sub, { imageUrl: dto.imageUrl })
    return { code: 0, message: 'ok', data }
  }

  /** 元素编辑焦点识别：点选 → SAM 分割对象蒙版 + 识图命名（元素编辑链路专用）。 */
  @Post('element-recognize')
  @UseGuards(AuthGuard)
  async elementRecognize(
    @Req() req: { user: { sub: string } },
    @Body() dto: ElementRecognizeDto,
  ) {
    const data = await this.studioService.elementRecognize(req.user.sub, {
      imageUrl: dto.imageUrl,
      x: dto.x,
      y: dto.y,
      label: dto.label,
      points: dto.points,
      box: dto.box,
      dilate: dto.dilate,
      model: dto.model,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('image/slice')
  @UseGuards(AuthGuard)
  async sliceImage(
    @Req() req: { user: { sub: string } },
    @Body() dto: ImageSliceDto,
  ) {
    const data = await this.imageSliceService.slice({
      userId: req.user.sub,
      sourceUrl: dto.sourceUrl,
      cols: dto.cols,
      rows: dto.rows,
      sessionId: dto.sessionId,
    })
    return { code: 0, message: 'ok', data }
  }

  @Get('generations/:id/diagnostic')
  @UseGuards(AuthGuard)
  async generationDiagnostic(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    const data = await this.studioService.getGenerationDiagnostic(req.user.sub, id)
    return { data }
  }

  @Get('generations/:id')
  @UseGuards(AuthGuard)
  async getGeneration(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    const data = await this.studioService.getGeneration(req.user.sub, id)
    return { code: 0, message: 'ok', data }
  }

  @Get('media-probe')
  @UseGuards(AuthGuard)
  async mediaProbe(@Req() req: { user: { sub: string } }, @Query('url') url?: string) {
    const trimmed = url?.trim()
    if (!trimmed) {
      throw new BadRequestException('缺少 url')
    }
    if (!isAllowedMediaProbeUrl(trimmed)) {
      throw new BadRequestException('URL 不在允许范围内')
    }
    checkMediaProbeRateLimit(req.user.sub)
    const data = await this.mediaProbeService.probeUrl(trimmed)
    return { code: 0, message: 'ok', data }
  }

  @Post('image/generate')
  @UseGuards(AuthGuard)
  async generateImage(@Req() req: { user: { sub: string } }, @Body() dto: GenerateImageDto) {
    // Async mode: returns a `generating` record; client polls. Disconnect must
    // not cancel the background generation, so no cancel flag here.
    const data = await this.studioService.generateImage(
      req.user.sub,
      dto.prompt,
      dto.model,
      dto.aspectRatio,
      dto.refs,
      dto.mentionedKeys,
      dto.resolution,
      dto.count,
      { sessionId: dto.sessionId, nodeId: dto.nodeId },
    )
    return { code: 0, message: 'ok', data }
  }

  @Post('video/start')
  @UseGuards(AuthGuard)
  async startVideoGeneration(@Req() req: { user: { sub: string } }, @Body() dto: GenerateVideoDto) {
    let canvas: CanvasData | undefined
    if (dto.sessionId?.trim()) {
      const session = await this.prisma.session.findUnique({ where: { id: dto.sessionId } })
      if (!session) throw new NotFoundException('会话不存在')
      if (session.userId !== req.user.sub) throw new ForbiddenException()
      canvas = this.parseCanvas(session.canvasData)
    }

    const { request, legacyReferenceImageUrl } = resolveVideoStartRequest({
      body: dto as VideoStartBody,
      canvas,
      sessionId: dto.sessionId,
      nodeId: dto.nodeId,
    })

    const started = await this.videoOrchestrator.start(
      req.user.sub,
      request,
      // ⚠️ `persist` 是给「无头/ 服务端渲染」场景预留的写回钩子，本期**刻意 no-op**。
      //
      // 为什么不让后端写画布（2026-10-04 复核后的决策，勿"顺手实现"）：
      //  1. **前端已经在做**：拿到本响应后 3 行内就自己 patch 了
      //     （`useNodeGeneration.ts:1097` → `patchNodeData({ generationRecordId })`），
      //     用户体验完全正常 —— 这也是该缺陷至今未被用户报出的原因。
      //  2. **会被覆盖**：画布 SSOT 在前端（`saveCanvas` 整份覆盖，AGENTS.md）。
      //     后端刚写完，前端下一次 saveCanvas 就整份盖掉 ⇒ 白写，且引入双写竞态。
      //  3. **本仓后端零画布写入能力**：`stageCanvasActions` 的测试名即
      //     `accumulates without changing canvasData`（只累积 stagedActions）。
      //  4. **`add_node` 有两份 applier 必须同步**（AGENTS.md 红线）；
      //     再加一份 = 第三份 ⇒ 违反既有设计。
      //  5. **无法验收**：写测试证明「画布被更新」会被前端覆盖 ⇒ 必然假绿。
      //
      // 若将来引入服务端渲染 / 无头生成（无前端可patch），再在此处接 applier，
      // 并同时处理 `VideoGenerationStartResult.actions` —— 该字段目前前端
      // 类型声明里根本没有（只声明了 `GenerationRecord & { generationStartedAt }`），
      // 是一条纯冗余通道。
      async () => {},
      legacyReferenceImageUrl,
    )

    return {
      code: 0,
      message: 'ok',
      data: {
        id: started.generationRecordId,
        type: 'video',
        prompt: request.prompt,
        model: request.model ?? null,
        status: started.status,
        url: null,
        generationStartedAt: started.generationStartedAt,
        sessionId: request.scope.sessionId || null,
        nodeId: request.scope.nodeId || null,
        createdAt: started.generationStartedAt,
      },
    }
  }

  @Post('video/generate')
  @UseGuards(AuthGuard)
  async generateVideo(@Req() req: { user: { sub: string } }, @Body() dto: GenerateVideoDto) {
    const data = await this.studioService.generateVideo(
      req.user.sub,
      dto.prompt,
      dto.model,
      dto.duration,
      dto.aspectRatio,
      dto.refs,
      dto.mentionedKeys,
      dto.resolution,
      dto.crop,
      dto.referenceImageUrl,
      { sessionId: dto.sessionId, nodeId: dto.nodeId },
      dto.videoMode,
      dto.generateAudio,
      dto.seed,
      dto.negativePrompt,
    )
    return { code: 0, message: 'ok', data }
  }

  @Post('audio/generate')
  @UseGuards(AuthGuard)
  async generateAudio(
    @Req() req: { user: { sub: string }; on(event: string, cb: () => void): void; aborted?: boolean },
    @Body() dto: GenerateAudioDto,
  ) {
    const cancel = createCancelFlag(req)
    const data = await this.studioService.generateAudio(
      req.user.sub,
      dto.text,
      {
        model: dto.model,
        voice: dto.voice,
        emotion: dto.emotion,
        language: dto.language,
        speed: dto.speed,
        volume: dto.volume,
        pitch: dto.pitch,
        kind: dto.kind,
        roles: dto.roles,
        scripts: dto.scripts,
        instruction: dto.instruction,
        caption: dto.caption,
        lyrics: dto.lyrics,
        instrumental: dto.instrumental,
        taskType: dto.taskType,
        include: dto.include,
        watermark: dto.watermark,
        outputFormat: dto.outputFormat,
        sampleRate: dto.sampleRate,
        speechRate: dto.speechRate,
        loudnessRate: dto.loudnessRate,
        pitchRate: dto.pitchRate,
      },
      dto.refs,
      dto.mentionedKeys,
      cancel,
      { sessionId: dto.sessionId, nodeId: dto.nodeId },
    )
    return { code: 0, message: 'ok', data }
  }

  @Post('generations/:id/confirm-platform-fallback')
  @UseGuards(AuthGuard)
  async confirmPlatformFallback(
    @Req() req: { user: { sub: string }; on(event: string, cb: () => void): void; aborted?: boolean },
    @Param('id') id: string,
  ) {
    const cancel = createCancelFlag(req)
    const data = await this.studioService.confirmPlatformFallback(req.user.sub, id, cancel)
    return { code: 0, message: 'ok', data }
  }

  @Post('generations/:id/cancel-platform-fallback')
  @UseGuards(AuthGuard)
  async cancelPlatformFallback(
    @Req() req: { user: { sub: string } },
    @Param('id') id: string,
  ) {
    const data = await this.studioService.cancelPlatformFallback(req.user.sub, id)
    return { code: 0, message: 'ok', data }
  }

  @Post('generations/:id/cancel')
  @UseGuards(AuthGuard)
  async cancelGeneration(@Req() req: { user: { sub: string } }, @Param('id') id: string) {
    const data = await this.studioService.cancelGeneration(req.user.sub, id)
    return { code: 0, message: 'ok', data }
  }
}
