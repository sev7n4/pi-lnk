/**
 * 编辑态快照合并纯函数（spec 2026-12-31-character-card-edit-state-and-governance-design.md §8）。
 *
 * ⭐ 编辑态只改「三视图」或「音色」其中一项，但服务端 `CharacterCardService.update`
 * 要求完整快照（含 ≥50 字锚点短语与已登记音色）⇒ 由本函数从当前版本继承其余字段，
 * 保证「换图不丢音色、换音色不丢三视图与锚点短语」，且不产生任何默认占位假值。
 */
import type { CharacterCardVersionInput } from '@lnkpi/shared'
import type { CharacterCardVersionView } from '@/services/character-cards-api'

export type CharacterCardEditPatch = Partial<Pick<
  CharacterCardVersionInput,
  'turnaroundUrl' | 'turnaroundSource' | 'anchorPhrase' | 'immutableTraits' | 'voiceProfileId'
>>

export function resolveCharacterCardEditSnapshot(
  current: CharacterCardVersionView | null | undefined,
  patch: CharacterCardEditPatch,
): CharacterCardVersionInput {
  if (!current) {
    return {
      turnaroundUrl: String(patch.turnaroundUrl ?? '').trim(),
      ...(patch.turnaroundSource ? { turnaroundSource: patch.turnaroundSource } : {}),
      anchorPhrase: String(patch.anchorPhrase ?? '').trim(),
      immutableTraits: patch.immutableTraits ?? {},
      voiceProfileId: String(patch.voiceProfileId ?? '').trim(),
    }
  }
  const turnaroundSource = patch.turnaroundSource ?? current.turnaroundSource
  return {
    turnaroundUrl: String(patch.turnaroundUrl ?? current.turnaroundUrl ?? '').trim(),
    ...(turnaroundSource ? { turnaroundSource } : {}),
    anchorPhrase: String(patch.anchorPhrase ?? current.anchorPhrase ?? '').trim(),
    immutableTraits: patch.immutableTraits ?? current.immutableTraits ?? {},
    voiceProfileId: String(patch.voiceProfileId ?? current.voiceProfileId ?? '').trim(),
  }
}

/** 判断编辑补丁相对当前版本是否真的有改动（避免无意义追加重复版本）。 */
export function hasCharacterCardEditChange(
  current: CharacterCardVersionView | null | undefined,
  patch: CharacterCardEditPatch,
): boolean {
  const merged = resolveCharacterCardEditSnapshot(current, patch)
  if (!current) return Boolean(merged.turnaroundUrl && merged.voiceProfileId)
  return (
    merged.turnaroundUrl.trim().replace(/\/+$/, '') !==
      String(current.turnaroundUrl ?? '').trim().replace(/\/+$/, '') ||
    merged.voiceProfileId.trim() !== String(current.voiceProfileId ?? '').trim() ||
    merged.anchorPhrase.trim() !== String(current.anchorPhrase ?? '').trim()
  )
}
