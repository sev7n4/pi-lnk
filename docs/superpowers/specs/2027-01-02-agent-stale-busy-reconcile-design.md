# Agent Stale-Busy 发送入口对账接管 设计规格

状态：待评审（2027-01-02，源于 s3 全新用户会话复测的 D11 遗留缺陷）
前置：`2026-11-01-red-car-duplicate-generation-design.md`（verify-before-fail 断流对账，已上线）、`2027-01-02-thread-state-replay-window-design.md`（#1245，服务端回合终态修复，已上线）
分支约定：实现走 feature 分支 + PR + squash merge。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；本文档无需视觉稿（无空间/比例诉求）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 发送入口 stale busy 对账接管决策树 | §5 | 实现分流与判据映射的自检锚点 |

## 1. 目标

1. 消除 D11 用户可见危害：回合 error / SSE 断流后前端残留「生成中」时，用户再发消息**不再被 `queueDraftAsPending` 静默吞进本地队列**（s3 CDP Network 抓包实证：零网络请求、零提示），而是经服务端权威对账后直接发送。
2. 对账**只复用既有双源裁决端点**（`GET /api/agent/chat/reconcile`），零新端点、零新字段、零新判定口径。
3. 服务端真活跃（outcome=`active`）与探针失败（返回 null）时行为**与今天逐字节等价**（挂队列 / 停止语义不变）——修复只作用于「前端 busy 已被服务端证伪」这一形态。

## 2. 范围（含明确不做）

**做**：`apps/web` 发送入口（`send()` / `onComposerSubmit()`）在 `agentBusy` 分支最前插入对账接管；新增纯函数判定模块 `staleBusyTurn.ts`；配套单元测试与静态接线测试。

**不做**：
- **轮询 watchdog**（每 N 秒探测 busy 是否失真）：探针频率与误判面大，发送入口对账已消除「点了没反应」这一用户可见危害，残留 busy 的视觉自愈交给既有重连/旁听流收口。
- **队列内容回灌输入框分支**：接管成功后直接落正常发送路径，草稿从未入队，无内容可回灌；探针失败时维持挂队列（队列气泡自带「取回内容」挽回入口，本就不静默）。
- **改 `useAgentQueue` / `queueDelivery` 语义**：挂队列簇（steer/followUp）是活跃回合的合法通道，本缺陷不在它。
- **服务端改动**：#1245 已修服务端回合终态；本包纯前端。

## 3. 与既有规格的关系

- 继承 `2026-11-01-red-car-*` 的 **verify-before-fail** 裁决：主流断开 ≠ 生成失败，终态判定来源 = 服务端。本包把同一裁决前移到**发送入口**：用户动作触发对账，而不是只在断流收尾时对账一次。
- 继承 `2026-10-20` 插话链路裁决（steer/followUp 用户二选一）：活跃回合内挂队列语义**原样保留**（J3/J4 判据）。
- 与 #1245 互补：#1245 保证服务端线程状态正确收敛；本包保证**前端 busy 与服务端真相失联**时不吞用户消息。

## 4. 规范与判据（第一原则执行记录）

**等价物检索结论表**（全部「接线复用」，零新建）：

| 需求 | 等价物（已存在） | 结论 |
|---|---|---|
| 服务端权威对账 | `fetchRuntimeReconcile`（`apps/web/src/components/agent/streamRecovery.ts:206`，outcome=`active/settled/missing` 双源裁决：IdempotencyRecord 30min 近窗 + runEventStream 5s 流探测） | 直接复用；`null`（端点异常）按「无法证伪」保守处理 |
| 残留 busy 清场序列 | `reconnectStream()`（AgentSideRail.vue）既有：`finishStreaming` / `agentStream.reset` / `reconcileLatestAssistant` / `emit('turnComplete')` | 清场动作按同序列接线 |
| busy 判定 | `agentBusy = agent.isStreaming \|\| activeRunScope !== null`（AgentSideRail.vue:349） | 只消费不修改 |
| 判定纯函数先例 | `shouldPollRuntimeHealth` / `parseQueueDelivery`（streamRecovery.ts / queueDelivery.ts） | 新增同风格纯函数 `isStaleBusyTurn` |

**缺陷形态实证**（s3，2027-01-02）：`POST /api/agent/chat/conversation` 零网络请求（CDP Network 抓包）、服务端无 DB 记录、无 api 日志、无 runtime transcript，而 UI 停留「生成中」——消息被 `send()` 的 `agentBusy` 分支送进本地队列，无任何提示。

**判定判据**：
- 前端 busy 而服务端 `outcome ∈ {settled, missing}` ⇒ busy 是残留态，必须接管；
- `outcome = 'active'`（IdempotencyRecord processing 短路或流探测见增量）⇒ 真活跃，挂队列语义不变；
- 探针 `null`（网络/端点异常）⇒ 无法证伪 ⇒ 保守挂队列（行为不劣于今天，不引入「对账挂了连消息都发不出」的新故障面）。

## 5. 架构与契约

见图 1。新增模块只有一个纯函数；组件内新增一个接线函数 `resolveStaleBusyTurn()`，两个发送入口共用（回车与按钮不分叉）。

```mermaid
flowchart TD
    A["用户提交消息 send / onComposerSubmit"] --> B{"agentBusy？"}
    B -->|否| H["正常发送路径"]
    B -->|是| C["resolveStaleBusyTurn 对账"]
    C --> D{"threadId 缺失或 probe 为 null"}
    D -->|是| E["不接管 · 挂 queueDraftAsPending"]
    E --> F{"outcome === 'empty'？"}
    F -->|否| G["保持队列语义 · 结束"]
    F -->|是| I["cancelActiveStream · 结束"]
    D -->|否| J{"rt.outcome === 'active'？"}
    J -->|是| E
    J -->|否| K["清残留 busy · 补权威历史 · 提示"]
    K --> H
```

**图 1 · 发送入口的 stale busy 对账接管决策树**：只有「服务端权威证伪 busy」才偏离既有挂队列语义；探针失败与真活跃两个出口都与修复前逐字节等价。

**契约细节**：

- `staleBusyTurn.ts`（新文件，`apps/web/src/components/agent/`）：
  - `isStaleBusyTurn(rt: RuntimeReconcileResult | null): boolean` —— `rt !== null && rt.outcome !== 'active'`；
  - `STALE_BUSY_TAKEOVER_HINT = '后台回合已结束，正在直接发送你的消息'`（接管成功的一次性提示文案）。
- `resolveStaleBusyTurn(): Promise<boolean>`（AgentSideRail.vue 内，两入口唯一调用点）：
  1. `!agentBusy.value || !agentThreadId.value` ⇒ `false`（零开销直通）；
  2. `fetchRuntimeReconcile(agentThreadId.value, lastMainSeq.value)`；
  3. `!isStaleBusyTurn(rt)` ⇒ `false`；
  4. 接管：`streamAbortController?.abort()` → `agentStream.stop()` + `agentStream.reset()` → `agent.finishStreaming()` → `observer.releaseObserverTurn()` → `activeRunScope.value = null` → `streamBrokenUnexpectedly.value = false` → `await reconcileLatestAssistant()`（断连期权威历史补齐）→ `emit('turnComplete')` → `ElMessage.info(STALE_BUSY_TAKEOVER_HINT)` → `true`。
- `send()`：`agentBusy` 分支改为 `if (!(await resolveStaleBusyTurn())) { …既有挂队列/停止语义… }`；接管后落入下方正常发送路径（草稿随消息直发）。
- `onComposerSubmit()`：同口径接管；接管后 `await send()`。

**误接管风险评估**：`outcome='missing'` 要求 IdempotencyRecord 近窗 30min 无 processing/completed **且** 5s 流探测无增量——真活跃回合必有 processing 幂等行（请求落库先于生成），误接管面收敛为「幂等行丢失 + 流探测静默」双重异常同时发生，可接受。

## 6. 打样/主场景规格

复现脚本（手工验收，headless Chrome + CDP，非入库测试）：
1. 会话发起回合 → 断开 runtime（或断网触发 SSE 断流）→ UI 停留「生成中」；
2. 输入「继续」回车：修复前 = 零网络请求 + 无提示（气泡出现待选 chip）；修复后 = `GET /chat/reconcile` 发出 + 服务端判 missing/settled + 消息直接经 `conversation` 发出 + toast 提示；
3. 服务端真活跃时回车：仍挂待选 chip，无 reconcile 之外的额外请求（processing 短路，毫秒级）。

## 7. 数据与状态变更

无（零新字段、零存储、零端点）。

## 8. 纯函数与算法（含单测要求）

`isStaleBusyTurn`：真值表四出口（null ⇒ false；active ⇒ false；settled ⇒ true；missing ⇒ true）。单测覆盖全部四出口 + 变异自检（恒 `false` 变体 ⇒ settled/missing 用例红）。

## 9. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `apps/web/src/components/agent/staleBusyTurn.ts` | 新增：纯函数 + 提示文案常量 |
| `apps/web/src/components/agent/staleBusyTurn.test.ts` | 新增：真值表单元测试（TDD 先写先红） |
| `apps/web/src/components/agent/AgentSideRail.vue` | `send()` / `onComposerSubmit()` 插入 `resolveStaleBusyTurn()`；新增该接线函数 |
| `apps/web/src/components/agent/AgentSideRail.staleBusyReconcile.test.ts` | 新增：静态接线契约测试 |

## 10. 测试策略与验收标准

| 判据 | 内容 | 测试落点 |
|---|---|---|
| J1 | `send()` 的 `agentBusy` 分支：`resolveStaleBusyTurn` 调用先于 `queueDraftAsPending` | 静态接线测试（requireFnBody 顺序断言） |
| J2 | `onComposerSubmit()` 同口径复用同一接线函数，回车与按钮不分叉 | 静态接线测试 |
| J3 | 探针 `null` / `active` ⇒ 不接管（真值表 + 接线函数早退顺序） | 单元测试 + 静态测试（`isStaleBusyTurn` 先于清场动作） |
| J4 | stale ⇒ 清场序列完整（finishStreaming/reset/releaseObserverTurn/activeRunScope 置空/reconcileLatestAssistant） | 静态接线测试（`resolveStaleBusyTurn` 函数体逐项断言） |
| J5 | 既有插话契约零回归：`queueDraftAsPending` 仍先于 `cancelActiveStream`、`'empty'` 判别保持 | 既有 `composerSteerButton.test.ts` 全绿 |
| J6 | 类型面：`tsc --noEmit`（web）零错误 | 提交前必跑 |

变异自检：①删掉 `send()` 内 `resolveStaleBusyTurn` 调用 ⇒ J1 红；②`resolveStaleBusyTurn` 函数体删 `finishStreaming` ⇒ J4 红；③`isStaleBusyTurn` 改恒 false ⇒ 单元红。三条均须实跑留证。

## 11. 风险

- **误接管**（双源同时失效时把真活跃判成 stale）：后果 = 新消息直发与活跃回合并发——与服务端 steer 通道语义兼容（并发消息按 lane 规则处理），非数据损坏面。
- **探针延迟**：stale 场景下 probe 最长 5s（流探测超时）才落接管，用户感知为「回车后稍顿一下再发送」；active 短路毫秒级。可接受。
- **`emit('turnComplete')` 触发画布回拉**：与重连路径同款行为，权威历史已在 reconcileLatestAssistant 补齐，无双拉。

## 12. 后续包 / 路线图

- 残留 busy 的**视觉**自愈（不依赖用户发消息）：观察本包上线后的实际发生频率再决定是否立项 watchdog（本包 §2 明确不做）。
- 队列气泡在会话刷新后的持久化（现刷新即丢）：独立既有事项，不在本包。

## 13. 配图规范自检

`pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-02-agent-stale-busy-reconcile-design.md`：✓ 通过（0 错误 0 警告，2027-01-02 实跑）。

## 附录 A · 生产复测发现的继承缺陷（2027-01-02 修复于 fix/reconcile-auth-header）

#1249 合并部署后，生产 CDP 判别试验（trial7，fetch 包装取证）显示：stale-busy 形态下发送时
接管判定 `$h`（`fetchRuntimeReconcile`）收到 **401 Unauthorized** ⇒ 恒 `null` ⇒ 按真值表
保守不接管 ⇒ 消息仍静默入队。**#1249 的接线与真值表在生产零缺陷，但依赖的对账通道死了**：

- 根因：`fetchRuntimeReconcile` 的 `fetch` 不带任何 `headers`，而 `GET /api/agent/chat/reconcile`
  需要鉴权（无头请求宿主直测 401）；该缺陷先于 #1249 存在（reconnect 对账同样受害），
  #1249 的单元/静态判据全部基于「probe 结果」打桩，未覆盖「probe 自身的传输面」——
  判据打在结果层而非传输层的假绿变体（复测验证的价值实证）。
- 修法：`fetchRuntimeReconcile` 增加可注入 `getToken` 读取器（默认读 localStorage token，
  与 `authHeaders` 同源口径），携带 `Authorization: Bearer`；token 缺失 ⇒ 不带头 ⇒ 401 ⇒
  null ⇒ 保守不接管（行为不劣于修复前）。
- 判据：`streamRecovery.test.ts` 新增 2 例（带头 / 无 token 不带头），变异自检
  「删 headers 接线 ⇒ 目标用例红、还原复绿」实跑留证。

## 附录 B · 生产复测发现的接管路径阻塞（2027-01-02 修复于 fix/stale-busy-takeover-fast-send）

#1254 部署后 trial8 终判：stale-busy 形态下接管判定链路**已打通**（`$h` 200 / outcome=missing
⇒ 清场序列执行 ⇒ busy 解除），但接管后的权威历史补齐沿用了 `reconcileLatestAssistant()`
默认形态 —— 36 轮询 × 5s ≈ **3 分钟**：`resolveStaleBusyTurn` 在返回前被轮询阻塞 ⇒
用户消息迟迟不发（后核台页 timer 节流下更甚）。与 D11 要消灭的「静默不发」同族。

- 修法：接管路径改 `await reconcileLatestAssistant(0)` —— 只做首次权威拉取（补半截气泡、
  校正 ask_user 卡），**轮询等待是 D7「继续」路径的语义**（等新回复落库），接管路径的
  发送必须立即返回。
- 判据：`AgentSideRail.staleBusyReconcile.test.ts` J3+J4 升级断言
  `reconcileLatestAssistant(0)`（先红后绿；变异回退默认形态 ⇒ 1 红、还原复绿，实跑留证）。
