import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { isMiniMaxBaseUrl } from '@lnkpi/agent'
import {
  defaultModelKey,
  encodeChannelModel,
  resolvePulledModelCapability,
  type ApiCallFormat,
  type ModelCapability,
  type StudioModality,
  type StudioModelEntry,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { CryptoService } from './crypto.service'
import type { ChannelModelPricing } from './model-cost'
import {
  currentCatalogEntries,
  isModelCatalogVersionChanged,
  loadModelCatalogRows,
  markModelCatalogVersionApplied,
  readModelCatalogVersion,
  refreshModelCatalogCache,
} from './model-catalog-store'
import { planPlatformChannelSync, preserveModelAvailability } from './audio-model-backfill'
import {
  planDisabledModelsOnPreferencesUpdate,
  planUserSelectableSyncRow,
} from './model-catalog-sync'
import type { ModelAvailability } from './upstream-probe-logic'
import { assertSafeOutboundUrl } from './ssrf'
import { WebdavService } from './webdav.service'
import { ChannelEgressError, fetchChannelModels } from './outbound-fetch'

export const PLATFORM_CHANNEL_ID = 'platform'

export type ChannelModelEntry = {
  name: string
  capability: ModelCapability
  /**
   * S1-1 探活对账三态。仅平台渠道镜像使用：播种/对齐写入新条目给 `'unknown'`，
   * 探活器是唯一置 `'unavailable'` 的写入方；用户渠道条目不带此字段
   * （旧数据缺字段读为 unknown）。
   */
  availability?: ModelAvailability
  /**
   * P1：单模型费率（USD/百万 token，键带 PerM 后缀）。写入面 = 渠道 create/update DTO；
   * 读取面 = resolveChannelModelCost（校验也只在读取面做，重建路径原样透传）。
   */
  pricing?: ChannelModelPricing
}

export type ChannelPublic = {
  id: string
  name: string
  apiFormat: ApiCallFormat
  baseUrl: string
  models: ChannelModelEntry[]
  hasApiKey: boolean
  apiKeyMask?: string
  readOnly: boolean
  createdAt: Date
  updatedAt: Date
}

export type PreferencesPublic = {
  selectableImageModels: string[]
  selectableVideoModels: string[]
  selectableTextModels: string[]
  selectableAudioModels: string[]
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
  systemPrompt: string | null
  /**
   * 授权自动生成（规格 2026-11-22-generation-auto-approve-gate-design §3.2）：
   * `manual` = 未授权（每次确认，缺省）；`auto` = 已授权（image/audio 免确认）。
   * 账号级、跨设备；判定仍在服务端（客户端不可传入 tier）。
   */
  autoApproveGenerations: 'manual' | 'auto'
}

export type WebdavPublic = {
  url: string
  directory: string
  username: string
  hasPassword: boolean
  connectionMode: 'proxy'
  lastSyncedAt: Date | null
}

export type CreateChannelInput = {
  name: string
  apiFormat: ApiCallFormat
  baseUrl: string
  apiKey?: string
  models?: ChannelModelEntry[]
}

export type UpdateChannelInput = {
  name?: string
  apiFormat?: ApiCallFormat
  baseUrl?: string
  apiKey?: string
  clearApiKey?: boolean
  models?: ChannelModelEntry[]
}

export type UpdatePreferencesInput = {
  selectableImageModels?: string[]
  selectableVideoModels?: string[]
  selectableTextModels?: string[]
  selectableAudioModels?: string[]
  defaultImageModel?: string
  defaultVideoModel?: string
  defaultTextModel?: string
  defaultAudioModel?: string
  canvasImageCount?: number
  defaultImageAspect?: string
  defaultImageResolution?: string
  defaultVideoAspect?: string
  defaultVideoDuration?: number
  defaultVideoResolution?: string
  defaultVideoCrop?: string
  audioVoice?: string
  audioFormat?: string
  audioSpeed?: number
  audioInstructions?: string | null
  systemPrompt?: string | null
  /** 授权自动生成：`manual` | `auto`（service 内做白名单校验，非法值 400）。 */
  autoApproveGenerations?: string
}

export type UpdateWebdavInput = {
  url?: string
  directory?: string
  username?: string
  password?: string
  clearPassword?: boolean
}

type ChannelRow = {
  id: string
  userId: string | null
  name: string
  apiFormat: string
  baseUrl: string
  encryptedApiKey: string | null
  iv: string | null
  authTag: string | null
  keyVersion: number
  models: string
  createdAt: Date
  updatedAt: Date
}

function parseModelsJson(raw: string): ChannelModelEntry[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is ChannelModelEntry =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as ChannelModelEntry).name === 'string' &&
        typeof (item as ChannelModelEntry).capability === 'string',
    )
  } catch {
    return []
  }
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

function maskApiKey(plaintext: string): string {
  if (plaintext.length <= 4) return '••••'
  const prefix = plaintext.slice(0, Math.min(3, plaintext.length - 4))
  return `${prefix}…${plaintext.slice(-4)}`
}

/**
 * 平台渠道**可上架**的目录条目（2026-12-31 加）。
 *
 * `providerBinding === 'ark-http'`（Seed-Audio 1.5）在平台渠道定价档位拍板前是
 * **BYOK 专属**：若进平台镜像/默认可选集，用户会在下拉里选到它，但每次生成都必被
 * 平台门禁拒绝（dead option —— A2-3 同源红线「宁可少给也不给点了必失败的」）。
 * 用户用自己的渠道（渠道模型列表手填 `doubao-seed-audio-1-5`）不受影响。
 * 平台渠道开放时删本过滤并接定价档位。
 */
function platformPublishableEntries(): StudioModelEntry[] {
  return currentCatalogEntries().filter((entry) => entry.providerBinding !== 'ark-http')
}

function catalogModels(): ChannelModelEntry[] {
  // S2-1b：对齐目标改读 DB 目录缓存（种子播种 + 后台写端点都会刷新缓存），
  // 运营后台新增/下架条目进入下一次 provider 调用的镜像对齐。
  return platformPublishableEntries().map((entry) => ({
    name: entry.modelKey,
    capability: entry.modality,
    // S1-1：播种/对齐写入的新条目统一 unknown —— 探活器是唯一置 unavailable 的写入方。
    availability: 'unknown',
  }))
}

/** Turn undici/network fetch failures into actionable BYOK pull-models errors. */
export function formatPullModelsFetchError(err: unknown, host: string): string {
  if (err instanceof ChannelEgressError) return err.message
  const root = err instanceof Error && err.cause instanceof Error ? err.cause : err
  const code =
    root && typeof root === 'object' && 'code' in root ? String((root as { code?: string }).code) : ''
  const message = root instanceof Error ? root.message : String(root ?? 'fetch failed')

  if (code === 'UND_ERR_CONNECT_TIMEOUT' || /connect timeout/i.test(message)) {
    return `无法连接渠道网关 ${host}（连接超时）。请检查服务器出网、DNS、防火墙，或配置 HTTPS 代理后重试。`
  }
  if (code === 'ENOTFOUND' || /getaddrinfo/i.test(message)) {
    return `无法解析渠道网关域名 ${host}（DNS 失败）。请检查 Base URL 是否正确。`
  }
  if (code === 'ECONNREFUSED') {
    return `渠道网关 ${host} 拒绝连接。请检查 Base URL 端口与服务是否可用。`
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') {
    return `渠道网关 ${host} TLS 证书校验失败（${code}）。`
  }
  return `无法连接渠道网关 ${host}：${message}`
}

function defaultSelectableFor(modality: StudioModality): string[] {
  // S2-1b：同 catalogModels，对齐目标读 DB 目录缓存（#306 快照对齐语义不变）。
  return platformPublishableEntries()
    .filter((entry) => entry.modality === modality)
    .map((entry) => encodeChannelModel(PLATFORM_CHANNEL_ID, entry.modelKey))
}

/** 当前目录的全量编码清单（按 modality 分桶）—— 自动对齐的目标态。 */
function catalogEncodedByModality(): Record<StudioModality, string[]> {
  return {
    image: defaultSelectableFor('image'),
    video: defaultSelectableFor('video'),
    text: defaultSelectableFor('text'),
    audio: defaultSelectableFor('audio'),
  }
}

function defaultPreferencesData(userId: string) {
  return {
    userId,
    selectableImageModels: JSON.stringify(defaultSelectableFor('image')),
    selectableVideoModels: JSON.stringify(defaultSelectableFor('video')),
    selectableTextModels: JSON.stringify(defaultSelectableFor('text')),
    selectableAudioModels: JSON.stringify(defaultSelectableFor('audio')),
    disabledModels: '[]',
    defaultImageModel: encodeChannelModel(PLATFORM_CHANNEL_ID, defaultModelKey('image')),
    defaultVideoModel: encodeChannelModel(PLATFORM_CHANNEL_ID, defaultModelKey('video')),
    defaultTextModel: encodeChannelModel(PLATFORM_CHANNEL_ID, defaultModelKey('text')),
    defaultAudioModel: encodeChannelModel(PLATFORM_CHANNEL_ID, defaultModelKey('audio')),
    canvasImageCount: 3,
    defaultImageAspect: '16:9',
    defaultImageResolution: '1K',
    defaultVideoAspect: '16:9',
    defaultVideoDuration: 5,
    defaultVideoResolution: '720p',
    defaultVideoCrop: 'none',
    audioVoice: 'female-shaonv',
    audioFormat: 'mp3',
    audioSpeed: 1,
    audioInstructions: null as string | null,
    systemPrompt: null as string | null,
    // 授权自动生成：缺省未授权（每次确认）——账号级偏好，服务端裁决。
    autoApproveGenerations: 'manual',
  }
}

@Injectable()
export class ProviderService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(WebdavService) private readonly webdav: WebdavService,
  ) {}

  async bootstrap(userId: string) {
    const platformChannel = await this.ensurePlatformChannel()
    const { row: preferences } = await this.ensurePreferences(userId)
    const userChannels = await this.prisma.providerChannel.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    })
    const webdavRow = await this.prisma.userWebdavConfig.findUnique({ where: { userId } })

    return {
      platformChannel: this.toPublicChannel(platformChannel, { readOnly: true }),
      channels: userChannels.map((ch) => this.toPublicChannel(ch, { readOnly: false })),
      preferences: this.toPublicPreferences(preferences),
      webdav: this.toPublicWebdav(webdavRow),
      // S2-1b（spec §3.2）：web 目录来源切换——目录条目随既有 bootstrap 响应下发
      //（方案 A，payload 两案裁决见 web 侧 studioModels.ts 头注释），不新增轮询通道。
      catalog: await loadModelCatalogRows(this.prisma),
    }
  }

  async createChannel(userId: string, input: CreateChannelInput) {
    const name = this.assertChannelName(input.name)
    if (input.apiFormat !== 'openai' && input.apiFormat !== 'gemini') {
      throw new BadRequestException('apiFormat must be openai or gemini')
    }

    const baseUrl = this.safeOutboundUrl(input.baseUrl).toString()
    await this.assertUniqueChannelName(userId, name)

    const keyFields = this.encryptOptionalSecret(input.apiKey)
    const row = await this.prisma.providerChannel.create({
      data: {
        userId,
        name,
        apiFormat: input.apiFormat,
        baseUrl,
        models: JSON.stringify(input.models ?? []),
        ...keyFields,
      },
    })
    return this.toPublicChannel(row, { readOnly: false })
  }

  async updateChannel(userId: string, id: string, input: UpdateChannelInput) {
    if (id === PLATFORM_CHANNEL_ID) {
      throw new ForbiddenException('platform channel is read-only')
    }
    const existing = await this.requireUserChannel(userId, id)

    const data: Record<string, unknown> = {}
    if (input.name !== undefined) {
      const name = this.assertChannelName(input.name)
      if (name !== existing.name) {
        await this.assertUniqueChannelName(userId, name)
      }
      data.name = name
    }
    if (input.apiFormat !== undefined) {
      if (input.apiFormat !== 'openai' && input.apiFormat !== 'gemini') {
        throw new BadRequestException('apiFormat must be openai or gemini')
      }
      data.apiFormat = input.apiFormat
    }
    if (input.baseUrl !== undefined) {
      data.baseUrl = this.safeOutboundUrl(input.baseUrl).toString()
    }
    if (input.models !== undefined) {
      data.models = JSON.stringify(input.models)
    }

    if (input.clearApiKey === true) {
      Object.assign(data, {
        encryptedApiKey: null,
        iv: null,
        authTag: null,
        keyVersion: 1,
      })
    } else if (input.apiKey !== undefined && input.apiKey !== '') {
      Object.assign(data, this.encryptOptionalSecret(input.apiKey))
    }

    const row = await this.prisma.providerChannel.update({
      where: { id: existing.id },
      data,
    })
    return this.toPublicChannel(row, { readOnly: false })
  }

  async deleteChannel(userId: string, id: string) {
    if (id === PLATFORM_CHANNEL_ID) {
      throw new ForbiddenException('platform channel cannot be deleted')
    }
    await this.requireUserChannel(userId, id)
    await this.prisma.providerChannel.delete({ where: { id } })
    return { id }
  }

  async pullModels(userId: string, id: string) {
    const channel =
      id === PLATFORM_CHANNEL_ID
        ? await this.ensurePlatformChannel()
        : await this.requireUserChannel(userId, id)

    if (id === PLATFORM_CHANNEL_ID) {
      // S1-1：整体重建镜像时保留既有 availability（绝不重置已灰显条目）。
      const models = preserveModelAvailability(parseModelsJson(channel.models), catalogModels())
      const row = await this.prisma.providerChannel.update({
        where: { id: PLATFORM_CHANNEL_ID },
        data: { models: JSON.stringify(models) },
      })
      return this.toPublicChannel(row, { readOnly: true })
    }

    if (channel.apiFormat !== 'openai') {
      throw new BadRequestException('pull-models currently supports openai format only')
    }

    let apiKey = ''
    if (channel.encryptedApiKey && channel.iv && channel.authTag) {
      apiKey = this.crypto.decrypt({
        ciphertext: channel.encryptedApiKey,
        iv: channel.iv,
        authTag: channel.authTag,
        keyVersion: channel.keyVersion,
      })
    }
    if (!apiKey) throw new BadRequestException('apiKey is required to pull models')

    const base = this.safeOutboundUrl(channel.baseUrl)
    const modelsUrl = new URL(base.toString().replace(/\/?$/, '/') + 'models')
    this.safeOutboundUrl(modelsUrl.toString())

    let response: Response
    try {
      const outcome = await fetchChannelModels(modelsUrl, {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      })
      response = outcome.response
    } catch (err) {
      throw new BadRequestException(formatPullModelsFetchError(err, modelsUrl.hostname))
    }
    if (response.status >= 300 && response.status < 400) {
      throw new BadRequestException('redirects are not allowed when pulling models')
    }
    if (!response.ok) {
      const snippet = (await response.text()).replace(/\s+/g, ' ').slice(0, 240)
      throw new BadRequestException(
        `failed to pull models from ${modelsUrl.hostname} (HTTP ${response.status})${snippet ? `: ${snippet}` : ''}`,
      )
    }

    const body = (await response.json()) as { data?: Array<{ id?: string }> }
    // P1 修复：重建按 name 保留既有 capability（探活能力解析输入）与 pricing（费率手工数据，
    // pull-models 绝不抹除——校验由读取面 resolveChannelModelCost 负责）。
    const previousByName: Record<
      string,
      { capability: ModelCapability; pricing?: ChannelModelPricing }
    > = {}
    try {
      const existing = JSON.parse(channel.models || '[]') as ChannelModelEntry[]
      for (const entry of existing) {
        if (entry?.name && entry.capability) {
          previousByName[entry.name] = {
            capability: entry.capability,
            ...(typeof entry.pricing === 'object' && entry.pricing !== null
              ? { pricing: entry.pricing }
              : {}),
          }
        }
      }
    } catch {
      // ignore malformed stored models
    }
    const previousCapability: Record<string, ModelCapability> = {}
    for (const [name, prev] of Object.entries(previousByName)) {
      previousCapability[name] = prev.capability
    }

    const models: ChannelModelEntry[] = (body.data ?? [])
      .map((item) => item.id)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .map((name) => ({
        name,
        capability: resolvePulledModelCapability(name, previousCapability),
        ...(previousByName[name]?.pricing !== undefined
          ? { pricing: previousByName[name]!.pricing }
          : {}),
      }))

    if (isMiniMaxBaseUrl(channel.baseUrl)) {
      const names = new Set(models.map((entry) => entry.name))
      for (const [name, prev] of Object.entries(previousByName)) {
        if (!names.has(name)) {
          models.push({
            name,
            capability: prev.capability,
            ...(prev.pricing !== undefined ? { pricing: prev.pricing } : {}),
          })
          names.add(name)
        }
      }
      const hasOfficialH3 = [...names].some((name) => /^minimax-h3$/i.test(name))
      if (!hasOfficialH3) {
        models.push({ name: 'minimax-h3', capability: 'video' })
      } else {
        for (const entry of models) {
          if (/^minimax-h3$/i.test(entry.name)) entry.capability = 'video'
        }
      }
    }

    const row = await this.prisma.providerChannel.update({
      where: { id: channel.id },
      data: { models: JSON.stringify(models) },
    })
    return this.toPublicChannel(row, { readOnly: false })
  }

  /**
   * 逐渠道拉取模型；失败不再被静默吞掉，而是回传 `failures` 供 UI 如实展示。
   * `channels` 保持全量（失败渠道返回最新落库态），兼容旧调用方只读 `data` 数组。
   */
  async pullAllModels(userId: string): Promise<{
    channels: ChannelPublic[]
    failures: Array<{ id: string; name: string; error: string }>
  }> {
    const channels = await this.prisma.providerChannel.findMany({ where: { userId } })
    const results: ChannelPublic[] = []
    const failures: Array<{ id: string; name: string; error: string }> = []
    for (const channel of channels) {
      try {
        results.push(await this.pullModels(userId, channel.id))
      } catch (err) {
        const fresh = await this.prisma.providerChannel.findUnique({ where: { id: channel.id } })
        results.push(this.toPublicChannel(fresh ?? channel, { readOnly: false }))
        failures.push({
          id: channel.id,
          name: channel.name,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return { channels: results, failures }
  }

  async updatePreferences(userId: string, input: UpdatePreferencesInput) {
    const { row: current, syncAdded } = await this.ensurePreferences(userId)

    if (input.canvasImageCount !== undefined) {
      if (
        !Number.isInteger(input.canvasImageCount) ||
        input.canvasImageCount < 1 ||
        input.canvasImageCount > 15
      ) {
        throw new BadRequestException('canvasImageCount must be an integer between 1 and 15')
      }
    }
    if (input.defaultVideoDuration !== undefined) {
      if (
        !Number.isInteger(input.defaultVideoDuration) ||
        input.defaultVideoDuration < 5 ||
        input.defaultVideoDuration > 15
      ) {
        throw new BadRequestException('defaultVideoDuration must be an integer between 5 and 15')
      }
    }
    // 授权自动生成：枚举白名单校验（manual/auto），非法值直接拒——避免脏值落库后
    // 判定侧被迫兜底成 manual（静默丢用户意图）。
    if (
      input.autoApproveGenerations !== undefined &&
      input.autoApproveGenerations !== 'manual' &&
      input.autoApproveGenerations !== 'auto'
    ) {
      throw new BadRequestException('autoApproveGenerations must be manual or auto')
    }

    const data: Record<string, unknown> = {}
    if (input.selectableImageModels !== undefined) {
      data.selectableImageModels = JSON.stringify(input.selectableImageModels)
    }
    if (input.selectableVideoModels !== undefined) {
      data.selectableVideoModels = JSON.stringify(input.selectableVideoModels)
    }
    if (input.selectableTextModels !== undefined) {
      data.selectableTextModels = JSON.stringify(input.selectableTextModels)
    }
    if (input.selectableAudioModels !== undefined) {
      data.selectableAudioModels = JSON.stringify(input.selectableAudioModels)
    }
    // P1：从 prev/next 全量列表 diff 推导显式停用清单（前端本来就全量 PUT，零前端改动）。
    // syncAdded 必须从 prev 侧排除 —— bootstrap 刚并入、用户草稿加载于并入之前的模型
    // 不在保存请求里，那不是「主动停用」。
    const nextByModality: Partial<Record<StudioModality, string[]>> = {}
    if (input.selectableImageModels !== undefined) nextByModality.image = input.selectableImageModels
    if (input.selectableVideoModels !== undefined) nextByModality.video = input.selectableVideoModels
    if (input.selectableTextModels !== undefined) nextByModality.text = input.selectableTextModels
    if (input.selectableAudioModels !== undefined) nextByModality.audio = input.selectableAudioModels
    if (Object.keys(nextByModality).length > 0) {
      const diff = planDisabledModelsOnPreferencesUpdate(
        current,
        nextByModality,
        catalogEncodedByModality(),
        syncAdded,
      )
      if (diff.changed) data.disabledModels = JSON.stringify(diff.target)
    }
    for (const key of [
      'defaultImageModel',
      'defaultVideoModel',
      'defaultTextModel',
      'defaultAudioModel',
      'canvasImageCount',
      'defaultImageAspect',
      'defaultImageResolution',
      'defaultVideoAspect',
      'defaultVideoDuration',
      'defaultVideoResolution',
      'defaultVideoCrop',
      'audioVoice',
      'audioFormat',
      'audioSpeed',
      'audioInstructions',
      'systemPrompt',
      'autoApproveGenerations',
    ] as const) {
      if (input[key] !== undefined) data[key] = input[key]
    }

    const row = await this.prisma.userAiPreferences.update({
      where: { userId },
      data,
    })
    return this.toPublicPreferences(row)
  }

  async updateWebdav(userId: string, input: UpdateWebdavInput) {
    if (input.url !== undefined && input.url.trim()) {
      this.safeOutboundUrl(input.url)
    }

    const existing = await this.prisma.userWebdavConfig.findUnique({ where: { userId } })
    const createBase = {
      userId,
      url: input.url ?? '',
      directory: input.directory ?? '',
      username: input.username ?? '',
      connectionMode: 'proxy',
      lastSyncedAt: null as Date | null,
      encryptedPassword: null as string | null,
      iv: null as string | null,
      authTag: null as string | null,
      keyVersion: 1,
    }

    let passwordFields: {
      encryptedPassword: string | null
      iv: string | null
      authTag: string | null
      keyVersion: number
    } = {
      encryptedPassword: existing?.encryptedPassword ?? null,
      iv: existing?.iv ?? null,
      authTag: existing?.authTag ?? null,
      keyVersion: existing?.keyVersion ?? 1,
    }

    if (input.clearPassword === true) {
      passwordFields = {
        encryptedPassword: null,
        iv: null,
        authTag: null,
        keyVersion: 1,
      }
    } else if (input.password !== undefined && input.password !== '') {
      const enc = this.crypto.encrypt(input.password)
      passwordFields = {
        encryptedPassword: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        keyVersion: enc.keyVersion,
      }
    }

    const row = await this.prisma.userWebdavConfig.upsert({
      where: { userId },
      create: {
        ...createBase,
        ...passwordFields,
        url: input.url ?? '',
        directory: input.directory ?? '',
        username: input.username ?? '',
      },
      update: {
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.directory !== undefined ? { directory: input.directory } : {}),
        ...(input.username !== undefined ? { username: input.username } : {}),
        connectionMode: 'proxy',
        ...passwordFields,
      },
    })
    return this.toPublicWebdav(row)
  }

  async testWebdav(userId: string) {
    const creds = await this.requireWebdavCredentials(userId)
    return this.webdav.testConnection(creds)
  }

  async syncWebdav(userId: string) {
    const creds = await this.requireWebdavCredentials(userId)
    const sessions = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    })

    // MVP sync payload: session list only — never API keys or encrypted secrets
    const payload = {
      exportedAt: new Date().toISOString(),
      sessions: sessions.map((s) => ({
        id: s.id,
        title: s.title,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
    }

    await this.webdav.uploadJson(creds, 'sessions.json', payload)

    const row = await this.prisma.userWebdavConfig.update({
      where: { userId },
      data: { lastSyncedAt: new Date() },
    })
    return this.toPublicWebdav(row)
  }

  private async requireWebdavCredentials(userId: string) {
    const row = await this.prisma.userWebdavConfig.findUnique({ where: { userId } })
    if (!row?.url?.trim()) {
      throw new BadRequestException('WebDAV is not configured')
    }
    this.safeOutboundUrl(row.url)

    let password = ''
    if (row.encryptedPassword && row.iv && row.authTag) {
      try {
        password = this.crypto.decrypt({
          ciphertext: row.encryptedPassword,
          iv: row.iv,
          authTag: row.authTag,
          keyVersion: row.keyVersion,
        })
      } catch {
        throw new BadRequestException('failed to decrypt WebDAV password')
      }
    }

    return {
      url: row.url,
      directory: row.directory ?? '',
      username: row.username ?? '',
      password,
    }
  }

  private async ensurePlatformChannel(): Promise<ChannelRow> {
    const envBaseUrl = process.env.OPENAI_BASE_URL?.trim() || ''
    // S2-1b 版本触发（spec §3.4）：对齐前比对目录版本号，变更（后台保存 /
    // 他实例写入 / 本进程首次调用）即从 DB 重载目录缓存再对齐。
    // 语义 = 「保存后台下一次 provider 调用即生效」，不新增定时器。
    const catalogVersion = await readModelCatalogVersion(this.prisma)
    if (isModelCatalogVersionChanged(catalogVersion)) {
      await refreshModelCatalogCache(this.prisma)
      markModelCatalogVersionApplied(catalogVersion)
    }
    const existing = await this.prisma.providerChannel.findUnique({
      where: { id: PLATFORM_CHANNEL_ID },
    })
    if (existing) {
      // P1：平台渠道是只读系统目录镜像（用户无法个性化），bootstrap 时对齐当前目录，
      // 上新模型不再需要人工回填（StepFun 42 用户回填的根因消除）。
      const sync = planPlatformChannelSync(existing.models, catalogModels())
      const data: { baseUrl?: string; models?: string } = {}
      if (envBaseUrl && existing.baseUrl !== envBaseUrl) data.baseUrl = envBaseUrl
      if (sync.changed) data.models = JSON.stringify(sync.target)
      if (data.baseUrl !== undefined || data.models !== undefined) {
        return this.prisma.providerChannel.update({
          where: { id: PLATFORM_CHANNEL_ID },
          data,
        })
      }
      return existing
    }

    return this.prisma.providerChannel.create({
      data: {
        id: PLATFORM_CHANNEL_ID,
        userId: null,
        name: '平台服务',
        apiFormat: 'openai',
        baseUrl: envBaseUrl,
        models: JSON.stringify(catalogModels()),
        encryptedApiKey: null,
        iv: null,
        authTag: null,
        keyVersion: 1,
      },
    })
  }

  /**
   * 保证用户偏好存在，且存量用户的 selectable 快照与当前目录对齐（P1）。
   * 返回 `syncAdded`（本次对齐并入的条目）：updatePreferences 的停用 diff 必须把它们从
   * prev 侧排除 —— 用户草稿加载于并入之前时请求里没有它们，那不是「主动停用」。
   */
  private async ensurePreferences(userId: string): Promise<{
    row: Awaited<ReturnType<PrismaService['userAiPreferences']['create']>>
    syncAdded: Partial<Record<StudioModality, string[]>>
  }> {
    const existing = await this.prisma.userAiPreferences.findUnique({ where: { userId } })
    if (existing) {
      const plan = planUserSelectableSyncRow(
        existing,
        catalogEncodedByModality(),
        `${PLATFORM_CHANNEL_ID}::`,
      )
      if (!plan.changed) return { row: existing, syncAdded: {} }
      const row = await this.prisma.userAiPreferences.update({
        where: { userId },
        data: plan.data,
      })
      return { row, syncAdded: plan.added }
    }
    const row = await this.prisma.userAiPreferences.create({
      data: defaultPreferencesData(userId),
    })
    return { row, syncAdded: {} }
  }

  private async requireUserChannel(userId: string, id: string): Promise<ChannelRow> {
    const channel = await this.prisma.providerChannel.findUnique({ where: { id } })
    if (!channel || channel.userId !== userId) {
      throw new NotFoundException('channel not found')
    }
    return channel
  }

  private assertChannelName(raw: string | undefined): string {
    const name = raw?.trim()
    if (!name) throw new BadRequestException('name is required')
    if (name === 'platform' || name.toLowerCase() === PLATFORM_CHANNEL_ID) {
      throw new BadRequestException('reserved channel name')
    }
    return name
  }

  private async assertUniqueChannelName(userId: string, name: string) {
    const existing = await this.prisma.providerChannel.findFirst({
      where: { userId, name },
    })
    if (existing) throw new BadRequestException('channel name already exists')
  }

  private safeOutboundUrl(url: string): URL {
    try {
      return assertSafeOutboundUrl(url, {
        allowHttpLocalhost: process.env.NODE_ENV !== 'production',
      })
    } catch (err) {
      if (err instanceof BadRequestException) throw err
      const message = err instanceof Error ? err.message : 'Invalid URL'
      throw new BadRequestException(message)
    }
  }

  private encryptOptionalSecret(secret?: string) {
    if (!secret) {
      return {
        encryptedApiKey: null as string | null,
        iv: null as string | null,
        authTag: null as string | null,
        keyVersion: 1,
      }
    }
    const enc = this.crypto.encrypt(secret)
    return {
      encryptedApiKey: enc.ciphertext,
      iv: enc.iv,
      authTag: enc.authTag,
      keyVersion: enc.keyVersion,
    }
  }

  private toPublicChannel(
    row: ChannelRow,
    opts: { readOnly: boolean },
  ): ChannelPublic {
    const hasApiKey = Boolean(row.encryptedApiKey)
    let apiKeyMask: string | undefined
    if (hasApiKey && row.encryptedApiKey && row.iv && row.authTag) {
      try {
        const plaintext = this.crypto.decrypt({
          ciphertext: row.encryptedApiKey,
          iv: row.iv,
          authTag: row.authTag,
          keyVersion: row.keyVersion,
        })
        apiKeyMask = maskApiKey(plaintext)
      } catch {
        apiKeyMask = '••••'
      }
    }

    return {
      id: row.id,
      name: row.name,
      apiFormat: row.apiFormat as ApiCallFormat,
      baseUrl: row.baseUrl,
      models: parseModelsJson(row.models),
      hasApiKey,
      ...(apiKeyMask ? { apiKeyMask } : {}),
      readOnly: opts.readOnly,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  private toPublicPreferences(row: {
    selectableImageModels: string
    selectableVideoModels: string
    selectableTextModels: string
    selectableAudioModels: string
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
    systemPrompt: string | null
    autoApproveGenerations: string
  }): PreferencesPublic {
    return {
      selectableImageModels: parseStringArray(row.selectableImageModels),
      selectableVideoModels: parseStringArray(row.selectableVideoModels),
      selectableTextModels: parseStringArray(row.selectableTextModels),
      selectableAudioModels: parseStringArray(row.selectableAudioModels),
      defaultImageModel: row.defaultImageModel,
      defaultVideoModel: row.defaultVideoModel,
      defaultTextModel: row.defaultTextModel,
      defaultAudioModel: row.defaultAudioModel,
      canvasImageCount: row.canvasImageCount,
      defaultImageAspect: row.defaultImageAspect || '16:9',
      defaultImageResolution: row.defaultImageResolution || '1K',
      defaultVideoAspect: row.defaultVideoAspect || '16:9',
      defaultVideoDuration: row.defaultVideoDuration || 5,
      defaultVideoResolution: row.defaultVideoResolution || '720p',
      defaultVideoCrop: row.defaultVideoCrop || 'none',
      audioVoice: row.audioVoice,
      audioFormat: row.audioFormat,
      audioSpeed: row.audioSpeed,
      audioInstructions: row.audioInstructions,
      systemPrompt: row.systemPrompt,
      autoApproveGenerations: row.autoApproveGenerations === 'auto' ? 'auto' : 'manual',
    }
  }

  private toPublicWebdav(
    row: {
      url: string
      directory: string
      username: string
      encryptedPassword: string | null
      connectionMode: string
      lastSyncedAt: Date | null
    } | null,
  ): WebdavPublic | null {
    if (!row) return null
    return {
      url: row.url,
      directory: row.directory,
      username: row.username,
      hasPassword: Boolean(row.encryptedPassword),
      connectionMode: 'proxy',
      lastSyncedAt: row.lastSyncedAt,
    }
  }
}
