import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { connectorToolName, ConnectorManifestSchema } from './manifest'

describe('connector manifest contract', () => {
  it('工具名命名空间稳定', () => {
    expect(connectorToolName('filesystem-demo', 'write_file')).toBe('mcp__filesystem-demo__write_file')
  })

  it('manifest 关键字段齐全且拒绝未知字段', () => {
    const ok = {
      id: 'filesystem-demo', label: 'Filesystem', description: 'demo',
      transport: { kind: 'stdio', command: 'npx', args: ['-y'] },
      auth: { kind: 'none' },
      toolPolicy: { approval: 'prompt' },
      scopes: {},
    }
    expect(ConnectorManifestSchema.Check(ok)).toBe(true)
    expect(ConnectorManifestSchema.Check({ ...ok, evil: true })).toBe(false)
  })

  it('runtime schema 与 shared 字段集合一致', () => {
    const src = readFileSync(
      new URL('../../../../services/pi-runtime/src/connectors/manifest.ts', import.meta.url),
      'utf8',
    )
    for (const key of ['id', 'label', 'description', 'transport', 'auth', 'toolPolicy', 'pathArgs', 'hooks', 'scopes']) {
      expect(src, `runtime schema 缺少字段 ${key}`).toContain(`${key}:`)
    }
  })
})
