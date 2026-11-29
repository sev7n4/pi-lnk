/**
 * completeVideo 节点回写接线单测（2026-11-29 终态发散刀，spec
 * `docs/superpowers/specs/2026-11-29-video-settle-node-rebind-design.md` R4）。
 *
 * 生产背景（S01B）：video 结算链此前 0 处 syncAgentNodeStatus（image 链 3 处），
 * 终态节点上的重试成功永远挂不到节点。本文件锁住「结算面必写节点」这一契约。
 *
 * 变异纪律：删 completeVideo 三处 syncAgentNodeStatus 调用 → 对应用例必须红。
 */
import 'reflect-metadata'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { createVideoProvider, mergeRefsToPrompt } from '@lnkpi/agent'
import { PointsService } from '../points/points.service'
import { PrismaService } from '../prisma/prisma.service'
import { ProviderResolverService } from '../provider/provider-resolver.service'
import { MediaProbeService } from '../media/media-probe.service'
import { UploadService } from '../upload/upload.service'
import { CanvasNodeStatusService } from '../sessions/sessions-canvas-node-status.service'
import { StudioService } from './studio.service'
import { createPricingMock } from '../pricing/pricing.test-utils'
import { PricingService } from '../pricing/pricing.service'

const videoGenerate = vi.fn()

vi.mock('@lnkpi/agent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lnkpi/agent')>()
  return {
    ...actual,
    mergeRefsToPrompt: vi.fn(async (input: { localPrompt?: string }) => ({
      mergedText: input.localPrompt ?? '',
      skippedMerge: true,
    })),
    createVideoProvider: vi.fn(() => ({ generate: videoGenerate })),
  }
})

const agnesPlatformResolved = {
  channelId: 'platform',
  modelName: 'agnes-video-2.5-flash',
  apiFormat: 'openai' as const,
  credentials: { apiKey: 'plat-key', baseUrl: 'https://apihub.agnes-ai.com/v1' },
  source: 'platform' as const,
}

describe('StudioService completeVideo 节点回写（R4）', () => {
  let svc: StudioService
  let mergeNodeData: ReturnType<typeof vi.fn>
  let stored: Record<string, unknown>
  const savedEnv: Record<string, string | undefined> = {}

  beforeEach(async () => {
    vi.clearAllMocks()
    videoGenerate.mockReset()
    stored = {}
    savedEnv['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS'] = process.env['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS']
    process.env['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS'] = '1'
    mergeNodeData = vi.fn(async () => 'applied' as const)

    vi.mocked(mergeRefsToPrompt).mockImplementation(async (input) => ({
      mergedText: input.localPrompt ?? '',
      skippedMerge: true,
    }))

    const generationCreate = vi.fn(async (args: { data: Record<string, unknown> }) => {
      stored = { id: 'g1', createdAt: new Date(), ...args.data }
      return stored
    })
    const generationUpdate = vi.fn(async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      stored = { ...stored, ...args.data, id: args.where.id }
      return stored
    })
    const generationUpdateMany = vi.fn(async (args: { where: { id: string; status?: string }; data: Record<string, unknown> }) => {
      if (args.where.status && stored.status !== args.where.status) return { count: 0 }
      stored = { ...stored, ...args.data }
      return { count: 1 }
    })

    const moduleRef = await Test.createTestingModule({
      providers: [
        StudioService,
        { provide: PricingService, useValue: createPricingMock() },
        {
          provide: PointsService,
          useValue: { consume: vi.fn(async () => {}), refund: vi.fn(async () => {}) },
        },
        {
          provide: PrismaService,
          useValue: {
            generationRecord: {
              create: generationCreate,
              update: generationUpdate,
              updateMany: generationUpdateMany,
              findFirst: vi.fn(async () => stored),
              findMany: vi.fn(async () => []),
            },
            session: { findUnique: vi.fn(async () => null) },
          },
        },
        { provide: ProviderResolverService, useValue: { resolveForGeneration: vi.fn(async () => agnesPlatformResolved) } },
        {
          provide: MediaProbeService,
          useValue: {
            probeUrl: vi.fn(async (url: string) => ({
              url,
              width: 1280,
              height: 720,
              bytes: 1_000_000,
              mimeType: 'video/mp4',
              probeStatus: 'ok' as const,
            })),
          },
        },
        {
          provide: UploadService,
          useValue: { saveUserFile: vi.fn(async () => ({ url: 'https://cdn/comp.png' })) },
        },
        // Optional 注入：显式提供才会走节点回写（与生产装配一致）
        { provide: CanvasNodeStatusService, useValue: { mergeNodeData } },
      ],
    }).compile()

    svc = moduleRef.get(StudioService)
  })

  afterEach(() => {
    if (savedEnv['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS'] === undefined) {
      delete process.env['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS']
    } else {
      process.env['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS'] = savedEnv['LNKPI_VIDEO_QUEUE_RETRY_INTERVAL_MS']
    }
  })

  it('completed 结算 → mergeNodeData 收到 {status:completed, url, generationRecordId}', async () => {
    videoGenerate.mockResolvedValue({ url: 'https://example.com/v.mp4' })

    await svc.generateVideo('u1', 'walk', 'agnes-video-2.5-flash', 5, '16:9', undefined, [], undefined, undefined, undefined, {
      sessionId: 's1',
      nodeId: 'n1',
    })

    await vi.waitFor(() => expect(stored.status).toBe('completed'), { timeout: 5000 })
    expect(mergeNodeData).toHaveBeenCalledTimes(1)
    expect(mergeNodeData.mock.calls[0][0]).toBe('s1')
    expect(mergeNodeData.mock.calls[0][1]).toBe('n1')
    expect(mergeNodeData.mock.calls[0][2]).toMatchObject({
      generationRecordId: 'g1',
      status: 'completed',
      url: 'https://example.com/v.mp4',
    })
  })

  it('平台失败结算 → mergeNodeData 收到 {status:failed, generationRecordId}（completed 优先由写者侧守卫负责）', async () => {
    videoGenerate.mockRejectedValue(new Error('Agnes video timed out after 120 polls'))

    await svc.generateVideo('u1', 'walk', 'agnes-video-2.5-flash', 5, '16:9', undefined, [], undefined, undefined, undefined, {
      sessionId: 's1',
      nodeId: 'n1',
    })

    await vi.waitFor(() => expect(stored.status).toBe('failed'), { timeout: 5000 })
    expect(mergeNodeData).toHaveBeenCalledTimes(1)
    expect(mergeNodeData.mock.calls[0][0]).toBe('s1')
    expect(mergeNodeData.mock.calls[0][1]).toBe('n1')
    expect(mergeNodeData.mock.calls[0][2]).toMatchObject({
      generationRecordId: 'g1',
      status: 'failed',
    })
  })
})
