import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalCharacterSnapshot,
  characterSnapshotDigest,
  describeCharacterCardImpact,
  validateCharacterCardVersion,
  type CharacterCardVersionInput,
} from './characterCardContract.js'

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

const V1: CharacterCardVersionInput = {
  turnaroundUrl: 'https://cdn.example.com/linwan/v1.png/',
  turnaroundSource: { source: 'generated', sourceNodeId: 'node-1' },
  anchorPhrase: '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。',
  immutableTraits: { signature: ['左眼下泪痣', '茶褐色齐耳短发'], palette: ['#C8B49B'] },
  voiceProfileId: 'vp-linwan-1',
}

describe('characterCardContract', () => {
  it('canonical 去尾斜杠且字段顺序稳定，同快照同 digest', () => {
    const a = canonicalCharacterSnapshot(V1)
    const b = canonicalCharacterSnapshot({ ...V1, turnaroundUrl: 'https://cdn.example.com/linwan/v1.png' })
    expect(a).toBe(b)
    expect(characterSnapshotDigest(V1, sha256Hex)).toBe(
      characterSnapshotDigest({ ...V1, turnaroundUrl: 'https://cdn.example.com/linwan/v1.png' }, sha256Hex),
    )
    expect(characterSnapshotDigest(V1, sha256Hex)).toMatch(/^[a-f0-9]{16}$/)
  })

  it('单图契约：多视角数组字段不是合法输入，turnaroundUrl 必填且仅支持 http(s)/data:image', () => {
    expect(validateCharacterCardVersion(V1)).toEqual({ ok: true })
    expect(validateCharacterCardVersion({ ...V1, turnaroundUrl: '' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, turnaroundUrl: 'ftp://x/y.png' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, anchorPhrase: '太短' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, voiceProfileId: '' }).ok).toBe(false)
  })

  it('影响面告知只报数不触发 stale/重跑', () => {
    const text = describeCharacterCardImpact({ cardVersionId: 'v1', bindingCount: 3, storyNames: ['第一季'] })
    expect(text).toContain('3')
    expect(text).toContain('第一季')
    expect(text).toContain('不自动标记过期')
    expect(text).toContain('不自动重跑付费生成')
  })
})
