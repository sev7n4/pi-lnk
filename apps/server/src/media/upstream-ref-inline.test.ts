import { mkdir, writeFile, rm } from 'fs/promises'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockHttpGet } = vi.hoisted(() => ({ mockHttpGet: vi.fn() }))
vi.mock('../libs/http/client', () => ({ httpGet: mockHttpGet }))

const uploadsRoot = join(process.cwd(), 'uploads')
const EXTERNAL_URL =
  'https://hima.auto/dam/hima-site/cn/zunjie/v800/images/hero/huawei-zunjie-v800-kv.jpg'

function pngResponse(body = Buffer.from('fake-external-png')): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'image/png', 'content-length': String(body.length) },
  })
}

describe('inlineUpstreamReferenceImages', () => {
  let inlineUpstreamReferenceImages: typeof import('./upstream-ref-inline').inlineUpstreamReferenceImages

  beforeEach(async () => {
    vi.resetModules()
    mockHttpGet.mockReset()
    const mod = await import('./upstream-ref-inline')
    inlineUpstreamReferenceImages = mod.inlineUpstreamReferenceImages
    await mkdir(join(uploadsRoot, 'u-test'), { recursive: true })
    await writeFile(join(uploadsRoot, 'u-test', 'ref.png'), Buffer.from('fake-png'))
  })

  afterEach(async () => {
    await rm(join(uploadsRoot, 'u-test'), { recursive: true, force: true })
  })

  it('inlines lnkpi upload URL to data URL (existing path)', async () => {
    const [out] = await inlineUpstreamReferenceImages([
      'http://119.29.173.89:8888/api/uploads/u-test/ref.png',
    ])
    expect(out).toMatch(/^data:image\/png;base64,/)
  })

  it('passes through platform output URLs unchanged without fetching', async () => {
    const url = 'https://platform-outputs.agnes-ai.space/out.png'
    const [out] = await inlineUpstreamReferenceImages([url])
    expect(out).toBe(url)
    expect(mockHttpGet).not.toHaveBeenCalled()
  })

  it('downloads a third-party https ref and inlines it as data URL (2026-12-31)', async () => {
    mockHttpGet.mockResolvedValue(pngResponse())
    const [out] = await inlineUpstreamReferenceImages([EXTERNAL_URL])
    expect(out).toMatch(/^data:image\/png;base64,/)
    expect(Buffer.from(out.split(',')[1] ?? '', 'base64').toString()).toBe('fake-external-png')
    expect(mockHttpGet).toHaveBeenCalledTimes(1)
    expect(mockHttpGet.mock.calls[0][0]).toBe(EXTERNAL_URL)
    expect(mockHttpGet.mock.calls[0][1]).toMatchObject({ timeoutMs: 10_000 })
  })

  it('fail-open: external download throws → returns original URL (old behavior)', async () => {
    mockHttpGet.mockRejectedValue(new Error('fetch failed'))
    const [out] = await inlineUpstreamReferenceImages([EXTERNAL_URL])
    expect(out).toBe(EXTERNAL_URL)
  })

  it('fail-open: external download non-2xx → returns original URL', async () => {
    mockHttpGet.mockResolvedValue(new Response('nope', { status: 404 }))
    const [out] = await inlineUpstreamReferenceImages([EXTERNAL_URL])
    expect(out).toBe(EXTERNAL_URL)
  })

  it('fail-open: external http:// ref is rejected by outbound check and passed through without fetch', async () => {
    const url = 'http://cdn.example.com/ref.png'
    const [out] = await inlineUpstreamReferenceImages([url])
    expect(out).toBe(url)
    expect(mockHttpGet).not.toHaveBeenCalled()
  })

  it('fail-open: declared content-length over 15MB → returns original URL', async () => {
    const big = new Response(Buffer.from('x'), {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': String(20 * 1024 * 1024) },
    })
    mockHttpGet.mockResolvedValue(big)
    const [out] = await inlineUpstreamReferenceImages([EXTERNAL_URL])
    expect(out).toBe(EXTERNAL_URL)
  })

  it('uploads read failure still throws (uploads can never be fetched by upstream)', async () => {
    await expect(
      inlineUpstreamReferenceImages(['http://119.29.173.89:8888/api/uploads/u-test/missing.png']),
    ).rejects.toThrow(/读取本地上传参考图失败/)
  })

  it('non-standard port refs keep old path (fetch directly, throw on failure)', async () => {
    mockHttpGet.mockRejectedValue(new Error('fetch failed'))
    await expect(
      inlineUpstreamReferenceImages(['http://119.29.173.89:8888/other.png']),
    ).rejects.toThrow(/fetch failed/)
  })
})
