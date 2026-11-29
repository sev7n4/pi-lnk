/**
 * CanvasNodeStatusService（B2/B3，2026-11-02 老黄牛死循环护栏，RCA v2 §4-B2/B3）。
 *
 * 职责：**回合外生成终态 → 画布节点 status 的服务端单点写者**。
 *
 * 事故根因 R4：GenerationRecord 结算（completeImage/completeVideo/reapOne）只写记录，
 * 画布节点 status 从不推进——老黄牛卡死 pending_confirm、乌龟卡死 generating，模型每轮
 * 读画布都看到旧状态而无限重提议。本服务补上「记录终态 ⇒ 节点 SSOT」的最后一跳。
 *
 * 为什么放 SessionsModule：依赖方向 agent → studio（agent-canvas-tools 注入 StudioService），
 * studio 不能反向 import agent/canvas 模块（Nest 环）；sessions 是双方共同的低层模块
 * （studio.module 已 import SessionsModule）。
 *
 * 语义纪律：
 * - **fail-soft 绝不抛**：调用方是生成结算路径，画布写失败绝不能拖垮结算（退款/记录优先）；
 *   失败以返回值 + warn 留痕，由调用方记日志。
 * - 读-改-写在同一 $transaction 内（与 agent-canvas-tools.persist 同形），stagedActions
 *   在场时跳过（staged 面是用户显式暂存区，服务端后台写不得混入）。
 * - B3 迁移表守卫：非法迁移（generating→pending_confirm = 本次事故形态）拒绝并留痕，
 *   绝不把状态写坏。
 */
import { Inject, Injectable } from '@nestjs/common'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

/** B3 画布节点状态机词表与合法迁移（RCA v2 §4-B3）。
 *  ⚠️ 唯一权威定义：B1（proposeGeneration 409 守卫）与本服务共用；后续 start 与 wait
 *  等写者逐步收敛到本表（违规迁移打点 follow-up）。 */
export const NODE_STATUS_TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  draft: new Set(['pending_confirm', 'generating']),
  // pending_confirm → pending_confirm：B6 重提（epoch+1）合法；
  // pending_confirm → 终态：B2 对账修复（记录已终态而节点被旧状态卡住 = 本次事故形态）
  pending_confirm: new Set([
    'draft',
    'generating',
    'pending_confirm',
    'completed',
    'failed',
    'error',
  ]),
  // generating 不可被打回 pending_confirm（本次事故形态）也不可直接改判终态外的值
  generating: new Set(['completed', 'failed', 'error', 'fallback_pending']),
  fallback_pending: new Set(['generating', 'completed', 'failed', 'error']),
  // 终态 → pending_confirm/generating：用户重提议/重生成合法
  completed: new Set(['pending_confirm', 'generating']),
  failed: new Set(['pending_confirm', 'generating']),
  error: new Set(['pending_confirm', 'generating']),
}

/** 纯函数裁决（可单测）：undefined（存量无状态节点）宽容放行。 */
export function assertNodeStatusTransition(
  from: unknown,
  to: string,
): { ok: true } | { ok: false; reason: string } {
  if (typeof from !== 'string' || !from) return { ok: true }
  const legal = NODE_STATUS_TRANSITIONS[from]
  if (!legal) return { ok: true }
  if (legal.has(to)) return { ok: true }
  return { ok: false, reason: `非法状态迁移 ${from} → ${to}` }
}

export type NodeStatusWriteResult =
  | 'applied'
  | 'skipped_staged'
  | 'skipped_missing_node'
  | 'skipped_missing_session'
  | 'skipped_stale'
  | 'rejected_transition'

/** 视为「生成仍在进行」的节点状态（B2 对账只修这些）。 */
const PRE_TERMINAL_STATUSES = new Set(['generating', 'pending_confirm', 'fallback_pending'])

/**
 * 结算终态投影集（2026-11-29 终态发散刀，spec
 * `docs/superpowers/specs/2026-11-29-video-settle-node-rebind-design.md` R1）：
 * patch 目标属于该集合且携带**不同的新 generationRecordId** 时，视为新一轮生成
 * 记录的权威结算投影，放行迁移表拒绝（failed→completed / draft→completed 等）。
 * 语义与 shared `isTerminalRegen` 的「不同的新 recordId = 合法新一轮」对齐，
 * 不新增任何节点字段。
 */
const SETTLE_PROJECTION_STATUSES = new Set(['completed', 'failed', 'error', 'fallback_pending'])

export type SettleProjectionVerdict = 'apply' | 'guard'

/**
 * 纯函数裁决（可单测）：结算 patch 是否为新记录的合法终态投影。
 *
 * - 目标不在投影集（generating/pending_confirm/draft…）⇒ 'guard'（迁移表照旧裁决）；
 * - completed 优先（R2）：节点已 completed，failed/error/fallback_pending 投影
 *   一律 'guard'（迁移表 completed→失败态非法 ⇒ rejected）——绝不把已付费产物抹成失败；
 * - patch 带非空且 ≠ 节点现值的 recordId ⇒ 'apply'（R1 新记录投影放行）；
 * - `force`（对账写者专用，上游已完成幂等与 completed 优先检查）⇒ 带 recordId 即 'apply'；
 * - 其余（同记录重放 / 无 recordId 的陈旧回写）⇒ 'guard'（R3 守卫语义逐字节不变）。
 */
export function resolveNodeSettleProjection(opts: {
  currentStatus: unknown
  currentRecordId: unknown
  nextStatus: string
  patchRecordId: unknown
  force?: boolean
}): SettleProjectionVerdict {
  const { currentStatus, currentRecordId, nextStatus, patchRecordId, force } = opts
  if (!SETTLE_PROJECTION_STATUSES.has(nextStatus)) return 'guard'
  if (currentStatus === 'completed' && nextStatus !== 'completed') return 'guard'
  const patchId =
    typeof patchRecordId === 'string' && patchRecordId.trim() ? patchRecordId.trim() : ''
  if (!patchId) return 'guard'
  const currentId = typeof currentRecordId === 'string' ? currentRecordId.trim() : ''
  if (patchId !== currentId) return 'apply'
  return force ? 'apply' : 'guard'
}

function parseCanvas(raw: string | null | undefined): CanvasData {
  if (!raw) return { nodes: [], edges: [] }
  try {
    const parsed = JSON.parse(raw) as CanvasData
    return parsed && Array.isArray(parsed.nodes) ? parsed : { nodes: [], edges: [] }
  } catch {
    return { nodes: [], edges: [] }
  }
}

@Injectable()
export class CanvasNodeStatusService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * 合并节点 data（读-改-写，事务内；迁移表守卫）。fail-soft：不抛，返回结果分类。
   * @param patch 合并进 node.data 的增量（如 { status:'completed', generationRecordId }）
   * @param opts.force 仅对账写者（reconcileTerminal）使用：对绑定/胜者记录的终态投影
   *   旁路迁移表（幂等与 completed 优先已在上游裁决）。settle 路径禁用。
   */
  async mergeNodeData(
    sessionId: string,
    nodeId: string,
    patch: Record<string, unknown>,
    opts?: { force?: boolean },
  ): Promise<NodeStatusWriteResult> {
    const nextStatus = typeof patch.status === 'string' ? patch.status : undefined
    return this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true, stagedActions: true },
      })
      if (!session) return 'skipped_missing_session'
      if (session.stagedActions) return 'skipped_staged'
      const canvas = parseCanvas(session.canvasData)
      const node = canvas.nodes.find((n) => n.id === nodeId)
      if (!node) return 'skipped_missing_node'
      if (nextStatus) {
        const data = (node.data ?? {}) as { status?: unknown; generationRecordId?: unknown }
        const verdict = resolveNodeSettleProjection({
          currentStatus: data.status,
          currentRecordId: data.generationRecordId,
          nextStatus,
          patchRecordId: patch.generationRecordId,
          force: opts?.force,
        })
        if (verdict === 'guard') {
          const t = assertNodeStatusTransition(data.status, nextStatus)
          if (!t.ok) {
            console.warn(
              `[node-status] rejected: ${t.reason} sessionId=${sessionId} nodeId=${nodeId} patch=${JSON.stringify(patch)}`,
            )
            return 'rejected_transition'
          }
        }
      }
      node.data = { ...(node.data ?? {}), ...patch }
      await tx.session.update({
        where: { id: sessionId },
        data: { canvasData: JSON.stringify(canvas) },
      })
      return 'applied'
    })
  }

  /**
   * B2 对账专用：记录已落终态而节点仍 pre-terminal（generating/pending_confirm/
   * fallback_pending）时，把节点推到记录终态。节点已是终态/草稿 → 'skipped_current'
   * （按状态幂等，reaper 每轮扫描不会重复写）。
   *
   * D4 排序守卫（2026-11-29，spec 2026-11-29-node-generation-projection-rca-and-fix-design.md）：
   * B3 迁移表只管状态词法合法性（generating→failed 合法），管不了记录新旧——
   * 不加守卫时，节点已绑定**更新**记录（generating）可被 15min 窗口内**更老**的
   * 终态记录踩掉绑定（延迟重提让老记录终态 updatedAt 更新鲜，反而增大踩中窗口）。
   * pre-terminal 分支守卫语义：bound 记录比 incoming 新 ⇒ 'skipped_stale' 不落库；
   * 同一条记录 / bound 较旧 / bound 已不存在 / 未传 createdAt ⇒ 放行（fail-open）。
   *
   * 2026-11-29 终态发散回绑扩展（spec R5，与 #1026 收敛）：节点为终态/draft 但**绑定旧记录**、
   * 且存在更新终态记录（同 nodeId 的重试成功被 settle 守卫/staged 退让丢掉写回）
   * 时，回绑到胜者记录——胜者 = completed 优先，再 createdAt 新者优先。
   * draft 节点只接受 completed 回绑（避免把旧失败复活到用户已重置的节点上，
   * 与「历史失败降级」规格的精神一致）。
   *
   * @param incoming 入扫记录的投影信息；兼容两种形态——`Date`（#1026 旧调用方，
   *   仅 createdAt）或对象（reaper select 提供 createdAt+url）。缺省 = 保守比较。
   */
  async reconcileTerminal(
    sessionId: string,
    nodeId: string,
    recordStatus: 'completed' | 'failed' | 'error',
    generationRecordId: string,
    incoming?: Date | { createdAt?: Date | null; url?: string | null },
  ): Promise<NodeStatusWriteResult | 'skipped_current'> {
    // 归一化：#1026 旧调用方传 Date（仅 createdAt）；reaper 传对象（createdAt+url）。
    const incomingInfo = incoming instanceof Date
      ? { createdAt: incoming as Date | null, url: null as string | null }
      : { createdAt: incoming?.createdAt ?? null, url: incoming?.url ?? null }
    const snap = await this.prisma.$transaction(async (tx) => {
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { canvasData: true },
      })
      if (!session) return null
      const canvas = parseCanvas(session.canvasData)
      const node = canvas.nodes.find((n) => n.id === nodeId)
      if (!node) return null
      const data = (node.data ?? {}) as { status?: unknown; generationRecordId?: unknown }
      const status = typeof data.status === 'string' ? data.status : ''
      const boundRecordId =
        typeof data.generationRecordId === 'string' ? data.generationRecordId : ''
      // D4 排序守卫（仅 pre-terminal 分支）：bound 记录比 incoming 新 ⇒ 'stale' 不落库
      if (
        PRE_TERMINAL_STATUSES.has(status) &&
        boundRecordId &&
        boundRecordId !== generationRecordId &&
        incomingInfo.createdAt instanceof Date
      ) {
        const bound = await tx.generationRecord.findUnique({
          where: { id: boundRecordId },
          select: { createdAt: true },
        })
        if (bound?.createdAt && bound.createdAt > incomingInfo.createdAt) return 'stale' as const
      }
      return { status, boundRecordId }
    })
    if (snap === null) return 'skipped_current'
    if (snap === 'stale') return 'skipped_stale'
    const { status: nodeStatus, boundRecordId } = snap
    if (PRE_TERMINAL_STATUSES.has(nodeStatus)) {
      // 2026-11-29 存量回填刀前置修复（spec 2026-11-29-late-notify-store-and-forward §回填）：
      // pre-terminal 修复此前不带 url —— 节点被推到 completed 却没挂产物
      // （生产取证：C 类 41 个卡 pending_confirm 的节点里大量绑定记录带 MP4/PNG url，
      // reaper 窗口内自愈同缺）。与终态回绑分支同形带上 url。
      return this.mergeNodeData(sessionId, nodeId, {
        status: recordStatus === 'error' ? 'error' : recordStatus,
        generationRecordId,
        ...(incomingInfo.url ? { url: incomingInfo.url } : {}),
      })
    }

    // ── 终态/draft 发散回绑 ──
    const projectedStatus: 'completed' | 'failed' | 'error' =
      recordStatus === 'error' ? 'error' : recordStatus
    // R2 completed 优先：已 completed 的节点绝不被失败投影覆盖
    if (nodeStatus === 'completed' && projectedStatus !== 'completed') return 'skipped_current'
    // draft 节点只接受 completed 回绑（不复活旧失败）
    if (nodeStatus === 'draft' && projectedStatus !== 'completed') return 'skipped_current'
    // 已绑定入扫记录 ⇒ settle 已写入或状态一致（差异形态此处不修，见规格 §7）
    if (boundRecordId === generationRecordId) return 'skipped_current'

    const incomingRec = {
      id: generationRecordId,
      status: projectedStatus,
      createdAt: incomingInfo.createdAt,
      url: incomingInfo.url,
    }
    let winner: { id: string; status: string; url: string | null } = {
      id: incomingRec.id,
      status: incomingRec.status,
      url: incomingRec.url,
    }
    if (boundRecordId) {
      const bound = await this.prisma.generationRecord
        .findUnique({
          where: { id: boundRecordId },
          select: { status: true, createdAt: true, url: true },
        })
        .catch(() => null)
      if (
        bound &&
        (bound.status === 'completed' || bound.status === 'failed' || bound.status === 'error')
      ) {
        winner = pickTerminalWinner(
          { id: boundRecordId, status: bound.status, createdAt: bound.createdAt, url: bound.url },
          { ...incomingRec },
        )
      }
    }
    if (winner.id === boundRecordId && nodeStatus === winner.status) return 'skipped_current'
    return this.mergeNodeData(
      sessionId,
      nodeId,
      {
        status: winner.status,
        generationRecordId: winner.id,
        ...(winner.status === 'completed' && winner.url ? { url: winner.url } : {}),
      },
      { force: true },
    )
  }
}

/**
 * 胜者裁决（R5）：completed 优先；两侧同性质取 createdAt 新者；时刻未知/平手
 * 保守取 bound（不因无法比较而引入回写抖动）。
 */
export function pickTerminalWinner(
  bound: { id: string; status: string; createdAt: Date | null; url: string | null },
  incoming: { id: string; status: string; createdAt: Date | null; url: string | null },
): { id: string; status: string; url: string | null } {
  const boundCompleted = bound.status === 'completed'
  const incomingCompleted = incoming.status === 'completed'
  if (boundCompleted !== incomingCompleted) {
    return boundCompleted
      ? { id: bound.id, status: bound.status, url: bound.url }
      : { id: incoming.id, status: incoming.status, url: incoming.url }
  }
  if (incoming.createdAt && bound.createdAt && incoming.createdAt.getTime() > bound.createdAt.getTime()) {
    return { id: incoming.id, status: incoming.status, url: incoming.url }
  }
  return { id: bound.id, status: bound.status, url: bound.url }
}
