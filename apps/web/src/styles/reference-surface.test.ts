/**
 * 参考表面守卫（2026-12-31）——「设置 / 偏好 / 弹层卡片面」的形状令牌 + 原语唯一性 + 棘轮。
 *
 * 规格：docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md §6
 * 判据：
 *   S1 形状令牌存在且取参考值
 *   S2 黄金参考页（FontSizeSettingsPanel）只由原语拼装，无形状字面量
 *   S3 开关唯一性棘轮：role="switch" 只许出现在 AppSwitch 与存量白名单（只减不增）
 *   S4 滑槽唯一性棘轮：type="range" 只许出现在 AppSlider 与存量白名单（只减不增）
 *   S5 圆角字面量棘轮：border-radius:<n>px 全仓计数 ≤ 基线（只减不增）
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

/** 开关存量白名单（2026-12-31 迁移 ProviderConfigDialog / ProfilePane / FontSizeSettingsPanel 后剩余 3 处）。只减不增。 */
const SWITCH_ALLOWLIST = [
  'components/agent/AutoApprovePanel.vue',
  'components/canvas/VideoSettingsSelector.vue',
  'components/skills/SkillDiscoverPanel.vue',
]

/** 滑槽存量白名单（迁移 FontSizeSettingsPanel 后剩余 12 处）。只减不增。 */
const SLIDER_ALLOWLIST = [
  'components/agent/presentation/NodeViewerView.vue',
  'components/canvas/NodeElementEditOverlay.vue',
  'components/canvas/VideoSettingsSelector.vue',
  'components/canvas/AudioVoiceSettingsSelector.vue',
  'components/canvas/AnnotateOverlay.vue',
  'components/canvas/NodeInpaintOverlay.vue',
  'components/canvas/CanvasBottomLeftControls.vue',
  'components/canvas/VideoTimelineCard.vue',
  'components/canvas/refine/InpaintPanel.vue',
  'components/canvas/refine/CropToolPanel.vue',
  'components/canvas/refine/RefineSelectionPanel.vue',
  'pages/StoriesPage.vue',
]

/** 圆角字面量基线（2026-12-31 实测 256，只减不增）。 */
const RADIUS_LITERAL_BASELINE = 256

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
    ['--lnk-circle-control', /--lnk-circle-control:\s*40px/],
    ['--lnk-slider-thumb', /--lnk-slider-thumb:\s*24px/],
    ['--lnk-slider-track', /--lnk-slider-track:\s*2px/],
  ]
  it('形状令牌全部定义且取值等于参考表面', () => {
    for (const [name, re] of expected) {
      expect(TOKENS, `${name} 未定义或取值漂移`).toMatch(re)
    }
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
