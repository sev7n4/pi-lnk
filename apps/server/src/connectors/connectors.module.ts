import { Module } from '@nestjs/common'
import { ConnectorController, ConnectorInternalController } from './connector.controller'
import { ConnectorService } from './connector.service'

@Module({
  controllers: [ConnectorController, ConnectorInternalController],
  providers: [ConnectorService],
  exports: [ConnectorService],
})
export class ConnectorsModule {}
