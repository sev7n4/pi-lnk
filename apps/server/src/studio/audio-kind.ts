import { BadRequestException } from '@nestjs/common'
import {
  audioKindOf,
  getModelEntryFromRows,
  isVoiceStudioPlatformModel,
  readPlatformCredentialEnv,
  resolveStepFunPlatformCredentials,
  supportsAudioTask,
  type AudioKind,
  type AudioTaskType,
  type PlatformCredentialEnv,
  type StudioModelEntry,
} from '@lnkpi/shared'
// B2 S2-1d：kind 判定切 DB 目录缓存（DB 是唯一真源）——admin 后台新增的 music/design
// 分类模型不在常量目录里，旧实现会误判成 voice（扣 5 分而非 15 分）且 kind 校验对不上。
// 缓存初值 = 种子常量 ⇒ 常量目录里已有模型的分类行为逐字节不变。
import { currentCatalogEntries } from '../provider/model-catalog-store'

const KIND_LABEL: Record<AudioKind, string> = {
  voice: '配音',
  design: '综合音频',
  music: '音乐',
}

/**
 * 声明为 `design` / `music` 的请求必须落到**目录里显式支持该分类**的模型上。
 *
 * 2026-12-31 泛化（原 `assertStepFunAudioModel`）：此前硬编码「design/music 仅支持
 * 阶跃（StepFun）模型」（`isStepFunPlatformModel`），接入火山方舟 Seed-Audio 1.5 后
 * 该硬编码会把新模型一律拒掉。判据改为**目录声明驱动**：
 * - 目录条目存在且 `audioKindOf(entry) === kind` ⇒ 放行（阶跃 gen/music、方舟 Seed-Audio 1.5 都走这条）；
 * - 其余（含目录外模型）⇒ 显式 400，不静默换道、不静默降级成别的分类。
 *
 * ⚠️ 目录查找走 `currentCatalogEntries()`（DB 真源，5s TTL 缓存）——与
 * `assertAudioKindMatchesModel` 同源，admin 新增的 design/music 模型也能被正确放行。
 */
export function assertAudioModelSupportsKind(kind: AudioKind, modelName: string): void {
  if (kind === 'voice') return
  const entry = getModelEntryFromRows(currentCatalogEntries(), modelName)
  if (entry && audioKindOf(entry) === kind) return
  throw new BadRequestException(
    `${KIND_LABEL[kind]}分类仅支持模型目录中声明为${KIND_LABEL[kind]}的模型（如阶跃 / 火山方舟 Seed-Audio），当前模型为 ${modelName || '(空)'}`,
  )
}

/**
 * 调用方声明的 `kind` 必须与**模型目录里的分类**一致，否则显式拒绝（Ruling R12）。
 *
 * 🔴 为什么必须有这条守卫：`generateAudio` 的分支由 `audioKindOf(resolved.modelName)` 驱动，
 * **不读** `options.kind`。所以 agent 传 `kind:'music'` 而节点 `audioModel` 仍是 TTS 时，
 * 旧行为是静默出一段 TTS 并把记录标 completed —— 调用方拿到「成功」，却不是要的东西
 * （违反计划全局约束「禁止静默回退：不可用必须显式可判读」）。
 *
 * - `kind` 缺省（undefined）⇒ 放行。存量调用（web 存量、agent 未声明分类）行为逐字节不变。
 * - `voice` **也参与校验**：否则「拿 design 模型当 TTS 用」这条错配仍然静默。
 * - 非法值（`'MUSIC'` / 空串 / 非三分类）天然与目录 kind 不一致 ⇒ 在此一并被拒，
 *   不需要另一套枚举校验（`audioKindOf` 是缺省值唯一判据处，判定只走它）。
 * - 目录外模型按 `audioKindOf` 的缺省（voice）判定 —— 与 `generateAudio` 的 kind 派生同源，
 *   不会出现「守卫说 voice、实际分支按 music」的分叉。
 */
export function assertAudioKindMatchesModel(kind: string | undefined, modelName: string): void {
  if (kind === undefined) return
  // B2 S2-1d：目录查找走 DB 缓存 rows（非 currentCatalogEntries 的常量薄壳），
  // 缓存外模型按 `audioKindOf` 的缺省（voice）判定 —— 与 generateAudio 的 kind 派生同源。
  const entry = getModelEntryFromRows(currentCatalogEntries(), modelName)
  const modelKind: AudioKind = audioKindOf(entry ?? { modality: 'audio' })
  if (kind === modelKind) return
  throw new BadRequestException(
    `音频分类与当前模型不匹配：请求 ${KIND_LABEL[kind as AudioKind] ?? kind}（kind=${kind}），` +
      `但模型 ${modelName || '(空)'} 属于 ${KIND_LABEL[modelKind]}分类。` +
      `请把节点的音频模型改成${KIND_LABEL[kind as AudioKind] ?? kind}分类的模型，或把 kind 改成 ${modelKind}。`,
  )
}

export function isPlatformAudioUnavailable(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err ?? '')
  return /\b402\b/.test(text) || /insufficient/i.test(text)
}

/** 「不可用必须显式可判读」——三类失败各给可操作的文案，不复用泛化的 500。 */
export function audioFailureMessage(kind: AudioKind, err: unknown, channelId: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const platform = channelId === 'platform'

  if (/missing api key/i.test(raw) && platform && kind !== 'voice') {
    return `${KIND_LABEL[kind]}通道未配置平台密钥（STEPFUN_API_KEY），请改用自己的阶跃渠道或联系管理员`
  }
  if (isPlatformAudioUnavailable(err) && platform) {
    return `平台音频额度不足（上游 402），请稍后重试或改用自己的阶跃渠道`
  }
  if (kind === 'music') return `音乐生成失败：${raw}`
  if (kind === 'design') return `综合音频生成失败：${raw}`
  return raw
}

/**
 * 降级重放（`providerFallback` / `channelId:'platform'`）该用哪套凭证。
 *
 * ⚠️ 这里替换掉旧代码的 `createAudioProvider(undefined)` —— 那个调用只认
 * `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_TTS_MODEL`，会把 `stepaudio-3-*`
 * 这类模型名**静默发到 OpenAI 兼容网关**（典型静默错路由，且不报错）。
 *
 * - 阶跃模型 ⇒ 必须用 STEPFUN_* 凭证；缺 key 时**显式拒绝**，不退回 OPENAI_*。
 * - 非阶跃模型 ⇒ 完全沿用旧行为（OPENAI_*），保证存量路径逐字节不变。
 */
export function resolvePlatformAudioFallback(
  modelName: string,
  env?: PlatformCredentialEnv,
): { ok: true; credentials: { apiKey: string; baseUrl?: string } } | { ok: false; reason: string } {
  // 方舟 Seed-Audio（ark-http）：平台渠道尚未开放（定价档位待用户裁决）⇒ 不走平台回退。
  // 回退重放会把 Seed-Audio 模型名发给 OpenAI 兼容 TTS（错路由），比失败更坏。
  if (getModelEntryFromRows(currentCatalogEntries(), modelName)?.providerBinding === 'ark-http') {
    return {
      ok: false,
      reason:
        'Seed-Audio 1.5（方舟）暂不支持平台回退：请使用自己的方舟渠道（BYOK）重试，或改用其他音频模型',
    }
  }
  // VoiceStudio 本地引擎（P1 §4.1）：本地模型**不走平台回退**——回退重放会把
  // voicestudio-local 发到 OpenAI 兼容网关（错路由，模型在那边不存在）。显式拒绝
  // 并指路检查本地实例（与「禁静默错路由」家族纪律同源）。
  if (isVoiceStudioPlatformModel(modelName)) {
    return {
      ok: false,
      reason: 'VoiceStudio 本地引擎不走平台回退：请检查本地实例状态（OMNIVOICE_* env）或改用云端模型重试',
    }
  }
  const sf = resolveStepFunPlatformCredentials(modelName, env)
  if (sf) {
    if (!sf.apiKey) {
      return {
        ok: false,
        reason: `平台音频通道未配置密钥（STEPFUN_API_KEY），无法为 ${modelName} 走平台回退`,
      }
    }
    return { ok: true, credentials: { apiKey: sf.apiKey, baseUrl: sf.baseUrl } }
  }

  const vars = readPlatformCredentialEnv(env)
  if (!vars.openaiApiKey) {
    return {
      ok: false,
      reason: '平台音频通道未配置密钥（OPENAI_API_KEY / STEPFUN_API_KEY）',
    }
  }
  return {
    ok: true,
    credentials: { apiKey: vars.openaiApiKey, baseUrl: vars.openaiBaseUrl || undefined },
  }
}

/** 该模型是否走火山方舟 Content Generation（Seed-Audio 1.5）协议。 */
export function isArkAudioModel(modelName: string): boolean {
  return getModelEntryFromRows(currentCatalogEntries(), modelName)?.providerBinding === 'ark-http'
}

/**
 * Seed-Audio 1.5 的**结构化显式任务声明**校验（唯一判据处）。
 *
 * 三条硬判据（缺一即 400，不推断、不静默换道）：
 * 1. `task_type` 必填 —— 方舟四类任务互斥且无默认值；
 * 2. `task_type` 必须在本次入口允许的集合内（`run_audio_generation` 只放生成类任务；
 *    分轨/翻配走各自的专用工具，混用即拒 —— 否则又长成四类互斥 schema 的 god-tool）；
 * 3. `task_type` 必须出现在模型目录条目的 `audioTasks` 声明中（新能力必须显式登记）。
 */
export function assertSeedAudioTaskDeclared(
  modelName: string,
  taskType: string | undefined,
  allowed: readonly AudioTaskType[],
): AudioTaskType {
  if (!taskType || typeof taskType !== 'string') {
    throw new BadRequestException(
      `Seed-Audio 1.5 必须显式传 task_type（可选：${allowed.join(' | ')}）；该模型四类任务互斥且无默认值`,
    )
  }
  if (!(allowed as readonly string[]).includes(taskType)) {
    throw new BadRequestException(
      `task_type=${taskType} 不能走当前入口（本入口仅接受：${allowed.join(' | ')}）；分轨/翻配请用专用工具`,
    )
  }
  if (!supportsAudioTask(audioModelEntry(modelName), taskType as AudioTaskType)) {
    throw new BadRequestException(
      `模型 ${modelName} 未声明支持任务 ${taskType}（audioTasks 能力面为空或未含该任务）`,
    )
  }
  return taskType as AudioTaskType
}

/** 目录条目（缺失/目录外返回 undefined）。 */
export function audioModelEntry(modelName: string): StudioModelEntry | undefined {
  return getModelEntryFromRows(currentCatalogEntries(), modelName)
}

/** 平台渠道未开放的显式文案（定价档位待用户裁决前，Seed-Audio 仅 BYOK）。 */
export const SEED_AUDIO_PLATFORM_CLOSED_MESSAGE =
  'Seed-Audio 1.5 暂未开放平台渠道，请使用自己的火山方舟渠道（BYOK，baseUrl 指向方舟 API 地址）'

/**
 * Seed-Audio 失败文案：把可判读的原因原样带给用户（402 额度/鉴权/参数错各有措辞），
 * 不回退到「泛化 500」，不改写成平台口径。
 */
export function seedAudioFailureMessage(err: unknown, channelId: string): string {
  const raw = err instanceof Error ? err.message : String(err ?? '')
  if (/missing api key/i.test(raw)) {
    return channelId === 'platform'
      ? SEED_AUDIO_PLATFORM_CLOSED_MESSAGE
      : 'Seed-Audio 渠道缺少 API Key：请在渠道配置里填写火山方舟 API Key'
  }
  if (/\b(401|403)\b/.test(raw)) return `Seed-Audio 鉴权失败（请检查方舟 API Key 是否有效）：${raw}`
  if (/\b402\b/.test(raw)) return `Seed-Audio 上游额度不足（402）：${raw}`
  if (/\b429\b/.test(raw)) return `Seed-Audio 上游限流（429），请稍后重试：${raw}`
  return `Seed-Audio 生成失败：${raw}`
}

