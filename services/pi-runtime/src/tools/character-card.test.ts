import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildCharacterCardTools } from './character-card.js'
import { ALWAYS_ON_TOOL_NAMES } from './tiering.js'
import type { LnkpiTool } from './types.js'

const NAMES = [
  'character_card_list', 'character_card_get', 'character_card_create',
  'character_card_update', 'character_card_delete', 'character_card_bind',
]

describe('character card tools', () => {
  it('六个工具全部注册且全在延迟集', () => {
    const tools = buildCharacterCardTools({ post: async () => ({ code: 0, data: {} }) } as any)
    assert.deepEqual(tools.map((t) => t.name), NAMES)
    for (const n of NAMES) assert.equal(ALWAYS_ON_TOOL_NAMES.has(n), false)
  })

  it('create 转发到 /agent/internal/character-cards/create 且带 userId', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const client = { post: async (path: string, body: unknown) => { calls.push({ path, body }); return { code: 0, data: { id: 'c1' } } } }
    const tools = buildCharacterCardTools(client as any)
    const create = tools.find((t) => t.name === 'character_card_create')! as LnkpiTool
    await create.execute!('1', {
      userId: 'u1', name: '林晚',
      snapshot: { turnaroundUrl: 'https://x/v1.png', anchorPhrase: 'a'.repeat(60), immutableTraits: {}, voiceProfileId: 'vp-1' },
    } as never, undefined as never, {} as never, undefined as never, undefined as never)
    assert.equal(calls[0].path, '/agent/internal/character-cards/create')
    assert.equal((calls[0].body as any).userId, 'u1')
  })
})
