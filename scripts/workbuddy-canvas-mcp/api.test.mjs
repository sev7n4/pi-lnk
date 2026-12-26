// scripts/workbuddy-canvas-mcp/api.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createApi, createClient, createOwnership, CANVAS_CLIENT_ID } from './api.mjs'

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  return { impl, calls }
}

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

test('固定带 Bearer 与 x-lnkpi-canvas-client，并解包 data', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  const data = await call('/api/sessions')
  assert.deepEqual(data, [{ id: 's1' }])
  assert.equal(calls[0].init.headers.Authorization, 'Bearer T')
  assert.equal(calls[0].init.headers['x-lnkpi-canvas-client'], CANVAS_CLIENT_ID)
})

test('query 参数拼进 URL 且跳过 undefined', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: {} }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await call('/api/agent/threads/t1/events', { query: { since: 0, limit: undefined } })
  assert.match(calls[0].url, /since=0/)
  assert.ok(!calls[0].url.includes('limit'))
})

test('401 返回可行动文本（JWT 7 天过期且无 refresh）', async () => {
  const { impl } = fakeFetch(() => jsonRes(401, { message: 'Unauthorized' }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), (e) => {
    assert.match(e.message, /LNKPI_JWT/)
    assert.match(e.message, /7 天/)
    return true
  })
})

test('409 保留状态与语义', async () => {
  const { impl } = fakeFetch(() =>
    jsonRes(409, { message: 'Canvas has staged actions pending commit' }),
  )
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions/s1/canvas', { method: 'PATCH', body: { ops: [] } }), (e) => {
    assert.equal(e.details.status, 409)
    assert.match(e.message, /staged/)
    return true
  })
})

test('code !== 0 映射为 ToolError', async () => {
  const { impl } = fakeFetch(() => jsonRes(200, { code: 1001, message: 'boom', data: null }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), /code=1001/)
})

test('非 JSON 响应映射为 ToolError', async () => {
  const { impl } = fakeFetch(() => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/html' },
    text: async () => '<html>nginx</html>',
  }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), /非 JSON/)
})

test('归属校验：目标在本人列表内则通过', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await createOwnership(call)('s1')
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/sessions$/)
})

test('归属校验：目标不在本人列表内则本地拒绝（不触碰 /sessions/:id）', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => createOwnership(call)('OTHER'), /不属于当前账号/)
  assert.equal(calls.length, 1)
  assert.ok(!calls.some((c) => c.url.includes('/api/sessions/OTHER')))
})

test('callRaw 复用 401 可行动文案与固定头，并返回原始响应', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(401, { message: 'Unauthorized' }))
  const { callRaw } = createClient({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(
    () => callRaw('/api/agent/chat/conversation', { method: 'POST', body: { message: 'hi' } }),
    /LNKPI_JWT/,
  )
  assert.equal(calls[0].init.headers.Authorization, 'Bearer T')
  assert.equal(calls[0].init.headers['x-lnkpi-canvas-client'], CANVAS_CLIENT_ID)
})

test('callRaw 对 code!==0 抛 ToolError', async () => {
  const { impl } = fakeFetch(() => jsonRes(200, { code: 5001, message: 'busy', data: null }))
  const { callRaw } = createClient({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => callRaw('/api/agent/chat/conversation', { method: 'POST', body: {} }), /code=5001/)
})
