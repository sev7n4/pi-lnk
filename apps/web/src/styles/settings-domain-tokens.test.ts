import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, rel), 'utf8')

/** 剥注释，避免迁移说明里的历史字符串让断言假红。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '')

describe('settings domain wiring + tokens (2026-11-19 入口收敛 + design-tokens + 返工迁至 /settings)', () => {
  it('R1: PC 画布竖轨不再暴露设置入口', () => {
    const dock = strip(read('../components/canvas/NodePanelDock.vue'))
    expect(dock).not.toContain('open-settings')
    expect(dock).not.toContain('模型服务配置')

    const page = strip(read('../pages/CanvasPage.vue'))
    expect(page).not.toContain('@open-settings')
  })

  it('R1: 移动端模型配置入口仍接线到同一弹层', () => {
    const page = strip(read('../pages/CanvasPage.vue'))
    expect(page).toContain('open-model-settings')
    expect(page).toContain('<ProviderConfigDialog v-model="showModelSettings" />')

    const pane = strip(read('../components/mobile/ProfilePane.vue'))
    expect(pane).toContain("emit('open-model-settings')")
  })

  it('R2: 设置入口在头像一级菜单，个人中心不再有设置 Tab（2026-11-19 返工）', () => {
    // 头像菜单：一级「设置」项 → 独立 /settings 路由
    const menu = strip(read('../components/account/AccountUserMenu.vue'))
    expect(menu).toContain('data-testid="account-settings"')
    expect(menu).toContain("router.push('/settings')")

    const router = strip(read('../router/index.ts'))
    expect(router).toContain("path: '/settings'")
    expect(router).toContain('SettingsPage.vue')

    const settingsPage = strip(read('../pages/SettingsPage.vue'))
    expect(settingsPage).toContain('data-testid="theme-option-light"')
    expect(settingsPage).toContain('data-testid="theme-option-dark"')
    expect(settingsPage).toContain('data-testid="open-model-settings"')
    expect(settingsPage).toContain('setTheme')

    // 反转判据：个人中心不得回退到「设置」Tab / 面板
    const profile = strip(read('../pages/ProfilePage.vue'))
    expect(profile).not.toContain('panel-settings')
    expect(profile).not.toContain('data-testid="open-model-settings"')
    expect(profile).not.toContain("['settings', '设置']")
  })

  it('R5: 外观双选项用不变式预览令牌 + 稳定 accent 选中态', () => {
    const sfc = strip(read('../pages/SettingsPage.vue'))
    // 缩略预览：恒白/恒深的不变式 L2（不随主题翻转），符合「禁引用 L1」硬规则
    expect(sfc).toContain('--lnk-stamp-face-on-signature')
    expect(sfc).toContain('--lnk-stamp-ink-on-signature')
    expect(sfc).toContain('--lnk-surface-signature')
    // 选中态：主题稳定的 accent 三件套
    expect(sfc).toContain('--lnk-accent-border')
    expect(sfc).toContain('--lnk-accent-subtle')
    expect(sfc).toContain('accent-text')
    // 禁用会随主题翻转的 hi-bg/hi-text 于外观选中态
    expect(sfc).not.toContain('hi-bg')
    expect(sfc).not.toContain('hi-text')
  })

  it('R2b: useCanvasTheme 暴露 setTheme 且复用现有 ref/watch 链路', () => {
    const sfc = strip(read('../composables/useCanvasTheme.ts'))
    expect(sfc).toContain('function setTheme')
    expect(sfc).toContain('theme.value = value')
    expect(sfc).toContain('setTheme')
    // 不得引入第二个真相源：仍只有一条 watch(theme) 落地链路
    expect(sfc.match(/watch\(theme/g) ?? []).toHaveLength(1)
  })

  it('R3: 配置弹层无遗留 --neo-* 旧令牌', () => {
    const sfc = read('../components/canvas/ProviderConfigDialog.vue')
    expect(sfc.match(/--neo-/g) ?? []).toHaveLength(0)
  })

  it('R4: 弹层有真实标题作为可访问名，且未禁用 Esc 关闭', () => {
    const sfc = read('../components/canvas/ProviderConfigDialog.vue')
    // Element Plus 把 attrs 透传到内层 .el-dialog：自定义标题 id + aria-labelledby 必须成对存在，
    // 且不能假定能覆盖 role=dialog 外层由库自行生成的 el-id-*（上游行为，不由本项目修）。
    expect(sfc).toContain('id="provider-config-title"')
    expect(sfc).toContain('aria-labelledby="provider-config-title"')
    expect(sfc).toContain('aria-label="配置与用户偏好"')
    expect(sfc).not.toContain(':close-on-press-escape="false"')
  })
})

/* ---------------- 2026-12-27：Element Plus ↔ design tokens 深色适配 ---------------- */

/** 解析 design-tokens.css 的 :root / dark / light 三块，用于把 L2 令牌解析到实色 hex。 */
function parseTokenBlocks(css: string) {
  const blocks: Record<'base' | 'dark' | 'light', Map<string, string>> = {
    base: new Map(),
    dark: new Map(),
    light: new Map(),
  }
  for (const rule of postcss.parse(css).nodes) {
    if (rule.type !== 'rule') continue
    const sel = (rule as unknown as { selector: string }).selector
    const target =
      sel.includes("data-theme='light'") ? 'light'
      : sel.includes("data-theme='dark'") ? 'dark'
      : sel.trim() === ':root' ? 'base'
      : null
    if (!target) continue
    for (const node of (rule as unknown as { nodes: Array<{ type: string; prop?: string; value?: string }> }).nodes) {
      if (node.type === 'decl' && node.prop?.startsWith('--') && node.value) {
        blocks[target].set(node.prop, node.value.trim())
      }
    }
  }
  return blocks
}

/** 递归解 var() 到 6 位 hex；rgba/gradient 等无法单值比较的返回 null。 */
function resolveHex(name: string, blocks: ReturnType<typeof parseTokenBlocks>, theme: 'dark' | 'light', depth = 0): string | null {
  if (depth > 8) return null
  const raw = blocks[theme].get(name) ?? blocks.base.get(name)
  if (!raw) return null
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase()
  const m = /^var\(\s*(--[a-z0-9-]+)\s*\)$/.exec(raw)
  return m ? resolveHex(m[1]!, blocks, theme, depth + 1) : null
}

function contrastHex(a: string, b: string): number {
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16)
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const MAIN_CSS = read('../styles/main.css')
const TOKEN_BLOCKS = parseTokenBlocks(read('./design-tokens.css'))
const EL_DECLS = new Map<string, string>()
for (const rule of postcss.parse(MAIN_CSS).nodes) {
  // 特异性必须高于 element-plus/theme-chalk/base.css 的 :root（其加载顺序在后）
  if (rule.type !== 'rule' || (rule as unknown as { selector: string }).selector.trim() !== ':root[data-theme]') continue
  for (const node of (rule as unknown as { nodes: Array<{ type: string; prop?: string; value?: string }> }).nodes) {
    if (node.type === 'decl' && node.prop?.startsWith('--el-') && node.value) {
      EL_DECLS.set(node.prop, node.value.trim())
    }
  }
}

describe('Element Plus ↔ design tokens 桥接（2026-12-27 深色主题弹层可读性）', () => {
  const REQUIRED = [
    '--el-bg-color', '--el-bg-color-overlay', '--el-fill-color-blank',
    '--el-text-color-primary', '--el-text-color-regular', '--el-text-color-secondary',
    '--el-text-color-placeholder', '--el-border-color', '--el-color-primary',
    '--el-color-danger', '--el-mask-color', '--el-overlay-color',
  ]

  it('R6: 关键 --el-* 变量必须接线，且只允许引用已定义的 L2/L3 --lnk-* 令牌', () => {
    expect(EL_DECLS.size, 'main.css 的 :root 中必须解析出 --el-* 桥接声明').toBeGreaterThan(20)
    for (const key of REQUIRED) {
      expect(EL_DECLS.get(key), `缺少桥接变量 ${key}`).toBeTruthy()
    }
    for (const [key, value] of EL_DECLS) {
      if (key === '--el-border') continue
      const m = /^var\(\s*(--lnk-[a-z0-9-]+)\s*\)$/.exec(value)
      expect(m, `${key} 的值 "${value}" 必须直接引用单个 --lnk-* 令牌（禁硬编码色 / L1 色板）`).toBeTruthy()
      const lnk = m![1]!
      expect(lnk, `${key} 不得直连 L1 色板 ${lnk}`).not.toMatch(/^--lnk-(?:ink|purple|cyan|amber|green|red|blue)-\d+$/)
      expect(TOKEN_BLOCKS.dark.has(lnk) || TOKEN_BLOCKS.base.has(lnk), `${key} 引用了未定义令牌 ${lnk}`).toBe(true)
      expect(TOKEN_BLOCKS.light.has(lnk) || TOKEN_BLOCKS.base.has(lnk), `${key} 引用了浅色缺失令牌 ${lnk}`).toBe(true)
    }
  })

  it('R6: 桥接后的文字/表面配对在双主题下均满足 WCAG AA 4.5:1', () => {
    const pairs: Array<[string, string]> = [
      ['--lnk-text-primary', '--lnk-surface-raised'],   // --el-text-color-primary on --el-bg-color
      ['--lnk-text-secondary', '--lnk-surface-base'],   // --el-text-color-regular on --el-fill-color-blank
      ['--lnk-text-muted', '--lnk-surface-raised'],     // --el-text-color-secondary on --el-bg-color
      ['--lnk-text-muted', '--lnk-surface-base'],       // --el-text-color-placeholder on --el-fill-color-blank
    ]
    for (const theme of ['dark', 'light'] as const) {
      for (const [fg, bg] of pairs) {
        const a = resolveHex(fg, TOKEN_BLOCKS, theme)
        const b = resolveHex(bg, TOKEN_BLOCKS, theme)
        expect(a && b, `${theme} 主题需能解析 ${fg} / ${bg} 到实色 hex`).toBeTruthy()
        const ratio = contrastHex(a!, b!)
        expect(ratio, `${theme} 主题 ${fg} 压 ${bg} 仅 ${ratio.toFixed(2)}:1（要求 ≥4.5:1）`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('R7: el-dialog 的自定义 class 落在 .el-dialog 自身，样式必须用复合选择器', () => {
    const dialogs: Array<[string, string]> = [
      ['../components/canvas/ProviderConfigDialog.vue', 'provider-config-dialog'],
      ['../components/membership/MembershipModal.vue', 'membership-dialog'],
      ['../components/membership/TopupModal.vue', 'topup-dialog'],
      ['../pages/StoriesPage.vue', 'story-dialog'],
      ['../components/works/PublishNeoTVDialog.vue', 'publish-dialog'],
    ]
    for (const [file, cls] of dialogs) {
      const sfc = strip(read(file))
      expect(sfc, `${file} 缺少复合选择器 .${cls}.el-dialog（后代选择器永远不匹配）`).toContain(`.${cls}.el-dialog`)
      expect(sfc, `${file} 仍有死选择器 .${cls} .el-dialog {`).not.toMatch(
        new RegExp(`\\.${cls} \\.el-dialog\\s*\\{`),
      )
    }
  })
})
