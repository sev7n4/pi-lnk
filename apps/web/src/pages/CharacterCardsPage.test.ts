import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(join(process.cwd(), 'src/pages/CharacterCardsPage.vue'), 'utf8')

describe('CharacterCardsPage', () => {
  it('展示单张四格三视图图与音色，不产生多视角图列表', () => {
    expect(SRC).toContain('turnaroundUrl')
    expect(SRC).toContain('voiceProfileId')
    expect(SRC).not.toContain('turnaroundViews')
    expect(SRC).not.toContain('frontUrl')
  })

  it('删除/归档前展示服务端影响面告知，不自行标 stale', () => {
    expect(SRC).toContain('impact')
    expect(SRC).not.toContain('markStale')
  })

  it('遵守设计体系：不新增 hex/rgba/bg-[#，不新增 767px 媒体查询', () => {
    expect(SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(SRC).not.toContain('rgba(')
    expect(SRC).not.toContain('bg-[#')
    expect(SRC).not.toMatch(/max-width:\s*767px/)
  })

  it('⭐ S5 管理台表格化：7 列表头 + 统计 + 搜索 + 导出 + 批量告知（复用共享编辑表单）', () => {
    for (const col of ['角色卡', '当前版本', '音色', '在用镜头', '旧版在用', '状态', '操作']) {
      expect(SRC, `缺少列 ${col}`).toContain(`<th>${col}</th>`)
    }
    expect(SRC).toContain('bindingCount')
    expect(SRC).toContain('staleBindingCount')
    expect(SRC).toContain('data-testid="cc-search"')
    expect(SRC).toContain('data-testid="cc-export"')
    expect(SRC).toContain('CharacterCardEditDialog')
    expect(SRC).toContain('不提供「一键把旧镜头升级到新版本」')
    expect(SRC).not.toContain('一键升级')
  })
})
