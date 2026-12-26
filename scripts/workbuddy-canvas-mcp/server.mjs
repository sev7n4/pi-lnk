// scripts/workbuddy-canvas-mcp/server.mjs
import { JSON_RPC_ERROR_CODES, classifyError, toToolResult, toErrorResult } from './errors.mjs'
import { createLineDecoder, encodeMessage } from './framing.mjs'
import { createApi, createOwnership } from './api.mjs'
import { createTools, TOOL_NAMES, INSTRUCTIONS } from './tools.mjs'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]
export const SERVER_INFO = { name: 'lnkpi-canvas-bridge', version: '0.1.0' }

const META_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const LIST_TTL_MS = 60_000

/** 客户端版本在支持集内则回显，否则回桥支持的最新版本（禁止回显不支持的版本）。 */
export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const ok = (id, result) => ({ jsonrpc: '2.0', id, result })
const err = (id, code, message, data) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
})

export function createDispatcher({ tools, instructions }) {
  const byName = new Map(tools.map((t) => [t.name, t]))

  return async function dispatch(msg) {
    if (!isObject(msg) || msg.jsonrpc !== '2.0') {
      return err(msg?.id ?? null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid JSON-RPC message')
    }
    if (!('id' in msg)) {
      // 通知：无响应（notifications/initialized 等）
      return null
    }
    const { id, method, params } = msg
    const meta = isObject(params?._meta) ? params._meta : {}
    const stateless = meta[META_VERSION_KEY] === LATEST_PROTOCOL_VERSION
    const wrap = (result) => (stateless ? { resultType: 'complete', ...result } : result)

    switch (method) {
      case 'initialize':
        return ok(id, {
          protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions,
        })
      case 'server/discover':
        return ok(id, {
          protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions,
        })
      case 'ping':
        return ok(id, wrap({}))
      case 'tools/list':
        return ok(
          id,
          wrap({
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              annotations: t.annotations,
            })),
            ...(stateless ? { ttlMs: LIST_TTL_MS, cacheScope: 'global' } : {}),
          }),
        )
      case 'tools/call': {
        const name = params?.name
        const args = params?.arguments
        if (typeof name !== 'string') {
          return err(id, JSON_RPC_ERROR_CODES.invalidParams, 'tools/call requires a string "name"')
        }
        if (args !== undefined && !isObject(args)) {
          return err(id, JSON_RPC_ERROR_CODES.invalidParams, 'tools/call "arguments" must be an object')
        }
        const tool = byName.get(name)
        if (!tool) {
          return ok(
            id,
            wrap(toErrorResult(`未知工具 ${name}；可用工具：${TOOL_NAMES.join(', ')}`, { tool: name })),
          )
        }
        try {
          return ok(id, wrap(toToolResult(await tool.handler(args ?? {}))))
        } catch (e) {
          const c = classifyError(e)
          if (c.kind === 'tool') return ok(id, wrap(toErrorResult(c.message, c.details)))
          return err(id, c.code, c.message, c.data)
        }
      }
      default:
        return err(id, JSON_RPC_ERROR_CODES.methodNotFound, `Method not found: ${method}`)
    }
  }
}

export function startServer({ stdin, stdout, stderr, env, fetchImpl = fetch }) {
  const baseUrl = env.LNKPI_BASE_URL
  const jwt = env.LNKPI_JWT
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    stderr.write('LNKPI_BASE_URL 必须是 http(s) URL\n')
    process.exit(1)
  }
  if (typeof jwt !== 'string' || jwt.trim() === '') {
    stderr.write('LNKPI_JWT 必须是非空字符串\n')
    process.exit(1)
  }
  // ⛔ 启动阶段不做任何网络探测（宿主启动超时默认 10s）。

  const call = createApi({ baseUrl, jwt, fetchImpl })
  const tools = createTools({ call, assertOwnership: createOwnership(call), fetchImpl, baseUrl, jwt })
  const dispatch = createDispatcher({ tools, instructions: INSTRUCTIONS })

  const decode = createLineDecoder({
    onMessage: (msg) => {
      dispatch(msg)
        .then((res) => {
          if (res) stdout.write(encodeMessage(res))
        })
        .catch((e) => {
          const c = classifyError(e)
          stderr.write(`[bridge] ${c.kind} ${c.code ?? ''} ${c.message}\n`)
          if (msg && 'id' in msg) {
            stdout.write(encodeMessage(err(msg.id, JSON_RPC_ERROR_CODES.internalError, 'internal error')))
          }
        })
    },
    onError: (e) => stderr.write(`[bridge] framing ${e.code} ${e.message}\n`),
  })

  stdin.on('data', decode)
  stdin.on('end', () => process.exit(0)) // stdin 关闭即退出（宿主 500ms 后 SIGTERM）
  stdin.on('error', (e) => stderr.write(`[bridge] stdin ${e.message}\n`))

  return { close: () => stdin.removeAllListeners('data') }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env })
}
