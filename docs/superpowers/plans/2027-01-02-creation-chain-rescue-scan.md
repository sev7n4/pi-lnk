# 七步链建链回扫（Rescue Scan）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 关闭 D6 残余缺口——合格门作答发生在判据部署窗口前且此后无新作答的会话（s3 实证形态），由链 runner 周期回扫 ≤60s 自动补建；建链失败静默吞掉的形态补 warn 日志。

**Architecture:** 服务端三处小改：`CreationChainService.rescueMissingChains()`（有界扫描 answered 门 → threadId 映射 session → 逐候选调既有 `autoCreateFromParameterAnswer`，判据零复制）；runner 在 recover 节奏接线；controller `.catch(() => null)` 补 warn。判据、producer、映射全部复用既有结构。

**Tech Stack:** NestJS + Prisma（SQLite）+ vitest（prisma 替身，同 `creation-chain.auto-create.test.ts` 风格）。

**Spec:** `docs/superpowers/specs/2027-01-02-creation-chain-rescue-scan-design.md`

## Global Constraints

- 判据零新增：回扫自身不得出现任何「什么算短剧意图」的判定逻辑（规格 §2 明确不做）。
- `createForSession` 单一 producer 不破：回扫只经 `autoCreateFromParameterAnswer` 间接建链。
- 有界：默认 lookback 2h、take 50；单候选失败 catch warn 不炸整轮。
- 提交前必跑：新增测试文件 + 既有 `creation-chain.auto-create.test.ts`（17 例）+ `tsc --noEmit`（shared/server）。
- worktree 测试直接执行 `./node_modules/vitest/vitest.mjs`。

## Review Focus

- 「新建成链数」的计数必须基于**扫前快照差集**，不能拿 `autoCreate` 返回值当新建（它对已有链也返回行）。
- threadId 无 `AgentThread` 行时退 `threadId` 本身查 Session（legacy 口径）——缺这步会把 legacy 会话全部漏掉（C4）。
- 单候选异常必须隔离——一个脏候选不能让其余候选漏扫（C5）。
- runner 接线必须在 recover 同一节奏分支内、且 catch warn——回扫异常不得影响 tick 主循环（C7）。

---

### Task 1: `rescueMissingChains` 服务方法（TDD）

**Files:**
- Modify: `apps/server/src/agent/creation-chain.service.ts`（新增方法，放在 `autoCreateFromParameterAnswer` 之后）
- Create: `apps/server/src/agent/creation-chain.rescue.test.ts`

**Interfaces:**
- Consumes: `this.autoCreateFromParameterAnswer(sessionId, userId, threadId)`（既有，签名不变）。
- Produces: `rescueMissingChains(now?: Date, opts?: { lookbackMs?: number; take?: number }): Promise<number>`（runner 与测试消费）。

- [ ] **Step 1: 写失败测试**（prisma 替身同 auto-create.test.ts 风格，新增 `agentThread.findUnique` / `session.findUnique` / `pendingInterruption.findMany` / `creationChain.findMany` 桩）：覆盖 C1（s3 形态建链、返回 1、S1 done/cur=S2）、C2（已有链 ⇒ 0 create）、C3（超窗 ⇒ 0）、C4（无映射无 Session ⇒ 跳过）、C5（候选一抛错候选二继续）、C6（非 qualifying 门 ⇒ 0）。
- [ ] **Step 2: 跑红**：`cd apps/server && ./node_modules/vitest/vitest.mjs run src/agent/creation-chain.rescue.test.ts` ⇒ FAIL（方法不存在）。
- [ ] **Step 3: 最小实现**（规格 §5 契约：扫前快照 `creationChain.findMany({ where: { sessionId: { in } } })` → 逐候选映射+调用+catch warn → 返回差集计数）。
- [ ] **Step 4: 跑绿** + 既有 `creation-chain.auto-create.test.ts` 全绿。
- [ ] **Step 5: 变异自检（实跑留证）**：①回扫体内删 `autoCreateFromParameterAnswer` 调用 ⇒ C1 红；②删单候选 catch ⇒ C5 红；③删扫前快照（改为无条件调 autoCreate 计数）⇒ C2 红。还原复绿。

### Task 2: runner 接线 + controller 日志

**Files:**
- Modify: `apps/server/src/agent/creation-chain.runner.ts`（tickOnce 的 recover 分支追加回扫调用）
- Modify: `apps/server/src/agent/agent.controller.ts:936` 附近（`.catch((err) => this.logger.warn(...))`）

- [ ] **Step 1: C7 测试先行**（在 rescue.test.ts 追加）：runner 替身 service `rescueMissingChains = vi.fn()`，`tickOnce()` 首 tick 与第 12 tick 各调用一次、抛错时 tick 主循环仍完成。
- [ ] **Step 2: 跑红 → 实现 → 跑绿**。
- [ ] **Step 3: 变异自检**：删 runner 内 rescue 调用 ⇒ C7 红；删 rescue 调用处的 catch ⇒ 异常用例红。还原复绿。
- [ ] **Step 4: `tsc --noEmit`（server、shared）零错误。**

### Task 3: 提交

- [ ] commit（`fix(creation-chain): runner 周期回扫补建漏建链（D6 s3 部署窗口形态）`），带 spec + plan 文件。
