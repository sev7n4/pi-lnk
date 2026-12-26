# 对话轮失败保真与重试可见（L1）设计规格

> 状态：待评审（2026-12-26）· 待实施
> 起因：生产会话 `cmy3wx3ok03qxrm01rpz4azbc`（`/workflow/cmy3wx3ok03qxrm01rpz4azbc`），
> `drama-script-writing` 技能已成功加载后，第 2 次模型调用撞上平台共享文本模型
> `platform::agnes-2.5-flash` 日配额 429；上游 `DEFAULT_RETRY_POLICY` 无效退避 3 次后失败，
> 用户侧只看到「✓ 用时 9s · 预计消耗 ≈3 积分」，刷新/重连后失败现场彻底归零。
> 取证方式：只读 SSH 进 `lnkpi-api` 容器查 `lnkpi.db` 与 `docker logs`，未改任何生产数据/配置。
> 分支约定：实现走 feature 分支 + PR + squash merge；**合并 / 部署 / 生产取证需单独授权**。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 错误事实从上游到「刷新后回放」的单源落库链与当前断裂点 | §5.1 | 定位 L1-A 唯一写入落点，验收判据 A-1/A-3/A-4 的锚点 |
| 图 2 | 内嵌 Mermaid | `retry_scheduled` 两分支到状态行的复用链路 | §5.2 | 定位 L1-B 接线点，验收判据 B-1/B-3/B-4 的锚点 |

## 1. 目标与完成定义

本单是「429 静默中断」治本方案的 **L1 层**：**让已发生的失败不丢、正在发生的重试可见**。
不宣称解决配额墙本身（L0 运维 / L2 配额感知恢复解决），也不打开自动恢复 flag。

完成定义（判据 A-1…A-4、B-1…B-4、C-1…C-2 全绿）：

- **A 错误落库**：失败轮结构化 `error` 事件进入 `AgentEvent` 账本（与 SSE 帧同一 data 对象），
  历史页读时 enrichment 投影回 `executionEvents`，刷新/重连后前端回放能重建 ⚠️ 失败提示，
  且摘要不再冒充成功完成态。
- **B 重试可见**：上游 `retry_scheduled` 的 `attempt / maxAttempts / delayMs` 透传成状态行
  「重试中 (n/m) · Ns 后重试」，与既有 `recovery:true` 的「会话恢复中」严格区分；
  退出时清位，不留「假重试中」。
- **C 零回归**：零新增事件类型、零新增 observer 注入契约键、零改 vendor / prompt-registry / 计费语义。

## 2. 范围

### 2.1 本单做

1. **L1-A 错误事实落库**（`apps/server/src/agent/agent.service.ts`）：在 `classifyPiRunError` 命中的
   `if (turnErr)` 分支，复用同一 `data` 对象调用 `pushTraceEvent('error', errorData)`，再
   `yield { type: 'error', data: errorData }`。
2. **L1-A 失败摘要不冒充成功**（`apps/web/src/components/agent/turnTimeline.ts`）：回放时间线含
   `tone:'error'` notice 时，`finalizeTurnTimeline` / `refreshTimelineSummary` 的摘要 tone 由
   `info` 改 `warn`，`summarizeTimeline` 前置「失败轮 · 」。
3. **L1-B 重试可见**（`services/pi-runtime/src/session-manager.ts` → `apps/server/src/agent/pi-runtime/pi-events.ts`
   → `AgentSideRail.vue` → `stores/agent.ts:trackLlmRetry` → `turnTimeline.ts:applyTimelineEvent`
   → `activityLine.ts:turnLiveStatus`）：复用既有 `recovery` 事件类型，以 `data.reason` 区分
   `llm_retry` 与 `structural_recovery`，透传次数与退避秒数；走**时间线瞬时态 notice**（不落库），
   任意真实进展到达即清位。
   > ⚠️ **实施期回代码核实修正**：设计期曾拟接 `turnStatusBar.ts` 与 `stores/agent.ts:recovering`，
   > 全仓检索证实二者**无生产调用方**（仅测试调用），真实状态行是
   > `AgentTurnTimeline.vue:419 → turnLiveStatus(parts)`。按「判据必须打在真实执行路径」纪律，
   > 判据 B-4 改锚 `turnLiveStatus` + `applyTimelineEvent`，不往死代码接线。

### 2.2 本单明确不做

- ⛔ **不打开 `TURN_AUTO_RESUME_ENABLED`**：`TurnAutoResumeService.drainConversation` 第 7 参
  `model=undefined`，打开后仍用耗尽模型撞同一堵墙，只会制造自动连败（见 §3）。
- ⛔ **不做配额语义解析 / fail-fast / 换模型推荐 / 软路由**：归 L2 / L3；本单保留上游默认 3 次退避，
  仅让它**可见**，不减少无效请求次数。
- ⛔ **不新增 `NormalizedEventType` / `PiEventType` / `AgentStreamEvent` 类型、不新增 observer 注入契约键**：
  冻结注入契约 G3 棘轮；复用 `recovery` + `error` 两个既有键。
- ⛔ **不把 `retry_status` 瞬时态写入 `AgentEvent` / `executionEvents` / journal**：重试状态是过程信号，
  落库会污染历史回放；`agent.service.ts:4525` 持久化白名单保持原样。
- ⛔ **不改 `mapPiEventToUiEvent` 的 `case "error"` 落库行为**：错误落库单源在
  `agent.service.ts:4338`（`classifyPiRunError` 门控），避免与 runtime 原始 error 帧双写。
- ⛔ **不改计费 / 积分 / 退款 / 提示词规则 / vendor**：失败轮预扣释放行为已正确（生产实证），本单零触碰。
- ⛔ **不改生产模型配置**：L0 运维动作另议，需单独授权。

## 3. 现场取证与与既有规格的关系

### 3.1 本单判据的事实来源

| 证据 | 内容 |
|---|---|
| 生产时间线（UTC+8） | 12:22:02.952 提问（预扣 3 积分）→ 12:22:04.818 第 1 次 LLM 成功决定 `load_skill` → 12:22:05.960 `load_skill` 成功返回 ~10KB 全文 → 12:22:05–13 第 2 次 LLM 429 `You have used up today's text quota and are now limited to 1 request every 5 minutes. Try again after 04:27:03` → 12:22:13.751 `turn_usage` → 12:22:13.770 `turn_settled` + 积分释放 + `TurnState.interruption="upstream_error"` → `turn_auto_resume path=skip reason=flag-off` |
| 失败面 | 近 24h `pi run failed` 12 次，**12/12** `kind=rate_limit`、`provider=platform::agnes-2.5-flash`，波及 10 个会话；底层共享渠道 `byok-ea8288a2e48b` |
| 账本现状 | 生产 `AgentEvent` 近 24h `type='error'` **0 条**；`metadata.executionEvents` 仅 `turn_settled`；assistant 消息 `content=""` |
| 上游重试 | `vendor/earendil-works/pi/packages/agent/src/harness/config.ts:4` `DEFAULT_RETRY_POLICY`（`maxRetries:3, baseDelayMs:1000`）；`drive/response.ts:276-289` 判 `isRetryableAssistantError` 后退避 3 次（1s/2s/4s ≈ 7.8s）；`pi_runtime_llm_retries_total{...}=53` |
| 现有等价物 | `pushTraceEvent` 漏斗、`appendAgentEvent` 账本、`enrichAssistantPage` 读时投影、`turnTimeline.ts:1124` / `executionTraceReducer.ts:771` 的 `case 'error'` 消费方、`recovery` 事件通道全部已存在 |

### 3.2 与既有规格的关系

- **显式接续**：`docs/superpowers/specs/2026-10-04-metrics-observability-design.md` §「`retry_scheduled` 只进指标」
  的口径在本单**按用途细分**：指标 `stage="unknown"` 的诚实口径不变（三处 vendor 发射载荷无判别字段），
  但事件本身新增**面向用户的可见状态行**，不声称「主轮重试」，文案用「重试中」。
- **显式修订**：`services/pi-runtime/src/session-manager.ts:1978-2016` 注释「`retry_scheduled` 只进指标，不进
  EVENT_MAP/SSE」修订为「不进 EVENT_MAP，但以 `recovery{reason:'llm_retry'}` 下发可见状态」；
  `session-manager.toolmetrics.test.ts:196` 用例标题同步修订。
- **显式不触碰**：`docs/superpowers/specs/2026-11-11-sse-p1c-ledger-projection-metadata-shrink.md` 的
  P1c 写面分流与 `eventsShrunk` 保留集纪律原样保留——`error` 事件带 `gSeq`，走账本、不进保留集。

## 4. 规范与判据

### 4.1 等价物检索（吃满上游三关）

| # | 检索项 | 结论 | 取证 |
|---|---|---|---|
| E-1 | 上游 `DEFAULT_RETRY_POLICY` / `isRetryableAssistantError` / `retryAssistantCall` | ✅ **已启用，不另造重试引擎** | `vendor/.../agent/src/harness/config.ts:4`、`ai/src/utils/retry.ts`、`response.ts:276-289`；本单只补可见性 |
| E-2 | 上游 `retry_scheduled` 事件载荷 | ✅ **免费可得，不新增 hook** | `agent-harness.ts:278`：`{step, attempt, maxAttempts, delayMs, notBefore, errorMessage}`；`session-manager.ts:2003` 已订阅 |
| E-3 | `retry_scheduled` 能否区分主轮 / compaction / branch_summary | ❌ **不能，禁止伪标** | `session-manager.ts:1981-1999` 逐字段核实：三处载荷无可判别字段 ⇒ 指标维持 `stage="unknown"`，UI 文案只说「重试中」不声称主轮 |
| E-4 | `recovery` 事件通道 | ✅ **存在，直接复用（接线优先于新建）** | `NormalizedEventType` 含 `recovery`、`JOURNAL_EVENT_TYPES` 含 `recovery`、`PiEventType` 含 `recovery`、`pi-events.ts:301` 已投影、`AgentSideRail.vue:2825` 已消费；用 `data.reason` 区分两语义，零新事件类型。⚠️ `turnStatusBar.ts` 与 `stores/agent.ts:recovering` 经全仓检索确认为**存量死代码**，真实状态行是 `AgentTurnTimeline.vue:419 → turnLiveStatus(parts)` |
| E-5 | `AgentEvent` 账本写漏斗 | ✅ **存在且唯一** | `agent.service.ts:3587 appendAgentEvent`（需 `gSeq` + `seq` 数字）+ `3624 pushTraceEvent`（`currentPiEvent` 在 `4316` 赋值，故 `gSeq` 可用） |
| E-6 | 读时账本投影 | ✅ **存在且自动消费 error** | `agent.service.ts:993 enrichAssistantPage` → `ledgerRowToPersistedEvent`（`:276`）→ `mergeShrunkEvents`（`:299`）注入响应副本 |
| E-7 | 前端 error 消费方 | ✅ **三处早已存在，只缺写入方** | `AgentSideRail.vue:3209`（live）、`turnTimeline.ts:1124`（回放 notice `tone:'error'`）、`executionTraceReducer.ts:771`（`applyStructuredError`） |
| E-8 | `TRACE_PERSIST_EVENT_TYPES` 与 `agent.service.ts:4525` 白名单 | ⚠️ **含 `'error'` 但主循环未走该分支** | `TRACE_PERSIST_EVENT_TYPES`（`:198`）只是历史遗留集合；`4525` 实际只收 `tool_call/tool_result/node_status/waiting_user`；故唯一写入点是 `4338`，不在 `pi-events.ts` 补写以避免双写 |
| E-9 | `friendlyAssistantError` / `recommendRetryModel` | ⚠️ **存在但本单不改** | 前者已把 429 转人话（但丢弃恢复时刻，归 L2）；后者已成熟但未接对话 429（归 L2） |

**第一原则声明**：本单不新增判据字段、不新增事件类型、不新增数据面、不造数自报。
全部落在既有结构化数据面（`AgentEvent` 账本 + `executionEvents` 回放）与既有通道（`recovery` / `error`），
是「补一根写入线 + 复用载荷」的接线修复。

### 4.2 判据清单（每条打在缺陷真实发生的路径，附变异自检）

| ID | 判据 | 咬在哪条真实代码路径 | 变异自检（改回缺陷形态后必红） |
|---|---|---|---|
| **A-1** | 失败轮 `agent_end{status:'failed', data:{error:"429 ..."}}` 经 `streamConversation` ⇒ `agentEvent.upsert` 恰有 1 条 `type:'error'`，其 `create.data` 解析后与 SSE `yield` 的 `error` 帧 `data` **逐字段相等**（同对象单源） | `agent.service.ts:4338` `if (turnErr)` 内 `pushTraceEvent('error', errorData)` | 删 `pushTraceEvent('error', …)` ⇒ 账本无 error 行 ⇒ 红 |
| **A-2** | 成功轮 `agent_end{status:'completed'}` ⇒ `agentEvent.upsert` 不产生 `type:'error'` 行，且 `done` 帧照常产出 | `classifyPiRunError` 门控（`:4331`） | 把 `pushTraceEvent` 挪到门控外 ⇒ 成功轮出现 error 行 ⇒ 红 |
| **A-3** | `eventsShrunk=true` 的 assistant 行经 `enrichAssistantPage` ⇒ 响应副本 `executionEvents` 含 `type:'error'` 且 `data.error_type==='rate_limit'`，同时 `turn_settled` 仍在保留集 | `agent.service.ts:993` + `pushTraceEvent` 的 `gSeq` 与账本投影 | 令 error 事件不落账本（或删 `gSeq`）⇒ 投影缺 error ⇒ 红 |
| **A-4** | 回放 A-3 的 `executionEvents` ⇒ 时间线含 `tone:'error'` notice；`finalizeTurnTimeline` 的 `notice:turn-summary` tone=`warn` 且 `summarizeTimeline` 输出含「失败轮」前缀（不再纯 `✓ 用时 9s`）；无 error 的回合摘要文案逐字不变 | `turnTimeline.ts:1124`、`:1240 finalizeTurnTimeline`、`:1332 summarizeTimeline` | 删 tone 分支或「失败轮」前缀 ⇒ 红；把前缀写成无条件 ⇒ 成功回合用例红 |
| **B-1** | `retry_scheduled{attempt:1,maxAttempts:3,delayMs:1000}` 非 recovery ⇒ `dispatch` 产出 `type:'recovery', data.reason:'llm_retry'` 且带 `attempt/maxAttempts/delayMs`；`recovery:true` ⇒ `reason:'structural_recovery'` | `session-manager.ts:2003` 订阅分支 | 删普通重试 dispatch 或两分支同 reason ⇒ 红 |
| **B-2** | `pi_runtime_llm_retries_total{stage="unknown",...}` 不变；`NormalizedEventType` / `JOURNAL_EVENT_TYPES` / `events-journal.test.ts` 穷举名单不变（零新事件类型、零新 observer 注入键） | `session-manager.toolmetrics.test.ts:196-231`、`events-journal.test.ts:97` | 把 stage 改 `main_turn` 或新增事件类型 ⇒ 红 |
| **B-3** | `pi-events.ts` `case "recovery"` 透传 `reason/attempt/maxAttempts/delayMs`，**不透传 `errorMessage`**，事件 type 保持 `recovery`（无 `pi_` 前缀） | `pi-events.ts:301` | 加 `pi_` 前缀或漏字段 ⇒ 红；把 `errorMessage` 透给前端 ⇒ 红 |
| **B-4** | `applyTimelineEvent(tl, {type:'llm_retry', data:{attempt:1,maxAttempts:3,delayMs:1000}})` ⇒ `turnLiveStatus(tl.parts)` 为 `重试中 (1/3) · 1s 后重试`；任意真实进展事件（`tool_call`/`text_delta`/`error`/`turn_settled`）到达即清位；`AgentSideRail.vue` `case 'recovery'` 按 `reason` 分流，`llm_retry` 走 `trackLlmRetry` 而**不**置 `recovering` | `turnTimeline.ts:applyTimelineEvent` + `case 'llm_retry'`、`activityLine.ts:turnLiveStatus`、`AgentSideRail.vue:2825`、`stores/agent.ts:trackLlmRetry` | 把 `llm_retry` 走 `setRecovering(true)` ⇒ 状态行不显示「重试中」⇒ 红；删入口清位 ⇒ 「假重试中」⇒ 红 |
| **C-1** | `AgentSideRail.errorNoticeWiring.test.ts` 三断言全绿（live 失败仍走 `appendTurnNotice`） | `AgentSideRail.vue:3209` | 改回裸 `appendText` ⇒ 红 |
| **C-2** | `tsc --noEmit`（shared/server/web 各一次）+ 定向 vitest 全绿（清单见 §7） | CI + 本地 | — |

> ⚠️ **判据纪律**：vitest 只转译不类型检查，「测试全绿」≠「可构建」，提交前必须补
> `tsc --noEmit`（shared/server/web 各一次）——本仓已有 PR #1134 首跑 CI 红的教训。
> ⚠️ **变异自检纪律**：脚本须挂信号处理器 + 改完回读验证，且直接执行 `./node_modules/.bin/vitest`
> 并做 `executed(out)` 健全性校验，避免 SIGTERM 残留源码导致「判据不成立」的错误结论。

## 5. 架构与契约

### 5.1 错误事实落库链（图 1）

见 图 1：红色断裂是本单唯一新增写入线，其下游（账本 → 投影 → 回放）三端均已存在，零新建。

```mermaid
flowchart TD
    A["上游 429: daily text quota"] --> B["agent.service.ts:4331 classifyPiRunError"]
    B --> C["断裂: 只 yield error 帧"]
    C -.->|"L1-A 补 pushTraceEvent error 同对象"| D["AgentEvent 账本: gSeq/sSeq/runId"]
    D --> E["enrichAssistantPage 读时投影"]
    E --> F["executionEvents 含 error"]
    F --> G["turnTimeline.ts:1124 回放 notice"]
    G --> H["失败轮摘要: 失败轮 + warn"]
```

**图 1 · 错误事实从上游到「刷新后回放」的单源落库链；标出唯一断裂点与下游三处既有消费端，用于验收 A-1/A-3/A-4。**

### 5.2 重试可见状态链（图 2）

见 图 2：复用 `recovery` 通道，以 `reason` 分流，不改变任何封闭联合与 journal 名单。

```mermaid
flowchart TD
    A["vendor retry_scheduled"] --> B{"recovery === true?"}
    B -->|"是"| C["recovery reason=structural_recovery"]
    B -->|"否"| D["recovery reason=llm_retry + attempt/maxAttempts/delayMs"]
    C --> E["pi-events.ts:301 投影"]
    D --> E
    E --> F{"reason === llm_retry?"}
    F -->|"是"| G["trackLlmRetry → 时间线 notice:llm-retry"]
    F -->|"否"| H["setRecovering → 会话恢复中"]
    G --> I["turnLiveStatus → 重试中 n/m · Ns"]
    I --> J["任意真实进展到达即清位"]
    H --> J
```

**图 2 · `retry_scheduled` 两分支经既有 `recovery` 通道到状态行的接线与清位，用于验收 B-1/B-3/B-4。**

### 5.3 载荷契约

**`error` 事件 data（既有结构，不变字段，仅新增落库）**：

```ts
{ message: string; error_type: PiRunErrorKind; retry_hint?: string; provider: string | null; model: string | null }
```

**`recovery` 事件 data（向后兼容扩字段，旧前端忽略未知键仍显示「会话恢复中」）**：

```ts
{
  reason: 'llm_retry' | 'structural_recovery'
  attempt?: number
  maxAttempts?: number
  delayMs?: number
}
```

- `attempt` / `maxAttempts` / `delayMs` **只做正整数与有限数校验**后透传；非法值不写该键，前端回退
  「重试中」而不显示 `NaN`/`undefined`。
- `errorMessage` **明确不透传**（含上游原始 JSON dump 与 request id，U-3 既有裁决）。
- `reason` 缺省时前端回落 `structural_recovery`（旧 runtime 兼容）。

**前端瞬时态**：`TimelineEvent` 扩内存态 `llm_retry`（**不落库、不进 `AgentEvent` / `executionEvents`**），
由 `applyTimelineEvent` upsert 稳定 id `notice:llm-retry`（`tone:'warn'`）的 notice，
`turnLiveStatus` 尾扫读出；任意后续事件到达由 `applyTimelineEvent` 统一清位，杜绝「假重试中」。
与 `recovering`（结构性恢复）互斥，绝不混用。

## 6. 数据与状态变更

| 面 | 变更 | 迁移风险 |
|---|---|---|
| `AgentEvent` 表 | 无 schema 变更；失败轮新增 `type='error'` 行 | 幂等 `(threadId,gSeq,sSeq)` upsert；历史行不回填（保留「修复前 0 条」的事实分界） |
| `metadata.executionEvents` | 无变化（P1c 保留集不收带 gSeq 的 error） | 读时 enrichment 自动投影；无 `eventsShrunk` 标记的老行保持原样 |
| `TurnState.interruption` | 不扩展（仍 `upstream_error`） | 结构化 `retryAfter/quotaScope` 归 L2 |
| `AgentMessage` 计费字段 | 零变更 | 失败轮预扣释放已验证正确 |
| `recovery` 事件载荷 | 新增 `reason` 及三个可选数字 | 旧前端兼容；新前端对老 runtime 缺省回落 `structural_recovery` |

## 7. 文件级改动清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `apps/server/src/agent/agent.service.ts` | `:4338` 复用同一 errorData 调 `pushTraceEvent('error', errorData)` 再 yield |
| 2 | `apps/server/src/agent/agent.service.eventLedger.test.ts`（或新增 `agent.service.turn-error-persistence.test.ts`） | 判据 A-1/A-2/A-3 |
| 3 | `apps/web/src/components/agent/turnTimeline.ts` | `:1240 finalizeTurnTimeline` / `refreshTimelineSummary` 摘要 tone 与 `:1332 summarizeTimeline` 失败轮前缀 |
| 4 | `apps/web/src/components/agent/turnTimeline.test.ts` / `turnTimeline.settledSummary.test.ts` | 判据 A-4 |
| 5 | `services/pi-runtime/src/session-manager.ts` | `:1978-2016` 注释修订 + `:2003` 两分支下发 `recovery{reason,...}` |
| 6 | `services/pi-runtime/src/session-manager.toolmetrics.test.ts` | 判据 B-1/B-2（修订原「不进 SSE」用例标题并补断言） |
| 7 | `apps/server/src/agent/pi-runtime/pi-events.ts` | `:301 case "recovery"` 透传 `reason/attempt/maxAttempts/delayMs` |
| 8 | `apps/web/src/stores/agent.ts` | 新增 `trackLlmRetry(data)`，经统一漏斗 `feedTimeline` 喂入内存时间线 |
| 9 | `apps/web/src/components/agent/AgentSideRail.vue` | `:2825 case 'recovery'` 按 `reason` 分流：`llm_retry` → `agent.trackLlmRetry`，否则 `setRecovering(true)` |
| 10 | `apps/web/src/components/agent/turnTimeline.ts` | `TimelineEvent` 扩内存态 `llm_retry`、`LLM_RETRY_NOTICE_ID`、`llmRetryStatusText`、`applyTimelineEvent` 入口统一清位 + `case 'llm_retry'` |
| 11 | `apps/web/src/components/agent/activityLine.ts` | `turnLiveStatus` 尾扫识别 `notice:llm-retry`（真实状态行单源） |
| 12 | `apps/web/src/components/agent/turnLiveStatus.retry.test.ts` | 判据 B-4 + `AgentSideRail.vue` 静态接线契约 |

定向测试命令（本地不跑全量，见 `docs/agent/delivery.md`）：

```bash
pnpm --filter @lnkpi/server exec vitest run src/agent/agent.service.turn-error-persistence.test.ts src/agent/agent.service.eventLedger.test.ts src/agent/agent.service.p1cShrink.test.ts src/agent/pi-runtime/pi-events.recovery.test.ts
cd services/pi-runtime && node --import tsx --test src/session-manager.toolmetrics.test.ts src/events-journal.test.ts
cd apps/web && ./node_modules/.bin/vitest run src/components/agent/turnTimeline.test.ts src/components/agent/turnTimeline.settledSummary.test.ts src/components/agent/turnTimeline.failedSummary.test.ts src/components/agent/turnLiveStatus.retry.test.ts src/components/agent/AgentSideRail.errorNoticeWiring.test.ts src/components/agent/activityLine.test.ts
pnpm -r build   # 或 tsc --noEmit（shared/server/web 各一次）
```

## 8. 测试策略与验收标准

1. **TDD + 变异自检**：先写判据 A-1…B-4 的失败用例，再接线；逐条做「改回缺陷形态 ⇒ 目标判据必红」
   的变异验证，并回读源码确认无残留。
2. **静态接线契约**：`AgentSideRail.vue` 是 6000+ 行 SFC，若新增行为挂载成本高，沿用
   `AgentSideRail.errorNoticeWiring.test.ts` 的 stripComments + 分支块提取范式锁住 `case 'recovery'`。
3. **生产取证（需单独授权）**：部署后对 `cmy3wx3ok03qxrm01rpz4azbc` 同形态 429 重放（或等待自然复现），
   断言 `AgentEvent` 新增 `type='error'` 行、刷新后前端回放出现 ⚠️ 且摘要带「失败轮」；
   部署前先跑同一探针留基线（0 条 error）→ 部署后转正才是真翻转证据。
4. **部署范围**：本单改 `apps/server`、`apps/web`、`services/pi-runtime` ⇒ 触发 `deploy.yml`（api + web），
   **pi-runtime 改动零自动部署**，上线取证还需手工发 `runtime-deploy.yml`（tag = master commit sha）。

## 9. 风险与已知边界

- **B-1 不声称主轮**：vendor 三处 `retry_scheduled` 无法区分阶段，UI 文案「重试中」是诚实的宽口径；
  若压缩重试恰与主轮重叠，用户看到的是「重试中」而非「主轮重试」，不制造假归因。
- **A-4 摘要 tone**：live 路径仍走 `appendTurnNotice`（不进 timeline），故「失败轮」前缀主要作用于
  刷新/重连/历史回放；live 路径已有 ⚠️ + dock 卡片，不重复叠加。
- **历史不回填**：本单上线前的失败轮仍无 error 行，不伪造历史证据；影响面统计以部署后新轮为准。
- **L1 不减少 429 失败次数**：3 次无效退避仍会发出，用户只是「看得见」；根治依赖 L0 切走耗尽模型 /
  扩容共享池，与 L2 配额墙 fail-fast。

## 10. 后续包 / 路线图（本单外，避免隐性范围）

| 包 | 内容 | 前置 |
|---|---|---|
| **L0（运维）** | 切走默认 `platform::agnes-2.5-flash` 或共享池扩容/多 Key 轮询；消除 24h 12/12 失败的唯一根治点 | 用户单独授权 |
| **L2** | `providerError.ts` 解析 `retryAfterAt / quotaScope / strategy`，区分瞬时限速与配额墙 fail-fast；`error` 帧复用 `recommendRetryModel` 附 `alternatives`，前端出「一键换模型重试」；`TurnState` 旁挂可恢复事实 | 本单 L1 |
| **L3** | `resolvePiSessionLlm` 前配额感知软路由（`modelHealth` + `modelKey→cooldownUntil`）；`TurnAutoResumeService` 失败类型驱动定时续跑 + 用户先手撤销；平台文本模型双独立配额池 | L2 |

## 11. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-26-turn-error-fidelity-and-retry-visibility-design.md`
⇒ `✓ 1 篇在范围内，0 篇历史文档跳过，0 个错误，0 个警告`，退出码 0（2026-12-26 实测）。
规格内引用的代码行号已逐条回代码核实。
