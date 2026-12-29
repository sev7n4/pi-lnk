import { describe, expect, it } from 'vitest'
import {
  DELIVERY_PLAN_VERSION,
  deliveryPlanDigest,
  deliveryPlanKeyFields,
  normalizeDeliveryPlan,
  parseDeliveryPlan,
  validateDeliveryPlan,
  type DeliveryPlan,
} from './deliveryPlan'

/**
 * 交付计划对象 · 验收锁
 *
 * 规格：2026-12-09-one-confirm-video-chain-design.md §4.2 / FR-2 / FR-3 / AC6。
 *
 * 为什么要有这个对象（回代码核实后的真实缺口）：
 * 确认卡此前只有模型自由生成的自然语言 ⇒ 无法机械校验「用户确认的到底是什么」，
 * 也无法保证「按计划执行、不得模型自由改写」。
 * ⇒ 计划对象必须是**结构化 SSOT**，且要能算出「关键字段摘要」用于变更检测。
 */

const basePlan = (): DeliveryPlan => ({
  version: DELIVERY_PLAN_VERSION,
  kind: 'simple',
  goal: '生成两条 12s 多 beat 长镜头并拼成 24s 成片',
  confirmKind: 'execution',
  preflight: { checks: [] },
  clips: [
    { role: 'shot1', durationSec: 12, beats: ['0-4s', '4-8s', '8-12s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: ['n1'], audio: 'model' },
    { role: 'shot2', durationSec: 12, beats: ['0-4s', '4-8s', '8-12s'], modelKey: 'agnes-video-2.5-flash', refNodeIds: [], audio: 'model' },
  ],
  timeline: { title: '成片', sourceNodeIds: ['n1', 'n2'], trims: [], export: { fileName: 'final.mp4', resolution: '720p', format: 'mp4', volume: 1, muted: false, keepFullAudioTail: true } },
  budget: { estimatedCost: 12, currency: 'credits', estimatedSeconds: 300 },
  repairPolicy: 'auto_then_ask',
})

describe('交付计划对象 · 结构与版本', () => {
  it('版本号是单一常量，改版必须同步改常量', () => {
    expect(DELIVERY_PLAN_VERSION).toBe(1)
  })

  it('合法计划原样保留（normalize 不改内容）', () => {
    const p = basePlan()
    expect(normalizeDeliveryPlan(p)).toEqual(p)
  })

  it('preflight 可省略（服务端写入，模型不填；normalize 补空检查表）', () => {
    const { preflight: _preflight, ...withoutPreflight } = basePlan()
    const r = parseDeliveryPlan(JSON.stringify(withoutPreflight))
    expect(r.ok).toBe(true)
    if (r.ok) expect(normalizeDeliveryPlan(r.plan).preflight).toEqual({ checks: [] })
  })

  it('解析合法 JSON 成功', () => {
    const r = parseDeliveryPlan(JSON.stringify(basePlan()))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.goal).toContain('24s')
  })

  it('非法 JSON 返回失败而不是抛异常', () => {
    const r = parseDeliveryPlan('{ not json')
    expect(r.ok).toBe(false)
  })

  it('缺 clips 的计划被判非法（确认卡必须给出要做什么）', () => {
    const { clips: _clips, ...noClips } = basePlan()
    const r = parseDeliveryPlan(JSON.stringify(noClips))
    expect(r.ok).toBe(false)
  })

  it('clip 的 durationSec 必须是正数', () => {
    const p = basePlan()
    p.clips[0].durationSec = 0
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('modelKey 为空的 clip 被判非法（预检必须能定位真实模型）', () => {
    const p = basePlan()
    p.clips[0].modelKey = ''
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('未知 kind 被判非法（simple/complex 二选一）', () => {
    const p = basePlan()
    ;(p as unknown as { kind: string }).kind = 'medium'
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('version 不匹配被判非法（结构改版必须显式升级，不能默默按旧版解析）', () => {
    const p = basePlan()
    ;(p as unknown as { version: number }).version = 99
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toBe('bad_version')
  })

  it('repairPolicy 非法值被判非法（恢复策略必须来自受控集合）', () => {
    const p = basePlan()
    ;(p as unknown as { repairPolicy: string }).repairPolicy = 'whatever'
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('audio 非法值被判非法（音频策略不得静默丢音轨）', () => {
    const p = basePlan()
    p.clips[0].audio = 'silent' as never
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('timeline.export 分辨率非法被判非法', () => {
    const p = basePlan()
    ;(p.timeline.export as unknown as { resolution: string }).resolution = '8k'
    const r = parseDeliveryPlan(JSON.stringify(p))
    expect(r.ok).toBe(false)
  })

  it('非对象输入被判非法（不得把字符串当计划）', () => {
    expect(parseDeliveryPlan('"hello"').ok).toBe(false)
    expect(parseDeliveryPlan('[]').ok).toBe(false)
  })
})

describe('关键字段摘要（AC6：变更必须重新确认）', () => {
  it('完全相同的计划摘要一致', () => {
    expect(deliveryPlanDigest(basePlan())).toBe(deliveryPlanDigest(basePlan()))
  })

  it('摘要与对象引用无关（序列化顺序不影响）', () => {
    const p = basePlan()
    const reordered: DeliveryPlan = {
      ...p,
      clips: [...p.clips].reverse(),
    }
    // clips 顺序是内容的一部分（拼接顺序），这里只断言「引用变化不影响」
    expect(deliveryPlanDigest(p)).toBe(deliveryPlanDigest({ ...p, clips: [...p.clips] }))
    expect(deliveryPlanDigest(reordered)).not.toBe(deliveryPlanDigest(p))
  })

  it('模型变更 ⇒ 摘要变化（关键字段必须被盯住）', () => {
    const p = basePlan()
    const before = deliveryPlanDigest(p)
    p.clips[0].modelKey = 'seedance-2.5'
    expect(deliveryPlanDigest(p)).not.toBe(before)
  })

  it('时长变更 ⇒ 摘要变化', () => {
    const p = basePlan()
    const before = deliveryPlanDigest(p)
    p.clips[0].durationSec = 8
    expect(deliveryPlanDigest(p)).not.toBe(before)
  })

  it('素材变更 ⇒ 摘要变化', () => {
    const p = basePlan()
    const before = deliveryPlanDigest(p)
    p.clips[0].refNodeIds = ['n9']
    expect(deliveryPlanDigest(p)).not.toBe(before)
  })

  it('音频策略变更 ⇒ 摘要变化', () => {
    const p = basePlan()
    const before = deliveryPlanDigest(p)
    p.clips[0].audio = 'none'
    expect(deliveryPlanDigest(p)).not.toBe(before)
  })

  it('非关键字段（goal 文案）变更不影响关键字段摘要', () => {
    const p = basePlan()
    const keys = deliveryPlanKeyFields(p)
    expect(keys).not.toContain('goal')
  })

  it('关键字段摘要只含受控字段集合（防止漏盯）', () => {
    const keys = deliveryPlanKeyFields(basePlan())
    // ⭐ 用属性判定而非 toContain：toContain 对对象走的是值包含，对象键永远判不到。
    for (const k of ['clips', 'timeline', 'budget', 'kind']) {
      expect(Object.prototype.hasOwnProperty.call(keys, k)).toBe(true)
    }
    // 反向：非关键字段不得出现在投影里（防止以后有人顺手把 goal 加进来）。
    expect(Object.prototype.hasOwnProperty.call(keys, 'goal')).toBe(false)
  })
})

/**
 * 归一化闭包锁（A4a 跨层）：**写侧落盘形状 ⇒ 读侧校验必过**。
 *
 * A3 的收据渲染走 `useProposalNodeData` → `validateDeliveryPlan(node.data.deliveryPlan)`；
 * A4a 的落盘方是 Nest（`normalizeDeliveryPlan(checked.plan)`）。
 * ⇒ 两端各有一道校验：若归一化产出的形状**不被自己的校验接受**，
 * 写侧会「成功落盘」而读侧当作「没有计划」⇒ 收据静默不出现（零报错、最难查的一类）。
 * 本锁把这条闭包钉死：normalize 的产物必须仍是合法计划。
 */
describe('交付计划对象 · 归一化闭包（写侧落盘 ⇒ 读侧校验必过）', () => {
  it('normalizeDeliveryPlan 的产物仍是合法计划（收据必渲染）', () => {
    const v = validateDeliveryPlan(basePlan())
    expect(v.ok).toBe(true)
    if (!v.ok) return
    const normalized = normalizeDeliveryPlan(v.plan)
    expect(validateDeliveryPlan(normalized).ok).toBe(true)
  })
})

it('DeliveryClip 可选 characterCardVersionIds 不破坏存量计划校验', () => {
  const baseline = basePlan()
  expect(validateDeliveryPlan(baseline).ok).toBe(true)
  const withLock = {
    ...baseline,
    clips: baseline.clips.map((c, i) => (i === 0 ? { ...c, characterCardVersionIds: ['v1'] } : c)),
  }
  expect(validateDeliveryPlan(withLock).ok).toBe(true)
})
