import { Module } from '@nestjs/common'
import { SessionsController } from './sessions.controller'
import { SessionsService } from './sessions.service'
import { CanvasNodeStatusService } from './sessions-canvas-node-status.service'
import { PiRuntimeSessionPurgeService } from './pi-runtime-session-purge.service'

@Module({
  controllers: [SessionsController],
  providers: [SessionsService, CanvasNodeStatusService, PiRuntimeSessionPurgeService],
  exports: [SessionsService, CanvasNodeStatusService],
})
export class SessionsModule {}
