# 实施计划：新会话假流式态最小修复

> 规格：`docs/superpowers/specs/2026-11-29-new-session-fake-streaming-rca-and-fix-design.md`
> 本轮只做 P0；P1–P3 仅记录，不实施。

## 前置取证（已完成）

1. 生产 DB 直查 `cmx1o64uh004jqt01d7q01vti`：`agentThread` / `agentMessage` / `agentEvent` / `pointTransaction` / `threadLock` 全空。
2. `docker logs lnkpi-api` 无该 session id。
3. 上游 `AgentLane.activeRun` / `LaneEvents` / `reset()` 与服务端 `getThreadResumeState` / `runs/cancel` 等价物检索完成（见规格 §3）。

## P0 步骤（已完成）

1. **RED**：新建 `apps/web/src/stores/agent.clear.test.ts`，两例（残留 true 必须被清、幂等）。运行 `vitest run src/stores/agent.clear.test.ts --maxWorkers=1 --no-file-parallelism`，确认第 1 例红（`expected true to be false`）。
2. **GREEN**：在 `apps/web/src/stores/agent.ts` 的 `clear()` 增加 `isStreaming.value = false` 与根因注释；重跑该文件，2/2 绿。
3. **回归**：逐个运行 agent store 相关 7 个既有测试文件（避免一次性并发导致 137）：`agent.test.ts` / `agent.mergeHistory.test.ts` / `agent.backfill.test.ts` / `agent.queuedBadge.test.ts` / `agent.sessionCredits.test.ts` / `agent.pendingQuestion.test.ts` / `agent.interruptionState.test.ts`，共 38 例全绿。
4. **静态**：`pnpm --filter @lnkpi/web exec vue-tsc -b` 通过。

## 验收判据

- [x] 新测试先红后绿（变异证据：删掉该行即回到红）。
- [x] 既有 agent store 测试无回归。
- [x] 类型检查通过。
- [ ] 生产复测（需单独授权）：新建会话后首次发送应立即出现用户气泡并进入真实 run，不再出现「待发」；服务端产生 `agentThread` / `agentMessage` / `pointTransaction` 记录。

## 未实施项（需另行拍板）

- P1：前端以服务端 thread state / LaneEvents 为 run 状态权威。
- P2：`resetForSession()` 收敛会话切换瞬时态 + 旧 run 事件隔离/cancel。
- P3：UI 层「无 run 不得有待发气泡」 gate。
