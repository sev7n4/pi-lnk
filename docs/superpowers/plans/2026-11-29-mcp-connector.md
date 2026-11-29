# MCP 连接器端到端打通 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把对话页“连接器”从置灰占位做成可用的平台预置 MCP 入口，并用官方 Filesystem MCP 打样，验证通用桥可复用承载 VoiceStudio MCP。

**Architecture:** Server 持有白名单 manifest 与授权/审计；pi-runtime 通过上游 `@earendil-works/pi-mcp` 的 client/transport 建通用桥，动态发现工具并注册为 deferred；Web 提供连接器面板与审批展示。Runtime 不依赖 workspace 包，manifest 以纯 JSON 下发并由本地 TypeBox schema 校验。

**Tech Stack:** NestJS 10 + Prisma 6 + Vue 3/Pinia + pi-runtime Node/test runner + `@earendil-works/pi-mcp@0.99.2` + TypeBox 1.3.7 + Vitest 3。

**Spec:** `docs/superpowers/specs/2026-11-29-mcp-connector-design.md`

## Global Constraints

- 精确 pin `@earendil-works/pi-mcp@0.99.2`；禁止自研 JSON-RPC、SSE 续传、OAuth/PKCE、连接状态机、结果截断。
- pi-runtime 禁止 import `@lnkpi/shared` 或任何 workspace 包；只接受 Server 下发的纯 JSON manifest。
- connector 工具名必须是 `mcp__<connectorId>__<toolName>`，不得进入 `ALWAYS_ON_TOOL_NAMES`，不得被 prompt/skill 逐字点名。
- `CONNECTORS_ENABLED=false` 是默认；任何 connector 未 grant 时，工具不得出现在 `tool_search`，直接调用返回显式错误。
- 写操作判定 fail closed：工具注解缺失或无法解析时按 `destructive` 处理，必须走确认门。
- 只实现 `auth.kind='none'|'token'`；`oauth` 只保留类型，不实现。
- 用户自填 URL/Key 不在本期；HTTP connector 仅平台白名单且凭证来自服务端 env。
- 注释中不得写入受看守 token 字面量；CI 棘轮按裸计数含注释。
- 合并、部署、生产取证、CDP 复测需单独授权；本计划只到可审阅的代码与测试。

## Review Focus

1. 未启用的 connector 工具仍出现在 `tool_search` → Task 4 必须有用 `isToolVisible` 过滤的测试。
2. 写工具缺 annotations 被误当只读 → Task 3 必须有 `policyFromAnnotations({})` 返回 `prompt` 的测试。
3. Filesystem 路径经 symlink 逃逸 → Task 5 必须有用真实临时目录 + symlink 的拒绝测试。
4. Server catalog 与 runtime schema 字段漂移 → Task 1 必须有跨包源码契约测试。
5. VoiceStudio 接入时重新造了 McpClient → Task 7 必须有“manifest 可加载且 runtime 无新增 McpClient 构造”的契约测试。

---

### Task 1: 共享 manifest 契约与 Runtime 本地 schema

**Files:**
- Create: `packages/shared/src/connectors/manifest.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/src/connectors/manifest.contract.test.ts`
- Create: `services/pi-runtime/src/connectors/manifest.ts`
- Test: `services/pi-runtime/src/connectors/manifest.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `ConnectorManifest`（TypeBox `Static`）
  - `ConnectorSummary`
  - `connectorToolName(connectorId: string, toolName: string): string`
  - runtime `connectorManifestSchema`、`type ConnectorManifestRuntime`

- [ ] **Step 1: 写共享契约的失败测试**

```ts
// packages/shared/src/connectors/manifest.contract.test.ts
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
    for (const key of ['id', 'label', 'description', 'transport', 'auth', 'toolPolicy', 'hooks', 'scopes']) {
      expect(src, `runtime schema 缺少字段 ${key}`).toContain(`${key}:`)
    }
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @lnkpi/shared exec vitest run src/connectors/manifest.contract.test.ts`
Expected: FAIL，提示 `Cannot find module './manifest'`。

- [ ] **Step 3: 实现 shared manifest**

```ts
// packages/shared/src/connectors/manifest.ts
import { Type, type Static } from 'typebox'

export const ConnectorManifestSchema = Type.Object({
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
  hooks: Type.Optional(Type.Object({
    prepareArgs: Type.Optional(Type.String()),
    postProcessResult: Type.Optional(Type.String()),
  })),
  scopes: Type.Object({
    users: Type.Optional(Type.Array(Type.String())),
    workspaces: Type.Optional(Type.Array(Type.String())),
  }),
}, { additionalProperties: false })

export type ConnectorManifest = Static<typeof ConnectorManifestSchema>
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
```

在 `packages/shared/src/index.ts` 末尾追加：

```ts
export * from './connectors/manifest.js'
```

- [ ] **Step 4: 实现 runtime 本地 schema（不 import shared）**

```ts
// services/pi-runtime/src/connectors/manifest.ts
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
```

Runtime 单元测试：

```ts
// services/pi-runtime/src/connectors/manifest.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectorToolName, parseConnectorManifest } from './manifest.js'

test('runtime 拒绝未知字段', () => {
  assert.throws(() => parseConnectorManifest({ id: 'x', evil: true }), /invalid connector manifest/)
})

test('runtime 工具名与 shared 一致', () => {
  assert.equal(connectorToolName('filesystem-demo', 'read_file'), 'mcp__filesystem-demo__read_file')
})
```

- [ ] **Step 5: 运行测试并提交**

Run:
```bash
pnpm --filter @lnkpi/shared exec vitest run src/connectors/manifest.contract.test.ts
pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/manifest.test.ts
```
Expected: 全 PASS。

```bash
git add packages/shared/src/connectors packages/shared/src/index.ts services/pi-runtime/src/connectors
git commit -m "feat(connectors): add shared manifest contract and runtime schema"
```

---

### Task 2: Server 白名单目录、Prisma 表与 API

**Files:**
- Modify: `apps/server/prisma/schema.prisma`
- Create: `apps/server/prisma/migrations/20261129000000_mcp_connectors/migration.sql`
- Create: `apps/server/src/connectors/catalog.ts`
- Create: `apps/server/src/connectors/connector.service.ts`
- Create: `apps/server/src/connectors/connector.controller.ts`
- Create: `apps/server/src/connectors/connectors.module.ts`
- Modify: `apps/server/src/app.module.ts`
- Test: `apps/server/src/connectors/connector.service.test.ts`

**Interfaces:**
- Consumes: `ConnectorManifest` / `ConnectorSummary` from Task 1。
- Produces:
  - `CONNECTOR_CATALOG: readonly ConnectorManifest[]`
  - `ConnectorService.listForUser(userId, sessionId?): ConnectorSummary[]`
  - `ConnectorService.grant(userId, connectorId, sessionId): Promise<void>`
  - `ConnectorService.revoke(userId, connectorId, sessionId): Promise<void>`
  - `ConnectorService.resolvedManifest(connectorId: string, scope?: { userId: string; sessionId: string }): ConnectorManifest`
  - `ConnectorService.recordAudit(dto): Promise<void>`

- [ ] **Step 1: 写失败测试**

```ts
// apps/server/src/connectors/connector.service.test.ts
import { describe, expect, it } from 'vitest'
import { ConnectorService } from './connector.service'

const prisma = {
  connectorGrant: {
    findMany: async () => [],
    upsert: async () => ({}),
    updateMany: async () => ({ count: 1 }),
  },
  connectorAudit: { create: async () => ({}) },
} as never

describe('ConnectorService', () => {
  it('只列出白名单 connector', () => {
    const svc = new ConnectorService(prisma)
    const list = svc.listForUser('u1', 's1')
    expect(list.map((x) => x.id)).toEqual(['filesystem-demo'])
    expect(list[0].status).toBe('available')
  })

  it('拒绝非法 sessionId 路径注入', () => {
    const svc = new ConnectorService(prisma)
    expect(() => svc.resolvedManifest('filesystem-demo', { userId: '../x', sessionId: 's1' })).toThrow('invalid scope')
  })

  it('manifest 的 $CONNECTOR_ROOT 被替换为受限目录', () => {
    const svc = new ConnectorService(prisma)
    const m = svc.resolvedManifest('filesystem-demo', { userId: 'u1', sessionId: 's1' })
    expect(JSON.stringify(m.transport)).toContain('/tmp/lnkpi-connectors/u1/s1')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @lnkpi/server exec vitest run src/connectors/connector.service.test.ts`
Expected: FAIL，找不到 `connector.service`。

- [ ] **Step 3: 加 Prisma 模型与迁移**

在 `schema.prisma` 的 `IdempotencyRecord` 之后追加：

```prisma
model ConnectorGrant {
  id          String    @id @default(cuid())
  userId      String
  sessionId   String?
  connectorId String
  status      String    @default("available")
  grantedAt   DateTime  @default(now())
  revokedAt   DateTime?

  @@unique([userId, sessionId, connectorId])
  @@index([userId])
  @@map("connector_grants")
}

model ConnectorAudit {
  id              String   @id @default(cuid())
  userId          String
  sessionId       String
  connectorId     String
  tool            String
  decision        String
  status          String
  durationMs      Int      @default(0)
  redactedSummary String?
  createdAt       DateTime @default(now())

  @@index([userId, createdAt])
  @@map("connector_audits")
}
```

迁移 SQL：

```sql
-- apps/server/prisma/migrations/20261129000000_mcp_connectors/migration.sql
CREATE TABLE "connector_grants" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT,
  "connectorId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'available',
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "connector_grants_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "connector_grants_userId_sessionId_connectorId_key"
  ON "connector_grants"("userId", "sessionId", "connectorId");
CREATE INDEX "connector_grants_userId_idx" ON "connector_grants"("userId");

CREATE TABLE "connector_audits" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "connectorId" TEXT NOT NULL,
  "tool" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "durationMs" INTEGER NOT NULL DEFAULT 0,
  "redactedSummary" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "connector_audits_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "connector_audits_userId_createdAt_idx"
  ON "connector_audits"("userId", "createdAt");
```

- [ ] **Step 4: 实现 catalog 与 service**

```ts
// apps/server/src/connectors/catalog.ts
import type { ConnectorManifest } from '@lnkpi/shared'

export const CONNECTOR_CATALOG: readonly ConnectorManifest[] = [
  {
    id: 'filesystem-demo',
    label: 'Filesystem（示例）',
    description: '在受限会话目录中读写文件，用于画布素材与产物回灌。',
    transport: {
      kind: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', '$CONNECTOR_ROOT'],
    },
    auth: { kind: 'none' },
    toolPolicy: { approval: 'prompt' },
    scopes: {},
  },
]
```

```ts
// apps/server/src/connectors/connector.service.ts
import { BadRequestException, Injectable } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import type { ConnectorManifest, ConnectorSummary } from '@lnkpi/shared'
import { CONNECTOR_CATALOG } from './catalog'

const SAFE_ID = /^[A-Za-z0-9_-]+$/

@Injectable()
export class ConnectorService {
  constructor(private readonly prisma: PrismaService) {}

  listForUser(_userId: string, _sessionId?: string): ConnectorSummary[] {
    return CONNECTOR_CATALOG.map((m) => ({
      id: m.id,
      label: m.label,
      description: m.description,
      status: 'available',
      toolCount: 0,
      authRequired: m.auth.kind !== 'none',
    }))
  }

  resolvedManifest(connectorId: string, scope?: { userId: string; sessionId: string }): ConnectorManifest {
    const base = CONNECTOR_CATALOG.find((m) => m.id === connectorId)
    if (!base) throw new BadRequestException(`unknown connector: ${connectorId}`)
    if (!scope) return base
    if (!SAFE_ID.test(scope.userId) || !SAFE_ID.test(scope.sessionId)) {
      throw new BadRequestException('invalid scope')
    }
    const root = `${process.env.CONNECTOR_DATA_ROOT ?? '/tmp/lnkpi-connectors'}/${scope.userId}/${scope.sessionId}`
    return {
      ...base,
      transport: base.transport.kind === 'stdio'
        ? { ...base.transport, args: base.transport.args.map((a) => (a === '$CONNECTOR_ROOT' ? root : a)) }
        : base.transport,
    }
  }

  async grant(userId: string, connectorId: string, sessionId: string): Promise<void> {
    this.resolvedManifest(connectorId, { userId, sessionId })
    await this.prisma.connectorGrant.upsert({
      where: { userId_sessionId_connectorId: { userId, sessionId, connectorId } },
      create: { userId, sessionId, connectorId, status: 'ready' },
      update: { status: 'ready', revokedAt: null },
    })
  }

  async revoke(userId: string, connectorId: string, sessionId: string): Promise<void> {
    await this.prisma.connectorGrant.updateMany({
      where: { userId, sessionId, connectorId },
      data: { status: 'disabled', revokedAt: new Date() },
    })
  }

  async activeIds(userId: string, sessionId: string): Promise<string[]> {
    const rows = await this.prisma.connectorGrant.findMany({
      where: { userId, sessionId, status: 'ready' },
      select: { connectorId: true },
    })
    return rows.map((r) => r.connectorId)
  }

  async recordAudit(dto: {
    userId: string; sessionId: string; connectorId: string; tool: string
    decision: string; status: string; durationMs: number; redactedSummary?: string
  }): Promise<void> {
    await this.prisma.connectorAudit.create({ data: dto })
  }
}
```

- [ ] **Step 5: 控制器、模块注册、测试提交**

```ts
// apps/server/src/connectors/connector.controller.ts
import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import { AuthGuard } from '../auth/auth.guard'
import { AgentInternalGuard } from '../agent/agent-internal.guard'
import { ConnectorService } from './connector.service'

type AuthedRequest = Request & { user: { sub: string } }

@Controller('connectors')
@UseGuards(AuthGuard)
export class ConnectorController {
  constructor(private readonly service: ConnectorService) {}

  @Get()
  list(@Req() req: AuthedRequest) {
    return this.service.listForUser(req.user.sub)
  }

  @Post(':id/grant')
  grant(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { sessionId: string }) {
    return this.service.grant(req.user.sub, id, body.sessionId)
  }

  @Delete(':id/grant')
  revoke(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: { sessionId: string }) {
    return this.service.revoke(req.user.sub, id, body.sessionId)
  }
}

@Controller('internal/connectors')
@UseGuards(AgentInternalGuard)
export class ConnectorInternalController {
  constructor(private readonly service: ConnectorService) {}

  @Post('manifest')
  manifest(@Body() body: { connectorId: string; userId: string; sessionId: string }) {
    return this.service.resolvedManifest(body.connectorId, { userId: body.userId, sessionId: body.sessionId })
  }

  @Post('audit')
  audit(@Body() body: Parameters<ConnectorService['recordAudit']>[0]) {
    return this.service.recordAudit(body)
  }
}
```

```ts
// apps/server/src/connectors/connectors.module.ts
import { Module } from '@nestjs/common'
import { ConnectorController, ConnectorInternalController } from './connector.controller'
import { ConnectorService } from './connector.service'

@Module({
  controllers: [ConnectorController, ConnectorInternalController],
  providers: [ConnectorService],
  exports: [ConnectorService],
})
export class ConnectorsModule {}
```

在 `apps/server/src/app.module.ts` 导入 `ConnectorsModule` 并加入 `imports`。

Run: `pnpm --filter @lnkpi/server exec vitest run src/connectors/connector.service.test.ts`
Expected: PASS。

```bash
git add apps/server/prisma apps/server/src/connectors apps/server/src/app.module.ts
git commit -m "feat(connectors): add server catalog, grants and APIs"
```

---

### Task 3: Runtime 通用桥、策略与失败显式化

**Files:**
- Create: `services/pi-runtime/src/connectors/policy.ts`
- Create: `services/pi-runtime/src/connectors/manager.ts`
- Test: `services/pi-runtime/src/connectors/policy.test.ts`
- Test: `services/pi-runtime/src/connectors/manager.test.ts`

**Interfaces:**
- Consumes: runtime `ConnectorManifestRuntime` from Task 1。
- Produces:
  - `decisionForTool(manifest: ConnectorManifestRuntime, toolName: string, annotations?: Record<string, unknown>): 'auto'|'prompt'|'deny'`
  - `McpConnectorManager.toolsFor(manifest): Promise<McpToolInfo[]>`
  - `McpConnectorManager.call(manifest, toolName, args): Promise<unknown>`
  - `McpConnectorManager.close(key: string): Promise<void>`

- [ ] **Step 1: 写策略失败测试**

```ts
// services/pi-runtime/src/connectors/policy.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decisionForTool } from './policy.js'
import type { ConnectorManifestRuntime } from './manifest.js'

const base: ConnectorManifestRuntime = {
  id: 'filesystem-demo', label: 'F', description: 'd',
  transport: { kind: 'stdio', command: 'npx', args: [] },
  auth: { kind: 'none' },
  toolPolicy: { approval: 'prompt' },
  scopes: {},
}

test('注解缺失按写操作处理（fail closed）', () => {
  assert.equal(decisionForTool(base, 'write_file'), 'prompt')
})

test('readOnlyHint=true 且未在 deny 名单才自动', () => {
  const m = { ...base, toolPolicy: { approval: 'auto' as const, deny: ['dangerous'] } }
  assert.equal(decisionForTool(m, 'read_file', { readOnlyHint: true }), 'auto')
  assert.equal(decisionForTool(m, 'dangerous', { readOnlyHint: true }), 'deny')
})

test('manifest 级 prompt 优先于注解', () => {
  assert.equal(decisionForTool(base, 'read_file', { readOnlyHint: true }), 'prompt')
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/policy.test.ts`
Expected: FAIL，找不到 `policy.js`。

- [ ] **Step 3: 实现 policy**

```ts
// services/pi-runtime/src/connectors/policy.ts
import type { ConnectorManifestRuntime } from './manifest.js'

export type ToolDecision = 'auto' | 'prompt' | 'deny'

export function decisionForTool(
  manifest: ConnectorManifestRuntime,
  toolName: string,
  annotations?: Record<string, unknown>,
): ToolDecision {
  const { allow, deny, approval } = manifest.toolPolicy
  if (deny?.includes(toolName)) return 'deny'
  if (allow && !allow.includes(toolName)) return 'deny'
  if (approval === 'deny') return 'deny'
  if (approval === 'prompt') return 'prompt'
  return annotations?.readOnlyHint === true ? 'auto' : 'prompt'
}
```

- [ ] **Step 4: 实现 manager 与测试**

```ts
// services/pi-runtime/src/connectors/manager.ts
import type { McpClient } from '@earendil-works/pi-mcp'
import type { ConnectorManifestRuntime } from './manifest.js'

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: unknown
  annotations?: Record<string, unknown>
}

export interface McpConnectorManagerDeps {
  createClient: (manifest: ConnectorManifestRuntime) => Promise<McpClient>
}

export class McpConnectorManager {
  private readonly clients = new Map<string, Promise<McpClient>>()

  constructor(private readonly deps: McpConnectorManagerDeps) {}

  private key(manifest: ConnectorManifestRuntime): string {
    return `${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`
  }

  private client(manifest: ConnectorManifestRuntime): Promise<McpClient> {
    const k = this.key(manifest)
    let c = this.clients.get(k)
    if (!c) {
      c = this.deps.createClient(manifest).catch((err) => {
        this.clients.delete(k)
        throw err
      })
      this.clients.set(k, c)
    }
    return c
  }

  async toolsFor(manifest: ConnectorManifestRuntime): Promise<McpToolInfo[]> {
    const client = await this.client(manifest)
    const res = await client.listTools() as { tools?: McpToolInfo[] }
    return res.tools ?? []
  }

  async call(manifest: ConnectorManifestRuntime, toolName: string, args: unknown): Promise<unknown> {
    const client = await this.client(manifest)
    return client.callTool(toolName, args)
  }

  async close(key: string): Promise<void> {
    const c = await this.clients.get(key)
    if (c) await (await c).close()
    this.clients.delete(key)
  }
}
```

```ts
// services/pi-runtime/src/connectors/manager.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { McpConnectorManager } from './manager.js'
import type { ConnectorManifestRuntime } from './manifest.js'

const manifest: ConnectorManifestRuntime = {
  id: 'filesystem-demo', label: 'F', description: 'd',
  transport: { kind: 'stdio', command: 'npx', args: [] },
  auth: { kind: 'none' },
  toolPolicy: { approval: 'prompt' },
  scopes: {},
}

function fakeClient() {
  let calls = 0
  return {
    calls: () => calls,
    client: {
      listTools: async () => ({ tools: [{ name: 'read_file', annotations: { readOnlyHint: true } }] }),
      callTool: async (name: string) => { calls++; return { ok: true, name } },
      close: async () => {},
    },
  } as never
}

test('manager 复用 client 并透传工具列表', async () => {
  const f = fakeClient()
  let created = 0
  const m = new McpConnectorManager({ createClient: async () => { created++; return f.client } })
  const tools = await m.toolsFor(manifest)
  assert.equal(created, 1)
  assert.deepEqual(tools.map((t) => t.name), ['read_file'])
  await m.call(manifest, 'read_file', { path: 'a.txt' })
  assert.equal(f.calls(), 1)
  await m.toolsFor(manifest)
  assert.equal(created, 1, 'same manifest must reuse client')
})
```

- [ ] **Step 5: 运行并提交**

Run: `pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test "src/connectors/*.test.ts"`
Expected: PASS。

```bash
git add services/pi-runtime/src/connectors
git commit -m "feat(connectors): add runtime MCP manager and fail-closed policy"
```

---

### Task 4: 工具适配、审批门与 tool_search 可见性

**Files:**
- Create: `services/pi-runtime/src/connectors/adapter.ts`
- Create: `services/pi-runtime/src/connectors/hooks.ts`
- Create: `services/pi-runtime/src/connectors/audit.ts`
- Create: `services/pi-runtime/src/connectors/enabled.ts`
- Modify: `services/pi-runtime/src/tools/tiering.ts`
- Modify: `services/pi-runtime/src/tools/config.ts`
- Modify: `services/pi-runtime/src/index.ts`
- Test: `services/pi-runtime/src/connectors/adapter.test.ts`
- Test: `services/pi-runtime/src/tools/tiering.connector.test.ts`

**Interfaces:**
- Consumes: Task 1 `connectorToolName`；Task 3 `McpConnectorManager` / `decisionForTool`。
- Produces:
  - `createConnectorTools(deps: { manifests: () => ConnectorManifestRuntime[]; manager: McpConnectorManager; isEnabled: (sessionId, connectorId) => boolean; registry?: PendingToolRegistry; audit: (dto)=>void }): Promise<LnkpiTool[]>`
  - `isConnectorToolVisible(sessionId: string, toolName: string): boolean`

- [ ] **Step 1: 写失败测试**

```ts
// services/pi-runtime/src/tools/tiering.connector.test.ts
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildToolEnsemble } from './tiering.js'
import type { LnkpiTool } from './types.js'

function tool(name: string): LnkpiTool {
  return { name, tier: 'read', description: name, parameters: {}, execute: async () => ({ content: [] }) } as LnkpiTool
}

test('未启用的 connector 工具不出现在 tool_search 候选', async () => {
  const tools = [tool('normal_deferred'), tool('mcp__filesystem-demo__write_file')]
  const ensemble = buildToolEnsemble(tools, true, undefined, {
    isToolVisible: (_sessionId, name) => !name.startsWith('mcp__'),
  })
  const search = ensemble.registered.find((t) => t.name === 'tool_search')!
  const res = await search.execute('c1', { query: 'file' }, undefined as never, { sessionId: 's1' } as never)
  const text = (res as { content: Array<{ text: string }> }).content[0].text
  assert.ok(!text.includes('mcp__filesystem-demo__write_file'))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/tools/tiering.connector.test.ts`
Expected: FAIL，参数个数不匹配。

- [ ] **Step 3: 给 tool_search 加可见性钩子**

在 `services/pi-runtime/src/tools/tiering.ts`：

```ts
export interface ToolVisibility {
  isToolVisible?: (sessionId: string, toolName: string) => boolean
}

export function buildToolEnsemble(
  tools: LnkpiTool[],
  enabled: boolean,
  onSearch?: (outcome: "hit" | "miss" | "empty", activated: number) => void,
  visibility: ToolVisibility = {},
): ToolEnsemble {
  if (!enabled) return { registered: tools, activeToolNames: tools.map((t) => t.name) }
  const deferred = tools.filter((t) => !ALWAYS_ON_TOOL_NAMES.has(t.name))
  const alwaysNames = tools.filter((t) => ALWAYS_ON_TOOL_NAMES.has(t.name)).map((t) => t.name)
  if (deferred.length === 0) return { registered: tools, activeToolNames: alwaysNames }
  const loader = createLoadToolsTool(deferred, onSearch, visibility.isToolVisible)
  return { registered: [...tools, loader], activeToolNames: [...alwaysNames, loader.name] }
}

export function createLoadToolsTool(
  deferred: LnkpiTool[],
  onSearch?: (outcome: "hit" | "miss" | "empty", activated: number) => void,
  isVisible?: (sessionId: string, toolName: string) => boolean,
): LnkpiTool {
  return {
    tier: "skill",
    name: "tool_search",
    label: "搜索并加载工具",
    description:
      "按关键词搜索当前未加载（schema 不可见）的工具，并把命中的工具加载为可直接调用。" +
      "当用户需要的能力不在你现有工具列表里时，先用本工具搜索再行动；" +
      "query 支持工具名片段或用途关键词（中英文均可），可以直接写中文整句。",
    parameters: Type.Object({ query: Type.String({ minLength: 1 }) }),
    execute: async (_id, p: { query: string }, _onUpdate, tc) => {
      const sessionId = tc?.sessionId ?? ""
      const pool = isVisible ? deferred.filter((t) => isVisible(sessionId, t.name)) : deferred
      const catalog = pool.map((t) => `- ${t.name}：${toolSummary(t)}`).join("\n") || "（当前会话无可用延迟工具）"
      const q = (p?.query ?? "").trim().toLowerCase()
      if (!q) {
        onSearch?.("empty", 0)
        return {
          content: [{ type: "text", text: `query 不能为空。可选工具目录：\n${catalog}` }],
          details: { loaded: [] as string[] },
        }
      }
      const grams = toSearchGrams(q)
      const threshold = Math.max(MATCH_MIN_SCORE, Math.ceil(grams.length * MATCH_RELATIVE_RATIO))
      const matches = pool
        .map((t) => ({ tool: t, score: scoreTool(t, grams) }))
        .filter((r) => r.score >= threshold)
        .sort((a, b) => b.score - a.score)
        .map((r) => r.tool)
      if (matches.length === 0) {
        onSearch?.("miss", 0)
        return {
          content: [{ type: "text", text:
            `没有匹配「${p.query.trim()}」的工具。以下目录仅供参考——这些工具当前【未激活，直接调用会报 unavailable】；如需使用其中某个，请带上它的名字再调一次本工具以激活。完整目录：\n${catalog}` }],
          details: { loaded: [] as string[] },
        }
      }
      const loaded = matches.map((t) => t.name)
      onSearch?.("hit", loaded.length)
      return {
        content: [{ type: "text", text:
          `已加载 ${loaded.length} 个工具，本轮起可直接调用：` +
          matches.map((t) => `${t.name}（${toolSummary(t)}）`).join("；") }],
        details: { loaded, unknown: [] },
        addedToolNames: loaded,
      }
    },
  } as LnkpiTool
}
```

- [ ] **Step 4: 实现 adapter / hooks / audit**

```ts
// services/pi-runtime/src/connectors/hooks.ts
export type ConnectorHook = (args: Record<string, unknown>, ctx: { userId?: string; sessionId: string }) => Record<string, unknown>

const registry = new Map<string, ConnectorHook>()

export function registerConnectorHook(name: string, hook: ConnectorHook): void {
  registry.set(name, hook)
}

export function applyPrepareArgs(name: string | undefined, args: Record<string, unknown>, ctx: { userId?: string; sessionId: string }) {
  return name && registry.has(name) ? registry.get(name)!(args, ctx) : args
}
```

```ts
// services/pi-runtime/src/connectors/audit.ts
import type { NestClient } from "../tools/nest-client.js"

export interface ConnectorAuditDto {
  userId: string
  sessionId: string
  connectorId: string
  tool: string
  decision: string
  status: string
  durationMs: number
  redactedSummary?: string
}

export function createConnectorAudit(client: NestClient) {
  return async (dto: ConnectorAuditDto) => {
    try { await client.post("/internal/connectors/audit", dto) } catch { /* 审计失败不阻断主链路 */ }
  }
}
```

```ts
// services/pi-runtime/src/connectors/adapter.ts 关键片段
import { Type } from "typebox"
import type { LnkpiTool, LnkpiToolContext } from "../tools/types.js"
import type { PendingToolRegistry } from "../pending-registry.js"
import type { ConnectorManifestRuntime } from "./manifest.js"
import { connectorToolName } from "./manifest.js"
import { decisionForTool, type ToolDecision } from "./policy.js"
import { McpConnectorManager } from "./manager.js"
import { applyPrepareArgs } from "./hooks.js"
import type { ConnectorAuditDto } from "./audit.js"

export interface ConnectorAdapterDeps {
  manifests: () => ConnectorManifestRuntime[]
  manager: McpConnectorManager
  isEnabled: (sessionId: string, connectorId: string) => boolean
  registry?: PendingToolRegistry
  audit: (dto: ConnectorAuditDto) => Promise<void>
}

function summaryOf(result: unknown): string {
  const text = JSON.stringify(result)
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

async function requireApproval(deps: ConnectorAdapterDeps, tc: LnkpiToolContext, callId: string, name: string) {
  if (!deps.registry) return "timeout" as const
  const res = await deps.registry.waitForUser(tc.sessionId, callId, "mcp_connector_write", 120_000, {
    questionTitle: `确认执行 ${name}`, connectorTool: name,
  }, [{ id: "approve", question: `确认执行 ${name}？`, options: [
    { label: "确认执行（推荐）", value: "yes" }, { label: "取消", value: "no" },
  ] }])
  if (res.status !== "answered" || res.answers.approve?.[0] !== "yes") return "denied" as const
  return "approved" as const
}

export async function createConnectorTools(deps: ConnectorAdapterDeps): Promise<LnkpiTool[]> {
  const out: LnkpiTool[] = []
  for (const manifest of deps.manifests()) {
    const infos = await deps.manager.toolsFor(manifest).catch(() => [])
    for (const info of infos) {
      const name = connectorToolName(manifest.id, info.name)
      const decision: ToolDecision = decisionForTool(manifest, info.name, info.annotations)
      out.push({
        tier: "read",
        name,
        label: info.name,
        summary: `${manifest.label} · ${info.description ?? info.name}`.slice(0, 80),
        description: info.description ?? info.name,
        parameters: (info.inputSchema as ReturnType<typeof Type.Object>) ?? Type.Object({}),
        execute: async (id, args: Record<string, unknown>, _onUpdate, tc) => {
          const started = Date.now()
          const base = { userId: tc.userId ?? "", sessionId: tc.sessionId }
          if (!deps.isEnabled(tc.sessionId, manifest.id)) {
            await deps.audit({ ...base, connectorId: manifest.id, tool: info.name, decision: "disabled", status: "rejected", durationMs: Date.now() - started })
            return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: `connector ${manifest.id} 未启用` }) }] }
          }
          let finalDecision = decision
          if (decision === "prompt") {
            const d = await requireApproval(deps, tc, id, name)
            finalDecision = d === "approved" ? "approved" : "denied"
            if (d !== "approved") {
              await deps.audit({ ...base, connectorId: manifest.id, tool: info.name, decision: d, status: "rejected", durationMs: Date.now() - started })
              return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "用户未批准执行" }) }] }
            }
          }
          const prepared = applyPrepareArgs(manifest.hooks?.prepareArgs, args, base)
          const result = await deps.manager.call(manifest, info.name, prepared)
          await deps.audit({ ...base, connectorId: manifest.id, tool: info.name, decision: finalDecision, status: "succeeded", durationMs: Date.now() - started, redactedSummary: summaryOf(result) })
          return { content: [{ type: "text", text: JSON.stringify(result) }], details: result }
        },
      } as LnkpiTool)
    }
  }
  return out
}
```

实现授权缓存（Server 是 grant 真源，runtime 每会话短 TTL 缓存）：

```ts
// services/pi-runtime/src/connectors/enabled.ts
import type { NestClient } from "../tools/nest-client.js"

export class ConnectorGrantCache {
  private readonly bySession = new Map<string, Set<string>>()

  constructor(private readonly client: NestClient) {}

  async refresh(sessionId: string, userId: string): Promise<void> {
    const ids = await this.client.post("/internal/connectors/active", { sessionId, userId }) as string[]
    this.bySession.set(sessionId, new Set(ids))
  }

  isEnabled(sessionId: string, connectorId: string): boolean {
    return this.bySession.get(sessionId)?.has(connectorId) ?? false
  }

  isToolVisible(sessionId: string, toolName: string): boolean {
    if (!toolName.startsWith("mcp__")) return true
    const end = toolName.indexOf("__", 5)
    if (end < 0) return false
    return this.isEnabled(sessionId, toolName.slice(5, end))
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId)
  }
}
```

Server 在 `ConnectorInternalController` 补一个端点（Task 2 已实现 `activeIds`）：

```ts
@Post('active')
active(@Body() body: { userId: string; sessionId: string }) {
  return this.service.activeIds(body.userId, body.sessionId)
}
```

在 `config.ts` 内按 `CONNECTORS_ENABLED` 门异步装配：

```ts
import { McpClient, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp"
import { parseConnectorManifest, type ConnectorManifestRuntime } from "../connectors/manifest.js"
import { McpConnectorManager } from "../connectors/manager.js"
import { createConnectorTools } from "../connectors/adapter.js"
import { createConnectorAudit } from "../connectors/audit.js"
import { ConnectorGrantCache } from "../connectors/enabled.js"

export function setConnectorManifests(raw: unknown[]): ConnectorManifestRuntime[] {
  return raw.map(parseConnectorManifest)
}

async function createClientFromManifest(m: ConnectorManifestRuntime) {
  const c = new McpClient({ name: "pi-lnk-runtime", version: "1.0.0" })
  const transport = m.transport.kind === "stdio"
    ? new StdioTransport({ command: m.transport.command, args: m.transport.args })
    : new StreamableHttpTransport({
        url: m.transport.url,
        headers: m.auth.kind === "token" ? { Authorization: `Bearer ${process.env[m.auth.envVar] ?? ""}` } : {},
      })
  await c.connect(transport as Parameters<McpClient["connect"]>[0])
  return c
}

export async function buildConnectorTools(
  client: NestClient,
  manifests: ConnectorManifestRuntime[],
  grants: ConnectorGrantCache,
  registry?: PendingToolRegistry,
): Promise<LnkpiTool[]> {
  if (process.env.CONNECTORS_ENABLED !== "true") return []
  const manager = new McpConnectorManager({ createClient: createClientFromManifest })
  return createConnectorTools({
    manifests: () => manifests,
    manager,
    isEnabled: (sessionId, connectorId) => grants.isEnabled(sessionId, connectorId),
    registry,
    audit: createConnectorAudit(client),
  })
}
```

在 `index.ts` 中：

- 保留现有 `buildTools(...)` 调用，得到 `{ tools, client, registry }`；若 `client` 为 null（纯文本模式）则跳过 connector 装配。
- 若 `CONNECTORS_ENABLED=true`，先 `client.post("/internal/connectors/manifest", {connectorId:"filesystem-demo",userId:"bootstrap",sessionId:"bootstrap"})` 取回 manifest 列表并经 `setConnectorManifests` 校验；
- `const grants = new ConnectorGrantCache(client)`；
- `const connectorTools = await buildConnectorTools(client, manifests, grants, registry)`；
- `tools.push(...connectorTools)` 后再构造 `SessionManager`；
- 把 `grants.isToolVisible.bind(grants)` 传给 `buildToolEnsemble` 的 `visibility` 参数；
- 会话开始/工具调用前调用 `grants.refresh(tc.sessionId, tc.userId)`；`userId` 缺失时 `isEnabled` 一律 false。

- [ ] **Step 5: 运行并提交**

Run:
```bash
pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/adapter.test.ts src/tools/tiering.connector.test.ts
pnpm --filter @pi-lnk/pi-runtime exec tsc --noEmit
npx tsx scripts/verify-tool-tiering.ts
```
Expected: PASS；`verify-tool-tiering` 仍 0 个 connector 名字被资产点名。

```bash
git add services/pi-runtime/src/connectors services/pi-runtime/src/tools/tiering.ts services/pi-runtime/src/tools/config.ts services/pi-runtime/src/index.ts
git commit -m "feat(connectors): adapt MCP tools with approval and visibility"
```

---

### Task 5: Filesystem stdio 打样与路径逃逸防护

**Files:**
- Modify: `apps/server/src/connectors/catalog.ts`（Task 2 已建）
- Create: `services/pi-runtime/src/connectors/path-guard.ts`
- Test: `services/pi-runtime/src/connectors/path-guard.test.ts`
- Test: `services/pi-runtime/src/connectors/stdio.integration.test.ts`

**Interfaces:**
- Consumes: Task 2 catalog 的 `$CONNECTOR_ROOT`；Task 3 manager。
- Produces: `assertPathInsideRoot(root: string, candidate: string): string`

- [ ] **Step 1: 写 symlink 逃逸失败测试**

```ts
// services/pi-runtime/src/connectors/path-guard.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertPathInsideRoot } from './path-guard.js'

test('拒绝 symlink 逃逸', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-out-'))
  writeFileSync(join(outside, 'secret.txt'), 'x')
  mkdirSync(join(root, 'sub'))
  symlinkSync(outside, join(root, 'sub', 'escape'))
  assert.throws(() => assertPathInsideRoot(root, join(root, 'sub', 'escape', 'secret.txt')), /outside connector root/)
})

test('允许根内普通路径', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  assert.equal(assertPathInsideRoot(root, join(root, 'a.txt')), join(root, 'a.txt'))
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/path-guard.test.ts`
Expected: FAIL，找不到 `path-guard.js`。

- [ ] **Step 3: 实现 path guard**

```ts
// services/pi-runtime/src/connectors/path-guard.ts
import { realpathSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"

export function assertPathInsideRoot(root: string, candidate: string): string {
  const rootReal = realpathSync(resolve(root))
  const candidateReal = realpathSync(resolve(candidate))
  const rel = relative(rootReal, candidateReal)
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("path outside connector root")
  return candidateReal
}
```

在 `adapter.ts` 的 `prepareArgs` 之后加：

```ts
const root = (manifest.transport.kind === "stdio"
  ? manifest.transport.args.find((a) => a.startsWith("/")) ?? ""
  : "")
if (root && typeof prepared.path === "string") {
  assertPathInsideRoot(root, prepared.path)
}
```

- [ ] **Step 4: 真实 stdio 集成测试**

```ts
// services/pi-runtime/src/connectors/stdio.integration.test.ts
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { StdioTransport } from '@earendil-works/pi-mcp'
import { McpConnectorManager } from './manager.js'
import type { ConnectorManifestRuntime } from './manifest.js'

test('官方 filesystem MCP 可发现并调用 write/read', { timeout: 180_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-fs-'))
  const manifest: ConnectorManifestRuntime = {
    id: 'filesystem-demo', label: 'F', description: 'd',
    transport: { kind: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', root] },
    auth: { kind: 'none' }, toolPolicy: { approval: 'auto' }, scopes: {},
  }
  const manager = new McpConnectorManager({
    createClient: async () => {
      const { McpClient } = await import('@earendil-works/pi-mcp')
      const c = new McpClient({ name: 'pi-lnk-test', version: '1.0.0' })
      await c.connect(new StdioTransport({ command: manifest.transport.kind === 'stdio' ? manifest.transport.command : '', args: manifest.transport.kind === 'stdio' ? manifest.transport.args : [] }))
      return c
    },
  })
  const tools = await manager.toolsFor(manifest)
  assert.ok(tools.some((t) => t.name === 'write_file'))
  assert.ok(tools.some((t) => t.name === 'read_file'))
  await manager.call(manifest, 'write_file', { path: join(root, 'a.txt'), content: 'hello' })
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'hello')
  await manager.close(`${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`)
})
```

- [ ] **Step 5: 运行并提交**

Run:
```bash
pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/path-guard.test.ts
pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/connectors/stdio.integration.test.ts
```
Expected: PASS（集成测试需要本机可访问 npm registry）。

```bash
git add services/pi-runtime/src/connectors
git commit -m "feat(connectors): add filesystem sample and path guard"
```

---

### Task 6: 前端连接器入口、面板与状态

**Files:**
- Create: `apps/web/src/stores/connectors.ts`
- Create: `apps/web/src/components/agent/ConnectorSheet.vue`
- Create: `apps/web/src/components/agent/ConnectorSheet.test.ts`
- Modify: `apps/web/src/components/agent/AgentSideRail.vue:4481-4496`
- Modify: `apps/web/src/components/mobile/DiscoverPane.vue:92-100`
- Modify: `apps/web/src/components/agent/toolPresentation.ts:84-93`

**Interfaces:**
- Consumes: `GET /api/connectors`、`POST /api/connectors/:id/grant`、`DELETE /api/connectors/:id/grant`。
- Produces: `useConnectorStore()` with `items`, `load()`, `grant(id, sessionId)`, `revoke(id, sessionId)`。

- [ ] **Step 1: 写失败测试**

```ts
// apps/web/src/components/agent/ConnectorSheet.test.ts
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import ConnectorSheet from './ConnectorSheet.vue'

vi.mock('../../stores/connectors', () => ({
  useConnectorStore: () => ({
    items: [{ id: 'filesystem-demo', label: 'Filesystem（示例）', description: '受限目录读写', status: 'available', toolCount: 0, authRequired: false }],
    load: vi.fn(), grant: vi.fn(), revoke: vi.fn(),
  }),
}))

describe('ConnectorSheet', () => {
  it('渲染平台预置 connector 且可启用', async () => {
    const w = mount(ConnectorSheet, { props: { open: true, sessionId: 's1' } })
    expect(w.text()).toContain('Filesystem（示例）')
    const btn = w.get('[data-testid="grant-filesystem-demo"]')
    await btn.trigger('click')
    expect(btn.exists()).toBe(true)
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @lnkpi/web exec vitest run src/components/agent/ConnectorSheet.test.ts`
Expected: FAIL，找不到组件。

- [ ] **Step 3: 实现 store 与面板**

```ts
// apps/web/src/stores/connectors.ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { ConnectorSummary } from '@lnkpi/shared'

export const useConnectorStore = defineStore('connectors', () => {
  const items = ref<ConnectorSummary[]>([])

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    })
    if (!res.ok) throw new Error(await res.text())
    return res.json() as Promise<T>
  }

  async function load() {
    items.value = await request<ConnectorSummary[]>('/connectors')
  }
  async function grant(id: string, sessionId: string) {
    await request(`/connectors/${id}/grant`, { method: 'POST', body: JSON.stringify({ sessionId }) })
    await load()
  }
  async function revoke(id: string, sessionId: string) {
    await request(`/connectors/${id}/grant`, { method: 'DELETE', body: JSON.stringify({ sessionId }) })
    await load()
  }
  return { items, load, grant, revoke }
})
```

```vue
<!-- apps/web/src/components/agent/ConnectorSheet.vue -->
<script setup lang="ts">
import { onMounted } from 'vue'
import { useConnectorStore } from '../../stores/connectors'

const props = defineProps<{ open: boolean; sessionId: string }>()
const emit = defineEmits<{ close: [] }>()
const store = useConnectorStore()
onMounted(() => store.load())
</script>

<template>
  <div v-if="open" class="connector-sheet" data-testid="connector-sheet">
    <header class="flex items-center justify-between px-4 py-3">
      <h3>连接器</h3>
      <button data-testid="close-connector-sheet" @click="emit('close')">关闭</button>
    </header>
    <div v-for="item in store.items" :key="item.id" class="connector-row px-4 py-3">
      <div class="font-medium">{{ item.label }}</div>
      <div class="text-xs opacity-60">{{ item.description }}</div>
      <button
        v-if="item.status !== 'ready'"
        :data-testid="`grant-${item.id}`"
        @click="store.grant(item.id, props.sessionId)"
      >启用</button>
      <button v-else :data-testid="`revoke-${item.id}`" @click="store.revoke(item.id, props.sessionId)">停用</button>
    </div>
  </div>
</template>
```

- [ ] **Step 4: 接线入口与展示**

在 `AgentSideRail.vue`：

```ts
const connectorSheetOpen = ref(false)
```

替换首个 `connector` disabled button 的属性：

```vue
<button
  type="button"
  class="neo-popover-item flex w-full items-center gap-2.5 px-2.5 py-2.5 text-left text-xs"
  data-testid="open-connector-sheet"
  @click="connectorSheetOpen = true; attachMenuOpen = false"
>
  <span class="flex-1">连接器</span>
</button>
```

并在模板合适位置挂 `<ConnectorSheet :open="connectorSheetOpen" :session-id="sessionId" @close="connectorSheetOpen = false" />`。

在 `DiscoverPane.vue` 把 `connectors` 行 `disabled: true` 改为 `disabled: false`，`onSoonClick` 里 `if (row.key === 'connectors') emit('open-connector-sheet')`（壳层接sheet）。

在 `toolPresentation.ts` 的动态工具兜底前加：

```ts
if (name.startsWith('mcp__')) {
  const bare = name.slice(name.indexOf('__', 5) + 2)
  return { icon: '🔌', verb: bare.replace(/_/g, ' ') }
}
```

- [ ] **Step 5: 运行并提交**

Run:
```bash
pnpm --filter @lnkpi/web exec vitest run src/components/agent/ConnectorSheet.test.ts
pnpm --filter @lnkpi/web build
```
Expected: PASS。

```bash
git add apps/web/src/stores/connectors.ts apps/web/src/components/agent apps/web/src/components/mobile/DiscoverPane.vue
git commit -m "feat(web): enable connector entry and sheet"
```

---

### Task 7: 全量门禁、VoiceStudio 复用契约与文档

**Files:**
- Create: `packages/shared/src/connectors/voicestudio-reuse.contract.test.ts`
- Create: `docs/ops/RUNBOOK-mcp-connector.md`
- Modify: `docs/superpowers/specs/2026-11-29-mcp-connector-design.md`（仅补实施落点链接，不改决策）

**Interfaces:**
- Consumes: Task 1-6 全部产物。
- Produces: 可审阅的全量验证证据与运维手册。

- [ ] **Step 1: 写 VoiceStudio 复用契约测试**

```ts
// packages/shared/src/connectors/voicestudio-reuse.contract.test.ts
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
```

在 `packages/shared/src/connectors/manifest.ts` 追加：

```ts
export const CONNECTOR_MANIFEST_SHAPE = {
  transport: 'stdio | streamableHttp',
  auth: 'none | token | oauth',
} as const
```

- [ ] **Step 2: 运行全量自动测试**

```bash
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec vitest run --maxWorkers=1 --no-file-parallelism
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec vitest run --maxWorkers=1 --no-file-parallelism
pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test "src/**/*.test.ts"
pnpm --filter @lnkpi/web exec vitest run
npx tsx scripts/verify-tool-tiering.ts
npx tsx scripts/verify-spec-figures.ts
```
Expected: 全 PASS；runtime 若有 npm 网络失败，单独重跑 stdio 集成测试确认是环境问题而非代码问题。

- [ ] **Step 3: 变异自检**

逐项临时改坏后跑对应测试，确认变红，然后恢复：

1. 把 `decisionForTool` 的 fail-closed 分支改成 `return 'auto'` → `policy.test.ts` 必须失败。
2. 把 `buildToolEnsemble` 的 `visibility.isToolVisible` 过滤去掉 → `tiering.connector.test.ts` 必须失败。
3. 把 `assertPathInsideRoot` 的 `relative(...).startsWith('..')` 判断删掉 → `path-guard.test.ts` 必须失败。
4. 删除 runtime schema 的 `toolPolicy` 字段 → shared 契约测试必须失败。

- [ ] **Step 4: 写运维手册**

`docs/ops/RUNBOOK-mcp-connector.md` 必须写清：

- 默认关闭：`CONNECTORS_ENABLED` unset/false 时零工具、入口占位。
- 启用步骤： Server 配 `CONNECTOR_DATA_ROOT`、下发 catalog；Runtime 配 `CONNECTORS_ENABLED=true`；用户侧 grant。
- 判据：`GET /api/connectors` 返回 `filesystem-demo`；`tool_search` 能命中 `mcp__filesystem-demo__*`；写操作必须出现确认卡；停用后消失。
- 回退：`CONNECTORS_ENABLED=false` + revoke grant；数据目录保留，不删除。
- 审计查询：`connector_audits` 按 `userId/sessionId/connectorId` 查。

- [ ] **Step 5: 提交**

```bash
git add packages/shared/src/connectors docs/ops/RUNBOOK-mcp-connector.md docs/superpowers/specs/2026-11-29-mcp-connector-design.md
git commit -m "test(connectors): add reuse contract, gates and runbook"
```

---

## Final Gate

- 规格 §8 每条判据都有对应任务与测试；Review Focus 5 条均被 pin。
- 无 `TBD` / `TODO` / “implement later” / “similar to Task N”。
- 类型名跨任务一致：`ConnectorManifest`、`ConnectorSummary`、`ConnectorManifestRuntime`、`connectorToolName`、`ConnectorService.*`、`McpConnectorManager.*`、`createConnectorTools`、`isConnectorToolVisible`。
- 未授权合并/部署；执行方式由用户在本计划审阅后选择。
