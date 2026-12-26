import { api } from './api'
import type { ApiCallFormat, ModelCapability, StudioModelEntry } from '@lnkpi/shared'

export type ChannelModelEntry = {
  name: string
  capability: ModelCapability
  /**
   * S1-1 探活三态：仅平台渠道镜像条目携带；旧数据/用户渠道缺字段
   * ⇒ 按 unknown（正常渲染）。
   */
  availability?: 'available' | 'unavailable' | 'unknown'
}

export type ProviderChannelPublic = {
  id: string
  name: string
  apiFormat: ApiCallFormat
  baseUrl: string
  models: ChannelModelEntry[]
  hasApiKey: boolean
  apiKeyMask?: string
  readOnly: boolean
  createdAt: string
  updatedAt: string
}

export type ProviderPreferencesPublic = {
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
   * 账号级、跨设备；判定在服务端（客户端不可传入 tier）。
   */
  autoApproveGenerations: 'manual' | 'auto'
}

export type ProviderWebdavPublic = {
  url: string
  directory: string
  username: string
  hasPassword: boolean
  connectionMode: 'proxy'
  lastSyncedAt: string | null
}

export type ProviderBootstrap = {
  platformChannel: ProviderChannelPublic
  channels: ProviderChannelPublic[]
  preferences: ProviderPreferencesPublic
  webdav: ProviderWebdavPublic
  /** S2-1b（payload 方案 A）：服务端目录条目随既有 bootstrap 响应下发（web 归一层注入）。 */
  catalog: StudioModelEntry[]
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

export type UpdatePreferencesInput = Partial<ProviderPreferencesPublic>

export type UpdateWebdavInput = {
  url?: string
  directory?: string
  username?: string
  password?: string
  clearPassword?: boolean
}

type ApiEnvelope<T> = {
  code: number
  message: string
  data: T
  failures?: Array<{ id: string; name: string; error: string }>
}

export type PullAllModelsResult = {
  channels: ProviderChannelPublic[]
  failures: Array<{ id: string; name: string; error: string }>
}

async function unwrap<T>(promise: Promise<{ data: ApiEnvelope<T> }>): Promise<T> {
  const res = await promise
  return res.data.data
}

async function unwrapPullAll(
  promise: Promise<{ data: ApiEnvelope<ProviderChannelPublic[]> }>,
): Promise<PullAllModelsResult> {
  const res = await promise
  return { channels: res.data.data, failures: res.data.failures ?? [] }
}

export const providerApi = {
  bootstrap: () => unwrap(api.get<ApiEnvelope<ProviderBootstrap>>('/provider/bootstrap')),

  createChannel: (input: CreateChannelInput) =>
    unwrap(api.post<ApiEnvelope<ProviderChannelPublic>>('/provider/channels', input)),

  updateChannel: (id: string, input: UpdateChannelInput) =>
    unwrap(api.put<ApiEnvelope<ProviderChannelPublic>>(`/provider/channels/${id}`, input)),

  deleteChannel: (id: string) =>
    unwrap(api.delete<ApiEnvelope<{ id: string }>>(`/provider/channels/${id}`)),

  pullAllModels: () =>
    unwrapPullAll(api.post<ApiEnvelope<ProviderChannelPublic[]>>('/provider/channels/pull-all')),

  pullModels: (id: string) =>
    unwrap(api.post<ApiEnvelope<ProviderChannelPublic>>(`/provider/channels/${id}/pull-models`)),

  updatePreferences: (input: UpdatePreferencesInput) =>
    unwrap(api.put<ApiEnvelope<ProviderPreferencesPublic>>('/provider/preferences', input)),

  updateWebdav: (input: UpdateWebdavInput) =>
    unwrap(api.put<ApiEnvelope<ProviderWebdavPublic>>('/provider/webdav', input)),

  testWebdav: () => unwrap(api.post<ApiEnvelope<{ ok: true }>>('/provider/webdav/test')),

  syncWebdav: () => unwrap(api.post<ApiEnvelope<ProviderWebdavPublic>>('/provider/webdav/sync')),
}

export { apiErrorMessage } from '@/utils/apiError'
