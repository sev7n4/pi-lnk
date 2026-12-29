import { api } from './api'

export interface CharacterCardVersionView {
  id: string
  versionNo: number
  digest: string
  turnaroundUrl: string
  turnaroundSource?: { source: 'generated' | 'upload'; sourceNodeId?: string; assetId?: string }
  anchorPhrase: string
  immutableTraits: Record<string, unknown>
  voiceProfileId: string
  voiceSource?: string
  voiceRefUrl?: string | null
  createdAt?: string
}

export interface CharacterCardView {
  id: string
  name: string
  alias: string
  status: string
  currentVersionId: string | null
  currentVersion?: CharacterCardVersionView | null
  digest?: string | null
  versions?: CharacterCardVersionView[]
  impact?: string
  createdAt?: string
  updatedAt?: string
}

export const characterCardsApi = {
  list: (status?: string) =>
    api.get<{ data: CharacterCardView[] }>(`/character-cards${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  get: (id: string) => api.get<{ data: CharacterCardView }>(`/character-cards/${id}`),
  impact: (id: string) => api.get<{ data: string }>(`/character-cards/impact/${id}`),
  nodeBindings: (sessionId: string, nodeId: string) =>
    api.get<{ data: Array<{ slot: string; cardVersionId: string; cardId: string | null; cardName: string; versionNo: number | null; status: string | null }> }>(
      `/character-cards/binding?sessionId=${encodeURIComponent(sessionId)}&nodeId=${encodeURIComponent(nodeId)}`,
    ),
  create: (data: { name: string; alias?: string; snapshot: Record<string, unknown> }) =>
    api.post<{ data: { cardId: string; versionId: string; versionNo: number } }>('/character-cards', data),
  update: (id: string, data: { name?: string; alias?: string; snapshot?: Record<string, unknown> }) =>
    api.post<{ data: Record<string, unknown> }>(`/character-cards/${id}/update`, data),
  remove: (id: string) =>
    api.post<{ data: { archived?: boolean; deleted?: boolean; impact?: string } }>(`/character-cards/${id}/delete`, {}),
  bind: (data: {
    action?: 'bind' | 'unbind'
    sessionId: string
    nodeId: string
    slot?: string
    cardVersionId?: string
  }) => api.post<{ data: Record<string, unknown> }>('/character-cards/bind', data),
}
