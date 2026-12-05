# 剧本冻结语义锚 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把剧本冻结指纹锚从字面 `text-1` 改为「冻结门 approved 后首个非空 text 正文写入」，并让确认卡对冻结提案显示可见标识，使真实 UI 会话能真正落库 Story 锁定三列。

**Architecture:** 投影服务签名加 `changedNodeIds`，从本次写点变更节点按序取首个 content 非空的 text 节点算 sha256；写点 gate 只判「有变更」，判定下沉投影一处避免口径分叉；UI 标识走既有实时 `questions` 整份透传通道，只改 `AskUserCard` 类型+渲染；skill 删 `text-1` 字面要求。

**Tech Stack:** NestJS + Prisma（server）、Vue 3 + vitest（web）、pi-agent-core 工具（runtime，本刀不改）、Markdown skill 文件。

**Spec:** `docs/superpowers/specs/2026-12-05-script-freeze-semantic-anchor-design.md`（权威；本计划逐条实现它）

## Global Constraints

- 零 schema 变更：禁止改 `prisma/schema.prisma`、禁止 migration。
- 零新工具 / 新端点 / 新 DB 列；`intent` 取值集合仍仅 `"script_freeze"`；runtime（`services/pi-runtime`）本刀完全不改。
- 门判据 `isScriptFreezeApproved` 零改动：status=`answered` + questionsJson 含 `intent:'script_freeze'` + answerJson `plan_confirm` 含 `execute` + 无 `__note`。
- 指纹算法不变：`sha256(content.trim())` 前 12 hex，禁采信模型自报。
- 幂等不变：`Story.lockedVersion !== null` → 跳过，不覆盖、不递增。
- 写点 gate 只判 `changedNodeIds.length > 0`；**禁止**在 gate 里判 text/content（判定唯一归投影服务，避免两层口径分叉）。
- UI 标识仅实时路径：refresh 恢复路径（`waiting_user` 映射丢 `plan`/`intent`）本刀不修，如实在文档标边界。
- 注释禁止出现受看守 token 字面量（CI 棘轮按裸计数含注释）。
- 测试命令：Node 24（`export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"`）；vitest 加 `--maxWorkers=1 --no-file-parallelism`；`vue-tsc -b` 禁止加 `--noEmit`。
- 不合并、不 push、不部署、不做生产取证——本计划只到实现 + 测试 + 本地提交。

## Review Focus

规格隐含但各任务测试都未覆盖、最可能咬人的输入/条件（按可能性排序），每条在本计划对应任务里有钉死测试：

1. 真实会话写的是 `text-<时间戳>-N` 而非 `text-1` —— Task 1 正例用时间戳 id，断言冻结成功。
2. 写点同时变更多个 text 节点 —— Task 1 顺序测试，断言取 `changedNodeIds` 顺序首个非空 content。
3. 变更节点是 image/video/audio 或只有 prompt —— Task 1 反例，断言不冻结。
4. 已锁定后再写正文 —— Task 1 幂等测试，断言不覆盖、不递增。
5. 刷新恢复确认卡时 `intent` 丢失导致徽标消失 —— 规格 §3.2 已明确本刀取舍（不修），Task 4 文档如实标注；这是已知边界，非遗漏。

---

### Task 1: 投影服务改语义锚（TDD）

**Files:**
- Modify: `apps/server/src/agent/script-freeze-projection.service.ts:52-81`（`projectOnTextWrite` 签名 + 节点选取）
- Test: `apps/server/src/agent/script-freeze-projection.service.test.ts`

**Interfaces:**
- Consumes: `isScriptFreezeApproved(gate)`（本文件既有，零改动）；`Prisma.TransactionClient`（既有）。
- Produces: `projectOnTextWrite(tx, sessionId, canvas, changedNodeIds: string[]): Promise<boolean>` —— Task 2 的写点调用点按此签名传参；返回 `true` = 已落库，`false` = 未冻结。

- [ ] **Step 1: 改写测试，先让新语义 RED**

把现有 `scriptCanvas` 常量与投影测试段整体替换为以下（时间戳 id 正例 + 顺序 + 类型/prompt 反例 + 真实形态指纹）：

```ts
const timestampCanvas = {
  nodes: [{ id: 'text-1796474817952-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '第一集剧本正文' } }],
  edges: [],
} as never

describe('ScriptFreezeProjectionService.projectOnTextWrite（语义锚：本次变更节点）', () => {
  const svc = new ScriptFreezeProjectionService({} as never)

  it('正例：时间戳 id 节点 + 本次变更命中 → 写 Story 三列，指纹=sha256(content) 前12位', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedVersion).toBe(1)
  })

  it('多节点变更：按 changedNodeIds 顺序取首个非空 text（而非 canvas.nodes 顺序）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null }, update })
    const canvas = {
      nodes: [
        { id: 'text-new', type: 'text', position: { x: 0, y: 0 }, data: { content: '定稿全文' } },
        { id: 'text-old', type: 'text', position: { x: 0, y: 0 }, data: { content: '旧正文' } },
      ],
      edges: [],
    } as never
    // canvas 里 text-new 在前，但 changedNodeIds 里 text-old 在前 ⇒ 按变更顺序锚定 text-old
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['text-old', 'text-new'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('旧正文', 'utf8').digest('hex').slice(0, 12))
  })

  it('变更节点含非 text 类型 → 跳过，锚定后续 text', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null }, update })
    const canvas = {
      nodes: [
        { id: 'image-1', type: 'image', position: { x: 0, y: 0 }, data: {} },
        { id: 'text-2', type: 'text', position: { x: 0, y: 0 }, data: { content: '正文' } },
      ],
      edges: [],
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1', canvas, ['image-1', 'text-2'])).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('正文', 'utf8').digest('hex').slice(0, 12))
  })

  it('反例：prompt-only / 空白 content / 只有非 text 变更 → 不冻结', async () => {
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概标题' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', promptOnly, ['text-1'])).toBe(false)
    const blank = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', blank, ['text-1'])).toBe(false)
    const imageOnly = { nodes: [{ id: 'image-1', type: 'image', position: { x: 0, y: 0 }, data: {} }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', imageOnly, ['image-1'])).toBe(false)
  })

  it('变更集为空 / 变更 id 不在 canvas → 不冻结', async () => {
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, [])).toBe(false)
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-not-exist'])).toBe(false)
  })

  it('已有 lockedVersion 不覆盖（幂等）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('找不到 Story 不冻结（sessionId 关联缺失）', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('fork 线程 sessionId 查不到门 → 不冻结（查询键严格等于 sessionId）', async () => {
    const findFirst = vi.fn(async () => null)
    const tx = {
      pendingInterruption: { findFirst },
      story: { findFirst: vi.fn(async () => null), update: vi.fn(async () => ({})) },
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1:fork', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(findFirst.mock.calls[0][0].where.threadId).toBe('s1:fork')
  })
})
```

> 注意「多节点变更」用例刻意让 canvas.nodes 顺序（new 在前）与 changedNodeIds 顺序（old 在前）相反，断言锚定 `旧正文`——钉死「按变更顺序而非画布顺序」这条确定性规则（规格 §3.1）。这与 skill 契约「第一件事写定稿全文」对齐：正常单节点写入不受影响；同批多写时按 action 顺序取首个。

- [ ] **Step 2: 跑测试确认 RED**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -30
```

Expected: FAIL —— 时间戳正例失败（旧实现只认 `text-1`）；多节点/类型过滤用例失败（`projectOnTextWrite` 只收 3 参，TS 在 vitest 下不阻断但断言不符）。RED 必须真实出现。

- [ ] **Step 3: 实现语义锚（最小改动）**

修改 `apps/server/src/agent/script-freeze-projection.service.ts`：
1. `projectOnTextWrite` 签名末尾加 `changedNodeIds: string[]`。
2. 把 `:67-69` 的 `canvas.nodes.find(n => n?.id === 'text-1' ...)` 替换为「按 `changedNodeIds` 顺序查找」：

```ts
      let content = ''
      for (const id of changedNodeIds) {
        const node = canvas.nodes.find((n) => n?.id === id && n.type === 'text')
        const raw = typeof node?.data?.content === 'string' ? node.data.content.trim() : ''
        if (raw) { content = raw; break }
      }
      if (!content) return false
```

保持 `:54-65` 的门查询与 Story 幂等、`:71-75` 的 hash 与三列写入 **逐字不变**。

- [ ] **Step 4: 跑测试确认 GREEN**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -20
```

Expected: PASS（纯函数 5 例 + 投影 8 例，共 13/13）。

- [ ] **Step 5: commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
git add apps/server/src/agent/script-freeze-projection.service.ts apps/server/src/agent/script-freeze-projection.service.test.ts
git commit -m "fix(script-freeze): 冻结锚改为本次变更首个非空 text 正文"
```

---

### Task 2: 写点 gate 去字面锚 + 传参（TDD）

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts:4955-4960`（写点 gate + 传 `changedNodeIds`）
- Create: `apps/server/src/agent/agent-canvas-tools.script-freeze.test.ts`（写点接线测试；自带投影 mock provider）

**Interfaces:**
- Consumes: Task 1 产出的 `projectOnTextWrite(tx, sessionId, canvas, changedNodeIds)`。
- Produces: 写点路径在 `set-node-content`（content 写入）事务内、canvasData 写回**同一事务**调用投影，且仅当 `changedNodeIds.length > 0`。

- [ ] **Step 1: 新建写点接线测试（失败断言）**

新建独立测试文件 `apps/server/src/agent/agent-canvas-tools.script-freeze.test.ts`（不污染既有 harness，自带投影 provider）：

```ts
import 'reflect-metadata'
import { describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'
import { ScriptFreezeProjectionService } from './script-freeze-projection.service'

/**
 * 写点接线：setNodeContent → applyOrStage → persist → projectOnTextWrite。
 * 用 spy 钉死第 4 参 changedNodeIds 含真实时间戳 id——旧 gate 判 includes('text-1') 时此 spy 不会被调用。
 */
async function makeSvcWithProjection() {
  const projectOnTextWrite = vi.fn(async () => true)
  const sessionUpdate = vi.fn(async ({ data }: { data: { canvasData: string } }) => ({ id: 's1', canvasData: data.canvasData }))
  const sessionFindUnique = vi.fn(async () => ({
    id: 's1', userId: 'u1',
    canvasData: JSON.stringify({ nodes: [{ id: 'text-1796474817952-1', type: 'text', position: { x: 0, y: 0 }, data: { content: '旧' } }], edges: [] }),
  }))
  const $transaction = vi.fn((fn: (tx: unknown) => Promise<unknown>) =>
    fn({ session: { findUnique: sessionFindUnique, update: sessionUpdate } }),
  )
  const moduleRef = await Test.createTestingModule({
    providers: [
      AgentCanvasToolsService,
      { provide: ScriptFreezeProjectionService, useValue: { projectOnTextWrite } },
      {
        provide: PrismaService,
        useValue: {
          session: { findUnique: sessionFindUnique, update: sessionUpdate },
          userAiPreferences: { findUnique: vi.fn(async () => ({
            userId: 'u1', defaultImageModel: 'platform::i', defaultVideoModel: 'platform::v',
            defaultTextModel: 'platform::t', defaultAudioModel: 'platform::a',
            defaultImageAspect: '1:1', defaultImageResolution: '2K',
          })) },
          material: { findFirst: vi.fn(async () => null) },
          userWorkflowRecipe: { create: vi.fn() },
          $transaction,
        },
      },
      { provide: StudioService, useValue: {
        generateImage: vi.fn(), generateVideo: vi.fn(), generateText: vi.fn(), generateAudio: vi.fn(),
        getGeneration: vi.fn(), expandPromptContent: vi.fn(), cancelGeneration: vi.fn(),
        getGenerationDiagnostic: vi.fn(), confirmPlatformFallback: vi.fn(), cancelPlatformFallback: vi.fn(),
      } },
      VideoGenerationOrchestrator,
      { provide: MaterialService, useValue: {
        cancelGeneration: vi.fn(), getMaterialDiagnostic: vi.fn(), confirmPlatformFallback: vi.fn(), cancelPlatformFallback: vi.fn(),
      } },
      { provide: PersistRemoteService, useValue: { persistRemote: vi.fn() } },
      { provide: ImageSliceService, useValue: { slice: vi.fn() } },
      { provide: ProviderService, useValue: { bootstrap: vi.fn() } },
    ],
  }).compile()
  return { svc: moduleRef.get(AgentCanvasToolsService), projectOnTextWrite }
}

describe('写点接线：时间戳 id 的 text 节点写 content → 投影被调用', () => {
  it('projectOnTextWrite 收到含时间戳 id 的 changedNodeIds 第 4 参', async () => {
    const { svc, projectOnTextWrite } = await makeSvcWithProjection()
    await svc.setNodeContent({
      sessionId: 's1', userId: 'u1', nodeId: 'text-1796474817952-1', content: '定稿全文',
    })
    expect(projectOnTextWrite).toHaveBeenCalledTimes(1)
    const call = projectOnTextWrite.mock.calls[0]
    expect(call[1]).toBe('s1')
    expect(call[3]).toContain('text-1796474817952-1')
  })
})
```

> 该 harness 逐行对齐同目录 `agent-canvas-tools.set-node-content.test.ts:19-96` 的 `makeSvc`，唯一差异是注入 `ScriptFreezeProjectionService` 的 mock provider（该文件原 harness 未注册，投影为 undefined）。`setNodeContent → applyOrStage → persist` 调用链已在源码 `:1992 / :4821 / :4914` 核实，非 stage 路径必过投影。

- [ ] **Step 2: 跑测试确认 RED**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/agent-canvas-tools.script-freeze.test.ts 2>&1 | tail -30
```

Expected: FAIL —— `projectOnTextWrite` 未被调用（旧 gate 判 `includes('text-1')`，时间戳 id 不命中）。

- [ ] **Step 3: 改 gate 与传参**

`apps/server/src/agent/agent-canvas-tools.service.ts:4955-4960`：

```ts
      const changedNodeIds = changedNodeIdsOf(safeActions)
      if (this.scriptFreezeProjection && changedNodeIds.length > 0) {
        await this.scriptFreezeProjection.projectOnTextWrite(tx, sessionId, merged, changedNodeIds)
      }
```

同时把 `:4950` 的 `this.applyStalePropagation(merged, changedNodeIdsOf(safeActions))` 复用同一个 `changedNodeIds` 变量（去重调用，语义不变）。

- [ ] **Step 4: 跑测试 + 回归确认 GREEN**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/agent-canvas-tools.script-freeze.test.ts src/agent/agent-canvas-tools.set-node-content.test.ts src/agent/agent-canvas-tools.service.test.ts src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -20
./node_modules/typescript/bin/tsc --noEmit -p tsconfig.json 2>&1 | tail -20
```

Expected: vitest 全 PASS；tsc exit 0。

- [ ] **Step 5: commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
git add apps/server/src/agent/agent-canvas-tools.service.ts apps/server/src/agent/agent-canvas-tools.script-freeze.test.ts
git commit -m "fix(script-freeze): 写点 gate 改判有变更并传 changedNodeIds"
```

---

### Task 3: 确认卡「这是剧本冻结」可见标识（TDD）

**Files:**
- Modify: `apps/web/src/components/agent/AskUserCard.vue:21-28`（类型）、`:245-248`（题面渲染）、样式区（新增徽标类）
- Modify: `apps/web/src/components/agent/turnTimeline.ts:28-35`、`apps/web/src/components/agent/turnTimeline.ts:332-340`（`QuestionItem` 与 `trackAskUser` 入站类型加 `intent`）
- Modify: `apps/server/src/agent/pi-runtime/pi-events.ts:427-433`（`AskUserQuestion` 接口加 `intent`，类型对齐；`extractCanvasCommands` 不改）
- Test: `apps/web/src/components/agent/AskUserCard.freezeIntent.test.ts`（新建）

**Interfaces:**
- Consumes: 实时 `canvas_command` 透传的 `question.intent === 'script_freeze'`（`propose-plan.ts:102` 已生成，本刀不改 runtime）。
- Produces: 冻结确认卡 DOM 出现文本「这是剧本冻结」；非冻结卡不出现。

- [ ] **Step 1: 写失败测试**

新建 `apps/web/src/components/agent/AskUserCard.freezeIntent.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import AskUserCard from './AskUserCard.vue'

function mountCard(intent?: 'script_freeze') {
  return mount(AskUserCard, {
    props: {
      questions: [{
        id: 'plan_confirm',
        question: '是否按此方案执行？',
        options: [
          { label: '开始执行', value: 'execute' },
          { label: '调整计划', value: 'refine' },
        ],
        allowOther: true,
        plan: { summary: '冻结剧本', steps: [{ content: '写定稿全文' }] },
        ...(intent ? { intent } : {}),
      }],
    },
  })
}

describe('AskUserCard — 剧本冻结标识', () => {
  it('intent=script_freeze ⇒ 题面渲染「这是剧本冻结」', () => {
    const w = mountCard('script_freeze')
    expect(w.text()).toContain('这是剧本冻结')
    expect(w.find('[data-test="script-freeze-badge"]').exists()).toBe(true)
  })

  it('无 intent ⇒ 不渲染徽标（其他确认卡零变化）', () => {
    const w = mountCard()
    expect(w.text()).not.toContain('这是剧本冻结')
    expect(w.find('[data-test="script-freeze-badge"]').exists()).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认 RED**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/web
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/components/agent/AskUserCard.freezeIntent.test.ts 2>&1 | tail -30
```

Expected: FAIL —— 两个用例都失败（徽标不存在）。

- [ ] **Step 3: 实现类型 + 渲染**

1. `AskUserCard.vue:21-28` 的 `interface AskUserQuestion` 加一行 `intent?: 'script_freeze'`。
2. `:245-248` 题面区改为：

```vue
      <div class="ask-question" :key="current.id">
        <div class="ask-question-head">
          <div class="ask-question-text">
            <span v-if="current.intent === 'script_freeze'" data-test="script-freeze-badge" class="ask-freeze-badge">这是剧本冻结</span>
            {{ current.question }}
          </div>
```

3. 样式区追加（复用既有令牌，不引新设计 token）：

```css
.ask-freeze-badge {
  display: inline-block;
  margin-right: 0.5rem;
  padding: 0.05rem 0.4rem;
  border: 1px solid var(--lnk-border-default);
  border-radius: 0.25rem;
  color: var(--lnk-text-accent);
  font-size: 0.7rem;
}
```

4. `turnTimeline.ts:28-35`（`QuestionItem`）与 `:332-340`（`trackAskUser` 入站 questions）各加 `intent?: 'script_freeze'`；`pi-events.ts:427-433`（`AskUserQuestion`）同样加一行。`pi-events.ts` 的 `waiting_user` 映射（`:238`）**不改**。

- [ ] **Step 4: 跑测试 + 类型检查确认 GREEN**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/web
./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/components/agent/AskUserCard.freezeIntent.test.ts src/components/agent/AskUserCard.plan.test.ts src/components/agent/AskUserCard.test.ts 2>&1 | tail -20
./node_modules/.bin/vue-tsc -b 2>&1 | tail -20
```

Expected: vitest 全 PASS；`vue-tsc -b` exit 0（禁止加 `--noEmit`）。

- [ ] **Step 5: commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
git add apps/web/src/components/agent/AskUserCard.vue apps/web/src/components/agent/AskUserCard.freezeIntent.test.ts apps/web/src/components/agent/turnTimeline.ts apps/server/src/agent/pi-runtime/pi-events.ts
git commit -m "feat(ask-user): 冻结提案确认卡显示「这是剧本冻结」标识"
```

---

### Task 4: drama skill 改语义文案 + 文档回填

**Files:**
- Modify: `skills/drama-script-writing/SKILL.md:3`（version）、`:74-76`（输出物分层）、`:100-103`（步骤 7）、`:148-159`（变更记录）
- Modify: `docs/superpowers/specs/2026-12-05-script-freeze-semantic-anchor-design.md:8`（状态行）
- Test: grep 断言 + `scripts/verify-claims.ts` + `scripts/verify-links.ts` + 索引 diff

**Interfaces:**
- Consumes: Task 1-3 已落地的语义锚与 UI 标识。
- Produces: skill 是 `intent:'script_freeze'` 的唯一 producer，文案必须与新锚一致；规格状态从「待审阅」改为「已实施」。

- [ ] **Step 1: 先写失败 grep 断言**

断言只针对**活跃契约段**（前 110 行，覆盖 §输出物分层 + 执行步骤 7），不扫变更记录里的 0.2.0 历史条目（历史溯源逐字保留）：

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
sed -n '1,110p' skills/drama-script-writing/SKILL.md | grep -n 'text-1'; echo "expect_no_hits_exit=$?"
grep -n 'version: "0.3.0"' skills/drama-script-writing/SKILL.md; echo "expect_hit_exit=$?"
```

Expected: 第一条有命中（exit 0 = 失败信号），第二条无命中（exit 1 = 失败信号）。

- [ ] **Step 2: 改 skill 文案**

1. `:3` `version: "0.2.0"` → `version: "0.3.0"`。
2. `:76` 整行「冻结锚例外」替换为：

```
**冻结锚说明**：「剧本冻结」锚定的是**用户确认后写入的第一份非空 text 正文**——服务端从该次写入的变更节点里按序取首个有 `content` 的文本节点计算指纹（节点 id 是什么都行，包括 `text-<时间戳>-N`）。确认后**第一件事**必须用 `set_node_text` 把定稿全文写入，不要先写别的文本、不要只写标题 `prompt`。若第一写是别的正文，冻结会锚错且服务端不会自动重锁。
```

3. `:100-103` 步骤 7 的三条子项**整体替换**为（注意第 2 条里的 `text-1.content` 字面也要去掉，否则 grep 断言失败）：

```
7. **剧本冻结征确认（确认①，唯一的冻结 producer）**：QA 闸门全 PASS 后才可发起，**禁止提前或跳过**。用 `propose_plan` 提案，显式传 `intent:"script_freeze"`（其余 `propose_plan` 调用不传此参数）；确认卡会带「这是剧本冻结」标识。
   - 用户回复 `execute` 且**未附修改意见**，才用 `set_node_text` 把定稿全文写入（确认后的第一份正文写入即冻结锚，服务端自动投影 `Story.contentHash / lockedAt / lockedVersion`；不要求特定节点 id）。
   - 用户回复带任何修改意见（前端以 `note` 透传）或选非 `execute`：**不得**写定稿正文、**不得**声称已冻结；按意见修订后重新调用 `propose_plan(intent:"script_freeze")` 再征确认。
   - `prompt` 只作标题；只写 `prompt` 不会冻结。冻结后改稿要再次走本步骤，服务端不会自动重锁。
```

4. 变更记录 `:152` 的 0.2.0 历史条目**逐字保留不改**——它是历史溯源，不是活跃契约；Step 3 的 grep 断言因此限定在活跃段（见下）。

5. 变更记录追加一行（在 0.2.0 之上）：

```
- **0.3.0** (2026-12-05)：冻结锚改为「确认后首个非空 text 正文写入」，删除字面种子节点要求（真实会话无此节点，旧契约导致冻结 no-op）；配合确认卡「这是剧本冻结」可见标识。
```

- [ ] **Step 3: 跑断言确认 GREEN**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
sed -n '1,110p' skills/drama-script-writing/SKILL.md | grep -n 'text-1'; echo "no_text1_exit=$?"
grep -n 'version: "0.3.0"' skills/drama-script-writing/SKILL.md; echo "v030_exit=$?"
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"
node --import tsx scripts/verify-claims.ts --quiet 2>&1 | tail -2
node --import tsx scripts/verify-links.ts >/dev/null 2>&1; echo "links_exit=$?"
```

Expected: `no_text1_exit=1`（无命中）、`v030_exit=0`（有命中）、verify-claims `7/7`、`links_exit=0`。

- [ ] **Step 4: 规格状态回填 + 索引重生**

规格 `:8` 状态行改为 `> 状态：🟢 living（已实施，待 PR / CI / 合并）`。然后重生文档索引并核对幂等：

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
python3 scripts/docs/gen_index.py > /tmp/semantic-anchor-index.json
python3 scripts/docs/gen_index.py | diff -q - scripts/docs/index_data.json; echo "index_diff_exit=$?"
git status --short
```

Expected: `index_diff_exit=0`，工作树只有规格文件 + SKILL.md 有改动（若 `index_data.json` / `INDEX.md` 被重生改动则一并 stage）。

- [ ] **Step 5: commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
git add skills/drama-script-writing/SKILL.md docs/superpowers/specs/2026-12-05-script-freeze-semantic-anchor-design.md scripts/docs/index_data.json docs/superpowers/INDEX.md
git commit -m "docs(drama-script-writing): 冻结锚改语义并回填规格状态 v0.3.0"
```

---

### Task 5: 全链自审与提交清单

**Files:** 无新增；核验 Task 1-4 的提交与测试证据。

**Interfaces:** Consumes 全部前序任务产出。

- [ ] **Step 1: 逐提交核验**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow
git log --oneline -6
git status --short --branch
grep -rn "includes('text-1')\|id === 'text-1'" apps/server/src/agent/script-freeze-projection.service.ts apps/server/src/agent/agent-canvas-tools.service.ts; echo "literal_anchor_exit=$?"
grep -rn '这是剧本冻结' apps/web/src/components/agent/AskUserCard.vue | head -3
sed -n '1,110p' skills/drama-script-writing/SKILL.md | grep -n 'text-1'; echo "skill_text1_exit=$?"
```

Expected: 4 个实现提交 + 规格提交在列；工作树干净；`literal_anchor_exit=1`（两处字面锚都清除）；徽标命中共 2 处（注释 + 模板）；`skill_text1_exit=1`（活跃段无字面锚；变更记录里的 0.2.0 历史条目逐字保留，不计入）。

- [ ] **Step 2: 汇总测试证据，写进最终汇报**

逐项列出：投影焦点 tests（13/13）、写点接线 tests、web 徽标 tests、tsc/vue-tsc exit、verify-claims 7/7、verify-links exit 0、索引 diff 静默。**不声称 CI / 生产数字**（未跑不写）。

- [ ] **Step 3: 停整合 gate**

不 push、不合并、不部署。把整合选项（本地合并 / 推 PR / 保留分支）交给用户决定；真实 UI 往返复测须在合并部署后单独授权执行。
