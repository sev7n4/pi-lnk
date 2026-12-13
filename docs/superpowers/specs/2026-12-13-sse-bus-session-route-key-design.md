# SSE 总线事件路由键归一（G-4 闭环）设计规格

状态：待实施（2026-12-13）
关联缺陷单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4 **G-4**（旁听/多端看不到交付执行进度）
关联上游：S-17（`#1129` / `8cee1576`）、S-18（`#1130` / `74bdd23e`）

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 缺陷路径：订阅键与 emit 键不等 ⇒ 事件 100% 丢弃 |
| 图 2 | Mermaid flowchart | 总线事件的 emit 键 / 订阅键口径分裂（缺陷事实） |
| 图 3 | Mermaid flowchart | 双键订阅修法（emit 侧零改动） |

## 1. 目标

**G-4 闭环**：当「重跑」把会话切到 pi fork 分支线程后（`threadId ≠ sessionId`），交付执行事务状态（`delivery_execution`）**必须**仍能送达前端 SSE 长连接 ⇒ 旁听端 / 多端 / 重跑后的会话不再「必须手动刷新才看得到修复卡片」。

**并一并归一同根因的其它 5 个总线事件**（同一根因、同一修法，见 §4.3）：`credit_tx` / `turn_settled` / `turn_ack` / `turn_not_submitted`。

## 2. 范围（含明确不做）

### 2.1 本单做

1. **订阅侧双键订阅**：SSE 长连接（`runEventStream`）对总线事件的订阅键从「单一 `sessionKey`」改为「`sessionKey` + api `sessionId` 的去重键集」。
2. **回合内路径同归一**：`streamFromPiRuntime` 内的 `delivery_execution` 订阅同样双键。
3. **接线断言**：控制器 `runEvents` 必须把 api `sessionId` 传给 `runEventStream`（防止将来新增调用点时静默退回缺陷路径）。
4. **规格回写**：把 `delivery-repair-executor-design.md` §12.3.4 的 G-4 条目改写为「已由本单闭环」并指向本规格。

### 2.2 本单不做（明确排除）

- ❌ **不改任何 `emit*` 侧行为**：emit 侧单一键、精确匹配、无回放，全部保持原样（零回归面）。
- ❌ **不改 pi-runtime 帧通道**：`client.streamEvents(sessionKey, ...)` 的 runtime 会话键语义不动。
- ❌ **不改 `user_utterance` 的 emit 键**：它是唯一的 threadId 域事件（emit 用 `threadKey`），订阅侧仍以 `sessionKey` 命中（双键键集自然覆盖）。
- ❌ **不引入总线回放**：进度/结算都是易失瞬时态，回放会与历史 hydration 重复。

## 3. 与既有规格的关系

- **不改** `2026-12-12-delivery-repair-executor-design.md` 的任何**语义**（A2/A2-3 的交回契约、三重上界、白名单口径全部不动），只在 §12.3.4 更新 G-4 的状态行。
- **不改** `2026-12-13-gate-before-tool-only-design.md`（L1 已闭环并生产取证通过）。
- 本单是 **G-4 的收口**，与 S-17/S-18 互补：S-17 把补桥提升到 SSE 长连接（订阅**位置**正确），S-18 修前端旁观模式丢弃（**消费**正确），**本单修的是「路由键不匹配 ⇒ 事件压根没进总线」这一层**——它在前两者之前，若不修，S-17/S-18 在「重跑后的会话」上依然收不到。

## 4. 根因（事实链，逐条可回代码核实）

### 4.1 缺陷路径（G-4 症状，见 图 1）

```mermaid
flowchart TD
    A["前端 SSE 长连接<br/>useAgentObserver.ts:362"] --> B["URL 带 sessionId 与 threadId<br/>两个都是权威来源"]
    B --> C["控制器 runEvents<br/>agent.controller.ts:814"]
    C --> D["订阅键 = threadId 优先<br/>threadId 或 sessionId"]
    D --> E["runEventStream 内<br/>subscribeSessionDeliveryExecution"]
    E --> F["总线精确键匹配<br/>session-event-bus.service.ts:263"]
    G["事务状态变更<br/>delivery-execution.service.ts:90"] --> H["emit 键 = api sessionId"]
    H --> F
    F --> I{"两个键相等？"}
    I -->|"是（默认路径）"| J["事件到达"]
    I -->|"否（重跑后 fork 线程）"| K["事件 100% 丢弃<br/>无回放 无模糊匹配"]
    K --> L["旁听端看不到交回<br/>用户必须手动刷新"]
```

**图 1 · 这张图说明了「为什么帧会消失」**：缺陷不在前端消费层，而在**总线入口**——订阅方挂在 `threadId` 键上，事件挂在 api `sessionId` 键上，总线做的是精确键匹配且不回放 ⇒ 两个键一不等，事件在进入前端之前就已被丢弃。

### 4.2 「两个键会不等」的事实依据（不是理论风险）

| 事实 | 位置 |
|---|---|
| 前端 `agentThreadId` 初值 = `createAgentThreadId(sessionId)` = **sessionId** | `apps/web/src/components/agent/streamRecovery.ts:59-61` |
| 「重跑」把活跃线程切到 **pi fork 分支线程**（newKey），且刷新后**优先恢复**该分支线程 | `streamRecovery.ts:67-71` |
| 后端 ack 返回的 `threadId` 会**覆盖**前端 `agentThreadId` | `apps/web/src/components/agent/AgentSideRail.vue:2106-2107` |
| ⇒ 只要发生过一次重跑，`threadId ≠ sessionId` 即成立，且**持久化**（刷新不恢复相等） | 上述三条合成 |

### 4.3 同根因族：5 个总线事件的键口径分裂（见 图 2）

| 事件 | emit 键 | 位置 | 订阅键（`runEventStream`） | 不等时 |
|---|---|---|---|---|
| `delivery_execution` | api `sessionId` | `delivery-execution.service.ts:90` | `sessionKey` | **丢**（G-4 症状） |
| `credit_tx` | api `sessionId` | `points.service.ts:99` | `sessionKey` | **丢**（计费帧不更新） |
| `turn_settled` | api `sessionId` | `agent.service.ts:4608` | `sessionKey` | **丢**（结算帧不更新） |
| `turn_ack` | api `sessionId` | `agent.service.ts:4568` | `sessionKey` | **丢** |
| `turn_not_submitted` | **两种口径混用**：`baseThreadId`（`agent.service.ts:1604`）/ api `sessionId`（`agent.service.ts:3982`、`:4061`） | — | `sessionKey` | **部分丢** |
| `user_utterance` | `threadKey` | `agent.service.ts:2277` | `sessionKey` | 正常 |

```mermaid
flowchart LR
    subgraph E["emit 侧（各事件各自为政）"]
        E1["delivery_execution<br/>api sessionId"]
        E2["credit_tx / turn_settled / turn_ack<br/>api sessionId"]
        E3["turn_not_submitted<br/>baseThreadId 或 api sessionId"]
        E4["user_utterance<br/>threadKey"]
    end
    subgraph S["订阅侧（runEventStream）"]
        S1["sessionKey = threadId 优先"]
    end
    E1 --> S1
    E2 --> S1
    E3 --> S1
    E4 --> S1
    S1 --> R{"精确匹配<br/>不等即丢"}
```

**图 2 · 这张图说明了「缺陷不是一个点，而是一个键口径族」**：六个总线事件里，emit 侧有三种键口径（api `sessionId` / `baseThreadId` / `threadKey`），而订阅侧只有一种（`sessionKey`）⇒ 单键订阅在任何一个口径不匹配的会话上都会丢事件 ⇒ 必须从订阅侧一次性覆盖，而不是逐事件打补丁。

**⛔ 为什么不能「统一把订阅键改成 api sessionId」**：`turn_not_submitted` 有一路 emit 用 `baseThreadId`（threadId 域）⇒ 单键订阅必然在两路口径中丢一路 ⇒ **必须多键**。

**⛔ 为什么不能「emit 侧双发」**：`delivery-execution.service` 只有 `sessionId`，拿不到 `threadId`（`Session` 模型无 `threadId` 字段；`AgentThread.id` 虽以 `sessionId:` 开头但后端自造线程未必遵循该格式）⇒ 不可行，且会给热路径（每次状态变更/每次计费）增加扇出。

## 5. 修法（见 图 3）

**订阅侧双键订阅，emit 侧零改动。**

1. `runEventStream(sessionKey, opts)` 的 `opts` 增加 `sessionId?: string`（**api sessionId**）。
2. 方法内计算去重键集：`keys = [sessionKey]`，若 `opts.sessionId` 存在且 ≠ `sessionKey` 则追加。
3. 对**每个**总线事件订阅，按 `keys` 逐键订阅（键相同只订一次）。
4. 控制器 `runEvents` 传 `sessionId`（api sessionId，路由层 `sessionId` 是**必填** query 且已过鉴权 ⇒ 恒有值）。
5. 回合内 `streamFromPiRuntime` 的 `delivery_execution` 订阅同样按 `{sessionKey, sessionId}` 双键订阅。

```mermaid
flowchart TD
    A["runEventStream sessionKey=thread-1<br/>opts.sessionId=sess-1"] --> B["去重键集<br/>thread-1, sess-1"]
    B --> C1["subscribe delivery_execution(thread-1)"]
    B --> C2["subscribe delivery_execution(sess-1)"]
    B --> C3["subscribe credit_tx(thread-1)"]
    B --> C4["subscribe credit_tx(sess-1)"]
    D["emit 侧：单一键发出<br/>（不变）"] --> E{"命中哪个键？"}
    E -->|"emit 键 = sess-1"| C2
    E -->|"emit 键 = thread-1"| C1
    C1 --> F["帧到达"]
    C2 --> F
    C3 --> F
    C4 --> F
    G["⭐ emit 侧只有单一键<br/>⇒ 双键订阅不会产生重复帧"]
```

**图 3 · 这张图说明了「为什么双键订阅既不漏也不重」**：订阅侧同时挂在两个键上，任一 emit 口径都能命中；而 emit 侧每个事件只经一个键发出 ⇒ 两个键里至多一个命中 ⇒ 修复漏事件的同时**不引入重复帧**。

**⭐ 无重复帧的证明**：每个事件在 emit 侧只经**一个**键发出 ⇒ 双键键集中至多一个键命中 ⇒ 不存在同一事件被两个订阅重复投递。

**⭐ 零回归面**：`threadId === sessionId` 时键集退化为单键 ⇒ 行为与改前**逐字节一致**。

**⭐ 兼容既有调用点**：`opts.sessionId` 可选 ⇒ 内部探针 `probeRunEventStream`（`agent.service.ts:1910`）等不传即退化为原行为（它们只消费 pi 帧，不消费总线帧）。

## 6. 判据（可验收，逐条对应 §7 改动）

| 编号 | 判据 | 落在哪 |
|---|---|---|
| AC-G4-1 | **行为级**：`runEventStream('thread-1', { sessionId: 'sess-1' })` + `emitDeliveryExecution({ sessionId: 'sess-1' })` ⇒ **帧到达**且 `type==='task_list'`、`status==='needs_user'` | 新增 `agent.service.delivery-execution-route-key.test.ts` |
| AC-G4-2 | **反向口径**：emit 键 = `sessionKey`（threadId 域，如 `turn_not_submitted` 的 `baseThreadId` 口径）⇒ 帧**仍到达**（防「只修一半」） | 同上 |
| AC-G4-3 | **无重复**：同一 emit 事件 ⇒ 帧**恰 1 帧**（不重复） | 同上 |
| AC-G4-4 | **接线断言**：控制器 `runEvents` 调用 `runEventStream` 时**必须**带上 `sessionId`（防将来新增调用点静默退回缺陷路径） | 新增 `agent.controller.delivery-route-key.test.ts` |
| AC-G4-5 | **回合内路径**：`streamFromPiRuntime` 内 `delivery_execution` 订阅键**含** api `sessionId`（源码级断言打在**订阅实参**上，不打在「调用了某函数」上） | 扩展既有 bridge 测试 |
| AC-G4-6 | **既有测试不回归**：S-17 既有 4 条判据全绿（键相等场景） | 既有 `agent.service.delivery-execution-bridge.test.ts` |

**⚠️ 判据纪律**：
- AC-G4-1 必须让 mock pi 客户端**不产生任何帧**（同 S-17）⇒ 唯一可能出现的帧就是总线帧 ⇒ 不会假绿。
- **不得**用「调用了 `subscribeSessionDeliveryExecution`」当判据（import ≠ 调用）；必须断言**帧到达消费者**。
- AC-G4-4 是**接线断言**：打「控制器没把 sessionId 传下去 ⇒ 判据红」。

**变异自检**（证明判据咬得住）：
| 变异 | 期望变红 |
|---|---|
| 把 `keys` 退回单键 `[sessionKey]` | AC-G4-1 红 |
| 把控制器传的 `sessionId` 去掉 | AC-G4-1 红 + AC-G4-4 红 |
| 把 `keys` 改成 `[sessionId]`（丢掉 threadId 域） | AC-G4-2 红 |
| 在 emit 侧改成双发（同键两次） | AC-G4-3 红 |

## 7. 文件级改动清单

| 文件 | 改动 |
|---|---|
| `apps/server/src/agent/agent.service.ts` | ① `runEventStream` 的 `opts` 增加 `sessionId?: string`；② 六个总线订阅改为按去重键集逐键订阅；③ `streamFromPiRuntime` 内 `delivery_execution` 订阅改双键 |
| `apps/server/src/agent/agent.controller.ts` | `runEvents` 调用 `runEventStream` 时传 `sessionId` |
| `apps/server/src/agent/agent.service.delivery-execution-route-key.test.ts` | **新增**：AC-G4-1 / 2 / 3 |
| `apps/server/src/agent/agent.controller.delivery-route-key.test.ts` | **新增**：AC-G4-4 |
| `apps/server/src/agent/agent.service.delivery-execution-bridge.test.ts` | 扩展：AC-G4-5（源码级订阅实参断言） |
| `docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` | §12.3.4 G-4 行改为「已由本规格闭环」 |

**⛔ 不改**：`packages/shared/**`、`apps/web/**`（前端零改动——本单纯服务端路由键归一）。

## 8. 测试策略

- **单测**：新增 2 个测试文件 + 扩展 1 个既有文件（见 §7）。
- **回归**：`apps/server` 全量 vitest（基线 3481 测试 / 310 文件 ⇒ 期望 ≥ 3486 全绿）。
- **变异自检**：按 §6 表逐条变异 ⇒ 目标判据必红 ⇒ 还原后 md5 逐字节一致。
- **生产取证**（合并部署后）：
  1. 取一个**发生过重跑**的会话（`threadId ≠ sessionId`）⇒ 断言 `/runs/events` 连接存在且交回帧到达；
  2. 或用探针直接对比「单键 vs 双键」的帧到达差；
  3. **不得**只用 `threadId === sessionId` 的会话取证（那是恒成立的旧路径 ⇒ 假绿）。

## 9. 风险

| # | 风险 | 缓解 |
|---|---|---|
| R1 | 双键订阅导致重复帧 | emit 侧单一键 ⇒ 至多命中一键；AC-G4-3 断言「恰 1 帧」 |
| R2 | 内部探针等调用点不传 `sessionId` ⇒ 静默退回 | 退化行为 = 改前行为（零回归）；AC-G4-4 只锁**控制器**这一真实前端入口 |
| R3 | 误改 `user_utterance` 的键 ⇒ 插话气泡回归 | 该事件仍以 `sessionKey` 订阅（键集天然含之）；既有 `user_utterance` 测试必须全绿 |
| R4 | 把「键相等」当取证 ⇒ 假绿 | §8 明确要求用 `threadId ≠ sessionId` 的会话取证 |

## 10. 后续包 / 路线图

- **G-1** 素材级重生成（`clip` 替换）通路：既有 `assets/persist-remote` 的 `replaceNodeUrl` 可承载「零付费素材替换」；「付费重生成并接回 `clip[].nodeId`」需独立立项。
- **G-2** 降级执行路径：`degradableSpec` 恒 `undefined` ⇒ 需先定「降级产出方」（计划字段 or 硬编码规则）。
- **G-3** 交回件超时兜底：`awaiting_user` 无限期停留 ⇒ 需定义超时收口语义与时长。
- **L1'** gated 写工具改 `deferred`：上游原生 token 优化路径，影响 54 个工具装配，须独立评估。

## 11. 配图规范自检

- 图号连续：图 1、图 2；每张图有图注且图注说明「这张图说明了什么」；正文引用图号（§4.3 引用图 1、§5 引用图 2）。
- 校验脚本：`pnpm verify-spec-figures`（实施后跑，见 §12）。
