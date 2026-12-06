# 剧本冻结 Story 存在性自愈 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让剧本冻结投影在真实 UI 会话（无 Story 行）里也能落锁——查无 Story 时用 Session 的 userId/title 自愈建行再锁，门判据/指纹/幂等零改动。

**Architecture:** 只改 `ScriptFreezeProjectionService.projectOnTextWrite`：把「正文提取」上移到自愈之前（防 prompt-only 造空行），在 Story 存在性判断处插入「查无 → `tx.session.findUnique` → `tx.story.create`」分支，其后照常走 `lockedVersion` 幂等与落锁 update。全程在调用方已有的 `tx` 事务内。

**Tech Stack:** NestJS + Prisma (`tx` 事务客户端) + vitest 3.2.7；SQLite 生产库。

**Spec:** `docs/superpowers/specs/2026-12-06-script-freeze-story-selfheal-design.md`

## Global Constraints

- 只改 `apps/server/src/agent/script-freeze-projection.service.ts` 及其测试文件；零 schema / migration / UI / pi-runtime / skill 改动。
- 门判据 `isScriptFreezeApproved`：零改动。
- 指纹算法 `sha256(content.trim()).slice(0,12)`：零改动。
- 语义锚（按 `changedNodeIds` 顺序取首个非空 text 的 `data.content`）：零改动。
- 幂等 `lockedVersion !== null` 跳过：保留，自愈后仍走。
- 自愈建行只带 `userId`/`title`/`sessionId` 三字段；Session 查不到时 fail-closed（不建行、不落锁）。
- 次序：正文存在性判定必须在自愈建行之前。
- 测试命令固定：`cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/vitest run <file> --maxWorkers=1 --no-file-parallelism`。
- commit message 用仓库惯例 `fix(script-freeze): ...`；本 worktree 无 remote，最终由 controller 用 gh api REST 推单 commit（本机 git push 502）。

## Review Focus

以下输入类/失败模式是 spec 隐含、但单一任务测试最容易漏的，逐条在拥有该代码的任务里钉死：

1. **无 Story + session 存在 + 有正文** → 必须自愈建行并落锁（本刀核心；Task 1 用例 A）。
2. **无 Story + session 不存在** → fail-closed，`create`/`update` 均 0 调用（Task 1 用例 B）。
3. **无 Story + prompt-only / 空白正文** → 不建行（次序判据；Task 1 用例 C）。
4. **Story 已锁 + 无 Story 分支存在** → 幂等跳过，不能被自愈分支覆盖（Task 1 用例 D，既有用例强化）。
5. **自愈建行入参字段** → 必须精确是 `{userId,title,sessionId}`，不造 coverUrl/synopsis 等非必要字段（Task 1 用例 A 断言 create 入参）。

---

### Task 1: 投影自愈分支（TDD）

**Files:**
- Modify: `apps/server/src/agent/script-freeze-projection.service.ts`（`projectOnTextWrite`，约 52-85 行）
- Modify: `apps/server/src/agent/script-freeze-projection.service.test.ts`（桩 `makeTx` + 新增/修订用例）

**Interfaces:**
- Consumes: `isScriptFreezeApproved`（本文件，零改动）；`Prisma.TransactionClient` 的 `story.findFirst/create/update`、`session.findUnique`、`pendingInterruption.findFirst`。
- Produces: `projectOnTextWrite(tx, sessionId, canvas, changedNodeIds) => Promise<boolean>`（签名不变）；无 Story 时副作用从「返回 false」变为「自愈建行 + 落锁」。下游调用方 `agent-canvas-tools.service.ts` 不改。

- [x] **Step 1: 扩测试桩 `makeTx`，支持 session.create 断言**

在测试文件中，把现有 `makeTx` 替换为支持 session/create 的版本（保留旧调用兼容：`overrides.story` 有值时自愈分支不触发）：

```ts
function makeTx(overrides: {
  gate?: unknown
  story?: unknown
  session?: unknown
  update?: ReturnType<typeof vi.fn>
  create?: ReturnType<typeof vi.fn>
}) {
  const update = overrides.update ?? vi.fn(async () => ({}))
  const create = overrides.create ?? vi.fn(async () => ({ id: 'story-healed' }))
  return {
    pendingInterruption: { findFirst: vi.fn(async () => overrides.gate ?? null) },
    session: { findUnique: vi.fn(async () => overrides.session ?? null) },
    story: {
      findFirst: vi.fn(async () => overrides.story ?? null),
      create,
      update,
    },
  } as never
}
```

- [x] **Step 2: 写失败测试（用例 A——本刀核心）**

在 `describe('ScriptFreezeProjectionService.projectOnTextWrite（语义锚：本次变更节点）')` 内新增：

```ts
  it('无 Story + session 存在 + 有正文 → 自愈建行（userId/title/sessionId）并落锁', async () => {
    const update = vi.fn(async () => ({}))
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const tx = makeTx({
      gate: approvedGate,
      story: null,
      session: { userId: 'user-1', title: '复测-剧本冻结' },
      create,
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0][0]).toEqual({ data: { userId: 'user-1', title: '复测-剧本冻结', sessionId: 's1' } })
    expect(update.mock.calls[0][0].data.contentHash).toBe(
      createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12),
    )
    expect(update.mock.calls[0][0].data.lockedVersion).toBe(1)
  })
```

- [x] **Step 3: 运行测试确认 RED**

Run: `cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/vitest run src/agent/script-freeze-projection.service.test.ts --maxWorkers=1 --no-file-parallelism`
Expected: FAIL —— 新用例 `create` 0 调用（投影服务当前查无 Story 直接 `return false`）。

- [x] **Step 4: 写失败测试（用例 B/C/D——边界钉死）**

同一 describe 内新增/修订：

```ts
  it('无 Story + session 不存在 → fail-closed，不建行不落锁', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, session: null, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('无 Story + prompt-only / 空白正文 → 不建行（次序判据）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: null,
      session: { userId: 'user-1', title: 't' },
      create,
      update,
    })
    const promptOnly = { nodes: [{ id: 'text-1', type: 'text', position: { x: 0, y: 0 }, data: { prompt: '梗概' } }], edges: [] } as never
    expect(await svc.projectOnTextWrite(tx, 's1', promptOnly, ['text-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('既有 Story 已锁 → 幂等跳过，不建行（自愈分支不破坏幂等）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed' }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({
      gate: approvedGate,
      story: { id: 'story-1', sessionId: 's1', lockedVersion: 1 },
      create,
      update,
    })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })
```

同时把既有用例「找不到 Story 不冻结（sessionId 关联缺失）」改名为「找不到 Session → 不冻结」，并把 `makeTx({ gate: approvedGate, story: null, update })` 改为 `makeTx({ gate: approvedGate, story: null, session: null, update })`（桩默认 session=null，语义已由新用例覆盖；此例保留作 session 缺失补充）。

- [x] **Step 5: 实现自愈分支 + 正文提取上移**

把 `projectOnTextWrite` 中正文提取循环整体上移到 Story 存在性判断之前，并把 Story 段替换为自愈分支：

```ts
      // 正文提取先于自愈建行，避免 prompt-only / 空白写入造空 Story
      let content = ''
      for (const id of changedNodeIds) {
        const node = canvas.nodes.find((n) => n?.id === id && n.type === 'text')
        const raw = typeof node?.data?.content === 'string' ? node.data.content.trim() : ''
        if (raw) { content = raw; break }
      }
      if (!content) return false

      let story = await tx.story.findFirst({ where: { sessionId } })
      if (!story) {
        const session = await tx.session.findUnique({
          where: { id: sessionId },
          select: { userId: true, title: true },
        })
        if (!session) return false
        story = await tx.story.create({
          data: { userId: session.userId, title: session.title, sessionId },
        })
      }
      if (story.lockedVersion !== null) return false

      const hash = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
      await tx.story.update({
        where: { id: story.id },
        data: { contentHash: hash, lockedAt: new Date(), lockedVersion: 1 },
      })
      return true
```

`try/catch` 包裹、`logger.warn` 文案、门判据调用均保持原样不动。

- [x] **Step 6: 运行测试确认 GREEN**

Run: `cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/vitest run src/agent/script-freeze-projection.service.test.ts --maxWorkers=1 --no-file-parallelism`
Expected: PASS（既有用例 + 4 新用例全绿）。

- [x] **Step 7: 类型检查**

Run: `cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/tsc --noEmit -p tsconfig.json`
Expected: exit 0（若报 `@lnkpi` 软链旧 dist 噪音，按 worktree 约定用本 worktree dist + 临时 tsconfig 复核）。

- [x] **Step 8: 提交**

```bash
git add apps/server/src/agent/script-freeze-projection.service.ts \
        apps/server/src/agent/script-freeze-projection.service.test.ts
git commit -m "fix(script-freeze): 投影查无 Story 时从 Session 自愈建行再落锁"
```

---

### Task 2: 终审与文档回填（零代码核验）

**Files:**
- Modify: `docs/superpowers/specs/2026-12-06-script-freeze-story-selfheal-design.md`（状态行 🟡→🟢 living）
- Modify: `docs/superpowers/plans/2026-12-06-script-freeze-story-selfheal.md`（勾选完成）

**Interfaces:**
- Consumes: Task 1 产出的两个文件改动与 commit。
- Produces: 可交付的分支 HEAD；终审结论写入 ledger。

- [x] **Step 1: 全量 server 测试**

Run: `cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/vitest run --maxWorkers=1 --no-file-parallelism`
Expected: 与基线一致（基线 server 3222/3226，4 例 generation-reaper 预存失败与本刀无关；新增 4 例后应为 3226/3230 绿、同 4 例预存失败）。

- [x] **Step 2: 零代码核验（不得越界改文件）**

```bash
git diff --name-only <base>..HEAD
```
Expected: 只含 Task 1 的两个代码文件 + 本刀两份文档；无 schema / runtime / web / skill 文件。

- [x] **Step 3: 规格状态回填**

把 spec 头部 `状态：🟡 待实施（规格审阅 gate）` 改为 `状态：🟢 living（代码已实施，待 PR / CI / 合并）`，并把计划文件对应 checkbox 勾选。

- [x] **Step 4: 提交**

```bash
git add docs/superpowers/specs/2026-12-06-script-freeze-story-selfheal-design.md \
        docs/superpowers/plans/2026-12-06-script-freeze-story-selfheal.md
git commit -m "docs(script-freeze): 回填 Story 自愈规格状态与计划完成标记"
```
