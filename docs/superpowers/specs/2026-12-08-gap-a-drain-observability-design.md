# 缺口 A 规格：drain 排空路径的可观测性补全

> **状态**：规格（待实施）　**立项日期**：2026-12-08　**关联**：§17 订正（`docs/ops/2026-12-08-drama-ux-probe-wave3.md`）
> **一句话目标**：让「回合外终态通报是否被排空并送达」在生产上**可观测**——补齐 drain 路径的成功/失败/静默吞错埋点，使尺子可被校准。

---

## 1. 背景：为什么这是本次误判的直接根因

2026-12-08 第 3/4 波探针对「回合外生成终态通报」下过两次定性结论，**两次都错**：

| 轮次 | 结论 | 实际 |
|---|---|---|
| §14（n=2） | 「确定性结构缺陷，用户零感知」 | ❌ 不成立 |
| §16（n=4，累计 n=6） | 「确定性结构缺陷成立，修代码而非改契约」 | ❌ 不成立 |
| §17（订正） | 通报实际**送达**（真实用户通道 6/6，生产库 245 条 `outOfTurn` 落库行） | ✅ 事实 |

**错因不是判据逻辑写错，而是判据手上没有可用的信号**：

- 探针要回答「排空是否送达」，唯一的生产侧信号是
  `pi_runtime_queue_ops_total{op="drain",…}`；
- 而 `observeQueueOp("drain", …)` **只在 `stale_dropped` 一个分支被调用**
  （`services/pi-runtime/src/session-manager.ts:3053`）；
- ⇒ 生产实测 `enqueue=56` 行、**`drain=0` 行**；
- ⇒ 「drain 指标缺失」这一现象**同时兼容**「排空成功」与「排空从未发生」两种解释，
  **无法自证** ⇒ 只能改去读一个**无关**的账本（Nest 主流 `AgentEvent`）⇒ 量出错结论。

**结论**：补 drain 埋点不是「顺手做的好事」，它是**让尺子可校准的前提**。
不补，下一轮探针遇到同类问题仍会重犯同样的错。

---

## 2. 等价物检索（第一原则：吃满上游、不重复造轮子）

> 纪律：新增任何判据/工具/字段/引擎前必须先答三问。缺一即驳回。

### 2.1 问一：上游内核（`@earendil-works/pi-agent-core` / `vendor/earendil-works/pi`）有等价物吗？

```bash
$ grep -rn "queue_ops\|queueOps\|drain" --include=*.ts \
    vendor/earendil-works/pi/packages/agent/src/harness/runtime/ | grep -i "metric|observe|counter|histogram"
（空）

$ grep -rln "metrics\|Counter\|Histogram" --include=*.ts \
    vendor/earendil-works/pi/packages/agent/src/
（空）
```

**判定：上游内核无任何 metrics 基础设施。** 指标体系是 pi-runtime **自有**的
（`services/pi-runtime/src/metrics.ts`）⇒ 上游不存在可复用的 drain 指标等价物。

### 2.2 问二：本项目既有代码里有等价物吗？—— **有，且完全够用**

| 既有物 | 位置 | 复用方式 |
|---|---|---|
| `observeQueueOp(op, kind, outcome)` | `services/pi-runtime/src/metrics.ts:337` | **直接复用**（不新建指标体系、不新建 metric 名） |
| `pi_runtime_queue_ops_total{op,kind,outcome}` | `services/pi-runtime/src/metrics.ts:733-738` | **直接复用**（HELP 文本已写明含 `drain`） |
| outcome 枚举已有 `ok`/`busy`/`empty`/`not_found`/`rejected`/`stale_dropped` | `metrics.ts:342` | **够用，无需扩枚举** |
| 测试桩形态 | `session-manager.queue-freshness.test.ts:118-122` | 复用同一 `observeQueueOp` 桩模式 |

**判定：这是典型的「接线优先于新建」——已有通道只是没被接上。**
新增的**唯一**内容是**调用点**，不是新指标。

### 2.3 问三：有「造数 / 自报」风险吗？—— **无**

- 埋点计的是**服务端真实发生的事实**（`lane.prompt` 的 `res.ok`、`lane.watch()` 的返回、
  `cancelQueued` 的成败），**不是**模型自报、也不是从 prompt 派生；
- 本规格不新增任何数据字段、不新增任何落库列、不造任何「送达」判定。

### 2.4 等价物检索结论表（规格必带）

| # | 候选等价物 | 检索命令 / 位置 | 结论 |
|---|---|---|---|
| 1 | 上游 pi 内核 drain 指标 | `grep -rln "metrics\|Counter" vendor/.../agent/src/` ⇒ 空 | **不存在** |
| 2 | pi-runtime `observeQueueOp` | `metrics.ts:337` | **存在，直接复用** |
| 3 | pi-runtime `queue_ops_total` 指标族 | `metrics.ts:733-738` | **存在，直接复用** |
| 4 | 既有 outcome 枚举是否够用 | `metrics.ts:342` | **够用**（ok/busy/empty/not_found/rejected 齐备） |
| 5 | 既有 drain 埋点调用点 | `session-manager.ts:3053`（仅 stale_dropped） | **存在但只覆盖 1 个分支 ⇒ 本次要补的就是其余分支** |
| 6 | 是否已有「排空送达」专用指标 | `grep -rn "drain.*delivered\|drain.*sent" services/pi-runtime/src` ⇒ 无 | **不存在**（但也不需要新建） |

---

## 3. 现状取证（写规格时的实测，不是推断）

### 3.1 生产实测

```
$ kubectl -n pi-lnk-runtime exec deploy/pi-runtime -- node -e "…/metrics"
pi_runtime_queue_ops_total{op="enqueue",kind="followUp",outcome="ok"} 56
pi_runtime_queue_ops_total{op="drain",…}   ← 0 行（完全没有）
```

### 3.2 代码实测：`drainQueued` 的**全部**退出路径

`services/pi-runtime/src/session-manager.ts:3022-3095`，逐路径核对：

| # | 行 | 退出路径 | 现状埋点 | 语义 |
|---|---|---|---|---|
| P1 | 3023 | `entry.draining` 已 true → return | ❌ 无 | 并发排空中被跳过 |
| P2 | 3026 | `entry.compacting` → return | ❌ 无 | 压缩在途，排空必然失败（正常态） |
| P3 | 3028 | `items.length === 0` → return | ❌ 无 | **队列里没有可排空项**（最常见的"什么都没发生"） |
| P4 | 3053 | 过期项被丢弃 | ✅ `drain/…/stale_dropped` | 已覆盖 |
| P5 | 3058 | `fresh.length === 0`（全部过期）→ return | ❌ 无 | 全部过期，积压已清 |
| P6 | 3071-3072 | `lane.prompt()` 成功 → **排空送达** | ❌ **无** | ⭐ **成功路径完全无指标** |
| P7 | 3079-3088 | `lane.prompt()` 失败且 busy → 补回队列 | ❌ 无 | 撞 busy，等下次机会 |
| P8 | 3090 | `lane.prompt()` 失败且非 busy → `console.warn` | ❌ 无 | 真失败（仅日志，无指标） |
| P9 | 3100-3125 | `queuedTriggerItems` 的 `catch {}` → `return []` | ❌ **无** | ⭐ **静默吞错**：watch 失败被伪装成"队列为空" |

### 3.3 两个隐藏盲区（本规格必须一起覆盖）

**盲区 ①（P9）：`queuedTriggerItems` 的 catch 静默吞错**
`services/pi-runtime/src/session-manager.ts:3100`（`try {`）与 `3124-3125`（`catch { return []; }`）——
**全文只有这一处吞错**（内层 `try/finally` 只做 `watcher.unsubscribe()`，不吞异常）：
`lane.watch()` 抛错 ⇒ 直接返回空数组 ⇒ 调用方（`drainQueued` P3）**无法区分**
「队列真的空」与「读取失败」⇒ 二者都表现为"无事发生"。
⇒ **必须区分**，否则补了 P3 指标仍会把"读取失败"误报成"队列为空"。

**盲区 ②（P6 的 kind 粒度）**：`observeQueueOp` 的 `kind` 参数语义是
`steer|followUp|queued`（**消息来源类型**），而 drain 的排空**动作**可能一次混合多种 kind。
⇒ 需要定死"一次 drain 记哪几个 kind"的规则（见 §4.2）。

---

## 4. 设计

### 4.1 改动清单（**只加埋点调用点，不改任何行为**）

> ⚠️ **零行为变更承诺**：本规格的改动**只增加 metrics 计数**，
> 不改 `drainQueued` / `queuedTriggerItems` 的任何控制流、返回值、时序。
> 唯一的例外是 §4.2 的 kind 聚合规则与 §4.3 的 P9 区分——**两者都只影响指标，
> 不影响运行时行为**（P9 通过"返回一个可区分的标记"实现，
> 但该标记只被 `drainQueued` 用于**选指标 outcome**，不参与任何决策分支）。

### 4.2 指标契约（新增调用点）

#### A. `queuedTriggerItems` 区分「空」与「读失败」（盲区 ①）

把返回类型从 `Array<…>` 改为**可区分**的结构：

```ts
private async queuedTriggerItems(
  lane: AgentLane,
): Promise<
  | { status: "ok"; items: Array<{ entryId: string; kind: string; text: string }> }
  | { status: "read_failed" }
>
```

- `lane.watch()` 成功 ⇒ `{ status: "ok", items }`（items 可能为空数组）
- `lane.watch()` 抛错 ⇒ `{ status: "read_failed" }`（**不再伪装成空**）

> 备选：保留原返回类型 + 增一个 `out` 参数。**否决**——布尔出参易被误用，
> 返回联合类型让「读失败」在类型层面不可被当成「空数组」消费。

#### B. `drainQueued` 各路径埋点（对齐 §3.2 的 P1–P9）

| 路径 | 新增调用 | 说明 |
|---|---|---|
| P1 `entry.draining` | `observeQueueOp("drain", "queued", "rejected")` | 并发跳过 |
| P2 `entry.compacting` | `observeQueueOp("drain", "queued", "busy")` | 压缩在途（lane 判 busy 的同构口径） |
| P3 队列为空 | `observeQueueOp("drain", "queued", "empty")` | **最常见的"什么都没发生"** |
| P9 读取失败 | `observeQueueOp("drain", "queued", "not_found")` | ⭐ 与 P3 区分开 |
| P5 全部过期 | `observeQueueOp("drain", "queued", "stale_dropped")` | 聚合记一次（逐条已在 P4 记过） |
| P6 **排空送达** | `observeQueueOp("drain", <kind>, "ok")` **每个 fresh 项记一次** | ⭐ **成功路径** |
| P7 撞 busy 补回 | `observeQueueOp("drain", <kind>, "busy")` **每个 fresh 项记一次** | 撞 busy |
| P8 真失败 | `observeQueueOp("drain", <kind>, "rejected")` **每个 fresh 项记一次** | 真失败（与 P7 的 busy 分开） |

**kind 聚合规则（盲区 ② 的答案）**：
- **动作级**路径（P1/P2/P3/P5/P9）没有具体消息 ⇒ `kind="queued"`（"queued" 已是
  `observeQueueOp` 允许的第三个 kind 值，语义 = "泛化的队列项"，与 `stale_dropped`
  分支的既有写法一致）；
- **消息级**路径（P6/P7/P8）按**该条消息自己的 kind** 记（`steer`/`followUp`/`queued`）
  ⇒ 与 P4 的既有 `stale_dropped` 粒度完全一致，可直接相减求"排空成功率"。

> **可推导的口径**（这是本规格的核心价值）：
> `drain/…/ok` ÷ (`drain/…/ok` + `drain/…/busy` + `drain/…/rejected`) = 排空成功率；
> `drain/queued/empty` 远大于 `drain/queued/not_found` ⇒ 队列真空而非读取故障；
> 两者都接近 0 而 `enqueue` 在涨 ⇒ **drain 根本没被调用**（P1/P2 之外的路径都进不去）。

### 4.3 `drainQueued` 的最小改动形态

```ts
private async drainQueued(entry: SessionEntry, lane: AgentLane): Promise<void> {
    if (entry.draining) {
        this.metrics?.observeQueueOp("drain", "queued", "rejected");
        return;
    }
    if (entry.compacting) {
        this.metrics?.observeQueueOp("drain", "queued", "busy");
        return;
    }
    const q = await this.queuedTriggerItems(lane);
    if (q.status === "read_failed") {
        this.metrics?.observeQueueOp("drain", "queued", "not_found");
        return;
    }
    const items = q.items;
    if (items.length === 0) {
        this.metrics?.observeQueueOp("drain", "queued", "empty");
        return;
    }
    // …（以下与现状逐字一致，除埋点外不动）
```

---

## 5. 验收判据

> 纪律：判据必须**先证明它量的是「要量的那个量」**，且**必须在旧基线上回归**。

### 5.1 单测（新增 `session-manager.queue-drain-metrics.test.ts`）

| # | 判据 | 期望 |
|---|---|---|
| T1 | 队列为空（watch 返回 `queues: []`） | 记 `["drain","queued","empty"]` |
| T2 | **watch 抛错** | 记 `["drain","queued","not_found"]`，**且与 T1 可区分** |
| T3 | 1 条新鲜 steer，`lane.prompt` 返回 ok | 记 `["drain","steer","ok"]` |
| T4 | 1 条新鲜 followUp，`lane.prompt` 返回 ok | 记 `["drain","followUp","ok"]` |
| T5 | `lane.prompt` 返回 busy | 记 `["drain","<kind>","busy"]` |
| T6 | `lane.prompt` 返回非 busy 错误 | 记 `["drain","<kind>","rejected"]` |
| T7 | 全部过期 | 逐条 `stale_dropped` **+** 聚合一条 `["drain","queued","stale_dropped"]` |
| T8 | `entry.draining=true` | 记 `["drain","queued","rejected"]`，且**不调用** `lane.prompt` |
| T9 | `entry.compacting=true` | 记 `["drain","queued","busy"]`，且**不调用** `lane.prompt` |

### 5.2 **回归判据（关键：证明尺子没被放松）**

> ⭐ 本条是本规格的**核心**。参照 §17.7 的方法学：
> 新增判据**必须先在旧基线上跑一遍**，确认旧结论不变。

**旧基线（修复前行为，master `311ab814`）**：

| 场景 | 旧行为 | 旧指标 |
|---|---|---|
| 排空成功送达 | `lane.prompt(text)` 被调用、run 被开出来 | **无任何 drain 指标** |
| 队列为空 | 直接 return | 无 |
| watch 失败 | 静默 return [] | 无 |

**回归要求**：
1. 用**同一批**旧场景跑新代码 ⇒ **行为断言（`lane.prompt` 是否被调用、次数、文案）必须逐项不变**；
2. 只有**指标**变多了 ⇒ 这就证明「补埋点没有偷偷改行为」；
3. **反向校验**：若任一旧场景的 `lane.prompt` 调用次数变了 ⇒ **实现不合规，驳回**。

### 5.3 生产取证（部署后）

```bash
# 期望：drain 行从 0 变为非 0，且能区分 empty / ok / busy
kubectl -n pi-lnk-runtime exec deploy/pi-runtime -- node -e "…/metrics" \
  | grep 'pi_runtime_queue_ops_total{op="drain"'
```

**验收口径**：
- `drain` 行**必须出现**（这是本规格的唯一硬指标）；
- `drain/queued/empty` 与 `drain/queued/not_found` **可区分**（证明盲区 ① 已消除）；
- `drain/<kind>/ok` 出现 ⇒ 证明成功路径已可观测（盲区 ② 已消除）。

### 5.4 探针侧配套（**本规格不包含，但必须写进交接**）

新埋点上线后，**下一轮探针必须改判据**：

| 旧判据（§14/§16） | 新判据 |
|---|---|
| 读 Nest `AgentEvent` 账本长度 | 读 `pi_runtime_queue_ops_total{op="drain"}` + **真实用户通道**（`GET /runs/events`）双通道 |

⇒ **这才是「尺子可校准」的落点**：以后「排空是否送达」有服务端事实，
不必再靠读一个语义不同的账本去推断。

---

## 6. 明确不做的事（范围边界）

| 不做 | 理由 |
|---|---|
| 改 `followUp` 语义 / 三选一修法 | §17 已证伪：idle drain 兜底**工作正常**，不需要改语义 |
| 改 `drainQueued` 的控制流 | 本规格只补可观测性，**零行为变更** |
| 新建 metric 名 / 新建指标体系 | 违反第一原则：`observeQueueOp` + `queue_ops_total` 已够用 |
| 扩 `outcome` 枚举 | 现有枚举已含 `ok`/`busy`/`empty`/`not_found`/`rejected`，够用 |
| 动 Nest 侧 `arm → notify → project` 时序窗口 | 那是**缺口 B**，独立立项 |
| 修 `set_video_prompt_preset` 的 `camera` 摊平 | 独立立项，与本规格无关 |

---

## 7. 风险与影响面

| 风险 | 评估 | 缓解 |
|---|---|---|
| 埋点改变热路径性能 | **低**：`observeQueueOp` 是 Map 计数，无 IO | 现有 enqueue 路径已用同款 |
| 指标基数爆炸 | **低**：`kind`×`outcome` 组合有限（3×9） | 复用既有 label |
| 埋点误把"队列空"当"读取失败" | **中**：这正是要消除的盲区 | T1/T2 必须成对存在且断言可区分 |
| 实施中偷偷改了行为 | **中** | §5.2 反向校验：旧行为断言必须逐项不变 |
| 补了埋点但没人用 | **低** | §5.4 已写进交接：下一轮探针必须改用新指标 |

---

## 8. 实施顺序（TDD）

1. **先写测试**：新增 `session-manager.queue-drain-metrics.test.ts`，T1–T9 全红（指标缺失）。
2. **再改实现**：`queuedTriggerItems` 返回联合类型 + `drainQueued` 各路径埋点。
3. **跑回归**：既有 `session-manager.queue-freshness.test.ts` **必须全绿**
   （它断言了 `metricsCalls` 精确等于 `[["drain","steer","stale_dropped"]]`——
   ⚠️ **该断言会因新增聚合埋点而失败**，需按 §4.2 的 kind 聚合规则**同步更新该断言**，
   且更新后的断言必须仍然**只多不少、不放宽**）。
4. **类型与静态检查**：`vue-tsc -b` 不加 `--noEmit`；vitest 用
   `--maxWorkers=1 --no-file-parallelism`。
5. **生产取证**：部署 pi-runtime（tag = commit SHA）⇒ 核对 `drain` 指标行出现。
6. **文档回填**：在 wave3 档 §17.6 缺口 A 条目上标注「已闭环」并链接本规格。

---

## 9. 与 §17 的关系（避免后续误读）

- §17.6 缺口 A 原文：「`observeQueueOp("drain",…)` 只在 `stale_dropped` 分支埋点
  ⇒ 排空是否送达在生产上不可观测」——**本规格就是它的实施文档**；
- 本规格**不推翻** §17 的任何结论，只是补上让结论可被复验的仪表；
- 实施并上线后，**缺口 A 关闭**；**缺口 B 仍在**（`arm → notify → project` 时序窗口）。
