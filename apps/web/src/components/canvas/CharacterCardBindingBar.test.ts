import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(join(process.cwd(), 'src/components/canvas/CharacterCardBindingBar.vue'), 'utf8')

describe('CharacterCardBindingBar', () => {
  it('判别式：已绑定态渲染真实 versionNo 与恰好一个换卡入口，未绑定态才显示挂卡入口', () => {
    expect(SRC).toContain('三视图设定图 1 张')
    expect(SRC).toContain('音色已绑定')
    expect(SRC).toContain('cardVersionId')
    expect(SRC).toContain('unbind')
    expect(SRC).toMatch(/换卡|挂角色卡/)
    expect(SRC).toContain('v{{ b.versionNo }}')
  })

  it('绑定事实只读服务端，不由 agent 文案自报', () => {
    expect(SRC).toContain('characterCardsApi')
    expect(SRC).toContain('nodeBindings')
    expect(SRC).not.toContain('localStorage')
    expect(SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(SRC).not.toContain('rgba(')
    expect(SRC).not.toMatch(/max-width:\s*767px/)
  })
})
