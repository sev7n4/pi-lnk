// scripts/workbuddy-canvas-mcp/api.mjs
import { ToolError } from './errors.mjs'

export const CANVAS_CLIENT_ID = 'workbuddy'

/**
 * 唯一 HTTP 出网口：所有请求（含 submit_agent_message 的原始响应）都经此函数，
 * 保证固定头、401 可行动文案、HTTP 状态与 code!==0 校验一致生效。
 * 返回 { res, json }，由 call / callRaw 分别解包。
 */
export function createClient({ baseUrl, jwt, fetchImpl }) {
  const root = baseUrl.replace(/\/+$/, '')
  async function request(path, opts = {}) {
    const { method = 'GET', body, query, signal, headers: extraHeaders } = opts
    const url = new URL(`${root}${path}`)
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v))
    }
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${jwt}`,
        'x-lnkpi-canvas-client': CANVAS_CLIENT_ID,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(extraHeaders ?? {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    })
    const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase()
    const isSse = ct.includes('text/event-stream')
    if (res.status === 401) {
      throw new ToolError(
        'LNKPI_JWT 已过期或无效：服务端 JWT 有效期 7 天且无 refresh 机制，请重新登录取新 JWT 后更新 mcp.json 的 env。',
        { status: 401 },
      )
    }
    // SSE 响应必须把 body 原样留给调用方流式消费，不能在此 res.text() 读干。
    let json = null
    let text = ''
    if (!isSse) {
      text = await res.text()
      try {
        json = JSON.parse(text)
      } catch {
        throw new ToolError(`非 JSON 响应 status=${res.status}`, { status: res.status })
      }
    }
    if (!res.ok) {
      throw new ToolError(`HTTP ${res.status}: ${json?.message ?? (text || 'stream')}`, { status: res.status })
    }
    if (json !== null && json.code !== 0) {
      throw new ToolError(`code=${json.code}: ${json.message}`, { code: json.code })
    }
    return { res, json }
  }

  return {
    call: async (path, opts) => {
      const { res, json } = await request(path, opts)
      if (json === null) throw new ToolError(`非 JSON 响应 status=${res.status}`, { status: res.status })
      return json.data
    },
    callRaw: async (path, opts) => {
      const { res, json } = await request(path, opts)
      return { res, data: json.data }
    },
  }
}

export function createApi(opts) {
  return createClient(opts).call
}

/**
 * 归属前置校验（规格 §5.6）。
 * GET /api/sessions/:id 当前无 AuthGuard（附录 B），桥必须自行用**有守卫**的
 * GET /api/sessions（AuthGuard 验签 + findAll(userId) 只回本人会话）确认归属，
 * 否则桥会成为越权放大器。
 * ⛔ 禁止改用「解码 JWT payload 的 sub 与响应体 userId 比对」——该端点不验签，
 * sub 由调用方自报，伪造 JWT 即可绕过。
 */
export function createOwnership(call) {
  return async function assertOwnership(sessionId) {
    const sessions = await call('/api/sessions')
    const owned = Array.isArray(sessions) && sessions.some((s) => s?.id === sessionId)
    if (!owned) {
      throw new ToolError(
        `会话 ${sessionId} 不属于当前账号（依据 GET /api/sessions 归属校验），拒绝读取画布`,
        { sessionId },
      )
    }
  }
}
