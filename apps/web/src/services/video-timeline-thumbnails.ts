import { api } from './api'

export interface VideoThumbnailStripResponse {
  url: string
  tileCount: number
  tileWidthPx: number
  tileHeightPx: number
  fromSec: number
  toSec: number
}

export interface VideoThumbnailStripRequest {
  sessionId: string
  /** 画布上 type==='video' 的节点 id；不接受裸 URL（服务端从画布节点取 url）。 */
  nodeId: string
  sourceInSec: number
  sourceOutSec: number
  count: number
}

/**
 * 片段缩略图条（派生预览物，非权威资产）。
 * 任何失败（能力位关 503 / 400 / 网络）都返回 null ⇒ 调用方退回色块，不抛错不阻塞编辑。
 */
export async function fetchVideoThumbnailStrip(
  input: VideoThumbnailStripRequest,
): Promise<VideoThumbnailStripResponse | null> {
  if (!input.sessionId || !input.nodeId) return null
  try {
    const post = await api.post('/video-timeline/thumbnails', input)
    const body = post.data as Partial<VideoThumbnailStripResponse>
    if (!body?.url) return null
    return body as VideoThumbnailStripResponse
  } catch {
    return null
  }
}
