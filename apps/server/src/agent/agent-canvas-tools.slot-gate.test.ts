import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { expectedPresetMarkers, type CanvasData, type VideoPromptPresetData } from '@lnkpi/shared'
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

describe('AgentCanvasToolsService video slot QA gate', () => {
  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const prefsFindUnique = vi.fn()

  const imageRef = (id: string) => ({
    id,
    mediaType: 'image' as const,
    sourceKind: 'upload' as const,
    label: id,
    url: 'https://example.com/a.png',
  })

  const videoNode = (data: Record<string, unknown>) => {
    canvas = {
      nodes: [
        {
          id: 'video-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { prompt: '默认', status: 'draft', ...data },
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

  it('rejects orphan slot before status transition', async () => {
    videoNode({ prompt: '对象引用段\n角色A(I9)=身份锚点\n镜头：I9 动作。' })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_ref_slots' })
    expect(canvas.nodes[0]?.data?.status).toBe('draft')
  })

  it('rejects bare @I1 chip ref', async () => {
    videoNode({
      prompt: '对象引用段\n角色A(I1)=身份锚点\n镜头：@I1 动作。',
      localRefs: [imageRef('image-1')],
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_ref_slots' })
  })

  it('rejects slot claim without object section', async () => {
    videoNode({ prompt: '镜头：I1 做动作。', localRefs: [imageRef('image-1')] })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'missing_object_slot_section' })
  })

  it('rejects first_last_frame with only one image ref', async () => {
    videoNode({
      prompt: '对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。',
      localRefs: [imageRef('image-1')],
      videoMode: 'first_last_frame',
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_mode_or_capability' })
  })

  it('rejects reference_to_video with text ref only', async () => {
    videoNode({
      prompt: '一只狼在雪地里奔跑。',
      localRefs: [{ id: 'text-1', mediaType: 'text', sourceKind: 'upload', label: '文案', text: '文案' }],
      videoMode: 'reference_to_video',
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_mode_or_capability' })
  })

  it('accepts T1 slot with object section row（spec 2026-12-02-video-text-ref-verbatim 主工作流）', async () => {
    const preset = validPreset()
    videoNode({
      prompt: [
        '对象引用段',
        '分镜提示词(T1)=内容来源',
        '角色A(I1)=身份锚点',
        '',
        ...expectedPresetMarkers(preset),
        '',
        '镜头：I1 做动作，台词见 T1。',
      ].join('\n'),
      videoPromptPreset: preset,
      localRefs: [
        imageRef('image-1'),
        { id: 'text-1', mediaType: 'text', sourceKind: 'upload', label: '分镜提示词', text: '分镜全文' },
      ],
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect('summary' in result).toBe(true)
  })

  it('allows ordinary prompt without slot claim', async () => {
    const preset = validPreset()
    videoNode({ prompt: expectedPresetMarkers(preset).join('\n'), videoPromptPreset: preset })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect('summary' in result).toBe(true)
  })

  // ── 刀 2（spec 2026-12-08-bible-knife-anchor-and-refslot-design §2 刀 2）────────
  // 根因：上游图在 generating 期间没有 url ⇒ 旧口径把整条 ref 丢掉 ⇒ 门禁报
  // 「本节点当前无绑定 ref，请先在画布连线」——**与事实相反**（连线一直都在）。

  const pendingUpstreamCanvas = (prompt: string) => {
    canvas = {
      nodes: [
        {
          id: 'image-1',
          type: 'image',
          position: { x: 0, y: 0 },
          // ⭐ 没有 url ⇒ 上游未就绪（generating 中）
          data: { status: 'generating', title: '定帧图' },
        },
        {
          id: 'video-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { prompt, status: 'draft' },
        },
      ],
      edges: [{ id: 'edge-1', source: 'image-1', target: 'video-1' }],
    } as unknown as CanvasData
  }

  it('刀2：连线在 + 上游未出图 → reason=ref_upstream_not_ready，且消息**不含**「请先在画布连线」', async () => {
    pendingUpstreamCanvas('对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。')
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'ref_upstream_not_ready' })
    const message = 'message' in result ? String(result.message) : ''
    expect(message).not.toContain('请先在画布连线')
    expect(message).toContain('上游参考尚未出图')
    // 节点不得发生状态转移（fail-closed 不变：上游未就绪仍不许出片）
    expect(canvas.nodes[1]?.data?.status).toBe('draft')
  })

  it('刀2：真孤儿（既不在 refs 也不在 pending）仍返回 invalid_ref_slots（不得被 pending 分支吞掉）', async () => {
    pendingUpstreamCanvas('对象引用段\n角色A(I9)=身份锚点\n镜头：I9 做动作。')
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_ref_slots' })
  })

  it('刀2：拒绝时回传 nodeStatus / pendingConfirmExists（模型据此如实汇报，不许宣称「确认卡已挂」）', async () => {
    pendingUpstreamCanvas('对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。')
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({
      confirmed: false,
      nodeStatus: 'draft',
      pendingConfirmExists: false,
    })
  })

  it('刀2：节点确实处于 pending_confirm 时，pendingConfirmExists=true（不谎报「没有卡」）', async () => {
    pendingUpstreamCanvas('对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。')
    canvas.nodes[1]!.data.status = 'pending_confirm'
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({
      confirmed: false,
      nodeStatus: 'pending_confirm',
      pendingConfirmExists: true,
    })
  })
})
