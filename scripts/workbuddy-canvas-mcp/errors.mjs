// scripts/workbuddy-canvas-mcp/errors.mjs
export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
}

export class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
    this.data = data
  }
}

export class ToolError extends Error {
  constructor(message, details) {
    super(message)
    this.name = 'ToolError'
    this.details = details
  }
}

/** 未知异常一律收敛为 -32603 且只回通用文案，避免把 token / 内网地址写进模型可见文本。 */
export function classifyError(err) {
  if (err instanceof ProtocolError) {
    return { kind: 'protocol', code: err.code, message: err.message, data: err.data }
  }
  if (err instanceof ToolError) {
    return { kind: 'tool', message: err.message, details: err.details }
  }
  return { kind: 'protocol', code: JSON_RPC_ERROR_CODES.internalError, message: 'internal error' }
}

/** 上游 coding-agent 的 MCP_OUTPUT_MAX_BYTES：宿主按此阈值中间截断模型可见文本。 */
export const MODEL_FACING_MAX_BYTES = 20 * 1024

export const prettyBytes = (v) => Buffer.byteLength(JSON.stringify(v, null, 2), 'utf8')

export function toToolResult(payload) {
  const text = JSON.stringify(payload, null, 2)
  // 宿主按 20KB 中间截断模型可见文本；超预算时返回可行动 isError，避免给出不可解析的头尾碎片。
  if (Buffer.byteLength(text, 'utf8') > MODEL_FACING_MAX_BYTES) {
    return toErrorResult(
      `工具输出超过 20KB（${MODEL_FACING_MAX_BYTES} 字节）宿主截断预算，请用过滤/分页参数收窄查询`,
      { __budgetExceeded: true, bytes: Buffer.byteLength(text, 'utf8'), maxBytes: MODEL_FACING_MAX_BYTES },
    )
  }
  return {
    content: [{ type: 'text', text }],
    structuredContent: payload,
  }
}

export function toErrorResult(message, details) {
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message, ...(details ?? {}) },
    isError: true,
  }
}
