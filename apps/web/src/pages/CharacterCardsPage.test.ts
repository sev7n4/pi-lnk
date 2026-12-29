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
})
