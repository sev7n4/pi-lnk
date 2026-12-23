/**
 * D2 schema 双端等价判据（spec §3.2）：
 * pi-runtime 不依赖 @lnkpi/shared，故 propose_plan 的 TypeBox schema 与 shared 的
 * zod schema 是两份同构定义；本测试逐字段 + 逐 fixture 钉住等价，禁止漂移。
 */
import { describe, expect, it } from 'vitest'
import { Value } from 'typebox/value'
import { PLAN_CHANGE_OP_TYPES, PlanChangeActionSchema, PlanChangeSetSchema } from './planChangeSet'
import {
  PLAN_CHANGE_OP_LITERALS,
  PlanChangeActionSchema as TypeBoxActionSchema,
  PlanChangeSetSchema as TypeBoxSetSchema,
} from '../../../services/pi-runtime/src/tools/plan-change-schema'

describe('D2 承诺变更 schema 双端等价（zod ↔ TypeBox）', () => {
  it('op 集合逐字一致', () => {
    expect([...PLAN_CHANGE_OP_TYPES]).toEqual([...PLAN_CHANGE_OP_LITERALS])
  })

  it('payload 字段集合逐字一致', () => {
    const zodKeys = Object.keys(PlanChangeActionSchema.shape.payload.shape).sort()
    const typeBoxKeys = Object.keys(TypeBoxActionSchema.properties.payload.properties).sort()
    expect(typeBoxKeys).toEqual(zodKeys)
    expect(Object.keys(PlanChangeActionSchema.shape).sort())
      .toEqual(Object.keys(TypeBoxActionSchema.properties).sort())
  })

  it('合法与非法 fixture 的接受/拒绝集合完全一致', () => {
    const fixtures: unknown[] = [
      [{ type: 'add_node', payload: { id: 'tmp', nodeType: 'text', data: { title: 'A' } } }],
      [{ type: 'add_edge', payload: { source: 'n1', target: 'tmp', id: 'e9' } }],
      [{ type: 'update_node', payload: { id: 'n1', position: { x: 1, y: 2 } } }],
      [{ type: 'remove_node', payload: { id: 'n1' } }],
      [{ type: 'remove_edge', payload: { id: 'e1' } }],
      [{ type: 'set_viewport', payload: { viewport: { x: 0, y: 0, zoom: 1 } } }],
      [{ type: 'add_node', payload: { nodeType: 'text' } }],
      [{ type: 'add_edge', payload: { source: 'n1' } }],
      [{ type: 'add_node', payload: { id: 'tmp', nodeType: 'text', position: { x: 'bad', y: 0 } } }],
      [],
      Array.from({ length: 40 }, () => ({ type: 'remove_edge', payload: { id: 'e' } })),
      Array.from({ length: 41 }, () => ({ type: 'remove_edge', payload: { id: 'e' } })),
      'not-an-array',
    ]
    for (const f of fixtures) {
      expect(Value.Check(TypeBoxSetSchema, f), `fixture=${JSON.stringify(f).slice(0, 90)}`)
        .toBe(PlanChangeSetSchema.safeParse(f).success)
    }
  })
})
