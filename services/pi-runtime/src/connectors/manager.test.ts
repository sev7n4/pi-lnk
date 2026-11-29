import assert from 'node:assert/strict'
import { test } from 'node:test'
import { McpConnectorManager } from './manager.js'
import type { ConnectorManifestRuntime } from './manifest.js'
import type { McpClient } from '@earendil-works/pi-mcp'

const manifest: ConnectorManifestRuntime = {
  id: 'filesystem-demo', label: 'F', description: 'd',
  transport: { kind: 'stdio', command: 'npx', args: [] },
  auth: { kind: 'none' },
  toolPolicy: { approval: 'prompt' },
  scopes: {},
}

function fakeClient() {
  let calls = 0
  const client = {
    listTools: async () => ({ tools: [{ name: 'read_file', annotations: { readOnlyHint: true } }] }),
    callTool: async (name: string) => { calls++; return { ok: true, name } },
    close: async () => {},
  } as unknown as McpClient
  return { calls: () => calls, client }
}

test('manager 复用 client 并透传工具列表', async () => {
  const f = fakeClient()
  let created = 0
  const m = new McpConnectorManager({ createClient: async () => { created++; return f.client } })
  const tools = await m.toolsFor(manifest)
  assert.equal(created, 1)
  assert.deepEqual(tools.map((t) => t.name), ['read_file'])
  await m.call(manifest, 'read_file', { path: 'a.txt' })
  assert.equal(f.calls(), 1)
  await m.toolsFor(manifest)
  assert.equal(created, 1, 'same manifest must reuse client')
})

// 生产实证回归（2026-11-29）：ensureRoot 必须从 toolsFor/call 透传到 createClient（首次创建时）。
test('ensureRoot 透传 createClient（仅首次创建，复用不再传）', async () => {
  const f = fakeClient()
  const optsSeen: (unknown[] | undefined)[] = []
  const m = new McpConnectorManager({
    createClient: async (_manifest, opts) => {
      optsSeen.push(opts === undefined ? undefined : [opts.ensureRoot])
      return f.client
    },
  })
  await m.toolsFor(manifest, { ensureRoot: '/tmp/r/bootstrap' })
  assert.deepEqual(optsSeen, [['/tmp/r/bootstrap']])
  // 同一 manifest 再调 ⇒ 复用 client，createClient 不再被调
  await m.toolsFor(manifest, { ensureRoot: '/tmp/r/bootstrap' })
  assert.equal(optsSeen.length, 1)
  // 不同 scope ⇒ 新 client 槽位，ensureRoot 照传
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' }, { ensureRoot: '/tmp/r/u1/s1' })
  assert.deepEqual(optsSeen, [['/tmp/r/bootstrap'], ['/tmp/r/u1/s1']])
})

// 以下用例锁定绑定约束：复用上游 client 的真实返回形状、配置键复用、失败清槽重试、close 语义。

function upstreamShapedClient(close?: () => void): McpClient {
  return {
    listTools: async () => [{ name: 'read_file', description: 'd', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }],
    callTool: async () => ({ content: [] }),
    close: async () => { close?.() },
  } as unknown as McpClient
}

test('toolsFor 接受上游 Tool[] 返回值而非仅 {tools} 信封', async () => {
  let created = 0
  const m = new McpConnectorManager({ createClient: async () => { created++; return upstreamShapedClient() } })
  assert.deepEqual((await m.toolsFor(manifest)).map((t) => t.name), ['read_file'])
  assert.equal(created, 1)
})

test('createClient 失败时清除半成品槽位以便重试', async () => {
  let attempts = 0
  const m = new McpConnectorManager({
    createClient: async () => {
      attempts++
      if (attempts === 1) throw new Error('connect failed')
      return upstreamShapedClient()
    },
  })
  await assert.rejects(m.toolsFor(manifest), /connect failed/)
  assert.deepEqual((await m.toolsFor(manifest)).map((t) => t.name), ['read_file'])
  assert.equal(attempts, 2, 'failed slot must be cleared so the next call retries')
})

test('client 按 manifest 配置键复用（id + transport + auth）', async () => {
  let created = 0
  const m = new McpConnectorManager({ createClient: async () => { created++; return upstreamShapedClient() } })
  const sameConfig = { ...manifest, label: 'another label', description: 'another description' }
  const differentTransport = {
    ...manifest,
    transport: { kind: 'streamableHttp' as const, url: 'http://localhost:3000/mcp' },
  }
  await m.toolsFor(manifest)
  await m.toolsFor(sameConfig)
  assert.equal(created, 1, 'same config key must reuse client')
  await m.toolsFor(differentTransport)
  assert.equal(created, 2, 'different transport must create a new client')
})

test('close 关闭 client 并移除槽位以便下次重建', async () => {
  let closed = 0
  let created = 0
  const m = new McpConnectorManager({
    createClient: async () => { created++; return upstreamShapedClient(() => { closed++ }) },
  })
  await m.toolsFor(manifest)
  const key = `${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`
  await m.close(key)
  assert.equal(closed, 1)
  await m.toolsFor(manifest)
  assert.equal(created, 2, 'closed slot must be rebuilt on next use')
})

// fix round 2（C1-4）：运行时 client 按 scope 隔离——key 必须含 userId 与 sessionId，
// 不同会话（哪怕同一用户）绝不复用同一 stdio 子进程。

test('不同 scope（userId+sessionId）不复用 client，同 scope 复用', async () => {
  let created = 0
  const m = new McpConnectorManager({ createClient: async () => { created++; return upstreamShapedClient() } })
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  assert.equal(created, 1, 'same scope must reuse client')
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's2' })
  assert.equal(created, 2, 'different sessionId must NOT reuse client')
  await m.call(manifest, 'read_file', {}, { userId: 'u2', sessionId: 's1' })
  assert.equal(created, 3, 'different userId must NOT reuse client')
})

test('closeFor 只断开目标 scope，其它 scope 的 client 不受影响', async () => {
  let closed = 0
  let created = 0
  const m = new McpConnectorManager({
    createClient: async () => { created++; return upstreamShapedClient(() => { closed++ }) },
  })
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's2' })
  assert.equal(created, 2)
  await m.closeFor(manifest, { userId: 'u1', sessionId: 's1' })
  assert.equal(closed, 1)
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's2' })
  assert.equal(created, 2, 's2 client must survive s1 revocation')
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  assert.equal(created, 3, 'revoked scope must rebuild on next use')
})

test('close 时 client.close() 抛错也保证槽位被删除（台账 Task 3 deferred 修复）', async () => {
  let created = 0
  const m = new McpConnectorManager({
    createClient: async () => {
      created++
      return {
        listTools: async () => [],
        callTool: async () => ({}),
        close: async () => { throw new Error('close boom') },
      } as unknown as McpClient
    },
  })
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  await assert.rejects(m.closeFor(manifest, { userId: 'u1', sessionId: 's1' }), /close boom/)
  await m.call(manifest, 'read_file', {}, { userId: 'u1', sessionId: 's1' })
  assert.equal(created, 2, 'failed close must still clear the slot so the next call rebuilds')
})
