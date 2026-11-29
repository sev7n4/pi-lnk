import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CONNECTOR_MANIFEST_SHAPE } from './manifest'

describe('VoiceStudio 可复用同一座桥', () => {
  it('manifest 支持 streamableHttp + token，无需新增协议代码', () => {
    const adapter = readFileSync(
      new URL('../../../../services/pi-runtime/src/connectors/adapter.ts', import.meta.url), 'utf8',
    )
    expect(adapter).not.toContain('new McpClient(')
    expect(CONNECTOR_MANIFEST_SHAPE.transport).toContain('streamableHttp')
    expect(CONNECTOR_MANIFEST_SHAPE.auth).toContain('token')
  })

  it('VoiceStudio 四工具名可不改直接进入命名空间', () => {
    for (const n of ['clone_voice', 'design_voice', 'transcribe', 'list_voices']) {
      expect(`mcp__voicestudio__${n}`).toMatch(/^mcp__[a-z0-9-]+__[a-z0-9_]+$/)
    }
  })
})
