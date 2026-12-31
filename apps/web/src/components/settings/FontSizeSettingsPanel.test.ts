import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import FontSizeSettingsPanel from './FontSizeSettingsPanel.vue'
import { usePreferences, __resetForTest } from '@/composables/usePreferences'

function mountPanel() {
  return mount(FontSizeSettingsPanel, { attachTo: document.body })
}

beforeEach(() => {
  __resetForTest()
  document.documentElement.setAttribute('data-theme', 'dark')
  vi.restoreAllMocks()
})

describe('FontSizeSettingsPanel — 复刻「字体大小」二级页', () => {
  it('渲染设计稿要求的全部元素：标题/确认/预览卡/跟随系统/五档滑槽', () => {
    const w = mountPanel()
    expect(w.get('h2').text()).toBe('字体大小')
    expect(w.find('[data-testid="font-size-confirm"]').exists()).toBe(true)
    expect(w.find('[data-testid="font-size-back"]').exists()).toBe(true)
    // 预览卡文案（逐字对齐设计稿）
    expect(w.text()).toContain('帮我预览一下字号大小')
    expect(w.text()).toContain(
      '你可以通过拖动下面的滑块来设置字号大小。设置后会改变全局的字号大小，如果在使用过程中遇到问题，可以向我们反馈。',
    )
    // 跟随系统
    expect(w.text()).toContain('跟随系统')
    expect(w.text()).toContain('开启后字体大小将跟随系统设置')
    // 五档滑槽：range max=4，5 个刻度，默认第 2 档「标准」
    const range = w.get<HTMLInputElement>('[data-testid="font-size-range"]')
    expect(range.attributes('min')).toBe('0')
    expect(range.attributes('max')).toBe('4')
    expect(range.element.value).toBe('1')
    expect(w.findAll('.app-slider-tick')).toHaveLength(5)
    expect(w.get('[data-testid="font-size-current-label"]').text()).toBe('标准')
    expect(w.find('.fs-a--min').exists()).toBe(true)
    expect(w.find('.fs-a--max').exists()).toBe(true)
    w.unmount()
  })

  it('拖动滑槽只改草稿：预览倍率与当前档标签即时变化，未确认不落盘', async () => {
    const w = mountPanel()
    const prefs = usePreferences()
    await w.get('[data-testid="font-size-range"]').setValue('3')
    await nextTick()
    expect(w.get('[data-testid="font-size-current-label"]').text()).toBe('特大')
    // 预览因子 = 草稿倍率 / 已生效倍率 = 1.2 / 1
    expect((w.get('.fs-body').element as HTMLElement).style.getPropertyValue('--preview-factor')).toBe('1.2')
    // 草稿态不写偏好、不写全局变量
    expect(prefs.value.fontSizeLevel).toBe(1)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('')
    w.unmount()
  })

  it('确认：写入偏好 + 写 --lnk-font-scale + emit confirmed（预览按新倍率生效）', async () => {
    const w = mountPanel()
    const prefs = usePreferences()
    await w.get('[data-testid="font-size-range"]').setValue('3')
    await w.get('[data-testid="font-size-confirm"]').trigger('click')
    expect(prefs.value.fontSizeLevel).toBe(3)
    expect(prefs.value.fontSizeFollowSystem).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('1.2')
    expect(w.emitted('confirmed')).toHaveLength(1)
    w.unmount()
  })

  it('返回：丢弃草稿，不写偏好、不写全局变量', async () => {
    const w = mountPanel()
    const prefs = usePreferences()
    await w.get('[data-testid="font-size-range"]').setValue('4')
    await w.get('[data-testid="font-size-back"]').trigger('click')
    expect(prefs.value.fontSizeLevel).toBe(1)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('')
    expect(w.emitted('close')).toHaveLength(1)
    expect(w.emitted('confirmed')).toBeUndefined()
    w.unmount()
  })

  it('跟随系统：开关切换 ⇒ 滑槽禁用、档位回显系统倍率最近档、确认写入 followSystem', async () => {
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ fontSize: '20px' } as CSSStyleDeclaration)
    const w = mountPanel()
    const prefs = usePreferences()
    const sw = w.get('[data-testid="font-size-follow-switch"]')
    expect(sw.attributes('aria-checked')).toBe('false')
    expect(w.get('[data-testid="font-size-range"]').attributes('disabled')).toBeUndefined()

    await sw.trigger('click')
    expect(sw.attributes('aria-checked')).toBe('true')
    expect(w.get('[data-testid="font-size-range"]').attributes('disabled')).toBeDefined()
    // 系统 20px/16px = 1.25 → 最近档 1.2「特大」；预览因子 1.25 / 1 = 1.25
    expect(w.get('[data-testid="font-size-current-label"]').text()).toBe('特大')
    expect((w.get('.fs-body').element as HTMLElement).style.getPropertyValue('--preview-factor')).toBe('1.25')

    await w.get('[data-testid="font-size-confirm"]').trigger('click')
    expect(prefs.value.fontSizeFollowSystem).toBe(true)
    expect(document.documentElement.style.getPropertyValue('--lnk-font-scale')).toBe('1.25')
    w.unmount()
  })

  it('双主题：样式全部消费 --lnk-* 语义令牌，无硬编码颜色（表面/形状由原语承载）', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/settings/FontSizeSettingsPanel.vue'), 'utf8')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/rgba?\(/)
    expect(src).not.toContain('text-white')
    expect(src).toContain('var(--lnk-surface-canvas)')
    expect(src).toContain('var(--lnk-text-primary)')
    // 卡片表面 / 描边 / 圆角已收敛到 AppCard 原语（2026-12-31 参考表面）
    const card = readFileSync(resolve(process.cwd(), 'src/components/ui/AppCard.vue'), 'utf8')
    expect(card).toContain('var(--lnk-surface-base)')
    expect(card).toContain('var(--lnk-radius-card)')
    expect(card).toContain('var(--lnk-border-subtle)')
  })
})
