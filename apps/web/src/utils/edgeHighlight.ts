/**
 * 画布边的语义标注。
 *
 * 两类语义：
 * 1. **选中态高亮**（既有）：选中节点的上游/下游链路加 class，做电流脉冲动画。
 * 2. **角色卡锁定边**（2026-12-30）：绑定是 SSOT，边只是它的视图投影 ——
 *    存在绑定记录的边 ⇒ 紫虚线（锁定）；绑定版本落后于角色卡当前版本 ⇒ 琥珀虚线。
 *
 * 见 spec 2026-12-30-character-card-canvas-lock-edge-design.md §3。
 */
import type { CSSProperties } from 'vue'
import { resolveLockEdgeClass, type CharacterCardBindingFact } from '@/utils/characterCardBindings'

export function annotateEdgesForSelection<T extends { id: string; class?: string }>(
  edges: T[],
  upstream: Set<string>,
  downstream: Set<string>,
): T[] {
  return edges.map((edge) => {
    if (upstream.has(edge.id)) return { ...edge, class: 'neo-edge-upstream' }
    if (downstream.has(edge.id)) return { ...edge, class: 'neo-edge-downstream' }
    return { ...edge, class: undefined }
  })
}

/**
 * 锁定边写入 VueFlow 边模型的注解字段。
 *
 * 字段名与 `@vue-flow/core` 的 `EdgeLabelOptions` + `Edge.class` 对齐，
 * 这样「共享的 `CanvasEdge`（只有 id/source/target）」可以在返回时安全地
 * 升格为 vue-flow 的 `Edge`（`label` / `labelShowBg` / `labelBg*` 是其原生能力）。
 */
export interface CharacterLockEdgeAnnotation {
  class?: string
  label?: string
  labelShowBg?: boolean
  labelStyle?: CSSProperties
  labelBgStyle?: CSSProperties
  labelBgPadding?: [number, number]
  labelBgBorderRadius?: number
}

/**
 * 给锁定边打 class（并可附带线上徽标文案）。
 *
 * ⚠️ **锁定语义优先于选中高亮**：一条边既是锁定边又被选中时，必须仍显示为锁定边
 * （用户需要看到「这是约束」），选中高亮改由边的选中态样式承担。
 */
export function annotateEdgesWithCharacterLocks<T extends { id: string }>(
  edges: T[],
  lockByEdgeId: Map<string, CharacterCardBindingFact>,
): Array<T & CharacterLockEdgeAnnotation> {
  return edges.map((edge) => {
    const fact = lockByEdgeId.get(edge.id)
    if (!fact) return edge
    const cls = resolveLockEdgeClass(fact)
    const label = `🔒${fact.boundVersionNo === null ? '' : ` v${fact.boundVersionNo}`}`
    // ⚠️ VueFlow 的 Edge.class 是宽类型（string | Record | string[] | fn）⇒ 这里统一收敛为字符串 class。
    return {
      ...edge,
      class: cls,
      label,
      labelShowBg: true,
      labelStyle: { fill: 'currentColor', fontSize: '10px', fontWeight: '600' },
      labelBgStyle: {
        fill: fact.stale ? 'var(--lnk-warning-bg)' : 'var(--lnk-accent-strong)',
        stroke: fact.stale ? 'var(--lnk-warning-border)' : 'var(--lnk-accent-strong)',
      },
      labelBgPadding: [6, 3] as [number, number],
      labelBgBorderRadius: 10,
    }
  })
}
