import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BadRequestException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { CryptoService } from './crypto.service'
import { ChannelEgressError } from './outbound-fetch'
import { formatPullModelsFetchError, ProviderService } from './provider.service'
import { WebdavService } from './webdav.service'
import { PrismaService } from '../prisma/prisma.service'
import { encodeChannelModel, STUDIO_MODEL_CATALOG } from '@lnkpi/shared'

/** 平台渠道镜像可见目录 = 排除 BYOK 专属 `ark-http`（Seed-Audio 1.5，平台渠道未开放）。 */
const PLATFORM_CATALOG = STUDIO_MODEL_CATALOG.filter((e) => e.providerBinding !== 'ark-http')

type ChannelRow = {
  id: string
  userId: string | null
  name: string
  apiFormat: string
  baseUrl: string
  encryptedApiKey: string | null
  iv: string | null
  authTag: string | null
  keyVersion: number
  models: string
  createdAt: Date
  updatedAt: Date
}

type PreferencesRow = {
  userId: string
  selectableImageModels: string
  selectableVideoModels: string
  selectableTextModels: string
  selectableAudioModels: string
  disabledModels: string
  defaultImageModel: string
  defaultVideoModel: string
  defaultTextModel: string
  defaultAudioModel: string
  canvasImageCount: number
  defaultImageAspect: string
  defaultImageResolution: string
  defaultVideoAspect: string
  defaultVideoDuration: number
  defaultVideoResolution: string
  defaultVideoCrop: string
  audioVoice: string
  audioFormat: string
  audioSpeed: number
  audioInstructions: string | null
  systemPrompt: string | null
  /** 授权自动生成（manual = 未授权缺省 / auto = 已授权）。 */
  autoApproveGenerations: string
}

type WebdavRow = {
  userId: string
  url: string
  directory: string
  username: string
  encryptedPassword: string | null
  iv: string | null
  authTag: string | null
  keyVersion: number
  connectionMode: string
  lastSyncedAt: Date | null
}

type SessionRow = {
  id: string
  userId: string
  title: string
  createdAt: Date
  updatedAt: Date
}

function createMemoryPrisma() {
  const channels = new Map<string, ChannelRow>()
  const preferences = new Map<string, PreferencesRow>()
  const webdav = new Map<string, WebdavRow>()
  const sessions = new Map<string, SessionRow>()
  // S2-1b：ensurePlatformChannel 版本触发 + bootstrap 目录下发依赖模型目录/版本表。
  // 内存实现（播种由 store 的 refreshModelCatalogCache 驱动 create 写入）。
  const catalogEntries: {
    id: string
    modelKey: string
    displayName: string
    gatewayModelId: string
    modality: string
    providerBinding: string
    audioKind: string | null
    voices: string | null
    params: string
    defaults: string | null
    deletedAt: Date | null
    createdAt: Date
    updatedAt: Date
  }[] = []
  const catalogVersionRows = new Map<string, { id: string; version: number; updatedAt: Date }>()
  let catalogSeq = 0
  let seq = 0

  return {
    _sessions: sessions,
    _channels: channels,
    _preferences: preferences,
    providerChannel: {
      findUnique: async ({ where }: { where: { id?: string } }) => {
        if (where.id) return channels.get(where.id) ?? null
        return null
      },
      findFirst: async ({
        where,
      }: {
        where: { id?: string; userId?: string | null; name?: string }
      }) => {
        for (const row of channels.values()) {
          if (where.id && row.id !== where.id) continue
          if ('userId' in where && row.userId !== where.userId) continue
          if (where.name && row.name !== where.name) continue
          return row
        }
        return null
      },
      findMany: async ({
        where,
      }: { where?: { userId?: string | null }; orderBy?: unknown } = {}) => {
        return [...channels.values()].filter((row) => {
          if (!where) return true
          if ('userId' in where && row.userId !== where.userId) return false
          return true
        })
      },
      create: async ({ data }: { data: Omit<ChannelRow, 'createdAt' | 'updatedAt'> & Partial<ChannelRow> }) => {
        const now = new Date()
        const row: ChannelRow = {
          id: data.id ?? `ch_${++seq}`,
          userId: data.userId ?? null,
          name: data.name,
          apiFormat: data.apiFormat,
          baseUrl: data.baseUrl,
          encryptedApiKey: data.encryptedApiKey ?? null,
          iv: data.iv ?? null,
          authTag: data.authTag ?? null,
          keyVersion: data.keyVersion ?? 1,
          models: data.models,
          createdAt: now,
          updatedAt: now,
        }
        channels.set(row.id, row)
        return row
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string }
        data: Partial<ChannelRow>
      }) => {
        const existing = channels.get(where.id)
        if (!existing) throw new Error('not found')
        const row = { ...existing, ...data, updatedAt: new Date() }
        channels.set(where.id, row)
        return row
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const existing = channels.get(where.id)
        if (!existing) throw new Error('not found')
        channels.delete(where.id)
        return existing
      },
    },
    modelCatalogVersion: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        catalogVersionRows.get(where.id) ?? null,
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { id: string }
        update: { version: { increment: number } }
        create: { id: string; version: number }
      }) => {
        const existing = catalogVersionRows.get(where.id)
        if (existing) {
          const row = {
            ...existing,
            version: existing.version + update.version.increment,
            updatedAt: new Date(),
          }
          catalogVersionRows.set(where.id, row)
          return row
        }
        const row = { id: create.id, version: create.version, updatedAt: new Date() }
        catalogVersionRows.set(row.id, row)
        return row
      },
    },
    modelCatalogEntry: {
      findMany: async () => [...catalogEntries],
      create: async ({
        data,
      }: {
        data: {
          modelKey: string
          displayName: string
          gatewayModelId: string
          modality: string
          providerBinding: string
          audioKind?: string | null
          voices?: string | null
          params: string
          defaults?: string | null
        }
      }) => {
        const now = new Date()
        const row = {
          id: `mce_${++catalogSeq}`,
          audioKind: data.audioKind ?? null,
          voices: data.voices ?? null,
          defaults: data.defaults ?? null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        }
        catalogEntries.push(row)
        return row
      },
    },
    userAiPreferences: {
      findUnique: async ({ where }: { where: { userId: string } }) =>
        preferences.get(where.userId) ?? null,
      create: async ({ data }: { data: PreferencesRow }) => {
        preferences.set(data.userId, data)
        return data
      },
      update: async ({
        where,
        data,
      }: {
        where: { userId: string }
        data: Partial<PreferencesRow>
      }) => {
        const existing = preferences.get(where.userId)
        if (!existing) throw new Error('not found')
        const row = { ...existing, ...data }
        preferences.set(where.userId, row)
        return row
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { userId: string }
        create: PreferencesRow
        update: Partial<PreferencesRow>
      }) => {
        const existing = preferences.get(where.userId)
        if (!existing) {
          preferences.set(create.userId, create)
          return create
        }
        const row = { ...existing, ...update }
        preferences.set(where.userId, row)
        return row
      },
    },
    userWebdavConfig: {
      findUnique: async ({ where }: { where: { userId: string } }) =>
        webdav.get(where.userId) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { userId: string }
        create: WebdavRow
        update: Partial<WebdavRow>
      }) => {
        const existing = webdav.get(where.userId)
        if (!existing) {
          webdav.set(create.userId, create)
          return create
        }
        const row = { ...existing, ...update }
        webdav.set(where.userId, row)
        return row
      },
      update: async ({
        where,
        data,
      }: {
        where: { userId: string }
        data: Partial<WebdavRow>
      }) => {
        const existing = webdav.get(where.userId)
        if (!existing) throw new Error('not found')
        const row = { ...existing, ...data }
        webdav.set(where.userId, row)
        return row
      },
    },
    session: {
      findMany: async ({
        where,
        select: _select,
      }: {
        where?: { userId?: string }
        orderBy?: unknown
        select?: unknown
      } = {}) => {
        return [...sessions.values()]
          .filter((row) => !where?.userId || row.userId === where.userId)
          .map((row) => ({
            id: row.id,
            title: row.title,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          }))
      },
    },
  }
}

describe('ProviderService', () => {
  const originalKey = process.env.BYOK_ENCRYPTION_KEY_V1
  let svc: ProviderService
  let prisma: ReturnType<typeof createMemoryPrisma>

  beforeEach(async () => {
    process.env.BYOK_ENCRYPTION_KEY_V1 = Buffer.alloc(32, 7).toString('base64')
    prisma = createMemoryPrisma()
    const moduleRef = await Test.createTestingModule({
      providers: [
        ProviderService,
        CryptoService,
        WebdavService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile()
    svc = moduleRef.get(ProviderService)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (originalKey === undefined) {
      delete process.env.BYOK_ENCRYPTION_KEY_V1
    } else {
      process.env.BYOK_ENCRYPTION_KEY_V1 = originalKey
    }
  })

  it('bootstraps platform channel from catalog and default preferences', async () => {
    const result = await svc.bootstrap('u1')
    expect(result.platformChannel.id).toBe('platform')
    expect(result.preferences.defaultImageModel).toBe('platform::agnes-image-2.1-flash')
    expect(result.platformChannel.hasApiKey).toBe(false)
  })

  it('A1：平台渠道 models 条目 availability 原样透传；旧数据缺字段读为 undefined（前端按 unknown 兜底）', async () => {
    // 与 catalogModels() 同源构造（name/capability 对齐 ⇒ sync 判定未落后，不改写），
    // 仅注入两处差异：首个条目置 unavailable（探活器写入形态）、第二个条目删字段（旧数据形态）。
    const seeded = PLATFORM_CATALOG.map((entry, i) => {
      const base = { name: entry.modelKey, capability: entry.modality, availability: 'unknown' as const }
      if (i === 0) return { ...base, availability: 'unavailable' as const }
      if (i === 1) {
        const { availability: _drop, ...oldFormat } = base
        return oldFormat
      }
      return base
    })
    prisma._channels.set('platform', {
      id: 'platform',
      userId: null,
      name: '平台服务',
      apiFormat: 'openai',
      baseUrl: '',
      encryptedApiKey: null,
      iv: null,
      authTag: null,
      keyVersion: 1,
      models: JSON.stringify(seeded),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const boot = await svc.bootstrap('u1')
    const models = boot.platformChannel.models
    expect(models[0]).toMatchObject({ availability: 'unavailable' })
    expect(models[1]).not.toHaveProperty('availability')
  })

  it('stores encrypted apiKey and never returns plaintext', async () => {
    await svc.createChannel('u1', {
      name: 'mine',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-secret',
      models: [],
    })
    const boot = await svc.bootstrap('u1')
    const ch = boot.channels.find((c) => c.name === 'mine')!
    expect(ch.hasApiKey).toBe(true)
    expect(JSON.stringify(boot)).not.toContain('sk-secret')
  })

  it('rejects create/update with unsafe baseUrl as 400', async () => {
    await expect(
      svc.createChannel('u1', {
        name: 'bad',
        apiFormat: 'openai',
        baseUrl: 'http://127.0.0.1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException)

    const ch = await svc.createChannel('u1', {
      name: 'ok',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
    })
    await expect(
      svc.updateChannel('u1', ch.id, { baseUrl: 'https://169.254.169.254' }),
    ).rejects.toBeInstanceOf(BadRequestException)
  })

  it('rejects rename to reserved or duplicate channel name', async () => {
    const a = await svc.createChannel('u1', {
      name: 'alpha',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
    })
    await svc.createChannel('u1', {
      name: 'beta',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
    })

    await expect(svc.updateChannel('u1', a.id, { name: 'platform' })).rejects.toBeInstanceOf(
      BadRequestException,
    )
    await expect(svc.updateChannel('u1', a.id, { name: 'beta' })).rejects.toBeInstanceOf(
      BadRequestException,
    )
  })

  it('rejects pullModels redirects instead of following them', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'pull',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-test',
    })

    const fetchMock = vi.fn().mockResolvedValue({
      status: 302,
      ok: false,
      headers: { get: () => 'https://169.254.169.254/models' },
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(svc.pullModels('u1', ch.id)).rejects.toBeInstanceOf(BadRequestException)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ redirect: 'manual' }),
    )
  })

  it('pullModels infers capability and preserves prior tags', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'pull-cap',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      models: [{ name: 'custom-img', capability: 'image' }],
    })

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        data: [
          { id: 'custom-img' },
          { id: 'dall-e-3' },
          { id: 'gpt-4o' },
          { id: 'kling-v2' },
        ],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const updated = await svc.pullModels('u1', ch.id)
    const byName = Object.fromEntries(updated.models.map((m) => [m.name, m.capability]))
    expect(byName['custom-img']).toBe('image')
    expect(byName['dall-e-3']).toBe('image')
    expect(byName['gpt-4o']).toBe('text')
    expect(byName['kling-v2']).toBe('video')
  })

  it('pullModels retags Agnes 2.5 image/video ids previously stored as text', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'agnes-byok',
      apiFormat: 'openai',
      baseUrl: 'https://apihub.agnes-ai.cn/v1',
      apiKey: 'sk-agnes',
      models: [
        { name: 'agnes-image-2.5-flash', capability: 'text' },
        { name: 'agnes-video-2.5-flash', capability: 'text' },
      ],
    })

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        data: [
          { id: 'agnes-image-2.5-flash' },
          { id: 'agnes-video-2.5-flash' },
          { id: 'agnes-2.5-flash' },
        ],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const updated = await svc.pullModels('u1', ch.id)
    const byName = Object.fromEntries(updated.models.map((m) => [m.name, m.capability]))
    expect(byName['agnes-image-2.5-flash']).toBe('image')
    expect(byName['agnes-video-2.5-flash']).toBe('video')
    expect(byName['agnes-2.5-flash']).toBe('text')
  })

  it('pullModels from MiniMax /v1 keeps official models URL and injects minimax-h3 video', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'minimax-byok',
      apiFormat: 'openai',
      baseUrl: 'https://api.minimax.io/v1',
      apiKey: 'sk-mm',
      models: [{ name: 'minimax-h3', capability: 'video' }],
    })

    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        data: [{ id: 'minimax-M3' }],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const updated = await svc.pullModels('u1', ch.id)
    const calledUrl = String(fetchMock.mock.calls[0][0])
    expect(calledUrl).toBe('https://api.minimax.io/v1/models')
    const byName = Object.fromEntries(updated.models.map((m) => [m.name, m.capability]))
    expect(byName['minimax-M3']).toBe('text')
    expect(byName['minimax-h3']).toBe('video')
  })

  it('pullModels from MiniMax /v1 injects minimax-h3 when the catalog was empty', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'minimax-fresh',
      apiFormat: 'openai',
      baseUrl: 'https://api.minimax.io/v1',
      apiKey: 'sk-mm',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        status: 200,
        ok: true,
        json: async () => ({ data: [{ id: 'minimax-M3' }] }),
      }),
    )
    const updated = await svc.pullModels('u1', ch.id)
    expect(updated.models).toEqual(
      expect.arrayContaining([
        { name: 'minimax-M3', capability: 'text' },
        { name: 'minimax-h3', capability: 'video' },
      ]),
    )
  })

  it('pullModels maps fetch failures to BadRequestException with host hint', async () => {
    const ch = await svc.createChannel('u1', {
      name: 'pull-timeout',
      apiFormat: 'openai',
      baseUrl: 'https://api.apimart.ai/v1',
      apiKey: 'sk-test',
    })
    const timeout = new TypeError('fetch failed')
    ;(timeout as TypeError & { cause: Error }).cause = Object.assign(new Error('Connect Timeout'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout))

    await expect(svc.pullModels('u1', ch.id)).rejects.toThrow(/api\.apimart\.ai/)
    expect(
      formatPullModelsFetchError(
        new ChannelEgressError('api.deepseek.com', '出站代理不可用，直连重试仍失败'),
        'api.deepseek.com',
      ),
    ).toContain('出站代理不可用，直连重试仍失败')
  })

  it('pullAllModels 不吞掉单渠道失败，逐条回传 failures', async () => {
    await svc.createChannel('u1', {
      name: 'ok-channel',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-ok',
    })
    await svc.createChannel('u1', {
      name: 'bad-channel',
      apiFormat: 'openai',
      baseUrl: 'https://api.apimart.ai/v1',
      apiKey: 'sk-bad',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: URL) => {
        if (String(url).includes('apimart')) {
          throw new ChannelEgressError('api.apimart.ai', '出站代理不可用，直连重试仍失败')
        }
        return { status: 200, ok: true, json: async () => ({ data: [{ id: 'gpt-4o' }] }) }
      }),
    )

    const out = await svc.pullAllModels('u1')
    expect(out.channels).toHaveLength(2)
    expect(out.failures).toHaveLength(1)
    expect(out.failures[0]).toMatchObject({ name: 'bad-channel' })
    expect(out.failures[0]!.error).toContain('出站代理不可用')
  })

  it('rejects intranet WebDAV URL on update and test', async () => {
    await expect(
      svc.updateWebdav('u1', { url: 'https://10.0.0.5/webdav' }),
    ).rejects.toBeInstanceOf(BadRequestException)

    await svc.updateWebdav('u1', {
      url: 'https://dav.example.com/webdav',
      directory: 'lnkpi',
      username: 'alice',
      password: 'dav-secret',
    })

    // Force stored URL to an intranet host to exercise test-time SSRF guard
    const row = await prisma.userWebdavConfig.findUnique({ where: { userId: 'u1' } })
    await prisma.userWebdavConfig.update({
      where: { userId: 'u1' },
      data: { ...row!, url: 'https://169.254.169.254/latest' },
    })

    await expect(svc.testWebdav('u1')).rejects.toBeInstanceOf(BadRequestException)
  })

  it('encrypts WebDAV password and bootstrap never returns plaintext', async () => {
    const password = 'webdav-plain-secret'
    const publicCfg = await svc.updateWebdav('u1', {
      url: 'https://dav.example.com/webdav',
      directory: 'lnkpi',
      username: 'alice',
      password,
    })

    expect(publicCfg).toMatchObject({
      url: 'https://dav.example.com/webdav',
      hasPassword: true,
      connectionMode: 'proxy',
    })
    expect(JSON.stringify(publicCfg)).not.toContain(password)

    const stored = await prisma.userWebdavConfig.findUnique({ where: { userId: 'u1' } })
    expect(stored?.encryptedPassword).toBeTruthy()
    expect(stored?.encryptedPassword).not.toBe(password)
    expect(stored?.iv).toBeTruthy()
    expect(stored?.authTag).toBeTruthy()

    const boot = await svc.bootstrap('u1')
    expect(boot.webdav?.hasPassword).toBe(true)
    expect(JSON.stringify(boot)).not.toContain(password)
    expect(boot.webdav && 'password' in boot.webdav).toBe(false)
    expect(boot.webdav && 'encryptedPassword' in boot.webdav).toBe(false)
  })

  it('syncWebdav uploads sessions list JSON without API keys', async () => {
    await svc.createChannel('u1', {
      name: 'mine',
      apiFormat: 'openai',
      baseUrl: 'https://api.openai.com',
      apiKey: 'sk-never-sync',
    })
    await svc.updateWebdav('u1', {
      url: 'https://dav.example.com/webdav',
      directory: 'lnkpi',
      username: 'alice',
      password: 'dav-pass',
    })
    prisma._sessions.set('s1', {
      id: 's1',
      userId: 'u1',
      title: 'Canvas A',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    })

    const fetchMock = vi.fn().mockResolvedValue({ status: 201, ok: true })
    vi.stubGlobal('fetch', fetchMock)

    const result = await svc.syncWebdav('u1')
    expect(result?.lastSyncedAt).toBeInstanceOf(Date)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit]
    expect(init.method).toBe('PUT')
    const body = String(init.body)
    expect(body).toContain('Canvas A')
    expect(body).toContain('"sessions"')
    expect(body).not.toContain('sk-never-sync')
    expect(body).not.toContain('dav-pass')
    expect(body).not.toContain('encryptedApiKey')
  })

  it('平台默认可选音频模型含三分类', async () => {
    const { platformChannel } = await svc.bootstrap('u1')
    const names = platformChannel.models.filter((m) => m.capability === 'audio').map((m) => m.name)
    expect(names).toContain('stepaudio-3-tts')
    expect(names).toContain('stepaudio-3-gen-preview')
    expect(names).toContain('stepaudio-3-music-preview')
    // BYOK 专属模型不进平台镜像（否则是点了必失败的 dead option）
    expect(names).not.toContain('doubao-seed-audio-1-5')
  })

  it('P1: bootstrap 把落后于目录的平台渠道 models 对齐到当前 catalog', async () => {
    const now = new Date()
    const stale = PLATFORM_CATALOG.filter((e) => e.modelKey !== 'stepaudio-3-music-preview')
    prisma._channels.set('platform', {
      id: 'platform',
      userId: null,
      name: '平台服务',
      apiFormat: 'openai',
      baseUrl: '',
      encryptedApiKey: null,
      iv: null,
      authTag: null,
      keyVersion: 1,
      models: JSON.stringify(stale.map((e) => ({ name: e.modelKey, capability: e.modality }))),
      createdAt: now,
      updatedAt: now,
    })
    const boot = await svc.bootstrap('u1')
    const names = boot.platformChannel.models.map((m) => m.name)
    expect(names).toContain('stepaudio-3-music-preview')
    expect(names.length).toBe(PLATFORM_CATALOG.length)
  })

  it('P1: bootstrap 把目录新增模型并入存量用户 selectable，但不复活被停用的', async () => {
    const imageEntries = STUDIO_MODEL_CATALOG.filter((e) => e.modality === 'image')
    const disabledKey = imageEntries[0]!.modelKey
    const disabledEncoded = encodeChannelModel('platform', disabledKey)
    prisma._preferences.set(
      'u1',
      makePrefsRow('u1', {
        selectableImageModels: JSON.stringify(
          imageEntries
            .filter((e) => e.modelKey !== disabledKey)
            .map((e) => encodeChannelModel('platform', e.modelKey)),
        ),
        disabledModels: JSON.stringify([disabledEncoded]),
      }),
    )
    const boot = await svc.bootstrap('u1')
    const imageList = boot.preferences.selectableImageModels
    expect(imageList).not.toContain(disabledEncoded)
    expect(imageList.length).toBe(imageEntries.length - 1)
  })

  it('P1: bootstrap 把目录新增模型并入无停用记录的存量用户 selectable', async () => {
    prisma._preferences.set('u1', makePrefsRow('u1'))
    const boot = await svc.bootstrap('u1')
    expect(boot.preferences.selectableImageModels).toEqual(
      STUDIO_MODEL_CATALOG.filter((e) => e.modality === 'image').map((e) =>
        encodeChannelModel('platform', e.modelKey),
      ),
    )
  })

  it('P1: updatePreferences 记录显式停用且 bootstrap 不复活；重新启用后恢复', async () => {
    const firstBoot = await svc.bootstrap('u1')
    const full = firstBoot.preferences.selectableImageModels
    expect(full.length).toBeGreaterThan(0)
    const disabled = full[0]!
    await svc.updatePreferences('u1', {
      selectableImageModels: full.filter((m) => m !== disabled),
    })
    const afterDisable = await svc.bootstrap('u1')
    expect(afterDisable.preferences.selectableImageModels).not.toContain(disabled)
    await svc.updatePreferences('u1', { selectableImageModels: full })
    const afterEnable = await svc.bootstrap('u1')
    expect(afterEnable.preferences.selectableImageModels).toContain(disabled)
  })

  it('P1: bootstrap 刚并入的模型不在保存请求里 ⇒ 不判为用户停用', async () => {
    // 存量用户：image 快照为空（= 所有目录 image 模型对它都是「新上架」）
    prisma._preferences.set('u1', makePrefsRow('u1'))
    // 用户用「加载于同步之前的旧草稿」（空列表）保存
    await svc.updatePreferences('u1', { selectableImageModels: [] })
    // 不应产生任何停用记录 ⇒ 再次 bootstrap 时全量 image 模型仍然可用
    const boot = await svc.bootstrap('u1')
    expect(boot.preferences.selectableImageModels.length).toBe(
      STUDIO_MODEL_CATALOG.filter((e) => e.modality === 'image').length,
    )
  })

  // ── 授权自动生成（规格 2026-11-22-generation-auto-approve-gate-design §3.2）──
  it('授权自动生成：缺省未授权（manual），updatePreferences 落库并回读（账号级偏好）', async () => {
    const boot = await svc.bootstrap('u1')
    expect(boot.preferences.autoApproveGenerations).toBe('manual')

    const authorized = await svc.updatePreferences('u1', { autoApproveGenerations: 'auto' })
    expect(authorized.autoApproveGenerations).toBe('auto')
    expect((await svc.bootstrap('u1')).preferences.autoApproveGenerations).toBe('auto')

    const revoked = await svc.updatePreferences('u1', { autoApproveGenerations: 'manual' })
    expect(revoked.autoApproveGenerations).toBe('manual')
  })

  it('授权自动生成：非法值 400（脏值不得落库，判定侧不兜底静默丢用户意图）', async () => {
    await svc.bootstrap('u1')
    await expect(
      svc.updatePreferences('u1', { autoApproveGenerations: 'yes' }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect((await svc.bootstrap('u1')).preferences.autoApproveGenerations).toBe('manual')
  })

  it('S1-1: 播种平台渠道时条目统一带 availability=unknown', async () => {    await svc.bootstrap('u1')
    const stored = JSON.parse(prisma._channels.get('platform')!.models) as {
      name: string
      availability?: string
    }[]
    expect(stored.length).toBeGreaterThan(0)
    for (const entry of stored) {
      expect(entry.availability).toBe('unknown')
    }
  })

  it('S1-1: bootstrap 对齐落后镜像时保留既有灰显、新条目 unknown', async () => {
    const catalog = PLATFORM_CATALOG.map((e) => ({
      name: e.modelKey,
      capability: e.modality,
      availability: 'unknown' as const,
    }))
    // 镜像 = 目录去掉最后一个模型，且首条已灰显（探活器写入的存量状态）
    const staleMirror = catalog.slice(0, -1).map((m, i) =>
      i === 0 ? { ...m, availability: 'unavailable' } : m,
    )
    prisma._channels.set('platform', {
      id: 'platform',
      userId: null,
      name: '平台服务',
      apiFormat: 'openai',
      baseUrl: '',
      encryptedApiKey: null,
      iv: null,
      authTag: null,
      keyVersion: 1,
      models: JSON.stringify(staleMirror),
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    await svc.bootstrap('u1')
    const stored = JSON.parse(prisma._channels.get('platform')!.models) as Array<{
      name: string
      availability?: string
    }>
    expect(stored).toHaveLength(catalog.length)
    const byName = new Map(stored.map((m) => [m.name, m]))
    expect(byName.get(catalog[0]!.name)!.availability).toBe('unavailable') // 灰显不被对齐重置
    expect(byName.get(catalog[catalog.length - 1]!.name)!.availability).toBe('unknown') // 新条目 unknown
  })

  it('S1-1: pullModels 平台分支整体重建镜像时保留已灰显条目（Task 1 递延 Minor）', async () => {
    await svc.bootstrap('u1')
    const platform = prisma._channels.get('platform')!
    // 模拟探活器已把首个目录模型灰显
    const models = JSON.parse(platform.models) as Array<{ name: string; availability?: string }>
    const grayedName = models[0]!.name
    for (const entry of models) {
      if (entry.name === grayedName) entry.availability = 'unavailable'
    }
    platform.models = JSON.stringify(models)

    // pullModels 平台分支走整体重建（preserveModelAvailability(catalogModels())），
    // ⛔ 不得把探活器写入的灰显重置回 unknown
    const updated = await svc.pullModels('u1', 'platform')

    expect(updated.models).toHaveLength(PLATFORM_CATALOG.length)
    const byName = new Map(updated.models.map((m) => [m.name, m.availability]))
    expect(byName.get(grayedName)).toBe('unavailable')
    // 其余条目仍是显式 unknown（目录侧默认值）
    for (const entry of updated.models) {
      if (entry.name !== grayedName) expect(entry.availability).toBe('unknown')
    }
  })

  it('P1 修复: 平台 pull-models 整体重建时保留既有条目的 pricing', async () => {
    // 运营页把 pricing 写进平台渠道 models[] 后，pull-models / 目录对齐重建
    // ⛔ 不得把费率抹掉（P1 已知限制的回归测试）
    await svc.bootstrap('u1')
    const platform = prisma._channels.get('platform')!
    const models = JSON.parse(platform.models) as Array<{ name: string; pricing?: unknown }>
    const keepName = models[0]!.name
    models[0]!.pricing = { inputPerM: 2, outputPerM: 8, cacheReadPerM: 0.2, cacheWritePerM: 2 }
    platform.models = JSON.stringify(models)

    const updated = await svc.pullModels('u1', 'platform')

    const entry = updated.models.find((m) => m.name === keepName)!
    expect(entry.pricing).toEqual({
      inputPerM: 2,
      outputPerM: 8,
      cacheReadPerM: 0.2,
      cacheWritePerM: 2,
    })
    // S1-1 既有语义不受影响：availability 保留逻辑仍在
    expect(entry.availability).toBeDefined()
  })

  it('P1 修复: BYOK pull-models 重建列表时保留既有条目的 pricing', async () => {
    const created = await svc.createChannel('u1', {
      name: 'pull-pricing',
      apiFormat: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test-123',
      models: [
        { name: 'm-keep', capability: 'text', pricing: { inputPerM: 1.5, outputPerM: 6 } },
        { name: 'm-gone', capability: 'text' },
      ],
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ data: [{ id: 'm-keep' }, { id: 'm-new' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )

    const updated = await svc.pullModels('u1', created.id)

    const byName = new Map(updated.models.map((m) => [m.name, m]))
    expect(byName.get('m-keep')!.pricing).toEqual({ inputPerM: 1.5, outputPerM: 6 })
    expect(byName.get('m-keep')!.capability).toBe('text')
    expect(byName.get('m-new')!.pricing).toBeUndefined() // 新条目不带 pricing
    expect(byName.has('m-gone')).toBe(false) // 上游已下线且非 minimax 域名 ⇒ 不回填
  })
})

function makePrefsRow(userId: string, overrides: Partial<PreferencesRow> = {}): PreferencesRow {
  return {
    userId,
    selectableImageModels: '[]',
    selectableVideoModels: '[]',
    selectableTextModels: '[]',
    selectableAudioModels: '[]',
    disabledModels: '[]',
    defaultImageModel: '',
    defaultVideoModel: '',
    defaultTextModel: '',
    defaultAudioModel: '',
    canvasImageCount: 3,
    defaultImageAspect: '16:9',
    defaultImageResolution: '1K',
    defaultVideoAspect: '16:9',
    defaultVideoDuration: 5,
    defaultVideoResolution: '720p',
    defaultVideoCrop: 'none',
    audioVoice: 'female-shaonv',
    audioFormat: 'mp3',
    audioSpeed: 1,
    audioInstructions: null,
    systemPrompt: null,
    autoApproveGenerations: 'manual',
    ...overrides,
  }
}
