import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

export const connectorManifestSchema = Type.Object({
  id: Type.String({ pattern: '^[a-z0-9][a-z0-9-]*$' }),
  label: Type.String({ minLength: 1 }),
  description: Type.String({ minLength: 1 }),
  transport: Type.Union([
    Type.Object({ kind: Type.Literal('stdio'), command: Type.String({ minLength: 1 }), args: Type.Array(Type.String()) }),
    Type.Object({ kind: Type.Literal('streamableHttp'), url: Type.String({ minLength: 1 }) }),
  ]),
  auth: Type.Union([
    Type.Object({ kind: Type.Literal('none') }),
    Type.Object({ kind: Type.Literal('token'), envVar: Type.String({ minLength: 1 }) }),
    Type.Object({ kind: Type.Literal('oauth'), issuer: Type.String({ minLength: 1 }) }),
  ]),
  toolPolicy: Type.Object({
    allow: Type.Optional(Type.Array(Type.String())),
    deny: Type.Optional(Type.Array(Type.String())),
    approval: Type.Union([Type.Literal('auto'), Type.Literal('prompt'), Type.Literal('deny')]),
  }),
  // 路径型参数声明（toolName → 参数名数组）：与 shared schema 逐字段对齐（契约测试 pin）。
  pathArgs: Type.Optional(Type.Record(Type.String(), Type.Array(Type.String()))),
  hooks: Type.Optional(Type.Object({
    prepareArgs: Type.Optional(Type.String()),
    postProcessResult: Type.Optional(Type.String()),
  })),
  scopes: Type.Object({
    users: Type.Optional(Type.Array(Type.String())),
    workspaces: Type.Optional(Type.Array(Type.String())),
  }),
}, { additionalProperties: false })

export type ConnectorManifestRuntime = Static<typeof connectorManifestSchema>

export function parseConnectorManifest(raw: unknown): ConnectorManifestRuntime {
  if (!Value.Check(connectorManifestSchema, raw)) {
    throw new Error('invalid connector manifest')
  }
  return raw
}

export function connectorToolName(connectorId: string, toolName: string): string {
  return `mcp__${connectorId}__${toolName}`
}
