import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { formatSystemProjectTitle, type CanvasData } from '@lnkpi/shared'
import { applyCanvasActions } from '@lnkpi/agent'
// 2026-10-25：与 `CanvasService.list` 共用同一套封面抽取口径（响应体不带 canvasData）。
import { readCover } from '../canvas/canvas-cover'
import { loadTitleContext, resolveProjectTitle } from '../canvas/canvas-title'
// P1-C C1a（§3.1）：PATCH ops 白名单收敛。
import { sanitizeClientOps } from './sessions-canvas-patch'
// SP-E 阶段 1：PATCH 主通道埋点（事务成功后记录，失败/异常不影响主流程）。
import { canvasPatchMetrics, targetKeysOf } from './canvas-patch-metrics'
// D-1 L1 失效传播：人工编辑 PATCH 与 agent 写路径共用同一纯函数（单一写者事务内就地变换）。
import { changedNodeIdsFromOps, propagateStale } from '@lnkpi/shared/canvas/lineage.server'
// 删除级联（spec 2026-11-29）：UI 删会话同步清 pi-runtime 磁盘目录。
import { PiRuntimeSessionPurgeService } from './pi-runtime-session-purge.service'

function parseCanvas(raw: string | null | undefined): CanvasData {
  if (!raw) return { nodes: [], edges: [] }
  try {
    const parsed = JSON.parse(raw) as CanvasData
    return {
      ...parsed,
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    }
  } catch {
    return { nodes: [], edges: [] }
  }
}

@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name)

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    // Optional：既有测试直接 new/仅给 PrismaService 不受影响；模块装配时由 SessionsModule 提供。
    @Optional() private readonly runtimePurge?: PiRuntimeSessionPurgeService,
  ) {}

  /**
   * 新建画布：**不种任何初始节点**（2026-09-29 拍板）。
   * 历史上带 prompt 时会种一个 prompt-1 提示词节点；用户输入的内容改由
   * `initialPrompt` query 预填到侧栏输入框（CanvasPage.consumeAgentLaunchQuery），
   * 故此处删除该种子不丢内容。见 spec 场景 A/B。
   */
  async create(userId: string, title?: string) {
    const now = new Date()
    const session = await this.prisma.session.create({
      data: {
        userId,
        title: title?.trim() || formatSystemProjectTitle(now),
        createdAt: now,
      },
    })

    return this.formatSession(session)
  }

  /**
   * 列表（「我的项目」/ 发布选项目）：**只回卡片级字段，不带 canvasData**。
   *
   * ⭐ 2026-10-25 取证：旧实现 `findMany` 不带 `select` ⇒ 每条把整份画布 JSON
   *   （`canvasData`）序列化返回，165 个项目时整包 **589KB**，还要对每条各做一次
   *   `JSON.parse`。代价不只是慢：一次几百 KB 的传输中途若链路静默死亡（代理 / NAT
   *   残留），TCP 连接既不完成也不报错，Chrome 对单 host 的 6 条 HTTP/1.1 连接被这类
   *   僵尸占满 ⇒ 后续一切请求（含项目抽屉的列表）排队饿死，「项目加载中」转不完。
   *
   * 封面与 `CanvasService.list`（`GET /agent/canvas/list`）**同一套抽取口径**
   * （`canvas-cover.ts`）：DB 层读 canvasData 只为在服务端解析出 `coverUrl`，
   * 响应体里不出现 canvasData —— 否则同一项目在抽屉里和主页卡片上会显示不同封面。
   *
   * 需要整份画布请走 `findOne` —— 它仍返回全量 canvasData，不受本瘦身影响。
   */
  async findAll(userId: string) {
    const sessions = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        userId: true,
        createdAt: true,
        updatedAt: true,
        // 只为了在服务端解析出封面：这个字段**不会**出现在响应体里。
        canvasData: true,
        pinnedCoverNodeId: true,
      },
    })
    const titleContext = await loadTitleContext(this.prisma, sessions.map((s) => s.id))
    return sessions.map((s) => {
      const cover = readCover(s.canvasData, s.pinnedCoverNodeId)
      return {
        id: s.id,
        title: resolveProjectTitle(s, titleContext),
        userId: s.userId,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
        coverUrl: cover.coverUrl,
        coverNodeId: cover.coverNodeId,
        pinnedCoverNodeId: s.pinnedCoverNodeId ?? null,
      }
    })
  }

  async findOne(id: string, userId?: string) {
    const session = await this.prisma.session.findUnique({ where: { id } })
    if (!session) throw new NotFoundException('会话不存在')
    if (userId && session.userId !== userId) {
      throw new ForbiddenException('此画布不属于当前账号')
    }
    return this.formatOwnedSession(session)
  }

  /**
   * GET /sessions/:id 的公开回放投影：只查公开字段，DB 层即不读 canvasData。
   * `/replay/:sessionId` 是公开路由且只需 title，不能给匿名/非属主返回全量画布。
   */
  async findOneForViewer(id: string, viewerUserId: string | null) {
    const publicRow = await this.prisma.session.findUnique({
      where: { id },
      select: { id: true, title: true, userId: true, createdAt: true, updatedAt: true },
    })
    if (!publicRow) throw new NotFoundException('会话不存在')
    if (!viewerUserId || viewerUserId !== publicRow.userId) {
      return {
        id: publicRow.id,
        title: publicRow.title,
        createdAt: publicRow.createdAt.toISOString(),
        updatedAt: publicRow.updatedAt.toISOString(),
      }
    }
    // 仅已验签的属主才读全量 canvasData（画布页 / MCP 桥零回归）
    const full = await this.prisma.session.findUnique({ where: { id } })
    if (!full) throw new NotFoundException('会话不存在')
    return this.formatOwnedSession(full)
  }

  async update(id: string, userId: string, data: { title?: string; canvasData?: unknown }) {
    const session = await this.prisma.session.findUnique({ where: { id } })
    if (!session) throw new NotFoundException('会话不存在')
    if (session.userId !== userId) throw new ForbiddenException()

    // P1-C C2②（规格 §4.2）：整份 PUT 的 canvasData 写入已关闭——画布数据唯一合法
    // 落库通道是 `PATCH /sessions/:id/canvas`（op 语义 + 事务 + staged 守卫）。
    // PUT 带 canvasData ⇒ 忽略（返回 200，title 照常落库），打点 canvas_put_rejected
    // 留痕观测残留调用方（现网无真实用户后提前于 ~11-16 执行）。
    if (data.canvasData) {
      const nodes = (data.canvasData as { nodes?: unknown[] } | null)?.nodes
      this.logger.warn(
        `canvas_put_rejected sessionId=${id} nodes=${Array.isArray(nodes) ? nodes.length : -1}`,
      )
    }

    const updated = await this.prisma.session.update({
      where: { id },
      data: { title: data.title },
    })
    return this.formatSession(updated)
  }

  /**
   * P1-C C1a（规格 2026-11-02-p1c-write-path-governance-design §3.1）：
   * `PATCH /sessions/:id/canvas`——ops 级画布写，替代整份 PUT 的主通道。
   *
   * - 载荷 `{ ops: CanvasAction[] }`，复用 `@lnkpi/agent` 的 5 类 op（不发明方言）。
   * - 白名单：`sanitizeClientOps` 剥除服务端专属字段（含 digest* / source）+ 非 whitelisted op；
   *   `remove_node` 对 generating/pending_confirm 节点 ⇒ 409（取消走既有 cancel 通道）。
   * - 落库与 agent persist 同构：`$transaction` 内读当前 canvas → applier.apply →
   *   合并写回；stagedActions 未清空 ⇒ 409（与 persist 同一句话，stage 期间禁止并行写）。
   * - 返回 `{ applied }`（applied = 白名单收敛后的 op 数）。
   */
  async patchCanvas(id: string, userId: string, rawOps: unknown[], clientId = 'unknown'): Promise<{ applied: number }> {
    const session = await this.prisma.session.findUnique({ where: { id } })
    if (!session) throw new NotFoundException('会话不存在')
    if (session.userId !== userId) throw new ForbiddenException()

    const { sanitized } = sanitizeClientOps(rawOps)

    // remove_node 保护：服务端状态节点不允许客户端删（取消语义走 cancel 通道）。
    if (sanitized.some((op) => (op as { type: string }).type === 'remove_node')) {
      const current = parseCanvas(session.canvasData)
      for (const op of sanitized) {
        if ((op as { type: string }).type !== 'remove_node') continue
        const nodeId = (op as { payload?: { id?: unknown } }).payload?.id
        const node =
          typeof nodeId === 'string' ? current.nodes.find((n) => n?.id === nodeId) : undefined
        const status = node?.data?.status
        if (status === 'generating' || status === 'pending_confirm') {
          throw new ConflictException(
            `Node ${String(nodeId)} is ${status}; cancel via the generation cancel channel instead`,
          )
        }
      }
    }

    if (sanitized.length === 0) return { applied: 0 }

    const applied = await this.prisma.$transaction(async (tx) => {
      const row = await tx.session.findUnique({
        where: { id },
        select: { canvasData: true, stagedActions: true },
      })
      if (!row) throw new NotFoundException('会话不存在')
      if (row.stagedActions) {
        throw new ConflictException(
          'Canvas has staged actions pending commit; call commitStage or rollbackStage first',
        )
      }
      const current = parseCanvas(row.canvasData)
      const skips: Array<{ type: string }> = []
      const updated = applyCanvasActions(current, sanitized, {
        onSkipped: (type) => skips.push({ type }),
      })
      const merged: CanvasData = { ...current, ...updated }
      // D-1 L1（spec §6.2 单一写者）：人工编辑内容变更同样触发下游 stale 传播，
      // 与 agent-canvas-tools persist/commitStage 同一纯函数、同一事务唯一写点。
      // stale/contentHash/version 已被客户端白名单禁止回灌（sessions-canvas-patch），
      // 这里由服务端事务计算，二者不矛盾（计算 ≠ 回灌）。
      propagateStale(merged, changedNodeIdsFromOps(sanitized))
      await tx.session.update({
        where: { id },
        data: { canvasData: JSON.stringify(merged) },
      })
      return { applied: sanitized.length, skips, keys: targetKeysOf(sanitized) }
    })

    // I7/I8：只在事务成功后记；埋点任何异常都不影响主流程。
    // I4：clientId 仅用于观测，缺失/异常一律降级 'unknown'。
    try {
      canvasPatchMetrics.record(
        { sessionId: id, clientId: clientId || 'unknown', ts: Date.now(), targetKeys: applied.keys },
        sanitized.length,
        applied.applied,
        applied.skips,
      )
    } catch (e) {
      this.logger.warn(`canvas_patch_metrics_failed sessionId=${id} err=${String(e)}`)
    }
    return { applied: applied.applied }
  }

  async remove(id: string, userId: string) {
    const session = await this.prisma.session.findUnique({ where: { id } })
    if (!session) throw new NotFoundException('会话不存在')
    if (session.userId !== userId) throw new ForbiddenException()
    // 删除级联：threadKey 清单必须在 Prisma 删除**前**收集（AgentThread 随 Session
    // 级联删除，删后无源可查）；purge 全链 fail-soft，不阻断主流程。
    const purgeKeys = await this.runtimePurge?.collectThreadKeys(id).catch(() => undefined)
    await this.prisma.session.delete({ where: { id } })
    if (purgeKeys?.length) await this.runtimePurge?.purgeKeys(purgeKeys)
    return { message: '已删除' }
  }

  async removeMany(userId: string, ids: string[]) {
    const uniqueIds = [...new Set(ids.filter(Boolean))]
    if (!uniqueIds.length) return { deleted: 0 }
    // 删除级联：同 remove——先收清单再删（级联后 AgentThread 不可查）。
    const purgeKeys = this.runtimePurge
      ? await this.runtimePurge.collectThreadKeysForSessions(uniqueIds).catch(() => undefined)
      : undefined
    const result = await this.prisma.session.deleteMany({
      where: { userId, id: { in: uniqueIds } },
    })
    if (purgeKeys?.length) await this.runtimePurge?.purgeKeys(purgeKeys)
    return { deleted: result.count }
  }

  async duplicate(userId: string, id: string) {
    const src = await this.prisma.session.findFirst({ where: { id, userId } })
    if (!src) throw new NotFoundException('会话不存在')
    const session = await this.prisma.session.create({
      data: {
        userId,
        title: `${src.title || '未命名项目'} 副本`,
        canvasData: src.canvasData,
      },
    })
    return this.formatSession(session)
  }

  private formatSession(session: {
    id: string
    title: string
    userId: string
    canvasData: string | null
    createdAt: Date
    updatedAt: Date
  }) {
    return {
      id: session.id,
      title: session.title,
      userId: session.userId,
      canvasData: session.canvasData ? JSON.parse(session.canvasData) : undefined,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    }
  }

  /** 属主单条视图：与列表共用派生口径（只读不写库），保证列表与画布页顶部标题一致。 */
  private async formatOwnedSession(session: {
    id: string
    title: string
    userId: string
    canvasData: string | null
    createdAt: Date
    updatedAt: Date
  }) {
    const ctx = await loadTitleContext(this.prisma, [session.id])
    return { ...this.formatSession(session), title: resolveProjectTitle(session, ctx) }
  }
}
