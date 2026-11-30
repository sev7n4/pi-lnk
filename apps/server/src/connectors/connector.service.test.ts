import { describe, expect, it } from 'vitest'
import { ConnectorService } from './connector.service'
import { CONNECTOR_CATALOG } from './catalog'

const prisma = {
  connectorGrant: {
    findMany: async () => [],
    upsert: async () => ({}),
    updateMany: async () => ({ count: 1 }),
  },
  connectorAudit: { create: async () => ({}) },
} as never

describe('ConnectorService', () => {
  it('只列出白名单 connector', async () => {
    const svc = new ConnectorService(prisma)
    const list = await svc.listForUser('u1', 's1')
    expect(list.map((x) => x.id)).toEqual(['filesystem-demo'])
    expect(list[0].status).toBe('available')
  })

  it('listForUser 会话级过滤：其它会话的 grant 不污染本会话状态（#1046 生产实证）', async () => {
    // 生产实证：面板 GET /connectors 曾不带 sessionId ⇒ 用户级聚合 ⇒ 会话 A 的陈旧 grant
    // 让会话 B 显示「停用」且 grant 按钮不渲染 ⇒ 新会话无法启用连接器。
    const seenWhere: Array<{ userId?: string; sessionId?: string }> = []
    const fakePrisma = {
      connectorGrant: {
        findMany: async (args: { where: { userId: string; sessionId?: string } }) => {
          seenWhere.push(args.where)
          // 模拟 DB where 过滤：ready grant 属于会话 sess-A
          if (args.where.sessionId && args.where.sessionId !== 'sess-A') return []
          return [{ connectorId: 'filesystem-demo', status: 'ready' }]
        },
        upsert: async () => ({}),
        updateMany: async () => ({ count: 1 }),
      },
      connectorAudit: { create: async () => ({}) },
    } as never
    const svc = new ConnectorService(fakePrisma)

    // 带 sessionId ⇒ 过滤条件含该会话；该会话无 grant ⇒ available（其它会话的 ready 不泄漏）
    const scoped = await svc.listForUser('u1', 'sess-B')
    expect(seenWhere[0]).toEqual({ userId: 'u1', sessionId: 'sess-B' })
    expect(scoped[0].status).toBe('available')

    // 不带 sessionId ⇒ 用户级聚合（向后兼容），ready 回流
    const userLevel = await svc.listForUser('u1')
    expect(seenWhere[1]).toEqual({ userId: 'u1' })
    expect(userLevel[0].status).toBe('ready')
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

// Round-1 fix: the three mandate tests above are left byte-identical; these
// additions guard the scope checks and state transitions they never exercised.
describe('ConnectorService 作用域与状态流转（round-1 fix）', () => {
  it('合法 userId 下的非法 sessionId 仍被拒绝', () => {
    const svc = new ConnectorService(prisma)
    expect(() => svc.resolvedManifest('filesystem-demo', { userId: 'u1', sessionId: '../x' })).toThrow('invalid scope')
  })

  it('只精确替换 $CONNECTOR_ROOT，部分匹配与其它参数保持原样', () => {
    const entry = CONNECTOR_CATALOG[0] as { transport: { args: string[] } }
    const originalArgs = entry.transport.args
    try {
      entry.transport.args = ['$CONNECTOR_ROOT', '$CONNECTOR_ROOT-tail', 'head-$CONNECTOR_ROOT', '-y']
      const svc = new ConnectorService(prisma)
      const transport = svc.resolvedManifest('filesystem-demo', { userId: 'u1', sessionId: 's1' }).transport as { args: string[] }
      expect(transport.args).toEqual([
        '/tmp/lnkpi-connectors/u1/s1',
        '$CONNECTOR_ROOT-tail',
        'head-$CONNECTOR_ROOT',
        '-y',
      ])
    } finally {
      entry.transport.args = originalArgs
    }
  })

  it('CONNECTOR_DATA_ROOT 覆盖默认根目录', () => {
    const previous = process.env.CONNECTOR_DATA_ROOT
    try {
      process.env.CONNECTOR_DATA_ROOT = '/var/tmp/connector-root'
      const svc = new ConnectorService(prisma)
      const m = svc.resolvedManifest('filesystem-demo', { userId: 'u1', sessionId: 's1' })
      expect(JSON.stringify(m.transport)).toContain('/var/tmp/connector-root/u1/s1')
    } finally {
      if (previous === undefined) delete process.env.CONNECTOR_DATA_ROOT
      else process.env.CONNECTOR_DATA_ROOT = previous
    }
  })

  it('grant 拒绝非法 scope 且不写库', async () => {
    let upserts = 0
    const fakePrisma = {
      connectorGrant: {
        findMany: async () => [],
        upsert: async () => { upserts += 1; return {} },
        updateMany: async () => ({ count: 1 }),
      },
      connectorAudit: { create: async () => ({}) },
    } as never
    const svc = new ConnectorService(fakePrisma)
    await expect(svc.grant('u1', 'filesystem-demo', '../x')).rejects.toThrow('invalid scope')
    expect(upserts).toBe(0)
  })

  it('grant → activeIds → revoke → activeIds 状态流转', async () => {
    const rows: Array<{ userId: string; sessionId: string; connectorId: string; status: string; revokedAt: Date | null }> = []
    const upsertArgs: unknown[] = []
    const updateManyArgs: unknown[] = []
    const fakePrisma = {
      connectorGrant: {
        upsert: async (args: {
          create: { userId: string; sessionId: string; connectorId: string; status: string }
          update: { status: string; revokedAt: Date | null }
        }) => {
          upsertArgs.push(args)
          const { userId, sessionId, connectorId } = args.create
          rows.push({ userId, sessionId, connectorId, status: args.update.status, revokedAt: args.update.revokedAt })
        },
        updateMany: async (args: {
          where: { userId: string; sessionId: string; connectorId: string }
          data: { status: string; revokedAt: Date }
        }) => {
          updateManyArgs.push(args)
          for (const row of rows) {
            if (
              row.userId === args.where.userId &&
              row.sessionId === args.where.sessionId &&
              row.connectorId === args.where.connectorId
            ) {
              row.status = args.data.status
              row.revokedAt = args.data.revokedAt
            }
          }
          return { count: 1 }
        },
        findMany: async (args: { where: { userId: string; sessionId: string; status: string } }) =>
          rows
            .filter((r) => r.userId === args.where.userId && r.sessionId === args.where.sessionId && r.status === args.where.status)
            .map((r) => ({ connectorId: r.connectorId })),
      },
      connectorAudit: { create: async () => ({}) },
    } as never
    const svc = new ConnectorService(fakePrisma)

    expect(await svc.activeIds('u1', 's1')).toEqual([])

    await svc.grant('u1', 'filesystem-demo', 's1')
    expect(await svc.activeIds('u1', 's1')).toEqual(['filesystem-demo'])
    expect((upsertArgs[0] as { create: { status: string } }).create.status).toBe('ready')
    expect((upsertArgs[0] as { update: { revokedAt: Date | null } }).update.revokedAt).toBeNull()

    await svc.revoke('u1', 'filesystem-demo', 's1')
    expect(await svc.activeIds('u1', 's1')).toEqual([])
    expect((updateManyArgs[0] as { data: { status: string } }).data.status).toBe('disabled')
    expect((updateManyArgs[0] as { data: { revokedAt: Date } }).data.revokedAt).toBeInstanceOf(Date)
  })

  it('recordAudit 只持久化摘要 DTO', async () => {
    let captured: unknown
    const fakePrisma = {
      connectorGrant: {
        findMany: async () => [],
        upsert: async () => ({}),
        updateMany: async () => ({ count: 1 }),
      },
      connectorAudit: { create: async ({ data }: { data: unknown }) => { captured = data; return {} } },
    } as never
    const svc = new ConnectorService(fakePrisma)
    const dto = {
      userId: 'u1', sessionId: 's1', connectorId: 'filesystem-demo',
      tool: 'read_file', decision: 'allow', status: 'ok',
      durationMs: 12, redactedSummary: 'read 1 file',
    }
    await svc.recordAudit(dto)
    expect(captured).toEqual(dto)
  })

  // fix round 2（I1）：grant 状态回流前端——grant 后非 available，revoke 后回 available。

  it('grant 后 listForUser 返回 ready + toolCount；revoke 后回到 available', async () => {
    const rows: Array<{ userId: string; sessionId: string; connectorId: string; status: string; revokedAt: Date | null }> = []
    const fakePrisma = {
      connectorGrant: {
        findMany: async ({ where }: { where: { userId: string } }) =>
          rows
            .filter((r) => r.userId === where.userId)
            .map(({ connectorId, status }) => ({ connectorId, status })),
        upsert: async (args: {
          create: { userId: string; sessionId: string; connectorId: string }
        }) => {
          rows.push({
            userId: args.create.userId, sessionId: args.create.sessionId,
            connectorId: args.create.connectorId, status: 'ready', revokedAt: null,
          })
          return {}
        },
        updateMany: async (args: {
          where: { userId: string; sessionId: string; connectorId: string }
          data: { status: string; revokedAt: Date }
        }) => {
          for (const row of rows) {
            if (
              row.userId === args.where.userId &&
              row.sessionId === args.where.sessionId &&
              row.connectorId === args.where.connectorId
            ) {
              row.status = args.data.status
              row.revokedAt = args.data.revokedAt
            }
          }
          return { count: 1 }
        },
      },
      connectorAudit: { create: async () => ({}) },
    } as never
    const svc = new ConnectorService(fakePrisma)

    const before = await svc.listForUser('u9', 's1')
    expect(before[0].status).toBe('available')
    expect(before[0].toolCount).toBe(11, 'toolCount = catalog pathArgs 声明的工具数量')

    await svc.grant('u9', 'filesystem-demo', 's1')
    const granted = await svc.listForUser('u9', 's1')
    expect(granted[0].status).toBe('ready')

    await svc.revoke('u9', 'filesystem-demo', 's1')
    const revoked = await svc.listForUser('u9', 's1')
    expect(revoked[0].status).toBe('available')
  })

  it('C1-3: 内部 manifest 端点返回 envelope（manifest + resolvedRoot 绝对路径）', () => {
    const svc = new ConnectorService(prisma)
    const env = svc.resolvedManifestEnvelope('filesystem-demo', { userId: 'u1', sessionId: 's1' })
    expect(env.resolvedRoot).toBe('/tmp/lnkpi-connectors/u1/s1')
    expect(JSON.stringify(env.manifest.transport)).toContain('/tmp/lnkpi-connectors/u1/s1')
  })

  it('C1-3: resolvedRoot 拒绝非法 scope', () => {
    const svc = new ConnectorService(prisma)
    expect(() => svc.resolvedRoot({ userId: '../x', sessionId: 's1' })).toThrow('invalid scope')
  })
})
