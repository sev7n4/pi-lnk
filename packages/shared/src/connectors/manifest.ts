import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

const schema = Type.Object({
  id: Type.String({ pattern: '^[a-z0-9][a-z0-9-]*$' }),
  label: Type.String({ minLength: 1 }),
  description: Type.String({ minLength: 1 }),
  transport: Type.Union([
    Type.Object({
      kind: Type.Literal('stdio'),
      command: Type.String({ minLength: 1 }),
      args: Type.Array(Type.String()),
    }),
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
  /**
   * 路径型参数声明（toolName → 参数名数组）：runtime 路径守卫据此对每个参数
   * 逐个执行 root 内校验；未声明的工具不守卫（目录可扩展），但 root 缺失仍 fail closed。
   */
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

// TypeBox 1.3.7 的 Check 只在 typebox/value 子路径；绑定为 schema 实例方法以匹配契约测试 API。
export const ConnectorManifestSchema = Object.assign(schema, {
  Check: (value: unknown): boolean => Value.Check(schema, value),
})

// VoiceStudio 等后续 MCP 服务复用同一座桥时依赖的形状契约：协议与认证种类不变，无需新增运行时代码。
export const CONNECTOR_MANIFEST_SHAPE = {
  transport: 'stdio | streamableHttp',
  auth: 'none | token | oauth',
} as const

export type ConnectorManifest = Static<typeof schema>
export type ConnectorGrantStatus = 'available' | 'connecting' | 'ready' | 'needs_auth' | 'error' | 'disabled'

export interface ConnectorSummary {
  id: string
  label: string
  description: string
  status: ConnectorGrantStatus
  toolCount: number
  authRequired: boolean
}

export function connectorToolName(connectorId: string, toolName: string): string {
  return `mcp__${connectorId}__${toolName}`
}
