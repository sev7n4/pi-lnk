import { describe, expect, it } from 'vitest'
import { CharacterCardLockService, assertLockApplied } from './character-card-lock.service.js'

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const SNAP = { turnaroundUrl: 'https://cdn.example.com/linwan/v1.png', voiceProfileId: 'vp-linwan-1', anchorPhrase: ANCHOR, slot: 'primary', cardVersionId: 'v1' }

function makeSvc(overrides: Record<string, unknown> = {}) {
  return new CharacterCardLockService({
    findBindingsForNode: async () => [{ slot: 'primary', cardVersionId: 'v1', userId: 'u1', sessionId: 's1', nodeId: 'n1', id: 'b1' }],
    loadBindingSnapshots: async () => [SNAP],
    maxImageRefsForModel: () => 4,
    ...overrides,
  } as any)
}

describe('CharacterCardLockService 覆盖守卫', () => {
  it('AC2 忽略 agent 传入的 foreign localRefs/voice，结果恒为绑定版本', async () => {
    const svc = makeSvc()
    const r = await svc.applyAtPropose('u1', 's1', {
      id: 'n1', type: 'image',
      data: {
        prompt: '林晚在雨中转身。',
        localRefs: [{ sourceKind: 'asset', refKey: 'foreign', assetId: 'evil.png' }],
        audioVoice: 'voice-other',
      },
    } as any)
    expect(r.applied).toBe(true)
    if (!r.applied) return
    expect(r.localRefs).toHaveLength(1)
    expect((r.localRefs![0] as any).url).toBe(SNAP.turnaroundUrl)
    expect(r.localRefs![0].mediaType).toBe('image')
    expect((r.localRefs![0] as any).id).toBe('character_card:primary')
    expect(r.audioVoice).toBe(SNAP.voiceProfileId)
    expect(r.prompt).toContain(ANCHOR)
  })

  it('AC2 跳过 propose 直调 start 时仍以 DB 绑定为准', async () => {
    const svc = makeSvc()
    const r = await svc.verifyAtStart('u1', 's1', {
      id: 'n1', type: 'audio', data: { prompt: '林晚：我来了。', audioVoice: 'voice-other' },
    } as any)
    expect(r.applied).toBe(true)
    if (!r.applied) return
    expect(r.audioVoice).toBe(SNAP.voiceProfileId)
  })

  it('零绑定时完全不干预自由生成', async () => {
    const svc = makeSvc({
      findBindingsForNode: async () => [],
      loadBindingSnapshots: async () => [],
    })
    const r = await svc.applyAtPropose('u1', 's1', { id: 'n1', type: 'image', data: { prompt: '自由创作' } } as any)
    expect(r).toEqual({ applied: true })
  })

  it('视频 generateAudio 与绑定音色冲突显式拒绝', async () => {
    const svc = makeSvc()
    const r = await svc.verifyAtStart('u1', 's1', {
      id: 'n1', type: 'video', data: { prompt: '[0-4s] 林晚静立。', videoSettings: { generateAudio: true } },
    } as any)
    expect(r.applied).toBe(false)
    if (r.applied) return
    expect(r.reason).toContain('双重人声')
    expect(() => assertLockApplied(r)).toThrow(/双重人声/)
  })

  it('绑定版本缺失 fail-closed', async () => {
    const svc = makeSvc({ loadBindingSnapshots: async () => null })
    const r = await svc.applyAtPropose('u1', 's1', { id: 'n1', type: 'image', data: { prompt: '林晚静立。' } } as any)
    expect(r.applied).toBe(false)
  })
})
