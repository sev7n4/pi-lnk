import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { checkAnchorPhraseCoverage } from './anchorPhraseContract.js'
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

import { resolveCharacterLockInjection } from './characterCardContract.js'

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const BINDING = {
  slot: 'primary',
  turnaroundUrl: 'https://cdn.example.com/linwan/v1.png',
  voiceProfileId: 'vp-linwan-1',
  anchorPhrase: ANCHOR,
}

describe('resolveCharacterLockInjection', () => {
  it('AC1 单角色只产出 1 条参考图与 1 个音色，anchor 整串逐 beat 覆盖', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '林晚在雨中转身。林晚抬头看镜头。',
      modelCaps: { maxImageRefs: 4 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.referenceImages).toEqual([BINDING.turnaroundUrl])
    expect(r.voice).toBe(BINDING.voiceProfileId)
    expect(r.anchorPhrase).toBe(ANCHOR)
    const report = checkAnchorPhraseCoverage({ cardText: `锚定短语：「${ANCHOR}」`, prompt: r.promptWithAnchor })
    expect(report.ok).toBe(true)
  })

  it('AC6 多角色超 maxImageRefs 显式拒绝并列出超出角色，不随机丢弃', () => {
    const r = resolveCharacterLockInjection({
      bindings: [
        BINDING,
        { slot: 'cast:沈砚', turnaroundUrl: 'https://cdn.example.com/shenyan/v2.png', voiceProfileId: 'vp-shenyan-1', anchorPhrase: ANCHOR },
      ],
      prompt: '林晚与沈砚对视。',
      modelCaps: { maxImageRefs: 1 },
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toContain('沈砚')
  })

  it('AC6 无视角裁剪与 droppedViews 字段', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '林晚静立。',
      modelCaps: { maxImageRefs: 1 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(Object.keys(r)).not.toContain('droppedViews')
    expect(Object.keys(r)).not.toContain('referenceViewOrder')
  })

  it('多 beat 视频 prompt 逐 beat 整串注入 anchor（checkAnchorPhraseCoverage 要求每 beat 命中）', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '[0-4s] 林晚在雨中转身。[4-8s] 林晚抬头看镜头。',
      modelCaps: { maxImageRefs: 4 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const report = checkAnchorPhraseCoverage({ cardText: `锚定短语：「${ANCHOR}」`, prompt: r.promptWithAnchor })
    expect(report.ok).toBe(true)
    expect(report.phrases[0].coveredBeats).toBe(2)
  })
})
