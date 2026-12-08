import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HealthController } from './health.controller'
import { notifyMetrics } from '../studio/notify-metrics'
import { canvasPatchMetrics } from '../sessions/canvas-patch-metrics'
import { outOfTurnMetrics } from '../agent/out-of-turn-metrics'

const env = { ...process.env }

describe('HealthController /health/notify-metrics (E1 G-1 度量端点)', () => {
  let ctrl: HealthController

  beforeEach(() => {
    process.env = { ...env }
    delete process.env.LNKPI_TERMINAL_WRITE_TAP
    notifyMetrics.reset()
    ctrl = new HealthController()
  })

  afterEach(() => {
    process.env = env
    notifyMetrics.reset()
  })

  it('默认（未置 false）⇒ terminalWriteTapEnabled=true', () => {
    const res = ctrl.getNotifyMetrics()
    expect(res.ok).toBe(true)
    expect(res.terminalWriteTapEnabled).toBe(true)
    expect(typeof res.timestamp).toBe('string')
    expect(res.metrics).toHaveProperty('notified')
    expect(res.metrics).toHaveProperty('scans')
  })

  it('LNKPI_TERMINAL_WRITE_TAP=false ⇒ terminalWriteTapEnabled=false', () => {
    process.env.LNKPI_TERMINAL_WRITE_TAP = 'false'
    const res = ctrl.getNotifyMetrics()
    expect(res.terminalWriteTapEnabled).toBe(false)
  })

  it('暴露 notifyMetrics 快照（已通报记录数口径）', () => {
    notifyMetrics.incrNotified('terminal-write', 2)
    notifyMetrics.incrNotified('periodic', 5)
    const res = ctrl.getNotifyMetrics()
    expect(res.metrics.notified['terminal-write']).toBe(2)
    expect(res.metrics.notified['periodic']).toBe(5)
  })

  it('基础 /health 仍可用', () => {
    const res = ctrl.getHealth()
    expect(res.ok).toBe(true)
    expect(res.service).toBe('lnkpi-api')
  })
})

it('canvas-patch-metrics 暴露六项计数 + staleConflict', () => {
  canvasPatchMetrics.reset()
  canvasPatchMetrics.record({ sessionId: 's1', clientId: 'c1', ts: 1, targetKeys: [] }, 1, 1, [])
  const res = new HealthController().getCanvasPatchMetrics()
  expect(res.ok).toBe(true)
  expect(res.metrics).toMatchObject({ patches: 1, ops: 1, applied: 1, skipped: 0,
    nearConcurrentPairs: 0, keyOverlapPairs: 0, staleConflict: 0, distinctClients: 1 })
})

describe('HealthController /health/out-of-turn-metrics（缺口 B B-1 度量端点）', () => {
  beforeEach(() => {
    outOfTurnMetrics.reset()
  })

  afterEach(() => {
    outOfTurnMetrics.reset()
  })

  it('返回三类计数结构 + ok + timestamp', () => {
    const res = new HealthController().getOutOfTurnMetrics()
    expect(res.ok).toBe(true)
    expect(typeof res.timestamp).toBe('string')
    expect(res.metrics).toHaveProperty('arm')
    expect(res.metrics).toHaveProperty('project')
    expect(res.metrics).toHaveProperty('accept')
  })

  it('⭐ 暴露核心可观测量 accept.dropped_no_agent_start（恒为 0 ⇒ 窗口从未发生 ⇒ B-2 无需立项）', () => {
    outOfTurnMetrics.incrAccept('dropped_no_agent_start', 3)
    outOfTurnMetrics.incrAccept('snapshot', 7)
    const res = new HealthController().getOutOfTurnMetrics()
    expect(res.metrics.accept['dropped_no_agent_start']).toBe(3)
    // 口径自洽：snapshot + dropped = 收束 run 总数
    expect(res.metrics.accept['snapshot']).toBe(7)
  })

  it('新增路由不影响既有 notify-metrics / canvas-patch-metrics 响应', () => {
    const ctrl = new HealthController()
    expect(ctrl.getNotifyMetrics().ok).toBe(true)
    expect(ctrl.getCanvasPatchMetrics().ok).toBe(true)
    expect(ctrl.getOutOfTurnMetrics().ok).toBe(true)
  })
})
