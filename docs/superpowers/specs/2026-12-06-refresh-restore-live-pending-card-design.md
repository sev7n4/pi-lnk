# 刷新恢复丢活门确认卡——根因与修复规格（2026-12-06）

> 状态：已实施（TDD 全绿），停合并部署 gate。基线 master `17637355`（#1068 合并后）。
> 验证：新测 3 例 RED→GREEN；agent 全目录 195 文件 / 1551 例全绿零回归；
> 目标文件 `vue-tsc` 零类型错误；`verify-spec-figures` 0 错误。
> 关联：#1068「刷新字段级补全」的**上游缺口**——#1068 只补「已有 question part 的 intent/plan 字段」，
> 本规格处理的是「刷新后 question part 压根没被建出来」的更上游断点。两者不重叠。

## 1. 现象（生产实测，可稳定复现）

真实 UI 会话（`cmxbdgqrm00c5o301n6ragy7s`）：冻结确认卡出现后**立即刷新**，
服务端 state 仍报告活门（`pendingInterruption=YES`、`interruption.status=pending`、
`expiresAt` 尚余约 119s），但前端 **20s 内不渲染 `.ask-question` 卡**（`cards=0`），
侧栏只显示「方案 · 已超时」终态小结。刷新前 DOM 有卡（`badge=这是剧本冻结`）。

证据文件：`/tmp/ui-precise-e2e.log`（精确时序探针）、`/tmp/diag-history.cjs`（历史落库探针）。

## 2. 根因（systematic-debugging Phase 1；非症状修复）

### 2.1 决定性证据——时间戳对齐

| 事件 | UTC 时刻 | 来源 |
|---|---|---|
| 用户发言落库 | 04:59:40.397Z | `diag-history.cjs` |
| **精确刷新时刻** | **04:59:43.873**（`now=1796533183873`） | `ui-precise-e2e.log` `STATE_AT_RELOAD` |
| 门过期时刻 | 05:01:42.696（`expiresAt=1796533302696`） | 服务端 state |
| **assistant 消息落库** | **05:01:45.507Z** | `diag-history.cjs` |

刷新发生在 `expiresAt` 之前 119s ⇒ 服务端门是 **live pending**（日志 `intStatus=pending`），
但 assistant 消息比刷新晚 **约 2 分钟**才落库。

### 2.2 因果链（数据流追踪）

1. 服务端在 `waiting_user` 期间只把门写入 `PendingInterruption` 表 + 下发 SSE。
   assistant 消息的唯一落库点是 `finalizeTurn`（`agent.service.ts`），在 `agent_end` /
   超时结算时才触发——**waiting 期间 assistant 行不存在**（这是既有设计，非 bug）。
2. 刷新后 `AgentSideRail.loadHistory` 拉 `chat/user/messages`，只拿到 user 行
   （实测 `totalMsgs` 在该时刻 = 1，assistant 行尚未落库）。
3. `agent.loadHistory` → `mapPersistedToMessage`：只有 `metadata.executionEvents` 非空才建
   `timeline`（`agent.ts:1058`）。user 行无事件 ⇒ 无 assistant 带 timeline 的消息。
4. 紧接着 `void reconcileInterruptionFromState()`（`AgentSideRail.vue:1285`）拿到服务端
   权威 summary（live pending）→ `agent.applyInterruptionState(summary)`。
5. `applyInterruptionState` 从尾部找「最后一条 `role==='assistant' && timeline`」作为
   target（`agent.ts:1236-1244`），找不到 ⇒ `if (!target || !target.timeline) return false`
   **直接返回**。
6. `reconcileTimelineInterruption` 的安全网（「state 说有卡但 replay 没建出 ⇒ push 一张」，
   `turnTimeline.ts:1516-1526`）**永远不会被调用**——它被关在 target 门槛之后。
7. 结果：`pendingQuestion`（`agent.ts:252-264`，只扫 assistant timeline）返回 null ⇒
   无卡渲染。直到 120s 后门超时结算、assistant 落库，再刷新才会出现「已超时」终态卡。

**结论**：这是一个**结构性时序缺口**——W1c 恢复链把「服务端权威门事实」和「assistant 落库产物」
绑在同一个 target 上，而两者在 waiting 期间天然不同步。不是 #1068 的字段补全能覆盖的场景。

## 3. 等价物检索（第一原则：吃满上游、不重复造轮子）

| 等价物候选 | 取证结论 | 采用? | 理由 |
|---|---|---|---|
| #1068 字段级补全（已上线） | `reconcileTimelineInterruption` 的 `['intent','plan']` 补全只作用于**已存在**的 question part | 否 | 前提是 part 已建；本次 part 压根没建，不在其覆盖内 |
| `startAssistantMessage`（store 既有造消息函数） | 造的是 `streaming:true` 空消息、**无 timeline**（`agent.ts:424-440`） | 否 | 无 timeline 承载卡；streaming 语义与恢复态不符 |
| 组件级 `pendingAskUser` ref（历史旧路径） | 已被「单一真相=timeline part」取代，注释明确「不再有并行 ref」（`AgentSideRail.vue:3079`、`agent.ts:248-250`） | 否 | 回退会引入双源，正是历史教训要根治的 |
| 服务端落库 assistant 提前到 waiting 时刻 | `finalizeTurn` 是唯一落库点，牵动积分/画布 digest/多端对账 | 否 | 改动面巨大、风险外溢到全链；不在本 bug 最小修复范围 |
| **在 `applyInterruptionState` 的 `!target` 分支补兜底** | 服务端 summary 已含权威 callId/questions/expiresAt/status；`pendingQuestion` 与 answer 提交只依赖 part 的 callId | **是** | 单点改动、复用既有 reducer、守住单一真相、不造数 |

## 4. 修复契约（单一假设，Phase 3 已验证）

**唯一改动点**：`apps/web/src/stores/agent.ts` 的 `applyInterruptionState`。

行为：
- 当且仅当 **无可用 target（无已落库 assistant timeline）** 且 **summary 是 live pending**
  （`status==='pending' && expiresAt>now`）时：新建一条 `assistant` 消息，挂一个空 `timeline`
  （`createTurnTimeline()`），随后照常调用 `reconcileTimelineInterruption(timeline, summary, now)`
  由 reducer 建出 `pending_answer` question part。
- 终态 summary（answered/expired/aborted）或 `summary===null` 时：
  **不新建消息**（避免造出无意义的终态占位消息，也避免造数）。
- 已存在 target 时：行为完全不变（现有 W1c-1/2/1a 与跨消息单门测试零回归）。

不变量：
1. **单一真相不破**：卡仍只存在于 assistant 消息的 timeline part；`pendingQuestion` 查询侧零改动。
2. **answer 可用**：新建 part 带服务端权威 `callId` + `questions`，
   `sendMessage`（`AgentSideRail.vue:1875-1888`）与确认按钮路由照常可用。
3. **不造数**：question 事实全部来自服务端 `interruption` 摘要（权威源），前端不编造题目/选项。
4. **幂等**：同一 callId 二次调用不重复建卡（`reconcileTimelineInterruption` 的 `existing` 分支 +
   合成消息带确定性 id，见 §5）。
5. **过期不复活**：仅 live pending 建卡；一旦 summary 终态，既有合成消息里的活卡按
   `retireStaleQuestionParts` / reducer 翻终态。

## 5. 已知边界（诚实呈现，不掩盖）

- **合成消息与真实落库消息共存**：合成消息在 waiting 期间位于消息列尾部；门结算后
  `finalizeTurn` 落库真实 assistant 行。下次刷新 `loadHistory` 会同时重建两者
  （合成消息无 id 碰撞、无 `localCreatedAt`，走 kept 保留）。二者携带**同一 callId 的 question part**：
  合成卡与落库卡会是同一门的两种投影。**规约**：合成消息使用确定性 id
  `restore:${callId}`，`applyInterruptionState` 在建卡前先查「是否已有任意消息携带该 callId 的
  question part」，有则只校正不新建——保证同一 live 门全列最多一张可点卡（单门语义）。
  该去重判据必须有测试锁定。
- **不修改服务端**：本修复纯前端；服务端表的活门事实正确，无需改 `PendingInterruptionService`。
- **不动 replay**：`replayTimelineEvents` 行为保持，避免波及历史回放的其他 part 类型。

## 6. 验收判据

### 6.1 单元测试（TDD 红→绿）
- **RED**：`agent.interruptionState.test.ts` 新增——空消息列 + live pending summary ⇒
  `applyInterruptionState` 后 `pendingQuestion?.callId === summary.callId` 且可点。
  当前代码必然 RED（`!target` 早返回）。
- **RED**：终态 summary + 空消息列 ⇒ 不新建消息、无卡（防造终态占位）。
- **RED**：确定性 id + 去重——预置一条带同 callId 活卡的 assistant ⇒ 不新建第二张卡。
- **GREEN**：实现后上述全绿，且既有 7 个 W1c/跨消息用例零回归。
- **门禁**：`vue-tsc -b`（不加 `--noEmit`）+ web 相关 vitest 全绿 + `verify-spec-figures` 0 错误。

### 6.2 生产 UI 复测（合并部署后，需单独授权）
- 测试账号 `17279698698` 真实 UI 会话，冻结卡出现后立即（120s 窗口内）刷新。
- **判据**：刷新后 DOM 重新渲染 `[data-test="script-freeze-badge"]` 与 `.ask-question`，
  且服务端 `interruption.status=pending`（DOM + 服务端双证）。
- 对比判据：不刷新时卡正常；终态后刷新显示「已超时」、无活卡（零回归）。

## 7. 范围外
- 刀2 版本统一：本修复独立，不并入。
- 服务端落库时机改造：`finalizeTurn` 不变。
- #1068 字段补全：已上线，不动。
