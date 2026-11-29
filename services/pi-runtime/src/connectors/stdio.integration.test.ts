import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createClientFromManifest } from '../tools/config.js'
import { McpConnectorManager } from './manager.js'
import type { ConnectorManifestRuntime } from './manifest.js'

test('官方 filesystem MCP 可发现并调用 write/read', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-fs-'))
  // 独立 npm 缓存：避免本机默认缓存缺少 bin 链接导致 stdio 启动失败。
  const npmCache = mkdtempSync(join(tmpdir(), 'lnkpi-npx-'))
  const previousCache = process.env.npm_config_cache
  try {
    process.env.npm_config_cache = npmCache
    // 冷缓存下载耗时可能超过客户端默认 30s 握手超时，先在同一缓存内预热依赖。
    execFileSync('npx', ['-y', '-p', '@modelcontextprotocol/server-filesystem@2.4.1', 'node', '-e', 'process.exit(0)'], {
      env: { ...process.env, npm_config_cache: npmCache },
      stdio: 'ignore',
      timeout: 150_000,
    })
    const manifest: ConnectorManifestRuntime = {
      id: 'filesystem-demo', label: 'F', description: 'd',
      transport: { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', root] },
      auth: { kind: 'none' }, toolPolicy: { approval: 'auto' }, scopes: {},
    }
    const manager = new McpConnectorManager({ createClient: createClientFromManifest })
    try {
      const tools = await manager.toolsFor(manifest)
      assert.ok(tools.some((t) => t.name === 'write_file'))
      assert.ok(tools.some((t) => t.name === 'read_file'))
      await manager.call(manifest, 'write_file', { path: join(root, 'a.txt'), content: 'hello' })
      assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'hello')
    } finally {
      await manager.close(`${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`)
    }
  } finally {
    if (previousCache === undefined) delete process.env.npm_config_cache
    else process.env.npm_config_cache = previousCache
    rmSync(npmCache, { recursive: true, force: true })
  }
})

// 生产实证回归（2026-11-29）：数据根目录在 runtime 容器不存在 ⇒ server-filesystem
// 启动即退出 ⇒ "MCP connection closed"。ensureRoot 必须在 spawn 前 mkdir -p。
test('root 目录缺失时 ensureRoot 在 spawn 前补建（生产回归）', { timeout: 180_000 }, async () => {
  const base = mkdtempSync(join(tmpdir(), 'lnkpi-fs-'))
  const root = join(base, 'u1', 's1') // 两级都不存在
  const npmCache = mkdtempSync(join(tmpdir(), 'lnkpi-npx-'))
  const previousCache = process.env.npm_config_cache
  try {
    process.env.npm_config_cache = npmCache
    execFileSync('npx', ['-y', '-p', '@modelcontextprotocol/server-filesystem@2.4.1', 'node', '-e', 'process.exit(0)'], {
      env: { ...process.env, npm_config_cache: npmCache },
      stdio: 'ignore',
      timeout: 150_000,
    })
    const manifest: ConnectorManifestRuntime = {
      id: 'filesystem-demo', label: 'F', description: 'd',
      transport: { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', root] },
      auth: { kind: 'none' }, toolPolicy: { approval: 'auto' }, scopes: {},
    }
    const manager = new McpConnectorManager({ createClient: createClientFromManifest })
    try {
      const tools = await manager.toolsFor(manifest, { ensureRoot: root })
      assert.ok(tools.some((t) => t.name === 'write_file'), '目录补建后发现必须成功')
      await manager.call(manifest, 'write_file', { path: join(root, 'a.txt'), content: 'hello' }, undefined, { ensureRoot: root })
      assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'hello')
    } finally {
      await manager.close(`${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`)
    }
  } finally {
    if (previousCache === undefined) delete process.env.npm_config_cache
    else process.env.npm_config_cache = previousCache
    rmSync(npmCache, { recursive: true, force: true })
  }
})
