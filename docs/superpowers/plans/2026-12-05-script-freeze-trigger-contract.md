# 剧本冻结触发契约 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让确认①「冻结剧本」有确定性写者：确认卡的 `intent` 标识穿透到服务端，agent 落盘 `text-1` 正文时按双条件把指纹/时间/版本投影进 `Story`，零 schema 变更。

**Architecture:** 四层接线——runtime 的 `propose_plan` 加可选闭集 `intent`，随既有 `canvasCommands → questionsJson` 落到 durable 门；新增 `ScriptFreezeProjectionService` 纯判定 + 投影，在 agent `persist` 的**同一事务**内写 `Story` 三列；所有失败模式 fail-closed、幂等不覆盖。

**Tech Stack:** TypeScript / Node 24 / vitest（server）/ node:test + tsx（runtime）/ NestJS DI / Prisma `$transaction` / GitHub REST Git Data API（推 PR）

**Spec:** `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md`

## Global Constraints

- 零 schema 变更：`git diff` 不得含 `prisma/schema.prisma` 或任何 migration。
- `intent` 闭集只含 `"script_freeze"`；禁止自由字符串；缺省不传时 question 对象逐字不变。
- 答案键 `plan_confirm` 不变；`/answers` 端点、DTO、note 语义不动（批次 A 已上线）。
- 门查询键：`threadId === sessionId`（`streamRecovery.ts:59-60` 的默认共享线程）；fork 线程（`sessionId:suffix`）不冻结。
- 正文锚：`id === 'text-1'` 且 `type === 'text'`；正文取 `node.data.prompt`（种子节点写点，`stories.service.ts:25-27`），空白不冻结。
- 正文指纹：`sha256(prompt.trim())` 前 12 位 hex（与 `prompt-registry.loader.ts:162` 同款），禁采信模型自报。
- 幂等：`Story.lockedVersion` 已有值即跳过，不覆盖、不递增。
- 测试命令固定：runtime `node --import tsx --test --test-concurrency=1`；server `./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism`；Node 24（`~/.nvm/versions/node/v24.13.0/bin`）。
- 注释禁止出现受看守 token 字面量（CI 棘轮按裸计数含注释）。

## Review Focus

1. 用户带 `note` 回复「执行」→ 不得冻结（意见≠授权）：Task 2 的 `带 note 的 execute` 用例。
2. 冻结后再次改 `text-1` → 不自动重锁、`lockedVersion` 不递增：Task 3 的 `已有 lockedVersion` 用例。
3. 写的是非 `text-1` 节点（含用户新建 text 节点）→ 不冻结：Task 3 的 `非种子节点` 用例。
4. 门 `timeout/aborted/expired` 或 `questionsJson` 坏 JSON → 不冻结：Task 2 的两个反例用例。
5. 不传 `intent` 的普通 `propose_plan` → question 逐字不变：Task 1 的 `intent:'script_freeze' 时 question 带标识；缺省时 question 逐字不变` 用例（其中 `"intent" in qPlain === false` 与 options 深比对即锁）。
6. fork 线程（`threadId` 带 `:suffix`）→ 查不到门、不冻结：Task 3 的 `fork 线程` 用例，必须断言 `findFirst` 的 `where.threadId === 's1:fork'`（严格等值，不做前缀匹配）。

---

### Task 1: runtime — `propose_plan` 可选 `intent` 标识

**Files:**
- Modify: `services/pi-runtime/src/tools/propose-plan.ts:53-66,67-78,101`
- Test: `services/pi-runtime/src/tools/propose-plan.test.ts`

**Interfaces:**
- Consumes: 既有 `propose_plan` 参数与 `questions` 结构。
- Produces: `p.intent?: "script_freeze"` → `question.intent`（仅传入时出现）；`details.plan` 与 tool_result 不变。

- [ ] **Step 1: 写失败测试**

追加到 `propose-plan.test.ts` 的 `describe("propose_plan 工具", ...)` 内（`toolCall` helper 需把参数类型扩 `intent?: "script_freeze"`）：

```ts
it("intent:'script_freeze' 时 question 带标识；缺省时 question 逐字不变", async () => {
  const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
  const base = { summary: "冻结剧本", steps: [{ content: "写正文" }] };
  const plain = await t.execute!("c0", base, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
  const tagged = await t.execute!("c1", { ...base, intent: "script_freeze" }, noopUpdate, { sessionId: "canvas-1" } as never, invocation as never, ctx as never);
  const qPlain = (plain.details as { canvasCommands: Array<{ questions: Array<Record<string, unknown>> }> }).canvasCommands[0].questions[0];
  const qTagged = (tagged.details as { canvasCommands: Array<{ questions: Array<Record<string, unknown>> }> }).canvasCommands[0].questions[0];
  assert.equal("intent" in qPlain, false);
  assert.equal(qTagged.intent, "script_freeze");
  assert.equal(qTagged.id, "plan_confirm");
  assert.equal(qTagged.question, "是否按此方案执行？");
  assert.deepEqual(qTagged.options, qPlain.options);
});
```

- [ ] **Step 2: 跑测试确认失败**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd services/pi-runtime && node --import tsx --test --test-concurrency=1 src/tools/propose-plan.test.ts 2>&1 | tail -20
```
Expected: FAIL（`qTagged.intent` 为 undefined）。

- [ ] **Step 3: 最小实现**

`propose-plan.ts` 的 `parameters` 在 `scope` 后追加：

```ts
intent: Type.Optional(
  Type.Union([Type.Literal("script_freeze")], {
    description: "确认卡用途标识：剧本冻结征确认时传 script_freeze；其余调用不传",
  }),
),
```

`execute` 参数类型追加 `intent?: "script_freeze"`；question 构造（`id: "plan_confirm"` 那一层，不是 `plan` 内层）追加：

```ts
...(p.intent ? { intent: p.intent } : {}),
```

- [ ] **Step 4: 跑测试确认通过 + 全量该文件**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd services/pi-runtime && node --import tsx --test --test-concurrency=1 src/tools/propose-plan.test.ts 2>&1 | tail -12
```
Expected: PASS（该文件全绿，含既有 execute/refine/keep/timeout 用例）。

- [ ] **Step 5: 提交**

```bash
git add services/pi-runtime/src/tools/propose-plan.ts services/pi-runtime/src/tools/propose-plan.test.ts && git commit -m "feat(script-freeze): propose_plan 增加可选 intent 闭集标识"
```

---

### Task 2: server — 冻结判定的纯函数与单测

**Files:**
- Create: `apps/server/src/agent/script-freeze-projection.service.ts`
- Create: `apps/server/src/agent/script-freeze-projection.service.test.ts`

**Interfaces:**
- Consumes: 门的 `status` / `questionsJson` / `answerJson`（均来自 `PendingInterruption` 既有列）。
- Produces: `isScriptFreezeApproved(gate: ScriptFreezeGateSnapshot): boolean`；`ScriptFreezeProjectionService.projectOnTextWrite(tx, sessionId, canvas): Promise<boolean>`。

- [ ] **Step 1: 写失败测试（纯函数部分）**

新建 `script-freeze-projection.service.test.ts`，注意 import 的服务此刻尚不存在（先红）：

```ts
import { describe, expect, it } from 'vitest'
import { isScriptFreezeApproved } from './script-freeze-projection.service'

const approved = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

describe('isScriptFreezeApproved', () => {
  it('正例：intent + answered + execute + 无 note', () => {
    expect(isScriptFreezeApproved(approved)).toBe(true)
  })
  it('带 note 的 execute 不冻结（意见≠授权）', () => {
    expect(isScriptFreezeApproved({ ...approved, answerJson: JSON.stringify({ plan_confirm: ['execute'], __note: '把结局改掉' }) })).toBe(false)
  })
  it('非 execute 不冻结', () => {
    expect(isScriptFreezeApproved({ ...approved, answerJson: JSON.stringify({ plan_confirm: ['refine', '改结局'] }) })).toBe(false)
  })
  it('非 answered 不冻结', () => {
    for (const status of ['timeout', 'aborted', 'expired', 'pending']) {
      expect(isScriptFreezeApproved({ ...approved, status })).toBe(false)
    }
  })
  it('无 intent / 坏 questionsJson / 坏 answerJson 不冻结', () => {
    expect(isScriptFreezeApproved({ ...approved, questionsJson: JSON.stringify([{ id: 'plan_confirm' }]) })).toBe(false)
    expect(isScriptFreezeApproved({ ...approved, questionsJson: '{bad' })).toBe(false)
    expect(isScriptFreezeApproved({ ...approved, answerJson: '{bad' })).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -15
```
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现纯函数（Service 外壳同时建立，投影方法下一步补）**

```ts
import { Injectable, Inject, Logger } from '@nestjs/common'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'

export interface ScriptFreezeGateSnapshot {
  status: string
  questionsJson: string | null
  answerJson: string | null
}

function parseArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function parseObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

export function isScriptFreezeApproved(gate: ScriptFreezeGateSnapshot): boolean {
  if (gate.status !== 'answered') return false
  const questions = parseArray(gate.questionsJson)
  if (!questions.some((q) =>
    q !== null && typeof q === 'object' && (q as { intent?: unknown }).intent === 'script_freeze',
  )) return false
  const answers = parseObject(gate.answerJson)
  if (!answers || '__note' in answers) return false
  const confirm = answers['plan_confirm']
  return Array.isArray(confirm) && confirm.includes('execute')
}

@Injectable()
export class ScriptFreezeProjectionService {
  private readonly logger = new Logger(ScriptFreezeProjectionService.name)
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Task 3 补全；本任务先占位返回 false，保证现有装配零行为变化。 */
  async projectOnTextWrite(_tx: Prisma.TransactionClient, _sessionId: string, _canvas: CanvasData): Promise<boolean> {
    return false
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -12
```
Expected: PASS（5 个 describe 用例全绿）。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/agent/script-freeze-projection.service.ts apps/server/src/agent/script-freeze-projection.service.test.ts && git commit -m "feat(script-freeze): 冻结判定纯函数与 fail-closed 反例测试"
```

---

### Task 3: server — 事务内投影接线到 agent 落盘路径

**Files:**
- Modify: `apps/server/src/agent/script-freeze-projection.service.ts`（补全 `projectOnTextWrite`）
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`（import / `@Optional()` 注入 / `persist` 事务内调用）
- Modify: `apps/server/src/agent/agent.module.ts`（provider 注册）
- Test: `apps/server/src/agent/script-freeze-projection.service.test.ts`（追加 service 用例）

**Interfaces:**
- Consumes: `isScriptFreezeApproved`（Task 2）；`persist()` 事务内的 `tx: Prisma.TransactionClient` 与落盘后快照 `merged: CanvasData`。
- Produces: `projectOnTextWrite(tx, sessionId, canvas) → boolean`（true=本次真写了 Story）；`AgentCanvasToolsService` 在 `text-1` 被 update 时调用它。

- [ ] **Step 1: 写失败测试（service 投影）**

追加到同测试文件（mock 一个最小 `tx`，无需真 Prisma）：

```ts
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { ScriptFreezeProjectionService, isScriptFreezeApproved } from './script-freeze-projection.service'

const scriptCanvas = {
  nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '第一集剧本正文' } }],
  edges: [],
} as never

function makeTx(overrides: {
  gate?: unknown
  story?: unknown
  update?: ReturnType<typeof vi.fn>
}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate ?? null) },
    story: {
      findFirst: vi.fn(async () => overrides.story ?? null),
      update,
    },
  } as never
}

const approvedGate = {
  status: 'answered',
  questionsJson: JSON.stringify([{ id: 'plan_confirm', intent: 'script_freeze' }]),
  answerJson: JSON.stringify({ plan_confirm: ['execute'] }),
}

describe('ScriptFreezeProjectionService.projectOnTextWrite', () => {
  const svc = new ScriptFreezeProjectionService({} as never)

  it('正例：写 Story 三列，指纹=sha256(prompt) 前12位', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: null },
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(true)
    const data = update.mock.calls[0][0].data
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(data.lockedVersion).toBe(1)
  })

  it('已有 lockedVersion 不覆盖', async () => {
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 }, update })
    expect(await svc.projectOnTextWrite(tx, 's1', scriptCanvas)).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('非 text-1 节点 / 空白正文不冻结', async () => {
    const tx1 = makeTx({ gate: approvedGate, story: { id: 'story-1', sessionId: 's1', lockedVersion: null } })
    const other = { nodes: [{ id: 'text-2', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '正文' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', other)).toBe(false)
    const blank = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '  ' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx1, 's1', blank)).toBe(false)
  })

  it('fork 线程 sessionId 查不到门 → 不冻结（查询键严格等于 sessionId）', async () => {
    const findFirst = vi.fn(async () => null)
    const tx = {
      pendingInterruption: { findFirst },
      story: { findFirst: vi.fn(async () => null), update: vi.fn(async () => ({})) },
    } as never
    expect(await svc.projectOnTextWrite(tx, 's1:fork', scriptCanvas)).toBe(false)
    expect(findFirst.mock.calls[0][0].where.threadId).toBe('s1:fork')
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -18
```
Expected: FAIL（投影返回占位 false，正例断言失败）。

- [ ] **Step 3: 实现 `projectOnTextWrite`**

替换占位方法（保留 `logger` 字段用于 swallow 异常的 warn）：

```ts
async projectOnTextWrite(tx: Prisma.TransactionClient, sessionId: string, canvas: CanvasData): Promise<boolean> {
  try {
    const gate = await tx.pendingInterruption.findFirst({
      where: { threadId: sessionId, status: 'answered' },
      orderBy: { createdAt: 'desc' },
    })
    if (!gate || !isScriptFreezeApproved({
      status: gate.status,
      questionsJson: gate.questionsJson ?? null,
      answerJson: gate.answerJson ?? null,
    })) return false

    const story = await tx.story.findFirst({ where: { sessionId } })
    if (!story || story.lockedVersion !== null) return false

    const node = canvas.nodes.find((n) => n?.id === 'text-1' && n.type === 'text')
    const prompt = typeof node?.data?.prompt === 'string' ? node.data.prompt.trim() : ''
    if (!prompt) return false

    const hash = createHash('sha256').update(prompt, 'utf8').digest('hex').slice(0, 12)
    await tx.story.update({
      where: { id: story.id },
      data: { contentHash: hash, lockedAt: new Date(), lockedVersion: 1 },
    })
    return true
  } catch (err) {
    this.logger.warn(`script_freeze_projection_failed session=${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/script-freeze-projection.service.test.ts 2>&1 | tail -12
```
Expected: PASS（纯函数 5 例 + 投影 4 例全绿）。

- [ ] **Step 5: 接线到 `persist` 事务 + DI 注册**

`agent-canvas-tools.service.ts`：import 顶部加

```ts
import { ScriptFreezeProjectionService } from './script-freeze-projection.service'
```

构造器尾部（`moduleRef` 之后）加可选注入（单测未装配时零行为变化）：

```ts
@Optional()
@Inject(ScriptFreezeProjectionService)
private readonly scriptFreezeProjection?: ScriptFreezeProjectionService,
```

`persist()` 的 `await tx.session.update({...})` 之后、`return merged` 之前加：

```ts
if (
  this.scriptFreezeProjection &&
  changedNodeIdsOf(safeActions).includes('text-1')
) {
  await this.scriptFreezeProjection.projectOnTextWrite(tx, sessionId, merged)
}
```

`agent.module.ts`：imports 区追加 `import { ScriptFreezeProjectionService } from './script-freeze-projection.service'`，`providers` 数组追加 `ScriptFreezeProjectionService,`。

- [ ] **Step 6: 回归既有画布服务测试**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd apps/server && ./node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/agent-canvas-tools.set-node-content.test.ts src/agent/agent-canvas-tools.service.test.ts 2>&1 | tail -15
```
Expected: PASS（可选注入未装配时原行为逐字不变）。

- [ ] **Step 7: 提交**

```bash
git add apps/server/src/agent/script-freeze-projection.service.ts apps/server/src/agent/script-freeze-projection.service.test.ts apps/server/src/agent/agent-canvas-tools.service.ts apps/server/src/agent/agent.module.ts && git commit -m "feat(script-freeze): agent 落盘事务内投影 Story 锁定三列"
```

---

### Task 4: 门禁、索引与规格状态回填

**Files:**
- Modify: `docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md`（状态由 living 改 implemented，追加实施结果）
- Modify: `docs/superpowers/INDEX.md`、`scripts/docs/index_data.json`（脚本同源重生成）

**Interfaces:**
- Consumes: Task 1–3 的提交与测试结果。
- Produces: 可推 PR 的干净分支（无 WIP、索引一致、文档门禁绿）。

- [ ] **Step 1: 回填规格状态**

在规格顶部状态行改为 `🟢 living（已实施，待 PR / CI / 合并）`，文末追加「实施结果」小节，逐条列出 Task 1–3 的测试数字与零 schema 变更结论。禁止写未跑过的数字。

- [ ] **Step 2: 脚本同源重生成索引**

```bash
WT=/Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow; cd "$WT" && python3 scripts/docs/gen_index.py > /tmp/freeze-index.json && cp /tmp/freeze-index.json scripts/docs/index_data.json && python3 scripts/docs/gen_index_md.py && python3 scripts/docs/gen_index.py | diff -q - scripts/docs/index_data.json
```
Expected: 输出 `已生成 ...` 且 diff 无输出。

- [ ] **Step 3: 文档门禁**

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.0/bin:$PATH"; cd .worktrees/series-git-workflow && node --import tsx scripts/verify-claims.ts --quiet 2>&1 | tail -3 && node --import tsx scripts/verify-links.ts 2>&1 | tail -3
```
Expected: `verify-claims: 7/7`、`verify-links` exit 0。

- [ ] **Step 4: 提交**

```bash
git add docs/superpowers/specs/2026-12-05-script-freeze-trigger-contract-design.md docs/superpowers/INDEX.md scripts/docs/index_data.json && git commit -m "docs(script-freeze): 回填实施状态与索引"
```
