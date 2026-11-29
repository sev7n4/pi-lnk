import { BadRequestException, Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import type { ConnectorGrantStatus, ConnectorManifest, ConnectorSummary } from '@lnkpi/shared'
import { CONNECTOR_CATALOG } from './catalog'

const SAFE_ID = /^[A-Za-z0-9_-]+$/

@Injectable()
export class ConnectorService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * grant 状态回流（fix round 2 I1）：按用户查询 ConnectorGrant 回填 status/toolCount。
   * 未 grant（或已 revoke 的 disabled 行）显示 available；grant 存在即用其状态（如 ready）。
   * toolCount = catalog 中该 connector 声明的路径型工具数量（pathArgs 键数）。
   */
  async listForUser(userId: string, sessionId?: string): Promise<ConnectorSummary[]> {
    const grants = await this.prisma.connectorGrant.findMany({
      where: sessionId ? { userId, sessionId } : { userId },
      select: { connectorId: true, status: true },
    })
    const statusByConnector = new Map<string, string>(grants.map((g) => [g.connectorId, g.status]))
    return CONNECTOR_CATALOG.map((m) => {
      const grantStatus = statusByConnector.get(m.id)
      const status: ConnectorGrantStatus =
        grantStatus === 'disabled' || grantStatus === undefined ? 'available' : (grantStatus as ConnectorGrantStatus)
      return {
        id: m.id,
        label: m.label,
        description: m.description,
        status,
        toolCount: Object.keys(m.pathArgs ?? {}).length,
        authRequired: m.auth.kind !== 'none',
      }
    })
  }

  resolvedRoot(scope: { userId: string; sessionId: string }): string {
    if (!SAFE_ID.test(scope.userId) || !SAFE_ID.test(scope.sessionId)) {
      throw new BadRequestException('invalid scope')
    }
    return `${process.env.CONNECTOR_DATA_ROOT ?? '/tmp/lnkpi-connectors'}/${scope.userId}/${scope.sessionId}`
  }

  resolvedManifest(connectorId: string, scope?: { userId: string; sessionId: string }): ConnectorManifest {
    const base = CONNECTOR_CATALOG.find((m) => m.id === connectorId)
    if (!base) throw new BadRequestException(`unknown connector: ${connectorId}`)
    if (!scope) return base
    const root = this.resolvedRoot(scope)
    return {
      ...base,
      transport: base.transport.kind === 'stdio'
        ? { ...base.transport, args: base.transport.args.map((a) => (a === '$CONNECTOR_ROOT' ? root : a)) }
        : base.transport,
    }
  }

  /**
   * 内部 manifest 端点（fix round 2 C1-3）：返回 envelope，`resolvedRoot` 是
   * `$CONNECTOR_ROOT` 替换后的绝对路径，runtime 路径守卫直接消费它（不再自行从 args 提取）。
   */
  resolvedManifestEnvelope(connectorId: string, scope: { userId: string; sessionId: string }): {
    manifest: ConnectorManifest
    resolvedRoot: string
  } {
    return { manifest: this.resolvedManifest(connectorId, scope), resolvedRoot: this.resolvedRoot(scope) }
  }

  async grant(userId: string, connectorId: string, sessionId: string): Promise<void> {
    this.resolvedManifest(connectorId, { userId, sessionId })
    await this.prisma.connectorGrant.upsert({
      where: { userId_sessionId_connectorId: { userId, sessionId, connectorId } },
      create: { userId, sessionId, connectorId, status: 'ready' },
      update: { status: 'ready', revokedAt: null },
    })
  }

  async revoke(userId: string, connectorId: string, sessionId: string): Promise<void> {
    await this.prisma.connectorGrant.updateMany({
      where: { userId, sessionId, connectorId },
      data: { status: 'disabled', revokedAt: new Date() },
    })
  }

  async activeIds(userId: string, sessionId: string): Promise<string[]> {
    const rows = await this.prisma.connectorGrant.findMany({
      where: { userId, sessionId, status: 'ready' },
      select: { connectorId: true },
    })
    return rows.map((r) => r.connectorId)
  }

  async recordAudit(dto: {
    userId: string; sessionId: string; connectorId: string; tool: string
    decision: string; status: string; durationMs: number; redactedSummary?: string
  }): Promise<void> {
    await this.prisma.connectorAudit.create({ data: dto })
  }
}
