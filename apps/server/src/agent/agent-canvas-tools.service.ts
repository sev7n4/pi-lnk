import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'
import { ZodError } from 'zod'
import { parseVisionQaJson, type ParsedVisionQaJson, type SeedAudioDubbingConfig } from '@lnkpi/agent'
import { CANVAS_ACTION_APPLIER, defaultCanvasActionApplier } from './canvas-action-applier'
import { chargedPointsFromRecord } from '../points/charge-session'
import { assertNodeStatusTransition } from '../sessions/sessions-canvas-node-status.service'
import type { ProviderContext, ProviderSource } from '../provider/provider-context'
import {
  assertTextNodeFormat,
  audioKindOf,
  computeImportTranslation,
  decodeChannelModel,
  deliveryPlanDigest,
  duplicateResultToCanvasActions,
  duplicateSubgraph,
  getGenerationScene,
  getModelEntryFromRows,
  isProductFourPanelPrompt,
  normalizeDeliveryPlan,
  SIDEBAR_ATTACHMENT_MAX,
  SUPPORTED_ASPECT_RATIOS,
  isRootNode,
  normalizeModelRef,
  remapWorkflowIds,
  resolveVideoModelCapabilities,
  resolveDuplicateSourceIds,
  resolveNodeRefs,
  resolveNodeRefBindings,
  resolveCanonicalVideoRequest,
  validateDeliveryPlan,
  validateVideoPromptSlotContract,
  assertPromptHasPresetMarkers,
  resolveVideoPromptPreset,
  validateVideoPromptPreset,
  resolvePresetSlotFromLabel,
  formatPresetCatalogForSystem,
  VIDEO_PROMPT_STYLE_PRESETS,
  VIDEO_PROMPT_COLOR_PRESETS,
  VIDEO_PROMPT_COMPOSITION_PRESETS,
  VIDEO_PROMPT_RHYTHM_PRESETS,
  VIDEO_PROMPT_CAMERA_BODIES,
  VIDEO_PROMPT_CAMERA_LENSES,
  VIDEO_PROMPT_CAMERA_FOCALS,
  VIDEO_PROMPT_CAMERA_APERTURES,
  summarizePromptCompletion,
  validateWorkflow,
  GROUP_COLOR_KEYS,
  parseGroupColorKey,
  type AudioKind,
  type CanvasAction,
  type CanvasActionApplier,
  type CanvasData,
  type CanvasEdge,
  type CanvasNode,
  type DuplicateCanvasNode,
  type LocalRefBinding,
  type NodeType,
  type VideoPromptPresetData,
  type SidebarAttachment,
  parseAssetNodeData,
  parseMaterialMeta,
  parseUploadRefPath,
	validateEdgeAdditions,
	validateSidebarAttachments,
	validateStoryboardFidelity,
	resolveEpisodeScriptForStoryboard,
	looksLikeStoryboardTable,
	wouldCreateCycle,
	compareWriteIntent,
	type WriteVerifiedEvidence,
	seedAudioDubbingLanguageLabel,
	checkContinuity,
	DISCOVERY_LEDGER_PATTERN,
	DISCOVERY_S4_SCRIPT_PATTERN,
	ledgerCharacters,

} from '@lnkpi/shared'
// D-1：node:crypto 版失效传播纯函数走 subpath（web-safe barrel 不含它）
import { changedNodeIdsFromOps, computeNodeContentHash as sharedComputeNodeContentHash, propagateStale } from '@lnkpi/shared/canvas/lineage.server'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { buildDigestUpsertActions } from './canvas-digest.service'
import { PUBLIC_ASSETS } from '../assets/public-assets.data'
import { assertAudioKindMatchesModel } from '../studio/audio-kind'
import { MaterialService } from '../canvas/material.service'
import { sanitizeAgentMessageContent } from './agentMessageSanitize'
import { runWithMessageSeq } from './agent-message-seq'
import { StudioService, type StudioRefInput } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { emitGenerationFailure } from './generation-recovery/emission'
// P1-B job 化（§4.2）：结算点直发 late-generation-notify（纯函数模块，绕模块环同 reaper 形态）
import {
  notifyLateGenerationTerminals,
  piLateNotifyEnabled,
  type LateNotifyPrisma,
} from './pi-runtime/late-generation-notify'
import { PiRuntimeClient } from './pi-runtime/pi-runtime.client'
import { GenerationRecoveryService } from './generation-recovery/generation-recovery.service'
import { ScriptFreezeProjectionService } from './script-freeze-projection.service'
import { PinVersionProjectionService } from './pin-version-projection.service'
import { loadReadMediaImage } from './read-media'
import { loadReadAudio } from './read-audio'
import { buildAudioTransformLaunch } from './audio-transform.launch'
import { registerVoiceProfile } from './voice-profile-registry'
import { assertLockApplied, CharacterCardLockService, type CharacterCardLockPatch } from './character-card/character-card-lock.service.js'
// 授权自动生成（2026-11-22 规格 §3.2）：审批分级纯函数——判定权在服务端 SSOT。
import { resolveAutoApproveTier, type AutoApproveReason } from './generation-approval'
import { PLATFORM_CHANNEL_ID, ProviderService } from '../provider/provider.service'
import { buildFetchedTextCanvasSummary, WebContentService } from '../media/web-content/web-content.service'
import { WebTrendingService, type TavilySearchResult, type WebTrendingPlatform, type WebTrendingResult } from '../media/web-content/trending/web-trending.service'
import {
  errorPayload,
  isErrorPayload,
  type FetchWebContentResult,
  type WebContentKindInput,
  type WebContentQuality,
} from '../media/web-content/web-content.types'
// B2 S2-1e：模型能力判定/audioKind 派生切 DB 目录缓存（DB 是唯一真源）——
// admin 后台新增的模型不在常量目录，旧实现会误判（如 music 模型判 voice、
// 音色清单查不到而拒绝合法设置）。缓存初值 = 种子常量 ⇒ 存量行为逐字节不变。
import { currentCatalogEntries } from '../provider/model-catalog-store'
import {
  applyLayoutOps,
  createGroupFromSelection,
  getAbsolutePosition,
  getNodeSize,
  placeBatchNodesWithReport,
  layoutNodesAlongEdges,
  layoutNodesInGrid,
  moveNodes,
  summarizeGroups,
  syncGroupsToChildren,
  ungroupById,
  type CanvasGroup,
  type CanvasLayoutOp,
  type CanvasLayoutOpResult,
  type LayoutNode,
} from './canvas-layout.util'

const GRID_X = 280
const GRID_Y = 220
/** SP-A：addNodesBatch 单批节点上限（pi 工具 create_nodes_batch 同值；tool 层先拦，此处兜底）。 */
export const BATCH_NODES_MAX = 12
const DEFAULT_POLL_INTERVAL_MS = 1500
const DEFAULT_POLL_TIMEOUT_MS = 180_000
const STAGE_TTL_MS = 30 * 60 * 1000

let nodeSeq = 0

function nextNodeId(type: string) {
  return `${type}-${Date.now()}-${++nodeSeq}`
}

function edgeId(source: string, target: string) {
  return `e-${source}-${target}`
}

function parseCanvas(raw: string | null | undefined): CanvasData {
  if (!raw) return { nodes: [], edges: [] }
  try {
    const parsed = JSON.parse(raw) as CanvasData
    return {
      ...parsed,
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    }
  } catch {
    return { nodes: [], edges: [] }
  }
}

function parseStagedActions(raw: string | null | undefined): CanvasAction[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as CanvasAction[]) : []
  } catch {
    return []
  }
}

// 2026-10-21（SP-A）：只读 data，与 node.type 无关——故用结构化最小契约而非 CanvasNode。
// LayoutNode.type 刻意放宽为 string（存量画布仍有已下线类型节点），若这里要求 CanvasNode
// 会让布局路径（getCanvasLayout 等）无法把 LayoutNode 传进来。
function nodeTitle(node: { data?: Record<string, unknown> | null }): string {
  const data = node.data ?? {}
  return String(data.title ?? data.label ?? data.name ?? '').trim()
}

function nodeStatus(node: { data?: Record<string, unknown> | null }): string {
  return String(node.data?.status ?? 'draft')
}

// ── D-1 L1 失效传播（spec §6.2 图 2 / §8.2-4）────────────────────────────────
// 三段式：剥 server 专属字段（单一写者）→ 事务内算哈希比对 → 下游闭包原子写 stale。
// 纯函数模块级定义（与 validateNodePatch 同款纪律）：可独立单测逐条打靶。

/**
 * 节点结构化内容哈希：只算 prompt/title + Task 1 资产内容字段（assetId/pinnedVersion/
 * derivedFrom）。status/url/generationRecordId 等生命周期字段不参与（生成状态翻转不得
 * 抖动传播）；contentHash/version/stale 簿记字段本身不参与（自反馈）。
 * data 为 null/undefined 按空字段集处理——Task 1 前任务指针：不对 null 调
 * parseAssetNodeData（会 ok:false），直接字段读取，绝不抛错中断保存路径。
 */
// D-1 L1 单一真相源：hash 口径与失效传播均委托 shared/lineage.server；
// 本导出为兼容既有测试与调用方而保留（逐字等同于共享实现）。
export function computeNodeContentHash(data: Record<string, unknown> | null | undefined): string {
  return sharedComputeNodeContentHash(data)
}

/**
 * stale/contentHash/version 是**服务端事务专属写**（Review Focus 1，spec §11 风险 2：
 * 「前端 saveCanvas 整份覆盖抹掉服务端写的 stale/version」）。action 载荷里携带的这些
 * 字段在进 applier 前剥除——更新走浅合并，不剥会把服务端刚写的标记一键抹掉。
 */
const SERVER_OWNED_ASSET_FIELDS: ReadonlySet<string> = new Set([
  'stale', 'contentHash', 'version',
  // P1：身份 / 钉版 / 血统只能由服务端单一写者投影，模型自报一律剥除（spec §5.2）
  'assetId', 'pinnedVersion', 'derivedFrom',
])

/** P1：三键只由服务端两处已验证写点投影；agent 入口一律剥除。
 *  用一个显式开关区分「服务端投影」与「模型自报」，避免把服务端自己写的事实也剥掉。 */
const SERVER_PROJECTED_IDENTITY_FIELDS: ReadonlySet<string> = new Set([
  'assetId', 'pinnedVersion', 'derivedFrom',
])

export function stripServerOwnedAssetFields(
  actions: CanvasAction[],
  opts: { allowServerProjection?: boolean } = {},
): CanvasAction[] {
  return actions.map((action) => {
    if (action.type !== 'update_node' && action.type !== 'add_node') return action
    const data = (action.payload as { data?: unknown }).data
    if (!data || typeof data !== 'object' || Array.isArray(data)) return action
    const owned = Object.keys(data as Record<string, unknown>).filter((k) =>
      SERVER_OWNED_ASSET_FIELDS.has(k) &&
      !(opts.allowServerProjection === true && SERVER_PROJECTED_IDENTITY_FIELDS.has(k)),
    )
    if (owned.length === 0) return action
    const cleaned = { ...(data as Record<string, unknown>) }
    for (const k of owned) delete cleaned[k]
    return {
      ...action,
      payload: { ...action.payload, data: cleaned },
    } as CanvasAction
  })
}

/** changedNodeIds 对账：persist / commitStage / patchCanvas 共用同一口径（shared 单一真相源）。 */
function changedNodeIdsOf(actions: CanvasAction[]): string[] {
  return changedNodeIdsFromOps(actions)
}

/** update_node 的唯一可写字段集（spec §4.1）。改动此表必须同步 spec 与图 1。 */
export const UPDATE_NODE_WRITABLE_FIELDS = ['title', 'imageModel', 'videoModel', 'textModel', 'audioModel'] as const

export type NodeModal = 'image' | 'video' | 'text' | 'audio'

/**
 * **可新建**的节点类型白名单（= `NodeType` 4 项）。
 *
 * 与 `NODE_TYPE_MODEL_FIELD` 的差别：那张表是「存量节点按类型路由模型字段」，含已下线的
 * `prompt`（存量节点换模型仍要能路由到 textModel）；本表是**生路**闸门——已下线类型一律不得新建。
 * ⛔ 两张表口径不同是刻意的：存量只读兼容 ≠ 允许再生产。
 */
const CREATABLE_NODE_TYPES: ReadonlySet<string> = new Set(['image', 'video', 'audio', 'text'])

/**
 * 节点类型 → 允许写的模型字段与模态。
 * 非此表的类型（group/shot/sceneComposer）**无**模型字段可写；prompt 与 text 共用 textModel。
 */
export const NODE_TYPE_MODEL_FIELD: Record<string, { field: string; modality: NodeModal }> = {
  image: { field: 'imageModel', modality: 'image' },
  video: { field: 'videoModel', modality: 'video' },
  text: { field: 'textModel', modality: 'text' },
  prompt: { field: 'textModel', modality: 'text' },
  audio: { field: 'audioModel', modality: 'audio' },
}

export type NodePatchValidation =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; reason: string; allowed?: string[] }

/**
 * `update_node` 的入参校验（spec §4.1 判据 R-1~R-4）。
 *
 * 刻意是**模块级纯函数**：本仓 agent 链路没有 schema 校验兜底（harness 不校验），
 * 白名单是唯一防线，必须能被独立单测逐条打靶。
 */
export function validateNodePatch(input: {
  patch: Record<string, unknown>
  node: { type?: string; data?: Record<string, unknown> }
  selectable: Record<NodeModal, string[]>
}): NodePatchValidation {
  const { patch, node, selectable } = input
  const nodeType = String(node.type ?? '')
  const modelRule = NODE_TYPE_MODEL_FIELD[nodeType]
  const writableFields = ['title', ...(modelRule ? [modelRule.field] : [])]

  const unknown = Object.keys(patch).filter((k) => !UPDATE_NODE_WRITABLE_FIELDS.includes(k as never))
  if (unknown.length) {
    return { ok: false, reason: `unsupported field(s): ${unknown.join(', ')}`, allowed: writableFields }
  }
  // R-1：一次只允许一个模型字段，且必须是该节点类型的模态字段
  const modelFields = Object.keys(patch).filter((k) => k !== 'title')
  if (modelFields.length > 1) {
    return { ok: false, reason: 'at most one model field per call', allowed: writableFields }
  }
  if (modelFields.length === 1) {
    if (!modelRule || modelFields[0] !== modelRule.field) {
      return {
        ok: false,
        reason: `node type "${nodeType}" only accepts ${modelRule ? modelRule.field : 'no model field'}`,
        allowed: writableFields,
      }
    }
  }

  const data: Record<string, unknown> = {}
  if ('title' in patch) {
    // Review Focus 4：空白 title 不得把标题清空
    const title = typeof patch.title === 'string' ? patch.title.trim() : ''
    if (!title) return { ok: false, reason: 'title must be a non-empty string', allowed: writableFields }
    data.title = title
  }
  if (modelRule && modelRule.field in patch) {
    const raw = patch[modelRule.field]
    if (typeof raw !== 'string') {
      return { ok: false, reason: `${modelRule.field} must be a string`, allowed: selectable[modelRule.modality] }
    }
    const normalized = normalizeModelRef(modelRule.modality, raw)
    // R-2：fallback 说明裸名不在目录中——不得静默采用被回落出来的默认模型
    if (!normalized || normalized.fallback) {
      return { ok: false, reason: `unknown model "${raw}"`, allowed: selectable[modelRule.modality] }
    }
    // R-3：清单是唯一权威（BYOK ref 也可能已被用户从可选清单移除）
    if (!selectable[modelRule.modality].includes(normalized.ref)) {
      return { ok: false, reason: `model "${raw}" is not in the user's selectable list`, allowed: selectable[modelRule.modality] }
    }
    data[modelRule.field] = normalized.ref
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, reason: 'patch must contain at least one writable field', allowed: writableFields }
  }
  return { ok: true, data }
}

/**
 * 生成参数可写字段（按节点模态分组）。agent 只影响「预填什么」，用户仍可否决（HITL 不变）。
 * 视频/音频参数整体收在嵌套对象里，避免与image 的扁平字段撞名。
 */
export const GENERATION_PARAM_FIELDS = {
  image: ['imageAspect', 'imageResolution', 'imageCount', 'imageModel', 'guideSceneId'],
  video: [
    'videoSettings',
    'videoMode',
    'videoModel',
    'seed',
    'negativePrompt',
    'guideSceneId',
  ],
  audio: [
    // 前端 AudioDockPanel 消费的是**扁平**字段（audioVoice/audioEmotion/audioSpeed/...），不是嵌套对象
    'audioVoice',
    'audioEmotion',
    'audioLanguage',
    'audioSpeed',
    'audioVolume',
    'audioPitch',
    'audioModel',
    'guideSceneId',
  ],
} as const

const IMAGE_RESOLUTIONS = ['1K', '2K', '4K'] as const
const VIDEO_RESOLUTIONS = ['480p', '720p', '768p', '1080p', '2k', '4k'] as const
/** 区间取自 AudioVoiceSettingsSelector.vue（前端唯一权威）：speed 0.5~2 / volume 0.1~2 / pitch -12~12。 */
const AUDIO_RANGES = { speed: [0.5, 2], volume: [0.1, 2], pitch: [-12, 12] } as const

export type GenerationParamValidation =
  | { ok: true; data: Record<string, unknown>; applied: string[] }
  | { ok: false; reason: string; allowed?: string[] }

function inRange(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
}

/**
 * `set_node_generation_params` 的入参校验。
 *
 * 与 `validateNodePatch` 同款纪律：模块级纯函数、白名单是唯一防线、**失败绝不静默回落默认值**
 * （静默兜底会让模型以为设成功了），一律带 `allowed` 清单让模型自纠。
 */
export function validateGenerationParams(input: {
  params: Record<string, unknown>
  node: { type?: string; data?: Record<string, unknown> }
}): GenerationParamValidation {
  const { params, node } = input
  const nodeType = String(node.type ?? '')
  const nodeData = node.data ?? {}
  const modality = nodeType === 'video' ? 'video' : nodeType === 'audio' ? 'audio' : 'image'
  // 显式标注 string[]：GENERATION_PARAM_FIELDS 是 `as const` 的 readonly 字面量元组，
  // 展开后仍是 readonly 联合元素数组，`includes(k: string)` 收窄不了。
  const allowed: string[] = [...GENERATION_PARAM_FIELDS[modality]]

  const unknown = Object.keys(params).filter((k) => !allowed.includes(k))
  if (unknown.length) {
    return {
      ok: false,
      reason: `unsupported field(s) for ${nodeType || 'unknown'} node: ${unknown.join(', ')}`,
      allowed,
    }
  }

  const data: Record<string, unknown> = {}
  const applied: string[] = []

  for (const key of Object.keys(params)) {
    const value = params[key]
    if (value === undefined || value === null) continue

    // guideSceneId：三模态通用，且必须是注册表里真实存在的 id（不接受模型编造）
    if (key === 'guideSceneId') {
      if (typeof value !== 'string' || !getGenerationScene(value.trim())) {
        return {
          ok: false,
          reason: `unknown guideSceneId "${String(value)}" — call list_generation_scenes to get a valid scene id; if no scene matches, omit guide_scene_id`,
          allowed,
        }
      }
      data.guideSceneId = value.trim()
      applied.push(key)
      continue
    }

    // seed / negativePrompt：视频通用裸字段
    if (key === 'seed') {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        return { ok: false, reason: 'seed must be an integer', allowed }
      }
      data.seed = value
      applied.push(key)
      continue
    }
    if (key === 'negativePrompt') {
      if (typeof value !== 'string') {
        return { ok: false, reason: 'negativePrompt must be a string', allowed }
      }
      data.negativePrompt = value
      applied.push(key)
      continue
    }
    if (key === 'videoMode') {
      const videoModes = [
        'text_to_video',
        'image_to_video',
        'first_last_frame',
        'reference_to_video',
      ]
      if (typeof value !== 'string' || !videoModes.includes(value)) {
        return {
          ok: false,
          reason: `videoMode must be one of ${videoModes.join('|')}`,
          allowed,
        }
      }
      data.videoMode = value
      applied.push(key)
      continue
    }

    // 模型字段交给既有的 normalizeModelRef 链路（R-3：清单是唯一权威）
    if (key === 'imageModel' || key === 'videoModel' || key === 'audioModel') {
      if (typeof value !== 'string') {
        return { ok: false, reason: `${key} must be a string`, allowed }
      }
      const normalized = normalizeModelRef(modality as NodeModal, value)
      if (!normalized || normalized.fallback) {
        return { ok: false, reason: `unknown model "${value}"`, allowed }
      }
      data[key] = normalized.ref
      applied.push(key)
      continue
    }

    // image 扁平字段
    if (key === 'imageAspect') {
      if (typeof value !== 'string' || !SUPPORTED_ASPECT_RATIOS.has(value)) {
        return {
          ok: false,
          reason: `unsupported imageAspect "${String(value)}"`,
          allowed: [...SUPPORTED_ASPECT_RATIOS],
        }
      }
      data.imageAspect = value
      applied.push(key)
      continue
    }
    if (key === 'imageResolution') {
      if (typeof value !== 'string' || !IMAGE_RESOLUTIONS.includes(value as never)) {
        return { ok: false, reason: `unsupported imageResolution "${String(value)}"`, allowed: [...IMAGE_RESOLUTIONS] }
      }
      data.imageResolution = value
      applied.push(key)
      continue
    }
    if (key === 'imageCount') {
      if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 4) {
        return { ok: false, reason: 'imageCount must be an integer within 1..4', allowed }
      }
      data.imageCount = value
      applied.push(key)
      continue
    }

    // audio 扁平字段（与 AudioDockPanel 消费的 node.data 键一一对应）
    if (key === 'audioVoice') {
      if (typeof value !== 'string' || !value.trim()) {
        return { ok: false, reason: 'audioVoice must be a non-empty string', allowed }
      }
      // 音色号跨模型不通用 —— 必须按当前 audioModel 校验
      const modelRef = typeof nodeData.audioModel === 'string' ? nodeData.audioModel : ''
      // 与前端 catalogModelKeyFromValue 同源：ref 可能是编码过的 channelModel
      const modelKey = decodeChannelModel(modelRef)?.modelName ?? modelRef
      const entry = modelKey ? getModelEntryFromRows(currentCatalogEntries(), modelKey) : undefined
      // ⚠️ 查不到音色清单时**不能放行**：那会让任意音色号静默落库，
      // 而 dock 面板读不出/读错都无提示。与「失败绝不静默回落」同款纪律。
      if (!entry?.voices?.length) {
        return {
          ok: false,
          reason: modelKey
            ? `cannot verify audioVoice: model "${modelKey}" has no voice list — set audioModel first`
            : 'cannot verify audioVoice: node has no audioModel — set audioModel first',
          allowed,
        }
      }
      // voices 是 {id,label}[]，而 node.data.audioVoice 存的是 id（见 AudioDockPanel.syncFromNode）
      const voiceIds = entry.voices.map((v) => v.id)
      if (!voiceIds.includes(value)) {
        return { ok: false, reason: `voice "${value}" is not available for model "${modelKey}"`, allowed: voiceIds }
      }
      data.audioVoice = value
      applied.push(key)
      continue
    }
    if (key === 'audioEmotion' || key === 'audioLanguage') {
      if (typeof value !== 'string' || !value.trim()) {
        return { ok: false, reason: `${key} must be a non-empty string`, allowed }
      }
      data[key] = value
      applied.push(key)
      continue
    }
    if (key === 'audioSpeed' || key === 'audioVolume' || key === 'audioPitch') {
      const field = key.slice('audio'.length).toLowerCase() as 'speed' | 'volume' | 'pitch'
      const [min, max] = AUDIO_RANGES[field]
      if (!inRange(value, min, max)) {
        return { ok: false, reason: `${key} must be a number within ${min}..${max}`, allowed }
      }
      data[key] = value
      applied.push(key)
      continue
    }

    // video 嵌套设置
    if (key === 'videoSettings') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return { ok: false, reason: 'videoSettings must be an object', allowed }
      }
      const v = value as Record<string, unknown>
      const settings: Record<string, unknown> = {}
      if (v.aspectRatio !== undefined) {
        if (typeof v.aspectRatio !== 'string' || !SUPPORTED_ASPECT_RATIOS.has(v.aspectRatio)) {
          return {
            ok: false,
            reason: `unsupported videoSettings.aspectRatio "${String(v.aspectRatio)}"`,
            allowed: [...SUPPORTED_ASPECT_RATIOS],
          }
        }
        settings.aspectRatio = v.aspectRatio
      }
      if (v.resolution !== undefined) {
        if (typeof v.resolution !== 'string' || !VIDEO_RESOLUTIONS.includes(v.resolution as never)) {
          return {
            ok: false,
            reason: `unsupported videoSettings.resolution "${String(v.resolution)}"`,
            allowed: [...VIDEO_RESOLUTIONS],
          }
        }
        settings.resolution = v.resolution
      }
      if (v.duration !== undefined) {
        // 上界按模型能力 clamp（各模型 4~15s 不一）；下界固定 1s
        if (!inRange(v.duration, 1, 60)) {
          return { ok: false, reason: 'videoSettings.duration must be a number within 1..60', allowed }
        }
        settings.duration = Math.round(v.duration)
      }
      if (v.crop !== undefined) {
        if (typeof v.crop !== 'boolean') {
          return { ok: false, reason: 'videoSettings.crop must be a boolean', allowed }
        }
        settings.crop = v.crop
      }
      if (v.generateAudio !== undefined) {
        if (typeof v.generateAudio !== 'boolean') {
          return { ok: false, reason: 'videoSettings.generateAudio must be a boolean', allowed }
        }
        settings.generateAudio = v.generateAudio
      }
      if (Object.keys(settings).length === 0) {
        return { ok: false, reason: 'videoSettings has no recognized field', allowed }
      }
      data.videoSettings = settings
      applied.push(key)
      continue
    }
  }

  if (applied.length === 0) {
    return { ok: false, reason: 'params must contain at least one writable field', allowed }
  }
  return { ok: true, data, applied }
}

/** 由 canvas.edges 推导节点的上下游（只回 id+type+title，体积可控；悬空边跳过）。 */
export function relationsForNode(
  canvas: { nodes: CanvasNode[]; edges: CanvasEdge[] },
  nodeId: string,
): {
  upstream: Array<{ id: string; type: string; title: string }>
  downstream: Array<{ id: string; type: string; title: string }>
} {
  const brief = (id: string) => {
    const node = canvas.nodes.find((n) => n.id === id)
    if (!node) return null
    return { id: node.id, type: String(node.type ?? ''), title: nodeTitle(node) }
  }
  const upstream = canvas.edges
    .filter((e) => e.target === nodeId)
    .map((e) => brief(e.source))
    .filter((n): n is { id: string; type: string; title: string } => n !== null)
  const downstream = canvas.edges
    .filter((e) => e.source === nodeId)
    .map((e) => brief(e.target))
    .filter((n): n is { id: string; type: string; title: string } => n !== null)
  return { upstream, downstream }
}

function nodeToAgentAttachment(node: CanvasNode): SidebarAttachment | null {
  const data = node.data ?? {}
  const url = String(data.url ?? '').trim()
  const text = String(data.content ?? data.prompt ?? '').trim()
  if (!url && !text) return null

  const t = String(node.type ?? '')
  let mediaType: SidebarAttachment['mediaType'] = 'image'
  if (t === 'text' || t === 'prompt') mediaType = 'text'
  else if (t === 'video') mediaType = 'video'
  else if (t === 'audio') mediaType = 'audio'
  else if (t === 'image') mediaType = 'image'
  else if (text && !url) mediaType = 'text'
  else if (!url) return null

  return {
    id: `agent-ref-${node.id}`,
    mediaType,
    sourceKind: 'canvasNode',
    label: nodeTitle(node) || node.id,
    url: url || undefined,
    text: text || undefined,
    sourceNodeId: node.id,
  }
}

function assetKindFromNodeType(type: string): 'image' | 'video' | 'audio' | null {
  if (type === 'image') return 'image'
  if (type === 'video') return 'video'
  if (type === 'audio') return 'audio'
  return null
}

/**
 * 视频 prompt 模板入参归一化（根治 P0/D1）。
 * 两种形态互斥：
 * - label 直传（新模型面）：style 为字符串 = catalog 精确 label；相机为白名单精确值；时间分段 snake_case。
 * - canonical {id,resolved}（既有 DTO/落盘形态）：原样透传，shared contract 继续校验（含 auto 兼容分支）。
 * label 非法时直接 400 并附该维度合法 label 清单，让模型一轮自纠；不做模糊匹配静默纠偏。
 */
export function normalizeVideoPromptPresetInput(raw: unknown): VideoPromptPresetData {
  if (!raw || typeof raw !== 'object') return raw as VideoPromptPresetData
  const input = raw as Record<string, unknown>
  const firstDim = input.style
  // canonical 形态：style 已是 {id,resolved} 对象（或缺席，交由 contract 报错）
  if (!firstDim || typeof firstDim !== 'string') return raw as VideoPromptPresetData

  const dimensions = ['style', 'color', 'composition', 'rhythm'] as const
  const result: Record<string, unknown> = {}
  for (const dimension of dimensions) {
    const label = input[dimension]
    const resolved =
      typeof label === 'string' ? resolvePresetSlotFromLabel(dimension, label) : null
    if (!resolved) {
      const allowed =
        dimension === 'style'
          ? VIDEO_PROMPT_STYLE_PRESETS.map((e) => e.label)
          : dimension === 'color'
            ? VIDEO_PROMPT_COLOR_PRESETS.map((e) => e.label)
            : dimension === 'composition'
              ? VIDEO_PROMPT_COMPOSITION_PRESETS.map((e) => e.label)
              : VIDEO_PROMPT_RHYTHM_PRESETS.map((e) => e.label)
      throw new BadRequestException({
        message: `${dimension} label 不在 catalog 中（合法 label：${allowed.join('、')}）；请先调用 list_video_prompt_presets 获取权威清单`,
        reason: 'invalid_prompt_preset',
      })
    }
    result[dimension] = resolved
  }

  const cameraRaw = (input.camera ?? {}) as Record<string, unknown>
  result.camera = {
    body: cameraRaw.body,
    lens: cameraRaw.lens,
    focal: cameraRaw.focal,
    aperture: cameraRaw.aperture,
  }

  const segments = input.time_segments
  if (Array.isArray(segments)) {
    result.timeSegments = segments.map((segment) => {
      const s = (segment ?? {}) as Record<string, unknown>
      return { startSec: s.start_sec ?? s.startSec, endSec: s.end_sec ?? s.endSec, action: s.action }
    })
  }
  if (input.timeSegments !== undefined) result.timeSegments = input.timeSegments
  if (input.continuous_take !== undefined) result.continuousTake = input.continuous_take
  if (input.continuousTake !== undefined) result.continuousTake = input.continuousTake
  return result as unknown as VideoPromptPresetData
}

const WORKFLOW_FETCH_TIMEOUT_MS = 15_000
const WORKFLOW_MAX_BYTES = 2 * 1024 * 1024

type ImportedCanvasNode = CanvasNode & {
  parentNode?: string
  extent?: 'parent'
  expandParent?: boolean
}

function formatWorkflowValidationError(err: unknown): string {
  if (err && typeof err === 'object' && 'issues' in err && Array.isArray((err as { issues: unknown }).issues)) {
    const issues = (err as { issues: Array<{ path: Array<string | number>; message: string }> }).issues
    if (issues.length) {
      return issues
        .map((issue) => {
          const path = issue.path.length ? issue.path.join('.') : 'workflow'
          return `${path}: ${issue.message}`
        })
        .join('; ')
    }
  }
  return err instanceof Error ? err.message : '工作流格式无效'
}

function inferPersistKind(nodeType: string | undefined, mediaKind?: string): 'image' | 'video' | 'audio' {
  const fromIndex = String(mediaKind ?? '').toLowerCase()
  if (fromIndex === 'image' || fromIndex === 'video' || fromIndex === 'audio') {
    return fromIndex
  }
  return assetKindFromNodeType(String(nodeType ?? '')) ?? 'image'
}

async function fetchWorkflowJson(workflowUrl: string): Promise<unknown> {
  let parsed: URL
  try {
    parsed = new URL(workflowUrl)
  } catch {
    throw new BadRequestException('workflowUrl 无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException('workflowUrl 仅支持 http/https')
  }

  let res: Response
  try {
    res = await fetch(parsed.href, { signal: AbortSignal.timeout(WORKFLOW_FETCH_TIMEOUT_MS) })
  } catch (err) {
    throw new BadRequestException(err instanceof Error ? `拉取工作流失败: ${err.message}` : '拉取工作流失败')
  }
  if (!res.ok) {
    throw new BadRequestException(`拉取工作流失败: HTTP ${res.status}`)
  }

  const contentLength = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(contentLength) && contentLength > WORKFLOW_MAX_BYTES) {
    throw new BadRequestException('工作流文件过大')
  }

  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.byteLength > WORKFLOW_MAX_BYTES) {
    throw new BadRequestException('工作流文件过大')
  }

  try {
    return JSON.parse(new TextDecoder().decode(buf)) as unknown
  } catch {
    throw new BadRequestException('工作流 JSON 解析失败')
  }
}

function toStudioRefs(node: CanvasNode, canvas: CanvasData): StudioRefInput[] {
  return resolveNodeRefs({
    targetNodeId: node.id,
    targetType: String(node.type),
    nodes: canvas.nodes,
    edges: canvas.edges,
    localRefs: (node.data?.localRefs as LocalRefBinding[] | undefined) ?? [],
    refOrder: (node.data?.refOrder as string[]) ?? [],
  })
    .filter((r) => !r.stale)
    .map((r) => ({
      refKey: r.refKey,
      mediaType: r.mediaType,
      label: r.label,
      text: r.payload.text,
      url: r.payload.url,
    }))
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * G5 · 画布概况（精简版）。
 *
 * 只回答「周围有什么」——节点总数与类型分布。**不注入** vision / sidebar /
 * memory 全文：那是链路 A 决策阶段已经读过的内容，生成阶段重复灌入只会稀释
 * prompt 并放大 token 成本。
 */
function summarizeCanvas(canvas: CanvasData, targetNodeId: string): string {
  const total = canvas.nodes.length
  const byType = new Map<string, number>()
  for (const n of canvas.nodes) {
    const t = String(n.type ?? 'node')
    byType.set(t, (byType.get(t) ?? 0) + 1)
  }
  const dist = [...byType.entries()].map(([t, c]) => `${t} ${c}`).join('、')
  return `画布共 ${total} 个节点（${dist}），当前生成节点 ${targetNodeId}`
}

/**
 * 合成注入用的创作上下文。
 *
 * `selectionDigest` 目前**只有在调用方显式传入时才有值** —— 画布「选中 = 默认指代」
 * 的通道（spec 2026-10-06）尚在排期，服务端没有可信的选中态可读取，
 * 因此这里**不伪造**一个「当前选中」。宁可少给，也不给模型假的世界状态。
 */
function buildNodeContext(
  canvas: CanvasData,
  targetNodeId: string,
  provided?: { selectionDigest?: string; canvasSummary?: string },
): { selectionDigest?: string; canvasSummary?: string } | undefined {
  const selectionDigest = provided?.selectionDigest?.trim()
  const canvasSummary = provided?.canvasSummary?.trim() || summarizeCanvas(canvas, targetNodeId)
  const ctx: { selectionDigest?: string; canvasSummary?: string } = {}
  if (selectionDigest) ctx.selectionDigest = selectionDigest
  if (canvasSummary) ctx.canvasSummary = canvasSummary
  return Object.keys(ctx).length > 0 ? ctx : undefined
}

function clampImageGenCount(n: unknown): number {
  const v = typeof n === 'number' ? n : Number(n)
  if (!Number.isFinite(v)) return 1
  return Math.max(1, Math.min(4, Math.round(v)))
}

type AccountGenPrefs = {
  defaultImageModel: string
  defaultVideoModel: string
  defaultTextModel: string
  defaultAudioModel: string
  canvasImageCount: number
  defaultImageAspect: string
  defaultImageResolution: string
  defaultVideoAspect: string
  defaultVideoDuration: number
  defaultVideoResolution: string
  defaultVideoCrop: string
  audioVoice: string
  audioFormat: string
  audioSpeed: number
  audioInstructions: string | null
  /**
   * 授权自动生成（规格 2026-11-22-generation-auto-approve-gate-design §3.2）：
   * 账号级用户偏好，`manual` = 每次确认（缺省），`auto` = 已授权。
   * 作用域 = image + audio（video 不对用户级开放，见 USER_AUTO_ELIGIBLE_MEDIA）。
   */
  autoApproveGenerations: 'manual' | 'auto'
}

const HARDCODE_PREFS: AccountGenPrefs = {
  defaultImageModel: '',
  defaultVideoModel: '',
  defaultTextModel: '',
  defaultAudioModel: '',
  canvasImageCount: 1,
  defaultImageAspect: '16:9',
  defaultImageResolution: '1K',
  defaultVideoAspect: '16:9',
  defaultVideoDuration: 5,
  defaultVideoResolution: '720p',
  defaultVideoCrop: 'none',
  audioVoice: 'female-shaonv',
  audioFormat: 'mp3',
  audioSpeed: 1,
  audioInstructions: null,
  autoApproveGenerations: 'manual',
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

function parseVisionQaResponse(raw: string): ParsedVisionQaJson {
  return parseVisionQaJson(raw)
}

function parseRecordText(metadata: string | null | undefined, prompt: string): string {
  if (!metadata) return prompt
  try {
    const meta = JSON.parse(metadata) as { text?: string }
    return meta.text ?? prompt
  } catch {
    return prompt
  }
}

// 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
// parseRecordPromptContent（解析 prompt 生成记录的 metadata.content/mode/text，
// runPromptGeneration 消费）曾定义于此；随 prompt 生成链路整链移除。
// ⚠️ parseRecordText 保留——run_text_generation 仍在用，别顺手删错。

function modalityDefaults(nodeType: NodeType | string, prefs: AccountGenPrefs): Record<string, unknown> {
  switch (nodeType) {
    case 'image':
      return {
        imageModel: prefs.defaultImageModel || undefined,
        imageAspect: prefs.defaultImageAspect || '16:9',
        imageResolution: prefs.defaultImageResolution || '1K',
        imageCount: clampImageGenCount(prefs.canvasImageCount),
      }
    case 'video':
      return {
        videoModel: prefs.defaultVideoModel || undefined,
        videoSettings: {
          aspectRatio: prefs.defaultVideoAspect || '16:9',
          duration: prefs.defaultVideoDuration || 5,
          resolution: prefs.defaultVideoResolution || '720p',
          crop: prefs.defaultVideoCrop || 'none',
        },
      }
    case 'text':
    case 'prompt':
      return {
        textModel: prefs.defaultTextModel || undefined,
      }
    case 'audio':
      return {
        audioModel: prefs.defaultAudioModel || undefined,
        audioVoice: prefs.audioVoice || 'female-shaonv',
        audioFormat: prefs.audioFormat || 'mp3',
        audioSpeed: prefs.audioSpeed ?? 1,
        ...(prefs.audioInstructions ? { audioInstructions: prefs.audioInstructions } : {}),
      }
    default:
      return {}
  }
}

function canEditImageNodeType(input: {
  type: string
}): boolean {
  return input.type === 'image'
}

/**
 * 生成实际使用的参数回读（工具结果质量信号，spec 2026-10-12 §2.2 数据源拍板 A）。
 * 与节点 dock（用户意图 SSOT）职责分离：dock 显示设定值，used 是执行事实——
 * turnaround pipeline 的 2:1/2K 静默 bump 据此对 agent 可判读。
 */
export interface ImageGenUsedParams {
  /** 实际传给上游的模型 ref；未显式解析时 undefined（pi-runtime 侧报 "unspecified"，不造值）。 */
  model?: string
  aspectRatio: string
  resolution: string
  count: number
}

@Injectable()
export class AgentCanvasToolsService {
  /** Overridable in unit tests */
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS
  pollTimeoutMs = DEFAULT_POLL_TIMEOUT_MS
  /** SP-F O2：暂存/回执异常路径的可观测出口（测试可 spy） */
  private readonly logger = new Logger(AgentCanvasToolsService.name)

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StudioService) private readonly studio: StudioService,
    @Inject(MaterialService) private readonly material: MaterialService,
    @Inject(VideoGenerationOrchestrator) private readonly videoOrchestrator: VideoGenerationOrchestrator,
    @Inject(PersistRemoteService) private readonly persistRemote: PersistRemoteService,
    @Inject(ImageSliceService) private readonly imageSliceService: ImageSliceService,
    // update_node 的模型白名单校验需要按 userId 取 selectable 清单（ProviderModule 已在 AgentModule imports）
    @Inject(ProviderService) private readonly provider: ProviderService,
    // 两产品线拆分 path A 的 seam：画布动作落地实现可替换（归属待定）。
    // 可选 —— 未提供时回退默认实现，保证现有调用/测试行为不变。
    @Optional()
    @Inject(CANVAS_ACTION_APPLIER)
    private readonly canvasActionApplier?: CanvasActionApplier,
    // 生成失败回注（PR3，spec §6）：⚠️ 必须经 ModuleRef 运行时惰性解析、**不能构造器注入**。
    // AgentService → 本 service（构造依赖）→ GenerationRecoveryService → port → AgentService
    // 会构成 Nest 实例化环 ⇒ DI 死锁、事件循环耗尽、进程静默 exit 0（#399 前的两次部署事故）。
    // ModuleRef 同样 @Optional：单测手工构造不传也零破坏；运行时拿不到 = flag 第二道闸。
    @Optional()
    @Inject(ModuleRef)
    private readonly moduleRef?: ModuleRef,
    @Optional()
    @Inject(ScriptFreezeProjectionService)
    private readonly scriptFreezeProjection?: ScriptFreezeProjectionService,
    @Optional()
    @Inject(PinVersionProjectionService)
    private readonly pinVersionProjection?: PinVersionProjectionService,
    // 角色卡确定性锁定注入（P1）：无绑定时恒 no-op，零回归
    @Optional()
    @Inject(CharacterCardLockService)
    private readonly characterCardLock?: CharacterCardLockService,
    // 网页内容抓取 / 热度发现（规格 2027-01-01）：AgentModule 用 useFactory 装配。
    // @Optional ⇒ 既有单测不传也零破坏；缺失时端点 fail-closed 返回 not_configured。
    @Optional()
    @Inject(WebContentService)
    private readonly webContent?: WebContentService,
    @Optional()
    @Inject(WebTrendingService)
    private readonly webTrendingService?: WebTrendingService,
  ) {}

  private lockDataPatchOf(patch: CharacterCardLockPatch | undefined): Record<string, unknown> {
    if (!patch?.applied) return {}
    return {
      ...(patch.localRefs ? { localRefs: patch.localRefs } : {}),
      ...(patch.prompt ? { prompt: patch.prompt } : {}),
      ...(patch.audioVoice ? { audioVoice: patch.audioVoice } : {}),
      ...(patch.audioRoles ? { audioRoles: patch.audioRoles } : {}),
    }
  }

  /** 运行时惰性解析回注服务（构造环见上）。解析失败 = 未装配 = 不发射（fail-open）。 */
  private get generationRecovery(): GenerationRecoveryService | undefined {
    try {
      return this.moduleRef?.get(GenerationRecoveryService, { strict: false })
    } catch {
      return undefined
    }
  }

  /** 画布动作落地实现：注入优先，缺省回退默认（@lnkpi/agent 的 applyCanvasActions）。 */
  private get applier(): CanvasActionApplier {
    return this.canvasActionApplier ?? defaultCanvasActionApplier
  }

  private async loadAccountGenPrefs(userId: string): Promise<AccountGenPrefs> {
    const row = await this.prisma.userAiPreferences.findUnique({ where: { userId } })
    if (!row) return { ...HARDCODE_PREFS }
    return {
      defaultImageModel: row.defaultImageModel || '',
      defaultVideoModel: row.defaultVideoModel || '',
      defaultTextModel: row.defaultTextModel || '',
      defaultAudioModel: row.defaultAudioModel || '',
      canvasImageCount: row.canvasImageCount ?? 1,
      defaultImageAspect: row.defaultImageAspect || '16:9',
      defaultImageResolution: row.defaultImageResolution || '1K',
      defaultVideoAspect: row.defaultVideoAspect || '16:9',
      defaultVideoDuration: row.defaultVideoDuration || 5,
      defaultVideoResolution: row.defaultVideoResolution || '720p',
      defaultVideoCrop: row.defaultVideoCrop || 'none',
      audioVoice: row.audioVoice || 'female-shaonv',
      audioFormat: row.audioFormat || 'mp3',
      audioSpeed: row.audioSpeed ?? 1,
      audioInstructions: row.audioInstructions ?? null,
      autoApproveGenerations: row.autoApproveGenerations === 'auto' ? 'auto' : 'manual',
    }
  }

  // 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
  // upsertPromptNode（全量覆盖语义：prompt/content/title 一起写；新建时
  // nextNodeId('prompt') + nodeType:'prompt'）曾定义于此。随 prompt 节点
  // 下线整链移除（controller 端点 + pi-runtime upsert_prompt_node 工具同批删）；
  // 文案节点写入统一走 upsertMediaNode(targetType='text')。

  async getNode(
    input: { sessionId: string; nodeId: string },
  ): Promise<CanvasNode & ReturnType<typeof relationsForNode>> {
    const { canvas } = await this.loadSession(input.sessionId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    // 上下游是该节点的一等属性；拆第二个读工具只会迫使模型记住"读节点要调两次"
    return { ...node, ...relationsForNode(canvas, node.id) }
  }

  /**
   * P2-c 层① 确定性连续性自检（spec 2027-01-01-p2c-writer-subrun-continuity §3.2）。
   * 定位口径（单一真源 = shared 发现器模式）：剧本 = DISCOVERY_S4_SCRIPT_PATTERN + 集号；
   * 账本 = DISCOVERY_LEDGER_PATTERN + (episode-1)；roster = 累计 episode<k 全部账本「人物状态」人物集。
   * 缺料是**合法判定结果**（ok:false），不抛 500；episode 形态非法才 400。
   */
  async checkContinuity(input: { sessionId: string; episode: number }) {
    const episode = input?.episode
    if (!Number.isInteger(episode) || episode < 1 || episode > 99) {
      throw new BadRequestException('episode_invalid：episode 必须是 1..99 的整数')
    }
    const { canvas } = await this.loadSession(input.sessionId)
    const titleOf = (n: { data?: { title?: unknown } }) => String(n.data?.title ?? '')
    const bodyOf = (n: { data?: { content?: unknown } }) => String(n.data?.content ?? '')

    const scriptNode = canvas.nodes.find(
      (n) => n.type === 'text' && (() => {
        const m = DISCOVERY_S4_SCRIPT_PATTERN.exec(titleOf(n))
        return m ? Number(m[1]) === episode : false
      })(),
    )
    if (!scriptNode || !bodyOf(scriptNode).trim()) {
      return { ok: false as const, code: 'ledger_malformed' as const, detail: `script_not_found：EP${String(episode).padStart(2, '0')} 剧本节点不存在或正文为空` }
    }

    const prevEp = episode - 1
    const ledgerNodes = canvas.nodes.filter((n) => n.type === 'text' && DISCOVERY_LEDGER_PATTERN.test(titleOf(n)))
    const prevLedger = ledgerNodes.find((n) => {
      const m = DISCOVERY_LEDGER_PATTERN.exec(titleOf(n))
      return m ? Number(m[1]) === prevEp : false
    })
    if (!prevLedger || !bodyOf(prevLedger).trim()) {
      return { ok: false as const, code: 'ledger_malformed' as const, detail: `ledger_not_found：EP${String(prevEp).padStart(2, '0')} 账本节点（本集流水 · EP${String(prevEp).padStart(2, '0')} · 剧名）不存在或为空` }
    }
    const roster = [...new Set(ledgerNodes
      .filter((n) => {
        const m = DISCOVERY_LEDGER_PATTERN.exec(titleOf(n))
        return m ? Number(m[1]) < episode : false
      })
      .flatMap((n) => ledgerCharacters(bodyOf(n))))]

    return checkContinuity(bodyOf(scriptNode), bodyOf(prevLedger), roster)
  }

  /** VISP S-7：read_media 取图（无状态：不查库，只读 uploads 本地盘，唯一取图点）。 */
  async readMedia(input: { url?: string }) {
    return loadReadMediaImage({ url: input?.url })
  }

  /**
   * VoiceStudio P2：read_audio 取音频（spec 2026-11-24-voicestudio-p1p2 §5.2）。
   * url（uploads 引用）直达；nodeId 须配 sessionId，经画布 SSOT 解析节点音频
   * url（与 startAudioGeneration 同款 node.data.url 口径）后走同一读盘加载器。
   * 合规 #1（限自有参考音频）由加载器的 uploads 形态匹配 enforcement。
   */
  async readAudio(input: { url?: string; sessionId?: string; nodeId?: string }) {
    let url = (input?.url ?? '').trim()
    if (!url && input?.nodeId) {
      if (!input.sessionId) {
        return { ok: false as const, error: 'nodeId 需同时提供 sessionId（画布 SSOT 解析入口）' }
      }
      const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
      const dataUrl = typeof node.data?.url === 'string' ? node.data.url.trim() : ''
      if (!dataUrl) {
        return { ok: false as const, error: `节点 ${input.nodeId} 上没有音频 url（audio 节点才有产物 url）` }
      }
      url = dataUrl
    }
    if (!url) return { ok: false as const, error: '缺少 url 或 nodeId（二选一）' }
    return loadReadAudio({ url })
  }

  /**
   * VoiceStudio P3：克隆/设计音色合规台账登记（spec §6#3 来源标记）。
   * pi-runtime clone_voice / design_voice 成功后调用；幂等 upsert（userId+profileId），
   * refUrl uploads 形态校验在 registry（防御纵深：链路绕行也进不了台账）。
   */
  async registerVoiceProfile(input: {
    userId?: string
    profileId?: string
    profileName?: string
    displayName?: string
    source?: string
    refUrl?: string
  }) {
    return registerVoiceProfile(this.prisma, input ?? {})
  }

  /** 焦点过滤阈值（审计 P0-①）：≤ 此数全量返回，避免小画布反而丢信息。 */
  private static readonly CANVAS_SUMMARY_FULL_LIMIT = 30

  async getCanvasSummary(input: {
    sessionId: string
    focusNodeId?: string
  }): Promise<{
    nodes: Array<{ id: string; type: string; title: string; status: string }>
    /**
     * 分组摘要（含 id / title / colorKey / childIds）。
     *
     * ⭐ 2026-10-21：分组工具落地时补上这一段。Agent 建组后需要 `group_id`
     * 才能调 `set_group_color` / `ungroup_group`，而 **group_id 由前端生成**
     * （`group-${Date.now().toString(36)}`）⇒ Agent 自己算不出来，只能从服务端读。
     * 为什么放这里而不是 `get_canvas_layout`：`get_canvas_layout` 在**延迟集**
     * （`tiering.ts` 的 ALWAYS_ON 之外），而 tool_search 触发率实测为 0 ⇒
     * 依赖它取 id 等于把「改色/解组」挂在一条实测走不通的链路上。
     * `get_canvas_summary` 相反：常驻 + description 自称 "Call this first"，
     * 是 Agent 读画布的**主入口** ⇒ 把 groups 挂在它上面才是可达路径。
     *
     * ⚠️ 与 `nodes` 的焦点过滤**刻意不同步**：焦点过滤是「聚焦某节点的邻域」，
     * 而分组是**跨节点的整体**，被焦点过滤掉会直接让 Agent 找不到目标组
     * ⇒ groups 恒返回全量（分组数量级远小于节点数，代价可忽略）。
     */
    groups: Array<{ id: string; title: string; colorKey?: string; childIds: string[] }>
    omittedCount?: number
    focusNodeId?: string
    /**
     * D-1 L3（spec §5.1）只读派生：`data.stale === true` 的节点 id 列表。
     * stale 闭包在写路径（applyStalePropagation，单一写者事务内）已完成——
     * 读路径是直读字段，**不遍历边、不调 downstreamClosure**。
     * 空列表缺省键不出现（A-3 纪律）。
     */
    staleNodeIds?: string[]
    /**
     * D-1 L3 只读派生：携带任一资产字段（assetId / version / stale）的节点摘要。
     * 条目内缺省键不出现（data 没有的字段不写进条目，而非填 null）。
     * 与 groups 同理**不做焦点过滤**：stale/lineage 是跨节点整体事实，
     * 被焦点过滤掉会让 Agent 看不到下游失效状态。
     */
    lineage?: Array<{ nodeId: string; assetId?: string; version?: number; stale?: boolean }>
  }> {
    const { canvas } = await this.loadSession(input.sessionId)
    // D-1 L3 只读派生（spec §5.1）：直读 node.data 字段。data 可能缺失/垃圾
    // （存量节点常态）——只做字段读取兜底，绝不抛错中断读链路
    // （与 applyStalePropagation / getAssetContractSnapshot 同款纪律）。
    let staleNodeIds: string[] | undefined
    let lineage: Array<{ nodeId: string; assetId?: string; version?: number; stale?: boolean }> | undefined
    for (const n of canvas.nodes) {
      const data = (n as { data?: unknown }).data
      if (data === null || typeof data !== 'object') continue
      const rec = data as Record<string, unknown>
      const stale = rec.stale === true
      const assetId = typeof rec.assetId === 'string' && rec.assetId.length > 0 ? rec.assetId : undefined
      const version =
        typeof rec.version === 'number' && Number.isFinite(rec.version) ? rec.version : undefined
      if (stale) (staleNodeIds ??= []).push(n.id)
      if (stale || assetId !== undefined || version !== undefined) {
        lineage ??= []
        lineage.push({
          nodeId: n.id,
          ...(assetId !== undefined && { assetId }),
          ...(version !== undefined && { version }),
          ...(stale && { stale: true }),
        })
      }
    }
    const all = canvas.nodes.map((n) => ({
      id: n.id,
      type: n.type,
      title: nodeTitle(n),
      status: nodeStatus(n),
    }))
    const groups = summarizeGroups(canvas.groups ?? [])
    // 焦点过滤 fail-open 三闸：无焦点 / 小画布 / 焦点不存在 → 全量（任何一类都不丢信息）。
    const focus = input.focusNodeId
    if (!focus || all.length <= AgentCanvasToolsService.CANVAS_SUMMARY_FULL_LIMIT)
      return { nodes: all, groups, ...(staleNodeIds !== undefined && { staleNodeIds }), ...(lineage !== undefined && { lineage }) }
    if (!canvas.nodes.some((n) => n.id === focus))
      return { nodes: all, groups, ...(staleNodeIds !== undefined && { staleNodeIds }), ...(lineage !== undefined && { lineage }) }
    const keep = new Set<string>([focus])
    for (const e of canvas.edges) {
      if (e.source === focus) keep.add(e.target)
      if (e.target === focus) keep.add(e.source)
    }
    const nodes = all.filter((n) => keep.has(n.id))
    return {
      nodes,
      groups,
      omittedCount: all.length - nodes.length,
      focusNodeId: focus,
      ...(staleNodeIds !== undefined && { staleNodeIds }),
      ...(lineage !== undefined && { lineage }),
    }
  }

  async addNodesBatch(input: {
    sessionId: string
    userId: string
    items: Array<{
      key: string
      title: string
      targetType: NodeType | string
      prompt?: string
      position?: { x: number; y: number }
      pipeline?: string
      imageAspect?: string
      videoSettings?: {
        aspectRatio?: string
        duration?: number
        resolution?: string
        crop?: string
        generateAudio?: boolean
      }
      videoMode?: string
      referenceImageUrl?: string
      guideSceneId?: string
      guideEditIntentId?: string
      format?: string
      /**
       * 文本节点正文（spec 2026-12-16 §4 闸门二）。
       * 与 format 同款处置：仅 text 合法、fail-closed、缺省不写键（存量语义不变）。
       */
      content?: string
      /** 分镜机检输入元数据（2027-01-01 规格 §2 B）：仅 text 合法、白名单在 upsertMediaNode 校验。 */
      storyboard?: Record<string, unknown>
    }>
    /** SP-A：批内连边。端点按「本批 key → 既有节点 id」序解析；未解析 fail-closed 整体 400。 */
    edges?: Array<{ source: string; target: string }>
    stage?: boolean
  }): Promise<{ nodes: Array<{ key: string; nodeId: string }>; actions: CanvasAction[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)

    // E3：key 批内唯一 + 非空 + 长度上限
    const seenKeys = new Set<string>()
    for (const item of input.items) {
      const key = String(item.key ?? '').trim()
      if (!key) throw new BadRequestException('items[].key 不能为空')
      if (key.length > 64) throw new BadRequestException('items[].key 长度不能超过 64')
      if (seenKeys.has(key)) throw new BadRequestException(`items[].key 重复：${key}`)
      seenKeys.add(key)
    }
    // E2：服务端兜底 cap（pi 工具层已有同款校验，双保险）
    if (input.items.length > BATCH_NODES_MAX) {
      throw new BadRequestException(`单批最多 ${BATCH_NODES_MAX} 个节点（got ${input.items.length}）`)
    }
    // ⭐ NodeType 运行时白名单（根治理：防「已下线类型复活」）。
    //   NodeType 已收敛为 4 项（image/video/audio/text，见 @lnkpi/shared）；prompt(2026-10-17)、
    //   group/shot/sceneComposer(2026-10-19)、mediaInput 等已下线类型**不得再被生产出来**。
    //   此前 targetType 只有 TS 断言、无运行时校验 ⇒ 传 'prompt' 会真的落库一个已下线类型的节点。
    //   ⛔ 本校验只拦**新建**（agent 造节点）；存量画布里已存在的历史节点照常渲染（存量冻结只读）。
    for (const item of input.items) {
      const targetType = String(item.targetType ?? '').trim() || 'image'
      if (!CREATABLE_NODE_TYPES.has(targetType)) {
        throw new BadRequestException(
          `targetType "${targetType}" 不可创建：仅支持 ${[...CREATABLE_NODE_TYPES].join('|')}` +
            '（其余类型已下线；存量历史节点不受影响）',
        )
      }
    }

    const prefs = await this.loadAccountGenPrefs(input.userId)

    // 放置内核：一次性算全批（锚点感知 edges 引用的既有节点；本批 key 天然不进锚点统计）。
    // Phase 2b ③：用带报告版——fail-open 残余重叠显式透出，放置不阻塞但不再静默。
    const placementReport = placeBatchNodesWithReport(
      canvas.nodes as LayoutNode[],
      input.items.map((it) => ({ key: it.key, type: String(it.targetType || 'image') })),
      input.edges,
    )
    const placements = placementReport.placements

    const actions: CanvasAction[] = []
    const mapping: Array<{ key: string; nodeId: string }> = []

    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i]
      const nodeType = (item.targetType || 'image') as NodeType
      const nodeId = nextNodeId(nodeType)
      const position = item.position ?? placements.get(item.key) ?? { x: 80, y: 80 }
      const defaults = modalityDefaults(nodeType, prefs)
      const nodeData: Record<string, unknown> = {
        title: item.title,
        manifestKey: item.key,
        prompt: item.prompt ?? '',
        status: 'draft',
        ...defaults,
      }
      if (item.pipeline) nodeData.pipeline = item.pipeline
      if (item.imageAspect) nodeData.imageAspect = item.imageAspect
      if (item.videoSettings && typeof item.videoSettings === 'object') {
        const base =
          nodeData.videoSettings && typeof nodeData.videoSettings === 'object'
            ? (nodeData.videoSettings as Record<string, unknown>)
            : {}
        nodeData.videoSettings = { ...base, ...item.videoSettings }
      }
      if (item.videoMode) nodeData.videoMode = item.videoMode
      if (item.referenceImageUrl) nodeData.referenceImageUrl = item.referenceImageUrl
      if (item.guideSceneId) nodeData.guideSceneId = item.guideSceneId
      if (item.guideEditIntentId) nodeData.guideEditIntentId = item.guideEditIntentId
      // 格式即属性（规格 §4.4/§5.3）：缺省不写键（存量语义不变）；仅 text 节点合法；
      // fail-closed 在此兜底（绕 HTTP 的内部调用不过 DTO）。
      if (item.format !== undefined) {
        assertTextNodeFormat(item.format)
        if (nodeType !== 'text') throw new BadRequestException('仅 text 节点可携带 format')
        nodeData.format = item.format
      }
      // 正文（闸门二）：与 format 同款语义 —— 仅 text 合法、fail-closed、缺省不写键。
      // ⚠️ 有正文 ⇒ status 从 draft 转 completed（与 setNodeContent 既有语义一致）：
      // 「draft 且无正文」正是回合终态守卫判定「产物未落地」的依据，
      // 建即带正文时若仍留 draft ⇒ 守卫会误报（假红）。
      if (item.content !== undefined && item.content.length > 0) {
        if (nodeType !== 'text') throw new BadRequestException('仅 text 节点可携带 content')
        nodeData.content = item.content
        nodeData.status = 'completed'
      }
      // 分镜机检输入元数据（2027-01-01 规格 §2 B）：仅 text 合法、fail-closed、缺省不写键。
      if (item.storyboard && typeof item.storyboard === 'object' && Object.keys(item.storyboard).length) {
        if (nodeType !== 'text') throw new BadRequestException('仅 text 节点可携带 storyboard')
        nodeData.storyboard = item.storyboard
      }
      // 分镜表内容硬门（2027-01-02，D1/D4/D5）：正文是镜头表 ⇒ 落库前必须过确定性校验。
      if (typeof nodeData.content === 'string' && nodeData.content.length > 0) {
        this.assertStoryboardContentGate({
          canvas,
          content: nodeData.content,
          nodeTitle: item.title,
          meta: this.storyboardMetaFromRaw(item.storyboard),
        })
      }
      actions.push({
        type: 'add_node',
        payload: {
          id: nodeId,
          nodeType,
          position,
          data: nodeData,
        },
      })
      mapping.push({ key: item.key, nodeId })
    }

    // E1：edges 端点解析（key 优先于既有 id）+ 批内/库内去重 + fail-closed
    if (input.edges?.length) {
      const idByKey = new Map(mapping.map((m) => [m.key, m.nodeId]))
      const nodeIds = new Set(canvas.nodes.map((n) => n.id))
      const unresolved: string[] = []
      // SP-D（ADR-0014）：批内自环/成环 fail-closed（基线 = 画布存量边 + 本批已接受边）
      const accEdges: Array<{ source: string; target: string }> = [...canvas.edges]
      const invalidShapes: string[] = []
      const seenEdges = new Set<string>()
      for (const e of input.edges) {
        const source = idByKey.get(e.source) ?? (nodeIds.has(e.source) ? e.source : null)
        const target = idByKey.get(e.target) ?? (nodeIds.has(e.target) ? e.target : null)
        if (!source || !target) {
          unresolved.push(`${e.source} -> ${e.target}`)
          continue
        }
        if (source === target) {
          invalidShapes.push(`${source} -> ${target} (self-loop)`)
          continue
        }
        const dedupeKey = `${source}->${target}`
        if (seenEdges.has(dedupeKey)) continue
        if (wouldCreateCycle(accEdges, source, target)) {
          invalidShapes.push(`${source} -> ${target} (cycle)`)
          continue
        }
        seenEdges.add(dedupeKey)
        accEdges.push({ source, target })
        actions.push({
          type: 'add_edge',
          payload: {
            id: edgeId(source, target),
            source,
            target,
          },
        })
      }
      if (invalidShapes.length > 0) {
        throw new BadRequestException(
          `edges 非法（禁自环、禁成环）：${invalidShapes.join('; ')}`,
        )
      }
      if (unresolved.length > 0) {
        throw new BadRequestException(
          `edges 端点无法解析（不在本批 key 也不在画布节点）：${unresolved.join('; ')}`,
        )
      }
    }

    await this.applyOrStage(input.sessionId, actions, input.stage)
    // Phase 2b ③：残余重叠显式化——fail-open 落位的 key 映射回 nodeId 透出（无残余不带字段）。
    const nodeIdByKey = new Map(mapping.map((m) => [m.key, m.nodeId]))
    const placementResidual = placementReport.residual.map((r) => ({
      key: r.key,
      nodeId: nodeIdByKey.get(r.key) ?? r.key,
      overlapArea: Math.round(r.overlapArea),
    }))
    return {
      nodes: mapping,
      actions,
      ...(placementResidual.length > 0 ? { placementResidual } : {}),
    }
  }

  /**
   * 分镜表内容硬门（2027-01-02，缺陷 D1/D2/D4/D5）。
   *
   * 任何经 agent 工具面写入「含 11 列镜头表」的文本节点（upsert_media_node /
   * set_node_text / create_nodes_batch）在落库前必须通过确定性校验，失败即 400 回喂
   * agent 自愈（不落库、不静默通过）：
   *  - 11 列固定顺序 + `validateStoryboardTable`（Beat 时间轴从 0 起 / Σ=时长 / 分组上限）
   *    ⇒ 修 D4（S3 把 Beat 写成全剧全局时间轴仍交付）；
   *  - 剧本台词逐字进入 Audio 列 ⇒ 修 D1（3 个生产会话 23 句台词仅 3 句进入 Audio）；
   *  - 景别/角度/运动闭集、非 static 运动带动机、连续性锚点含光线、Audio 非空 ⇒ 修 D5；
   *  - `storyboard.modelKey` 与 `storyboard.episode`（对应集剧本存在时）必填 ⇒ 修 D2。
   *
   * 触发口径：只看正文是否像分镜表（`looksLikeStoryboardTable`），不按标题猜——
   * 存量「分镜表标题 + 普通正文」的元数据写入用例（无表格）不受影响。
   */
  private assertStoryboardContentGate(input: {
    canvas: CanvasData
    content: string
    nodeTitle?: string
    meta?: { modelKey?: string; gatewayModelId?: string; episode?: number } | undefined
    warningsSink?: string[]
  }): void {
    const content = String(input.content ?? '')
    if (!looksLikeStoryboardTable(content)) return

    const title = String(input.nodeTitle ?? '').trim()
    const meta = input.meta ?? {}
    const modelKey = typeof meta.modelKey === 'string' ? meta.modelKey.trim() : ''
    const gatewayModelId = typeof meta.gatewayModelId === 'string' ? meta.gatewayModelId.trim() : ''
    const episode = typeof meta.episode === 'number' ? meta.episode : undefined

    const problems: string[] = []
    if (!modelKey) {
      problems.push(
        '缺少 storyboard.modelKey：请在同一次 upsert_media_node 调用带 storyboard: { model_key: <目标视频模型 ref>, episode: <集号> }（ref 用模型选项工具取，勿自造）',
      )
    }

    const scriptNodes = (input.canvas.nodes ?? []).map((n) => {
      const data = (n.data ?? {}) as Record<string, unknown>
      return {
        id: n.id,
        type: String(n.type ?? ''),
        title: typeof data.title === 'string' ? data.title : (typeof data.prompt === 'string' ? data.prompt : ''),
        content: typeof data.content === 'string' ? data.content : '',
      }
    })
    const resolution = resolveEpisodeScriptForStoryboard(scriptNodes, {
      episode: episode ?? null,
      title,
    })

    if (episode === undefined) {
      if (resolution.kind === 'found' && resolution.episode !== null) {
        problems.push(
          `缺少 storyboard.episode：本分镜对应 EP0${resolution.episode} 剧本，请传 storyboard.episode = ${resolution.episode}（1..99 整数）`,
        )
      } else if (resolution.kind === 'ambiguous') {
        problems.push(
          `画布存在 ${resolution.count} 集剧本，无法确定本分镜归属哪一集：请传 storyboard.episode（1..99 整数）`,
        )
      }
    }
    if (resolution.kind === 'missing_episode') {
      problems.push(
        `找不到 EP0${resolution.episode} 剧本节点：先写第 ${resolution.episode} 集剧本，或核对 storyboard.episode 是否正确`,
      )
    }

    let maxDuration: number | undefined
    if (modelKey) {
      try {
        const caps = resolveVideoModelCapabilities(modelKey, gatewayModelId || undefined)
        if (Number.isFinite(caps.maxDuration) && caps.maxDuration > 0) maxDuration = caps.maxDuration
      } catch {
        // 未知模型由 storyboard.modelKey 白名单校验兜底；这里不因能力解析失败阻断
      }
    }

    const verdict = validateStoryboardFidelity(content, {
      maxDuration,
      scriptText: resolution.kind === 'found' ? resolution.content : undefined,
    })
    for (const e of verdict.errors) problems.push(e)

    if (problems.length) {
      const lines = problems.slice(0, 40).map((p, i) => `${i + 1}. ${p}`)
      if (problems.length > 40) lines.push(`…（其余 ${problems.length - 40} 条略）`)
      throw new BadRequestException(
        [
          '分镜表写入被拒（未落库）：镜头表未通过确定性校验，请按下列条目修正后重试同一写入调用。',
          ...lines,
          '注意：A) 每句剧本台词必须逐字写进对应镜头的 Audio 列（不得改写、缩写、用「…」截断）；',
          'B) Beat 每行必须从 0 秒起（[0-Ns]），不是全剧全局时间；',
          'C) 运动列 = 闭集运动词 + 动机；连续性锚点每行都要写光线状态；',
          'D) 写入分镜表的同一次 upsert_media_node 调用要带 storyboard: { model_key, episode }。',
        ].join('\n'),
      )
    }
    if (input.warningsSink) input.warningsSink.push(...verdict.warnings)
  }

  /**
   * 从落库/入参形态的 `storyboard` 记录提取机检所需元数据（容错 camelCase/snake_case 与
   * `script.episode` 旧形态），供 `assertStoryboardContentGate` 复用。
   */
  private storyboardMetaFromRaw(
    raw: unknown,
  ): { modelKey?: string; gatewayModelId?: string; episode?: number } | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
    const r = raw as Record<string, unknown>
    const script =
      r.script && typeof r.script === 'object' && !Array.isArray(r.script)
        ? (r.script as Record<string, unknown>)
        : undefined
    const modelKey =
      typeof r.modelKey === 'string' ? r.modelKey : typeof r.model_key === 'string' ? r.model_key : undefined
    const gatewayModelId =
      typeof r.gatewayModelId === 'string'
        ? r.gatewayModelId
        : typeof r.gateway_model_id === 'string'
          ? r.gateway_model_id
          : undefined
    const episode =
      typeof r.episode === 'number'
        ? r.episode
        : typeof script?.episode === 'number'
          ? script.episode
          : undefined
    const meta: { modelKey?: string; gatewayModelId?: string; episode?: number } = {}
    if (modelKey) meta.modelKey = modelKey
    if (gatewayModelId) meta.gatewayModelId = gatewayModelId
    if (typeof episode === 'number') meta.episode = episode
    return Object.keys(meta).length ? meta : undefined
  }

  /**
   * Phase 2b: single media-node upsert (image|video|text|audio).
   * Create path wraps addNodesBatch so account modality defaults are stamped.
   */
  async upsertMediaNode(input: {
    sessionId: string
    userId: string
    targetType: 'image' | 'video' | 'text' | 'audio' | string
    prompt: string
    title?: string
    nodeId?: string
    /**
     * 文本节点正文（spec 2026-12-16 §4 闸门二）。
     *
     * 事故 `cmxpmwjrh0b4ao201ealwkll2`：skill 教模型给 upsert_media_node 传 `content`，
     * 而工具从未声明它 ⇒ 正文静默蒸发。字段回归到现役工具（不新增工具）。
     *
     * fail-closed：媒体节点（image/video/audio）携带 content ⇒ 400，
     * 与 `setNodeContent` 既有拒绝规则（下方「媒体节点正文不可写」）同源。
     */
    content?: string
    /** 正文格式（仅 text）；与 content 同现时声明渲染格式。 */
    format?: string
    /**
     * 2027-01-01（spec 2027-01-01-storyboard-script-reachability §2 B）：分镜表 text 节点的
     * 机检输入元数据（**只允许** modelKey / gatewayModelId）。让 S5 发现（`data.storyboard`
     * 数据驱动）与 S5 机检的 modelKey 闸在「表单首次保存之前」就有合法输入。
     */
    storyboard?: Record<string, unknown>
    /**
     * 缺陷2 Part A（2027-01-02 spec d2-media-params-and-incomplete-media §2.1）：
     * 画幅参数透传——E2E R4 实证「竖版 9:16」被账号 prefs 默认静默覆盖。
     * 白名单 = `SUPPORTED_ASPECT_RATIOS`（image/video 同一闭集），fail-closed 400；
     * 错投（画幅类型与 targetType 不符）⇒ 400（与 content 闸门二同纪律，不静默丢弃）。
     */
    imageAspect?: string
    videoAspect?: string
    position?: { x: number; y: number }
    stage?: boolean
  }): Promise<{ nodeId: string; actions: CanvasAction[]; writeVerified?: WriteVerifiedEvidence }> {
    const allowed = new Set(['image', 'video', 'text', 'audio'])
    const targetType = String(input.targetType || '').trim()
    if (!allowed.has(targetType)) {
      throw new BadRequestException('targetType 必须是 image|video|text|audio')
    }
    // ── 缺陷2 Part A：画幅校验（白名单 + 错投 fail-closed）────────────────
    const assertAspect = (kind: 'imageAspect' | 'videoAspect', value: string | undefined, expectType: 'image' | 'video') => {
      if (value === undefined) return
      if (targetType !== expectType) {
        throw new BadRequestException(
          `${kind} 只属于 ${expectType} 节点；当前 targetType=${targetType}` +
            (expectType === 'video' ? '（视频画幅请用 videoAspect）' : '（图片画幅请用 imageAspect）'),
        )
      }
      if (typeof value !== 'string' || !SUPPORTED_ASPECT_RATIOS.has(value)) {
        throw new BadRequestException(
          `${kind} "${String(value)}" 不在合法画幅清单内（允许：${[...SUPPORTED_ASPECT_RATIOS].join(' / ')}）`,
        )
      }
    }
    assertAspect('imageAspect', input.imageAspect, 'image')
    assertAspect('videoAspect', input.videoAspect, 'video')

    // 闸门二 fail-closed：正文只属于文本节点。媒体节点带 content/format ⇒ 明确报错，
    // 而不是静默丢弃（静默丢弃就是本次事故的形态）。
    const hasContent = typeof input.content === 'string' && input.content.length > 0
    if (hasContent && targetType !== 'text') {
      throw new BadRequestException(
        `媒体节点（${targetType}）正文不可写；生成提示词请用 prompt 参数`,
      )
    }
    if (input.format !== undefined && targetType !== 'text') {
      throw new BadRequestException('仅 text 节点可携带 format')
    }
    if (input.format !== undefined) assertTextNodeFormat(input.format)

    // 2027-01-01（spec 2027-01-01-storyboard-script-reachability §2 B）：
    // 「分镜机检输入元数据」写入通道 —— 只允许 modelKey / gatewayModelId；仅 text 节点；
    // 白名单外键 / 非 text / 模型不在可选清单 ⇒ 400 fail-closed（不静默丢弃）。
    let storyboardMeta: { modelKey?: string; gatewayModelId?: string; episode?: number } | undefined
    if (input.storyboard !== undefined && input.storyboard !== null) {
      if (typeof input.storyboard !== 'object' || Array.isArray(input.storyboard)) {
        throw new BadRequestException('storyboard 必须是对象 { modelKey?, gatewayModelId? }')
      }
      if (targetType !== 'text') {
        throw new BadRequestException(
          `媒体节点（${targetType}）不可写 storyboard；分镜元数据只属于 S5 分镜表 text 节点`,
        )
      }
      const allowedStoryboardKeys = new Set(['modelKey', 'gatewayModelId', 'episode'])
      const unknownKeys = Object.keys(input.storyboard).filter((k) => !allowedStoryboardKeys.has(k))
      if (unknownKeys.length) {
        throw new BadRequestException(
          `storyboard 不支持的字段：${unknownKeys.join(', ')}（仅允许 modelKey / gatewayModelId / episode；` +
            'script / table / assetNodeIds / nodeBindings 不由 agent 写入）',
        )
      }
      // P2-b（2027-01-01 spec p2b-storyboard-per-episode D8）：可选集号锚点——agent 按集产出/重写
      // 分镜节点时声明该节点属于哪一集（1..99 整数）；S5 集内回溯的节点映射源
      // （`storyboardEpisodeOf`：script.episode 优先，缺省读顶层 episode，同口径闭集）。
      const rawEpisode = input.storyboard.episode
      const episodeValid =
        typeof rawEpisode === 'number' && Number.isInteger(rawEpisode) && rawEpisode >= 1 && rawEpisode <= 99
      if (rawEpisode !== undefined && !episodeValid) {
        throw new BadRequestException('storyboard.episode 必须是 1..99 的整数（分镜节点的集号锚点）')
      }
      const rawModelKey =
        typeof input.storyboard.modelKey === 'string' ? input.storyboard.modelKey.trim() : ''
      const rawGateway =
        typeof input.storyboard.gatewayModelId === 'string' ? input.storyboard.gatewayModelId.trim() : ''
      storyboardMeta = {}
      if (rawModelKey) {
        // 与 update_node 的 R-2 / R-3 同口径：归一 + 必须在用户可选视频模型清单内。
        const normalized = normalizeModelRef('video', rawModelKey)
        if (!normalized || normalized.fallback) {
          throw new BadRequestException(`storyboard.modelKey 未知模型：${rawModelKey}`)
        }
        const selectable = await this.selectableModels(input.userId)
        if (!selectable.video.includes(normalized.ref)) {
          throw new BadRequestException(
            `storyboard.modelKey "${rawModelKey}" 不在可选视频模型清单内（先调 list_model_options(modality='video')）`,
          )
        }
        storyboardMeta.modelKey = normalized.modelName
      }
      if (rawGateway) storyboardMeta.gatewayModelId = rawGateway
      if (episodeValid) storyboardMeta.episode = rawEpisode as number
      if (Object.keys(storyboardMeta).length === 0) storyboardMeta = undefined
    }

    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const existing = input.nodeId
      ? canvas.nodes.find((n) => n.id === input.nodeId)
      : undefined

    if (existing) {
      // 更新既有节点：正文只在文本节点上可写（fail-closed 与 setNodeContent 同源）。
      if (hasContent && String(existing.type) !== 'text') {
        throw new BadRequestException(
          `媒体节点（${existing.type}）正文不可写；生成提示词请用 prompt 参数`,
        )
      }
      const data: Record<string, unknown> = { prompt: input.prompt }
      if (typeof input.title === 'string' && input.title.trim()) {
        data.title = input.title.trim()
      }
      if (hasContent) {
        data.content = input.content
        data.status = 'completed'
        if (input.format !== undefined) data.format = input.format
      }
      if (storyboardMeta) {
        // 合并写：保留既有 meta（assetNodeIds / script / table 由表单与 H-2 资产派发维护）。
        const prev = (existing.data as Record<string, unknown> | undefined)?.storyboard
        data.storyboard = {
          ...(prev && typeof prev === 'object' && !Array.isArray(prev)
            ? (prev as Record<string, unknown>)
            : {}),
          ...storyboardMeta,
        }
      }
      // 缺陷2 Part A：update 路径画幅合并（videoSettings 保留既有其余键，只覆写 aspectRatio）。
      if (input.imageAspect !== undefined) data.imageAspect = input.imageAspect
      if (input.videoAspect !== undefined) {
        const prevVs = (existing.data as Record<string, unknown> | undefined)?.videoSettings
        data.videoSettings = {
          ...(prevVs && typeof prevVs === 'object' && !Array.isArray(prevVs)
            ? (prevVs as Record<string, unknown>)
            : {}),
          aspectRatio: input.videoAspect,
        }
      }
      if (hasContent) {
        const existingData = (existing.data ?? {}) as Record<string, unknown>
        this.assertStoryboardContentGate({
          canvas,
          content: input.content as string,
          nodeTitle:
            (typeof data.title === 'string' && data.title) ||
            (typeof existingData.title === 'string' ? existingData.title : '') ||
            (typeof existingData.prompt === 'string' ? existingData.prompt : ''),
          meta: this.storyboardMetaFromRaw(data.storyboard ?? existingData.storyboard),
        })
      }
      const actions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: { id: existing.id, data },
        },
      ]
      await this.applyOrStage(input.sessionId, actions, input.stage)
      const writeVerified = await this.verifyWriteReadBack(input.sessionId, existing.id, {
        content: hasContent ? input.content : undefined,
      })
      return { nodeId: existing.id, actions, writeVerified }
    }

    const title =
      (typeof input.title === 'string' && input.title.trim()) ||
      input.prompt.trim() ||
      targetType
    const batch = await this.addNodesBatch({
      sessionId: input.sessionId,
      userId: input.userId,
      items: [
        {
          key: `upsert_media_${targetType}`,
          title,
          targetType,
          prompt: input.prompt,
          ...(hasContent ? { content: input.content } : {}),
          ...(input.format !== undefined ? { format: input.format } : {}),
          ...(storyboardMeta ? { storyboard: storyboardMeta as Record<string, unknown> } : {}),
          // 缺陷2 Part A：显式画幅压过 prefs 默认（modalityDefaults 只在缺省时生效）
          ...(input.imageAspect ? { imageAspect: input.imageAspect } : {}),
          ...(input.videoAspect ? { videoSettings: { aspectRatio: input.videoAspect } } : {}),
          position: input.position,
        },
      ],
      stage: input.stage,
    })
    const nodeId = batch.nodes[0]?.nodeId
    if (!nodeId) throw new BadRequestException('创建媒体节点失败')
    const writeVerified = await this.verifyWriteReadBack(input.sessionId, nodeId, {
      content: hasContent ? input.content : undefined,
    })
    return { nodeId, actions: batch.actions, writeVerified }
  }

  /**
   * 写后读回校验（spec 2026-12-16 §4 闸门三）。
   *
   * 读**画布 SSOT**（prisma 真读，非内存副本、非入参回声）⇒ 得到的是「世界状态」而非「请求回执」。
   * 比对不通过 ⇒ 返回 `match:false` + 原因，**由调用方决定是否报错**
   * （runtime 侧据此报错回喂模型；服务端内部调用则按需 fail-soft）。
   *
   * ⚠️ fail-soft：读回本身异常（节点已被并发删 / prisma 抖动）不应炸掉一次已经落库的写入
   * ⇒ 读回失败时按「读回为空」处理并给出原因，而不是抛异常。
   */
  private async verifyWriteReadBack(
    sessionId: string,
    nodeId: string,
    intent: { content?: string },
  ): Promise<WriteVerifiedEvidence> {
    let readBack: { nodeId: string; content?: string } | null = null
    try {
      const { canvas } = await this.loadSession(sessionId)
      const node = canvas.nodes.find((n) => n.id === nodeId)
      if (node) {
        const raw = (node.data ?? {}) as Record<string, unknown>
        readBack = {
          nodeId: node.id,
          content: typeof raw.content === 'string' ? raw.content : undefined,
        }
      }
    } catch {
      // 读回失败 ⇒ 保持 null，交给比对器判「读回失败」。
    }
    return compareWriteIntent({ nodeId, content: intent.content }, readBack)
  }

  /**
   * Phase 2b: mark a single node pending_confirm. Never calls studio generate / run_*.
   */
  async proposeGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    /** RB-D5：本轮侧栏图片附件计数；缺省/0 ⇒ 门禁关（Ruling 6）。 */
    sidebarImageCount?: number
    /**
     * 内联生成参数（2026-11-03 民谣音乐事故，propose_inline_params 设计）：
     * 音频专用——design 的 scripts/roles/instruction、music 的 caption/lyrics/instrumental、
     * voice 的 voice/emotion。propose 时经 DTO 校验后落到节点 data（audio* 字段），
     * 确认后的 start-audio-generation 走既有节点参数通道读到，确认链路零改动。
     * kind 与节点 audioModel 的分类一致性在 propose 时即校验（R12 前置，早失败）。
     */
    params?: {
      kind?: string
      voice?: string
      emotion?: string
      roles?: Array<{ role: string; voice: string }>
      scripts?: Array<{ role?: string; text: string }>
      instruction?: string
      caption?: string
      lyrics?: string
      instrumental?: boolean
      /** Seed-Audio 1.5 显式任务类（P0）：落到 node.data.audioTaskType。 */
      task_type?: string
    }
    /**
     * 交付计划（A4a 产出方）：模型在提议时携带的**结构化**交付计划，
     * 服务端校验后落 node data.deliveryPlan ⇒ A3 收据的唯一权威来源、
     * A4b「按计划执行」的 SSOT。缺省 ⇒ 存量调用逐字节不变。
     */
    deliveryPlan?: Record<string, unknown>
  }): Promise<
    | {
        nodeId: string
        status: 'pending_confirm'
        summary: {
          type: string
          promptPreview: string
          title?: string
          imageModel?: string
          videoModel?: string
          textModel?: string
          audioModel?: string
        imageAspect?: string
        imageResolution?: string
        videoSettings?: unknown
        /** A4a：交付计划指纹（FR-8「交付计划摘要」可观测；缺省 = 未携带计划）。 */
        deliveryPlanDigest?: string
      }
        actions: CanvasAction[]
      }
    | { confirmed: false; reason: 'missing_refs'; message: string }
    | {
        confirmed: false
        reason:
          | 'invalid_ref_slots'
          | 'missing_object_slot_section'
          | 'invalid_mode_or_capability'
          | 'invalid_prompt_preset'
          | 'missing_prompt_preset_marker'
          | 'invalid_time_segments'
          | 'incompatible_preset_combination'
          /** spec 2026-12-08-bible-knife §2 刀 2：连线在，但上游参考尚未出图。 */
          | 'ref_upstream_not_ready'
        message: string
        /** 拒绝时的节点真实状态（模型据此如实汇报，不许凭空宣称「确认卡已挂」）。 */
        nodeStatus?: string
        pendingConfirmExists?: boolean
      }
    | {
        /** P1-D（spec 2026-11-02-p1d-approval-tiering-design §3.2）：tier=auto 直达。 */
        nodeId: string
        status: 'generating'
        generationRecordId?: string
        autoApproved: true
        actions: CanvasAction[]
      }
  > {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    // 角色卡 P1：显式绑定即确定性锁定，覆盖 agent 传入的 localRefs / prompt / audioVoice / audioRoles
    const lockPatch = this.characterCardLock
      ? assertLockApplied(await this.characterCardLock.applyAtPropose(input.userId, input.sessionId, node))
      : undefined
    const lockDataPatch: Record<string, unknown> = this.lockDataPatchOf(lockPatch)

    const prompt = String(lockDataPatch.prompt ?? node.data?.prompt ?? '').trim()
    if (!prompt) {
      throw new BadRequestException('节点缺少 prompt，无法提出生成确认')
    }

    // RB-D5 前置不过不出图（fail-closed）：本轮有侧栏图但目标节点 localRefs 为空 ⇒
    // 不做状态转移，返回可行动失败。门禁限 image/video 节点（Ruling 2）；localRefs 是
    // SM-D7 显式绑定 SSOT，只看它（规格硬表措辞），edges 上游 refs 不豁免（Review Focus 3）。
    if (
      (node.type === 'image' || node.type === 'video') &&
      typeof input.sidebarImageCount === 'number' &&
      input.sidebarImageCount > 0
    ) {
      const localRefs = (node.data?.localRefs as LocalRefBinding[] | undefined) ?? []
      if (localRefs.length === 0) {
        return {
          confirmed: false,
          reason: 'missing_refs',
          message:
            '参考图未绑定成功，请重试 apply_sidebar_attachments（只传 node_ids 与 mentioned_keys），或请用户在画布上手动添加参考图',
        }
      }
    }

    // 引用槽位 QA 硬门（spec 2026-12-01-reference-slot-prompt-design R1-R6）：
    // 只认 resolveNodeRefs 产出的 refKey 与 prompt 中的槽位声明，不做语义/画质评分。
    if (node.type === 'video') {
      // spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2：
      // 区分「没连线」与「连线了但上游还没出图」——后者旧口径会谎报「请先在画布连线」。
      const bindings = resolveNodeRefBindings({
        targetNodeId: node.id,
        targetType: String(node.type),
        nodes: canvas.nodes,
        edges: canvas.edges,
        localRefs: (node.data?.localRefs as LocalRefBinding[] | undefined) ?? [],
        refOrder: (node.data?.refOrder as string[]) ?? [],
      })
      const refs = bindings.refs
        .filter((r) => !r.stale)
        .map((r) => ({
          refKey: r.refKey,
          mediaType: r.mediaType,
          label: r.label,
          text: r.payload.text,
          url: r.payload.url,
        }))
      const pendingRefs = bindings.pending.map((p) => ({
        refKey: p.refKey,
        mediaType: p.mediaType,
        label: p.label,
        sourceNodeLabel: p.sourceNodeLabel,
      }))

      const verdict = validateVideoPromptSlotContract({
        prompt,
        refs,
        pendingRefs,
        videoMode: typeof node.data?.videoMode === 'string' ? node.data.videoMode : undefined,
      })
      if (!verdict.ok && verdict.reason && verdict.message) {
        // 附带节点真实状态：模型据此如实汇报「提议未生效 / 卡已挂上」，不许凭空宣称。
        return {
          confirmed: false,
          reason: verdict.reason,
          message: verdict.message,
          nodeStatus: typeof node.data?.status === 'string' ? node.data.status : undefined,
          pendingConfirmExists: node.data?.status === 'pending_confirm',
        }
      }

      const preset = node.data?.videoPromptPreset as VideoPromptPresetData | undefined
      const rawDuration = (node.data?.videoSettings as { duration?: unknown } | undefined)?.duration
      const presetDuration = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : undefined
      const presetVerdict = validateVideoPromptPreset({ preset, duration: presetDuration })
      if (!presetVerdict.ok && presetVerdict.reason && presetVerdict.message) {
        return { confirmed: false, reason: presetVerdict.reason, message: presetVerdict.message }
      }

      const markerVerdict = assertPromptHasPresetMarkers({ prompt, preset: preset as VideoPromptPresetData })
      if (!markerVerdict.ok && markerVerdict.reason && markerVerdict.message) {
        return { confirmed: false, reason: markerVerdict.reason, message: markerVerdict.message }
      }
    }

    const title = nodeTitle(node) || undefined
    const data = node.data ?? {}
    // B1（2026-11-02 老黄牛死循环护栏，RCA v2 §4-B1）：生成在跑的节点禁止重新提议——
    // 事故形态：propose 把 generating 盖回 pending_confirm（模型每轮读到旧状态→无限重提议）。
    // 409 文案模型可读可行动（NestToolError → isError tool result）。终态（completed/error/failed）
    // 允许重提议（合法重生成），迁移表见 sessions-canvas-node-status.service（B3 单一权威）。
    const inFlightVerdict = assertNodeStatusTransition(data.status, 'pending_confirm')
    if (!inFlightVerdict.ok) {
      throw new ConflictException(
        `节点已有生成在跑（当前 status=${String(data.status)}），禁止重复提议：等待生成完成或用户指示即可，不要再次 propose_generation。`,
      )
    }
    // ── 内联生成参数（2026-11-03 民谣音乐事故，propose_inline_params）────────────
    // 断裂点回顾：design 类模型（stepaudio-3-gen-preview）上游要求 scripts（台词段），
    // 但 set_node_generation_params / 节点数据没有任何字段能承载 scripts/lyrics——
    // 歌词只存在于节点正文/prompt，start-audio 收到空 scripts ⇒ 上游 400。
    // 修法：propose 时把内联参数落到节点 data（audio* 字段），与 status/proposalEpoch
    // 同一条 update_node（服务端写者 = C2b 合规通道）；确认后的 start-audio-generation
    // 走既有「input.* ?? node.data.audio*」通道自然读到，确认链路（web dock）零改动。
    let inlineDataPatch: Record<string, unknown> | undefined
    let audioInlinePreview: {
      kind?: string
      scriptsSegments?: number
      lyricsChars?: number
      caption?: string
      instrumental?: boolean
    } | undefined
    if (input.params) {
      if (node.type !== 'audio') {
        throw new BadRequestException(
          `内联生成参数仅支持音频（audio）节点，当前节点类型为 ${node.type}；请去掉 params 后重试。`,
        )
      }
      const p = input.params
      // R12 前置：kind 与节点模型分类一致性在 propose 时即校验——早失败优于
      // 等用户确认后才在 start-* 报 400（确认卡弹出前给模型可行动的错误）。
      // ⚠️ 节点存的是渠道 ref（`platform::<modelKey>` / `<channelId>::<model>`），
      // 目录查找按裸 modelKey——与 studio resolveForGeneration 解析后判定同语义。
      if (p.kind !== undefined) {
        const rawModel = typeof data.audioModel === 'string' ? data.audioModel : ''
        const bareModel = rawModel.includes('::') ? (rawModel.split('::').pop() ?? '') : rawModel
        assertAudioKindMatchesModel(p.kind, bareModel)
      }
      inlineDataPatch = {}
      if (p.kind !== undefined) inlineDataPatch.audioKind = p.kind
      if (p.voice !== undefined) inlineDataPatch.audioVoice = p.voice
      if (p.emotion !== undefined) inlineDataPatch.audioEmotion = p.emotion
      if (p.roles !== undefined) inlineDataPatch.audioRoles = p.roles
      if (p.scripts !== undefined) inlineDataPatch.audioScripts = p.scripts
      if (p.instruction !== undefined) inlineDataPatch.audioInstruction = p.instruction
      if (p.caption !== undefined) inlineDataPatch.audioCaption = p.caption
      if (p.lyrics !== undefined) inlineDataPatch.audioLyrics = p.lyrics
      if (p.instrumental !== undefined) inlineDataPatch.audioInstrumental = p.instrumental
      if (p.task_type !== undefined) inlineDataPatch.audioTaskType = p.task_type
      audioInlinePreview = {
        ...(p.kind !== undefined ? { kind: p.kind } : {}),
        ...(p.scripts !== undefined ? { scriptsSegments: p.scripts.length } : {}),
        ...(p.lyrics !== undefined ? { lyricsChars: p.lyrics.length } : {}),
        ...(p.caption !== undefined ? { caption: p.caption } : {}),
        ...(p.instrumental !== undefined ? { instrumental: p.instrumental } : {}),
      }
    }
    // ── 交付计划（A4a 产出方）──────────────────────────────────────────────
    // 断裂点回顾：A3 的执行收据读 `node.data.deliveryPlan`（唯一权威来源），
    // 但此前**没有任何写入方** ⇒ 生产上收据区永远不出现。本块补上写入方：
    // 模型随提议携带 → 服务端**写侧**权威校验 → 落 node data。
    //
    // ⭐ 三条口径：
    // ① 早失败优于确认后 400：非法计划在确认卡弹出**之前**就被拒（模型拿到可行动
    //    的原因码即可自纠），而不是等用户点确认后才炸。
    // ② 禁自报：preflight 是**服务端预检**的结论（FR-5），模型自述的一律剥离。
    //    preflight 不在 DELIVERY_PLAN_KEY_FIELDS 里 ⇒ 剥离不影响「计划是否变更」的
    //    判定口径（AC6）。
    // ③ 交付计划只属成片视频节点：它的 clips 是视频片段、timeline 导出 mp4/mov
    //    ⇒ 挂在图片/文本/音频节点上没有意义，且会让收据渲染在错误的确认卡上。
    let planDigest: string | undefined
    if (input.deliveryPlan !== undefined && input.deliveryPlan !== null) {
      if (node.type !== 'video') {
        throw new BadRequestException(
          `交付计划（delivery_plan）只支持视频（video）节点，当前节点类型为 ${node.type}；` +
            `请对目标视频节点重新 propose_generation 并携带 delivery_plan，或去掉 delivery_plan。`,
        )
      }
      // 禁自报：模型携带的 preflight 一律丢弃，服务端预检结论另写（A5）。
      const checked = validateDeliveryPlan({ ...input.deliveryPlan, preflight: { checks: [] } })
      if (!checked.ok) {
        throw new BadRequestException(
          `交付计划不合法（${checked.reason}）：计划结构非法，已拒绝本次提议（节点未改动）。` +
            `请按 DeliveryPlan 结构修正后重试（version/kind/confirmKind/goal/repairPolicy/` +
            `clips[role,durationSec,modelKey]/timeline[title,sourceNodeIds,export]/budget 必填），` +
            `或去掉 delivery_plan 按普通提议继续。`,
        )
      }
      const normalizedPlan = normalizeDeliveryPlan(checked.plan)
      inlineDataPatch = { ...(inlineDataPatch ?? {}), deliveryPlan: normalizedPlan }
      planDigest = deliveryPlanDigest(normalizedPlan)
    }
    if (Object.keys(lockDataPatch).length) {
      inlineDataPatch = { ...(inlineDataPatch ?? {}), ...lockDataPatch }
    }
    // P1-B B6（spec 2026-11-01-p1b-generation-job-design §4.1 幂等/epoch）：每次
    // propose（含撤回后重提）mark pending_confirm 时递增节点 proposalEpoch。撤回
    // （clear-propose）本身不动 epoch —— 重提必然再次走本方法，天然 +1。start-* 端点
    // 校验请求携带值与节点当前值，不等 ⇒ 409（防撤回后迟到确认抢占，红队风险④）。
    // ⚠️ 节点 data 新增字段（非新表），随 mergeNodeData 透传，不触碰 spec §7 红线。
    const proposalEpoch = (Number(data.proposalEpoch ?? 0) || 0) + 1
    const promptPreview = prompt.length > 120 ? `${prompt.slice(0, 120)}…` : prompt
    const summary: {
      type: string
      promptPreview: string
      title?: string
      imageModel?: string
      videoModel?: string
      textModel?: string
      audioModel?: string
      imageAspect?: string
      imageResolution?: string
      videoSettings?: unknown
      /** P0-1（规格 2026-10-30 §5）：确认即启动的 run-audio 需要 kind；随 summary 一次带回，免二次 get-node。 */
      audioKind?: string
      /** P1-B B6：本次 propose 的纪元；runtime 确认臂 start 请求原样带回供 Nest 校验。 */
      proposalEpoch?: number
      /** 内联参数回执（2026-11-03）：确认卡/模型可读的「参数已落节点」凭据。 */
      audioInline?: {
        kind?: string
        scriptsSegments?: number
        lyricsChars?: number
        caption?: string
        instrumental?: boolean
      }
      /** A4a：交付计划指纹（FR-8「交付计划摘要」）。 */
      deliveryPlanDigest?: string
    } = {
      type: String(node.type),
      promptPreview,
      proposalEpoch,
      ...(title ? { title } : {}),
    }
    if (audioInlinePreview) summary.audioInline = audioInlinePreview
    if (planDigest) summary.deliveryPlanDigest = planDigest
    if (typeof data.imageModel === 'string' && data.imageModel) summary.imageModel = data.imageModel
    if (typeof data.videoModel === 'string' && data.videoModel) summary.videoModel = data.videoModel
    if (typeof data.textModel === 'string' && data.textModel) summary.textModel = data.textModel
    if (typeof data.audioModel === 'string' && data.audioModel) summary.audioModel = data.audioModel
    if (typeof data.audioKind === 'string' && data.audioKind) summary.audioKind = data.audioKind
    if (typeof data.imageAspect === 'string' && data.imageAspect) summary.imageAspect = data.imageAspect
    if (typeof data.imageResolution === 'string' && data.imageResolution) {
      summary.imageResolution = data.imageResolution
    }
    if (data.videoSettings && typeof data.videoSettings === 'object') {
      summary.videoSettings = data.videoSettings
    }

    // P1-D（spec 2026-11-02-p1d-approval-tiering-design §3）：审批分级。
    // 判定权在服务端 SSOT（agent/客户端不可传入 tier——防自declare 低风险提权）。
    // 2026-11-22 升级（spec generation-auto-approve-gate-design §3.2/§8）：判定源从
    // 「单一 env 白名单」升级为「系统模式 ∧ tier 白名单 ∧ 用户级账号偏好」的合取，
    // auto 分支从 v1 仅实现 text 通道扩到 image/video/audio（各自直调既有 start-*，
    // 吃 P0-1 dedup + epoch 断言 + 锚点纪律，零新增幂等键）。
    // auto 路径保持「重提即纪元」不变式：先落新 epoch（不带 status，节点保持 draft），
    // 再直调 start-<media> 同一函数；不产生 pending_confirm（C0 守卫面零接触）。
    // ⚠️ 硬门禁（missing_refs / B1 生成中守卫）在到达此处之前已 fail-closed，授权不绕过。
    const tier = await this.resolveAutoApprove(node.type, input.userId)
    if (tier.auto) {
      await this.applyOrStage(
        input.sessionId,
        [
          {
            type: 'update_node',
            payload: {
              id: node.id,
              data: { proposalEpoch, ...(inlineDataPatch ?? {}) },
            },
          },
        ],
        false,
      )
      const started = await this.startAutoGeneration(node.type, {
        sessionId: input.sessionId,
        userId: input.userId,
        nodeId: input.nodeId,
        proposalEpoch,
        params: input.params,
      })
      this.logger.warn(
        `[approval_tier_bypassed] sessionId=${input.sessionId} nodeId=${node.id} mediaType=${node.type} reason=${tier.reason} deduped=${started.deduped ?? false}`,
      )
      return {
        nodeId: node.id,
        status: 'generating',
        generationRecordId: started.generationRecordId,
        autoApproved: true,
        actions: started.actions,
      }
    }

    const actions: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: node.id,
          data: { status: 'pending_confirm', proposalEpoch, ...(inlineDataPatch ?? {}) },
        },
      },
    ]
    await this.applyOrStage(input.sessionId, actions, false)
    return { nodeId: node.id, status: 'pending_confirm', summary, actions }
  }

  /**
   * auto 分支的介质分派（2026-11-22 授权自动生成，规格 §6.3 接线 #4）。
   *
   * 复用既有 `start-*` 函数——P0-1 dedup、epoch 断言、锚点纪律、积分盖章全部原样生效，
   * **零新增幂等键、零新增执行路径**。人工确认通道走的是同一批函数，两条路径只有
   * 「谁来按下开始」不同，落库与治理完全一致。
   *
   * 音频内联参数（kind/voice/scripts…）与人工确认通道同语义：优先 `input.params`，
   * 缺省才沿用节点上已落的 `audio*` 字段（propose 时已随 inlineDataPatch 落节点）。
   */
  private async startAutoGeneration(
    mediaType: string,
    input: {
      sessionId: string
      userId: string
      nodeId: string
      proposalEpoch: number
      params?: {
        kind?: string
        voice?: string
        emotion?: string
        roles?: Array<{ role: string; voice: string }>
        scripts?: Array<{ role?: string; text: string }>
        instruction?: string
        caption?: string
        lyrics?: string
        instrumental?: boolean
      }
    },
  ): Promise<{ generationRecordId?: string; actions: CanvasAction[]; deduped?: boolean }> {
    const base = {
      sessionId: input.sessionId,
      userId: input.userId,
      nodeId: input.nodeId,
      proposalEpoch: input.proposalEpoch,
    }
    if (mediaType === 'text') {
      const r = await this.startTextGeneration(base)
      return { generationRecordId: r.generationRecordId, actions: r.actions, deduped: r.deduped }
    }
    if (mediaType === 'image') {
      const r = await this.startImageGeneration(base)
      return { generationRecordId: r.generationRecordId, actions: r.actions, deduped: r.deduped }
    }
    if (mediaType === 'video') {
      const r = await this.startVideoGeneration(base)
      return { generationRecordId: r.generationRecordId, actions: r.actions, deduped: r.deduped }
    }
    if (mediaType === 'audio') {
      const r = await this.startAudioGeneration({ ...base, ...(input.params ?? {}) })
      return { generationRecordId: r.generationRecordId, actions: r.actions, deduped: r.deduped }
    }
    throw new BadRequestException(`节点类型 ${mediaType} 不支持自动生成通道`)
  }

  /**
   * Phase 2c.1: clear pending_confirm back to draft. Never calls studio generate / run_*.
   * Idempotent when the node is already draft (or any non-pending status).
   */
  async clearProposeGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
  }): Promise<{
    nodeId: string
    status: 'draft'
    actions: CanvasAction[]
  }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    const actions: CanvasAction[] = [
      {
        type: 'update_node',
        payload: { id: node.id, data: { status: 'draft' } },
      },
    ]
    await this.applyOrStage(input.sessionId, actions, false)
    return { nodeId: node.id, status: 'draft', actions }
  }

  async connectNodes(input: {
    sessionId: string
    edges: Array<{ source: string; target: string }>
    stage?: boolean
  }): Promise<{ actions: CanvasAction[]; applied: number; duplicates: number }> {
    const { canvas } = await this.loadSession(input.sessionId)
    // SP-D（ADR-0014）：统一连线校验 chokepoint——端点存在性(N1)/自环(N2)/环(N3)
    // 硬非法整批 fail-closed；duplicate 幂等跳过(N4)，不报错不产生第二条。
    const result = validateEdgeAdditions(canvas.nodes, canvas.edges, input.edges)
    const hardRejected = result.rejected.filter((r) => r.reason !== 'duplicate')
    if (hardRejected.length > 0) {
      throw new BadRequestException(
        `connect_nodes: ${hardRejected.length} 条边被拒（端点须存在、禁自环、禁成环）：` +
          hardRejected.map((r) => `${r.edge.source} -> ${r.edge.target} (${r.reason})`).join('; '),
      )
    }
    const actions: CanvasAction[] = result.valid.map((v) => ({
      type: 'add_edge',
      payload: {
        id: v.id,
        source: v.source,
        target: v.target,
      },
    }))

    await this.applyOrStage(input.sessionId, actions, input.stage)
    // SP-F P1c（spec 2026-10-28-canvas-edge-remedy-loop-design.md V-3 修订）：
    // 回执带计数——模型对「幂等跳过了几条重复边」可感知（此前静默跳过，模型无从自纠）。
    // 增量字段：details.actions 形状不变，SSE 派发零感知；hard-reject 仍走上方异常（ADR-0014）。
    return {
      actions,
      applied: actions.length,
      duplicates: result.rejected.filter((r) => r.reason === 'duplicate').length,
    }
  }

  /**
   * W31: Remove nodes and their associated edges from canvas.
   */
  async removeNodes(input: {
    sessionId: string
    nodeIds: string[]
    stage?: boolean
  }): Promise<{ actions: CanvasAction[] }> {
    const { canvas } = await this.loadSession(input.sessionId)
    const actions: CanvasAction[] = []

    // Remove edges connected to deleted nodes
    for (const nodeId of input.nodeIds) {
      for (const edge of canvas.edges) {
        if (edge.source === nodeId || edge.target === nodeId) {
          actions.push({
            type: 'remove_edge',
            payload: { id: edge.id },
          })
        }
      }
      // Remove the node
      actions.push({
        type: 'remove_node',
        payload: { id: nodeId },
      })
    }

    await this.applyOrStage(input.sessionId, actions, input.stage)
    return { actions }
  }

  /**
   * W32: Remove edges from canvas.
   */
  async removeEdges(input: {
    sessionId: string
    /** 有则校验归属（spec S8）；缺省保持旧行为以兼容既有调用方 */
    userId?: string
    edgeIds: string[]
    stage?: boolean
  }): Promise<{ actions: CanvasAction[] }> {
    const { canvas } = input.userId
      ? await this.loadOwnedSession(input.sessionId, input.userId)
      : await this.loadSession(input.sessionId)
    const actions: CanvasAction[] = []

    for (const edgeId of input.edgeIds) {
      // Verify edge exists
      if (!canvas.edges.some((e) => e.id === edgeId)) {
        continue // Skip non-existent edges
      }
      actions.push({
        type: 'remove_edge',
        payload: { id: edgeId },
      })
    }

    await this.applyOrStage(input.sessionId, actions, input.stage)
    return { actions }
  }

  async setNodePrompt(input: {
    sessionId: string
    nodeId: string
    prompt: string
    title?: string
    stage?: boolean
  }): Promise<{ actions: CanvasAction[] }> {
    const { canvas } = await this.loadSession(input.sessionId)
    if (!canvas.nodes.some((n) => n.id === input.nodeId)) {
      throw new NotFoundException('节点不存在')
    }
    // P0 修复：modify 模式可选同时更新标题（改节点名，如「模特定妆」→「双人模特定妆」）
    const data: Record<string, unknown> = { prompt: input.prompt }
    if (typeof input.title === 'string' && input.title.trim()) {
      data.title = input.title.trim()
    }
    const actions: CanvasAction[] = [
      {
        type: 'update_node',
        payload: { id: input.nodeId, data },
      },
    ]
    await this.applyOrStage(input.sessionId, actions, input.stage)
    return { actions }
  }

  async setNodeContent(input: {
    sessionId: string
    userId: string
    nodeId: string
    content: string
    stage?: boolean
    format?: string
  }): Promise<{ actions: CanvasAction[]; writeVerified?: WriteVerifiedEvidence }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) {
      throw new NotFoundException('节点不存在')
    }
    // P1-1（2026-10-13 事故 cmv51vwpu0008p801hxaxcf8m）：媒体节点正文不可写。
    // 模型曾把风格文本写进 image 节点的 content（应为 prompt），旧实现还顺带强制
    // status:'completed' 污染生成状态机。fail-closed：显式报错 + 指引 prompt 参数，
    // 把静默错写变成模型可自愈的信号。文本类节点语义不动。
    if (['image', 'video', 'audio'].includes(String(node.type))) {
      throw new BadRequestException('媒体节点正文不可写；改生成提示词请用 set_node_text 的 prompt 参数')
    }
    // 格式白名单复检（规格 §5.3）：绕 HTTP 的内部调用不过 DTO，fail-closed 在此兜底。
    if (input.format !== undefined) assertTextNodeFormat(input.format)
    // 分镜表内容硬门（2027-01-02，D1/D4/D5）：正文是镜头表 ⇒ 落库前必须过确定性校验
    //（既有 storyboard 元数据来自表单/H-2 通道，此处只读不写）。
    {
      const nodeData = (node.data ?? {}) as Record<string, unknown>
      this.assertStoryboardContentGate({
        canvas,
        content: input.content,
        nodeTitle:
          (typeof nodeData.title === 'string' && nodeData.title) ||
          (typeof nodeData.prompt === 'string' ? nodeData.prompt : ''),
        meta: this.storyboardMetaFromRaw(nodeData.storyboard),
      })
    }
    const actions: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: input.nodeId,
          data: {
            content: input.content,
            status: 'completed',
            ...(input.format !== undefined ? { format: input.format } : {}),
          },
        },
      },
    ]
    await this.applyOrStage(input.sessionId, actions, input.stage)
    // 闸门三：正文写入后从 SSOT 读回并比对（读回的是状态，不是入参回声）。
    const writeVerified = await this.verifyWriteReadBack(input.sessionId, input.nodeId, {
      content: input.content,
    })
    return { actions, writeVerified }
  }

  /**
   * Canvas Digest upsert（spec 2026-11-05-canvas-digest-design D2）：
   * 系统管道写入（零审批/零计费/不进 agent 工具统计——不经 pi 工具层，直走 persist）。
   * action 构造 = buildDigestUpsertActions 纯函数（单测在 canvas-digest.service.test.ts）；
   * 落库复用既有 persist 通道（staged 冲突等异常由调用侧 fail-soft 吸收，S7）。
   */
  async upsertDigestNode(input: {
    sessionId: string
    userId: string
    html: string
    digestVersion: number
  }): Promise<{ nodeId: string; actions: CanvasAction[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const { nodeId, actions } = buildDigestUpsertActions({
      canvas: canvas as never,
      html: input.html,
      digestVersion: input.digestVersion,
    })
    await this.persist(input.sessionId, actions)
    return { nodeId, actions }
  }

  /**
   * 改节点属性（spec §4.1 白名单）：title + 节点自身模态的模型字段。
   * 刻意**不碰** prompt/content——那归 setNodeText，避免与本仓
   * 「upsert_prompt_node 全量覆盖 vs set_node_text 部分更新」语义（PR #63）打架。
   */
  async updateNode(input: {
    sessionId: string
    userId: string
    nodeId: string
    patch: Record<string, unknown>
  }): Promise<{ nodeId: string; actions: CanvasAction[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    const selectable = await this.selectableModels(input.userId)
    const validated = validateNodePatch({ patch: input.patch, node, selectable })
    if (!validated.ok) {
      throw new BadRequestException({
        message: validated.reason,
        ...(validated.allowed ? { allowed: validated.allowed } : {}),
      })
    }

    const actions: CanvasAction[] = [
      { type: 'update_node', payload: { id: node.id, data: validated.data } },
    ]
    await this.persist(input.sessionId, actions)
    return { nodeId: node.id, actions }
  }

  /**
   * 生成场景清单（pi-runtime `list_generation_scenes` 的数据源）。
   *
   * 为何由 Nest 读而不在 pi 侧直接 import：pi-runtime 的 package.json 没有 @lnkpi/shared 依赖
   * （加它要改镜像构建链），而注册表 SSOT 在 shared。故 Nest 读、pi 只做传输。
   */
  async listGenerationScenes(input: { userId: string; modality?: string; sceneId?: string }): Promise<{
    scenes: Array<{
      id: string
      label: string
      modality: string
      group?: string
      description: string
      preferredParams: Record<string, unknown>
    }>
  }> {
    if (!input.userId) throw new BadRequestException('userId required')
    const { listGenerationScenes: list, guideModality } = await import('@lnkpi/shared')

    const one = input.sceneId?.trim()
    if (one) {
      const scene = list().find((s) => s.id === one)
      if (!scene) throw new NotFoundException(`unknown sceneId "${one}"`)
      return {
        scenes: [
          {
            id: scene.id,
            label: scene.label,
            modality: guideModality(scene),
            group: scene.groupId,
            description: scene.description,
            preferredParams: scene.preferredParams as Record<string, unknown>,
          },
        ],
      }
    }

    const key = input.modality?.trim()
    // 未知模态回落全量而非返回空——空会让模型以为「没有可用场景」
    const scenes = list()
      .filter((s) => (key && key !== 'all' ? guideModality(s) === key : true))
      .map((s) => ({
        id: s.id,
        label: s.label,
        modality: guideModality(s),
        group: s.groupId,
        description: s.description,
        preferredParams: s.preferredParams as Record<string, unknown>,
      }))
    return { scenes }
  }

  /**
   * set_node_generation_params：agent 按领域推理预填 dock 底部参数。
   *
   * 与 update_node 分开的原因：后者「一次只允许一个模型字段」（R-1）且白名单只有 title+模型字段，
   * 生成参数是多字段批量场景，语义也不同（这是「配生成参数」不是「改属性」）。
   * 走同一条 update_node action 通道 ⇒ 与 saveCanvas 同一 SSOT，不会被前端覆盖。
   */
  async setNodeGenerationParams(input: {
    sessionId: string
    userId: string
    nodeId: string
    params: Record<string, unknown>
  }): Promise<{ nodeId: string; applied: string[]; actions: CanvasAction[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    const selectable = await this.selectableModels(input.userId)
    const validated = validateGenerationParams({ params: input.params, node })
    if (!validated.ok) {
      throw new BadRequestException({
        message: validated.reason,
        ...(validated.allowed ? { allowed: validated.allowed } : {}),
      })
    }

    // R-3 同款纪律：模型字段必须落在用户可选清单内
    const modelField = (['imageModel', 'videoModel', 'audioModel'] as const).find(
      (k) => k in validated.data,
    )
    if (modelField) {
      const modal: NodeModal = modelField === 'imageModel' ? 'image' : modelField === 'videoModel' ? 'video' : 'audio'
      const ref = validated.data[modelField] as string
      if (!selectable[modal].includes(ref)) {
        throw new BadRequestException({
          message: `model "${ref}" is not in the user's selectable list`,
          allowed: selectable[modal],
        })
      }
    }

    const actions: CanvasAction[] = [
      { type: 'update_node', payload: { id: node.id, data: validated.data } },
    ]
    await this.persist(input.sessionId, actions)
    return { nodeId: node.id, applied: validated.applied, actions }
  }

  /**
   * 专业视频 prompt 模板写入：只写 node.data.videoPromptPreset，
   * 不改 prompt 正文、不碰 videoSettings/provider 请求体。
   */
  async setVideoPromptPreset(input: {
    sessionId: string
    userId: string
    nodeId: string
    preset: VideoPromptPresetData
  }): Promise<{ nodeId: string; actions: CanvasAction[]; markers: string[]; blocks: string[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    if (node.type !== 'video') throw new BadRequestException('videoPromptPreset only applies to video nodes')

    const preset = normalizeVideoPromptPresetInput(input.preset)
    const rawDuration = (node.data?.videoSettings as { duration?: unknown } | undefined)?.duration
    const duration = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : undefined
    const verdict = validateVideoPromptPreset({ preset, duration })
    if (!verdict.ok) {
      throw new BadRequestException({
        message: verdict.message ?? 'invalid video prompt preset',
        reason: verdict.reason,
      })
    }

    const resolved = resolveVideoPromptPreset(preset)
    const actions: CanvasAction[] = [
      { type: 'update_node', payload: { id: node.id, data: { videoPromptPreset: preset } } },
    ]
    await this.persist(input.sessionId, actions)
    return { nodeId: node.id, actions, markers: resolved.markers, blocks: resolved.blocks }
  }

  /**
   * 视频 prompt 模板权威 catalog（根治 P0/D2）。
   * 与 listGenerationScenes 同构：权威在 @lnkpi/shared，pi-runtime 无该依赖（不能加：会改镜像构建链），
   * 由 Nest 读 catalog 后返回——pi 侧只是传输方。模型面契约 = label 单值（见 spec D1）。
   */
  async videoPromptPresetCatalog(): Promise<{
    dimensions: Record<'style' | 'color' | 'composition' | 'rhythm', Array<{ id: string; label: string; descriptor: string }>>
    camera: { body: string[]; lens: string[]; focal: string[]; aperture: string[] }
    summary: string
  }> {
    const toSlots = (entries: typeof VIDEO_PROMPT_STYLE_PRESETS) =>
      entries.map((entry) => ({ id: entry.id, label: entry.label, descriptor: entry.promptScaffold }))
    return {
      dimensions: {
        style: toSlots(VIDEO_PROMPT_STYLE_PRESETS),
        color: toSlots(VIDEO_PROMPT_COLOR_PRESETS),
        composition: toSlots(VIDEO_PROMPT_COMPOSITION_PRESETS),
        rhythm: toSlots(VIDEO_PROMPT_RHYTHM_PRESETS),
      },
      camera: {
        body: [...VIDEO_PROMPT_CAMERA_BODIES],
        lens: [...VIDEO_PROMPT_CAMERA_LENSES],
        focal: [...VIDEO_PROMPT_CAMERA_FOCALS],
        aperture: [...VIDEO_PROMPT_CAMERA_APERTURES],
      },
      summary: formatPresetCatalogForSystem(),
    }
  }

  /**
   * 按模态列出可写模型 ref（= update_node 的合法取值集）。
   * `source` 直接来自 preferences 里的 channelId 前缀：`platform::*` → 平台，其余 → BYOK。
   * `audioKind` 仅 audio 模态出现：未登记音频模型一律 `voice`（`audioKindOf` 是缺省唯一判据处）。
   */
  async listNodeModelOptions(input: { userId: string }): Promise<{
    modalities: Record<
      NodeModal,
      Array<{
        ref: string
        model: string
        channelId: string
        channelName: string
        source: ProviderSource
        audioKind?: AudioKind
        /** video 模态专属：模型支持的时长区间，供 agent 写镜头表前校验，避免把 15s 写进 12s 模型。 */
        duration?: { min: number; max: number; allowed?: number[] }
      }>
    >
  }> {
    if (!input.userId) throw new BadRequestException('userId required')
    const { platformChannel, channels, preferences } = await this.provider.bootstrap(input.userId)
    const nameOf = new Map<string, string>([[platformChannel.id, platformChannel.name]])
    for (const ch of channels) nameOf.set(ch.id, ch.name)

    const build = (refs: string[], modality: NodeModal) =>
      refs.map((ref) => {
        const decoded = decodeChannelModel(ref)
        const channelId = decoded?.channelId ?? PLATFORM_CHANNEL_ID
        const model = decoded?.modelName ?? ref
        const entry = getModelEntryFromRows(currentCatalogEntries(), model)
        return {
          ref,
          model,
          channelId,
          channelName: nameOf.get(channelId) ?? channelId,
          source: (channelId === PLATFORM_CHANNEL_ID ? 'platform' : 'user') as ProviderSource,
          ...(modality === 'audio'
            ? { audioKind: entry && entry.modality === 'audio' ? audioKindOf(entry) : 'voice' }
            : {}),
          ...(modality === 'video'
            ? (() => {
                // 能力 SSOT 在 @lnkpi/shared 的 profile；此处只接线不复制数字，
                // 避免模型上下架时 skill/服务端的硬编码漂移。
                const caps = resolveVideoModelCapabilities(model, entry?.gatewayModelId ?? model)
                return {
                  duration: {
                    min: caps.minDuration,
                    max: caps.maxDuration,
                    ...(caps.allowedDurations?.length ? { allowed: caps.allowedDurations } : {}),
                  },
                }
              })()
            : {}),
        }
      })

    return {
      modalities: {
        image: build(preferences.selectableImageModels, 'image'),
        video: build(preferences.selectableVideoModels, 'video'),
        text: build(preferences.selectableTextModels, 'text'),
        audio: build(preferences.selectableAudioModels, 'audio'),
      },
    }
  }

  /** selectable 清单 → validateNodePatch 需要的形态（按模态分桶）。 */
  private async selectableModels(userId: string): Promise<Record<NodeModal, string[]>> {
    const { preferences } = await this.provider.bootstrap(userId)
    return {
      image: preferences.selectableImageModels,
      video: preferences.selectableVideoModels,
      text: preferences.selectableTextModels,
      audio: preferences.selectableAudioModels,
    }
  }

  async attachRefs(input: {
    sessionId: string
    nodeId: string
    refOrder: string[]
  }): Promise<{ actions: CanvasAction[] }> {
    const { canvas, userId } = await this.loadSession(input.sessionId)
    if (!canvas.nodes.some((n) => n.id === input.nodeId)) {
      throw new NotFoundException('节点不存在')
    }

    const actions: CanvasAction[] = []
    const edgeIds: string[] = []
    const existing = new Set(canvas.edges.map((e) => `${e.source}->${e.target}`))

    for (const sourceId of input.refOrder) {
      const id = edgeId(sourceId, input.nodeId)
      edgeIds.push(id)
      const key = `${sourceId}->${input.nodeId}`
      if (existing.has(key)) continue
      existing.add(key)
      actions.push({
        type: 'add_edge',
        payload: { id, source: sourceId, target: input.nodeId },
      })
    }

    // P1：血统只从源节点的服务端 assetId 派生（不是 prompt / 标题解析）；
    // 历史画布可能残留伪造 / 陈旧 assetId ⇒ 必须再经 UserAsset / PUBLIC_ASSETS 查证；
    // 多源取首个已验证身份，零事实则不写该键（禁造数）。
    let derivedFrom: string | undefined
    for (const sourceId of input.refOrder) {
      const candidate = (canvas.nodes.find((n) => n.id === sourceId)?.data as Record<string, unknown> | undefined)?.assetId
      if (typeof candidate !== 'string' || candidate.length === 0) continue
      const verified = PUBLIC_ASSETS.some((a) => a.id === candidate) ||
        Boolean(await this.prisma.userAsset.findFirst({ where: { id: candidate, userId } }))
      if (verified) { derivedFrom = candidate; break }
    }
    actions.push({
      type: 'update_node',
      payload: {
        id: input.nodeId,
        data: { refOrder: edgeIds, ...(derivedFrom ? { derivedFrom } : {}) },
      },
    })

    await this.persist(input.sessionId, actions, true) // P1：derivedFrom 由服务端从源节点 assetId 投影
    return { actions }
  }

  async applySidebarAttachments(input: {
    sessionId: string
    nodeIds: string[]
    attachments: SidebarAttachment[]
    refOrder?: string[]
    mode: 'localRefs' | 'attach_edges'
    mentionedKeys?: string[]
  }): Promise<{ actions: CanvasAction[]; sourceNodeIds: string[] }> {
    // RB-D3（spec 2026-10-13-sidebar-ref-bind-invariant-design.md）：失败必须可行动。
    // 事故实证：ZodError 未转 HttpException → 500，字段级细节全丢，模型丧失自愈能力。
    // 就地转 400（与同文件 BadRequestException('创建媒体节点失败') 同风格，不引全局 filter）。
    try {
      validateSidebarAttachments(input.attachments)
    } catch (e) {
      const detail =
        e instanceof ZodError
          ? e.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
          : (e as Error).message
      // M-2（PR-A 终审）：超限与形状错指引必须可区分——平台填充同样受 5 个上限约束，
      // 对超限说「省略 attachments」是死路，应指引「裁剪」或改用多轮逐个挂载。
      const isOverLimit = /最多添加/.test(detail)
      throw new BadRequestException(
        isOverLimit
          ? `attachments 校验失败（${detail}）。请裁剪 attachments 至 ${SIDEBAR_ATTACHMENT_MAX} 个以内，或改用多轮逐个挂载。`
          : `attachments 校验失败（${detail}）。正确用法：省略 attachments 参数，由平台自动填充本轮侧栏附件（只传 nodeIds 与 mentionedKeys）。`,
      )
    }
    const order = input.refOrder?.length
      ? input.refOrder
      : input.attachments.map((a) => a.id)

    if (input.mode === 'localRefs') {
      const localRefs: LocalRefBinding[] = input.attachments
        .map((a) => ({
          id: a.id,
          mediaType: a.mediaType,
          sourceKind: a.sourceKind === 'asset' ? 'asset' : 'upload',
          label: a.label,
          url: a.url,
          text: a.text,
        }))
      const actions: CanvasAction[] = input.nodeIds.map((nodeId) => ({
        type: 'update_node',
        payload: {
          id: nodeId,
          data: {
            localRefs,
            refOrder: order,
            ...(input.mentionedKeys?.length ? { mentionedKeys: input.mentionedKeys } : {}),
          },
        },
      }))
      await this.persist(input.sessionId, actions)
      return { actions, sourceNodeIds: [] }
    }

    const { canvas } = await this.loadSession(input.sessionId)
    const actions: CanvasAction[] = []
    const sourceByAttachmentId = new Map<string, string>()
    const baseIndex = canvas.nodes.length

    for (const attachment of input.attachments) {
      if (attachment.sourceKind === 'canvasNode' && attachment.sourceNodeId?.trim()) {
        sourceByAttachmentId.set(attachment.id, attachment.sourceNodeId)
        continue
      }

      // 2026-10-19 mediaInput 下线：附件按媒体类型直落对应节点（image/video/audio/text）。
      const nodeType = attachment.mediaType
      const nodeId = nextNodeId(nodeType)
      const positionIndex = baseIndex + actions.length
      const position = {
        x: 80 + (positionIndex % 4) * GRID_X,
        y: 80 + Math.floor(positionIndex / 4) * GRID_Y,
      }
      const data: Record<string, unknown> =
        attachment.mediaType === 'text'
          ? {
              title: attachment.label,
              content: attachment.text ?? '',
              prompt: attachment.text ?? '',
              status: 'completed',
            }
          : {
              title: attachment.label,
              url: attachment.url ?? '',
              status: 'completed',
            }

      actions.push({
        type: 'add_node',
        payload: {
          id: nodeId,
          nodeType: nodeType as NodeType,
          position,
          data,
        },
      })
      sourceByAttachmentId.set(attachment.id, nodeId)
    }

    const orderedAttachmentIds = [
      ...order,
      ...input.attachments.map((attachment) => attachment.id).filter((id) => !order.includes(id)),
    ]
    const sourceNodeIds = orderedAttachmentIds
      .map((attachmentId) => sourceByAttachmentId.get(attachmentId))
      .filter((nodeId): nodeId is string => Boolean(nodeId))

    if (actions.length) {
      await this.persist(input.sessionId, actions)
    }
    return { actions, sourceNodeIds }
  }

  async updateNodesBatch(input: {
    sessionId: string
    items: Array<{ nodeId: string; patch: Record<string, unknown> }>
  }): Promise<{ actions: CanvasAction[] }> {
    const actions: CanvasAction[] = input.items.map((item) => ({
      type: 'update_node',
      payload: { id: item.nodeId, data: item.patch },
    }))
    await this.persist(input.sessionId, actions)
    return { actions }
  }

  /**
   * P1-B job 化（spec 2026-11-01-p1b-generation-job-design §4.2）：结算点直发通报。
   * 生成终态落库后立即扫一轮 late-generation-notify（回看窗 60s 覆盖刚落终态的本条
   * 与同期记录；agentTurnNotified durable 去重先到先得，与 reaper 巡检零重复）——
   * reaper 5min 巡检自此降为兜底（直发失败/未启用时接手）。
   * fail-soft：任何异常不得污染结算链路（与 persist 同纪律）。
   */
  private async notifyTerminalNow(): Promise<void> {
    if (!piLateNotifyEnabled()) return
    try {
      const client = new PiRuntimeClient({ baseUrl: process.env.PI_RUNTIME_URL!.trim() })
      await notifyLateGenerationTerminals(
        this.prisma as unknown as LateNotifyPrisma,
        client,
        this.logger,
        { lookbackMs: 60_000, batch: 10 },
      )
    } catch (err) {
      this.logger.warn(
        `[notify-terminal-now] 直发失败（reaper 兜底重扫）: ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  /**
   * P1-B B6（spec 2026-11-01-p1b-generation-job-design §4.1 幂等/epoch）：propose
   * 确认链的 epoch 校验——防撤回重提后迟到确认抢占（红队风险④）。
   *
   * 三个宽容面（缺省一律放行，绝不让老调用方炸）：
   * - 请求未携带（`proposalEpoch` 缺省）⇒ 跳过：手动生成、run_* 兼容端点、老客户端。
   * - 节点无 `proposalEpoch`（B6 之前的存量节点）⇒ 跳过。
   * - 相等 ⇒ 放行（含 P0-1 dedup 的正常二次确认路径）。
   *
   * 校验位置在 P0-1 dedup **之前**：迟到确认不得吃到幂等直返——若节点已被重提
   * +确认在生成，旧确认应显式 409 而不是拿到新 record 的 handle。
   */
  private assertProposalEpoch(node: { data?: unknown }, input: { proposalEpoch?: number }): void {
    if (typeof input.proposalEpoch !== 'number' || !Number.isFinite(input.proposalEpoch)) return
    const data = (node.data ?? {}) as { proposalEpoch?: unknown }
    const current = Number(data.proposalEpoch)
    if (!Number.isFinite(current) || current <= 0) return
    if (input.proposalEpoch !== current) {
      throw new ConflictException('提议已过期：该节点已重新发起生成确认，请使用最新的确认')
    }
  }

  async startImageGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    proposalEpoch?: number
  }): Promise<{
    generationRecordId: string
    status: string
    actions: CanvasAction[]
    used: ImageGenUsedParams
    /** P0-1 幂等直返（已有活跃 record）时为 true；首次启动缺省 false。 */
    deduped?: boolean
  }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    let node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    this.assertProposalEpoch(node, input)

    // P0-1 幂等（规格 2026-10-30-propose-confirm-execution-unity §4.2）：确认即启动后，
    // 重复到达的启动请求（双击 / 重连重放 / 旧缓存前端叠加自起）不得产生第二个活跃
    // record。锚点 = SSOT 真值：start 成功写入 status=generating + generationRecordId
    // 后即视为「已有活跃启动」，直接返回现有 recordId（与 /answers 的 {ok,deduped} 幂等同形）。
    if (
      node.data?.status === 'generating' &&
      typeof node.data?.generationRecordId === 'string' &&
      node.data.generationRecordId
    ) {
      return {
        generationRecordId: node.data.generationRecordId,
        status: 'generating',
        actions: [],
        deduped: true,
        used: {
          // pickString 的 fallback 形参是必选 string，这里 model 本就允许缺省
          // （未显式解析时 undefined，不造值）——用条件展开而非 pickString(…, undefined)。
          ...(typeof node.data?.imageModel === 'string' && node.data.imageModel.trim()
            ? { model: node.data.imageModel }
            : {}),
          aspectRatio: pickString(node.data?.imageAspect, '16:9'),
          resolution: pickString(node.data?.imageResolution, '1K'),
          count: clampImageGenCount(node.data?.imageCount ?? 1),
        },
      }
    }

    // 角色卡 P1：二次从 DB 绑定核验（防跳过 propose 直调 / 伪造参数）
    const lockPatch = this.characterCardLock
      ? assertLockApplied(await this.characterCardLock.verifyAtStart(input.userId, input.sessionId, node))
      : undefined
    const lockDataPatch = this.lockDataPatchOf(lockPatch)
    if (Object.keys(lockDataPatch).length) {
      node = { ...node, data: { ...node.data, ...lockDataPatch } }
    }

    const prompt = String(node.data?.prompt ?? node.data?.content ?? '').trim()
    if (!prompt) throw new NotFoundException('节点缺少 prompt')

    const started: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: input.nodeId,
          data: {
            status: 'generating',
            generationStartedAt: new Date().toISOString(),
            ...lockDataPatch,
          },
        },
      },
    ]
    let current = await this.persist(input.sessionId, started)
    const allActions = [...started]

    const prefs = await this.loadAccountGenPrefs(input.userId)
    const refs = toStudioRefs(node, current)
    const pipeline = String(node.data?.pipeline ?? '').trim()
    let imagePrompt = prompt
    let aspectRatio = pickString(node.data?.imageAspect, prefs.defaultImageAspect || '16:9')
    let resolution = pickString(
      node.data?.imageResolution,
      prefs.defaultImageResolution || '1K',
    )
    const count = clampImageGenCount(
      node.data?.imageCount ?? prefs.canvasImageCount ?? 1,
    )
    const model = pickString(node.data?.imageModel, prefs.defaultImageModel) || undefined

    if (pipeline === 'turnaround_image' || isProductFourPanelPrompt(prompt)) {
      const textModel = pickString(node.data?.textModel, prefs.defaultTextModel) || undefined
      const expanded = await this.studio.expandPromptContent(input.userId, prompt, textModel)
      imagePrompt = expanded.content
      aspectRatio = '2:1'
      const userResolution = pickString(
        node.data?.imageResolution,
        prefs.defaultImageResolution || '1K',
      )
      const bumpedResolution = userResolution === '1K' ? '2K' : userResolution
      if (bumpedResolution !== userResolution) {
        resolution = bumpedResolution
      }
      const expandActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: {
              expandedPrompt: expanded.content,
              content: expanded.content,
              promptMode: expanded.mode,
              pipeline,
              imageAspect: aspectRatio,
              imageResolution: resolution,
              ...(bumpedResolution !== userResolution ? { resolutionBump: true } : {}),
              ...(pickString(node.data?.guideSceneId, '')
                ? { guideSceneId: pickString(node.data?.guideSceneId, '') }
                : {}),
              ...(pickString(node.data?.guideEditIntentId, '')
                ? { guideEditIntentId: pickString(node.data?.guideEditIntentId, '') }
                : {}),
            },
          },
        },
      ]
      await this.persist(input.sessionId, expandActions)
      allActions.push(...expandActions)
    }

    const mentionedKeys = Array.isArray(node.data?.mentionedKeys)
      ? (node.data.mentionedKeys as string[])
      : undefined
    const record = await this.studio.generateImage(
      input.userId,
      imagePrompt,
      model,
      aspectRatio,
      refs,
      mentionedKeys?.length ? mentionedKeys : undefined,
      resolution,
      count,
      { sessionId: input.sessionId, nodeId: input.nodeId },
    )

    const recordId = record.id
    // 积分单一真相源收尾（2026-11-03）：扣费时刻把实扣积分锁进节点 data.creditCost
    // （applyChargeMeta 盖章的 chargedPoints），提议卡 pill 的服务端权威位（creditFromServer）
    // 由此供数——历史卡片不随价目表改价漂移。fail-soft：无权威值时键不出现，前端走 quote。
    const charged = chargedPointsFromRecord(record)
    const creditPatch = {
      generationRecordId: recordId,
      ...(charged !== undefined ? { creditCost: charged, creditFromServer: true } : {}),
    }
    allActions.push({
      type: 'update_node',
      payload: { id: input.nodeId, data: { ...creditPatch } },
    })
    await this.persist(input.sessionId, [
      {
        type: 'update_node',
        payload: { id: input.nodeId, data: { ...creditPatch } },
      },
    ])

    return {
      generationRecordId: recordId,
      status: 'generating',
      actions: allActions,
      // 工具结果质量信号（spec 2026-10-12 §2.2）：实际使用的生成参数回读透传——
      // turnaround pipeline 会静默 bump 2:1/2K，agent 侧据此判读「请求参数 ≠ 实际参数」。
      used: { model, aspectRatio, resolution, count },
    }
  }

  async waitImageGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    generationRecordId: string
  }): Promise<{ url?: string; status: string; generationRecordId: string; actions: CanvasAction[] }> {
    const recordId = input.generationRecordId
    const allActions: CanvasAction[] = []

    try {
      const initial = await this.studio.getGeneration(input.userId, recordId)
      const terminal = await this.pollGeneration(input.userId, recordId, initial)
      const status = String(terminal.status)
      const url = typeof terminal.url === 'string' && terminal.url ? terminal.url : undefined

      const finishData: Record<string, unknown> = {
        status:
          status === 'completed'
            ? 'completed'
            : status === 'failed' || status === 'error'
              ? 'error'
              : status,
        generationRecordId: recordId,
      }
      if (url) finishData.url = url
      if (status !== 'completed') {
        finishData.errorMessage = '图像生成未完成或超时'
      }

      const finishActions: CanvasAction[] = [
        { type: 'update_node', payload: { id: input.nodeId, data: finishData } },
      ]
      await this.persist(input.sessionId, finishActions)
      allActions.push(...finishActions)
      await this.notifyTerminalNow()

      return {
        url,
        status: String(finishData.status),
        generationRecordId: recordId,
        actions: allActions,
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '图像生成失败'
      const errorActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: { status: 'error', errorMessage, generationRecordId: recordId },
          },
        },
      ]
      await this.persist(input.sessionId, errorActions)
      allActions.push(...errorActions)
      await this.notifyTerminalNow()
      return { status: 'error', generationRecordId: recordId, actions: allActions }
    }
  }

  async runImageGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
  }): Promise<{
    url?: string
    status: string
    generationRecordId?: string
    actions: CanvasAction[]
    used?: ImageGenUsedParams
  }> {
    try {
      const started = await this.startImageGeneration(input)
      const finished = await this.waitImageGeneration({
        ...input,
        generationRecordId: started.generationRecordId,
      })
      return {
        ...finished,
        actions: [...started.actions, ...finished.actions],
        used: started.used,
      }
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof NotFoundException) throw err
      const errorMessage = err instanceof Error ? err.message : '图像生成失败'
      const errorActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: { status: 'error', errorMessage },
          },
        },
      ]
      await this.persist(input.sessionId, errorActions)
      await this.notifyTerminalNow()
      return { status: 'error', actions: errorActions }
    }
  }

  async startVideoGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    proposalEpoch?: number
  }): Promise<{ generationRecordId: string; status: string; actions: CanvasAction[]; deduped?: boolean }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    let node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    this.assertProposalEpoch(node, input)

    // P0-1 幂等（同 startImageGeneration）：确认即启动后重复请求不产生第二个活跃 record。
    if (
      node.data?.status === 'generating' &&
      typeof node.data?.generationRecordId === 'string' &&
      node.data.generationRecordId
    ) {
      return {
        generationRecordId: node.data.generationRecordId,
        status: 'generating',
        actions: [],
        deduped: true,
      }
    }

    // 角色卡 P1：二次从 DB 绑定核验，锁定图与 anchor 写回节点后再规范化视频请求
    const lockPatch = this.characterCardLock
      ? assertLockApplied(await this.characterCardLock.verifyAtStart(input.userId, input.sessionId, node))
      : undefined
    const lockDataPatch = this.lockDataPatchOf(lockPatch)
    if (Object.keys(lockDataPatch).length) {
      node = { ...node, data: { ...node.data, ...lockDataPatch } }
      await this.persist(input.sessionId, [
        { type: 'update_node', payload: { id: node.id, data: lockDataPatch } },
      ])
    }

    const prefs = await this.loadAccountGenPrefs(input.userId)
    const request = resolveCanonicalVideoRequest({
      node,
      canvas,
      sessionId: input.sessionId,
      accountDefaults: {
        model: prefs.defaultVideoModel || undefined,
        duration: prefs.defaultVideoDuration,
        aspectRatio: prefs.defaultVideoAspect,
        resolution: prefs.defaultVideoResolution,
        crop: prefs.defaultVideoCrop,
      },
    })
    if (!request.prompt) throw new NotFoundException('节点缺少 prompt')

    const legacyUrl = String(node.data?.referenceImageUrl ?? '').trim() || undefined
    return this.videoOrchestrator.start(
      input.userId,
      request,
      (actions) => this.persist(input.sessionId, actions),
      legacyUrl,
    )
  }

  async waitVideoGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    generationRecordId: string
  }): Promise<{ url?: string; status: string; generationRecordId: string; actions: CanvasAction[] }> {
    const result = await this.videoOrchestrator.wait(
      input.userId,
      {
        sessionId: input.sessionId,
        nodeId: input.nodeId,
        generationRecordId: input.generationRecordId,
      },
      (actions) => this.persist(input.sessionId, actions),
    )
    // 生成失败回注发射（spec §6，PR3）：两处 orchestrator 失败终态在此以 status==='error'
    // 汇出。fail-open，绝不影响返回值（见 generation-recovery/emission.ts 顶部说明）。
    emitGenerationFailure(this.generationRecovery, input, result)
    return result
  }

  async runVideoGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
  }): Promise<{ url?: string; status: string; generationRecordId?: string; actions: CanvasAction[] }> {
    try {
      const started = await this.startVideoGeneration(input)
      const finished = await this.waitVideoGeneration({
        ...input,
        generationRecordId: started.generationRecordId,
      })
      return {
        ...finished,
        actions: [...started.actions, ...finished.actions],
      }
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof NotFoundException) throw err
      const errorMessage = err instanceof Error ? err.message : '视频生成失败'
      const errorActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: { status: 'error', errorMessage },
          },
        },
      ]
      await this.persist(input.sessionId, errorActions)
      await this.notifyTerminalNow()
      return { status: 'error', actions: errorActions }
    }
  }

  async runTextGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    /** G5：外部（runtime）给出的创作上下文；缺省时 canvasSummary 由服务端现算。 */
    nodeContext?: { selectionDigest?: string; canvasSummary?: string }
  }): Promise<{ status: string; generationRecordId?: string; actions: CanvasAction[] }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    const prompt = String(node.data?.prompt ?? node.data?.content ?? '').trim()
    if (!prompt) throw new NotFoundException('节点缺少 prompt')

    const started: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: input.nodeId,
          data: {
            status: 'generating',
            generationStartedAt: new Date().toISOString(),
            prompt,
          },
        },
      },
    ]
    await this.persist(input.sessionId, started)
    const allActions = [...started]

    try {
      const prefs = await this.loadAccountGenPrefs(input.userId)
      const refs = toStudioRefs(node, canvas)
      const model = pickString(node.data?.textModel, prefs.defaultTextModel) || undefined
      const record = await this.studio.generateText(
        input.userId,
        prompt,
        model,
        refs,
        undefined,
        undefined,
        node.data?.textThinking === true,
        node.data?.textThinkingEffort === 'max' ? 'max' : 'high',
        { sessionId: input.sessionId, nodeId: input.nodeId },
        buildNodeContext(canvas, input.nodeId, input.nodeContext),
      )
      const recordId = record.id
      const content = parseRecordText(record.metadata, prompt)
      const finishActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: {
              status: 'completed',
              content,
              generationRecordId: recordId,
              errorMessage: null,
            },
          },
        },
      ]
      await this.persist(input.sessionId, finishActions)
      allActions.push(...finishActions)
      await this.notifyTerminalNow()
      return { status: 'completed', generationRecordId: recordId, actions: allActions }
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof NotFoundException) throw err
      const errorMessage = err instanceof Error ? err.message : '文本生成失败'
      const errorActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: { status: 'error', errorMessage },
          },
        },
      ]
      await this.persist(input.sessionId, errorActions)
      allActions.push(...errorActions)
      await this.notifyTerminalNow()
      return { status: 'error', actions: allActions }
    }
  }

  /**
   * P1-B job 化（§4.1）：start-text/start-audio —— job 化入口。
   * 幂等校验（活跃 record 直返，P0-1 同形）+ detached 跑原 run-* 管线（终态落库 +
   * notifyTerminalNow 在管线内），**即返**不再持 HTTP 至终态。
   * run-text/run-audio 保留为兼容端点（同步持至终态语义不变，run_* 工具已改走 start-*）。
   */
  async startTextGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    nodeContext?: { selectionDigest?: string; canvasSummary?: string }
    proposalEpoch?: number
  }): Promise<{ status: string; generationRecordId?: string; actions: CanvasAction[]; deduped?: boolean; async?: boolean }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    this.assertProposalEpoch(node, input)
    const prompt = String(node.data?.prompt ?? node.data?.content ?? '').trim()
    if (!prompt) throw new NotFoundException('节点缺少 prompt')
    // P0-1 幂等同形：已有活跃启动直接返回现有 record
    if (
      node.data?.status === 'generating' &&
      typeof node.data?.generationRecordId === 'string' &&
      node.data.generationRecordId
    ) {
      return {
        status: 'generating',
        generationRecordId: node.data.generationRecordId,
        actions: [],
        deduped: true,
      }
    }
    // detached：管线在后台跑（含终态 persist 与 notifyTerminalNow）；本方法即返。
    // record 在管线内由 studio.generateText 创建 ⇒ job handle 无 recordId（容忍面：
    // runtime 工具即返不依赖 handle；前端经 persist 广播/对账收敛）。
    void this.runTextGeneration(input).catch((err) => {
      // ⭐ P0-c（2026-11-03 蓝老虎生产事故）：detached 吞错必须留痕。此前
      // `.catch(() => undefined)` 把管线早抛（loadOwnedSession/persist/幂等前异常）
      // 全部静默——节点停 generating、无记录、无日志，取消 404、reaper 盲区，
      // 排查只能靠「什么日志都没有」反推。至少 console.error 落容器日志。
      console.error(
        `[start-text-generation][detached] 管线异常（节点可能停在 generating）sessionId=${input.sessionId} nodeId=${input.nodeId}:`,
        err instanceof Error ? err.stack ?? err.message : err,
      )
    })
    return { status: 'generating', actions: [], async: true }
  }

  async startAudioGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    kind?: string
    voice?: string
    emotion?: string
    roles?: Array<{ role: string; voice: string }>
    scripts?: Array<{ role?: string; text: string }>
    instruction?: string
    caption?: string
    lyrics?: string
    instrumental?: boolean
    proposalEpoch?: number
    /** Seed-Audio 1.5 显式任务类（P0）；缺省读 node.data.audioTaskType。 */
    taskType?: string
    include?: string[]
    watermark?: boolean
    outputFormat?: string
    sampleRate?: number
    speechRate?: number
    loudnessRate?: number
    pitchRate?: number
  }): Promise<{ status: string; generationRecordId?: string; actions: CanvasAction[]; deduped?: boolean; async?: boolean }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')
    this.assertProposalEpoch(node, input)
    if (
      node.data?.status === 'generating' &&
      typeof node.data?.generationRecordId === 'string' &&
      node.data.generationRecordId
    ) {
      return {
        status: 'generating',
        generationRecordId: node.data.generationRecordId,
        actions: [],
        deduped: true,
      }
    }
    // 角色卡 P1：二次从 DB 绑定核验，voice/roles 不可被直调参数覆盖
    const lockPatch = this.characterCardLock
      ? assertLockApplied(await this.characterCardLock.verifyAtStart(input.userId, input.sessionId, node))
      : undefined
    const lockDataPatch = this.lockDataPatchOf(lockPatch)
    if (lockPatch?.applied && (lockPatch.audioVoice || lockPatch.audioRoles)) {
      input = {
        ...input,
        ...(lockPatch.audioVoice ? { voice: lockPatch.audioVoice } : {}),
        ...(lockPatch.audioRoles ? { roles: lockPatch.audioRoles } : {}),
      }
    }
    if (Object.keys(lockDataPatch).length) {
      await this.persist(input.sessionId, [
        { type: 'update_node', payload: { id: input.nodeId, data: lockDataPatch } },
      ])
    }
    // detached：同 startTextGeneration；内联参数透传语义与 run-audio 逐字节一致
    void this.runAudioGeneration(input).catch((err) => {
      // ⭐ P0-c：同 start-text——detached 吞错必须留痕（生产事故：design 管线
      // 上游挂死 8h+，容器日志零痕迹）。注意：管线内部的节点级异常已被
      // runAudioGeneration 自身 catch 落成节点 error；能到这里的是 persist/
      // loadOwnedSession 等更早的抛错。
      console.error(
        `[start-audio-generation][detached] 管线异常（节点可能停在 generating）sessionId=${input.sessionId} nodeId=${input.nodeId}:`,
        err instanceof Error ? err.stack ?? err.message : err,
      )
    })
    return { status: 'generating', actions: [], async: true }
  }

  // 被删历史（2026-10-17 prompt 节点下线，PR feat/prompt-node-decommission）：
  // runPromptGeneration（读 node.data.prompt → studio.generatePrompt →
  // parseRecordPromptContent 落 content/promptMode/generationRecordId）曾定义于此。
  // 随 prompt 生成链路整链移除（controller 端点 + pi-runtime run_prompt_generation
  // 工具 + studio.generatePrompt 同批删）。⚠️ turnaround/四格产品图在
  // startImageGeneration 内直接走 expandPromptContent，不经此方法。

  /**
   * 音频生成（voice / design / music 三分类）。
   *
   * 🔴 **新字段一律追加在末尾**，既有三字段顺序不动 —— 本方法按位置/具名传参给
   * `studio.generateAudio`，错位不报错、只静默错值。
   *
   * 工具内联参数（`kind` / `voice` / `emotion` / `roles` / `scripts` /
   * `instruction` / `caption` / `lyrics` / `instrumental`）**优先于节点/账号默认值**：
   * 缺省才沿用节点上的参数 ⇒ 存量调用的 options 形状与取值逐字节不变。
   *
   * ⚠️ `kind` **不参与选模型**：`studio.generateAudio` 的分支由**解析后的模型**派发
   * （`audioKindOf(getModelEntryFromRows(currentCatalogEntries(), resolved.modelName))`，
   * S2-1e 起 kind 派生与校验均走 DB 目录缓存），不读 `options.kind`。
   * ⇒ 分类真正生效靠节点上的 `audioModel` 是该分类的模型（`listNodeModelOptions`
   * 会把每个模型的 `audioKind` 报给模型）。
   * 但声明与模型不一致时**不会静默跑出错的分类**：`generateAudio` 内有
   * `assertAudioKindMatchesModel` 守卫（Ruling R12），不匹配 ⇒ 显式失败 + 退款 +
   * failed 记录（错误文案带 kind 与模型名），本方法把它落进节点的 `errorMessage`。
   */
  async runAudioGeneration(input: {
    sessionId: string
    userId: string
    nodeId: string
    kind?: string
    voice?: string
    emotion?: string
    roles?: Array<{ role: string; voice: string }>
    scripts?: Array<{ role?: string; text: string }>
    instruction?: string
    caption?: string
    lyrics?: string
    instrumental?: boolean
    /** Seed-Audio 1.5 显式任务类（P0）；缺省读 node.data.audioTaskType。 */
    taskType?: string
    include?: string[]
    watermark?: boolean
    outputFormat?: string
    sampleRate?: number
    speechRate?: number
    loudnessRate?: number
    pitchRate?: number
  }): Promise<{
    url?: string
    status: string
    generationRecordId?: string
    actions: CanvasAction[]
    used?: { model?: string; kind?: string; voice: string }
  }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const node = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!node) throw new NotFoundException('节点不存在')

    const text = String(node.data?.prompt ?? node.data?.content ?? '').trim()
    if (!text) throw new NotFoundException('节点缺少文本')

    const started: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: input.nodeId,
          data: {
            status: 'generating',
            generationStartedAt: new Date().toISOString(),
            prompt: text,
          },
        },
      },
    ]
    await this.persist(input.sessionId, started)
    const allActions = [...started]

    try {
      const prefs = await this.loadAccountGenPrefs(input.userId)
      const refs = toStudioRefs(node, canvas)
      // 实际使用参数提取（used 回读透传）：与下方调用同一取值表达式，单一事实。
      const usedAudio: { model?: string; kind?: string; voice: string } = {
        model: pickString(node.data?.audioModel, prefs.defaultAudioModel) || undefined,
        kind:
          input.kind ??
          (typeof node.data?.audioKind === 'string' && node.data.audioKind ? node.data.audioKind : undefined),
        voice: input.voice ?? pickString(node.data?.audioVoice, prefs.audioVoice || 'female-shaonv'),
      }
      const record = await this.studio.generateAudio(
        input.userId,
        text,
        {
          model: usedAudio.model,
          // 工具内联优先：给了就用给的，没给才沿用节点/账号默认（存量取值不变）。
          // 2026-11-03 扩展：propose_generation 内联参数已由 propose 落到节点 data
          // （audioScripts/audioRoles/audioLyrics/...，与 web 音频 dock 同名字段）——
          // propose→确认→start 主链路经此兜底读到，scripts 缺口闭环。
          voice: usedAudio.voice,
          emotion: input.emotion ?? pickString(node.data?.audioEmotion, 'neutral'),
          language: pickString(node.data?.audioLanguage, 'zh'),
          speed: typeof node.data?.audioSpeed === 'number' ? node.data.audioSpeed : prefs.audioSpeed ?? 1,
          volume: typeof node.data?.audioVolume === 'number' ? node.data.audioVolume : 1,
          pitch: typeof node.data?.audioPitch === 'number' ? node.data.audioPitch : 0,
          kind: usedAudio.kind,
          roles:
            input.roles ??
            (Array.isArray(node.data?.audioRoles)
              ? (node.data.audioRoles as Array<{ role: string; voice: string }>)
              : undefined),
          scripts:
            input.scripts ??
            (Array.isArray(node.data?.audioScripts)
              ? (node.data.audioScripts as Array<{ role?: string; text: string }>)
              : undefined),
          instruction:
            input.instruction ??
            (typeof node.data?.audioInstruction === 'string' && node.data.audioInstruction
              ? node.data.audioInstruction
              : undefined),
          caption:
            input.caption ??
            (typeof node.data?.audioCaption === 'string' && node.data.audioCaption
              ? node.data.audioCaption
              : undefined),
          lyrics:
            input.lyrics ??
            (typeof node.data?.audioLyrics === 'string' && node.data.audioLyrics
              ? node.data.audioLyrics
              : undefined),
          instrumental:
            input.instrumental ??
            (typeof node.data?.audioInstrumental === 'boolean' ? node.data.audioInstrumental : undefined),
          // Seed-Audio 1.5：显式任务类（工具内联优先，其次 propose 落到节点 data 的值）
          taskType:
            input.taskType ??
            (typeof node.data?.audioTaskType === 'string' && node.data.audioTaskType
              ? node.data.audioTaskType
              : undefined),
          include:
            input.include ??
            (Array.isArray(node.data?.audioInclude)
              ? (node.data.audioInclude as string[])
              : undefined),
          watermark:
            input.watermark ??
            (typeof node.data?.audioWatermark === 'boolean' ? node.data.audioWatermark : undefined),
          outputFormat:
            input.outputFormat ??
            (typeof node.data?.audioOutputFormat === 'string' && node.data.audioOutputFormat
              ? node.data.audioOutputFormat
              : undefined),
          sampleRate:
            input.sampleRate ??
            (typeof node.data?.audioSampleRate === 'number' ? node.data.audioSampleRate : undefined),
          speechRate:
            input.speechRate ??
            (typeof node.data?.audioSpeechRate === 'number' ? node.data.audioSpeechRate : undefined),
          loudnessRate:
            input.loudnessRate ??
            (typeof node.data?.audioLoudnessRate === 'number'
              ? node.data.audioLoudnessRate
              : undefined),
          pitchRate:
            input.pitchRate ??
            (typeof node.data?.audioPitchRate === 'number' ? node.data.audioPitchRate : undefined),
        },
        refs,
        undefined,
        undefined,
        { sessionId: input.sessionId, nodeId: input.nodeId },
      )
      const recordId = record.id
      const url = typeof record.url === 'string' && record.url ? record.url : undefined
      // 积分单一真相源收尾（2026-11-03）：同 image——实扣积分锁进节点（两个分支都写：
      // generating 占位与终态投影都携带，提议卡权威位随时可读）。
      const audioCharged = chargedPointsFromRecord(record)
      const audioCreditPatch = {
        ...(audioCharged !== undefined ? { creditCost: audioCharged, creditFromServer: true } : {}),
      }

      // 🔴 异步生成（music：submit+轮询，官方 1–3 分钟）在这里就返回了
      // `status:'generating'` 且 `url` 未设 —— 终态由 studio 的 completeMusic 落库
      // （上游终态 FAILED 时 HTTP 仍是 200，会退款 + 写可判读文案）。
      // 无条件写 `completed` + `url: undefined` 会让模型对用户说「已生成完成」，
      // 而上游还在跑、甚至已经失败退款 ⇒ wrong-but-successful result
      // （违反 AGENTS.md「禁止静默降级」与 spec §7.6）。故按记录状态分流。
      if (record.status === 'generating') {
        const pendingActions: CanvasAction[] = [
          {
            type: 'update_node',
            payload: {
              id: input.nodeId,
              // ⛔ 不写 url：还没有。写了空串/旧值都会被前端当「已完成」渲染。
              data: {
                status: 'generating',
                generationRecordId: recordId,
                errorMessage: null,
                ...audioCreditPatch,
              },
            },
          },
        ]
        await this.persist(input.sessionId, pendingActions)
        allActions.push(...pendingActions)
        // 复用既有枚举 `timeout`（不新增枚举值、不改提示词）：规则 12 已经教模型
        // 「run_* 返回 timeout：如实说未完成，可再查生成状态」，正好是这个语义。
        return { status: 'timeout', generationRecordId: recordId, actions: allActions, used: usedAudio }
      }

      // ⭐ U6 判定收归 Nest（§4.3-B2）+ 终态投影修正：record 上游终态按真实状态投影
      // （此前非 generating 一律写 completed——上游 failed 也会被写成 completed）；
      // completed 无产物（B2 前端 describeCompletedWithoutOutput 教训场景）⇒ 写 error。
      const upstreamStatus = String(record.status)
      const nodeTerminalStatus =
        upstreamStatus === 'completed' && url
          ? 'completed'
          : upstreamStatus === 'completed'
            ? 'error'
            : upstreamStatus === 'failed' || upstreamStatus === 'error'
              ? 'error'
              : upstreamStatus
      const noOutputNotice =
        upstreamStatus === 'completed' && !url ? '音频生成完成但没有产物（缺少音频文件地址），请重试' : null
      const finishActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: {
              status: nodeTerminalStatus,
              url,
              generationRecordId: recordId,
              errorMessage: noOutputNotice ?? (nodeTerminalStatus === 'error' ? '音频生成未完成' : null),
              ...audioCreditPatch,
            },
          },
        },
      ]
      await this.persist(input.sessionId, finishActions)
      allActions.push(...finishActions)
      await this.notifyTerminalNow()
      return { url, status: String(nodeTerminalStatus), generationRecordId: recordId, actions: allActions, used: usedAudio }
    } catch (err) {
      if (err instanceof ForbiddenException || err instanceof NotFoundException) throw err
      const errorMessage = err instanceof Error ? err.message : '音频生成失败'
      const errorActions: CanvasAction[] = [
        {
          type: 'update_node',
          payload: {
            id: input.nodeId,
            data: { status: 'error', errorMessage },
          },
        },
      ]
      await this.persist(input.sessionId, errorActions)
      allActions.push(...errorActions)
      await this.notifyTerminalNow()
      return { status: 'error', actions: allActions }
    }
  }

  /**
   * Seed-Audio 1.5 **资产变换类**入口（P1：音频分轨 / 视频翻配，派生新节点）。
   *
   * 确认门：与 run_* 同一条 HITL 矩阵——`node_id` 指 **proposal_generation 已挂上并
   * 经用户确认的锚点节点**（`pending_confirm`）；`source_node_id` 指画布上已有的
   * audio（分轨）/ video（翻配）源资产。锚点在成功后落 `completed` + 结果摘要，
   * **真正的产物是派生出的新节点**（多轨音频 / 成品视频），不就地替换源节点。
   *
   * 非阻塞：上游同步接口最长 10 分钟级 ⇒ 本方法只做校验 + 状态转移 + 起 detached
   * worker 并立即返回 `{status:'generating'}`；终态由 worker 写画布 + 既有的
   * late-generation-notify 通报模型（record.scope 带 sessionId/nodeId）。
   */
  async startAudioTransform(input: {
    sessionId: string
    userId: string
    nodeId: string
    taskType: string
    sourceNodeId: string
    prompt?: string
    outputFormat?: string
    sampleRate?: number
    targetLanguage?: string
    glossary?: Array<{ source: string; target?: string }>
    customSubtitleUrl?: string
    dialogueEnhancement?: string
    loudnessMode?: string
    includeVideo?: boolean
  }): Promise<{ status: string; async: true; deduped?: boolean }> {
    const taskType = input.taskType
    if (taskType !== 'separate_audio' && taskType !== 'dubbing_video') {
      throw new BadRequestException('task_type 仅支持 separate_audio | dubbing_video')
    }
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const anchor = canvas.nodes.find((n) => n.id === input.nodeId)
    if (!anchor) throw new NotFoundException('节点不存在')
    if (anchor.data?.status === 'generating') {
      return { status: 'generating', async: true, deduped: true }
    }
    if (anchor.data?.status !== 'pending_confirm') {
      throw new BadRequestException(
        '分轨/翻配需要先 propose_generation 并等待用户确认（锚点节点须处于 pending_confirm）',
      )
    }
    if (String(anchor.type) !== 'audio') {
      throw new BadRequestException('分轨/翻配的确认锚点必须是 audio 节点（用于展示确认与结果摘要）')
    }
    const source = canvas.nodes.find((n) => n.id === input.sourceNodeId)
    if (!source) throw new NotFoundException('源资产节点不存在')
    const sourceUrl = typeof source.data?.url === 'string' ? source.data.url.trim() : ''
    if (!sourceUrl) {
      throw new BadRequestException('源资产节点没有可用 URL（请先生成或选用已有素材节点）')
    }
    if (taskType === 'separate_audio' && String(source.type) !== 'audio') {
      throw new BadRequestException('音频分轨的源节点必须是 audio 节点')
    }
    if (taskType === 'dubbing_video' && String(source.type) !== 'video') {
      throw new BadRequestException('视频翻配的源节点必须是 video 节点')
    }
    // 与用户态入口共用同一份校验/派生口径（audio-transform.launch.ts 纯函数）
    const plan = buildAudioTransformLaunch({
      taskType,
      prompt: input.prompt,
      anchorPrompt: typeof anchor.data?.prompt === 'string' ? anchor.data.prompt : undefined,
      targetLanguage: input.targetLanguage,
      glossary: input.glossary,
      customSubtitleUrl: input.customSubtitleUrl,
      dialogueEnhancement: input.dialogueEnhancement,
      loudnessMode: input.loudnessMode,
      includeVideo: input.includeVideo,
      outputFormat: input.outputFormat,
      sampleRate: input.sampleRate,
    })
    const audioModel =
      typeof anchor.data?.audioModel === 'string' && anchor.data.audioModel.trim()
        ? anchor.data.audioModel.trim()
        : undefined
    await this.persist(input.sessionId, [
      {
        type: 'update_node',
        payload: {
          id: anchor.id,
          data: {
            status: 'generating',
            generationStartedAt: new Date().toISOString(),
            errorMessage: null,
            audioTransform: {
              taskType: plan.taskType,
              sourceNodeId: input.sourceNodeId,
              ...(plan.targetLanguage ? { targetLanguage: plan.targetLanguage } : {}),
            },
          },
        },
      },
      // 源 → 锚点连线（与用户态入口同图结构；缺 id 按 e-source-target 幂等）
      { type: 'add_edge', payload: { source: input.sourceNodeId, target: anchor.id } },
    ])
    const workerInput = {
      sessionId: input.sessionId,
      userId: input.userId,
      anchorNodeId: anchor.id,
      sourceNodeId: input.sourceNodeId,
      sourceUrl,
      sourceTitle: typeof source.data?.title === 'string' ? source.data.title : input.sourceNodeId,
      taskType: plan.taskType,
      ...(audioModel ? { model: audioModel } : {}),
      ...(plan.prompt ? { prompt: plan.prompt } : {}),
      ...(plan.dubbingConfig ? { dubbingConfig: plan.dubbingConfig } : {}),
      ...(plan.include ? { include: plan.include } : {}),
      includeVideo: plan.includeVideo,
      ...(plan.outputFormat ? { outputFormat: plan.outputFormat } : {}),
      ...(plan.sampleRate !== undefined ? { sampleRate: plan.sampleRate } : {}),
    }
    void this.runAudioTransform(workerInput).catch((err) => {
      console.error(
        `[start-audio-transform][detached] 管线异常 sessionId=${input.sessionId} nodeId=${anchor.id}:`,
        err instanceof Error ? err.stack ?? err.message : err,
      )
    })
    return { status: 'generating', async: true }
  }

  /**
   * Seed-Audio 1.5 资产变换**用户态**入口（dock 点击即执行；不经 propose / pending_confirm）。
   *
   * 与 agent 路径 `startAudioTransform` 的差异：
   * - 不要求 `pending_confirm` 锚点：人类点击即确认，服务端在此新建任务锚点 audio 节点；
   * - 自动建边 源 → 锚点；worker 完成后继续建边 锚点 → 各派生节点（音轨 / 翻配成片 video）；
   * - 返回 `{ anchorNodeId, status: 'generating' }`（上游最长 10 分钟级，终态由 worker 写回）。
   *
   * 校验口径与 `startAudioTransform` 同源（`buildAudioTransformLaunch` 纯函数），不各写一份。
   */
  async startUserAudioTransform(input: {
    sessionId: string
    userId: string
    sourceNodeId: string
    taskType: string
    model?: string
    prompt?: string
    targetLanguage?: string
    glossary?: Array<{ source: string; target?: string }>
    customSubtitleUrl?: string
    dialogueEnhancement?: string
    loudnessMode?: string
    includeVideo?: boolean
    outputFormat?: string
    sampleRate?: number
  }): Promise<{ anchorNodeId: string; status: 'generating' }> {
    const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
    const source = canvas.nodes.find((n) => n.id === input.sourceNodeId)
    if (!source) throw new NotFoundException('源资产节点不存在')
    const sourceUrl = typeof source.data?.url === 'string' ? source.data.url.trim() : ''
    if (!sourceUrl) {
      throw new BadRequestException('源资产节点没有可用 URL（请先生成或选用已有素材节点）')
    }
    if (input.taskType === 'separate_audio' && String(source.type) !== 'audio') {
      throw new BadRequestException('音频分轨的源节点必须是 audio 节点')
    }
    if (input.taskType === 'dubbing_video' && String(source.type) !== 'video') {
      throw new BadRequestException('视频翻配的源节点必须是 video 节点')
    }
    const plan = buildAudioTransformLaunch({
      taskType: input.taskType,
      prompt: input.prompt,
      targetLanguage: input.targetLanguage,
      glossary: input.glossary,
      customSubtitleUrl: input.customSubtitleUrl,
      dialogueEnhancement: input.dialogueEnhancement,
      loudnessMode: input.loudnessMode,
      includeVideo: input.includeVideo,
      outputFormat: input.outputFormat,
      sampleRate: input.sampleRate,
    })
    const sourcePos =
      source.position && typeof source.position === 'object'
        ? { x: Number(source.position.x) || 80, y: Number(source.position.y) || 80 }
        : { x: 80, y: 80 }
    const sourceTitle =
      (typeof source.data?.title === 'string' && source.data.title.trim()) ||
      (typeof source.data?.label === 'string' && source.data.label.trim()) ||
      input.sourceNodeId
    const title =
      plan.taskType === 'separate_audio'
        ? `音频分轨 · ${sourceTitle}`
        : `视频翻配 · ${sourceTitle} → ${seedAudioDubbingLanguageLabel(plan.targetLanguage ?? '')}`
    const audioModel = (input.model ?? '').trim() || 'doubao-seed-audio-1-5'
    const anchorNodeId = nextNodeId('audio')
    await this.persist(input.sessionId, [
      {
        type: 'add_node',
        payload: {
          id: anchorNodeId,
          nodeType: 'audio' as NodeType,
          position: { x: sourcePos.x + 360, y: sourcePos.y },
          data: {
            title: title.slice(0, 64),
            status: 'generating',
            audioKind: 'design',
            audioModel,
            audioTaskType: plan.taskType,
            audioTransform: {
              taskType: plan.taskType,
              sourceNodeId: input.sourceNodeId,
              ...(plan.targetLanguage ? { targetLanguage: plan.targetLanguage } : {}),
            },
            ...(plan.prompt ? { prompt: plan.prompt } : {}),
            generationStartedAt: new Date().toISOString(),
          },
        },
      },
      { type: 'add_edge', payload: { source: input.sourceNodeId, target: anchorNodeId } },
    ])
    const workerInput = {
      sessionId: input.sessionId,
      userId: input.userId,
      anchorNodeId,
      sourceNodeId: input.sourceNodeId,
      sourceUrl,
      sourceTitle,
      taskType: plan.taskType,
      model: audioModel,
      ...(plan.prompt ? { prompt: plan.prompt } : {}),
      ...(plan.dubbingConfig ? { dubbingConfig: plan.dubbingConfig } : {}),
      ...(plan.include ? { include: plan.include } : {}),
      includeVideo: plan.includeVideo,
      ...(plan.outputFormat ? { outputFormat: plan.outputFormat } : {}),
      ...(plan.sampleRate !== undefined ? { sampleRate: plan.sampleRate } : {}),
    }
    void this.runAudioTransform(workerInput).catch((err) => {
      console.error(
        `[start-audio-transform][detached][user] 管线异常 sessionId=${input.sessionId} nodeId=${anchorNodeId}:`,
        err instanceof Error ? err.stack ?? err.message : err,
      )
    })
    return { anchorNodeId, status: 'generating' }
  }

  /**
   * 资产变换 worker（detached）：调 studio 扣费/记录/转存 → 画布落**派生新节点**
   * → 锚点终态投影 → 直发终态通报（模型在后续通知里获知结果）。
   * 失败：studio 已退款并落 failed 记录；此处把消息投影到锚点 error 并保留可判读文案。
   */
  private async runAudioTransform(input: {
    sessionId: string
    userId: string
    anchorNodeId: string
    sourceNodeId: string
    sourceUrl: string
    sourceTitle: string
    taskType: 'separate_audio' | 'dubbing_video'
    model?: string
    prompt?: string
    dubbingConfig?: SeedAudioDubbingConfig
    include?: string[]
    /** 翻配是否派生 成片 video 节点；缺省 true（与 include 里的 video_url 同源）。 */
    includeVideo?: boolean
    outputFormat?: string
    sampleRate?: number
  }): Promise<void> {
    try {
      const result = await this.studio.generateSeedAudioTransform({
        userId: input.userId,
        taskType: input.taskType,
        ...(input.model ? { model: input.model } : {}),
        ...(input.prompt ? { prompt: input.prompt } : {}),
        sourceUrl: input.sourceUrl,
        ...(input.dubbingConfig ? { dubbingConfig: input.dubbingConfig } : {}),
        ...(input.include?.length ? { include: input.include } : {}),
        ...(input.outputFormat ? { outputFormat: input.outputFormat } : {}),
        ...(input.sampleRate !== undefined ? { sampleRate: input.sampleRate } : {}),
        scope: { sessionId: input.sessionId, nodeId: input.anchorNodeId },
      })
      const { canvas } = await this.loadOwnedSession(input.sessionId, input.userId)
      const anchor = canvas.nodes.find((n) => n.id === input.anchorNodeId)
      const anchorPos =
        anchor && typeof anchor.position === 'object' && anchor.position
          ? { x: Number(anchor.position.x) || 80, y: Number(anchor.position.y) || 80 }
          : { x: 80, y: 80 }
      const actions: CanvasAction[] = []
      const derivedNodeIds: string[] = []
      const base = anchorPos.x + 360
      for (let i = 0; i < result.tracks.length; i++) {
        const track = result.tracks[i]
        const nodeId = nextNodeId('audio')
        derivedNodeIds.push(nodeId)
        actions.push({
          type: 'add_node',
          payload: {
            id: nodeId,
            nodeType: 'audio' as NodeType,
            position: { x: base, y: anchorPos.y + i * 180 },
            data: {
              title:
                input.taskType === 'separate_audio'
                  ? `分轨 ${track.index}${track.type ? ` · ${track.type}` : ''}`
                  : `翻配音轨${track.type ? ` · ${track.type}` : ''}`,
              url: track.url,
              status: 'completed',
              audioKind: 'design',
              audioTaskType: input.taskType,
              transformRecordId: result.recordId,
              transformSourceNodeId: input.sourceNodeId,
              transformAnchorNodeId: input.anchorNodeId,
              trackIndex: track.index,
              ...(track.type ? { trackType: track.type } : {}),
              ...(track.description ? { trackDescription: track.description } : {}),
            },
          },
        })
      }
      let videoNodeId: string | undefined
      if (input.taskType === 'dubbing_video' && input.includeVideo !== false && result.videoUrl) {
        videoNodeId = nextNodeId('video')
        derivedNodeIds.push(videoNodeId)
        actions.push({
          type: 'add_node',
          payload: {
            id: videoNodeId,
            nodeType: 'video' as NodeType,
            position: { x: base, y: anchorPos.y + result.tracks.length * 180 + 40 },
            data: {
              title: `翻配成片 · ${input.sourceTitle}`.slice(0, 64),
              url: result.videoUrl,
              status: 'completed',
              transformRecordId: result.recordId,
              transformSourceNodeId: input.sourceNodeId,
              transformAnchorNodeId: input.anchorNodeId,
              seedAudioTaskType: input.taskType,
              ...(result.subtitles[0]?.url ? { subtitlesUrl: result.subtitles[0].url } : {}),
              ...(result.subtitlesSource[0]?.url ? { subtitlesSourceUrl: result.subtitlesSource[0].url } : {}),
            },
          },
        })
      }
      // 锚点 → 每个派生节点连线（翻配成片 / 各音轨），与源→锚点边构成 source→anchor→derived
      for (const derivedId of derivedNodeIds) {
        actions.push({
          type: 'add_edge',
          payload: { source: input.anchorNodeId, target: derivedId },
        })
      }
      const mainUrl =
        (input.includeVideo !== false ? result.videoUrl : undefined) ?? result.tracks[0]?.url
      actions.push({
        type: 'update_node',
        payload: {
          id: input.anchorNodeId,
          data: {
            status: 'completed',
            url: result.tracks[0]?.url ?? result.videoUrl ?? null,
            errorMessage: null,
            generationRecordId: result.recordId,
            seedAudioTransform: {
              taskType: input.taskType,
              recordId: result.recordId,
              sourceNodeId: input.sourceNodeId,
              tracks: result.tracks,
              subtitles: result.subtitles,
              subtitlesSource: result.subtitlesSource,
              ...(result.videoUrl ? { videoUrl: result.videoUrl } : {}),
              usage: result.usage,
              derivedNodeIds,
              ...(videoNodeId ? { videoNodeId } : {}),
              ...(mainUrl ? { mainUrl } : {}),
            },
          },
        },
      })
      await this.persist(input.sessionId, actions)
      await this.notifyTerminalNow()
    } catch (err) {
      console.error(
        `[start-audio-transform] 失败 sessionId=${input.sessionId} nodeId=${input.anchorNodeId}:`,
        err instanceof Error ? err.message : err,
      )
      const message =
        err instanceof BadRequestException || err instanceof Error
          ? err instanceof BadRequestException && typeof err.message === 'string'
            ? err.message
            : err.message || '分轨/翻配失败'
          : '分轨/翻配失败'
      try {
        await this.persist(input.sessionId, [
          {
            type: 'update_node',
            payload: {
              id: input.anchorNodeId,
              data: { status: 'error', errorMessage: message },
            },
          },
        ])
        await this.notifyTerminalNow()
      } catch (e) {
        console.error('[start-audio-transform] 失败态投影异常:', e instanceof Error ? e.message : e)
      }
    }
  }

  async getGenerationStatus(input: {
    sessionId: string
    nodeId: string
  }): Promise<{
    status: string
    url?: string
    generationRecordId?: string
    materialId?: string
    recordKind?: 'studio' | 'material'
  }> {
    const node = await this.getNode(input)
    const status = nodeStatus(node)
    const url = typeof node.data?.url === 'string' && node.data.url ? node.data.url : undefined
    const generationRecordId = this.generationRecordIdFromNode(node)
    const materialId = this.materialIdFromNode(node)
    // ⭐ 时间线草稿的渲染是独立 GenerationRecord，渲染期间草稿保持 pending_confirm；
    // 联动在途渲染记录，让「等待用户确认」与「后台渲染中」在状态面上可区分。
    if (node.data?.timeline && node.data?.proposalKind === 'video_timeline_render') {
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
          status: inFlight.status,
          generationRecordId: inFlight.id,
          materialId,
          recordKind: undefined,
        }
      }
    }
    const recordKind = generationRecordId ? 'studio' : materialId ? 'material' : undefined
    return {
      status,
      url,
      generationRecordId,
      materialId,
      recordKind,
    }
  }

  private generationRecordIdFromNode(node: CanvasNode): string | undefined {
    const id = node.data?.generationRecordId
    return typeof id === 'string' && id.trim() ? id.trim() : undefined
  }

  /** 宽松 parse 生成记录 metadata（坏 JSON/非对象回退空对象，fail-soft 与 persist 同纪律）。 */
  private parseRecordMetadata(raw: string | null | undefined): Record<string, unknown> {
    if (!raw) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
    } catch {
      return {}
    }
  }

  private materialIdFromNode(node: CanvasNode): string | undefined {
    const id = node.data?.materialId
    return typeof id === 'string' && id.trim() ? id.trim() : undefined
  }

  private async resolveGenerationRecord(input: {
    sessionId: string
    userId: string
    generationRecordId?: string
    nodeId?: string
  }): Promise<{ recordId: string; recordKind: 'studio' | 'material'; nodeId?: string }> {
    const direct = input.generationRecordId?.trim()
    if (direct) {
      try {
        await this.studio.getGeneration(input.userId, direct)
        return { recordId: direct, recordKind: 'studio', nodeId: input.nodeId }
      } catch {
        const material = await this.prisma.material.findFirst({
          where: { id: direct, shot: { session: { userId: input.userId } } },
        })
        if (material) {
          return { recordId: direct, recordKind: 'material', nodeId: input.nodeId }
        }
        throw new NotFoundException('生成记录不存在')
      }
    }
    if (!input.nodeId) {
      throw new BadRequestException('需要提供 generationRecordId 或 nodeId')
    }
    const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
    const studioId = this.generationRecordIdFromNode(node)
    if (studioId) {
      return { recordId: studioId, recordKind: 'studio', nodeId: input.nodeId }
    }
    const materialId = this.materialIdFromNode(node)
    if (materialId) {
      return { recordId: materialId, recordKind: 'material', nodeId: input.nodeId }
    }
    throw new NotFoundException('节点无关联的生成记录')
  }

  async getGenerationDiagnostic(input: {
    sessionId: string
    userId: string
    generationRecordId?: string
    nodeId?: string
  }) {
    const { recordId, recordKind } = await this.resolveGenerationRecord(input)
    if (recordKind === 'material') {
      return this.material.getMaterialDiagnostic(input.userId, recordId)
    }
    return this.studio.getGenerationDiagnostic(input.userId, recordId)
  }

  async cancelGeneration(input: {
    sessionId: string
    userId: string
    generationRecordId?: string
    nodeId?: string
  }): Promise<{
    status: string
    generationRecordId: string
    recordKind: 'studio' | 'material'
    actions: CanvasAction[]
  }> {
    const { recordId, recordKind, nodeId } = await this.resolveGenerationRecord(input)
    const settled =
      recordKind === 'material'
        ? await this.material.cancelGeneration(input.userId, recordId)
        : await this.studio.cancelGeneration(input.userId, recordId)
    const actions: CanvasAction[] = []
    if (nodeId) {
      // 取消投影契约（规格 2026-11-04-generation-terminal-projection §5.1/§5.4）：
      // 取消是一等语义——errorCode 承载 cancelled，文案由退分事实组装，
      // 不再裸写「已取消」两字（此前前端靠字符串嗅探识别取消，被轮询写者
      // 「生成失败，N 积分已返回」击穿 → 刷屏）。
      const meta = this.parseRecordMetadata(settled?.metadata)
      const refundedPoints =
        typeof meta.refundedPoints === 'number' && meta.refundedPoints > 0
          ? meta.refundedPoints
          : undefined
      const errorMessage = refundedPoints
        ? `已取消，${refundedPoints} 积分已返回`
        : '已取消'
      actions.push({
        type: 'update_node',
        payload: {
          id: nodeId,
          data: {
            status: 'error',
            errorCode: 'cancelled',
            errorMessage,
            ...(recordKind === 'studio' ? { generationRecordId: recordId } : {}),
          },
        },
      })
      await this.persist(input.sessionId, actions)
      await this.notifyTerminalNow()
    }
    return {
      status: 'cancelled',
      generationRecordId: recordId,
      recordKind,
      actions,
    }
  }

  async confirmPlatformFallback(input: {
    sessionId: string
    userId: string
    generationRecordId?: string
    nodeId?: string
  }): Promise<{
    status: string
    generationRecordId: string
    recordKind: 'studio' | 'material'
    url?: string
    actions: CanvasAction[]
  }> {
    const { recordId, recordKind, nodeId } = await this.resolveGenerationRecord(input)
    const record =
      recordKind === 'material'
        ? await this.material.confirmPlatformFallback(input.userId, recordId)
        : await this.studio.confirmPlatformFallback(input.userId, recordId)
    const actions: CanvasAction[] = []
    const url = typeof record.url === 'string' && record.url ? record.url : undefined
    if (nodeId) {
      const patch: Record<string, unknown> = {
        status: record.status === 'completed' ? 'completed' : record.status,
      }
      if (recordKind === 'studio') patch.generationRecordId = recordId
      if (recordKind === 'material') patch.materialId = recordId
      if (url) patch.url = url
      if (record.status === 'failed') {
        patch.errorMessage = '平台回退失败'
      }
      actions.push({
        type: 'update_node',
        payload: { id: nodeId, data: patch },
      })
      await this.persist(input.sessionId, actions)
    }
    return {
      status: record.status,
      generationRecordId: recordId,
      recordKind,
      url,
      actions,
    }
  }

  async cancelPlatformFallback(input: {
    sessionId: string
    userId: string
    generationRecordId?: string
    nodeId?: string
  }): Promise<{
    status: string
    generationRecordId: string
    recordKind: 'studio' | 'material'
    actions: CanvasAction[]
  }> {
    const { recordId, recordKind, nodeId } = await this.resolveGenerationRecord(input)
    if (recordKind === 'material') {
      await this.material.cancelPlatformFallback(input.userId, recordId)
    } else {
      await this.studio.cancelPlatformFallback(input.userId, recordId)
    }
    const actions: CanvasAction[] = []
    if (nodeId) {
      actions.push({
        type: 'update_node',
        payload: {
          id: nodeId,
          data: { status: 'error', errorMessage: '已拒绝平台回退' },
        },
      })
      await this.persist(input.sessionId, actions)
    }
    return { status: 'failed', generationRecordId: recordId, recordKind, actions }
  }

  async listGenerationTasks(input: {
    sessionId: string
    userId: string
    type?: string
  }): Promise<{
    tasks: Array<{
      id: string
      type: string
      status: string
      prompt: string
      url?: string | null
      nodeId?: string | null
      sessionId?: string | null
      createdAt: Date
    }>
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const rows = await this.studio.listGenerations(input.userId, input.type, input.sessionId)
    return {
      tasks: rows.map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        prompt: row.prompt,
        url: row.url,
        nodeId: row.nodeId,
        sessionId: row.sessionId,
        createdAt: row.createdAt,
      })),
    }
  }

  async listUserAssets(input: { userId: string }): Promise<{
    items: Array<{
      id: string
      url: string
      label: string
      kind: string
      sourceNodeId?: string | null
      createdAt: Date
    }>
  }> {
    const items = await this.prisma.userAsset.findMany({
      where: { userId: input.userId },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })
    return { items }
  }

  async listPublicAssets(input?: {
    kind?: 'image' | 'video' | 'audio'
    search?: string
  }): Promise<{ items: typeof PUBLIC_ASSETS }> {
    let items = PUBLIC_ASSETS
    if (input?.kind) {
      items = items.filter((item) => item.kind === input.kind)
    }
    if (input?.search) {
      const q = input.search.toLowerCase()
      items = items.filter((item) => item.label.toLowerCase().includes(q))
    }
    return { items }
  }

  async saveNodeToAssetLibrary(input: {
    sessionId: string
    userId: string
    nodeId: string
    label?: string
  }): Promise<{ assetId: string; url: string; kind: string }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
    const kind = assetKindFromNodeType(String(node.type ?? ''))
    const url = String(node.data?.url ?? '').trim()
    if (!kind || !url) {
      throw new BadRequestException('节点缺少可保存的媒体 URL')
    }

    const result = await this.persistRemote.persistRemote({
      userId: input.userId,
      url,
      kind,
      label: input.label?.trim() || nodeTitle(node) || node.id,
      sessionId: input.sessionId,
      sourceNodeId: node.id,
      replaceNodeUrl: false,
    })
    return { assetId: result.assetId, url: result.persistedUrl, kind }
  }

  async introduceNodesToAgent(input: {
    sessionId: string
    userId: string
    nodeIds: string[]
  }): Promise<{
    attachments: SidebarAttachment[]
    skipped: string[]
    canvasCommands: Array<{ type: string; attachments: SidebarAttachment[] }>
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const attachments: SidebarAttachment[] = []
    const skipped: string[] = []
    for (const nodeId of input.nodeIds) {
      try {
        const node = await this.getNode({ sessionId: input.sessionId, nodeId })
        const att = nodeToAgentAttachment(node)
        if (att) attachments.push(att)
        else skipped.push(nodeId)
      } catch {
        skipped.push(nodeId)
      }
    }
    const canvasCommands =
      attachments.length > 0
        ? [{ type: 'introduce_nodes', attachments }]
        : []
    return { attachments, skipped, canvasCommands }
  }

  async applyAssetToNode(input: {
    sessionId: string
    userId: string
    nodeId: string
    assetId: string
    source: 'user' | 'public'
  }): Promise<{ actions: CanvasAction[]; canvasCommands: Array<{ type: string; nodeId: string }> }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    let url = ''
    let label = ''
    let kind: 'image' | 'video' | 'audio' | null = null
    if (input.source === 'user') {
      const asset = await this.prisma.userAsset.findFirst({
        where: { id: input.assetId, userId: input.userId },
      })
      if (!asset) throw new NotFoundException('资产不存在')
      url = asset.url
      label = asset.label
      kind = asset.kind as 'image' | 'video' | 'audio'
    } else {
      const asset = PUBLIC_ASSETS.find((item) => item.id === input.assetId)
      if (!asset) throw new NotFoundException('公共资产不存在')
      url = asset.url
      label = asset.label
      kind = asset.kind
    }
    const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
    const nodeKind = assetKindFromNodeType(String(node.type ?? ''))
    if (!nodeKind || nodeKind !== kind) {
      throw new BadRequestException('资产类型与节点类型不匹配')
    }
    const actions: CanvasAction[] = [
      {
        type: 'update_node',
        payload: {
          id: input.nodeId,
          data: {
            url,
            status: 'completed',
            label: label || nodeTitle(node),
            // P1：assetId 已在上方由 userAsset.findFirst / PUBLIC_ASSETS 查证；
            // 这是唯一服务端写入点，模型自报的同名键已被 stripServerOwnedAssetFields 剥除。
            assetId: input.assetId,
          },
        },
      },
    ]
    await this.persist(input.sessionId, actions, true) // P1：assetId 来自上方 findFirst / PUBLIC_ASSETS 查证
    return {
      actions,
      canvasCommands: [{ type: 'focus_node', nodeId: input.nodeId }],
    }
  }

  /**
   * 打组（2026-10-20 侧车化）：分组不再是节点，落 `canvasData.groups`。
   * 资格：≥2 个未分组节点；子节点保持绝对坐标不变。
   */
  async groupNodes(input: {
    sessionId: string
    userId: string
    nodeIds: string[]
    title?: string
  }): Promise<{ groupId: string; childIds: string[]; actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const before = canvas.nodes as LayoutNode[]
    const result = createGroupFromSelection(canvas.groups ?? [], before, input.nodeIds, input.title)
    if (!result) throw new BadRequestException('至少需要 2 个未分组节点才能打组')
    await this.persistCanvasGroups(input.sessionId, result.groups)
    return { groupId: result.group.id, childIds: result.group.childIds, actions: [] }
  }

  /** 解组：只移除分组框，子节点保持原坐标。 */
  async ungroupNode(input: {
    sessionId: string
    userId: string
    groupId: string
  }): Promise<{ childIds: string[]; actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const target = (canvas.groups ?? []).find((g) => g.id === input.groupId)
    if (!target) throw new NotFoundException('分组不存在')
    await this.persistCanvasGroups(input.sessionId, ungroupById(canvas.groups ?? [], input.groupId))
    return { childIds: [...target.childIds], actions: [] }
  }

  /**
   * 分组背景色（null = 复位默认中性）。
   *
   * 2026-10-21 加色键白名单（Agent 分组工具落地）：此前 `colorKey` 是**无校验的
   * 自由字符串**，任何值都能写进 `canvasData.groups`，失败发生在很远的渲染层且
   * 静默（前端 `normalizeGroupColorKey` 落 neutral ⇒ 用户读成「设了没反应」，
   * 服务端毫无拒绝）。白名单 SSOT = `packages/shared/src/canvasGroup.ts`。
   *
   * ⛔ 这里是**写入口**，所以非法值必须在这里拒（400），不能在前端兜底。
   */
  async setGroupColor(input: {
    sessionId: string
    userId: string
    groupId: string
    colorKey: string | null
  }): Promise<{ actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    // 空串按 null 处理（前端复位口径）；其余非法键直接 400。
    const raw = input.colorKey === '' ? null : input.colorKey
    const colorKey = raw === null ? null : parseGroupColorKey(raw)
    if (raw !== null && colorKey === null) {
      throw new BadRequestException(
        `非法的分组色键「${raw}」，可用值：${GROUP_COLOR_KEYS.join(' / ')}（null = 复位默认色）`,
      )
    }
    const { canvas } = await this.loadSession(input.sessionId)
    const groups = canvas.groups ?? []
    if (!groups.some((g) => g.id === input.groupId)) throw new NotFoundException('分组不存在')
    const next = groups.map((g) =>
      g.id === input.groupId ? { ...g, colorKey: colorKey ?? undefined } : g,
    )
    await this.persistCanvasGroups(input.sessionId, next)
    return { actions: [] }
  }

  async getCanvasLayout(input: { sessionId: string }): Promise<{
    nodes: Array<{
      id: string
      type: string
      title: string
      status: string
      position: { x: number; y: number }
      absolutePosition: { x: number; y: number }
      size: { w: number; h: number }
      parentNode?: string
    }>
    groups: Array<{ id: string; title: string; childIds: string[] }>
    edges: Array<{ id: string; source: string; target: string }>
  }> {
    const { canvas } = await this.loadSession(input.sessionId)
    const layoutNodes = canvas.nodes as LayoutNode[]
    const nodes = layoutNodes.map((node) => {
      const { w, h } = getNodeSize(node)
      return {
        id: node.id,
        type: String(node.type ?? ''),
        title: nodeTitle(node),
        status: nodeStatus(node),
        position: node.position,
        absolutePosition: getAbsolutePosition(node, layoutNodes),
        size: { w, h },
        ...(node.parentNode ? { parentNode: node.parentNode } : {}),
      }
    })
    return {
      nodes,
      groups: summarizeGroups(syncGroupsToChildren(canvas.groups ?? [], layoutNodes)),
      edges: canvas.edges.map((e) => ({ id: e.id, source: e.source, target: e.target })),
    }
  }

  /**
   * D-1：资产契约快照（pi-runtime acceptance 判据输入，fix round 1 裁决口径）。只读，零写路径。
   * 判据全部来自服务端结构化字段，禁采信模型自报（#815）。派生口径：
   * - registeredIds：canvasData 全部节点 data.assetId（经 parseAssetNodeData 解析；data 缺失
   *   或无 assetId 的存量节点不计入）。⚠️ 真实节点 data 混有 prompt/title 等业务键，strict
   *   zod 必然 ok:false（computeNodeContentHash 同款现实）⇒ 解析失败时降级为 L1 同款直接
   *   字段读取，仅当 assetId 字段存在且为非空字符串时登记；data 非对象 / assetId、derivedFrom
   *   字段类型垃圾 ⇒ skippedNodes 计数（口径见各分支注释）。
   * - referencedIds：全部 Shot.pinnedAssetId（非空）∪ 全部节点 data.derivedFrom（去重）。
   *   只做结构化字段，不做文本级引用提取（D-1 局限，limitations 透出）。
   * - authorities：session 全部 Material（经 Shot 关联），metadata 经 parseMaterialMeta；
   *   每条输出 {dimension, materialId, accepted, pinned}：
   *     · accepted = Material.status === 'completed' —— MaterialStatus 闭集为
   *       idle|generating|completed|failed|fallback_pending（@lnkpi/shared index.ts），
   *       'completed' 是唯一的生产终态成功值（createFromAgent 缺省、生成成功回调落
   *       'completed'；failed/fallback_pending/error 非验收态，见 material.service.ts）。
   *     · pinned = 元数据中的新版字符串钉版标识存在，且其值在该素材 metadata
   *       referenceImages/image 所引用的唯一 image 节点自身 imageVersions[].id 内
   *       （按节点逐个查证；无法解析引用节点或引用到多个节点 ⇒ fail-closed，历史整数位不满足）。
   *   metadata 解析失败的素材跳过（不产生 authority，裁决口径「未解析 metadata 跳过」）。
   * - durationRows：全部 Shot 输出 {shotId, durationMs}；dialogueChars 无结构化源 ⇒ 缺省
   *   不造数（client 组装边界把缺 dialogueChars 归 missing ⇒ durationBudget oracle
   *   reject + missingDuration 证据——诚实的 fail-closed，dialogue 源留 follow-up）。
   * 响应缺字段时 client 端 fetchAssetContractInput 转 ok:false ⇒ fail-open，契约不变。
   */
  async getAssetContractSnapshot(input: { sessionId: string }) {
    const session = await this.prisma.session.findUnique({ where: { id: input.sessionId } })
    if (!session) throw new NotFoundException('会话不存在')
    const canvas = parseCanvas(session.canvasData)
    // 每条 image 节点各存一份版本 id 域：钉版查证必须按素材引用节点定位，禁用会话全集。
    const versionNodes: Array<{ nodeId: string; versionIds: Set<string>; urls: Set<string>; pinnedVersionId?: string }> = []
    for (const node of canvas.nodes) {
      if (node.type !== 'image') continue
      const data = (node as { data?: unknown }).data
      if (data === null || typeof data !== 'object' || Array.isArray(data)) continue
      const rec = data as Record<string, unknown>
      const versions = rec.imageVersions
      if (!Array.isArray(versions)) continue
      const versionIds = new Set<string>()
      const urls = new Set<string>()
      for (const version of versions) {
        if (version === null || typeof version !== 'object') continue
        const entry = version as { id?: unknown; url?: unknown }
        if (typeof entry.id === 'string' && entry.id.length > 0) versionIds.add(entry.id)
        if (typeof entry.url === 'string' && entry.url.length > 0) urls.add(entry.url)
      }
      if (typeof rec.url === 'string' && rec.url.length > 0) urls.add(rec.url)
      // 钉版事实源（spec 2026-12-06-pin-truth-source-reanchor）：节点 data.pinnedVersionId，
      // 写者唯一=PinVersionProjectionService（用户确认事实，禁模型自报）。
      const pinnedVersionId = typeof rec.pinnedVersionId === 'string' && rec.pinnedVersionId.length > 0
        ? rec.pinnedVersionId
        : undefined
      if (versionIds.size > 0) versionNodes.push({ nodeId: node.id, versionIds, urls, pinnedVersionId })
    }
    // parseMaterialMeta 只保留 authority；引用 URL 必须从原始 metadata 直接读取。
    const referencedUrls = (raw: string | null): string[] => {
      if (raw === null) return []
      let parsed: unknown
      try { parsed = JSON.parse(raw) } catch { return [] }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
      const rec = parsed as Record<string, unknown>
      const urls: string[] = []
      if (Array.isArray(rec.referenceImages)) {
        for (const ref of rec.referenceImages) {
          if (typeof ref === 'string' && ref.length > 0) urls.push(ref)
        }
      }
      if (typeof rec.image === 'string' && rec.image.length > 0) urls.push(rec.image)
      return urls
    }
    const shots = await this.prisma.shot.findMany({
      where: { sessionId: input.sessionId },
      select: {
        id: true,
        durationMs: true,
        pinnedAssetId: true,
        materials: { select: { id: true, status: true, metadata: true } },
      },
    })
    const registeredIds: string[] = []
    const derivedFromIds: string[] = []
    let skippedNodes = 0
    for (const node of canvas.nodes) {
      const data = (node as { data?: unknown }).data
      // 存量节点多数无 data 字段：不算「解析失败」，静默不计入
      if (data === null || data === undefined) continue
      const parsed = parseAssetNodeData(data)
      if (parsed.ok) {
        if (parsed.value.assetId !== undefined) registeredIds.push(parsed.value.assetId)
        if (parsed.value.derivedFrom !== undefined) derivedFromIds.push(parsed.value.derivedFrom)
        continue
      }
      // 严格解析失败（真实常态：data 混业务键）⇒ L1 computeNodeContentHash 同款直接字段读取
      if (typeof data !== 'object' || Array.isArray(data)) {
        skippedNodes++ // data 非对象 ⇒ 不可解析
        continue
      }
      const rec = data as Record<string, unknown>
      const assetId = rec.assetId
      if (assetId !== undefined && (typeof assetId !== 'string' || assetId.length === 0)) {
        skippedNodes++ // assetId 字段类型垃圾 ⇒ 不可采信
        continue
      }
      if (assetId !== undefined) registeredIds.push(assetId)
      const derivedFrom = rec.derivedFrom
      if (derivedFrom !== undefined && (typeof derivedFrom !== 'string' || derivedFrom.length === 0)) {
        skippedNodes++ // derivedFrom 字段类型垃圾 ⇒ 不可采信
        continue
      }
      if (derivedFrom !== undefined) derivedFromIds.push(derivedFrom)
    }
    const authorities: Array<{
      dimension: string
      materialId: string
      accepted: boolean
      pinned: boolean
    }> = []
    for (const shot of shots) {
      for (const material of shot.materials) {
        const meta = parseMaterialMeta(material.metadata)
        if (!meta.ok) continue // 未解析 metadata ⇒ 跳过该素材（不产生 authority）
        const refs = new Set(referencedUrls(material.metadata))
        const matchedNodes = refs.size === 0
          ? []
          : versionNodes.filter((node) => [...node.urls].some((url) => refs.has(url)))
        // 引用节点不唯一 / 无法解析 ⇒ 不给钉版背书（防跨节点误判）
        const pinnedDomain = matchedNodes.length === 1 ? matchedNodes[0].versionIds : new Set<string>()
        for (const [dimension, entry] of Object.entries(meta.value.authority ?? {})) {
          authorities.push({
            dimension,
            materialId: material.id,
            accepted: material.status === 'completed',
            pinned: entry.pinnedVersionId !== undefined && pinnedDomain.has(entry.pinnedVersionId),
          })
        }
      }
    }
    const durationRows = shots.map((shot) => ({
      shotId: shot.id,
      ...(shot.durationMs !== null ? { durationMs: shot.durationMs } : {}),
    }))
    // 钉版事实源重锚（spec 2026-12-06-pin-truth-source-reanchor §3）：活数据面推导。
    // generationRecord(type=video).metadata.referenceImages × 节点版本链锚定；
    // dimension=引用图片节点 id（行唯一性=引用关系，oracle 同维度唯一约束天然满足）；
    // materialId 字段=最近一次 completed 生成记录 id（引用关系标识，runtime 仅校验字符串形状）。
    const videoRecords = await this.prisma.generationRecord.findMany({
      where: { sessionId: input.sessionId, type: 'video' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, metadata: true },
    })
    // URL → 唯一归属节点：同一 URL 命中多个节点版本链 ⇒ 跨节点歧义，不给钉版背书（防跨节点误判）。
    type VersionNodeOwner = { nodeId: string; versionIds: Set<string>; pinnedVersionId?: string }
    const urlOwner = new Map<string, VersionNodeOwner | null>()
    const ownerByNodeId = new Map<string, VersionNodeOwner>()
    for (const vn of versionNodes) {
      const owner: VersionNodeOwner = { nodeId: vn.nodeId, versionIds: vn.versionIds, pinnedVersionId: vn.pinnedVersionId }
      ownerByNodeId.set(vn.nodeId, owner)
      for (const url of vn.urls) {
        const existing = urlOwner.get(url)
        if (existing === undefined) urlOwner.set(url, owner)
        else if (existing !== null && existing.nodeId !== vn.nodeId) urlOwner.set(url, null)
      }
    }
    // 每个被视频生成记录引用的节点一行；accepted=∃completed 记录（唯一生产终态成功值）；
    // materialId=最近 completed（desc 序首条 completed 即最近），无 completed 时取最近一条且 accepted=false（诚实未验收）。
    const latestByNode = new Map<string, { recordId: string; accepted: boolean }>()
    for (const record of videoRecords) {
      const refs = referencedUrls(record.metadata)
      const owners = new Set<VersionNodeOwner>()
      for (const url of refs) {
        const owner = urlOwner.get(url)
        if (owner) owners.add(owner) // null（歧义）⇒ 跳过
      }
      for (const owner of owners) {
        const existing = latestByNode.get(owner.nodeId)
        if (record.status === 'completed') {
          if (!existing || !existing.accepted) latestByNode.set(owner.nodeId, { recordId: record.id, accepted: true })
        } else if (!existing) {
          latestByNode.set(owner.nodeId, { recordId: record.id, accepted: false })
        }
      }
    }
    for (const [nodeId, latest] of latestByNode) {
      const owner = ownerByNodeId.get(nodeId)
      if (!owner) continue
      authorities.push({
        dimension: nodeId,
        materialId: latest.recordId,
        accepted: latest.accepted,
        pinned: typeof owner.pinnedVersionId === 'string'
          && owner.pinnedVersionId.length > 0
          && owner.versionIds.has(owner.pinnedVersionId),
      })
    }
    const pinnedIds = shots
      .map((s) => s.pinnedAssetId)
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
    return {
      registeredIds,
      referencedIds: [...new Set([...pinnedIds, ...derivedFromIds])],
      authorities,
      durationRows,
      skippedNodes,
      limitations: ['text-references-not-derived'],
    }
  }

  async duplicateNode(input: {
    sessionId: string
    userId: string
    nodeId?: string
    nodeIds?: string[]
    includeUpstream?: boolean
    offset?: { x: number; y: number }
  }): Promise<{
    nodeId: string
    nodeIds: string[]
    actions: CanvasAction[]
    canvasCommands: Array<{ type: string; nodeId: string }>
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)

    const seeds = input.nodeIds?.length ? input.nodeIds : input.nodeId ? [input.nodeId] : []
    if (!seeds.length) throw new BadRequestException('nodeId or nodeIds required')

    const edgeMode = input.includeUpstream ? 'upstream' : 'none'
    const nodes = canvas.nodes as DuplicateCanvasNode[]
    const edges = canvas.edges ?? []
    const sourceIds = resolveDuplicateSourceIds(
      nodes,
      edges,
      seeds[0],
      seeds.length > 1 ? seeds : [seeds[0]],
    )
    const result = duplicateSubgraph(nodes, edges, sourceIds, {
      offset: input.offset ?? { x: 48, y: 48 },
      edgeMode,
      createNodeId: (type) => nextNodeId(type),
    })
    const updated: CanvasData = {
      ...canvas,
      nodes: [...canvas.nodes, ...(result.nodes as CanvasNode[])],
      edges: [...edges, ...result.edges],
    }
    await this.persistCanvasData(input.sessionId, updated)

    const actions = duplicateResultToCanvasActions(result)
    const nodeIds = result.nodes.map((node) => node.id)
    const focusId = result.newRootIds[0] ?? result.nodes[0]?.id ?? nodeIds[0]
    return {
      nodeId: nodeIds[0]!,
      nodeIds,
      actions,
      canvasCommands: [{ type: 'focus_node', nodeId: focusId }],
    }
  }

  async uploadMediaToCanvas(input: {
    sessionId: string
    userId: string
    url: string
    mediaType: 'image' | 'video' | 'audio'
    title?: string
    position?: { x: number; y: number }
  }): Promise<{ nodeId: string; actions: CanvasAction[]; url: string; persisted: boolean }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    // 2026-10-19 mediaInput 下线：图片直落 image 节点（视频/音频节点本就直接用自身类型）
    const nodeType = input.mediaType
    const nodeId = nextNodeId(nodeType)
    const position =
      input.position ?? {
        x: 80 + (canvas.nodes.length % 4) * GRID_X,
        y: 80 + Math.floor(canvas.nodes.length / 4) * GRID_Y,
      }
    const rawUrl = input.url.trim()
    const title = input.title?.trim() || '上传媒体'
    const actions: CanvasAction[] = [
      {
        type: 'add_node',
        payload: {
          id: nodeId,
          nodeType: nodeType as NodeType,
          position,
          data: {
            title,
            url: rawUrl,
            status: 'completed',
          },
        },
      },
    ]
    await this.persist(input.sessionId, actions)

    // P1-①（2026-12-31）：外链导入后由服务端转存进平台存储并回写节点 URL。
    // 上游不保证能拉到外域 URL（生产取证：hima.auto 我方 200 / 上游 400 media URL could not be downloaded），
    // 转存后节点 URL 是平台托管地址（/api/uploads/... 或对象存储），生成参考图必被内联/可达。
    // ⚠️ 必须放在 add_node 之后：PersistRemoteService 的属主校验（media.service assertUrlOwnedByUser）
    //    要求 URL 已在该账号画布/记录中，先落节点再转存才能通过。
    // fail-open：存储未配置/下载失败时保留原外链，节点照常创建；生成前 inlineUpstreamReferenceImages 仍兜底。
    let finalUrl = rawUrl
    let persisted = false
    if (/^https?:\/\//i.test(rawUrl) && !parseUploadRefPath(rawUrl)) {
      try {
        const result = await this.persistRemote.persistRemote({
          userId: input.userId,
          url: rawUrl,
          kind: input.mediaType,
          label: title,
          sessionId: input.sessionId,
          sourceNodeId: nodeId,
          replaceNodeUrl: true,
        })
        if (result?.persistedUrl) {
          finalUrl = result.persistedUrl
          persisted = true
          const first = actions[0]
          if (first?.payload.data) {
            first.payload.data = { ...first.payload.data, url: finalUrl }
          }
        }
      } catch (err) {
        this.logger.warn(
          `[upload-media-to-canvas] 外链转存失败，保留原外链: node=${nodeId} url=${rawUrl} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
      }
    }
    return { nodeId, actions, url: finalUrl, persisted }
  }

  /**
   * 网页内容抓取（`fetch_web_content` 端点，规格 §3.1 / §8.5）。
   * - 错误码以 `{ errorCode, message, hint }` 返回（不抛裸异常，模型可据此自愈）；
   * - `dry_run:true` 返回 `probe:true` 快照（不含 assetId/url ⇒ 前端不建产物卡），**不建节点**；
   * - `addToCanvas:true` 且成功时落节点：媒体复用 `uploadMediaToCanvas`（URL 已是平台地址 ⇒
   *   `parseUploadRefPath` 命中，零重复下载）；文本只落摘要文本节点（正文不进 canvasData，§6.3）。
   * - 建节点失败 fail-open：抓取产物已落库，返回成功快照 + note 说明，不把已成功的抓取判成失败。
   */
  async fetchWebContent(input: {
    sessionId: string
    userId: string
    url: string
    kind?: WebContentKindInput
    quality?: WebContentQuality
    dryRun?: boolean
    chapters?: number
    episode?: number
    title?: string
    addToCanvas?: boolean
  }): Promise<FetchWebContentResult> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    if (!this.webContent) {
      return errorPayload('not_configured', '网页内容抓取服务未装配（WebContentService 未注入）')
    }
    const result = await this.webContent.fetchWebContent({
      userId: input.userId,
      url: input.url,
      ...(input.kind ? { kind: input.kind } : {}),
      ...(input.quality ? { quality: input.quality } : {}),
      ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
      ...(input.chapters !== undefined ? { chapters: input.chapters } : {}),
      ...(input.episode !== undefined ? { episode: input.episode } : {}),
      ...(input.title ? { title: input.title } : {}),
    })
    if (isErrorPayload(result)) return result
    if (result.probe !== false) return result
    if (input.addToCanvas !== true) return result
    try {
      if (result.kind === 'text') {
        const created = await this.upsertMediaNode({
          sessionId: input.sessionId,
          userId: input.userId,
          targetType: 'text',
          prompt: result.title,
          title: result.title,
          content: buildFetchedTextCanvasSummary(result),
          format: 'markdown',
        })
        return { ...result, nodeId: created.nodeId }
      }
      const uploaded = await this.uploadMediaToCanvas({
        sessionId: input.sessionId,
        userId: input.userId,
        url: result.url,
        mediaType: result.kind,
        title: result.title,
      })
      return { ...result, nodeId: uploaded.nodeId }
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      this.logger.warn(`[fetch-web-content] 加入画布失败（保留产物）: ${reason}`)
      const note = [result.note, `加入画布失败：${reason}`].filter(Boolean).join('；')
      return { ...result, note }
    }
  }

  /** 热度发现（`web_trending` 端点，规格 §3.2 / §7）：只返回平台原值与原序（shared 纯函数排序）。 */
  async webTrending(input: {
    userId: string
    query?: string
    window?: 'today' | 'week'
    platform?: WebTrendingPlatform
    limit?: number
    searchResults?: TavilySearchResult[]
    searchError?: string
  }): Promise<WebTrendingResult> {
    if (!this.webTrendingService) {
      return {
        window: input.window === 'today' ? 'today' : 'week',
        items: [],
        sourcesUsed: [],
        degraded: [],
        errorCode: 'not_configured',
        message: '热度发现服务未装配（WebTrendingService 未注入）',
      }
    }
    return this.webTrendingService.trending({
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(input.window !== undefined ? { window: input.window } : {}),
      ...(input.platform !== undefined ? { platform: input.platform } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.searchResults !== undefined ? { searchResults: input.searchResults } : {}),
      ...(input.searchError !== undefined ? { searchError: input.searchError } : {}),
    })
  }

  async exportMediaPackage(input: {
    sessionId: string
    userId: string
    nodeIds: string[]
  }): Promise<{
    manifest: {
      exportedAt: string
      count: number
      items: Array<{ nodeId: string; url: string; fileName: string; downloadPath: string }>
    }
    /** Client command: browser downloads workflow zip (graph + media). */
    canvasCommands: Array<{
      type: 'export_pack'
      nodeIds: string[]
      exportMode?: 'full_package' | 'lightweight'
    }>
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const idSet = new Set(input.nodeIds)
    const items: Array<{ nodeId: string; url: string; fileName: string; downloadPath: string }> = []
    for (const node of canvas.nodes) {
      if (!idSet.has(node.id)) continue
      const url = String(node.data?.url ?? '').trim()
      if (!url) continue
      const ext = url.includes('.mp4') ? 'mp4' : url.includes('.mp3') ? 'mp3' : 'png'
      const fileName = `${nodeTitle(node) || node.id}.${ext}`.replace(/[^\w\u4e00-\u9fff.-]+/g, '_')
      const params = new URLSearchParams({
        url,
        filename: fileName,
        sessionId: input.sessionId,
      })
      items.push({
        nodeId: node.id,
        url,
        fileName,
        downloadPath: `/api/media/stream-download?${params.toString()}`,
      })
    }
    // Empty nodeIds → client treats as full canvas; otherwise graph scope (incl. nodes without url).
    const scopedNodeIds =
      input.nodeIds.length === 0
        ? []
        : canvas.nodes.filter((node) => idSet.has(node.id)).map((node) => node.id)
    return {
      manifest: {
        exportedAt: new Date().toISOString(),
        count: items.length,
        items,
      },
      canvasCommands: [
        { type: 'export_pack', nodeIds: scopedNodeIds, exportMode: 'full_package' },
      ],
    }
  }

  async importWorkflow(input: {
    sessionId: string
    userId: string
    workflow?: unknown
    workflowUrl?: string
    /** Default true: along-edges layout on addedNodeIds after merge. */
    arrangeAlongEdges?: boolean
  }): Promise<{
    addedNodeIds: string[]
    idMap: Record<string, string>
    mediaOk: number
    mediaFail: number
    warnings?: string[]
    actions: CanvasAction[]
    canvasCommands: Array<{ type: 'focus_nodes'; nodeIds: string[] }>
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)

    let raw: unknown
    if (input.workflow !== undefined && input.workflow !== null) {
      raw = input.workflow
    } else if (input.workflowUrl?.trim()) {
      raw = await fetchWorkflowJson(input.workflowUrl.trim())
    } else {
      throw new BadRequestException('需要提供 workflow 或 workflowUrl')
    }

    let validated
    try {
      validated = validateWorkflow(raw)
    } catch (err) {
      throw new BadRequestException(formatWorkflowValidationError(err))
    }

    const { document: remapped, idMap } = remapWorkflowIds(validated, (type) => nextNodeId(type))
    const remappedIdSet = new Set(remapped.graph.nodes.map((node) => node.id))
    const { x: dx, y: dy } = computeImportTranslation({
      importNodes: remapped.graph.nodes,
      canvasNodes: canvas.nodes,
    })

    const urlByNodeId = new Map<string, { url: string; kind: 'image' | 'video' | 'audio' }>()
    for (const node of remapped.graph.nodes) {
      const url = String(node.data?.url ?? '').trim()
      if (!url) continue
      urlByNodeId.set(node.id, { url, kind: inferPersistKind(node.type) })
    }
    for (const entry of remapped.mediaIndex) {
      const url = String(entry.url ?? entry.persistedUrl ?? '').trim()
      if (!url) continue
      const node = remapped.graph.nodes.find((n) => n.id === entry.nodeId)
      if (!node) continue
      if (!urlByNodeId.has(entry.nodeId)) {
        urlByNodeId.set(entry.nodeId, { url, kind: inferPersistKind(node.type, entry.kind) })
        if (!String(node.data?.url ?? '').trim()) {
          node.data = { ...node.data, url }
        }
      }
    }
    for (const node of remapped.graph.nodes) {
      const refs = node.data?.localRefs
      if (Array.isArray(refs) && refs[0] && typeof refs[0] === 'object') {
        const refUrl = String((refs[0] as { url?: string }).url ?? '').trim()
        if (refUrl.startsWith('data:image')) continue
        if (refUrl && !urlByNodeId.has(node.id)) {
          urlByNodeId.set(node.id, { url: refUrl, kind: inferPersistKind(node.type) })
        }
      }
    }

    let mediaOk = 0
    let mediaFail = 0
    const warnings: string[] = []
    for (const [nodeId, { url, kind }] of urlByNodeId) {
      const node = remapped.graph.nodes.find((n) => n.id === nodeId)
      if (!node) continue
      try {
        const persisted = await this.persistRemote.persistRemote({
          userId: input.userId,
          url,
          kind,
          sessionId: input.sessionId,
          sourceNodeId: nodeId,
          replaceNodeUrl: false,
        })
        if (persisted?.persistedUrl) {
          node.data = { ...node.data, url: persisted.persistedUrl }
          mediaOk += 1
        } else {
          mediaFail += 1
          warnings.push(`媒体持久化失败: ${nodeId}`)
        }
      } catch (err) {
        mediaFail += 1
        warnings.push(
          `媒体持久化失败: ${nodeId}${err instanceof Error && err.message ? ` (${err.message})` : ''}`,
        )
      }
    }

    const mergeNodes: ImportedCanvasNode[] = remapped.graph.nodes.map((node) => {
      const root = isRootNode(node, remappedIdSet)
      const parent = node.parentNode ?? node.parentId
      return {
        id: node.id,
        type: node.type as NodeType,
        position: root
          ? { x: node.position.x + dx, y: node.position.y + dy }
          : { x: node.position.x, y: node.position.y },
        data: { ...node.data },
        ...(!root && parent
          ? { parentNode: parent, extent: 'parent' as const, expandParent: true }
          : {}),
      }
    })
    const mergeEdges = remapped.graph.edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
    }))

    const updated: CanvasData = {
      ...canvas,
      nodes: [...canvas.nodes, ...(mergeNodes as CanvasNode[])],
      edges: [...canvas.edges, ...mergeEdges],
    }

    const addedNodeIds = mergeNodes.map((node) => node.id)
    const shouldArrange = input.arrangeAlongEdges !== false
    const finalNodes =
      shouldArrange
        ? (layoutNodesAlongEdges(
            updated.nodes as LayoutNode[],
            updated.edges ?? [],
            addedNodeIds,
            40,
          ) as CanvasNode[])
        : updated.nodes
    const finalCanvas: CanvasData = { ...updated, nodes: finalNodes }
    await this.persistCanvasData(input.sessionId, finalCanvas)

    const positionById = new Map(
      finalNodes.map((node) => [node.id, node.position] as const),
    )
    const actions: CanvasAction[] = [
      ...mergeNodes.map((node) => ({
        type: 'add_node' as const,
        payload: {
          id: node.id,
          nodeType: node.type,
          position: positionById.get(node.id) ?? node.position,
          data: node.data ?? {},
        },
      })),
      ...mergeEdges.map((edge) => ({
        type: 'add_edge' as const,
        payload: {
          id: edge.id,
          source: edge.source,
          target: edge.target,
        },
      })),
    ]

    return {
      addedNodeIds,
      idMap,
      mediaOk,
      mediaFail,
      ...(warnings.length ? { warnings } : {}),
      actions,
      canvasCommands: [{ type: 'focus_nodes', nodeIds: addedNodeIds }],
    }
  }

  async arrangeNodesGrid(input: {
    sessionId: string
    userId: string
    nodeIds: string[]
    gap?: number
  }): Promise<{ actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const before = canvas.nodes as LayoutNode[]
    const after = layoutNodesInGrid(before, input.nodeIds, input.gap ?? 40)
    await this.persistLayoutNodes(input.sessionId, after)
    return { actions: [] }
  }

  async arrangeNodesAlongEdges(input: {
    sessionId: string
    userId: string
    nodeIds: string[]
    gap?: number
  }): Promise<{ actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const after = layoutNodesAlongEdges(
      canvas.nodes as LayoutNode[],
      canvas.edges ?? [],
      input.nodeIds,
      input.gap ?? 40,
    )
    await this.persistLayoutNodes(input.sessionId, after)
    return { actions: [] }
  }

  async moveNodes(input: {
    sessionId: string
    userId: string
    items: Array<{ nodeId: string; x: number; y: number }>
  }): Promise<{ movedNodeIds: string[]; actions: CanvasAction[] }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const before = canvas.nodes as LayoutNode[]
    const { nodes: after, movedIds } = moveNodes(before, input.items)
    if (!movedIds.length) {
      throw new BadRequestException('未找到可移动的节点')
    }
    await this.persistLayoutNodes(input.sessionId, after)
    return { movedNodeIds: movedIds, actions: [] }
  }

  async applyLayoutOps(input: {
    sessionId: string
    userId: string
    ops: CanvasLayoutOp[]
  }): Promise<{
    results: CanvasLayoutOpResult[]
    layout: Awaited<ReturnType<AgentCanvasToolsService['getCanvasLayout']>>
    actions: CanvasAction[]
  }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const { canvas } = await this.loadSession(input.sessionId)
    const before = canvas.nodes as LayoutNode[]
    let after: LayoutNode[]
    let afterGroups: CanvasGroup[]
    let results: CanvasLayoutOpResult[]
    try {
      ;({ nodes: after, groups: afterGroups, results } = applyLayoutOps(
        before,
        input.ops,
        canvas.edges ?? [],
        canvas.groups ?? [],
      ))
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : '布局操作失败')
    }
    await this.persistLayoutNodes(input.sessionId, after)
    await this.persistCanvasGroups(input.sessionId, afterGroups)
    const layout = await this.getCanvasLayout({ sessionId: input.sessionId })
    return { results, layout, actions: [] }
  }

  async getImageEditCapabilities(input: {
    sessionId: string
    nodeId: string
  }): Promise<{
    canEdit: boolean
    nodeType: string
    hasUrl: boolean
    supportedModes: string[]
  }> {
    const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
    const nodeType = String(node.type ?? '')
    const url = String(node.data?.url ?? '').trim()
    // 2026-10-19 mediaInput 下线：可编辑判定只看节点类型是否为 image。
    const canEdit = Boolean(url) && canEditImageNodeType({ type: nodeType })
    return {
      canEdit,
      nodeType,
      hasUrl: Boolean(url),
      supportedModes: canEdit ? ['inpaint'] : [],
    }
  }

  async gridSliceImage(input: {
    sessionId: string
    userId: string
    sourceUrl?: string
    nodeId?: string
    cols: number
    rows: number
  }) {
    let sourceUrl = String(input.sourceUrl ?? '').trim()
    if (!sourceUrl) {
      if (!input.nodeId) {
        throw new BadRequestException('需要提供 sourceUrl 或 nodeId')
      }
      await this.loadOwnedSession(input.sessionId, input.userId)
      const node = await this.getNode({ sessionId: input.sessionId, nodeId: input.nodeId })
      sourceUrl = String(node.data?.url ?? '').trim()
      if (!sourceUrl) {
        throw new BadRequestException('节点缺少可切图的 URL')
      }
    }
    return this.imageSliceService.slice({
      userId: input.userId,
      sourceUrl,
      cols: input.cols,
      rows: input.rows,
      sessionId: input.sessionId,
    })
  }

  async getAgentMessages(input: {
    sessionId: string
    threadId: string
  }): Promise<Array<{ id: string; role: string; content: string; toolCalls?: string; createdAt: Date }>> {
    const messages = await this.prisma.agentMessage.findMany({
      where: { sessionId: input.sessionId, threadId: input.threadId },
      orderBy: { createdAt: 'asc' },
    })
    return messages.map((msg) => ({
      id: msg.id,
      role: msg.role,
      content: msg.content,
      toolCalls: msg.toolCalls ?? undefined,
      createdAt: msg.createdAt,
    }))
  }

  async saveAgentMessage(input: {
    sessionId: string
    threadId: string
    userId: string
    role: string
    content: string
    toolCalls?: string
  }): Promise<{ id: string }> {
    // Verify session ownership
    await this.loadOwnedSession(input.sessionId, input.userId)

    const content = sanitizeAgentMessageContent(input.role, input.content)
    if (!content) {
      return { id: '' }
    }

    // P4-T1（投影面收口）：E1 简报写点统一取号（spec §7.1 接缝：唯一索引上线前
    // 本写方必须已补 seq，否则步 4 迁移后简报落库撞 @@unique([threadId, seq])）。
    const message = await runWithMessageSeq(this.prisma, input.threadId, (seq) =>
      this.prisma.agentMessage.create({
        data: {
          sessionId: input.sessionId,
          threadId: input.threadId,
          role: input.role,
          content,
          seq,
          toolCalls: input.toolCalls,
        },
      }),
    )
    return { id: message.id }
  }

  /**
   * Acquire a distributed lock for a thread.
   * Returns true if lock acquired, false if already locked by another holder.
   * Automatically cleans up expired locks.
   */
  async acquireThreadLock(input: {
    threadId: string
    holderId: string
    ttlSeconds: number
  }): Promise<{ acquired: boolean }> {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + input.ttlSeconds * 1000)

    // Clean up expired locks for this thread
    await this.prisma.threadLock.deleteMany({
      where: {
        threadId: input.threadId,
        leaseExpiresAt: { lt: now },
      },
    })

    // Try to acquire the lock
    try {
      await this.prisma.threadLock.create({
        data: {
          threadId: input.threadId,
          leaseHolder: input.holderId,
          leaseExpiresAt: expiresAt,
        },
      })
      return { acquired: true }
    } catch {
      // Lock already exists - check if we hold it
      const existing = await this.prisma.threadLock.findUnique({
        where: { threadId: input.threadId },
      })
      if (existing && existing.leaseHolder === input.holderId) {
        // We already hold it - renew
        await this.prisma.threadLock.update({
          where: { threadId: input.threadId },
          data: { leaseExpiresAt: expiresAt },
        })
        return { acquired: true }
      }
      return { acquired: false }
    }
  }

  /**
   * Renew an existing lock. Returns false if lock doesn't exist or held by another holder.
   */
  async renewThreadLock(input: {
    threadId: string
    holderId: string
    ttlSeconds: number
  }): Promise<{ renewed: boolean }> {
    const now = new Date()
    const expiresAt = new Date(now.getTime() + input.ttlSeconds * 1000)

    const existing = await this.prisma.threadLock.findUnique({
      where: { threadId: input.threadId },
    })

    if (!existing) {
      return { renewed: false }
    }

    // Check if lock expired
    if (existing.leaseExpiresAt < now) {
      // Delete expired lock
      await this.prisma.threadLock.delete({
        where: { threadId: input.threadId },
      })
      return { renewed: false }
    }

    // Check if we hold the lock
    if (existing.leaseHolder !== input.holderId) {
      return { renewed: false }
    }

    // Renew the lock
    await this.prisma.threadLock.update({
      where: { threadId: input.threadId },
      data: { leaseExpiresAt: expiresAt },
    })
    return { renewed: true }
  }

  /**
   * Release a lock. Safe to call even if lock doesn't exist.
   */
  async releaseThreadLock(input: {
    threadId: string
    holderId: string
  }): Promise<{ released: boolean }> {
    const existing = await this.prisma.threadLock.findUnique({
      where: { threadId: input.threadId },
    })

    if (!existing) {
      return { released: false }
    }

    // Only release if we hold the lock
    if (existing.leaseHolder !== input.holderId) {
      return { released: false }
    }

    await this.prisma.threadLock.delete({
      where: { threadId: input.threadId },
    })
    return { released: true }
  }

  /**
   * W15: Get generation progress from GenProgress table
   */
  async getGenProgress(input: { threadId: string }): Promise<{
    id: string
    lines: string
    summary: string | null
  } | null> {
    const record = await this.prisma.genProgress.findFirst({
      where: { threadId: input.threadId },
      orderBy: { createdAt: 'desc' },
    })

    if (!record) {
      return null
    }

    return {
      id: record.id,
      lines: record.lines,
      summary: record.summary,
    }
  }

  /**
   * W15: Save generation progress to GenProgress table
   */
  async saveGenProgress(input: {
    threadId: string
    sessionId: string
    lines: string
    summary?: string | null
  }): Promise<{ id: string }> {
    const record = await this.prisma.genProgress.create({
      data: {
        threadId: input.threadId,
        sessionId: input.sessionId,
        lines: input.lines,
        summary: input.summary ?? null,
      },
    })
    return { id: record.id }
  }

  /**
   * W18: Get latest context snapshot for a thread
   */
  async getContextSnapshot(input: {
    threadId: string
    stage?: string
  }): Promise<{
    id: string
    stage: string
    brief: string | null
    planSummary: string | null
    manifestJson: string | null
    messageCount: number | null
  } | null> {
    const where: { threadId: string; stage?: string } = { threadId: input.threadId }
    if (input.stage) {
      where.stage = input.stage
    }

    const record = await this.prisma.contextSnapshot.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
    })

    if (!record) {
      return null
    }

    return {
      id: record.id,
      stage: record.stage,
      brief: record.brief,
      planSummary: record.planSummary,
      manifestJson: record.manifestJson,
      messageCount: record.messageCount,
    }
  }

  /**
   * W18: Save context snapshot (brief/plan/manifest summaries)
   */
  async saveContextSnapshot(input: {
    threadId: string
    sessionId: string
    stage: string
    brief?: string | null
    planSummary?: string | null
    manifestJson?: string | null
    messageCount?: number | null
  }): Promise<{ id: string }> {
    const record = await this.prisma.contextSnapshot.create({
      data: {
        threadId: input.threadId,
        sessionId: input.sessionId,
        stage: input.stage,
        brief: input.brief ?? null,
        planSummary: input.planSummary ?? null,
        manifestJson: input.manifestJson ?? null,
        messageCount: input.messageCount ?? null,
      },
    })
    return { id: record.id }
  }

  private async pollGeneration(
    userId: string,
    recordId: string,
    initial: { id: string; status: string; url?: string | null },
    timeoutMs = this.pollTimeoutMs,
  ): Promise<{ id: string; status: string; url?: string | null }> {
    const terminal = new Set(['completed', 'failed', 'error', 'fallback_pending'])
    if (terminal.has(initial.status)) return initial

    const deadline = Date.now() + timeoutMs
    let latest = initial
    while (Date.now() < deadline) {
      await sleep(this.pollIntervalMs)
      latest = await this.studio.getGeneration(userId, recordId)
      if (terminal.has(latest.status)) return latest
    }
    return { ...latest, status: latest.status === 'generating' ? 'timeout' : latest.status }
  }

  /**
   * D-1 L1 失效传播（spec §6.2 图 2 / §8.2-4）：单一写者事务内的**内存态变换**。
   *
   * brief 建议签名 `applyStalePropagation(tx, sessionId, changedNodeIds)`；本仓实际代码
   * 中 persist 的 `tx.session.update` 是唯一写点（merged 内存态一次写回）——若本方法
   * 再持 tx 独立写一次，等于在同一事务里开出第二条写入通道（spec §6.2 硬约束禁止）。
   * 故收缩为就地变换：调用方在 tx.session.update 前对 merged 生效，写通道保持唯一
   * （brief「插入点以实际代码为准」）。
   *
   * 语义：哈希不变 ⇒ 不写任何东西（防抖动幂等，spec §8.2-4）；哈希变化/首次 ⇒
   * changed 节点盖 contentHash + version 自增，并写 stale:false（重写即新鲜——
   * 本次拿到新 contentHash/version，自身不是陈旧品；若此前被标 stale 在此一并清除），
   * 且对 downstreamClosure（BFS，不含起点）的每个下游节点写 data.stale=true——
   * 全部在同一事务内落库。
   */
  private applyStalePropagation(canvas: CanvasData, changedNodeIds: readonly string[]): void {
    // 单一真相源：与 sessions.service.patchCanvas（人工编辑 PATCH）共用同一纯函数，
    // 杜绝两条写路径各写一份失效传播逻辑（D-1 spec §6.2 单一写者 / 第一原则）。
    propagateStale(canvas, changedNodeIds)
  }

  private async loadSession(sessionId: string): Promise<{
    id: string
    userId: string
    canvas: CanvasData
  }> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId } })
    if (!session) throw new NotFoundException('会话不存在')
    return {
      id: session.id,
      userId: session.userId,
      canvas: parseCanvas(session.canvasData),
    }
  }

  private async loadOwnedSession(
    sessionId: string,
    userId: string,
  ): Promise<{ id: string; userId: string; canvas: CanvasData }> {
    const session = await this.loadSession(sessionId)
    if (session.userId !== userId) throw new ForbiddenException()
    return session
  }

  /**
   * W8: Accumulate canvas actions in stagedActions without applying to canvasData.
   */
  async stageCanvasActions(input: {
    sessionId: string
    actions: CanvasAction[]
  }): Promise<{ stagedCount: number }> {
    if (input.actions.length === 0) {
      const session = await this.prisma.session.findUnique({ where: { id: input.sessionId } })
      if (!session) throw new NotFoundException('会话不存在')
      const staged = parseStagedActions(session.stagedActions)
      return { stagedCount: staged.length }
    }
    await this.expireStaleStage(input.sessionId)
    const now = new Date()
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: input.sessionId },
        select: { stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      const merged = [...parseStagedActions(session.stagedActions), ...input.actions]
      await tx.session.update({
        where: { id: input.sessionId },
        data: { stagedActions: JSON.stringify(merged), stagedAt: now },
      })
    })
    return { stagedCount: input.actions.length }
  }

  /** W8: Apply staged actions atomically and clear the stage. */
  async commitStage(input: { sessionId: string }): Promise<{ actions: CanvasAction[] }> {
    await this.expireStaleStage(input.sessionId)
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: input.sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      const staged = parseStagedActions(session.stagedActions)
      if (staged.length === 0) return { actions: [] }
      const current = parseCanvas(session.canvasData)
      // D-1 review fix：staged 提交与 persist 同型接线（无第二事务）——
      // (a) staged 载荷剥 server 专属资产字段；(b) staged 内容变更算 hash 传播下游 stale，
      // 全部随同一条 tx.session.update 写回。
      const safeActions = stripServerOwnedAssetFields(staged)
      const updated = this.applier.apply(current, safeActions, {
        onGuardReject: (nodeId) =>
          this.logger.warn(
            `terminal_regen_rejected sessionId=${input.sessionId} nodeId=${nodeId} path=commitStage`,
          ),
      })
      const merged: CanvasData = { ...current, ...updated }
      this.applyStalePropagation(merged, changedNodeIdsOf(safeActions))
      await tx.session.update({
        where: { id: input.sessionId },
        data: {
          canvasData: JSON.stringify(merged),
          stagedActions: null,
          stagedAt: null,
        },
      })
      return { actions: safeActions }
    })
  }

  /** W8: Discard staged actions without touching canvasData. */
  async rollbackStage(input: { sessionId: string }): Promise<{ cleared: boolean }> {
    const session = await this.prisma.session.findUnique({
      where: { id: input.sessionId },
      select: { stagedActions: true },
    })
    if (!session) throw new NotFoundException('会话不存在')
    if (!session.stagedActions) return { cleared: false }
    await this.prisma.session.update({
      where: { id: input.sessionId },
      data: { stagedActions: null, stagedAt: null },
    })
    return { cleared: true }
  }

  async runVisionQa(input: {
    sessionId: string
    userId: string
    imageUrls: string[]
    userText?: string
    sceneKind?: string
    systemPrompt: string
    userContent: string
    providerRef: string
    model: string
    apiKey: string
    baseUrl: string
    source: ProviderSource
  }): Promise<ParsedVisionQaJson & { visionUsed: boolean }> {
    await this.loadOwnedSession(input.sessionId, input.userId)
    const provider: ProviderContext = {
      providerRef: input.providerRef,
      model: input.model,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      source: input.source,
    }
    const { text, visionUsed } = await this.studio.runVisionQaInternal(input.userId, {
      systemPrompt: input.systemPrompt,
      userContent: input.userContent,
      imageUrls: input.imageUrls,
      provider,
    })
    const parsed = parseVisionQaResponse(text)
    return { ...parsed, visionUsed }
  }

  private async expireStaleStage(sessionId: string): Promise<void> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { stagedActions: true, stagedAt: true },
    })
    if (!session?.stagedActions || !session.stagedAt) return
    if (Date.now() - session.stagedAt.getTime() <= STAGE_TTL_MS) return
    // SP-F O2（spec V-6）：过期清空此前是静默 delete——暂存动作无痕蒸发（架构审视 F4）
    this.logger.warn(
      `stageCanvasActions expired: dropped ${parseStagedActions(session.stagedActions).length} staged actions (session=${sessionId}, ageMs=${Date.now() - session.stagedAt.getTime()})`,
    )
    await this.prisma.session.update({
      where: { id: sessionId },
      data: { stagedActions: null, stagedAt: null },
    })
  }

  /**
   * P1-D（spec 2026-11-02-p1d-approval-tiering-design §3.1/§3.4）+ 授权自动生成
   * （spec 2026-11-22-generation-auto-approve-gate-design §3.2）：审批分级判定。
   *
   * 判定权在服务端 SSOT（agent/客户端不可传入 tier——防自声明提权）：
   *   ① 系统模式 `GENERATION_APPROVAL_MODE`（tiered 缺省 / full_manual 强制人工 / auto_all 全放开）
   *   ② tier 白名单 `GENERATION_AUTO_APPROVE`（逗号分隔介质，缺省 'text'；置空 ⇒ 白名单空）
   *   ③ 用户级账号偏好 `UserAiPreferences.autoApproveGenerations`（manual 缺省 / auto 已授权）
   *
   * 两段式取数：先按 env 判（命中即返回，text 缺省路径**零 DB 读**）；未命中且介质在
   * 用户可授权集内（image/audio）才读账号偏好——避免每次 propose 都打 DB。
   * 每次调用现读 env（低频路径），改 env 重启即生效且测试可注入。
   */
  private async resolveAutoApprove(
    mediaType: string,
    userId: string,
  ): Promise<{ auto: boolean; reason: AutoApproveReason }> {
    const env = {
      mode: process.env.GENERATION_APPROVAL_MODE,
      whitelistRaw: process.env.GENERATION_AUTO_APPROVE,
    }
    const phase1 = resolveAutoApproveTier({ mediaType, ...env })
    if (phase1.auto) return phase1
    if (phase1.reason !== 'user_pref_unknown') return phase1
    const prefs = await this.loadAccountGenPrefs(userId)
    return resolveAutoApproveTier({ mediaType, ...env, userPref: prefs.autoApproveGenerations })
  }

  private async applyOrStage(
    sessionId: string,
    actions: CanvasAction[],
    stage?: boolean,
  ): Promise<void> {
    if (actions.length === 0) return
    if (stage) {
      await this.stageCanvasActions({ sessionId, actions })
      return
    }
    await this.persist(sessionId, actions)
  }

  /**
   * Replace canvas nodes for layout operations (group/ungroup/grid) that need
   * parentNode/style fields not supported by applyCanvasActions.
   */
  private async persistCanvasData(sessionId: string, canvas: CanvasData): Promise<CanvasData> {
    await this.expireStaleStage(sessionId)
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      if (session.stagedActions) {
        throw new ConflictException(
          'Canvas has staged actions pending commit; call commitStage or rollbackStage first',
        )
      }
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(canvas) },
      })
      return canvas
    })
  }

  /**
   * 原子写分组侧车（2026-10-20 分组不再是节点，改存 `canvasData.groups`）。
   * 空数组 = 落库时删掉该字段，保持旧 payload 形状。
   */
  private async persistCanvasGroups(sessionId: string, groups: CanvasGroup[]): Promise<CanvasData> {
    await this.expireStaleStage(sessionId)
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      if (session.stagedActions) {
        throw new ConflictException(
          'Canvas has staged actions pending commit; call commitStage or rollbackStage first',
        )
      }
      const current = parseCanvas(session.canvasData)
      const updated: CanvasData = { ...current }
      if (groups.length > 0) updated.groups = groups;
      else delete updated.groups
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(updated) },
      })
      return updated
    })
  }

  private async persistLayoutNodes(sessionId: string, nodes: LayoutNode[]): Promise<CanvasData> {
    await this.expireStaleStage(sessionId)
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      if (session.stagedActions) {
        throw new ConflictException(
          'Canvas has staged actions pending commit; call commitStage or rollbackStage first',
        )
      }
      const current = parseCanvas(session.canvasData)
      const updated: CanvasData = { ...current, nodes: nodes as CanvasNode[] }
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(updated) },
      })
      return updated
    })
  }

  /**
   * Atomic canvas patch — re-reads canvasData inside a Prisma transaction so
   * concurrent calls on the same session never lose each other's updates.
   *
   * Caller MUST NOT rely on the in-memory `canvas` it loaded earlier; pass only
   * the actions. The returned `CanvasData` is the post-apply snapshot (== DB
   * state right after this call), safe to consume for downstream computations
   * such as `toStudioRefs`.
   *
   * Concurrency contract: under N concurrent `persist` calls on the same
   * session, every action lands in DB exactly once; final canvas = the
   * sequential composition of all N action lists.
   */
  private async persist(
    sessionId: string,
    actions: CanvasAction[],
    serverProjection = false,
  ): Promise<CanvasData> {
    await this.expireStaleStage(sessionId)
    if (actions.length === 0) {
      // Dedup-to-empty fast path (e.g. connectNodes with all edges already
      // present). Skip the transaction and just return the current canvas.
      const session = await this.prisma.session.findUnique({ where: { id: sessionId } })
      if (!session) throw new NotFoundException('会话不存在')
      return parseCanvas(session.canvasData)
    }
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) throw new NotFoundException('会话不存在')
      if (session.stagedActions) {
        throw new ConflictException(
          'Canvas has staged actions pending commit; call commitStage or rollbackStage first',
        )
      }
      const current = parseCanvas(session.canvasData)
      // D-1 Review Focus 1：server 专属资产字段进 applier 前剥除（见 stripServerOwnedAssetFields）。
      const safeActions = stripServerOwnedAssetFields(actions, {
        allowServerProjection: serverProjection,
      })
      const updated = this.applier.apply(current, safeActions, {
        onGuardReject: (nodeId) =>
          this.logger.warn(`terminal_regen_rejected sessionId=${sessionId} nodeId=${nodeId}`),
      })
      const merged: CanvasData = { ...current, ...updated }
      const changedNodeIds = changedNodeIdsOf(safeActions)
      // D-1 L1 失效传播（spec §6.2 图 2 / §8.2-4）：与 canvasData 落库同一事务——
      // stale 标记与 version 更新同生共死，禁止第二条写入通道。
      this.applyStalePropagation(merged, changedNodeIds)
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(merged) },
      })
      if (this.scriptFreezeProjection && changedNodeIds.length > 0) {
        await this.scriptFreezeProjection.projectOnTextWrite(tx, sessionId, merged, changedNodeIds)
      }
      if (this.pinVersionProjection && changedNodeIds.length > 0) {
        await this.pinVersionProjection.projectOnAccepted(tx, sessionId, merged, changedNodeIds)
      }
      return merged
    })
  }
}
