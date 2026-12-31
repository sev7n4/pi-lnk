/**
 * S2-1a 模型目录 DB 包装器（spec: docs/superpowers/specs/2026-10-09-mph-s21-catalog-as-data-design.md）。
 *
 * 分层（规格 §3.2）：
 * - shared 的 `resolveModelKeyFromRows(rows, modality, key)` 是纯函数（无 DB）；
 * - 本模块是 **server 端 DB 包装器**：查 `ModelCatalogEntry`（软删过滤）+ 进程内缓存
 *   → 调纯函数。对外暴露与 shared `resolveModelKey` **同签名的同步函数**，
 *   调用点（studio/material/merge-chat-model）只换 import，零行为改动。
 *
 * 缓存策略（两选项中选定并记录）：**进程内缓存 + 5s TTL 惰性刷新**
 * （不选版本号失效——catalogVersion 表由 Task 2 的写端点引入，本任务无写方，
 * TTL 已满足「后台改 ≤5 分钟生效」判据且不依赖 Task 2 的存储落点）。
 * 刷新在 resolve 调用线程上**异步触发、不阻塞**（fire-and-forget，失败吞掉保旧值，
 * 与 upstream-probe 的非阻塞惯例一致）；刷新期间返回旧缓存。
 *
 * 播种时机（两选项中选定并记录）：**模块 init（Nest onModuleInit）**，非每次调用惰性播种。
 * `ModelCatalogSeedService.onModuleInit` 在 Nest bootstrap 阶段（HTTP 监听之前）注册
 * prisma 句柄并触发播种+装载，保证任何请求期 resolve 调用之前播种已启动。
 * bootstrap 完成前的冷启动窗口内，缓存回落到种子常量 `STUDIO_MODEL_CATALOG`——
 * 与播种后的 DB 状态**逐字节一致**（种子是 insert-only 且内容恰为该常量），行为零漂移。
 *
 * 单写原则（全局约束 §1）：DB 是唯一真源；**种子只插不改**——按 modelKey
 * 存在即跳过（软删行也算存在，下架不因重启复活），人工/后台改动永不被覆盖。
 */

import { Injectable, Inject, OnModuleInit } from '@nestjs/common'
import type { Prisma, PrismaClient } from '@prisma/client'
import {
  STUDIO_MODEL_CATALOG,
  VOICESTUDIO_MODEL_ENTRY,
  declaredAudioTasks,
  declaredAudioVoices,
  defaultModelKey,
  isVoiceStudioEnvConfigured,
  resolveModelKeyFromRows,
  resolveDefaultModelKeyFromRows,
  type StudioModelEntry,
  type StudioModality,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { mergeVoiceStudioVoices } from './voice-studio-runtime'

/** 进程内缓存 TTL（毫秒）。5s：spec 判据「后台保存 ≤5 分钟生效」的上限远大于此，留足余量。 */
export const MODEL_CATALOG_CACHE_TTL_MS = 5_000

/** ModelCatalogVersion 单行的固定主键（整个库只有一行版本记录）。 */
export const CATALOG_VERSION_ROW_ID = 'catalog'

const VALID_MODALITIES: readonly StudioModality[] = ['text', 'image', 'video', 'audio']
// 2026-10-11：加 zhipu-http（#348 漏接——admin controller 放行但本装载器跳过，
// 见 shared StudioModelEntry.providerBinding 处同注）。必须与
// admin/model-catalog.controller.ts 的 VALID_PROVIDER_BINDINGS 保持一致。
// 2026-11-24：加 voicestudio-http（VoiceStudio 本地引擎，P1）。
const VALID_PROVIDER_BINDINGS = ['gateway-openai-compat', 'fal-http', 'minimax-http', 'zhipu-http', 'voicestudio-http', 'ark-http'] as const

/** DB 行的最小形状（列名与 Prisma 逐字一致，见 model-catalog-sync 的注释教训）。 */
export interface ModelCatalogEntryRow {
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
  /** model-ops Task 1：每模态默认标记（旧测试 fixture 可能缺省 → 视为 false）。 */
  isDefault?: boolean
}

/**
 * 种子常量 + env 条件条目（spec §4.1 ⭐「env 未配置 ⇒ 模型不注册」，2026-11-24）：
 *
 * `VOICESTUDIO_MODEL_ENTRY` 刻意不在 shared 的 `STUDIO_MODEL_CATALOG` 常量里
 * （该常量被 web/agent 冷路径直读），改为**本模块按 env 注入**：
 * `OMNIVOICE_BASE_URL` + `OMNIVOICE_API_KEY` 双 env 齐备（`isVoiceStudioEnvConfigured`
 * —— 判据单一来源，半配置不给）才并入。prod 未部署 VS 阶段合入后零用户可见影响；
 * 配 env 即自动注册（播种 insert-if-absent 落库 + 冷启动缓存可见）。
 *
 * 冷启动窗口（bootstrap 前缓存回落本值）与播种集合用**同一函数**，保证两视图逐条一致。
 */
function coldStartCatalogRows(): StudioModelEntry[] {
  return isVoiceStudioEnvConfigured() ? [...STUDIO_MODEL_CATALOG, VOICESTUDIO_MODEL_ENTRY] : STUDIO_MODEL_CATALOG
}

/** 缓存初值 = 种子常量（+env 条件条目）：bootstrap 完成前的冷启动窗口行为与常量模式逐字节一致。 */
let cachedRows: StudioModelEntry[] = coldStartCatalogRows()
let cachedAt = 0
let registeredPrisma: PrismaClient | null = null
let refreshInFlight: Promise<void> | null = null

/**
 * DB 行 → 目录条目。modality/providerBinding/params 做白名单/JSON 校验，
 * 脏行跳过（不进缓存，避免一条坏行毒化整个目录解析）；正常播种路径不会有脏行。
 */
export function modelCatalogRowToEntry(row: ModelCatalogEntryRow): StudioModelEntry | null {
  if (!VALID_MODALITIES.includes(row.modality as StudioModality)) return null
  if (!(VALID_PROVIDER_BINDINGS as readonly string[]).includes(row.providerBinding)) return null
  let params: unknown
  try {
    params = JSON.parse(row.params)
  } catch {
    return null
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null
  let voices: unknown
  if (row.voices != null) {
    try {
      voices = JSON.parse(row.voices)
    } catch {
      return null
    }
    if (!Array.isArray(voices)) return null
  }
  let defaults: unknown
  if (row.defaults != null) {
    try {
      defaults = JSON.parse(row.defaults)
    } catch {
      return null
    }
    if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return null
  }
  // 能力面按 modelKey 从代码声明表回填（DB 无 audioTasks 列：任务面属上游协议能力，
  // 不是运营配置；不逐行落库 ⇒ 运营改行不会丢能力，未登记模型仍为空/不支持）。
  const audioTasks = declaredAudioTasks(row.modelKey)
  // 预置音色回填（同因，2026-12-31）：存量行在种子更新前已插入，且播种 insert-only
  // 不会 UPDATE ⇒ 行 `voices=null` 时按 modelKey 取声明表；运营显式写过 voices 的行以行值为准。
  const declaredVoices = declaredAudioVoices(row.modelKey)
  const effectiveVoices =
    voices != null ? (voices as StudioModelEntry['voices']) : declaredVoices ? [...declaredVoices] : undefined
  return {
    modelKey: row.modelKey,
    displayName: row.displayName,
    gatewayModelId: row.gatewayModelId,
    modality: row.modality as StudioModality,
    providerBinding: row.providerBinding as StudioModelEntry['providerBinding'],
    ...(row.audioKind != null ? { audioKind: row.audioKind as StudioModelEntry['audioKind'] } : {}),
    ...(audioTasks ? { audioTasks } : {}),
    ...(effectiveVoices != null ? { voices: effectiveVoices } : {}),
    params: params as StudioModelEntry['params'],
    ...(defaults != null ? { defaults: defaults as StudioModelEntry['defaults'] } : {}),
    // model-ops Task 1：DB isDefault 透传（resolveModelKeyFromRows fallback 链消费）。
    ...(row.isDefault === true ? { isDefault: true } : {}),
  }
}

/**
 * 种子播种：`STUDIO_MODEL_CATALOG` → `ModelCatalogEntry`，**insert-if-absent**
 * （存在即跳过——软删行也算存在，下架不复活；绝不 UPDATE，人工/后台改动存活）。
 * 返回本次新插条数（幂等验证用：稳定态第二次调用恒为 0）。
 */
export async function seedModelCatalogEntries(prisma: PrismaClient): Promise<number> {
  const existing = await prisma.modelCatalogEntry.findMany({ select: { modelKey: true } })
  const knownKeys = new Set(existing.map((r) => r.modelKey))
  let inserted = 0
  // ⚠️ 播种集合与冷启动缓存同源（coldStartCatalogRows）：env 条件条目（voicestudio-local）
  // 只在双 env 齐备时播种——env 缺失的 prod 不落库，Dock/镜像/快照天然看不到。
  for (const entry of coldStartCatalogRows()) {
    if (knownKeys.has(entry.modelKey)) continue
    await prisma.modelCatalogEntry.create({
      data: {
        modelKey: entry.modelKey,
        displayName: entry.displayName,
        gatewayModelId: entry.gatewayModelId,
        modality: entry.modality,
        providerBinding: entry.providerBinding,
        audioKind: entry.audioKind ?? null,
        voices: entry.voices ? JSON.stringify(entry.voices) : null,
        params: JSON.stringify(entry.params),
        defaults: entry.defaults ? JSON.stringify(entry.defaults) : null,
        // model-ops Task 1：播种写默认标记（insert-only，绝不 UPDATE 存量——
        // 存量行的 isDefault 由 migration 回填，人工/后台改动永不被覆盖）。
        isDefault: entry.modelKey === defaultModelKey(entry.modality),
      },
    })
    inserted++
  }
  return inserted
}

/** 装载当前目录行（软删过滤 + 确定性排序）→ 目录条目数组（脏行跳过）。 */
export async function loadModelCatalogRows(prisma: PrismaClient): Promise<StudioModelEntry[]> {
  const rows = await prisma.modelCatalogEntry.findMany({
    where: { deletedAt: null },
    orderBy: [{ createdAt: 'asc' }, { modelKey: 'asc' }],
  })
  const entries: StudioModelEntry[] = []
  for (const row of rows) {
    const entry = modelCatalogRowToEntry(row)
    if (entry) entries.push(entry)
  }
  return entries
}

/**
 * bootstrap = 播种 + 装载 + 刷新缓存。由 ModelCatalogSeedService.onModuleInit
 * 触发（非阻塞）；也可被 TTL 惰性刷新复用。失败向上抛给调用方处理（保旧缓存）。
 */
export async function refreshModelCatalogCache(prisma: PrismaClient): Promise<void> {
  await seedModelCatalogEntries(prisma)
  const rows = await loadModelCatalogRows(prisma)
  if (rows.length > 0) {
    cachedRows = rows
    cachedAt = Date.now()
  }
}

/**
 * 当前生效目录条目（同步、缓存优先）：供 provider.service 的
 * `catalogModels()` / `catalogEncodedByModality()` 从 DB 真源派生镜像与用户快照
 * 对齐目标（S2-1b 前，它们直读种子常量，后台新增条目无法进入对齐）。
 * TTL 过期时异步触发刷新（fire-and-forget），本次调用返回缓存值——
 * 版本触发路径（ensurePlatformChannel）会在版本变更时显式 await 刷新，保证确定性。
 */
export function currentCatalogEntries(): StudioModelEntry[] {
  maybeRefresh()
  // VoiceStudio 条目运行时音色合并（P1 §4.1 音色同步）：dock 下拉与生成侧 voice
  // 校验（generation-adapter 吃本函数返回值）看到同一份运行时清单——只在下发层
  // 合并会让校验用静态保底表，用户选运行时音色被静默换默认（禁静默换道）。
  // 无 VS 条目/无缓存时零开销（map 前置短路，见 mergeVoiceStudioVoices）。
  return mergeVoiceStudioVoices(cachedRows)
}

/**
 * 当前生效的每模态默认模型键（model-ops Task 1，同步读缓存）：DB isDefault 行优先 →
 * 种子常量兜底。缓存 miss（bootstrap 前 cachedRows = 种子常量，不含 isDefault）时
 * 天然回落种子——与 resolveModelKey 同一缓存视图，无第二真源。
 */
export function currentDefaultModelKey(modality: StudioModality): string {
  maybeRefresh()
  return resolveDefaultModelKeyFromRows(cachedRows, modality)
}

// ── 目录版本号（S2-1b：写端点 bump，ensurePlatformChannel 版本触发） ──

/**
 * 读当前目录版本号。版本行不存在（未写过 / 旧库）视作 0 —— 与
 * `appliedCatalogVersion` 初态（null）区分：进程首次调用必定做一次对齐。
 */
export async function readModelCatalogVersion(prisma: PrismaClient): Promise<number> {
  const row = await prisma.modelCatalogVersion.findUnique({ where: { id: CATALOG_VERSION_ROW_ID } })
  return row?.version ?? 0
}

/**
 * 版本号原子 +1 并返回新值（单调递增、last-write-win）。
 * 用 SQL 层 `increment`：SQLite 下编译为单条 `UPDATE ... SET version = version + 1`，
 * 两个并发写各自完整 +1，不丢计数（竞态回归锁见 model-catalog 控制器集成测试）。
 */
export async function bumpModelCatalogVersion(
  prisma: PrismaClient | Prisma.TransactionClient,
): Promise<number> {
  const row = await prisma.modelCatalogVersion.upsert({
    where: { id: CATALOG_VERSION_ROW_ID },
    update: { version: { increment: 1 } },
    create: { id: CATALOG_VERSION_ROW_ID, version: 1 },
  })
  return row.version
}

/** 本进程已对齐过的目录版本（null = 尚未对齐过，下次 provider 调用必对齐）。 */
let appliedCatalogVersion: number | null = null

/** 目录版本是否与已对齐版本不一致（含首次调用 / 他实例写入后的场景）。 */
export function isModelCatalogVersionChanged(version: number): boolean {
  return appliedCatalogVersion !== version
}

/** 标记某版本已对齐（ensurePlatformChannel 完成本次对齐后调用）。 */
export function markModelCatalogVersionApplied(version: number): void {
  appliedCatalogVersion = version
}

/** TTL 过期且无在途刷新时，异步触发一次刷新（fire-and-forget，失败吞掉保旧值）。 */
function maybeRefresh(): void {
  if (!registeredPrisma) return
  if (refreshInFlight) return
  if (Date.now() - cachedAt <= MODEL_CATALOG_CACHE_TTL_MS) return
  const prisma = registeredPrisma
  refreshInFlight = refreshModelCatalogCache(prisma)
    .catch((err) => {
      console.error('[model-catalog-store] 目录缓存刷新失败，沿用旧缓存：', err)
    })
    .finally(() => {
      refreshInFlight = null
    })
}

/**
 * server 端 resolve 包装器：**与 shared `resolveModelKey` 同签名的同步函数**。
 * 调用点只换 import（`'@lnkpi/shared'` → 本模块），其余零改动。
 */
export function resolveModelKey(
  modality: StudioModality,
  requested?: string | null,
): { modelKey: string; entry: StudioModelEntry; fallback: boolean } {
  maybeRefresh()
  return resolveModelKeyFromRows(cachedRows, modality, requested)
}

// ── 测试钩子（仅测试使用；生产路径不可达） ──

/** 测试专用：重置模块级缓存/句柄（vitest isolate per file，无需跨文件协调）。 */
export function __resetModelCatalogStoreForTests(): void {
  // 冷启动行随 env 重算（voicestudio-local 的 env 条件注册回归锁依赖）。
  cachedRows = coldStartCatalogRows()
  cachedAt = 0
  registeredPrisma = null
  refreshInFlight = null
}

/** 测试专用：注入 prisma 句柄（模拟 ModelCatalogSeedService 的注册动作）。 */
export function __registerModelCatalogPrismaForTests(prisma: PrismaClient): void {
  registeredPrisma = prisma
}

/** 测试专用：把缓存标记为刚过期（下一次 resolve 触发刷新）。 */
export function __expireModelCatalogCacheForTests(): void {
  cachedAt = 0
}

/** 测试专用：观察在途刷新（同步触发后 await 它再断言新值）。 */
export function __modelCatalogRefreshInFlightForTests(): Promise<void> | null {
  return refreshInFlight
}

/** 测试专用：重置「已对齐版本」标记（每个用例独立判定首次对齐）。 */
export function __resetModelCatalogVersionForTests(): void {
  appliedCatalogVersion = null
}

/**
 * S2-1a 播种接线：Nest bootstrap 阶段注册 prisma 并**非阻塞**触发播种+装载。
 * 失败不阻断启动（缓存保持种子常量，行为与常量模式一致，下次 TTL 到期重试）。
 */
@Injectable()
export class ModelCatalogSeedService implements OnModuleInit {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  onModuleInit(): void {
    registeredPrisma = this.prisma
    void refreshModelCatalogCache(this.prisma).catch((err) => {
      console.error('[model-catalog-store] bootstrap 播种/装载失败（冷启动回落种子常量）：', err)
    })
  }
}
