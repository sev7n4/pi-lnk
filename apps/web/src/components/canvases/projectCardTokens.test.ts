import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(here, p), 'utf8')

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '')
}

const FILES = [
  '../../pages/CanvasesPage.vue',
  'ProjectGrid.vue',
  'ProjectList.vue',
  'ProjectCardMenu.vue',
  'ProjectCoverPicker.vue',
  '../workflow/CanvasCoverFallback.vue',
]

/** D-1：创作空间页面相关组件的 design-tokens 迁移护栏（只许减不许增）。 */
describe('创作空间 design-tokens 迁移（D-1）', () => {
  it('零 4px 网格违规与非标准描边', () => {
    for (const f of FILES) {
      const src = stripComments(read(f))
      expect(src, f).not.toMatch(/px-2\.5\b/)
      expect(src, f).not.toMatch(/py-1\.5\b/)
      expect(src, f).not.toMatch(/padding:\s*2px\s+6px/)
      expect(src, f).not.toMatch(/border:\s*0\.5px/)
      expect(src, f).not.toMatch(/min-height:\s*210px/)
      expect(src, f).not.toMatch(/width:\s*22px|height:\s*22px/)
      expect(src, f).not.toMatch(/width:\s*40px|height:\s*40px/)
    }
  })

  it('零新增 hex / rgba / L1 色板直接引用', () => {
    for (const f of FILES) {
      const src = stripComments(read(f))
      expect(src, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src, f).not.toMatch(/\brgba\(/)
      expect(src, f).not.toMatch(/--lnk-ink-\d+/)
    }
  })

  it('圆角、阴影与过渡消费 L2/L3 令牌', () => {
    const grid = stripComments(read('ProjectGrid.vue'))
    const menu = stripComments(read('ProjectCardMenu.vue'))
    const fallback = stripComments(read('../workflow/CanvasCoverFallback.vue'))
    expect(grid).toContain('var(--lnk-radius-')
    expect(grid).toContain('var(--lnk-duration-fast)')
    expect(menu).toContain('var(--lnk-radius-')
    expect(menu).toContain('var(--lnk-shadow-lg)')
    expect(fallback).toContain('var(--lnk-control-md)')
  })
})
