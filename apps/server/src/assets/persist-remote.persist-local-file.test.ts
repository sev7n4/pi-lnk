import { writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServiceUnavailableException } from '@nestjs/common'
import { PersistRemoteService } from './persist-remote.service'
import { parseUserAssetMetadata } from './build-user-asset-metadata'
import { UnconfiguredStorageAdapter } from '../storage/unconfigured.storage-adapter'

/** persistLocalFile（规格 2027-01-01 §8.4）：本地临时文件 → 平台存储 + UserAsset（含 webContent 元数据）。 */
describe('PersistRemoteService.persistLocalFile', () => {
  let dir: string
  let filePath: string
  let putStream: ReturnType<typeof vi.fn>
  let userAssetUpsert: ReturnType<typeof vi.fn>
  let service: PersistRemoteService

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'lnkpi-persist-local-'))
    filePath = join(dir, 'doc.md')
    await writeFile(filePath, '# 标题\n\n正文', 'utf8')
    putStream = vi.fn(async () => ({
      publicUrl: 'https://cdn.example/users/u1/assets/2027/abc.md',
    }))
    userAssetUpsert = vi.fn(async () => ({ id: 'asset-local-1' }))
    const prisma = { userAsset: { upsert: userAssetUpsert } }
    service = new PersistRemoteService(prisma as never, {} as never, { putStream } as never)
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('上传流到对象存储并 upsert UserAsset：kind=text 落库，metadata 带 storageTier/objectKey/webContent', async () => {
    const res = await service.persistLocalFile({
      userId: 'u1',
      kind: 'text',
      filePath,
      ext: '.md',
      contentType: 'text/markdown; charset=utf-8',
      label: '测试文档',
      metadata: {
        sourceUrl: 'https://example.com/a',
        platform: 'web',
        extractor: 'readability',
        title: '测试文档',
        charCount: 12,
        chapterCount: 1,
        fetchedAt: '2027-01-01T00:00:00.000Z',
      },
    })
    expect(res).toEqual({
      persistedUrl: 'https://cdn.example/users/u1/assets/2027/abc.md',
      assetId: 'asset-local-1',
      storageTier: 'persisted',
    })
    expect(putStream).toHaveBeenCalledTimes(1)
    const putArg = putStream.mock.calls[0]![0] as {
      key: string
      contentType: string
      contentLength: number
      body: unknown
    }
    expect(putArg.key).toMatch(/^users\/u1\/assets\/\d{4}\/[a-f0-9]+\.md$/)
    expect(putArg.contentType).toBe('text/markdown; charset=utf-8')
    expect(putArg.contentLength).toBeGreaterThan(0)

    const upsertArg = userAssetUpsert.mock.calls[0]![0] as {
      where: { userId_url: { userId: string; url: string } }
      create: { kind: string; label: string; metadata: string }
    }
    expect(upsertArg.where.userId_url.url).toBe('https://cdn.example/users/u1/assets/2027/abc.md')
    expect(upsertArg.create.kind).toBe('text')
    expect(upsertArg.create.label).toBe('测试文档')
    const meta = parseUserAssetMetadata(upsertArg.create.metadata)
    expect(meta?.storageTier).toBe('persisted')
    expect(meta?.webContent?.sourceUrl).toBe('https://example.com/a')
    expect(meta?.webContent?.charCount).toBe(12)
    expect(meta?.webContent?.fetchedAt).toBe('2027-01-01T00:00:00.000Z')
  })

  it('ext 缺少前导点自动补点', async () => {
    await service.persistLocalFile({
      userId: 'u1',
      kind: 'video',
      filePath,
      ext: 'mp4',
      contentType: 'video/mp4',
    })
    const putArg = putStream.mock.calls[0]![0] as { key: string }
    expect(putArg.key.endsWith('.mp4')).toBe(true)
  })

  it('存储未启用（UnconfiguredStorageAdapter）→ 503', async () => {
    const unconfigured = new PersistRemoteService(
      { userAsset: { upsert: userAssetUpsert } } as never,
      {} as never,
      new UnconfiguredStorageAdapter() as never,
    )
    await expect(
      unconfigured.persistLocalFile({
        userId: 'u1',
        kind: 'text',
        filePath,
        ext: '.md',
        contentType: 'text/markdown',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException)
  })
})
