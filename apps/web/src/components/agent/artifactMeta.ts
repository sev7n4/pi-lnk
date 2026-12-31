/**
 * 产物卡元数据默认值（2026-12-31）：默认命名 / 默认标题 / 默认类型的唯一真源。
 *
 * 消费方：turnTimeline 建卡取值链、store 画布实况注册表与纠偏回填、旧产物输出解析、
 * 产物长条卡展示（AgentDeliveryLongCard）。
 *
 * 产品规则（与画布既有命名规则同源，零新造数）：
 * 1. 标题 = 显式节点名（`data.title` → `data.label`）→ prompt 摘要 → 类型名
 *    （图片 / 视频 / 音频 / 文本）；类型也无法判定时统一「产物」。**不再显示「未命名」**。
 * 2. 类型未知 ⇒ `'unknown'`（卡片渲染中立「产物」图标与副标题）。
 *    ⛔ 不得回落 `'image'`：那会让未知节点冒充图片（渲染 `<img src=mp4>` 必失败 ⇒ 图片图标）。
 * 3. 标题截断 20 字（与既有 add_node 暂存 / 产物卡口径一致）。
 */
import { NEO_NODE_META } from '@/components/canvas/neoNodeMeta'

export const UNKNOWN_ARTIFACT_NODE_TYPE = 'unknown'
export const ARTIFACT_TITLE_MAX_LEN = 20

const KNOWN_ARTIFACT_NODE_TYPES: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'text',
])

/** 类型默认名：复用画布 NEO_NODE_META 标签（图片/视频/音频/文本）；无法识别的类型统一「产物」。 */
export function defaultArtifactTitle(nodeType: string): string {
  if (!KNOWN_ARTIFACT_NODE_TYPES.has(nodeType)) return '产物'
  return NEO_NODE_META[nodeType]?.label ?? '产物'
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 从画布节点实况解析产物标题：显式名（title → label）→ prompt 摘要 → 类型名。 */
export function resolveArtifactNodeTitle(
  nodeType: string,
  data?: Record<string, unknown> | null,
): string {
  const explicit = trimmedText(data?.title) || trimmedText(data?.label)
  const source = explicit || trimmedText(data?.prompt)
  if (source) return source.slice(0, ARTIFACT_TITLE_MAX_LEN)
  return defaultArtifactTitle(nodeType)
}

/**
 * 标题是否只是兜底占位（空 / 历史「未命名」/ 类型默认名）⇒ 允许后续事件用真实标题覆盖。
 * 与 `upsertArtifact` 的「占位标题可升级」判据同源。
 */
export function isPlaceholderArtifactTitle(
  title: string | undefined | null,
  nodeType: string,
): boolean {
  const t = trimmedText(title)
  return !t || t === '未命名' || t === defaultArtifactTitle(nodeType)
}
