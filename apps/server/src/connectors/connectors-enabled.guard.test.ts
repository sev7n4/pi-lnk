import { describe, expect, it } from 'vitest'
import { ServiceUnavailableException } from '@nestjs/common'
import { ConnectorsEnabledGuard } from './connectors-enabled.guard'

describe('ConnectorsEnabledGuard（M5）', () => {
  it('CONNECTORS_ENABLED=true 放行', () => {
    const previous = process.env.CONNECTORS_ENABLED
    try {
      process.env.CONNECTORS_ENABLED = 'true'
      expect(new ConnectorsEnabledGuard().canActivate({} as never)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.CONNECTORS_ENABLED
      else process.env.CONNECTORS_ENABLED = previous
    }
  })

  it('开关关闭（unset / 非 "true"）⇒ 503 + 明确错误信息', () => {
    const previous = process.env.CONNECTORS_ENABLED
    try {
      for (const value of [undefined, 'false', '1'] as const) {
        if (value === undefined) delete process.env.CONNECTORS_ENABLED
        else process.env.CONNECTORS_ENABLED = value
        expect(() => new ConnectorsEnabledGuard().canActivate({} as never)).toThrow(ServiceUnavailableException)
      }
      // 最后一个取值（'1'）下错误信息必须点名开关本身
      expect(() => new ConnectorsEnabledGuard().canActivate({} as never)).toThrow(/CONNECTORS_ENABLED/)
    } finally {
      if (previous === undefined) delete process.env.CONNECTORS_ENABLED
      else process.env.CONNECTORS_ENABLED = previous
    }
  })
})
