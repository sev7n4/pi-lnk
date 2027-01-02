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

  it('C-1 去重：封面不再叠加标题角标，title/excerpt/compact props 已移除', () => {
    expect(src).not.toContain('canvas-cover-fallback-caption')
    expect(src).not.toContain('title?: string')
    expect(src).not.toContain('excerpt?: string')
    expect(src).not.toContain('compact?: boolean')
    expect(src).not.toContain('{{ caption }}')
  })

  it('C-2 构图：印章恒居中且尺寸走控件令牌，SVG 紫圆与印章不叠压', () => {
    expect(src).toContain('inset-0 flex items-center justify-center')
    expect(src).toContain('var(--lnk-control-md)')
    const circle = src.match(/<circle cx="(\d+)" cy="(\d+)" r="(\d+)"/)
    expect(circle).not.toBeNull()
    const [, cx, cy, r] = circle!.map(Number)
    // 印章中心 (160,120)、半宽 20；留 8px 呼吸间距，避免圆方叠压
    expect(Math.hypot(cx - 160, cy - 120)).toBeGreaterThan(r + 20 + 8)
  })

  it('C-2 seed 纸纹：消费侧放大墨点 alpha 与半径，仍走 overlay-rgb 通道', () => {
    expect(src).toContain('d.alpha *')
    expect(src).toContain('d.r *')
    expect(src).toContain('rgb(var(--lnk-overlay-rgb) /')
  })
})
