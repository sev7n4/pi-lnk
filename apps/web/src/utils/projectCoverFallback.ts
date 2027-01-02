import { isImageCoverUrl } from '@lnkpi/shared'
import type { ProjectCard } from '@/composables/useProjectWorkspace'

/**
 * 创作首页行卡封面三态解析（规格 v2 §6.2，Task 5）。
 *
 * ⚠️ 兜底走组件层 `CanvasCoverFallback`（画布墨点纸纹语言）——**不做**首字符块：
 *    home-profile-p3 守卫裁定「紫底首字母 = 头像位语言」禁用于画布封面。
 * ⚠️ `coverNodeId` 不是封面字段：它的职责是 open 时的 focusNode 深链
 *    （CanvasPage 经 route.query.focusNode 消费），此处不参与渲染判定。
 *
 * 2027-01-01：URL 可渲染性判定复用 `@lnkpi/shared` 的 `isImageCoverUrl`，
 * 与服务端 `readCover` 同口径（排除 blob: / data:video / 音视频扩展名）。
 */
export type ProjectCover =
  | { type: 'image'; value: string }
  | { type: 'fallback' }

export function projectCoverFallback(p: Pick<ProjectCard, 'coverUrl'>): ProjectCover {
  const url = (p.coverUrl ?? '').trim()
  if (!isImageCoverUrl(url)) return { type: 'fallback' }
  return { type: 'image', value: url }
}
