import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, 'CanvasCoverFallback.vue'), 'utf8')

/** C-5：平台默认图必须是内联 SVG（消费 L2/L3 令牌），不是外部静态图或写死色值。 */
describe('CanvasCoverFallback 平台默认图（C-5）', () => {
  it('保留 absolute inset-0 兜底契约与 data-testid（防黑屏回归）', () => {
    expect(src).toContain('absolute inset-0 overflow-hidden bg-surface-sunken')
    expect(src).toContain('data-testid="canvas-cover-fallback"')
  })

  it('内联 SVG 平台默认图，仅消费 L2/L3 令牌（无新增 hex / rgba / L1 色板）', () => {
    expect(src).toMatch(/<svg[\s\S]*?<\/svg>/)
    expect(src).toContain('var(--lnk-overlay-rgb)')
    expect(src).toContain('var(--lnk-accent-subtle)')
    expect(src).toContain('var(--lnk-accent-border)')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/\brgba\(/)
    expect(src).not.toMatch(/--lnk-palette-/)
  })

  it('有项目标题时叠加引文角标，mobile compact 模式不叠文字', () => {
    expect(src).toContain('data-testid="canvas-cover-fallback-caption"')
    expect(src).toContain('{{ caption }}')
    expect(src).toContain('compact?: boolean')
  })
})
