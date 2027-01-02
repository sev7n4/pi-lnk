/**
 * 画布封面抽取（服务端共用）。
 *
 * 2026-10-25 从 `canvas.service.ts` 抽出：列表接口（`GET /agent/canvas/list` 与
 * `GET /api/sessions`）都要「只回卡片元数据 + 封面 URL，不回整份 canvasData」——
 * 两侧必须同一套抽取口径，否则同一项目在抽屉里和主页卡片上会显示不同封面。
 *
 * ⭐ 为什么必须服务端算封面：全量返回 canvasData 时 165 个项目可达 2.3MB、
 * `/api/sessions` 实测 589KB。几百 KB 的传输中途若链路静默死亡（代理 / NAT 残留），
 * TCP 连接既不完成也不报错，Chrome 对单 host 的 6 条 HTTP/1.1 连接被这类僵尸占满
 * ⇒ 后续一切请求排队饿死（项目抽屉「项目加载中」转不完，2026-10-25 取证）。
 *
 * 2027-01-01 升级为四层严格优先级（spec 2027-01-01-project-title-and-cover-design §6.2）：
 *   0. 用户置顶 `pinnedCoverNodeId`（指针，失效自动降级）
 *   1. 最近成功视频的首帧（`video.data.coverUrl` / `frameCapture.sourceNodeId` 抽帧 image）
 *   2. 最近成功图片（`data.url` / `data.coverUrl`，排除音视频/音频）
 *   3. null（前端渲染平台默认图 + 项目名角标）
 */
import { isImageCoverUrl } from '@lnkpi/shared'

/** A3 回访作品带：从 canvasData 里挑出的「最近生成的产物」 */
export interface CanvasCover {
  /** 产物图 URL；无产物时 null（前端用平台默认图） */
  coverUrl: string | null
  /** 该产物节点 id（前端据此跨项目定位到那张图） */
  coverNodeId: string | null
}

type CanvasNodeLike = {
  id?: unknown
  type?: unknown
  data?: Record<string, unknown> | null
}

interface Candidate {
  url: string
  nodeId: string
  time: number
  index: number
}

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|avi|mkv)(?:[?#]|$)/i

function firstImageUrl(data: Record<string, unknown>): string | null {
  for (const raw of [data.url, data.coverUrl]) {
    const url = typeof raw === 'string' ? raw.trim() : ''
    if (isImageCoverUrl(url)) return url
  }
  return null
}

function latest(candidates: Candidate[]): CanvasCover | null {
  if (!candidates.length) return null
  let best = candidates[0]!
  for (const c of candidates.slice(1)) {
    if (c.time > best.time || (c.time === best.time && c.index > best.index)) best = c
  }
  return { coverUrl: best.url, coverNodeId: best.nodeId }
}

function nodeTime(data: Record<string, unknown>, index: number): number {
  const rawTime = data.generationStartedAt ?? data.createdAt
  const parsed = typeof rawTime === 'string' ? Date.parse(rawTime) : NaN
  return Number.isNaN(parsed) ? index : parsed
}

/**
 * 优先级抽取；任何异常（canvasData 为 null / 非法 JSON / 结构异常）一律降级为
 * 「无封面」，**绝不抛错** —— 列表接口因单个脏数据 500 是不可接受的。
 */
export function readCover(
  canvasData: string | null | undefined,
  pinnedCoverNodeId?: string | null,
): CanvasCover {
  if (!canvasData) return { coverUrl: null, coverNodeId: null }
  try {
    const parsed = JSON.parse(canvasData) as { nodes?: unknown }
    if (!Array.isArray(parsed?.nodes)) return { coverUrl: null, coverNodeId: null }
    const valid: Array<{ node: CanvasNodeLike; data: Record<string, unknown>; index: number; time: number }> = []
    parsed.nodes.forEach((raw, index) => {
      const node = raw as CanvasNodeLike
      if (!node || typeof node !== 'object') return
      const data = node.data
      if (!data || typeof data !== 'object') return
      if (data.status !== 'completed') return
      const nodeId = typeof node.id === 'string' ? node.id : ''
      if (!nodeId) return
      valid.push({ node, data, index, time: nodeTime(data, index) })
    })

    // 第 0 层：用户置顶（指针）
    const pinned = (pinnedCoverNodeId ?? '').trim()
    if (pinned) {
      const hit = valid.find((v) => v.node.id === pinned)
      const url = hit ? firstImageUrl(hit.data) : null
      if (url) return { coverUrl: url, coverNodeId: pinned }
    }

    // 第 1 层：最近成功视频的首帧
    const firstFrame: Candidate[] = []
    for (const v of valid) {
      const nodeId = v.node.id as string
      const videoUrl = typeof v.data.url === 'string' ? v.data.url.trim() : ''
      const isVideo = v.node.type === 'video' || VIDEO_EXT_RE.test(videoUrl)
      if (isVideo) {
        const cover = typeof v.data.coverUrl === 'string' ? v.data.coverUrl.trim() : ''
        if (isImageCoverUrl(cover)) {
          firstFrame.push({ url: cover, nodeId, time: v.time, index: v.index })
        }
      }
      const fc = v.data.frameCapture
      if (
        fc &&
        typeof fc === 'object' &&
        typeof (fc as Record<string, unknown>).sourceNodeId === 'string' &&
        (fc as Record<string, unknown>).sourceNodeId
      ) {
        const url = firstImageUrl(v.data)
        if (url) firstFrame.push({ url, nodeId, time: v.time, index: v.index })
      }
    }
    const frameHit = latest(firstFrame)
    if (frameHit) return frameHit

    // 第 2 层：最近成功图片（音视频/音频 URL 已由 isImageCoverUrl 排除）
    const images: Candidate[] = []
    for (const v of valid) {
      const url = firstImageUrl(v.data)
      if (url) images.push({ url, nodeId: v.node.id as string, time: v.time, index: v.index })
    }
    const imageHit = latest(images)
    if (imageHit) return imageHit

    // 第 3 层：平台默认图（前端渲染）
    return { coverUrl: null, coverNodeId: null }
  } catch {
    return { coverUrl: null, coverNodeId: null }
  }
}
