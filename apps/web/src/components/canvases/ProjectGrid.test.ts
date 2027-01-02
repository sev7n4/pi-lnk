// 规格 §13.3（mobile-web-three-page-topbar-redesign v3）：PC 创作空间网格卡墙。
// 静态契约：两视图（ProjectList 移动 / ProjectGrid PC）只许形态分叉、不许行为分叉——
// 共享数据源（rows+mgr prop）、共享菜单弹层、共享时间口径；卡墙网格用容器自适应列数。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(here, p), 'utf8')
const grid = read('ProjectGrid.vue')
const list = read('ProjectList.vue')
const page = read('../../pages/CanvasesPage.vue')

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/[^\n]*/g, '')
}

describe('ProjectGrid（PC 卡墙 · §13.3/C1）', () => {
  it('网格 = 容器自适应列数 auto-fill minmax(220px, 1fr)', () => {
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(220px,\s*1fr\)\)/)
  })

  it('交互契约与行卡同构：长按多选 + session-card-menu-anchor + 菜单弹层共享', () => {
    expect(grid).toContain('session-card-menu-anchor')
    expect(grid).toContain("@pointerdown=\"$emit('press-start', p.id)\"")
    expect(grid).toContain('data-testid="canvases-row-menu"')
    expect(grid).toContain('<ProjectCardMenu')
    // 菜单弹层唯一出处：两视图都不得内联重命名/副本/删除按钮
    expect(stripComments(grid)).not.toContain('重命名')
    expect(stripComments(list)).not.toContain('重命名')
  })

  it('⛔ 封面 relative 包裹保留（CanvasCoverFallback absolute inset-0 兜底，缺它黑屏）', () => {
    expect(grid).toMatch(/relative block aspect-\[4\/3\]/)
  })

  it('2026-11-20 新建入口：网格首张空白卡 + 圆形徽章，菜单向上弹且卡片不再裁切弹层', () => {
    expect(grid).toContain('data-testid="canvases-create-card"')
    expect(grid).toContain("@click=\"$emit('create')\"")
    expect(grid).toMatch(/project-create-card__disc[^>]*rounded-full/)
    expect(grid).toContain('placement="top"')
    expect(list).not.toContain('placement="top"')
    const menu = read('ProjectCardMenu.vue')
    expect(menu).toContain("placement === 'top' ? 'bottom-8' : 'top-8'")
    // 卡片 wrapper 不再 overflow-hidden（原裁切就是 PC 菜单向下被挡的真凶）
    expect(grid).not.toMatch(/session-card-menu-anchor[^\n]*overflow-hidden/)
    // 封面补回圆角，避免去掉 wrapper 裁切后露出方角
    expect(grid).toContain('rounded-t-2xl bg-surface-sunken')
  })

  it('重命名在卡片名上原地编辑（两端同构，不在卡片里内联菜单动作）', () => {
    for (const src of [grid, list]) {
      expect(src).toContain('data-testid="project-rename-input"')
      expect(src).toContain('@keydown.enter.prevent="mgr.commitRename()"')
      expect(src).toContain('@blur="mgr.commitRename()"')
    }
  })

  it('相对时间口径单源：两视图都消费 canvases/relativeTime 模块', () => {
    expect(grid).toContain("from './relativeTime'")
    expect(list).toContain("from './relativeTime'")
    expect(stripComments(page)).not.toMatch(/function relativeTime/)
  })
})

describe('自定义封面入口与图片回退（C-4/C-6）', () => {
  it('两视图共享菜单「更换封面」与 @set-cover 分发（行为同构）', () => {
    for (const src of [grid, list]) {
      expect(src).toContain('@set-cover="mgr.startSetCover(p)"')
      expect(src).toContain('@error="brokenCoverIds.add(p.id)"')
      expect(src).toContain('<CanvasCoverFallback')
    }
    const menu = read('ProjectCardMenu.vue')
    expect(menu).toContain('更换封面')
    expect(menu).toContain("'set-cover': []")
    expect(grid).not.toContain(':title="displayCanvasTitle(p.title)"')
    expect(list).not.toContain(':compact="true"')
  })

  it('C-1 去重：两视图封面只接 seed，不传标题角标', () => {
    for (const src of [grid, list]) {
      expect(src).toMatch(/<CanvasCoverFallback v-else :seed="p\.id" \/>/)
    }
  })

  it('T-1 创建时间：两视图底部右侧显示 createdAt 紧凑绝对时间，不以 updatedAt 相对时间占位', () => {
    for (const src of [grid, list]) {
      expect(src).toContain("from '@lnkpi/shared'")
      expect(src).toContain('formatProjectCreatedAt(p.createdAt)')
      expect(src).not.toContain('{{ relativeTime(p.updatedAt) }}')
      expect(src).toContain('最近修改')
    }
    // 两视图共享同一时间口径模块；relativeTime 仅退到 hover 说明
    expect(grid).toContain("from './relativeTime'")
    expect(list).toContain("from './relativeTime'")
  })

  it('菜单按钮键盘可达且使用 1.5px 线性 SVG（非 ⋯ 字符）', () => {
    expect(grid).toContain('focus-within:opacity-100')
    expect(grid).toContain('stroke-width="1.5"')
    expect(grid).not.toContain('>\n            ⋯\n          </button>')
  })

  it('选择器只消费可渲染图片节点与恢复自动；PC 右键与移动端二级入口同构', () => {
    const picker = read('ProjectCoverPicker.vue')
    expect(picker).toContain('isImageCoverUrl')
    expect(picker).toContain("data.status !== 'completed'")
    expect(picker).toContain('恢复自动')
    expect(read('../../components/canvas/CanvasContextMenu.vue')).toContain("run('pin-cover')")
    const page = read('../../pages/CanvasPage.vue')
    expect(page).toContain("if (action === 'pin-cover' && menu.nodeId)")
    expect(page).toContain("case 'pin-cover':")
    expect(page).toContain('await canvasApi.setCover(sid, nodeId)')
  })
})

describe('CanvasesPage 视图切换（§13.3/C3）', () => {
  it('断点切换：isMobileLayout → ProjectList，否则 ProjectGrid；两视图接同一组事件', () => {
    expect(page).toContain('useAgentMobileLayout')
    expect(page).toMatch(/<ProjectList[\s\S]*?v-else-if="mgr\.filtered\.value\.length && isMobileLayout"/)
    expect(page).toMatch(/<ProjectGrid[\s\S]*?v-else-if="mgr\.filtered\.value\.length"/)
    // 同一数据源 + 同一组交互接线（防两视图行为漂移）
    for (const evt of ['@open="openCanvas"', '@press-start="startCardLongPress"', '@press-cancel="cancelCardLongPress"']) {
      expect(page.match(new RegExp(evt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))?.length).toBe(2)
    }
  })
})
