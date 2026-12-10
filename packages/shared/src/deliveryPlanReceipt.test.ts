import { describe, expect, it } from 'vitest'
import {
  deliveryPlanDigest,
  type DeliveryPlan,
} from './deliveryPlan'
import { deliveryPlanReceipt } from './deliveryPlanReceipt'

/**
 * 执行收据投影（FR-2）的锁。
 *
 * ⭐ 三条不可退让的口径（每条都有对应的变异自检目标）：
 * ① fail-closed：计划不合法 ⇒ `null`（不返回部分收据）；
 * ② 禁造数：预算缺失 ⇒ `undefined`（不填 0）；
 * ③ 指纹一致性：收据 digest === `deliveryPlanDigest`（同一口径，不各算各的）。
 */

function plan(overrides: Partial<DeliveryPlan> = {}): DeliveryPlan {
  return {
    version: 1,
    kind: 'simple',
    goal: '一条 12 秒产品短片',
    confirmKind: 'execution',
    preflight: { checks: [], passed: true },
    clips: [
      { role: 'shot1', durationSec: 4, beats: ['0-2s', '2-4s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: ['n-ref-1'], audio: 'none' },
      { role: 'shot2', durationSec: 8, beats: ['0-4s', '4-8s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: [], audio: 'model' },
    ],
    timeline: {
      title: '产品短片',
      sourceNodeIds: ['n1', 'n2'],
      export: {
        fileName: 'product.mp4',
        resolution: '1080p',
        format: 'mp4',
        volume: 1,
        muted: false,
        keepFullAudioTail: true,
      },
    },
    budget: { estimatedCost: 66, estimatedSeconds: 180, currency: 'credits' },
    repairPolicy: 'auto_then_ask',
    ...overrides,
  }
}

describe('deliveryPlanReceipt — 执行收据投影', () => {
  it('合法计划 ⇒ 投影出条数/总时长/每条 role+beats/模型清单/分辨率/预算', () => {
    const r = deliveryPlanReceipt(plan())
    expect(r).not.toBeNull()
    expect(r!.clipCount).toBe(2)
    // 总时长 = 各 clip 目标时长之和（12s），不是估算
    expect(r!.totalDurationSec).toBe(12)
    expect(r!.clips[0].role).toBe('shot1')
    expect(r!.clips[0].durationSec).toBe(4)
    expect(r!.clips[0].beatsCount).toBe(2)
    expect(r!.clips[0].beats).toEqual(['0-2s', '2-4s'])
    expect(r!.clips[0].refCount).toBe(1)
    expect(r!.clips[1].refCount).toBe(0)
    // 模型清单去重
    expect(r!.models).toEqual(['agnes-video-2.5-flash'])
    expect(r!.audioStrategies).toEqual(['none', 'model'])
    expect(r!.resolution).toBe('1080p')
    expect(r!.format).toBe('mp4')
    expect(r!.fileName).toBe('product.mp4')
    expect(r!.timelineTitle).toBe('产品短片')
    expect(r!.estimatedCost).toBe(66)
    expect(r!.estimatedSeconds).toBe(180)
  })

  it('⭐ 禁造数：预算缺失 ⇒ estimatedCost/estimatedSeconds 为 undefined（不是 0）', () => {
    const r = deliveryPlanReceipt(plan({ budget: {} }))
    expect(r).not.toBeNull()
    expect(r!.estimatedCost).toBeUndefined()
    expect(r!.estimatedSeconds).toBeUndefined()
    // 不得出现 0 冒充「预估免费」
    expect(r!.estimatedCost).not.toBe(0)
    expect(r!.estimatedSeconds).not.toBe(0)
  })

  it('⭐ fail-closed：计划非法 ⇒ 返回 null（不返回部分收据）', () => {
    // version 不匹配
    expect(deliveryPlanReceipt(plan({ version: 2 as unknown as 1 }))).toBeNull()
    // durationSec = 0
    const badDur = plan()
    badDur.clips = [{ role: 'shot1', durationSec: 0, modelKey: 'm' }]
    expect(deliveryPlanReceipt(badDur)).toBeNull()
    // modelKey 空串
    const badModel = plan()
    badModel.clips = [{ role: 'shot1', durationSec: 4, modelKey: '' }]
    expect(deliveryPlanReceipt(badModel)).toBeNull()
    // timeline.export 非法
    const badExport = plan()
    badExport.timeline.export = { ...badExport.timeline.export, resolution: '8k' as unknown as '1080p' }
    expect(deliveryPlanReceipt(badExport)).toBeNull()
  })

  it('null / undefined ⇒ null（没有计划就没有收据，不造数）', () => {
    expect(deliveryPlanReceipt(null)).toBeNull()
    expect(deliveryPlanReceipt(undefined)).toBeNull()
  })

  it('⭐ 指纹一致性：收据 digest === deliveryPlanDigest（同一口径，不各算各的）', () => {
    const p = plan()
    const r = deliveryPlanReceipt(p)
    expect(r!.digest).toBe(deliveryPlanDigest(p))
  })

  it('指纹随关键字段变化（AC6：模型/时长变了 ⇒ 指纹变 ⇒ 须重新确认）', () => {
    const base = deliveryPlanReceipt(plan())!.digest
    const changedModel = plan()
    changedModel.clips = changedModel.clips.map((c) => ({ ...c, modelKey: 'other-model' }))
    expect(deliveryPlanReceipt(changedModel)!.digest).not.toBe(base)

    const changedDur = plan()
    changedDur.clips = changedDur.clips.map((c) => ({ ...c, durationSec: c.durationSec + 1 }))
    expect(deliveryPlanReceipt(changedDur)!.digest).not.toBe(base)
  })

  it('beats / refNodeIds 缺失 ⇒ beatsCount=0、refCount=0，且不补 undefined 之外的值', () => {
    const p = plan()
    p.clips = [{ role: 'shot1', durationSec: 3, modelKey: 'm' }]
    const r = deliveryPlanReceipt(p)
    expect(r!.clips[0].beatsCount).toBe(0)
    expect(r!.clips[0].beats).toBeUndefined()
    expect(r!.clips[0].refCount).toBe(0)
    expect(r!.audioStrategies).toEqual([])
  })

  it('零条 clip 的合法计划 ⇒ clipCount=0、totalDurationSec=0（不是非法）', () => {
    const p = plan()
    p.clips = []
    const r = deliveryPlanReceipt(p)
    expect(r).not.toBeNull()
    expect(r!.clipCount).toBe(0)
    expect(r!.totalDurationSec).toBe(0)
  })

  it('⭐ 口径锁：总时长 = 各 clip 时长之**和**（不是按条数估算）', () => {
    // 只断言具体数字会被「语义等价变异」绕过（条数×6 恰好等于 4+8 ⇒ 假绿），
    // ⇒ 这里锁**口径**：改单条时长 ⇒ 总时长必须同步变化（按条数估算的变体不会变）。
    const base = plan()
    const before = deliveryPlanReceipt(base)!.totalDurationSec

    const bumped = plan()
    bumped.clips = bumped.clips.map((c, i) => (i === 0 ? { ...c, durationSec: c.durationSec + 1 } : c))
    const after = deliveryPlanReceipt(bumped)!.totalDurationSec

    expect(after).toBe(before + 1)
    // 且必须严格等于逐条求和
    expect(after).toBe(
      bumped.clips.reduce((sum, c) => sum + c.durationSec, 0),
    )
    // 换条数（2 → 3）时也必须重算，不得停留在旧值
    const three = plan()
    three.clips = [...three.clips, { role: 'shot3', durationSec: 2, modelKey: 'm3' }]
    expect(deliveryPlanReceipt(three)!.totalDurationSec).toBe(14)
  })
})
