import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException } from '@nestjs/common'

/**
 * 连接器总开关守卫（fix round 2 M5）：Server 与 Runtime 共用同一环境变量。
 * `CONNECTORS_ENABLED !== 'true'` 时用户态与内部端点一律 503 fail closed，
 * 明确报错而非返回看似正常的空目录。
 */
@Injectable()
export class ConnectorsEnabledGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    if (process.env.CONNECTORS_ENABLED === 'true') return true
    throw new ServiceUnavailableException(
      'connectors disabled: set CONNECTORS_ENABLED=true on the server to enable the connector API',
    )
  }
}
