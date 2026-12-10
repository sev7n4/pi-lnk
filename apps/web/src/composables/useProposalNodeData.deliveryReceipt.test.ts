import { describe, expect, it } from 'vitest'
import { deliveryPlanDigest, type DeliveryPlan } from '@lnkpi/shared'
import { resolveProposalNodeData, type ProposalCanvasNode } from './useProposalNodeData'

/**
 * 节点 → 交付计划 → 执行收据 的投影锁（FR-2 · A3）。
 *
 * ⭐ 核心口径：**fail-closed**
 * - node data 上没有 `deliveryPlan` ⇒ 没有计划 ⇒ 没有收据；
 * - node data 上的 `deliveryPlan` 不合法（版本不认识 / 字段缺失）⇒ **当作没有计划**
 *   ⇒ 绝不尽力解析出半份计划（那样用户看到的收据与系统实际执行的对象不是同一个）。
 */

function plan(overrides: Partial<DeliveryPlan> = {}): DeliveryPlan {
  return {
    version: 1,
    kind: 'simple',
    goal: '一条 12 秒产品短片',
    confirmKind: 'execution',
    preflight: { checks: [], passed: true },
    clips: [
      { role: 'shot1', durationSec: 4, beats: ['0-2s', '2-4s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: ['r1'], audio: 'none' },
      { role: 'shot2', durationSec: 8, modelKey: 'agnes-video-2.5-flash', audio: 'model' },
    ],
    timeline: {
      title: '产品短片',
      sourceNodeIds: ['n1'],
      export: { fileName: 'product.mp4', resolution: '1080p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true },
    },
    budget: { estimatedCost: 66, estimatedSeconds: 180 },
    repairPolicy: 'auto_then_ask',
    ...overrides,
  }
}

function nodeWith(data: Record<string, unknown>): ProposalCanvasNode {
  return { id: 'n1', type: 'video', data }
}

describe('useProposalNodeData — 执行收据投影（FR-2）', () => {
  it('node data 带合法 deliveryPlan ⇒ 投影出计划与收据', () => {
    const p = plan()
    const d = resolveProposalNodeData('n1', [nodeWith({ deliveryPlan: p })])!
    expect(d.deliveryPlan).toBeDefined()
    expect(d.deliveryReceipt).toBeDefined()
    expect(d.deliveryReceipt!.clipCount).toBe(2)
    expect(d.deliveryReceipt!.totalDurationSec).toBe(12)
    expect(d.deliveryReceipt!.clips[0].role).toBe('shot1')
    expect(d.deliveryReceipt!.clips[0].beatsCount).toBe(2)
    expect(d.deliveryReceipt!.clips[0].refCount).toBe(1)
    expect(d.deliveryReceipt!.clips[1].beatsCount).toBe(0)
    expect(d.deliveryReceipt!.resolution).toBe('1080p')
    expect(d.deliveryReceipt!.estimatedCost).toBe(66)
    // 指纹与 shared 口径一致（不各算各的）
    expect(d.deliveryReceipt!.digest).toBe(deliveryPlanDigest(p))
  })

  it('node data 无 deliveryPlan ⇒ 无计划、无收据（不造数）', () => {
    const d = resolveProposalNodeData('n1', [nodeWith({ prompt: 'x' })])!
    expect(d.deliveryPlan).toBeUndefined()
    expect(d.deliveryReceipt).toBeUndefined()
  })

  it('⭐ fail-closed：node data 的 deliveryPlan 不合法 ⇒ 当作没有计划（不渲染收据）', () => {
    // 版本不认识
    const badVersion = resolveProposalNodeData('n1', [nodeWith({ deliveryPlan: plan({ version: 99 as unknown as 1 }) })])!
    expect(badVersion.deliveryPlan).toBeUndefined()
    expect(badVersion.deliveryReceipt).toBeUndefined()

    // clip 时长非法
    const badPlan = plan()
    badPlan.clips = [{ role: 'x', durationSec: 0, modelKey: 'm' }]
    const bad = resolveProposalNodeData('n1', [nodeWith({ deliveryPlan: badPlan })])!
    expect(bad.deliveryPlan).toBeUndefined()
    expect(bad.deliveryReceipt).toBeUndefined()

    // 不是对象
    const notObj = resolveProposalNodeData('n1', [nodeWith({ deliveryPlan: 'abc' })])!
    expect(notObj.deliveryPlan).toBeUndefined()
    expect(notObj.deliveryReceipt).toBeUndefined()
  })

  it('⭐ 禁造数：计划未给预算 ⇒ 收据 estimatedCost 为 undefined（不是 0）', () => {
    const d = resolveProposalNodeData('n1', [nodeWith({ deliveryPlan: plan({ budget: {} }) })])!
    expect(d.deliveryReceipt).toBeDefined()
    expect(d.deliveryReceipt!.estimatedCost).toBeUndefined()
    expect(d.deliveryReceipt!.estimatedSeconds).toBeUndefined()
  })

  it('节点缺失 ⇒ null（既有语义不回归）', () => {
    expect(resolveProposalNodeData('ghost', [nodeWith({})])).toBeNull()
  })
})
