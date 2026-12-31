import 'reflect-metadata'
import { ForbiddenException } from '@nestjs/common'
import { mkdir, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import {
  collectUrlsFromCanvasData,
  contentDispositionAttachment,
  MediaService,
  openDownloadStream,
  sanitizeFilename,
} from './media.service'
import { PrismaService } from '../prisma/prisma.service'

const uploadsRoot = join(process.cwd(), 'uploads')

describe('collectUrlsFromCanvasData', () => {
  it('collects node url and images array', () => {
    const urls = collectUrlsFromCanvasData(
      JSON.stringify({
        nodes: [
          { data: { url: 'https://cdn.example/a.png' } },
          { data: { images: ['https://cdn.example/b.png'] } },
        ],
      }),
    )
    expect(urls).toEqual(['https://cdn.example/a.png', 'https://cdn.example/b.png'])
  })
})

describe('MediaService.resolveDownloadSource', () => {
  let service: MediaService
  const findManySessions = vi.fn()
  const findManyMaterials = vi.fn()
  const findManyRecords = vi.fn()

  beforeEach(async () => {
    vi.clearAllMocks()
    process.env.API_PUBLIC_URL = 'http://119.29.173.89:8888'
    await mkdir(join(uploadsRoot, 'u1'), { recursive: true })
    await writeFile(join(uploadsRoot, 'u1', 'pic.png'), Buffer.from('png'))

    findManySessions.mockResolvedValue([
      {
        canvasData: JSON.stringify({
          nodes: [{ data: { url: 'https://platform-outputs.example/out.png' } }],
        }),
      },
    ])
    findManyMaterials.mockResolvedValue([])
    findManyRecords.mockResolvedValue([])

    const moduleRef = await Test.createTestingModule({
      providers: [
        MediaService,
        {
          provide: PrismaService,
          useValue: {
            session: { findMany: findManySessions },
            material: { findMany: findManyMaterials },
            generationRecord: { findMany: findManyRecords },
          },
        },
      ],
    }).compile()
    service = moduleRef.get(MediaService)
  })

  afterEach(async () => {
    await rm(join(uploadsRoot, 'u1'), { recursive: true, force: true })
  })

  it('allows owned upload file on disk', async () => {
    const source = await service.resolveDownloadSource(
      'u1',
      '/api/uploads/u1/pic.png',
      'pic.png',
    )
    expect(source.kind).toBe('disk')
    if (source.kind === 'disk') {
      expect(source.absPath).toContain('pic.png')
    }
  })

  it('rejects upload file owned by another user', async () => {
    await expect(
      service.resolveDownloadSource('u2', '/api/uploads/u1/pic.png'),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('allows upstream url present in session canvas', async () => {
    const source = await service.resolveDownloadSource(
      'u1',
      'https://platform-outputs.example/out.png',
    )
    expect(source.kind).toBe('remote')
  })

  it('rejects upstream url not in user canvas', async () => {
    await expect(
      service.resolveDownloadSource('u1', 'https://evil.example/x.png'),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('rejects private IP SSRF targets', async () => {
    findManySessions.mockResolvedValue([
      {
        canvasData: JSON.stringify({
          nodes: [{ data: { url: 'http://127.0.0.1:3000/x.png' } }],
        }),
      },
    ])
    await expect(
      service.resolveDownloadSource('u1', 'http://127.0.0.1:3000/x.png'),
    ).rejects.toThrow(/private|localhost|HTTP/i)
  })
})

describe('sanitizeFilename', () => {
  it('strips unsafe characters from basename', () => {
    expect(sanitizeFilename('a/b?c*.png')).toBe('b_c_.png')
  })
})

describe('contentDispositionAttachment', () => {
  it('keeps filename= ASCII-only for CJK names', () => {
    const header = contentDispositionAttachment('让模特换上产品图.png')
    expect(header).toMatch(/^attachment; filename="[^"]+"; filename\*=UTF-8''/)
    expect(header).toContain(encodeURIComponent('让模特换上产品图.png'))
    const quoted = header.match(/filename="([^"]*)"/)?.[1] ?? ''
    expect(quoted).toMatch(/^[\x20-\x7E]+$/)
    expect(quoted).not.toBe('')
  })

  it('preserves ASCII filename in filename=', () => {
    expect(contentDispositionAttachment('product-shot.png')).toBe(
      'attachment; filename="product-shot.png"; filename*=UTF-8\'\'product-shot.png',
    )
  })
})

describe('openDownloadStream 超时护栏', () => {
  it('外部上游挂起时由 AbortSignal 超时终止，不占死 worker 槽', async () => {
    // AbortSignal.timeout 用的是原生 libuv 计时器，fake timers 无法推进；
    // 这里以受控 signal 替代，验证「超时信号接线 + 上游挂起时可中断」这一生产行为。
    // 清掉代理环境：本用例验的是「单一出口下超时信号接线」，出网直连降级另有专测。
    const envKeys = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const
    const savedEnv: Record<string, string | undefined> = {}
    for (const k of envKeys) {
      savedEnv[k] = process.env[k]
      delete process.env[k]
    }
    const controller = new AbortController()
    let capturedSignal: AbortSignal | null | undefined
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal
      return new Promise((_resolve, reject) => {
        capturedSignal?.addEventListener('abort', () => {
          reject(capturedSignal?.reason ?? new Error('aborted'))
        })
      })
    })
    try {
      const pending = openDownloadStream({
        kind: 'remote',
        fetchUrl: 'https://platform-outputs.example/hanging.mp4',
        filename: 'hanging.mp4',
      })
      expect(timeoutSpy).toHaveBeenCalledWith(180_000)
      // boundedFetch 中转信号（外层 AbortSignal.timeout → fetch 收到的 signal），
      // 断言存在真实 signal 且 abort 能透传到 fetch（不是身份相等）。
      expect(capturedSignal).toBeInstanceOf(AbortSignal)
      controller.abort(new Error('download timed out'))
      await expect(pending).rejects.toThrow('download timed out')
    } finally {
      fetchSpy.mockRestore()
      timeoutSpy.mockRestore()
      for (const k of envKeys) {
        if (savedEnv[k] === undefined) delete process.env[k]
        else process.env[k] = savedEnv[k]
      }
    }
  })
})
