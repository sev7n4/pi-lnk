import { describe, expect, it, vi } from 'vitest'
import { ConnectorInternalController } from './connector.controller'
import type { ConnectorService } from './connector.service'

/**
 * 线上契约钉死（2026-11-29 生产实证回归）：pi-runtime 的 NestClient.post
 * 只认标准包络 `{ code: 0, message, data }` 并解包返回 `data`。内部端点漏包 ⇒
 * runtime bootstrap `code=undefined: empty envelope` fail-closed，连接器全链静默失效。
 * 本文件把「HTTP 响应必须包标准包络」钉在控制器层（service 层单测看不到这层）。
 */

const stubService = {
  resolvedManifestEnvelope: vi.fn().mockReturnValue({ manifest: { id: 'filesystem-demo' }, resolvedRoot: '/root/u1/s1' }),
  recordAudit: vi.fn().mockResolvedValue(undefined),
  activeIds: vi.fn().mockResolvedValue(['filesystem-demo']),
} as unknown as ConnectorService

const controller = new ConnectorInternalController(stubService)

describe('ConnectorInternalController 线上包络契约', () => {
  it('manifest 返回 { code:0, message:"ok", data:{ manifest, resolvedRoot } }', () => {
    const res = controller.manifest({ connectorId: 'filesystem-demo', userId: 'u1', sessionId: 's1' })
    expect(res).toEqual({
      code: 0,
      message: 'ok',
      data: { manifest: { id: 'filesystem-demo' }, resolvedRoot: '/root/u1/s1' },
    })
  })

  it('audit 返回 code=0 且 data=null（fire-and-forget，runtime 只要不抛错）', async () => {
    const res = await controller.audit({
      sessionId: 's1', connectorId: 'filesystem-demo', tool: 'read_file',
      decision: 'allowed', status: 'ok', durationMs: 5,
    })
    expect(res).toEqual({ code: 0, message: 'ok', data: null })
    expect(stubService.recordAudit).toHaveBeenCalled()
  })

  it('active 返回 code=0 且 data=string[]（ConnectorGrantCache 按数组消费）', async () => {
    const res = await controller.active({ userId: 'u1', sessionId: 's1' })
    expect(res).toEqual({ code: 0, message: 'ok', data: ['filesystem-demo'] })
  })
})
