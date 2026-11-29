/**
 * 「哪些生成记录需要进入持续轮询」的判据。
 *
 * ⭐⭐⭐ 2026-10-26 生产取证：**画布空白的真正放大器**。
 *
 *   旧实现（`CanvasPage.startPollingForGeneratingRecords`）把**所有**带
 *   `generationRecordId` 的节点都塞进轮询队列（源码注释明说「不管状态」），
 *   而轮询是**串行**的（`useGenerationPolling.pollOnce` 里 `for` + `await`）。
 *   ⇒ 77 个节点的画布 ⇒ **每轮 77 条串行请求**（一轮约 2 秒）；
 *   ⇒ 且每次 `loadSession()` 都无条件重入（回合后还有 15 次轮询重载）
 *     ⇒ 请求量再乘 15。
 *   ⇒ 长期占死同源连接槽位（Chrome 每源 6 条）⇒ **画布载荷请求排队饿死
 *     ⇒ 画布显示为空**（实测同一画布 55 秒内打出 336 条请求）。
 *
 *   终态记录（completed / failed / error）**不需要持续轮询**：
 *   它们的产物**一次性取回**即可 —— 由 `reconcileMissingGenerationRecords()`
 *   的**一条 list 接口**覆盖（1 个请求 vs N 个），功能不丢、请求量骤降。
 *
 * ⚠️ 本模块只回答「要不要轮询」，不回答「怎么补数据」——
 *   补数据走 list 一次性回填（见 CanvasPage）。
 */

/**
 * 记录是否仍在服务端跑着（只有这两种需要持续轮询）。
 *
 * ⚠️ 口径与 `useGenerationPolling` 内部的 `isInflightRecordStatus` **必须一致**：
 *   两边口径漂移 ⇒ 一边认为在跑、另一边认为已结算 ⇒ 任务永不出队或被提前踢出。
 */
export function isRecordInflight(status: unknown): boolean {
  const s = String(status ?? '')
  return s === 'generating' || s === 'pending'
}

/**
 * 从一批记录里挑出「还需要持续轮询」的那些。
 *
 * @param records 服务端 list 接口返回的全部记录
 */
export function pickInflightRecords<T extends { id: string; status?: string | null }>(
  records: T[],
): T[] {
  return records.filter((r) => isRecordInflight(r.status))
}

/**
 * 某个**本地节点**是否需要进入持续轮询。
 *
 * @param nodeStatus 节点 data.status（本地视角，可能陈旧）
 * @param hasRecordId 节点是否带 generationRecordId（没有 ⇒ 没什么可轮询）
 *
 * ⭐ 与 `pickInflightRecords` 的分工：
 *   - 本地状态**缺省/终态** ⇒ 不轮询（产物由 list 一次性回填）；
 *   - 服务端记录状态是**权威** ⇒ 另一端发起的生成，本地状态还没同步时，
 *     由 `pickInflightRecords` 兜底把它拉回轮询队列。
 */
export function shouldPollNode(nodeStatus: unknown, hasRecordId: boolean): boolean {
  if (!hasRecordId) return false
  const s = String(nodeStatus ?? '')
  if (!s) return false
  return isRecordInflight(s)
}

/**
 * 节点数据与「记录回填补丁」是否真的有差异。
 *
 * ⭐ 用途：终态记录不再进轮询队列（见本文件头），因此「把记录重新贴回节点」
 *   这件事改由 list 一次性回填承担。回填必须**只在真的有差异时**才写，
 *   否则每次 loadSession 都会给几十个节点各写一次 ⇒ 触发无谓的渲染与保存。
 *
 * @param nodeData 节点当前的 data
 * @param patch 由记录算出的补丁
 */
export function patchDiffers(
  nodeData: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): boolean {
  const d = nodeData ?? {}
  for (const [key, value] of Object.entries(patch)) {
    const cur = d[key]
    // 用宽松比较：`null` 与 `undefined` 视为同值（补丁里大量 null 是"清空语义"，
    // 节点上通常压根没这个键 ⇒ 不该被判成"有差异"）。
    const norm = (v: unknown) => (v === null || v === undefined ? '' : String(v))
    if (norm(cur) !== norm(value)) return true
  }
  return false
}

// ── D3（2026-11-29）：「记录→节点状态」对账排序判据 ────────────────────────
//
// 生产事故（会话 cmx05m9d200a6pb01n0dxfvd7）根因之一：对账层从未定义过"记录新旧"
// 的排序语义——desc 列表 + `Map.set` 后写覆盖先写 ⇒ **最老记录赢**（oldest-wins）；
// pre-terminal 节点又被任意旧记录贴回失败 ⇒ 重试瞬间回失败态。
// 下方三个纯函数把对账收敛为两套一致语义：新者赢 + pre-terminal 只放行同记录修复。

/** 视为「生成仍在进行」的节点状态（对账只允许同记录修复，其余写者让位）。 */
const PRE_TERMINAL_NODE_STATUSES = new Set(['generating', 'pending', 'fallback_pending'])

function hasBoundRecord(value: unknown): value is string | number {
  return value != null && value !== ''
}

/**
 * 比较两条记录的新旧（服务端权威 `createdAt`，零新增字段）。
 *
 * 保守语义：任一侧不可解析 ⇒ false（不推翻先者）；相同 ⇒ false
 * （list 为 createdAt desc，先出现者即更新，保持先者即可稳定）。
 */
export function isRecordNewer(
  a: { createdAt?: string | null },
  b: { createdAt?: string | null },
): boolean {
  const ta = Date.parse(String(a.createdAt ?? ''))
  const tb = Date.parse(String(b.createdAt ?? ''))
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false
  return ta > tb
}

/**
 * 按 nodeId 分组取**最新**记录（修复 oldest-wins：旧实现后写覆盖先写）。
 *
 * @param records 服务端 list 接口返回的记录（任意顺序皆可，按 createdAt 裁决）
 */
export function pickLatestRecordByNode<T extends { id: string; nodeId?: string | null; createdAt?: string | null }>(
  records: T[],
): Map<string, T> {
  const byNodeId = new Map<string, T>()
  for (const r of records) {
    if (!r.nodeId) continue
    const key = String(r.nodeId)
    const cur = byNodeId.get(key)
    if (!cur || isRecordNewer(r, cur)) byNodeId.set(key, r)
  }
  return byNodeId
}

/**
 * 对账（list 一次性回填）是否允许把某条记录写上节点。
 *
 * - draft ⇒ 拒绝（用户取消优先）；
 * - pre-terminal（generating/pending/fallback_pending）⇒ 只放行**同一条记录**的
 *   修复（节点卡死在自身记录终态上）；不同记录 / 未绑定一律拒绝——
 *   未绑定窗口（发起即解绑）不得被旧记录绑回，已绑新记录不得被旧记录踩掉；
 * - 终态/无状态 ⇒ 放行（历史失败分窗与 completed 回填走既有语义，新者赢由
 *   `pickLatestRecordByNode` 保证）。
 */
export function mayApplyReconcileRecord(opts: {
  nodeStatus: unknown
  nodeRecordId: unknown
  recordId: string
}): boolean {
  const { nodeStatus, nodeRecordId, recordId } = opts
  const s = String(nodeStatus ?? '')
  if (s === 'draft') return false
  if (!PRE_TERMINAL_NODE_STATUSES.has(s)) return true
  return hasBoundRecord(nodeRecordId) && String(nodeRecordId) === recordId
}
