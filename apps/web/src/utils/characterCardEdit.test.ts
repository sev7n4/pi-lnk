import { describe, expect, it } from 'vitest'
import { hasCharacterCardEditChange, resolveCharacterCardEditSnapshot } from './characterCardEdit'
import type { CharacterCardVersionView } from '@/services/character-cards-api'

const CURRENT: CharacterCardVersionView = {
  id: 'v1',
  versionNo: 1,
  digest: 'aaa',
  turnaroundUrl: 'https://cdn.example.com/v1.png',
  turnaroundSource: { source: 'generated' },
  anchorPhrase: '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。',
  immutableTraits: { signature: ['左眼下泪痣'] },
  voiceProfileId: 'vp-linwan-1',
}

describe('resolveCharacterCardEditSnapshot — 编辑态快照合并', () => {
  it('⭐ 只换三视图图 ⇒ 继承音色、锚点短语与不可变特征', () => {
    const merged = resolveCharacterCardEditSnapshot(CURRENT, {
      turnaroundUrl: 'https://cdn.example.com/v2.png',
      turnaroundSource: { source: 'upload' },
    })
    expect(merged).toEqual({
      turnaroundUrl: 'https://cdn.example.com/v2.png',
      turnaroundSource: { source: 'upload' },
      anchorPhrase: CURRENT.anchorPhrase,
      immutableTraits: CURRENT.immutableTraits,
      voiceProfileId: CURRENT.voiceProfileId,
    })
  })

  it('⭐ 只换音色 ⇒ 继承三视图与锚点短语，不丢身份', () => {
    const merged = resolveCharacterCardEditSnapshot(CURRENT, { voiceProfileId: 'vp-linwan-2' })
    expect(merged).toMatchObject({
      turnaroundUrl: CURRENT.turnaroundUrl,
      anchorPhrase: CURRENT.anchorPhrase,
      voiceProfileId: 'vp-linwan-2',
    })
  })

  it('无当前版本时零占位假值（未填字段为空串）', () => {
    expect(resolveCharacterCardEditSnapshot(null, { turnaroundUrl: 'https://x/v1.png' })).toEqual({
      turnaroundUrl: 'https://x/v1.png',
      anchorPhrase: '',
      immutableTraits: {},
      voiceProfileId: '',
    })
  })

  it('⭐ 真实改动判别：同 URL 尾斜杠不算改动，换图/换音色才算', () => {
    expect(hasCharacterCardEditChange(CURRENT, { turnaroundUrl: CURRENT.turnaroundUrl + '/' })).toBe(false)
    expect(hasCharacterCardEditChange(CURRENT, { voiceProfileId: CURRENT.voiceProfileId })).toBe(false)
    expect(hasCharacterCardEditChange(CURRENT, { turnaroundUrl: 'https://cdn.example.com/v2.png' })).toBe(true)
    expect(hasCharacterCardEditChange(CURRENT, { voiceProfileId: 'vp-2' })).toBe(true)
  })
})
