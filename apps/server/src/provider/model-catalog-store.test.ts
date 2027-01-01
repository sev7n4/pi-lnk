import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STUDIO_MODEL_CATALOG, resolveModelKey as resolveModelKeyConstant, VOICESTUDIO_MODEL_ENTRY } from '@lnkpi/shared'
import {
  MODEL_CATALOG_CACHE_TTL_MS,
  currentCatalogEntries,
  loadModelCatalogRows,
  modelCatalogRowToEntry,
  refreshModelCatalogCache,
  resolveModelKey,
  seedModelCatalogEntries,
  __expireModelCatalogCacheForTests,
  __modelCatalogRefreshInFlightForTests,
  __registerModelCatalogPrismaForTests,
  __resetModelCatalogStoreForTests,
  type ModelCatalogEntryRow,
} from './model-catalog-store'

/**
 * S2-1a server 端包装器单测（纯 mock prisma，无 DB）：
 * 行→条目校验（脏行跳过）、种子 insert-if-absent（软删行算存在）、
 * 软删过滤装载、5s TTL 惰性刷新、同签名 resolve 与常量版逐 case 对拍。
 * A1 播种幂等的真 DB 验证见 model-catalog.sqlite.integration.test.ts。
 */

function makeRow(overrides: Partial<ModelCatalogEntryRow> = {}): ModelCatalogEntryRow {
  const seed = STUDIO_MODEL_CATALOG[0]!
  return {
    id: 'row-1',
    modelKey: seed.modelKey,
    displayName: seed.displayName,
    gatewayModelId: seed.gatewayModelId,
    modality: seed.modality,
    providerBinding: seed.providerBinding,
    audioKind: null,
    voices: null,
    params: JSON.stringify(seed.params),
    defaults: null,
    deletedAt: null,
    ...overrides,
  }
}

/** 最小 prisma 桩：只实现 store 用到的 modelCatalogEntry.findMany/create。 */
function makeFakePrisma(initialRows: ModelCatalogEntryRow[] = []) {
  const state = { rows: [...initialRows], created: [] as Record<string, unknown>[] }
  const prisma = {
    modelCatalogEntry: {
      findMany: vi.fn(async (args?: { where?: { deletedAt?: null }; select?: unknown }) => {
        let out = state.rows
        if (args?.where && 'deletedAt' in args.where && args.where.deletedAt === null) {
          out = out.filter((r) => (r as { deletedAt?: unknown }).deletedAt == null)
        }
        return out.map((r) => ({ ...r }))
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: `cuid-${state.created.length + 1}`, ...data }
        state.rows.push(row as ModelCatalogEntryRow)
        state.created.push(data)
        return row
      }),
    },
  }
  return { prisma, state }
}

describe('modelCatalogRowToEntry（行 → 条目校验）', () => {
  it('合法行完整还原（audioKind/voices/defaults 可选字段 roundtrip）', () => {
    const seed = STUDIO_MODEL_CATALOG.find((e) => e.modelKey === 'seed-audio-1.0')!
    const row = makeRow({
      modelKey: seed.modelKey,
      displayName: seed.displayName,
      gatewayModelId: seed.gatewayModelId,
      modality: seed.modality,
      providerBinding: seed.providerBinding,
      audioKind: seed.audioKind ?? null,
      voices: JSON.stringify(seed.voices ?? null),
      params: JSON.stringify(seed.params),
      defaults: JSON.stringify(seed.defaults ?? null),
    })
    expect(modelCatalogRowToEntry(row)).toEqual(seed)
  })

  it('脏行跳过：非法 modality / providerBinding / params 或 voices JSON 损坏 → null', () => {
    expect(modelCatalogRowToEntry(makeRow({ modality: '3d' }))).toBeNull()
    expect(modelCatalogRowToEntry(makeRow({ providerBinding: 'grpc' }))).toBeNull()
    expect(modelCatalogRowToEntry(makeRow({ params: '{not-json' }))).toBeNull()
    expect(modelCatalogRowToEntry(makeRow({ params: '["array"]' }))).toBeNull()
    expect(modelCatalogRowToEntry(makeRow({ voices: '{broken' }))).toBeNull()
    expect(modelCatalogRowToEntry(makeRow({ defaults: '[1,2]' }))).toBeNull()
  })

  it('zhipu-http binding 合法（回归：#348 漏接装载白名单，admin POST 的智谱条目被当脏行跳过）', () => {
    // 2026-10-11 生产实证：admin POST cogvideox-flash (zhipu-http) 落库成功，
    // 但本装载器白名单无 zhipu-http → 缓存/镜像/用户快照永远看不到该模型。
    const entry = modelCatalogRowToEntry(makeRow({ providerBinding: 'zhipu-http' }))
    expect(entry).not.toBeNull()
    expect(entry?.providerBinding).toBe('zhipu-http')
  })

  it('model-ops Task1：isDefault 透传（true → true；false/缺省 → 字段缺省不出现）', () => {
    expect(modelCatalogRowToEntry(makeRow({ isDefault: true }))?.isDefault).toBe(true)
    expect(modelCatalogRowToEntry(makeRow({ isDefault: false }))?.isDefault).toBeUndefined()
    expect(modelCatalogRowToEntry(makeRow())?.isDefault).toBeUndefined()
  })

  it('audioTasks 能力面由 modelKey 从代码声明表回填（DB 无该列，行装载后能力不丢）', () => {
    // 回归锁：DB 是目录真源但其行没有 audioTasks 列；若装载时不同步声明，
    // 生产环境的 Seed-Audio 1.5 条目会「能力面为空」⇒ assertSeedAudioTaskDeclared 全部拒绝。
    const entry = modelCatalogRowToEntry(
      makeRow({
        modelKey: 'doubao-seed-audio-1-5',
        displayName: 'Seed-Audio 1.5（火山方舟·BYOK）',
        gatewayModelId: 'doubao-seed-audio-1-5-261128',
        modality: 'audio',
        audioKind: 'design',
        providerBinding: 'ark-http',
        params: JSON.stringify({ model: 'native' }),
      }),
    )
    expect(entry?.audioTasks).toEqual([
      'text_to_audio',
      'reference_audio',
      'reference_image',
      'reference_video',
      'separate_audio',
      'dubbing_video',
    ])
    // 未登记的模型不带 audioTasks（缺省 = 不支持，禁推断）
    expect(modelCatalogRowToEntry(makeRow({ modelKey: 'minimax-speech-2.8-hd', audioKind: 'voice' }))?.audioTasks).toBeUndefined()
  })

  it('voices 由 modelKey 从代码声明表回填（存量行 voices=null 仍可读到预置音色；行值优先）', () => {
    // 播种是 insert-only：PR 上线时已插入的 doubao-seed-audio-1-5 行 voices=null，
    // 若装载不回填 ⇒ set_node_generation_params audioVoice 校验返回「无音色清单」拒识。
    const backfilled = modelCatalogRowToEntry(
      makeRow({
        modelKey: 'doubao-seed-audio-1-5',
        modality: 'audio',
        audioKind: 'design',
        providerBinding: 'ark-http',
        voices: null,
      }),
    )
    expect(backfilled?.voices?.length).toBeGreaterThanOrEqual(20)
    expect(backfilled?.voices?.every((v) => v.id.endsWith('_uranus_bigtts'))).toBe(true)
    // 运营显式写过 voices 的行以行值为准（不覆盖后台配置）
    const rowOwned = modelCatalogRowToEntry(
      makeRow({
        modelKey: 'doubao-seed-audio-1-5',
        modality: 'audio',
        audioKind: 'design',
        providerBinding: 'ark-http',
        voices: JSON.stringify([{ id: 'custom-only', label: '仅自定义' }]),
      }),
    )
    expect(rowOwned?.voices).toEqual([{ id: 'custom-only', label: '仅自定义' }])
    // 未登记模型且无行值 ⇒ 仍不带 voices（禁推断）
    expect(modelCatalogRowToEntry(makeRow({ modelKey: 'minimax-speech-2.8-hd', audioKind: 'voice' }))?.voices).toBeUndefined()
  })
})

describe('seedModelCatalogEntries（insert-if-absent，只插不改）', () => {
  beforeEach(() => __resetModelCatalogStoreForTests())

  it('空库首播 30 条；二次播种 0 条（幂等，create 不再被调用）', async () => {
    const { prisma, state } = makeFakePrisma()
    expect(await seedModelCatalogEntries(prisma)).toBe(30)
    expect(state.created).toHaveLength(30)
    expect(await seedModelCatalogEntries(prisma)).toBe(0)
    expect(state.created).toHaveLength(30)
  })

  it('存在即跳过：人工改过 displayName 的行不被覆盖；软删行算存在（下架不复活）', async () => {
    const { prisma, state } = makeFakePrisma([
      makeRow({ modelKey: 'image2', displayName: '人工改名', params: JSON.stringify({ model: 'native' }) }),
      makeRow({ modelKey: 'navo-pro', deletedAt: new Date() }),
    ])
    const inserted = await seedModelCatalogEntries(prisma)
    // 第4刀：目录 30 - 2 条已存在（image2/navo-pro）
    expect(inserted).toBe(28)
    // 两条已存在（含软删）都不重插
    expect(state.created.find((d) => d.modelKey === 'image2')).toBeUndefined()
    expect(state.created.find((d) => d.modelKey === 'navo-pro')).toBeUndefined()
    // 人工改名仍在（未 UPDATE）
    const image2 = state.rows.find((r) => r.modelKey === 'image2')
    expect(image2?.displayName).toBe('人工改名')
  })

  it('model-ops Task1：播种写 isDefault——种子默认键恰 4 条为 true，其余 false（有效性断言：逐模态各一）', async () => {
    const { prisma, state } = makeFakePrisma()
    await seedModelCatalogEntries(prisma)
    const created = state.created as Array<{ modelKey: string; isDefault: boolean }>
    const defaults = created.filter((d) => d.isDefault === true).map((d) => d.modelKey).sort()
    expect(defaults).toEqual(['agnes-3.0-flash', 'agnes-image-2.1-flash', 'agnes-video-2.5-flash', 'minimax-speech-2.8-hd'].sort())
    // 其余条目 isDefault=false（显式写，非缺省）
    const nonDefaults = created.filter((d) => d.isDefault === false)
    expect(nonDefaults.length).toBe(created.length - defaults.length)
  })
})

describe('loadModelCatalogRows（软删过滤 + 排序）', () => {
  beforeEach(() => __resetModelCatalogStoreForTests())

  it('软删行被过滤；合法行全量还原；params JSON 正确解析', async () => {
    const rows = STUDIO_MODEL_CATALOG.map((e, i) =>
      makeRow({
        id: `row-${i}`,
        modelKey: e.modelKey,
        displayName: e.displayName,
        gatewayModelId: e.gatewayModelId,
        modality: e.modality,
        providerBinding: e.providerBinding,
        audioKind: e.audioKind ?? null,
        voices: e.voices ? JSON.stringify(e.voices) : null,
        params: JSON.stringify(e.params),
        defaults: e.defaults ? JSON.stringify(e.defaults) : null,
      }),
    )
    rows[3]!.deletedAt = new Date()
    const { prisma } = makeFakePrisma(rows)
    const entries = await loadModelCatalogRows(prisma as never)
    // 第4刀：目录 30 - 1 软删 = 29
    expect(entries).toHaveLength(29)
    expect(entries.find((e) => e.modelKey === STUDIO_MODEL_CATALOG[3]!.modelKey)).toBeUndefined()
  })
})

describe('resolveModelKey（server 包装器：TTL 惰性刷新 + 同签名对拍）', () => {
  beforeEach(() => __resetModelCatalogStoreForTests())

  it('未注册 prisma（bootstrap 前）→ 回落种子常量，与 shared 常量版逐 case 一致', () => {
    expect(resolveModelKey('video', 'doubao-seedance-2.0-mini')).toEqual(
      resolveModelKeyConstant('video', 'doubao-seedance-2.0-mini'),
    )
    expect(resolveModelKey('image', 'not-a-real-model').fallback).toBe(true)
    expect(resolveModelKey('image', 'not-a-real-model').modelKey).toBe(
      resolveModelKeyConstant('image', 'not-a-real-model').modelKey,
    )
  })

  it('播种装载后新条目可解析（DB 是唯一真源）；缓存 TTL 过期后惰性刷新生效', async () => {
    const { prisma, state } = makeFakePrisma()
    __registerModelCatalogPrismaForTests(prisma as never)
    await refreshModelCatalogCache(prisma as never)
    // 常量内条目经 DB 路径解析结果与常量版一致
    expect(resolveModelKey('video', 'doubao-seedance-2.0-mini')).toEqual(
      resolveModelKeyConstant('video', 'doubao-seedance-2.0-mini'),
    )
    const findManyCalls = prisma.modelCatalogEntry.findMany.mock.calls.length

    // TTL 内调用不触发刷新
    resolveModelKey('image', 'image2')
    expect(prisma.modelCatalogEntry.findMany.mock.calls.length).toBe(findManyCalls)
    expect(MODEL_CATALOG_CACHE_TTL_MS).toBe(5_000)

    // DB 新增条目（模拟后台写入）→ TTL 过期后下一次 resolve 触发刷新并可见
    state.rows.push(
      makeRow({
        id: 'row-admin',
        modelKey: 'agnes-2.5-flash',
        displayName: 'Agnes 2.5 Flash',
        gatewayModelId: 'agnes-2.5-flash',
        modality: 'text',
        params: JSON.stringify({ model: 'native' }),
      }),
    )
    __expireModelCatalogCacheForTests()
    const pending = __modelCatalogRefreshInFlightForTests()
    expect(pending).toBeNull()
    resolveModelKey('text', 'agnes-2.5-flash') // 同步返回旧值，异步触发刷新
    await __modelCatalogRefreshInFlightForTests()
    const r = resolveModelKey('text', 'agnes-2.5-flash')
    expect(r.fallback).toBe(false)
    expect(r.modelKey).toBe('agnes-2.5-flash')
  })

  it('刷新失败吞掉保旧值（不阻塞、不抛出，与 upstream-probe 非阻塞惯例一致）', async () => {
    const broken = {
      modelCatalogEntry: {
        findMany: vi.fn(async () => {
          throw new Error('db down')
        }),
        create: vi.fn(async () => ({})),
      },
    }
    __registerModelCatalogPrismaForTests(broken as never)
    await refreshModelCatalogCache(broken as never).catch(() => {})
    __expireModelCatalogCacheForTests()
    expect(() => resolveModelKey('image', 'image2')).not.toThrow()
    await __modelCatalogRefreshInFlightForTests()
    // 旧缓存仍可用（常量层条目照常命中）
    expect(resolveModelKey('image', 'image2').fallback).toBe(false)
  })
})

// ── VoiceStudio env 条件注册（P1 §4.1 ⭐，2026-11-24） ──
//
// 判据：OMNIVOICE_BASE_URL + OMNIVOICE_API_KEY 双 env 齐备 ⇒ voicestudio-local
// 并入冷启动缓存与播种集合；任一缺失（半配置也不行）⇒ 不注册 —— prod 未部署
// VS 阶段合入后零用户可见影响，配 env 即自动启用。
describe('VoiceStudio env 条件注册（coldStartCatalogRows 注入判据）', () => {
  const savedEnv = { ...process.env }

  function restoreEnv(): void {
    process.env = { ...savedEnv }
  }

  beforeEach(() => {
    restoreEnv()
    delete process.env.OMNIVOICE_BASE_URL
    delete process.env.OMNIVOICE_API_KEY
    __resetModelCatalogStoreForTests()
  })

  afterEach(restoreEnv)

  it('env 未配置：冷启动缓存与 resolve 都看不到 voicestudio-local（不注册）', () => {
    const entries = currentCatalogEntries()
    expect(entries.find((e) => e.modelKey === 'voicestudio-local')).toBeUndefined()
    // 目录外模型按 fallback 链回落（显式 fallback 标记，不炸）
    const resolved = resolveModelKey('audio', 'voicestudio-local')
    expect(resolved.fallback).toBe(true)
    expect(resolved.modelKey).not.toBe('voicestudio-local')
    // 常量目录不被污染（web/agent 冷路径零影响）
    expect(STUDIO_MODEL_CATALOG.find((e) => e.modelKey === 'voicestudio-local')).toBeUndefined()
  })

  it('半配置（只有 key 或只有地址）视作未配置（判据单一来源 isVoiceStudioEnvConfigured）', () => {
    process.env.OMNIVOICE_API_KEY = 'k-only'
    __resetModelCatalogStoreForTests()
    expect(currentCatalogEntries().find((e) => e.modelKey === 'voicestudio-local')).toBeUndefined()

    delete process.env.OMNIVOICE_API_KEY
    process.env.OMNIVOICE_BASE_URL = 'http://172.17.0.1:3900'
    __resetModelCatalogStoreForTests()
    expect(currentCatalogEntries().find((e) => e.modelKey === 'voicestudio-local')).toBeUndefined()
  })

  it('双 env 齐备：条目注册（binding/gatewayModelId/保底音色表齐备），resolve 直命中', () => {
    process.env.OMNIVOICE_API_KEY = 'vs-key'
    process.env.OMNIVOICE_BASE_URL = 'http://172.17.0.1:3900'
    __resetModelCatalogStoreForTests()
    const entry = currentCatalogEntries().find((e) => e.modelKey === 'voicestudio-local')
    expect(entry).toBeDefined()
    expect(entry?.providerBinding).toBe('voicestudio-http')
    expect(entry?.gatewayModelId).toBe('omnivoice')
    expect(entry?.voices?.length).toBeGreaterThan(0)
    const resolved = resolveModelKey('audio', 'voicestudio-local')
    expect(resolved.fallback).toBe(false)
    expect(resolved.modelKey).toBe('voicestudio-local')
    // 与 shared 条目 SSOT 一致（禁第二份定义）
    expect(entry).toMatchObject({ modelKey: VOICESTUDIO_MODEL_ENTRY.modelKey, displayName: VOICESTUDIO_MODEL_ENTRY.displayName })
  })

  it('双 env 齐备时播种 31 条（30 + voicestudio-local）；env 未配回 30 条', async () => {
    process.env.OMNIVOICE_API_KEY = 'vs-key'
    process.env.OMNIVOICE_BASE_URL = 'http://172.17.0.1:3900'
    __resetModelCatalogStoreForTests()
    const { prisma, state } = makeFakePrisma()
    expect(await seedModelCatalogEntries(prisma)).toBe(31)
    expect(state.created.find((d) => d.modelKey === 'voicestudio-local')).toBeDefined()
    const created = state.created as Array<{ modelKey: string; providerBinding: string }>
    expect(created.find((d) => d.modelKey === 'voicestudio-local')?.providerBinding).toBe('voicestudio-http')
  })
})
