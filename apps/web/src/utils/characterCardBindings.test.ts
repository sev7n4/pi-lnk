import { describe, expect, it } from 'vitest'
import {
  applyCharacterLockEdgeVisibility,
  isCharacterLockEdge,
  groupBindingsBySourceNode,
  groupBindingsByTargetNode,
  indexBindingsByEdge,
  isBindingStale,
  resolveLockEdgeClass,
  resolveLockEdgeLabel,
  resolveNodeLockLabel,
  resolveNodeLockTitle,
  type CharacterCardBindingFact,
} from '@/utils/characterCardBindings'

/**
 * 角色卡绑定事实的纯函数层判据。
 *
 * ⭐ 为什么「版本落后」判定必须单点且可测：
 * 锁定边（紫/琥珀）、节点锁标记（琥珀）、tooltip 文案三处都依赖它 ⇒
 * 一旦三处各写一遍口径，必然出现「边说落后、标记说最新」的分裂。
 */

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
    edgeId: 'e-cc1-n1',
    status: 'active',
    ...over,
  }
}

describe('isBindingStale：版本落后判定', () => {
  it('绑定版本 < 当前版本 ⇒ 落后', () => {
    expect(isBindingStale({ boundVersionNo: 1, currentVersionNo: 3 })).toBe(true)
  })

  it('绑定版本 == 当前版本 ⇒ 不落后', () => {
    expect(isBindingStale({ boundVersionNo: 3, currentVersionNo: 3 })).toBe(false)
  })

  it('⭐ 任一版本号解析不出 ⇒ 不落后（宁可少报警，不可误报）', () => {
    expect(isBindingStale({ boundVersionNo: null, currentVersionNo: 3 })).toBe(false)
    expect(isBindingStale({ boundVersionNo: 1, currentVersionNo: null })).toBe(false)
  })
})

describe('分组：目标 / 来源 / 边', () => {
  const facts = [
    fact({ id: 'b1', nodeId: 'n1', sourceNodeId: 'cc1', edgeId: 'e1' }),
    fact({ id: 'b2', nodeId: 'n1', slot: 'cast:男主', sourceNodeId: 'cc2', edgeId: 'e2' }),
    fact({ id: 'b3', nodeId: 'n2', sourceNodeId: 'cc1', edgeId: 'e3' }),
  ]

  it('按目标节点分组 ⇒ 目标节点拿到全部绑定', () => {
    const byTarget = groupBindingsByTargetNode(facts)
    expect(byTarget.get('n1')?.map((f) => f.id)).toEqual(['b1', 'b2'])
    expect(byTarget.get('n2')?.map((f) => f.id)).toEqual(['b3'])
  })

  it('按来源节点分组 ⇒ 角色卡节点拿到「被锁定数」', () => {
    const bySource = groupBindingsBySourceNode(facts)
    expect(bySource.get('cc1')?.length).toBe(2)
    expect(bySource.get('cc2')?.length).toBe(1)
  })

  it('按边索引 ⇒ 锁定边能反查绑定事实', () => {
    const byEdge = indexBindingsByEdge(facts)
    expect(byEdge.get('e2')?.slot).toBe('cast:男主')
    expect(byEdge.has('e-none')).toBe(false)
  })

  it('⭐ 无来源的绑定（角色卡不在画布）⇒ 不进来源分组（不该被算成「被锁定」）', () => {
    const orphan = fact({ id: 'b9', sourceNodeId: null })
    expect(groupBindingsBySourceNode([orphan]).size).toBe(0)
  })
})

describe('标签与 class', () => {
  it('锁定边徽标 ⇒ 🔒 + 版本号', () => {
    expect(resolveLockEdgeLabel(fact())).toBe('🔒 v3')
    expect(resolveLockEdgeLabel(fact({ boundVersionNo: null }))).toBe('🔒')
  })

  it('节点锁标记 ⇒ 单角色显示版本，多角色显示数量', () => {
    expect(resolveNodeLockLabel([fact()])).toBe('🔒 v3')
    expect(resolveNodeLockLabel([fact(), fact({ id: 'b2' })])).toBe('🔒 2')
    expect(resolveNodeLockLabel([])).toBe('')
  })

  it('边 class ⇒ 紫（锁定）/ 琥珀（落后）/ 无绑定无 class', () => {
    expect(resolveLockEdgeClass(fact())).toBe('neo-edge-lock')
    expect(resolveLockEdgeClass(fact({ boundVersionNo: 1, currentVersionNo: 3 }))).toBe(
      'neo-edge-lock neo-edge-lock-stale',
    )
    expect(resolveLockEdgeClass(undefined)).toBeUndefined()
  })

  it('tooltip ⇒ 含角色名 / 版本 / 槽位；落后时写明「未自动更新」', () => {
    const normal = resolveNodeLockTitle([fact()])
    expect(normal).toContain('简宁')
    expect(normal).toContain('v3')
    expect(normal).toContain('主角')

    const stale = resolveNodeLockTitle([fact({ boundVersionNo: 1, currentVersionNo: 3 })])
    expect(stale).toContain('未自动更新')
    expect(stale).toContain('v3')

    const cast = resolveNodeLockTitle([fact({ slot: 'cast:男主' })])
    expect(cast).toContain('配角:男主')
  })
})

describe('锁定边噪音开关（视图投影，不动 SSOT）', () => {
  const edges = [
    { id: 'e-lock', class: 'neo-edge-lock' },
    { id: 'e-stale', class: 'neo-edge-lock neo-edge-lock-stale' },
    { id: 'e-normal', class: 'vue-flow__edge-selected' },
  ]

  it('⭐ 关闭时只把锁定边设 hidden，非锁定边与输入数组原样不动', () => {
    const out = applyCharacterLockEdgeVisibility(edges, false)
    expect(out.map((e) => [e.id, e.hidden])).toEqual([
      ['e-lock', true],
      ['e-stale', true],
      ['e-normal', undefined],
    ])
    expect(edges.every((e) => !('hidden' in e))).toBe(true)
  })

  it('开启时零 hidden 标记（默认全显）', () => {
    expect(applyCharacterLockEdgeVisibility(edges, true)).toEqual(edges)
  })

  it('⭐ 判别式：只认 neo-edge-lock class，普通选中边绝不被误判成锁定边', () => {
    expect(isCharacterLockEdge(edges[0])).toBe(true)
    expect(isCharacterLockEdge(edges[1])).toBe(true)
    expect(isCharacterLockEdge(edges[2])).toBe(false)
    expect(isCharacterLockEdge({ class: undefined })).toBe(false)
  })
})
