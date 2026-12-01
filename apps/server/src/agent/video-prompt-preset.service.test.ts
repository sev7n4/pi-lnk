import 'reflect-metadata'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import type { CanvasData, VideoPromptPresetData } from '@lnkpi/shared'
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

describe('AgentCanvasToolsService setVideoPromptPreset', () => {
  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const prefsFindUnique = vi.fn()

  beforeEach(async () => {
    vi.clearAllMocks()
    canvas = {
      nodes: [
        {
          id: 'video-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { prompt: '普通 prompt', status: 'draft' },
        },
      ],
      edges: [],
    }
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

  it('writes preset and returns expected markers', async () => {
    const result = await svc.setVideoPromptPreset({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'video-1',
      preset: validPreset(),
    })

    expect(result.nodeId).toBe('video-1')
    expect(result.markers).toContain('[风格=港风复古风]')
    expect(result.markers).toContain('[相机=Sony Venice+Cooke S4+35mm+f/4]')
    expect(canvas.nodes[0]?.data?.videoPromptPreset).toMatchObject({
      style: { id: 'style-05' },
    })
  })

  it('rejects invalid preset without changing canvas', async () => {
    const preset = validPreset()
    preset.style = { id: 'style-99', resolved: '不存在' }

    await expect(
      svc.setVideoPromptPreset({ sessionId: 's1', userId: 'u1', nodeId: 'video-1', preset }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ reason: 'invalid_prompt_preset' }),
    })
    expect(canvas.nodes[0]?.data?.videoPromptPreset).toBeUndefined()
  })
})
