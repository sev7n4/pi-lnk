/**
 * A4a 交付计划产出方（spec 2026-12-09-one-confirm-video-chain-design.md §4.2 / FR-2）。
 *
 * 判据（服务端**写侧**权威校验，Nest 侧有 @lnkpi/shared ⇒ 不必等读侧兜底）：
 * - 合法交付计划随提议携带 ⇒ **落 node data.deliveryPlan**（A3 收据的唯一权威来源）；
 * - 非法交付计划 ⇒ 400 且**节点状态零改写**（早失败优于确认后 400；fail-closed）；
 * - 交付计划只属视频节点 ⇒ 非 video 节点携带即拒（可行动错误，模型可自纠）；
 * - **禁自报**：模型自述的 preflight 一律剥离（预检结论由服务端写，模型自述不算数）；
 * - 不携带交付计划 ⇒ 存量调用逐字节不变（node data 不多出 deliveryPlan 键）。
 */
import 'reflect-metadata'
import { BadRequestException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import {
  deliveryPlanDigest,
  expectedPresetMarkers,
  type CanvasData,
  type VideoPromptPresetData,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

function validPreset(): VideoPromptPresetData {
  return {
    style: { id: 'style-05', resolved: '港风复古风' },
    color: { id: 'color-11', resolved: '复古红绿色调' },
    composition: { id: 'composition-01', resolved: '三分法构图' },
    rhythm: { id: 'rhythm-01', resolved: '一镜到底' },
    camera: { body: 'Sony Venice', lens: 'Cooke S4', focal: '35mm', aperture: 'f/4' },
    continuousTake: true,
  }
}

/** 合法交付计划（simple：一条 10 秒成片）。preflight 故意写成「模型自述已通过」。 */
function validPlan(): Record<string, unknown> {
  return {
    version: 1,
    kind: 'simple',
    goal: '做一条 10 秒成片',
    confirmKind: 'execution',
    preflight: { checks: [{ id: 'model', ok: true }], passed: true },
    clips: [
      {
        role: 'shot1',
        durationSec: 10,
        modelKey: 'agnes-video-v2.0',
        audio: 'model',
        // 模型自造字段：落盘时必须被归一化丢掉（SSOT 不留模型私货）
        note: '模型自述的备注，不属于计划契约',
      },
    ],
    timeline: {
      title: '成片',
      sourceNodeIds: ['video-1'],
      trims: [],
      export: {
        fileName: 'final.mp4',
        resolution: '1080p',
        format: 'mp4',
        volume: 1,
        muted: false,
        keepFullAudioTail: false,
      },
    },
    budget: { estimatedCost: 12, estimatedSeconds: 90 },
    repairPolicy: 'auto_then_ask',
  }
}

/** 落盘后应当得到的**规范形状**（normalizeDeliveryPlan 的产物）。 */
function canonicalPlan(): Record<string, unknown> {
  return {
    version: 1,
    kind: 'simple',
    goal: '做一条 10 秒成片',
    confirmKind: 'execution',
    preflight: { checks: [] },
    clips: [{ role: 'shot1', durationSec: 10, modelKey: 'agnes-video-v2.0', audio: 'model' }],
    timeline: {
      title: '成片',
      sourceNodeIds: ['video-1'],
      trims: [],
      export: {
        fileName: 'final.mp4',
        resolution: '1080p',
        format: 'mp4',
        volume: 1,
        muted: false,
        keepFullAudioTail: false,
      },
    },
    budget: { estimatedCost: 12, estimatedSeconds: 90 },
    repairPolicy: 'auto_then_ask',
  }
}

describe('AgentCanvasToolsService 交付计划产出方（A4a）', () => {  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const prefsFindUnique = vi.fn()

  /** 合法视频节点（视频节点需既有 preset 门禁通过，见 video-prompt-preset-gate.test.ts）。 */
  const videoNode = (data: Record<string, unknown> = {}) => {
    const preset = validPreset()
    canvas = {
      nodes: [
        {
          id: 'video-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: {
            prompt: expectedPresetMarkers(preset).join('\n'),
            videoPromptPreset: preset,
            status: 'draft',
            ...data,
          },
        },
      ],
      edges: [],
    }
  }

  const imageNode = (data: Record<string, unknown> = {}) => {
    canvas = {
      nodes: [
        {
          id: 'img-1',
          type: 'image',
          position: { x: 0, y: 0 },
          data: { prompt: '白底图', status: 'draft', ...data },
        },
      ],
      edges: [],
    }
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    canvas = { nodes: [], edges: [] }
    sessionFindUnique.mockImplementation(async () => ({
      id: 's1',
      userId: 'u1',
      canvasData: JSON.stringify(canvas),
    }))
    sessionUpdate.mockImplementation(async ({ data }: { data: { canvasData: string } }) => {
      canvas = JSON.parse(data.canvasData) as CanvasData
      return { id: 's1', canvasData: data.canvasData }
    })
    prefsFindUnique.mockResolvedValue({
      userId: 'u1',
      defaultImageModel: 'platform::seedream-5.0-pro',
      defaultVideoModel: 'platform::agnes-video-v2.0',
      defaultTextModel: 'platform::agnes-2.0-flash',
      defaultAudioModel: 'platform::minimax-speech-2.8-hd',
    })

    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentCanvasToolsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique: sessionFindUnique, update: sessionUpdate },
            userAiPreferences: { findUnique: prefsFindUnique },
            material: { findFirst: vi.fn().mockResolvedValue(null) },
            userWorkflowRecipe: { create: vi.fn() },
            $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
              fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
          },
        },
        {
          provide: StudioService,
          useValue: {
            generateImage: vi.fn(),
            generateVideo: vi.fn(),
            generateText: vi.fn(),
            generateAudio: vi.fn(),
            getGeneration: vi.fn(),
            expandPromptContent: vi.fn(),
            cancelGeneration: vi.fn(),
            getGenerationDiagnostic: vi.fn(),
            confirmPlatformFallback: vi.fn(),
            cancelPlatformFallback: vi.fn(),
            listGenerations: vi.fn().mockResolvedValue([]),
          },
        },
        VideoGenerationOrchestrator,
        {
          provide: MaterialService,
          useValue: {
            cancelGeneration: vi.fn(),
            getMaterialDiagnostic: vi.fn(),
            confirmPlatformFallback: vi.fn(),
            cancelPlatformFallback: vi.fn(),
          },
        },
        { provide: PersistRemoteService, useValue: { persistRemote: vi.fn() } },
        { provide: ImageSliceService, useValue: { slice: vi.fn() } },
        {
          provide: ProviderService,
          useValue: { bootstrap: vi.fn().mockResolvedValue({ channels: [] }) },
        },
      ],
    }).compile()
    svc = moduleRef.get(AgentCanvasToolsService)
  })

  it('合法交付计划 ⇒ 落 node data.deliveryPlan（归一化副本）', async () => {
    videoNode()

    const res = await svc.proposeGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'video-1',
      deliveryPlan: validPlan(),
    })
    if (!('summary' in res)) throw new Error('propose 应成功')

    const landed = canvas.nodes[0]?.data?.deliveryPlan as Record<string, unknown> | undefined
    // ⭐ 锁**规范形状**（不只锁几个字段）：落盘必须是归一化副本
    // （不多带字段、preflight 被剥离），否则 A3 收据与系统实际执行的对象会分叉。
    expect(landed).toEqual(canonicalPlan())
    expect((landed?.clips as Array<{ durationSec: number }>)[0]?.durationSec).toBe(10)
    expect((landed?.timeline as { export: { fileName: string } }).export.fileName).toBe('final.mp4')
    // 节点状态照旧推进（计划随提议一起落，不改变提议语义）
    expect(canvas.nodes[0]?.data?.status).toBe('pending_confirm')
  })

  it('合法交付计划 ⇒ summary 回带计划指纹（FR-8「交付计划摘要」可观测）', async () => {
    videoNode()

    const res = await svc.proposeGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'video-1',
      deliveryPlan: validPlan(),
    })
    if (!('summary' in res)) throw new Error('propose 应成功')

    const landed = canvas.nodes[0]?.data?.deliveryPlan as Parameters<typeof deliveryPlanDigest>[0]
    expect(res.summary.deliveryPlanDigest).toBe(deliveryPlanDigest(landed))
  })

  it('禁自报：模型自述的 preflight 不落盘（预检结论归服务端）', async () => {
    videoNode()

    await svc.proposeGeneration({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'video-1',
      deliveryPlan: validPlan(),
    })

    const landed = canvas.nodes[0]?.data?.deliveryPlan as {
      preflight: { checks: unknown[]; passed?: unknown }
    }
    expect(landed.preflight.checks).toEqual([])
    expect('passed' in landed.preflight).toBe(false)
  })

  it('非法交付计划 ⇒ 400 且节点状态零改写（fail-closed 早失败）', async () => {
    videoNode()
    const bad = validPlan()
    bad.version = 99

    await expect(
      svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'video-1',
        deliveryPlan: bad,
      }),
    ).rejects.toBeInstanceOf(BadRequestException)

    expect(canvas.nodes[0]?.data?.status).toBe('draft')
    expect(canvas.nodes[0]?.data?.deliveryPlan).toBeUndefined()
  })

  it('非法交付计划（clip 时长非法）⇒ 400 且给出可行动原因码', async () => {
    videoNode()
    const bad = validPlan()
    ;(bad.clips as Array<{ durationSec: number }>)[0]!.durationSec = 0

    await expect(
      svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'video-1',
        deliveryPlan: bad,
      }),
    ).rejects.toThrow(/bad_duration/)
  })

  it('非视频节点携带交付计划 ⇒ 400（交付计划只属成片视频节点）', async () => {
    imageNode()

    await expect(
      svc.proposeGeneration({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'img-1',
        deliveryPlan: validPlan(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(canvas.nodes[0]?.data?.status).toBe('draft')
  })

  it('不携带交付计划 ⇒ 存量行为逐字节不变（node data 不多出 deliveryPlan 键）', async () => {
    videoNode()

    const res = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    if (!('summary' in res)) throw new Error('propose 应成功')

    expect('deliveryPlan' in (canvas.nodes[0]?.data ?? {})).toBe(false)
    expect('deliveryPlanDigest' in res.summary).toBe(false)
  })
})
