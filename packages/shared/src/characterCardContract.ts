/** 角色卡身份快照契约（spec 2026-12-29-character-card-lock-design §3.1 / §4.3）。
 *  身份输入 = 1 张四格三视图合成图（turnaroundUrl）+ 1 个音色（voiceProfileId）。
 *  禁止视角数组：turnaround 管线已把近景+正/侧/背合成单张 2:1 图。
 */
export const CHARACTER_CARD_STATUSES = ['draft', 'active', 'archived'] as const
export type CharacterCardStatus = (typeof CHARACTER_CARD_STATUSES)[number]

export interface CharacterCardTurnaroundSource {
  source: 'generated' | 'upload'
  sourceNodeId?: string
  assetId?: string
}

export interface CharacterCardVersionInput {
  turnaroundUrl: string
  turnaroundSource?: CharacterCardTurnaroundSource
  anchorPhrase: string
  immutableTraits: Record<string, unknown>
  voiceProfileId: string
}

export type CharacterCardVersionSnapshot = Required<CharacterCardVersionInput>

export type CharacterCardValidationResult = { ok: true } | { ok: false; reason: string }

const IMAGE_URL = /^(https?:\/\/\S+|data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)$/

export function canonicalCharacterSnapshot(input: CharacterCardVersionInput): string {
  const canonical = {
    anchorPhrase: input.anchorPhrase.trim(),
    immutableTraits: input.immutableTraits ?? {},
    turnaroundUrl: input.turnaroundUrl.trim().replace(/\/+$/, ''),
    voiceProfileId: input.voiceProfileId.trim(),
  }
  return JSON.stringify(canonical)
}

/** sha256Hex 由调用方注入（Nest 侧 = createHash('sha256').update(s).digest('hex')），
 *  保持 shared 层零 IO、零 Node 内置依赖，同时杜绝弱哈希降级路径。 */
export function characterSnapshotDigest(
  input: CharacterCardVersionInput,
  sha256Hex: (s: string) => string,
): string {
  return sha256Hex(canonicalCharacterSnapshot(input)).slice(0, 16)
}

export function validateCharacterCardVersion(input: CharacterCardVersionInput): CharacterCardValidationResult {
  const url = (input?.turnaroundUrl ?? '').trim()
  if (!IMAGE_URL.test(url)) return { ok: false, reason: 'turnaroundUrl 必须是 http(s):// 或 data:image/ 单张图' }
  const anchor = (input?.anchorPhrase ?? '').trim()
  if (anchor.length < 50) return { ok: false, reason: 'anchorPhrase 至少 50 字且不可拆' }
  if (!input.immutableTraits || typeof input.immutableTraits !== 'object' || Array.isArray(input.immutableTraits)) {
    return { ok: false, reason: 'immutableTraits 必须是对象' }
  }
  if (!(input?.voiceProfileId ?? '').trim()) return { ok: false, reason: 'voiceProfileId 必填' }
  if (input.turnaroundSource && !['generated', 'upload'].includes(input.turnaroundSource.source)) {
    return { ok: false, reason: 'turnaroundSource.source 仅支持 generated|upload' }
  }
  return { ok: true }
}

export function describeCharacterCardImpact(input: {
  cardVersionId: string
  bindingCount: number
  storyNames: string[]
}): string {
  const stories = input.storyNames.length ? `，涉及 ${input.storyNames.join('、')}` : ''
  return `该版本仍被 ${input.bindingCount} 个节点绑定${stories}；旧绑定保持原版本，不自动标记过期、不自动重跑付费生成。`
}
