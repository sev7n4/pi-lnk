# 刀 1 批次 A：审核回路三断点接线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让六个确认卡点都支持「用户对话回复 + 带修改意见」，并把意见落成可取证的服务端事实，不新增工具/端点/事件类型。

**Architecture:** 复用三条既有通道：`propose_plan` 的 refine→feedback 模板、`/answers` 的 note 字段（前端与 runtime 已支持，Nest 中途剥掉）、前端 pending 期普通消息即 answer 的路由。只补三处断点：服务端 note 透传、`propose_generation` 的 revise 结算、`proposal` part 的对话路由。

**Tech Stack:** NestJS(class-validator DTO) / Fastify + PendingToolRegistry / Vue 3 + Pinia / vitest + node:test。

**Spec:** `docs/superpowers/specs/2026-12-05-series-git-workflow-design.md` §2.5 / §3.6 / §4.1 / §5.6。

## 批次边界（务必先读）

刀 1 共四项：审核回路接线、EP 容器表达、剧本冻结写者、六卡点串阶段机。本计划只做**批次 A = 审核回路三断点**（用户本轮明确要求、零 schema 变更、可独立验证）。

**批次 B（剧本冻结写者 + EP 容器）不在本计划**：规格 §4.1 写「确认①通过时写 Story.lockedVersion/lockedAt/contentHash」，但代码里 `StoriesService` 只有 `create/findOne`（`stories.service.ts:15-52`），无任何 update 写者；`propose_plan` 的 execute 是通用确认，无法确定性识别「这是剧本冻结确认」。触发点属于产品契约，需单独拍板（谁来调用、如何识别 Story 关联），另立计划。EP 容器用 text 节点+边表达是 agent 用现有工具的流程约定，不需要产品代码改动。

## Global Constraints

- **零新增字段/端点/事件类型**：`note` 在前端 `SubmitAnswersInput`（`agentAnswers.ts:33`）与 runtime `app.ts:542-544` 已存在，只补 Nest DTO 装饰与透传；不得新建 feedback/revise 工具、`/answers` 之外的端点、`AgentEvent` 新类型或 patch schema（spec §5.7）。
- **意见 ≠ 授权**：带 note 的 answer 必须结算为 `confirmed:false`；`plan-gate.ts:54-62` 只有 `execute` 解锁、`propose-gate.ts:70-76` 同轮重提拦截、generation gate 的硬门禁均不得放宽（spec §3.6 四条不变量）。
- **服务端事实**：意见原文必须落 `PendingInterruption.answerJson`（`schema.prisma:488-504`）并可经 `GET /api/agent/threads/:threadId/state` 查回；不能只留在模型上下文。
- **向后兼容**：无 note 的 `/answers` 请求载荷逐字不变（现有 `app.test.ts:452-503` 与 `agent.service.pi-runtime.test.ts:1583-1629` 全绿）；`PendingResolution` 无 note 时不带该键（现有 `deepEqual` 断言依赖）。
- **禁造数**：不把模型自报当事实；reason 闭集新增一个固定值 `revise`，不引入动态 label。
- **测试纪律**：vitest 用 nvm node24；runtime node:test 用 `node --import tsx --test`；不新增 UI 样式（不改 design tokens）。

## Review Focus

1. **用户在 propose_generation 卡点直接发一条修改意见** → 必须结算为 `confirmed:false, reason:'revise'`，意见原文进 tool_result 与 `answerJson`，且**不**触发 run_*（Task 2 测试）。
2. **用户按确认卡正常点同意（无 note）** → 必须仍 `confirmed:true`，生成不回退（Task 2 回归测试）。
3. **前端在 ④⑤ 卡点发消息** → 必须走 `/answers` 而非 `streamConversation`（409→steer/followUp），且乐观翻 proposal part 终态（Task 3 静态守卫测试）。
4. **note 经 Nest 白名单校验不被静默剥离** → DTO 必须有 `@IsOptional @IsString` 装饰，service/client 逐层透传（Task 1 三层测试）。
5. **同时存在 question part 与 proposal part** → question 优先（既有 §5.3 语义），不得抢答 proposal（Task 3 测试）。
6. **迟到/幂等 answer** → deduped 分支不改变，note 不得让重试变成第二次重提（Task 1/2 回归）。

---

### Task 1: note 穿透（Nest DTO → service → client → runtime registry）

**Files:**
- Modify: `apps/server/src/agent/agent.controller.ts:203-224`（DTO）、`:798-806`（handler 传参）
- Modify: `apps/server/src/agent/agent.service.ts:2334-2387`（入参类型 + `client.answer` + `settleGate` answerJson）
- Modify: `apps/server/src/agent/pi-runtime/pi-runtime.client.ts:567-588`（body 类型）
- Modify: `services/pi-runtime/src/app.ts:523-554`（Body 类型 + answer 分支读 note）
- Modify: `services/pi-runtime/src/pending-registry.ts:15-18`（`PendingResolution` answered 加可选 note）、`:227-240`（`answer` 加第 4 参并条件展开）
- Test: `apps/server/src/agent/agent.service.pi-runtime.test.ts:1563-1630`、新增 `apps/server/src/agent/agent.service.answer-note.test.ts`
- Test: `services/pi-runtime/src/app.test.ts:451-504`、新增用例；`services/pi-runtime/src/pending-registry.test.ts:6-12` 旁新增用例

**Interfaces:**
- Consumes: `submitAnswers` 已发送的 `note?: string`（`agentAnswers.ts:33/77`）
- Produces: `PendingResolution = {status:'answered'; answers; note?: string}`（`note` 仅带意见时存在）；`PendingInterruption.answerJson = { ...answers, __note?: string }`（用保留键承载意见原文，不新增 DB 列）

- [ ] **Step 1: 写 RED 测试（server 透传）**

在 `apps/server/src/agent/agent.service.pi-runtime.test.ts` 的 `describe('AgentService.answerPiPending...')` 内追加：

```ts
  it('answerPiPending：带 note 时透传给 runtime 并写进 answerJson（审核意见可取证）', async () => {
    const svc = createService()
    const answer = vi.fn(async () => ({ ok: true, deduped: false }))
    stubPi(svc, 'http://pi-runtime', { answer })
    const settleGate = vi.fn(async () => undefined)
    ;(svc as any).pendingInterruptions = { settleGate }

    await svc.answerPiPending({
      sessionId: 's1', callId: 'c1', answers: {}, note: '把镜头改成夜景',
    })
    expect(answer).toHaveBeenCalledWith('s1', {
      callId: 'c1', answers: {}, note: '把镜头改成夜景',
    })
    expect(settleGate).toHaveBeenCalledWith(expect.objectContaining({
      threadId: 's1', callId: 'c1', status: 'answered',
      answerJson: { __note: '把镜头改成夜景' },
    }))
  })
```

- [ ] **Step 2: 跑 RED**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run src/agent/agent.service.pi-runtime.test.ts -t '带 note 时透传' --reporter=basic
```
Expected: FAIL（入参不接受 note / 断言不匹配）。

- [ ] **Step 3: 实现 server 透传**

`agent.controller.ts` DTO 末尾、handler 传参、service 入参与调用：

```ts
  /** 审核回路：用户对确认卡提出的修改意见（前端已发送，runtime 已消费；此处只补穿透）。 */
  @IsOptional()
  @IsString()
  note?: string
```

```ts
      answers: dto.answers,
      decision: dto.decision,
      note: dto.note,
      userId: req.user.sub,
```

```ts
    note?: string
    /** P1-A：late 裁决的归属校验与 llm 装配（controller 透传 req.user.sub）。 */
    userId?: string
```

```ts
      answers: input.answers,
      ...(input.decision ? { decision: input.decision } : {}),
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 500) } : {}),
```

`settleGate` 的 answerJson 改为带上意见原文（无 note 时逐字不变）：

```ts
        answerJson: input.note?.trim() ? { ...input.answers, __note: input.note.trim() } : input.answers,
```

`pi-runtime.client.ts` 的 `answer` body 类型加 `note?: string`（其余不动，JSON.stringify 原样透传）。

- [ ] **Step 4: 跑 GREEN + 回归**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run src/agent/agent.service.pi-runtime.test.ts src/agent/agent.service.answers-adjudication.test.ts --reporter=basic
```
Expected: 全绿（含「不传 decision 时 body 不含该键」用例——note 同样用条件展开，不传时无键）。

- [ ] **Step 5: 写 RED 测试（runtime registry / endpoint）**

```ts
// services/pi-runtime/src/pending-registry.test.ts
it("answer 带 note ⇒ answered 交还携带 note（无 note 时不带该键）", async () => {
  const reg = new PendingToolRegistry();
  const p = reg.waitForUser("s1", "c1", "propose_generation", 60_000);
  reg.answer("s1", "c1", {}, "改成夜景");
  assert.deepEqual(await p, { status: "answered", answers: {}, note: "改成夜景" });
});
```

```ts
// services/pi-runtime/src/app.test.ts（新用例，镜像 :452 结构）
it("answer 带 note → registry 以 answered+note 交还（审核意见回流）", async () => {
  await withRoot("pi-runtime-app-", async (root) => {
    const registry = new PendingToolRegistry();
    const { app } = makeApp(root, okFactory, registry);
    try {
      await app.inject({ method: "POST", url: "/sessions", payload: { sessionId: "s1:t1", userId: "u1", canvasSessionId: "canvas-1" } });
      const wait = registry.waitForUser("canvas-1", "c7", "propose_generation", 60_000);
      const res = await app.inject({ method: "POST", url: "/sessions/s1:t1/answers", payload: { callId: "c7", answers: {}, note: "改成夜景" } });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(await wait, { status: "answered", answers: {}, note: "改成夜景" });
    } finally { registry.abortAll("canvas-1"); await app.close(); }
  });
});
```

- [ ] **Step 6: 跑 RED**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/services/pi-runtime && node --import tsx --test src/pending-registry.test.ts src/app.test.ts 2>&1 | tail -30
```
Expected: FAIL（当前 note 只在 decline 分支被读）。

- [ ] **Step 7: 实现 runtime 透传**

`pending-registry.ts`：

```ts
export type PendingResolution =
	| { status: "answered"; answers: Record<string, string[]>; note?: string }
	| { status: "timeout"; answers: Record<string, string[]> }
	| { status: "aborted"; note?: string };
```

```ts
	answer(
		sessionId: string,
		callId: string,
		answers: Record<string, string[]>,
		note?: string,
	): { ok: true; deduped: boolean; prior?: PendingResolution["status"] } {
		const entry = this.entries.get(sessionId)?.get(callId);
		if (entry) {
			entry.resolve(note ? { status: "answered", answers, note } : { status: "answered", answers });
```

`app.ts` 的 Body 类型加 `note?: string`；answer 分支（非 decline）在 `registry.answer` 前读 note 并同样 trim/slice(0,500)：

```ts
		const rawNote = request.body?.note;
		const note = typeof rawNote === "string" && rawNote.trim() ? rawNote.trim().slice(0, 500) : undefined;
		return reply.send(registry.answer(canvasId, callId, answers, note));
```

- [ ] **Step 8: 跑 GREEN + 回归**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/services/pi-runtime && node --import tsx --test src/pending-registry.test.ts src/app.test.ts 2>&1 | tail -30
```
Expected: 全绿（含旧 `deepEqual({status:'answered',answers})`——实现用条件展开，无 note 时不带键）。

- [ ] **Step 9: 变异自检**

临时把 `app.ts` 的 `registry.answer(canvasId, callId, answers, note)` 改成不传 `note`，跑 `app.test.ts` 必须转红；恢复后转绿。临时把 Nest DTO 的 `@IsString()` 从 note 上去掉，跑 server 用例必须转红（whitelist 剥离）；恢复后转绿。

- [ ] **Step 10: Commit**

```bash
git add apps/server/src/agent/agent.controller.ts apps/server/src/agent/agent.service.ts apps/server/src/agent/pi-runtime/pi-runtime.client.ts apps/server/src/agent/agent.service.pi-runtime.test.ts services/pi-runtime/src/app.ts services/pi-runtime/src/pending-registry.ts services/pi-runtime/src/app.test.ts services/pi-runtime/src/pending-registry.test.ts
git commit -m "feat(review): /answers note 全链透传——审核意见落 answerJson（接线零新字段）"
```

---

### Task 2: propose_generation 带意见结算为 revise（意见≠授权）

**Files:**
- Modify: `services/pi-runtime/src/tools/canvas-write.ts:713-783`（race 映射 + 未确认分支）
- Test: `services/pi-runtime/src/tools/canvas-write.test.ts`（新增 2 例：带 note 转 revise、无 note 回归 confirmed）
- Read-only 不变量: `services/pi-runtime/src/gate/propose-gate.ts:70-76`、`generation-gate.ts:132-189`、`result-signal-golden.test.ts:70-94`

**Interfaces:**
- Consumes: Task 1 的 `PendingResolution = {status:'answered'; answers; note?: string}`
- Produces: outcome `{confirmed:false, reason:'revise', note}`；tool_result JSON 增 `feedback: note` 与 `message` 指令「下一轮修改后重新提议，本轮不要执行 run_*」；`_signal.errorCode='revise'`

- [ ] **Step 1: 写 RED 测试**

在 `canvas-write.test.ts` 的 propose_generation 用例块追加（沿用该文件已有的 deps/registry stub 形态）：

```ts
it("propose_generation：answered 带 note ⇒ confirmed:false reason:'revise'，意见入 feedback 且不执行 run_*", async () => {
  // waitForUser stub 返回 { status:'answered', answers:{}, note:'把镜头改成夜景' }
  const r = await runProposeWithWait({ status: "answered", answers: {}, note: "把镜头改成夜景" });
  const body = JSON.parse(r.content[0].text);
  assert.equal(body.confirmed, false);
  assert.equal(body.reason, "revise");
  assert.equal(body.feedback, "把镜头改成夜景");
  assert.match(body.message, /下一轮/);
  assert.match(body.message, /不要执行 run_\*/);
  assert.equal(r.details._signal.errorCode, "revise");
  assert.equal(ranToolCalls.length, 0, "意见不等于授权：不得生成");
});

it("propose_generation：answered 无 note 仍 confirmed:true（回归）", async () => {
  const r = await runProposeWithWait({ status: "answered", answers: {} });
  assert.equal(JSON.parse(r.content[0].text).confirmed, true);
});
```

> 实施时用文件内已有的 `runTool` / `deps.registry` / `capture` 辅助函数替换占位名 `runProposeWithWait`，保持与该测试文件风格一致；不得改辅助函数语义。

- [ ] **Step 2: 跑 RED**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/services/pi-runtime && node --import tsx --test src/tools/canvas-write.test.ts 2>&1 | tail -30
```
Expected: 新用例 FAIL（当前 answered 恒 confirmed:true）。

- [ ] **Step 3: 实现 revise 分支**

`canvas-write.ts` race 的 wait 臂：

```ts
				wait.then((r) =>
					r.status === "answered"
						? r.note
							? { confirmed: false, reason: "revise", note: r.note }
							: { confirmed: true, reason: "answered" }
```

未确认分支的 `declineNote` 提取扩成「revise 或 aborted 都取 note」，message 增加一支：

```ts
					const reviewNote =
						(outcome.reason === "aborted" || outcome.reason === "revise") && "note" in outcome
							? (outcome as { note?: string }).note
							: undefined;
```

```ts
									outcome.reason === "revise"
										? `用户提出了修改意见：${reviewNote}。请下一轮修改参数后重新调用 propose_generation 征求确认；本轮不要执行 run_*，也不要重复提交相同的提议。`
```

tool_result JSON 与 details 增 feedback（仅 revise）：

```ts
								...(outcome.reason === "revise" && reviewNote ? { feedback: reviewNote } : {}),
```

```ts
							_signal: { status: "partial", retryable: false, errorCode: outcome.reason },
```

`registry.cancel` 保持 `outcome.confirmed ? {status:'answered'} : {status:'aborted'}` 原样——注意：带意见的答复虽 `confirmed:false`，事件层仍应报 `answered`（用户确实已答复），以与 `answerJson` 一致；不要改成 aborted（历史事故：事件与工具结果矛盾）。

`metrics.ts:365-366` 的 reason 域注释追加固定值 `revise`（只改注释，归一逻辑不动）。

- [ ] **Step 4: 跑 GREEN + 回归**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/services/pi-runtime && node --import tsx --test src/tools/canvas-write.test.ts src/result-signal-golden.test.ts src/gate/propose-gate.test.ts 2>&1 | tail -30
```
Expected: 全绿（golden ② 的 timeout 终局文案与「不要再次 propose_generation」不被 revise 分支吞掉）。

- [ ] **Step 5: 变异自检**

临时把 race 臂改回 `r.status === 'answered' ? {confirmed:true,...}`，`canvas-write.test.ts` 必须转红；恢复转绿。临时删除 message 的 `不要执行 run_*` 文案，断言必须转红；恢复转绿。

- [ ] **Step 6: Commit**

```bash
git add services/pi-runtime/src/tools/canvas-write.ts services/pi-runtime/src/tools/canvas-write.test.ts services/pi-runtime/src/metrics.ts
git commit -m "feat(review): propose_generation 带意见结算 revise——意见不等于授权，下一轮重提"
```

---

### Task 3: 前端 proposal part 的对话 answer 路由

**Files:**
- Modify: `apps/web/src/components/agent/AgentSideRail.vue:1869-1900`（`sendMessage`）
- Test: 新增 `apps/web/src/components/agent/AgentSideRail.proposalAnswerWiring.test.ts`（静态接线守卫，沿用 `AgentSideRail.waitSettle.test.ts` 的读源码断言方式）
- Read-only: `apps/web/src/components/agent/proposeWaitActions.ts:56-60`（`resolveProposeCancelCallId`）、`apps/web/src/stores/agent.ts:234-246`（`pendingProposal`）、`apps/web/src/stores/agent.ts:878`（`resolveQuestionPart`）

**Interfaces:**
- Consumes: `agent.pendingProposal`（含 `toolName/callId/nodeId`）、`submitAnswers`（支持 `note`）
- Produces: ④⑤ 卡点普通对话消息 → `/answers {callId, answers:{}, note:message}` → proposal part 本地翻 `answered`

- [ ] **Step 1: 写 RED 静态守卫测试**

```ts
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('./AgentSideRail.vue', import.meta.url), 'utf8')

describe('proposal part 对话 reply 接线', () => {
  it('pending 期优先 answer question part；无 question 但有 propose proposal 时把消息作为 note 提交', () => {
    const send = src.slice(src.indexOf('async function sendMessage('), src.indexOf('async function sendMessage(') + 2400)
    expect(send).toContain('const pendingQ = agent.pendingQuestion')
    expect(send).toContain('const pendingP = agent.pendingProposal')
    expect(send).toContain("pendingP.toolName === 'propose_generation'")
    expect(send).toContain('resolveProposeCancelCallId(pendingP)')
    expect(send).toContain('note: message.trim()')
    expect(send).toContain("trackWaitingUser({ status: 'resolved', toolName: 'propose_generation'")
    // question 必须在 proposal 之前判定，保证既有 §5.3 语义不被抢答
    expect(send.indexOf('const pendingQ')).toBeLessThan(send.indexOf('const pendingP'))
  })
  it('失败恢复仍走幂等端点语义（不吞用户意见）', () => {
    const send = src.slice(src.indexOf('async function sendMessage('), src.indexOf('async function sendMessage(') + 2400)
    expect(send).toContain('result.deduped')
    expect(send).toContain('await sendMessage(message)')
  })
})
```

- [ ] **Step 2: 跑 RED**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/web && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run src/components/agent/AgentSideRail.proposalAnswerWiring.test.ts --reporter=basic
```
Expected: FAIL（当前无 `pendingP` 分支）。

- [ ] **Step 3: 实现前端路由**

在 `sendMessage` 内、`if (pendingQ) { ... }` 块之后、正常消息流程之前插入（ESLint/TS 严格模式，保持与现有代码同风格）：

```ts
  // 审核回路：④⑤ 的等待态是 proposal part，用户直接对话即带意见的 answer。
  // question 优先（既有 §5.3 语义），只有无 question 时才消费 proposal。
  const pendingP = agent.pendingProposal
  if (!pendingQ && pendingP && pendingP.toolName === 'propose_generation') {
    const callId = resolveProposeCancelCallId(pendingP)
    if (callId) {
      agent.trackWaitingUser({ status: 'resolved', toolName: 'propose_generation', callId, reason: 'answered' })
      try {
        const result = await submitAnswers({
          threadId: agentThreadId.value,
          sessionId: props.sessionId,
          callId,
          answers: {},
          note: message.trim(),
        }, answersPost)
        if (result.deduped) await sendMessage(message)
      } catch {
        ElMessage.error('提交失败，请重试')
      }
      return
    }
  }
```

在 `AgentSideRail.vue` 顶部 import 区补 `resolveProposeCancelCallId`（来源 `./proposeWaitActions`）——该文件已 import `resolveProposeConfirmCallId` 时直接并入同一行；若未 import 则新增。

- [ ] **Step 4: 跑 GREEN + 回归**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/web && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run src/components/agent/AgentSideRail.proposalAnswerWiring.test.ts src/components/agent/AgentSideRail.waitSettle.test.ts src/components/agent/useAgentPropose.test.ts src/stores/agent.pendingQuestion.test.ts --reporter=basic
```
Expected: 全绿（既有等待态豁免条件 `agent.pendingProposal || agent.pendingQuestion` 不变；question 优先用例保持）。

- [ ] **Step 5: 变异自检**

临时把 `if (!pendingQ && ...)` 改成 `if (pendingP && ...)`（丢掉 question 优先），守卫测试必须转红；恢复转绿。临时删掉 `note: message.trim()`，守卫必须转红；恢复转绿。

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/components/agent/AgentSideRail.vue apps/web/src/components/agent/AgentSideRail.proposalAnswerWiring.test.ts
git commit -m "feat(review): proposal 卡点支持对话 reply——意见作为 note 走 /answers"
```

---

### Task 4: 全链验证 + 文档门禁 + fresh reviewer

- [ ] **Step 1: 三包全量测试**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/services/pi-runtime && node --import tsx --test "src/**/*.test.ts" 2>&1 | tail -12
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/server && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run --reporter=basic 2>&1 | tail -8
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow/apps/web && /Users/4seven/workspace/pi-lnk/node_modules/.bin/vitest run --reporter=basic 2>&1 | tail -8
```
Expected: 三包全绿。server 若出现 sqlite beforeAll 抖动，单文件重跑确认（历史已知问题，不算失败）。

- [ ] **Step 2: 静态门禁**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/series-git-workflow && /Users/4seven/workspace/pi-lnk/node_modules/.bin/tsx scripts/verify-claims.ts 2>&1 | tail -2
```

- [ ] **Step 3: fresh reviewer**

派一个 fresh reviewer（无本会话上下文）读整分支 diff，要求只报 Critical/High，并逐条核对 Global Constraints 六条；若有则修完重跑对应测试。

- [ ] **Step 4: 更新规格状态**

把规格 §4.1 的「四条接线」中已完成的三条标为「批次 A 已实施（本 PR）」，剧本冻结写者标为「批次 B 待拍板」；重跑 INDEX。

## Self-Review（写完计划后对照 spec）

- **覆盖**：用户本轮要求「六卡点都支持对话 answer + 修改意见」→ Task 1/2/3 覆盖；spec §3.6 三条通道、三断点、三形态、四不变量逐项落在 Task 与 Global Constraints。
- **缺口**：剧本冻结写者/EP 容器属批次 B，已在「批次边界」显式说明并给理由（触发点无确定性写者，需拍板），不是遗漏。
- **类型一致**：`PendingResolution.answered.note?` 在 Task 1 定义、Task 2 消费；`submitAnswers.note` 前端已有、Task 1 穿透、Task 3 生产；无未定义符号。
- **假绿防线**：每个 Task 都有 RED→GREEN→mutant；`deepEqual` 回归钉住无 note 向后兼容；`result-signal-golden` 钉住 timeout 终局文案不被 revise 吞掉。
