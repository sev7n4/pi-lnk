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

export function toToolResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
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
