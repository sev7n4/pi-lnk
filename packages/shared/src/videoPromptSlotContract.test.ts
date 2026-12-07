import { describe, expect, it } from 'vitest'
import type { GenerationRefPayload } from './nodeRefs'
import { validateVideoPromptSlotContract } from './videoPromptSlotContract'

const refs = (): GenerationRefPayload[] => [
  { refKey: 'I1', mediaType: 'image', label: '角色A' },
  { refKey: 'I2', mediaType: 'image', label: '角色B' },
  { refKey: 'I3', mediaType: 'image', label: '场景C' },
  { refKey: 'V1', mediaType: 'video', label: '参考视频' },
  { refKey: 'A1', mediaType: 'audio', label: '参考音频' },
  { refKey: 'T1', mediaType: 'text', label: '参考文案' },
]

const objectSection = [
  '对象引用段',
  '角色A(I1)=身份锚点：五官/发型/服装',
  '角色B(I2)=身份锚点：五官/发型/服装',
  '场景C(I3)=定场：布局/主光方向',
  '参考视频(V1)=运镜参考：仅节奏',
  '参考音频(A1)=声音：角色B台词音色',
  '',
].join('\n')

describe('validateVideoPromptSlotContract', () => {
  it('accepts canonical object section', () => {
    const prompt = `${objectSection}\n镜头：I1 把道具递给 I2。`
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })

  it('accepts short form rows in object section', () => {
    const prompt = [
      '对象引用段',
      'I1=身份锚点',
      'V1=运镜参考',
      'A1=声音参考',
      '',
      '镜头：I1 看向 V1。',
    ].join('\n')
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })

  it('rejects orphan slot', () => {
    const prompt = `${objectSection.replace('角色A(I1)', '角色A(I9)')}\n镜头：I9 动作。`
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_ref_slots')
    expect(verdict.analysis.orphanSlots).toContain('I9')
  })

  it('E3-form rejection teaches prefix whitelist and bound refKeys（EP 复测 E3 自纠连败回归锚）', () => {
    // E3 前缀非法，连槽位正则都不匹配——真实落点是「对象引用段为空」分支
    //（EP 会话 cmx4a7qh 生产复测同形态），消息必须直接给出合法前缀与绑定清单。
    const prompt = '对象引用段\n分镜(E3)=定场\n镜头：缓慢推轨。'
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('missing_object_slot_section')
    expect(verdict.message).toContain('I/V/A/T')
    expect(verdict.message).toContain('本节点当前绑定：I1(image)')
    expect(verdict.message).toContain('T1(text)')
  })

  it('empty-bound message tells model to wire refs first', () => {
    const verdict = validateVideoPromptSlotContract({ prompt: '镜头：I1 做动作。', refs: [] })
    expect(verdict.ok).toBe(false)
    expect(verdict.message).toContain('本节点当前无绑定 ref，请先在画布连线')
  })

  it('rejects wrong media type slot', () => {
    const prompt = '对象引用段\n参考视频(V1)=运镜参考\n镜头：V1 运镜。'
    const malformed = [{ refKey: 'V1', mediaType: 'image' as const, label: '坏数据' }]
    const verdict = validateVideoPromptSlotContract({ prompt, refs: malformed })
    expect(verdict.ok).toBe(false)
    expect(verdict.analysis.wrongTypeSlots).toContain('V1')
  })

  it('accepts T1 slot with object section row（主工作流：分镜提示词 T1 送达视频）', () => {
    const prompt = `${objectSection}分镜提示词(T1)=内容来源：本镜分镜全文\n\n镜头：I1 把道具递给 I2，台词见 T1。`
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(true)
  })

  it('T1 slot claimed without object section row is rejected as missing section', () => {
    const prompt = `${objectSection}\n台词：参考文案(T1)。`
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('missing_object_slot_section')
    expect(verdict.message).toContain('T1')
  })

  it('rejects bare chip ref and name-at-key mix', () => {
    const bare = validateVideoPromptSlotContract({ prompt: `${objectSection}\n@I1 做动作。`, refs: refs() })
    expect(bare.ok).toBe(false)
    expect(bare.analysis.forbiddenChipRefs).toContain('@I1')
    const mixed = validateVideoPromptSlotContract({ prompt: `${objectSection}\n角色A@I1 做动作。`, refs: refs() })
    expect(mixed.ok).toBe(false)
    expect(mixed.analysis.forbiddenChipRefs).toContain('@I1')
  })

  it('rejects slot claim without object section', () => {
    const verdict = validateVideoPromptSlotContract({ prompt: '镜头：I1 做动作。', refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('missing_object_slot_section')
    // P1 反模式命名（spec 2026-12-02-propose-gate-hardening §4.3）：消息必须点名
    // (P1, image-xxx) 逗号括号清单非法，并给合法行式示例——EP 会话生产实证
    // （cmx4a7qh，2026-12-02）：模型写 (P03, image-1796137867735-12) 被拒却无自纠线索。
    expect(verdict.message).toContain('(P1, image-xxx)')
    expect(verdict.message).toContain('对象名(refKey)=职责')
  })

  it('comma-parenthesized pair list in section header is not a legal slot line（EP 事故形态回归锚）', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '对象引用段：\n(P03, image-1796137867735-12)\n镜头：缓慢推轨。',
      refs: refs(),
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('missing_object_slot_section')
    expect(verdict.message).toContain('对象引用段为空')
    expect(verdict.message).toContain('(P1, image-xxx)')
  })

  it('allows ordinary prompt without slot claim', () => {
    const verdict = validateVideoPromptSlotContract({ prompt: '一只狼在雪地里奔跑。', refs: [] })
    expect(verdict.ok).toBe(true)
  })

  it('rejects first_last_frame with only one image ref', () => {
    const oneImage = refs().filter((r) => r.refKey === 'I1')
    const prompt = '对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。'
    const verdict = validateVideoPromptSlotContract({ prompt, refs: oneImage, videoMode: 'first_last_frame' })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_mode_or_capability')
  })

  it('rejects reference_to_video with text ref only', () => {
    const prompt = '对象引用段\n台词(T1)=内容来源\n镜头：T1 全文内容。'
    const verdict = validateVideoPromptSlotContract({
      prompt,
      refs: [{ refKey: 'T1', mediaType: 'text', label: '文案' }],
      videoMode: 'reference_to_video',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_mode_or_capability')
  })

  it('rejects reference_to_video when no sendable refs', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '一只狼在雪地里奔跑。',
      refs: [{ refKey: 'T1', mediaType: 'text', label: '文案' }],
      videoMode: 'reference_to_video',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_mode_or_capability')
  })

  it('ignores CRLF and full-width punctuation', () => {
    const prompt = `${objectSection.replace(/\n/g, '\r\n')}\r\n镜头：I1，I2。`
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })

  // spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2
  it('reports ref_upstream_not_ready when the slot is connected but the upstream is not produced yet', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '对象引用段\n定帧图(I1)=定帧参考：人物与构图\n镜头：I1 里的角色回头。',
      refs: [],
      pendingRefs: [
        { refKey: 'I1', mediaType: 'image', label: '定帧图', sourceNodeLabel: '定帧图（image-1796-13）' },
      ],
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('ref_upstream_not_ready')
    expect(verdict.message).toContain('上游参考尚未出图')
    expect(verdict.message).toContain('不要重新连线')
    // 关键：不能再谎报「本节点当前无绑定 ref，请先在画布连线」
    expect(verdict.message).not.toContain('请先在画布连线')
    expect(verdict.analysis.pendingSlots).toEqual(['I1'])
    expect(verdict.analysis.orphanSlots).toEqual([])
  })

  it('keeps a truly orphan slot as invalid_ref_slots', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '对象引用段\n角色A(I1)=身份锚点\n镜头：I2 里的角色回头。',
      refs: [{ refKey: 'I1', mediaType: 'image', label: '角色A' }],
    })
    expect(verdict.reason).toBe('invalid_ref_slots')
    expect(verdict.analysis.orphanSlots).toEqual(['I2'])
    expect(verdict.analysis.pendingSlots).toEqual([])
  })

  it('lists pending refs alongside bound refs when an orphan is reported', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '对象引用段\n角色A(I1)=身份锚点\n镜头：I9 里的角色回头。',
      refs: [{ refKey: 'I1', mediaType: 'image', label: '角色A' }],
      pendingRefs: [{ refKey: 'I2', mediaType: 'image', label: '定帧图' }],
    })
    expect(verdict.reason).toBe('invalid_ref_slots')
    expect(verdict.message).toContain('已连线但上游尚未出图')
  })

  it('does not treat full-width parentheses as canonical slot', () => {
    const verdict = validateVideoPromptSlotContract({
      prompt: '对象引用段\n角色A（I1）=身份锚点\n镜头：角色A（I1）做动作。',
      refs: refs(),
    })
    expect(verdict.analysis.slots).not.toContain('I1')
    expect(verdict.reason).toBe('missing_object_slot_section')
  })
})
