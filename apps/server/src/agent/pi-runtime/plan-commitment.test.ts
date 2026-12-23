import { describe, expect, it, vi } from 'vitest'
import { reconcilePlanCommitment } from '@lnkpi/shared'
import { PlanCommitmentStore, parseCanvasIds } from './plan-commitment'
import { SessionEventBus } from '../../points/session-event-bus.service'

describe('PlanCommitmentStore 权威校验', () => {
  it('合法承诺经引用闭包与派生字段净化后留存，digest 稳定', () => {
    const store = new PlanCommitmentStore()
    const r = store.accept({
      sessionId: 't1',
      callId: 'call-1',
      rawChanges: [
        { type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A', status: 'completed' } } },
        { type: 'add_edge', payload: { source: 'n1', target: 'new1' } },
      ],
      existingNodeIds: new Set(['n1']),
      existingEdgeIds: new Set(['e1']),
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.changes[0]!.payload.data).toEqual({ title: 'A' })
    expect(r.digest).toMatch(/^[0-9a-f]{12}$/)
    expect(store.get('t1')?.digest).toBe(r.digest)
    store.clear('t1')
    expect(store.get('t1')).toBeUndefined()
  })

  it('引用不存在的节点 ⇒ 拒绝承诺且不留存', () => {
    const store = new PlanCommitmentStore()
    const r = store.accept({
      sessionId: 't1',
      callId: 'call-1',
      rawChanges: [{ type: 'add_edge', payload: { source: 'n1', target: 'ghost' } }],
      existingNodeIds: new Set(['n1']),
    })
    expect(r.ok).toBe(false)
    expect(store.get('t1')).toBeUndefined()
  })

  it('parseCanvasIds 宽松解析：坏 JSON 回退空集，不抛', () => {
    expect(parseCanvasIds('not-json')).toEqual({ nodeIds: new Set(), edgeIds: new Set() })
    const parsed = parseCanvasIds(JSON.stringify({
      nodes: [{ id: 'n1' }, { id: 'n2' }, null],
      edges: [{ id: 'e1' }],
    }))
    expect([...parsed.nodeIds]).toEqual(['n1', 'n2'])
    expect([...parsed.edgeIds]).toEqual(['e1'])
  })
})

describe('SessionEventBus plan_reconciliation 通道', () => {
  it('emit → 同 key 订阅者收到；不同 key 不串台；无迟到回放', () => {
    const bus = new SessionEventBus()
    const a = vi.fn()
    const b = vi.fn()
    bus.subscribeSessionPlanReconciliation('t1', a)
    bus.subscribeSessionPlanReconciliation('t2', b)
    const result = reconcilePlanCommitment(
      [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
      [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
    )
    bus.emitPlanReconciliation({ sessionId: 't1', digest: 'abc123', result })
    expect(a).toHaveBeenCalledTimes(1)
    expect(a.mock.calls[0]![0].result.status).toBe('matched')
    expect(b).not.toHaveBeenCalled()

    // 无迟到回放：新订阅者收不到历史事件
    const late = vi.fn()
    bus.subscribeSessionPlanReconciliation('t1', late)
    expect(late).not.toHaveBeenCalled()
  })

  it('无路由键静默丢弃；退订后不再收到', () => {
    const bus = new SessionEventBus()
    const fn = vi.fn()
    const unsub = bus.subscribeSessionPlanReconciliation('t1', fn)
    const result = reconcilePlanCommitment([], [])
    bus.emitPlanReconciliation({ digest: 'abc', result })
    expect(fn).not.toHaveBeenCalled()
    bus.emitPlanReconciliation({ sessionId: 't1', digest: 'abc', result })
    expect(fn).toHaveBeenCalledTimes(1)
    unsub()
    bus.emitPlanReconciliation({ sessionId: 't1', digest: 'abc', result })
    expect(fn).toHaveBeenCalledTimes(1)
  })
})
