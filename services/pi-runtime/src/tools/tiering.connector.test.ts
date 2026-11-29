import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildToolEnsemble } from './tiering.js'
import type { LnkpiTool } from './types.js'

function tool(name: string): LnkpiTool {
  return { name, tier: 'read', description: name, parameters: {}, execute: async () => ({ content: [] }) } as unknown as LnkpiTool
}

test('未启用的 connector 工具不出现在 tool_search 候选', async () => {
  const tools = [tool('normal_deferred'), tool('mcp__filesystem-demo__write_file')]
  const ensemble = buildToolEnsemble(tools, true, undefined, {
    isToolVisible: (_sessionId, name) => !name.startsWith('mcp__'),
  })
  const search = ensemble.registered.find((t) => t.name === 'tool_search')!
  const execute = search.execute as unknown as (
    id: string,
    params: { query: string },
    onUpdate: unknown,
    tc: { sessionId: string },
  ) => Promise<{ content: Array<{ text: string }> }>
  const res = await execute('c1', { query: 'file' }, undefined, { sessionId: 's1' })
  const text = (res as { content: Array<{ text: string }> }).content[0].text
  assert.ok(!text.includes('mcp__filesystem-demo__write_file'))
})
