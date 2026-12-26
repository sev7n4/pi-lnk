# 实施计划：回合外终态通报去 LLM 化与上下文预算治理（P1/P2/P3）

规格：`docs/superpowers/specs/2026-12-26-late-notify-delm-llm-and-context-budget-design.md`
基线：`origin/master` `16cfcb163ccd2ceb3f7c85fc4c99a9741ba21887`（2026-12-26 核实，本地与远端一致、工作区干净）
分支：`feat/context-quota-p123`（worktree `.worktrees/context-quota-p123`）
第一原则：全部为**接线/扩展既有链路**——轨道 B 落库、vendor `followUp` 队列、`capToolResult`、
`customInstructions` 压缩通道、`turn_usage` 折叠；**零改 vendor、零新事件类型、零自动切模型/切渠道**。

## Step 1 · 环境

```bash
git worktree add .worktrees/context-quota-p123 -b feat/context-quota-p123 origin/master
# 依赖借用（pnpm install 被沙箱拦时的唯一绕行）：根 node_modules 整体软链主仓，
# 子包逐项软链 + .bin；@lnkpi/shared 指向**本 worktree**（若本单改 shared 才需要）
```

## Step 2 · P1-b 抽出单记录确定性落库出口（TDD）

1. 先写 `apps/server/src/agent/out-of-turn-fallback.single-record.test.ts`：
   - 首次调用 ⇒ `agentMessage.create` 恰 1 条，`role='user'`、内容命中 `[系统事件·` 前缀、marker 落 `system-event:<id>`；
   - 幂等：同 recordId 二次调用（metadata 已含 `recordId` 的消息存在）⇒ `create` **0** 次、只补 marker；
   - 无线程 / 落库失败 ⇒ 不落 marker（下一轮可重试）。
2. 实现：从 `deliverOutOfTurnFallback` 抽出 `deliverSystemEventForRecord(prisma, logger, rec, meta, threadId)`，
   轨道 B 主流程改为调用同一函数（**行为不变**，判据：轨道 B 现有测试全绿）。
3. 变异自检：去掉幂等查重 ⇒ 幂等判据必红。

## Step 3 · P1-a 限流失败免 LLM（TDD）

1. 先写 `apps/server/src/agent/pi-runtime/late-generation-notify.no-llm.test.ts`：
   - 3 条 failed + 限流原因 ⇒ `notifyGeneration` **0** 次、`deliverSystemEvent` **3** 次、marker 全 `system-event:<id>`（P1-1）；
   - failed 但原因非限流（如「内容审核未通过」）⇒ 仍走 `notifyGeneration`；
   - completed ⇒ 仍走 `notifyGeneration`；
   - flag 关闭 ⇒ 全部走 `notifyGeneration`（P1-4）。
2. 实现：`isRateLimitedFailureReason` + `noLlmRateLimitedEnabled()`（env `PI_LATE_NOTIFY_NO_LLM_RATE_LIMITED`，默认 on）
   + `opts.deliverSystemEvent` 端口；命中则**跳过** `onBeforeNotify` / `notifyGeneration` / `onDelivered`。
3. 接线 `generation-reaper.service.ts`：把 `out-of-turn-fallback` 的单记录出口作为端口注入
   （reaper 已有 `OutOfTurnFallbackPrisma` 结构子集，零新增 DI）。
4. 变异自检：把谓词改成恒 false ⇒ P1-1 必红。

## Step 4 · P1-c 合并投递（TDD）

1. 新模块 `services/pi-runtime/src/notify-coalesce.ts`：`renderNoticeText(items)`（单条逐字节等于旧文案）
   + `createNoticeCoalescer({ windowMs, onFlush, timer? })`（可注入定时器以便单测）。
2. 先写 `services/pi-runtime/src/notify-coalesce.test.ts`：
   - 单条 ⇒ 文案与旧实现逐字节相同（P1-3）；
   - 窗口内 3 条 ⇒ `onFlush` 恰 1 次、文案含 3 个节点 id（P1-2）；
   - `windowMs=0` ⇒ 每条立即 flush（回退旧行为）。
3. 接线 `session-manager.notifyGenerationTerminal`：命中 `tool-wait-active` 的条目**立即返回** `delivered:false`（不进缓冲）；
   其余走**前沿触发**：窗口内首条立即 `followUp`（并 `await`，保住既有契约），后续进缓冲、窗口到期合并成一条 `followUp`。
   ⚠️ 合并器 map 必须以 `toSessionKey(threadKey)` 为键（与 `require` / `destroy` 同源）——用原始 threadKey 会让
   「会话是否还在」恒判 false（通报被丢弃）且 destroy 时 dispose 找不到条目。
4. 配置：`PI_RUNTIME_NOTIFY_COALESCE_MS`（默认 3000，0 = 关闭）经 `runtime-config.ts` 解析。
5. 变异自检：把 flush 改成逐条 ⇒ P1-2 必红。

## Step 5 · P2-a details 体积上限（TDD）

1. 先写 `services/pi-runtime/src/tool-result-budget.details.test.ts`：
   - 未超限 ⇒ `details` 原引用返回、`trimmed=false`；
   - 超限 ⇒ 返回截断占位（含 `originalChars` 与 preview），且 `content` **未被触碰**（P2-1）；
   - 非对象 / 不可序列化 ⇒ 原样返回（不治理看不懂的结构）。
2. 实现 `capToolDetails`；`index.ts` 的 `after_tool` 在 `content` 治理之后**独立**处理 `details`
   （kill switch `PI_RUNTIME_TOOL_DETAILS_MAX_CHARS`，默认 24000）。
3. 指标：`metrics.observeToolDetailsTrim(tool)`。

## Step 6 · P2-b 常驻 schema 预算机检

1. 新脚本 `scripts/verify-tool-schema-budget.ts`：静态解析 `tiering.ts` 的常驻名单 + 各工具模块的
   `description` / `parameters`，按 `approxTokens`（与 prompt assembler 同口径）求和；
   预算默认 16000（当前实测约 14.5k），env `TOOL_SCHEMA_BUDGET_TOKENS` 可调。
2. `package.json` 加 `"verify-tool-schema-budget": "tsx scripts/verify-tool-schema-budget.ts"`。
3. 判据 P2-2：当前绿；临时把某常驻工具描述加长越线 ⇒ exit 1（跑完回滚，**不提交该临时改动**）。

## Step 7 · P3-a 压缩摘要预算 + 指标

1. `compaction-retention.ts`：保留段指令追加「摘要总长 ≤ 1500 字符，超出时优先压缩 Progress / Critical Context」。
2. `session-manager` 压缩审计处（`compactionAudit.onSnapshot` 邻近）记录
   `metrics.observeCompactionSummaryChars(chars, overBudget)`；预算 `PI_RUNTIME_COMPACTION_SUMMARY_MAX_CHARS`（默认 1500）。
3. 判据 P3-1：保留段指令含预算字样；审计回调触发时指标被调用（超预算计 `over_budget`）。

## Step 8 · P3-b turn 触发来源归因

1. `session-manager`：`entry.turnTrigger`（`prompt()` → `'user'`；`drainQueued` 取被排空条目记录的来源，
   缺省 `'unknown'`）；`followUp` / `steer` 记录来源（`notifyGenerationTerminal` → `'notification'`，
   `lateAnswerInject` → `'system_event'`，Nest `queue()` → `'user'`）。
2. `agent_end` 派发时把 `trigger` 并入 `data`（仅在有值时带）。
3. `pi-events.ts`：`turn_usage` 折叠时读取 `agent_end.data.trigger` 并透出（无值不带键）。
4. 判据 P3-2：单测断言 `agent_end.data.trigger='notification'` ⇒ `turn_usage.data.trigger==='notification'`；
   无 trigger ⇒ 不带该键。

## Step 9 · 收口验证

```bash
# 定向单测（顺序跑，本机 4 核不并发）
cd apps/server && ./node_modules/vitest/vitest.mjs run src/agent/pi-runtime/late-generation-notify.test.ts src/agent/pi-runtime/late-generation-notify.no-llm.test.ts src/agent/out-of-turn-fallback.single-record.test.ts src/agent/pi-runtime/pi-events.trigger.test.ts
cd services/pi-runtime && node --import tsx --test src/notify-coalesce.test.ts src/tool-result-budget.details.test.ts src/compaction-retention.budget.test.ts
# 类型面（vitest 不做类型检查，必须单独跑）
pnpm --filter @lnkpi/shared exec tsc --noEmit
pnpm --filter @lnkpi/server exec tsc --noEmit
pnpm --filter @lnkpi/pi-runtime exec tsc --noEmit
pnpm --filter @lnkpi/web exec tsc --noEmit
# 机检
pnpm verify-spec-figures && pnpm verify-tool-schema-budget
```

## Step 10 · 提交与 PR

- commit：`feat(agent): 回合外通报去 LLM 化与上下文预算治理（P1/P2/P3）`
- 推分支 + `gh pr create --body-file`；**PR 正文必须写明**：不改 vendor、零新事件类型、不做自动切模型/切渠道、
  各 kill switch 名称与默认值、以及「合并/部署/生产取证需单独授权」。
- ⛔ **本计划不含合并与部署**：CI 全绿后交回用户决定是否 squash 合并与走两条部署链。
