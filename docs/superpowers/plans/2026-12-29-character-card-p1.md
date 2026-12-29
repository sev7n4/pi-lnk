# 角色卡 P1 实施计划：确定性锁定注入与双层覆盖守卫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 P0 建立的 `CharacterCardBinding` 与不可变版本快照接进生成请求组装层：节点一旦绑定角色卡，图/视频/音频生成必须使用所绑定版本的**那一张四格三视图图**与**那一个 `voiceProfileId`**，agent 传入的 `localRefs` / `audioVoice` / `audioRoles` 不可覆盖。

**Architecture:** `packages/shared/src/characterCardContract.ts` 追加零 IO 的 `resolveCharacterLockInjection`（唯一裁决逻辑，Nest 与 pi-runtime 共用，防「替身里重写生产逻辑」）；Nest `CharacterCardLockService` 从 DB 读绑定与版本快照，在两个强制点（`proposeGeneration` 归一化、`start*Generation` 执行前二次校验）调用解析器并把结果以**既有数据面形态**写回节点 `data.localRefs` / `data.audioVoice` / `data.audioRoles` / `data.prompt`；消费面 `resolveNodeRefs` / `generation-adapter` / `start-audio-generation` 契约零改。

**Tech Stack:** TypeScript、NestJS、`@lnkpi/shared`、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-29-character-card-lock-design.md`（§1.3 单图口径、§5、§8 AC1/AC2/AC6/AC8）

**基线 / 分支约定:** `origin/master`，且 P0 已合并；实现分支 `feat/character-card-p1`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints

- **单图契约**：每个角色绑定版本只产出**恰好 1 条** `referenceImages`（= `turnaroundUrl`）；无视角拆分、无按视角裁剪、无 `droppedViews`；多角色镜头角色卡数超过 `modelCaps.maxImageRefs` 时**显式拒绝并列出超出角色**，不随机丢弃。
- **权威源**：`CharacterCardBinding.cardVersionId` → `CharacterCardVersion(turnaroundUrl, voiceProfileId)` 是唯一身份输入；agent 工具参数、prompt 文本、画布记忆都不可覆盖。
- **双层强制点**：`proposeGeneration`（`apps/server/src/agent/agent-canvas-tools.service.ts:1550`）写锁定进节点；`startImageGeneration` (`:2685`) / `startVideoGeneration` (`:2947`) / `startAudioGeneration` (`:3183`) 从 DB 重新核验，防 agent 跳过 propose 或伪造参数。
- **音频纪律**：视频开启 `generateAudio` 时按既有二选一规则禁止同时挂 TTS 音色，冲突显式报错；VoiceStudio 不可用时显式报错，**禁静默换云端音色冒充**。
- **anchor 整串逐字**：复用 `packages/shared/src/anchorPhraseContract.ts` 的 `checkAnchorPhraseCoverage({cardText, prompt, segments})`；`cardText` 由服务端确定性构造 `锚定短语：「<anchorPhrase>」`，禁截断、禁标点改写。
- **第一原则**：消费既有 `LocalRefBinding(sourceKind='asset')` → `resolveNodeRefs` → `generation-adapter` 的 `referenceImages`/`imageWithRoles`，以及 `data.audioVoice`/`data.audioRoles` → `run_audio_generation(voice, roles)`；不新建参考图体系或新字段。
- **判据纪律**：每条核心 AC 做变异自检；vitest 只转译不类型检查 ⇒ 提交前 `tsc --noEmit`（shared/server/web 各一次）；`git status --porcelain` 必须为空。
- **命令口径**：显式 `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1`；`NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；全量 vitest 不并发 Bash。

## Review Focus

以下 5 类输入/失败模式是规格隐含、但单任务测试最容易漏、且一旦漏掉就会伤到真实用户的点：

1. **agent 在已绑定节点上传入自己的 `localRefs`（别的图）或 `voice`（别的音色）** ⇒ 必须被服务端覆盖为绑定版本或显式拒绝，绝不能静默采纳；测试见 Task 2 `AC2` 与 Task 3 `覆盖守卫` 用例。
2. **同一镜头绑定两个角色，但模型 `maxImageRefs = 1`** ⇒ 必须显式拒绝并列出超出角色，不能随机丢掉一个角色、也不能悄悄退化成单角色；测试见 Task 1 `AC6` 用例。
3. **视频节点 `generateAudio=true` 且同时绑定角色卡音色** ⇒ 双重人声；按既有二选一纪律显式报错而非静默叠加；测试见 Task 3 `视频音频冲突` 用例。
4. **`start-*-generation` 二次校验读的是 agent 传入参数而不是 DB 绑定** ⇒ 绕过 propose 的直调会拿到错误身份；测试见 Task 2 `跳过 propose 直调` 用例（替身必须调用真实 `CharacterCardLockService`）。
5. **anchorPhrase 被拼进 prompt 后被截断/标点改写，导致逐 beat 检查失败** ⇒ 必须整串逐字前置并调用 `checkAnchorPhraseCoverage` 验证所有 beat 命中；测试见 Task 1 `anchor 逐 beat` 用例。

---

### Task 1: shared 注入解析器 `resolveCharacterLockInjection`

**Files:**
- Modify: `packages/shared/src/characterCardContract.ts`（追加类型与函数）
- Modify: `packages/shared/src/characterCardContract.test.ts`（追加 AC1/AC6 用例）

**Interfaces:**
- Consumes: Task P0 的 `CharacterCardVersionInput`、`checkAnchorPhraseCoverage`（`packages/shared/src/anchorPhraseContract.ts`）、`LocalRefBinding`（`packages/shared/src/nodeRefs.ts`）。
- Produces:
  - `CharacterLockBindingInput = { slot: string; turnaroundUrl: string; voiceProfileId: string; anchorPhrase: string }`
  - `CharacterLockInjectionInput = { bindings: CharacterLockBindingInput[]; prompt: string; segments?: AnchorSegment[]; modelCaps: { maxImageRefs: number }; castRoles?: Array<{ role: string; voice: string }> }`
  - `CharacterLockInjectionResult = { ok: true; referenceImages: string[]; anchorPhrase: string; voice?: string; roles?: Array<{ role: string; voice: string }>; promptWithAnchor: string } | { ok: false; reason: string }`
  - `resolveCharacterLockInjection(input): CharacterLockInjectionResult`。Task 2/3 全部消费此函数。

- [ ] **Step 1: 写失败测试（AC1 / AC6）**

追加到 `packages/shared/src/characterCardContract.test.ts`：

```ts
import { checkAnchorPhraseCoverage } from './anchorPhraseContract.js'
import { resolveCharacterLockInjection } from './characterCardContract.js'

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const BINDING = { slot: 'primary', turnaroundUrl: 'https://cdn.example.com/linwan/v1.png', voiceProfileId: 'vp-linwan-1', anchorPhrase: ANCHOR }

describe('resolveCharacterLockInjection', () => {
  it('AC1 单角色只产出 1 条参考图与 1 个音色，anchor 整串逐 beat 覆盖', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '林晚在雨中转身。林晚抬头看镜头。',
      modelCaps: { maxImageRefs: 4 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.referenceImages).toEqual([BINDING.turnaroundUrl])
    expect(r.voice).toBe(BINDING.voiceProfileId)
    expect(r.anchorPhrase).toBe(ANCHOR)
    const report = checkAnchorPhraseCoverage({
      cardText: `锚定短语：「${ANCHOR}」`,
      prompt: r.promptWithAnchor,
    })
    expect(report.ok).toBe(true)
  })

  it('AC6 多角色超 maxImageRefs 显式拒绝并列出超出角色，不随机丢弃', () => {
    const r = resolveCharacterLockInjection({
      bindings: [
        BINDING,
        { slot: 'cast:沈砚', turnaroundUrl: 'https://cdn.example.com/shenyan/v2.png', voiceProfileId: 'vp-shenyan-1', anchorPhrase: ANCHOR },
      ],
      prompt: '林晚与沈砚对视。',
      modelCaps: { maxImageRefs: 1 },
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toContain('沈砚')
  })

  it('AC6 无视角裁剪与 droppedViews 字段', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '林晚静立。',
      modelCaps: { maxImageRefs: 1 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(Object.keys(r)).not.toContain('droppedViews')
    expect(Object.keys(r)).not.toContain('referenceViewOrder')
  })

  it('多 beat 视频 prompt 逐 beat 整串注入 anchor（checkAnchorPhraseCoverage 要求每 beat 命中）', () => {
    const r = resolveCharacterLockInjection({
      bindings: [BINDING],
      prompt: '[0-4s] 林晚在雨中转身。[4-8s] 林晚抬头看镜头。',
      modelCaps: { maxImageRefs: 4 },
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const report = checkAnchorPhraseCoverage({ cardText: `锚定短语：「${ANCHOR}」`, prompt: r.promptWithAnchor })
    expect(report.ok).toBe(true)
    expect(report.phrases[0].coveredBeats).toBe(2)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1 && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts`
Expected: FAIL（`resolveCharacterLockInjection` 未导出）。

- [ ] **Step 3: 写最小实现**

在 `characterCardContract.ts` 追加：

```ts
import { checkAnchorPhraseCoverage, splitPromptBeats, type AnchorSegment } from './anchorPhraseContract.js'

export interface CharacterLockBindingInput {
  slot: string
  turnaroundUrl: string
  voiceProfileId: string
  anchorPhrase: string
}

export interface CharacterLockInjectionInput {
  bindings: CharacterLockBindingInput[]
  prompt: string
  segments?: AnchorSegment[]
  modelCaps: { maxImageRefs: number }
  castRoles?: Array<{ role: string; voice: string }>
}

export type CharacterLockInjectionResult =
  | {
      ok: true
      referenceImages: string[]
      anchorPhrase: string
      voice?: string
      roles?: Array<{ role: string; voice: string }>
      promptWithAnchor: string
    }
  | { ok: false; reason: string }

export function resolveCharacterLockInjection(
  input: CharacterLockInjectionInput,
): CharacterLockInjectionResult {
  const bindings = input.bindings ?? []
  if (bindings.length === 0) {
    return { ok: false, reason: '节点无角色卡绑定，禁止调用锁定注入解析器' }
  }
  // 每个角色固定 1 张四格图；多角色镜头按角色数校验模型上限，不拆视角、不随机丢角色
  if (bindings.length > input.modelCaps.maxImageRefs) {
    const extra = bindings.slice(input.modelCaps.maxImageRefs).map((b) => b.slot.replace(/^cast:/, '')).join('、')
    return { ok: false, reason: `角色卡数 ${bindings.length} 超过模型参考图上限 ${input.modelCaps.maxImageRefs}，超出角色：${extra}；请减少同镜角色或换多图模型，平台不随机丢弃角色` }
  }
  const referenceImages = bindings.map((b) => b.turnaroundUrl.trim().replace(/\/+$/, ''))
  for (const b of bindings) {
    const v = validateCharacterCardVersion({
      turnaroundUrl: b.turnaroundUrl,
      anchorPhrase: b.anchorPhrase,
      immutableTraits: {},
      voiceProfileId: b.voiceProfileId,
    })
    if (!v.ok) return { ok: false, reason: `绑定 ${b.slot} 快照不合规：${v.reason}` }
  }
  const anchors = bindings.map((b) => b.anchorPhrase.trim())
  const cardText = anchors.map((a) => `锚定短语：「${a}」`).join('\n')
  const rawPrompt = String(input.prompt ?? '')
  // checkAnchorPhraseCoverage 对带时间分段的视频 prompt 要求**每个 beat 内**整串命中
  // （splitPromptBeats 从第一个 [0-4s] 起切，开头前缀不在任何 beat 内 ⇒ 必须逐 beat 注入）。
  const beats = splitPromptBeats(rawPrompt)
  const promptWithAnchor = beats.length > 0
    ? beats.map((b) => `${cardText}\n${b.text}`).join('')
    : `${cardText}\n\n${rawPrompt}`
  const check = checkAnchorPhraseCoverage({ cardText, prompt: promptWithAnchor, segments: input.segments })
  if (!check.ok) return { ok: false, reason: 'anchorPhrase 未逐 beat 整串命中，拒绝生成' }

  const primary = bindings.find((b) => b.slot === 'primary') ?? bindings[0]
  const roles = input.castRoles?.map((r) => {
    const bound = bindings.find((b) => b.slot === `cast:${r.role}`)
    return { role: r.role, voice: bound ? bound.voiceProfileId : r.voice }
  })
  return {
    ok: true,
    referenceImages,
    anchorPhrase: anchors.join('\n'),
    voice: primary.voiceProfileId,
    ...(roles ? { roles } : {}),
    promptWithAnchor,
  }
}
```

- [ ] **Step 4: 跑测试确认通过 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1 && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts && pnpm --filter @lnkpi/shared exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1
git add packages/shared/src/characterCardContract.ts packages/shared/src/characterCardContract.test.ts
git commit -m "feat(character-card): shared 单图锁定注入解析器"
```

---

### Task 2: Nest 双层强制点与覆盖守卫

**Files:**
- Create: `apps/server/src/agent/character-card/character-card-lock.service.ts`
- Create: `apps/server/src/agent/character-card/character-card-lock.service.test.ts`
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`（`:1550` `proposeGeneration`、`:2685` `startImageGeneration`、`:2947` `startVideoGeneration`、`:3183` `startAudioGeneration`）
- Modify: `apps/server/src/agent/agent.module.ts`（providers 加 `CharacterCardLockService`）

**Interfaces:**
- Consumes: Task 1 `resolveCharacterLockInjection`；P0 `CharacterCardService` 的 `findBindingsForNode(userId, sessionId, nodeId)` 与 `loadBindingSnapshots(userId, bindings)`；`videoModelProfiles` 的 `maxImageRefs`。
- Produces: `CharacterCardLockService.applyAtPropose(userId, sessionId, node)` 与 `CharacterCardLockService.verifyAtStart(userId, sessionId, node)`，两者都返回 `{ applied: true; localRefs?: LocalRefBinding[]; audioVoice?: string; audioRoles?: Array<{role:string;voice:string}>; prompt?: string } | { applied: false; reason: string }`；无绑定时返回 `{ applied: true }` 且不改任何字段（零回归）。

- [ ] **Step 1: 写失败测试（AC2 覆盖守卫，含跳过 propose 直调）**

`character-card-lock.service.test.ts` 直接实例化 `CharacterCardLockService`（替身只提供 DB 读取，裁决逻辑全部来自生产服务 + `resolveCharacterLockInjection`）：

```ts
import { describe, expect, it } from 'vitest'
import { CharacterCardLockService } from './character-card-lock.service.js'

const ANCHOR = '林晚，二十五六岁，茶褐色齐耳短发，左眼下泪痣，米色风衣，肩背旧帆布袋，肤色偏白，指甲修剪整齐，走路时习惯把右手插在风衣口袋里，说话语速偏慢且尾音放轻，整体气质安静克制。'
const SNAP = { turnaroundUrl: 'https://cdn.example.com/linwan/v1.png', voiceProfileId: 'vp-linwan-1', anchorPhrase: ANCHOR, slot: 'primary' }

function makeSvc() {
  return new CharacterCardLockService({
    findBindingsForNode: async () => [{ slot: 'primary', cardVersionId: 'v1' }],
    loadBindingSnapshots: async () => [SNAP],
    maxImageRefsForModel: () => 4,
  } as any)
}

describe('CharacterCardLockService 覆盖守卫', () => {
  it('AC2 忽略 agent 传入的 foreign localRefs/voice，结果恒为绑定版本', async () => {
    const svc = makeSvc()
    const r = await svc.applyAtPropose('u1', 's1', {
      type: 'image', prompt: '林晚在雨中转身。',
      localRefs: [{ sourceKind: 'asset', refKey: 'foreign', assetId: 'evil.png' }],
      audioVoice: 'voice-other',
    } as any)
    expect(r.applied).toBe(true)
    if (!r.applied) return
    expect(r.localRefs).toHaveLength(1)
    expect((r.localRefs![0] as any).url).toBe(SNAP.turnaroundUrl)
    expect(r.audioVoice).toBe(SNAP.voiceProfileId)
  })

  it('AC2 跳过 propose 直调 start 时仍以 DB 绑定为准', async () => {
    const svc = makeSvc()
    const r = await svc.verifyAtStart('u1', 's1', {
      type: 'audio', prompt: '林晚：我来了。', audioVoice: 'voice-other',
    } as any)
    expect(r.applied).toBe(true)
    if (!r.applied) return
    expect(r.audioVoice).toBe(SNAP.voiceProfileId)
  })

  it('零绑定时完全不干预自由生成', async () => {
    const svc = new CharacterCardLockService({
      findBindingsForNode: async () => [],
      loadBindingSnapshots: async () => [],
      maxImageRefsForModel: () => 4,
    } as any)
    const r = await svc.applyAtPropose('u1', 's1', { type: 'image', prompt: '自由创作' } as any)
    expect(r).toEqual({ applied: true })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card-lock.service.test.ts`
Expected: FAIL（服务不存在）。

- [ ] **Step 3: 写服务与两处强制点接线**

`CharacterCardLockService` 中 `applyAtPropose` 与 `verifyAtStart` 共用同一个私有 `resolve(userId, sessionId, node)`：
1. `findBindingsForNode(userId, sessionId, node.id)` 查 `CharacterCardBinding`（按 `userId` 过滤）；空数组 ⇒ 直接 `{ applied: true }`（零回归）。
2. `loadBindingSnapshots(userId, bindings)` 从 DB 取 `CharacterCardVersion` 并校验 `card.userId === userId`；任一缺失 ⇒ `{ applied:false, reason:'绑定版本缺失或归属不匹配，拒绝生成' }`。
3. `maxImageRefsForModel(node.data?.imageModel ?? node.data?.videoModel)` 取模型上限；调用 `resolveCharacterLockInjection({bindings: snapshots, prompt: node.data?.prompt ?? '', modelCaps:{maxImageRefs}, castRoles: node.data?.audioRoles })`。**不传 `segments`**：`DeliveryPlan.beats` 是 `string[]` 而非 `AnchorSegment[]`（`{start,end}[]`），anchor 覆盖率判定应由 `checkAnchorPhraseCoverage` 从 `promptWithAnchor` 的 `[0-4s]` 标记自动切分，避免类型与语义双漂移。
4. 结果 `ok:false` ⇒ 返回 `{ applied:false, reason }`，由调用方抛 `BadRequestException` 显式拒绝并交回，**不静默退回自由生成**。
5. 结果 `ok:true` ⇒ 构造 `localRefs = referenceImages.map((url) => ({ sourceKind: 'asset', refKey: 'character_card', url } satisfies LocalRefBinding))`、`prompt = result.promptWithAnchor`、音频节点 `audioVoice = result.voice`、`audioRoles = result.roles`。

接线点：
- `proposeGeneration`（`:1550`）：在写入 `update_node` 的 `data` patch 之前调用 `applyAtPropose`，把返回的 `localRefs`/`prompt`/`audioVoice`/`audioRoles` 合并进 patch（与 `inlineDataPatch` 同条 `update_node`，遵守 C2b 合规通道；`prompt` 走节点正文既有写点）。
- `startImageGeneration` / `startVideoGeneration` / `startAudioGeneration`：在读取节点后、调 provider 之前调用 `verifyAtStart`，`!applied` 抛 `BadRequestException`；`applied` 且非空字段则覆盖本次请求的 `localRefs`/`prompt`/`voice`/`roles`。视频节点若 `generateAudio=true` 且存在绑定音色，按既有二选一纪律显式报错。

- [ ] **Step 4: 跑测试确认通过 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card-lock.service.test.ts && pnpm --filter @lnkpi/server exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 变异自检（AC2）**

临时把 `verifyAtStart` 改成直接返回节点原有 `audioVoice`/`localRefs` ⇒ `跳过 propose 直调` 与 `覆盖守卫` 两个用例必须转红；恢复转绿。

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1
git add apps/server/src/agent/character-card/character-card-lock.service.ts apps/server/src/agent/character-card/character-card-lock.service.test.ts apps/server/src/agent/agent-canvas-tools.service.ts apps/server/src/agent/agent.module.ts
git commit -m "feat(character-card): 生成请求双层锁定注入与覆盖守卫"
```

---

### Task 3: 三类生成消费面接线与端到端行为测试

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.write-contract.test.ts`（或新建 `apps/server/src/agent/character-card/character-card-lock.wiring.test.ts`）

**Interfaces:**
- Consumes: Task 2 `CharacterCardLockService`；既有 `resolveNodeRefs`（`packages/shared/src/nodeRefs.ts`）、`generation-adapter`（`packages/agent/src/studio/generation-adapter.ts:812`）、`start-audio-generation`（`apps/server/src/agent/agent-canvas-tools.service.ts:3306`）。
- Produces: 无新导出；产出「从绑定表 → 节点 `data.localRefs`/`audioVoice` → `referenceImages`/`voice`」的接线断言。

- [ ] **Step 1: 写接线断言（禁止替身重写生产逻辑）**

`character-card-lock.wiring.test.ts` 断言三件事：
1. `agent-canvas-tools.service.ts` 中 `proposeGeneration` 与三个 `start*Generation` 方法体均出现 `characterCardLock` 调用（用源码扫描 + 直接调用真实 service 的双层取证，避免只靠注释匹配）。
2. 构造已绑定节点，调用真实 `startImageGeneration` 替身链到 `generation-adapter.buildImageProviderOptions`，断言 `referenceImages` 恰好 1 条且等于 `turnaroundUrl`。
3. 构造已绑定音频节点，断言送到 `run_audio_generation` 的 `voice` 等于 `voiceProfileId`；视频 `generateAudio=true` 冲突用例断言显式抛错。

- [ ] **Step 2: 跑测试确认通过 + 变异自检**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-card-lock.wiring.test.ts`
变异：临时注释掉 `startImageGeneration` 中的 `verifyAtStart` 调用 ⇒ 覆盖守卫接线断言必须转红。

- [ ] **Step 3: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1
git add apps/server/src/agent/character-card/character-card-lock.wiring.test.ts
git commit -m "test(character-card): 三类生成与锁定注入的接线断言"
```

---

### Task 4: P1 整体验收与 PR 交付

- [ ] **Step 1: 提交前必跑（逐条单独取退出码）**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p1
pnpm -r build
NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/characterCardContract.test.ts apps/server/src/agent/character-card/character-card-lock.service.test.ts apps/server/src/agent/character-card/character-card-lock.wiring.test.ts
node --experimental-strip-types scripts/verify-tool-tiering.ts
node --experimental-strip-types scripts/verify-spec-figures.ts --file docs/superpowers/specs/2026-12-29-character-card-lock-design.md
git status --porcelain
```
Expected: 全绿、工作区空。

- [ ] **Step 2: 提交 PR（需用户单独授权）**

PR 四必填：变更动机（挂卡即锁脸锁声）、影响面（`proposeGeneration` + 三个 `start*Generation` + shared 解析器，消费面零改）、验证证据（贴上述命令与输出）、是否需手工发 `runtime-deploy.yml`（**否**——P1 仅改 `packages/shared` 与 `apps/server`，`deploy.yml` 自动构建 api；pi-runtime 源码零改，无需发 runtime 镜像）。盯 CI 三 required checks 全绿并下钻 `Unit and integration tests` 确认 `Errors 0`。

- [ ] **Step 3: P1 边界确认**

P1 合并后：通过 agent 工具/API 显式绑定角色卡的节点已确定性锁住 1 张图 + 1 个音色；UI 角色卡库与七步链 S5/S7 接线由 P2 完成。
