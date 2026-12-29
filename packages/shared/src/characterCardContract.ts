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

import { checkAnchorPhraseCoverage, splitPromptBeats, type AnchorSegment } from './anchorPhraseContract.js'

export interface CharacterLockBindingInput {
  slot: string
  turnaroundUrl: string
  voiceProfileId: string
  anchorPhrase: string
}

export interface CharacterLockInjectionInput {
  bindings: CharacterLockBindingInput[]
  prompt: string
  segments?: AnchorSegment[]
  modelCaps: { maxImageRefs: number }
  castRoles?: Array<{ role: string; voice: string }>
}

export type CharacterLockInjectionResult =
  | {
      ok: true
      referenceImages: string[]
      anchorPhrase: string
      voice?: string
      roles?: Array<{ role: string; voice: string }>
      promptWithAnchor: string
    }
  | { ok: false; reason: string }

/** 角色卡锁定注入的唯一裁决纯函数（Nest 与 pi-runtime 共用，防替身重写生产逻辑）。
 *  每个绑定版本固定产出恰好 1 条四格三视图参考图；不拆视角、不裁剪、不随机丢角色。
 */
export function resolveCharacterLockInjection(
  input: CharacterLockInjectionInput,
): CharacterLockInjectionResult {
  const bindings = input.bindings ?? []
  if (bindings.length === 0) {
    return { ok: false, reason: '节点无角色卡绑定，禁止调用锁定注入解析器' }
  }
  if (bindings.length > input.modelCaps.maxImageRefs) {
    const extra = bindings
      .slice(input.modelCaps.maxImageRefs)
      .map((b) => b.slot.replace(/^cast:/, ''))
      .join('、')
    return {
      ok: false,
      reason: `角色卡数 ${bindings.length} 超过模型参考图上限 ${input.modelCaps.maxImageRefs}，超出角色：${extra}；请减少同镜角色或换多图模型，平台不随机丢弃角色`,
    }
  }
  const referenceImages = bindings.map((b) => b.turnaroundUrl.trim().replace(/\/+$/, ''))
  for (const b of bindings) {
    const v = validateCharacterCardVersion({
      turnaroundUrl: b.turnaroundUrl,
      anchorPhrase: b.anchorPhrase,
      immutableTraits: {},
      voiceProfileId: b.voiceProfileId,
    })
    if (!v.ok) return { ok: false, reason: `绑定 ${b.slot} 快照不合规：${v.reason}` }
  }
  const anchors = bindings.map((b) => b.anchorPhrase.trim())
  const cardText = anchors.map((a) => `锚定短语：「${a}」`).join('\n')
  const rawPrompt = String(input.prompt ?? '')
  // checkAnchorPhraseCoverage 对带时间分段的视频 prompt 要求**每个 beat 内**整串命中
  // （splitPromptBeats 从第一个 [0-4s] 起切，开头前缀不在任何 beat 内 ⇒ 必须逐 beat 注入）。
  const beats = splitPromptBeats(rawPrompt)
  // cardText 必须插在 beat 的时间标记**之后**：若放在标记之前，二次切分会把
  // cardText 里携带的 [0-4s] 片段误认成新 beat，导致逐 beat 覆盖假红。
  const promptWithAnchor =
    beats.length > 0
      ? beats
          .map((b) => {
            const marker = /^(\s*\[?\s*\d+\s*[-–~]\s*\d+\s*s\s*\]?[:：]?)/.exec(b.text)
            const body = marker ? b.text.slice(marker[0].length) : b.text
            return `${marker ? marker[0] : ''}${cardText}\n${body}`
          })
          .join('')
      : `${cardText}\n\n${rawPrompt}`
  const check = checkAnchorPhraseCoverage({ cardText, prompt: promptWithAnchor, segments: input.segments })
  if (!check.ok) return { ok: false, reason: 'anchorPhrase 未逐 beat 整串命中，拒绝生成' }

  const primary = bindings.find((b) => b.slot === 'primary') ?? bindings[0]
  const roles = input.castRoles?.map((r) => {
    const bound = bindings.find((b) => b.slot === `cast:${r.role}`)
    return { role: r.role, voice: bound ? bound.voiceProfileId : r.voice }
  })
  return {
    ok: true,
    referenceImages,
    anchorPhrase: anchors.join('\n'),
    voice: primary.voiceProfileId,
    ...(roles ? { roles } : {}),
    promptWithAnchor,
  }
}
