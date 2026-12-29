/**
 * 新建节点/显式定位的视口聚焦兜底（2026-12-29）。
 *
 * 根因：@vue-flow/core 1.48.2 的 fitView 只把 `dimensions.width && dimensions.height`
 * 非零的节点纳入 nodesToFit；新建节点在 `nextTick()` 窗口内仍由 ResizeObserver 异步测量，
 * 因此 fitView 静默返回 false（不抛错、不告警），而调用方仍触发 locateFlash ⇒
 * 「说已定位、视口却没动」的假信号。
 *
 * 本着「接线优先于新建」：兜底直接复用上游公开 `getTransformForBounds`（与 fitView 同一套数学）
 * 与本项目既有 `getNodeSize`（与 computeNewNodePosition 同一尺寸真源），不新增视口引擎/字段、
 * 不轮询 nodesInitialized（它要求全画布节点均测量完成，任一存量零尺寸节点即永不就绪）。
 */
import { getTransformForBounds } from '@vue-flow/core'
import { VIEWPORT_ZOOM_MAX, VIEWPORT_ZOOM_MIN, type CanvasViewport } from '@lnkpi/shared'
import { getNodeSize, type FlowNode } from '@/composables/useCanvasGrouping'

export interface FocusViewSize {
  width: number
  height: number
}

export interface FocusViewportOptions {
  padding?: number
  minZoom?: number
  maxZoom?: number
}

export interface FocusFlowSink {
  fitView?: (options: {
    nodes: string[]
    padding?: number
    duration?: number
    maxZoom?: number
  }) => Promise<boolean | void> | boolean | void
  setViewport?: (
    viewport: CanvasViewport,
    options?: { duration?: number },
  ) => Promise<boolean | void> | boolean | void
}

export interface FocusNodesOptions extends FocusViewportOptions {
  duration?: number
}

/**
 * 按目标节点位置 + 确定性类型尺寸算包围盒，再交给 vue-flow 官方 getTransformForBounds。
 * 返回 null 表示无有效目标或画布尺寸为 0（调用方不得触发定位闪烁）。
 */
export function computeFocusViewport(
  nodes: readonly FlowNode[],
  viewSize: FocusViewSize,
  options: FocusViewportOptions = {},
): CanvasViewport | null {
  if (!nodes.length || !(viewSize.width > 0) || !(viewSize.height > 0)) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    const pos = node.position
    if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.y)) continue
    // getNodeSize 用 `dimensions.width ?? fallback`，对新建节点的 0 尺寸会原样返回 0；
    // 零/负尺寸视为「尚未测量」，回退同一张 NODE_SIZES 类型尺寸表。
    const measured = getNodeSize(node)
    const { w, h } = measured.w > 0 && measured.h > 0
      ? measured
      : getNodeSize({ ...node, dimensions: undefined })
    minX = Math.min(minX, pos.x)
    minY = Math.min(minY, pos.y)
    maxX = Math.max(maxX, pos.x + w)
    maxY = Math.max(maxY, pos.y + h)
  }
  if (!Number.isFinite(minX)) return null
  return getTransformForBounds(
    { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) },
    viewSize.width,
    viewSize.height,
    options.minZoom ?? VIEWPORT_ZOOM_MIN,
    options.maxZoom ?? VIEWPORT_ZOOM_MAX,
    options.padding ?? 0.45,
  )
}

/**
 * 聚焦一组节点：fitView 正常路径逐字节保持旧行为；
 * 仅当它静默失败（返回 falsy）时用确定性尺寸兜底 setViewport。
 * @returns 是否真的改变了视口（false ⇒ 调用方不得触发定位闪烁）
 */
export async function focusNodesInViewport(
  flow: FocusFlowSink | null | undefined,
  allNodes: readonly FlowNode[],
  ids: readonly string[],
  viewSize: FocusViewSize,
  options: FocusNodesOptions = {},
): Promise<boolean> {
  if (!flow || !ids.length) return false
  const fitted = await flow.fitView?.({
    nodes: [...ids],
    padding: options.padding,
    duration: options.duration,
    maxZoom: options.maxZoom,
  })
  if (fitted) return true
  const targets = allNodes.filter((n) => ids.includes(n.id))
  const viewport = computeFocusViewport(targets, viewSize, {
    padding: options.padding,
    minZoom: options.minZoom,
    maxZoom: options.maxZoom,
  })
  if (!viewport) return false
  await flow.setViewport?.(viewport, { duration: options.duration })
  return true
}
