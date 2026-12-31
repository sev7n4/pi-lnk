import { describe, expect, it, vi } from 'vitest'
import {
  fetchVirtualTextContent,
  isVirtualAssetNodeId,
  virtualAssetNodeIdOf,
  VIRTUAL_TEXT_MAX_BYTES,
} from './webContentVirtualNode'

/** 方案 B 虚拟节点工具（spec 2027-01-01-web-content-fetch-trending-design.md §5.3）：前缀判定 + 文本拉取上限。 */
function mockRes(
  body: string | Uint8Array,
  opts: { ok?: boolean; contentLength?: string } = {},
): { res: Response; arrayBufferCalls: () => number } {
  let calls = 0
  const bytes =
    typeof body === 'string' ? new TextEncoder().encode(body) : body
  const res = {
    ok: opts.ok ?? true,
    headers: {
      get: (name: string) =>
        name.toLowerCase() === 'content-length' ? opts.contentLength ?? null : null,
    },
    arrayBuffer: async () => {
      calls += 1
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  } as unknown as Response
  return { res, arrayBufferCalls: () => calls }
}

describe('虚拟节点 id 前缀判定', () => {
  it('virtualAssetNodeIdOf 生成 asset: 前缀；isVirtualAssetNodeId 只认真实画布节点 id 之外的前缀', () => {
    expect(virtualAssetNodeIdOf('ast-1')).toBe('asset:ast-1')
    expect(isVirtualAssetNodeId('asset:ast-1')).toBe(true)
    expect(isVirtualAssetNodeId('node-1')).toBe(false)
    expect(isVirtualAssetNodeId(undefined)).toBe(false)
    expect(isVirtualAssetNodeId('')).toBe(false)
  })
})

describe('fetchVirtualTextContent — ≤1MB 文本拉取', () => {
  it('2xx 且未超限 ⇒ 返回文本', async () => {
    const { res } = mockRes('# 书名\n正文')
    const fetchImpl = vi.fn().mockResolvedValue(res)
    await expect(fetchVirtualTextContent('https://cdn.example.com/a.md', fetchImpl as never))
      .resolves.toBe('# 书名\n正文')
    expect(fetchImpl).toHaveBeenCalledWith('https://cdn.example.com/a.md')
  })

  it('空 url ⇒ null 且不发起请求', async () => {
    const fetchImpl = vi.fn()
    await expect(fetchVirtualTextContent('   ', fetchImpl as never)).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('非 2xx ⇒ null（调用方退回新标签打开 url）', async () => {
    const { res } = mockRes('nope', { ok: false })
    await expect(
      fetchVirtualTextContent('https://cdn/a.md', vi.fn().mockResolvedValue(res) as never),
    ).resolves.toBeNull()
  })

  it('content-length 超 1MB ⇒ null 且不读取 body', async () => {
    const { res, arrayBufferCalls } = mockRes('x', { contentLength: String(VIRTUAL_TEXT_MAX_BYTES + 1) })
    await expect(
      fetchVirtualTextContent('https://cdn/a.md', vi.fn().mockResolvedValue(res) as never),
    ).resolves.toBeNull()
    expect(arrayBufferCalls()).toBe(0)
  })

  it('无 content-length 但实际字节超 1MB ⇒ null', async () => {
    const big = new Uint8Array(VIRTUAL_TEXT_MAX_BYTES + 1).fill(0x61)
    const { res } = mockRes(big)
    await expect(
      fetchVirtualTextContent('https://cdn/a.md', vi.fn().mockResolvedValue(res) as never),
    ).resolves.toBeNull()
  })

  it('请求抛错 ⇒ null（不向上抛）', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('network down'))
    await expect(fetchVirtualTextContent('https://cdn/a.md', fetchImpl as never)).resolves.toBeNull()
  })
})
