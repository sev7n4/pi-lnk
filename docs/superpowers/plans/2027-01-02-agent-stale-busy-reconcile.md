# Agent Stale-Busy 对账接管 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 回合 error / SSE 断流后前端残留「生成中」时，发送入口经服务端权威对账接管，消除消息被 `queueDraftAsPending` 静默吞掉的缺陷（D11）。

**Architecture:** 纯前端接线。新增纯函数 `isStaleBusyTurn`（真值表）+ 组件内接线函数 `resolveStaleBusyTurn`（复用 `fetchRuntimeReconcile` 与 `reconnectStream` 清场序列），`send()` / `onComposerSubmit()` 的 `agentBusy` 分支前置调用。探针失败 / outcome=active 时行为与现状逐字节等价。

**Tech Stack:** Vue 3 + vitest（静态接线测试用 `requireFnBody` 定点提取）。

**Spec:** `docs/superpowers/specs/2027-01-02-agent-stale-busy-reconcile-design.md`

## Global Constraints

- 组件只允许消费既有 L2/L3 设计令牌（本包零样式改动，无涉）。
- 判据与实现不一致＝假绿：判据改动必须同步改测试。
- worktree 依赖借用后跨包软链必须指向**本 worktree**（`../../../../packages/shared`）。
- 提交前必跑：目标 vitest 文件 + 既有 `AgentSideRail.composerSteerButton.test.ts` + `tsc --noEmit`（web）。
- 直接执行 `./node_modules/vitest/vitest.mjs`（包装器零测试执行）。

## Review Focus

- 探针失败（null）时绝不能接管——否则对账端点抖动会变成「消息双发」新故障面（J3）。
- `onComposerSubmit` 必须与 `send()` 复用同一接线函数，禁止第二份对账逻辑（J2）。
- 既有插话契约（queue 先于 cancel、`'empty'` 判别）任何重排都不允许（J5）。
- stale 接管的清场必须含 `reconcileLatestAssistant()`——缺了它残缺气泡永远停在半截（J4）。
- 变异自检必须实跑留证，不许只写「已自检」。

---

### Task 1: 纯函数 `isStaleBusyTurn`（TDD）

**Files:**
- Create: `apps/web/src/components/agent/staleBusyTurn.ts`
- Create: `apps/web/src/components/agent/staleBusyTurn.test.ts`

- [ ] **Step 1: 写失败测试**

```typescript
import { describe, expect, it } from 'vitest'
import { isStaleBusyTurn, STALE_BUSY_TAKEOVER_HINT } from './staleBusyTurn'

describe('isStaleBusyTurn（D11 发送入口对账接管判定）', () => {
  it('probe 返回 null（端点异常）⇒ 无法证伪 busy ⇒ 不接管', () => {
    expect(isStaleBusyTurn(null)).toBe(false)
  })
  it('outcome=active ⇒ 服务端真活跃 ⇒ 不接管', () => {
    expect(isStaleBusyTurn({ outcome: 'active', lastSeq: 3 })).toBe(false)
  })
  it('outcome=settled ⇒ busy 是残留态 ⇒ 接管', () => {
    expect(isStaleBusyTurn({ outcome: 'settled', lastSeq: 3 })).toBe(true)
  })
  it('outcome=missing ⇒ 服务端无此回合 ⇒ 接管', () => {
    expect(isStaleBusyTurn({ outcome: 'missing', lastSeq: 0 })).toBe(true)
  })
  it('提示文案常量存在且非空（接管 toast 的唯一来源）', () => {
    expect(STALE_BUSY_TAKEOVER_HINT.length).toBeGreaterThan(0)
  })
})
```

- [ ] **Step 2: 跑红**：`cd apps/web && ./node_modules/vitest/vitest.mjs run src/components/agent/staleBusyTurn.test.ts` ⇒ FAIL（模块不存在）。
- [ ] **Step 3: 最小实现**

```typescript
import type { RuntimeReconcileResult } from './streamRecovery'

/**
 * D11（2027-01-02 s3 实证）：回合 error / SSE 断流后前端 busy 是残留态，
 * 用户再发消息会被 queueDraftAsPending 静默吞进本地队列（零网络请求、零提示）。
 * 本判定把「是否接管」收敛为纯真值表：只有服务端权威证伪 busy 才接管；
 * probe 失败（null）⇒ 无法证伪 ⇒ 保守不接管（行为不劣于今天）。
 */
export function isStaleBusyTurn(rt: RuntimeReconcileResult | null): boolean {
  return rt !== null && rt.outcome !== 'active'
}

export const STALE_BUSY_TAKEOVER_HINT = '后台回合已结束，正在直接发送你的消息'
```

- [ ] **Step 4: 跑绿**（同命令 ⇒ PASS）。
- [ ] **Step 5: 变异自检**：把实现临时改成 `() => false` ⇒ settled/missing 两例红；还原后复绿。

### Task 2: `resolveStaleBusyTurn` 接线 + 两入口分流（TDD，静态契约）

**Files:**
- Modify: `apps/web/src/components/agent/AgentSideRail.vue`（`send()`、`onComposerSubmit()`、新增 `resolveStaleBusyTurn()`、import）
- Create: `apps/web/src/components/agent/AgentSideRail.staleBusyReconcile.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `isStaleBusyTurn` / `STALE_BUSY_TAKEOVER_HINT`；既有 `fetchRuntimeReconcile`（streamRecovery.ts，已在组件 import）、`reconcileLatestAssistant`、`agentStream`、`observer`、`lastMainSeq`、`agentThreadId`。

- [ ] **Step 1: 写失败静态契约测试**（沿用 composerSteerButton.test.ts 的定点提取风格，含有效性配对断言）：

断言集——
1. `send()` 体：`resolveStaleBusyTurn` 的下标 < `queueDraftAsPending` 下标（J1）；
2. `onComposerSubmit()` 体：同时含 `resolveStaleBusyTurn` 与 `queueDraftAsPending`（J2）；
3. `resolveStaleBusyTurn` 函数体存在且：含 `fetchRuntimeReconcile`、含 `isStaleBusyTurn`、`isStaleBusyTurn` 下标 < `agent.finishStreaming` 下标（J3：先判定后清场）、含 `agent.finishStreaming` / `agentStream.reset` / `releaseObserverTurn` / `activeRunScope.value = null` / `reconcileLatestAssistant`（J4 清场序列）、含 `if (!agentThreadId.value) return false` 守卫、含 `STALE_BUSY_TAKEOVER_HINT`；
4. 有效性配对：每个肯定断言都有一条能被「删掉对应接线」触发红的负例守卫（变异自检在 Step 5 实证）。

- [ ] **Step 2: 跑红**：`AgentSideRail.staleBusyReconcile.test.ts` FAIL（接线不存在）。
- [ ] **Step 3: 实现**——按规格 §5 契约改 AgentSideRail.vue：
  - import `isStaleBusyTurn, STALE_BUSY_TAKEOVER_HINT` 自 `./staleBusyTurn`；
  - 新增 `async function resolveStaleBusyTurn(): Promise<boolean>`（守卫 → probe → 判定 → 清场序列 → toast → true）；
  - `send()`：`if (agentBusy.value) { if (!(await resolveStaleBusyTurn())) { …既有挂队列/'empty'/cancel 语义原样… ; return } }`；
  - `onComposerSubmit()`：`if (agentBusy.value) { if (!(await resolveStaleBusyTurn())) { await queue.queueDraftAsPending(); return } } await send()`。
- [ ] **Step 4: 跑绿** + 回归 `composerSteerButton.test.ts` 全绿（J5）。
- [ ] **Step 5: 变异自检（实跑留证）**：①删 `send()` 内 `resolveStaleBusyTurn` 调用 ⇒ 接线测试红；②`resolveStaleBusyTurn` 删 `agent.finishStreaming` 行 ⇒ J4 红。还原复绿。
- [ ] **Step 6: `tsc --noEmit`（web）零错误。**

### Task 3: 提交

- [ ] commit（`fix(agent): 发送入口 stale-busy 对账接管，消除 D11 静默吞消息`），带 spec + plan 文件。
