import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ConnectorScopeManifests } from './scopes.js'

const envelope = (resolvedRoot: string) => ({
  manifest: {
    id: 'filesystem-demo', label: 'F', description: 'd',
    transport: { kind: 'stdio', command: 'npx', args: ['-y', 'srv', resolvedRoot] },
    auth: { kind: 'none' },
    toolPolicy: { approval: 'auto' },
    scopes: {},
  },
  resolvedRoot,
})

function fakeClient(handler: (path: string, body: unknown) => unknown) {
  const posts: Array<{ path: string; body: unknown }> = []
  return {
    posts,
    client: {
      post: async (path: string, body: unknown) => {
        posts.push({ path, body })
        return handler(path, body)
      },
    } as never,
  }
}

test('scope manifest 懒加载并缓存；evict 后重新拉取', async () => {
  const f = fakeClient((_p, body) => envelope(`/tmp/r/${(body as { userId: string }).userId}`))
  const scopes = new ConnectorScopeManifests(f.client)
  const first = await scopes.get('u1', 's1', 'filesystem-demo')
  assert.equal(first?.resolvedRoot, '/tmp/r/u1')
  const second = await scopes.get('u1', 's1', 'filesystem-demo')
  assert.equal(second?.resolvedRoot, '/tmp/r/u1')
  assert.equal(f.posts.length, 1, 'cached scope must not refetch')
  assert.equal(f.posts[0].path, '/internal/connectors/manifest')
  assert.deepEqual(f.posts[0].body, { connectorId: 'filesystem-demo', userId: 'u1', sessionId: 's1' })
  scopes.evict('u1', 's1', 'filesystem-demo')
  await scopes.get('u1', 's1', 'filesystem-demo')
  assert.equal(f.posts.length, 2, 'evicted scope must refetch on next use')
})

test('scope key 按 userId:sessionId:connectorId 隔离，互不串缓存', async () => {
  const f = fakeClient((_p, body) => envelope(`/tmp/r/${(body as { sessionId: string }).sessionId}`))
  const scopes = new ConnectorScopeManifests(f.client)
  const s1 = await scopes.get('u1', 's1', 'filesystem-demo')
  const s2 = await scopes.get('u1', 's2', 'filesystem-demo')
  assert.equal(s1?.resolvedRoot, '/tmp/r/s1')
  assert.equal(s2?.resolvedRoot, '/tmp/r/s2')
  assert.equal(f.posts.length, 2, 'different scopes must fetch separately')
})

test('fail closed：拉取失败 / 畸形 envelope / 空 userId 均返回 undefined', async () => {
  const f = fakeClient(() => { throw new Error('nest down') })
  const scopes = new ConnectorScopeManifests(f.client)
  assert.equal(await scopes.get('u1', 's1', 'filesystem-demo'), undefined)
  assert.equal(await scopes.get('', 's1', 'filesystem-demo'), undefined, 'missing userId must fail closed')
  assert.equal(await scopes.get('u1', '', 'filesystem-demo'), undefined, 'missing sessionId must fail closed')

  const bad = new ConnectorScopeManifests({
    post: async () => ({ manifest: { evil: true } }),
  } as never)
  assert.equal(await bad.get('u1', 's1', 'filesystem-demo'), undefined, 'malformed envelope must fail closed')
})
