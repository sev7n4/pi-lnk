import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectorToolName, parseConnectorManifest } from './manifest.js'

test('runtime 拒绝未知字段', () => {
  assert.throws(() => parseConnectorManifest({ id: 'x', evil: true }), /invalid connector manifest/)
})

test('runtime 工具名与 shared 一致', () => {
  assert.equal(connectorToolName('filesystem-demo', 'read_file'), 'mcp__filesystem-demo__read_file')
})
