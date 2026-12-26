// scripts/workbuddy-canvas-mcp/api.mjs
import { ToolError } from './errors.mjs'

export const CANVAS_CLIENT_ID = 'workbuddy'

export function createApi({ baseUrl, jwt, fetchImpl }) {
  const root = baseUrl.replace(/\/+$/, '')
  return async function call(path, opts = {}) {
    const { method = 'GET', body, query, signal } = opts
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
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    })
    const text = await res.text()
    if (res.status === 401) {
      throw new ToolError(
        'LNKPI_JWT 已过期或无效：服务端 JWT 有效期 7 天且无 refresh 机制，请重新登录取新 JWT 后更新 mcp.json 的 env。',
        { status: 401 },
      )
    }
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new ToolError(`非 JSON 响应 status=${res.status}`, { status: res.status })
    }
    if (!res.ok) {
      throw new ToolError(`HTTP ${res.status}: ${json?.message ?? text}`, { status: res.status })
    }
    if (json.code !== 0) {
      throw new ToolError(`code=${json.code}: ${json.message}`, { code: json.code })
    }
    return json.data
  }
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
