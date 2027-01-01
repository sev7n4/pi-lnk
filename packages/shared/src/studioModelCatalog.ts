export type StudioModality = 'text' | 'image' | 'video' | 'audio'

/**
 * 音频节点内部的二阶分类。顶层模态仍是 `audio`（画布不新增节点类型）。
 * 缺省视作 `voice` ⇒ 存量节点与老路径行为逐字节不变。
 */
export type AudioKind = 'voice' | 'design' | 'music'

/**
 * 音频模型**结构化显式声明的任务能力**（Seed-Audio 1.5 / 方舟 Content Generation 起）。
 *
 * 为什么必须显式声明而不是从模型名/分类推断：
 * - 方舟四类任务互斥且**靠 `content[].role` 判别、无默认值**，混用即参数错；
 * - 生产已有 8 条「kind 与模型不匹配」的静默错配教训（见 daily 2026-12-31）；
 * - `audioKind`（voice/design/music）只是计费/UI 桶，**不表达**「能不能分轨/翻配」。
 *
 * 缺省（`audioTasks` 缺失）= 该模型仅有既有三分类默认能力面，**不**声明本表 ⇒ 新能力
 * 必须显式登记，未登记即拒绝（不静默放行）。
 */
export type AudioTaskType =
  | 'text_to_audio'
  | 'reference_audio'
  | 'reference_image'
  | 'reference_video'
  | 'separate_audio'
  | 'dubbing_video'

/**
 * - `native`：作为原生字段直传上游。
 * - `promptPrefix`：拼进**待朗读正文**前缀（仅限会把整段文本当内容朗读、且无情感参数的上游）。
 * - `instruction`：翻译成上游的**自然语言指导字段**（StepFun 的 `instruction`，≤500 字符）。
 *   与 `promptPrefix` 的区别是**它不会进入朗读内容** —— 混用会让设定被念出来。
 * - `metadataOnly`：不发送（进 `droppedFields` 对调用方可见，不静默吞）。
 */
export type ParamDisposition = 'native' | 'promptPrefix' | 'metadataOnly' | 'instruction'

import { decodeChannelModel, encodeChannelModel, PLATFORM_CHANNEL_ID } from './providerChannels'

export interface StudioVoiceOption {
  id: string
  label: string
}

export interface StudioModelEntry {
  modelKey: string
  displayName: string
  gatewayModelId: string
  modality: StudioModality
  // 2026-10-11：加 zhipu-http——#348 接智谱时只接了 admin controller 白名单，
  // 此处类型联合与 server 端 model-catalog-store 装载白名单漏接，导致 admin POST
  // zhipu-http 条目落库成功但被装载器当脏行静默跳过（目录缓存/镜像/用户快照
  // 永远看不到该模型）。binding 的运行时分发按模型名（cogvideox* → ZhipuVideoProvider），
  // 此值只作装载校验与能力清单投影。
  // 2026-11-24：加 voicestudio-http（VoiceStudio 本地引擎，P1）——装载白名单
  // （apps/server model-catalog-store + admin controller）必须同步加，防重蹈 #348。
  providerBinding:
    | 'gateway-openai-compat'
    | 'fal-http'
    | 'minimax-http'
    | 'zhipu-http'
    | 'voicestudio-http'
    // 2026-12-31：火山方舟 Content Generation（Seed-Audio 1.5）。非 OpenAI 兼容协议
    // （`POST /api/v3/contents/generations`，多产物 URL 响应）⇒ 独立 binding，
    // 装载白名单（model-catalog-store + admin controller）必须同步加（防 #348 重演）。
    | 'ark-http'
  /** 仅 `modality === 'audio'` 时存在；缺省视作 `voice` */
  audioKind?: AudioKind
  /**
   * 仅 `modality === 'audio'` 时存在：该模型**显式声明**支持的音频任务类
   * （见 `AudioTaskType`）。缺省 = 不声明任何新能力面（既有三分类模型不受影响）。
   * 消费方（studio.generateAudio / 新建工具）必须按本表校验请求的 `task_type`，
   * 未声明即显式拒绝（禁推断、禁静默换道）。
   */
  audioTasks?: readonly AudioTaskType[]
  voices?: StudioVoiceOption[]
  /** 字段名 → 处置；未列出的生成参数默认 metadataOnly */
  params: Record<string, ParamDisposition>
  defaults?: Record<string, string | number>
  /**
   * 每模态默认标记（model-ops Task 1）：DB 目录行的 `isDefault` 透传。
   * 种子常量 `STUDIO_MODEL_CATALOG` 恒不带此字段——resolveModelKeyFromRows 的
   * fallback 链据此把种子降级为 fallback（DB isDefault 优先）。写路径只有
   * admin `model-defaults` 端点与播种 migration（单写原则，全局约束 §1）。
   */
  isDefault?: boolean
}

const TEXT_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
}

// I* multi-ref strategy (native / primary_image / prompt_url_tags) is resolved by the generation adapter.
const IMAGE_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  size: 'native',
  n: 'native',
}

const VIDEO_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  duration: 'native',
  aspectRatio: 'native',
  resolution: 'native',
  image: 'native',
  crop: 'metadataOnly',
}

const SEED_AUDIO_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  voice: 'native',
  speed: 'native',
  // Conservative until gateway field mapping is verified.
  emotion: 'promptPrefix',
  language: 'promptPrefix',
  volume: 'metadataOnly',
  pitch: 'metadataOnly',
}

const MINIMAX_AUDIO_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  voice: 'native',
  speed: 'native',
  volume: 'native',
  pitch: 'native',
  emotion: 'native',
  language: 'promptPrefix',
}

/**
 * StepFun（阶跃星辰）TTS 参数处置。**依据官方 API 参考逐字段核对**（2026-10-06），
 * 不是按 OpenAI 形状类推：
 *
 * - `model` / `input` / `voice`：原生必填（voice 必填，无默认值）。
 * - `speed`（0.5–2）/ `volume`（0.1–2）：原生。
 * - `pitch`：**官方无此参数** ⇒ metadataOnly（丢弃并在 droppedFields 可见，不静默吞）。
 * - `emotion`：官方**没有**顶层 emotion；情感只能走 `voice_label.emotion`（仅 2.5/2/mini）
 *   或 `instruction`（仅 2.5/3）⇒ 走 `instruction` 通道（见 adapter 的 disposition 分支）。
 * - `language`：官方 `voice_label.language` 只支持粤语/四川话/日语，且 3-tts 明确禁用
 *   `voice_label` ⇒ 一律 metadataOnly。
 *
 * ⚠️ 为什么不把 `emotion` 标成 `promptPrefix`（仓内既有机制）：那是把「情绪=欢快」拼进
 * **待朗读正文**，StepFun 会照字念出来 ⇒ 用 promptPrefix 会让情绪设定变成朗读内容。
 */
const STEPFUN_TTS_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  voice: 'native',
  speed: 'native',
  volume: 'native',
  pitch: 'metadataOnly',
  emotion: 'instruction',
  language: 'metadataOnly',
}

/**
 * 综合音频（`stepaudio-3-gen-preview`）：`roles[]` + `scripts[]` + `instruction`
 * 全部原生直传 `POST /audio/generate`；无「待朗读正文」概念，故不走 promptPrefix 通道。
 */
const STEPFUN_DESIGN_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  roles: 'native',
  scripts: 'native',
  instruction: 'native',
  response_format: 'native',
}

/**
 * 音乐（`stepaudio-3-music-preview`）。⚠️ 上游字段名是 `model_id` 而非 `model`，
 * 由 `stepfun-audio.ts` 的 music provider 负责改名，此处仍声明 `model` 供 UI 归一。
 */
const STEPFUN_MUSIC_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  caption: 'native',
  lyrics: 'native',
  instrumental: 'native',
  temperature: 'native',
  top_k: 'native',
  response_format: 'native',
}

/**
 * Seed-Audio 1.5（火山方舟 `doubao-seed-audio-1-5-261128`）参数处置。
 * **依据官方 generate-audio-api.md 逐字段核对**（2026-12-31）：
 *
 * - `prompt` / `task_type` / `include` / `watermark` / `output_format` /
 *   `sample_rate` / `speech_rate` / `loudness_rate` / `pitch_rate`：原生（由
 *   `seed-audio-provider.ts` 映射为 `content[].text` / `audio_config.*` 等）。
 * - `voice`：原生（`speaker://<SPEAKER_ID>` 或音色 id，provider 映射到参考音频）。
 * - `speed` / `volume` / `pitch` / `emotion` / `language`：方舟**无对应参数**
 *   （语种由提示词/台词决定，情绪由提示词演绎）⇒ `metadataOnly`，进 `droppedFields`
 *   对调用方可见，**不静默吞**。
 */
const SEED_AUDIO_15_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  task_type: 'native',
  prompt: 'native',
  voice: 'native',
  include: 'native',
  watermark: 'native',
  output_format: 'native',
  sample_rate: 'native',
  speech_rate: 'native',
  loudness_rate: 'native',
  pitch_rate: 'native',
  speed: 'metadataOnly',
  volume: 'metadataOnly',
  pitch: 'metadataOnly',
  emotion: 'metadataOnly',
  language: 'metadataOnly',
}

/** Seed-Audio 1.5 声明的全部任务类（官方四类互斥任务，`role` 判别）。 */
export const SEED_AUDIO_15_TASKS: readonly AudioTaskType[] = [
  'text_to_audio',
  'reference_audio',
  'reference_image',
  'reference_video',
  'separate_audio',
  'dubbing_video',
]

/**
 * Seed-Audio 1.5 预置音色（`speaker://<id>`，复用豆包语音合成 2.0 音色表）。
 *
 * **依据**：官方《音频生成 API》指出预置音色 `speaker://` 取自《豆包语音合成模型 2.0
 * 音色列表》（2026-12-31 联网核对，id 形如 `zh_female_*_uranus_bigtts`）；本表是常用子集
 * （34 个，与官方/多家镜像清单交叉核对），完整 473 个以官方清单为准。
 *
 * ⚠️ `id` 存**裸 speaker_id**（不含 `speaker://` 前缀，与其它模型 voices 的 id 形态一致）；
 * 生成请求由 provider 统一加前缀（`buildSeedAudioGenerationRequest`）。
 * ⚠️ 音色 ID 计入「≤6 个参考音频」额度（含参考音频一起最多 6）。
 */
export const SEED_AUDIO_15_VOICES: StudioVoiceOption[] = [
  { id: 'zh_female_xiaohe_uranus_bigtts', label: '小何 2.0（中文）' },
  { id: 'zh_female_vv_uranus_bigtts', label: 'Vivi 2.0（中文·多语种）' },
  { id: 'zh_female_tuanzi_uranus_bigtts', label: '团子 2.0（中文）' },
  { id: 'zh_female_tianmeitaozi_uranus_bigtts', label: '甜美桃子 2.0（中文）' },
  { id: 'zh_female_tianmeixiaoyuan_uranus_bigtts', label: '甜美小源 2.0（中文）' },
  { id: 'zh_female_qingxinnvsheng_uranus_bigtts', label: '清新女声 2.0（中文）' },
  { id: 'zh_female_cancan_uranus_bigtts', label: '知性灿灿 2.0（中文）' },
  { id: 'zh_female_shuangkuaisisi_uranus_bigtts', label: '爽快思思 2.0（中文）' },
  { id: 'zh_female_linjianvhai_uranus_bigtts', label: '邻家女孩 2.0（中文）' },
  { id: 'zh_female_sajiaoxuemei_uranus_bigtts', label: '撒娇学妹 2.0（中文）' },
  { id: 'zh_female_peiqi_uranus_bigtts', label: '佩奇猪 2.0（中文）' },
  { id: 'zh_female_wenjingmaomao_uranus_bigtts', label: '文静毛毛 2.0（中文）' },
  { id: 'zh_female_zhixingnv_uranus_bigtts', label: '知性女声 2.0（中文）' },
  { id: 'zh_female_qingchezizi_uranus_bigtts', label: '清澈梓梓 2.0（中文）' },
  { id: 'zh_female_tianmeiyueyue_uranus_bigtts', label: '甜美悦悦 2.0（中文）' },
  { id: 'zh_female_xinlingjitang_uranus_bigtts', label: '心灵鸡汤 2.0（中文）' },
  { id: 'zh_female_roumeinvyou_uranus_bigtts', label: '柔美女友 2.0（中文）' },
  { id: 'zh_female_wenrouxiaoya_uranus_bigtts', label: '温柔小雅 2.0（中文）' },
  { id: 'zh_female_wuzetian_uranus_bigtts', label: '武则天 2.0（中文）' },
  { id: 'zh_female_gujie_uranus_bigtts', label: '顾姐 2.0（中文）' },
  { id: 'zh_female_shaoergushi_uranus_bigtts', label: '少儿故事 2.0（中文）' },
  { id: 'zh_male_m191_uranus_bigtts', label: '云舟 2.0（中文）' },
  { id: 'zh_male_taocheng_uranus_bigtts', label: '小天 2.0（中文）' },
  { id: 'zh_male_liufei_uranus_bigtts', label: '刘飞 2.0（中文）' },
  { id: 'zh_male_qingshuangnanda_uranus_bigtts', label: '清爽男大 2.0（中文）' },
  { id: 'zh_male_yuanboxiaoshu_uranus_bigtts', label: '渊博小叔 2.0（中文）' },
  { id: 'zh_male_yangguangqingnian_uranus_bigtts', label: '阳光青年 2.0（中文）' },
  { id: 'zh_male_wenrouxiaoge_uranus_bigtts', label: '温柔小哥 2.0（中文）' },
  { id: 'zh_male_dongfanghaoran_uranus_bigtts', label: '东方浩然 2.0（中文）' },
  { id: 'zh_male_tiancaitongsheng_uranus_bigtts', label: '天才童声 2.0（中文）' },
  { id: 'zh_male_guanggaojieshuo_uranus_bigtts', label: '广告解说 2.0（中文）' },
  { id: 'en_male_tim_uranus_bigtts', label: 'Tim 2.0（英语）' },
  { id: 'en_female_dacey_uranus_bigtts', label: 'Dacey 2.0（英语）' },
  { id: 'en_female_stokie_uranus_bigtts', label: 'Stokie 2.0（英语）' },
]

/**
 * 预置音色**声明表**（modelKey → 音色清单，能力面唯一注册处之一）。
 *
 * 与 `AUDIO_TASK_DECLARATIONS` 同因：DB 目录行的 `voices` 列在存量行上不会因种子更新
 * 回填（`seedModelCatalogEntries` 是 insert-only）⇒ 存量行 `voices=null` 时由
 * `modelCatalogRowToEntry` 按 modelKey 从本表回填。运营在后台显式写过 `voices` 的行
 * **以行值为准**（不覆盖运营配置）。
 */
export const AUDIO_VOICE_DECLARATIONS: Readonly<Record<string, readonly StudioVoiceOption[]>> = {
  'doubao-seed-audio-1-5': SEED_AUDIO_15_VOICES,
}

/** 按 modelKey 取预置音色声明（未登记返回 undefined）。 */
export function declaredAudioVoices(modelKey: string): readonly StudioVoiceOption[] | undefined {
  return AUDIO_VOICE_DECLARATIONS[modelKey]
}

/**
 * 音频任务能力**声明表**（modelKey → 显式声明的任务集合，能力面唯一注册处）。
 *
 * 为什么放代码而不是加 DB 列：任务面由**上游协议**决定（方舟四类任务互斥、靠
 * `content[].role` 判别），属协议能力而非运营配置。DB 目录行是「哪些模型上架」的
 * 真源，能力声明是「这个模型协议上能做什么」的真源；DB 行由 `modelCatalogRowToEntry`
 * 按 modelKey 取本表回填 `audioTasks`（行被运营改面后声明不丢）。
 * 新增支持某任务类的模型必须在此显式登记，未登记 ⇒ `supportsAudioTask` 为 false。
 */
export const AUDIO_TASK_DECLARATIONS: Readonly<Record<string, readonly AudioTaskType[]>> = {
  'doubao-seed-audio-1-5': SEED_AUDIO_15_TASKS,
}

/** 按 modelKey 取显式声明（未登记返回 undefined）。 */
export function declaredAudioTasks(modelKey: string): readonly AudioTaskType[] | undefined {
  return AUDIO_TASK_DECLARATIONS[modelKey]
}

/** `audioTasks` 能力面判定（唯一判据处；缺省 = 不支持）。 */
export function supportsAudioTask(
  entry: Pick<StudioModelEntry, 'audioTasks'> | undefined | null,
  task: AudioTaskType,
): boolean {
  return !!entry?.audioTasks?.includes(task)
}

/**
 * VoiceStudio（本地引擎）TTS 参数处置。**依据 VoiceStudio v0.5.8 源码
 * `backend/api/routers/openai_compat.py` SpeechRequest 逐字段核对 + P0 spike 实测**
 * （2026-11-24，spec: specs/2026-11-24-voicestudio-p1p2-implementation-spec.md §4）：
 *
 * - `model` / `input` / `voice` / `speed`：原生。
 * - `instructions`（**复数**）：VS 的自然语言演绎指导字段。pi-lnk 侧统一叫
 *   `instruction`（单数，与 StepFun 同名），由 `VoiceStudioTTSProvider` 做
 *   单→复数改名映射 —— 两上游同概念不同字段名，映射收口在 provider 一处。
 * - `emotion` / `volume` / `pitch`：VS **静默忽略**（spike 实测 pi-lnk 形态不报错
 *   但三字段无效果）⇒ 不发送。`emotion` 走 `instruction` 通道（复用 adapter 既有
 *   `EMOTION_INSTRUCTIONS` 措辞，禁造第二份情绪表）；volume/pitch `metadataOnly`
 *   （进 droppedFields 可见，不静默吞）。
 */
const VOICESTUDIO_AUDIO_PARAMS: Record<string, ParamDisposition> = {
  model: 'native',
  voice: 'native',
  speed: 'native',
  volume: 'metadataOnly',
  pitch: 'metadataOnly',
  emotion: 'instruction',
  language: 'metadataOnly',
}

/** VoiceStudio 本地引擎目录条目的 modelKey（路由种子行 / server 注入判据共用）。 */
export const VOICESTUDIO_MODEL_KEY = 'voicestudio-local'

/**
 * VoiceStudio 本地引擎目录条目（P1，2026-11-24）。
 *
 * ⚠️ **刻意不在 `STUDIO_MODEL_CATALOG` 常量数组里**：该常量被 web/agent 冷路径直读，
 * 而「env 未配置 ⇒ 模型不注册」（spec §4.1）是 server 运行时关切 —— 注入点在
 * apps/server `model-catalog-store`（`OMNIVOICE_BASE_URL` + `OMNIVOICE_API_KEY`
 * 双 env 齐备才把本条目并入种子播种与冷启动缓存）。常量目录保持纯净 ⇒
 * prod 未部署 VS 阶段合入后零用户可见影响，配 env 即自动启用。
 *
 * - `voices`：**保底静态表**（VS `GET /v1/audio/voices` 恒返回 OpenAI 标准别名 +
 *   `default`；spike 实测 `default` 可直用）。运行时音色同步由 server 拉取覆盖
 *   此表（「禁手抄表」的边界：VS 引擎私有音色/profile 不抄，标准别名只作拉取
 *   失败时的保底，保 dock 下拉非空）。
 * - `gatewayModelId: 'omnivoice'`：P0 spike 实测默认引擎（speech `model` 字段直通）。
 */
export const VOICESTUDIO_MODEL_ENTRY: StudioModelEntry = {
  modelKey: 'voicestudio-local',
  displayName: 'VoiceStudio 本地引擎',
  gatewayModelId: 'omnivoice',
  modality: 'audio',
  audioKind: 'voice',
  providerBinding: 'voicestudio-http',
  params: VOICESTUDIO_AUDIO_PARAMS,
  voices: [
    { id: 'default', label: '默认音色' },
    { id: 'alloy', label: 'Alloy' },
    { id: 'ash', label: 'Ash' },
    { id: 'ballad', label: 'Ballad' },
    { id: 'cedar', label: 'Cedar' },
    { id: 'coral', label: 'Coral' },
    { id: 'echo', label: 'Echo' },
    { id: 'fable', label: 'Fable' },
    { id: 'marin', label: 'Marin' },
    { id: 'nova', label: 'Nova' },
    { id: 'onyx', label: 'Onyx' },
    { id: 'sage', label: 'Sage' },
    { id: 'shimmer', label: 'Shimmer' },
    { id: 'verse', label: 'Verse' },
  ],
  defaults: { voice: 'default', speed: 1.0 },
}

export const STUDIO_MODEL_CATALOG: StudioModelEntry[] = [
  // Text (§3.1)
  {
    modelKey: 'agnes-2.0-flash',
    displayName: 'Agnes 2.0 Flash',
    gatewayModelId: 'agnes-2.0-flash',
    modality: 'text',
    providerBinding: 'gateway-openai-compat',
    params: TEXT_PARAMS,
  },
  {
    // 2027-01-01：Agnes 官方 2026-11-30 下线 agnes-2.5-flash（生产 500
    // get_channel_failed，GET /v1/models 已无该 id），按官方迁移指引切到
    // agnes-3.0-flash（天使用户体验价 ¥0/M，/v1/models 在售 + 生产 chat/completions 200）。
    // 纯函数 fallback（defaultModelKey('text')）依赖本条目存在——与 DB 目录双写一致。
    modelKey: 'agnes-3.0-flash',
    displayName: 'Agnes 3.0 Flash',
    gatewayModelId: 'agnes-3.0-flash',
    modality: 'text',
    providerBinding: 'gateway-openai-compat',
    params: TEXT_PARAMS,
  },
  /*
   * 2026-10-09 探活下架（agnes hub 无渠道，见 docs/superpowers/specs/2026-10-09-model-platform-hardening-design.md §2.4），
   * 上游开通后按 S1-1 探活对账结果重新上架。
   * 下架条目：gemini-3.1-flash / deepseek-v4 / gpt-5.5（恢复 = 原样重加条目，见总体规格 §6）。
   */

  // Image (§3.2)
  {
    modelKey: 'agnes-image-2.0-flash',
    displayName: 'Agnes Image 2.0 Flash',
    gatewayModelId: 'agnes-image-2.0-flash',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: IMAGE_PARAMS,
  },
  {
    modelKey: 'agnes-image-2.1-flash',
    displayName: 'Agnes Image 2.1 Flash',
    gatewayModelId: 'agnes-image-2.1-flash',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: IMAGE_PARAMS,
  },
  {
    modelKey: 'agnes-image-2.5-flash',
    displayName: 'Agnes Image 2.5 Flash',
    gatewayModelId: 'agnes-image-2.5-flash',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: IMAGE_PARAMS,
  },
  {
    modelKey: 'image2',
    displayName: 'Image2',
    gatewayModelId: 'gpt-image-2-official',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: { ...IMAGE_PARAMS, resolution: 'native', quality: 'native', refImages: 'native' },
    defaults: { resolution: '2K', quality: 'high' },
  },
  {
    modelKey: 'navo-pro',
    displayName: 'Navo Pro',
    gatewayModelId: 'navo-pro',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: IMAGE_PARAMS,
  },
  {
    modelKey: 'seedream-5.0-pro',
    displayName: 'Seedream 5.0 Pro',
    gatewayModelId: 'doubao-seedream-5-0-pro',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...IMAGE_PARAMS,
      resolution: 'native',
      refImages: 'native',
      n: 'metadataOnly',
      quality: 'metadataOnly',
    },
    defaults: { resolution: '2K' },
  },
  {
    modelKey: 'midjourney-8.1',
    displayName: 'Midjourney 8.1',
    gatewayModelId: 'midjourney-8.1',
    modality: 'image',
    providerBinding: 'gateway-openai-compat',
    params: IMAGE_PARAMS,
  },

  // Video (§3.3)
  {
    modelKey: 'agnes-video-v2.0',
    displayName: 'Agnes Video v2.0',
    gatewayModelId: 'agnes-video-v2.0',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      seed: 'native',
      negativePrompt: 'native',
    },
  },
  {
    modelKey: 'agnes-video-2.5-flash',
    displayName: 'Agnes Video 2.5 Flash',
    gatewayModelId: 'agnes-video-2.5-flash',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      seed: 'native',
    },
  },
  // 第4刀：非 Flash 2.5 上架（官方在售，videos≤1 + audios≤3 参考媒体扩展的载体；
  // 此前目录无此条目 ⇒ 能力位为死代码，用户不可选）。
  {
    modelKey: 'agnes-video-2.5',
    displayName: 'Agnes Video 2.5',
    gatewayModelId: 'agnes-video-2.5',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      seed: 'native',
    },
  },
  {
    modelKey: 'seedance-2.0-min',
    displayName: 'Seedance 2.0 Min',
    gatewayModelId: 'doubao-seedance-2.0-mini',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
    },
  },
  {
    modelKey: 'seedance-2.0',
    displayName: 'Seedance 2.0',
    gatewayModelId: 'doubao-seedance-2.0',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
    },
  },
  {
    modelKey: 'seedance-2.0-fast',
    displayName: 'Seedance 2.0 Fast',
    gatewayModelId: 'doubao-seedance-2.0-fast',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
    },
  },
  {
    modelKey: 'seedance-2.0-face',
    displayName: 'Seedance 2.0 Face',
    gatewayModelId: 'doubao-seedance-2.0-face',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
    },
  },
  {
    modelKey: 'seedance-2.5',
    displayName: 'Seedance 2.5',
    // 2026-12-07：上游（APIMart）实际 wire id（当年预留注释 update when GA id known）。
    // 火山名称 doubao-seedance-2-5，APIMart 调用须用 seedance-2.5。
    gatewayModelId: 'seedance-2.5',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
      taskType: 'native',
      draft: 'native',
    },
  },
  {
    modelKey: 'seedance-2.5-flash',
    displayName: 'Seedance 2.5 Flash',
    // 2026-12-07：上游（APIMart）实际 wire id = 连字符写法（文档明示带点的
    // seedance-2.5-flash 不被接受）。
    gatewayModelId: 'seedance-2-5-flash',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: {
      ...VIDEO_PARAMS,
      generateAudio: 'native',
      seed: 'native',
      refImages: 'native',
      refVideos: 'native',
      refAudios: 'native',
      taskType: 'native',
      draft: 'native',
    },
  },
  {
    modelKey: 'happyhose-1.1',
    displayName: 'Happyhose 1.1',
    gatewayModelId: 'happyhose-1.1',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: VIDEO_PARAMS,
  },
  {
    modelKey: 'wan-2.7',
    displayName: 'Wan 2.7',
    gatewayModelId: 'wan-2.7',
    modality: 'video',
    providerBinding: 'gateway-openai-compat',
    params: VIDEO_PARAMS,
  },
  {
    modelKey: 'h3-max-turbo',
    displayName: 'H3 Max Turbo (fal)',
    gatewayModelId: 'minimax/h3-max-turbo',
    modality: 'video',
    providerBinding: 'fal-http',
    params: VIDEO_PARAMS,
  },
  {
    modelKey: 'h3-max',
    displayName: 'H3 Max (fal)',
    gatewayModelId: 'minimax/h3-max',
    modality: 'video',
    providerBinding: 'fal-http',
    params: VIDEO_PARAMS,
  },
  {
    modelKey: 'minimax-h3',
    displayName: 'MiniMax H3',
    gatewayModelId: 'MiniMax-H3',
    modality: 'video',
    providerBinding: 'minimax-http',
    params: VIDEO_PARAMS,
  },

  // Audio (§3.4)
  {
    modelKey: 'seed-audio-1.0',
    displayName: 'Seed Audio 1.0',
    gatewayModelId: 'seed-audio-1.0',
    modality: 'audio',
    audioKind: 'voice',
    providerBinding: 'gateway-openai-compat',
    params: SEED_AUDIO_PARAMS,
    voices: [
      { id: 'seed-female-1', label: '女声 1' },
      { id: 'seed-male-1', label: '男声 1' },
      { id: 'seed-neutral-1', label: '中性 1' },
    ],
    defaults: { voice: 'seed-female-1', speed: 1.0 },
  },
  {
    modelKey: 'minimax-speech-2.8-hd',
    displayName: 'MiniMax Speech 2.8 HD',
    gatewayModelId: 'speech-2.8-hd',
    modality: 'audio',
    audioKind: 'voice',
    providerBinding: 'gateway-openai-compat',
    params: MINIMAX_AUDIO_PARAMS,
    voices: [
      { id: 'female-shaonv', label: '少女' },
      { id: 'male-qingnian', label: '青年男声' },
      { id: 'presenter_female', label: '女主播' },
    ],
    defaults: { voice: 'female-shaonv', speed: 1.0, volume: 1.0, pitch: 0 },
  },
  // ── StepFun（阶跃星辰）TTS ──
  // 生产实测（2026-10-06）：`POST {base}/audio/speech` 端点通、鉴权通过，仅余额不足（402）。
  // 单价 ¥0.9 / 万字符（全表最低）；音色 id 取自官方音色清单（**中文拼音风格**）。
  // ⚠️ 第三方聚合站文档给的是 `lively-girl` 这类英文 id，那是它自己的代理命名，
  // 直连 api.stepfun.com 用官方拼音 id，否则 400。
  {
    modelKey: 'step-tts-mini',
    displayName: 'Step TTS Mini（阶跃）',
    gatewayModelId: 'step-tts-mini',
    modality: 'audio',
    audioKind: 'voice',
    providerBinding: 'gateway-openai-compat',
    params: STEPFUN_TTS_PARAMS,
    voices: [
      { id: 'livelybreezy-female', label: '活力轻快' },
      { id: 'elegantgentle-female', label: '气质温婉' },
      { id: 'wenrounvsheng', label: '温柔女声' },
      { id: 'cixingnansheng', label: '磁性男声' },
      { id: 'yuanqinansheng', label: '元气男声' },
      { id: 'boyinnansheng', label: '播音男声' },
      { id: 'ruyananshi', label: '儒雅男士' },
      { id: 'linjiajiejie', label: '邻家姐姐' },
    ],
    defaults: { voice: 'livelybreezy-female', speed: 1.0, volume: 1.0 },
  },
  {
    modelKey: 'stepaudio-3-tts',
    displayName: 'StepAudio 3 TTS（阶跃·真人级）',
    gatewayModelId: 'stepaudio-3-tts',
    modality: 'audio',
    audioKind: 'voice',
    providerBinding: 'gateway-openai-compat',
    params: STEPFUN_TTS_PARAMS,
    // 音色 id 与 mini 同源（官方音色清单按「支持模型」列标注，3-tts 为最新代机型）。
    // 3-tts 独家能力：instruction 自然语言指导（≤500 字符）⇒ emotion 走该通道。
    voices: [
      { id: 'livelybreezy-female', label: '活力轻快' },
      { id: 'elegantgentle-female', label: '气质温婉' },
      { id: 'wenrounvsheng', label: '温柔女声' },
      { id: 'cixingnansheng', label: '磁性男声' },
      { id: 'yuanqinansheng', label: '元气男声' },
      { id: 'boyinnansheng', label: '播音男声' },
      { id: 'ruyananshi', label: '儒雅男士' },
      { id: 'linjiajiejie', label: '邻家姐姐' },
    ],
    defaults: { voice: 'livelybreezy-female', speed: 1.0, volume: 1.0 },
  },
  {
    modelKey: 'stepaudio-3-gen-preview',
    displayName: 'StepAudio 3 Gen（阶跃·综合音频）',
    gatewayModelId: 'stepaudio-3-gen-preview',
    modality: 'audio',
    audioKind: 'design',
    providerBinding: 'gateway-openai-compat',
    params: STEPFUN_DESIGN_PARAMS,
    defaults: { response_format: 'mp3' },
  },
  {
    modelKey: 'stepaudio-3-music-preview',
    displayName: 'StepAudio 3 Music（阶跃·音乐）',
    gatewayModelId: 'stepaudio-3-music-preview',
    modality: 'audio',
    audioKind: 'music',
    providerBinding: 'gateway-openai-compat',
    params: STEPFUN_MUSIC_PARAMS,
    defaults: { instrumental: 'true', response_format: 'mp3' },
  },
  // ── 火山方舟 Seed-Audio 1.5（2026-12-31 接入，BYOK 优先）──
  // 模型 ID 用官方 Model ID 明文（不是渠道别名），BYOK 渠道 baseUrl 指向
  // `https://ark.cn-beijing.volces.com/api/v3`。`audioKind: 'design'` 只决定
  // UI 分组/计费桶；**任务面能力**由 `audioTasks` 显式声明（四类互斥任务 +
  // 分轨/翻配），调用方必须带显式 `task_type`，服务端按本表校验，未声明即拒绝。
  {
    modelKey: 'doubao-seed-audio-1-5',
    displayName: 'Seed-Audio 1.5（火山方舟·BYOK）',
    gatewayModelId: 'doubao-seed-audio-1-5-261128',
    modality: 'audio',
    audioKind: 'design',
    providerBinding: 'ark-http',
    audioTasks: SEED_AUDIO_15_TASKS,
    voices: SEED_AUDIO_15_VOICES,
    params: SEED_AUDIO_15_PARAMS,
    defaults: { output_format: 'mp3' },
  },
]

const DEFAULT_MODEL_KEYS: Record<StudioModality, string> = {
  // ⚠️ 2027-01-01：agnes-2.5-flash 已于 2026-11-30 官方下线（500 get_channel_failed），
  // 默认切 agnes-3.0-flash（官方迁移目标 + /v1/models 在售 + 200 实测）——同 v2.0 视频模式：
  // 目录运营端点 DELETE 防呆以此常量判定默认模型，切默认是下架旧模型的前置。
  text: 'agnes-3.0-flash',
  image: 'agnes-image-2.1-flash',
  // ⚠️ 2026-10-10：agnes 官方已于 2026-09-25 下线 agnes-video-v2.0（分发渠道
  // 10-09 深夜才实际切断），目录运营端点 DELETE 防呆以此常量判定默认模型，
  // 默认必须指向仍在售的 agnes-video-2.5-flash 才能下架 v2.0。
  video: 'agnes-video-2.5-flash',
  audio: 'minimax-speech-2.8-hd',
}

export function listModels(modality: StudioModality): StudioModelEntry[] {
  return listModelsFromRows(STUDIO_MODEL_CATALOG, modality)
}

export function listModelsFromRows(rows: StudioModelEntry[], modality: StudioModality): StudioModelEntry[] {
  return rows.filter((entry) => entry.modality === modality)
}

export function listModelsByAudioKind(kind: AudioKind): StudioModelEntry[] {
  return listModelsByAudioKindFromRows(STUDIO_MODEL_CATALOG, kind)
}

export function listModelsByAudioKindFromRows(rows: StudioModelEntry[], kind: AudioKind): StudioModelEntry[] {
  return rows.filter((entry) => entry.modality === 'audio' && audioKindOf(entry) === kind)
}

/** 缺省视作 `voice` —— 缺省值的唯一判据处，勿在调用方各自 `?? 'voice'`。 */
export function audioKindOf(entry: Pick<StudioModelEntry, 'modality' | 'audioKind'>): AudioKind {
  return entry.audioKind ?? 'voice'
}

/**
 * 按 id 在**注入的 rows** 里查条目（S2-1a 抽取的纯函数内核）。**同时接受
 * `modelKey` 与 `gatewayModelId` 两种形态**，顺序：**modelKey 优先**。
 */
export function getModelEntryFromRows(
  rows: StudioModelEntry[],
  id: string,
): StudioModelEntry | undefined {
  const byModelKey = rows.find((entry) => entry.modelKey === id)
  if (byModelKey) return byModelKey
  return rows.find((entry) => entry.gatewayModelId === id)
}

/**
 * 按 id 查目录条目。**同时接受 `modelKey` 与 `gatewayModelId` 两种形态**。
 *
 * ⚠️ 2026-10-04：此前只比较 `entry.modelKey`，而生产 `GenerationRecord.model`
 * 存的是 gatewayModelId（如 `doubao-seedance-2.0-mini`）⇒ 查不到 ⇒
 * `resolveModelKey` 静默回退到默认条目 `agnes-video-v2.0` ⇒ Seedance 明明声明
 * `generateAudio:'native'` 却被判不支持而丢弃（16 次）。
 * 见 docs/superpowers/specs/2026-10-04-media-generation-audit.md §2.1
 *
 * 顺序：**modelKey 优先**。目录里`agnes-video-v2.0` 这类 id 同时出现在两个空间，
 * 必须靠优先级消歧（`studioModelCatalog.test.ts` 有对应回归锁）。
 */
export function getModelEntry(id: string): StudioModelEntry | undefined {
  return getModelEntryFromRows(STUDIO_MODEL_CATALOG, id)
}

export function defaultModelKey(modality: StudioModality): string {
  return DEFAULT_MODEL_KEYS[modality]
}

/**
 * 每模态默认模型键（model-ops Task 1）：**DB isDefault 行优先 → 种子常量 fallback**。
 * rows 由 server store 装载（软删已过滤）；`isDefault` 缺省/无命中即回落
 * `DEFAULT_MODEL_KEYS`（bootstrap 冷启动 / 空表兜底，种子降级为 fallback）。
 * 同一模态出现多行 isDefault 属非法配置——DB 层由部分唯一索引挡死；
 * 纯函数侧取**首个**命中（确定性）。
 */
export function resolveDefaultModelKeyFromRows(rows: StudioModelEntry[], modality: StudioModality): string {
  const dbDefault = rows.find((entry) => entry.modality === modality && entry.isDefault === true)
  return dbDefault?.modelKey ?? DEFAULT_MODEL_KEYS[modality]
}

/**
 * `resolveModelKey` 的纯函数内核（S2-1a）：rows 注入形态。
 *
 * 行为与旧 `resolveModelKey` 实现**逐 case 一致**（旧实现体原样搬迁，仅把
 * 目录查找换成 rows 注入）；shared 包无 DB，server 端 DB 包装器
 * （apps/server `model-catalog-store.ts`）查表后调它，web/agent 仍走常量薄壳。
 */
export function resolveModelKeyFromRows(
  rows: StudioModelEntry[],
  modality: StudioModality,
  requested?: string | null,
): { modelKey: string; entry: StudioModelEntry; fallback: boolean } {
  // model-ops Task 1 fallback 链：DB isDefault 行优先 → 种子常量兜底。
  // ⚠️ fallbackEntry 允许 undefined（rows 子集注入形态下 fallback 键可能不在子集）——
  // 旧行为用 `!` 非空断言掩盖这一点（运行时同样返回 undefined）；升级只换默认键来源，
  // 不改该边界（调用方只消费 modelKey/fallback 时不受理影响）。
  const fallbackKey = resolveDefaultModelKeyFromRows(rows, modality)
  const fallbackEntry = getModelEntryFromRows(rows, fallbackKey) ?? getModelEntryFromRows(rows, DEFAULT_MODEL_KEYS[modality])
  const asEntry = fallbackEntry as StudioModelEntry
  if (!requested) {
    return { modelKey: fallbackKey, entry: asEntry, fallback: false }
  }
  const entry = getModelEntryFromRows(rows, requested)
  if (entry?.modality === modality) {
    // ⚠️ 返回目录里的规范 modelKey，而不是 `requested` 原文：
    // 调用方可能传的是 gatewayModelId，原样返回会让下游拿到非规范 id。
    return { modelKey: entry.modelKey, entry, fallback: false }
  }
  return { modelKey: fallbackKey, entry: asEntry, fallback: true }
}

export function resolveModelKey(
  modality: StudioModality,
  requested?: string | null,
): { modelKey: string; entry: StudioModelEntry; fallback: boolean } {
  return resolveModelKeyFromRows(STUDIO_MODEL_CATALOG, modality, requested)
}

/**
 * 模型 ref 归一（SSOT）：把「裸模型名 / 已编码 ref / 空值」统一成一种可比较的形态。
 *
 * 调用方（agent 的 update_node、web 的 resolveGenerationModel）**必须**检查 `fallback`：
 * 它为 true 说明裸名不在目录中，此时返回的 ref 是**默认模型**而非用户要的那个——
 * 静默采用会把「设错了模型」伪装成「设置成功」。
 */
export function normalizeModelRef(
  modality: StudioModality,
  raw?: string | null,
): { ref: string; channelId: string; modelName: string; fallback: boolean } | null {
  return normalizeModelRefFromRows(STUDIO_MODEL_CATALOG, modality, raw)
}

/**
 * `normalizeModelRef` 的纯函数内核（S2-1b）：rows 注入形态。
 * 行为与常量版逐 case 一致；web 归一层（下发目录驱动）与 server 调用方共用，
 * 判定 SSOT 仍在本文件，勿在调用方重写。
 */
export function normalizeModelRefFromRows(
  rows: StudioModelEntry[],
  modality: StudioModality,
  raw?: string | null,
): { ref: string; channelId: string; modelName: string; fallback: boolean } | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const decoded = decodeChannelModel(trimmed)
  if (decoded) {
    return {
      ref: trimmed,
      channelId: decoded.channelId,
      modelName: decoded.modelName,
      fallback: false,
    }
  }
  const { modelKey, fallback } = resolveModelKeyFromRows(rows, modality, trimmed)
  return {
    ref: encodeChannelModel(PLATFORM_CHANNEL_ID, modelKey),
    channelId: PLATFORM_CHANNEL_ID,
    modelName: modelKey,
    fallback,
  }
}

/**
 * modelKey 是否是某模态的目录默认（S2-1b）。server 端运营端点的 DELETE
 * 用它做防呆：默认模型被下架会让 `resolveModelKey` 的确定性 fallback
 * 悬空（找不到 fallback 条目），所以禁止通过后台软删默认模型。
 */
export function isDefaultModelKey(modelKey: string): boolean {
  return (Object.values(DEFAULT_MODEL_KEYS) as string[]).includes(modelKey)
}
