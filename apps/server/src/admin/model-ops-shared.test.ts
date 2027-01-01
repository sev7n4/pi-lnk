import { describe, expect, it } from 'vitest'
import { runOnboardLiveness } from './model-ops-shared'

function fakeFetch(status: number, body: unknown): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch
}

const ENV = {
  OPENAI_BASE_URL: 'https://apihub.agnes-ai.cn/v1',
  OPENAI_API_KEY: 'k-test',
}

const REAL_12 = [
  'agnes-2.5-pro-theta',
  'agnes-video-2.5-flash',
  'agnes-3.0-flash',
  'agnes-image-2.1-flash',
  'agnes-video-2.5',
  'agnes-image-2.0-flash',
  'agnes-3.1-pro',
  'agnes-3.0-pro',
  'agnes-video-3.0-preview',
  'agnes-2.5-pro',
  'agnes-image-2.5-flash',
  'agnes-sys1-1.0',
].map((id) => ({ id }))

describe('runOnboardLiveness（onboard /v1/models 上架门禁，2027-01-01）', () => {
  it('A3: 在售模型 agnes-3.0-flash → ok；灰度未开 agnes-3.1-flash / 已退役 agnes-2.5-flash → failed', async () => {
    const fetchImpl = fakeFetch(200, { data: REAL_12 })
    const ok = await runOnboardLiveness('agnes_hub', 'agnes-3.0-flash', ENV, fetchImpl)
    expect(ok.status).toBe('ok')
    expect(ok.httpStatus).toBe(200)
    expect(ok.detail).toContain('agnes-3.0-flash')

    const grey = await runOnboardLiveness('agnes_hub', 'agnes-3.1-flash', ENV, fetchImpl)
    expect(grey.status).toBe('failed')
    expect(grey.detail).toContain('禁止上架')

    const retired = await runOnboardLiveness('agnes_hub', 'agnes-2.5-flash', ENV, fetchImpl)
    expect(retired.status).toBe('failed')
  })

  it('A3: probeMode=none（zhipu）显式 skipped，绝不发 /models 请求', async () => {
    const fetchImpl = (async () => {
      throw new Error('must not fetch')
    }) as unknown as typeof fetch
    const res = await runOnboardLiveness('zhipu', 'cogvideox-flash', {}, fetchImpl)
    expect(res.status).toBe('skipped')
    expect(res.detail).toContain('probeMode=none')
  })

  it('A3: 402/403/404/网络异常一律 skipped（不可达 ≠ 幽灵，绝不阻断上架）', async () => {
    for (const status of [402, 403, 404, 500]) {
      const res = await runOnboardLiveness('agnes_hub', 'agnes-3.0-flash', ENV, fakeFetch(status, {}))
      expect(res.status).toBe('skipped')
    }
    const throwingFetch = (async () => {
      throw new Error('fetch failed')
    }) as unknown as typeof fetch
    expect((await runOnboardLiveness('agnes_hub', 'agnes-3.0-flash', ENV, throwingFetch)).status).toBe('skipped')
    expect((await runOnboardLiveness('agnes_hub', 'agnes-3.0-flash', { OPENAI_API_KEY: 'k' }, fakeFetch(200, { data: REAL_12 }))).status).toBe('skipped')
  })
})
