# 新会话首条消息变「待发插话」：根因分析与修复设计

> 2026-11-29 · 生产会话 `cmx1o64uh004jqt01d7q01vti`
> 取证基准：生产 DB 直查 + `lnkpi-api` 日志 + 本地 master 代码逐行核对；上游 `vendor/earendil-works/pi` 源码。
> 本文给出 P0 最小修复（已实施）与 P1–P3 治本方案（待拍板，未实施）。

## 1. 症状与生产取证

用户新建会话后首次输入并发送，UI 出现「待发」气泡 + 停止按钮，形同会话已在 run。

| 证据 | 结果 |
|---|---|
| `GET /api/sessions/<id>` | 会话存在，createdAt/updatedAt 均 10:01:30.377Z |
| Prisma 直查 `agentThread` / `agentMessage` / `agentEvent` / `idempotencyRecord` / `pointTransaction` / `threadLock` | **全部为空数组** |
| `docker logs lnkpi-api`（09:55Z 起） | 无该 session id，无 `POST /api/agent/chat/conversation` 痕迹 |
| 截图 | 对话区空白、「已消耗 ◇0 积分」、底部「待发」气泡与停止按钮 |

⇒ 服务端从未起 run。这是**前端残留的假流式态**，不是服务端在跑。

## 2. 根因分析（分层）

### 2.1 直接触发层：会话切换不清 `isStreaming`

- `apps/web/src/stores/agent.ts`：`isStreaming = ref(false)`，仅 `finishStreaming()` 置 false；`sendMessage()`（`AgentSideRail.vue`）与 `applyTextDelta()`（`useAgentObserver.ts`）置 true。
- `agent.clear()` 清 messages / recovering / turnError / 积分累计，但**不清 isStreaming**。
- `useAgentThread.bootstrapThread()` / `newAgentSession()` 都先 `clearAgent()`（→ `agent.clear()`）；`AgentSideRail.vue` 的 `watch(() => props.sessionId)` 也走 `bootstrapThread()`。
- 时钟：旧会话主流 `sendMessage()` 置 `isStreaming=true` → 用户切到新会话 → `clear()` 抹掉 messages 但留下 true → `send()` / `onKeydown` 看到 `agent.isStreaming` 走 `queueDraftAsPending()` → 首条消息被挂成待发气泡。

**反证排除**：旁观态由 `useAgentObserver.releaseObserverTurn()` 在会话/线程切换时调 `finishStreaming()`；但主流态（observerTurnActive=false）不走该分支，故主线残留成立。DB/日志已排除「服务端真在跑」。

### 2.2 架构层：本地布尔冒充 run 状态权威源

- 上游 pi-agent 的权威是 `AgentLane.activeRun` + `pendingMessages[]`（`agent-lane.ts`），通过 `LaneEvents.run_start/run_end` 广播；`AgentLane.reset()` 在 `activeRun` 非空时**拒绝复位**，SessionManager 还以 `bindSessionId()` 绑定会话，防止一个 lane 跨会话串台。
- pi-lnk 服务端已有同形态：`AgentService` 的 `threadLocks` / `runStates` / `sessionRunState`，`GET /api/agent/threads/:threadId/state` 暴露 `status/lastGSeq/pendingInterruption`，`POST /api/agent/runs/cancel` 提供权威中止，`postSteerFollowup`/`postCancelQueued` 提供队列语义。
- 前端却把「是否在跑」建模成一个由多处写入的本地布尔 `isStreaming`，它的生命周期挂在 `sendMessage()` 的 `finally` 上；用户切会话时这个 `finally` 属于旧会话，新会话没有复位义务。 dispersal 的写者还包括 observer 的 `applyTextDelta`、turn_suspended 分支，但只有部分写者有对应的复位路径。

### 2.3 同族缺口（本轮未修，列入 P1/P2）

`AgentSideRail.vue` 的 `watch(() => props.sessionId)` 复位了 `runCancelled` / `threadRunState` / `cancelledPresentation` 等，却未复位 `mainTurnSuspended` / `mainTurnInterrupted` / `queuedSlots`。旧会话若在这三项非零时切换，仍会出现挂起占位、错误兜底文案或上一会话的待发气泡串台。

另一个风险：旧会话的主流 `sendMessage()` 在切会话后仍可能继续向新 store 投递事件（`handleEvent` 无 sessionId 守卫），上游 `LaneEvents.run_end` 语义在本地没有对应的「旧 run 事件不得落到新会话」闸门。

## 3. 第一原则：等价物检索结论表

| 拟新增物 | 等价物检索结论 | 处置 |
|---|---|---|
| 「流式标记复位」 | 已有 `agent.finishStreaming()` / `clear()` / `useAgentObserver.releaseObserverTurn()`；缺的是 `clear()` 里对 `isStreaming` 的一次调用 | **接线，不新增字段** |
| run 状态权威源 | 上游 `AgentLane.activeRun` + `LaneEvents`；服务端 `getThreadResumeState` + `runStates` + `ThreadLock` 已存在 | **不改前端造新状态**，P1 改为消费既有端点 |
| 忙碌时新消息入队 | 上游 `AgentLane.pendingMessages[]` / `steer()` / `followUp()`；服务端 `postSteerFollowup` / `postCancelQueued`；前端 `useAgentQueue` | **复用既有通道**，不新建队列 |
| 会话级重置 | 上游 `AgentLane.reset(reason)` 带 activeRun 守卫、`SessionManager.bindSessionId()`；服务端 `runs/cancel` | **复用既有语义**，P2 加「切换即 abort 或隔离」守卫 |
| 积分/交易累计 | 既有 `creditTxSpend` / `seenTxIds` 在 `clear()` 中按「会话重置、幂等集保留」处理 | 保持原样，不扩大改动 |

## 4. 行业实践对照

| 实践 | 本案对应 | 采纳 |
|---|---|---|
| **Single source of truth**：run 状态属于服务端 lane，UI 只做投影（Codex CLI / Claude Code 的 busy 态来自运行时而非输入框） | 本地 `isStreaming` 多处写、无权威对账 | P1：以 `getThreadResumeState` + `LaneEvents` 为权威，本地布尔降级为 optimistic echo |
| **显式生命周期**：外部取消/切会话走 `reset(reason)` 且 activeRun 非空时拒绝或先 abort（上游 pi-agent） | `clear()` 只清数据不清状态 | P2：会话切换定义 reset 契约，未收束 run 必须先 cancel 或按 sessionId 隔离事件 |
| **意图与执行分离**：steer / followUp / cancel 是三种显式意图（上游 steer.ts / follow-up.ts；WorkBuddy 的「待发」交互） | 本仓已抄到 UI，但缺生命周期 | P0 修误判；P3 补意图-state 机可见性 |
| **状态机而非布尔**：turn 有 idle/running/suspended/interrupted/queued 多态 | 本仓用 `isStreaming` 单布尔 + 多个平级 ref 补丁 | P2 收敛为单一判别式，消除 `mainTurnSuspended` 等旁路 |

## 5. 修复设计

### 5.1 P0 最小修复（本轮已实施）

**D1**：`apps/web/src/stores/agent.ts` 的 `clear()` 增加 `isStreaming.value = false`，并把 `clear()` 的语义明确为「清空会话数据 + 会话级瞬时态」。

安全性论证：`clear()` 的调用者中，`bootstrapThread` / `newAgentSession` 正是要复位的目标；`reconcileOnVisible()` 与 `onSnapshotResync` 已有 `if (agent.isStreaming) return` 守卫，流式期间不会调用 `loadHistory()` → `clear()`，因此不会误清真流式。

**验收**：新增 `agent.clear.test.ts` 先 RED（残留 true 未清）后 GREEN；agent store 既有 38 个用例全绿；`vue-tsc -b` 通过。

### 5.2 P1 治本（待拍板，未实施）：run 状态以服务端为权威

- 前端以 `GET /api/agent/threads/:threadId/state` 的 `status` / `lastGSeq` 与 SSE `LaneEvents` 为权威；`isStreaming` 仅作为请求在途的 optimistic echo，并在 `turn_end`/`run_cancelled`/会话切换时由权威事件对账。
- 不要在前端新造 `runState` 字段——消费既有端点与事件。

### 5.3 P2 会话切换契约（待拍板）

- 把 `AgentSideRail.vue` sessionId watcher 里的零散复位收敛为 `resetForSession()`：连同 `mainTurnSuspended` / `mainTurnInterrupted` / `queuedSlots` / `isStreaming` 一次性复位。
- 旧 run 未收束时，按上游 `AgentLane.reset()` 语义二选一：先 `POST /api/agent/runs/cancel`，或保持旧 lane 绑定旧 sessionId 并在 `handleEvent` 加 sessionId/threadId 守卫，禁止旧 run 事件落到新会话。
- 不新建字段或端点；复用 `runs/cancel` 与既有 threadId 绑定。

### 5.4 P3 意图可见性（待拍板）

- 待发队列已有 `useAgentQueue` 四态；补「本会话无 run 时禁止出现待发气泡」的断言，避免同类误判复发（UI 层 gate 与 store 层复位双保险）。

## 6. 风险与边界

- 本轮只改 store 的 `clear()`；不改服务端、不改生产、不部署。
- P0 治「误判」，不治「旧 run 跨会话投递」——后者需 P2 单独验证与实施。
- 若后续发现服务端 `getThreadResumeState` 在某种 race 下返回滞后状态，P1 需加事件账本对账（`getThreadEvents`），仍不新造字段。
