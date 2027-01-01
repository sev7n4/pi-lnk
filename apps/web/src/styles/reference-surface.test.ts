/**
 * 参考表面守卫（2026-12-31）——「设置 / 偏好 / 弹层卡片面」的形状令牌 + 原语唯一性 + 棘轮。
 *
 * 规格：docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md §6
 * 判据：
 *   S1 形状令牌存在且取参考值
 *   S2 黄金参考页（FontSizeSettingsPanel）只由原语拼装，无形状字面量
 *   S3 开关唯一性棘轮：role="switch" 只许出现在 AppSwitch 与存量白名单（只减不增）
 *   S4 滑槽唯一性棘轮：type="range" 只许出现在 AppSlider（2027-01-01 B1 白名单清零）
 *   S5 圆角字面量棘轮：border-radius:<n>px 全仓计数 ≤ 基线（只减不增）
 *   S6 滑槽拇指对比度：白实心 + 双主题成对描边，不得回退与卡片同色的 surface-base
 *   S7 弹层次级 pill：设置面不再出现方角 el-button type="primary"，收敛到 AppPillButton tone="plain"
 *   S8 B2 B/C/D 卡片与气泡面圆角：消费 --lnk-radius-card / --lnk-radius-bubble，不得回退字面量
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..')
const TOKENS = readFileSync(join(HERE, 'design-tokens.css'), 'utf8')

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, exts))
    else if (exts.some((e) => entry.name.endsWith(e))) out.push(full)
  }
  return out
}

const VUE_FILES = walk(SRC, ['.vue'])

/**
 * 开关存量白名单（2027-01-01 清空：AutoApprovePanel / VideoSettingsSelector / SkillDiscoverPanel
 * 迁移到 AppSwitch 后，全站开关唯一实现 = components/ui/AppSwitch.vue）。只减不增。
 */
const SWITCH_ALLOWLIST: string[] = []

/**
 * 滑槽存量白名单（2027-01-01 P3 · B1 清空：9 处画布工具滑槽全部迁到 AppSlider 后，
 * 全站滑槽唯一实现 = components/ui/AppSlider.vue）。只减不增。
 */
const SLIDER_ALLOWLIST: string[] = []

/** 圆角字面量基线（2026-12-31 实测 256 → 2027-01-01 B3 实测 255 → B2 B/C/D 实测 236，只减不增）。 */
const RADIUS_LITERAL_BASELINE = 236

describe('参考表面 · 形状令牌（S1）', () => {
  const expected: Array<[string, RegExp]> = [
    ['--lnk-radius-card', /--lnk-radius-card:\s*20px/],
    ['--lnk-radius-bubble', /--lnk-radius-bubble:\s*14px/],
    ['--lnk-card-pad', /--lnk-card-pad:\s*var\(--lnk-space-4\)/],
    ['--lnk-card-gap', /--lnk-card-gap:\s*var\(--lnk-space-3\)/],
    ['--lnk-switch-width', /--lnk-switch-width:\s*44px/],
    ['--lnk-switch-height', /--lnk-switch-height:\s*26px/],
    ['--lnk-switch-knob', /--lnk-switch-knob:\s*20px/],
    ['--lnk-switch-inset', /--lnk-switch-inset:\s*3px/],
    ['--lnk-switch-travel', /--lnk-switch-travel:\s*18px/],
    ['--lnk-pill-height', /--lnk-pill-height:\s*36px/],
    ['--lnk-pill-height-sm', /--lnk-pill-height-sm:\s*24px/],
    ['--lnk-pill-pad-x-sm', /--lnk-pill-pad-x-sm:\s*var\(--lnk-space-3\)/],
    ['--lnk-circle-control', /--lnk-circle-control:\s*40px/],
    ['--lnk-slider-thumb', /--lnk-slider-thumb:\s*24px/],
    ['--lnk-slider-track', /--lnk-slider-track:\s*2px/],
    ['--lnk-slider-thumb-border', /--lnk-slider-thumb-border:\s*rgba\(/],
  ]
  it('形状令牌全部定义且取值等于参考表面', () => {
    for (const [name, re] of expected) {
      expect(TOKENS, `${name} 未定义或取值漂移`).toMatch(re)
    }
  })
})

describe('参考表面 · 滑槽拇指对比度（S6）', () => {
  const SLIDER = readFileSync(join(SRC, 'components', 'ui', 'AppSlider.vue'), 'utf8')

  it('webkit / moz 双引擎拇指均为白实心 + 专用描边 + shadow-sm，不得回退 surface-base', () => {
    for (const engine of ['webkit', 'moz'] as const) {
      const block = SLIDER.match(new RegExp(`::-${engine}-[a-z-]*thumb\\s*\\{([\\s\\S]*?)\\}`))?.[1]
      expect(block, `AppSlider 缺少 ::-${engine}-thumb 规则块`).toBeTruthy()
      expect(block, `${engine} 拇指必须填充 --lnk-text-on-accent（白实心），不得与卡片 surface-base 同色`).toMatch(
        /background:\s*var\(--lnk-text-on-accent\)/,
      )
      expect(block, `${engine} 拇指必须使用 --lnk-slider-thumb-border 描边`).toMatch(
        /border:\s*1px solid var\(--lnk-slider-thumb-border\)/,
      )
      expect(block, `${engine} 拇指必须保留 --lnk-shadow-sm`).toMatch(/box-shadow:\s*var\(--lnk-shadow-sm\)/)
      expect(block, `${engine} 拇指不得回退到与卡片同色的 --lnk-surface-base`).not.toContain('--lnk-surface-base')
    }
  })

  it('--lnk-slider-thumb-border 深浅成对且亮色足够实，--lnk-text-on-accent 双主题恒白', () => {
    const borders = [...TOKENS.matchAll(/--lnk-slider-thumb-border:\s*rgba\([^)]*,\s*([\d.]+)\s*\)/g)].map(
      (m) => Number(m[1]),
    )
    expect(borders, '令牌须在深色块与浅色块成对定义（各一次）').toHaveLength(2)
    expect(borders[0], '深色拇指描边 alpha 不足').toBeGreaterThanOrEqual(0.25)
    expect(borders[1], '浅色白拇指压白卡，描边 alpha 必须 ≥0.40 才可与卡片分离').toBeGreaterThanOrEqual(0.4)

    const onAccent = [...TOKENS.matchAll(/--lnk-text-on-accent:\s*(#[0-9a-fA-F]{6})/g)].map((m) =>
      m[1]!.toLowerCase(),
    )
    expect(onAccent, '--lnk-text-on-accent 须双主题成对定义').toHaveLength(2)
    expect(onAccent, '拇指白实心须双主题恒白，与 AppSwitch 旋钮同族').toEqual(['#ffffff', '#ffffff'])
  })
})

describe('参考表面 · 黄金参考页只拼原语（S2）', () => {
  const SFC = readFileSync(join(SRC, 'components', 'settings', 'FontSizeSettingsPanel.vue'), 'utf8')

  it('五个原语全部消费', () => {
    for (const name of ['AppCard', 'AppSwitch', 'AppSlider', 'AppPillButton', 'AppIconButton']) {
      expect(SFC, `FontSizeSettingsPanel 必须消费 ${name}`).toContain(name)
    }
    expect(SFC).toContain("from '@/components/ui'")
  })

  it('不得回写形状字面量（圆角 px / 开关尺寸 / 手写 role=switch / type=range）', () => {
    expect(SFC).not.toMatch(/border-radius:\s*\d+px/)
    expect(SFC).not.toContain('role="switch"')
    expect(SFC).not.toContain('type="range"')
    expect(SFC).not.toContain('width: 44px')
    expect(SFC).not.toContain('height: 26px')
  })
})

describe('参考表面 · 原语唯一性棘轮（S3 / S4）', () => {
  it('S3: role="switch" 只出现在 AppSwitch 与白名单（只减不增）', () => {
    const holders = VUE_FILES.filter((f) => readFileSync(f, 'utf8').includes('role="switch"')).map((f) =>
      relative(SRC, f),
    )
    const unexpected = holders.filter(
      (f) => f !== 'components/ui/AppSwitch.vue' && !SWITCH_ALLOWLIST.includes(f),
    )
    expect(unexpected, `新增开关必须复用 @/components/ui 的 AppSwitch，不得手写 role="switch"`).toEqual([])
    // 白名单只能收缩：迁走的文件必须从白名单删除
    const stale = SWITCH_ALLOWLIST.filter(
      (f) => !readFileSync(join(SRC, f), 'utf8').includes('role="switch"'),
    )
    expect(stale, '白名单里的文件已不再手写开关，请从 SWITCH_ALLOWLIST 删除').toEqual([])
  })

  it('S4: type="range" 只出现在 AppSlider 与白名单（只减不增）', () => {
    const holders = VUE_FILES.filter((f) => readFileSync(f, 'utf8').includes('type="range"')).map((f) =>
      relative(SRC, f),
    )
    const unexpected = holders.filter(
      (f) => f !== 'components/ui/AppSlider.vue' && !SLIDER_ALLOWLIST.includes(f),
    )
    expect(unexpected, `新增滑槽必须复用 @/components/ui 的 AppSlider，不得手写 type="range"`).toEqual([])
    const stale = SLIDER_ALLOWLIST.filter(
      (f) => !readFileSync(join(SRC, f), 'utf8').includes('type="range"'),
    )
    expect(stale, '白名单里的文件已不再手写滑槽，请从 SLIDER_ALLOWLIST 删除').toEqual([])
  })
})

describe('参考表面 · 圆角字面量棘轮（S5）', () => {
  it(`border-radius:<n>px 全仓计数 ≤ ${RADIUS_LITERAL_BASELINE}（只减不增；新代码请消费 --lnk-radius-*）`, () => {
    const files = walk(SRC, ['.vue', '.css'])
    let count = 0
    const offenders: string[] = []
    for (const f of files) {
      const hits = readFileSync(f, 'utf8').match(/border-radius:\s*\d+px/g) ?? []
      if (hits.length) {
        count += hits.length
        offenders.push(`${relative(SRC, f)}:${hits.length}`)
      }
    }
    expect(
      count,
      `圆角字面量超出基线 ${RADIUS_LITERAL_BASELINE}（当前 ${count}）。新增代码请用 var(--lnk-radius-card) 等令牌；` +
        `若本次是迁移减少，请同步下调 RADIUS_LITERAL_BASELINE。分布：${offenders.join(', ')}`,
    ).toBeLessThanOrEqual(RADIUS_LITERAL_BASELINE)
  })
})

describe('参考表面 · 弹层次级 pill（S7）', () => {
  /** 设置 / 偏好 / 弹层适用面（与 Design_system §3.10 / P3 B3 同口径） */
  const SETTINGS_SURFACE = [
    'components/settings/FontSizeSettingsPanel.vue',
    'components/canvas/ProviderConfigDialog.vue',
    'components/canvas/VideoSettingsSelector.vue',
    'components/canvas/AudioVoiceSettingsSelector.vue',
    'components/agent/AutoApprovePanel.vue',
    'components/skills/SkillDiscoverPanel.vue',
    'components/mobile/ProfilePane.vue',
    'pages/SettingsPage.vue',
    'pages/StoriesPage.vue',
  ]
  const PILL = readFileSync(join(SRC, 'components', 'ui', 'AppPillButton.vue'), 'utf8')
  const DIALOG = readFileSync(join(SRC, 'components', 'canvas', 'ProviderConfigDialog.vue'), 'utf8')

  it('设置面不再出现方角 el-button type="primary"', () => {
    const offenders = SETTINGS_SURFACE.filter((f) =>
      /type\s*=\s*['"]primary['"]/.test(readFileSync(join(SRC, f), 'utf8')),
    )
    expect(offenders, `设置面主/次操作须收敛到 AppPillButton：${offenders.join(', ')}`).toEqual([])
  })

  it('AppPillButton 次级变体消费既有 accent 令牌，不新增字面量颜色', () => {
    expect(PILL).toMatch(/tone\?:\s*'accent'\s*\|\s*'plain'/)
    expect(PILL).toContain("data-tone='plain'")
    for (const token of ['--lnk-accent-subtle', '--lnk-accent-border', '--lnk-accent-text']) {
      expect(PILL, `次级变体须复用既有令牌 ${token}`).toContain(token)
    }
    expect(PILL).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/)
  })

  it('渠道行「保存」消费 tone="plain" size="sm" 次级 pill', () => {
    expect(DIALOG).toMatch(/<AppPillButton[\s\S]{0,160}tone="plain"[\s\S]{0,160}size="sm"[\s\S]{0,120}保存/)
  })
})

describe('参考表面 · B2 B/C/D 卡片与气泡面圆角（S8）', () => {
  /** 用户 2027-01-01 拍板「先做 B、C、D」（A 类画布节点卡暂不动）。 */
  const CONTRACTS: Array<[string, string, string]> = [
    // B 类 · 侧栏 / 抽屉内容卡 → 20px 卡片口径
    ['components/agent/AgentSideRail.vue', '.connector-sheet-card', 'var(--lnk-radius-card)'],
    ['components/agent/AgentSideRail.vue', '.agent-panel-floating', 'var(--lnk-radius-card)'],
    ['components/agent/AgentSideRail.vue', '.thread-history-sheet', 'var(--lnk-radius-card)'],
    ['components/agent/AgentSideRail.vue', '.thread-history-item', 'var(--lnk-radius-card)'],
    ['components/agent/AgentSideRail.vue', '.agent-input-dock', 'var(--lnk-radius-card)'],
    ['components/agent/AgentSideRail.vue', '.attach-card', 'var(--lnk-radius-card) var(--lnk-radius-card) 0 0'],
    ['components/media/MediaInspectorDrawer.vue', '.media-inspector-preview', 'var(--lnk-radius-card)'],
    ['components/media/MediaInspectorDrawer.vue', '.media-inspector-l2', 'var(--lnk-radius-card)'],
    ['components/media/MediaInspectorDrawer.vue', '.media-inspector-diag-tech', 'var(--lnk-radius-card)'],
    // C 类 · 移动端发现页卡片 → 20px 卡片口径
    ['components/mobile/DiscoverPane.vue', '.skeleton-card', 'var(--lnk-radius-card)'],
    ['components/mobile/DiscoverPane.vue', '.row-item', 'var(--lnk-radius-card)'],
    // 用户气泡 + D 类 · 通知 / 气泡小面 → 14px 气泡口径
    ['components/agent/AgentSideRail.vue', '.agent-bubble-user', 'var(--lnk-radius-bubble)'],
    ['components/notice/DockNoticeLayer.vue', '.dock-notice-card', 'var(--lnk-radius-bubble)'],
    ['components/canvas/MultiSelectToolbar.vue', '.group-color-dropdown', 'var(--lnk-radius-bubble)'],
    ['components/canvas/refine/RefineDock.vue', '.refine-dock__select-menu', 'var(--lnk-radius-bubble)'],
    ['components/canvas/refine/RefineOutpaintDock.vue', '.outpaint-dock', 'var(--lnk-radius-bubble)'],
    ['components/canvas/refine/RefineOutpaintDock.vue', '.outpaint-dock__model-menu', 'var(--lnk-radius-bubble)'],
    ['components/canvas/dock-studio/shared/GuidePickerPopover.vue', '.guide-picker-popover', 'var(--lnk-radius-bubble)'],
    ['components/canvas/refine/RefineToolRail.vue', '.refine-rail__fly', 'var(--lnk-radius-bubble)'],
  ]

  it.each(CONTRACTS)('%s %s 消费 %s，无圆角字面量回退', (rel, selector, expected) => {
    const src = readFileSync(join(SRC, rel), 'utf8')
    const re = new RegExp(
      `^[ \\t]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^{}]*)\\}`,
      'gm',
    )
    const blocks = [...src.matchAll(re)].filter((m) => /border-radius\s*:/.test(m[1] ?? ''))
    expect(blocks, `${rel} 缺少含 border-radius 的 ${selector} 规则块`).toHaveLength(1)
    const decl = blocks[0]![1]!.match(/border-radius\s*:\s*([^;]+);/)?.[1]?.trim()
    expect(decl, `${rel} ${selector} 圆角漂移`).toBe(expected)
  })
})
