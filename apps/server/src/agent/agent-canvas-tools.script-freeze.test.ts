import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'
import { ScriptFreezeProjectionService } from './script-freeze-projection.service'

/**
 * 写点接线：setNodeContent → applyOrStage → persist → projectOnTextWrite。
 * 用 spy 钉死第 4 参 changedNodeIds 含真实时间戳 id——旧 gate 只认字面锚节点时此 spy 不会被调用。
 */
async function makeSvcWithProjection() {
  const projectOnTextWrite = vi.fn(async () => true)
  const sessionUpdate = vi.fn(async ({ data }: { data: { canvasData: string } }) => ({ id: 's1', canvasData: data.canvasData }))
  const sessionFindUnique = vi.fn(async () => ({
    id: 's1', userId: 'u1',
    canvasData: JSON.stringify({ nodes: [{ id: 'text-1796474817952-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '旧' } }], edges: [] }),
  }))
  const $transaction = vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
    fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
  )
  const moduleRef = await Test.createTestingModule({
    providers: [
      AgentCanvasToolsService,
      { provide: ScriptFreezeProjectionService, useValue: { projectOnTextWrite } },
      {
        provide: PrismaService,
        useValue: {
          session: { findUnique: sessionFindUnique, update: sessionUpdate },
          userAiPreferences: { findUnique: vi.fn(async () => ({
            userId: 'u1', defaultImageModel: 'platform::i', defaultVideoModel: 'platform::v',
            defaultTextModel: 'platform::t', defaultAudioModel: 'platform::a',
            defaultImageAspect: '1:1', defaultImageResolution: '2K',
          })) },
          material: { findFirst: vi.fn(async () => null) },
          userWorkflowRecipe: { create: vi.fn() },
          $transaction,
        },
      },
      { provide: StudioService, useValue: {
        generateImage: vi.fn(), generateVideo: vi.fn(), generateText: vi.fn(), generateAudio: vi.fn(),
        getGeneration: vi.fn(), expandPromptContent: vi.fn(), cancelGeneration: vi.fn(),
        getGenerationDiagnostic: vi.fn(), confirmPlatformFallback: vi.fn(), cancelPlatformFallback: vi.fn(),
      } },
      VideoGenerationOrchestrator,
      { provide: MaterialService, useValue: {
        cancelGeneration: vi.fn(), getMaterialDiagnostic: vi.fn(), confirmPlatformFallback: vi.fn(), cancelPlatformFallback: vi.fn(),
      } },
      { provide: PersistRemoteService, useValue: { persistRemote: vi.fn() } },
      { provide: ImageSliceService, useValue: { slice: vi.fn() } },
      { provide: ProviderService, useValue: { bootstrap: vi.fn() } },
    ],
  }).compile()
  return { svc: moduleRef.get(AgentCanvasToolsService), projectOnTextWrite }
}

describe('写点接线：时间戳 id 的 text 节点写 content → 投影被调用', () => {
  it('projectOnTextWrite 收到含时间戳 id 的 changedNodeIds 第 4 参', async () => {
    const { svc, projectOnTextWrite } = await makeSvcWithProjection()
    await svc.setNodeContent({
      sessionId: 's1', userId: 'u1', nodeId: 'text-1796474817952-1', content: '定稿全文',
    })
    expect(projectOnTextWrite).toHaveBeenCalledTimes(1)
    const call = projectOnTextWrite.mock.calls[0]
    expect(call[1]).toBe('s1')
    expect(call[3]).toContain('text-1796474817952-1')
  })
})
