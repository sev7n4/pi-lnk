import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionForTool } from './policy.js'
import type { ConnectorManifestRuntime } from './manifest.js'

const base: ConnectorManifestRuntime = {
  id: 'filesystem-demo', label: 'F', description: 'd',
  transport: { kind: 'stdio', command: 'npx', args: [] },
  auth: { kind: 'none' },
  toolPolicy: { approval: 'prompt' },
  scopes: {},
}

test('注解缺失按写操作处理（fail closed）', () => {
  assert.equal(decisionForTool(base, 'write_file'), 'prompt')
})

test('approval=auto 且注解缺失/空注解仍按写操作处理（fail closed 兜底）', () => {
  const m = { ...base, toolPolicy: { approval: 'auto' as const } }
  assert.equal(decisionForTool(m, 'write_file'), 'prompt')
  assert.equal(decisionForTool(m, 'write_file', {}), 'prompt')
})

test('readOnlyHint=true 且未在 deny 名单才自动', () => {
  const m = { ...base, toolPolicy: { approval: 'auto' as const, deny: ['dangerous'] } }
  assert.equal(decisionForTool(m, 'read_file', { readOnlyHint: true }), 'auto')
  assert.equal(decisionForTool(m, 'dangerous', { readOnlyHint: true }), 'deny')
})

test('manifest 级 prompt 优先于注解', () => {
  assert.equal(decisionForTool(base, 'read_file', { readOnlyHint: true }), 'prompt')
})
