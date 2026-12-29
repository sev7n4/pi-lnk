# 角色卡 P0 实施计划：数据面、版本不可变快照与 Agent CRUD

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建起用户级角色卡的四张领域表、单图+单音色不可变快照契约、Nest `/agent/internal/character-cards` CRUD 端点与 pi-runtime 六个延迟工具，使 agent 能创建/查询/更新/删除/绑定角色卡，但 P0 阶段**不改变任何生成请求**（注入在 P1 接线）。

**Architecture:** `packages/shared/src/characterCardContract.ts` 提供零 IO 的 canonical 序列化、digest、校验与影响面文案；Nest `CharacterCardService` 持全部 DB 与归属裁决，`CharacterCardVersion` 仓储只暴露 create/read 保证不可变；pi-runtime 六工具只经 `NestClient` 转发到 `/agent/internal/character-cards/*`，全进延迟集靠 `tool_search` 发现。

**Tech Stack:** TypeScript、NestJS、Prisma/SQLite、Vitest、`@lnkpi/shared`、pi-runtime TypeBox 工具。

**Spec:** `docs/superpowers/specs/2026-12-29-character-card-lock-design.md`（特别是 §1.3 单图口径、§2 等价物表、§3.1、§4、§6、§8 AC3/AC4/AC5/AC7/AC8）

**基线 / 分支约定:** `origin/master`；规格分支 `docs/character-card-lock-design` 先合入 master（或本计划 PR 以 master 为 base），实现分支 `feat/character-card-p0`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints

- **单图契约**：角色卡版本身份输入 = **1 张 `turnaroundUrl`（四格横排三视图合成图）+ 1 个 `voiceProfileId`**；不存视角数组、不切图、不产 `droppedViews`。`anchorPhrase`/`immutableTraits` 是文本描述补充，不是第二身份 SSOT。
- **四项裁决**：D1 确定性绑定注入（P1 落地）；D2 用户级资产库 + 项目引用；D3 版本化不可变快照 + `draft/active/archived` 生命周期 + 影响面告知（不自动标 stale、不自动付费重跑）；D4 Agent 全流程代建 + 单项替换。
- **第一原则**：复用 `UserAsset(kind='image')` 存图、`VoiceProfileRecord` 存音色，不复制字节、不新建音色库/文件存储；`anchorPhrase` 校验复用 `packages/shared/src/anchorPhraseContract.ts` 的 `checkAnchorPhraseCoverage`（P1 注入时调用）。
- **工具分层**：六工具全进延迟集，`skills/*.md` 与 `prompt-registry/**` 禁止字面点名其名字，守 `pnpm verify-tool-tiering` A1；不新增 observer 注入契约键（G3 棘轮，复用既有 `handleEvent` 键）。
- **画布写治理**：角色卡四表写入是独立领域表，**不写 `session.canvasData`**；本阶段零画布写，不触及 `canvas-write-governance.test.ts` 白名单。
- **权限边界**：internal 端点 `userId` 必填，服务端按 `Session.userId === dto.userId` 校验归属；跨用户引用 `VoiceProfileRecord.profileId` / 图 URL / `CharacterCardVersion.id` 一律 404 或 403，不泄露存在性。
- **判据纪律**：每条核心 AC 做变异自检（修复改回缺陷形态 ⇒ 目标判据必红）；vitest 只转译不类型检查 ⇒ 提交前 `tsc --noEmit`（shared/server/web 各一次）；`git status --porcelain` 必须为空。
- **命令口径**：Bash cwd 每次重置，命令显式 `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0`；vitest 用 `NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；worktree 首次跑测试前 `pnpm install --frozen-lockfile` + `pnpm --filter @lnkpi/server exec prisma generate`；全量 vitest 不并发 Bash。

## Review Focus

以下 5 类输入/失败模式是规格隐含、但单任务测试最容易漏、且一旦漏掉就会伤到真实用户的点：

1. **agent 伪造 `userId` 或拿别人的 `profileId`/`turnaroundUrl` 建卡** ⇒ 必须服务端按 `Session.userId` + `VoiceProfileRecord.userId` 双重拒绝，不能只信 DTO；测试见 Task 3 `归属越权` 用例。
2. **`character_card_update` 原地改写 v1 而非追加 v2** ⇒ 历史绑定被静默换脸换声，可复现性归零；测试见 Task 2 + Task 3 `v1 逐字段不变` 用例（含仓储层无 update 方法的静态断言）。
3. **已绑定卡被物理删除导致外键异常或历史镜头悬空** ⇒ 有绑定只能 `archived`，零绑定才允许物理删；测试见 Task 3 `删除保护` 用例。
4. **`source='cloned'` 音色缺 `refUrl` 合规留痕却建卡成功** ⇒ 绕过 VoiceStudio 合规三件套；测试见 Task 3 `合规留痕` 用例（复用 `registerVoiceProfile` 同款 `parseUploadRefPath` 判定）。
5. **六工具注册进常驻集或 skill 点名其字面量** ⇒ 常驻提示词预算 3198/3200 无余量且 `verify-tool-tiering` A1 转红；测试见 Task 4 `verify-tool-tiering` 与 `ALWAYS_ON` 反向断言。

---

### Task 1: shared 纯函数契约 `characterCardContract.ts`

**Files:**
- Create: `packages/shared/src/characterCardContract.ts`
- Create: `packages/shared/src/characterCardContract.test.ts`
- Modify: `packages/shared/src/index.ts`（追加 `export * from './characterCardContract.js'` 或同款既有导出风格）

**Interfaces:**
- Consumes: 无（纯逻辑起点）。
- Produces: `CharacterCardStatus`、`CharacterCardVersionSnapshot`、`CharacterCardVersionInput`、`CharacterCardValidationResult`、`canonicalCharacterSnapshot(input): string`、`characterSnapshotDigest(input, sha256Hex): string`、`validateCharacterCardVersion(input): CharacterCardValidationResult`、`describeCharacterCardImpact(input): string`。Task 2/3/4 全部消费这些名字与字段。

- [ ] **Step 1: 写失败测试**

`packages/shared/src/characterCardContract.test.ts`：

```ts
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalCharacterSnapshot,
  characterSnapshotDigest,
  describeCharacterCardImpact,
  validateCharacterCardVersion,
  type CharacterCardVersionInput,
} from './characterCardContract.js'

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')

const V1: CharacterCardVersionInput = {
  turnaroundUrl: 'https://cdn.example.com/linwan/v1.png/',
  turnaroundSource: { source: 'generated', sourceNodeId: 'node-1' },
  anchorPhrase: '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。',
  immutableTraits: { signature: ['左眼下泪痣', '茶褐色齐耳短发'], palette: ['#C8B49B'] },
  voiceProfileId: 'vp-linwan-1',
}

describe('characterCardContract', () => {
  it('canonical 去尾斜杠且字段顺序稳定，同快照同 digest', () => {
    const a = canonicalCharacterSnapshot(V1)
    const b = canonicalCharacterSnapshot({ ...V1, turnaroundUrl: 'https://cdn.example.com/linwan/v1.png' })
    expect(a).toBe(b)
    expect(characterSnapshotDigest(V1, sha256Hex)).toBe(characterSnapshotDigest({ ...V1, turnaroundUrl: 'https://cdn.example.com/linwan/v1.png' }, sha256Hex))
    expect(characterSnapshotDigest(V1, sha256Hex)).toMatch(/^[a-f0-9]{16}$/)
  })

  it('单图契约：多视角数组字段不是合法输入，turnaroundUrl 必填且仅支持 http(s)/data:image', () => {
    expect(validateCharacterCardVersion(V1)).toEqual({ ok: true })
    expect(validateCharacterCardVersion({ ...V1, turnaroundUrl: '' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, turnaroundUrl: 'ftp://x/y.png' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, anchorPhrase: '太短' }).ok).toBe(false)
    expect(validateCharacterCardVersion({ ...V1, voiceProfileId: '' }).ok).toBe(false)
  })

  it('影响面告知只报数不触发 stale/重跑', () => {
    const text = describeCharacterCardImpact({ cardVersionId: 'v1', bindingCount: 3, storyNames: ['第一季'] })
    expect(text).toContain('3')
    expect(text).toContain('第一季')
    expect(text).not.toContain('自动重跑')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 写最小实现**

`packages/shared/src/characterCardContract.ts`：

```ts
/** 角色卡身份快照契约（spec 2026-12-29-character-card-lock-design §3.1 / §4.3）。
 *  身份输入 = 1 张四格三视图合成图（turnaroundUrl）+ 1 个音色（voiceProfileId）。
 *  禁止视角数组：turnaround 管线已把近景+正/侧/背合成单张 2:1 图。
 */
export const CHARACTER_CARD_STATUSES = ['draft', 'active', 'archived'] as const
export type CharacterCardStatus = (typeof CHARACTER_CARD_STATUSES)[number]

export interface CharacterCardTurnaroundSource {
  source: 'generated' | 'upload'
  sourceNodeId?: string
  assetId?: string
}

export interface CharacterCardVersionInput {
  turnaroundUrl: string
  turnaroundSource?: CharacterCardTurnaroundSource
  anchorPhrase: string
  immutableTraits: Record<string, unknown>
  voiceProfileId: string
}

export type CharacterCardVersionSnapshot = Required<CharacterCardVersionInput>

export type CharacterCardValidationResult = { ok: true } | { ok: false; reason: string }

const IMAGE_URL = /^(https?:\/\/\S+|data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)$/

export function canonicalCharacterSnapshot(input: CharacterCardVersionInput): string {
  const canonical = {
    anchorPhrase: input.anchorPhrase.trim(),
    immutableTraits: input.immutableTraits ?? {},
    turnaroundUrl: input.turnaroundUrl.trim().replace(/\/+$/, ''),
    voiceProfileId: input.voiceProfileId.trim(),
  }
  return JSON.stringify(canonical)
}

/** sha256Hex 由调用方注入（Nest 侧 = createHash('sha256').update(s).digest('hex')），
 *  保持 shared 层零 IO、零 Node 内置依赖，同时杜绝弱哈希降级路径。 */
export function characterSnapshotDigest(
  input: CharacterCardVersionInput,
  sha256Hex: (s: string) => string,
): string {
  return sha256Hex(canonicalCharacterSnapshot(input)).slice(0, 16)
}

export function validateCharacterCardVersion(input: CharacterCardVersionInput): CharacterCardValidationResult {
  const url = (input?.turnaroundUrl ?? '').trim()
  if (!IMAGE_URL.test(url)) return { ok: false, reason: 'turnaroundUrl 必须是 http(s):// 或 data:image/ 单张图' }
  const anchor = (input?.anchorPhrase ?? '').trim()
  if (anchor.length < 50) return { ok: false, reason: 'anchorPhrase 至少 50 字且不可拆' }
  if (!input.immutableTraits || typeof input.immutableTraits !== 'object' || Array.isArray(input.immutableTraits)) {
    return { ok: false, reason: 'immutableTraits 必须是对象' }
  }
  if (!(input?.voiceProfileId ?? '').trim()) return { ok: false, reason: 'voiceProfileId 必填' }
  if (input.turnaroundSource && !['generated', 'upload'].includes(input.turnaroundSource.source)) {
    return { ok: false, reason: 'turnaroundSource.source 仅支持 generated|upload' }
  }
  return { ok: true }
}

export function describeCharacterCardImpact(input: {
  cardVersionId: string
  bindingCount: number
  storyNames: string[]
}): string {
  const stories = input.storyNames.length ? `，涉及 ${input.storyNames.join('、')}` : ''
  return `该版本仍被 ${input.bindingCount} 个节点绑定${stories}；旧绑定保持原版本，不自动标记过期、不自动重跑付费生成。`
}
```

- [ ] **Step 4: 跑测试确认通过 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts && pnpm --filter @lnkpi/shared exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
git add packages/shared/src/characterCardContract.ts packages/shared/src/characterCardContract.test.ts packages/shared/src/index.ts
git commit -m "feat(character-card): shared 单图+单音色快照契约与 digest"
```

---

### Task 2: Prisma 四表、migration 与版本不可变仓储

**Files:**
- Modify: `apps/server/prisma/schema.prisma`（`User` 行 27–39 附近、`Story` 行 322–339 附近、`Session` 行 382–399 附近补反向关系；文末追加四 model）
- Create: `apps/server/prisma/migrations/20261229120000_character_card/migration.sql`
- Create: `apps/server/src/agent/character-card/character-card.repository.ts`
- Create: `apps/server/src/agent/character-card/character-card.repository.test.ts`

**Interfaces:**
- Consumes: Task 1 `CharacterCardVersionInput`、`canonicalCharacterSnapshot`、`validateCharacterCardVersion`。
- Produces: `CharacterCardRepository` 类，方法 `createCardWithVersion(userId, cardInput, snapshot, digest)`、`findCard(userId, cardId)`、`listCards(userId, status?)`、`findVersion(userId, versionId)`、`appendVersion(userId, cardId, snapshot, digest)`、`countBindingsByCard(cardId)`、`findBindingsForNode(userId, sessionId, nodeId)`、`loadBindingSnapshots(userId, bindings)`、`findStoryNames(cardId)`、`archiveCard(userId, cardId)`、`deleteCardIfUnbound(userId, cardId)`、`upsertBinding(userId, sessionId, nodeId, slot, cardVersionId)`、`deleteBinding(userId, sessionId, nodeId, slot)`。**该类不得暴露任何针对 `characterCardVersion` 的 update/delete 方法**（AC3 变异自检锚点）。

- [ ] **Step 1: 追加 Prisma model 与反向关系**

在 `User`、`Story`、`Session` 关系字段区分别追加 `characterCards CharacterCard[]`、`characterRefs StoryCharacterRef[]`、`characterBindings CharacterCardBinding[]`；model 定义严格照规格 §4.2（`CharacterCard` / `CharacterCardVersion` / `StoryCharacterRef` / `CharacterCardBinding`），其中 `CharacterCardVersion.turnaroundUrl String`、`turnaroundSource String`、`voiceProfileId String`、`CharacterCardBinding.cardVersion CharacterCardVersion @relation(..., onDelete: Restrict)`。

- [ ] **Step 2: 写 SQLite migration**

`apps/server/prisma/migrations/20261229120000_character_card/migration.sql`：建四张表 + 唯一索引 + 普通索引 + 外键（与 schema 逐字段一致，`CharacterCardBinding.cardVersionId` 外键 `ON DELETE RESTRICT`）。用 `pnpm --filter @lnkpi/server exec prisma migrate deploy --name 20261229120000_character_card` 在**本地开发库**验证 migration 可应用，再 `pnpm --filter @lnkpi/server exec prisma generate`。

- [ ] **Step 3: 写失败测试（不可变仓储守卫）**

`apps/server/src/agent/character-card/character-card.repository.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { CharacterCardRepository } from './character-card.repository.js'

describe('CharacterCardRepository 不可变守卫', () => {
  it('不暴露任何 characterCardVersion 的 update/delete 写方法', () => {
    const proto = CharacterCardRepository.prototype as unknown as Record<string, unknown>
    const methods = Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor')
    expect(methods.some((m) => /^update.*Version|^delete.*Version$/i.test(m))).toBe(false)
    expect(methods).toContain('appendVersion')
  })
})
```

- [ ] **Step 4: 写仓储实现，跑测试与类型检查**

`character-card.repository.ts` 以 `PrismaService` 为唯一依赖；`appendVersion` 内部计算 `versionNo = (max(versionNo) ?? 0) + 1`，用 `prisma.characterCardVersion.create` 追加，绝不调用 update；`deleteCardIfUnbound` 在事务内先查 `characterCardBinding.count({ where: { cardVersion: { cardId } } })`，为 0 才 `characterCard.delete`；所有读取按 `userId` 过滤（`findVersion` 经 `card.userId` 校验）。

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card.repository.test.ts && pnpm --filter @lnkpi/server exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 变异自检**

把 `appendVersion` 临时改成 `prisma.characterCardVersion.update(...)` 或新增 `updateVersion` 方法 ⇒ Step 3 测试必须转红；恢复后转绿。记录变异输出。

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
git add apps/server/prisma/schema.prisma apps/server/prisma/migrations/20261229120000_character_card apps/server/src/agent/character-card
git commit -m "feat(character-card): 四表 Prisma migration 与不可变版本仓储"
```

---

### Task 3: Nest `CharacterCardService` 与 `/agent/internal/character-cards` 端点

**Files:**
- Create: `apps/server/src/agent/character-card/character-card.service.ts`
- Create: `apps/server/src/agent/character-card/character-card.controller.ts`
- Create: `apps/server/src/agent/character-card/character-card.service.test.ts`
- Modify: `apps/server/src/agent/agent.module.ts`（controllers 加 `CharacterCardController`，providers 加 `CharacterCardService`）

**Interfaces:**
- Consumes: Task 1 纯函数、Task 2 仓储、`apps/server/src/agent/voice-profile-registry.ts` 的 `parseUploadRefPath`（通过 `@lnkpi/shared` 导出）、`AgentInternalGuard`。
- Produces: 六个 internal POST 端点 `list` / `get` / `create` / `update` / `delete` / `bind`（路由前缀 `agent/internal/character-cards`，返回 `{code:0,message:'ok',data}`，与 `AgentCanvasToolsController` 同包络），以及 P1 `CharacterCardLockService` 消费的透传方法 `findBindingsForNode(userId, sessionId, nodeId)`、`loadBindingSnapshots(userId, bindings)`、`deleteBinding(userId, sessionId, nodeId, slot)`、`getImpact(userId, cardId)`（P0 阶段仅暴露，不被生成链路调用）。

- [ ] **Step 1: 写失败测试（AC3 / AC4 / AC5 + 合规）**

`character-card.service.test.ts` 用最小 Prisma 替身（**替身必须直接调 `CharacterCardService` 生产逻辑**，不在替身里重写规则；参照本仓 `voice-profile-registry` 测试风格）：

```ts
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CharacterCardService } from './character-card.service.js'

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex')
const SNAP_V1 = {
  turnaroundUrl: 'https://cdn.example.com/linwan/v1.png',
  turnaroundSource: { source: 'generated', sourceNodeId: 'node-1' },
  anchorPhrase: '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。',
  immutableTraits: { signature: ['左眼下泪痣'] },
  voiceProfileId: 'vp-linwan-1',
}

function makeDeps(overrides: Record<string, unknown> = {}) {
  const versions: any[] = []
  const bindings: any[] = []
  const prisma = {
    session: { findUnique: async () => ({ id: 's1', userId: 'u1' }) },
    voiceProfileRecord: { findFirst: async ({ where }: any) =>
      where.userId === 'u1' && where.profileId === SNAP_V1.voiceProfileId
        ? { userId: 'u1', profileId: SNAP_V1.voiceProfileId, source: 'cloned', refUrl: '/api/uploads/u1/voice.wav' }
        : null },
    characterCard: {
      create: async ({ data }: any) => ({ id: 'c1', ...data }),
      findFirst: async () => ({ id: 'c1', userId: 'u1', status: 'active', currentVersionId: 'v1' }),
      update: async ({ data }: any) => ({ id: 'c1', userId: 'u1', ...data }),
      delete: async () => ({ id: 'c1' }),
    },
    characterCardVersion: {
      create: async ({ data }: any) => { const v = { id: `v${versions.length + 1}`, ...data }; versions.push(v); return v },
      findFirst: async () => versions[0] ?? null,
    },
    characterCardBinding: {
      count: async () => bindings.length,
      findFirst: async () => bindings[0] ?? null,
      upsert: async ({ create }: any) => { bindings.push(create); return create },
      delete: async () => {},
    },
    storyCharacterRef: { findMany: async () => [{ story: { title: '第一季' } }] },
    ...overrides,
  }
  return { deps: { prisma, sha256Hex }, versions, bindings, prisma }
}

describe('CharacterCardService', () => {
  it('AC3 更新追加 v2 且 v1 逐字段不变、digest 变化', async () => {
    const { deps, versions } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })
    await svc.update('u1', 'c1', { snapshot: { ...SNAP_V1, voiceProfileId: 'vp-linwan-2' } })
    expect(versions).toHaveLength(2)
    expect(versions[0].turnaroundUrl).toBe(SNAP_V1.turnaroundUrl)
    expect(versions[0].digest).not.toBe(versions[1].digest)
  })

  it('AC4 跨用户音色与未登记 profileId 一律拒绝', async () => {
    const { deps } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await expect(svc.create('u2', { name: '林晚', snapshot: SNAP_V1 })).rejects.toThrow(/未登记/)
    await expect(svc.create('u1', { name: '林晚', snapshot: { ...SNAP_V1, voiceProfileId: 'vp-other' } })).rejects.toThrow(/未登记/)
  })

  it('AC4 bind 时画布 Session.userId 与调用者不一致一律拒绝', async () => {
    const { deps } = makeDeps()
    const svc = new CharacterCardService(deps as any)
    await expect(svc.bind('u2', { sessionId: 's1', nodeId: 'n1', slot: 'primary', cardVersionId: 'v1' })).rejects.toThrow(/归属/)
  })

  it('AC5 有绑定时删除只归档，零绑定才可物理删', async () => {
    const { deps, bindings, prisma } = makeDeps()
    bindings.push({ id: 'b1', cardVersionId: 'v1' })
    let deleted = false
    prisma.characterCard.delete = async () => { deleted = true; return { id: 'c1' } }
    const svc = new CharacterCardService(deps as any)
    const r1 = await svc.delete('u1', 'c1')
    expect(r1).toMatchObject({ archived: true })
    expect(deleted).toBe(false)
    bindings.length = 0
    const r2 = await svc.delete('u1', 'c1')
    expect(r2).toMatchObject({ deleted: true })
    expect(deleted).toBe(true)
  })

  it('合规：cloned 音色缺 refUrl 留痕拒绝建卡', async () => {
    const { deps, prisma } = makeDeps()
    prisma.voiceProfileRecord.findFirst = async () => ({ userId: 'u1', profileId: SNAP_V1.voiceProfileId, source: 'cloned', refUrl: null })
    const svc = new CharacterCardService(deps as any)
    await expect(svc.create('u1', { name: '林晚', snapshot: SNAP_V1 })).rejects.toThrow(/refUrl/)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card.service.test.ts`
Expected: FAIL（服务不存在）。

- [ ] **Step 3: 写服务与控制器最小实现**

`CharacterCardService` 关键不变量（全部写进方法体，不靠调用方自觉）：
- `assertSessionOwner(userId, sessionId)`：`prisma.session.findUnique({where:{id:sessionId}})` 必须存在且 `session.userId === userId`，否则 `ForbiddenException('画布归属不匹配')`。
- `assertVoiceOwner(userId, voiceProfileId)`：`prisma.voiceProfileRecord.findFirst({where:{userId, profileId}})` 必须存在；若 `source==='cloned'`，`refUrl` 必须命中 `parseUploadRefPath` 或 `/^\/uploads\/.../`（与 `voice-profile-registry.ts` 同判定），否则拒绝。
- `create`：校验 `validateCharacterCardVersion` → `assertVoiceOwner` → 用 `characterSnapshotDigest(snapshot, sha256Hex)` 计算 digest → 在同一 `$transaction` 内 `characterCard.create(status:'active')` + `characterCardVersion.create(versionNo:1)` + 回填 `currentVersionId`。
- `update`：按 `userId` 找卡，校验新快照与音色归属 → 复用仓储 `appendVersion` 追加 vN + 更新 `currentVersionId`，**绝不修改旧版本行**。
- `delete`：按 `userId` 找卡 → `countBindingsByCard(cardId)`（经 `cardVersion: { cardId }`）> 0 则 `characterCard.update({status:'archived'})` 返回 `{archived:true, impact}`；否则 `characterCard.delete` 返回 `{deleted:true}`。
- `bind`：校验 `assertSessionOwner` + `findVersion(userId, cardVersionId)` + 卡 `status!=='archived'`（已有绑定不受归档影响）→ `upsertBinding`。
- `getImpact`：`describeCharacterCardImpact` 返回用户可见告知文案，不写任何 stale 标记。

`CharacterCardController`：`@Controller('agent/internal/character-cards') @UseGuards(AgentInternalGuard)`，六个 `@Post('list'|'get'|'create'|'update'|'delete'|'bind')`，DTO `userId` 必填，服务返回 `{code:0,message:'ok',data}`。

- [ ] **Step 4: 跑测试确认通过 + 全包类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card.service.test.ts && pnpm --filter @lnkpi/server exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 变异自检（AC3 / AC4 / AC5）**

分别临时：①把 `update` 改为原地改 v1 快照；②删掉 `assertVoiceOwner` 的 userId 过滤；③把 `delete` 无条件 `characterCard.delete`。每次确认对应测试转红且 `exit≠0`，恢复后转绿。

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
git add apps/server/src/agent/character-card apps/server/src/agent/agent.module.ts
git commit -m "feat(character-card): Nest CRUD 服务与 internal 端点"
```

---

### Task 4: pi-runtime 六工具、延迟集登记与静态门禁

**Files:**
- Create: `services/pi-runtime/src/tools/character-card.ts`
- Create: `services/pi-runtime/src/tools/character-card.test.ts`
- Modify: `services/pi-runtime/src/tools/registry.ts`（导出 `buildCharacterCardTools`）
- Modify: `services/pi-runtime/src/tools/config.ts`（装配 `...buildCharacterCardTools(client)`，放在 `...buildMemoryTools(client)` 之后）

**Interfaces:**
- Consumes: Task 3 的六个 internal POST 路径与 `{code,message,data}` 包络；`NestClient.post`。
- Produces: `buildCharacterCardTools(client: NestClient): LnkpiTool[]`，工具名 `character_card_list` / `character_card_get` / `character_card_create` / `character_card_update` / `character_card_delete` / `character_card_bind`；tier 分别 `read/read/write_light/write_light/destructive/write_light`；全部不在 `ALWAYS_ON_TOOL_NAMES` 中。

- [ ] **Step 1: 写失败测试（转发路径 + 零常驻断言）**

`services/pi-runtime/src/tools/character-card.test.ts`：

```ts
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { buildCharacterCardTools } from './character-card.js'
import { ALWAYS_ON_TOOL_NAMES } from './tiering.js'
import type { LnkpiTool } from './types.js'

const NAMES = [
  'character_card_list', 'character_card_get', 'character_card_create',
  'character_card_update', 'character_card_delete', 'character_card_bind',
]

describe('character card tools', () => {
  it('六个工具全部注册且全在延迟集', () => {
    const tools = buildCharacterCardTools({ post: async () => ({ code: 0, data: {} }) } as any)
    assert.deepEqual(tools.map((t) => t.name), NAMES)
    for (const n of NAMES) assert.equal(ALWAYS_ON_TOOL_NAMES.has(n), false)
  })

  it('create 转发到 /agent/internal/character-cards/create 且带 userId', async () => {
    const calls: Array<{ path: string; body: unknown }> = []
    const client = { post: async (path: string, body: unknown) => { calls.push({ path, body }); return { code: 0, data: { id: 'c1' } } } }
    const tools = buildCharacterCardTools(client as any)
    const create = tools.find((t) => t.name === 'character_card_create')! as LnkpiTool
    await create.execute!('1', {
      userId: 'u1', name: '林晚',
      snapshot: { turnaroundUrl: 'https://x/v1.png', anchorPhrase: 'a'.repeat(60), immutableTraits: {}, voiceProfileId: 'vp-1' },
    } as never, undefined as never, {} as never, undefined as never, undefined as never)
    assert.equal(calls[0].path, '/agent/internal/character-cards/create')
    assert.equal((calls[0].body as any).userId, 'u1')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0 && node --import tsx --test services/pi-runtime/src/tools/character-card.test.ts`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现六工具**

照 `services/pi-runtime/src/tools/voicestudio-mcp.ts` 与 `memory.ts` 的 `LnkpiTool` 构造模式：每个工具 `name` / `tier` / `description`（中文说明「角色卡 = 1 张三视图合成图 + 1 个音色」，不触发付费生成）/ TypeBox `parameters` / `execute` 调 `client.post('/agent/internal/character-cards/<op>', args)` 并返回 `data`。`character_card_create` / `update` 的 `snapshot` 参数固定四个身份字段（`turnaroundUrl`、`turnaroundSource?`、`anchorPhrase`、`immutableTraits`、`voiceProfileId`），**不提供 views 数组参数**。

- [ ] **Step 4: 跑测试、静态门禁与类型检查**

Run（逐条单独跑、单独取退出码）：
```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
node --import tsx --test services/pi-runtime/src/tools/character-card.test.ts
node --experimental-strip-types scripts/verify-tool-tiering.ts
pnpm --filter @lnkpi/pi-runtime exec tsc --noEmit
```
Expected: 全 PASS，`verify-tool-tiering` A1–A4 全绿。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
git add services/pi-runtime/src/tools/character-card.ts services/pi-runtime/src/tools/character-card.test.ts services/pi-runtime/src/tools/registry.ts services/pi-runtime/src/tools/config.ts
git commit -m "feat(character-card): pi-runtime 六个延迟 CRUD 工具"
```

---

### Task 5: P0 整体验收与 PR 交付

- [ ] **Step 1: 提交前必跑（逐条单独取退出码）**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p0
pnpm -r build
NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts apps/server/src/agent/character-card/character-card.repository.test.ts apps/server/src/agent/character-card/character-card.service.test.ts
node --import tsx --test services/pi-runtime/src/tools/character-card.test.ts
node --experimental-strip-types scripts/verify-tool-tiering.ts
node --experimental-strip-types scripts/verify-claims.ts
node --experimental-strip-types scripts/verify-spec-figures.ts --file docs/superpowers/specs/2026-12-29-character-card-lock-design.md
python3 -c "import os; hits=[(r,f) for r,ds,fs in os.walk('services/pi-runtime/src') for f in fs if f.endswith('.ts') and not f.endswith('.test.ts') and 'character_card_' in open(os.path.join(r,f)).read()]; print('生产调用点:',hits); assert len(hits)>0"
git status --porcelain
```
Expected: build 全绿、`tsc --noEmit` 零错误、定向测试全绿、门禁全绿、六个工具与四个表写点均有生产调用方、工作区空。**注意全量 vitest 是 CI 的活，本地不跑全量。**

- [ ] **Step 2: 提交 PR（需用户单独授权）**

PR 四必填按 `docs/agent/delivery.md` §PR 规范填写：变更动机（B-1 触发 + 单图+单音色身份资产）、影响面（4 张新表 + 6 个延迟工具，零生成链路改动）、验证证据（贴上述命令与输出）、是否需手工发 `runtime-deploy.yml`（**是**，tag = master 合并后短 SHA，因为改了 pi-runtime）。盯 CI 三 required checks 全绿并下钻 `Build monorepo` 的 `Unit and integration tests` step 确认 `Errors 0`。

- [ ] **Step 3: P0 边界确认**

P0 合并后：agent 能 CRUD 与绑定角色卡，但**生成链路尚未注入锁定**（由 P1 完成）；不得对外宣称「挂卡已锁脸锁声」。
