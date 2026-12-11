import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { DeliveryPlan } from '@lnkpi/shared'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import type { TimelinePart } from './turnTimeline'
import type { ProposalCanvasNode } from '@/composables/useProposalNodeData'
import { resolveModelDisplayName } from '@/utils/model-display'

/**
 * 执行收据的**渲染**锁（FR-2 · A3）。
 *
 * ⭐ 两条不可退让的口径：
 * ① **有权威计划才渲染**：node data 没有合法 `deliveryPlan` ⇒ 整区不渲染
 *    （不造数、不假装有收据、不从零散字段拼一份出来）。
 * ② **计划内容如实呈现**：条数 / 总时长 / 每条 role+时长+beat / 模型 / 成片 / 预算
 *    —— 缺什么就不显示什么（预算缺失 ⇒ 不显示「预计 N 积分」，绝不显示 0）。
 */

type ProposalPart = Extract<TimelinePart, { kind: 'proposal' }>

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

function proposalPart(overrides: Partial<ProposalPart> = {}): TimelinePart {
  return {
    kind: 'proposal',
    id: 'proposal:call-1',
    toolName: 'propose_generation',
    nodeId: 'n1',
    title: '提议生成',
    status: 'pending_confirm',
    callId: 'call-1',
    startedAt: Date.now(),
    ...overrides,
  }
}

function mountCard(opts: { parts?: TimelinePart[]; data?: Record<string, unknown> } = {}) {
  const node: ProposalCanvasNode = {
    id: 'n1',
    type: 'video',
    data: { label: '产品短片', prompt: '极简耳机', videoModel: 'agnes-video-2.5-flash', ...(opts.data ?? {}) },
  }
  return mount(AgentTurnTimeline, {
    props: { parts: opts.parts ?? [proposalPart()], canvasNodes: [node] },
  })
}

describe('AgentTurnTimeline — 执行收据（FR-2 · A3）', () => {
  it('有权威计划 ⇒ 渲染收据区：条数/总时长/每条 role+beat/模型/成片/预算', () => {
    const w = mountCard({ data: { deliveryPlan: plan() } })
    const receipt = w.find('[data-test="delivery-receipt"]')
    expect(receipt.exists()).toBe(true)
    const text = receipt.text()
    expect(text).toContain('执行收据')
    expect(text).toContain('2 条')
    expect(text).toContain('共 12s')
    expect(text).toContain('1080p')
    expect(text).toContain('预计 66 积分')
    expect(text).toContain('预计 180s 生成')
    expect(text).toContain('shot1')
    expect(text).toContain('shot2')
    expect(text).toContain('4s')
    expect(text).toContain('8s')
    expect(text).toContain('2 beat')
    expect(text).toContain('1 参考')
    expect(text).toContain('product.mp4')
    expect(text).toContain('产品短片')
    // 模型走展示名映射（渠道前缀 key 绝不外泄）
    expect(text).toContain(resolveModelDisplayName('agnes-video-2.5-flash'))
  })

  it('⭐ 无 deliveryPlan ⇒ 不渲染收据区（不造数、不假装有收据）', () => {
    const w = mountCard()
    expect(w.find('[data-test="delivery-receipt"]').exists()).toBe(false)
  })

  it('⭐ deliveryPlan 非法 ⇒ 不渲染收据区（fail-closed）', () => {
    const w = mountCard({ data: { deliveryPlan: { ...plan(), version: 99 } } })
    expect(w.find('[data-test="delivery-receipt"]').exists()).toBe(false)
  })

  it('⭐ 预算缺失 ⇒ 不显示「预计 N 积分」（绝不显示 0 冒充预估）', () => {
    const w = mountCard({ data: { deliveryPlan: plan({ budget: {} }) } })
    const receipt = w.find('[data-test="delivery-receipt"]')
    expect(receipt.exists()).toBe(true)
    expect(receipt.text()).not.toContain('积分')
    expect(receipt.text()).not.toContain('预计 0')
  })

  it('终态折叠（执行卡在场）⇒ 收据不重复渲染（折叠行只留单行凭据）', () => {
    const artifact = {
      kind: 'artifact' as const,
      id: 'artifact:n1',
      nodeId: 'n1',
      nodeType: 'video' as const,
      title: '产品短片',
      status: 'running' as const,
    }
    const w = mountCard({
      parts: [proposalPart({ status: 'confirmed' }), artifact],
      data: { deliveryPlan: plan() },
    })
    expect(w.find('[data-test="proposal-folded"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-receipt"]').exists()).toBe(false)
  })

  it('pending_confirm 时收据与既有三动作并存（不新增按钮组）', () => {
    const w = mountCard({ data: { deliveryPlan: plan() } })
    const texts = w.findAll('button').map((b) => b.text())
    expect(texts).toContain('落锚生成')
    expect(w.find('button[aria-label="参数微调"]').exists()).toBe(true)
    expect(w.find('button[aria-label="取消"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-receipt"]').exists()).toBe(true)
  })

  // ---- P1-b：分镜提示词展示分级（≥2 表格 / ===1 段落 / 无则不渲染）----
  it('⭐ ≥2 beat ⇒ 渲染分镜表，逐行展示 beats 文本（可选中复制，权威源）', () => {
    const w = mountCard({
      data: { deliveryPlan: plan({ clips: [{ role: 'shot1', durationSec: 4, beats: ['首帧：角色进门', '2s 后：转身面向窗'], modelKey: 'agnes-video-2.5-flash' }] }) },
    })
    const table = w.find('[data-test="beats-table"]')
    expect(table.exists()).toBe(true)
    expect(table.text()).toContain('分镜表')
    expect(table.text()).toContain('首帧：角色进门')
    expect(table.text()).toContain('2s 后：转身面向窗')
    expect(table.findAll('.rc-beat-row').length).toBe(2)
    expect(w.find('[data-test="beats-solo"]').exists()).toBe(false)
  })

  it('⭐ ===1 beat ⇒ 渲染单段落，不出表', () => {
    const w = mountCard({
      data: { deliveryPlan: plan({ clips: [{ role: 'shot1', durationSec: 4, beats: ['单个连续镜头'], modelKey: 'agnes-video-2.5-flash' }] }) },
    })
    const solo = w.find('[data-test="beats-solo"]')
    expect(solo.exists()).toBe(true)
    expect(solo.text()).toBe('单个连续镜头')
    expect(w.find('[data-test="beats-table"]').exists()).toBe(false)
  })

  it('⭐ 无 beats ⇒ 不渲染分镜区（不造数）', () => {
    const w = mountCard({
      data: { deliveryPlan: plan({ clips: [{ role: 'shot1', durationSec: 4, modelKey: 'agnes-video-2.5-flash' }] }) },
    })
    expect(w.find('[data-test="beats-table"]').exists()).toBe(false)
    expect(w.find('[data-test="beats-solo"]').exists()).toBe(false)
  })

  it('⭐ 分镜文本来自权威计划（改 beats 文本 ⇒ 展示随之变，非硬编码）', () => {
    const w = mountCard({
      data: { deliveryPlan: plan({ clips: [{ role: 'shot1', durationSec: 4, beats: ['甲段', '乙段'], modelKey: 'agnes-video-2.5-flash' }] }) },
    })
    const table = w.find('[data-test="beats-table"]')
    expect(table.text()).toContain('甲段')
    expect(table.text()).toContain('乙段')
    expect(table.text()).not.toContain('0-2s') // plan() 默认 beats 未被复用
  })
})
