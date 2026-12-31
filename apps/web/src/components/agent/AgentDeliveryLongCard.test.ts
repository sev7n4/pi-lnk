import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { resetAudioPlaybackForTest } from '@/utils/audioPlayback'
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
  resetAudioPlaybackForTest()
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

  it('HTML 出加粗 </> 徽记、纯文本出纯粗 T 徽记（方案 A），副标题剥标签计可见字数', () => {
    const html = mountCard(
      textItem({ format: 'html' }),
      { id: 't1', type: 'text', data: { format: 'html', content: '<style>.a{}</style><p>正文</p>' } },
    )
    const htmlIcon = html.find('[data-testid="delivery-tile-icon-html"]')
    expect(htmlIcon.exists()).toBe(true)
    expect(htmlIcon.findAll('path').map((p) => p.attributes('d')).join('|')).toBe(
      'm9 7-5 5 5 5M15 7l5 5-5 5M13.5 5.5l-3 13',
    )
    expect(htmlIcon.attributes('stroke-width')).toBe('2.2')
    expect(html.find('[data-testid="delivery-tile-icon-text"]').exists()).toBe(false)
    expect(html.find('.delivery-text-card__subtitle').text()).toBe('共 2 字')
    html.unmount()

    const plain = mountCard()
    const textIcon = plain.find('[data-testid="delivery-tile-icon-text"]')
    expect(textIcon.exists()).toBe(true)
    expect(textIcon.findAll('path').map((p) => p.attributes('d')).join('|')).toBe('M5 6.5h14M12 6.5V18')
    expect(textIcon.attributes('stroke-width')).toBe('2.6')
    expect(plain.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(false)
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
    expect(w.emitted('addToAgentRef')).toHaveLength(1)
    expect(w.emitted('open')).toBeUndefined()
    w.unmount()
  })

  it('加入对话引用按钮复用共享 CanvasRefTargetIcon（气泡＋号），不再是裸「＋」', () => {
    const w = mountCard()
    const btn = w.find('[data-test="delivery-add-t1"]')
    expect(btn.attributes('title')).toBe('加入 Agent 引用')
    expect(btn.attributes('aria-label')).toContain('加入 Agent 引用')
    expect(btn.find('[data-testid="canvas-ref-target-icon"]').exists()).toBe(true)
    expect(btn.find('svg path[d="M12 5v14M5 12h14"]').exists()).toBe(false)
    w.unmount()
  })
})

describe('AgentDeliveryLongCard — 音频产物同步长条卡（原尺寸图标 + 右下角全透明 ▶）', () => {
  const audioItem = textItem({ nodeId: 'a1', nodeType: 'audio', title: '旁白 · 第 1 场' })
  const audioNode = {
    id: 'a1',
    type: 'audio',
    data: { url: '/api/uploads/x/voice.mp3', durationMs: 65000, prompt: '温柔旁白' },
  }
  const playSpy = vi.fn()
  const pauseSpy = vi.fn()

  beforeEach(() => {
    playSpy.mockReset()
    pauseSpy.mockReset()
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: playSpy,
    })
    Object.defineProperty(HTMLMediaElement.prototype, 'pause', {
      configurable: true,
      value: pauseSpy,
    })
  })

  it('原有 48px 波形图标盒 + 右下角全透明 ▶ + 时长副标题 + 音频语义 aria/title，定位常驻右中', () => {
    const w = mountCard(audioItem, audioNode)
    const card = w.find('[data-test="delivery-tile-a1"]')
    expect(card.classes()).toContain('delivery-text-card')
    const iconBox = card.find('.delivery-text-card__icon-box')
    expect(iconBox.classes()).not.toContain('is-audio-wave')
    expect(iconBox.classes()).not.toContain('is-media-thumb')
    expect(card.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(true)
    expect(card.find('[data-testid="delivery-tile-icon-music"]').exists()).toBe(false)
    expect(card.find('[data-testid="mobile-node-waveform"]').exists()).toBe(false)
    const play = card.find('button[data-testid="delivery-tile-play"]')
    expect(play.classes()).toContain('delivery-text-card__play--bare')
    expect(play.classes()).not.toContain('delivery-text-card__play--corner')
    expect(play.classes()).not.toContain('delivery-text-card__play--glass')
    expect(play.attributes('data-test')).toBe('delivery-audio-play-a1')
    expect(play.attributes('aria-label')).toBe('播放音频 旁白 · 第 1 场')
    expect(play.find('[data-testid="delivery-tile-pause-icon"]').exists()).toBe(false)
    expect(card.find('[data-testid="delivery-tile-audio"]').attributes('src')).toBe('/api/uploads/x/voice.mp3')
    expect(card.find('[data-testid="delivery-tile-icon-html"]').exists()).toBe(false)
    expect(card.find('[data-testid="delivery-tile-name"]').text()).toBe('旁白 · 第 1 场')
    expect(card.find('.delivery-text-card__subtitle').text()).toBe('1:05')
    expect(card.attributes('aria-label')).toBe('音频 旁白 · 第 1 场')
    expect(card.find('[data-test="delivery-edit-a1"]').attributes('title')).toBe('编辑音频')
    expect(card.find('[data-test="delivery-add-a1"]').attributes('title')).toBe('加入 Agent 引用')
    expect(card.find('[data-test="delivery-locate-a1"]').exists()).toBe(true)
    w.unmount()
  })

  it('音频图标缩至 20px 靠左、播放三角错放右下互不遮挡；三角全透明无底且禁用 backdrop-filter', () => {
    const w = mountCard(audioItem, audioNode)
    expect(w.find('.delivery-text-card__icon-box').classes()).toContain('is-audio-type')
    w.unmount()

    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, 'AgentDeliveryLongCard.vue'), 'utf8')
    const tokenCss = readFileSync(join(here, '../../styles/design-tokens.css'), 'utf8')
    const defined = new Set(tokenCss.match(/--lnk-[a-z0-9-]+(?=\s*:)/g) ?? [])
    const used = src.match(/var\((--lnk-[a-z0-9-]+)/g)?.map((m) => m.slice(4)) ?? []
    expect(used.length).toBeGreaterThan(0)
    expect(used.filter((t) => !defined.has(t))).toEqual([])

    const bare = src.slice(src.indexOf('.delivery-text-card__play--bare {'))
    // ⛔ backdrop-filter 会把兄弟元素（波形/音符）采样并模糊 ⇒ 类型图标又糊又脏
    expect(bare).not.toContain('backdrop-filter')
    // ⭐ 判据必须限定在 --bare 规则块内（文件尾部切片会命中别处的同名声明）
    const bareBlock = bare.slice(0, bare.indexOf('}'))
    expect(bareBlock).toContain('background: transparent;')
    expect(bareBlock).toContain('border: 0;')
    expect(bareBlock).toContain('color: var(--lnk-hi-bg);')
    // 三角错放右下（flex 贴右下角），与靠左的类型图标零重叠
    expect(bareBlock).toContain('align-items: flex-end;')
    expect(bareBlock).toContain('justify-content: flex-end;')
    // ⭐ 触控热区：按钮本体铺满 48px 图标盒（= 真实 48px 热区，≥ --lnk-touch-target 44）
    // ⛔ 不用 ::before 透明层扩热区：那样会盖住类型图标 ⇒ 点图标变成「播放」而非「打开阅读器」
    expect(bareBlock).toContain('width: 100%;')
    expect(bareBlock).toContain('height: 100%;')
    expect(bare).not.toContain('.delivery-text-card__play--bare::before')
    // 铺满的前提：按钮是绝对定位且不被 flex 布局压缩（否则 width:100% 不成立）
    expect(bareBlock).toContain('inset: 0;')
    expect(bareBlock).toContain('margin: 0;')
    // 图标盒本体 48px ⇒ 热区 48px ≥ --lnk-touch-target
    const boxBlock = src.slice(src.indexOf('.delivery-text-card__icon-box {'))
    const boxBody = boxBlock.slice(0, boxBlock.indexOf('}'))
    expect(boxBody).toContain('width: 48px;')
    expect(boxBody).toContain('height: 48px;')
    expect(tokenCss).toContain('--lnk-touch-target:')
    expect(src).toContain('.delivery-text-card__icon-box.is-audio-type .delivery-text-card__icon {')
    expect(src).toContain('width: 20px;')
    expect(src).not.toContain('delivery-text-card__play--corner')
  })

  it('回归护栏：播放三角的 svg 必须能被 scoped 选择器命中（否则被 flex 拉伸成整盒大三角）', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, 'AgentDeliveryLongCard.vue'), 'utf8')
    // 规则形如 `.delivery-text-card__play--bare svg { ... }` ⇒ 编译后是
    // `.delivery-text-card__play--bare svg[data-v-xxx]` ⇒ 只命中**组件模板内联**的 svg。
    // ⛔ 若 svg 被挪到子组件/渲染函数里拿不到 scopeId ⇒ 选择器失配 ⇒ flex 拉伸成 46×46 大三角。
    expect(src).toContain('.delivery-text-card__play--bare svg {')
    const svgRule = src.slice(src.indexOf('.delivery-text-card__play--bare svg {'))
    const svgBody = svgRule.slice(0, svgRule.indexOf('}'))
    expect(svgBody).toContain('width: 11px;')
    expect(svgBody).toContain('height: 11px;')
    // 三角本体尺寸必须被显式约束（否则 flex item 默认 stretch）
    expect(svgBody).toContain('margin: 8px;')

    // 真实渲染复验：三角的渲染矩形必须远小于图标盒（说明命中了 11px 规则）
    const w = mountCard(audioItem, audioNode)
    const play = w.find('button[data-test="delivery-audio-play-a1"]')
    const svg = play.find('svg')
    expect(svg.exists()).toBe(true)
    // jsdom 无布局 ⇒ 用属性/类名断言选择器前提（svg 在按钮内联 ⇒ 必然带 scopeId）
    expect(play.element.contains(svg.element)).toBe(true)
    w.unmount()
  })

  it('回归护栏：视频的 ▶ 徽记尺寸不被音频改造误改（保持 11px，与 master 一致）', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const src = readFileSync(join(here, 'AgentDeliveryLongCard.vue'), 'utf8')
    const base = src.slice(src.indexOf('.delivery-text-card__play svg {'))
    const block = base.slice(0, base.indexOf('}'))
    expect(block).toContain('width: 11px;')
    expect(block).toContain('height: 11px;')
  })

  it('音频播放按钮不吃掉长按：长按图标盒仍能显现编辑/＋号，且长按后的合成 click 不触发播放', async () => {
    const w = mountCard(audioItem, audioNode)
    const card = w.find('.delivery-text-card')
    const play = w.find('button[data-test="delivery-audio-play-a1"]')
    // ⭐ 触摸从播放按钮发起（真实场景：手指按在图标盒上）⇒ 必须冒泡到卡片的长按计时器
    await play.trigger('touchstart')
    await new Promise((r) => setTimeout(r, 620))
    await play.trigger('touchend')
    expect(card.classes()).toContain('is-actions-visible')
    // 长按后紧随的合成 click 落到播放按钮上 ⇒ 必须被吞掉，不能开始播放
    await play.trigger('click')
    expect(w.find('[data-testid="delivery-tile-pause-icon"]').exists()).toBe(false)
    w.unmount()
  })

  it('音色 / 综合音频 / 缺省节点保持波形图标；音乐节点（audioKind=music）切换音符图标，▶ 仍在', async () => {
    for (const audioKind of ['voice', 'design', undefined]) {
      const w = mountCard(audioItem, {
        id: 'a1',
        type: 'audio',
        data: { url: '/api/uploads/x/voice.mp3', ...(audioKind ? { audioKind } : {}) },
      })
      expect(w.find('[data-testid="delivery-tile-icon-audio"]').exists(), `audioKind=${audioKind}`).toBe(true)
      expect(w.find('[data-testid="delivery-tile-icon-music"]').exists()).toBe(false)
      w.unmount()
    }

    const music = mountCard(audioItem, {
      id: 'a1',
      type: 'audio',
      data: { url: '/api/uploads/x/bgm.mp3', audioKind: 'music', durationMs: 32000 },
    })
    expect(music.find('[data-testid="delivery-tile-icon-music"]').exists()).toBe(true)
    expect(music.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(false)
    expect(music.find('.delivery-text-card__subtitle').text()).toBe('0:32')
    await music.find('button[data-test="delivery-audio-play-a1"]').trigger('click')
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(music.emitted('open')).toBeUndefined()
    music.unmount()
  })

  it('缺省 audioKind 但模型为音乐分类时，按既有模型目录派生出音符图标（不嗅探 prompt）', () => {
    const w = mountCard(audioItem, {
      id: 'a1',
      type: 'audio',
      data: { url: '/api/uploads/x/bgm.mp3', audioModel: 'platform::stepaudio-3-music-preview', prompt: '安静的钢琴' },
    })
    expect(w.find('[data-testid="delivery-tile-icon-music"]').exists()).toBe(true)
    expect(w.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(false)
    w.unmount()

    const tts = mountCard(audioItem, {
      id: 'a1',
      type: 'audio',
      data: { url: '/api/uploads/x/voice.mp3', audioModel: 'platform::step-tts-mini', prompt: '一段音乐感旁白' },
    })
    expect(tts.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(true)
    expect(tts.find('[data-testid="delivery-tile-icon-music"]').exists()).toBe(false)
    tts.unmount()
  })

  it('▶ 点击就地播放（不打开阅读器），播放中切暂停图标，再点暂停', async () => {
    const w = mountCard(audioItem, audioNode)
    const play = w.find('button[data-test="delivery-audio-play-a1"]')
    const audio = w.find('[data-testid="delivery-tile-audio"]')

    await play.trigger('click')
    expect(playSpy).toHaveBeenCalledTimes(1)
    expect(w.emitted('open')).toBeUndefined()
    await audio.trigger('play')
    expect(play.attributes('title')).toBe('暂停音频')
    expect(play.attributes('aria-label')).toBe('暂停音频 旁白 · 第 1 场')
    expect(play.find('[data-testid="delivery-tile-pause-icon"]').exists()).toBe(true)

    await play.trigger('click')
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    expect(w.emitted('open')).toBeUndefined()
    await audio.trigger('pause')
    expect(play.attributes('title')).toBe('播放音频')
    expect(play.find('[data-testid="delivery-tile-pause-icon"]').exists()).toBe(false)
    w.unmount()
  })

  it('播完自动复位为 ▶ 播放图标并释放互斥占用', async () => {
    const w = mountCard(audioItem, audioNode)
    const audio = w.find('[data-testid="delivery-tile-audio"]')
    const play = w.find('button[data-test="delivery-audio-play-a1"]')
    await play.trigger('click')
    await audio.trigger('play')
    expect(play.attributes('title')).toBe('暂停音频')
    await audio.trigger('ended')
    expect(play.attributes('title')).toBe('播放音频')
    expect(play.find('[data-testid="delivery-tile-pause-icon"]').exists()).toBe(false)
    w.unmount()
  })

  it('两个音频卡互斥：后播者抢占时暂停先播者；卸载时停止仍在播放的音频', async () => {
    const a = mountCard(audioItem, audioNode)
    const b = mountCard(
      textItem({ nodeId: 'a2', nodeType: 'audio', title: '旁白 · 第 2 场' }),
      { id: 'a2', type: 'audio', data: { url: '/api/uploads/x/voice2.mp3' } },
    )
    await a.find('button[data-test="delivery-audio-play-a1"]').trigger('click')
    await a.find('[data-testid="delivery-tile-audio"]').trigger('play')
    expect(a.find('button[data-test="delivery-audio-play-a1"]').attributes('title')).toBe('暂停音频')
    await b.find('button[data-test="delivery-audio-play-a2"]').trigger('click')
    await b.find('[data-testid="delivery-tile-audio"]').trigger('play')
    expect(b.find('button[data-test="delivery-audio-play-a2"]').attributes('title')).toBe('暂停音频')
    expect(pauseSpy).toHaveBeenCalledTimes(1)
    b.unmount()
    expect(pauseSpy).toHaveBeenCalledTimes(2)
    a.unmount()
  })

  it('无 url 时不渲染死播放按钮，回退静态波形图标', () => {
    const w = mountCard(audioItem, { id: 'a1', type: 'audio', data: { durationMs: 65000 } })
    expect(w.find('button[data-testid="delivery-tile-play"]').exists()).toBe(false)
    expect(w.find('[data-testid="delivery-tile-icon-audio"]').exists()).toBe(true)
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('1:05')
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
    expect(card.find('[data-test="delivery-add-i1"]').attributes('title')).toBe('加入 Agent 引用')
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
    expect(card.find('[data-test="delivery-add-v1"]').attributes('title')).toBe('加入 Agent 引用')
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

describe('AgentDeliveryLongCard — 默认标题与默认图标（2026-12-31 默认值治理）', () => {
  it('通用产物图标改为中性资产盒 glyph（不再是方框加号「添加」语义）', () => {
    const w = mountCard(textItem({ nodeId: 'u1', nodeType: 'mystery', title: '未知产物' }), null)
    const html = w.find('[data-testid="delivery-tile-icon-unknown"]').html()
    expect(html, '中性产物 icon（package box）').toContain('M12 22V12')
    expect(html, '旧方框＋号（添加语义）已移除').not.toContain('M8 12h8M12 8v8')
    w.unmount()
  })

  it('标题为空 ⇒ 回落类型默认名（音频），副标题同文时隐藏不重复渲染', () => {
    const w = mountCard(
      textItem({ nodeId: 'a1', nodeType: 'audio', title: '' }),
      { id: 'a1', type: 'audio', data: { url: '/api/uploads/x/voice.mp3' } },
    )
    expect(w.find('[data-testid="delivery-tile-name"]').text()).toBe('音频')
    expect(w.find('.delivery-text-card__subtitle').exists(), '不出现「音频 / 音频」两行同文').toBe(false)
    expect(w.find('[data-test="delivery-locate-a1"]').attributes('aria-label')).toBe('在画布中定位 音频')
    w.unmount()
  })

  it('未知类型且标题为空 ⇒ 标题与副标题都兜底「产物」，副标题隐藏', () => {
    const w = mountCard(textItem({ nodeId: 'u2', nodeType: 'mystery', title: '   ' }), null)
    expect(w.find('[data-testid="delivery-tile-name"]').text()).toBe('产物')
    expect(w.find('.delivery-text-card__subtitle').exists()).toBe(false)
    w.unmount()
  })

  it('标题与副标题不同文时副标题照常渲染（已有语义零回归）', () => {
    const w = mountCard(
      textItem({ nodeId: 'a2', nodeType: 'audio', title: '' }),
      { id: 'a2', type: 'audio', data: { durationMs: 65000 } },
    )
    expect(w.find('[data-testid="delivery-tile-name"]').text()).toBe('音频')
    expect(w.find('.delivery-text-card__subtitle').text()).toBe('1:05')
    w.unmount()
  })
})
