import { api } from './api'

/** VoiceProfileRecord 台账条目（用户侧只读 GET /api/voice-profiles）。 */
export interface VoiceProfileView {
  profileId: string
  profileName: string
  displayName: string
  source: 'cloned' | 'designed'
  refUrl: string | null
  createdAt?: string
}

export const voiceProfilesApi = {
  list: () => api.get<{ data: VoiceProfileView[] }>('/voice-profiles'),
}
