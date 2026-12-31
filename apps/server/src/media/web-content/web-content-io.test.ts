import { describe, expect, it, vi } from 'vitest'
import { assertOutboundHttpUrl, fetchText } from './web-content-io'
import { WebContentError } from './web-content.types'

/** 出网原语判据（规格 §8.3）：仅 https、拒私网回环、响应体字节上限 fail-closed。 */
describe('web-content-io', () => {
  it('assertOutboundHttpUrl：拒绝 http 明文协议（invalid_url）', () => {
    expect(() => assertOutboundHttpUrl('http://example.com/a')).toThrowError(WebContentError)
    try {
      assertOutboundHttpUrl('http://example.com/a')
    } catch (err) {
      expect((err as WebContentError).code).toBe('invalid_url')
    }
  })

  it('assertOutboundHttpUrl：拒绝私网/回环地址（invalid_url）', () => {
    for (const url of [
      'https://127.0.0.1/a',
      'https://localhost/a',
      'https://192.168.1.10/a',
      'https://10.0.0.1/a',
      'https://169.254.169.254/latest/meta-data',
    ]) {
      try {
        assertOutboundHttpUrl(url)
        throw new Error(`should reject ${url}`)
      } catch (err) {
        expect(err).toBeInstanceOf(WebContentError)
        expect((err as WebContentError).code).toBe('invalid_url')
      }
    }
  })

  it('assertOutboundHttpUrl：接受公网 https 链接', () => {
    expect(assertOutboundHttpUrl('https://example.com/article').hostname).toBe('example.com')
  })

  it('fetchText：响应体超过 maxBytes 时 fail-closed 抛 too_large', async () => {
    const fetchImpl = vi.fn(async () => {
      return new Response('x'.repeat(2048), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    }) as unknown as typeof fetch
    await expect(
      fetchText('https://example.com/big', { fetchImpl, maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'too_large' })
  })

  it('fetchText：HTTP 412 通过 codeOnHttpError 映射为 needs_login', async () => {
    const fetchImpl = vi.fn(async () => new Response('blocked', { status: 412 })) as unknown as typeof fetch
    await expect(
      fetchText('https://example.com/x', {
        fetchImpl,
        codeOnHttpError: (status) => (status === 412 ? { code: 'needs_login', message: '风控' } : null),
      }),
    ).rejects.toMatchObject({ code: 'needs_login' })
  })

  it('fetchText：正常返回文本、content-type 与 finalUrl', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    ) as unknown as typeof fetch
    const res = await fetchText('https://example.com/a', { fetchImpl })
    expect(res.status).toBe(200)
    expect(res.text).toContain('ok')
    expect(res.contentType).toContain('text/html')
    expect(res.finalUrl).toContain('example.com')
  })
})
