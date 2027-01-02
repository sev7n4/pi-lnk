# 孤儿回合消息对账（缺陷1）实施计划

规格：`docs/superpowers/specs/2027-01-02-orphan-turn-message-reconciliation-design.md`
分支：`impl/orphan-message-reconciliation`（worktree `.worktrees/d1-orphan-msg`，基线 `93c7cbb0c`）

## 任务分解（TDD）

1. **纯函数模块** `apps/server/src/agent/orphan-run-reconciliation.ts`
   - `selectOrphanRuns({ ledgerRows, existingKeys, now, quietMs, windowMs })` → 候选数组（分组 / 排除已有行 / quiet 过滤 / 24h 窗）
   - `reconstructSnapshotFromLedger(rows)` → `{ assistantText, executionEvents, failed, sawTerminalEvent }`
   - 测试 `orphan-run-reconciliation.test.ts`：AC-1/2/3/6 判据 + 排序锚定 + 空文本带工具行形态
2. **接线** `agent.service.ts`
   - 模块级 `activeOwnerThreads: Set<string>`（owner 流开始/结束维护，finally 必摘）
   - `onModuleInit`：`setTimeout(45s)` 首扫 + `setInterval(10min)` 周期扫（unregister on destroy；失败 fail-soft warn 稳定 tag `orphan_run_scan_failed`）
   - `scanOrphanRuns()`：账本行最小投影查询（where runId not null + ts 窗，select threadId/runId/type/ts/data/messageIndex/gSeq）→ `selectOrphanRuns` → 逐候选：查 thread/session → `findTurnByRunId` 复查 → `reconstructSnapshotFromLedger` → `finalizeTurn(..., { rewriteCanvasData:false, runId, runStarted:true, sawTerminalEvent, metadata })`
   - 测试 `agent.service.orphan-reconciliation.test.ts`：AC-4/5（finalizeTurn 调用形态 + 活跃 owner 跳过）+ 防重 no-op
3. **变异自检**（AC-7）：反转排除判据 / 打乱 gSeq 排序 ⇒ 目标判据必红，改回还原，md5 校验零残留
4. **门禁**：`pnpm verify-claims` / `verify-spec-figures` / server vitest 全绿 + `tsc --noEmit`（apps/server）
5. **PR** → 等用户授权合并/部署；生产复测方案 = 复刻 R2 形态（发长回合 + 容器重建）成本高 ⇒ 降级为「部署后日志 tag `orphan_run_*` 观测 + 下一次真实 deploy 事件自然复测」，写入 PR 描述

## 纪律

- 判据打在真实缺陷路径：重建函数直接消费生产账本行形状（`AgentEvent` schema 字段），测试 fixture 逐字段对齐 schema。
- 不新增注入契约键；不动冻结边界；`CanvasPage.vue` 不涉及。
- 合并/部署/取证需单独授权。
