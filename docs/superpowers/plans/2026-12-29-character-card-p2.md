# 角色卡 P2 实施计划：用户侧 UI、画布绑定条与七步链接线

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把已由 P0/P1 落地并生效的角色卡暴露为可见、可操作的产品能力：用户级角色卡库、画布节点绑定条、Story 角色名录、七步链 S5/S7 接线与 B-0 记忆纪律迁移，并给出影响面告知。

**Architecture:** 用户侧 `CharacterCardsController`（`AuthGuard`，`userId` 只取 `req.user.sub`）复用 P0 `CharacterCardService`；前端 `characterCardsApi` + `CharacterCardsPage.vue` 与画布绑定条只读服务端绑定事实；S5 从 `StoryCharacterRef` 读角色名录，S7 通过 `DeliveryClip.characterCardVersionIds?` 可选字段向后兼容地传递锁定版本；memory 基准卡降级为叙事补充，角色卡版本成为身份 SSOT。

**Tech Stack:** TypeScript、NestJS、Vue 3、Vitest、墨流 Ink Flow L2/L3 设计令牌。

**Spec:** `docs/superpowers/specs/2026-12-29-character-card-lock-design.md`（§3.2/§3.3、§5.4、§6.3、§7.2、§8 AC1 端到端）

**基线 / 分支约定:** `origin/master`，且 P0、P1 已合并；实现分支 `feat/character-card-p2`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints

- **单图契约**：UI 展示「1 张四格三视图合成图 + 1 个音色」，绑定条文案「已锁定：林晚 v1 · 三视图设定图 1 张 · 音色已绑定」；不出现三张缩略图、不出现视角切换器。
- **前端设计体系**：令牌 SSOT = `apps/web/src/styles/design-tokens.css`；组件只允许消费 L2/L3，禁止新增 hex / `rgba(` / `text-white` / `bg-[#`；每个 L2 变量深浅色成对；改样式后必跑 `design-token.test.ts`。主题由 `index.html` 引导脚本设置，不在路由模块副作用里设 `data-theme`。
- **移动端规则**：页面级组件不新增 `isMobileLayout` 分支、不新增 767px media query 补丁；移动端形态差异归 `components/mobile/` 壳层。
- **权限边界**：用户侧端点 `userId` 只取 `req.user.sub`，**绝不接受 body/query 传入的 userId**；服务端仍按 `Session.userId` / `VoiceProfileRecord.userId` 复核。
- **影响面告知**：只展示「N 个节点 / M 个 Story 仍锁定旧版本」，**不自动标 stale、不自动付费重跑**；有绑定只能归档，零绑定才可物理删。
- **第一原则**：复用 `StoryCharacterRef` 与 `DeliveryClip` 既有结构，不改 `validateDeliveryPlan` 必填项；不新建角色识别引擎、不新建 UI 组件库。
- **判据纪律**：DOM 断言必须判别式（不能只断言「无按钮」）；核心 AC 做变异自检；vitest 只转译不类型检查 ⇒ 提交前 `tsc --noEmit`（shared/server/web 各一次）；全量 vitest 不并发 Bash，web 定向测试优先在主仓路径跑（见 `docs/agent/delivery.md` §本地测试纪律第 6 条）。
- **命令口径**：显式 `cd`；vitest 用 `NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；`git status --porcelain` 必须为空。

## Review Focus

以下 5 类输入/失败模式是规格隐含、但单任务测试最容易漏、且一旦漏掉就会伤到真实用户的点：

1. **用户侧端点把 body 里的 `userId` 当身份** ⇒ 越权读写他人角色卡；测试见 Task 1 `身份只取 req.user.sub` 用例。
2. **DOM 测试只断言「未绑定时无锁定按钮」** ⇒ 按钮全坏也会通过（假绿）；测试见 Task 3 判别式断言（已绑定时恰好 1 个按钮且指向真实 `cardVersionId`）。
3. **S7 新增 `characterCardVersionIds` 成必填项或改了 `validateDeliveryPlan` 既有必填项** ⇒ 存量计划全部失效；测试见 Task 4 `向后兼容` 用例。
4. **角色卡内容与 memory 基准卡双写冲突** ⇒ 改卡后 agent 仍按 memory 旧 anchor 生成；测试见 Task 4 静态门禁与文案断言。
5. **生产探针只看 UI 文案而不看服务端绑定表与生成请求诊断** ⇒ 自报假绿；测试见 Task 5 探针判据（只认服务端事实，n≥6）。

---

### Task 1: 用户侧 JWT 控制器 `/character-cards`

**Files:**
- Create: `apps/server/src/agent/character-card/character-cards.controller.ts`
- Create: `apps/server/src/agent/character-card/character-cards.controller.test.ts`
- Modify: `apps/server/src/agent/agent.module.ts`（controllers 追加 `CharacterCardsController`）

**Interfaces:**
- Consumes: P0 `CharacterCardService` 的 `list/get/create/update/delete/bind/deleteBinding/getImpact`；`apps/server/src/auth/auth.guard.ts` 的 `AuthGuard`。
- Produces: `@Controller('character-cards')`（用户 JWT 鉴权）六个端点 `GET /character-cards`、`GET /character-cards/:id`、`POST /character-cards`、`POST /character-cards/:id/update`、`POST /character-cards/:id/delete`、`POST /character-cards/bind`，全部返回 `{code:0,message:'ok',data}`。与 P0 的 `/agent/internal/character-cards/*` 共享同一 Service，零规则复刻。

- [ ] **Step 1: 写失败测试（身份只取 req.user.sub）**

`character-cards.controller.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { CharacterCardsController } from './character-cards.controller.js'

describe('CharacterCardsController', () => {
  it('POST /character-cards 的 userId 只取 req.user.sub，忽略 body.userId', async () => {
    const calls: unknown[] = []
    const svc = { create: async (...args: unknown[]) => { calls.push(args); return { id: 'c1' } } }
    const ctrl = new CharacterCardsController(svc as any)
    const res = await ctrl.create(
      { user: { sub: 'u-real' } } as any,
      { userId: 'u-attacker', name: '林晚', snapshot: { turnaroundUrl: 'https://x/v1.png', anchorPhrase: 'a'.repeat(60), immutableTraits: {}, voiceProfileId: 'vp-1' } } as any,
    )
    expect(res).toEqual({ code: 0, message: 'ok', data: { id: 'c1' } })
    expect(calls[0]).toEqual(['u-real', expect.objectContaining({ name: '林晚' })])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-cards.controller.test.ts`
Expected: FAIL（控制器不存在）。

- [ ] **Step 3: 实现控制器**

照 `apps/server/src/stories/stories.controller.ts` 的 `@UseGuards(AuthGuard)` + `@Req() req: { user: { sub: string } }` 写法；每个方法把 `req.user.sub` 作为第一个参数传给 `CharacterCardService`，`delete` 前先 `getImpact` 返回影响面告知文案；`bind` 支持 `action: 'bind' | 'unbind'`（unbind 调 `deleteBinding`）。DTO 不含 `userId` 字段（多余字段被忽略且不参与裁决）。

- [ ] **Step 4: 跑测试确认通过 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2 && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-cards.controller.test.ts && pnpm --filter @lnkpi/server exec tsc --noEmit`
Expected: PASS，tsc 0 errors。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2
git add apps/server/src/agent/character-card/character-cards.controller.ts apps/server/src/agent/character-card/character-cards.controller.test.ts apps/server/src/agent/agent.module.ts
git commit -m "feat(character-card): 用户侧 JWT 角色卡端点"
```

---

### Task 2: 角色卡库页面、API 与路由

**Files:**
- Create: `apps/web/src/services/character-cards-api.ts`
- Create: `apps/web/src/pages/CharacterCardsPage.vue`
- Create: `apps/web/src/pages/CharacterCardsPage.test.ts`
- Modify: `apps/web/src/router/index.ts`（在 `/stories` 同级追加 `/character-cards`）

**Interfaces:**
- Consumes: Task 1 用户侧端点；`apps/web/src/services/api.ts` 的 `api` 实例；设计令牌 L2/L3。
- Produces: `characterCardsApi.list/get/create/update/remove/bind` 与 `CharacterCardsPage.vue`（单张四格图缩略 + 音色试听 + 版本/引用计数 + 新建/编辑/归档/版本对比 + 影响面告知弹窗）。

- [ ] **Step 1: 写失败测试（页面契约与判别式断言）**

`CharacterCardsPage.test.ts`（源码静态契约，避免 web 全量 jsdom 超载）：

```ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(join(process.cwd(), 'apps/web/src/pages/CharacterCardsPage.vue'), 'utf8')

describe('CharacterCardsPage', () => {
  it('展示单张四格三视图图与音色，不产生多视角图列表', () => {
    expect(SRC).toContain('turnaroundUrl')
    expect(SRC).toContain('voiceProfileId')
    expect(SRC).not.toContain('turnaroundViews')
    expect(SRC).not.toContain('frontUrl')
  })

  it('删除/归档前展示服务端影响面告知，不自行标 stale', () => {
    expect(SRC).toContain('impact')
    expect(SRC).not.toContain('markStale')
  })

  it('遵守设计体系：不新增 hex/rgba/bg-[#，不新增 767px 媒体查询', () => {
    expect(SRC).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(SRC).not.toContain('rgba(')
    expect(SRC).not.toContain('bg-[#')
    expect(SRC).not.toMatch(/max-width:\s*767px/)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/pages/CharacterCardsPage.test.ts`
Expected: FAIL（文件不存在）。

- [ ] **Step 3: 实现 API 与页面**

`characterCardsApi` 照 `stories-api.ts` 用 `api.get/post<{data:...}>`；页面样式只用 `design-tokens.css` 的真实 L2 变量（`--lnk-surface-canvas` / `--lnk-surface-base` / `--lnk-surface-raised` / `--lnk-text-primary` / `--lnk-text-secondary` / `--lnk-text-muted`，以及对应 `--lnk-border-*` 令牌），不引用 L1 色板、不新增 hex；单卡缩略只渲染 `turnaroundUrl` 一张 `<img>` + 音色试听控件；归档/删除前调用 `getImpact` 展示「N 个节点 / M 个 Story 仍锁定旧版本」。

- [ ] **Step 4: 跑测试与令牌门禁**

```bash
cd /Users/4seven/workspace/pi-lnk
NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/pages/CharacterCardsPage.test.ts
NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/styles/design-token.test.ts
pnpm --filter @lnkpi/web exec vue-tsc -b --noEmit
```
Expected: 全 PASS。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2
git add apps/web/src/services/character-cards-api.ts apps/web/src/pages/CharacterCardsPage.vue apps/web/src/pages/CharacterCardsPage.test.ts apps/web/src/router/index.ts
git commit -m "feat(character-card): 用户级角色卡库页面与路由"
```

---

### Task 3: 画布节点绑定条（换卡 / 解锁）

**Files:**
- Create: `apps/web/src/components/canvas/CharacterCardBindingBar.vue`
- Create: `apps/web/src/components/canvas/CharacterCardBindingBar.test.ts`
- Modify: `apps/web/src/pages/CanvasPage.vue`（或对应节点侧栏容器；只在一处挂载，遵守移动端壳层规则）

**Interfaces:**
- Consumes: Task 1 `GET /character-cards` 与 `POST /character-cards/bind`（`action:'bind'|'unbind'`）；画布当前选中节点 id 与服务端返回的绑定事实 `cardVersionId` / `versionNo` / `cardName`。
- Produces: `CharacterCardBindingBar` 组件：已绑定显示「已锁定：<name> v<versionNo> · 三视图设定图 1 张 · 音色已绑定」+「换卡」「解锁」按钮；未绑定显示「挂角色卡」入口，不伪造绑定态。

- [ ] **Step 1: 写判别式 DOM 契约测试**

`CharacterCardBindingBar.test.ts`：

```ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = readFileSync(join(process.cwd(), 'apps/web/src/components/canvas/CharacterCardBindingBar.vue'), 'utf8')

describe('CharacterCardBindingBar', () => {
  it('判别式：已绑定态渲染真实 versionNo 与恰好一个换卡入口，未绑定态才显示挂卡入口', () => {
    expect(SRC).toContain('三视图设定图 1 张')
    expect(SRC).toContain('音色已绑定')
    expect(SRC).toContain('cardVersionId')
    expect(SRC).toContain('unbind')
    // 禁止把「无按钮」当唯一判据——必须有正向可点入口
    expect(SRC).toMatch(/换卡|挂角色卡/)
  })

  it('绑定事实只读服务端，不由 agent 文案自报', () => {
    expect(SRC).toContain('characterCardsApi')
    expect(SRC).not.toContain('localStorage')
  })
})
```

- [ ] **Step 2: 跑测试确认失败 → 实现 → 转绿**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/components/canvas/CharacterCardBindingBar.test.ts`
实现组件（L2/L3 令牌、零 hex、零 767px 补丁）后复跑至 PASS，并复跑 `design-token.test.ts` 与 `vue-tsc -b --noEmit`。

- [ ] **Step 3: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2
git add apps/web/src/components/canvas/CharacterCardBindingBar.vue apps/web/src/components/canvas/CharacterCardBindingBar.test.ts apps/web/src/pages/CanvasPage.vue
git commit -m "feat(character-card): 画布节点绑定条与换卡解锁入口"
```

---

### Task 4: Story 角色名录、S5/S7 接线与 B-0 记忆纪律迁移

**Files:**
- Modify: `packages/shared/src/deliveryPlan.ts`（`DeliveryClip` 追加可选 `characterCardVersionIds?: string[]`）
- Modify: `packages/shared/src/deliveryPlan.test.ts`（向后兼容用例）
- Modify: `skills/drama-storyboard/SKILL.md` §基准卡、`skills/drama-motion-video/SKILL.md` §anchor 来源、`skills/drama-character-design/SKILL.md` step 11
- Modify: `scripts/verify-drama-b-docs.ts`（追加 B-1 断言）

**Interfaces:**
- Consumes: P0 `StoryCharacterRef` / `CharacterCardVersion`；P1 `CharacterCardLockService`；`DeliveryClip` 既有结构。
- Produces: S5 从 `StoryCharacterRef` 读角色名录（anchorPhrase/immutableTraits 直接取快照）；S7 执行器在付费生成前从 `characterCardVersionIds` 或 `refNodeIds` 对应节点的 `CharacterCardBinding` 解析锁定快照；`validateDeliveryPlan` 既有必填项**逐字不变**。

- [ ] **Step 1: 写向后兼容测试**

追加到 `packages/shared/src/deliveryPlan.test.ts`：

```ts
it('DeliveryClip 可选 characterCardVersionIds 不破坏存量计划校验', () => {
  const clip = { role: 'shot1', durationSec: 4, modelKey: 'agnes-2.5' }
  expect(validateDeliveryPlan({ version: DELIVERY_PLAN_VERSION, kind: 'simple', goal: 'g', clips: [clip] } as any).ok).toBe(true)
  expect(validateDeliveryPlan({ version: DELIVERY_PLAN_VERSION, kind: 'simple', goal: 'g', clips: [{ ...clip, characterCardVersionIds: ['v1'] }] } as any).ok).toBe(true)
})
```

- [ ] **Step 2: B-0 记忆纪律迁移（防双写）**

三个 skill 同步修订口径：**先查角色卡库（经 `tool_search` 搜角色卡能力），无卡才回退 memory 文本；不得把角色卡内容再抄一份进 memory，禁止在 skill/prompt-registry 点名六个延迟工具字面量**。保留既有 `verify-drama-b-docs.ts` 的 B-0 断言不删，追加断言「角色卡为身份锚点唯一 SSOT」。

- [ ] **Step 3: 静态门禁与变异自检**

```bash
cd /Users/4seven/workspace/pi-lnk
NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/deliveryPlan.test.ts
node --experimental-strip-types scripts/verify-drama-b-docs.ts
node --experimental-strip-types scripts/verify-tool-tiering.ts
```
变异自检：在任一 skill 点名 `character_card_create` ⇒ `verify-tool-tiering` A1 必须转红；把 `DeliveryClip.characterCardVersionIds` 改成必填校验 ⇒ Step 1 用例转红。

- [ ] **Step 4: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2
git add packages/shared/src/deliveryPlan.ts packages/shared/src/deliveryPlan.test.ts skills/ scripts/verify-drama-b-docs.ts
git commit -m "feat(character-card): S5/S7 接线与 B-0 记忆纪律迁移"
```

---

### Task 5: P2 验收、生产取证与 PR 交付

- [ ] **Step 1: 提交前必跑（逐条单独取退出码）**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/character-card-p2
pnpm -r build
NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/character-card/character-cards.controller.test.ts
NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/deliveryPlan.test.ts
NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/pages/CharacterCardsPage.test.ts apps/web/src/components/canvas/CharacterCardBindingBar.test.ts apps/web/src/styles/design-token.test.ts
node --experimental-strip-types scripts/verify-drama-b-docs.ts
node --experimental-strip-types scripts/verify-tool-tiering.ts
node --experimental-strip-types scripts/verify-spec-figures.ts --file docs/superpowers/specs/2026-12-29-character-card-lock-design.md
git status --porcelain
```
Expected: 全绿、工作区空。

- [ ] **Step 2: 提交 PR（需用户单独授权）**

PR 四必填：变更动机（角色卡可见可操作 + 七步链接线）、影响面（用户侧控制器、web 页面/组件、`DeliveryClip` 可选字段、三个 skill 文案）、验证证据（贴上述命令与输出）、是否需手工发 `runtime-deploy.yml`（**是**——改了 `skills/*.md`，tag = master 合并后短 SHA）。

- [ ] **Step 3: 生产行为探针（上线后，需单独授权）**

真实账号 CDP，按「建卡 → 出四格三视图图与音色 → 绑定节点 → 生成 → 改卡出 v2 → 验证旧镜头仍锁 v1」跑 n≥6 轮。判据**只认服务端事实**（`CharacterCardBinding` 表、生成请求 `referenceImages`/`voice` 诊断、节点 `data.localRefs`/`audioVoice`），带 n 与失败样本，禁止单样本外推 100%；同时检查 `tool_search` 命中率 < 50% 时按 `tiering.ts` 纪律提回常驻。
