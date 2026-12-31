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

function promptFor(preset: VideoPromptPresetData): string {
  return expectedPresetMarkers(preset).join('\n')
}

describe('AgentCanvasToolsService video prompt preset gate', () => {
  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const prefsFindUnique = vi.fn()

  const videoNode = (data: Record<string, unknown>) => {
    canvas = {
      nodes: [
        {
          id: 'video-1',
          type: 'video',
          position: { x: 0, y: 0 },
          data: { prompt: '普通 prompt', status: 'draft', ...data },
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

  it('rejects a video node without preset before status transition', async () => {
    videoNode({})
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_prompt_preset' })
    expect(canvas.nodes[0]?.data?.status).toBe('draft')
  })

  it('rejects prompt missing one preset marker', async () => {
    const preset = validPreset()
    const prompt = promptFor(preset).split('\n').slice(0, -1).join('\n')
    videoNode({ prompt, videoPromptPreset: preset })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'missing_prompt_preset_marker' })
    expect(canvas.nodes[0]?.data?.status).toBe('draft')
  })

  it('rejects 8s continuous take without time segments', async () => {
    const preset = validPreset()
    videoNode({
      prompt: promptFor(preset),
      videoPromptPreset: preset,
      videoSettings: { duration: 8 },
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_time_segments' })
  })

  it('accepts continuous time segments on a 5s short shot (2026-12-31 <8s 禁令已删)', async () => {
    const preset = validPreset()
    preset.timeSegments = [{ startSec: 0, endSec: 5, action: 'one action' }]
    videoNode({
      prompt: promptFor(preset),
      videoPromptPreset: preset,
      videoSettings: { duration: 5 },
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect('summary' in result).toBe(true)
    expect(canvas.nodes[0]?.data?.status).toBe('pending_confirm')
  })

  it('still rejects discontinuous time segments on a 5s short shot', async () => {
    const preset = validPreset()
    preset.timeSegments = [
      { startSec: 0, endSec: 2, action: 'first' },
      { startSec: 3, endSec: 5, action: 'second' },
    ]
    videoNode({
      prompt: promptFor(preset),
      videoPromptPreset: preset,
      videoSettings: { duration: 5 },
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'invalid_time_segments' })
  })

  it('rejects conflict rhythm with continuous take', async () => {
    const preset = validPreset()
    preset.rhythm = { id: 'rhythm-04', resolved: '蒙太奇快切' }
    videoNode({
      prompt: promptFor(preset),
      videoPromptPreset: preset,
      videoSettings: { duration: 5 },
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect(result).toMatchObject({ confirmed: false, reason: 'incompatible_preset_combination' })
  })

  it('accepts a valid preset and prompt', async () => {
    const preset = validPreset()
    videoNode({
      prompt: promptFor(preset),
      videoPromptPreset: preset,
      videoSettings: { duration: 5 },
    })
    const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
    expect('summary' in result).toBe(true)
    expect(canvas.nodes[0]?.data?.status).toBe('pending_confirm')
  })
})
