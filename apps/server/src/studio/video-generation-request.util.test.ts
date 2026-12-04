/** @vitest-environment node */
import { BadRequestException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { VideoGenerationGateError } from '@lnkpi/agent'
import {
  buildCanonicalVideoRequestFromBody,
  videoGateRejection,
  resolveVideoStartRequest,
} from './video-generation-request.util'

function canvasNode(
  id: string,
  type: 'image' | 'text' | 'video',
  data: Record<string, unknown>,
) {
  return { id, type, position: { x: 0, y: 0 }, data }
}

describe('resolveVideoStartRequest', () => {
  it('uses canvas node when session canvas is available', () => {
    const { request } = resolveVideoStartRequest({
      body: { prompt: 'ignored' },
      sessionId: 's1',
      nodeId: 'v1',
      canvas: {
        nodes: [
          {
            id: 'v1',
            type: 'video',
            position: { x: 0, y: 0 },
            data: {
              prompt: '来自节点',
              localRefs: [
                {
                  id: 'a1',
                  mediaType: 'image',
                  sourceKind: 'upload',
                  label: '图',
                  url: 'https://cdn.example/a.png',
                },
              ],
            },
          },
        ],
        edges: [],
      },
    })
    expect(request.prompt).toBe('来自节点')
    expect(request.refs[0]?.url).toBe('https://cdn.example/a.png')
  })

  it('falls back to request body when canvas node missing', () => {
    const { request } = resolveVideoStartRequest({
      body: {
        prompt: 'body prompt',
        duration: 15,
        refs: [{ refKey: 'I1', mediaType: 'image', url: 'https://cdn.example/b.png' }],
        sessionId: 's1',
        nodeId: 'v1',
      },
    })
    expect(request.prompt).toBe('body prompt')
    expect(request.videoSettings.duration).toBe(15)
  })

  it('keeps body prompt when canvas exists but video node and P block are absent', () => {
    const { request } = resolveVideoStartRequest({
      body: { prompt: 'body prompt' },
      sessionId: 's1',
      nodeId: 'video-v',
      canvas: {
        nodes: [canvasNode('image-i0', 'image', { prompt: 'I0' })],
        edges: [],
      },
    })
    expect(request.prompt).toBe('body prompt')
  })

  it('replaces video node snapshot with live text-p prompt', () => {
    const { request } = resolveVideoStartRequest({
      body: { prompt: 'OLD' },
      sessionId: 's1',
      nodeId: 'video-v',
      canvas: {
        nodes: [
          canvasNode('image-i0', 'image', { prompt: 'I0' }),
          canvasNode('image-look-0', 'image', { prompt: 'LOOK' }),
          canvasNode('text-p', 'text', { prompt: 'NEW SCRIPT' }),
          canvasNode('video-v', 'video', { prompt: 'OLD' }),
        ],
        edges: [],
        compositionRunGroup: {
          nodeIds: ['image-i0', 'image-look-0', 'text-p', 'video-v'],
          dumpHash: 'h1',
          createdAt: '2026-09-16T00:00:00.000Z',
        },
      },
    })
    expect(request.prompt).toBe('NEW SCRIPT')
  })

  it('throws when composition text-p is empty', () => {
    expect(() =>
      resolveVideoStartRequest({
        body: { prompt: 'OLD' },
        sessionId: 's1',
        nodeId: 'video-v',
        canvas: {
          nodes: [
            canvasNode('text-p', 'text', { prompt: '' }),
            canvasNode('video-v', 'video', { prompt: 'OLD' }),
          ],
          edges: [],
          compositionRunGroup: {
            nodeIds: ['text-p', 'video-v'],
            dumpHash: 'h1',
            createdAt: '2026-09-16T00:00:00.000Z',
          },
        },
      }),
    ).toThrow(BadRequestException)
    expect(() =>
      resolveVideoStartRequest({
        body: { prompt: 'OLD' },
        sessionId: 's1',
        nodeId: 'video-v',
        canvas: {
          nodes: [
            canvasNode('text-p', 'text', { prompt: '' }),
            canvasNode('video-v', 'video', { prompt: 'OLD' }),
          ],
          edges: [],
          compositionRunGroup: {
            nodeIds: ['text-p', 'video-v'],
            dumpHash: 'h1',
            createdAt: '2026-09-16T00:00:00.000Z',
          },
        },
      }),
    ).toThrow('分镜还是空的，写好后再生成视频。')
  })

  it('keeps non-composition video prompt when stray text-p exists', () => {
    const { request } = resolveVideoStartRequest({
      body: { prompt: 'body prompt' },
      sessionId: 's1',
      nodeId: 'video-other',
      canvas: {
        nodes: [
          canvasNode('text-p', 'text', { prompt: 'COMPOSITION SCRIPT' }),
          canvasNode('video-other', 'video', { prompt: 'OWN PROMPT' }),
        ],
        edges: [],
        compositionRunGroup: {
          nodeIds: ['text-p', 'video-v'],
          dumpHash: 'h1',
          createdAt: '2026-09-16T00:00:00.000Z',
        },
      },
    })
    expect(request.prompt).toBe('OWN PROMPT')
  })

  it('does not throw empty P for a video outside the run group', () => {
    const { request } = resolveVideoStartRequest({
      body: { prompt: 'body prompt' },
      sessionId: 's1',
      nodeId: 'video-other',
      canvas: {
        nodes: [
          canvasNode('text-p', 'text', { prompt: '' }),
          canvasNode('video-other', 'video', { prompt: 'OWN PROMPT' }),
        ],
        edges: [],
        compositionRunGroup: {
          nodeIds: ['text-p', 'video-v'],
          dumpHash: 'h1',
          createdAt: '2026-09-16T00:00:00.000Z',
        },
      },
    })
    expect(request.prompt).toBe('OWN PROMPT')
  })
})

describe('buildCanonicalVideoRequestFromBody', () => {
  it('infers image_to_video when refs contain image', () => {
    const req = buildCanonicalVideoRequestFromBody({
      prompt: 'x',
      refs: [{ refKey: 'I1', mediaType: 'image', url: 'https://x/y.png' }],
    })
    expect(req.videoMode).toBe('image_to_video')
  })

  it('passes seed and negativePrompt from body', () => {
    const req = buildCanonicalVideoRequestFromBody({
      prompt: 'x',
      seed: 42.7,
      negativePrompt: ' watermark ',
    })
    expect(req.seed).toBe(42)
    expect(req.negativePrompt).toBe('watermark')
  })

  it('第3刀：透传 videoTaskType 与 draft（缺省不出现）', () => {
    const req = buildCanonicalVideoRequestFromBody({
      prompt: 'x',
      videoTaskType: ' edit ',
      draft: true,
    })
    expect(req.videoTaskType).toBe('edit')
    expect(req.draft).toBe(true)
    const plain = buildCanonicalVideoRequestFromBody({ prompt: 'x' })
    expect(plain.videoTaskType).toBeUndefined()
    expect(plain.draft).toBeUndefined()
  })

  it('D-H1 热修：edit/extend + duration=-1 保留（canonical 不再折叠）', () => {
    const edit = buildCanonicalVideoRequestFromBody({
      prompt: 'x',
      videoTaskType: 'edit',
      duration: -1,
    })
    expect(edit.videoSettings.duration).toBe(-1)
    const extend = buildCanonicalVideoRequestFromBody({
      prompt: 'x',
      videoTaskType: 'extend',
      duration: -1,
    })
    expect(extend.videoSettings.duration).toBe(-1)
  })

  it('D-H1 回归锁：非 edit/extend 的 -1 与缺省时长仍折 5（不扩散）', () => {
    expect(
      buildCanonicalVideoRequestFromBody({ prompt: 'x', duration: -1 }).videoSettings.duration,
    ).toBe(5)
    expect(
      buildCanonicalVideoRequestFromBody({ prompt: 'x', videoTaskType: 'auto', duration: -1 })
        .videoSettings.duration,
    ).toBe(5)
    expect(
      buildCanonicalVideoRequestFromBody({ prompt: 'x', videoTaskType: 'edit' }).videoSettings
        .duration,
    ).toBe(5)
    expect(
      buildCanonicalVideoRequestFromBody({ prompt: 'x', videoTaskType: 'edit', duration: 8 })
        .videoSettings.duration,
    ).toBe(8)
  })
})

describe('videoGateRejection（D-H2 热修）', () => {
  it('门禁域错误 → BadRequestException 带原文；其余错误 undefined', () => {
    const gate = videoGateRejection(new VideoGenerationGateError('编辑任务时长须为 -1（跟随参考视频时长）'))
    expect(gate).toBeInstanceOf(BadRequestException)
    expect(gate?.message).toContain('-1')
    expect(videoGateRejection(new Error('boom'))).toBeUndefined()
    expect(videoGateRejection(undefined)).toBeUndefined()
  })
})
