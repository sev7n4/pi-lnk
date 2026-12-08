# 缺口 B 规格：回合外投影（arm → notify → project）的失败可观测性与兜底

> **状态**：规格（待实施）　**立项日期**：2026-12-08　**关联**：§17.6 缺口 B（`docs/ops/2026-12-08-drama-ux-probe-wave3.md`）
> **一句话目标**：让「回合外简报因投影失败而丢失」这件事**可观测**，并给 arm 失败后的退化路径补一条**不依赖 `agent_start` 已被看到**的兜底。

---

## 1. 背景：为什么这是真实缺口（且与缺口 A 性质不同）

§17.6 记录的缺口 B 原文：

> **缺口 B（落库时序，真实）**：`armOutOfTurnProjection`（`agent.service.ts:506`）在
> **notify 之前**预挂订阅（等 SSE open ≤3s），`projectOutOfTurnRuns` 在
> **delivered 之后**记账。两者之间若发生异常（arm 失败 / 订阅被 TTL 回收 /
> runtime 在 notify 与记账之间重启），该轮简报就**既不实时推送、也不落库**。
> 生产有 `245` 条 `outOfTurn` 行说明**主路径正常**，但该时序窗口的失败无兜底、
> 无指标（无 `out_of_turn_projection` 失败计数）⇒ 属**信号缺口 + 窄窗口风险**。

### 1.1 与缺口 A 的本质区别（决定本规格的形态）

| 维度 | 缺口 A（已实施，PR #1088） | 缺口 B（本规格） |
|---|---|---|
| 性质 | **压根没埋点**（功能缺失） | **已被显式设计过的机制**的已知窗口无兜底 |
| 前人工作 | 无 | 三阶段投影（arm → notify → project）**已完整实现**，带 fail-soft、唯一索引防重、TTL 回收、因果围栏 |
| 主路径状态 | — | **生产 245 条 `outOfTurn` 落库行 ⇒ 主路径正常** |
| 缺什么 | 信号 | 信号 **+** 兜底 |
| 风险 | 零（只加计数） | **中**（要动生产落库时序） |

⇒ **本规格不能照抄缺口 A 的「纯补埋点」形态**：缺口 A 可以做到零行为变更，
缺口 B 必须动行为（补兜底路径），因此验收要求更严（见 §6）。

---

## 2. 机制取证（全部回代码核实，非推断）

### 2.1 三阶段流程

```
reaper 扫描 → 命中终态记录
   │
   ├─ onBeforeNotify(threadId)  ──► armOutOfTurnProjection()   【阶段一：预挂订阅】
   │     · prisma 归属查询（thread → session → userId）
   │     · client.streamEvents(live:true, retryOnMissing:true) 挂订阅
   │     · 等 SSE open（≤ OUT_OF_TURN_OPEN_TIMEOUT_MS = 3s）
   │     · 成功后存入 outOfTurnArmed（含 acceptor/clock/armedAt）
   │     · 武装 TTL：OUT_OF_TURN_ARM_TTL_MS = 10s（notify 一直不来 ⇒ 到点退订防悬挂）
   │
   ├─ notify-generation → runtime 侧 drain 开出简报轮（agent_start 同步发出）
   │     · markNotified(..., 'delivered' | 'suppressed:*')
   │
   └─ onDelivered(threadId)  ──► projectOutOfTurnRuns()      【阶段二：记账】
         · 优先消费 outOfTurnArmed 的 armed 上下文（acceptor 已累积）
         · 未 armed ⇒ 现场挂订阅兜底（**不等待 open**）
         · 收束条件：30s 无事件（QUIET_MS）或 5min 上限（CAP_MS）
         · 落库：finalizeTurn(...) → agentMessage，metadata.outOfTurn = true
```

### 2.2 关键常量（`agent.service.ts:469-477`）

| 常量 | 值 | 含义 |
|---|---|---|
| `OUT_OF_TURN_QUIET_MS` | 30_000 | 收摊静默窗口 |
| `OUT_OF_TURN_CAP_MS` | 300_000 | 订阅总上限 |
| `OUT_OF_TURN_OPEN_TIMEOUT_MS` | 3_000 | arm 等 SSE open 的上限 |
| `OUT_OF_TURN_ARM_TTL_MS` | 10_000 | armed 上下文自愈 TTL |

### 2.3 丢失窗口的精确位置（缺口 B 的机制核心）

**窗口 ①：arm 失败/超时 → project 走「现场挂订阅兜底」分支，该分支不等待 SSE open。**

`agent.service.ts:613-661`（`projectOutOfTurnRuns`）：

```ts
if (!armed) {
  // …现场挂订阅（live:true）… **不等待 open**，行为同旧单段式
  unsubscribe = client.streamEvents(threadKey, (event) => { … }, …, { live: true, retryOnMissing: true })
}
```

而 `live: true` ⇒ runtime 侧 `from=now` ⇒ **只收未来事件，不重放缓冲**
（`services/pi-runtime/src/app.ts:44`："`from=now` → **live**：只收未来事件，不重放缓冲"）。

⇒ 若 arm 已失败（3s 内 SSE 未 open）或 armed 已被 10s TTL 回收，
则在 project 挂订阅的时刻，简报轮的 `agent_start` **可能已经发出**（runtime 在
notify handler 内**同步** drain 开轮，见 `agent.service.ts:491-494` 的生产实证注释）
⇒ `acceptor` 永远见不到 `agent_start` ⇒ **因果围栏静默丢弃整轮**。

**窗口 ②：因果围栏的丢弃是零信号的。**

`agent.service.ts:323-324`（`createOutOfTurnRunAcceptor`）：

```ts
if (ui.type === 'done' || ui.type === 'error') {
  bucket.done = true
  buckets.delete(runId)
  if (!bucket.sawStart) return null   // ← 静默丢弃：不落库、不推送、**无任何日志/指标**
  return { runId, assistantText: bucket.text, canvasActions: bucket.canvasActions }
}
```

⇒ 「这轮简报因为没见到 `agent_start` 而被丢弃」在生产上**完全不可见**。

### 2.4 现有 9 个降级/失败点（全部只有日志、零指标）

`grep -n "out_of_turn_projection" apps/server/src/agent/agent.service.ts` 实测：

| 行 | 降级点 | 现有信号 |
|---|---|---|
| 520 | `arm skipped (thread not found)` | warn |
| 557 | `arm timeout`（3s 内 SSE 未 open） | warn |
| 576 | `arm expired`（10s TTL 回收） | log |
| 584 | `arm failed`（异常） | warn |
| 634 | `project skipped (thread not found)` | warn |
| 672 | `project failed`（异常） | warn |
| 700 | `out_of_turn_turn_persisted`（成功落库） | log |
| 711 | `canvas_digest out_of_turn_repair failed` | warn |
| （`acceptor` 因果围栏丢弃） | **无任何输出** | ⭐ **完全静默** |

⇒ **线上无法回答**：「回合外简报到底丢没丢、丢了多少、丢在哪一步」。

### 2.5 ⚠️ 实施前勘误（2026-12-08 回代码逐行核实，规格原文保留供复盘）

> 纪律（§17.7 第 5 条）：**判据失真要留档，不能静默改写**。
> 本节显式订正 §2.3 / §4.2 的两处**定位错误**，原文不改。

#### 勘误 ①：`sawStart` 恒为 `true` ⇒ §2.3 标注的丢弃点是**不可达死代码**

§2.3 原文把「因果围栏静默丢弃整轮」定位在 `agent.service.ts:323`：

```ts
if (!bucket.sawStart) return null   // ← 规格原标注点
```

**逐行核实（`grep -rn "buckets.set" apps/server/src/` ⇒ 全仓仅 1 处）**：

```
agent.service.ts:303:  buckets.set(runId, { text: '', canvasActions: [], sawStart: true, done: false })
```

⇒ `buckets` **只在 `event.type === 'agent_start'` 分支被 set**，且 `sawStart` 字面量恒为 `true`
⇒ **任何能进到 323 行的 bucket 必然 `sawStart === true`** ⇒ `!bucket.sawStart` **恒为 false**
⇒ **该分支永不执行**。

**真实丢弃点在 306–307 行的早退**（`bucket` 不存在 ⇒ 整个 run 被丢弃）：

```ts
const bucket = buckets.get(runId)
if (!bucket || bucket.done) return null   // ← 真实丢弃点（半路接入的 run 在此被静默丢弃）
```

⇒ ⚠️ **若照 §4.2 原表在 323 行埋点，`accept.dropped_no_agent_start` 将恒为 0** ⇒
生产取证会得出「窗口 ① 从未发生 ⇒ B-2 无需立项」的**假阴性结论**。
这正是 §17.7 第 1 条纪律（「判据必须先证明它量的是你要量的那个量」）的复现：
**尺子挂在死代码上 ⇒ 量的是「不存在的丢弃」，恒为 0。**

#### 勘误 ②：丢弃的**判定口径**必须锚在「run 收束时」，不是「事件到达时」

`!bucket` 早退对**该 run 的每一个事件**都成立（text_delta / tool 事件 / agent_end…）。
若在早退处直接计数 ⇒ 一个丢掉的 run 会被计 **N 次**（N=它的事件数）⇒ **计数不是「丢了几轮」**。

⇒ **口径定为「run 收束且未见 `agent_start` ⇒ 记 1 次丢弃」**：
在 `feed()` 里追踪「本 run 已见过 `agent_start`」；当 run 到达收束事件
（`ui.type === 'done' | 'error'`）时，若该 run 未见过 `agent_start` ⇒ 计 1 次 `dropped_no_agent_start`。

实现上需把「收束判定」从 bucket 存在性判断中**解耦**（否则半路接入的 run 根本走不到收束分支）。
见 §4.2 的修订版埋点表。

#### 勘误 ③：规格 §2.4 的「9 个降级点」漏了 3 个**真实早退点**

`armOutOfTurnProjection` 的**两个守卫早退**（非降级、但会让「arm 次数」口径不自洽）：

| 位置 | 早退 | 语义 |
|---|---|---|
| `agent.service.ts:512` | `outOfTurnProjecting.has(threadKey)` | 在飞投影已覆盖本线程 ⇒ **不重复武装**（正常去重） |
| `agent.service.ts:513` | `outOfTurnArmed.has(threadKey)` | 同轮多条记录接连 notify ⇒ **已武装**（正常去重） |

`projectOutOfTurnRuns` 的**在飞早退**：`agent.service.ts:613`（同 thread 不开第二条订阅）。

⇒ 这三处**必须单独计数**，否则「`arm` 各 outcome 之和 = 总 arm 次数」（§6.3 口径自洽判据）
**不成立**（早退次数会被漏掉 ⇒ 和 ≠ 总数）。

#### 勘误 ④：`accept.snapshot` 的埋点位置有两处，规格只列了一处

`acceptor.feed()` 返回快照的路径只有一条（`agent.service.ts:324`），但**调用方有两处**：
- `armOutOfTurnProjection` 的订阅回调（armed 窗口内抢先收束）
- `projectOutOfTurnRuns` 的兜底订阅回调

⇒ `accept.snapshot` 天然覆盖两条路径（同一个 acceptor 实例被两条路径共用时也只计一次）
⇒ 规格 §4.2 的「`agent.service.ts:324` ⇒ `incrAccept('snapshot')`」**成立**，无需修订，
但**验收判据须覆盖「armed 窗口内抢先收束」这条路径**（既有测试 `armed 期间简报轮抢先收束也照常落库` 已是该场景）。

#### 勘误 ⑤：⚠️ `accept.*` 的口径边界——订阅流**含主流 run 事件**（防误读）

核实：`arm`/`project` 的订阅是 `client.streamEvents(threadKey, …)` ⇒ 订阅的是
**整个 session 的 SSE 流**（runtime 端点 `/sessions/:id/events` **不按 run/thread 过滤**）
⇒ 流内**同时包含主流 run（用户 turn）的事件**与回合外简报轮的事件。

⇒ `accept.dropped_no_agent_start` 的**准确含义**是：
> 「**在该订阅窗口内**收束、且本订阅**没见过其 `agent_start`** 的 run 数」。

它**可能包含**主流 run 的尾部事件（若主流 run 的 `agent_start` 早于订阅挂载时刻），
**不严格等于**「回合外简报被丢弃的轮数」。

⇒ **读数纪律**（写进 §6.3 生产取证口径）：
- 该计数是**上界**（≥ 真正的回合外丢弃数）⇒ **非零 ⇒ 窗口 ① 确实存在**（结论安全）；
- 但**零值不能直接证伪窗口 ①**（可能主流 run 恰好都见过起点）⇒
  判定「窗口 ① 是否发生」须结合 `project.fallback_subscribe` 一起看：
  **`fallback_subscribe > 0`（走了 live 兜底 ⇒ 确实存在错过起点的可能）
  且 `dropped_no_agent_start > 0` ⇒ 窗口 ① 确认发生**。
- ⭐ 这正是 §17.7 第 3 条纪律的应用：**否定结论（「窗口从未发生」）天然对判据偏差免疫**
  ⇒ 不能只靠一个指标恒零就下「无需 B-2」的结论。

#### 勘误 ⑥：规格 §2.4 表中的 `out_of_turn_turn_persisted`（行 700）**不计入** `accept`

`persistOutOfTurnTurn` 落库成功日志（行 700）是「**落库**」口径，
而 `accept.snapshot` 是「**产出快照**」口径 ⇒ 两者**不是一回事**（落库可能失败）。
本规格的 `accept` 维度只覆盖 acceptor 层（产出/丢弃），**落库成败不在 B-1 范围内**
（§7 已把 `canvas_digest out_of_turn_repair failed` 列为独立遗留项）。

#### 勘误 ⑦：「bucket 不存在」有**两种**含义 ⇒ 必须去重（实施期自查发现）

实施期自审发现：`buckets` 在 run 收束时被 `delete` ⇒ 「bucket 不存在」既可能是
① **从未见过起点**（半路接入 ⇒ 整轮丢弃），也可能是 ② **已收束落库、bucket 已删**（**不是**丢弃）。
若不区分，② 会被误判成 ① ⇒ **丢弃轮数虚高 + 已落库的轮被错算成丢失**。

另：客户端断线重连会带 `lastEventId` **续传**，可能**重放**已投递过的 `agent_end`
⇒ 不去重会把同一轮计两次。

⇒ **实施要求**：acceptor 内维护 `settled: Set<runId>`（已收束过的 run），
判据为「bucket 不存在 **且** 不在 `settled` 中」⇒ 必然是从未见过起点的 run；
收束时（无论产出快照还是判丢弃）都写入 `settled` ⇒ **一个 run 只计一次**。
对应验收判据 **T17 / T17b**。

---

## 3. 等价物检索（第一原则：吃满上游、不重复造轮子）

> 纪律：新增任何判据/工具/字段/引擎前必须先答三问。缺一即驳回。

### 3.1 问一：上游内核（`@earendil-works/pi-agent-core` / vendor）有等价物吗？

```bash
$ grep -rln "metrics|Counter|Histogram" --include=*.ts vendor/earendil-works/pi/packages/agent/src/
（空）
```

**判定：上游无 metrics 基础设施。**（与缺口 A 同一结论，但缺口 B 在 Nest 侧，理由不同。）

### 3.2 问二：Nest 侧既有代码里有等价物吗？—— **有，且范式完整**

| 既有物 | 位置 | 复用方式 |
|---|---|---|
| `NotifyMetrics` 类（class + 私有 Map + `incrXxx` + `snapshot()` + `reset()`） | `apps/server/src/studio/notify-metrics.ts:13-36` | **照抄该范式**（不引入新范式） |
| 模块级单例导出 | `notify-metrics.ts:36` `export const notifyMetrics = new NotifyMetrics()` | 同款 |
| 健康端点暴露 | `apps/server/src/health/health.controller.ts:23` `GET health/notify-metrics`（另见 :35 `canvas-patch-metrics`） | **同款新增 `GET health/out-of-turn-metrics`** |
| 「YAGNI：不引入 prom-client，进程内 Map + 结构化 log」 | `apps/server/src/pricing/pricing-metrics.ts:3` | **明确遵循**（禁止引入 prometheus） |
| `client.streamEvents` 的**非 live 模式** | `apps/server/src/agent/pi-runtime/pi-runtime.client.ts:677-703` | ⭐ **兜底修法的关键能力**（见 §4.3） |

### 3.3 问三：有「造数 / 自报」风险吗？—— **无**

- 埋点计的是**服务端真实发生的事实**（arm 是否 open、project 是否拿到 armed 上下文、
  acceptor 是否因缺 `agent_start` 丢弃、是否落库成功）；
- 不新增任何数据字段、不新增任何落库列、不从 prompt 派生任何数字。

### 3.4 等价物检索结论表（规格必带）

| # | 候选等价物 | 检索命令 / 位置 | 结论 |
|---|---|---|---|
| 1 | 上游内核 metrics 设施 | `grep -rln "metrics\|Counter" vendor/.../agent/src/` ⇒ 空 | **不存在** |
| 2 | Nest 侧 metrics 类范式 | `apps/server/src/studio/notify-metrics.ts` | **存在，照抄** |
| 3 | Nest 侧 metrics 暴露端点 | `health.controller.ts:23` `GET health/notify-metrics` | **存在，同款新增** |
| 4 | 「不引入 prom-client」既有决策 | `pricing-metrics.ts:3` | **存在，遵循**（YAGNI） |
| 5 | 回合外投影失败计数 | `grep -n "out_of_turn" apps/server/src` ⇒ 只有日志 | **不存在**（本规格要补） |
| 6 | **非 live 重放能力**（兜底修法所需） | `pi-runtime.client.ts:699-703`：`live` 为假 ⇒ **不带 `from=now`** ⇒ `afterSeq=-1` 全量重放 | **存在，可复用** |
| 7 | 既有 out-of-turn 测试覆盖 | `apps/server/src/agent/out-of-turn-projection.test.ts` | **存在**，但**无一条覆盖「arm 失败后简报轮仍发生」** ⇒ 本规格补该用例 |

> **第 6 项是本规格最重要的发现**：runtime 侧 `/sessions/:id/events` 在**不带 `from=now`** 时
> 会做 `afterSeq=-1` 全量重放（`services/pi-runtime/src/app.ts:45,57`）⇒
> **兜底可以「补看历史」而不是「等未来」** ⇒ 不必依赖 arm 是否成功。

---

## 4. 设计

### 4.1 总原则

**两件事，必须分开做、可独立上线：**

| 部分 | 内容 | 行为变更 | 风险 |
|---|---|---|---|
| **B-1 纯可观测** | 补失败计数 + 因果围栏丢弃计数 | **无** | 零 |
| **B-2 兜底路径** | arm 失败时用非 live 重放补看历史 | **有** | 中 |

⇒ **建议先只上 B-1**（零风险，且能立刻回答「丢没丢」），
B-2 待 B-1 的生产数据确认「窗口确实在发生」后再做（避免为不存在的窗口改时序）。
**这是本规格的核心建议**，理由：生产 245 条落库行说明主路径正常，
窗口 ① 的实际发生率**目前未知** ⇒ 先测量，再决定是否改行为。

### 4.2 B-1：可观测性（零行为变更）

#### ① 新增 metrics 模块（照抄 `NotifyMetrics` 范式）

新文件 `apps/server/src/agent/out-of-turn-metrics.ts`：

```ts
export type OutOfTurnArmOutcome =
  | 'armed' | 'skipped_no_thread' | 'timeout' | 'expired' | 'failed'
  // ↓ 勘误 ③：守卫早退（正常去重），缺了它们「arm 次数」口径不自洽
  | 'skipped_in_flight' | 'skipped_already_armed'
export type OutOfTurnProjectOutcome =
  | 'armed_consumed' | 'fallback_subscribe' | 'skipped_no_thread' | 'failed'
  // ↓ 勘误 ③：在飞早退
  | 'skipped_in_flight'
export type OutOfTurnAcceptOutcome =
  | 'snapshot' | 'dropped_no_agent_start'

export class OutOfTurnMetrics {
  private readonly arm = new Map<OutOfTurnArmOutcome, number>()
  private readonly project = new Map<OutOfTurnProjectOutcome, number>()
  private readonly accept = new Map<OutOfTurnAcceptOutcome, number>()
  // incrArm / incrProject / incrAccept / snapshot() / reset()
}
export const outOfTurnMetrics = new OutOfTurnMetrics()
```

**为什么用 class + 单例而不是纯函数模块**：`notify-metrics.ts` 与 `pricing-metrics.ts`
两种范式并存，但 `notify-metrics.ts` 更贴近本场景（同类多维计数 + `reset()`，
且已有 `health` 端点直接消费其单例）⇒ 选它。

#### ② 埋点位置（修订版——按 §2.5 勘误 ①②③ 校正）

> ⚠️ 下表**替换** §4.2 原表（原表把 `dropped_no_agent_start` 挂在不可达的 323 行）。
> 逐行核实基线：`agent.service.ts` @ master `78016dec`。

| 位置（`agent.service.ts`） | 语义 | 埋点 |
|---|---|---|
| `:512` | arm 守卫早退：在飞投影已覆盖 | `incrArm('skipped_in_flight')` |
| `:513` | arm 守卫早退：已武装 | `incrArm('skipped_already_armed')` |
| `:520` | arm skipped (thread not found) | `incrArm('skipped_no_thread')` |
| `:557` | arm timeout（3s 内 SSE 未 open） | `incrArm('timeout')` |
| `:576` | arm expired（10s TTL 回收） | `incrArm('expired')` |
| `:584` | arm failed（异常） | `incrArm('failed')` |
| `:561` | **arm 成功**（`outOfTurnArmed.set`） | `incrArm('armed')` |
| `:613` | project 在飞早退（同 thread 不开第二条订阅） | `incrProject('skipped_in_flight')` |
| `:622` | **project 消费 armed 上下文** | `incrProject('armed_consumed')` |
| `:627` | **project 走兜底分支**（`if (!armed)`） | `incrProject('fallback_subscribe')` |
| `:634` | project skipped (thread not found) | `incrProject('skipped_no_thread')` |
| `:672` | project failed（异常） | `incrProject('failed')` |
| acceptor `feed()` 收束且未见 `agent_start` | ⭐ **整轮被丢弃** | `incrAccept('dropped_no_agent_start')` |
| acceptor `feed()` 产出快照 | 正常落库候选 | `incrAccept('snapshot')` |

⭐ **`dropped_no_agent_start` 是最关键的一个**——它直接量化「因错过 agent_start 而丢的轮数」，
正是缺口 B 的**核心可观测量**（当前完全静默）。

**⚠️ 实施要点（源自勘误 ①②）**：`dropped_no_agent_start` **不能**挂在 `!bucket` 早退处
（那会把同一个丢掉的 run 按事件数计 N 次，且 323 行的 `sawStart` 检查是死代码）。
实现要求：

1. acceptor 需**独立追踪「本 run 是否见过 `agent_start`」**（与 bucket 存在性解耦）；
2. 收束判定（`ui.type === 'done' | 'error'`）需在**无 bucket 时也能到达**——
   即把「收束判定」从「bucket 存在」的前置条件里摘出来；
3. 计数口径 = **每个丢失的 run 记 1 次**（不是每个事件记 1 次）。

**为什么不能简单地把 `sawStart` 改成「在 `!bucket` 时置位」**：
那会把「半路接入的 run」误标成「见过起点」⇒ 反而掩盖丢弃 ⇒ 指标失真为 0。

#### ②′ 口径自洽（对应 §6.3）

- `arm` 各 outcome 之和 = `armOutOfTurnProjection` 的**总进入次数**
  （含守卫早退 ⇒ 勘误 ③ 的两个新 outcome 是必需的）；
- `project` 各 outcome 之和 = `projectOutOfTurnRuns` 的**总进入次数**
  （含在飞早退）；
- `accept.snapshot` + `accept.dropped_no_agent_start` = **收束的 run 总数**
  （每个收束的 run 必有且只有一种结局：产出快照 或 因未见 `agent_start` 被丢弃）。

⚠️ 最后一条是**本指标体系的「自洽性验算」**——它让「丢没丢」这个问题在生产上可被算术验证，
而不是靠人肉读日志。

#### ③ 暴露端点

`health.controller.ts` 新增（与既有 `notify-metrics` / `canvas-patch-metrics` 同款）：

```ts
@Get('out-of-turn-metrics')
getOutOfTurnMetrics() {
  return {
    ok: true,
    metrics: outOfTurnMetrics.snapshot(),
    timestamp: new Date().toISOString(),
  }
}
```

### 4.3 B-2：兜底路径（**建议暂缓**，待 B-1 数据确认后再做）

**问题**：arm 失败 ⇒ project 走 `live:true` 兜底订阅 ⇒ 错过 `agent_start` ⇒ 因果围栏丢整轮。

**候选修法（利用 §3.4 第 6 项的等价物）**：兜底分支改用**非 live 模式**订阅，
让 runtime 从 `afterSeq=-1` **全量重放**缓冲区 ⇒ 即便 `agent_start` 已发出也能补看到。

```ts
// 现状（兜底分支）
unsubscribe = client.streamEvents(threadKey, onEvent, () => {}, { live: true, retryOnMissing: true })

// 候选（兜底分支改非 live）
unsubscribe = client.streamEvents(threadKey, onEvent, () => {}, { live: false, retryOnMissing: true })
```

**但有三个必须先解决的风险（故建议暂缓）**：

1. **重放窗口有限**：`app.ts:694` 明确 `droppedFromSeq` —— buffer 溢出后
   早于该 seq 的事件已被淘汰 ⇒ 全量重放**可能仍拿不到** `agent_start`
   ⇒ 会拿到 409（`app.ts:741` `replay window expired` / `client.ts:731`）⇒ 客户端走「快照 resync」范式
   （`pi-runtime.client.ts:719`「快照重连」）⇒ **该范式合成的是 `snapshot` 事件，不是 `agent_start`**
   ⇒ **因果围栏依然会丢弃** ⇒ 兜底不成立！
2. **重放会把上一轮主流事件一起重放** ⇒ `acceptor` 可能收到**非本轮**的 run
   ⇒ 需确认 `runId` 维度隔离是否足够（既有测试 `多 run 交错互不串账` 表明 runId 维度是安全的，
   但需验证「上一轮主流 run」不会产出快照——`acceptor` 只在 `done` 且 `sawStart` 时产出，
   而重放的历史主流 run 同样有 `agent_start` ⇒ **可能重复落库**）。
3. **B-2 属行为变更**，验收要求显著高于 B-1（见 §6）。

⇒ **本规格只交付 B-1**；B-2 作为**独立后续项**保留在本文件 §7，
待 B-1 上线后用生产数据判断窗口 ① 的实际发生率再决定。

### 4.4 明确不做的事

| 不做 | 理由 |
|---|---|
| 引入 prometheus / prom-client | `pricing-metrics.ts:3` 已有明确决策：YAGNI，进程内 Map + 结构化 log |
| 新建指标体系范式 | 照抄 `NotifyMetrics` 既有范式 |
| 改 `arm` / `notify` / `project` 的时序常量 | 属行为变更，与「可观测性」正交；B-1 不碰 |
| 改因果围栏本身（去掉 `sawStart` 检查） | 会导致「把前缀冒充全量」（代码注释明确：*那比缺行更糟*）⇒ **不可动** |
| 改 `finalizeTurn` / 落库逻辑 | 与缺口 B 无关 |
| 实现 B-2 | 见 §4.3 的三条风险，建议待数据后独立立项 |

---

## 5. 与缺口 A 的关系

- 缺口 A 补的是 **runtime 侧**「排空是否送达」；
- 缺口 B 补的是 **Nest 侧**「送达之后是否落库（刷新后是否还在）」；
- ⇒ 二者合起来才构成**端到端可观测**：
  `runtime 排空送达`（drain 指标）→ `Nest 推送`（SSE）→ `Nest 落库`（outOfTurn 指标）。
- ⚠️ **缺口 A 的 `drain` 指标仍不能替代缺口 B**：`drain/ok` 只证明 runtime 开出了简报轮，
  **不证明** Nest 侧把那轮内容落库了 ⇒ 两层缺一不可。

---

## 6. 验收判据

### 6.1 单测（新增 `apps/server/src/agent/out-of-turn-metrics.test.ts`）

| # | 判据 | 期望 |
|---|---|---|
| T1 | arm 成功 | `arm.armed` = 1 |
| T2 | arm 超时（3s 未 open） | `arm.timeout` = 1 |
| T3 | arm 过期（TTL 回收） | `arm.expired` = 1 |
| T4 | arm 失败（异常） | `arm.failed` = 1 |
| T5 | arm 跳过（thread 不存在） | `arm.skipped_no_thread` = 1 |
| T6 | project 消费 armed 上下文 | `project.armed_consumed` = 1 |
| T7 | project 走兜底分支（未 armed） | `project.fallback_subscribe` = 1 |
| T8 | project 跳过 / 失败 | `project.skipped_no_thread` / `failed` 各 = 1 |
| T9 | acceptor 因果围栏丢弃 | `accept.dropped_no_agent_start` = 1 ⭐ |
| T10 | acceptor 产出快照 | `accept.snapshot` = 1 |
| T11 | `snapshot()` 返回三类计数且 `reset()` 可清零 | 与 `NotifyMetrics` 同款行为 |
| T12 | arm 守卫早退（§2.5 勘误 ③） | `arm.skipped_in_flight` / `skipped_already_armed` 各 = 1 |
| T13 | project 在飞早退 | `project.skipped_in_flight` = 1 |
| T14 | ⭐ **丢弃按「轮」计，不按事件计** | 一个丢掉的 run 收到 N 个事件 ⇒ `dropped_no_agent_start` 仍 = 1 |
| T15 | ⭐ **口径自洽**：`accept.snapshot + accept.dropped_no_agent_start` = 收束 run 总数 | 算术自洽（§4.2 ②′） |
| T16 | ⭐ **接线测试**（不止测 metrics 类）：真实走 `AgentService` 的 arm/project 路径 | 各埋点计数正确命中 |
| T17 | ⭐ **去重**（勘误 ⑦）：客户端重连重放 `agent_end` | 同一轮只计一次；已落库的 run 不得被误计为丢弃 |
| T17b | ⭐ 已判定丢弃的 run 重放 | `dropped_no_agent_start` 仍 = 1 |

⚠️ **T9/T14 是本规格的核心判据**，且**必须能在「确实丢了」的场景下产生非零值**
（勘误 ① 的教训：尺子挂在死代码上 ⇒ 恒为 0 ⇒ 假阴性）。

⚠️ **T16 是「接线优先于新建」的守卫**：只测 `OutOfTurnMetrics` 类本身不够
——必须证明埋点**真的接在** `agent.service.ts` 的各条路径上（否则会重演缺口 A
「类建好了但没接线」的失败模式）。

### 6.2 回归判据（证明尺子没被放松 / 行为没被偷改）

- 既有 `apps/server/src/agent/out-of-turn-projection.test.ts` **必须全绿**；
- 既有该文件的**行为断言必须逐项不变**（落库行数、metadata、订阅次数、TTL 行为）——
  **B-1 是纯观测，任何行为变化都视为不合规**；
- `health` 端点新增路由**不得影响**既有 `notify-metrics` / `canvas-patch-metrics` 响应。

### 6.3 生产取证（部署后）

```bash
curl -s http://119.29.173.89:8888/api/health/out-of-turn-metrics
```

**验收口径**：
- 端点返回 `ok: true` 且三类计数结构完整；
- ⭐ **联合判据（勘误 ⑤ 修订）**：
  - `project.fallback_subscribe > 0` **且** `accept.dropped_no_agent_start > 0`
    ⇒ **窗口 ① 确认发生**（走了 live 兜底 ⇒ 确实存在错过起点的可能；
    且确实有 run 因未见起点被丢弃）⇒ **B-2 需要立项**；
  - `accept.dropped_no_agent_start > 0` 而 `fallback_subscribe = 0`
    ⇒ 丢弃全部来自**主流 run 尾部**（订阅流含主流事件，勘误 ⑤）⇒ **不能据此判定窗口 ①**；
  - ⭐ **两者皆 0 ⇒ 不足以单独证伪窗口 ①**（否定结论对判据偏差免疫，§17.7 第 3 条）
    ⇒ 须结合 `arm.timeout / arm.expired / arm.failed` 三者之和：
    **三者皆 0 ⇒ arm 从未失败 ⇒ 窗口 ① 的前提不成立 ⇒ B-2 无需立项**（此时零值是**强证据**）。
- `arm` 各 outcome 之和 = 总 arm 次数（口径自洽）；
- `project` 各 outcome 之和 = 总 project 次数（口径自洽）；
- `accept.snapshot + accept.dropped_no_agent_start` = 收束 run 总数（口径自洽）。

⚠️ **取数注意**：本端点是**进程内存**计数（重启清零）⇒ 取数须记录容器启动时间
（同 `canvas-patch-metrics` 的既有约定），且需在**有回合外生成终态**的时段取样
（否则全零只是「没事件」而非「没丢失」）。

---

## 7. 遗留（下一波要做）

- ⭐ **B-2 兜底路径**（§4.3）：待 B-1 生产数据**按 §6.3 的联合判据**确认窗口 ① 发生后立项
  （⚠️ 不是「`dropped_no_agent_start > 0` 就算」，见勘误 ⑤：单一指标恒零**不足以**证伪窗口 ①）。
  候选修法已定型（非 live 重放），但**已知三个风险**（重放窗口可能已淘汰 `agent_start`、
  重放可能重复落库上一轮主流 run、属行为变更）⇒ 不是「改一行」的活。
- ⚠️ `canvas_digest out_of_turn_repair failed`（行 711）——落库后的画布摘要修复失败，
  属于**另一个窄窗口**，本规格只做计数不修。
- ⚠️ `arm` 3s open 超时与 10s TTL 的**取值是否合理**——属参数调优，
  应在 B-1 数据到位后再看（当前无数据支撑改参数）。
- ⚠️ **落库成败未纳入 B-1**（勘误 ⑥）：`out_of_turn_turn_persisted`（成功）与
  `out_of_turn_turn persist failed`（失败）仍只有日志 ⇒ 「产出快照但落库失败」不可见。
  若生产数据显示落库失败非零 ⇒ 独立立项补 `persist` 维度。

---

## 8. 实施顺序（TDD）

1. **先写测试**：新增 `out-of-turn-metrics.test.ts`（T1–T16）⇒ 红（模块不存在）。
2. **实现模块**：`out-of-turn-metrics.ts`（照抄 `NotifyMetrics` 范式）。
3. **接线**：在 §4.2 修订版埋点表的 14 个位置加埋点调用；**每处都要有对应的既有行为测试兜底**
   （避免只测 metrics 不测接线）。
4. **暴露端点**：`health.controller.ts` 新增 `GET health/out-of-turn-metrics`。
5. **回归**：`out-of-turn-projection.test.ts` 必须全绿且行为断言不变。
6. **变异自检**：把丢弃埋点移回 §2.5 勘误 ① 的不可达位置 ⇒ T9/T14/T16b 必须红
   （证明尺子能抓住假阴性）；移除任一接线埋点 ⇒ 对应 T16 必须红（防「类建好没接线」）。
7. **生产取证**：部署 Nest（`lnkpi-api`）⇒ 核对端点返回 + 按 §6.3 联合判据取数。
8. **文档回填**：在 wave3 档 §17.6 缺口 B 条目上标注「已闭环（可观测部分）」并链接本规格。

---

## 9. 风险与影响面

| 风险 | 评估 | 缓解 |
|---|---|---|
| 埋点在热路径引入开销 | 低：`Map` 计数，无 IO | 与 `NotifyMetrics` 同款 |
| 误把「arm 超时」当故障 | 中：3s 超时在生产可能**不罕见** | 指标按 outcome 分桶，不合并；`timeout` 与 `failed` 分开 |
| 端点暴露内部计数 | 低 | 既有 `notify-metrics` / `canvas-patch-metrics` 同款，已是既有惯例 |
| B-2 引入重复落库 | **高** | **本规格不做 B-2**；B-2 独立立项且必须带防重验证 |
| 改动面波及主流路径 | 低：埋点全在回合外投影分支内 | 回归既有投影测试全绿 |
| ⭐ **指标口径被误读** | **中**：`accept.dropped_no_agent_start` 是**上界**（订阅流含主流 run 事件，勘误 ⑤） | 规格 §6.3 写死**联合判据**；端点注释同时说明口径；否定结论必须配正向通道 |
