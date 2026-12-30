import { describe, expect, it } from 'vitest'
import { annotateEdgesForSelection, annotateEdgesWithCharacterLocks } from '@/utils/edgeHighlight'
import type { CharacterCardBindingFact } from '@/utils/characterCardBindings'

describe('annotateEdgesForSelection', () => {
  const edges = [
    { id: 'e1', class: 'old-class' },
    { id: 'e2' },
    { id: 'e3' },
  ]

  it('sets upstream and downstream classes', () => {
    const result = annotateEdgesForSelection(
      edges,
      new Set(['e1']),
      new Set(['e2']),
    )
    expect(result[0].class).toBe('neo-edge-upstream')
    expect(result[1].class).toBe('neo-edge-downstream')
    expect(result[2].class).toBeUndefined()
  })

  it('clears highlight classes when selection sets are empty', () => {
    const highlighted = annotateEdgesForSelection(
      edges,
      new Set(['e1']),
      new Set(['e2']),
    )
    const cleared = annotateEdgesForSelection(highlighted, new Set(), new Set())
    expect(cleared.every((edge) => edge.class === undefined)).toBe(true)
  })
})

describe('annotateEdgesWithCharacterLocks（乙方案：边 = 绑定的视图）', () => {
  const edges = [{ id: 'e-lock' }, { id: 'e-plain' }]

  function fact(over: Partial<CharacterCardBindingFact> = {}): CharacterCardBindingFact {
    return {
      id: 'b1',
      nodeId: 'n1',
      slot: 'primary',
      cardVersionId: 'v3',
      cardId: 'c1',
      cardName: '简宁',
      boundVersionNo: 3,
      currentVersionNo: 3,
      stale: false,
      sourceNodeId: 'cc1',
      edgeId: 'e-lock',
      status: 'active',
      ...over,
    }
  }

  it('绑定存在的边 ⇒ 紫虚线 class + 线上版本徽标', () => {
    const result = annotateEdgesWithCharacterLocks(edges, new Map([['e-lock', fact()]]))
    expect(result[0].class).toBe('neo-edge-lock')
    expect(result[0].label).toBe('🔒 v3')
    expect(result[0].labelShowBg).toBe(true)
  })

  it('⭐ 版本落后 ⇒ class 带 stale（琥珀告警）', () => {
    const result = annotateEdgesWithCharacterLocks(
      edges,
      new Map([['e-lock', fact({ boundVersionNo: 1, currentVersionNo: 3, stale: true })]]),
    )
    expect(result[0].class).toBe('neo-edge-lock neo-edge-lock-stale')
  })

  it('无绑定的边 ⇒ 完全不动（仍是普通输入引用）', () => {
    const result = annotateEdgesWithCharacterLocks(edges, new Map([['e-lock', fact()]]))
    expect(result[1]).toEqual({ id: 'e-plain' })
    expect(result[1].class).toBeUndefined()
    expect(result[1].label).toBeUndefined()
  })
})
