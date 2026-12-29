# 实施计划 · 自动建链 / 活性判活 / 冻结事实核验（2026-12-29）

> 规格 SSOT：[`2026-12-29-creation-chain-auto-create-liveness-freeze-design.md`](../specs/2026-12-29-creation-chain-auto-create-liveness-freeze-design.md)
> 分支：`feat/creation-chain-m4-prod-verify`（worktree `.worktrees/creation-chain-m4`）· 基线 `9e3c0b2e5`
> 纪律：master 恒等于 origin/master；提交前 `tsc --noEmit` 三包 + 判据 diff + 变异自检；合并/部署/取证单独确认。

---

## C0 · 规格落盘与基线（已完成项）

- [x] 新规格 §0–§6 落盘（含第一原则等价物检索表、图 1 状态机）
- [x] P3 规格 §7 第 6/8/9 条追加「2026-12-29 已裁决」结论注（不改原文、只追加状态注）
- [x] `pnpm verify-spec-figures` 0 错误

## C1 · C9 冻结事实核验（最小、独立可验）

- [x] `packages/shared/src/creationChain.ts` / `creationChainStep.ts`：移除 `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`、`stageArtifactWaitTimedOut`、`chainUpdatedAtMs` 与 `opts.nowMs` 超时分支；新增 `SELF_HEALING_DETAILS` 与 `needs_repair`/`awaiting_user` 可逆自愈入口（A1/A3/A4）
- [x] `packages/shared/src/creationChainStep.test.ts` 同步改判据（旧上界用例 → 自愈/护栏用例）
- [x] `apps/server/src/agent/script-freeze-projection.service.ts`：导出 `computeScriptFreezeHash` + `verifyScriptFreeze`，`projectOnTextWrite` 复用前者（A5）
- [x] `apps/server/src/agent/creation-chain.service.ts`：`ChainFreezeProjectionError` 携带精确 reason；两处 S4 投影改 `verifyScriptFreeze`（A6）
- [x] `apps/server/src/agent/creation-chain.discovery.test.ts`：旧 `stage_artifact_timeout` 用例改判据；补 `script_not_frozen` / `script_modified_after_freeze` / 自愈用例

## C2 · C8 活性判活

- [x] `apps/server/src/agent/creation-chain.service.ts`：新增 `CHAIN_STALL_GRACE_MS = 10*60*1000`、`readLiveness()`；`executeDiscoveredStage` 的 `!discovery.found.length` 分支改为活性判活 + `stage_artifact_stalled` handoff（同状态零写）（A2）
- [x] `apps/server/src/agent/creation-chain.discovery.test.ts`：补活门 / 最近活动 / 10 分钟无变化三态判据 + 变异自检
- [ ] 前端门过期可见提示（独立小改动，不改 120 秒门；本轮不做，单独裁决）

## C3 · 0 号自动建链与撤起步 UI

- [x] `apps/server/src/agent/creation-chain.service.ts`：抽 `createForSession(sessionId, userId, format)`（从控制器下沉，单一 producer）+ `autoCreateFromParameterAnswer(sessionId, userId, threadId)`（A7）
- [x] `apps/server/src/agent/creation-chain.controller.ts`：`GET :sessionId?create=true` 改调 `createForSession`
- [x] `apps/server/src/agent/agent.controller.ts`：`answerPending` 成功后调用 `autoCreateFromParameterAnswer`（注入 `CreationChainService`，同模块已 provider）
- [x] 新增 `apps/server/src/agent/creation-chain.auto-create.test.ts`（A7）
- [x] `apps/web/src/components/workflow/CreationChainStrip.vue`：撤 `creation-chain-format` / `creation-chain-start` / `startChain()` / `canStart`，`stripVisible` 收窄为有链或加载失败（A8）
- [x] `apps/web/src/components/workflow/CreationChainStrip.{entry-gate,interaction,test}.ts`：同步改判据为「永不渲染起步 UI + 只读 GET 不带 create=true」（A8）

## C4 · 合并、门禁、部署、生产取证

- [ ] PR #1181 合并（CI 的 `turnTimeline.failedSummary.test.ts` 0ms/1ms 抖动为无关既有 flake，新 PR 重跑）
- [ ] `tsc --noEmit`（shared / server / web 各一次）+ 全量 vitest（后台单跑，不并发）
- [ ] `pnpm verify-spec-figures` + `pnpm verify-claims`
- [ ] 同一发布窗口部署（仅 `deploy-web` + `deploy-api` 对应改动，按 `deploy.yml` paths-filter）
- [ ] 生产取证：自动建链 / 无起步 UI / C8 活性判活与自愈 / C9 冻结核验（不清理新数据）
