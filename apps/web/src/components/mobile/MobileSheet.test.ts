// MobileSheet 可选导航扩展（模型选择卡 iOS 化 R1）：back 按钮 + headerActions 插槽。
// 纯静态契约 + 挂载断言：守卫「可选插槽零破坏存量调用点」+「设置按钮插槽存在」。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import MobileSheet from './MobileSheet.vue'

const here = dirname(fileURLToPath(import.meta.url))
const sfc = readFileSync(join(here, 'MobileSheet.vue'), 'utf8')

describe('MobileSheet optional back button and header actions slot', () => {
  it('declares showBack prop and back emit', () => {
    expect(sfc).toMatch(/showBack\?:\s*boolean/)
    expect(sfc).toMatch(/back:\s*\[\]/)
  })

  it('renders back button only when showBack is true, with a11y and touch target', () => {
    expect(sfc).toContain('v-if="showBack"')
    expect(sfc).toContain('data-testid="m-sheet-back"')
    expect(sfc).toContain('aria-label="返回"')
    expect(sfc).toContain('@click="emit(\'back\')"')
  })

  it('exposes headerActions slot before the close button and keeps slot optional', () => {
    expect(sfc).toContain('<slot name="headerActions" />')
    const slotAt = sfc.indexOf('<slot name="headerActions" />')
    const closeAt = sfc.indexOf('class="m-sheet-close"')
    expect(slotAt).toBeGreaterThan(-1)
    expect(closeAt).toBeGreaterThan(-1)
    expect(slotAt).toBeLessThan(closeAt)
  })

  it('keeps swipeToDismiss default true (存量手势零回归)', () => {
    expect(sfc).toMatch(/swipeToDismiss:\s*true/)
    expect(sfc).toContain('DISMISS_THRESHOLD_PX = 80')
  })
})

describe('MobileSheet panelDocked（2026-12-17 参数微调桌面形态）', () => {
  it('declares panelDocked prop defaulting false (存量调用点满宽零回归)', () => {
    expect(sfc).toMatch(/panelDocked\?:\s*boolean/)
    expect(sfc).toMatch(/panelDocked:\s*false/)
    expect(sfc).toContain(":class=\"{ 'is-panel-docked': panelDocked }\"")
  })

  it('docked 样式：贴左 + 限宽到侧栏变量（含 100vw 上限兜底）', () => {
    expect(sfc).toMatch(/\.m-sheet-root\.is-panel-docked\s*\{[^}]*justify-content:\s*flex-start/)
    expect(sfc).toMatch(/width:\s*min\(var\(--lnk-agent-panel-w,\s*500px\),\s*100vw\)/)
  })

  it('docked 左上角清零圆角（消除贴左缺口，右上角保留）', () => {
    // docked 规则块内必须有 border-top-left-radius: 0；[^}]* 锁定在该块内不外溢
    expect(sfc).toMatch(
      /\.m-sheet-root\.is-panel-docked\s*\.m-sheet\s*\{[^}]*border-top-left-radius:\s*0\s*;/,
    )
    // 基础样式仍给上方双圆角 ⇒ docked 下右上角圆角保留，未被整体清零
    expect(sfc).toMatch(
      /border-radius:\s*var\(--lnk-radius-2xl\)\s+var\(--lnk-radius-2xl\)\s+0\s+0/,
    )
  })

  it('scrim 仍铺满全屏——只收窄面板不动遮罩', () => {
    expect(sfc).toMatch(/\.m-sheet-scrim\s*\{[^}]*inset:\s*0/)
  })

  it('挂载：panelDocked 决定 root 的 is-panel-docked class', () => {
    const docked = mount(MobileSheet, {
      props: { panelDocked: true, title: '参数微调' },
      global: { stubs: { teleport: true } },
    })
    expect(docked.find('.m-sheet-root').classes()).toContain('is-panel-docked')
    const plain = mount(MobileSheet, {
      props: { title: '普通' },
      global: { stubs: { teleport: true } },
    })
    expect(plain.find('.m-sheet-root').classes()).not.toContain('is-panel-docked')
  })
})
