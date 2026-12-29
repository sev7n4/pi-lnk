import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AgentDeliveryLongCard from './AgentDeliveryLongCard.vue'
import type { DeliveryItem } from './deliverySummary'

const textItem = (over: Partial<DeliveryItem> = {}): DeliveryItem => ({
  nodeId: 't1',
  nodeType: 'text',
  title: '分镜表 v1',
  ...over,
})

function mountCard(
  item: DeliveryItem = textItem(),
  node: { id: string; type: string; data?: Record<string, unknown> } | null = {
    id: 't1',
    type: 'text',
    data: { content: '镜头一，共 34 个分镜', format: 'plain' },
  },
  thumbUrl?: string,
) {
  return mount(AgentDeliveryLongCard, {
    props: { item, node, thumbUrl },
    attachTo: document.body,
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('AgentDeliveryLongCard — 截图复刻基础态（紫色框）', () => {
  it('圆角长条卡：左类型图标盒 + 标题 + 字数副标题，右中定位按钮落在卡片内', () => {
    const w = mountCard()
    const card = w.find('[data-test="delivery-tile-t1"]')
    expect(card.classes()).toContain('delivery-text-card')
    expect(card.find('.delivery-text-card__icon-box').exists()).toBe(true)
    expect(card.find('[data-testid="delivery-tile-name"]').text()).toBe('分镜表 v1')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('共 12 字')
    const locate = card.find('[data-test="delivery-locate-t1"]')
    expect(locate.exists(), '定位常驻且是卡片的子节点（不是卡片外角标）').toBe(true)
    expect(locate.attributes('aria-label')).toBe('在画布中定位 分镜表 v1')
    w.unmount()
  })

  it('HTML 产物出代码图标；纯文本出 T 文档图标，副标题剥标签计可见字数', () => {
    const html = mountCard(
      textItem({ format: 'html' }),
      { id: 't1', type: 'text', data: { format: 'html', content: '<style>.a{}</style><p>正文</p>' } },
    )
    expect(html.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(true)
    expect(html.find('.delivery-text-card__subtitle').text()).toBe('共 2 字')
    html.unmount()

    const plain = mountCard()
    expect(plain.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(false)
    expect(plain.find('.delivery-text-card__icon').exists()).toBe(true)
    plain.unmount()
  })

  it('基础态编辑/＋号不可见；单击 emit open（阅读器路径不变）', async () => {
    const w = mountCard()
    expect(w.find('[data-test="delivery-edit-t1"]').exists()).toBe(true)
    expect(w.find('.delivery-text-card').classes()).not.toContain('is-actions-visible')
    await w.find('[data-test="delivery-tile-t1"]').trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
    expect(w.emitted('locate')).toBeUndefined()
    w.unmount()
  })

  it('定位按钮 click.stop，只 emit locate 不触发 open', async () => {
    const w = mountCard()
    await w.find('[data-test="delivery-locate-t1"]').trigger('click')
    expect(w.emitted('locate')).toHaveLength(1)
    expect(w.emitted('open')).toBeUndefined()
    w.unmount()
  })
})

describe('AgentDeliveryLongCard — hover / 长按显现态（橙色框）', () => {
  it('PC 鼠标 hover 出编辑与＋号，离开收起', async () => {
    const w = mountCard()
    const card = w.find('.delivery-text-card')
    await card.trigger('pointerenter', { pointerType: 'mouse' })
    expect(card.classes()).toContain('is-actions-visible')
    await card.trigger('pointerleave', { pointerType: 'mouse' })
    expect(card.classes()).not.toContain('is-actions-visible')
    w.unmount()
  })

  it('触屏 pointerenter 不触发 hover（避免移动端误显）', async () => {
    const w = mountCard()
    await w.find('.delivery-text-card').trigger('pointerenter', { pointerType: 'touch' })
    expect(w.find('.delivery-text-card').classes()).not.toContain('is-actions-visible')
    w.unmount()
  })

  it('移动端长按 420ms 出编辑与＋号，且吞掉紧随的合成 click（不误开阅读器）', async () => {
    vi.useFakeTimers()
    const w = mountCard()
    const card = w.find('.delivery-text-card')
    await card.trigger('touchstart')
    vi.advanceTimersByTime(419)
    expect(card.classes()).not.toContain('is-actions-visible')
    vi.advanceTimersByTime(1)
    await w.vm.$nextTick()
    expect(card.classes()).toContain('is-actions-visible')
    await card.trigger('click')
    expect(w.emitted('open')).toBeUndefined()
    w.unmount()
  })

  it('短按不触发长按：抬手后单击仍打开阅读器', async () => {
    vi.useFakeTimers()
    const w = mountCard()
    const card = w.find('.delivery-text-card')
    await card.trigger('touchstart')
    vi.advanceTimersByTime(100)
    await card.trigger('touchend')
    await card.trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
    w.unmount()
  })

  it('编辑与＋号各自 click.stop，不触发 open', async () => {
    const w = mountCard()
    await w.find('[data-test="delivery-edit-t1"]').trigger('click')
    await w.find('[data-test="delivery-add-t1"]').trigger('click')
    expect(w.emitted('edit')).toHaveLength(1)
    expect(w.emitted('addToCanvas')).toHaveLength(1)
    expect(w.emitted('open')).toBeUndefined()
    w.unmount()
  })
})

describe('AgentDeliveryLongCard — 音频产物同步长条卡', () => {
  const audioItem = textItem({ nodeId: 'a1', nodeType: 'audio', title: '旁白 · 第 1 场' })
  const audioNode = {
    id: 'a1',
    type: 'audio',
    data: { url: '/api/uploads/x/voice.mp3', durationMs: 65000, prompt: '温柔旁白' },
  }

  it('波形图标 + 时长副标题 + 音频语义 aria/title，定位常驻右中', () => {
    const w = mountCard(audioItem, audioNode)
    const card = w.find('[data-test="delivery-tile-a1"]')
    expect(card.classes()).toContain('delivery-text-card')
    expect(card.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(true)
    expect(card.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(false)
    expect(card.find('[data-testid="delivery-tile-name"]').text()).toBe('旁白 · 第 1 场')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('1:05')
    expect(card.attributes('aria-label')).toBe('音频 旁白 · 第 1 场')
    expect(card.find('[data-test="delivery-edit-a1"]').attributes('title')).toBe('编辑音频')
    expect(card.find('[data-test="delivery-add-a1"]').attributes('title')).toBe('添加音频节点到当前画布')
    expect(card.find('[data-test="delivery-locate-a1"]').exists()).toBe(true)
    w.unmount()
  })

  it('无 durationMs 时副标题回退「音频」，不出现假时长', () => {
    const w = mountCard(audioItem, { id: 'a1', type: 'audio', data: { url: '/api/uploads/x/voice.mp3' } })
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('音频')
    w.unmount()
  })

  it('音频卡同样遵循 hover / 长按显现与单击打开阅读器', async () => {
    const w = mountCard(audioItem, audioNode)
    const card = w.find('.delivery-text-card')
    await card.trigger('pointerenter', { pointerType: 'mouse' })
    expect(card.classes()).toContain('is-actions-visible')
    await card.trigger('pointerleave', { pointerType: 'mouse' })
    await card.trigger('click')
    expect(w.emitted('open')).toHaveLength(1)
    w.unmount()
  })
})

describe('AgentDeliveryLongCard — 图片 / 视频缩略图长条卡', () => {
  it('图片：用图片缩略图（非图标）+ 分辨率副标题 + 图片语义 aria/title，无 ▶', () => {
    const w = mountCard(
      textItem({ nodeId: 'i1', nodeType: 'image', title: '主视觉' }),
      { id: 'i1', type: 'image', data: { url: 'https://x/a.png', imageResolution: '1K' } },
      'https://x/a.png',
    )
    const card = w.find('[data-test="delivery-tile-i1"]')
    expect(card.classes()).toContain('delivery-text-card')
    const thumb = card.find('[data-testid="delivery-tile-thumb"]')
    expect(thumb.exists()).toBe(true)
    expect(thumb.element.tagName.toLowerCase()).toBe('img')
    expect(thumb.attributes('src')).toBe('https://x/a.png')
    expect(card.find('.delivery-text-card__icon-box').classes()).toContain('is-media-thumb')
    expect(card.find('[data-testid="delivery-tile-play"]').exists()).toBe(false)
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('1K')
    expect(card.attributes('aria-label')).toBe('图片 主视觉')
    expect(card.find('[data-test="delivery-edit-i1"]').attributes('title')).toBe('编辑图片')
    expect(card.find('[data-test="delivery-add-i1"]').attributes('title')).toBe('添加图片节点到当前画布')
    expect(card.find('[data-test="delivery-locate-i1"]').exists()).toBe(true)
    w.unmount()
  })

  it('图片无缩略图/加载失败时回退类型图标，保持同一长条卡 UI', async () => {
    const w = mountCard(
      textItem({ nodeId: 'i1', nodeType: 'image', title: '主视觉' }),
      { id: 'i1', type: 'image', data: {} },
    )
    expect(w.find('[data-testid="delivery-tile-icon-image"]').exists()).toBe(true)
    expect(w.find('[data-testid="delivery-tile-thumb"]').exists()).toBe(false)
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('图片')

    const failed = mountCard(
      textItem({ nodeId: 'i1', nodeType: 'image', title: '主视觉' }),
      { id: 'i1', type: 'image', data: { url: 'https://x/broken.png' } },
      'https://x/broken.png',
    )
    await failed.find('[data-testid="delivery-tile-thumb"]').trigger('error')
    expect(failed.find('[data-testid="delivery-tile-icon-image"]').exists()).toBe(true)
    expect(failed.find('.delivery-text-card__icon-box').classes()).not.toContain('is-media-thumb')
    failed.unmount()
    w.unmount()
  })

  it('视频：用首帧缩略图 + 恒显 ▶ 按钮 + 时长副标题 + 视频语义 aria/title', () => {
    const w = mountCard(
      textItem({ nodeId: 'v1', nodeType: 'video', title: '镜头一 · 成片' }),
      { id: 'v1', type: 'video', data: { url: 'https://x/v.mp4', durationMs: 12000, poster: 'https://x/p.png' } },
      'https://x/v.mp4',
    )
    const card = w.find('[data-test="delivery-tile-v1"]')
    expect(card.classes()).toContain('delivery-text-card')
    const thumb = card.find('[data-testid="delivery-tile-thumb"]')
    expect(thumb.exists()).toBe(true)
    expect(thumb.element.tagName.toLowerCase()).toBe('video')
    expect(thumb.attributes('src')).toBe('https://x/v.mp4')
    expect(thumb.attributes('poster')).toBe('https://x/p.png')
    expect(card.find('[data-testid="delivery-tile-play"]').exists()).toBe(true)
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('0:12')
    expect(card.attributes('aria-label')).toBe('视频 镜头一 · 成片')
    expect(card.find('[data-test="delivery-edit-v1"]').attributes('title')).toBe('编辑视频')
    expect(card.find('[data-test="delivery-add-v1"]').attributes('title')).toBe('添加视频节点到当前画布')
    expect(card.find('[data-test="delivery-locate-v1"]').exists()).toBe(true)
    w.unmount()
  })

  it('视频无首帧时回退摄像机图标，仍保留 ▶ 以区分图片', () => {
    const w = mountCard(
      textItem({ nodeId: 'v1', nodeType: 'video', title: '镜头一 · 成片' }),
      { id: 'v1', type: 'video', data: {} },
    )
    expect(w.find('[data-testid="delivery-tile-icon-video"]').exists()).toBe(true)
    expect(w.find('[data-testid="delivery-tile-play"]').exists()).toBe(true)
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('视频')
    w.unmount()
  })

  it('图片 / 视频卡同样遵循 hover / 长按显现与单击打开阅读器', async () => {
    for (const [nodeId, nodeType] of [['i1', 'image'], ['v1', 'video']] as const) {
      const w = mountCard(
        textItem({ nodeId, nodeType, title: '产物' }),
        { id: nodeId, type: nodeType, data: { url: 'https://x/f' } },
        'https://x/f',
      )
      const card = w.find('.delivery-text-card')
      await card.trigger('pointerenter', { pointerType: 'mouse' })
      expect(card.classes()).toContain('is-actions-visible')
      await card.trigger('pointerleave', { pointerType: 'mouse' })
      await card.trigger('click')
      expect(w.emitted('open')).toHaveLength(1)
      w.unmount()
    }
  })
})

describe('AgentDeliveryLongCard — 未知类型产物零兜底样式', () => {
  it('未知 nodeType 仍渲染同款长条卡：通用图标 + 产物副标题 + 右中定位 + hover 动作', async () => {
    const w = mountCard(
      textItem({ nodeId: 'u1', nodeType: 'mystery', title: '未知产物' }),
      null,
    )
    const card = w.find('[data-test="delivery-tile-u1"]')
    expect(card.classes()).toContain('delivery-text-card')
    expect(card.classes()).not.toContain('delivery-tile')
    expect(card.find('[data-testid="delivery-tile-icon-unknown"]').exists()).toBe(true)
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('产物')
    expect(card.attributes('aria-label')).toBe('产物 未知产物')
    expect(card.find('[data-test="delivery-locate-u1"]').exists()).toBe(true)
    await card.trigger('pointerenter', { pointerType: 'mouse' })
    expect(card.classes()).toContain('is-actions-visible')
    w.unmount()
  })
})
