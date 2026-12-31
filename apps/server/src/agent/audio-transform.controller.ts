import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common'
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator'
import type { Request } from 'express'
import { AuthGuard } from '../auth/auth.guard'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

type AuthedRequest = Request & { user: { sub: string; phone: string } }

/**
 * Seed-Audio 1.5 资产变换（分轨 / 翻配）**用户态**发起 DTO。
 *
 * 不声明 `userId` 字段：全局 ValidationPipe whitelist 会剥离任何 body 注入的 userId，
 * 归属只取 `req.user.sub`（与 `VideoTimelineEditDto` 同纪律）。
 * 参数语义校验（prompt 必填/禁传、语种码表、术语表互斥与上限等）由
 * `buildAudioTransformLaunch` 纯函数统一负责，DTO 层只做类型与枚举边界。
 */
export class StartAudioTransformDto {
  @IsString()
  sessionId!: string

  @IsString()
  sourceNodeId!: string

  @IsIn(['separate_audio', 'dubbing_video'])
  taskType!: 'separate_audio' | 'dubbing_video'

  @IsOptional()
  @IsString()
  model?: string

  /** 仅分轨使用；翻配传即被 service 拒绝。 */
  @IsOptional()
  @IsString()
  prompt?: string

  /** 仅翻配必填（30 语种短码，见 shared `SEED_AUDIO_DUBBING_LANGUAGES`）。 */
  @IsOptional()
  @IsString()
  targetLanguage?: string

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsObject({ each: true })
  glossary?: Array<{ source: string; target?: string }>

  @IsOptional()
  @IsString()
  customSubtitleUrl?: string

  @IsOptional()
  @IsIn(['off', 'low', 'medium', 'high'])
  dialogueEnhancement?: 'off' | 'low' | 'medium' | 'high'

  @IsOptional()
  @IsIn(['fixed', 'adaptive'])
  loudnessMode?: 'fixed' | 'adaptive'

  /** 翻配是否同时输出成片视频；缺省 true。 */
  @IsOptional()
  @IsBoolean()
  includeVideo?: boolean

  @IsOptional()
  @IsString()
  outputFormat?: string

  @IsOptional()
  @IsNumber()
  sampleRate?: number
}

/**
 * 浏览器通道：Seed-Audio 资产变换发起（dock 点击即执行，不经 propose / pending_confirm）。
 *
 * 不包络 `{code,data}`：Web 端 `api`（axios）响应拦截器不解包，按原始体读
 * `{ anchorNodeId, status }`（与 `VideoTimelineBrowserController` 同先例）。
 */
@Controller('audio-transform')
export class AudioTransformController {
  constructor(private readonly tools: AgentCanvasToolsService) {}

  @Post('start')
  @UseGuards(AuthGuard)
  start(@Req() req: AuthedRequest, @Body() dto: StartAudioTransformDto) {
    return this.tools.startUserAudioTransform({
      sessionId: dto.sessionId,
      userId: req.user.sub,
      sourceNodeId: dto.sourceNodeId,
      taskType: dto.taskType,
      ...(dto.model !== undefined ? { model: dto.model } : {}),
      ...(dto.prompt !== undefined ? { prompt: dto.prompt } : {}),
      ...(dto.targetLanguage !== undefined ? { targetLanguage: dto.targetLanguage } : {}),
      ...(dto.glossary !== undefined ? { glossary: dto.glossary } : {}),
      ...(dto.customSubtitleUrl !== undefined ? { customSubtitleUrl: dto.customSubtitleUrl } : {}),
      ...(dto.dialogueEnhancement !== undefined ? { dialogueEnhancement: dto.dialogueEnhancement } : {}),
      ...(dto.loudnessMode !== undefined ? { loudnessMode: dto.loudnessMode } : {}),
      ...(dto.includeVideo !== undefined ? { includeVideo: dto.includeVideo } : {}),
      ...(dto.outputFormat !== undefined ? { outputFormat: dto.outputFormat } : {}),
      ...(dto.sampleRate !== undefined ? { sampleRate: dto.sampleRate } : {}),
    })
  }
}
