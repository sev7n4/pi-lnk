import { Body, Controller, Inject, Optional, Post, UseGuards } from '@nestjs/common'
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { TEXT_NODE_FORMATS, type VideoPromptPresetData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { AgentCanvasToolsService, BATCH_NODES_MAX } from './agent-canvas-tools.service'
import { CanvasService } from '../canvas/canvas.service'
import { AgentInternalGuard } from './agent-internal.guard'
import { CompositionService, type PreviewCompositionInput } from './composition.service'
import { WorkflowRecipeService } from './workflow-recipe.service'
import { AgentMemoryService, type AgentMemoryScope, type AgentMemoryScopeFilter } from './agent-memory.service'
import { DeliveryExecutionService } from './delivery-execution.service'
import { DeliveryRunnerDriver } from './delivery-runner.driver'

// 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
// UpsertPromptNodeDto（sessionId/userId/nodeId/prompt/content/position/stage）与
// upsert-prompt-node 端点曾在此；随 prompt 节点下线整链移除（pi-runtime upsert_prompt_node
// 工具同批删）。文案节点写入统一走 upsert-media-node(targetType="text")。

class UpsertMediaNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsIn(['image', 'video', 'text', 'audio'])
  targetType!: 'image' | 'video' | 'text' | 'audio'

  @IsString()
  prompt!: string

  @IsOptional()
  @IsString()
  title?: string

  @IsOptional()
  @IsString()
  nodeId?: string

  /**
   * 文本节点正文（spec 2026-12-16 §4 闸门二）。
   *
   * 事故 `cmxpmwjrh0b4ao201ealwkll2`：skill 明文教模型「upsert_media_node（prompt 作标题、
   * content 为正文）」，而本工具**从未声明 content** ⇒ 模型照做 ⇒ 正文在工具边界上蒸发
   * ⇒ agent 拿入参回声宣称「已写好」。本字段把「建即带正文」这项能力**回归**到现役工具
   * （不新增工具、不复活已下线的 upsert_prompt_node）。
   *
   * 服务端语义约束：仅 text 节点可携带（媒体节点传 content ⇒ fail-closed 400），
   * 与 `setNodeContent` 既有拒绝规则（agent-canvas-tools.service.ts:2051）同源。
   */
  @IsOptional()
  @IsString()
  content?: string

  /** 正文格式（仅 text）；与 content 同现时用于声明 content 的渲染格式。 */
  @IsOptional()
  @IsString()
  format?: string

  /**
   * 2027-01-01（spec 2027-01-01-storyboard-script-reachability §2 B）：分镜表 text 节点的
   * 机检输入元数据（**只允许** modelKey / gatewayModelId，白名单在 service 里 fail-closed 校验）。
   *
   * 用 `@IsObject()` 而非嵌套 DTO 类：全局 ValidationPipe 是 `whitelist: true`，嵌套 DTO 会把
   * 白名单外的键**静默剥掉**（`script` / `table` 之类传进来就消失，不报错）——那正好是
   * 「不静默丢弃」纪律要拦的形态。保留原对象让 service 逐键报 400。
   */
  @IsOptional()
  @IsObject()
  storyboard?: Record<string, unknown>

  @IsOptional()
  position?: { x: number; y: number }

  @IsOptional()
  @IsBoolean()
  stage?: boolean

  /**
   * 缺陷2 Part A（2027-01-02 spec d2-media-params-and-incomplete-media §2.1）：
   * 画幅参数透传（仅 image 节点合法；白名单校验在 service，fail-closed 400）。
   * E2E R4 实证：不透传 ⇒ 用户「竖版 9:16」被账号 prefs 默认静默覆盖。
   */
  @IsOptional()
  @IsString()
  imageAspect?: string

  /** 画幅参数透传（仅 video 节点合法；落到 videoSettings.aspectRatio）。 */
  @IsOptional()
  @IsString()
  videoAspect?: string
}

/**
 * propose_generation 内联生成参数（2026-11-03 民谣音乐事故）：agent 在提议时携带的
 * 音频参数，propose 时由服务端校验后落到节点 data（audio* 字段）——确认后的
 * start-* 走既有「节点参数」通道自然读到，确认链路零改动。
 * 容量上限防滥用（scripts 大段文本/巨型数组直接 400，不落库）。
 */
class ProposeInlineAudioScriptDto {
  @IsOptional()
  @IsString()
  @Length(1, 50)
  role?: string

  @IsString()
  @Length(1, 2000)
  text!: string
}

class ProposeInlineAudioRoleDto {
  @IsString()
  @Length(1, 50)
  role!: string

  @IsString()
  @Length(1, 100)
  voice!: string
}

class ProposeInlineParamsDto {
  @IsOptional()
  @IsIn(['voice', 'design', 'music'])
  kind?: string

  @IsOptional()
  @IsString()
  @Length(1, 100)
  voice?: string

  @IsOptional()
  @IsString()
  @Length(1, 100)
  emotion?: string

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ProposeInlineAudioRoleDto)
  roles?: ProposeInlineAudioRoleDto[]

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ProposeInlineAudioScriptDto)
  scripts?: ProposeInlineAudioScriptDto[]

  @IsOptional()
  @IsString()
  @Length(1, 500)
  instruction?: string

  @IsOptional()
  @IsString()
  @Length(1, 500)
  caption?: string

  @IsOptional()
  @IsString()
  @Length(1, 6000)
  lyrics?: string

  /**
   * Seed-Audio 1.5 显式任务类（P0）。只有生成类走 propose+run_audio_generation；
   * 分轨/翻配走各自的专用工具（不在此入口）。缺省 ⇒ 不落字段（存量调用不变）。
   */
  @IsOptional()
  @IsIn(['text_to_audio', 'reference_audio', 'reference_image', 'reference_video'])
  task_type?: string

  @IsOptional()
  @IsBoolean()
  instrumental?: boolean

  // ── Seed-Audio 1.5（方舟）显式任务字段（2026-12-31 P0）──
  @IsOptional()
  @IsString()
  taskType?: string

  @IsOptional()
  @IsArray()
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

export class ProposeGenerationDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /**
   * RB-D5（spec 2026-10-13-sidebar-ref-bind-invariant-design.md）：本轮侧栏图片附件计数
   * （runtime tc.attachments 中 mediaType==='image'）。旧 runtime 不发 ⇒ undefined 门禁关
   * （部署窗口期向后兼容，Ruling 6）。
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  sidebarImageCount?: number

  /**
   * 内联生成参数（2026-11-03）：只收音频（image/video 的参数面已有
   * set_node_generation_params 覆盖，audio 的 scripts/roles/lyrics 是唯一缺口）。
   * 缺省/undefined ⇒ 存量调用逐字节不变。
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => ProposeInlineParamsDto)
  params?: ProposeInlineParamsDto

  /**
   * 交付计划（A4a 产出方，spec 2026-12-09-one-confirm-video-chain-design §4.2）：
   * 模型随提议携带的**结构化**交付计划，服务端校验后落 node data.deliveryPlan
   * （A3 执行收据的唯一权威来源 / A4b「按计划执行」的 SSOT）。
   *
   * 刻意用 `@IsObject()` 而非逐字段 DTO：计划结构的唯一口径是 shared 的
   * `validateDeliveryPlan`，DTO 层只保证「是个对象」—— 逐字段 class-validator
   * 等于把口径复制一份到 Nest，两份口径迟早漂移。
   * ⚠️ 两个装饰器缺一不可：缺 `@IsObject()` ⇒ `whitelist: true` 静默剥掉该字段
   * （不报错，表现为「模型传了计划、服务端永远拿到 undefined」）；
   * 缺 `@IsOptional()` ⇒ 未携带计划的存量调用整体 400。
   */
  @IsOptional()
  @IsObject()
  deliveryPlan?: Record<string, unknown>
}

class ClearProposeGenerationDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string
}

class SessionNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  nodeId!: string
}

/**
 * 交付执行事务的启动/查询入参（A4b）。
 *
 * ⚠️ `userId` 必填：服务端要按 `sessionId + userId` 校验归属
 * （与既有内部端点同口径：伪造 userId 会被外键/归属校验挡住）。
 */
class DeliveryExecutionDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string
}

class SessionOnlyDto {
  @IsString()
  sessionId!: string
}

/** D-1：资产契约快照查询（与 get-canvas-summary 同款 SessionOnly 形态）。 */
export class GetAssetContractSnapshotDto {
  @IsString()
  sessionId!: string
}

class ReadMediaDto {
  @IsString()
  url!: string
}

/** VoiceStudio P2：read_audio（spec 2026-11-24-voicestudio-p1p2 §5.2）。url 直达或 nodeId+sessionId 经画布 SSOT 解析。 */
class ReadAudioDto {
  @IsOptional()
  @IsString()
  url?: string

  @IsOptional()
  @IsString()
  sessionId?: string

  @IsOptional()
  @IsString()
  nodeId?: string
}

/** VoiceStudio P3：克隆/设计音色合规台账登记（spec §6#3）。幂等 upsert（userId+profileId）。 */
class RegisterVoiceProfileDto {
  @IsString()
  userId!: string

  @IsString()
  profileId!: string

  @IsString()
  profileName!: string

  @IsOptional()
  @IsString()
  displayName?: string

  @IsString()
  source!: string

  @IsOptional()
  @IsString()
  refUrl?: string
}

class GetAgentMessagesDto {
  @IsString()
  sessionId!: string

  @IsString()
  threadId!: string
}

class BatchNodeItemDto {
  @IsString()
  key!: string

  @IsString()
  title!: string

  // ⭐ 与 UpsertMediaNodeDto 同款：targetType 必须落在 NodeType 4 项内。
  //   已下线类型（prompt/group/shot/sceneComposer/mediaInput）不得再被生产出来。
  //   （service 层也有同款运行时校验兜底——DTO 只在走 HTTP 时生效，内部调用绕过 DTO。）
  @IsIn(['image', 'video', 'audio', 'text'])
  targetType!: 'image' | 'video' | 'audio' | 'text'

  @IsOptional()
  @IsString()
  prompt?: string

  @IsOptional()
  position?: { x: number; y: number }

  @IsOptional()
  @IsString()
  pipeline?: string

  @IsOptional()
  @IsString()
  imageAspect?: string

  @IsOptional()
  videoSettings?: {
    aspectRatio?: string
    duration?: number
    resolution?: string
    crop?: string
    generateAudio?: boolean
  }

  @IsOptional()
  @IsString()
  videoMode?: string

  @IsOptional()
  @IsString()
  referenceImageUrl?: string

  @IsOptional()
  @IsString()
  guideSceneId?: string

  @IsOptional()
  @IsString()
  guideEditIntentId?: string

  // 文本节点内容格式白名单（规格 §4.4）：仅 text 节点合法；service 层复检兜底绕 HTTP 的内部调用。
  @IsOptional()
  @IsIn([...TEXT_NODE_FORMATS])
  format?: string
}

class AddNodesBatchDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  /** SP-A：单批节点上限（pi 工具 create_nodes_batch 同值；与先例 connect_nodes ≤20 / delete_nodes ≤50 同模式）。 */
  @IsArray()
  @ArrayMaxSize(BATCH_NODES_MAX)
  @ValidateNested({ each: true })
  @Type(() => BatchNodeItemDto)
  items!: BatchNodeItemDto[]

  /** SP-A：批内连边（端点为本批 key 或既有节点 id）。上限取节点上限×2 作兜底，合法请求不会被卡。 */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EdgeDto)
  @ArrayMaxSize(BATCH_NODES_MAX * 2)
  edges?: EdgeDto[]

  @IsOptional()
  @IsBoolean()
  stage?: boolean
}

class EdgeDto {
  @IsString()
  source!: string

  @IsString()
  target!: string
}

class ConnectNodesDto {
  @IsString()
  sessionId!: string

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EdgeDto)
  edges!: EdgeDto[]

  @IsOptional()
  @IsBoolean()
  stage?: boolean
}

// W31: Remove nodes DTO
class RemoveNodesDto {
  @IsString()
  sessionId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]

  @IsOptional()
  @IsBoolean()
  stage?: boolean
}

// P1 memory（spec2026-09-29）；作用域隔离见 spec 2026-10-03-agent-memory-scope-isolation-design.md。
// ⚠️全局 ValidationPipe 带 whitelist:true——**这里没声明的字段会被静默剥离**。
// sessionId / scope 必须显式声明，否则 pi-runtime 传了也到不了 service，且不报错。
export class SaveMemoryDto {
  @IsString()
  userId!: string

  @IsString()
  content!: string

  /** 画布会话 id（Session.id，非 pi 会话键）。缺省时 service 降级为 user 作用域。 */
  @IsOptional()
  @IsString()
  sessionId?: string

  /** 缺省= canvas（本画布）；显式 'user' 才跨画布。 */
  @IsOptional()
  @IsIn(['canvas', 'user'])
  scope?: AgentMemoryScope
}

export class SearchMemoryDto {
  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  query?: string

  @IsOptional()
  @IsNumber()
  limit?: number

  /** 当前画布会话 id，用于 scope='canvas' 过滤与 crossCanvas 判定。 */
  @IsOptional()
  @IsString()
  sessionId?: string

  /** 缺省= 'any'（不限，但跨画布条目带 crossCanvas 标记）。 */
  @IsOptional()
  @IsIn(['canvas', 'user', 'any'])
  scope?: AgentMemoryScopeFilter
}

/** Phase3 F（spec 2026-10-08-pilnk-memory-product-adoption-scope.md §5 F）：删除请求体。 */
export class DeleteMemoryDto {
  @IsString()
  userId!: string

  @IsString()
  memoryId!: string
}

// W32: Remove edges DTO
class RemoveEdgesDto {
  @IsString()
  sessionId!: string

  // spec S8：带 userId 时校验画布归属；缺省保持旧行为（既有调用方兼容）
  @IsOptional()
  @IsString()
  userId?: string

  @IsArray()
  @IsString({ each: true })
  edgeIds!: string[]

  @IsOptional()
  @IsBoolean()
  stage?: boolean
}

class SetNodePromptDto {
  @IsString()
  sessionId!: string

  @IsString()
  nodeId!: string

  @IsString()
  prompt!: string

  // P0 修复：modify 模式 upsert 节点时同时更新标题（可选）
  @IsOptional()
  @IsString()
  title?: string

  @IsOptional()
  @IsBoolean()
  stage?: boolean
}

class SetNodeContentDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  @IsString()
  content!: string

  @IsOptional()
  @IsBoolean()
  stage?: boolean

  // 文本节点内容格式白名单（规格 §4.4）：仅 text 节点合法；service 层复检兜底绕 HTTP 的内部调用。
  @IsOptional()
  @IsIn([...TEXT_NODE_FORMATS])
  format?: string
}

export class UpdateNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /** 白名单 patch（title / imageModel / videoModel / textModel / audioModel）；由 service 校验 */
  @IsObject()
  patch!: Record<string, unknown>
}

export class SetNodeGenerationParamsDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /**
   * 生成参数（按节点模态白名单 + 枚举/区间校验，全部在 service 的纯函数里）。
   * 刻意用 `@IsObject()` 而非逐字段 DTO：模态不同字段集不同，
   * 逐字段 class-validator 只会把「合法但不属于当前模态」提前打成 400，
   * 而 service 需要拿到它才能回 `allowed` 清单让模型自纠。
   */
  @IsObject()
  params!: Record<string, unknown>
}

export class SetVideoPromptPresetDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /** 六维 preset 结构由 shared contract 校验；此处保留原始对象以给出可行动 reason。 */
  @IsObject()
  preset!: Record<string, unknown>
}

export class ListGenerationScenesDto {
  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  modality?: string

  @IsOptional()
  @IsString()
  sceneId?: string
}

class AttachRefsDto {
  @IsString()
  sessionId!: string

  @IsString()
  nodeId!: string

  @IsArray()
  @IsString({ each: true })
  refOrder!: string[]
}

class ApplySidebarAttachmentsDto {
  @IsString()
  sessionId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]

  @IsArray()
  attachments!: Record<string, unknown>[]

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  refOrder?: string[]

  @IsString()
  mode!: 'localRefs' | 'attach_edges'

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  mentionedKeys?: string[]
}

class UpdateNodesBatchItemDto {
  @IsString()
  nodeId!: string

  patch!: Record<string, unknown>
}

class UpdateNodesBatchDto {
  @IsString()
  sessionId!: string

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateNodesBatchItemDto)
  items!: UpdateNodesBatchItemDto[]
}

class RunImageGenerationDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /**
   * P1-B B6（spec 2026-11-01-p1b-generation-job-design §4.1 幂等/epoch）：propose
   * 确认链携带的提议纪元。缺省（手动生成 / run_* 兼容端点 / 老客户端）⇒ 跳过校验；
   * 携带且与节点当前 `data.proposalEpoch` 不等 ⇒ 409（撤回重提后迟到确认被拒）。
   * ⚠️ 必须有装饰器 —— `whitelist: true` 会静默剥掉无装饰器字段。
   */
  @IsOptional()
  @IsNumber()
  proposalEpoch?: number
}

/**
 * 音频生成（`run-audio-generation`）的 body：在 run 通用三字段之后**追加**音频二阶分类
 * 与内联参数。⚠️ 字段必须有装饰器 —— `main.ts:30` 的 `whitelist: true` 会**静默剥掉**
 * 无装饰器的字段（不报错、不提示），表现为「工具传了 roles，服务端永远拿到 undefined」。
 *
 * 新字段一律追加在末尾，不改既有字段顺序（同型参数错位不报错、只静默错值）。
 */
class RunAudioGenerationDto extends RunImageGenerationDto {
  @IsOptional()
  @IsString()
  kind?: string

  @IsOptional()
  @IsString()
  voice?: string

  @IsOptional()
  @IsString()
  emotion?: string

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
}

/**
 * 文本生成（`run-text-generation`）的 body：在 run 通用三字段之后**追加** G5 的
 * 创作上下文。⚠️ 不复用 `RunImageGenerationDto` —— 图片端点的字段契约不该被文本
 * 端点继承（一旦 RunImage 加字段，文本端点会静默获得它并不认识的参数）。
 *
 * ⛔ 两个装饰器缺一不可，**失效形态完全不同**（变异实测，勿想当然）：
 *  - 无 `@IsObject()` ⇒ `whitelist: true` **静默剥掉**该字段（不报错、不提示），
 *    表现为「runtime 传了上下文，服务端永远拿到 undefined」—— 这是最难查的一种。
 *  - 无 `@IsOptional()` ⇒ 字段**缺失时抛 400**（不静默，但会让尚未升级的
 *    runtime 侧调用整体失败），而字段传了的时候一切正常。
 * 两条各有测试锁住（见 agent-canvas-tools.controller.test.ts）。
 */
export class RunTextGenerationDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  /** P1-B B6：同 RunImageGenerationDto.proposalEpoch（本 DTO 有意不继承图片 DTO，字段重复声明）。 */
  @IsOptional()
  @IsNumber()
  proposalEpoch?: number

  @IsOptional()
  @IsObject()
  nodeContext?: {
    /** 用户当前选中的节点摘要（selection 通道接入后才有值，目前可缺省）。 */
    selectionDigest?: string
    /** 画布概况精简版（节点数 / 类型分布）。缺省时由服务端按画布现算。 */
    canvasSummary?: string
  }
}

/** Seed-Audio 1.5 资产变换（P1：分轨 / 翻配）内部端点入参。 */
class StartAudioTransformDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  /** propose_generation 已确认的锚点 audio 节点 id（pending_confirm）。 */
  @IsString()
  nodeId!: string

  /** separate_audio | dubbing_video（与目录 audioTasks 显式声明一致）。 */
  @IsString()
  taskType!: string

  /** 源资产节点 id（分轨=audio 节点，翻配=video 节点）。 */
  @IsString()
  sourceNodeId!: string

  @IsOptional()
  @IsString()
  prompt?: string

  @IsOptional()
  @IsString()
  outputFormat?: string

  @IsOptional()
  @IsNumber()
  sampleRate?: number

  @IsOptional()
  @IsString()
  targetLanguage?: string

  @IsOptional()
  @IsArray()
  glossary?: Array<{ source: string; target?: string }>

  @IsOptional()
  @IsString()
  customSubtitleUrl?: string

  @IsOptional()
  @IsString()
  dialogueEnhancement?: string

  @IsOptional()
  @IsString()
  loudnessMode?: string

  @IsOptional()
  @IsBoolean()
  includeVideo?: boolean
}

class RunVisionQaDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  imageUrls!: string[]

  @IsString()
  systemPrompt!: string

  @IsString()
  userContent!: string

  @IsOptional()
  @IsString()
  userText?: string

  @IsOptional()
  @IsString()
  sceneKind?: string

  @IsString()
  providerRef!: string

  @IsString()
  model!: string

  @IsString()
  apiKey!: string

  @IsString()
  baseUrl!: string

  @IsIn(['user', 'platform'])
  source!: 'user' | 'platform'
}

class WaitImageGenerationDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  @IsString()
  generationRecordId!: string
}

class GenerationLifecycleDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  generationRecordId?: string

  @IsOptional()
  @IsString()
  nodeId?: string
}

class SessionUserDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string
}

class ListGenerationTasksDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  type?: string
}

class UserOnlyDto {
  @IsString()
  userId!: string
}

class ListPublicAssetsDto {
  @IsOptional()
  @IsIn(['image', 'video', 'audio'])
  kind?: 'image' | 'video' | 'audio'

  @IsOptional()
  @IsString()
  search?: string
}

class SaveNodeAssetDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  @IsOptional()
  @IsString()
  label?: string
}

class IntroduceNodesDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]
}

class ApplyAssetToNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  nodeId!: string

  @IsString()
  assetId!: string

  @IsIn(['user', 'public'])
  source!: 'user' | 'public'
}

class DuplicateNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  nodeId?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  nodeIds?: string[]

  @IsOptional()
  @IsBoolean()
  includeUpstream?: boolean

  @IsOptional()
  offset?: { x: number; y: number }
}

class UploadMediaToCanvasDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  url!: string

  @IsIn(['image', 'video', 'audio'])
  mediaType!: 'image' | 'video' | 'audio'

  @IsOptional()
  @IsString()
  title?: string

  @IsOptional()
  position?: { x: number; y: number }
}

/** 网页内容抓取（`fetch_web_content`，规格 2027-01-01 §3.1）。 */
class FetchWebContentDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  @Length(1, 4096)
  url!: string

  @IsOptional()
  @IsIn(['auto', 'video', 'audio', 'image', 'text'])
  kind?: 'auto' | 'video' | 'audio' | 'image' | 'text'

  @IsOptional()
  @IsIn(['best', '<=1080p', '<=720p'])
  quality?: 'best' | '<=1080p' | '<=720p'

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean

  @IsOptional()
  @IsInt()
  @Min(1)
  chapters?: number

  @IsOptional()
  @IsInt()
  @Min(1)
  episode?: number

  @IsOptional()
  @IsString()
  @Length(1, 200)
  title?: string

  @IsOptional()
  @IsBoolean()
  addToCanvas?: boolean
}

/** runtime 侧 Tavily 检索结果项（凭据只在 runtime；DTO 不接收 api_key）。 */
export class TavilySearchResultDto {
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, 300) : value))
  @Length(0, 300)
  title?: string

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, 2048) : value))
  @Length(0, 2048)
  url?: string

  /** Tavily 摘要实测可超 1000 字；入口先截断，避免把真实检索结果误判为 400。 */
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, 1000) : value))
  @Length(0, 1000)
  content?: string

  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.slice(0, 64) : value))
  @Length(0, 64)
  published_date?: string
}

/** 热度发现（`web_trending`，规格 2027-01-01 §3.2）。 */
export class WebTrendingDto {
  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  @Length(1, 300)
  query?: string

  @IsOptional()
  @IsIn(['today', 'week'])
  window?: 'today' | 'week'

  @IsOptional()
  @IsIn(['all', 'bilibili', 'douyin', 'fanqie', 'weibo'])
  platform?: 'all' | 'bilibili' | 'douyin' | 'fanqie' | 'weibo'

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => TavilySearchResultDto)
  searchResults?: TavilySearchResultDto[]

  @IsOptional()
  @IsString()
  @Length(0, 500)
  searchError?: string
}

class ExportMediaPackageDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]
}

class ImportWorkflowDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsOptional()
  workflow?: Record<string, unknown>

  @IsOptional()
  @IsString()
  workflowUrl?: string
}

class PreviewCompositionDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  utterance!: string

  @IsOptional()
  @IsObject()
  copy?: Record<string, unknown>

  @IsOptional()
  @IsArray()
  attachments?: Record<string, unknown>[]
}

class ConfirmCompositionDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  dumpHash!: string
}

function countCanvasNodes(raw: string | null | undefined): number {
  if (!raw) return 0
  try {
    const parsed = JSON.parse(raw) as { nodes?: unknown }
    return Array.isArray(parsed.nodes) ? parsed.nodes.length : 0
  } catch {
    return 0
  }
}

export class InstantiateRecipeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  parentId!: string

  @IsString()
  parentVersion!: string

  @IsObject()
  delta!: Record<string, unknown>

  @IsOptional()
  slots?: Record<string, string>

  @IsOptional()
  @IsString()
  utterance?: string

  @IsOptional()
  @IsArray()
  sidebarAttachments?: unknown[]

  @IsOptional()
  recipe?: unknown
}

export class MatchRecipesDto {
  @IsString()
  userId!: string

  @IsString()
  utterance!: string
}

export class PreviewRecipeDeltaDto {
  @IsString()
  userId!: string

  @IsString()
  parentId!: string

  @IsString()
  parentVersion!: string

  @IsObject()
  delta!: Record<string, unknown>
}

export class PromoteRecipeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsIn(['variant', 'new_template'])
  mode!: 'variant' | 'new_template'

  @IsOptional()
  @IsObject()
  workflow?: unknown

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  confirmedSeedKeys?: string[]

  @IsOptional()
  @IsString()
  title?: string

  @IsOptional()
  @IsString()
  parentId?: string

  @IsOptional()
  @IsString()
  parentVersion?: string

  @IsOptional()
  @IsBoolean()
  confirmed?: boolean
}

class GroupNodesDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]

  @IsOptional()
  @IsString()
  title?: string
}

class UngroupNodeDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  groupId!: string
}

class SetGroupColorDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  groupId!: string

  /** null/'' = 复位默认中性色（分组色卡 8 键由前端定义，服务端只存键）。 */
  @IsOptional()
  colorKey?: string | null
}

class ArrangeNodesGridDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]

  @IsOptional()
  gap?: number
}

class ArrangeNodesAlongEdgesDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @IsString({ each: true })
  nodeIds!: string[]

  @IsOptional()
  gap?: number
}

class MoveNodeItemDto {
  @IsString()
  nodeId!: string

  @IsNumber()
  x!: number

  @IsNumber()
  y!: number
}

class MoveNodesDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => MoveNodeItemDto)
  items!: MoveNodeItemDto[]
}

class ApplyLayoutOpsDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsArray()
  ops!: Array<Record<string, unknown>>
}

class GridSliceImageDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  sourceUrl?: string

  @IsOptional()
  @IsString()
  nodeId?: string

  @IsNumber()
  cols!: number

  @IsNumber()
  rows!: number
}

class SaveAgentMessageDto {
  @IsString()
  sessionId!: string

  @IsString()
  threadId!: string

  @IsString()
  userId!: string

  @IsString()
  role!: string

  @IsString()
  content!: string

  @IsOptional()
  @IsString()
  toolCalls?: string
}

class AcquireThreadLockDto {
  @IsString()
  threadId!: string

  @IsString()
  holderId!: string

  @IsOptional()
  ttlSeconds?: number
}

class RenewThreadLockDto {
  @IsString()
  threadId!: string

  @IsString()
  holderId!: string

  @IsOptional()
  ttlSeconds?: number
}

class ReleaseThreadLockDto {
  @IsString()
  threadId!: string

  @IsString()
  holderId!: string
}

class StageCanvasActionsDto {
  @IsString()
  sessionId!: string

  @IsArray()
  actions!: unknown[]
}

class CommitStageDto {
  @IsString()
  sessionId!: string
}

class RollbackStageDto {
  @IsString()
  sessionId!: string
}

// W15: Generation progress DTOs
class GetGenProgressDto {
  @IsString()
  threadId!: string
}

class SaveGenProgressDto {
  @IsString()
  threadId!: string

  @IsString()
  sessionId!: string

  @IsString()
  lines!: string

  @IsOptional()
  @IsString()
  summary?: string
}

// W18: Context snapshot DTOs
class GetContextSnapshotDto {
  @IsString()
  threadId!: string

  @IsOptional()
  @IsString()
  stage?: string
}

class SaveContextSnapshotDto {
  @IsString()
  threadId!: string

  @IsString()
  sessionId!: string

  @IsString()
  stage!: string

  @IsOptional()
  @IsString()
  brief?: string

  @IsOptional()
  @IsString()
  planSummary?: string

  @IsOptional()
  @IsString()
  manifestJson?: string

  @IsOptional()
  messageCount?: number
}

export class CreateCanvasInternalDto {
  @IsString()
  userId!: string

  @IsOptional()
  @IsString()
  title?: string
}

export class RenameCanvasInternalDto {
  @IsString()
  sessionId!: string

  @IsString()
  userId!: string

  @IsString()
  title!: string
}

@Controller('agent/internal')
@UseGuards(AgentInternalGuard)
export class AgentCanvasToolsController {
  constructor(
    @Inject(AgentCanvasToolsService) private readonly tools: AgentCanvasToolsService,
    @Inject(WorkflowRecipeService) private readonly recipes: WorkflowRecipeService,
    @Inject(CompositionService) private readonly composition: CompositionService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AgentMemoryService) private readonly memory: AgentMemoryService,
    @Inject(CanvasService) private readonly canvasService: CanvasService,
    @Inject(DeliveryExecutionService) private readonly deliveryExecution: DeliveryExecutionService,
    /**
     * A4b-2：start 成功后登记活跃事务（加速通道）。
     * ⚠️ 可选注入：driver 默认关闭（DELIVERY_RUNNER_ENABLED）⇒ 缺失时降级为
     * 「只靠恢复扫描发现事务」，不影响 start 本身（权威通道仍在 driver 内）。
     */
    @Optional() @Inject(DeliveryRunnerDriver) private readonly deliveryRunner?: DeliveryRunnerDriver,
  ) {}

  // ── A4b：交付执行事务（服务端以计划驱动）──────────────────────────────
  // ⚠️ **确认后才可启动**：调用方（pi-runtime）只应在确认臂（confirmed=true）调 start；
  // 未确认就启动 ⇒ 等于绕过「用户确认的到底是什么」这道闸（AC-B5 的反面）。

  @Post('delivery-execution/start')
  async startDeliveryExecution(@Body() dto: DeliveryExecutionDto) {
    const data = await this.deliveryExecution.start(dto)
    // 登记活跃事务（加速通道；失败不影响 start —— 恢复扫描是权威兜底）
    if (data.ok && this.deliveryRunner) {
      try {
        this.deliveryRunner.register(dto.sessionId, dto.nodeId)
      } catch {
        /* 登记失败不炸 start */
      }
    }
    return { code: 0, message: 'ok', data }
  }

  @Post('delivery-execution/get')
  async getDeliveryExecution(@Body() dto: DeliveryExecutionDto) {
    const data = await this.deliveryExecution.get(dto)
    return { code: 0, message: 'ok', data }
  }

  // 被删历史（2026-10-17 prompt 节点下线）：@Post('upsert-prompt-node') 端点
  // （→ tools.upsertPromptNode）曾在此；pi-runtime upsert_prompt_node 工具同批删。

  @Post('upsert-media-node')
  async upsertMediaNode(@Body() dto: UpsertMediaNodeDto) {
    const data = await this.tools.upsertMediaNode(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('propose-generation')
  async proposeGeneration(@Body() dto: ProposeGenerationDto) {
    const data = await this.tools.proposeGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('clear-propose-generation')
  async clearProposeGeneration(@Body() dto: ClearProposeGenerationDto) {
    const data = await this.tools.clearProposeGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('get-node')
  async getNode(@Body() dto: SessionNodeDto) {
    const data = await this.tools.getNode(dto)
    return { code: 0, message: 'ok', data }
  }

  /** P2-c 层①：确定性连续性自检（缺料 = ok:false 合法判定；episode 形态非法才 400）。 */
  @Post('check-continuity')
  async checkContinuity(@Body() dto: { sessionId?: string; episode?: number }) {
    const data = await this.tools.checkContinuity({
      sessionId: String(dto?.sessionId ?? ''),
      episode: dto?.episode as number,
    })
    return { code: 0, message: 'ok', data }
  }

  // VISP S-7：read_media 取图（无状态透传取图加载器，uploads 唯一取图点）
  @Post('read-media')
  async readMedia(@Body() dto: ReadMediaDto) {
    const data = await this.tools.readMedia(dto)
    return { code: 0, message: 'ok', data }
  }

  // VoiceStudio P2：read_audio 取音频（clone_voice 参考音频 / transcribe 输入；
  // uploads 唯一取音频点，合规「限自有参考音频」在加载器 enforcement）
  @Post('read-audio')
  async readAudio(@Body() dto: ReadAudioDto) {
    const data = await this.tools.readAudio(dto)
    return { code: 0, message: 'ok', data }
  }

  // VoiceStudio P3：克隆/设计音色合规台账（spec §6#3 来源标记）。pi-runtime 在
  // clone_voice / design_voice 成功后调用；校验与 upsert 幂等在 voice-profile-registry。
  @Post('voice-profiles')
  async registerVoiceProfile(@Body() dto: RegisterVoiceProfileDto) {
    const data = await this.tools.registerVoiceProfile(dto)
    return { code: 0, message: 'ok', data }
  }

  // Eval canvas provisioning（P1，2026-11-15 立项 spec 拍板方案 A）：跑批 CLI
  // 用测试账号自建/自归档画布（D2 只归档不删 / D3 fail-fast）。服务 token 面
  // 与其余 internal 端点一致；生产用户路径零接触（生产入口零 ./eval 引用）。
  @Post('create-canvas')
  async createCanvas(@Body() dto: CreateCanvasInternalDto) {
    const data = await this.canvasService.create(dto.userId, dto.title)
    return { code: 0, message: 'ok', data }
  }

  /** D2 归档：改名不删（属主校验走 canvasService.update 的 findFirst(id+userId) 口径）。 */
  @Post('rename-canvas')
  async renameCanvas(@Body() dto: RenameCanvasInternalDto) {
    const data = await this.canvasService.update(dto.sessionId, dto.userId, { title: dto.title })
    return { code: 0, message: 'ok', data }
  }

  @Post('get-canvas-summary')
  async getCanvasSummary(@Body() dto: SessionOnlyDto) {
    const data = await this.tools.getCanvasSummary(dto)
    return { code: 0, message: 'ok', data }
  }

  /** D-1：资产契约快照（pi-runtime acceptance 判据输入；只读，service token 鉴权走类级 guard）。 */
  @Post('get-asset-contract-snapshot')
  async getAssetContractSnapshot(@Body() dto: GetAssetContractSnapshotDto) {
    const data = await this.tools.getAssetContractSnapshot(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('add-nodes-batch')
  async addNodesBatch(@Body() dto: AddNodesBatchDto) {
    const data = await this.tools.addNodesBatch(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('connect-nodes')
  async connectNodes(@Body() dto: ConnectNodesDto) {
    const data = await this.tools.connectNodes(dto)
    return { code: 0, message: 'ok', data }
  }

  // W31: Remove nodes endpoint
  @Post('remove-nodes')
  async removeNodes(@Body() dto: RemoveNodesDto) {
    const data = await this.tools.removeNodes(dto)
    return { code: 0, message: 'ok', data }
  }

  // P1 memory：跨会话记忆（spec 2026-09-29）
  @Post('memory-save')
  async saveMemory(@Body() dto: SaveMemoryDto) {
    const data = await this.memory.saveMemory(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('memory-search')
  async searchMemory(@Body() dto: SearchMemoryDto) {
    const data = await this.memory.searchMemory(dto)
    return { code: 0, message: 'ok', data }
  }

  // Phase3 F：删除单条记忆（归属校验在 service，404 同态 suppressMemory）
  @Post('memory-delete')
  async deleteMemory(@Body() dto: DeleteMemoryDto) {
    const data = await this.memory.deleteMemory(dto)
    return { code: 0, message: 'ok', data }
  }

  // W32: Remove edges endpoint
  @Post('remove-edges')
  async removeEdges(@Body() dto: RemoveEdgesDto) {
    const data = await this.tools.removeEdges(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('set-node-prompt')
  async setNodePrompt(@Body() dto: SetNodePromptDto) {
    const data = await this.tools.setNodePrompt(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('set-node-content')
  async setNodeContent(@Body() dto: SetNodeContentDto) {
    const data = await this.tools.setNodeContent(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('list-generation-scenes')
  async listGenerationScenes(@Body() dto: ListGenerationScenesDto) {
    const data = await this.tools.listGenerationScenes(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('update-node')
  async updateNode(@Body() dto: UpdateNodeDto) {
    const data = await this.tools.updateNode(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('set-node-generation-params')
  async setNodeGenerationParams(@Body() dto: SetNodeGenerationParamsDto) {
    const data = await this.tools.setNodeGenerationParams(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('set-video-prompt-preset')
  async setVideoPromptPreset(@Body() dto: SetVideoPromptPresetDto) {
    const data = await this.tools.setVideoPromptPreset({
      sessionId: dto.sessionId,
      userId: dto.userId,
      nodeId: dto.nodeId,
      preset: dto.preset as unknown as VideoPromptPresetData,
    })
    return { code: 0, message: 'ok', data }
  }

  /** 视频 prompt 模板权威 catalog（label 单值模型面）；与 list-generation-scenes 同构，Nest 读 shared。 */
  @Post('video-prompt-preset-catalog')
  async videoPromptPresetCatalog() {
    const data = await this.tools.videoPromptPresetCatalog()
    return { code: 0, message: 'ok', data }
  }

  @Post('list-model-options')
  async listModelOptions(@Body() dto: UserOnlyDto) {
    const data = await this.tools.listNodeModelOptions(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('attach-refs')
  async attachRefs(@Body() dto: AttachRefsDto) {
    const data = await this.tools.attachRefs(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('apply-sidebar-attachments')
  async applySidebarAttachments(@Body() dto: ApplySidebarAttachmentsDto) {
    const data = await this.tools.applySidebarAttachments({
      sessionId: dto.sessionId,
      nodeIds: dto.nodeIds,
      attachments: dto.attachments as Parameters<
        AgentCanvasToolsService['applySidebarAttachments']
      >[0]['attachments'],
      refOrder: dto.refOrder,
      mode: dto.mode,
      mentionedKeys: dto.mentionedKeys,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('update-nodes-batch')
  async updateNodesBatch(@Body() dto: UpdateNodesBatchDto) {
    const data = await this.tools.updateNodesBatch({
      sessionId: dto.sessionId,
      items: dto.items,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('run-image-generation')
  async runImageGeneration(@Body() dto: RunImageGenerationDto) {
    const data = await this.tools.runImageGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('start-image-generation')
  async startImageGeneration(@Body() dto: RunImageGenerationDto) {
    const data = await this.tools.startImageGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('wait-image-generation')
  async waitImageGeneration(@Body() dto: WaitImageGenerationDto) {
    const data = await this.tools.waitImageGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('run-video-generation')
  async runVideoGeneration(@Body() dto: RunImageGenerationDto) {
    const data = await this.tools.runVideoGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('start-video-generation')
  async startVideoGeneration(@Body() dto: RunImageGenerationDto) {
    const data = await this.tools.startVideoGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('wait-video-generation')
  async waitVideoGeneration(@Body() dto: WaitImageGenerationDto) {
    const data = await this.tools.waitVideoGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('run-text-generation')
  async runTextGeneration(@Body() dto: RunTextGenerationDto) {
    const data = await this.tools.runTextGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  // 被删历史（2026-10-17 prompt 节点下线）：@Post('run-prompt-generation') 端点
  // （→ tools.runPromptGeneration）曾在此；pi-runtime run_prompt_generation 工具、
  // studio.generatePrompt 同批删。turnaround/四格产品图走 start-image-generation 内的
  // expandPromptContent，不经此端点。

  @Post('run-audio-generation')
  async runAudioGeneration(@Body() dto: RunAudioGenerationDto) {
    const data = await this.tools.runAudioGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  // P1-B job 化（spec 2026-11-01-p1b-generation-job-design §4.1）：job 化入口——
  // 即返不持 HTTP；管线 detached 在后台跑（终态落库 + 直发通报）。run-* 保留为兼容端点。
  @Post('start-text-generation')
  async startTextGeneration(@Body() dto: RunTextGenerationDto) {
    const data = await this.tools.startTextGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('start-audio-generation')
  async startAudioGeneration(@Body() dto: RunAudioGenerationDto) {
    const data = await this.tools.startAudioGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('start-audio-transform')
  async startAudioTransform(@Body() dto: StartAudioTransformDto) {
    const data = await this.tools.startAudioTransform(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('run-vision-qa')
  async runVisionQa(@Body() dto: RunVisionQaDto) {
    const data = await this.tools.runVisionQa(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('get-generation-status')
  async getGenerationStatus(@Body() dto: SessionNodeDto) {
    const data = await this.tools.getGenerationStatus(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('get-generation-diagnostic')
  async getGenerationDiagnostic(@Body() dto: GenerationLifecycleDto) {
    const data = await this.tools.getGenerationDiagnostic(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('cancel-generation')
  async cancelGeneration(@Body() dto: GenerationLifecycleDto) {
    const data = await this.tools.cancelGeneration(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('confirm-platform-fallback')
  async confirmPlatformFallback(@Body() dto: GenerationLifecycleDto) {
    const data = await this.tools.confirmPlatformFallback(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('cancel-platform-fallback')
  async cancelPlatformFallback(@Body() dto: GenerationLifecycleDto) {
    const data = await this.tools.cancelPlatformFallback(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('list-generation-tasks')
  async listGenerationTasks(@Body() dto: ListGenerationTasksDto) {
    const data = await this.tools.listGenerationTasks(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('list-user-assets')
  async listUserAssets(@Body() dto: UserOnlyDto) {
    const data = await this.tools.listUserAssets(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('list-public-assets')
  async listPublicAssets(@Body() dto: ListPublicAssetsDto) {
    const data = await this.tools.listPublicAssets(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('save-node-to-asset-library')
  async saveNodeToAssetLibrary(@Body() dto: SaveNodeAssetDto) {
    const data = await this.tools.saveNodeToAssetLibrary(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('introduce-nodes-to-agent')
  async introduceNodesToAgent(@Body() dto: IntroduceNodesDto) {
    const data = await this.tools.introduceNodesToAgent(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('apply-asset-to-node')
  async applyAssetToNode(@Body() dto: ApplyAssetToNodeDto) {
    const data = await this.tools.applyAssetToNode(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('get-canvas-layout')
  async getCanvasLayout(@Body() dto: SessionOnlyDto) {
    const data = await this.tools.getCanvasLayout(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('duplicate-node')
  async duplicateNode(@Body() dto: DuplicateNodeDto) {
    const data = await this.tools.duplicateNode(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('upload-media-to-canvas')
  async uploadMediaToCanvas(@Body() dto: UploadMediaToCanvasDto) {
    const data = await this.tools.uploadMediaToCanvas(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('fetch-web-content')
  async fetchWebContent(@Body() dto: FetchWebContentDto) {
    const data = await this.tools.fetchWebContent(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('web-trending')
  async webTrending(@Body() dto: WebTrendingDto) {
    const data = await this.tools.webTrending(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('export-media-package')
  async exportMediaPackage(@Body() dto: ExportMediaPackageDto) {
    const data = await this.tools.exportMediaPackage(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('import-workflow')
  async importWorkflow(@Body() dto: ImportWorkflowDto) {
    const data = await this.tools.importWorkflow(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('preview-composition')
  async previewComposition(@Body() dto: PreviewCompositionDto) {
    const session = await this.prisma.session.findUnique({ where: { id: dto.sessionId } })
    const data = await this.composition.preview({
      sessionId: dto.sessionId,
      userId: dto.userId,
      utterance: dto.utterance,
      copy: dto.copy,
      existingNodeCount: countCanvasNodes(session?.canvasData),
      attachments: dto.attachments as PreviewCompositionInput['attachments'],
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('confirm-composition')
  async confirmComposition(@Body() dto: ConfirmCompositionDto) {
    const data = await this.composition.confirm(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('instantiate-recipe')
  async instantiateRecipe(@Body() dto: InstantiateRecipeDto) {
    const workflow = await this.recipes.compileInstantiate(dto)
    const data = await this.tools.importWorkflow({
      sessionId: dto.sessionId,
      userId: dto.userId,
      workflow,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('match-recipes')
  async matchRecipes(@Body() dto: MatchRecipesDto) {
    const data = await this.recipes.matchRecipes(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('preview-recipe-delta')
  async previewRecipeDelta(@Body() dto: PreviewRecipeDeltaDto) {
    const data = await this.recipes.previewRecipeDelta(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('promote-recipe')
  async promoteRecipe(@Body() dto: PromoteRecipeDto) {
    const data = await this.recipes.promoteRecipe(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('group-nodes')
  async groupNodes(@Body() dto: GroupNodesDto) {
    const data = await this.tools.groupNodes(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('ungroup-node')
  async ungroupNode(@Body() dto: UngroupNodeDto) {
    const data = await this.tools.ungroupNode(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('set-group-color')
  async setGroupColor(@Body() dto: SetGroupColorDto) {
    const data = await this.tools.setGroupColor({
      sessionId: dto.sessionId,
      userId: dto.userId,
      groupId: dto.groupId,
      colorKey: dto.colorKey ?? null,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('arrange-nodes-grid')
  async arrangeNodesGrid(@Body() dto: ArrangeNodesGridDto) {
    const data = await this.tools.arrangeNodesGrid(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('arrange-nodes-along-edges')
  async arrangeNodesAlongEdges(@Body() dto: ArrangeNodesAlongEdgesDto) {
    const data = await this.tools.arrangeNodesAlongEdges(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('move-nodes')
  async moveNodes(@Body() dto: MoveNodesDto) {
    const data = await this.tools.moveNodes(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('apply-layout-ops')
  async applyLayoutOps(@Body() dto: ApplyLayoutOpsDto) {
    const data = await this.tools.applyLayoutOps({
      sessionId: dto.sessionId,
      userId: dto.userId,
      ops: dto.ops as Parameters<AgentCanvasToolsService['applyLayoutOps']>[0]['ops'],
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('get-image-edit-capabilities')
  async getImageEditCapabilities(@Body() dto: SessionNodeDto) {
    const data = await this.tools.getImageEditCapabilities(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('grid-slice-image')
  async gridSliceImage(@Body() dto: GridSliceImageDto) {
    const data = await this.tools.gridSliceImage(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('get-agent-messages')
  async getAgentMessages(@Body() dto: GetAgentMessagesDto) {
    const data = await this.tools.getAgentMessages(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('save-agent-message')
  async saveAgentMessage(@Body() dto: SaveAgentMessageDto) {
    const data = await this.tools.saveAgentMessage(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('acquire-thread-lock')
  async acquireThreadLock(@Body() dto: AcquireThreadLockDto) {
    const data = await this.tools.acquireThreadLock({
      threadId: dto.threadId,
      holderId: dto.holderId,
      ttlSeconds: dto.ttlSeconds ?? 300,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('renew-thread-lock')
  async renewThreadLock(@Body() dto: RenewThreadLockDto) {
    const data = await this.tools.renewThreadLock({
      threadId: dto.threadId,
      holderId: dto.holderId,
      ttlSeconds: dto.ttlSeconds ?? 300,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('release-thread-lock')
  async releaseThreadLock(@Body() dto: ReleaseThreadLockDto) {
    const data = await this.tools.releaseThreadLock(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('stage-canvas-actions')
  async stageCanvasActions(@Body() dto: StageCanvasActionsDto) {
    const data = await this.tools.stageCanvasActions({
      sessionId: dto.sessionId,
      actions: dto.actions as any,
    })
    return { code: 0, message: 'ok', data }
  }

  @Post('commit-stage')
  async commitStage(@Body() dto: CommitStageDto) {
    const data = await this.tools.commitStage(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('rollback-stage')
  async rollbackStage(@Body() dto: RollbackStageDto) {
    const data = await this.tools.rollbackStage(dto)
    return { code: 0, message: 'ok', data }
  }

  // W15: Generation progress endpoints
  @Post('get-gen-progress')
  async getGenProgress(@Body() dto: GetGenProgressDto) {
    const data = await this.tools.getGenProgress(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('save-gen-progress')
  async saveGenProgress(@Body() dto: SaveGenProgressDto) {
    const data = await this.tools.saveGenProgress(dto)
    return { code: 0, message: 'ok', data }
  }

  // W18: Context snapshot endpoints
  @Post('get-context-snapshot')
  async getContextSnapshot(@Body() dto: GetContextSnapshotDto) {
    const data = await this.tools.getContextSnapshot(dto)
    return { code: 0, message: 'ok', data }
  }

  @Post('save-context-snapshot')
  async saveContextSnapshot(@Body() dto: SaveContextSnapshotDto) {
    const data = await this.tools.saveContextSnapshot(dto)
    return { code: 0, message: 'ok', data }
  }
}
