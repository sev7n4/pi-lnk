import { describe, expect, it } from 'vitest'
import { CharacterCardsController } from './character-cards.controller.js'

describe('CharacterCardsController', () => {
  it('POST /character-cards 的 userId 只取 req.user.sub，忽略 body.userId', async () => {
    const calls: unknown[] = []
    const svc = { create: async (...args: unknown[]) => { calls.push(args); return { id: 'c1' } } }
    const ctrl = new CharacterCardsController(svc as any)
    const res = await ctrl.create(
      { user: { sub: 'u-real' } } as any,
      { userId: 'u-attacker', name: '林晚', snapshot: { turnaroundUrl: 'https://x/v1.png', anchorPhrase: 'a'.repeat(60), immutableTraits: {}, voiceProfileId: 'vp-1' } } as any,
    )
    expect(res).toEqual({ code: 0, message: 'ok', data: { id: 'c1' } })
    expect(calls[0]).toEqual(['u-real', expect.objectContaining({ name: '林晚' })])
  })

  it('bind action=unbind 走 deleteBinding 且同样只认 req.user.sub', async () => {
    const calls: unknown[] = []
    const svc = { deleteBinding: async (...args: unknown[]) => { calls.push(args) } }
    const ctrl = new CharacterCardsController(svc as any)
    const res = await ctrl.bind({ user: { sub: 'u-real' } } as any, {
      userId: 'u-attacker', action: 'unbind', sessionId: 's1', nodeId: 'n1', slot: 'primary',
    } as any)
    expect(res).toEqual({ code: 0, message: 'ok', data: { unbound: true } })
    expect(calls[0]).toEqual(['u-real', 's1', 'n1', 'primary'])
  })
})
