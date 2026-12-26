// scripts/workbuddy-canvas-mcp/server.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  negotiateProtocolVersion,
  createDispatcher,
} from './server.mjs'

const tools = [
  { name: 'lnkpi_list_sessions', description: 'd', inputSchema: { type: 'object', properties: {} }, annotations: {}, handler: async () => ({ ok: 1 }) },
]
const dispatch = createDispatcher({ tools, instructions: 'INS' })
const req = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })

test('支持集最新为 2026-07-28', () => {
  assert.equal(LATEST_PROTOCOL_VERSION, '2026-07-28')
  assert.equal(SUPPORTED_PROTOCOL_VERSIONS[0], '2026-07-28')
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes('2025-11-25'))
})

test('版本协商：支持集内回显', () => {
  assert.equal(negotiateProtocolVersion('2025-11-25'), '2025-11-25')
  assert.equal(negotiateProtocolVersion('2024-11-05'), '2024-11-05')
})

test('版本协商：不认识则回最新（禁止回显不支持的版本）', () => {
  assert.equal(negotiateProtocolVersion('2025-01-01'), LATEST_PROTOCOL_VERSION)
  assert.equal(negotiateProtocolVersion(undefined), LATEST_PROTOCOL_VERSION)
})

test('initialize 应答带 capabilities / serverInfo / instructions', async () => {
  const r = await dispatch(req('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } }))
  assert.equal(r.result.protocolVersion, '2025-11-25')
  assert.deepEqual(r.result.capabilities, { tools: {} })
  assert.equal(r.result.serverInfo.name, 'lnkpi-canvas-bridge')
  assert.equal(r.result.instructions, 'INS')
  assert.equal(r.result.resultType, undefined) // 握手模式不带
})

test('未知版本的 initialize 不报错、不断连', async () => {
  const r = await dispatch(req('initialize', { protocolVersion: '1999-01-01' }))
  assert.equal(r.error, undefined)
  assert.equal(r.result.protocolVersion, LATEST_PROTOCOL_VERSION)
})

test('server/discover 必须应答', async () => {
  const r = await dispatch(req('server/discover'))
  assert.deepEqual(r.result.protocolVersions, SUPPORTED_PROTOCOL_VERSIONS)
  assert.equal(r.result.serverInfo.name, 'lnkpi-canvas-bridge')
})

test('ping 回空对象', async () => {
  const r = await dispatch(req('ping'))
  assert.deepEqual(r.result, {})
})

test('tools/list 顺序确定且带注解', async () => {
  const r = await dispatch(req('tools/list'))
  assert.deepEqual(r.result.tools.map((t) => t.name), ['lnkpi_list_sessions'])
  assert.deepEqual(r.result.tools[0].annotations, {})
  assert.equal(r.result.tools[0].handler, undefined) // 不泄露 handler
})

test('无状态模式（_meta 带 2026-07-28）⇒ result 带 resultType', async () => {
  const r = await dispatch(
    req('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }),
  )
  assert.equal(r.result.resultType, 'complete')
  assert.equal(typeof r.result.ttlMs, 'number')
  assert.ok(r.result.ttlMs >= 0)
  assert.equal(typeof r.result.cacheScope, 'string')
})

test('缺 _meta 必填字段不拒绝（宽松降级）', async () => {
  const r = await dispatch(req('tools/list'))
  assert.equal(r.error, undefined)
  assert.equal(r.result.resultType, undefined)
})

test('notifications/initialized 无响应', async () => {
  assert.equal(await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

test('未知方法 -32601', async () => {
  const r = await dispatch(req('resources/list'))
  assert.equal(r.error.code, -32601)
})

test('tools/call 缺 name ⇒ -32602', async () => {
  const r = await dispatch(req('tools/call', {}))
  assert.equal(r.error.code, -32602)
})

test('tools/call arguments 非 object ⇒ -32602', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_list_sessions', arguments: 'x' }))
  assert.equal(r.error.code, -32602)
})

test('tools/call 未知工具 ⇒ isError result（不是协议错误）', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_nope', arguments: {} }))
  assert.equal(r.error, undefined)
  assert.equal(r.result.isError, true)
  assert.match(r.result.content[0].text, /未知工具/)
})

test('tools/call 成功 ⇒ content + structuredContent', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.deepEqual(r.result.structuredContent, { ok: 1 })
  assert.equal(r.result.isError, undefined)
})

test('tools/call 业务失败 ⇒ isError result，保留 details', async () => {
  const failing = createDispatcher({
    tools: [{ ...tools[0], handler: async () => { const { ToolError } = await import('./errors.mjs'); throw new ToolError('越权', { sessionId: 's' }) } }],
    instructions: 'INS',
  })
  const r = await failing(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.equal(r.result.isError, true)
  assert.equal(r.result.structuredContent.sessionId, 's')
})

test('tools/call 桥自身故障 ⇒ -32603 且不泄露细节', async () => {
  const failing = createDispatcher({
    tools: [{ ...tools[0], handler: async () => { throw new Error('ECONNREFUSED 10.0.0.1 token=abc') } }],
    instructions: 'INS',
  })
  const r = await failing(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.equal(r.error.code, -32603)
  assert.ok(!r.error.message.includes('abc'))
})

test('响应 id 与请求一致', async () => {
  const r = await dispatch(req('ping', undefined, 'abc'))
  assert.equal(r.id, 'abc')
})
