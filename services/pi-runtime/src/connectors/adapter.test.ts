import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PendingResolution, PendingToolRegistry } from '../pending-registry.js'
import type { LnkpiTool } from '../tools/types.js'
import { ALWAYS_ON_TOOL_NAMES } from '../tools/tiering.js'
import { createConnectorTools, type ConnectorAdapterDeps } from './adapter.js'
import type { ConnectorAuditDto } from './audit.js'
import type { ConnectorManifestRuntime } from './manifest.js'
import { connectorToolName } from './manifest.js'
import type { McpConnectorManager } from './manager.js'
import { registerConnectorHook } from './hooks.js'
import { ConnectorGrantCache, isConnectorToolVisible, bindConnectorGrants } from './enabled.js'

type Exec = (
  id: string,
  args: Record<string, unknown>,
  onUpdate: unknown,
  tc: { sessionId: string; userId?: string },
) => Promise<{ content: Array<{ type: string; text?: string }>; details?: unknown }>

const exec = (t: LnkpiTool) => t.execute as unknown as Exec

function manifest(patch: Partial<ConnectorManifestRuntime> = {}): ConnectorManifestRuntime {
  return {
    id: 'filesystem-demo',
    label: 'Filesystem',
    description: 'demo',
    transport: { kind: 'stdio', command: 'npx', args: [] },
    auth: { kind: 'none' },
    toolPolicy: { approval: 'prompt' },
    scopes: {},
    ...patch,
  }
}

const toolInfo = {
  name: 'write_file',
  description: 'write a file',
  inputSchema: { type: 'object' },
  annotations: { readOnlyHint: false },
}

/** 只读注解的工具：用于证伪「manifest approval 压过只读注解」这条约束。 */
const readOnlyToolInfo = { ...toolInfo, annotations: { readOnlyHint: true } }

function fakeDeps(patch: Partial<ConnectorAdapterDeps> = {}, info: unknown = toolInfo) {
  const calls: Array<{ tool: string; args: unknown; scope?: unknown }> = []
  const audits: Array<ConnectorAuditDto> = []
  const manifests = patch.manifests ?? (() => [manifest()])
  const manager = {
    toolsFor: async () => [info],
    call: async (_m: ConnectorManifestRuntime, tool: string, args: unknown, scope?: unknown) => {
      calls.push({ tool, args, scope })
      return { ok: true, tool }
    },
  } as unknown as McpConnectorManager
  // 默认 resolveScope：从 manifest transport args 提取绝对 root（与旧守卫语义一致），
  // 供守卫用例覆写为 undefined / 空串模拟 fail closed。
  // args 无绝对路径时给占位绝对 root：未声明 pathArgs 的工具不触发守卫，
  // 但 C1 fail-closed 检查要求 root 绝对路径合法。
  const resolveScope =
    patch.resolveScope ??
    (async () => {
      const m = manifests()[0]
      const root = m.transport.kind === 'stdio'
        ? (m.transport.args.find((a) => a.startsWith('/')) ?? '/tmp/lnkpi-adapter-fake-root')
        : '/tmp/lnkpi-adapter-fake-root'
      return { manifest: m, resolvedRoot: root }
    })
  return {
    calls,
    audits,
    deps: {
      manifests,
      manager,
      isEnabled: () => true,
      resolveScope,
      audit: async (dto: ConnectorAuditDto) => {
        audits.push(dto)
      },
      ...patch,
    } as ConnectorAdapterDeps,
  }
}

function fakeRegistry(resolution: PendingResolution) {
  const waits: unknown[][] = []
  const registry = {
    waitForUser: async (...args: unknown[]) => {
      waits.push(args)
      return resolution
    },
  } as unknown as PendingToolRegistry
  return { registry, waits }
}

test('工具名严格命名空间化且保持 deferred（不进常驻集）', async () => {
  const f = fakeDeps()
  const tools = await createConnectorTools(f.deps)
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, connectorToolName('filesystem-demo', 'write_file'))
  assert.equal(tools[0].tier, 'read')
  assert.ok(!ALWAYS_ON_TOOL_NAMES.has(tools[0].name))
})

test('未授权 connector：拒绝执行且审计 disabled/rejected', async () => {
  const f = fakeDeps({ isEnabled: () => false })
  const [t] = await createConnectorTools(f.deps)
  const res = await exec(t)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(f.calls.length, 0)
  assert.equal(JSON.parse(res.content[0].text!).ok, false)
  assert.deepEqual(
    { decision: f.audits[0].decision, status: f.audits[0].status },
    { decision: 'disabled', status: 'rejected' },
  )
})

test('prompt 审批通过：waitForUser 复用注册表，批准后执行并审计', async () => {
  const { registry, waits } = fakeRegistry({ status: 'answered', answers: { approve: ['yes'] } })
  const f = fakeDeps({ registry })
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(waits.length, 1, 'must reuse PendingToolRegistry.waitForUser')
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].tool, 'write_file')
  assert.deepEqual(f.calls[0].args, { path: 'a.txt' })
  assert.deepEqual(
    { decision: f.audits[0].decision, status: f.audits[0].status },
    { decision: 'approved', status: 'succeeded' },
  )
})

test('prompt 用户拒绝：不执行且审计 rejected', async () => {
  const { registry } = fakeRegistry({ status: 'answered', answers: { approve: ['no'] } })
  const f = fakeDeps({ registry })
  const [t] = await createConnectorTools(f.deps)
  const res = await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(f.calls.length, 0)
  assert.equal(JSON.parse(res.content[0].text!).ok, false)
  assert.equal(f.audits[0].status, 'rejected')
})

test('prompt 超时 / 中止 / 无注册表：一律不执行', async () => {
  for (const resolution of [
    { status: 'timeout', answers: {} } as PendingResolution,
    { status: 'aborted' } as PendingResolution,
  ]) {
    const { registry } = fakeRegistry(resolution)
    const f = fakeDeps({ registry })
    const [t] = await createConnectorTools(f.deps)
    await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
    assert.equal(f.calls.length, 0, `${resolution.status} must not execute`)
    assert.equal(f.audits[0].status, 'rejected')
  }
  const f = fakeDeps()
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(f.calls.length, 0, 'missing registry must fail closed')
  assert.equal(f.audits[0].status, 'rejected')
})

test('策略 deny：不进审批也不执行', async () => {
  const { registry, waits } = fakeRegistry({ status: 'answered', answers: { approve: ['yes'] } })
  const m = manifest({ toolPolicy: { approval: 'auto', deny: ['write_file'] } })
  const f = fakeDeps({ registry, manifests: () => [m] })
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(waits.length, 0)
  assert.equal(f.calls.length, 0)
  assert.equal(f.audits[0].decision, 'deny')
})

test('manifest approval=prompt 压过只读注解，仍走审批', async () => {
  const { registry, waits } = fakeRegistry({ status: 'answered', answers: { approve: ['yes'] } })
  const f = fakeDeps({ registry }, readOnlyToolInfo)
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(waits.length, 1, 'manifest prompt must win over readOnlyHint:true')
  assert.equal(f.calls.length, 1)
  assert.equal(f.audits[0].decision, 'approved')
})

test('对照：readOnlyHint=true + approval=auto 直接执行，不进审批', async () => {
  const { registry, waits } = fakeRegistry({ status: 'answered', answers: { approve: ['yes'] } })
  const m = manifest({ toolPolicy: { approval: 'auto' } })
  const f = fakeDeps({ registry, manifests: () => [m] }, readOnlyToolInfo)
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', {}, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(waits.length, 0, '只读注解在 approval=auto 下应判为 auto')
  assert.equal(f.calls.length, 1)
  assert.equal(f.audits[0].decision, 'auto')
})

test('prepareArgs hook 在调用前改写参数；未注册 hook 时参数原样', async () => {
  registerConnectorHook('add-tag', (args, ctx) => ({ ...args, session: ctx.sessionId }))
  const { registry } = fakeRegistry({ status: 'answered', answers: { approve: ['yes'] } })
  const withHook = fakeDeps({ registry, manifests: () => [manifest({ hooks: { prepareArgs: 'add-tag' } })] })
  const [t1] = await createConnectorTools(withHook.deps)
  await exec(t1)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.deepEqual(withHook.calls[0].args, { path: 'a.txt', session: 's1' })

  const plain = fakeDeps({ registry })
  const [t2] = await createConnectorTools(plain.deps)
  await exec(t2)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.deepEqual(plain.calls[0].args, { path: 'a.txt' })
})

// fix round 2（I2/M1）：守卫改为消费 scope.resolvedRoot 并按 manifest pathArgs 逐参数校验；
// 拒绝时审计 rejected 后返回显式错误（不再抛给 harness）。

test('路径守卫：越界 path 审计 rejected 并返回显式错误，manager.call 不触发', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-guard-root-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-guard-out-'))
  const inside = join(root, 'inside.txt')
  const escape = join(outside, 'secret.txt')
  writeFileSync(inside, 'ok')
  writeFileSync(escape, 'x')
  const m = manifest({
    transport: { kind: 'stdio', command: 'npx', args: ['-y', 'server', root] },
    toolPolicy: { approval: 'auto' },
    pathArgs: { write_file: ['path'] },
  })
  const f = fakeDeps({ manifests: () => [m] }, readOnlyToolInfo)
  const [t] = await createConnectorTools(f.deps)
  const res = await exec(t)('bad', { path: escape }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 0, 'escape must be blocked before manager.call')
  assert.equal(JSON.parse(res.content[0].text!).ok, false)
  assert.equal(f.audits[0].status, 'rejected', 'M1: rejection must be audited')
  await exec(t)('good', { path: inside }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 1, 'in-root path must still execute')
})

test('路径守卫回归：root 内新建文件经 write_file 放行，调用走 per-scope client', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-guard-new-'))
  const target = join(root, 'new.txt')
  // 刻意不创建目标：模拟 write_file 在受限 root 内新建文件。
  const m = manifest({
    transport: { kind: 'stdio', command: 'npx', args: ['-y', 'server', root] },
    toolPolicy: { approval: 'auto' },
    pathArgs: { write_file: ['path'] },
  })
  const f = fakeDeps({ manifests: () => [m] }, readOnlyToolInfo)
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('create', { path: target }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(f.calls.length, 1, 'new file inside root must reach manager.call')
  assert.deepEqual(f.calls[0].args, { path: target })
  // C1-4：调用必须带 scope（userId+sessionId），由 manager 按 scope 隔离 client。
  assert.deepEqual(f.calls[0].scope, { userId: 'u1', sessionId: 's1' })
})

test('路径守卫：move_file 的 destination 逃逸被拒（source 合法也不放行）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-guard-move-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-guard-move-out-'))
  const inside = join(root, 'a.txt')
  const escapeDest = join(outside, 'b.txt')
  writeFileSync(inside, 'ok')
  const m = manifest({
    transport: { kind: 'stdio', command: 'npx', args: ['-y', 'server', root] },
    toolPolicy: { approval: 'auto' },
    pathArgs: { move_file: ['source', 'destination'] },
  })
  const moveInfo = { ...readOnlyToolInfo, name: 'move_file' }
  const f = fakeDeps({ manifests: () => [m] }, moveInfo)
  const [t] = await createConnectorTools(f.deps)
  const res = await exec(t)('mv', { source: inside, destination: escapeDest }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 0, 'escaping destination must block the whole move')
  assert.equal(JSON.parse(res.content[0].text!).ok, false)
  assert.equal(f.audits[0].status, 'rejected')
  // 对照：source/destination 都在 root 内 → 放行
  await exec(t)('mv-ok', { source: inside, destination: join(root, 'b.txt') }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 1)
})

test('路径守卫：read_multiple_files 数组内一个逃逸元素整批拒绝', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-guard-multi-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-guard-multi-out-'))
  const inside = join(root, 'a.txt')
  const escape = join(outside, 'secret.txt')
  writeFileSync(inside, 'ok')
  writeFileSync(escape, 'x')
  const m = manifest({
    transport: { kind: 'stdio', command: 'npx', args: ['-y', 'server', root] },
    toolPolicy: { approval: 'auto' },
    pathArgs: { read_multiple_files: ['paths'] },
  })
  const multiInfo = { ...readOnlyToolInfo, name: 'read_multiple_files' }
  const f = fakeDeps({ manifests: () => [m] }, multiInfo)
  const [t] = await createConnectorTools(f.deps)
  const res = await exec(t)('rm', { paths: [inside, escape] }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 0, 'one escaping element must reject the whole batch')
  assert.equal(JSON.parse(res.content[0].text!).ok, false)
  assert.equal(f.audits[0].status, 'rejected')
  // 对照：全数组在 root 内 → 放行
  await exec(t)('rm-ok', { paths: [inside] }, undefined, { sessionId: 's1' })
  assert.equal(f.calls.length, 1)
})

test('路径守卫 fail closed：resolvedRoot 缺失/非绝对 ⇒ 拒绝调用（不再静默跳过）', async () => {
  const m = manifest({ toolPolicy: { approval: 'auto' } })
  for (const resolvedRoot of ['', 'relative/path']) {
    const f = fakeDeps(
      {
        manifests: () => [m],
        resolveScope: async () => ({ manifest: m, resolvedRoot }),
      },
      readOnlyToolInfo,
    )
    const [t] = await createConnectorTools(f.deps)
    const res = await exec(t)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1' })
    assert.equal(f.calls.length, 0, `resolvedRoot=${JSON.stringify(resolvedRoot)} must fail closed`)
    assert.equal(JSON.parse(res.content[0].text!).ok, false)
    assert.equal(f.audits[0].status, 'rejected')
  }
  const f2 = fakeDeps(
    { manifests: () => [m], resolveScope: async () => undefined },
    readOnlyToolInfo,
  )
  const [t2] = await createConnectorTools(f2.deps)
  const res2 = await exec(t2)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1' })
  assert.equal(f2.calls.length, 0, 'missing scope manifest must fail closed')
  assert.equal(f2.audits[0].decision, 'scope_missing')
})

test('M2：目录构建失败 ⇒ warn + 审计 discover_failed，该 connector 零注册', async () => {
  const manager = {
    toolsFor: async () => { throw new Error('spawn failed') },
    call: async () => ({}),
  } as unknown as McpConnectorManager
  const audits: Array<ConnectorAuditDto> = []
  const deps = {
    manifests: () => [manifest()],
    manager,
    isEnabled: () => true,
    resolveScope: async () => undefined,
    audit: async (dto: ConnectorAuditDto) => { audits.push(dto) },
  } as ConnectorAdapterDeps
  const tools = await createConnectorTools(deps)
  assert.equal(tools.length, 0, 'failed discovery must not register tools')
  assert.equal(audits.length, 1)
  assert.equal(audits[0].status, 'discover_failed')
  assert.equal(audits[0].connectorId, 'filesystem-demo')
})

test('M6：userId 缺失 ⇒ 审计省略 userId 字段（不写空串）', async () => {
  const f = fakeDeps({ isEnabled: () => false })
  const [t] = await createConnectorTools(f.deps)
  await exec(t)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1' })
  assert.equal(f.audits.length, 1)
  assert.equal('userId' in f.audits[0], false, 'missing userId must omit the audit field')
  const f2 = fakeDeps({ isEnabled: () => false })
  const [t2] = await createConnectorTools(f2.deps)
  await exec(t2)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.equal(f2.audits[0].userId, 'u1', 'present userId must be kept')
})

test('授权缓存：refresh 后可见，未授权/结构畸形名不可见', async () => {
  const posted: Array<{ path: string; body: unknown }> = []
  const client = {
    post: async (path: string, body: unknown) => {
      posted.push({ path, body })
      return ['filesystem-demo']
    },
  } as never
  const cache = new ConnectorGrantCache(client)
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), false)
  await cache.refresh('s1', 'u1')
  assert.equal(posted[0].path, '/internal/connectors/active')
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), true)
  assert.equal(cache.isEnabled('s2', 'filesystem-demo'), false)
  assert.equal(cache.isToolVisible('s1', connectorToolName('filesystem-demo', 'write_file')), true)
  assert.equal(cache.isToolVisible('s2', connectorToolName('filesystem-demo', 'write_file')), false)
  assert.equal(cache.isToolVisible('s1', 'normal_tool'), true)
  assert.equal(cache.isToolVisible('s1', 'mcp__malformed'), false)

  bindConnectorGrants(cache)
  assert.equal(isConnectorToolVisible('s1', connectorToolName('filesystem-demo', 'write_file')), true)
  assert.equal(isConnectorToolVisible('s2', connectorToolName('filesystem-demo', 'write_file')), false)
  cache.clear('s1')
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), false)
})

// fix round 2（C1-5）：scope 从可见集消失（revoke / refresh 失败 / userId 缺失）
// ⇒ 触发 onRevoked 钩子，由装配层驱逐 scope manifest 缓存并断开 client。

test('授权失效：revoke 后 onRevoked 按 (userId, sessionId, connectorId) 触发', async () => {
  let active: string[] = ['filesystem-demo']
  const revoked: Array<[string, string, string]> = []
  const client = {
    post: async () => active,
  } as never
  const cache = new ConnectorGrantCache(client)
  cache.setHooks({ onRevoked: async (u, s, c) => { revoked.push([u, s, c]) } })
  await cache.refresh('s1', 'u1')
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), true)
  active = [] // revoke
  cache.expire('s1') // 强制下次 refresh 走 Server 重验（绕过 TTL 短路）
  await cache.refresh('s1', 'u1')
  assert.deepEqual(revoked, [['u1', 's1', 'filesystem-demo']])
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), false)
})

test('授权失效：refresh 请求失败 ⇒ 既有可见集全部驱逐', async () => {
  let fail = false
  const revoked: Array<[string, string, string]> = []
  const client = {
    post: async () => {
      if (fail) throw new Error('nest down')
      return ['filesystem-demo']
    },
  } as never
  const cache = new ConnectorGrantCache(client)
  cache.setHooks({ onRevoked: async (u, s, c) => { revoked.push([u, s, c]) } })
  await cache.refresh('s1', 'u1')
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), true)
  fail = true
  cache.expire('s1')
  await cache.refresh('s1', 'u1')
  assert.deepEqual(revoked, [['u1', 's1', 'filesystem-demo']], 'failed refresh must evict previously visible scopes')
  assert.equal(cache.isEnabled('s1', 'filesystem-demo'), false)
})

// 生产实证回归（2026-11-29）：ensureRoot 必须从 bootstrapRootOf（目录构建）与
// scope.resolvedRoot（运行时调用）透传到 manager，供 createClient spawn 前 mkdir -p。

test('ensureRoot 接线：bootstrapRootOf 传 toolsFor；scope.resolvedRoot 传 call', async () => {
  const seen: { toolsFor?: unknown; call?: unknown } = {}
  const f = fakeDeps({
    // 双条件到 auto：manifest approval:'auto'（非 prompt/deny）+ readOnlyHint:true 注解
    // （manifest 级 prompt 会压过只读注解——fail-closed 设计，见 policy.ts）。
    manifests: () => [manifest({ toolPolicy: { approval: 'auto' } })],
    bootstrapRootOf: (m: ConnectorManifestRuntime) => (m.id === 'filesystem-demo' ? '/tmp/r/bootstrap' : undefined),
    manager: {
      toolsFor: async (_m: ConnectorManifestRuntime, opts?: unknown) => {
        seen.toolsFor = opts
        return [readOnlyToolInfo]
      },
      call: async (_m: ConnectorManifestRuntime, _tool: string, _args: unknown, _scope?: unknown, opts?: unknown) => {
        seen.call = opts
        return { ok: true }
      },
    } as unknown as McpConnectorManager,
  })
  const [t] = await createConnectorTools(f.deps)
  assert.deepEqual(seen.toolsFor, { ensureRoot: '/tmp/r/bootstrap' })
  await exec(t)('c1', { path: 'a.txt' }, undefined, { sessionId: 's1', userId: 'u1' })
  assert.ok(seen.call !== undefined, 'call 必须收到 opts')
  assert.ok(typeof (seen.call as { ensureRoot?: string }).ensureRoot === 'string', 'ensureRoot 必须来自 scope.resolvedRoot')
})

test('ensureRoot 接线：未传 bootstrapRootOf ⇒ toolsFor 收到 { ensureRoot: undefined }', async () => {
  const seen: { toolsFor?: unknown } = {}
  const f = fakeDeps({
    manager: {
      toolsFor: async (_m: ConnectorManifestRuntime, opts?: unknown) => {
        seen.toolsFor = opts
        return [toolInfo]
      },
      call: async () => ({ ok: true }),
    } as unknown as McpConnectorManager,
  })
  await createConnectorTools(f.deps)
  assert.deepEqual(seen.toolsFor, { ensureRoot: undefined })
})
