// apps/server/src/agent/agent-canvas-tools.asset-snapshot.test.ts
import 'reflect-metadata'
import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { PrismaService } from '../prisma/prisma.service'
import {
  AgentCanvasToolsController,
  GetAssetContractSnapshotDto,
} from './agent-canvas-tools.controller'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

/**
 * D-1：资产契约快照 internal 端点（fix round 1 裁决口径，spec §6.1 落地决定）。
 * 判据输入全部来自服务端结构化字段（禁采信模型自报 #815）：
 * 1. registeredIds：节点 data.assetId（parseAssetNodeData 解析；strict 解析失败时降级
 *    L1 computeNodeContentHash 同款直接字段读取——真实节点 data 混业务键是常态）；
 * 2. referencedIds：Shot.pinnedAssetId（非空）∪ 节点 data.derivedFrom，去重；
 *    只做结构化字段，不做文本级引用提取（limitations 透出）；
 * 3. authorities：Material.status ∈ MaterialStatus 闭集（idle|generating|completed|
 *    failed|fallback_pending）——「已验收」映射到唯一生产终态成功值 'completed'
 *    （createFromAgent 缺省值、生成成功回调落值；failed/fallback_pending 非验收）；
 *    pinned = 元数据中的新版字符串钉版标识经画布版本链查证通过（历史整数位不构成钉版）；
 *    未解析 metadata 的素材跳过；
 * 4. durationRows：全部 Shot {shotId, durationMs}；dialogueChars 无结构化源 ⇒ 缺省不造数
 *    （client 组装边界归 missing ⇒ durationBudget fail-closed，dialogue 源留 follow-up）。
 * 测试基建照 agent-canvas-tools.parse-canvas.test.ts（fake PrismaService 直构造 service）。
 */

interface FakeShot {
  id: string
  durationMs: number | null
  pinnedAssetId: string | null
  materials: Array<{ id: string; status: string; metadata: string | null }>
}

interface FakeVideoRecord {
  id: string
  status: string
  metadata: string | null
  createdAt?: string
}

function makeService(
  canvasNodes: unknown[],
  shots: FakeShot[],
  canvasData?: string,
  videoRecords: FakeVideoRecord[] = [],
) {
  const sessionFindUnique = vi.fn(async () => ({
    id: 's1',
    userId: 'u1',
    canvasData: canvasData ?? JSON.stringify({ nodes: canvasNodes, edges: [] }),
  }))
  const shotFindMany = vi.fn(async () => shots)
  const generationRecordFindMany = vi.fn(async () => videoRecords)
  const svc = new AgentCanvasToolsService(
    {
      session: { findUnique: sessionFindUnique },
      shot: { findMany: shotFindMany },
      generationRecord: { findMany: generationRecordFindMany },
    } as unknown as PrismaService,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return { svc, sessionFindUnique, shotFindMany, generationRecordFindMany }
}

const SNAPSHOT_NODE = { id: 'n1', type: 'text', position: { x: 0, y: 0 } }
const imageVersionNode = (...versionIds: string[]) => ({
  ...SNAPSHOT_NODE,
  id: 'img-1',
  type: 'image',
  data: { imageVersions: versionIds.map((id) => ({ id, url: `https://img/${id}.png` })) },
})
const authorityMeta = (
  pinnedVersion?: number,
  pinnedVersionId?: string,
  referenceImages: string[] = ['https://img/ver-live.png'],
) =>
  JSON.stringify({
    authority: {
      face: {
        level: 'primary',
        ...(pinnedVersion !== undefined ? { pinnedVersion } : {}),
        ...(pinnedVersionId !== undefined ? { pinnedVersionId } : {}),
      },
    },
    referenceImages,
  })

describe('getAssetContractSnapshot 派生口径（裁决四条）', () => {
  it('① registeredIds：data.assetId 节点计入；混合业务键 data（strict 解析失败）降级直接字段读取仍计入；无 assetId / 无 data 存量节点不计入；字段类型垃圾 ⇒ skippedNodes', async () => {
    const { svc } = makeService(
      [
        { ...SNAPSHOT_NODE, id: 'n-a', data: { assetId: 'hero' } }, // strict parse ok
        { ...SNAPSHOT_NODE, id: 'n-mixed', data: { assetId: 'scene-1', prompt: '茶馆' } }, // 混合键 ⇒ 降级读取
        { ...SNAPSHOT_NODE, id: 'n-empty', data: {} }, // 无 assetId ⇒ 不计入
        { ...SNAPSHOT_NODE, id: 'n-none' }, // 无 data ⇒ 不计入（存量常态）
        { ...SNAPSHOT_NODE, id: 'n-bad', data: { assetId: 42 } }, // 类型垃圾 ⇒ skippedNodes
        { ...SNAPSHOT_NODE, id: 'n-junk', data: 'oops' }, // data 非对象 ⇒ skippedNodes
      ],
      [],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.registeredIds.sort()).toEqual(['hero', 'scene-1'])
    expect(r.skippedNodes).toBe(2)
    expect(r.limitations).toEqual(['text-references-not-derived'])
  })

  it('② referencedIds：Shot.pinnedAssetId（非空）∪ 节点 data.derivedFrom，去重；pinnedAssetId null/空串不计', async () => {
    const { svc } = makeService(
      [
        { ...SNAPSHOT_NODE, data: { derivedFrom: 'asset-d1' } },
        { ...SNAPSHOT_NODE, id: 'n2', data: { derivedFrom: 'asset-d1' } }, // 重复 ⇒ 去重
        { ...SNAPSHOT_NODE, id: 'n3', data: { derivedFrom: 7 } }, // 类型垃圾 ⇒ skippedNodes
      ],
      [
        { id: 'shot-1', durationMs: null, pinnedAssetId: 'asset-p1', materials: [] },
        { id: 'shot-2', durationMs: null, pinnedAssetId: null, materials: [] },
        { id: 'shot-3', durationMs: null, pinnedAssetId: '', materials: [] },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.referencedIds.sort()).toEqual(['asset-d1', 'asset-p1'])
    expect(r.skippedNodes).toBe(1)
  })

  it('③ authorities：accepted 映射 status==="completed"（唯一生产终态成功值），新版字符串钉版在版本链内才算 pinned；未解析 metadata 跳过；null/空 metadata 无 authority', async () => {
    const { svc } = makeService(
      [imageVersionNode('ver-2', 'ver-3')],
      [
        // 已验收 + 已钉版 ⇒ accepted:true pinned:true
        { id: 'shot-1', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm1', status: 'completed', metadata: authorityMeta(2, 'ver-2', ['https://img/ver-2.png']) }] },
        // generating（生成中）⇒ accepted:false（同闭集内 failed/fallback_pending 语义相同）
        { id: 'shot-2', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm2', status: 'generating', metadata: authorityMeta(3, 'ver-3', ['https://img/ver-3.png']) }] },
        // 已验收但未钉版 ⇒ pinned:false
        { id: 'shot-3', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm3', status: 'completed', metadata: authorityMeta() }] },
        // 未解析 metadata（非法 JSON）⇒ 整个素材跳过
        { id: 'shot-4', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm4', status: 'completed', metadata: '{not-json' }] },
        // metadata null / 空对象 ⇒ 无 authority 键 ⇒ 不产生条目
        { id: 'shot-5', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm5', status: 'completed', metadata: null }, { id: 'm6', status: 'completed', metadata: '{}' }] },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm1', accepted: true, pinned: true },
      { dimension: 'face', materialId: 'm2', accepted: false, pinned: true },
      { dimension: 'face', materialId: 'm3', accepted: true, pinned: false },
    ])
  })

  it('⑤ 权威条目带合法字符串钉版（id 出现在 image 节点版本链）⇒ authorities[].pinned === true', async () => {
    const { svc } = makeService(
      [imageVersionNode('ver-live')],
      [
        {
          id: 'shot-1',
          durationMs: null,
          pinnedAssetId: null,
          materials: [{ id: 'm-valid', status: 'completed', metadata: authorityMeta(undefined, 'ver-live') }],
        },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm-valid', accepted: true, pinned: true },
    ])
  })

  it('⑥ 权威条目字符串钉版不在任何节点版本链 ⇒ authorities[].pinned === false（历史整数位不满足）', async () => {
    const { svc } = makeService(
      [imageVersionNode('ver-live')],
      [
        {
          id: 'shot-1',
          durationMs: null,
          pinnedAssetId: null,
          materials: [{ id: 'm-unknown', status: 'completed', metadata: authorityMeta(7, 'ver-unknown') }],
        },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm-unknown', accepted: true, pinned: false },
    ])
  })

  it('pinned 按素材引用节点查证：同一引用节点版本链内的 id ⇒ true', async () => {
    const { svc } = makeService(
      [imageVersionNode('ver-live', 'ver-next')],
      [{
        id: 'shot-1', durationMs: null, pinnedAssetId: null,
        materials: [{ id: 'm-same', status: 'completed', metadata: authorityMeta(undefined, 'ver-next', ['https://img/ver-live.png']) }],
      }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm-same', accepted: true, pinned: true },
    ])
  })

  it('pinned 按素材引用节点查证：id 仅存在于另一节点的版本链 ⇒ false（跨节点误判回归）', async () => {
    const foreignNode = {
      ...SNAPSHOT_NODE,
      id: 'img-2',
      type: 'image',
      data: { imageVersions: [{ id: 'ver-foreign', url: 'https://img/ver-foreign.png' }] },
    }
    const { svc } = makeService(
      [imageVersionNode('ver-live'), foreignNode],
      [{
        id: 'shot-1', durationMs: null, pinnedAssetId: null,
        materials: [{ id: 'm-cross', status: 'completed', metadata: authorityMeta(undefined, 'ver-foreign', ['https://img/ver-live.png']) }],
      }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm-cross', accepted: true, pinned: false },
    ])
  })

  it('pinned 按素材引用节点查证：仅有历史整数位（无字符串 pinnedVersionId）⇒ false', async () => {
    const { svc } = makeService(
      [imageVersionNode('ver-live')],
      [{
        id: 'shot-1', durationMs: null, pinnedAssetId: null,
        materials: [{ id: 'm-legacy', status: 'completed', metadata: authorityMeta(2, undefined, ['https://img/ver-live.png']) }],
      }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'face', materialId: 'm-legacy', accepted: true, pinned: false },
    ])
  })

  it('④ durationRows：全部 Shot {shotId, durationMs}；durationMs null ⇒ 键省略；dialogueChars 恒缺省（不造数）', async () => {
    const { svc } = makeService(
      [],
      [
        { id: 'shot-1', durationMs: 2000, pinnedAssetId: null, materials: [] },
        { id: 'shot-2', durationMs: null, pinnedAssetId: null, materials: [] },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.durationRows).toEqual([
      { shotId: 'shot-1', durationMs: 2000 },
      { shotId: 'shot-2' },
    ])
    expect(r.durationRows.every((row) => !('dialogueChars' in row))).toBe(true)
  })

  it('边界：空画布 + 空 shots ⇒ 四集合全空、skippedNodes 0；响应仍带 skippedNodes/limitations', async () => {
    const { svc } = makeService([], [])
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r).toEqual({
      registeredIds: [],
      referencedIds: [],
      authorities: [],
      durationRows: [],
      skippedNodes: 0,
      limitations: ['text-references-not-derived'],
    })
  })

  it('会话不存在 ⇒ NotFoundException（client 端转 ok:false fail-open，契约不变）', async () => {
    const svc = new AgentCanvasToolsService(
      { session: { findUnique: async () => null } } as unknown as PrismaService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    await expect(svc.getAssetContractSnapshot({ sessionId: 'missing' })).rejects.toBeInstanceOf(
      NotFoundException,
    )
  })

  it('只读零写路径：除 session.findUnique / shot.findMany 外不触碰任何 prisma 写面', async () => {
    const sessionUpdate = vi.fn()
    const shotUpdate = vi.fn()
    const { svc, sessionFindUnique, shotFindMany } = makeService([{ ...SNAPSHOT_NODE, data: { assetId: 'a1' } }], [
      { id: 'shot-1', durationMs: 1000, pinnedAssetId: null, materials: [] },
    ])
    const prisma = (svc as unknown as { prisma: Record<string, Record<string, unknown>> }).prisma
    prisma.session.update = sessionUpdate as never
    prisma.shot.update = shotUpdate as never
    await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(sessionFindUnique).toHaveBeenCalledTimes(1)
    expect(shotFindMany).toHaveBeenCalledTimes(1)
    expect(sessionUpdate).not.toHaveBeenCalled()
    expect(shotUpdate).not.toHaveBeenCalled()
  })
})

describe('getAssetContractSnapshot 活面推导（钉版事实源重锚，spec 2026-12-06）', () => {
  const videoRecordMeta = (referenceImages: string[]) => JSON.stringify({ referenceImages })

  it('无视频生成记录 ⇒ authorities 走 legacy（空数组，不造数）', async () => {
    const { svc } = makeService([imageVersionNode('v1', 'v2')], [], undefined, [])
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([])
  })

  it('记录引用节点 + 未钉版 ⇒ 一行 {dimension:节点id, accepted, pinned:false}', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1', 'v2')],
      [],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://img/v2.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-1', accepted: true, pinned: false },
    ])
  })

  it('节点 data.pinnedVersionId ∈ 版本链 ⇒ pinned:true（oracle 分支可判）', async () => {
    const node = {
      ...SNAPSHOT_NODE,
      id: 'img-1',
      type: 'image',
      data: {
        imageVersions: [{ id: 'v1', url: 'https://img/v1.png' }, { id: 'v2', url: 'https://img/v2.png' }],
        pinnedVersionId: 'v2',
      },
    }
    const { svc } = makeService(
      [node],
      [],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://img/v2.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-1', accepted: true, pinned: true },
    ])
  })

  it('节点 data.pinnedVersionId 不在版本链 ⇒ pinned:false（禁造数 fail-closed）', async () => {
    const node = {
      ...SNAPSHOT_NODE,
      id: 'img-1',
      type: 'image',
      data: {
        imageVersions: [{ id: 'v1', url: 'https://img/v1.png' }],
        pinnedVersionId: 'ver-forged',
      },
    }
    const { svc } = makeService(
      [node],
      [],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://img/v1.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-1', accepted: true, pinned: false },
    ])
  })

  it('同节点多条记录：materialId=最近 completed（desc 序首条），更早 completed 不覆盖', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1')],
      [],
      undefined,
      [
        // 模拟 Prisma desc 序返回形状：首条=最近 completed，后续更早 completed 不得覆盖。
        { id: 'rec-new', status: 'completed', metadata: videoRecordMeta(['https://img/v1.png']) },
        { id: 'rec-old', status: 'completed', metadata: videoRecordMeta(['https://img/v1.png']) },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-new', accepted: true, pinned: false },
    ])
  })

  it('仅 failed/generating 记录 ⇒ accepted:false（诚实未验收）', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1')],
      [],
      undefined,
      [{ id: 'rec-fail', status: 'failed', metadata: videoRecordMeta(['https://img/v1.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-fail', accepted: false, pinned: false },
    ])
  })

  it('先失败后成功：accepted 升级为 true 且 materialId 取 completed 记录', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1')],
      [],
      undefined,
      [
        { id: 'rec-fail', status: 'failed', metadata: videoRecordMeta(['https://img/v1.png']) },
        { id: 'rec-ok', status: 'completed', metadata: videoRecordMeta(['https://img/v1.png']) },
      ],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([
      { dimension: 'img-1', materialId: 'rec-ok', accepted: true, pinned: false },
    ])
  })

  it('同一 URL 命中两个节点版本链 ⇒ 跨节点歧义，不出行（防跨节点误判）', async () => {
    const nodeA = { ...SNAPSHOT_NODE, id: 'img-a', type: 'image', data: { imageVersions: [{ id: 'v1', url: 'https://img/shared.png' }] } }
    const nodeB = { ...SNAPSHOT_NODE, id: 'img-b', type: 'image', data: { imageVersions: [{ id: 'v9', url: 'https://img/shared.png' }] } }
    const { svc } = makeService(
      [nodeA, nodeB],
      [],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://img/shared.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([])
  })

  it('引用 URL 不属于任何版本链节点（如直接上传图）⇒ 不出行', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1')],
      [],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://elsewhere/other.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(r.authorities).toEqual([])
  })

  it('legacy material 行与活面行共存（material 维度名与节点 id 不碰撞）', async () => {
    const { svc } = makeService(
      [imageVersionNode('v1', 'v2')],
      [{ id: 'shot-1', durationMs: null, pinnedAssetId: null, materials: [{ id: 'm1', status: 'completed', metadata: authorityMeta(2, 'ver-2', ['https://img/ver-2.png']) }] }],
      undefined,
      [{ id: 'rec-1', status: 'completed', metadata: videoRecordMeta(['https://img/v2.png']) }],
    )
    const r = await svc.getAssetContractSnapshot({ sessionId: 's1' })
    const dims = r.authorities.map((a: { dimension: string }) => a.dimension).sort()
    expect(dims).toEqual(['face', 'img-1'])
  })

  it('查询形状：type=video + sessionId + desc 序', async () => {
    const { svc, generationRecordFindMany } = makeService([imageVersionNode('v1')], [], undefined, [])
    await svc.getAssetContractSnapshot({ sessionId: 's1' })
    expect(generationRecordFindMany).toHaveBeenCalledWith({
      where: { sessionId: 's1', type: 'video' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true, metadata: true },
    })
  })
})

describe('GetAssetContractSnapshotDto + controller 透传', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true })
  const meta = { type: 'body' as const, metatype: GetAssetContractSnapshotDto }

  it('sessionId 不被 whitelist 剥离；未知键剥离', async () => {
    expect(typeof GetAssetContractSnapshotDto).toBe('function')
    const result = await pipe.transform({ sessionId: 's1', hack: 'x' }, meta)
    expect(result.sessionId).toBe('s1')
    expect((result as Record<string, unknown>).hack).toBeUndefined()
  })

  it('缺 sessionId ⇒ ValidationPipe 拒绝', async () => {
    await expect(pipe.transform({}, meta)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('controller 把 dto 透传给 service 并包成 {code:0,data}', async () => {
    const snapshot = vi.fn(async () => ({
      registeredIds: [],
      referencedIds: [],
      authorities: [],
      durationRows: [],
      skippedNodes: 0,
      limitations: ['text-references-not-derived'],
    }))
    const controller = new AgentCanvasToolsController(
      { getAssetContractSnapshot: snapshot } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    const dto = { sessionId: 's1' }
    const out = await controller.getAssetContractSnapshot(dto)
    expect(snapshot).toHaveBeenCalledWith(dto)
    expect(out).toEqual({
      code: 0,
      message: 'ok',
      data: {
        registeredIds: [],
        referencedIds: [],
        authorities: [],
        durationRows: [],
        skippedNodes: 0,
        limitations: ['text-references-not-derived'],
      },
    })
  })
})
