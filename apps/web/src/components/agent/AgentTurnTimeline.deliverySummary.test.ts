import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentTurnTimeline from './AgentTurnTimeline.vue'
import { MOBILE_NODE_OPEN_VIEWER_KEY } from '@/composables/canvasNodeActions'
import type { TimelinePart } from './turnTimeline'
import type { DeliveryItem } from './deliverySummary'

/**
 * E2-a 回合产物幽灵摘要（规格 2026-11-04-e2a-ghost-delivery-summary §3 D-b/D-c/E-d）：
 * 锁「用户可感知的结果」——显隐边界、展开两态、viewer 直开路由、令牌纪律。
 */

const artifact = (over: Partial<Extract<TimelinePart, { kind: 'artifact' }>> = {}): TimelinePart => ({
  kind: 'artifact',
  id: `a-${over.nodeId ?? 'n1'}`,
  nodeId: over.nodeId ?? 'n1',
  nodeType: over.nodeType ?? 'image',
  title: over.title ?? '概念图 A',
  status: over.status ?? 'done',
  ...(over.url === undefined ? {} : { url: over.url }),
  ...(over.progressElapsedMs === undefined ? {} : { progressElapsedMs: over.progressElapsedMs }),
} as TimelinePart)

const canvasNode = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, data })

function mountTimeline(
  parts: TimelinePart[],
  opts: {
    viewer?: ReturnType<typeof vi.fn>
    nodes?: unknown[] | null
    digestEntry?: DeliveryItem | null
  } = {},
) {
  return mount(AgentTurnTimeline, {
    props: {
      parts,
      canvasNodes: (opts.nodes === undefined ? [] : opts.nodes) as never,
      ...(opts.digestEntry === undefined ? {} : { digestEntry: opts.digestEntry }),
    },
    global: opts.viewer
      ? { provide: { [MOBILE_NODE_OPEN_VIEWER_KEY as symbol]: opts.viewer } }
      : undefined,
    attachTo: document.body,
  })
}

/** ≤3 项默认全展开；>3 项默认展开最近 3 条 + 更多按钮。判据前置统一走「确保展开」。 */
async function ensureDeliveryExpanded(w: ReturnType<typeof mountTimeline>): Promise<void> {
  if (!w.find('[data-test="delivery-strip"]').exists()) {
    await w.find('[data-test="delivery-toggle"]').trigger('click')
  }
}

describe('AgentTurnTimeline — 幽灵摘要显隐（D-b）', () => {
  it('done≥1 且无 running ⇒ 渲染，文案含「查看本轮产物 · 2」', () => {
    const w = mountTimeline(
      [
        artifact({ nodeId: 'n1', url: 'https://x/a.png' }),
        artifact({ nodeId: 'n2', title: '概念图 B', url: 'https://x/b.png' }),
      ],
      {
        nodes: [
          canvasNode('n1', 'image', { url: 'https://x/a.png' }),
          canvasNode('n2', 'image', { url: 'https://x/b.png' }),
        ],
      },
    )
    const row = w.find('[data-test="delivery-summary"]')
    expect(row.exists(), '有产物且回合收束 ⇒ 幽灵行在').toBe(true)
    expect(row.text()).toContain('查看本轮产物 · 2')
  })

  it('N=0 ⇒ 不渲染', () => {
    const w = mountTimeline([artifact({ nodeId: 'n1', status: 'failed' })])
    expect(w.find('[data-test="delivery-summary"]').exists()).toBe(false)
  })

  it('failed 不计入 N', () => {
    const w = mountTimeline(
      [
        artifact({ nodeId: 'n1', url: 'https://x/a.png' }),
        artifact({ nodeId: 'n2', status: 'failed' }),
      ],
      { nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })] },
    )
    expect(w.find('[data-test="delivery-summary"]').text()).toContain('· 1')
  })

  it('存在 running artifact（回合进行中）⇒ 不渲染', () => {
    const w = mountTimeline([
      artifact({ nodeId: 'n1', url: 'https://x/a.png' }),
      artifact({ nodeId: 'n3', status: 'running', progressElapsedMs: 12_000 }),
    ])
    expect(w.find('[data-test="delivery-summary"]').exists()).toBe(false)
  })
})

describe('AgentTurnTimeline — 展开两态与 tile（D-d/E-d）', () => {
  it('≤3 默认全展开；点击标题收起，再点展开', async () => {
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], {
      nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })],
    })
    expect(w.find('[data-test="delivery-strip"]').exists()).toBe(true)
    expect(w.findAll('[data-test^="delivery-tile-"]').length).toBe(1)
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-strip"]').exists()).toBe(false)
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-strip"]').exists()).toBe(true)
    w.unmount()
  })

  it('无图产物（audio/text）渲染类型 tile，video 带时长徽标', async () => {
    const w = mountTimeline([
      artifact({ nodeId: 'n1', nodeType: 'audio', title: 'bgm' }),
      artifact({ nodeId: 'n2', nodeType: 'text', title: '文案', url: undefined }),
      artifact({ nodeId: 'n3', nodeType: 'video', title: '宣传片', url: 'https://x/v.mp4' }),
    ], {
      nodes: [
        canvasNode('n1', 'audio', {}),
        canvasNode('n2', 'text', {}),
        canvasNode('n3', 'video', { url: 'https://x/v.mp4', durationMs: 84_000 }),
      ],
    })
    await ensureDeliveryExpanded(w)
    const strip = w.find('[data-test="delivery-strip"]').text()
    expect(strip).toContain('1:24')
  })
})

describe('AgentTurnTimeline — viewer 直开路由（D-c）', () => {
  it('resolve 成功 + inject 命中 ⇒ openViewer({id,type,data})，data 为节点本体', async () => {
    const viewer = vi.fn()
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], {
      viewer,
      nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })],
    })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-tile-n1"]').trigger('click')
    expect(viewer).toHaveBeenCalledTimes(1)
    expect(viewer).toHaveBeenCalledWith({ id: 'n1', type: 'image', data: { url: 'https://x/a.png' } })
    expect(w.emitted('focusNode'), 'viewer 命中时不发定位').toBeUndefined()
  })

  it('inject 缺省（预览页/桌面）⇒ 降级 emit focusNode', async () => {
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], {
      nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })],
    })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-tile-n1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['n1']])
  })

  it('定位角标 ⇒ 始终 emit focusNode', async () => {
    const viewer = vi.fn()
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], {
      viewer,
      nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })],
    })
    await ensureDeliveryExpanded(w)
    await w.find('[data-test="delivery-locate-n1"]').trigger('click')
    expect(w.emitted('focusNode')).toEqual([['n1']])
  })

  it('节点已删（canvasNodes 无此 nodeId）⇒ tile 整体从清单过滤，计数同步减（Q2）', async () => {
    const w = mountTimeline(
      [
        artifact({ nodeId: 'n1', url: 'https://x/a.png' }),
        artifact({ nodeId: 'n2', title: '概念图 B', url: 'https://x/b.png' }),
      ],
      { nodes: [canvasNode('n1', 'image', { url: 'https://x/a.png' })] },
    )
    expect(w.find('[data-test="delivery-summary"]').text(), '计数只含存活节点').toContain('· 1')
    await ensureDeliveryExpanded(w)
    expect(w.find('[data-test="delivery-tile-n1"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-tile-n2"]').exists(), '已删节点不留幽灵 tile').toBe(false)
  })

  it('canvasNodes=null（未接线/未知态）⇒ 不过滤，保守显示', () => {
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], { nodes: null })
    expect(w.find('[data-test="delivery-summary"]').text()).toContain('· 1')
  })
})

describe('AgentTurnTimeline — 埋点接线（§6）', () => {
  it('四类打点在位：impression / expand / viewer_open / locate', () => {
    const src = readSelf()
    expect(src).toContain("observeDeliveryCard('impression')")
    expect(src).toContain("observeDeliveryCard('expand')")
    expect(src).toContain("observeDeliveryCard('viewer_open'")
    expect(src).toContain("observeDeliveryCard('locate'")
  })
})

describe('AgentTurnTimeline — 令牌纪律（E-d）', () => {
  it('全文件 hex 数保持 0（基线 f2c954ce 即 0，棘轮只减不增）', () => {
    expect(readSelf().match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toHaveLength(0)
  })
  it('--neo- 不超过基线 15 处（neoUsageRatchet 同口径）', () => {
    expect((readSelf().match(/--neo-/g) ?? []).length).toBeLessThanOrEqual(15)
  })
  it('新增幽灵摘要样式段（E2-A-DELIVERY 标记内）零 --neo- / 零 hex', () => {
    const src = readSelf()
    const seg = src.slice(src.indexOf('E2-A-DELIVERY-BEGIN'), src.indexOf('E2-A-DELIVERY-END'))
    expect(seg.length, '标记段必须存在于 style 内').toBeGreaterThan(0)
    expect(seg).not.toMatch(/--neo-/)
    expect(seg).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

describe('AgentTurnTimeline — 交付条裁切防回归（2026-12-29 定位按钮入卡后）', () => {
  it('.delivery-strip 无横向滚动容器，定位按钮落在长条卡内，无需上溢 padding 预留', () => {
    const rule = readSelf().match(/\.delivery-strip \{[^}]*\}/)
    expect(rule, '.delivery-strip 规则必须在位').toBeTruthy()
    expect(rule![0]).not.toContain('overflow-x: auto')
    expect(rule![0]).toContain('flex-direction: column;')
  })
})

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
function readSelf(): string {
  return readFileSync(join(here, 'AgentTurnTimeline.vue'), 'utf8')
}

// ── 2026-11-06：文本/HTML/总览 tile 分叉（规格 #636 §4.7 + E2-a D-d）───────
describe('AgentTurnTimeline — 交付条文本系产物可区分', () => {
  it('纯文本 ⇒ 文档图标 + 名称行可见，无 HTML 图标且类型字已退役', async () => {
    const w = mountTimeline([artifact({ nodeId: 't1', nodeType: 'text', title: '文案' })], {
      nodes: [canvasNode('t1', 'text', { content: '一段文案' })],
    })
    await ensureDeliveryExpanded(w)
    const tile = w.find('[data-test="delivery-tile-t1"]')
    expect(tile.exists()).toBe(true)
    expect(tile.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(false)
    expect(tile.find('[data-testid="delivery-tile-name"]').text()).toBe('文案')
    expect(tile.find('[data-testid="delivery-tile-type"]').exists(), 'v2 类型字退役（媒体自明）').toBe(false)
    w.unmount()
  })

  it('format:html ⇒ 代码图标 + 名称行可见（入口即可预期沙箱预览，类型走 aria）', async () => {
    const w = mountTimeline([artifact({ nodeId: 't1', nodeType: 'text', title: '落地页' })], {
      nodes: [canvasNode('t1', 'text', { format: 'html', content: '<html><title>落地页</title></html>' })],
    })
    await ensureDeliveryExpanded(w)
    const tile = w.find('[data-test="delivery-tile-t1"]')
    expect(tile.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(true)
    expect(tile.find('[data-testid="delivery-tile-name"]').text()).toBe('落地页')
    expect(tile.find('[data-testid="delivery-tile-type"]').exists(), 'v2 类型字退役（媒体自明）').toBe(false)
    w.unmount()
  })

  it('P1a：系统总览不进「本轮产物」清单（零产物/历史回合不再虚报）', async () => {
    const w = mountTimeline([artifact({ nodeId: 'n1', url: 'https://x/a.png' })], {
      nodes: [
        canvasNode('n1', 'image', { url: 'https://x/a.png' }),
        canvasNode('d1', 'text', { digest: true, format: 'html', source: 'system-digest' }),
      ],
    })
    await ensureDeliveryExpanded(w)
    expect(w.find('[data-test="delivery-tile-n1"]').exists()).toBe(true)
    expect(w.find('[data-test="delivery-tile-d1"]').exists()).toBe(false)
    expect(w.find('[data-test="digest-entry"]').exists()).toBe(false)
    w.unmount()
  })

  it('P1a：digestEntry 只在最后一轮传入 ⇒ 独立「画布总览」入口，点击走 viewer（含 digest_open）', async () => {
    const viewer = vi.fn()
    // 纯聊天回合（只有 text part、零 artifact）仍是真实渲染的 timeline 回合
    const w = mountTimeline([{ kind: 'text', id: 't-1', text: '好的', status: 'done' }], {
      viewer,
      nodes: [canvasNode('d1', 'text', { digest: true, format: 'html', source: 'system-digest' })],
      digestEntry: { key: 'd1', nodeId: 'd1', nodeType: 'text', title: '画布总览', digest: true, format: 'html' },
    })
    // 零产物回合 ⇒ 交付条整行隐藏，但会话级总览入口仍可用
    expect(w.find('[data-test="delivery-toggle"]').exists()).toBe(false)
    const entry = w.find('[data-test="digest-entry"]')
    expect(entry.exists()).toBe(true)
    expect(entry.text()).toContain('画布总览')
    await entry.trigger('click')
    expect(viewer).toHaveBeenCalledTimes(1)
    w.unmount()
  })
})

// ── 2026-12-29：所有产物统一长条卡；旧 96px 磁贴样式彻底清理 ──
describe('AgentTurnTimeline — 交付条产物长条卡统一', () => {
  it('视频/图片产物统一缩略图长条卡：视频首帧 + ▶，图片缩略图无 ▶', async () => {
    const w = mountTimeline(
      [
        artifact({ nodeId: 'v1', nodeType: 'video', title: '宣传片', url: 'https://x/v.mp4' }),
        artifact({ nodeId: 'i1', title: '主视觉', url: 'https://x/i.png' }),
      ],
      {
        nodes: [
          canvasNode('v1', 'video', { url: 'https://x/v.mp4' }),
          canvasNode('i1', 'image', { url: 'https://x/i.png' }),
        ],
      },
    )
    await ensureDeliveryExpanded(w)
    const video = w.find('[data-test="delivery-tile-v1"]')
    const image = w.find('[data-test="delivery-tile-i1"]')
    expect(video.classes()).toContain('delivery-text-card')
    expect(image.classes()).toContain('delivery-text-card')
    expect(video.find('[data-testid="delivery-tile-thumb"]').element.tagName.toLowerCase()).toBe('video')
    expect(video.find('[data-testid="delivery-tile-play"]').exists()).toBe(true)
    expect(image.find('[data-testid="delivery-tile-thumb"]').element.tagName.toLowerCase()).toBe('img')
    expect(image.find('[data-testid="delivery-tile-play"]').exists()).toBe(false)
    w.unmount()
  })

  it('名称行可见 + aria-label 携带类型（类型字退役后的可及性载体）', async () => {
    const w = mountTimeline([artifact({ nodeId: 'v1', nodeType: 'video', title: '宣传片', url: 'https://x/v.mp4' })], {
      nodes: [canvasNode('v1', 'video', { url: 'https://x/v.mp4' })],
    })
    await ensureDeliveryExpanded(w)
    const tile = w.find('[data-test="delivery-tile-v1"]')
    expect(tile.find('[data-testid="delivery-tile-name"]').text()).toBe('宣传片')
    expect(tile.attributes('aria-label')).toContain('视频')
    expect(tile.attributes('aria-label')).toContain('宣传片')
    w.unmount()
  })

  it('未知类型产物与已知类型同 UI，无 96px 兜底磁贴', async () => {
    const w = mountTimeline(
      [artifact({ nodeId: 'u1', nodeType: 'unknown-kind', title: '未知产物' })],
      { nodes: [canvasNode('u1', 'unknown-kind', {})] },
    )
    await ensureDeliveryExpanded(w)
    const tile = w.find('[data-test="delivery-tile-u1"]')
    expect(tile.classes()).toContain('delivery-text-card')
    expect(tile.find('[data-testid="delivery-tile-icon-unknown"]').exists()).toBe(true)
    expect(tile.find('[data-test="delivery-locate-u1"]').exists()).toBe(true)
    w.unmount()
  })

  it('静态契约：旧 96px 磁贴模板与样式完全清理，交付条为单列长条卡容器', () => {
    const src = readSelf()
    expect(src).not.toContain('delivery-media-strip')
    expect(src).not.toContain('delivery-tile-wrap')
    expect(src).not.toContain('.delivery-tile {')
    expect(src).not.toContain('.tile-media-box')
    expect(src).not.toContain('.tile-play')
    expect(src).not.toContain('width: 96px')
    expect(src).not.toContain('.delivery-locate {')
    expect(src).toContain('.delivery-strip {')
    expect(src).toContain('flex-direction: column;')
  })
})

describe('AgentTurnTimeline — 多产物默认展开与方案 C 细线圆形按钮（2026-12-29）', () => {
  const sixParts = (): TimelinePart[] =>
    Array.from({ length: 6 }, (_, i) =>
      artifact({ nodeId: `n${i + 1}`, title: `产物 ${i + 1}`, url: 'https://x/a.png' }),
    )
  const sixNodes = () =>
    Array.from({ length: 6 }, (_, i) => canvasNode(`n${i + 1}`, 'image', { url: 'https://x/a.png' }))

  it('≤3 项默认全展开，无「展开剩余」行', () => {
    for (const count of [1, 2, 3]) {
      const w = mountTimeline(
        Array.from({ length: count }, (_, i) =>
          artifact({ nodeId: `n${i + 1}`, title: `产物 ${i + 1}`, url: 'https://x/a.png' }),
        ),
        { nodes: Array.from({ length: count }, (_, i) => canvasNode(`n${i + 1}`, 'image', { url: 'https://x/a.png' })) },
      )
      expect(w.find('[data-test="delivery-strip"]').exists(), `${count} 项默认展开`).toBe(true)
      expect(w.findAll('[data-test^="delivery-tile-"]').length).toBe(count)
      expect(w.find('[data-test="delivery-more"]').exists()).toBe(false)
      w.unmount()
    }
  })

  it('>3 项默认展开最近 3 条（仍按时间正序），底部细线圆形按钮显示 +N', async () => {
    const w = mountTimeline(sixParts(), { nodes: sixNodes() })
    expect(w.find('[data-test="delivery-toggle"]').text()).toContain('查看本轮产物 · 6')
    expect(w.findAll('[data-test^="delivery-tile-"]').map((t) => t.attributes('data-test'))).toEqual([
      'delivery-tile-n4',
      'delivery-tile-n5',
      'delivery-tile-n6',
    ])
    const more = w.find('[data-test="delivery-more"]')
    expect(more.exists()).toBe(true)
    expect(more.attributes('aria-label')).toBe('展开剩余 3 项产物')
    expect(more.find('.delivery-more__line').exists()).toBe(true)
    expect(more.find('.delivery-more__circle svg').exists()).toBe(true)
    expect(more.find('.delivery-more__count').text()).toBe('+3')
    await more.trigger('click')
    expect(w.findAll('[data-test^="delivery-tile-"]').map((t) => t.attributes('data-test'))).toEqual([
      'delivery-tile-n1', 'delivery-tile-n2', 'delivery-tile-n3',
      'delivery-tile-n4', 'delivery-tile-n5', 'delivery-tile-n6',
    ])
    expect(w.find('[data-test="delivery-more"]').exists()).toBe(false)
    w.unmount()
  })

  it('收起后重新展开重置为最近 3 条 + 更多按钮', async () => {
    const w = mountTimeline(sixParts(), { nodes: sixNodes() })
    await w.find('[data-test="delivery-more"]').trigger('click')
    expect(w.findAll('[data-test^="delivery-tile-"]').length).toBe(6)
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.find('[data-test="delivery-strip"]').exists()).toBe(false)
    await w.find('[data-test="delivery-toggle"]').trigger('click')
    expect(w.findAll('[data-test^="delivery-tile-"]').length).toBe(3)
    expect(w.find('[data-test="delivery-more"]').exists()).toBe(true)
    w.unmount()
  })

  it('静态契约：更多按钮为细线 + 圆形描边按钮，非长条框，仅用已定义的 --lnk-* 令牌', () => {
    const src = readSelf()
    expect(src).toContain('.delivery-more {')
    expect(src).toContain('background: transparent;')
    expect(src).toContain('.delivery-more__line {')
    expect(src).toContain('.delivery-more__circle {')
    expect(src).toContain('border-radius: 50%;')
    const block = src.slice(src.indexOf('/* E2-A-DELIVERY-BEGIN'), src.indexOf('/* E2-A-DELIVERY-END */'))
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    // 回归护栏：--lnk-border 未定义曾导致圆框/细线在 computed-value 时整体失效，真机只剩箭头
    const tokenCss = readFileSync(join(here, '../../styles/design-tokens.css'), 'utf8')
    const defined = new Set(tokenCss.match(/--lnk-[a-z0-9-]+(?=\s*:)/g) ?? [])
    const used = block.match(/var\((--lnk-[a-z0-9-]+)/g)?.map((m) => m.slice(4)) ?? []
    expect(used.length).toBeGreaterThan(0)
    expect(used.filter((t) => !defined.has(t))).toEqual([])
    expect(block).toContain('border: 1px solid var(--lnk-border-strong);')
  })
})
