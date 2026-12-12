import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { shouldNotifyDeliveryExecutionChanged } from './deliveryExecutionSignal'

/**
 * A2-3 · 交付交回信号的判定 + 跨文件接线守卫。
 *
 * ⚠️⚠️ **本文件里「纯函数判据」与「静态接线断言」是两类不同强度的判据**，不可互相替代：
 * - **纯函数判据**：证明「交回 ⇒ 该通知」这条**判定本身**是对的（可变异自检）。
 * - **静态接线断言**：只证明「代码里存在这条接线」（字符串层面）⇒
 *   **证明不了**它在生产形态下会被执行 ⇒ 不能单独作为验收依据。
 *   ⇒ 它的唯一作用是**防止有人悄悄删掉接线**（删除型回归）。
 */

const rail = () => readFileSync('src/components/agent/AgentSideRail.vue', 'utf8')
const canvasPage = () => readFileSync('src/pages/CanvasPage.vue', 'utf8')
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

describe('A2-3 · 交回信号判定（纯函数）', () => {
  it('出现 needs_user（交付交回态）⇒ 通知画布', () => {
    expect(
      shouldNotifyDeliveryExecutionChanged([{ status: 'pending' }, { status: 'needs_user' }]),
    ).toBe(true)
  })

  it('⭐ 自愈中（retrying）不通知（否则 tick 每 5s 一帧 ⇒ 画布被高频回拉）', () => {
    expect(shouldNotifyDeliveryExecutionChanged([{ status: 'retrying' }])).toBe(false)
    expect(shouldNotifyDeliveryExecutionChanged([{ status: 'running' }])).toBe(false)
    expect(shouldNotifyDeliveryExecutionChanged([{ status: 'done' }])).toBe(false)
    expect(shouldNotifyDeliveryExecutionChanged([{ status: 'failed' }])).toBe(false)
  })

  it('空/非法输入 ⇒ 不通知（不抛）', () => {
    expect(shouldNotifyDeliveryExecutionChanged([])).toBe(false)
    expect(shouldNotifyDeliveryExecutionChanged(null)).toBe(false)
    expect(shouldNotifyDeliveryExecutionChanged(undefined)).toBe(false)
  })
})

describe('A2-3 · 跨文件接线守卫（删除型回归）', () => {
  it('AgentSideRail：SSE 处理里调用纯函数并 emit 交回信号', () => {
    const src = stripComments(rail())
    expect(src).toMatch(/shouldNotifyDeliveryExecutionChanged\(/)
    expect(src).toMatch(/emit\('deliveryExecutionChanged'\)/)
    expect(src).toMatch(/deliveryExecutionChanged:\s*\[\]/)
  })

  it('CanvasPage：监听交回信号 ⇒ 局部刷新交付事务', () => {
    const src = stripComments(canvasPage())
    expect(src).toMatch(/@delivery-execution-changed="refreshDeliveryExecutions"/)
    expect(src).toMatch(/function refreshDeliveryExecutions\(/)
  })

  it('CanvasPage：提供节点徽标的打开回调 + 挂载提示条与修复卡片浮层', () => {
    const src = stripComments(canvasPage())
    expect(src).toMatch(/provide\(CANVAS_DELIVERY_REPAIR_OPEN_KEY/)
    expect(src).toMatch(/useDeliveryHandoff\(nodes\)/)
    expect(src).toMatch(/data-test="delivery-handoff-banner"/)
    expect(src).toMatch(/data-test="delivery-repair-panel"/)
  })
})
