/** @vitest-environment node */
import { describe, expect, it } from 'vitest'
import { classifyPullModelsError } from './providerPullError'

describe('classifyPullModelsError', () => {
  it('识别 Agnes 401 域名不匹配并给出改 Base URL 的引导', () => {
    const raw = 'failed to pull models from api.agnes-ai.cn (HTTP 401: {"error":{"message":"无效的令牌"},"type":"AgnesAIError"}})'
    const out = classifyPullModelsError(raw)
    expect(out.kind).toBe('agnes_domain_mismatch')
    expect(out.hint).toContain('https://apihub.agnes-ai.cn/v1')
  })

  it('识别出口故障而不是归咎于 Key', () => {
    for (const raw of [
      '无法连接渠道网关 api.deepseek.com（出站代理不可用，直连重试仍失败）',
      'failed to pull models from api.apimart.ai (HTTP 400: Proxy CONNECT aborted)',
      'upstream timeout after 12000ms: https://api.volces.com/models',
    ]) {
      const out = classifyPullModelsError(raw)
      expect(out.kind).toBe('egress_unavailable')
      expect(out.hint).toContain('与你的 API Key 无关')
    }
  })

  it('其他 401 归为 Key 校验问题', () => {
    const out = classifyPullModelsError('failed to pull models from api.openai.com (HTTP 401: Incorrect API key)')
    expect(out.kind).toBe('invalid_key')
    expect(out.hint).toContain('401')
  })

  it('未知错误不附加引导文案', () => {
    expect(classifyPullModelsError('HTTP 500 upstream boom')).toEqual({ kind: 'generic', hint: '' })
  })
})
