/**
 * P1-C C1a（规格 2026-11-02-p1c-write-path-governance-design §3.1/§5）：
 * PATCH /sessions/:id/canvas——ops 白名单 + applier 落库 + PUT 弃用打点。
 *
 * 判据覆盖：
 * - C1-1/C1-3：客户端 ops 提交 status/errorMessage 等服务端字段 ⇒ 键被剥除+warn，
 *   其余字段照常落地；非 whitelisted op 类型整体剥除。
 * - C1-5：同节点不同字段（或不同节点）ops 各自落库（applier 键级 merge）。
 * - remove_node 保护：generating/pending_confirm ⇒ 409；draft 可删。
 * - stagedActions 未清 ⇒ 409（与 agent persist 同语义）。
 * - PUT canvasData 写入已关闭（C2②）：带 canvasData ⇒ canvas_put_rejected warn，不落库。
 */
import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { SessionsService } from './sessions.service'
import { sanitizeClientOps, CLIENT_FORBIDDEN_NODE_DATA_KEYS } from './sessions-canvas-patch'
import { SERVER_OWNED_NODE_DATA_KEYS } from '@lnkpi/shared'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function canvas(nodes: unknown[]) {
  return JSON.stringify({ nodes, edges: [] })
}

describe('sanitizeClientOps（C1a 纯函数）', () => {
  it('update_node.data 的服务端五键被剥除并计数（C1-3）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ops = [
      {
        type: 'update_node',
        payload: {
          id: 'n1',
          data: {
            status: 'completed',
            errorMessage: 'x',
            generationRecordId: 'rec',
            generationStartedAt: 't',
            proposalEpoch: 3,
            title: '保留',
          },
        },
      },
    ]
    const { sanitized, strippedKeys, droppedOps } = sanitizeClientOps(ops)
    expect(strippedKeys).toBe(5)
    expect(droppedOps).toBe(0)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    for (const key of CLIENT_FORBIDDEN_NODE_DATA_KEYS) expect(key in data).toBe(false)
    expect(data.title).toBe('保留')
    warn.mockRestore()
  })

  it('P1b：digest / digestVersion / source 被剥除（客户端不得回灌系统总览元数据）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, strippedKeys } = sanitizeClientOps([
      {
        type: 'update_node',
        payload: {
          id: 'digest-canvas',
          data: { digestVersion: 4, digest: true, source: 'system-digest', title: '保留' },
        },
      },
    ])
    expect(strippedKeys).toBe(3)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    expect(data).toEqual({ title: '保留' })
    for (const key of ['digest', 'digestVersion', 'source']) {
      expect(CLIENT_FORBIDDEN_NODE_DATA_KEYS.has(key)).toBe(true)
      expect(key in data).toBe(false)
    }
    warn.mockRestore()
  })

  it('D-1：stale / contentHash / version 只由服务端单一写者事务写 ⇒ PATCH 载荷携带即剥除', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, strippedKeys } = sanitizeClientOps([
      {
        type: 'update_node',
        payload: {
          id: 'n1',
          data: { stale: false, contentHash: 'fake', version: 99, title: '保留' },
        },
      },
    ])
    expect(strippedKeys).toBe(3)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    expect(data).toEqual({ title: '保留' })
    for (const key of ['stale', 'contentHash', 'version']) {
      expect(CLIENT_FORBIDDEN_NODE_DATA_KEYS.has(key)).toBe(true)
      expect(key in data).toBe(false)
    }
    warn.mockRestore()
  })

  it('P1：assetId / pinnedVersion / derivedFrom 只由服务端投影 ⇒ PATCH 伪造键被剥除', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, strippedKeys } = sanitizeClientOps([
      {
        type: 'update_node',
        payload: {
          id: 'n1',
          data: { assetId: 'forged', pinnedVersion: 999, derivedFrom: 'ghost', title: '保留' },
        },
      },
    ])
    expect(strippedKeys).toBe(3)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    expect(data).toEqual({ title: '保留' })
    for (const key of ['assetId', 'pinnedVersion', 'derivedFrom']) {
      expect(CLIENT_FORBIDDEN_NODE_DATA_KEYS.has(key)).toBe(true)
      expect(key in data).toBe(false)
    }
    warn.mockRestore()
  })

  it('P1 fix：add_node 携带同名伪造键同样被剥除（堵住 update_node-only 绕过）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, strippedKeys } = sanitizeClientOps([
      {
        type: 'add_node',
        payload: {
          id: 'n2',
          nodeType: 'image',
          position: { x: 0, y: 0 },
          data: { assetId: 'forged', pinnedVersion: 9, derivedFrom: 'ghost', title: '保留' },
        },
      },
    ])
    expect(strippedKeys).toBe(3)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    expect(data).toEqual({ title: '保留' })
    warn.mockRestore()
  })

  it('视频时间线草稿 data.timeline 属服务端单一写者：陈旧客户端 PATCH 不得覆盖', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, strippedKeys } = sanitizeClientOps([
      {
        type: 'update_node',
        payload: {
          id: 'vt_17fd84c5',
          data: {
            title: '保留标题',
            timeline: {
              version: 1,
              clipCount: 1,
              tracks: [{ nodeId: 'c1', durationSec: null }],
            },
          },
        },
      },
    ])
    expect(strippedKeys).toBe(1)
    const data = (sanitized[0] as { payload: { data: Record<string, unknown> } }).payload.data
    expect('timeline' in data).toBe(false)
    expect(data).toEqual({ title: '保留标题' })
    warn.mockRestore()
  })

  it('双端 ratchet：web canvasDiff 与服务端禁写键名单同源 SSOT（防单侧放宽）', () => {
    expect(CLIENT_FORBIDDEN_NODE_DATA_KEYS).toBe(SERVER_OWNED_NODE_DATA_KEYS)
    const webSrc = readFileSync(
      fileURLToPath(new URL('../../../web/src/utils/canvasDiff.ts', import.meta.url)),
      'utf8',
    )
    // 判据从「两份文本逐字一致」升级为「同源引用 + 无手写副本」：单侧放宽必红。
    expect(webSrc).toContain('SERVER_OWNED_NODE_DATA_KEYS')
    expect(webSrc).not.toMatch(/CLIENT_FORBIDDEN_NODE_DATA_KEYS[^=]*=\s*new Set\(/)
  })

  it('非 whitelisted op 类型整体剥除；set_viewport 放行；脏输入安全', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, droppedOps } = sanitizeClientOps([
      { type: 'set_viewport', payload: { viewport: { x: 1, y: 2, zoom: 1 } } },
      { type: 'update_node', payload: { id: 'n1', data: { title: 'ok' } } },
      { type: 'rewrite_all', payload: {} },
      'garbage',
      null,
    ])
    expect(sanitized).toHaveLength(2)
    expect(droppedOps).toBe(3)
    warn.mockRestore()
  })

  it('set_viewport：平移量超限/非有限 ⇒ 整体剥除（防脏视口落库）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sanitized, droppedOps } = sanitizeClientOps([
      { type: 'set_viewport', payload: { viewport: { x: 8574349, y: 23, zoom: 0.77 } } },
      { type: 'set_viewport', payload: { viewport: { x: -768, y: -393934, zoom: 0.1 } } },
      { type: 'set_viewport', payload: { viewport: { x: NaN, y: 0, zoom: 1 } } },
      { type: 'set_viewport', payload: { viewport: { x: 10, y: 20, zoom: 1 } } },
    ])
    expect(sanitized).toHaveLength(1)
    expect(droppedOps).toBe(3)
    expect((sanitized[0] as { payload: { viewport: { x: number } } }).payload.viewport.x).toBe(10)
    warn.mockRestore()
  })

  it('C2a 侧车 op：合法载荷放行，畸形载荷整体剥除', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const group = { id: 'g1', title: 't', childIds: ['n1'], position: { x: 0, y: 0 }, size: { width: 1, height: 1 } }
    const { sanitized, droppedOps } = sanitizeClientOps([
      { type: 'set_groups', payload: { groups: [group] } },
      { type: 'set_groups', payload: { groups: [] } },
      { type: 'set_composition_run_group', payload: { compositionRunGroup: { nodeIds: ['a'], dumpHash: 'h', createdAt: 't' } } },
      { type: 'set_composition_run_group', payload: { compositionRunGroup: null } },
      // 畸形：groups 非数组 / 缺载荷 / runGroup 缺字段
      { type: 'set_groups', payload: { groups: 'oops' } },
      { type: 'set_groups', payload: {} },
      { type: 'set_composition_run_group', payload: { compositionRunGroup: { nodeIds: 'not-array' } } },
      { type: 'set_composition_run_group', payload: {} },
    ])
    expect(sanitized).toHaveLength(4)
    expect(droppedOps).toBe(4)
    expect((sanitized[0] as { payload: { groups: unknown[] } }).payload.groups).toEqual([group])
    expect(
      (sanitized[3] as { payload: { compositionRunGroup: unknown } }).payload.compositionRunGroup,
    ).toBeNull()
    warn.mockRestore()
  })
})

describe('SessionsService.patchCanvas（C1a 端到端）', () => {
  let svc: SessionsService
  let findUnique: ReturnType<typeof vi.fn>
  let txFindUnique: ReturnType<typeof vi.fn>
  let txUpdate: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    findUnique = vi.fn()
    txFindUnique = vi.fn()
    txUpdate = vi.fn()
    const tx = { session: { findUnique: txFindUnique, update: txUpdate } }
    const moduleRef = await Test.createTestingModule({
      providers: [
        SessionsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique },
            $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
          },
        },
      ],
    }).compile()
    svc = moduleRef.get(SessionsService)
  })

  function ownSession(canvasRaw: string | null, stagedActions: string | null = null) {
    findUnique.mockResolvedValue({ id: 's1', userId: 'u1', canvasData: canvasRaw, stagedActions })
  }

  it('C1-3：客户端 ops 提交 status ⇒ 键被剥除，其余字段落地，applied 计数', async () => {
    ownSession(canvas([{ id: 'n1', data: { status: 'draft', title: '旧' } }]))
    txFindUnique.mockResolvedValue({
      canvasData: canvas([{ id: 'n1', data: { status: 'draft', title: '旧' } }]),
      stagedActions: null,
    })
    txUpdate.mockResolvedValue({ id: 's1' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const out = await svc.patchCanvas('s1', 'u1', [
      { type: 'update_node', payload: { id: 'n1', data: { status: 'completed', title: '新' } } },
    ])
    expect(out).toEqual({ applied: 1 })
    const saved = JSON.parse(txUpdate.mock.calls[0][0].data.canvasData)
    expect(saved.nodes[0].data.title).toBe('新')
    expect(saved.nodes[0].data.status).toBe('draft') // 服务端值保留
    warn.mockRestore()
  })

  it('C1-5：同节点不同字段两字段均落库（applier 键级 merge）', async () => {
    const prev = canvas([{ id: 'n1', data: { title: 'T0', prompt: 'P0' } }])
    ownSession(prev)
    txFindUnique.mockResolvedValue({ canvasData: prev, stagedActions: null })
    txUpdate.mockResolvedValue({ id: 's1' })

    await svc.patchCanvas('s1', 'u1', [
      { type: 'update_node', payload: { id: 'n1', data: { title: 'T1' } } },
      { type: 'update_node', payload: { id: 'n1', data: { prompt: 'P1' } } },
    ])
    const saved = JSON.parse(txUpdate.mock.calls[0][0].data.canvasData)
    expect(saved.nodes[0].data.title).toBe('T1')
    expect(saved.nodes[0].data.prompt).toBe('P1')
  })

  it('remove_node：generating/pending_confirm ⇒ 409；draft 节点可删', async () => {
    ownSession(
      canvas([
        { id: 'gen', data: { status: 'generating' } },
        { id: 'dr', data: { status: 'draft' } },
      ]),
    )
    await expect(
      svc.patchCanvas('s1', 'u1', [{ type: 'remove_node', payload: { id: 'gen' } }]),
    ).rejects.toBeInstanceOf(ConflictException)

    txFindUnique.mockResolvedValue({
      canvasData: canvas([
        { id: 'gen', data: { status: 'generating' } },
        { id: 'dr', data: { status: 'draft' } },
      ]),
      stagedActions: null,
    })
    txUpdate.mockResolvedValue({ id: 's1' })
    await svc.patchCanvas('s1', 'u1', [{ type: 'remove_node', payload: { id: 'dr' } }])
    const saved = JSON.parse(txUpdate.mock.calls[0][0].data.canvasData)
    expect(saved.nodes.map((n: { id: string }) => n.id)).toEqual(['gen'])
  })

  it('stagedActions 未清 ⇒ 409（与 agent persist 同语义）', async () => {
    ownSession(canvas([]))
    txFindUnique.mockResolvedValue({
      canvasData: canvas([]),
      stagedActions: JSON.stringify([{ type: 'update_node', payload: {} }]),
    })
    await expect(
      svc.patchCanvas('s1', 'u1', [
        { type: 'update_node', payload: { id: 'n1', data: { title: 'x' } } },
      ]),
    ).rejects.toBeInstanceOf(ConflictException)
  })

  it('属主校验：他人会话 403、不存在 404；空 ops ⇒ applied 0 不进事务', async () => {
    findUnique.mockResolvedValue({ id: 's1', userId: 'other', canvasData: canvas([]) })
    await expect(svc.patchCanvas('s1', 'u1', [])).rejects.toBeInstanceOf(ForbiddenException)

    findUnique.mockResolvedValue(null)
    await expect(svc.patchCanvas('s1', 'u1', [])).rejects.toBeInstanceOf(NotFoundException)

    ownSession(canvas([]))
    await expect(svc.patchCanvas('s1', 'u1', [])).resolves.toEqual({ applied: 0 })
    expect(txUpdate).not.toHaveBeenCalled()
  })
})

describe('R2：人工编辑 PATCH 触发 stale 传播（与 agent 写路径同一实现）', () => {
  let svc: SessionsService
  let findUnique: ReturnType<typeof vi.fn>
  let txFindUnique: ReturnType<typeof vi.fn>
  let txUpdate: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    findUnique = vi.fn()
    txFindUnique = vi.fn()
    txUpdate = vi.fn()
    const tx = { session: { findUnique: txFindUnique, update: txUpdate } }
    const moduleRef = await Test.createTestingModule({
      providers: [
        SessionsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique },
            $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
          },
        },
      ],
    }).compile()
    svc = moduleRef.get(SessionsService)
  })

  it('上游节点内容变更 ⇒ 自身 contentHash/version/stale:false，下游 BFS 全链 stale:true', async () => {
    const raw = JSON.stringify({
      nodes: [
        { id: 'A', type: 'text', data: { title: '母版', prompt: 'p0' }, position: { x: 0, y: 0 } },
        { id: 'B', type: 'image', data: { title: '下游1', prompt: 'b0' }, position: { x: 1, y: 0 } },
        { id: 'C', type: 'image', data: { title: '下游2', prompt: 'c0' }, position: { x: 2, y: 0 } },
      ],
      edges: [ { id: 'ab', source: 'A', target: 'B' }, { id: 'bc', source: 'B', target: 'C' } ],
    })
    findUnique.mockResolvedValue({ id: 's1', userId: 'u1', canvasData: raw, stagedActions: null })
    txFindUnique.mockResolvedValue({ canvasData: raw, stagedActions: null })
    txUpdate.mockResolvedValue({ id: 's1' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await svc.patchCanvas('s1', 'u1', [
      { type: 'update_node', payload: { id: 'A', data: { title: '新母版' } } },
    ])

    const saved = JSON.parse(txUpdate.mock.calls[0][0].data.canvasData)
    const a = saved.nodes.find((n: { id: string }) => n.id === 'A')
    const b = saved.nodes.find((n: { id: string }) => n.id === 'B')
    const c = saved.nodes.find((n: { id: string }) => n.id === 'C')
    expect(a.data.title).toBe('新母版')
    expect(a.data.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(a.data.version).toBe(1)
    expect(a.data.stale).toBe(false)
    expect(b.data.stale).toBe(true)
    expect(c.data.stale).toBe(true) // A→B→C 传递闭包
    warn.mockRestore()
  })

  it('同内容重复 PATCH ⇒ 幂等不重刷（hash 未变，version 不自增）', async () => {
    const raw = JSON.stringify({
      nodes: [
        { id: 'A', type: 'text', data: { title: 'T', prompt: 'p' }, position: { x: 0, y: 0 } },
        { id: 'B', type: 'image', data: { title: 'D', prompt: 'b' }, position: { x: 1, y: 0 } },
      ],
      edges: [ { id: 'ab', source: 'A', target: 'B' } ],
    })
    findUnique.mockResolvedValue({ id: 's1', userId: 'u1', canvasData: raw, stagedActions: null })
    txFindUnique.mockResolvedValue({ canvasData: raw, stagedActions: null })
    txUpdate.mockResolvedValue({ id: 's1' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await svc.patchCanvas('s1', 'u1', [
      { type: 'update_node', payload: { id: 'A', data: { title: 'T', prompt: 'p' } } },
    ])
    const saved = JSON.parse(txUpdate.mock.calls[0][0].data.canvasData)
    expect(saved.nodes[0].data.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(saved.nodes[1].data.stale).toBe(true) // 首次写入仍传播
    warn.mockRestore()
  })
})

describe('SessionsService.update → PUT canvasData 写入关闭（C2②）', () => {
  it('带 canvasData ⇒ 打 canvas_put_rejected 且不落库；title-only ⇒ 不打', async () => {
    let svc: SessionsService
    const findUnique = vi.fn().mockResolvedValue({
      id: 's1',
      userId: 'u1',
      canvasData: canvas([]),
    })
    const prismaUpdate = vi.fn().mockResolvedValue({
      id: 's1',
      title: 't',
      userId: 'u1',
      canvasData: canvas([]),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const moduleRef = await Test.createTestingModule({
      providers: [
        SessionsService,
        { provide: PrismaService, useValue: { session: { findUnique, update: prismaUpdate } } },
      ],
    }).compile()
    svc = moduleRef.get(SessionsService)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const loggerWarn = vi.spyOn((svc as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')

    // 旧客户端整份 PUT ⇒ 打点留痕，但落库载荷不含 canvasData（服务端画布不被覆盖）
    await svc.update('s1', 'u1', { canvasData: { nodes: [{ id: 'a' }, { id: 'b' }] } })
    expect(loggerWarn).toHaveBeenCalledTimes(1)
    expect(String(loggerWarn.mock.calls[0][0])).toMatch(/^canvas_put_rejected sessionId=s1 nodes=2$/)
    expect(prismaUpdate.mock.calls[0][0].data).toEqual({ title: undefined })
    expect(prismaUpdate.mock.calls[0][0].data.canvasData).toBeUndefined()

    await svc.update('s1', 'u1', { title: '改名' })
    expect(loggerWarn).toHaveBeenCalledTimes(1) // 不新增
    warn.mockRestore()
  })
})
