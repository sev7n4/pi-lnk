# 实施计划：剧本冻结 parked 遗留收尾

> 规格：`docs/superpowers/specs/2026-12-06-script-freeze-parked-cleanup-design.md`
> 基线：`001b66ff`（#1067 合并后）。分支：`fix/script-freeze-parked-cleanup`。
> 依赖已就绪：server 侧 `apps/server/node_modules` 软链已复制；web 测试用主仓 `apps/web/node_modules/.bin/vitest`。

## Global Constraints

- 只改 6 个文件：`script-freeze-projection.service.ts` + 其测试；`pi-events.ts` + `pi-events.test.ts`（若需）；`turnTimeline.ts` + `interruptionState.test.ts`。零 schema / migration / 写点调用方 / state API / DOM 模板 / skill 改动。
- 门判据 `isScriptFreezeApproved`、指纹 `sha256(content.trim()).slice(0,12)`、语义锚、`data-test` 徽标文案全部零改动。
- TDD：每 task 先写测试跑 RED，再实现跑 GREEN。每 task 独立 commit。
- server 测试命令：`cd apps/server && env -u NODE_OPTIONS ./node_modules/.bin/vitest run src/agent/script-freeze-projection.service.test.ts --maxWorkers=1 --no-file-parallelism`
- web 测试命令：`cd apps/web && /Users/4seven/workspace/pi-lnk/apps/web/node_modules/.bin/vitest run src/components/agent/interruptionState.test.ts --maxWorkers=1 --no-file-parallelism`

---

## Task 1：建行即落锁——消除「有 Story 未锁」中间态

**文件**：`apps/server/src/agent/script-freeze-projection.service.ts` + `.test.ts`

### Step 1（RED）：加两个测试

在 `describe('ScriptFreezeProjectionService.projectOnTextWrite...')` 块末尾追加：

```ts
  it('自愈分支：查无 Story 一次 create 带齐三列，零 update（消除未锁中间态）', async () => {
    const create = vi.fn(async () => ({ id: 'story-healed', lockedVersion: 1 }))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: null, session: { userId: 'user-1', title: 't' }, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    const data = create.mock.calls[0]![0].data
    expect(data).toMatchObject({ userId: 'user-1', title: 't', sessionId: 's1', lockedVersion: 1 })
    expect(data.contentHash).toBe(createHash('sha256').update('第一集剧本正文', 'utf8').digest('hex').slice(0, 12))
    expect(data.lockedAt).toBeInstanceOf(Date)
    expect(update).not.toHaveBeenCalled()
  })

  it('已有未锁 Story 仍走 update 落锁（旧会话兼容）', async () => {
    const create = vi.fn(async () => ({}))
    const update = vi.fn(async () => ({}))
    const tx = makeTx({ gate: approvedGate, story: { id: 'old', lockedVersion: null }, session: null, create, update })
    expect(await svc.projectOnTextWrite(tx, 's1', timestampCanvas, ['text-1796474817952-1'])).toBe(true)
    expect(create).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledTimes(1)
  })
```

跑 RED（预期 2 项失败：create 未带三列、update 仍被调用）。

### Step 2（GREEN）：改实现

`projectOnTextWrite` 的 `:73-91` 段改为：

```ts
      let story = await tx.story.findFirst({ where: { sessionId } })
      if (!story) {
        const session = await tx.session.findUnique({
          where: { id: sessionId },
          select: { userId: true, title: true },
        })
        if (!session) return false
        const hash = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
        await tx.story.create({
          data: {
            userId: session.userId,
            title: session.title,
            sessionId,
            contentHash: hash,
            lockedAt: new Date(),
            lockedVersion: 1,
          },
        })
        return true
      }
      if (story.lockedVersion !== null) return false

      const hash = createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
      await tx.story.update({
        where: { id: story.id },
        data: { contentHash: hash, lockedAt: new Date(), lockedVersion: 1 },
      })
      return true
```

（门判据、正文提取、catch 全部零改动。）

### Step 3：验证 + 提交

- GREEN：18 例 → 20 例全绿。
- `git diff --check`。
- commit：`fix(script-freeze): 自愈建行一次带齐锁定三列，消除未锁中间态`

---

## Task 2：`waiting_user` 白名单透传 intent/plan

**文件**：`apps/server/src/agent/pi-runtime/pi-events.ts` + `pi-events.test.ts`

### Step 1（RED）：加测试

在 `pi-events.test.ts` 中找到 `waiting_user` / `extractUiEvent` 相关 describe，追加：

```ts
  it('waiting_user 事件：questions 白名单透传 intent 与 plan', () => {
    const ev = {
      type: 'waiting_user' as const,
      data: {
        status: 'waiting',
        questions: [{
          id: 'plan_confirm',
          question: '是否按此方案执行',
          options: [{ label: '开始执行', value: 'execute' }],
          intent: 'script_freeze',
          plan: { summary: '剧本冻结·8集定稿', steps: [{ content: '写入定稿正文' }] },
        }],
      },
    }
    const out = mapPiEventToUiEvent(ev as never)
    expect(out.type).toBe('waiting_user')
    const data = (out as { data: { questions?: Record<string, unknown>[] } }).data
    const q = data.questions?.[0]
    expect(q?.intent).toBe('script_freeze')
    expect(q?.plan).toMatchObject({ summary: '剧本冻结·8集定稿' })
  })
```

（`mapPiEventToUiEvent` 已在 `pi-events.test.ts:11` import，`UiEvent` 形状为 `{ type, data }`。）

跑 RED。

### Step 2（GREEN）：改实现

`pi-events.ts:222-227` 的 questions 本地类型声明末尾追加两字段：

```ts
					intent?: 'script_freeze';
					plan?: { summary: string; explanation?: string; steps: { content: string; activeForm?: string }[] };
```

`:238-243` 的 map 内追加：

```ts
								...(q.intent ? { intent: q.intent } : {}),
								...(q.plan ? { plan: q.plan } : {}),
```

### Step 3：验证 + 提交

- server pi-events 单测全绿。
- commit：`fix(pi-events): waiting_user questions 透传 intent/plan，支持刷新恢复徽标`

---

## Task 3：reconciliation 字段级补全，刷新恢复徽标

**文件**：`apps/web/src/components/agent/turnTimeline.ts` + `interruptionState.test.ts`

### Step 1（RED）：加测试

在 `interruptionState.test.ts` 的 `reconcileTimelineInterruption · W1c-1（活门重建）` describe 追加：

```ts
  it('W1c-1e: 活门 questions 带 intent/plan ⇒ 已存在的 question part 字段级补全（刷新恢复徽标）', () => {
    const t = makeTimelineWithQuestion('call-1', 'pending_answer')
    const withIntent = {
      ...liveSummary,
      questions: [{
        id: 'plan_confirm',
        question: '是否按此方案执行',
        options: [{ label: '开始执行', value: 'execute' }],
        intent: 'script_freeze',
        plan: { summary: '剧本冻结·8集定稿', steps: [{ content: '写入定稿正文' }] },
      }],
    }
    expect(reconcileTimelineInterruption(t, withIntent, NOW)).toBe(true)
    const q = (t.parts[0] as any)
    expect(q.intent).toBe('script_freeze')
    expect(q.questions[0].intent).toBe('script_freeze')
    expect(q.questions[0].plan).toMatchObject({ summary: '剧本冻结·8集定稿' })
  })

  it('W1c-1f: 字段级补全不覆盖已有非空 intent、不改 status', () => {
    const t = makeTimelineWithQuestion('call-1', 'pending_answer')
    const q = t.parts[0] as any
    q.questions = [{ id: 'plan_confirm', question: '旧题面', options: [], intent: 'script_freeze' }]
    const withOther = {
      ...liveSummary,
      questions: [{ id: 'plan_confirm', question: '新题面', options: [], intent: 'script_freeze' }],
    }
    expect(reconcileTimelineInterruption(t, withOther, NOW)).toBe(false)
    expect(q.questions[0].question).toBe('旧题面')
    expect(q.status).toBe('pending_answer')
  })
```

跑 RED（预期 1e 失败：intent 未补进 questions[0]）。

### Step 2（GREEN）：改实现

`turnTimeline.ts:1487-1499` 的 existing 分支改为字段级补全：

```ts
  const existing = questionParts.find((p) => p.id === qid)
  if (existing) {
    const target = isLive ? 'pending_answer' : terminalStatus
    if (existing.status !== target) {
      existing.status = target
      changed = true
    }
    if (isLive && questions.length) {
      const existingQs = existing.questions ?? []
      for (let i = 0; i < questions.length; i++) {
        const incoming = questions[i] as QuestionItem
        const current = existingQs[i] as QuestionItem | undefined
        if (current) {
          // 字段级补全：只补缺失字段，不覆盖已有非空值
          for (const key of ['intent', 'plan'] as const) {
            if (current[key] === undefined && incoming[key] !== undefined) {
              ;(current as Record<string, unknown>)[key] = incoming[key]
              changed = true
            }
          }
        }
      }
      if (!existingQs.length) {
        existing.questions = questions
        changed = true
      }
    }
    return changed
  }
```

（status 逻辑、其余分支零改动。）

### Step 3：验证 + 提交

- web 该测试文件全绿；web 全量（后台，若时间允许）。
- `git diff --check`。
- commit：`fix(web): 刷新恢复字段级补全 intent/plan，剧本冻结徽标不丢`

---

## 收尾：全分支终审 + 文档状态回填

- 三 task 完成后生成 whole-branch review package，派 reviewer（reasoning 档）核对 8 项验收判据。
- 回填 spec 状态行 `🟡 待实施` → `🟢 living`、plan 全部 checkbox `[x]`。
- 提交文档回填后进入 PR 流程。
