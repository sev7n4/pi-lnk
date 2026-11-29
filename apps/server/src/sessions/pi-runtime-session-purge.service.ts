import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { PiRuntimeClient } from '../agent/pi-runtime/pi-runtime.client'

/**
 * 删除级联（spec 2026-11-29-session-lifecycle-cleanup-design §1）：
 * UI 删画布会话此前只删 Prisma（`Session` 行 + `AgentThread` 级联），pi-runtime
 * 磁盘上的 transcript/events.jsonl（生产实测 360MB 级）永久残留，且 runtime 重启窗内
 * `DELETE` 404 使残留无法经 API 清理。
 *
 * 本服务只做**接线**：`PiRuntimeClient.deleteSession`（204/404 容忍）与 runtime 侧
 * `rm -rf` 均已存在，缺的只是「谁在画布会话删除时调用它」。放在 SessionsModule 内
 * 而非复用 AgentService（AgentModule imports SessionsModule，反向注入成环）；
 * PiRuntimeClient 本就无 token——pi-runtime Fastify 内网无鉴权，同
 * `agent.service.getPiRuntimeUrl` 同源语义。
 *
 * 纪律：全链 fail-soft——runtime 不可达/单键失败只 warn，**绝不阻断删除主流程**
 * （磁盘残留劣于「用户删不掉会话」）。
 */
@Injectable()
export class PiRuntimeSessionPurgeService {
  private readonly logger = new Logger(PiRuntimeSessionPurgeService.name)

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() private readonly options?: { baseUrl?: string; fetchImpl?: typeof fetch },
  ) {}

  /**
   * 画布会话的 runtime threadKey 清单 = sessionId 本身（无 thread 行的老会话回落键）
   * + 全部 AgentThread.id（fork 分支线程）。**必须在 Prisma 删除前调用**
   * （`AgentThread.onDelete: Cascade`，删后就查不到了）。
   */
  async collectThreadKeys(sessionId: string): Promise<string[]> {
    const threads = await this.prisma.agentThread.findMany({
      where: { sessionId },
      select: { id: true },
    })
    return [...new Set([sessionId, ...threads.map((t) => t.id)])]
  }

  /** 逐键 DELETE runtime 会话（含磁盘目录）。单键失败 warn 继续。 */
  async purgeKeys(keys: string[]): Promise<void> {
    const baseUrl = this.options?.baseUrl ?? process.env.PI_RUNTIME_URL?.trim()
    if (!baseUrl) return
    const client = new PiRuntimeClient({
      baseUrl,
      timeoutMs: 5_000,
      ...(this.options?.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
    })
    for (const key of keys) {
      try {
        await client.deleteSession(key)
      } catch (err) {
        this.logger.warn(`runtime_purge_failed key=${key} err=${String(err)}`)
      }
    }
  }

  /** removeMany 批量版：一次查询收集多个会话的 threadKey 清单。 */
  async collectThreadKeysForSessions(sessionIds: string[]): Promise<string[]> {
    const threads = await this.prisma.agentThread.findMany({
      where: { sessionId: { in: sessionIds } },
      select: { id: true, sessionId: true },
    })
    const keys = new Set(sessionIds)
    for (const t of threads) keys.add(t.id)
    return [...keys]
  }
}
