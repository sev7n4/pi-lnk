import { describe, expect, it } from 'vitest'
import {
  STORYBOARD_SCRIPT_VERSION,
  composeUnitMotionPromptText,
  composeUnitMotionSegments,
  deriveAssetPromptInput,
  mapStoryboardAudioKind,
  planEpisodeUnits,
  serializeStoryboardScriptToTable,
  validateStoryboardScript,
  type StoryboardBeat,
  type StoryboardScript,
  type StoryboardUnit,
} from './storyboardScriptContract'
import { validateStoryboardTable } from './storyboardBeatContract'
import { storyboardToClips, type StoryboardAssetNode } from './storyboardToClips'
import { validateVideoPromptPreset } from './videoPromptPresetContract'
import type { TimelineExport } from './canvas/videoTimeline'

const CAPS = { minDuration: 4, maxDuration: 12 } as const
const capsWith = (extra: { allowedDurations?: number[]; allowedAspectRatios?: string[] } = {}) => ({
  minDuration: 4,
  maxDuration: 12,
  allowedAspectRatios: ['16:9', '9:16'],
  ...extra,
})

/** 用户给的分镜 01 黄金夹具（10s，5 beats）。 */
function goldenUnit(): StoryboardUnit {
  return {
    unitId: '01',
    durationSec: 10,
    beats: [
      {
        startSec: 0,
        endSec: 2,
        action: '沈知意位于画面左侧，刚端起红酒杯；许曼从右侧挽住顾砚辞的手臂，将杯口撞向沈知意的杯沿。三只杯形成前景三角，许曼抬眼观察沈知意的反应。',
        lighting: '宴会厅暖金主光，低色温热调，杯沿高光',
        camera: '中景缓慢推近，前景三角构图',
        dialogue: [],
        sound: [
          { kind: 'sfx', description: '轻微杯盏碰响' },
          { kind: 'ambience', description: '宴会厅低声交谈' },
        ],
      },
      {
        startSec: 2,
        endSec: 6,
        action: '沈知意的侧背肩线留在左前景，许曼紧挨顾砚辞，笑容停在脸上，视线落在沈知意脸上；顾砚辞的胸膛占据右侧背景。',
        lighting: '暖金主光不变，许曼脸部补柔光',
        camera: '过肩中近景，轻微横移',
        dialogue: [
          {
            kind: 'dialogue',
            speaker: '许曼',
            addressee: '顾砚辞',
            speakerPosition: '画面右侧，挽住顾砚辞手臂，抬眼看向沈知意',
            text: '知意，不会连我和砚辞当年的事，还介意吧？',
          },
        ],
        sound: [{ kind: 'ambience', description: '宴会厅低声交谈' }],
      },
      {
        startSec: 6,
        endSec: 7,
        action: '撞杯后的红酒泼上沈知意的白裙，酒渍在腰侧迅速摊开；沈知意握着空杯的手停在画面上缘，没有躲开。',
        lighting: '暖金主光下白裙高光与酒渍深红对比',
        camera: '近景聚焦腰侧酒渍，固定机位',
        dialogue: [],
        sound: [{ kind: 'sfx', description: '酒液泼溅声' }],
      },
      {
        startSec: 7,
        endSec: 8,
        action: '从沈知意俯看的方向，湿白裙占据下缘，附近宾客转向酒渍，随即侧头交耳议论；宾客面孔由虚转实，背景宴席仍保持华丽暖色。',
        lighting: '暖色宴席背景，前景白裙冷调反差',
        camera: '俯拍近景，浅景深由虚转实',
        dialogue: [],
        sound: [{ kind: 'sfx', description: '压低的窃窃私语声' }],
      },
      {
        startSec: 8,
        endSec: 10,
        action: '顾砚辞立即跨到沈知意与许曼之间，伸手护住许曼，身体挡住宾客视线；沈知意独自站在画面左侧，白裙酒渍清楚可见。',
        lighting: '暖金主光，沈知意侧身落半阴',
        camera: '中景横移跟随顾砚辞落位',
        dialogue: [
          {
            kind: 'dialogue',
            speaker: '顾砚辞',
            addressee: '许曼',
            speakerPosition: '画面右侧，横在许曼身前',
            text: '她不是故意',
          },
        ],
        sound: [
          { kind: 'sfx', description: '衣料摩擦声' },
          { kind: 'ambience', description: '窃窃私语声渐低' },
        ],
      },
    ],
  }
}

function goldenScript(overrides: Partial<StoryboardScript> = {}): StoryboardScript {
  return {
    version: STORYBOARD_SCRIPT_VERSION,
    episode: 1,
    durationSec: 10,
    visualStyle: '都市短剧，冷白皮与暖金宴会厅对比',
    aspectRatio: '16:9',
    musicStyle: '弦乐铺底，反转前骤停',
    units: [goldenUnit()],
    ...overrides,
  }
}

function beat(startSec: number, endSec: number, overrides: Partial<StoryboardBeat> = {}): StoryboardBeat {
  return {
    startSec,
    endSec,
    action: `动作 ${startSec}-${endSec}`,
    lighting: '暖金主光',
    camera: '固定机位中景',
    dialogue: [],
    sound: [],
    ...overrides,
  }
}

function codes(script: StoryboardScript, caps = capsWith()): string[] {
  return validateStoryboardScript(script, caps).errors.map((e) => e.code)
}

// ---------------------------------------------------------------------------
// AC-2 / AC-3：validateStoryboardScript
// ---------------------------------------------------------------------------

describe('validateStoryboardScript（AC-2 / AC-3）', () => {
  it('黄金夹具通过，errors 为空且无 warnings', () => {
    const r = validateStoryboardScript(goldenScript(), capsWith())
    expect(r.errors).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('AC-2 负向：Σ(unit) ≠ script.durationSec 必须合法（不得有 episode_duration_mismatch）', () => {
    const script = goldenScript({ durationSec: 90 })
    const r = validateStoryboardScript(script, capsWith())
    expect(r.ok).toBe(true)
    expect(r.errors.map((e) => e.code)).not.toContain('episode_duration_mismatch')
  })

  it('AC-2：缺口被拒 invalid_beat_interval', () => {
    const unit = goldenUnit()
    unit.beats[1]!.startSec = 2.5 // 与 2 断开且造成后续不连续
    expect(codes(goldenScript({ units: [unit] }))).toContain('invalid_beat_interval')
  })

  it('AC-2：重叠被拒', () => {
    const unit: StoryboardUnit = {
      unitId: '01',
      durationSec: 6,
      beats: [beat(0, 3), beat(2, 6)],
    }
    expect(codes(goldenScript({ units: [unit] }))).toContain('invalid_beat_interval')
  })

  it('AC-2：非 0 起被拒', () => {
    const unit: StoryboardUnit = { unitId: '01', durationSec: 4, beats: [beat(1, 4)] }
    expect(codes(goldenScript({ units: [unit] }))).toContain('invalid_beat_interval')
  })

  it('AC-2：末段未收满分镜时长被拒', () => {
    const unit: StoryboardUnit = { unitId: '01', durationSec: 6, beats: [beat(0, 5)] }
    expect(codes(goldenScript({ units: [unit] }))).toContain('invalid_beat_interval')
  })

  it('AC-2：空 beats 被拒 empty_beats', () => {
    const unit: StoryboardUnit = { unitId: '01', durationSec: 5, beats: [] }
    expect(codes(goldenScript({ units: [unit] }))).toContain('empty_beats')
  })

  it('AC-2：小数秒 2.5-4.5 连续区间接纳', () => {
    const unit: StoryboardUnit = {
      unitId: '01',
      durationSec: 7,
      beats: [beat(0, 2.5), beat(2.5, 4.5), beat(4.5, 7)],
    }
    const r = validateStoryboardScript(goldenScript({ units: [unit] }), capsWith())
    expect(r.ok).toBe(true)
    expect(r.errors).toEqual([])
  })

  it('AC-2：平均每段 < 1s 输出 warning beat_density_high 且不阻断', () => {
    const unit: StoryboardUnit = {
      unitId: '01',
      durationSec: 4,
      beats: [beat(0, 0.8), beat(0.8, 1.6), beat(1.6, 2.4), beat(2.4, 3.2), beat(3.2, 4)],
    }
    const r = validateStoryboardScript(goldenScript({ units: [unit] }), capsWith())
    expect(r.ok).toBe(true)
    expect(r.warnings.map((w) => w.code)).toContain('beat_density_high')
    expect(r.warnings[0]?.unitId).toBe('01')
  })

  it('AC-2：平均每段 ≥ 1s 不报 density warning', () => {
    const unit: StoryboardUnit = { unitId: '01', durationSec: 4, beats: [beat(0, 2), beat(2, 4)] }
    const r = validateStoryboardScript(goldenScript({ units: [unit] }), capsWith())
    expect(r.warnings).toEqual([])
  })

  it('AC-3：action / lighting / camera 任一为空 ⇒ missing_beat_field', () => {
    for (const field of ['action', 'lighting', 'camera'] as const) {
      const script = goldenScript()
      script.units[0]!.beats[0] = { ...script.units[0]!.beats[0]!, [field]: '   ' }
      expect(codes(script)).toContain('missing_beat_field')
    }
  })

  it('AC-3：dialogue 非法 kind / 缺 speaker / 缺 addressee / 缺 text', () => {
    const mk = (line: Partial<StoryboardBeat['dialogue'][number]>) => {
      const script = goldenScript()
      script.units[0]!.beats[1] = {
        ...script.units[0]!.beats[1]!,
        dialogue: [{ kind: 'dialogue', speaker: '许曼', addressee: '顾砚辞', text: '台词', ...line } as never],
      }
      return codes(script)
    }
    expect(mk({ kind: 'shout' as never })).toContain('dialogue_invalid_kind')
    expect(mk({ speaker: '  ' })).toContain('dialogue_missing_speaker')
    expect(mk({ addressee: '' })).toContain('dialogue_missing_addressee')
    expect(mk({ text: '   ' })).toContain('dialogue_empty_text')
  })

  it('AC-3：monologue 缺 inner 布尔 ⇒ dialogue_missing_inner；给了 inner=false 合法', () => {
    const script = goldenScript()
    script.units[0]!.beats[1] = {
      ...script.units[0]!.beats[1]!,
      dialogue: [{ kind: 'monologue', speaker: '沈知意', text: '不能退' }],
    }
    expect(codes(script)).toContain('dialogue_missing_inner')

    script.units[0]!.beats[1]!.dialogue[0]!.inner = false
    expect(codes(script)).not.toContain('dialogue_missing_inner')
  })

  it('AC-3：同段 ≥2 条非旁白缺 speakerPosition ⇒ dialogue_missing_position；单人缺站位合法', () => {
    const single = goldenScript()
    single.units[0]!.beats[1]!.dialogue[0]!.speakerPosition = undefined
    expect(codes(single)).not.toContain('dialogue_missing_position')

    const multi = goldenScript()
    multi.units[0]!.beats[1] = {
      ...multi.units[0]!.beats[1]!,
      dialogue: [
        { kind: 'dialogue', speaker: '许曼', addressee: '顾砚辞', text: '台词一', speakerPosition: '画面右侧' },
        { kind: 'dialogue', speaker: '顾砚辞', addressee: '许曼', text: '台词二' },
      ],
    }
    expect(codes(multi)).toContain('dialogue_missing_position')
  })

  it('AC-3：dialogue:[] 与 sound:[] 合法；字段缺失按 invalid_script 拒', () => {
    const empty = goldenScript()
    empty.units[0]!.beats[0]!.dialogue = []
    empty.units[0]!.beats[0]!.sound = []
    expect(validateStoryboardScript(empty, capsWith()).ok).toBe(true)

    const missing = goldenScript()
    delete (missing.units[0]!.beats[0] as unknown as Record<string, unknown>).dialogue
    expect(codes(missing)).toContain('invalid_script')
  })

  it('AC-3：sound 非法 kind / 非 silence 空描述 / silence 与其它互斥', () => {
    const mk = (sound: StoryboardBeat['sound']) => {
      const script = goldenScript()
      script.units[0]!.beats[0]!.sound = sound
      return codes(script)
    }
    expect(mk([{ kind: 'whoosh' as never, description: 'x' }])).toContain('sound_invalid_kind')
    expect(mk([{ kind: 'sfx', description: '  ' }])).toContain('sound_missing_description')
    expect(mk([{ kind: 'silence', description: '' }, { kind: 'sfx', description: 'x' }])).toContain('sound_silence_conflict')
    expect(mk([{ kind: 'silence', description: '' }])).not.toContain('sound_missing_description')
    expect(validateStoryboardScript((() => {
      const s = goldenScript()
      s.units[0]!.beats[0]!.sound = [{ kind: 'silence', description: '' }]
      return s
    })(), capsWith()).ok).toBe(true)
  })

  it('AC-3：非法 unitId / 重复 unitId / 非法 unit 时长', () => {
    const badId = goldenScript()
    badId.units[0]!.unitId = '1'
    expect(codes(badId)).toContain('invalid_unit_id')

    const dup = goldenScript({ units: [{ ...goldenUnit(), unitId: '01' }, { ...goldenUnit(), unitId: '01' }] })
    expect(codes(dup)).toContain('duplicate_unit_id')

    const tooLong = goldenScript({ units: gold(13) })
    expect(codes(tooLong)).toContain('invalid_unit_duration')

    const fraction = goldenScript({ units: gold(5.5) })
    expect(codes(fraction)).toContain('invalid_unit_duration')
  })

  it('AC-3：离散档位 allowedDurations=[5,10] 下 7s 拒、5s 收', () => {
    const caps = capsWith({ allowedDurations: [5, 10] })
    expect(validateStoryboardScript(goldenScript({ units: gold(7) }), caps).errors.map((e) => e.code)).toContain(
      'invalid_unit_duration',
    )
    expect(validateStoryboardScript(goldenScript({ units: [makeUnit('01', 5)] }), caps).ok).toBe(true)
  })

  it('AC-3：非法 episode / aspectRatio / version 被拒 invalid_script 或 invalid_episode_duration', () => {
    expect(codes(goldenScript({ episode: 0 }))).toContain('invalid_script')
    expect(codes(goldenScript({ episode: 100 }))).toContain('invalid_script')
    expect(codes(goldenScript({ aspectRatio: '4:3' }))).toContain('invalid_script')
    expect(codes(goldenScript({ version: 2 as never }))).toContain('invalid_script')
    expect(codes(goldenScript({ durationSec: 0 }))).toContain('invalid_episode_duration')
    expect(codes(goldenScript({ durationSec: 3601 }))).toContain('invalid_episode_duration')
    expect(codes(goldenScript({ durationSec: 90.5 }))).toContain('invalid_episode_duration')
  })

  it('AC-3：empty_units 被拒', () => {
    expect(codes(goldenScript({ units: [] }))).toContain('empty_units')
  })
})

/** 单分镜、覆盖 [0,d] 的合法单元（用于时长校验用例）。 */
function makeUnit(unitId: string, d: number): StoryboardUnit {
  return { unitId, durationSec: d, beats: [beat(0, d)] }
}

function gold(d: number): StoryboardUnit[] {
  return [makeUnit('01', d)]
}

// ---------------------------------------------------------------------------
// AC-4：planEpisodeUnits
// ---------------------------------------------------------------------------

describe('planEpisodeUnits（AC-4）', () => {
  it('T=180, [4..12] ⇒ 15 个 12s', () => {
    const r = planEpisodeUnits({ episodeDurationSec: 180, capabilities: CAPS })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.units).toHaveLength(15)
    expect(r.units.every((u) => u.durationSec === 12)).toBe(true)
    expect(r.units[0]!.unitId).toBe('01')
    expect(r.units[14]!.unitId).toBe('15')
  })

  it('T=62 ⇒ 6 个合法分镜且 Σ=62（[12,12,12,12,10,4]）', () => {
    const r = planEpisodeUnits({ episodeDurationSec: 62, capabilities: CAPS })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.units.map((u) => u.durationSec)).toEqual([12, 12, 12, 12, 10, 4])
  })

  it('T=181 ⇒ 16 个、Σ=181、每个 ∈[4,12]、确定性', () => {
    const a = planEpisodeUnits({ episodeDurationSec: 181, capabilities: CAPS })
    const b = planEpisodeUnits({ episodeDurationSec: 181, capabilities: CAPS })
    expect(a).toEqual(b)
    expect(a.ok).toBe(true)
    if (!a.ok) return
    expect(a.units).toHaveLength(16)
    expect(a.units.reduce((s, u) => s + u.durationSec, 0)).toBe(181)
    expect(a.units.every((u) => u.durationSec >= 4 && u.durationSec <= 12)).toBe(true)
  })

  it('离散档位 [5,10]：T=15 ⇒ [10,5]；T=12 ⇒ episode_duration_unrepresentable', () => {
    const ok = planEpisodeUnits({ episodeDurationSec: 15, capabilities: capsWith({ allowedDurations: [5, 10] }) })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.units.map((u) => u.durationSec)).toEqual([10, 5])

    const bad = planEpisodeUnits({ episodeDurationSec: 12, capabilities: capsWith({ allowedDurations: [5, 10] }) })
    expect(bad).toEqual({ ok: false, reason: 'episode_duration_unrepresentable' })
  })

  it('T 非正整数 / 小于模型最小时长 ⇒ episode_duration_out_of_range', () => {
    expect(planEpisodeUnits({ episodeDurationSec: 0, capabilities: CAPS })).toEqual({
      ok: false,
      reason: 'episode_duration_out_of_range',
    })
    expect(planEpisodeUnits({ episodeDurationSec: 3, capabilities: CAPS })).toEqual({
      ok: false,
      reason: 'episode_duration_out_of_range',
    })
    expect(planEpisodeUnits({ episodeDurationSec: 7.5, capabilities: CAPS })).toEqual({
      ok: false,
      reason: 'episode_duration_out_of_range',
    })
  })

  it('AC-4：T=180 的脚本校验不引用 CHAIN_LENGTH_PROFILES（合法、无 profile 相关错误码）', () => {
    const plan = planEpisodeUnits({ episodeDurationSec: 180, capabilities: CAPS })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    const units: StoryboardUnit[] = plan.units.map((u) => makeUnit(u.unitId, u.durationSec))
    const r = validateStoryboardScript(goldenScript({ durationSec: 180, units }), capsWith())
    expect(r.ok).toBe(true)
    expect(r.errors.map((e) => e.code).join(',')).not.toContain('profile')
  })
})

// ---------------------------------------------------------------------------
// AC-1 / AC-6：序列化 + 既有 S5/S6 接线
// ---------------------------------------------------------------------------

const TABLE_EXPORT: TimelineExport = {
  fileName: 'drama-s6',
  resolution: '720p',
  format: 'mp4',
  volume: 1,
  muted: false,
  keepFullAudioTail: true,
}

describe('serializeStoryboardScriptToTable（AC-1）', () => {
  it('黄金夹具序列化为固定 11 列表（一分镜镜头一行 V01·S01..S05）', () => {
    const table = serializeStoryboardScriptToTable(goldenScript())
    const lines = table.split('\n')
    expect(lines[0]).toBe('| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |')
    expect(lines[1]).toBe('|---|---|---|---|---|---|---|---|---|---|---|')
    expect(lines).toHaveLength(2 + 5)
    // 行：V01·S01，局部偏移 [0-2s]，Audio 两轨拼接
    expect(lines[2]).toContain('| V01·S01 | [0-2s] 沈知意位于画面左侧')
    expect(lines[2]).toContain('| 中景缓慢推近，前景三角构图 | 2s |')
    expect(lines[2]).toContain('| sfx：轻微杯盏碰响；ambience：宴会厅低声交谈 |')
    expect(lines[2]).toContain('| 宴会厅暖金主光，低色温热调，杯沿高光 |')
    // 第 2 行音频为台词
    expect(lines[3]).toContain('台词 · 许曼：知意，不会连我和砚辞当年的事，还介意吧？')
  })

  it('幂等 + 通过真 validateStoryboardTable（maxDuration=12）', () => {
    const script = goldenScript()
    const a = serializeStoryboardScriptToTable(script)
    expect(serializeStoryboardScriptToTable(script)).toBe(a)
    const verdict = validateStoryboardTable(a, { maxDuration: 12 })
    expect(verdict.errors).toEqual([])
    expect(verdict.ok).toBe(true)
    expect(verdict.groups.map((g) => g.videoNodeId)).toEqual(['V01'])
    expect(verdict.groups[0]!.duration).toBe(10)
    expect(verdict.groups[0]!.beats.map((b) => [b.startSec, b.endSec])).toEqual([
      [0, 2],
      [2, 6],
      [6, 7],
      [7, 8],
      [8, 10],
    ])
  })

  it('AC-1：经真 storyboardToClips 编译，clips=units、时长/role 对齐', () => {
    const script = goldenScript({
      durationSec: 16,
      units: [
        goldenUnit(),
        {
          unitId: '02',
          durationSec: 6,
          beats: [beat(0, 3, { action: '沈知意离场' }), beat(3, 6, { action: '顾砚辞回身' })],
        },
      ],
    })
    const table = serializeStoryboardScriptToTable(script)
    const assets: StoryboardAssetNode[] = [
      { id: 'canvas-v01', type: 'image', data: { videoNodeId: 'V01' } },
      { id: 'canvas-v02', type: 'image', data: { videoNodeId: 'V02' } },
    ]
    const compiled = storyboardToClips({
      storyboardTable: table,
      assets,
      modelKey: 'seedance-2.0',
      timelineExport: TABLE_EXPORT,
    })
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return
    expect(compiled.plan.clips).toHaveLength(script.units.length)
    expect(compiled.plan.clips.map((c) => c.durationSec)).toEqual([10, 6])
    expect(compiled.plan.clips.map((c) => c.role)).toEqual(['V01', 'V02'])
    const firstClip = compiled.plan.clips[0]
    expect(firstClip?.beats?.[0]).toContain('[0-2s]')
    expect(firstClip?.beats?.[4]).toContain('[8-10s]')
    expect(compiled.plan.clips[1]!.beats).toEqual([
      '[0-3s] 沈知意离场；运镜：固定机位中景；光影：暖金主光',
      '[3-6s] 顾砚辞回身；运镜：固定机位中景；光影：暖金主光',
    ])
  })

  it('小数秒与 silence 的 Audio 呈现', () => {
    const unit: StoryboardUnit = {
      unitId: '03',
      durationSec: 7,
      beats: [
        beat(0, 2.5, { action: '甲', sound: [{ kind: 'silence', description: '' }] }),
        beat(2.5, 7, { action: '乙' }),
      ],
    }
    const table = serializeStoryboardScriptToTable(goldenScript({ units: [unit] }))
    expect(table).toContain('[0-2.5s] 甲')
    expect(table).toContain('| 2.5s |')
    expect(table).toContain('| 静默 |')
    expect(validateStoryboardTable(table, { maxDuration: 12 }).ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// AC-7：下游分段与提示词正文
// ---------------------------------------------------------------------------

describe('composeUnitMotionSegments / composeUnitMotionPromptText（AC-7）', () => {
  it('10s 分镜 ⇒ 5 段，覆盖 [0,10]，逐段带运镜与光影', () => {
    const segments = composeUnitMotionSegments(goldenUnit())
    expect(segments).toHaveLength(5)
    expect(segments.map((s) => [s.startSec, s.endSec])).toEqual([
      [0, 2],
      [2, 6],
      [6, 7],
      [7, 8],
      [8, 10],
    ])
    expect(segments[0]!.action).toContain('运镜：中景缓慢推近，前景三角构图')
    expect(segments[0]!.action).toContain('光影：宴会厅暖金主光，低色温热调，杯沿高光')
  })

  it('5s / 4s 分镜同样恒返回分段（无 <8s 门、无 null）', () => {
    for (const d of [4, 5, 8, 12]) {
      const unit = makeUnit('01', d)
      expect(composeUnitMotionSegments(unit)).toEqual([
        { startSec: 0, endSec: d, action: expect.stringContaining('运镜：') },
      ])
    }
  })

  it('4s/5s 分段直接通过真 validateVideoPromptPreset（AC-7 放开后）', () => {
    const preset = (duration: number, segments: ReturnType<typeof composeUnitMotionSegments>) => ({
      style: { id: 'style-05', resolved: '港风复古风' },
      color: { id: 'color-11', resolved: '复古红绿色调' },
      composition: { id: 'composition-01', resolved: '三分法构图' },
      rhythm: { id: 'rhythm-01', resolved: '一镜到底' },
      camera: { body: 'Sony Venice', lens: 'Cooke S4', focal: '35mm', aperture: 'f/4' },
      continuousTake: true,
      timeSegments: segments,
    })
    for (const d of [4, 5, 8]) {
      const verdict = validateVideoPromptPreset({ preset: preset(d, composeUnitMotionSegments(makeUnit('01', d))), duration: d })
      expect(verdict).toMatchObject({ ok: true })
    }
  })

  it('composeUnitMotionPromptText 与 segments 同序同边界，逐行 [t0-t1s]', () => {
    const unit: StoryboardUnit = {
      unitId: '01',
      durationSec: 7,
      beats: [beat(0, 2.5, { action: '甲' }), beat(2.5, 7, { action: '乙' })],
    }
    const lines = composeUnitMotionPromptText(unit).split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('[0-2.5s] 甲；运镜：固定机位中景；光影：暖金主光')
    expect(lines[1]).toBe('[2.5-7s] 乙；运镜：固定机位中景；光影：暖金主光')
  })
})

// ---------------------------------------------------------------------------
// AC-7：资产视图与音频 kind 映射
// ---------------------------------------------------------------------------

describe('deriveAssetPromptInput / 音频映射', () => {
  it('按分镜聚合 beats 且回指 unitId；dialogueBySpeaker 合并同说话人', () => {
    const script = goldenScript({
      durationSec: 18,
      units: [
        goldenUnit(),
        {
          unitId: '02',
          durationSec: 8,
          beats: [
            beat(0, 4, {
              dialogue: [{ kind: 'narration', text: '那一晚之后，沈知意再没回头。' }],
            }),
            beat(4, 8, {
              dialogue: [{ kind: 'monologue', speaker: '沈知意', inner: true, text: '我不能退。' }],
            }),
          ],
        },
      ],
    })
    const view = deriveAssetPromptInput(script)
    expect(view.units).toHaveLength(2)
    expect(view.units[0]!.unitId).toBe('01')
    expect(view.units[0]!.beats).toHaveLength(5)
    expect(view.units[0]!.beats[1]!.dialogue[0]!.text).toContain('知意')
    expect(view.units[1]!.beats[1]!.dialogue[0]).toMatchObject({ kind: 'monologue', inner: true })
    expect(view.dialogueBySpeaker['许曼']).toEqual([
      {
        unitId: '01',
        beatIndex: 1,
        kind: 'dialogue',
        addressee: '顾砚辞',
        speakerPosition: '画面右侧，挽住顾砚辞手臂，抬眼看向沈知意',
        inner: undefined,
        text: '知意，不会连我和砚辞当年的事，还介意吧？',
      },
    ])
    expect(view.dialogueBySpeaker['顾砚辞']?.[0]).toMatchObject({ unitId: '01', beatIndex: 4 })
    expect(view.dialogueBySpeaker['旁白']?.[0]).toMatchObject({ unitId: '02', beatIndex: 0, kind: 'narration' })
    expect(view.dialogueBySpeaker['沈知意']?.[0]).toMatchObject({ unitId: '02', beatIndex: 1, inner: true })
  })

  it('音频 kind 映射八项逐一断言', () => {
    expect(mapStoryboardAudioKind({ source: 'dialogue', kind: 'dialogue' })).toBe('voice')
    expect(mapStoryboardAudioKind({ source: 'dialogue', kind: 'monologue', inner: false })).toBe('voice')
    expect(mapStoryboardAudioKind({ source: 'dialogue', kind: 'monologue', inner: true })).toBe('voice')
    expect(mapStoryboardAudioKind({ source: 'dialogue', kind: 'narration' })).toBe('voice')
    expect(mapStoryboardAudioKind({ source: 'sound', kind: 'sfx' })).toBe('design')
    expect(mapStoryboardAudioKind({ source: 'sound', kind: 'ambience' })).toBe('design')
    expect(mapStoryboardAudioKind({ source: 'sound', kind: 'silence' })).toBe('design')
    expect(mapStoryboardAudioKind({ source: 'sound', kind: 'bgm' })).toBe('music')
  })
})
