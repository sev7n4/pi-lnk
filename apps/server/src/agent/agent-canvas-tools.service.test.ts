import 'reflect-metadata'
import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { IMPORT_PLACE_MARGIN, rectsOverlap, unionNodeBBox, STUDIO_MODEL_CATALOG, discoverStageArtifacts, type CanvasData, type StudioModelEntry } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService, stripServerOwnedAssetFields } from './agent-canvas-tools.service'

// B2 S2-1e：audioKind 派生走 DB 目录缓存。默认实现返回种子常量
// （与真实缓存的初值/无 DB 环境行为一致），用例内可注入 DB-only 条目。
const { currentCatalogEntries } = vi.hoisted(() => ({
  currentCatalogEntries: vi.fn(),
}))

vi.mock('../provider/model-catalog-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../provider/model-catalog-store')>()
  return {
    ...actual,
    currentCatalogEntries,
  }
})

const emptyCanvas = (): CanvasData => ({ nodes: [], edges: [] })

describe('AgentCanvasToolsService', () => {
  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const prefsFindUnique = vi.fn()
  const generateImage = vi.fn()
  const generateVideo = vi.fn()
  const generateText = vi.fn()
  const generateAudio = vi.fn()
  const expandPromptContent = vi.fn()
  const getGeneration = vi.fn()
  const cancelGenerationStudio = vi.fn()
  const getGenerationDiagnostic = vi.fn()
  const confirmPlatformFallback = vi.fn()
  const cancelPlatformFallback = vi.fn()
  const cancelPlatformFallbackMaterial = vi.fn()
  const listGenerations = vi.fn()
  const cancelGenerationMaterial = vi.fn()
  const getMaterialDiagnostic = vi.fn()
  const confirmPlatformFallbackMaterial = vi.fn()
  const materialFindFirst = vi.fn()
  const generationRecordFindFirst = vi.fn()
  const userAssetFindFirst = vi.fn()
  const persistRemote = vi.fn()
  const sliceImage = vi.fn()
  const userWorkflowRecipeCreate = vi.fn()
  const providerBootstrap = vi.fn()

  const defaultPrefs = {
    userId: 'u1',
    defaultImageModel: 'platform::user-default-image',
    defaultVideoModel: 'platform::user-default-video',
    defaultTextModel: 'platform::user-default-text',
    defaultAudioModel: 'platform::user-default-audio',
    canvasImageCount: 2,
    defaultImageAspect: '9:16',
    defaultImageResolution: '2K',
    defaultVideoAspect: '9:16',
    defaultVideoDuration: 10,
    defaultVideoResolution: '1080p',
    defaultVideoCrop: 'center',
    audioVoice: 'female-shaonv',
    audioFormat: 'mp3',
    audioSpeed: 1,
    audioInstructions: null,
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    currentCatalogEntries.mockReset()
    currentCatalogEntries.mockImplementation(() => STUDIO_MODEL_CATALOG)
    canvas = emptyCanvas()
    sessionFindUnique.mockImplementation(async () => ({
      id: 's1',
      userId: 'u1',
      canvasData: JSON.stringify(canvas),
    }))
    sessionUpdate.mockImplementation(async ({ data }: { data: { canvasData: string } }) => {
      canvas = JSON.parse(data.canvasData) as CanvasData
      return { id: 's1', canvasData: data.canvasData }
    })
    prefsFindUnique.mockResolvedValue(defaultPrefs)
    generateImage.mockResolvedValue({
      id: 'gen-1',
      status: 'completed',
      url: 'https://cdn.example/img.png',
    })
    generateVideo.mockResolvedValue({
      id: 'gen-v1',
      status: 'completed',
      url: 'https://cdn.example/vid.mp4',
    })
    getGeneration.mockResolvedValue({
      id: 'gen-1',
      status: 'completed',
      url: 'https://cdn.example/img.png',
    })
    generateText.mockResolvedValue({
      id: 'gen-t1',
      status: 'completed',
      metadata: JSON.stringify({ text: '买它！限时优惠。' }),
    })
    expandPromptContent.mockResolvedValue({
      mode: 'character_turnaround',
      content: '画面分为四格布局…近景特写…正面全身…侧面全身…背面全身…纯白背景',
    })
    generateAudio.mockResolvedValue({
      id: 'gen-a1',
      status: 'completed',
      url: 'https://cdn.example/audio.mp3',
    })
    cancelGenerationStudio.mockResolvedValue({ id: 'rec-1', status: 'failed' })
    getGenerationDiagnostic.mockResolvedValue({
      errorCode: 'upstream',
      userMessage: '上游失败',
      providerSnippet: '',
    })
    confirmPlatformFallback.mockResolvedValue({
      id: 'rec-1',
      status: 'completed',
      url: 'https://cdn.example/fallback.png',
    })
    cancelPlatformFallback.mockResolvedValue({ id: 'rec-1', status: 'failed' })
    cancelGenerationMaterial.mockResolvedValue({ id: 'mat-1', status: 'failed' })
    getMaterialDiagnostic.mockResolvedValue({
      errorCode: 'upstream',
      userMessage: '素材生成失败',
    })
    confirmPlatformFallbackMaterial.mockResolvedValue({
      id: 'mat-1',
      status: 'completed',
      url: 'https://cdn.example/mat.png',
    })
    cancelPlatformFallbackMaterial.mockResolvedValue({ id: 'mat-1', status: 'failed' })
    materialFindFirst.mockResolvedValue(null)
    providerBootstrap.mockResolvedValue({
      platformChannel: { id: 'platform', name: '平台', models: [] },
      channels: [{ id: 'ch_byok_1', name: '我的渠道', models: [{ name: 'custom-image', capability: 'image' }] }],
      preferences: {
        selectableImageModels: ['platform::seedream-5.0-pro', 'ch_byok_1::custom-image'],
        selectableVideoModels: ['platform::agnes-video-v2.0'],
        selectableTextModels: ['platform::agnes-2.0-flash'],
        selectableAudioModels: ['platform::minimax-speech-2.8-hd', 'platform::stepaudio-3-music-preview'],
      },
    })
    sliceImage.mockResolvedValue({
      urls: [
        'https://cdn.example/slice-1.png',
        'https://cdn.example/slice-2.png',
        'https://cdn.example/slice-3.png',
        'https://cdn.example/slice-4.png',
      ],
      cols: 2,
      rows: 2,
      width: 800,
      height: 600,
    })
    listGenerations.mockResolvedValue([
      {
        id: 'g1',
        type: 'image',
        status: 'completed',
        prompt: 'test',
        url: 'https://cdn/x.png',
        nodeId: 'img-1',
        sessionId: 's1',
        createdAt: new Date('2026-08-08T00:00:00Z'),
      },
    ])

    // Serialize concurrent $transaction callbacks.
    // serializable / read-committed TX chain would queue concurrent
    // persist() calls so each one sees the post-commit state of the
    // previous. Without this queue, the mock would let N concurrent
    // findUnique calls race ahead of any update and the race-condition
    // regression test would lose updates even though persist() is now
    // correct.
    let txChain: Promise<unknown> = Promise.resolve()
    const $transaction = (fn: (tx: {
      session: { findUnique: typeof sessionFindUnique; update: typeof sessionUpdate }
    }) => Promise<unknown>) => {
      const next = txChain.then(() =>
        fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
      )
      txChain = next.catch(() => undefined)
      return next
    }

    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentCanvasToolsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique: sessionFindUnique, update: sessionUpdate },
            userAiPreferences: { findUnique: prefsFindUnique },
            generationRecord: { findFirst: generationRecordFindFirst },
            material: { findFirst: materialFindFirst },
            userAsset: { findFirst: userAssetFindFirst },
            userWorkflowRecipe: { create: userWorkflowRecipeCreate },
            $transaction,
          },
        },
        {
          provide: StudioService,
          useValue: {
            generateImage,
            generateVideo,
            generateText,
            generateAudio,
            getGeneration,
            expandPromptContent,
            cancelGeneration: cancelGenerationStudio,
            getGenerationDiagnostic,
            confirmPlatformFallback,
            cancelPlatformFallback,
            listGenerations,
          },
        },
        VideoGenerationOrchestrator,
        {
          provide: MaterialService,
          useValue: {
            cancelGeneration: cancelGenerationMaterial,
            getMaterialDiagnostic,
            confirmPlatformFallback: confirmPlatformFallbackMaterial,
            cancelPlatformFallback: cancelPlatformFallbackMaterial,
          },
        },
        {
          provide: PersistRemoteService,
          useValue: { persistRemote },
        },
        {
          provide: ImageSliceService,
          useValue: { slice: sliceImage },
        },
        {
          provide: ProviderService,
          useValue: { bootstrap: providerBootstrap },
        },
      ],
    }).compile()
    svc = moduleRef.get(AgentCanvasToolsService)
    // Speed up polling in unit tests
    svc.pollIntervalMs = 1
    svc.pollTimeoutMs = 50
  })

  it('getNode returns node snapshot', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 100, y: 0 },
          data: { title: '白底', url: 'https://x/a.png', status: 'completed' },
        },
      ],
      edges: [],
    }
    const node = await svc.getNode({ sessionId: 's1', nodeId: 'img-1' })
    expect(node.id).toBe('img-1')
    expect(node.data.url).toBe('https://x/a.png')
  })

  it('getCanvasSummary returns id/type/title/status without full content', async () => {
    canvas = {
      nodes: [
        {
          id: 'p1',
          type: 'prompt',
          position: { x: 0, y: 0 },
          data: { title: '方案', status: 'draft', content: '# huge' },
        },
      ],
      edges: [],
    }
    const summary = await svc.getCanvasSummary({ sessionId: 's1' })
    expect(summary.nodes).toEqual([{ id: 'p1', type: 'prompt', title: '方案', status: 'draft' }])
    expect(JSON.stringify(summary)).not.toContain('# huge')
  })

  it('addNodesBatch creates skeleton nodes via placement kernel and returns key map', async () => {
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [
        { key: 'white_bg', title: '白底图', targetType: 'image' },
        { key: 'hero_main', title: '主图', targetType: 'image' },
      ],
    })
    expect(result.nodes).toHaveLength(2)
    expect(result.nodes[0].key).toBe('white_bg')
    expect(result.nodes[1].key).toBe('hero_main')
    expect(result.actions.every((a) => a.type === 'add_node')).toBe(true)
    expect(canvas.nodes).toHaveLength(2)
    // 放置内核：空画布首批从 (80,80) 链式右向，间距 40（280 宽 + 40）
    expect(canvas.nodes[0].position).toEqual({ x: 80, y: 80 })
    expect(canvas.nodes[1].position).toEqual({ x: 400, y: 80 })
  })

  it('addNodesBatch 正常避让 ⇒ 返回无 placementResidual 字段（Phase 2b ③）', async () => {
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [{ key: 'a', title: 'A', targetType: 'image' }],
    })
    expect(result.placementResidual).toBeUndefined()
  })

  it('addNodesBatch fail-open 残余 ⇒ placementResidual 显式透出（key→nodeId 映射 + overlapArea）', async () => {
    // 高墙障碍覆盖锚点后全部 24 个候选位（与 shared layout.test.ts 同源 fixture）
    canvas = {
      nodes: [
        { id: 'n_ref', type: 'image', position: { x: 380, y: 60 }, data: {} },
        {
          id: 'n_wall',
          type: 'group',
          position: { x: 680, y: 40 },
          dimensions: { width: 340, height: 1200 },
          data: {},
        },
      ],
      edges: [],
    }
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [{ key: 'a', title: 'A', targetType: 'image' }],
      edges: [{ source: 'n_ref', target: 'a' }],
    })
    expect(result.placementResidual).toHaveLength(1)
    const residual = result.placementResidual![0]!
    expect(residual.key).toBe('a')
    expect(residual.nodeId).toBe(result.nodes[0]!.nodeId)
    expect(residual.overlapArea).toBeGreaterThan(0)
    // 节点仍被创建（fail-open 语义不变，放置永不阻塞）
    expect(canvas.nodes).toHaveLength(3)
  })

  it('connectNodes adds edges', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    const result = await svc.connectNodes({
      sessionId: 's1',
      edges: [{ source: 'a', target: 'b' }],
    })
    expect(result.actions.some((a) => a.type === 'add_edge')).toBe(true)
    expect(canvas.edges).toHaveLength(1)
    expect(canvas.edges[0].source).toBe('a')
    expect(canvas.edges[0].target).toBe('b')
  })

  // SP-D（ADR-0014）：connectNodes 统一校验——端点/自环/环 fail-closed，重复幂等
  it('connectNodes 拒绝悬空端点（missing-node，整批 fail-closed）', async () => {
    canvas = {
      nodes: [{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    await expect(
      svc.connectNodes({
        sessionId: 's1',
        edges: [
          { source: 'a', target: 'b' },
          { source: 'a', target: 'ghost' },
        ],
      }),
    ).rejects.toThrow(/ghost.*missing-node|missing-node.*ghost/s)
    expect(canvas.edges).toHaveLength(0)
  })

  it('connectNodes 拒绝自环', async () => {
    canvas = {
      nodes: [{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    await expect(
      svc.connectNodes({ sessionId: 's1', edges: [{ source: 'a', target: 'a' }] }),
    ).rejects.toThrow(/self-loop/)
    expect(canvas.edges).toHaveLength(0)
  })

  it('connectNodes 拒绝成环（a->b 已存在时 b->a）', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e-a-b', source: 'a', target: 'b' }],
    }
    await expect(
      svc.connectNodes({ sessionId: 's1', edges: [{ source: 'b', target: 'a' }] }),
    ).rejects.toThrow(/cycle/)
    expect(canvas.edges).toHaveLength(1)
  })

  it('connectNodes 重复同向对幂等跳过（零动作不报错）', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e-a-b', source: 'a', target: 'b' }],
    }
    const result = await svc.connectNodes({
      sessionId: 's1',
      edges: [{ source: 'a', target: 'b' }],
    })
    expect(result.actions).toHaveLength(0)
  })

  // SP-F P1c（缩范围，见 spec V-3 修订）：成功回执带 applied/duplicates 计数，模型可感知幂等跳过
  it('connectNodes 回执带 applied/duplicates 计数', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
        { id: 'c', type: 'image', position: { x: 560, y: 0 }, data: {} },
      ],
      edges: [{ id: 'e-a-b', source: 'a', target: 'b' }],
    }
    const result = await svc.connectNodes({
      sessionId: 's1',
      edges: [
        { source: 'a', target: 'b' }, // duplicate（既存）
        { source: 'a', target: 'b' }, // duplicate（批内撞既有 key，仍幂等）
        { source: 'b', target: 'c' }, // 新边
      ],
    })
    expect(result.applied).toBe(1)
    expect(result.duplicates).toBe(2)
    expect(result.actions).toHaveLength(1)
    expect(canvas.edges).toHaveLength(2)
  })

  it('connectNodes adds edges 回执计数（全新边 applied=1 duplicates=0）', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    const result = await svc.connectNodes({
      sessionId: 's1',
      edges: [{ source: 'a', target: 'b' }],
    })
    expect(result.applied).toBe(1)
    expect(result.duplicates).toBe(0)
  })

  // SP-F O2（spec V-6）：过期暂存清空必须留痕（此前静默 delete，动作无痕蒸发）
  it('expireStaleStage 过期清空时记 warn 并清库', async () => {
    const logger = (svc as unknown as { logger: { warn: (m: string) => void } }).logger
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    sessionFindUnique.mockResolvedValueOnce({
      id: 's1',
      stagedActions: JSON.stringify([
        { type: 'add_node', payload: { id: 'n1' } },
        { type: 'add_node', payload: { id: 'n2' } },
      ]),
      stagedAt: new Date(Date.now() - 31 * 60 * 1000),
    })
    // harness 全局 sessionUpdate 假定 data.canvasData 存在；本用例清的是 stagedActions
    sessionUpdate.mockImplementationOnce(async () => ({ id: 's1' }))
    await (svc as unknown as { expireStaleStage(s: string): Promise<void> }).expireStaleStage('s1')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain('expired')
    expect(String(warn.mock.calls[0][0])).toContain('2')
    expect(sessionUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { stagedActions: null, stagedAt: null } }),
    )
    warn.mockRestore()
  })

  it('expireStaleStage 未过期不动不记', async () => {
    const logger = (svc as unknown as { logger: { warn: (m: string) => void } }).logger
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    sessionFindUnique.mockResolvedValueOnce({
      id: 's1',
      stagedActions: JSON.stringify([{ type: 'add_node', payload: { id: 'n1' } }]),
      stagedAt: new Date(),
    })
    await (svc as unknown as { expireStaleStage(s: string): Promise<void> }).expireStaleStage('s1')
    expect(warn).not.toHaveBeenCalled()
    expect(sessionUpdate).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('addNodesBatch edges 批内互相成环 ⇒ 整批 400（cycle）', async () => {
    canvas = {
      nodes: [
        { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'b', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    await expect(
      svc.addNodesBatch({
        sessionId: 's1',
        userId: 'u1',
        items: [{ key: 'k1', title: '新节点', targetType: 'image' }],
        edges: [
          { source: 'k1', target: 'a' },
          { source: 'a', target: 'k1' },
        ],
      }),
    ).rejects.toThrow(/cycle/)
    expect(canvas.edges).toHaveLength(0)
  })

  it('addNodesBatch edges 自环 ⇒ 400（self-loop）', async () => {
    canvas = {
      nodes: [{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    await expect(
      svc.addNodesBatch({
        sessionId: 's1',
        userId: 'u1',
        items: [{ key: 'k1', title: '新节点', targetType: 'image' }],
        edges: [{ source: 'a', target: 'a' }],
      }),
    ).rejects.toThrow(/self-loop/)
    expect(canvas.edges).toHaveLength(0)
  })

  it('addNodesBatch edges 合法时正常产边（key 与画布 id 混合解析）', async () => {
    canvas = {
      nodes: [{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [{ key: 'k1', title: '新节点', targetType: 'image' }],
      edges: [{ source: 'k1', target: 'a' }],
    })
    expect(result.actions.some((x) => x.type === 'add_edge')).toBe(true)
  })

  it('setNodePrompt updates prompt on node', async () => {
    canvas = {
      nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    const result = await svc.setNodePrompt({
      sessionId: 's1',
      nodeId: 'img-1',
      prompt: '白底产品图',
    })
    expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
    expect(canvas.nodes[0].data.prompt).toBe('白底产品图')
  })

  it('setNodeContent writes content and completed status', async () => {
    canvas = {
      nodes: [{ id: 't1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '主文案' } }],
      edges: [],
    }
    const result = await svc.setNodeContent({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 't1',
      content: '静音·洁净·极简',
    })
    expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
    expect(canvas.nodes.find((n) => n.id === 't1')?.data.content).toBe('静音·洁净·极简')
    expect(canvas.nodes.find((n) => n.id === 't1')?.data.status).toBe('completed')
  })

  it('attachRefs sets refOrder and ensures edges exist', async () => {
    canvas = {
      nodes: [
        { id: 'src', type: 'prompt', position: { x: 0, y: 0 }, data: { content: 'plan' } },
        { id: 'img-1', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    const result = await svc.attachRefs({
      sessionId: 's1',
      nodeId: 'img-1',
      refOrder: ['src'],
    })
    expect(canvas.edges.some((e) => e.source === 'src' && e.target === 'img-1')).toBe(true)
    expect(canvas.nodes.find((n) => n.id === 'img-1')?.data.refOrder).toEqual(
      expect.arrayContaining([expect.stringContaining('src')]),
    )
    expect(result.actions.length).toBeGreaterThan(0)
  })

  it('P1：attachRefs 从源节点服务端 assetId 派生 derivedFrom，不读 prompt 自报', async () => {
    canvas = {
      nodes: [
        { id: 'src', type: 'image', position: { x: 0, y: 0 }, data: { assetId: 'asset-1', prompt: 'forged' } },
        { id: 'img-1', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    userAssetFindFirst.mockResolvedValue({ id: 'asset-1' })
    await svc.attachRefs({ sessionId: 's1', nodeId: 'img-1', refOrder: ['src'] })
    expect(canvas.nodes.find((n) => n.id === 'img-1')?.data.derivedFrom).toBe('asset-1')
  })

  it('P1：源节点无 assetId 时不造 derivedFrom（零事实不写字段）', async () => {
    canvas = {
      nodes: [
        { id: 'src', type: 'prompt', position: { x: 0, y: 0 }, data: { content: 'plan' } },
        { id: 'img-1', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    await svc.attachRefs({ sessionId: 's1', nodeId: 'img-1', refOrder: ['src'] })
    expect('derivedFrom' in (canvas.nodes.find((n) => n.id === 'img-1')?.data ?? {})).toBe(false)
  })

  it('P1 负例：源节点残留伪造 assetId 不被查证 ⇒ 不传播 derivedFrom', async () => {
    canvas = {
      nodes: [
        { id: 'src', type: 'image', position: { x: 0, y: 0 }, data: { assetId: 'ghost' } },
        { id: 'img-1', type: 'image', position: { x: 280, y: 0 }, data: {} },
      ],
      edges: [],
    }
    userAssetFindFirst.mockResolvedValue(null)
    await svc.attachRefs({ sessionId: 's1', nodeId: 'img-1', refOrder: ['src'] })
    expect('derivedFrom' in (canvas.nodes.find((n) => n.id === 'img-1')?.data ?? {})).toBe(false)
  })

  it('P1：applyAssetToNode 只写入经 findFirst 验证的 UserAsset.id', async () => {
    canvas = {
      nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    userAssetFindFirst.mockResolvedValue({
      id: 'asset-1', url: 'https://x/a.png', label: '英雄', kind: 'image',
    })
    await svc.applyAssetToNode({
      sessionId: 's1', userId: 'u1', nodeId: 'img-1', assetId: 'asset-1', source: 'user',
    })
    expect(canvas.nodes.find((n) => n.id === 'img-1')?.data.assetId).toBe('asset-1')
  })

  it('P1 负例：UserAsset 未命中 ⇒ 硬拒且不写 assetId（禁伪造身份）', async () => {
    canvas = {
      nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    userAssetFindFirst.mockResolvedValue(null)
    await expect(svc.applyAssetToNode({
      sessionId: 's1', userId: 'u1', nodeId: 'img-1', assetId: 'ghost', source: 'user',
    })).rejects.toThrow(/资产不存在/)
    expect('assetId' in (canvas.nodes.find((n) => n.id === 'img-1')?.data ?? {})).toBe(false)
  })

  it('P1：public 资产走 PUBLIC_ASSETS 查证后才写入 assetId', async () => {
    canvas = {
      nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
      edges: [],
    }
    await svc.applyAssetToNode({
      sessionId: 's1', userId: 'u1', nodeId: 'img-1', assetId: 'pub-img-001', source: 'public',
    })
    expect(canvas.nodes.find((n) => n.id === 'img-1')?.data.assetId).toBe('pub-img-001')
  })

  it('runImageGeneration calls Studio, writes url, returns actions', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'draft' },
        },
      ],
      edges: [],
    }
    const result = await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-1',
    })
    expect(generateImage).toHaveBeenCalled()
    expect(result.status).toBe('completed')
    expect(result.url).toBe('https://cdn.example/img.png')
    expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
    expect(canvas.nodes[0].data.url).toBe('https://cdn.example/img.png')
    expect(canvas.nodes[0].data.status).toBe('completed')
  })

  it('runImageGeneration falls back to account default image prefs when node lacks fields', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'draft' },
        },
      ],
      edges: [],
    }
    await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-1',
    })
    expect(prefsFindUnique).toHaveBeenCalledWith({ where: { userId: 'u1' } })
    expect(generateImage).toHaveBeenCalledWith(
      'u1',
      '洁具白底图',
      'platform::user-default-image',
      '9:16',
      expect.any(Array),
      undefined,
      '2K',
      2,
      { sessionId: 's1', nodeId: 'img-1' },
    )
  })

  it('runVideoGeneration falls back to account default video prefs when node lacks fields', async () => {
    canvas = {
      nodes: [
        {
          id: 'vid-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { prompt: '产品展示视频', status: 'draft' },
        },
      ],
      edges: [],
    }
    getGeneration.mockResolvedValue({
      id: 'gen-v1',
      status: 'completed',
      url: 'https://cdn.example/vid.mp4',
    })
    const result = await svc.runVideoGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'vid-1',
    })
    expect(prefsFindUnique).toHaveBeenCalledWith({ where: { userId: 'u1' } })
    expect(generateVideo).toHaveBeenCalledWith(
      'u1',
      '产品展示视频',
      'platform::user-default-video',
      10,
      '9:16',
      expect.any(Array),
      undefined,
      '1080p',
      'center',
      undefined,
      { sessionId: 's1', nodeId: 'vid-1' },
      'text_to_video',
      undefined,
      undefined,
      undefined,
      // 第3刀：videoTaskType / draft 透传位
      undefined,
      undefined,
    )
    expect(result.status).toBe('completed')
    expect(result.url).toBe('https://cdn.example/vid.mp4')
    expect(result.generationRecordId).toBe('gen-v1')
    expect(canvas.nodes[0].data.url).toBe('https://cdn.example/vid.mp4')
  })

  it('runVideoGeneration passes node referenceImageUrl to Studio', async () => {
    canvas = {
      nodes: [
        {
          id: 'vid-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: {
            prompt: '产品展示视频',
            status: 'draft',
            referenceImageUrl: 'https://example.com/node-ref.png',
          },
        },
      ],
      edges: [],
    }
    getGeneration.mockResolvedValue({
      id: 'gen-v1',
      status: 'completed',
      url: 'https://cdn.example/vid.mp4',
    })
    await svc.runVideoGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'vid-1',
    })
    expect(generateVideo).toHaveBeenCalledWith(
      'u1',
      '产品展示视频',
      'platform::user-default-video',
      10,
      '9:16',
      expect.any(Array),
      undefined,
      '1080p',
      'center',
      'https://example.com/node-ref.png',
      { sessionId: 's1', nodeId: 'vid-1' },
      'text_to_video',
      undefined,
      undefined,
      undefined,
      // 第3刀：videoTaskType / draft 透传位
      undefined,
      undefined,
    )
  })

  it('runVideoGeneration passes videoMode and generateAudio from node data', async () => {
    canvas = {
      nodes: [
        {
          id: 'vid-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: {
            prompt: '产品展示视频',
            status: 'draft',
            videoMode: 'image_to_video',
            videoSettings: {
              aspectRatio: '9:16',
              duration: 4,
              resolution: '1080p',
              crop: 'center',
              generateAudio: false,
            },
          },
        },
      ],
      edges: [],
    }
    getGeneration.mockResolvedValue({
      id: 'gen-v1',
      status: 'completed',
      url: 'https://cdn.example/vid.mp4',
    })
    await svc.runVideoGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'vid-1',
    })
    expect(generateVideo).toHaveBeenCalledWith(
      'u1',
      '产品展示视频',
      'platform::user-default-video',
      4,
      '9:16',
      expect.any(Array),
      undefined,
      '1080p',
      'center',
      undefined,
      { sessionId: 's1', nodeId: 'vid-1' },
      'image_to_video',
      false,
      undefined,
      undefined,
      // 第3刀：videoTaskType / draft 透传位
      undefined,
      undefined,
    )
  })

  it('addNodesBatch merges explicit video P6 overrides onto video skeleton', async () => {
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [
        {
          key: 'show_video',
          title: '视频',
          targetType: 'video',
          videoSettings: { duration: 4, generateAudio: false },
          videoMode: 'image_to_video',
          referenceImageUrl: 'https://cdn.example/ref.png',
        },
      ],
    })
    expect(result.nodes).toHaveLength(1)
    const videoNode = canvas.nodes.find((n) => n.type === 'video')
    expect(videoNode?.data.videoSettings).toMatchObject({
      duration: 4,
      generateAudio: false,
      aspectRatio: '9:16',
    })
    expect(videoNode?.data.videoMode).toBe('image_to_video')
    expect(videoNode?.data.referenceImageUrl).toBe('https://cdn.example/ref.png')
  })

  it('runTextGeneration calls Studio and writes content', async () => {
    canvas = {
      nodes: [
        {
          id: 'txt-1',
          type: 'text',
          position: { x: 0, y: 0 },
          data: { prompt: '写一段天猫开场文案', status: 'draft' },
        },
      ],
      edges: [],
    }
    const result = await svc.runTextGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'txt-1',
    })
    expect(generateText).toHaveBeenCalled()
    expect(result.status).toBe('completed')
    expect(result.generationRecordId).toBe('gen-t1')
    expect(canvas.nodes[0].data.content).toBe('买它！限时优惠。')
    expect(canvas.nodes[0].data.status).toBe('completed')
  })

  // G5：决策有上下文、执行也得有上下文
  it('runTextGeneration passes a canvas-derived nodeContext to studio.generateText', async () => {
    canvas = {
      nodes: [
        {
          id: 'txt-1',
          type: 'text',
          position: { x: 0, y: 0 },
          data: { prompt: '写一段天猫开场文案', status: 'draft' },
        },
        { id: 'img-1', type: 'image', position: { x: 10, y: 0 }, data: {} },
      ],
      edges: [],
    }
    await svc.runTextGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'txt-1' })

    const call = generateText.mock.calls.at(-1) as unknown[]
    const nodeContext = call?.[9] as { canvasSummary?: string; selectionDigest?: string } | undefined
    expect(nodeContext?.canvasSummary).toContain('画布共 2 个节点')
    expect(nodeContext?.canvasSummary).toContain('当前生成节点 txt-1')
    // 服务端没有可信的选中态 ⇒ 不伪造 selectionDigest（宁可少给，不给假状态）
    expect(nodeContext?.selectionDigest).toBeUndefined()
  })

  it('runTextGeneration keeps an externally provided nodeContext', async () => {
    canvas = {
      nodes: [
        {
          id: 'txt-1',
          type: 'text',
          position: { x: 0, y: 0 },
          data: { prompt: '写一段天猫开场文案', status: 'draft' },
        },
      ],
      edges: [],
    }
    await svc.runTextGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'txt-1',
      nodeContext: { selectionDigest: '当前选中：分镜-03' },
    })

    const call = generateText.mock.calls.at(-1) as unknown[]
    const nodeContext = call?.[9] as { canvasSummary?: string; selectionDigest?: string } | undefined
    expect(nodeContext?.selectionDigest).toBe('当前选中：分镜-03')
    // 外部没给 canvasSummary ⇒ 服务端按画布现算补上
    expect(nodeContext?.canvasSummary).toContain('画布共 1 个节点')
  })

  it('runAudioGeneration writes url and completed status', async () => {
    canvas = {
      nodes: [
        {
          id: 'aud-1',
          type: 'audio',
          position: { x: 0, y: 0 },
          data: { prompt: '给这段文案配旁白', status: 'draft' },
        },
      ],
      edges: [],
    }
    const result = await svc.runAudioGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'aud-1',
    })
    expect(generateAudio).toHaveBeenCalled()
    expect(result.status).toBe('completed')
    expect(result.url).toBe('https://cdn.example/audio.mp3')
    expect(canvas.nodes[0].data.url).toBe('https://cdn.example/audio.mp3')
  })

  it('🔴 runAudioGeneration: music 异步分支 ⇒ 返回 timeout + 节点写 generating，不带 url', async () => {
    // B1：`studio.generateAudio` 的 music 分支是异步的（submit+轮询，官方 1–3 分钟），
    // 立即返回 `status:'generating'` 且 url 未设。agent 侧曾无条件写 `completed` +
    // `url: undefined` 并返回 completed ⇒ 模型对用户说「已生成完成」，而上游还在跑、
    // 甚至终态 FAILED 已退款（wrong-but-successful result）。
    canvas = {
      nodes: [
        {
          id: 'aud-music',
          type: 'audio',
          position: { x: 0, y: 0 },
          data: { prompt: '给这条分镜配 BGM', status: 'draft' },
        },
      ],
      edges: [],
    }
    generateAudio.mockResolvedValueOnce({
      id: 'gen-music-1',
      status: 'generating',
      // 终态 url 由 studio 的 completeMusic 事后落库并写回；此刻**没有** url。
    })

    const result = await svc.runAudioGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'aud-music',
      kind: 'music',
    })

    // ① 返回值映射为既有枚举 timeout（规则 12：如实说未完成，可再查生成状态）
    expect(result.status).toBe('timeout')
    // ② 绝不能谎报完成
    expect(result.status).not.toBe('completed')
    expect(result.url).toBeUndefined()
    // ③ 节点停在 generating，且**没有** url 字段（前端会拿它当「已完成」渲染）
    expect(canvas.nodes[0].data.status).toBe('generating')
    expect(canvas.nodes[0].data).not.toHaveProperty('url')
    // ④ 记录 id 必须落进节点，模型才能「再查生成状态」
    expect(canvas.nodes[0].data.generationRecordId).toBe('gen-music-1')
  })

  it('runAudioGeneration: design 同步分支仍返回 completed（异步分流不误伤 design）', async () => {
    canvas = {
      nodes: [
        {
          id: 'aud-design',
          type: 'audio',
          position: { x: 0, y: 0 },
          data: { prompt: '给这段文案配综合音频', status: 'draft' },
        },
      ],
      edges: [],
    }
    generateAudio.mockResolvedValueOnce({
      id: 'gen-design-1',
      status: 'completed',
      url: 'https://cdn.example/design.mp3',
    })

    const result = await svc.runAudioGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'aud-design',
      kind: 'design',
    })

    expect(result.status).toBe('completed')
    expect(result.url).toBe('https://cdn.example/design.mp3')
    expect(canvas.nodes[0].data.status).toBe('completed')
  })

  it('runAudioGeneration 把工具内联的 kind 与分类参数透传给 studio（内联优先于节点值）', async () => {
    canvas = {
      nodes: [
        {
          id: 'aud-2',
          type: 'audio',
          position: { x: 0, y: 0 },
          // 节点上已有 voice/emotion：内联给了就必须盖掉节点值
          data: {
            prompt: '给这条分镜配 BGM',
            status: 'draft',
            audioVoice: 'node-voice',
            audioEmotion: 'node-emotion',
          },
        },
      ],
      edges: [],
    }
    await svc.runAudioGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'aud-2',
      kind: 'music',
      voice: 'inline-voice',
      emotion: 'inline-emotion',
      roles: [{ role: '旁白', voice: 'v1' }],
      scripts: [{ role: '旁白', text: '开场' }],
      instruction: '克制一些',
      caption: '紧张感的弦乐',
      lyrics: '歌词',
      instrumental: true,
    })
    const options = generateAudio.mock.calls.at(-1)![2] as Record<string, unknown>
    expect(options.kind).toBe('music')
    expect(options.voice).toBe('inline-voice')
    expect(options.emotion).toBe('inline-emotion')
    expect(options.roles).toEqual([{ role: '旁白', voice: 'v1' }])
    expect(options.scripts).toEqual([{ role: '旁白', text: '开场' }])
    expect(options.instruction).toBe('克制一些')
    expect(options.caption).toBe('紧张感的弦乐')
    expect(options.lyrics).toBe('歌词')
    expect(options.instrumental).toBe(true)
  })

  it('runAudioGeneration 不传内联参数时沿用节点 audioVoice/audioEmotion（存量取值不变）', async () => {
    canvas = {
      nodes: [
        {
          id: 'aud-3',
          type: 'audio',
          position: { x: 0, y: 0 },
          data: {
            prompt: '给这段文案配旁白',
            status: 'draft',
            audioVoice: 'node-voice',
            audioEmotion: 'node-emotion',
          },
        },
      ],
      edges: [],
    }
    await svc.runAudioGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'aud-3' })
    const options = generateAudio.mock.calls.at(-1)![2] as Record<string, unknown>
    expect(options.voice).toBe('node-voice')
    expect(options.emotion).toBe('node-emotion')
    expect(options.kind).toBeUndefined()
    expect(options.caption).toBeUndefined()
    expect(options.instrumental).toBeUndefined()
  })

  it('startImageGeneration passes node.data.mentionedKeys to studio', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '洁具白底图',
            status: 'draft',
            mentionedKeys: ['I1', 'T1'],
          },
        },
      ],
      edges: [],
    }
    await svc.startImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-1',
    })
    expect(generateImage).toHaveBeenCalledWith(
      'u1',
      '洁具白底图',
      'platform::user-default-image',
      '9:16',
      expect.any(Array),
      ['I1', 'T1'],
      '2K',
      2,
      { sessionId: 's1', nodeId: 'img-1' },
    )
  })

  it('P0-1 幂等：节点已在 generating 且带 recordId → 直返现有 record，不再创建第二个 record', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '洁具白底图',
            status: 'generating',
            generationRecordId: 'rec-active-1',
          },
        },
      ],
      edges: [],
    }
    const res = await svc.startImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
    expect(res.generationRecordId).toBe('rec-active-1')
    expect(res.status).toBe('generating')
    expect(res.deduped).toBe(true)
    expect(generateImage).not.toHaveBeenCalled()
  })

  it('P0-1 幂等：status generating 但缺 recordId（历史脏态）→ 不短路，照常走启动', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'generating' },
        },
      ],
      edges: [],
    }
    await svc.startImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
    expect(generateImage).toHaveBeenCalled()
  })

  it('积分单一真相源③：record.metadata.chargedPoints → 节点 data.creditCost + creditFromServer（权威锁价）', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'draft' },
        },
      ],
      edges: [],
    }
    generateImage.mockResolvedValue({
      id: 'gen-charge-1',
      status: 'generating',
      metadata: JSON.stringify({ chargedPoints: 33, resolution: '1K' }),
    })
    await svc.startImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
    const data = canvas.nodes[0]!.data as Record<string, unknown>
    expect(data.creditCost).toBe(33)
    expect(data.creditFromServer).toBe(true)
    expect(data.generationRecordId).toBe('gen-charge-1')
  })

  it('积分单一真相源③：record 无 chargedPoints（旧 mock 形状）→ 键不出现，不写假权威位', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'draft' },
        },
      ],
      edges: [],
    }
    generateImage.mockResolvedValue({ id: 'gen-nometa', status: 'generating' })
    await svc.startImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
    const data = canvas.nodes[0]!.data as Record<string, unknown>
    expect('creditCost' in data).toBe(false)
    expect('creditFromServer' in data).toBe(false)
    expect(data.generationRecordId).toBe('gen-nometa')
  })

  it('runImageGeneration prefers node image fields over account defaults', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '洁具白底图',
            status: 'draft',
            imageModel: 'platform::node-model',
            imageAspect: '1:1',
            imageResolution: '4K',
            imageCount: 1,
          },
        },
      ],
      edges: [],
    }
    await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-1',
    })
    expect(generateImage).toHaveBeenCalledWith(
      'u1',
      '洁具白底图',
      'platform::node-model',
      '1:1',
      expect.any(Array),
      undefined,
      '4K',
      1,
      { sessionId: 's1', nodeId: 'img-1' },
    )
  })

  it('runImageGeneration turnaround pipeline expands prompt and uses 2:1', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-turn',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '山海经吞金兽的三视图，CG风格',
            status: 'draft',
            pipeline: 'turnaround_image',
            imageAspect: '2:1',
            imageResolution: '1K',
          },
        },
      ],
      edges: [],
    }
    await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-turn',
    })
    expect(expandPromptContent).toHaveBeenCalledWith(
      'u1',
      '山海经吞金兽的三视图，CG风格',
      'platform::user-default-text',
    )
    expect(generateImage).toHaveBeenCalledWith(
      'u1',
      expect.stringContaining('四格布局'),
      'platform::user-default-image',
      '2:1',
      [],
      undefined,
      '2K',
      2,
      { sessionId: 's1', nodeId: 'img-turn' },
    )
    expect(canvas.nodes[0].data.expandedPrompt).toContain('四格布局')
    expect(canvas.nodes[0].data.promptMode).toBe('character_turnaround')
    expect(canvas.nodes[0].data.imageResolution).toBe('2K')
  })

  it('startImageGeneration expands product four-panel prompts without pipeline stamp', async () => {
    expandPromptContent.mockResolvedValue({
      mode: 'generic',
      content: '同一SKU四格横排…近景特写…正面…90度侧面…背面',
    })
    canvas = {
      nodes: [
        {
          id: 'img-product',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '生成这个产品的三视图',
            status: 'draft',
            imageAspect: '16:9',
            imageResolution: '1K',
          },
        },
      ],
      edges: [],
    }
    await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-product',
    })
    expect(expandPromptContent).toHaveBeenCalledWith(
      'u1',
      '生成这个产品的三视图',
      'platform::user-default-text',
    )
    expect(generateImage).toHaveBeenCalledWith(
      'u1',
      expect.stringContaining('同一SKU'),
      'platform::user-default-image',
      '2:1',
      [],
      undefined,
      '2K',
      2,
      { sessionId: 's1', nodeId: 'img-product' },
    )
  })

  it('addNodesBatch stamps account defaults onto image/video/text/audio skeletons', async () => {
    const result = await svc.addNodesBatch({
      sessionId: 's1',
      userId: 'u1',
      items: [
        { key: 'white_bg', title: '白底图', targetType: 'image' },
        { key: 'show_video', title: '视频', targetType: 'video' },
        { key: 'copy', title: '文案', targetType: 'text' },
        { key: 'vo', title: '配音', targetType: 'audio' },
      ],
    })
    expect(result.nodes).toHaveLength(4)
    const byType = Object.fromEntries(canvas.nodes.map((n) => [n.type, n.data]))
    expect(byType.image).toMatchObject({
      imageModel: 'platform::user-default-image',
      imageAspect: '9:16',
      imageResolution: '2K',
      imageCount: 2,
    })
    expect(byType.video).toMatchObject({
      videoModel: 'platform::user-default-video',
      videoSettings: {
        aspectRatio: '9:16',
        duration: 10,
        resolution: '1080p',
        crop: 'center',
      },
    })
    expect(byType.text).toMatchObject({
      textModel: 'platform::user-default-text',
    })
    expect(byType.audio).toMatchObject({
      audioModel: 'platform::user-default-audio',
      audioVoice: 'female-shaonv',
      audioFormat: 'mp3',
      audioSpeed: 1,
    })
  })

  it('runImageGeneration persists error status when Studio fails after generating', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '洁具白底图', status: 'draft' },
        },
      ],
      edges: [],
    }
    generateImage.mockRejectedValueOnce(new Error('studio unavailable'))
    const result = await svc.runImageGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'img-1',
    })
    expect(result.status).toBe('error')
    expect(canvas.nodes[0].data.status).toBe('error')
    expect(canvas.nodes[0].data.errorMessage).toBe('studio unavailable')
    expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
  })

  it('write paths reject when session.userId mismatches input.userId', async () => {
    await expect(
      svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'other-user',
        targetType: 'text',
        prompt: 'x',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException)

    await expect(
      svc.addNodesBatch({
        sessionId: 's1',
        userId: 'other-user',
        items: [{ key: 'k', title: 't', targetType: 'image' }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException)

    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: 'p', status: 'draft' },
        },
      ],
      edges: [],
    }
    await expect(
      svc.runImageGeneration({
        sessionId: 's1',
        userId: 'other-user',
        nodeId: 'img-1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(generateImage).not.toHaveBeenCalled()
  })

  it('getGenerationStatus returns node status and url', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { status: 'completed', url: 'https://cdn.example/img.png' },
        },
      ],
      edges: [],
    }
    const result = await svc.getGenerationStatus({ sessionId: 's1', nodeId: 'img-1' })
    expect(result).toEqual({ status: 'completed', url: 'https://cdn.example/img.png' })
  })

  it('getGenerationStatus 时间线草稿有在途渲染时报告真实任务态而非 pending_confirm', async () => {
    canvas = {
      nodes: [
        {
          id: 'vt_1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { status: 'pending_confirm', proposalKind: 'video_timeline_render', timeline: { version: 1 } },
        },
      ],
      edges: [],
    }
    generationRecordFindFirst.mockResolvedValueOnce({ id: 'render_1', status: 'generating' })
    const result = await svc.getGenerationStatus({ sessionId: 's1', nodeId: 'vt_1' })
    expect(result).toEqual({
      status: 'generating',
      generationRecordId: 'render_1',
      materialId: undefined,
      recordKind: undefined,
    })
    // 无在途渲染时仍返回草稿自身状态（等待用户确认）
    generationRecordFindFirst.mockResolvedValueOnce(null)
    const waiting = await svc.getGenerationStatus({ sessionId: 's1', nodeId: 'vt_1' })
    expect(waiting.status).toBe('pending_confirm')
  })

  it('throws when session missing', async () => {
    sessionFindUnique.mockResolvedValueOnce(null)
    await expect(
      svc.getNode({ sessionId: 'missing', nodeId: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException)
  })

  // Regression test for the production race condition that caused
  // Session.canvasData to lose update_node patches when multiple
  // runImageGeneration calls landed concurrently (Phase 2.5 evidence
  // in debug-task-node-desync.md). With persist() now using a
  // Prisma $transaction that re-reads canvasData inside the TX,
  // every concurrent call's update must land in the final canvas.
  it('runImageGeneration under 3-way concurrency persists all updates to canvasData', async () => {
    canvas = {
      nodes: [
        { id: 'img-a', type: 'image', position: { x: 0, y: 0 }, data: { prompt: 'A', status: 'draft' } },
        { id: 'img-b', type: 'image', position: { x: 280, y: 0 }, data: { prompt: 'B', status: 'draft' } },
        { id: 'img-c', type: 'image', position: { x: 560, y: 0 }, data: { prompt: 'C', status: 'draft' } },
      ],
      edges: [],
    }
    generateImage
      .mockResolvedValueOnce({ id: 'rec-a', status: 'completed', url: 'https://cdn/a.png' })
      .mockResolvedValueOnce({ id: 'rec-b', status: 'completed', url: 'https://cdn/b.png' })
      .mockResolvedValueOnce({ id: 'rec-c', status: 'completed', url: 'https://cdn/c.png' })
    getGeneration.mockImplementation(async (_uid: string, recordId: string) => {
      const urls: Record<string, string> = {
        'rec-a': 'https://cdn/a.png',
        'rec-b': 'https://cdn/b.png',
        'rec-c': 'https://cdn/c.png',
      }
      return { id: recordId, status: 'completed', url: urls[recordId] }
    })

    const results = await Promise.all([
      svc.runImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-a' }),
      svc.runImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-b' }),
      svc.runImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-c' }),
    ])

    expect(results.every((r) => r.status === 'completed')).toBe(true)

    // The critical assertion: every node must carry all three persisted
    // patches (started, recordId, finish) in the final canvas. Before
    // the TX re-read fix, the in-memory canvas was used to compute the
    // patch, so concurrent writers would clobber each other and
    // recordId / url / status would be missing on some nodes.
    const byNode = new Map(canvas.nodes.map((n) => [n.id, n]))
    for (const [nodeId, recordId, url] of [
      ['img-a', 'rec-a', 'https://cdn/a.png'],
      ['img-b', 'rec-b', 'https://cdn/b.png'],
      ['img-c', 'rec-c', 'https://cdn/c.png'],
    ] as const) {
      const node = byNode.get(nodeId)
      expect(node, `node ${nodeId} should be in final canvas`).toBeTruthy()
      expect(node!.data.status, `${nodeId} status`).toBe('completed')
      expect(node!.data.generationRecordId, `${nodeId} recordId`).toBe(recordId)
      expect(node!.data.url, `${nodeId} url`).toBe(url)
      expect(node!.data.generationStartedAt, `${nodeId} startedAt`).toBeTruthy()
    }
  })

  describe('W8 stage/commit', () => {
    const stagedAt = new Date()

    beforeEach(() => {
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: null,
        stagedAt: null,
      }))
      sessionUpdate.mockImplementation(
        async ({
          data,
        }: {
          data: {
            canvasData?: string
            stagedActions?: string | null
            stagedAt?: Date | null
          }
        }) => {
          if (data.canvasData) canvas = JSON.parse(data.canvasData) as CanvasData
          return { id: 's1', ...data }
        },
      )
    })

    it('stageCanvasActions accumulates without changing canvasData', async () => {
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: null,
        stagedAt: null,
      }))
      const action = {
        type: 'add_node' as const,
        payload: {
          id: 'staged-1',
          nodeType: 'image' as const,
          position: { x: 0, y: 0 },
          data: { title: 'staged' },
        },
      }
      const result = await svc.stageCanvasActions({ sessionId: 's1', actions: [action] })
      expect(result.stagedCount).toBe(1)
      expect(canvas.nodes).toHaveLength(0)
      expect(sessionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stagedActions: expect.stringContaining('staged-1'),
            stagedAt: expect.any(Date),
          }),
        }),
      )
    })

    it('commitStage applies staged actions to canvasData', async () => {
      const action = {
        type: 'add_node' as const,
        payload: {
          id: 'staged-1',
          nodeType: 'image' as const,
          position: { x: 0, y: 0 },
          data: { title: 'staged' },
        },
      }
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: JSON.stringify([action]),
        stagedAt,
      }))
      const result = await svc.commitStage({ sessionId: 's1' })
      expect(result.actions).toHaveLength(1)
      expect(canvas.nodes).toHaveLength(1)
      expect(canvas.nodes[0].id).toBe('staged-1')
    })

    it('rollbackStage clears stagedActions without touching canvas', async () => {
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: '[]',
        stagedAt,
      }))
      const result = await svc.rollbackStage({ sessionId: 's1' })
      expect(result.cleared).toBe(true)
      expect(canvas.nodes).toHaveLength(0)
      expect(sessionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { stagedActions: null, stagedAt: null },
        }),
      )
    })

    it('expireStaleStage auto-clears stage older than TTL on commit', async () => {
      const stale = new Date(Date.now() - 31 * 60 * 1000)
      const action = {
        type: 'add_node' as const,
        payload: {
          id: 'old-staged',
          nodeType: 'image' as const,
          position: { x: 0, y: 0 },
          data: {},
        },
      }
      let stagedActions: string | null = JSON.stringify([action])
      let stagedAtVal: Date | null = stale
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions,
        stagedAt: stagedAtVal,
      }))
      sessionUpdate.mockImplementation(
        async ({
          data,
        }: {
          data: {
            canvasData?: string
            stagedActions?: string | null
            stagedAt?: Date | null
          }
        }) => {
          if (data.canvasData) canvas = JSON.parse(data.canvasData) as CanvasData
          if (data.stagedActions !== undefined) stagedActions = data.stagedActions
          if (data.stagedAt !== undefined) stagedAtVal = data.stagedAt
          return { id: 's1', ...data }
        },
      )
      const result = await svc.commitStage({ sessionId: 's1' })
      expect(result.actions).toHaveLength(0)
      expect(canvas.nodes).toHaveLength(0)
      expect(stagedActions).toBeNull()
    })

    it('persist rejects when stagedActions pending', async () => {
      canvas = {
        nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      }
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: '[]',
        stagedAt,
      }))
      await expect(
        svc.setNodePrompt({ sessionId: 's1', nodeId: 'img-1', prompt: 'p' }),
      ).rejects.toThrow(/staged actions pending/i)
    })

    it('upsertMediaNode with stage does not mutate canvasData', async () => {
      canvas = {
        nodes: [
          {
            id: 'plan-1',
            type: 'text',
            position: { x: 0, y: 0 },
            data: { prompt: 'old', content: 'old', title: 'old' },
          },
        ],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      }
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: null,
        stagedAt: null,
      }))
      await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'plan-1',
        targetType: 'text',
        prompt: '营销方案',
        stage: true,
      })
      expect(canvas.nodes[0].data.content).toBe('old')
      expect(sessionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stagedActions: expect.stringContaining('plan-1'),
          }),
        }),
      )
    })

    it('setNodeContent with stage does not mutate canvasData', async () => {
      canvas = {
        nodes: [
          {
            id: 'copy-1',
            type: 'text',
            position: { x: 0, y: 0 },
            data: { content: 'draft', title: '主文案' },
          },
        ],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      }
      sessionFindUnique.mockImplementation(async () => ({
        id: 's1',
        userId: 'u1',
        canvasData: JSON.stringify(canvas),
        stagedActions: null,
        stagedAt: null,
      }))
      await svc.setNodeContent({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'copy-1',
        content: 'confirmed copy',
        stage: true,
      })
      expect(canvas.nodes[0].data.content).toBe('draft')
      expect(sessionUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            stagedActions: expect.stringContaining('copy-1'),
          }),
        }),
      )
    })
  })

  describe('generation lifecycle', () => {
    beforeEach(() => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              prompt: 'test',
              status: 'generating',
              generationRecordId: 'rec-1',
            },
          },
        ],
        edges: [],
      }
    })

    it('cancelGeneration resolves record from node and patches canvas', async () => {
      const result = await svc.cancelGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
      })
      expect(cancelGenerationStudio).toHaveBeenCalledWith('u1', 'rec-1')
      expect(result.status).toBe('cancelled')
      expect(canvas.nodes[0].data.status).toBe('error')
      expect(canvas.nodes[0].data.errorMessage).toBe('已取消')
    })

    it('cancelGeneration 投影契约：结算结果含退分 ⇒ errorCode=cancelled + 退分文案（规格 2026-11-04 §5.1）', async () => {
      cancelGenerationStudio.mockResolvedValue({
        id: 'rec-1',
        status: 'failed',
        metadata: JSON.stringify({ errorCode: 'cancelled', refundedPoints: 33 }),
      })
      await svc.cancelGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
      expect(canvas.nodes[0].data.errorCode).toBe('cancelled')
      expect(canvas.nodes[0].data.errorMessage).toBe('已取消，33 积分已返回')
      expect(canvas.nodes[0].data.generationRecordId).toBe('rec-1')
    })

    it('getGenerationDiagnostic delegates to studio', async () => {
      const d = await svc.getGenerationDiagnostic({
        sessionId: 's1',
        userId: 'u1',
        generationRecordId: 'rec-1',
      })
      expect(getGenerationDiagnostic).toHaveBeenCalledWith('u1', 'rec-1')
      expect(d.userMessage).toBe('上游失败')
    })

    it('cancelGeneration routes material records to MaterialService', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-mat',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { materialId: 'mat-1', status: 'generating' },
          },
        ],
        edges: [],
      }
      const result = await svc.cancelGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-mat',
      })
      expect(cancelGenerationMaterial).toHaveBeenCalledWith('u1', 'mat-1')
      expect(cancelGenerationStudio).not.toHaveBeenCalled()
      expect(result.recordKind).toBe('material')
      expect(result.status).toBe('cancelled')
    })

    it('getGenerationDiagnostic routes material records to MaterialService', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-mat',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { materialId: 'mat-1' },
          },
        ],
        edges: [],
      }
      const d = await svc.getGenerationDiagnostic({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-mat',
      })
      expect(getMaterialDiagnostic).toHaveBeenCalledWith('u1', 'mat-1')
      expect(getGenerationDiagnostic).not.toHaveBeenCalled()
      expect(d.userMessage).toBe('素材生成失败')
    })
  })

  describe('P1 explore harness', () => {
    beforeEach(() => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '主图',
              url: 'https://cdn.example/img.png',
              status: 'completed',
            },
          },
          {
            id: 'txt-1',
            type: 'text',
            position: { x: 0, y: 0 },
            data: { content: '文案内容', title: '文案' },
          },
        ],
        edges: [],
      }
    })

    it('listGenerationTasks delegates to studio', async () => {
      const result = await svc.listGenerationTasks({
        sessionId: 's1',
        userId: 'u1',
      })
      expect(listGenerations).toHaveBeenCalledWith('u1', undefined, 's1')
      expect(result.tasks).toHaveLength(1)
      expect(result.tasks[0].nodeId).toBe('img-1')
    })

    it('introduceNodesToAgent builds attachments and canvasCommands', async () => {
      const result = await svc.introduceNodesToAgent({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: ['img-1', 'txt-1', 'missing'],
      })
      expect(result.attachments).toHaveLength(2)
      expect(result.skipped).toEqual(['missing'])
      expect(result.canvasCommands[0]?.type).toBe('introduce_nodes')
    })

    it('getCanvasLayout returns node positions and sizes', async () => {
      const layout = await svc.getCanvasLayout({ sessionId: 's1' })
      expect(layout.nodes).toHaveLength(2)
      expect(layout.nodes[0]?.id).toBe('img-1')
      expect(layout.nodes[0]?.size.w).toBeGreaterThan(0)
      expect(layout.nodes[0]?.absolutePosition).toEqual(layout.nodes[0]?.position)
    })

    it('duplicateNode copies selected nodes without edges by default', async () => {
      canvas = {
        nodes: [
          {
            id: 'p1',
            type: 'prompt',
            position: { x: 0, y: 0 },
            data: { title: 'Prompt' },
          },
          {
            id: 'i1',
            type: 'image',
            position: { x: 200, y: 0 },
            data: { title: 'Image', url: 'https://cdn.example/img.png', status: 'completed' },
          },
        ],
        edges: [{ id: 'e-p1-i1', source: 'p1', target: 'i1' }],
      }
      const result = await svc.duplicateNode({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: ['p1', 'i1'],
      })
      expect(result.nodeIds).toHaveLength(2)
      expect(canvas.nodes).toHaveLength(4)
      expect(canvas.edges).toHaveLength(1)
      expect(result.actions.some((a) => a.type === 'add_edge')).toBe(false)
    })

    it('duplicateNode includeUpstream reuses upstream node via edge only', async () => {
      canvas = {
        nodes: [
          {
            id: 'ref',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: 'Ref', url: 'https://cdn.example/ref.png', status: 'completed' },
          },
          {
            id: 'img',
            type: 'image',
            position: { x: 200, y: 0 },
            data: { title: 'Image', url: 'https://cdn.example/img.png', status: 'completed' },
          },
        ],
        edges: [{ id: 'e-ref-img', source: 'ref', target: 'img' }],
      }
      const result = await svc.duplicateNode({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img',
        includeUpstream: true,
      })
      expect(result.nodeIds).toHaveLength(1)
      expect(canvas.nodes).toHaveLength(3)
      expect(canvas.edges).toHaveLength(2)
      const copyId = result.nodeIds[0]
      expect(canvas.edges.some((edge) => edge.source === 'ref' && edge.target === copyId)).toBe(true)
    })

    it('duplicateNode includeUpstream on multi-select skips internal edges', async () => {
      canvas = {
        nodes: [
          {
            id: 'ext',
            type: 'prompt',
            position: { x: 0, y: 0 },
            data: { title: 'External' },
          },
          {
            id: 'p1',
            type: 'prompt',
            position: { x: 100, y: 0 },
            data: { title: 'Prompt' },
          },
          {
            id: 'i1',
            type: 'image',
            position: { x: 300, y: 0 },
            data: { title: 'Image', url: 'https://cdn.example/img.png', status: 'completed' },
          },
        ],
        edges: [
          { id: 'e-ext-p1', source: 'ext', target: 'p1' },
          { id: 'e-p1-i1', source: 'p1', target: 'i1' },
        ],
      }
      const result = await svc.duplicateNode({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: ['p1', 'i1'],
        includeUpstream: true,
      })
      expect(result.nodeIds).toHaveLength(2)
      expect(canvas.nodes).toHaveLength(5)
      expect(canvas.edges).toHaveLength(3)
      const copyP = result.nodeIds.find((id) => canvas.nodes.find((n) => n.id === id)?.type === 'prompt')
      expect(copyP).toBeTruthy()
      expect(canvas.edges.some((edge) => edge.source === 'ext' && edge.target === copyP)).toBe(true)
      expect(result.actions.filter((a) => a.type === 'add_edge')).toHaveLength(1)
    })

    it('duplicateNode clears generationRecordId on copy', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-gen',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: 'Generated',
              url: 'https://cdn.example/gen.png',
              status: 'completed',
              generationRecordId: 'rec-1',
            },
          },
        ],
        edges: [],
      }
      const result = await svc.duplicateNode({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-gen',
      })
      expect(result.nodeIds).toHaveLength(1)
      const copy = canvas.nodes.find((node) => node.id === result.nodeIds[0])
      expect(copy?.data?.generationRecordId).toBeUndefined()
      expect(copy?.data?.url).toBe('https://cdn.example/gen.png')
    })

    it('gridSliceImage prefers sourceUrl and delegates to ImageSliceService', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { url: 'https://cdn.example/node.png' },
          },
        ],
        edges: [],
      }
      const result = await svc.gridSliceImage({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        sourceUrl: 'https://cdn.example/explicit.png',
        cols: 2,
        rows: 2,
      })
      expect(sliceImage).toHaveBeenCalledWith({
        userId: 'u1',
        sourceUrl: 'https://cdn.example/explicit.png',
        cols: 2,
        rows: 2,
        sessionId: 's1',
      })
      expect(result.urls).toHaveLength(4)
    })

    it('gridSliceImage resolves node data.url when sourceUrl is omitted', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { url: 'https://cdn.example/node.png' },
          },
        ],
        edges: [],
      }
      await svc.gridSliceImage({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        cols: 3,
        rows: 3,
      })
      expect(sliceImage).toHaveBeenCalledWith({
        userId: 'u1',
        sourceUrl: 'https://cdn.example/node.png',
        cols: 3,
        rows: 3,
        sessionId: 's1',
      })
    })

    it('gridSliceImage rejects when neither sourceUrl nor resolvable node url', async () => {
      await expect(
        svc.gridSliceImage({ sessionId: 's1', userId: 'u1', cols: 2, rows: 2 }),
      ).rejects.toBeInstanceOf(BadRequestException)
      canvas = {
        nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
        edges: [],
      }
      await expect(
        svc.gridSliceImage({ sessionId: 's1', userId: 'u1', nodeId: 'img-1', cols: 2, rows: 2 }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(sliceImage).not.toHaveBeenCalled()
    })

    it('getImageEditCapabilities reports only inpaint when image has url', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { url: 'https://x/a.png' },
          },
        ],
        edges: [],
      }
      const caps = await svc.getImageEditCapabilities({ sessionId: 's1', nodeId: 'img-1' })
      expect(caps.canEdit).toBe(true)
      expect(caps.supportedModes).toEqual(['inpaint'])
    })

    it('getImageEditCapabilities is empty without url', async () => {
      canvas = {
        nodes: [{ id: 'img-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
        edges: [],
      }
      const caps = await svc.getImageEditCapabilities({ sessionId: 's1', nodeId: 'img-1' })
      expect(caps.canEdit).toBe(false)
      expect(caps.supportedModes).toEqual([])
    })

    it('getImageEditCapabilities rejects video and audio nodes even with a url', async () => {
      canvas = {
        nodes: [
          { id: 'vid-1', type: 'video', position: { x: 0, y: 0 }, data: { url: 'https://x/a.mp4' } },
          { id: 'aud-1', type: 'audio', position: { x: 0, y: 0 }, data: { url: 'https://x/a.mp3' } },
        ],
        edges: [],
      }
      const videoCaps = await svc.getImageEditCapabilities({ sessionId: 's1', nodeId: 'vid-1' })
      const audioCaps = await svc.getImageEditCapabilities({ sessionId: 's1', nodeId: 'aud-1' })
      expect(videoCaps.canEdit).toBe(false)
      expect(videoCaps.supportedModes).toEqual([])
      expect(audioCaps.canEdit).toBe(false)
      expect(audioCaps.supportedModes).toEqual([])
    })

    it('getImageEditCapabilities rejects retired mediaInput nodes (2026-10-19)', async () => {
      canvas = {
        nodes: [
          { id: 'media-1', type: 'mediaInput', position: { x: 0, y: 0 }, data: { url: 'https://x/a.png', mediaKind: 'image' } },
        ],
        edges: [],
      }
      const caps = await svc.getImageEditCapabilities({ sessionId: 's1', nodeId: 'media-1' })
      expect(caps.canEdit).toBe(false)
      expect(caps.supportedModes).toEqual([])
    })
  })

  describe('P2 layout harness', () => {
    beforeEach(() => {
      canvas = {
        nodes: [
          { id: 'img-1', type: 'image', position: { x: 100, y: 100 }, data: { title: 'A' } },
          { id: 'txt-1', type: 'text', position: { x: 420, y: 160 }, data: { title: 'B' } },
          { id: 'vid-1', type: 'video', position: { x: 760, y: 80 }, data: { title: 'C' } },
        ],
        edges: [],
      }
    })

    it('arrangeNodesGrid repositions selected nodes on canvas', async () => {
      await svc.arrangeNodesGrid({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: ['img-1', 'txt-1', 'vid-1'],
        gap: 20,
      })
      const img = canvas.nodes.find((n) => n.id === 'img-1')
      const txt = canvas.nodes.find((n) => n.id === 'txt-1')
      const vid = canvas.nodes.find((n) => n.id === 'vid-1')
      expect(img?.position).toEqual({ x: 100, y: 80 })
      expect(txt?.position.x).toBe(100 + 280 + 20)
      expect(vid?.position.y).toBeGreaterThan(img!.position.y)
    })

    it('moveNodes updates absolute coordinates', async () => {
      await svc.moveNodes({
        sessionId: 's1',
        userId: 'u1',
        items: [{ nodeId: 'img-1', x: 300, y: 400 }],
      })
      expect(canvas.nodes.find((n) => n.id === 'img-1')?.position).toEqual({ x: 300, y: 400 })
    })

    it('applyLayoutOps runs grid then move atomically', async () => {
      const result = await svc.applyLayoutOps({
        sessionId: 's1',
        userId: 'u1',
        ops: [
          { op: 'arrange_grid', nodeIds: ['img-1', 'txt-1'], gap: 20 },
          { op: 'move', items: [{ nodeId: 'vid-1', x: 900, y: 900 }] },
        ],
      })
      expect(result.results.map((r) => r.op)).toEqual(['arrange_grid', 'move'])
      expect(canvas.nodes.find((n) => n.id === 'vid-1')?.position).toEqual({ x: 900, y: 900 })
    })
  })

  describe('saveNodeToAssetLibrary', () => {
    it('delegates to PersistRemoteService and returns persisted url', async () => {
      canvas.nodes.push({
        id: 'img-1',
        type: 'image',
        position: { x: 0, y: 0 },
        data: { url: 'https://upstream.example/out.png', title: 'shot' },
      } as CanvasData['nodes'][number])
      persistRemote.mockResolvedValue({
        persistedUrl: 'https://cos.example/persisted.png',
        assetId: 'asset-1',
        storageTier: 'persisted',
      })

      const result = await svc.saveNodeToAssetLibrary({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        label: 'my shot',
      })

      expect(persistRemote).toHaveBeenCalledWith({
        userId: 'u1',
        url: 'https://upstream.example/out.png',
        kind: 'image',
        label: 'my shot',
        sessionId: 's1',
        sourceNodeId: 'img-1',
        replaceNodeUrl: false,
      })
      expect(result).toEqual({
        assetId: 'asset-1',
        url: 'https://cos.example/persisted.png',
        kind: 'image',
      })
    })

    it('surfaces 503 when storage adapter is unconfigured', async () => {
      canvas.nodes.push({
        id: 'img-1',
        type: 'image',
        position: { x: 0, y: 0 },
        data: { url: 'https://upstream.example/out.png' },
      } as CanvasData['nodes'][number])
      persistRemote.mockRejectedValue(new ServiceUnavailableException('对象存储未配置'))

      await expect(
        svc.saveNodeToAssetLibrary({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'img-1',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException)
    })

    it('rejects nodes without media url', async () => {
      canvas.nodes.push({
        id: 'img-1',
        type: 'image',
        position: { x: 0, y: 0 },
        data: {},
      } as CanvasData['nodes'][number])

      await expect(
        svc.saveNodeToAssetLibrary({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'img-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(persistRemote).not.toHaveBeenCalled()
    })
  })

  describe('exportMediaPackage', () => {
    it('returns empty canvasCommands nodeIds and exportMode full_package when nodeIds is empty', async () => {
      const result = await svc.exportMediaPackage({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: [],
      })
      expect(result.manifest.count).toBe(0)
      expect(result.manifest.items).toEqual([])
      expect(result.manifest.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
      expect(result.canvasCommands).toEqual([
        { type: 'export_pack', nodeIds: [], exportMode: 'full_package' },
      ])
    })

    it('scopes canvasCommands to graph node ids including nodes without url', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: '主图', url: 'https://cdn.example/img.png' },
          },
          {
            id: 'img-no-url',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: '无URL' },
          },
          {
            id: 'prompt-1',
            type: 'prompt',
            position: { x: 10, y: 10 },
            data: { title: '提示词', text: 'hello' },
          },
          {
            id: 'other-1',
            type: 'image',
            position: { x: 20, y: 20 },
            data: { title: '未选中', url: 'https://cdn.example/other.png' },
          },
        ],
        edges: [],
      }
      const result = await svc.exportMediaPackage({
        sessionId: 's1',
        userId: 'u1',
        nodeIds: ['img-1', 'img-no-url', 'prompt-1', 'missing-id'],
      })
      expect(result.manifest.count).toBe(1)
      expect(result.manifest.items).toHaveLength(1)
      expect(result.manifest.items[0]).toMatchObject({
        nodeId: 'img-1',
        url: 'https://cdn.example/img.png',
        fileName: '主图.png',
      })
      expect(result.manifest.items[0].downloadPath).toMatch(/^\/api\/media\/stream-download\?/)
      expect(result.manifest.items[0].downloadPath).toContain('sessionId=s1')
      expect(result.canvasCommands).toEqual([
        {
          type: 'export_pack',
          nodeIds: ['img-1', 'img-no-url', 'prompt-1'],
          exportMode: 'full_package',
        },
      ])
    })
  })

  describe('importWorkflow', () => {
    const minimalWorkflow = {
      format: 'lnkpi.workflow',
      version: '1.0.0',
      exportedAt: '2026-09-12T01:00:00.000Z',
      mode: 'full',
      exportMode: 'lightweight',
      graph: {
        nodes: [
          {
            id: 'prompt-golden-1',
            type: 'prompt',
            position: { x: 80, y: 120 },
            data: {
              title: 'Scene prompt',
              prompt: 'A serene mountain lake at dawn, cinematic lighting',
            },
            mediaRole: 'none',
          },
          {
            id: 'image-golden-1',
            type: 'image',
            position: { x: 400, y: 120 },
            data: {
              title: 'Hero frame',
              prompt: 'A serene mountain lake at dawn, cinematic lighting',
              url: 'https://cdn.example.com/workflows/golden-lake.png',
              generationRecordId: 'gen-golden-001',
            },
            mediaRole: 'generated',
          },
        ],
        edges: [
          {
            id: 'edge-golden-1',
            source: 'prompt-golden-1',
            target: 'image-golden-1',
          },
        ],
      },
      mediaIndex: [
        {
          nodeId: 'image-golden-1',
          kind: 'image',
          fileName: 'golden-lake.png',
          url: 'https://cdn.example.com/workflows/golden-lake.png',
        },
      ],
    }

    it('merges a minimal inline workflow with remapped ids and focus_nodes', async () => {
      persistRemote.mockResolvedValue({
        persistedUrl: 'https://cos.example/golden-lake.png',
        assetId: 'asset-wf-1',
        storageTier: 'persisted',
      })

      const result = await svc.importWorkflow({
        sessionId: 's1',
        userId: 'u1',
        workflow: minimalWorkflow,
      })

      expect(canvas.nodes).toHaveLength(2)
      expect(canvas.edges).toHaveLength(1)
      expect(result.addedNodeIds).toHaveLength(2)
      expect(result.addedNodeIds).not.toContain('prompt-golden-1')
      expect(result.addedNodeIds).not.toContain('image-golden-1')
      expect(result.idMap['prompt-golden-1']).toBeTruthy()
      expect(result.idMap['prompt-golden-1']).not.toBe('prompt-golden-1')
      expect(result.idMap['image-golden-1']).toBeTruthy()
      expect(result.idMap['image-golden-1']).not.toBe('image-golden-1')
      expect(canvas.nodes.map((n) => n.id).sort()).toEqual([...result.addedNodeIds].sort())
      expect(canvas.edges[0].source).toBe(result.idMap['prompt-golden-1'])
      expect(canvas.edges[0].target).toBe(result.idMap['image-golden-1'])
      expect(result.actions.filter((a) => a.type === 'add_node')).toHaveLength(2)
      expect(result.actions.filter((a) => a.type === 'add_edge')).toHaveLength(1)
      expect(result.canvasCommands).toEqual([
        { type: 'focus_nodes', nodeIds: result.addedNodeIds },
      ])
      expect(userWorkflowRecipeCreate).not.toHaveBeenCalled()
    })

    it('rejects invalid workflow and leaves canvas unchanged', async () => {
      canvas = {
        nodes: [
          {
            id: 'seed-keep',
            type: 'prompt',
            position: { x: 10, y: 10 },
            data: { title: 'keep' },
          },
        ],
        edges: [],
      }

      await expect(
        svc.importWorkflow({
          sessionId: 's1',
          userId: 'u1',
          workflow: { format: 'nope' },
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(sessionUpdate).not.toHaveBeenCalled()
      expect(canvas.nodes).toHaveLength(1)
      expect(canvas.nodes[0].id).toBe('seed-keep')
    })

    it('places imported roots so union bboxes do not overlap with margin', async () => {
      canvas = {
        nodes: [
          {
            id: 'seed-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: 'seed' },
          },
        ],
        edges: [],
      }

      const overlapWorkflow = {
        ...minimalWorkflow,
        graph: {
          nodes: [
            {
              id: 'prompt-overlap-1',
              type: 'prompt',
              position: { x: 0, y: 0 },
              data: { title: 'Imported', prompt: 'hello' },
              mediaRole: 'none',
            },
          ],
          edges: [],
        },
        mediaIndex: [],
      }

      const result = await svc.importWorkflow({
        sessionId: 's1',
        userId: 'u1',
        workflow: overlapWorkflow,
      })

      const seed = canvas.nodes.find((n) => n.id === 'seed-1')
      const imported = canvas.nodes.filter((n) => n.id !== 'seed-1')
      expect(seed).toBeTruthy()
      expect(imported).toHaveLength(1)
      expect(result.addedNodeIds).toEqual([imported[0].id])
      const seedBBox = unionNodeBBox([seed!])
      const importedBBox = unionNodeBBox(imported)
      expect(seedBBox).toBeTruthy()
      expect(importedBBox).toBeTruthy()
      expect(rectsOverlap(seedBBox!, importedBBox!, IMPORT_PLACE_MARGIN)).toBe(false)
    })

    it('keeps original url and still merges when persistRemote rejects', async () => {
      persistRemote.mockRejectedValue(new Error('persist failed'))

      const result = await svc.importWorkflow({
        sessionId: 's1',
        userId: 'u1',
        workflow: minimalWorkflow,
      })

      expect(canvas.nodes).toHaveLength(2)
      expect(canvas.edges).toHaveLength(1)
      const imageNode = canvas.nodes.find((n) => n.type === 'image')
      expect(imageNode?.data.url).toBe('https://cdn.example.com/workflows/golden-lake.png')
      expect(result.mediaFail).toBeGreaterThanOrEqual(1)
      expect(result.addedNodeIds).toHaveLength(2)
    })

    it('persists source url from localRefs when data.url is missing', async () => {
      persistRemote.mockImplementation(async ({ url }: { url: string }) => ({
        persistedUrl: url,
      }))

      const localRefsOnlyWorkflow = {
        format: 'lnkpi.workflow',
        version: '1.0.0',
        exportedAt: '2026-09-17T01:00:00.000Z',
        mode: 'full',
        exportMode: 'lightweight',
        graph: {
          nodes: [
            {
              id: 'image-src-1',
              type: 'image',
              position: { x: 0, y: 0 },
              data: {
                localRefs: [
                  {
                    id: 'a',
                    mediaType: 'image',
                    sourceKind: 'upload',
                    label: 'I1',
                    url: 'https://cdn.example/i1.png',
                  },
                ],
              },
              mediaRole: 'uploaded',
            },
          ],
          edges: [],
        },
        mediaIndex: [],
      }

      const result = await svc.importWorkflow({
        sessionId: 's1',
        userId: 'u1',
        workflow: localRefsOnlyWorkflow,
      })

      expect(persistRemote).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://cdn.example/i1.png', kind: 'image' }),
      )
      expect(result.mediaOk).toBe(1)
      expect(canvas.nodes).toHaveLength(1)
      const node = canvas.nodes[0]
      expect(node.data.url).toBe('https://cdn.example/i1.png')
      expect(node.data.localRefs).toEqual([
        {
          id: 'a',
          mediaType: 'image',
          sourceKind: 'upload',
          label: 'I1',
          url: 'https://cdn.example/i1.png',
        },
      ])
    })

    describe('default along-edges layout', () => {
      const stackedChainWorkflow = {
        format: 'lnkpi.workflow',
        version: '1.0.0',
        exportedAt: '2026-09-16T01:00:00.000Z',
        mode: 'full',
        exportMode: 'lightweight',
        graph: {
          nodes: [
            {
              id: 'prompt-stack-1',
              type: 'prompt',
              position: { x: 0, y: 0 },
              data: { title: 'A', prompt: 'a' },
              mediaRole: 'none',
            },
            {
              id: 'image-stack-1',
              type: 'image',
              position: { x: 0, y: 80 },
              data: { title: 'B', prompt: 'b' },
              mediaRole: 'none',
            },
          ],
          edges: [
            {
              id: 'edge-stack-1',
              source: 'prompt-stack-1',
              target: 'image-stack-1',
            },
          ],
        },
        mediaIndex: [],
      }

      it('arranges added chain left-to-right and keeps seed fixed', async () => {
        canvas = {
          nodes: [
            {
              id: 'seed-keep',
              type: 'text',
              position: { x: 12, y: 34 },
              data: { title: 'seed' },
            },
          ],
          edges: [],
        }

        const result = await svc.importWorkflow({
          sessionId: 's1',
          userId: 'u1',
          workflow: stackedChainWorkflow,
        })

        const seed = canvas.nodes.find((n) => n.id === 'seed-keep')
        expect(seed?.position).toEqual({ x: 12, y: 34 })

        const promptId = result.idMap['prompt-stack-1']
        const imageId = result.idMap['image-stack-1']
        expect(promptId && imageId).toBeTruthy()
        const prompt = canvas.nodes.find((n) => n.id === promptId)!
        const image = canvas.nodes.find((n) => n.id === imageId)!
        // stacked import becomes left→right columns (gap = maxColWidth + 40)
        expect(prompt.position.x).toBeLessThan(image.position.x)
        expect(image.position.x - prompt.position.x).toBe(280 + 40)
        // no longer stacked on same x
        expect(prompt.position.x).not.toBe(image.position.x)

        const addActions = result.actions.filter((a) => a.type === 'add_node')
        const byId = Object.fromEntries(
          addActions.map((a) => [a.payload.id, a.payload.position]),
        )
        expect(byId[promptId!]).toEqual(prompt.position)
        expect(byId[imageId!]).toEqual(image.position)
      })

      it('skips along-edges when arrangeAlongEdges is false', async () => {
        const result = await svc.importWorkflow({
          sessionId: 's1',
          userId: 'u1',
          workflow: stackedChainWorkflow,
          arrangeAlongEdges: false,
        })

        const promptId = result.idMap['prompt-stack-1']
        const imageId = result.idMap['image-stack-1']
        const prompt = canvas.nodes.find((n) => n.id === promptId)!
        const image = canvas.nodes.find((n) => n.id === imageId)!
        expect(prompt.position.x).toBe(image.position.x)
        expect(image.position.y - prompt.position.y).toBe(80)
      })
    })
  })

  describe('Phase 2b upsertMediaNode + proposeGeneration', () => {
    it('upsertMediaNode creates image node and returns nodeId + add_node', async () => {
      const result = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'image',
        prompt: '蓝色天空产品主图',
        title: '产品主图',
      })
      expect(result.nodeId).toBeTruthy()
      expect(result.actions.some((a) => a.type === 'add_node')).toBe(true)
      expect(canvas.nodes).toHaveLength(1)
      expect(canvas.nodes[0].type).toBe('image')
      expect(canvas.nodes[0].id).toBe(result.nodeId)
      expect(canvas.nodes[0].data.prompt).toBe('蓝色天空产品主图')
      expect(canvas.nodes[0].data.title).toBe('产品主图')
      expect(canvas.nodes[0].data.status).toBe('draft')
    })

    it('upsertMediaNode updates existing media node prompt', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '旧标题',
              prompt: 'old prompt',
              status: 'draft',
              imageModel: 'platform::user-default-image',
            },
          },
        ],
        edges: [],
      }
      const result = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'image',
        nodeId: 'img-1',
        prompt: 'new prompt',
        title: '新标题',
      })
      expect(result.nodeId).toBe('img-1')
      expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
      expect(canvas.nodes).toHaveLength(1)
      expect(canvas.nodes[0].data.prompt).toBe('new prompt')
      expect(canvas.nodes[0].data.title).toBe('新标题')
    })

    it('proposeGeneration sets pending_confirm without calling generate*', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '产品主图',
              prompt: '蓝色天空产品主图',
              status: 'draft',
              imageModel: 'platform::user-default-image',
              imageAspect: '9:16',
            },
          },
        ],
        edges: [],
      }
      const orchStart = vi.spyOn(
        (svc as unknown as { videoOrchestrator: { start: (...args: unknown[]) => unknown } }).videoOrchestrator,
        'start',
      )

      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
      })

      expect(result.nodeId).toBe('img-1')
      expect(result.status).toBe('pending_confirm')
      expect(result.summary).toMatchObject({
        type: 'image',
        promptPreview: expect.stringContaining('蓝色天空'),
        title: '产品主图',
        imageModel: 'platform::user-default-image',
      })
      expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
      expect(canvas.nodes[0].data.status).toBe('pending_confirm')
      expect(generateImage).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
      expect(orchStart).not.toHaveBeenCalled()
    })

    // ── propose 内联参数（2026-11-03 民谣音乐事故：design 类 scripts 无处安放）────────
    it('proposeGeneration audio 内联参数落节点 data（scripts/roles/instruction/kind）', async () => {
      canvas = {
        nodes: [
          {
            id: 'audio-1',
            type: 'audio',
            position: { x: 0, y: 0 },
            data: {
              title: '民谣音乐',
              prompt: '民谣风格音乐，人声演唱',
              status: 'draft',
              audioModel: 'platform::stepaudio-3-gen-preview',
            },
          },
        ],
        edges: [],
      }

      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'audio-1',
        params: {
          kind: 'design',
          roles: [{ role: '旁白', voice: 'warm_male' }],
          scripts: [
            { text: '[主歌1] 清晨的雾 散在远山' },
            { role: '旁白', text: '[副歌] 风吹过麦田' },
          ],
          instruction: '温暖质朴，节奏舒缓',
        },
      })

      expect(result.status).toBe('pending_confirm')
      const d = canvas.nodes[0].data
      expect(d.status).toBe('pending_confirm')
      expect(d.audioKind).toBe('design')
      expect(d.audioRoles).toEqual([{ role: '旁白', voice: 'warm_male' }])
      expect(d.audioScripts).toEqual([
        { text: '[主歌1] 清晨的雾 散在远山' },
        { role: '旁白', text: '[副歌] 风吹过麦田' },
      ])
      expect(d.audioInstruction).toBe('温暖质朴，节奏舒缓')
      expect(
        (result as { summary: { audioInline?: Record<string, unknown> } }).summary.audioInline,
      ).toMatchObject({ kind: 'design', scriptsSegments: 2 })
      // 与 status/proposalEpoch 同一条 update_node（服务端合规写者，一次落盘）
      const update = result.actions.find((a) => a.type === 'update_node')
      expect(update).toBeDefined()
      expect((update!.payload as { data: Record<string, unknown> }).data.audioScripts).toBeDefined()
    })

    it('proposeGeneration music 内联参数落节点 data（caption/lyrics/instrumental）', async () => {
      canvas = {
        nodes: [
          {
            id: 'audio-2',
            type: 'audio',
            position: { x: 0, y: 0 },
            data: {
              title: 'BGM',
              prompt: '悬疑氛围配乐',
              status: 'draft',
              audioModel: 'platform::stepaudio-3-music-preview',
            },
          },
        ],
        edges: [],
      }

      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'audio-2',
        params: { kind: 'music', caption: '悬疑氛围', lyrics: '当月光洒满我的心房', instrumental: false },
      })

      expect(result.status).toBe('pending_confirm')
      const d = canvas.nodes[0].data
      expect(d.audioKind).toBe('music')
      expect(d.audioCaption).toBe('悬疑氛围')
      expect(d.audioLyrics).toBe('当月光洒满我的心房')
      expect(d.audioInstrumental).toBe(false)
    })

    it('🔴 kind 与节点模型分类不一致 → propose 即 400（R12 前置，确认卡弹出前早失败）', async () => {
      canvas = {
        nodes: [
          {
            id: 'audio-3',
            type: 'audio',
            position: { x: 0, y: 0 },
            data: {
              title: '配音',
              prompt: '一段配音',
              status: 'draft',
              audioModel: 'platform::minimax-speech-2.8-hd',
            },
          },
        ],
        edges: [],
      }

      await expect(
        svc.proposeGeneration({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'audio-3',
          params: { kind: 'design', scripts: [{ text: '台词' }] },
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      // 校验失败不得做状态转移
      expect(canvas.nodes[0].data.status).toBe('draft')
    })

    it('🔴 非 audio 节点带内联参数 → 400 显式拒绝（不静默忽略）', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-9',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: '主图', prompt: '蓝天', status: 'draft', imageModel: 'platform::user-default-image' },
          },
        ],
        edges: [],
      }

      await expect(
        svc.proposeGeneration({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'img-9',
          params: { kind: 'design', scripts: [{ text: 'x' }] },
        }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(canvas.nodes[0].data.status).toBe('draft')
    })

    it('proposeGeneration rejects empty prompt without pending or generate*', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '仅有标题',
              prompt: '   ',
              status: 'draft',
              imageModel: 'platform::user-default-image',
            },
          },
        ],
        edges: [],
      }
      const orchStart = vi.spyOn(
        (svc as unknown as { videoOrchestrator: { start: (...args: unknown[]) => unknown } }).videoOrchestrator,
        'start',
      )

      await expect(
        svc.proposeGeneration({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'img-1',
        }),
      ).rejects.toBeInstanceOf(BadRequestException)

      expect(canvas.nodes[0].data.status).toBe('draft')
      expect(sessionUpdate).not.toHaveBeenCalled()
      expect(generateImage).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
      expect(orchStart).not.toHaveBeenCalled()
    })

    it('RB-D5 门禁：sidebarImageCount>0 且 localRefs 空 → missing_refs，不做状态转移', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: '产品主图', prompt: '蓝色天空产品主图', status: 'draft', imageModel: 'platform::user-default-image' },
          },
        ],
        edges: [],
      }
      const orchStart = vi.spyOn(
        (svc as unknown as { videoOrchestrator: { start: (...args: unknown[]) => unknown } }).videoOrchestrator,
        'start',
      )

      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        sidebarImageCount: 2,
      })

      expect(result).toMatchObject({ confirmed: false, reason: 'missing_refs' })
      expect((result as { message?: string }).message).toContain('apply_sidebar_attachments')
      // 不做状态转移：节点停 draft、无会话持久化写、零生成调用
      expect(canvas.nodes[0].data.status).toBe('draft')
      expect(sessionUpdate).not.toHaveBeenCalled()
      expect(generateImage).not.toHaveBeenCalled()
      expect(generateVideo).not.toHaveBeenCalled()
      expect(orchStart).not.toHaveBeenCalled()
    })

    it('RB-D5 放行：localRefs 非空 → pending_confirm（正常状态转移）', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '产品主图',
              prompt: '蓝色天空产品主图',
              status: 'draft',
              imageModel: 'platform::user-default-image',
              localRefs: [{ id: 'a1', mediaType: 'image', sourceKind: 'upload', label: 'a.png', url: 'https://x/a.png' }],
            },
          },
        ],
        edges: [],
      }
      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        sidebarImageCount: 1,
      })
      expect(result.nodeId).toBe('img-1')
      expect(result.status).toBe('pending_confirm')
      expect(canvas.nodes[0].data.status).toBe('pending_confirm')
    })

    it('RB-D5 出口：sidebarImageCount=0 与字段缺省 → 旧行为逐字节（pending_confirm）', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { title: '产品主图', prompt: '蓝色天空产品主图', status: 'draft' },
          },
        ],
        edges: [],
      }
      const withZero = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        sidebarImageCount: 0,
      })
      expect(withZero.status).toBe('pending_confirm')

      canvas.nodes[0].data.status = 'draft'
      const withoutField = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-1' })
      expect(withoutField.status).toBe('pending_confirm')
    })

    it('RB-D5 限界（Ruling 2）：text 节点不受门禁', async () => {
      canvas = {
        nodes: [
          { id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { title: 't', prompt: 'p', status: 'draft' } },
        ],
        edges: [],
      }
      const result = await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'text-1',
        sidebarImageCount: 3,
      })
      // P1-D（spec 2026-11-02-p1d-approval-tiering-design）：text 是 v1 唯一 auto 介质，
      // 「不受门禁」的形态从 pending_confirm 变为 auto 直达 generating——门禁检查本身
      // 只对 image/video 生效，text 连门禁都不进，随后走 auto 分支（epoch+1 → start-text）。
      expect(result.status).toBe('generating')
      expect((result as { autoApproved?: boolean }).autoApproved).toBe(true)
    })
  })

  // Phase 2c.1 C3: clearProposeGeneration cancels pending without generating
  describe('Phase 2c.1 C3: clearProposeGeneration', () => {
    type ClearProposeFn = (input: {
      sessionId: string
      userId: string
      nodeId: string
    }) => Promise<{
      nodeId: string
      status: 'draft'
      actions: Array<{ type: string }>
    }>

    function clearProposeGeneration(): ClearProposeFn {
      const fn = (svc as unknown as { clearProposeGeneration?: ClearProposeFn }).clearProposeGeneration
      expect(typeof fn).toBe('function')
      if (typeof fn !== 'function') {
        throw new Error('clearProposeGeneration is not implemented yet')
      }
      return fn.bind(svc)
    }

    it('propose then clear → draft; generateImage not called', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '产品主图',
              prompt: '蓝色天空产品主图',
              status: 'draft',
              imageModel: 'platform::user-default-image',
            },
          },
        ],
        edges: [],
      }

      await svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
      })
      expect(canvas.nodes[0].data.status).toBe('pending_confirm')

      const result = await clearProposeGeneration()({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
      })

      expect(result.nodeId).toBe('img-1')
      expect(result.status).toBe('draft')
      expect(result.actions.some((a) => a.type === 'update_node')).toBe(true)
      expect(canvas.nodes[0].data.status).toBe('draft')
      expect(generateImage).not.toHaveBeenCalled()
    })

    it('clear missing node → NotFound', async () => {
      canvas = emptyCanvas()

      await expect(
        clearProposeGeneration()({
          sessionId: 's1',
          userId: 'u1',
          nodeId: 'missing-node',
        }),
      ).rejects.toBeInstanceOf(NotFoundException)

      expect(generateImage).not.toHaveBeenCalled()
    })

    it('clear non-pending → idempotent draft OK', async () => {
      canvas = {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: {
              title: '已是草稿',
              prompt: 'prompt',
              status: 'draft',
              imageModel: 'platform::user-default-image',
            },
          },
        ],
        edges: [],
      }

      const result = await clearProposeGeneration()({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
      })

      expect(result.nodeId).toBe('img-1')
      expect(result.status).toBe('draft')
      expect(canvas.nodes[0].data.status).toBe('draft')
      expect(generateImage).not.toHaveBeenCalled()
    })
  })

  describe('updateNode（spec S2）', () => {
    it('改标题：生成 update_node action 并落库', async () => {
      canvas = { nodes: [{ id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: { title: '旧名' } }], edges: [] }
      const out = await svc.updateNode({ sessionId: 's1', userId: 'u1', nodeId: 'i1', patch: { title: '茶馆主视觉' } })
      expect(out.actions).toEqual([{ type: 'update_node', payload: { id: 'i1', data: { title: '茶馆主视觉' } } }])
      expect(canvas.nodes[0].data.title).toBe('茶馆主视觉')
    })

    it('换芯片：BYOK 渠道 ref 通过清单校验', async () => {
      canvas = { nodes: [{ id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] }
      const out = await svc.updateNode({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'i1',
        patch: { imageModel: 'ch_byok_1::custom-image' },
      })
      expect(canvas.nodes[0].data.imageModel).toBe('ch_byok_1::custom-image')
      expect(out.nodeId).toBe('i1')
    })

    it('裸名（目录内）也被归一成 platform:: ref 后落库', async () => {
      canvas = { nodes: [{ id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] }
      await svc.updateNode({ sessionId: 's1', userId: 'u1', nodeId: 'i1', patch: { imageModel: 'seedream-5.0-pro' } })
      // 裸名 seedream-5.0-pro 归一为 platform::seedream-5.0-pro，在清单内 → 通过
      expect(canvas.nodes[0].data.imageModel).toBe('platform::seedream-5.0-pro')
    })

    it('Review Focus 1：nodeId 不存在 → NotFoundException', async () => {
      canvas = emptyCanvas()
      await expect(
        svc.updateNode({ sessionId: 's1', userId: 'u1', nodeId: 'nope', patch: { title: 'x' } }),
      ).rejects.toBeInstanceOf(NotFoundException)
    })

    it('Review Focus 1：跨账号 → ForbiddenException', async () => {
      canvas = emptyCanvas()
      await expect(
        svc.updateNode({ sessionId: 's1', userId: 'other', nodeId: 'i1', patch: { title: 'x' } }),
      ).rejects.toBeInstanceOf(ForbiddenException)
    })

    it('非法 patch → BadRequestException 且附合法清单', async () => {
      canvas = { nodes: [{ id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] }
      await expect(
        svc.updateNode({ sessionId: 's1', userId: 'u1', nodeId: 'i1', patch: { status: 'completed' } }),
      ).rejects.toBeInstanceOf(BadRequestException)
    })

    it('清单外的模型 ref → BadRequestException（不落库）', async () => {
      canvas = { nodes: [{ id: 'i1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] }
      await expect(
        svc.updateNode({ sessionId: 's1', userId: 'u1', nodeId: 'i1', patch: { imageModel: 'platform::not-in-list' } }),
      ).rejects.toBeInstanceOf(BadRequestException)
      expect(canvas.nodes[0].data.imageModel).toBeUndefined()
    })
  })

  describe('listNodeModelOptions（spec S3）', () => {
    it('按模态列出 ref + 来源（platform / user）', async () => {
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      expect(out.modalities.image).toEqual([
        { ref: 'platform::seedream-5.0-pro', model: 'seedream-5.0-pro', channelId: 'platform', channelName: '平台', source: 'platform' },
        { ref: 'ch_byok_1::custom-image', model: 'custom-image', channelId: 'ch_byok_1', channelName: '我的渠道', source: 'user' },
      ])
      expect(out.modalities.video).toEqual([
        {
          ref: 'platform::agnes-video-v2.0', model: 'agnes-video-v2.0', channelId: 'platform', channelName: '平台', source: 'platform',
          duration: { min: 5, max: 15 },
        },
      ])
    })

    it('video 条目带 duration 能力区间（agent 写镜头表前据此校验，杜绝 15s 写进 12s 模型）', async () => {
      providerBootstrap.mockResolvedValue({
        platformChannel: { id: 'platform', name: '平台', models: [] },
        channels: [],
        preferences: {
          selectableImageModels: [],
          selectableVideoModels: ['platform::agnes-video-2.5-flash', 'platform::seedance-2.0'],
          selectableTextModels: [],
          selectableAudioModels: [],
        },
      })
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      const flash = out.modalities.video.find((m) => m.model === 'agnes-video-2.5-flash')
      const seedance = out.modalities.video.find((m) => m.model === 'seedance-2.0')
      expect(flash?.duration).toEqual({ min: 4, max: 12 })
      expect(seedance?.duration).toEqual({ min: 4, max: 15 })
      // 非 video 模态不带 duration 字段
      expect(out.modalities.text.every((m) => !('duration' in m))).toBe(true)
    })

    it('Review Focus 5：无 BYOK 渠道时仍返回平台目录（不空不抛）', async () => {
      providerBootstrap.mockResolvedValue({
        platformChannel: { id: 'platform', name: '平台', models: [] },
        channels: [],
        preferences: {
          selectableImageModels: ['platform::seedream-5.0-pro'],
          selectableVideoModels: [],
          selectableTextModels: [],
          selectableAudioModels: [],
        },
      })
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      expect(out.modalities.image).toHaveLength(1)
      expect(out.modalities.video).toEqual([])
    })

    it('Review Focus 1：缺 userId → BadRequestException（fail-closed，不打 provider）', async () => {
      await expect(svc.listNodeModelOptions({ userId: '' })).rejects.toBeInstanceOf(BadRequestException)
      expect(providerBootstrap).not.toHaveBeenCalled()
    })

    it('list_model_options 的 audio 条目带 audioKind（agent 才能自主选分类）', async () => {
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      const audio = out.modalities.audio
      const music = audio.find((m) => m.model === 'stepaudio-3-music-preview')
      expect(music?.audioKind).toBe('music')
      const voice = audio.find((m) => m.model === 'minimax-speech-2.8-hd')
      expect(voice?.audioKind).toBe('voice')
    })

    it('非 audio 模态不带 audioKind 字段', async () => {
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      expect(out.modalities.image.every((m) => !('audioKind' in m))).toBe(true)
    })

    // B2 S2-1e：audioKind 派生走 DB 目录缓存——admin 新增的 music 模型不在常量目录，
    // 旧实现（常量 getModelEntry）会误判 voice，agent 拿到错误分类就无法自主选对。
    it('audioKind 派生走 DB 目录缓存（DB-only music 模型不再误判 voice）', async () => {
      const dbOnlyMusic: StudioModelEntry = {
        modelKey: 'stepmusic-db-only',
        displayName: 'DB 新增音乐模型',
        gatewayModelId: 'stepmusic-db-only-gw',
        modality: 'audio',
        audioKind: 'music',
        providerBinding: 'gateway-openai-compat',
        params: { model: 'native' },
      }
      currentCatalogEntries.mockImplementation(() => [...STUDIO_MODEL_CATALOG, dbOnlyMusic])
      providerBootstrap.mockResolvedValue({
        platformChannel: { id: 'platform', name: '平台', models: [] },
        channels: [],
        preferences: {
          selectableImageModels: [],
          selectableVideoModels: [],
          selectableTextModels: [],
          selectableAudioModels: ['platform::stepmusic-db-only'],
        },
      })

      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      expect(out.modalities.audio).toEqual([
        {
          ref: 'platform::stepmusic-db-only',
          model: 'stepmusic-db-only',
          channelId: 'platform',
          channelName: '平台',
          source: 'platform',
          audioKind: 'music',
        },
      ])
    })

    it('audioKind 派生缺省回落种子常量（常量目录模型行为不变）', async () => {
      const out = await svc.listNodeModelOptions({ userId: 'u1' })
      const music = out.modalities.audio.find((m) => m.model === 'stepaudio-3-music-preview')
      expect(music?.audioKind).toBe('music')
    })
  })

  describe('getNode 上下游（spec §5.5 / S7）', () => {
    beforeEach(() => {
      canvas = {
        nodes: [
          { id: 'p1', type: 'prompt', position: { x: 0, y: 0 }, data: { title: '文案' } },
          { id: 'i1', type: 'image', position: { x: 1, y: 0 }, data: { title: '主图' } },
        ],
        edges: [{ id: 'e1', source: 'p1', target: 'i1' }],
      }
    })

    it('返回 upstream/downstream 三元组，且保留节点原有字段', async () => {
      const node = await svc.getNode({ sessionId: 's1', nodeId: 'i1' })
      expect(node.upstream).toEqual([{ id: 'p1', type: 'prompt', title: '文案' }])
      expect(node.downstream).toEqual([])
      expect(node.id).toBe('i1')
      expect(node.position).toEqual({ x: 1, y: 0 })
    })

    it('Review Focus 3：空画布下 get_node 抛 NotFound（不是崩）', async () => {
      canvas = emptyCanvas()
      await expect(svc.getNode({ sessionId: 's1', nodeId: 'nope' })).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('getCanvasLayout 返回 edges（spec §5.5 / 目标 3）', () => {
    it('edges 为 {id,source,target} 三元组；空画布回空数组', async () => {
      canvas = {
        nodes: [{ id: 'p1', type: 'prompt', position: { x: 0, y: 0 }, data: {} }],
        edges: [{ id: 'e1', source: 'p1', target: 'i1' }],
      }
      const layout = await svc.getCanvasLayout({ sessionId: 's1' })
      expect(layout.edges).toEqual([{ id: 'e1', source: 'p1', target: 'i1' }])

      canvas = emptyCanvas()
      const empty = await svc.getCanvasLayout({ sessionId: 's1' })
      expect(empty.edges).toEqual([])
      expect(empty.nodes).toEqual([])
    })

    it('edges 只回三元组（不泄漏边上的其它字段）', async () => {
      canvas = {
        nodes: [
          { id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} },
          { id: 'b', type: 'video', position: { x: 1, y: 0 }, data: {} },
        ],
        edges: [{ id: 'e1', source: 'a', target: 'b', animated: true, style: { stroke: 'red' } } as never],
      }
      const layout = await svc.getCanvasLayout({ sessionId: 's1' })
      expect(Object.keys(layout.edges[0]).sort()).toEqual(['id', 'source', 'target'])
    })
  })

  describe('removeEdges 归属与幂等（spec S8 / Review Focus 2）', () => {
    beforeEach(() => {
      canvas = {
        nodes: [
          { id: 'p1', type: 'prompt', position: { x: 0, y: 0 }, data: {} },
          { id: 'i1', type: 'image', position: { x: 1, y: 0 }, data: {} },
        ],
        edges: [{ id: 'e1', source: 'p1', target: 'i1' }],
      }
    })

    it('带 userId 时校验归属 → 跨账号 Forbidden', async () => {
      await expect(
        svc.removeEdges({ sessionId: 's1', userId: 'other', edgeIds: ['e1'] }),
      ).rejects.toBeInstanceOf(ForbiddenException)
    })

    it('不存在的 edgeId 被跳过（幂等成功，不报错、不落库）', async () => {
      const out = await svc.removeEdges({ sessionId: 's1', userId: 'u1', edgeIds: ['nope'] })
      expect(out.actions).toEqual([])
      expect(canvas.edges).toHaveLength(1)
    })

    it('删除命中边并回 remove_edge action', async () => {
      const out = await svc.removeEdges({ sessionId: 's1', userId: 'u1', edgeIds: ['e1'] })
      expect(out.actions).toEqual([{ type: 'remove_edge', payload: { id: 'e1' } }])
      expect(canvas.edges).toEqual([])
    })

    it('未传 userId 时保持旧行为（向后兼容既有调用）', async () => {
      const out = await svc.removeEdges({ sessionId: 's1', edgeIds: ['e1'] })
      expect(out.actions).toHaveLength(1)
    })

  describe('getCanvasSummary 焦点过滤（审计 P0-①：换话题污染）', () => {
  const mkNode = (id: string, title: string) =>
    ({ id, type: 'prompt', position: { x: 0, y: 0 }, data: { title, status: 'draft' } }) as never

  const bigCanvas = () => {
    const nodes = Array.from({ length: 32 }, (_, i) => mkNode(`n-${i}`, `节点${i}`))
    return { nodes, edges: [{ id: 'e1', source: 'n-0', target: 'n-1' }] } as never
  }

  it('小画布（≤30 节点）+ 有焦点 → 全量返回（fail-open，不丢信息）', async () => {
    canvas = { nodes: [mkNode('a', 'A'), mkNode('b', 'B')], edges: [] } as never
    const summary = await svc.getCanvasSummary({ sessionId: 's1', focusNodeId: 'a' })
    expect(summary.nodes.map((n) => n.id)).toEqual(['a', 'b'])
    expect(summary.omittedCount).toBeUndefined()
  })

  it('大画布 + 焦点存在 → 焦点 + 1 跳邻居 + omittedCount', async () => {
    canvas = bigCanvas()
    const summary = await svc.getCanvasSummary({ sessionId: 's1', focusNodeId: 'n-0' })
    const ids = summary.nodes.map((n) => n.id)
    expect(ids).toContain('n-0')
    expect(ids).toContain('n-1') // 下游邻居（e1: n-0→n-1）
    expect(ids).not.toContain('n-5')
    expect(summary.omittedCount).toBe(32 - 2)
    expect(summary.focusNodeId).toBe('n-0')
  })

  it('大画布 + 焦点不存在 → 全量回退（fail-open）', async () => {
    canvas = bigCanvas()
    const summary = await svc.getCanvasSummary({ sessionId: 's1', focusNodeId: 'nope' })
    expect(summary.nodes.length).toBe(32)
    expect(summary.omittedCount).toBeUndefined()
  })

  it('无 focusNodeId → 现状行为（controller 内部端点路径不变）', async () => {
    canvas = bigCanvas()
    const summary = await svc.getCanvasSummary({ sessionId: 's1' })
    expect(summary.nodes.length).toBe(32)
  })

  // ---- used 回读透传（spec 2026-10-12 §2.2 数据源拍板 A）----

  it('runImageGeneration 回传 used（实际 model/aspectRatio/resolution/count）', async () => {
    canvas = {
      nodes: [
        {
          id: 'img-used',
          type: 'image',
          position: { x: 0, y: 0 },
          data: {
            prompt: '白底图',
            status: 'draft',
            imageModel: 'platform::agnes-image',
            imageAspect: '16:9',
            imageResolution: '1K',
            imageCount: 2,
          },
        },
      ],
      edges: [],
    }
    const result = await svc.runImageGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'img-used' })
    expect(result.used).toBeDefined()
    expect(result.used?.model).toBe('platform::agnes-image')
    expect(result.used?.aspectRatio).toBe('16:9')
    expect(result.used?.resolution).toBe('1K')
    expect(result.used?.count).toBe(2)
  })

  it('runAudioGeneration 回传 used（timeout 分支也带 model/kind/voice）', async () => {
    canvas = {
      nodes: [
        { id: 'aud-used', type: 'audio', position: { x: 0, y: 0 }, data: { prompt: '配旁白', status: 'draft' } },
      ],
      edges: [],
    }
    generateAudio.mockResolvedValueOnce({ id: 'gen-used-1', status: 'generating' })
    const timeoutResult = await svc.runAudioGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'aud-used',
      kind: 'voice',
    })
    expect(timeoutResult.status).toBe('timeout')
    expect(timeoutResult.used?.kind).toBe('voice')
    expect(typeof timeoutResult.used?.voice).toBe('string')
  })
})

})

  describe('addNodesBatch 批量创建与边解析（SP-A）', () => {
    const batch = (over: Partial<{ items: unknown[]; edges: Array<{ source: string; target: string }> }> = {}) =>
      svc.addNodesBatch({
        sessionId: 's1',
        userId: 'u1',
        items: [
          { key: 'a', title: 'A', targetType: 'image', prompt: 'pa' },
          { key: 'b', title: 'B', targetType: 'image', prompt: 'pb' },
        ],
        ...over,
      } as never)

    it('edges 端点按「本批 key → 既有 id」解析，节点+边同一批 actions', async () => {
      canvas = {
        nodes: [{ id: 'image-1', type: 'image', position: { x: 0, y: 0 }, data: {} }],
        edges: [],
      }
      const out = await batch({
        edges: [
          { source: 'image-1', target: 'a' }, // 既有 id → 本批 key
          { source: 'a', target: 'b' }, // 本批 key → 本批 key
        ],
      })
      expect(out.nodes.map((n) => n.key)).toEqual(['a', 'b'])
      const edgeActions = out.actions.filter((a) => a.type === 'add_edge')
      expect(edgeActions).toHaveLength(2)
      const ids = new Set(out.nodes.map((n) => n.nodeId))
      const sources = edgeActions.map((a) => (a.payload as { source: string }).source)
      const targets = edgeActions.map((a) => (a.payload as { target: string }).target)
      expect(sources).toContain('image-1')
      expect(sources).toContain(out.nodes[0].nodeId)
      expect(targets).toEqual([out.nodes[0].nodeId, out.nodes[1].nodeId])
    })

    it('key 与既有 nodeId 撞名时 key 优先（解析序固定，Review#1）', async () => {
      canvas = {
        nodes: [{ id: 'a', type: 'image', position: { x: 0, y: 0 }, data: {} }],
        edges: [],
      }
      const out = await batch({ edges: [{ source: 'a', target: 'b' }] })
      const edgeActions = out.actions.filter((a) => a.type === 'add_edge')
      expect(edgeActions).toHaveLength(1)
      // 'a' 解析为本批新节点（而非画布上同名的旧节点）
      expect((edgeActions[0].payload as { source: string }).source).toBe(out.nodes[0].nodeId)
      expect(out.nodes[0].nodeId).not.toBe('a')
    })

    it('edges 引用不存在的 key/id ⇒ fail-closed 整体 400 且不落库（Review#2）', async () => {
      canvas = { nodes: [], edges: [] }
      await expect(() =>
        batch({ edges: [{ source: 'ghost-key', target: 'a' }] }),
      ).rejects.toThrow(/ghost-key/)
      expect(sessionUpdate).not.toHaveBeenCalled()
      expect(canvas.nodes).toHaveLength(0)
    })

    it('key 批内重复 / 空 ⇒ 400', async () => {
      await expect(() =>
        svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [
            { key: 'a', title: 'A', targetType: 'image', prompt: 'pa' },
            { key: 'a', title: 'A2', targetType: 'image', prompt: 'pa2' },
          ],
        } as never),
      ).rejects.toThrow(/key 重复/)
      await expect(() =>
        svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [{ key: '  ', title: 'A', targetType: 'image', prompt: 'pa' }],
        } as never),
      ).rejects.toThrow(/key 不能为空/)
    })

    it('items 超 BATCH_NODES_MAX ⇒ 400', async () => {
      const items = Array.from({ length: 13 }, (_, i) => ({
        key: `k${i}`,
        title: `T${i}`,
        targetType: 'image',
        prompt: 'p',
      }))
      await expect(() =>
        svc.addNodesBatch({ sessionId: 's1', userId: 'u1', items } as never),
      ).rejects.toThrow(/最多 12/)
    })

    // ⭐ 根治理：NodeType 已收敛为 4 项（image/video/audio/text），已下线类型
    //   （prompt 2026-10-17 / group·shot·sceneComposer 2026-10-19 / mediaInput 等）
    //   不得被重新生产出来。此前 targetType 只有 TS 断言、无运行时枚举校验
    //   ⇒ 传 targetType:'prompt' 会真的落库一个已下线类型的节点。
    it('targetType 为已下线类型 ⇒ 400 且不落库（防「已下线类型复活」）', async () => {
      for (const deadType of ['prompt', 'group', 'shot', 'sceneComposer', 'mediaInput']) {
        await expect(() =>
          svc.addNodesBatch({
            sessionId: 's1',
            userId: 'u1',
            items: [{ key: 'k', title: 'K', targetType: deadType, prompt: 'p' }],
          } as never),
        ).rejects.toThrow(new RegExp(deadType))
      }
      expect(sessionUpdate).not.toHaveBeenCalled()
      expect(canvas.nodes).toHaveLength(0)
    })

    it('targetType 4 项白名单内 ⇒ 放行', async () => {
      for (const ok of ['image', 'video', 'audio', 'text']) {
        const out = await svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [{ key: `k-${ok}`, title: 'K', targetType: ok, prompt: 'p' }],
        } as never)
        expect(out.nodes[0].nodeId.startsWith(`${ok}-`)).toBe(true)
      }
    })

    it('落位走放置内核：空画布首批 = (80,80) 链式，不再用网格取模', async () => {
      const out = await batch()
      const positions = out.actions
        .filter((a) => a.type === 'add_node')
        .map((a) => (a.payload as { position: { x: number; y: number } }).position)
      expect(positions).toEqual([
        { x: 80, y: 80 },
        { x: 400, y: 80 },
      ])
    })

    it('单建 upsertMediaNode 同享放置内核（不传 position 时）', async () => {
      const out = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'image',
        prompt: 'solo',
      } as never)
      const position = (
        out.actions.find((a) => a.type === 'add_node')!.payload as { position: { x: number; y: number } }
      ).position
      expect(position).toEqual({ x: 80, y: 80 })
    })
  })

  // 规格 §5.3：addNodesBatch 的 format 透传——格式即属性（§4.4）。
  // 缺省不写键（存量语义不变）；仅 text 节点可携带；白名单复检 fail-closed。
  describe('addNodesBatch —— format 透传（规格 §5.3）', () => {
    it('text 节点带 format:"html" ⇒ nodeData.format 写入', async () => {
      const out = await svc.addNodesBatch({
        sessionId: 's1',
        userId: 'u1',
        items: [{ key: 'doc', title: '文档', targetType: 'text', format: 'html' }],
      } as never)
      const add = out.actions.find((a) => a.type === 'add_node')!
      expect((add.payload as { data: { format?: string } }).data.format).toBe('html')
    })

    it('format 缺省 ⇒ nodeData 无 format 键', async () => {
      const out = await svc.addNodesBatch({
        sessionId: 's1',
        userId: 'u1',
        items: [{ key: 'doc', title: '文档', targetType: 'text' }],
      } as never)
      const add = out.actions.find((a) => a.type === 'add_node')!
      expect('format' in (add.payload as { data: Record<string, unknown> }).data).toBe(false)
    })

    it('image 节点带 format ⇒ BadRequestException（§4.5 仅 text）', async () => {
      await expect(() =>
        svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [{ key: 'img', title: '图', targetType: 'image', format: 'html' }],
        } as never),
      ).rejects.toThrow(/仅 text 节点可携带 format/)
      expect(sessionUpdate).not.toHaveBeenCalled()
    })

    it('非法值 ⇒ 抛错且信息列合法值', async () => {
      await expect(() =>
        svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [{ key: 'doc', title: '文档', targetType: 'text', format: 'jsx' }],
        } as never),
      ).rejects.toThrow(/plain, markdown, html/)
    })
  })

  describe('分镜元数据通道 storyboard（2027-01-01 规格 §2 B）', () => {
    it('AC-1：text 节点带 storyboard.modelKey ⇒ data.storyboard 真落库，且 S5 发现命中', async () => {
      const res = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表 · 杯盏之间',
        content: '# 分镜表 · 杯盏之间',
        storyboard: { modelKey: 'agnes-video-v2.0' },
      })
      const node = canvas.nodes.find((n) => n.id === res.nodeId)
      expect(node, '节点必须真落库').toBeTruthy()
      // 归一后写回目录 modelKey（与 node.videoModel 的 platform:: 编码 ref 不同：机检吃裸 modelKey）
      expect(node!.data.storyboard).toMatchObject({ modelKey: 'agnes-video-v2.0' })
      const discovered = discoverStageArtifacts(canvas, 'S5')
      expect(discovered.outcome).toBe('discovered')
      expect(discovered.found.map((f) => f.nodeId)).toContain(res.nodeId)
    })

    it('AC-1b：更新既有节点时 storyboard 合并写（不丢既有 assetNodeIds 等 meta）', async () => {
      const created = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表',
        content: '分镜表正文',
      })
      // 模拟表单/资产侧先写入了 meta（客户端 PATCH 产物）
      const target = canvas.nodes.find((n) => n.id === created.nodeId)!
      target.data = { ...target.data, storyboard: { assetNodeIds: ['asset-1'], modelKey: 'old-model' } }
      await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表',
        nodeId: created.nodeId,
        storyboard: { modelKey: 'agnes-video-v2.0' },
      })
      const node = canvas.nodes.find((n) => n.id === created.nodeId)!
      expect(node.data.storyboard).toMatchObject({ assetNodeIds: ['asset-1'], modelKey: 'agnes-video-v2.0' })
    })

    it('AC-2a：非 text 节点携带 storyboard ⇒ fail-closed 400（不静默丢弃）', async () => {
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'image',
          prompt: 'a cat',
          storyboard: { modelKey: 'agnes-video-v2.0' },
        }),
      ).rejects.toThrow(/不可写 storyboard/)
      expect(sessionUpdate).not.toHaveBeenCalled()
    })

    it('P2-b D8：storyboard.episode 合法（1..99 整数）⇒ 落库顶层 episode（合并写保留既有 meta）；非法 ⇒ 400', async () => {
      await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表',
        content: '正文',
        storyboard: { modelKey: 'agnes-video-v2.0', episode: 2 },
      })
      const node = canvas.nodes.find((n) => n.data?.content === '正文')!
      expect(node.data.storyboard).toMatchObject({ modelKey: 'agnes-video-v2.0', episode: 2 })
      const writesAfterValid = (sessionUpdate as { mock: { calls: unknown[] } }).mock.calls.length
      for (const bad of [0, 100, 1.5, '2', null]) {
        await expect(() =>
          svc.upsertMediaNode({
            sessionId: 's1',
            userId: 'u1',
            targetType: 'text',
            prompt: '分镜表',
            content: `正文-${JSON.stringify(bad)}`,
            storyboard: { episode: bad as number },
          }),
        ).rejects.toThrow(/episode/)
      }
      // 非法 episode 零落库（fail-closed 在写画布之前）
      expect((sessionUpdate as { mock: { calls: unknown[] } }).mock.calls.length).toBe(writesAfterValid)
    })

    it('AC-2b：storyboard 白名单外键（script/table/assetNodeIds）⇒ fail-closed 400', async () => {
      for (const key of ['script', 'table', 'assetNodeIds', 'nodeBindings']) {
        await expect(() =>
          svc.upsertMediaNode({
            sessionId: 's1',
            userId: 'u1',
            targetType: 'text',
            prompt: '分镜表',
            content: '正文',
            storyboard: { modelKey: 'agnes-video-v2.0', [key]: 'x' },
          }),
        ).rejects.toThrow(/不支持的字段/)
      }
      expect(sessionUpdate).not.toHaveBeenCalled()
    })

    it('AC-3：modelKey 不在用户可选视频模型清单 / 未知名 ⇒ 400（与 update_node R-2/R-3 同口径）', async () => {
      // seedance-2.0 在静态目录里，但不在本用例 providerBootstrap 的 selectableVideoModels 清单内
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表',
          content: '正文',
          storyboard: { modelKey: 'seedance-2.0' },
        }),
      ).rejects.toThrow(/不在可选视频模型清单内/)
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表',
          content: '正文',
          storyboard: { modelKey: 'no-such-video-model' },
        }),
      ).rejects.toThrow(/未知模型/)
      expect(sessionUpdate).not.toHaveBeenCalled()
    })

    it('不带 storyboard 时不写 storyboard 键（存量语义不变）', async () => {
      const res = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '只有标题',
        content: '正文',
      })
      const node = canvas.nodes.find((n) => n.id === res.nodeId)!
      expect('storyboard' in node.data).toBe(false)
    })
  })

  describe('分镜表内容硬门（2027-01-02，缺陷 D1/D2/D4/D5）', () => {
    const GATE_HEADER =
      '| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |'
    const GATE_SEP = '|---|---|---|---|---|---|---|---|---|---|---|'
    const SCRIPT_TITLE = 'EP01 剧本 · 杯盏之间'
    const SCRIPT_BODY = ['EP01 剧本', '林晚：我们离婚吧。', '周深：你确定？'].join('\n')
    const compliantRows = (overrides: { audio2?: string; beat2?: string; move2?: string } = {}) => [
      GATE_HEADER,
      GATE_SEP,
      '| V01·S01 | [0-3s] 施压：提出离婚 | MS | 平视 | 林晚 | static | 3s | 林晚把协议推过去 | 沙发两侧 | 林晚：我们离婚吧。 | 雨夜冷光·协议在桌 |',
      `| V01·S02 | ${overrides.beat2 ?? '[0-3s] 施压：追问确认'} | CU | OTS | 周深 | ${overrides.move2 ?? 'dolly·揭示'} | 3s | 周深追问 | 越过林晚肩 | ${overrides.audio2 ?? '周深：你确定？'} | 雨夜冷光·周深侧脸 |`,
    ].join('\n')
    const seedScript = async () => {
      await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: SCRIPT_TITLE,
        title: SCRIPT_TITLE,
        content: SCRIPT_BODY,
      })
    }

    it('合规镜头表 + storyboard.modelKey/episode ⇒ 落库成功', async () => {
      await seedScript()
      const res = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表 · EP01',
        title: 'EP01 分镜表 · 杯盏之间',
        content: compliantRows(),
        storyboard: { modelKey: 'agnes-video-v2.0', episode: 1 },
      })
      const node = canvas.nodes.find((n) => n.id === res.nodeId)!
      expect(node.data.storyboard).toMatchObject({ modelKey: 'agnes-video-v2.0', episode: 1 })
      expect(node.data.content).toContain('林晚：我们离婚吧。')
    })

    it('D1 台词被「…」截断 ⇒ 400 回喂且零落库', async () => {
      await seedScript()
      const before = sessionUpdate.mock.calls.length
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表 · EP01',
          title: 'EP01 分镜表 · 杯盏之间',
          content: compliantRows({ audio2: '周深：你…' }),
          storyboard: { modelKey: 'agnes-video-v2.0', episode: 1 },
        }),
      ).rejects.toThrow(/台词未逐字进入 Audio 列/)
      expect(sessionUpdate.mock.calls.length).toBe(before)
    })

    it('D4 Beat 写成全剧全局时间（不从 0 秒起）⇒ 400 回喂且零落库', async () => {
      await seedScript()
      const before = sessionUpdate.mock.calls.length
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表 · EP01',
          title: 'EP01 分镜表 · 杯盏之间',
          content: compliantRows({ beat2: '[3-6s] 施压：追问确认' }),
          storyboard: { modelKey: 'agnes-video-v2.0', episode: 1 },
        }),
      ).rejects.toThrow(/第一个时间分段必须从 0 秒开始|镜头表时间轴/)
      expect(sessionUpdate.mock.calls.length).toBe(before)
    })

    it('D5 非 static 运动缺动机 ⇒ 400 回喂且零落库', async () => {
      await seedScript()
      const before = sessionUpdate.mock.calls.length
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表 · EP01',
          title: 'EP01 分镜表 · 杯盏之间',
          content: compliantRows({ move2: 'dolly' }),
          storyboard: { modelKey: 'agnes-video-v2.0', episode: 1 },
        }),
      ).rejects.toThrow(/缺少动机词/)
      expect(sessionUpdate.mock.calls.length).toBe(before)
    })

    it('D2 画布有 EP01 剧本但未传 storyboard.episode ⇒ 400 要求补集号', async () => {
      await seedScript()
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表 · EP01',
          title: 'EP01 分镜表 · 杯盏之间',
          content: compliantRows(),
          storyboard: { modelKey: 'agnes-video-v2.0' },
        }),
      ).rejects.toThrow(/缺少 storyboard\.episode/)
    })

    it('写表未带 storyboard.modelKey ⇒ 400 要求同次调用带元数据', async () => {
      await seedScript()
      await expect(() =>
        svc.upsertMediaNode({
          sessionId: 's1',
          userId: 'u1',
          targetType: 'text',
          prompt: '分镜表 · EP01',
          title: 'EP01 分镜表 · 杯盏之间',
          content: compliantRows(),
        }),
      ).rejects.toThrow(/缺少 storyboard\.modelKey/)
    })

    it('三条写路径全部受门控：set_node_content 与 add_nodes_batch 写非法表同样被拒零落库', async () => {
      await seedScript()
      const created = await svc.upsertMediaNode({
        sessionId: 's1',
        userId: 'u1',
        targetType: 'text',
        prompt: '分镜表占位',
        title: 'EP01 分镜表 · 杯盏之间',
        content: '占位正文',
      })
      const before = sessionUpdate.mock.calls.length
      await expect(() =>
        svc.setNodeContent({
          sessionId: 's1',
          userId: 'u1',
          nodeId: created.nodeId,
          content: compliantRows({ audio2: '周深：你…' }),
        }),
      ).rejects.toThrow(/分镜表写入被拒/)
      await expect(() =>
        svc.addNodesBatch({
          sessionId: 's1',
          userId: 'u1',
          items: [
            {
              key: 'storyboard',
              title: 'EP01 分镜表 · 杯盏之间',
              targetType: 'text',
              prompt: '分镜表',
              content: compliantRows({ audio2: '周深：你…' }),
            },
          ],
        }),
      ).rejects.toThrow(/分镜表写入被拒/)
      expect(sessionUpdate.mock.calls.length).toBe(before)
    })
  })
})

describe('stripServerOwnedAssetFields（P1 单一写者白名单）', () => {
  it('模型载荷伪造 assetId / pinnedVersion / derivedFrom ⇒ 进 applier 前剥除，普通字段保留', () => {
    const [out] = stripServerOwnedAssetFields([
      {
        type: 'update_node',
        payload: {
          id: 'n1',
          data: {
            assetId: 'forged', pinnedVersion: 99, derivedFrom: 'ghost',
            stale: false, contentHash: 'fake', version: 7, title: '保留',
          },
        },
      } as never,
    ])
    const data = (out as { payload: { data: Record<string, unknown> } }).payload.data
    expect(data).toEqual({ title: '保留' })
  })
})
