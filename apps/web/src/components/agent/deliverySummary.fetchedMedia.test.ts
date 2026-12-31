import { describe, expect, it } from 'vitest'
import type { TimelinePart } from '@/components/agent/turnTimeline'
import { turnDeliveryItems } from '@/components/agent/deliverySummary'

/**
 * 方案 B（spec 2027-01-01-web-content-fetch-trending-design.md §5.2 / §10.1）：
 * `turnDeliveryItems` 在既有 artifact 之后纳入 `fetched_media`：
 * 同 nodeId 已存在 artifact ⇒ 跳过（artifact 优先）；画布节点已删仍保留 fetched；
 * `key = nodeId ?? 'asset:' + assetId`。
 */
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

const fetched = (
  over: Partial<Extract<TimelinePart, { kind: 'fetched_media' }>> = {},
): TimelinePart =>
  ({
    kind: 'fetched_media',
    id: `fetched-media:${over.assetId ?? 'ast-1'}`,
    assetId: 'ast-1',
    mediaKind: 'video',
    title: '抓取的视频',
    url: 'https://cdn.example.com/assets/ast-1.mp4',
    platform: 'bilibili',
    sourceUrl: 'https://www.bilibili.com/video/BV1xx',
    durationSec: 321,
    status: 'done',
    ...over,
  }) as TimelinePart

describe('turnDeliveryItems — fetched_media 纳入与 key 稳定', () => {
  it('无 nodeId 的抓取产物入选：key = asset:<assetId>，nodeType 取 mediaKind', () => {
    const items = turnDeliveryItems([fetched()])
    expect(items).toEqual([
      {
        key: 'asset:ast-1',
        assetId: 'ast-1',
        mediaKind: 'video',
        url: 'https://cdn.example.com/assets/ast-1.mp4',
        platform: 'bilibili',
        sourceUrl: 'https://www.bilibili.com/video/BV1xx',
        durationSec: 321,
        nodeType: 'video',
        title: '抓取的视频',
      },
    ])
    expect(items[0].nodeId).toBeUndefined()
  })

  it('带 nodeId 的抓取产物：key = nodeId（与 artifact 同口径）', () => {
    const items = turnDeliveryItems([fetched({ nodeId: 'node-7', mediaKind: 'text', charCount: 800, chapterCount: 2, durationSec: undefined })])
    expect(items[0]).toMatchObject({ key: 'node-7', nodeId: 'node-7', nodeType: 'text', charCount: 800, chapterCount: 2 })
  })

  it('非 done / 缺 url / 缺 assetId 的 fetched part 不入选', () => {
    const items = turnDeliveryItems([
      fetched({ assetId: 'a1', status: 'failed' }),
      fetched({ assetId: 'a2', url: '' }),
      { ...(fetched({ assetId: 'a3' }) as object), assetId: '' } as TimelinePart,
    ])
    expect(items).toEqual([])
  })

  it('同 assetId 重复 part 只收一条（幂等）', () => {
    const items = turnDeliveryItems([fetched(), fetched({ title: '重复' })])
    expect(items).toHaveLength(1)
  })

  it('保序：artifact 先、fetched 后（按 parts 到达序）', () => {
    const items = turnDeliveryItems([
      artifact({ nodeId: 'n1' }),
      fetched({ assetId: 'ast-1' }),
      artifact({ nodeId: 'n2' }),
      fetched({ assetId: 'ast-2', nodeId: 'n5' }),
    ])
    expect(items.map((i) => i.key)).toEqual(['n1', 'n2', 'asset:ast-1', 'n5'])
  })
})

describe('turnDeliveryItems — fetched 与 artifact 去重（artifact 优先）', () => {
  it('⭐ 同 nodeId 已存在 artifact ⇒ 跳过 fetched 项（只留 artifact，零双卡）', () => {
    const items = turnDeliveryItems([
      artifact({ nodeId: 'n1', nodeType: 'video', title: '画布生成的视频' }),
      fetched({ assetId: 'ast-1', nodeId: 'n1', title: '抓取的视频' }),
    ])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ key: 'n1', nodeId: 'n1', title: '画布生成的视频' })
    expect(items[0].assetId).toBeUndefined()
  })

  it('fetched 的 nodeId 与 artifact 不同 ⇒ 两条都收', () => {
    const items = turnDeliveryItems([
      artifact({ nodeId: 'n1' }),
      fetched({ assetId: 'ast-1', nodeId: 'n2' }),
    ])
    expect(items.map((i) => i.key)).toEqual(['n1', 'n2'])
  })
})

describe('turnDeliveryItems — 画布过滤差异（artifact 裁掉 / fetched 保留）', () => {
  it('⭐ 画布节点已删（canvasNodes 不含）⇒ artifact 裁掉；fetched 带 nodeId 的条目仍保留（降级虚拟节点预览）', () => {
    const parts = [
      artifact({ nodeId: 'n1' }),
      fetched({ assetId: 'ast-1', nodeId: 'n-deleted' }),
      fetched({ assetId: 'ast-2' }),
    ]
    const items = turnDeliveryItems(parts, [{ id: 'n1' }])
    expect(items.map((i) => i.key)).toEqual(['n1', 'n-deleted', 'asset:ast-2'])
  })

  it('canvasNodes 为空数组 ⇒ artifact 全裁，fetched 仍保留（资产仍在平台存储）', () => {
    const items = turnDeliveryItems([artifact({ nodeId: 'n1' }), fetched({ assetId: 'ast-1' })], [])
    expect(items.map((i) => i.key)).toEqual(['asset:ast-1'])
  })

  it('canvasNodes 缺省（null/undefined）⇒ 不过滤，fetched 保留', () => {
    const parts = [fetched({ assetId: 'ast-1' }), fetched({ assetId: 'ast-2', nodeId: 'n-x' })]
    expect(turnDeliveryItems(parts, null).map((i) => i.key)).toEqual(['asset:ast-1', 'n-x'])
    expect(turnDeliveryItems(parts, undefined).map((i) => i.key)).toEqual(['asset:ast-1', 'n-x'])
  })

  it('fetched 带 nodeId 且在册 ⇒ 保留；画布文本 format:html 仍按既有规则派生', () => {
    const items = turnDeliveryItems(
      [fetched({ assetId: 'ast-1', nodeId: 't1', mediaKind: 'text', url: 'https://cdn/1.md' })],
      [{ id: 't1', data: { content: '<!DOCTYPE html>', format: 'html' } }],
    )
    expect(items[0]).toMatchObject({ key: 't1', nodeId: 't1', nodeType: 'text', format: 'html' })
  })

  it('fetched 无 nodeId 即便 mediaKind=text 也不派生 format（不按内容嗅探）', () => {
    const items = turnDeliveryItems(
      [fetched({ assetId: 'ast-1', mediaKind: 'text', url: 'https://cdn/1.md' })],
      [{ id: 't1', data: { format: 'html' } }],
    )
    expect(items[0].format).toBeUndefined()
  })

  it('同输入两次调用同输出（纯函数、不 mutate）', () => {
    const parts = [artifact({ nodeId: 'n1' }), fetched({ assetId: 'ast-1' })]
    const snapshot = JSON.stringify(parts)
    expect(turnDeliveryItems(parts, [{ id: 'n1' }])).toEqual(turnDeliveryItems(parts, [{ id: 'n1' }]))
    expect(JSON.stringify(parts)).toBe(snapshot)
  })
})
