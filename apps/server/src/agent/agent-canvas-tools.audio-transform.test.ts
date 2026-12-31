import 'reflect-metadata'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

/**
 * Seed-Audio 1.5 资产变换（分轨 / 翻配）服务端行为：
 * - 用户态 `startUserAudioTransform`：点击即执行（不要求 pending_confirm）→ 建锚点 + 源→锚点边 → detached worker；
 * - agent 态 `startAudioTransform`：确认门不变（锚点须 pending_confirm）→ 同样补 源→锚点边；
 * - worker `runAudioTransform`：派生音轨 / 翻配成片 video + 锚点→派生边 + 锚点回执 `seedAudioTransform`；
 * - 失败语义：API 层 4xx 直接抛且不建锚点、不调 studio；上游失败把锚点投影为 error。
 */
describe('AgentCanvasToolsService · Seed-Audio 资产变换', () => {
  let svc: AgentCanvasToolsService
  let canvas: CanvasData
  const sessionFindUnique = vi.fn()
  const sessionUpdate = vi.fn()
  const generateSeedAudioTransform = vi.fn()

  const txChainRunner = () => {
    let txChain: Promise<unknown> = Promise.resolve()
    return (fn: (tx: {
      session: { findUnique: typeof sessionFindUnique; update: typeof sessionUpdate }
    }) => Promise<unknown>) => {
      const next = txChain.then(() =>
        fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
      )
      txChain = next.catch(() => undefined)
      return next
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
    generateSeedAudioTransform.mockResolvedValue({
      recordId: 'rec-1',
      tracks: [
        { index: 1, url: 'https://cdn.example/track-1.mp3', type: 'vocals', description: '人声' },
        { index: 2, url: 'https://cdn.example/track-2.mp3', type: 'accompaniment', description: '伴奏' },
      ],
      subtitles: [{ format: 'srt', url: 'https://cdn.example/zh.srt' }],
      subtitlesSource: [{ format: 'srt', url: 'https://cdn.example/src.srt' }],
      usage: { durationMs: 12345 },
    })

    const moduleRef = await Test.createTestingModule({
      providers: [
        AgentCanvasToolsService,
        {
          provide: PrismaService,
          useValue: {
            session: { findUnique: sessionFindUnique, update: sessionUpdate },
            generationRecord: { findFirst: vi.fn() },
            material: { findFirst: vi.fn() },
            $transaction: txChainRunner(),
          },
        },
        {
          provide: StudioService,
          useValue: {
            generateSeedAudioTransform,
            generateAudio: vi.fn(),
            getGeneration: vi.fn(),
          },
        },
        VideoGenerationOrchestrator,
        {
          provide: MaterialService,
          useValue: {},
        },
        { provide: PersistRemoteService, useValue: { persistRemote: vi.fn() } },
        { provide: ImageSliceService, useValue: { slice: vi.fn() } },
        { provide: ProviderService, useValue: { bootstrap: vi.fn() } },
      ],
    }).compile()
    svc = moduleRef.get(AgentCanvasToolsService)
  })

  const seedAudioSource = () => {
    canvas = {
      nodes: [
        {
          id: 'src-a',
          type: 'audio',
          position: { x: 100, y: 50 },
          data: { title: '人声样本', url: 'https://cdn.example/src.mp3', status: 'completed' },
        },
      ],
      edges: [],
    }
  }

  const seedVideoSource = () => {
    canvas = {
      nodes: [
        {
          id: 'src-v',
          type: 'video',
          position: { x: 200, y: 80 },
          data: { title: '短片', url: 'https://cdn.example/src.mp4', status: 'completed' },
        },
      ],
      edges: [],
    }
  }

  it('用户态分轨：点击即执行 → 建锚点 audio + 源→锚点边，不要求 pending_confirm', async () => {
    seedAudioSource()
    const res = await svc.startUserAudioTransform({
      sessionId: 's1',
      userId: 'u1',
      sourceNodeId: 'src-a',
      taskType: 'separate_audio',
      prompt: '拆出人声与伴奏',
      model: 'doubao-seed-audio-1-5',
    })
    expect(res.status).toBe('generating')
    const anchor = canvas.nodes.find((n) => n.id === res.anchorNodeId)
    expect(anchor).toBeTruthy()
    expect(anchor!.type).toBe('audio')
    expect(anchor!.position).toEqual({ x: 460, y: 50 })
    expect(anchor!.data).toMatchObject({
      title: '音频分轨 · 人声样本',
      status: 'generating',
      audioKind: 'design',
      audioModel: 'doubao-seed-audio-1-5',
      audioTaskType: 'separate_audio',
      prompt: '拆出人声与伴奏',
      audioTransform: { taskType: 'separate_audio', sourceNodeId: 'src-a' },
    })
    expect(typeof anchor!.data.generationStartedAt).toBe('string')
    expect(canvas.edges).toHaveLength(1)
    expect(canvas.edges[0]).toMatchObject({ source: 'src-a', target: res.anchorNodeId })
    // 源节点不被改写
    const source = canvas.nodes.find((n) => n.id === 'src-a')
    expect(source!.data).toMatchObject({
      title: '人声样本',
      url: 'https://cdn.example/src.mp3',
      status: 'completed',
    })
    expect(source!.data.seedAudioTransform).toBeUndefined()

    // worker 异步：派生音轨 + 锚点→派生边 + 锚点回执
    await vi.waitFor(() => {
      expect(canvas.nodes.some((n) => n.data?.transformRecordId === 'rec-1')).toBe(true)
    })
    expect(generateSeedAudioTransform).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        taskType: 'separate_audio',
        prompt: '拆出人声与伴奏',
        sourceUrl: 'https://cdn.example/src.mp3',
        scope: { sessionId: 's1', nodeId: res.anchorNodeId },
      }),
    )
    const tracks = canvas.nodes.filter((n) => n.data?.transformRecordId === 'rec-1')
    expect(tracks).toHaveLength(2)
    expect(tracks.map((n) => n.data.trackIndex)).toEqual([1, 2])
    expect(tracks.every((n) => n.type === 'audio')).toBe(true)
    // 锚点→每个派生节点都有边
    for (const t of tracks) {
      expect(
        canvas.edges.some((e) => e.source === res.anchorNodeId && e.target === t.id),
      ).toBe(true)
    }
    const anchorDone = canvas.nodes.find((n) => n.id === res.anchorNodeId)!
    expect(anchorDone.data.status).toBe('completed')
    expect(anchorDone.data.seedAudioTransform).toMatchObject({
      taskType: 'separate_audio',
      recordId: 'rec-1',
      sourceNodeId: 'src-a',
    })
    expect(anchorDone.data.seedAudioTransform.videoNodeId).toBeUndefined()
    expect(anchorDone.data.seedAudioTransform.derivedNodeIds).toHaveLength(2)
  })

  it('用户态翻配（默认 includeVideo）：include 带 video_url，派生音轨 + 成片 video 且都连到锚点', async () => {
    seedVideoSource()
    generateSeedAudioTransform.mockResolvedValueOnce({
      recordId: 'rec-2',
      tracks: [{ index: 1, url: 'https://cdn.example/dub-1.mp3', type: 'vocals' }],
      subtitles: [{ format: 'srt', url: 'https://cdn.example/zh.srt' }],
      subtitlesSource: [{ format: 'srt', url: 'https://cdn.example/src.srt' }],
      videoUrl: 'https://cdn.example/dub.mp4',
      usage: { durationMs: 20000 },
    })
    const res = await svc.startUserAudioTransform({
      sessionId: 's1',
      userId: 'u1',
      sourceNodeId: 'src-v',
      taskType: 'dubbing_video',
      targetLanguage: 'ja',
      includeVideo: true,
    })
    expect(generateSeedAudioTransform).toHaveBeenCalledWith(
      expect.objectContaining({
        taskType: 'dubbing_video',
        sourceUrl: 'https://cdn.example/src.mp4',
        include: ['subtitles.srt', 'subtitles_source.srt', 'video_url'],
        dubbingConfig: { targetLanguage: 'ja' },
      }),
    )
    const anchorNode = canvas.nodes.find((n) => n.id === res.anchorNodeId)!
    expect(anchorNode.data.title).toBe('视频翻配 · 短片 → 日语')

    await vi.waitFor(() => {
      expect(canvas.nodes.some((n) => n.type === 'video' && n.data?.transformRecordId === 'rec-2')).toBe(
        true,
      )
    })
    const videoNode = canvas.nodes.find((n) => n.type === 'video' && n.data?.transformRecordId === 'rec-2')!
    expect(videoNode.data).toMatchObject({
      title: '翻配成片 · 短片',
      url: 'https://cdn.example/dub.mp4',
      status: 'completed',
      subtitlesUrl: 'https://cdn.example/zh.srt',
      subtitlesSourceUrl: 'https://cdn.example/src.srt',
      seedAudioTaskType: 'dubbing_video',
      transformAnchorNodeId: res.anchorNodeId,
    })
    expect(
      canvas.edges.some((e) => e.source === res.anchorNodeId && e.target === videoNode.id),
    ).toBe(true)
    const anchorDone = canvas.nodes.find((n) => n.id === res.anchorNodeId)!
    expect(anchorDone.data.seedAudioTransform.videoNodeId).toBe(videoNode.id)
    expect(anchorDone.data.seedAudioTransform.derivedNodeIds).toHaveLength(2)
  })

  it('用户态翻配（includeVideo=false）：include 不含 video_url，不派生 成片 video 节点', async () => {
    seedVideoSource()
    generateSeedAudioTransform.mockResolvedValueOnce({
      recordId: 'rec-3',
      tracks: [{ index: 1, url: 'https://cdn.example/dub-1.mp3' }],
      subtitles: [],
      subtitlesSource: [],
      videoUrl: 'https://cdn.example/dub.mp4',
      usage: { durationMs: 20000 },
    })
    const res = await svc.startUserAudioTransform({
      sessionId: 's1',
      userId: 'u1',
      sourceNodeId: 'src-v',
      taskType: 'dubbing_video',
      targetLanguage: 'en',
      includeVideo: false,
    })
    expect(generateSeedAudioTransform).toHaveBeenCalledWith(
      expect.objectContaining({ include: ['subtitles.srt', 'subtitles_source.srt'] }),
    )
    await vi.waitFor(() => {
      expect(canvas.nodes.find((n) => n.id === res.anchorNodeId)?.data.status).toBe('completed')
    })
    expect(canvas.nodes.some((n) => n.data?.transformRecordId === 'rec-3' && n.type === 'video')).toBe(
      false,
    )
    // 画布上仍只有源 video 节点，没有新派生的成片 video
    expect(canvas.nodes.filter((n) => n.type === 'video')).toHaveLength(1)
    const anchorDone = canvas.nodes.find((n) => n.id === res.anchorNodeId)!
    expect(anchorDone.data.seedAudioTransform.videoNodeId).toBeUndefined()
    expect(anchorDone.data.seedAudioTransform.derivedNodeIds).toHaveLength(1)
  })

  it('参数校验失败（4xx）不建锚点、不调 studio', async () => {
    seedAudioSource()
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-a',
        taskType: 'separate_audio',
      }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(canvas.nodes).toHaveLength(1)
    expect(canvas.edges).toHaveLength(0)
    expect(generateSeedAudioTransform).not.toHaveBeenCalled()
  })

  it('源类型不匹配 / 源无 URL / 源不存在 ⇒ 4xx', async () => {
    seedAudioSource()
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-a',
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
      }),
    ).rejects.toThrow(/源节点必须是 video/)
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'nope',
        taskType: 'separate_audio',
        prompt: 'p',
      }),
    ).rejects.toThrow(/源资产节点不存在/)

    canvas = {
      nodes: [
        { id: 'src-empty', type: 'audio', position: { x: 0, y: 0 }, data: { title: '空' } },
      ],
      edges: [],
    }
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-empty',
        taskType: 'separate_audio',
        prompt: 'p',
      }),
    ).rejects.toThrow(/没有可用 URL/)
  })

  it('翻配传 prompt / 非法语种 / 术语表与外部字幕互斥 ⇒ 4xx（与 agent 路径同源口径）', async () => {
    seedVideoSource()
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-v',
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        prompt: '翻译',
      }),
    ).rejects.toThrow(/不接受提示词/)
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-v',
        taskType: 'dubbing_video',
        targetLanguage: 'zh-CN',
      }),
    ).rejects.toThrow(/target_language 非法/)
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        sourceNodeId: 'src-v',
        taskType: 'dubbing_video',
        targetLanguage: 'ja',
        glossary: [{ source: 'π', target: 'パイ' }],
        customSubtitleUrl: 'https://cdn.example/sub.srt',
      }),
    ).rejects.toThrow(/互斥/)
    expect(canvas.nodes).toHaveLength(1)
  })

  it('非本人会话 ⇒ ForbiddenException', async () => {
    seedAudioSource()
    await expect(
      svc.startUserAudioTransform({
        sessionId: 's1',
        userId: 'other-user',
        sourceNodeId: 'src-a',
        taskType: 'separate_audio',
        prompt: 'p',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('上游失败：studio 抛错 ⇒ 锚点投影 error + 可判读文案（不派生节点）', async () => {
    seedAudioSource()
    generateSeedAudioTransform.mockRejectedValueOnce(new BadRequestException('上游额度不足'))
    const res = await svc.startUserAudioTransform({
      sessionId: 's1',
      userId: 'u1',
      sourceNodeId: 'src-a',
      taskType: 'separate_audio',
      prompt: 'p',
    })
    await vi.waitFor(() => {
      expect(canvas.nodes.find((n) => n.id === res.anchorNodeId)?.data.status).toBe('error')
    })
    const anchor = canvas.nodes.find((n) => n.id === res.anchorNodeId)!
    expect(anchor.data.errorMessage).toBe('上游额度不足')
    expect(canvas.nodes).toHaveLength(2)
  })

  it('agent 路径 startAudioTransform：仍需 pending_confirm 锚点，并补 源→锚点 边', async () => {
    canvas = {
      nodes: [
        {
          id: 'src-a',
          type: 'audio',
          position: { x: 0, y: 0 },
          data: { title: '源音频', url: 'https://cdn.example/src.mp3', status: 'completed' },
        },
        {
          id: 'anchor-1',
          type: 'audio',
          position: { x: 300, y: 0 },
          data: {
            status: 'pending_confirm',
            prompt: '锚点上的拆分策略',
            audioModel: 'doubao-seed-audio-1-5',
          },
        },
      ],
      edges: [],
    }
    // 非 pending_confirm 锚点仍被拒绝
    canvas.nodes[1].data.status = 'completed'
    await expect(
      svc.startAudioTransform({
        sessionId: 's1',
        userId: 'u1',
        nodeId: 'anchor-1',
        sourceNodeId: 'src-a',
        taskType: 'separate_audio',
        prompt: 'p',
      }),
    ).rejects.toThrow(/pending_confirm/)

    canvas.nodes[1].data.status = 'pending_confirm'
    const res = await svc.startAudioTransform({
      sessionId: 's1',
      userId: 'u1',
      nodeId: 'anchor-1',
      sourceNodeId: 'src-a',
      taskType: 'separate_audio',
      prompt: 'p',
    })
    expect(res).toMatchObject({ status: 'generating', async: true })
    expect(canvas.edges.some((e) => e.source === 'src-a' && e.target === 'anchor-1')).toBe(true)
    await vi.waitFor(() => {
      expect(canvas.nodes.find((n) => n.id === 'anchor-1')?.data.status).toBe('completed')
    })
    const derived = canvas.nodes.filter((n) => n.data?.transformRecordId === 'rec-1')
    expect(derived.length).toBe(2)
    for (const d of derived) {
      expect(canvas.edges.some((e) => e.source === 'anchor-1' && e.target === d.id)).toBe(true)
    }
  })
})
