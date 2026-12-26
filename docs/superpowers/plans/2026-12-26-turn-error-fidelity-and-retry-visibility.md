# 实施计划：对话轮失败保真与重试可见（L1）

规格：`docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md`
基线：`origin/master` `09d087fc59b32798033c9e40921eb748f1a37c01`（2026-12-26 核实）
分支：`fix/turn-error-fidelity-and-retry-visibility`（worktree `.worktrees/turn-error-fidelity`）
第一原则：复用 `pushTraceEvent` → `AgentEvent` 账本 → `enrichAssistantPage` → `turnTimeline.ts:1124` 的既有链路，
以及 `recovery` 事件通道；**零新增事件类型、零新增字段落库、零新增 observer 注入契约键、零改 vendor**。

## 步骤

### Step 1 · 开分支（改动第一刻就做）

```bash
git fetch origin && git worktree add .worktrees/turn-error-fidelity -b fix/turn-error-fidelity-and-retry-visibility origin/master
cd .worktrees/turn-error-fidelity && pnpm install --frozen-lockfile && pnpm --filter @lnkpi/server exec prisma generate
```

### Step 2 · L1-A 错误落库（判据 A-1/A-2/A-3，TDD）

1. 先写 `apps/server/src/agent/agent.service.turn-error-persistence.test.ts`：
   - 失败轮 `agent_end{status:'failed', data:{error:'429 ...'}}` ⇒ `agentEvent.upsert` 恰 1 条 `type:'error'`，
     `create.data` 与 SSE `error` 帧 `data` 逐字段相等（A-1）。
   - 成功轮 `agent_end{status:'completed'}` ⇒ 无 `type:'error'` 行（A-2）。
   - `eventsShrunk=true` 行经 `enrichAssistantPage` ⇒ 响应副本 `executionEvents` 含
     `type:'error', data.error_type==='rate_limit'`（A-3）。
   - 夹具沿用 `agent.service.eventLedger.test.ts` 的 `stubPiClient` + prisma mock 形态。
2. 接线：`apps/server/src/agent/agent.service.ts:4338` 把 `data` 提为局部 `errorData`，
   先 `pushTraceEvent('error', errorData)`，再 `yield { type: 'error', data: errorData } as AgentStreamEvent`。
   - `currentPiEvent` 已在 `:4316` 赋值 ⇒ `gSeq` 为数字 ⇒ 自动进 `AgentEvent` 账本；
   - 不入 `executionEvents` 保留集（`:3659` 条件不改），由读时 enrichment 投影。
3. 跑定向 vitest，确认 A-1/A-2/A-3 转绿；**变异自检**：注释掉 `pushTraceEvent` ⇒ A-1/A-3 必红，回读恢复。

### Step 3 · L1-A 失败摘要不冒充成功（判据 A-4，TDD）

1. 先补 `apps/web/src/components/agent/turnTimeline.test.ts` / `turnTimeline.settledSummary.test.ts`：
   - 回放含 `case 'error'` 生成的 `tone:'error'` notice + `turn_settled` ⇒ 摘要 tone=`warn`、
     文本含「失败轮」，且 `usage` 与 `released` 信息不丢。
   - 既有成功回合摘要用例逐字不变（变异守卫）。
2. 接线 `apps/web/src/components/agent/turnTimeline.ts`：
   - `finalizeTurnTimeline`（`:1240`）与 `refreshTimelineSummary`（`:1293`）计算摘要 tone 时，
     若 `timeline.parts` 含 `kind==='notice' && tone==='error'` ⇒ `warn`，否则 `info`。
   - `summarizeTimeline`（`:1332`）在同条件下前置「失败轮 · 」（只加一次，幂等）。
3. 跑定向 vitest；**变异自检**：去掉条件直接写死 `warn` ⇒ 成功回合用例必红。

### Step 4 · L1-B 重试状态下发（判据 B-1/B-2/B-3，TDD）

1. 改 `services/pi-runtime/src/session-manager.ts:1978-2016`：
   - 修订「只进指标不进 SSE」注释为「不进 EVENT_MAP，以 `recovery{reason:'llm_retry'}` 下发可见状态」。
   - 订阅内保留 `metrics.toolMetrics().observeLlmRetry({stage:'unknown',...})` 原样。
   - `dispatch(entry, { type:'recovery', ts:Date.now(), data:{ reason:'llm_retry', attempt, maxAttempts, delayMs } })`
     （数字经有限正整数校验；`errorMessage` 绝不下发）；`evt.recovery === true` 分支
     `data:{ reason:'structural_recovery' }`。
   - **不新增 `NormalizedEventType` 成员**，不改 `events-journal.ts` 名单。
2. 改 `apps/server/src/agent/pi-runtime/pi-events.ts:301` `case "recovery"`：
   透传 `reason/attempt/maxAttempts/delayMs`，type 维持 `recovery`（无 `pi_` 前缀）。
3. 补 `services/pi-runtime/src/session-manager.toolmetrics.test.ts` 判据：
   - 原「不进 SSE」用例标题与注释修订；新增断言 `dispatch` / listener 收到 `recovery{reason:'llm_retry'}`
     且 `stage="unknown"` 指标不变；`recovery:true` ⇒ `reason:'structural_recovery'`。
   - `events-journal.test.ts:97` 穷举名单不变即通过。
4. 跑 `node --import tsx --test src/session-manager.toolmetrics.test.ts src/events-journal.test.ts`；
   **变异自检**：把两分支 `reason` 写成同值 ⇒ B-1 必红；把 `stage` 改成 `main_turn` ⇒ B-2 必红。

### Step 5 · L1-B 前端状态行与清位（判据 B-4，TDD）

> ⚠️ **实施期回代码核实修正**：设计期拟接 `turnStatusBar.ts` / `stores/agent.ts:recovering`，
> 全仓检索证实二者**无生产调用方**（仅测试调用）；真实状态行是
> `AgentTurnTimeline.vue:419 → turnLiveStatus(parts)`。按「判据必须打在真实执行路径」纪律，
> 改接时间线单一真相，不往死代码接线。

1. `apps/web/src/components/agent/turnTimeline.ts`：
   - `TimelineEvent` 扩内存态 `llm_retry`（**不落库**）；导出 `LLM_RETRY_NOTICE_ID` 与 `llmRetryStatusText`。
   - `applyTimelineEvent` 入口：非 `llm_retry` 事件统一清掉 `notice:llm-retry`；
     `case 'llm_retry'` upsert 该 notice（`tone:'warn'`，文案 `重试中 (n/m) · Ns 后重试`）。
2. `apps/web/src/components/agent/activityLine.ts`：`turnLiveStatus` 尾扫命中 `notice:llm-retry` 返回其文案。
3. `apps/web/src/stores/agent.ts`：新增 `trackLlmRetry(data)`，经统一漏斗 `feedTimeline` 喂入。
4. `apps/web/src/components/agent/AgentSideRail.vue:2825 case 'recovery'`：按 `data.reason` 分流——
   `llm_retry` ⇒ `agent.trackLlmRetry(d)`（**不**调 `setRecovering`）；否则 `agent.setRecovering(true)`。
5. 补 `turnLiveStatus.retry.test.ts` 判据 B-4 + SFC 静态接线契约；
   **变异自检**：把 `llm_retry` 走 `setRecovering(true)` 或删入口清位 ⇒ 必红。

### Step 6 · 验证与提交（不合并、不部署）

```bash
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md
cd .worktrees/turn-error-fidelity
pnpm --filter @lnkpi/server exec vitest run src/agent/agent.service.turn-error-persistence.test.ts src/agent/agent.service.eventLedger.test.ts src/agent/agent.service.p1cShrink.test.ts src/agent/pi-runtime/pi-events.recovery.test.ts
(cd services/pi-runtime && node --import tsx --test src/session-manager.toolmetrics.test.ts src/events-journal.test.ts)
(cd apps/web && ./node_modules/.bin/vitest run src/components/agent/turnTimeline.test.ts src/components/agent/turnTimeline.settledSummary.test.ts src/components/agent/turnTimeline.failedSummary.test.ts src/components/agent/turnLiveStatus.retry.test.ts src/components/agent/AgentSideRail.errorNoticeWiring.test.ts src/components/agent/activityLine.test.ts)
pnpm -r build   # vitest 只转译不类型检查；必须补 tsc --noEmit（shared/server/web）
git status --short
```

用户已授权全链路（2026-12-26）：合并 / 部署 / 生产取证 / CDP 复测验证，按 `prod-deploy-verify` 纪律执行。

## 不做

- 不开 `TURN_AUTO_RESUME_ENABLED`、不做配额解析 / fail-fast / 换模型推荐 / 软路由（归 L2/L3）。
- 不新增事件类型、不改 journal 名单、不改 `TRACE_PERSIST_EVENT_TYPES` 与 `4525` 白名单。
- 不改计费、积分、退款、prompts、vendor、生产模型配置。
- 不回填历史失败轮（保留「修复前 0 条 error」的事实分界）。
