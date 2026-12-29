import { describe, expect, it } from 'vitest'
import { CharacterCardRepository } from './character-card.repository.js'

describe('CharacterCardRepository 不可变守卫', () => {
  it('不暴露任何 characterCardVersion 的 update/delete 写方法', () => {
    const proto = CharacterCardRepository.prototype as unknown as Record<string, unknown>
    const methods = Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor')
    expect(methods.some((m) => /^update.*Version|^delete.*Version$/i.test(m))).toBe(false)
    expect(methods).toContain('appendVersion')
  })
})
