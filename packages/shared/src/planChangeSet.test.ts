import { describe, expect, it } from 'vitest'
import {
  PLAN_CHANGE_MAX_ACTIONS,
  SERVER_OWNED_NODE_DATA_KEYS,
  planChangeIntentKey,
  reconcilePlanCommitment,
  sanitizePlanChangeAction,
  validatePlanChangeSet,
  type PlanChangeAction,
} from './planChangeSet'
import type { CanvasAction } from './agentContract'

const existing = new Set(['n1', 'n2'])
const existingEdges = new Set(['e1'])

describe('validatePlanChangeSet', () => {
  it('接受合法承诺：新增节点 + 引用新节点的边 + 修改现有节点', () => {
    const raw: PlanChangeAction[] = [
      { type: 'add_node', payload: { id: 'plan-chg-abcd1234-0', nodeType: 'text', data: { title: '标题' } } },
      { type: 'add_edge', payload: { id: 'e-new', source: 'n1', target: 'plan-chg-abcd1234-0' } },
      { type: 'update_node', payload: { id: 'n2', data: { title: '改标题' } } },
    ]
    const r = validatePlanChangeSet(raw, existing, existingEdges)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.createdIds).toEqual(['plan-chg-abcd1234-0'])
  })

  it('拒绝非意图 op（set_viewport / 侧车 op）', () => {
    const r = validatePlanChangeSet([{ type: 'set_viewport', payload: { viewport: { x: 0, y: 0, zoom: 1 } } }], existing)
    expect(r.ok).toBe(false)
  })

  it('拒绝引用闭包越界（add_edge 指向不存在节点）', () => {
    const r = validatePlanChangeSet(
      [{ type: 'add_edge', payload: { source: 'n1', target: 'ghost-id' } }],
      existing,
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/unknown node id/)
  })

  it('拒绝白名单外 nodeType 与重复新建 id', () => {
    expect(validatePlanChangeSet([{ type: 'add_node', payload: { id: 'x', nodeType: 'prompt' } }], existing).ok).toBe(false)
    const dup = { type: 'add_node', payload: { id: 'x', nodeType: 'text' } } as const
    expect(validatePlanChangeSet([dup, dup], existing).ok).toBe(false)
  })

  it('拒绝 remove_edge 引用不存在的边（传入 existingEdgeIds 时）', () => {
    expect(validatePlanChangeSet([{ type: 'remove_edge', payload: { id: 'unknown-e' } }], existing, existingEdges).ok).toBe(false)
  })

  it('静默剥离服务端专属 data 字段（与 sanitizeClientOps 同口径）', () => {
    const r = validatePlanChangeSet(
      [{ type: 'update_node', payload: { id: 'n1', data: { title: 'ok', status: 'completed', deliveryPlan: 'x' } } }],
      existing,
    )
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.changes[0]!.payload.data).toEqual({ title: 'ok' })
      expect(sanitizePlanChangeAction(r.changes[0]!).payload.data).toEqual({ title: 'ok' })
    }
  })

  it('超过条数上界直接拒绝', () => {
    const arr = Array.from({ length: PLAN_CHANGE_MAX_ACTIONS + 1 }, (_, i) => ({
      type: 'add_node' as const,
      payload: { id: `n-${i}`, nodeType: 'text' as const },
    }))
    expect(validatePlanChangeSet(arr, existing).ok).toBe(false)
  })
})

describe('reconcilePlanCommitment', () => {
  it('承诺与实际完全一致 ⇒ matched，零偏差', () => {
    const promised = validatePlanChangeSet(
      [
        { type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } },
        { type: 'add_edge', payload: { id: 'e2', source: 'n1', target: 'new1' } },
      ],
      existing,
    )
    expect(promised.ok).toBe(true)
    if (!promised.ok) return
    const actual: CanvasAction[] = [
      { type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } },
      { type: 'add_edge', payload: { id: 'e2', source: 'n1', target: 'new1' } },
    ]
    expect(reconcilePlanCommitment(promised.changes, actual)).toEqual({
      status: 'matched', promised: 2, landed: 2, matched: 2, deviations: [],
    })
  })

  it('生成完成回写的派生字段不进落地动作 ⇒ 不假红', () => {
    const promised = validatePlanChangeSet(
      [{ type: 'add_node', payload: { id: 'new1', nodeType: 'image', data: { title: '图' } } }],
      existing,
    )
    expect(promised.ok).toBe(true)
    if (!promised.ok) return
    const actual: CanvasAction[] = [
      { type: 'add_node', payload: { id: 'new1', nodeType: 'image', data: { title: '图', status: 'completed', generationRecordId: 'rec-1' } } },
      { type: 'update_node', payload: { id: 'new1', data: { status: 'completed', url: 'https://x/y.png', generationRecordId: 'rec-1' } } },
    ]
    expect(reconcilePlanCommitment(promised.changes, actual).status).toBe('matched')
  })

  it('模型多建节点 / 未兑现承诺 ⇒ 显式产出双向偏差', () => {
    const promised = validatePlanChangeSet(
      [{ type: 'add_node', payload: { id: 'new1', nodeType: 'text', data: { title: 'A' } } }],
      existing,
    )
    expect(promised.ok).toBe(true)
    if (!promised.ok) return
    const actual: CanvasAction[] = [
      { type: 'add_node', payload: { id: 'unplanned', nodeType: 'text', data: { title: 'B' } } },
    ]
    const r = reconcilePlanCommitment(promised.changes, actual)
    expect(r.status).toBe('deviated')
    expect(r.deviations.map((d) => d.kind).sort()).toEqual(['landed_extra', 'promised_only'])
  })

  it('承诺声明的字段被改动 ⇒ field_mismatch', () => {
    const promised = validatePlanChangeSet(
      [{ type: 'update_node', payload: { id: 'n1', data: { title: '原承诺' } } }],
      existing,
    )
    expect(promised.ok).toBe(true)
    if (!promised.ok) return
    const actual: CanvasAction[] = [{ type: 'update_node', payload: { id: 'n1', data: { title: '改了' } } }]
    const r = reconcilePlanCommitment(promised.changes, actual)
    expect(r.status).toBe('deviated')
    expect(r.deviations[0]!.kind).toBe('field_mismatch')
    expect(r.deviations[0]!.detail).toContain('title')
  })

  it('意图键对 add_edge 使用 source->target 连通性', () => {
    expect(planChangeIntentKey({ type: 'add_edge', payload: { id: 'ignored', source: 'a', target: 'b' } }))
      .toBe('add_edge|a->b')
  })

  it('服务端专属名单包含既有全部禁写键（防下沉时漏项）', () => {
    for (const key of [
      'status', 'generationRecordId', 'digest', 'digestVersion', 'source',
      'stale', 'contentHash', 'assetId', 'pinnedVersion', 'derivedFrom',
      'deliveryExecution', 'deliveryPlan',
      // 时间线草稿是服务端单一写者（防浏览器陈旧画布 PATCH 回写 durationSec=null）
      'timeline',
    ]) {
      expect(SERVER_OWNED_NODE_DATA_KEYS.has(key)).toBe(true)
    }
  })
})
