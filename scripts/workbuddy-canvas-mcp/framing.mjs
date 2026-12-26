// scripts/workbuddy-canvas-mcp/framing.mjs
import { ProtocolError, JSON_RPC_ERROR_CODES } from './errors.mjs'

/** 上游 pi-mcp transports/transport.ts 的 DEFAULT_MAX_MESSAGE_BYTES。 */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

export function encodeMessage(msg) {
  return `${JSON.stringify(msg)}\n`
}

export function createLineDecoder({ onMessage, onError }) {
  let buf = Buffer.alloc(0)
  const fail = (message) => onError(new ProtocolError(JSON_RPC_ERROR_CODES.parseError, message))

  return function push(chunk) {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    for (;;) {
      const nl = buf.indexOf(0x0a)
      if (nl < 0) {
        if (buf.length > MAX_MESSAGE_BYTES) {
          buf = Buffer.alloc(0)
          fail(`MCP stdio message exceeds ${MAX_MESSAGE_BYTES} bytes`)
        }
        return
      }
      const line = buf.subarray(0, nl)
      buf = buf.subarray(nl + 1)
      if (line.length > MAX_MESSAGE_BYTES) {
        fail(`MCP stdio message exceeds ${MAX_MESSAGE_BYTES} bytes`)
        continue
      }
      const text = line.toString('utf8').replace(/\r$/, '')
      if (!text.trim()) continue
      try {
        onMessage(JSON.parse(text))
      } catch {
        fail('invalid JSON line')
      }
    }
  }
}
