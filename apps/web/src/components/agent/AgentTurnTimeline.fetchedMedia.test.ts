import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import {
  CANVAS_NODE_ADD_AGENT_KEY,
  MOBILE_NODE_OPEN_EDITOR_KEY,
  MOBILE_NODE_OPEN_VIEWER_KEY,
} from '@/composables/canvasNodeActions'
import type { TimelinePart } from './turnTimeline'

/**
 * 方案 B 接线判据（spec 2027-01-01-web-content-fetch-trending-design.md §5.3 / §9 / §10.1）：
 * 抓取产物条目打开走「在册节点 / 虚拟节点只读预览」同一注入查看器；
 * 无 nodeId 条目隐藏编辑/引用/定位（fail-closed）；与 artifact 同 nodeId 只渲染一张卡。
 */
const fetched = (
  over: Partial<Extract<TimelinePart, { kind: 'fetched_media' }>> = {},
): TimelinePart =>
  ({
    kind: 'fetched_media',
    id: `fetched-media:${over.assetId ?? 'ast-1'}`,
    assetId: 'ast-1',
    mediaKind: 'video',
    title: '三体解说 · 第 1 集',
    url: 'https://cdn.example.com/assets/ast-1.mp4',
    platform: 'bilibili',
    durationSec: 321,
    status: 'done',
    ...over,
  }) as TimelinePart

const artifact = (over: Partial<Extract<TimelinePart, { kind: 'artifact' }>> = {}): TimelinePart =>
  ({
    kind: 'artifact',
    id: `a-${over.nodeId ?? 'n1'}`,
    nodeId: over.nodeId ?? 'n1',
    nodeType: over.nodeType ?? 'image',
    title: over.title ?? '生成图',
    status: 'done',
    ...over,
  }) as TimelinePart

function mountTimeline(opts: {
  parts: TimelinePart[]
  viewer?: ReturnType<typeof vi.fn>
  editor?: ReturnType<typeof vi.fn>
  addToAgent?: ReturnType<typeof vi.fn>
  canvasNodes?: unknown[] | null
} = { parts: [] }) {
  const provide: Record<symbol, unknown> = {}
  if (opts.viewer) provide[MOBILE_NODE_OPEN_VIEWER_KEY as symbol] = opts.viewer
  if (opts.editor) provide[MOBILE_NODE_OPEN_EDITOR_KEY as symbol] = opts.editor
  if (opts.addToAgent) provide[CANVAS_NODE_ADD_AGENT_KEY as symbol] = opts.addToAgent
  return mount(AgentTurnTimeline, {
    props: {
      parts: opts.parts,
      canvasNodes: (opts.canvasNodes ?? null) as never,
    },
    global: { provide },
    attachTo: document.body,
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('AgentTurnTimeline — 抓取产物虚拟节点打开与动作闸', () => {
  it('无 nodeId 的抓取产物：单击 ⇒ 注入查看器收到虚拟节点 asset:<assetId>，无 focusNode', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({
      parts: [fetched()],
      viewer,
      canvasNodes: [],
      editor: vi.fn(),
      addToAgent: vi.fn(),
    })
    const card = w.find('[data-test="delivery-tile-asset:ast-1"]')
    expect(card.exists()).toBe(true)
    await card.trigger('click')
    expect(viewer).toHaveBeenCalledTimes(1)
    expect(viewer).toHaveBeenCalledWith({
      id: 'asset:ast-1',
      type: 'video',
      data: { url: 'https://cdn.example.com/assets/ast-1.mp4', title: '三体解说 · 第 1 集' },
    })
    expect(w.emitted('focusNode')).toBeUndefined()
    // 无 nodeId ⇒ 隐藏编辑 / 加引用 / 定位
    expect(w.find('[data-test="delivery-edit-asset:ast-1"]').exists()).toBe(false)
    expect(w.find('[data-test="delivery-add-asset:ast-1"]').exists()).toBe(false)
    expect(w.find('[data-test="delivery-locate-asset:ast-1"]').exists()).toBe(false)
    w.unmount()
  })

  it('无 nodeId 且无 viewer（预览页）：单击 ⇒ 新标签打开平台托管 url，不调用 focusNode', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const w = mountTimeline({ parts: [fetched()], canvasNodes: [] })
    await w.find('[data-test="delivery-tile-asset:ast-1"]').trigger('click')
    expect(openSpy).toHaveBeenCalledWith('https://cdn.example.com/assets/ast-1.mp4', '_blank', 'noopener')
    expect(w.emitted('focusNode')).toBeUndefined()
    w.unmount()
  })

  it('nodeId 命中在册画布节点 ⇒ 既有路径（真实节点本体），编辑按钮走 initialEdit', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({
      parts: [fetched({ assetId: 'ast-2', nodeId: 'n-text', mediaKind: 'text', url: 'https://cdn/2.md', title: '某小说' })],
      viewer,
      canvasNodes: [{ id: 'n-text', type: 'text', data: { content: '正文', format: 'markdown' } }],
    })
    await w.find('[data-test="delivery-tile-n-text"]').trigger('click')
    expect(viewer).toHaveBeenLastCalledWith({
      id: 'n-text',
      type: 'text',
      data: { content: '正文', format: 'markdown' },
    })
    await w.find('[data-test="delivery-edit-n-text"]').trigger('click')
    expect(viewer).toHaveBeenLastCalledWith({
      id: 'n-text',
      type: 'text',
      data: { content: '正文', format: 'markdown' },
      initialEdit: true,
    })
    // 有 nodeId ⇒ 定位/引用按钮在（判别式对照）
    expect(w.find('[data-test="delivery-locate-n-text"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-add-n-text"]').exists()).toBe(true)
    w.unmount()
  })

  it('⭐ nodeId 存在但节点已删（不在 canvasNodes）⇒ 仍保留条目并降级虚拟节点预览', async () => {
    const viewer = vi.fn()
    const w = mountTimeline({
      parts: [
        fetched({
          assetId: 'ast-3',
          nodeId: 'n-gone',
          url: 'https://cdn.example.com/assets/ast-3.mp4',
          title: '已删节点的抓取视频',
        }),
      ],
      viewer,
      canvasNodes: [],
    })
    const card = w.find('[data-test="delivery-tile-n-gone"]')
    expect(card.exists()).toBe(true)
    await card.trigger('click')
    expect(viewer).toHaveBeenCalledWith({
      id: 'asset:ast-3',
      type: 'video',
      data: { url: 'https://cdn.example.com/assets/ast-3.mp4', title: '已删节点的抓取视频' },
    })
    w.unmount()
  })

  it('⭐ 同 nodeId 的 artifact 与 fetched ⇒ 只渲染一张卡（artifact 优先）', async () => {
    const w = mountTimeline({
      parts: [
        artifact({ nodeId: 'n1', nodeType: 'video', title: '画布生成的视频' }),
        fetched({ assetId: 'ast-1', nodeId: 'n1', title: '抓取的视频' }),
      ],
      canvasNodes: [{ id: 'n1', type: 'video', data: { url: 'https://cdn/g.mp4' } }],
    })
    const tiles = w.findAll('[data-test^="delivery-tile-"]')
    expect(tiles.map((t) => t.attributes('data-test'))).toEqual(['delivery-tile-n1'])
    expect(tiles[0].find('[data-testid="delivery-tile-name"]').text()).toBe('画布生成的视频')
    w.unmount()
  })

  it('虚拟节点的卡片副标题/角标取回执字段（无节点本体也不造数）', async () => {
    const w = mountTimeline({
      parts: [
        fetched({
          assetId: 'ast-5',
          mediaKind: 'text',
          title: '番茄小说 · 某书',
          url: 'https://cdn/5.md',
          platform: 'fanqie',
          charCount: 4321,
          chapterCount: 1,
        }),
      ],
      canvasNodes: [],
    })
    const card = w.find('[data-test="delivery-tile-asset:ast-5"]')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('共 4321 字')
    expect(card.find('[data-testid="delivery-tile-platform"]').text()).toBe('番茄')
    w.unmount()
  })

  it('fetched 项的缩略图地址来自 part.url（artifact 无对应 part 时不裂图）', async () => {
    const w = mountTimeline({
      parts: [fetched({ assetId: 'ast-6', mediaKind: 'image', url: 'https://cdn/6.png', title: '抓取的图片' })],
      canvasNodes: [],
    })
    const thumb = w.find('[data-test="delivery-tile-asset:ast-6"] [data-testid="delivery-tile-thumb"]')
    expect(thumb.exists()).toBe(true)
    expect(thumb.attributes('src')).toBe('https://cdn/6.png')
    w.unmount()
  })
})
