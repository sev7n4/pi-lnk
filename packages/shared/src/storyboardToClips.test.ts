import { describe, expect, it } from 'vitest'
import { validateDeliveryPlan, deliveryPlanDigest } from './deliveryPlan'
import type { TimelineExport } from './canvas/videoTimeline'
import { storyboardToClips, type StoryboardAssetNode } from './storyboardToClips'

const HEADER = '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
const SEP = '|---|---|---|---|---|---|---|---|---|---|---|'
const TABLE_EXPORT: TimelineExport = {
  fileName: 'drama-s6',
  resolution: '720p',
  format: 'mp4',
  volume: 1,
  muted: false,
  keepFullAudioTail: true,
}

function row(shotId: string, beats: string, duration: string): string {
  return `| ${shotId} | ${beats} | MS | 平视 | 主体 | static | ${duration} | 变化 | 调度 | 静默 | 锚点 |`
}

function table(rows: string[]): string {
  return `# 镜头表\n\n${HEADER}\n${SEP}\n${rows.join('\n')}\n`
}

/** 分组 V01（S01+S02 合并为一个视频节点）+ 裸 S03（一镜一节点）。 */
const TABLE = table([
  row('V01·S01', '[0-3s] 车厢全景推近', '3s'),
  row('V01·S02', '[0-4s] 手机滑落', '4s'),
  row('S03', '[0-5s] 苏晚抬头', '5s'),
])

const ASSETS: StoryboardAssetNode[] = [
  { id: 'canvas-v01', type: 'image', data: { shotId: 'V01', role: '基准卡' } },
  { id: 'canvas-s03', type: 'image', data: { shotId: 'S03', role: '静帧' } },
]

function compile(overrides: Partial<Parameters<typeof storyboardToClips>[0]> = {}) {
  return storyboardToClips({
    storyboardTable: TABLE,
    assets: ASSETS,
    modelKey: 'seedance-2.0',
    timelineExport: TABLE_EXPORT,
    ...overrides,
  })
}

describe('storyboardToClips (AC-4 / AC-5)', () => {
  it('确定性编译：分组与裸镜按行序对齐，validateDeliveryPlan PASS', () => {
    const r = compile()
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.verdict.ok).toBe(true)
    expect(r.plan.clips.map((c) => c.role)).toEqual(['V01', 'S03'])
    expect(r.plan.clips.map((c) => c.durationSec)).toEqual([7, 5])
    expect(r.plan.clips.map((c) => c.nodeId)).toEqual(['canvas-v01', 'canvas-s03'])
    expect(r.plan.clips[0]!.beats).toEqual(['[0-3s] 车厢全景推近', '[3-7s] 手机滑落'])
    expect(r.plan.clips[1]!.beats).toEqual(['[0-5s] 苏晚抬头'])
    expect(r.plan.timeline.sourceNodeIds).toEqual(['canvas-v01', 'canvas-s03'])
    expect(r.plan.budget.estimatedSeconds).toBe(12)
    expect(validateDeliveryPlan(r.plan).ok).toBe(true)
    const again = compile()
    expect(r.plan).toEqual(again.ok ? again.plan : null)
  })

  it('nodeBindings 显式绑定真实节点 id 优先，缺失节点 ⇒ 整链拒绝且禁造占位 id', () => {
    const ok = compile({ nodeBindings: { V01: 'canvas-v01', S03: 'canvas-s03' } })
    expect(ok.ok).toBe(true)

    const bad = compile({ nodeBindings: { V01: 'canvas-v01', S03: 'invented-node' } })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors.join(';')).toContain('unknown_node_id:invented-node')
  })

  it('Σbeat ≠ 时长或超 duration.max ⇒ 调真实 validateStoryboardTable 拒绝（AC-4）', () => {
    const badBeat = compile({ storyboardTable: table([row('S01', '[0-3s] 甲', '5s')]), assets: [{ id: 'n1', type: 'image', data: { shotId: 'S01' } }] })
    expect(badBeat.ok).toBe(false)
    if (!badBeat.ok) expect(badBeat.errors.join(';')).toContain('Σ(beat 区间)')

    const tooLong = compile({ storyboardTable: table([row('S01', '[0-15s] 甲', '15s')]), assets: [{ id: 'n1', type: 'image', data: { shotId: 'S01' } }], maxDuration: 12 })
    expect(tooLong.ok).toBe(false)
    if (!tooLong.ok) expect(tooLong.errors.join(';')).toContain('超过模型能力上限')
  })

  it('timeline.export 六字段缺失 ⇒ 拒绝（禁造数）', () => {
    const bad = compile({ timelineExport: { ...TABLE_EXPORT, resolution: undefined } as never })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.errors.join(';')).toContain('bad_timeline_export')
  })

  it('变异自检：改一行镜头表时长 ⇒ 输出 plan digest 必变', () => {
    const before = compile()
    const after = compile({ storyboardTable: table([
      row('V01·S01', '[0-3s] 车厢全景推近', '3s'),
      row('V01·S02', '[0-5s] 手机滑落', '5s'),
      row('S03', '[0-5s] 苏晚抬头', '5s'),
    ]) })
    expect(before.ok && after.ok).toBe(true)
    if (before.ok && after.ok) {
      expect(deliveryPlanDigest(before.plan)).not.toBe(deliveryPlanDigest(after.plan))
      expect(after.plan.clips[0]!.durationSec).toBe(8)
    }
  })
})
