import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common'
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
  list(@Req() req: AuthedRequest) {
    return this.service.listForUser(req.user.sub)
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

  @Post('manifest')
  manifest(@Body() body: { connectorId: string; userId: string; sessionId: string }) {
    return this.service.resolvedManifestEnvelope(body.connectorId, { userId: body.userId, sessionId: body.sessionId })
  }

  @Post('audit')
  audit(@Body() body: Parameters<ConnectorService['recordAudit']>[0]) {
    return this.service.recordAudit(body)
  }

  @Post('active')
  active(@Body() body: { userId: string; sessionId: string }) {
    return this.service.activeIds(body.userId, body.sessionId)
  }
}
