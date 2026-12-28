/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest'
import { computeFocusViewport, focusNodesInViewport, type FocusFlowSink } from './useCanvasNodeFocus'
import type { FlowNode } from './useCanvasGrouping'
import type { CanvasViewport } from '@lnkpi/shared'

const view = { width: 1200, height: 800 }

function node(id: string, type: string, x: number, y: number, dims?: { width: number; height: number }): FlowNode {
  return {
    id,
    type,
    position: { x, y },
    dimensions: dims ?? { width: 0, height: 0 },
    data: {},
  } as unknown as FlowNode
}

describe('新建节点聚焦兜底：fitView 静默失败时确定性 setViewport', () => {
  it('B-1：fitView 返回 false 时调 setViewport，视口把目标节点中心带到画布中心', async () => {
    const n = node('new-1', 'image', 900, 500) // 确定性尺寸 280×280，中心 (1040, 640)
    const setViewport = vi.fn(async (_vp: CanvasViewport, _opts?: { duration?: number }) => true)
    const flow: FocusFlowSink = { fitView: vi.fn(async () => false), setViewport }

    const ok = await focusNodesInViewport(flow, [n], ['new-1'], view, { padding: 0.45, duration: 320, maxZoom: 1.05 })

    expect(ok).toBe(true)
    expect(setViewport).toHaveBeenCalledTimes(1)
    const [vp, opts] = setViewport.mock.calls[0]
    expect(opts).toEqual({ duration: 320 })
    // 节点中心在屏幕上的位置 = position * zoom + vp.x / y，应等于画布中心
    expect(1040 * vp.zoom + vp.x).toBeCloseTo(view.width / 2, 5)
    expect(640 * vp.zoom + vp.y).toBeCloseTo(view.height / 2, 5)
    expect(vp.zoom).toBeLessThanOrEqual(1.05)
  })

  it('B-2：文本/图片/视频/音频四类节点均用 getNodeSize 确定性尺寸，不用 0 尺寸', () => {
    const cases = [
      { type: 'text', w: 280, h: 160 },
      { type: 'image', w: 280, h: 280 },
      { type: 'video', w: 320, h: 320 },
      { type: 'audio', w: 280, h: 140 },
    ]
    for (const c of cases) {
      const vp = computeFocusViewport([node(c.type, c.type, 400, 300)], view, { padding: 0.45, maxZoom: 1.05 })
      expect(vp).not.toBeNull()
      // 与「按确定性尺寸算出的包围盒」交给官方 getTransformForBounds 完全一致
      const expected = computeFocusViewport(
        [node(c.type, c.type, 400, 300, { width: c.w, height: c.h })],
        view,
        { padding: 0.45, maxZoom: 1.05 },
      )
      expect(vp).toEqual(expected)
    }
  })

  it('B-3：fitView 返回 true 时不再调用 setViewport（正常路径零回归）', async () => {
    const setViewport = vi.fn(async () => true)
    const flow: FocusFlowSink = { fitView: vi.fn(async () => true), setViewport }
    const ok = await focusNodesInViewport(flow, [node('n1', 'text', 10, 20)], ['n1'], view)
    expect(ok).toBe(true)
    expect(setViewport).not.toHaveBeenCalled()
  })

  it('画布尺寸为 0 或目标不存在 ⇒ 返回 false，不触发定位闪烁', async () => {
    const setViewport = vi.fn(async () => true)
    const flow: FocusFlowSink = { fitView: vi.fn(async () => false), setViewport }
    expect(await focusNodesInViewport(flow, [node('n1', 'text', 10, 20)], ['n1'], { width: 0, height: 0 })).toBe(false)
    expect(await focusNodesInViewport(flow, [node('n1', 'text', 10, 20)], ['missing'], view)).toBe(false)
    expect(setViewport).not.toHaveBeenCalled()
  })

  it('多节点聚焦：包围盒覆盖全部目标节点', async () => {
    const nodes = [node('a', 'text', 100, 100), node('b', 'video', 600, 400)]
    const vp = computeFocusViewport(nodes, view, { padding: 0.45, maxZoom: 1.05 })
    expect(vp).not.toBeNull()
    const expected = computeFocusViewport(
      [node('a', 'text', 100, 100, { width: 280, height: 160 }), node('b', 'video', 600, 400, { width: 320, height: 320 })],
      view,
      { padding: 0.45, maxZoom: 1.05 },
    )
    expect(vp).toEqual(expected)
  })
})
