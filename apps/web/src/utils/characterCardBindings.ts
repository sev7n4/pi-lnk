/**
 * 角色卡绑定事实在画布侧的纯函数层。
 *
 * ⭐ 为什么要单独一层：锁定边 / 节点锁标记 / 角色卡节点的「被锁定数」三处
 * 都要用同一份绑定事实与同一套判定（尤其是**版本落后**），放在一处才能保证
 * 三处不会出现「边说落后、标记说最新」的分裂口径。
 *
 * 数据来源：`GET /character-cards/session-bindings?sessionId=`（服务端是真相）。
 * 视图职责（乙方案）：绑定是 SSOT，画布边只是它的投影。
 *
 * 见 spec 2026-12-30-character-card-canvas-lock-edge-design.md §2 / §3。
 */

/** 服务端返回的单条绑定事实（与后端 `getSessionBindings` 同形）。 */
export interface CharacterCardBindingFact {
  id: string
  /** 目标节点 id（被锁定的镜头） */
  nodeId: string
  /** `primary` | `cast:<roleName>` */
  slot: string
  cardVersionId: string
  cardId: string | null
  cardName: string
  /** 绑定钉住的版本号 */
  boundVersionNo: number | null
  /** 角色卡当前版本号 */
  currentVersionNo: number | null
  /** 绑定版本落后于角色卡当前版本 */
  stale: boolean
  /** 画布上角色卡复合节点的 id */
  sourceNodeId: string | null
  /** 对应画布边 id */
  edgeId: string | null
  status: string | null
}

/**
 * 判定「版本落后」。
 *
 * ⚠️ 只有双方都解析得出、且当前版本**更高**时才算落后：
 * 解析不出的（后端已删除/越权）一律当作**不落后**——宁可少报警，不可误报。
 */
export function isBindingStale(fact: Pick<CharacterCardBindingFact, 'boundVersionNo' | 'currentVersionNo'>): boolean {
  const bound = fact.boundVersionNo
  const current = fact.currentVersionNo
  if (bound === null || current === null) return false
  return bound < current
}

/** 按目标节点分组（节点锁标记用）。 */
export function groupBindingsByTargetNode(
  facts: CharacterCardBindingFact[],
): Map<string, CharacterCardBindingFact[]> {
  const out = new Map<string, CharacterCardBindingFact[]>()
  for (const f of facts) {
    const list = out.get(f.nodeId)
    if (list) list.push(f)
    else out.set(f.nodeId, [f])
  }
  return out
}

/** 按来源节点分组（角色卡节点的「被锁定数」用）。 */
export function groupBindingsBySourceNode(
  facts: CharacterCardBindingFact[],
): Map<string, CharacterCardBindingFact[]> {
  const out = new Map<string, CharacterCardBindingFact[]>()
  for (const f of facts) {
    if (!f.sourceNodeId) continue
    const list = out.get(f.sourceNodeId)
    if (list) list.push(f)
    else out.set(f.sourceNodeId, [f])
  }
  return out
}

/** 边 id → 绑定事实（锁定边渲染用）。 */
export function indexBindingsByEdge(
  facts: CharacterCardBindingFact[],
): Map<string, CharacterCardBindingFact> {
  const out = new Map<string, CharacterCardBindingFact>()
  for (const f of facts) {
    if (!f.edgeId) continue
    // 同一条边理论上只对应一条绑定；后者覆盖前者仅为防御，不改变语义。
    out.set(f.edgeId, f)
  }
  return out
}

/** 锁定边线上徽标文案：`🔒 v3`（版本号缺失时只显示锁）。 */
export function resolveLockEdgeLabel(fact: CharacterCardBindingFact): string {
  return fact.boundVersionNo === null ? '🔒' : `🔒 v${fact.boundVersionNo}`
}

/** 节点标题栏锁标记文案：单角色显示 `🔒 v3`，多角色显示 `🔒 2`。 */
export function resolveNodeLockLabel(facts: CharacterCardBindingFact[]): string {
  if (facts.length === 0) return ''
  if (facts.length > 1) return `🔒 ${facts.length}`
  const only = facts[0]
  return only.boundVersionNo === null ? '🔒' : `🔒 v${only.boundVersionNo}`
}

/**
 * 节点标题栏锁标记的 tooltip（悬停可见完整语义）。
 *
 * ⚠️ 落后态必须写明「**未自动更新**」——旧镜头仍用旧版是版本冻结不变式，
 * 不能让用户误以为系统漏更了。
 */
export function resolveNodeLockTitle(facts: CharacterCardBindingFact[]): string {
  if (facts.length === 0) return ''
  const lines = facts.map((f) => {
    const who = f.cardName || '角色卡'
    const slot = f.slot === 'primary' ? '主角' : `配角:${f.slot.replace(/^cast:/, '')}`
    const ver = f.boundVersionNo === null ? '版本未知' : `v${f.boundVersionNo}`
    const stale = isBindingStale(f) ? `（角色卡已更新至 v${f.currentVersionNo}，此镜头未自动更新）` : ''
    return `${who} ${ver} · ${slot}${stale}`
  })
  return lines.join('\n')
}

/** 锁定边的语义 class（紫 = 锁定 / 琥珀 = 版本落后 / 无 class = 普通引用）。 */
export function resolveLockEdgeClass(fact: CharacterCardBindingFact | undefined): string | undefined {
  if (!fact) return undefined
  return isBindingStale(fact) ? 'neo-edge-lock neo-edge-lock-stale' : 'neo-edge-lock'
}

/** 判断一条已注解的边是否为角色卡锁定边（class 含 `neo-edge-lock`）。 */
export function isCharacterLockEdge(edge: { class?: unknown }): boolean {
  return typeof edge.class === 'string' && edge.class.split(/\s+/).includes('neo-edge-lock')
}

/**
 * 锁定边噪音开关的纯投影函数。
 *
 * ⭐ 只给锁定边设置 VueFlow 原生 `hidden`，**绝不改绑定事实数组、非锁定边、
 * 或节点标题栏锁标记** —— 隐藏边是降噪，不是解除锁定。
 */
export function applyCharacterLockEdgeVisibility<T extends { class?: unknown }>(
  edges: T[],
  show: boolean,
): Array<T & { hidden?: boolean }> {
  return edges.map((edge) =>
    show || !isCharacterLockEdge(edge) ? edge : { ...edge, hidden: true },
  )
}
