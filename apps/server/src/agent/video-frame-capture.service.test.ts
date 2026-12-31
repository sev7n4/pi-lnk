import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { VideoFrameCaptureService, type FrameCaptureRuntime } from './video-frame-capture.service'

/** 最小合法 PNG（PNG 签名 + IHDR 320x180），用于 parsePngDimensions 真校验。 */
function buildPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

const VIDEO_NODE = { id: 'v1', type: 'video', data: { url: '/api/uploads/u1/a.mp4', title: '镜头一' } }
const SOURCE_URL = '/api/uploads/u1/a.mp4'

function fakeDeps(opts: { nodes?: Array<{ id: string; type: string; data: Record<string, unknown> }>; extract?: (atSec: number, outPath: string) => Promise<void> } = {}) {
  const state = {
    nodes: opts.nodes ?? [VIDEO_NODE],
    edges: [] as Array<{ id: string; source: string; target: string }>,
  }
  const session = { canvasData: JSON.stringify(state), stagedActions: null }
  const generationCreate = vi.fn(async () => ({ id: 'gen_should_not_exist' }))
  const tx = {
    session: {
      findUnique: async () => session,
      update: async ({ data }: { data: { canvasData: string } }) => {
        session.canvasData = data.canvasData
        const parsed = JSON.parse(data.canvasData) as typeof state
        state.nodes = parsed.nodes
        state.edges = parsed.edges
      },
    },
  }
  const prisma = {
    session: { findFirst: async ({ where }: { where: { userId: string } }) => (where.userId === 'u1' ? session : null) },
    generationRecord: { create: generationCreate },
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'vfc-test-'))
  writeFileSync(join(tempRoot, 'dummy.mp4'), Buffer.from('fake-video-bytes'))
  let idSeq = 0
  const extractSpy = vi.fn(async (_local: string, atSec: number, outPath: string) => {
    if (opts.extract) await opts.extract(atSec, outPath)
    else {
      const { writeFile } = await import('fs/promises')
      await writeFile(outPath, buildPng(320, 180))
    }
  })
  const runtime: FrameCaptureRuntime = {
    probe: async () => ({ fps: 25, width: 320, height: 180, durationSec: 3 }),
    extract: extractSpy,
    uploadsRoot: tempRoot,
    tempRoot,
    newId: () => `job${++idSeq}`,
    nowIso: () => '2026-12-31T00:00:00.000Z',
  }
  const media = {
    resolveDownloadSource: vi.fn(async (_userId: string, url: string) => {
      if (url !== SOURCE_URL) throw new Error('forbidden')
      return { kind: 'disk' as const, absPath: join(tempRoot, 'dummy.mp4'), filename: 'a.mp4' }
    }),
  }
  const persist = {
    persistRemote: vi.fn(async (input: { url: string }) => ({ persistedUrl: input.url, assetId: 'a1', storageTier: 'upload' as const })),
  }
  return {
    service: new VideoFrameCaptureService(prisma as never, media as never, persist as never, runtime),
    state, session, generationCreate, extractSpy, media, persist, tempRoot,
    cleanup: () => rmSync(tempRoot, { recursive: true, force: true }),
  }
}

describe('VideoFrameCaptureService（spec §6.3 / AC1–AC10）', () => {
  const saved = process.env.VIDEO_FRAME_CAPTURE_ENABLED
  beforeEach(() => { process.env.VIDEO_FRAME_CAPTURE_ENABLED = 'true' })
  afterEach(() => {
    if (saved === undefined) delete process.env.VIDEO_FRAME_CAPTURE_ENABLED
    else process.env.VIDEO_FRAME_CAPTURE_ENABLED = saved
  })

  it('能力位关闭 ⇒ 503，零画布写入', async () => {
    delete process.env.VIDEO_FRAME_CAPTURE_ENABLED
    const d = fakeDeps()
    try {
      await expect(d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'first' }))
        .rejects.toThrow('视频帧截取能力未启用')
      expect(d.state.nodes.length).toBe(1)
    } finally { d.cleanup() }
  })

  it('首帧/尾帧走服务端精确时刻，尾帧 = 2.96（第 74 帧），PNG 实测 + 治理写回 + 零 GenerationRecord', async () => {
    const d = fakeDeps()
    try {
      const first = await d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'first' })
      expect(first).toMatchObject({ ok: true, atSec: 0, frameIndex: 0, deduped: false, width: 320, height: 180 })
      expect(d.extractSpy.mock.calls[0]?.[1]).toBe(0)

      const last = await d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'last' })
      expect(last).toMatchObject({ ok: true, atSec: 2.96, frameIndex: 74, deduped: false })
      expect(d.extractSpy.mock.calls[1]?.[1]).toBe(2.96)

      const frames = d.state.nodes.filter((n) => n.data.frameCapture)
      expect(frames.length).toBe(2)
      expect(frames[1]?.data.frameCapture).toMatchObject({
        mode: 'last', atSec: 2.96, frameIndex: 74, sourceNodeId: 'v1', sourceUrl: SOURCE_URL,
      })
      expect(d.state.edges).toHaveLength(2)
      expect(d.state.edges[1]).toMatchObject({ source: 'v1', target: last.nodeId })
      expect(d.generationCreate).not.toHaveBeenCalled()
      expect(d.persist.persistRemote).toHaveBeenCalledTimes(2)
    } finally { d.cleanup() }
  })

  it('同 sourceUrl + quantizedAt 二次调用 deduped:true，画布仅 1 个帧节点（幂等）', async () => {
    const d = fakeDeps()
    try {
      const a = await d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'at', atSec: 2.96 })
      const b = await d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'at', atSec: 2.9600001 })
      expect(b.deduped).toBe(true)
      expect(b.nodeId).toBe(a.nodeId)
      expect(d.state.nodes.filter((n) => n.data.frameCapture)).toHaveLength(1)
      expect(d.extractSpy).toHaveBeenCalledTimes(1)
    } finally { d.cleanup() }
  })

  it('跨账号 / 非 video 节点 / 伪造裸 URL 全部拒绝且零画布写入', async () => {
    const d = fakeDeps({ nodes: [VIDEO_NODE, { id: 'i1', type: 'image', data: { url: '/api/uploads/u1/x.png' } }] })
    try {
      await expect(d.service.capture({ sessionId: 's1', userId: 'u2', nodeId: 'v1', mode: 'first' }))
        .rejects.toThrow('无权访问')
      await expect(d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'i1', mode: 'first' }))
        .rejects.toThrow('unsupported_source_type:image')
      await expect(d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'at', atSec: 9 }))
        .rejects.toThrow('invalid_at_sec')
      expect(d.state.nodes.filter((n) => n.data.frameCapture)).toHaveLength(0)
    } finally { d.cleanup() }
  })

  it('播放头落在图片/空隙 ⇒ playhead_not_on_video，不创建节点', async () => {
    const timeline = {
      version: 1 as const, clipCount: 2, trackOrder: ['v1', 'i1'],
      tracks: [
        { nodeId: 'v1', type: 'video' as const, title: 'v', url: SOURCE_URL, durationSec: 1.5, startSec: 0 },
        { nodeId: 'i1', type: 'image' as const, title: 'i', url: '/api/uploads/u1/i.png', durationSec: 1, startSec: 1.5 },
      ],
      export: { fileName: 'x.mp4', resolution: '1080p' as const, format: 'mp4' as const, volume: 1, muted: false, keepFullAudioTail: false },
    }
    const before = JSON.stringify(timeline)
    const d = fakeDeps({ nodes: [VIDEO_NODE, { id: 'vt_1', type: 'video', data: { timeline } }] })
    try {
      await expect(d.service.capture({
        sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'current', scope: 'timeline',
        timelineNodeId: 'vt_1', playheadSec: 1.8,
      })).rejects.toThrow('playhead_not_on_video')
      expect(d.state.nodes.filter((n) => n.data.frameCapture)).toHaveLength(0)
      expect(JSON.stringify(d.state.nodes.find((n) => n.id === 'vt_1')?.data.timeline)).toBe(before)
      expect(d.extractSpy).not.toHaveBeenCalled()
    } finally { d.cleanup() }
  })

  it('ffmpeg 返回 0 但未产出文件 ⇒ 必须失败且零画布写入（F0 spike 实证 EOF seek 空产物）', async () => {
    // F0 spike：`-ss` 到 EOF 时 ffmpeg 退出码为 0 但**不产出文件**。
    // ⇒ 不能只信退出码，必须校验产物真实存在且合法（否则会落库一个坏帧节点）。
    const d = fakeDeps({ extract: async () => { /* 故意不写 outPath */ } })
    try {
      await expect(d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'first' }))
        .rejects.toThrow('frame_extraction_failed')
      expect(d.state.nodes.filter((n) => n.data.frameCapture)).toHaveLength(0)
      expect(d.persist.persistRemote).not.toHaveBeenCalled()
      expect(d.generationCreate).not.toHaveBeenCalled()
    } finally { d.cleanup() }
  })

  it('产出的 PNG 非法（尺寸为 0）⇒ 必须失败且零画布写入', async () => {
    const d = fakeDeps({ extract: async (_at: number, outPath: string) => {
      const { writeFile } = await import('fs/promises')
      await writeFile(outPath, buildPng(0, 0))
    } })
    try {
      await expect(d.service.capture({ sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'first' }))
        .rejects.toThrow('frame_extraction_failed')
      expect(d.state.nodes.filter((n) => n.data.frameCapture)).toHaveLength(0)
      expect(d.persist.persistRemote).not.toHaveBeenCalled()
    } finally { d.cleanup() }
  })

  it('scope=timeline 命中片段换算源时刻，草稿 data.timeline 字节不变', async () => {
    const timeline = {
      version: 1 as const, clipCount: 1, trackOrder: ['v1'],
      tracks: [{ nodeId: 'v1', type: 'video' as const, title: 'v', url: SOURCE_URL, durationSec: 1.5, startSec: 0, sourceInSec: 1, sourceOutSec: 2.5 }],
      export: { fileName: 'x.mp4', resolution: '1080p' as const, format: 'mp4' as const, volume: 1, muted: false, keepFullAudioTail: false },
    }
    const before = JSON.stringify(timeline)
    const d = fakeDeps({ nodes: [VIDEO_NODE, { id: 'vt_1', type: 'video', data: { timeline } }] })
    try {
      const res = await d.service.capture({
        sessionId: 's1', userId: 'u1', nodeId: 'v1', mode: 'current', scope: 'timeline',
        timelineNodeId: 'vt_1', playheadSec: 0.6,
      })
      expect(res).toMatchObject({ ok: true, frameIndex: 40, atSec: 1.6 })
      expect(JSON.stringify(d.state.nodes.find((n) => n.id === 'vt_1')?.data.timeline)).toBe(before)
    } finally { d.cleanup() }
  })
})
