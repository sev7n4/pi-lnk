/**
 * 网页抓取产物「虚拟节点」工具（方案 B，spec 2027-01-01-web-content-fetch-trending-design.md §5.3）。
 *
 * 抓取产物未加入画布（或画布节点已删）时没有画布节点本体 ⇒ 产物清单用虚拟节点
 * `{ id: 'asset:<assetId>', type: mediaKind, data: { url, title } }` 走既有查看器只读预览。
 * 虚拟节点 id 带 `asset:` 前缀，所有画布写路径（内容保存 / 编辑 / 菜单动作）必须按它 fail-closed。
 */

export const VIRTUAL_ASSET_NODE_PREFIX = 'asset:'
/** 文本类虚拟节点打开前拉取正文的字节上限（规格 §5.3：≤1MB，超限退回新标签打开）。 */
export const VIRTUAL_TEXT_MAX_BYTES = 1024 * 1024

export function virtualAssetNodeIdOf(assetId: string): string {
  return `${VIRTUAL_ASSET_NODE_PREFIX}${assetId}`
}

export function isVirtualAssetNodeId(nodeId: unknown): boolean {
  return typeof nodeId === 'string' && nodeId.startsWith(VIRTUAL_ASSET_NODE_PREFIX)
}

/**
 * 拉取文本类虚拟节点的正文（≤1MB）。超限 / 非 2xx / 网络异常一律返回 null，
 * 由调用方退回「新标签打开原 url」（不打开空白阅读器、不写画布）。
 */
export async function fetchVirtualTextContent(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const raw = typeof url === 'string' ? url.trim() : ''
  if (!raw) return null
  try {
    const res = await fetchImpl(raw)
    if (!res || !res.ok) return null
    const lenHeader = res.headers?.get?.('content-length')
    if (lenHeader && Number(lenHeader) > VIRTUAL_TEXT_MAX_BYTES) return null
    const buf = await res.arrayBuffer()
    if (buf.byteLength > VIRTUAL_TEXT_MAX_BYTES) return null
    return new TextDecoder().decode(buf)
  } catch {
    return null
  }
}
