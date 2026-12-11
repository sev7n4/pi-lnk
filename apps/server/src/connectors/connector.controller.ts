import { Body, Controller, Delete, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { AuthGuard } from '../auth/auth.guard'
import { AgentInternalGuard } from '../agent/agent-internal.guard'
import { ConnectorService } from './connector.service'
import { ConnectorsEnabledGuard } from './connectors-enabled.guard'

type AuthedRequest = Request & { user: { sub: string } }

@Controller('connectors')
@UseGuards(AuthGuard, ConnectorsEnabledGuard)
export class ConnectorController {
  constructor(private readonly service: ConnectorService) {}

  @Get()
  // #1046：grant/revoke 是 (user, session, connector) 三元组，状态查询支持会话级过滤——
  // 前端面板带 sessionId 时状态与操作同维度（否则其它会话的 grant 污染本会话展示）；
  // 不带时保持用户级聚合（向后兼容）。
  list(@Req() req: AuthedRequest, @Query('sessionId') sessionId?: string) {
    return this.service.listForUser(req.user.sub, sessionId || undefined)
  }

  @Post(':id/grant')
  grant(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { sessionId: string }) {
    return this.service.grant(req.user.sub, id, body.sessionId)
  }

  @Delete(':id/grant')
  revoke(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { sessionId: string }) {
    return this.service.revoke(req.user.sub, id, body.sessionId)
  }
}

@Controller('internal/connectors')
@UseGuards(AgentInternalGuard, ConnectorsEnabledGuard)
export class ConnectorInternalController {
  constructor(private readonly service: ConnectorService) {}

  // ⚠️ 本控制器三个端点的消费方是 pi-runtime 的 NestClient.post（nest-client.ts:132）：
  // 它要求响应为标准包络 `{ code: 0, message, data }` 并解包返回 `data`。
  // 2026-11-29 生产实证：漏包时 runtime bootstrap 收到 `code=undefined: empty envelope`，
  // fail-closed 零工具注册（连接器全链静默失效）。data 即规格定义的 envelope
  // `{ manifest, resolvedRoot }`——runtime 拿到的就是它。

  @Post('manifest')
  manifest(@Body() body: { connectorId: string; userId: string; sessionId: string }) {
    return {
      code: 0,
      message: 'ok',
      data: this.service.resolvedManifestEnvelope(body.connectorId, {
        userId: body.userId,
        sessionId: body.sessionId,
      }),
    }
  }

  @Post('audit')
  async audit(@Body() body: Parameters<ConnectorService['recordAudit']>[0]) {
    await this.service.recordAudit(body)
    return { code: 0, message: 'ok', data: null }
  }

  @Post('active')
  async active(@Body() body: { userId: string; sessionId: string }) {
    return { code: 0, message: 'ok', data: await this.service.activeIds(body.userId, body.sessionId) }
  }
}
