# G-5 交付失败步状态诚实化 —— 「假重试中」投影修复

> 母缺口单：`docs/superpowers/specs/2026-12-12-delivery-repair-executor-design.md` §12.3.4（G-1…G-4 同族）。
> 本单为该缺口清单的**新增条目 G-5**（回填待并行 PR #1134/#1135 合并后再补，避免同文件冲突）。
> 状态：设计定稿（2026-12-13）· 待实施
> 拍板来源：2026-12-13 用户批准「先规格 + 计划，再实施」。

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | Mermaid flowchart | 服务端失败步状态投影决策树（`needs_repair` × 是否存在 autoEligible 动作） |
| 图 2 | Mermaid flowchart | 前端登记面（词表层与呈现层）—— 6 处实质登记中的 5 处 |
| 图 3 | Mermaid flowchart | 前端登记面（映射层与收尾层）—— 呈现面之外的行为面 |

## 1. 目标

让**交付事务的失败步状态**如实反映「系统此刻在做什么」，消除「假重试中」信号：

- 现状：事务 `needs_repair` + 失败步为 `generate` ⇒ 前端清单显示**「重试中」**，
  但此刻**系统零自动动作**（`resubmit_generate` 的 `autoEligible = false` ⇒ A2 域外不动作）
  ⇒ 用户以为系统正在自修 ⇒ 干等 ⇒ 永远等不到（该步只能由用户在画布手动重试 clip 复活）。
- 目标：区分「**系统真会自动重试**」与「**系统不动、等用户动手**」两种 `needs_repair` 形态，
  后者呈现为**非终态的「等你处理」**（不是终态的 `needs_user`、不是假的「重试中」）。

**完成定义**：用户在清单上看到的标签，与该失败步**实际是否有自动动作**逐例一致（判据 D-1…D-9）。

## 2. 范围

### 2.1 本单做

1. **服务端条件化投影**：`deliveryExecutionTaskStatus` 由「`needs_repair` 一律 `retrying`」
   改为「`needs_repair` + 该失败步**存在** autoEligible 动作 ⇒ `retrying`；否则 ⇒ `awaiting_action`」。
2. **新增前端任务状态值 `awaiting_action`**（**非终态**），并完成前端**全部**登记面同步。
3. **零回归保证**：既有「`needs_repair` 不得映射成 `needs_user`」回归锁**原样保留**（一字不改）。

### 2.2 本单明确不做

- ⛔ **不改事务状态机**：`needs_repair` / `awaiting_user` 的语义、S-13（A2 适用域 = 有 autoEligible 动作的步）、
  A1 复活路径（`decideRunnerResume`）**一律不动**。
  ⇒ 本单是**呈现层诚实化**，不是行为变更。
- ⛔ **不改交回件与卡片**：`awaiting_user` 事务态、A2-3 交回卡片、G-1a/G-1b 素材替换通路**全部不动**
  （G-1a 的 `replaceableNodeIds` 只在 **render 步**交回时携带 ⇒ 与本单正交）。
- ⛔ **不新增任何字段**：不新增画布字段、不新增 DB 列、不新增 API 参数。
- ⛔ **不新增前端词表之外的任何状态值**：只加 `awaiting_action` 一个，且与既有 7 个值共存。
- ⛔ **不改 `packages/shared/src/deliveryRepair.ts`**（并行 PR #1134/#1135 正在改该文件 ⇒ 避免冲突）。

## 3. 与既有规格的关系

| 既有项 | 关系 |
|---|---|
| A2-2（#1121）自愈执行器 | 提供 `repairActionsForStep()` / `autoEligible` 唯一口径 ⇒ 本单**复用**，不重定义 |
| A2-3（#1128）交回卡片 | `awaiting_user` 事务态 ⇒ 前端终态 `needs_user`；与本单新值**语义不同、并存** |
| S-13（实施期发现的真实缺陷） | 「A2 的适用域 = 该步存在 autoEligible 动作」⇒ **本单的判据来源** |
| 历史回归锁（`pi-events.delivery-execution.test.ts:58`） | 「`needs_repair` 不得映射成 `needs_user`」⇒ **保留不动**；本单新增值 ≠ `needs_user` |
| G-1a/G-1b（#1135 + 执行层） | 走 `awaiting_user` 事务态 + render 步 ⇒ **与本单零重叠**（见 §2.2） |

## 4. 规范与判据

### 4.1 等价物检索（吃满上游三关）

| # | 检索项 | 结论 | 取证 |
|---|---|---|---|
| E-1 | 上游 pi 是否有「非终态等用户」状态语义 | **不存在** | `grep -rn "awaiting_user\|needs_user\|waiting_for_user\|blocked_on_user" vendor/earendil-works/pi/packages/coding-agent/src` ⇒ 0 命中 |
| E-2 | 上游 pi 是否有 `TaskStatus` 词表 | **不存在**（上游任务状态是另一套模型） | `grep -rn "type TaskStatus\|TaskStatus =" vendor/…/coding-agent/src` ⇒ 0 命中 |
| E-3 | 本仓是否已有「非终态等用户」状态值 | **不存在** | 前端 7 值词表（§4.3）逐项核对，无此语义 |
| E-4 | 本仓是否已有「该步有无自动动作」判定 | ✅ **存在且唯一** | `delivery-runner.service.ts:418` 用 `repairActionsForStep(failedStep.key).some((a) => a.autoEligible)`；注释明写「**口径唯一**…本层**不硬编码步名列表**」 |
| E-5 | 本仓是否已有「等用户」既有值 | ⚠️ **有但语义不同** | `needs_user` 在 `TERMINAL_STATUSES` 内 ⇒ **终态**；`awaiting_user` 是**事务态名** ⇒ 前端任务状态**不可同名**（同名不同义） |
| E-6 | 是否可复用 `pending` 表达「等用户」 | ❌ **不可** | `formatTaskProgressLine` 会把 `pending` 选为 `current` ⇒ 文案「已完成 0/4 · **正在生成**：生成视频片段」⇒ **引入新的假信号** |
| E-7 | 是否可复用 `needs_user` 表达「等用户」 | ❌ **不可** | `TERMINAL_STATUSES` 含它 ⇒ 终态 ⇒ 正是历史回归锁要防的「用户以为已结束」 |
| E-8 | 是否可复用 `failed` 表达 | ❌ **不可** | `failed` 是终态失败 ⇒ 用户以为交付已失败结束，而非「等你处理」 |
| E-9 | 生态语义参考 | Codex 的 approval 态 / Claude Code 的「waiting for your input」均**区分「等用户」与「已结束」** | 设计参考（不引入依赖） |

**结论**：判定「该失败步有没有自动动作」**复用 E-4 既有口径**（零新判定逻辑）；
新增的**只有一个前端状态值** `awaiting_action`（E-1/E-2/E-3 证实无等价物）。

### 4.2 状态语义规范

服务端任务状态投影的**唯一真值表**（见 图 1）：

| 步状态 | 事务态 | 该步有 autoEligible 动作 | 投影状态 | 语义 |
|---|---|---|---|---|
| `done` | 任意 | — | `done` | 完成 |
| `running` | 任意 | — | `running` | 进行中 |
| `failed` | `running` | — | `failed` | 终态失败 |
| `failed` | `awaiting_user` | — | `needs_user` | **已交回**，等用户点选（终态，既有） |
| `failed` | `needs_repair` | **是** | `retrying` | **系统真会自动重试**（非终态，既有） |
| `failed` | `needs_repair` | **否** | ⭐ `awaiting_action` | **系统零动作，等用户手动处理**（非终态，本单新增） |
| 其它步状态 | 任意 | — | `pending` | 等待中 |

**硬约束**：

- H-1 `awaiting_action` **不得**进入 `TERMINAL_STATUSES` ⇒ 必须**非终态**
  （否则「等你处理」被渲染成「本轮执行结果」⇒ 用户以为结束）。
- H-2 `awaiting_action` **必须**进入 `KNOWN_ITEM_STATUSES`
  （否则前端按 `pending` 降级渲染 ⇒ 退化成 E-6 的假信号）。
- H-3 `awaiting_action` **不得**进入 `formatTaskProgressLine` 的 `current` 选取集
  ⇒ 不得显示「正在生成」。
- H-4 `awaiting_action` **不得**显示为「（重试中）」⇒ 不得进入 `executionTraceReducer` / `turnTimeline` 的 running/retrying 分支。
- H-5 `awaiting_action` 在画布输出面上映射为 **`failed`**
  （与 `needs_user` 同类：不会自己好 ⇒ 不得映射成 `running` 假装还在跑）。
- H-6 `awaiting_action` **不得**阻止任务卡收尾判定（`shouldFinishTaskCard` 对它 `continue`）
  ⇒ 否则「等你处理」时卡片永不结束。

### 4.3 前端登记面完整性（见 图 2）

**6 处实质登记**（漏任一处 ⇒ 渲染退化）：

| # | 文件 | 位置 | 动作 |
|---|---|---|---|
| F-1 | `apps/web/src/components/agent/agentTaskProgress.ts` | `TaskItemStatus` 联合类型 | 加 `'awaiting_action'` |
| F-2 | 同上 | `KNOWN_ITEM_STATUSES` | 加 `'awaiting_action'`（H-2） |
| F-3 | `apps/web/src/components/agent/turnChecklistView.ts` | `STATUS_LABEL` | 加 `awaiting_action: '等你处理'` |
| F-4 | 同上 | `STATUS_RANK` | 加 `awaiting_action: 1`（与 `pending`/`failed` 同级：不排在「进行中」之后位） |
| F-5 | `apps/web/src/components/agent/AgentTaskProgressCard.vue` | `statusLabel` 表 | 加 `awaiting_action: '等你处理'` |
| F-6 | `apps/web/src/components/agent/agentCanvasOutputs.ts` | `mapTaskStatus` | `case 'awaiting_action': return 'failed'`（H-5） |
| ~~F-7~~ | ~~`apps/web/src/components/agent/taskProgressReconcile.ts`~~ | ~~`shouldFinishTaskCard`~~ | ⛔ **已移除**（实施期验证为**无效改动**，见 §4.5）⇒ 该文件**只留注释**（零行为影响），不列入实质改动面 |

**5 处「自然正确」面**（**不登记即正确**，但须由判据钉住，防未来重构时被误加）：

| # | 位置 | 期望行为 |
|---|---|---|
| N-1 | `agentTaskProgress.ts` `TERMINAL_STATUSES` | **不含** `awaiting_action`（H-1） |
| N-2 | `agentTaskProgress.ts` `formatTaskProgressLine` 的 `current` | **不选** `awaiting_action`（H-3） |
| ~~N-3~~ ⇒ **F-8** | `executionTraceReducer.ts` running/retrying 分支 | **不命中** ⇒ 不显示「（重试中）」（H-4）✅ 原判据成立；⚠️ 但实施期审计发现**另一分支**：三分支外 ⇒ 新建 step 留 `running` ⇒ `finalizeExecutionTrace` 兜底翻 `done` ⇒ **假「完成」**（§4.6）⇒ 已归位 |
| ~~N-4~~ ⇒ **F-9** | `turnTimeline.ts` running/retrying 分支 | **不命中**（H-4）✅ 原判据成立；⚠️ 但实施期审计发现**else 分支** ⇒ `awaiting_action` 落 `'done'` ⇒ **假「完成」**（§4.6）⇒ 已归位 |
| N-5 | `taskProgressReconcile.ts` `synthesizeSummary` | **不计入** success/failed/needsUser/skipped（非终态汇总） |

### 4.4 判据表

| 判据 | 断言 | 落点 | 等级 |
|---|---|---|---|
| **D-1** | `needs_repair` + `generate` 步（零 autoEligible）⇒ 投影 `awaiting_action` | `pi-events.delivery-execution.test.ts`（**接线层**：`deliveryExecutionTaskEvents` 产出帧） | MUST |
| **D-2** | `needs_repair` + `render` 步（有 autoEligible）⇒ 投影 `retrying`（**既有行为不变**） | 同上 | MUST |
| **D-3** | `needs_repair` + `timeline`/`trim` 步（有 autoEligible）⇒ `retrying` | 同上 | MUST |
| **D-4** | 既有回归锁：`needs_repair` ⇒ **不得** `needs_user` | 同上（**既有用例不改**） | MUST |
| **D-5** | `awaiting_user` 事务态 ⇒ 仍 `needs_user`（**既有终态语义不变**） | 同上（**既有用例不改**） | MUST |
| **D-6** | 前端：`awaiting_action` ∈ `KNOWN_ITEM_STATUSES` ∧ ∉ `TERMINAL_STATUSES` | `apps/web/src/components/agent/agentTaskProgress*.test.ts` | MUST |
| **D-7** | 前端：`formatTaskProgressLine` 的进度行**不含**「正在生成」（`awaiting_action` 项不被选为 current） | 同上 | MUST |
| **D-8** | 前端：`mapTaskStatus('awaiting_action')` ⇒ `'failed'`（**不得** `'running'`） | `agentCanvasOutputs` 测试 | MUST |
| **D-9** | 前端：`applyRunInterrupted`（回合中断）**不得**把 `awaiting_action` 收敛成 `failed`/`skipped`（该状态跨回合仍成立 —— 用户还没动手） | `agentTaskProgress.test.ts` | MUST |
| **D-10** | 前端：清单文案表含 `awaiting_action` ⇒ 「等你处理」（**词表外值不得静默渲染**） | `turnChecklistView` 测试 | MUST |
| **D-11** | 服务端：`awaiting_action` **不得**进 `deliveryExecutionTaskStatus` 的返回类型联合的**终态**分支 | 类型层（`tsc --noEmit`） | SHOULD |
| **D-12** | `turnTimeline`：`awaiting_action` 项（带 `nodeId`）⇒ artifact.status = `'failed'`（**不得** `'done'`），`task_list` / `task_update` 双入口同口径 | `turnTimeline.test.ts` | MUST |
| **D-13** | `executionTraceReducer`：`applyTaskUpdate('awaiting_action')` + 重放 `task_list` ⇒ step.status = `'waiting_user'`（**不得**经 finalize 兜底成 `'done'`） | `executionTraceReducer.test.ts` | MUST |

⚠️ **判据落点纪律**：D-1/D-2/D-3 打在 **`deliveryExecutionTaskEvents`（接线层，产出真实 task_list 帧）**，
而非只测纯函数 —— 缺陷发生在**投影被消费**的路径上（纯函数层已证明过这种错位：L1 单 M2）。

### 4.5 实施期自审抓到的第 5 处缺陷（原 F-7 / 原 D-9 已作废）

**原 F-7**：`shouldFinishTaskCard` 里加 `if (mapped === 'awaiting_action') continue`。
**原 D-9**：断言「`awaiting_action` 项不阻挡任务卡收尾」。

**问题**：变异自检 M-5（删掉这行 `continue`）**未转红** ⇒ 追因发现
`continue` 与「不写」在 `for` 循环里**行为等价**（`continue` 仅跳过其后语句，而其后无语句）
⇒ **这行是零行为影响的噪音**，只会制造「已加固」的**虚假安全感**；
且只要它在，未来开发者把 `awaiting_action` 加进 running/pending/retrying 阻挡集也**永远不会生效**
⇒ 这行反而**遮蔽**了真正的防线。

**处置**：
1. ⛔ **移除 F-7 的代码**（`taskProgressReconcile.ts` **零行为改动**，只留注释说明 H-6 语义 +
   显式警告「⛔ 未来重构不得把 `awaiting_action` 加进阻挡集」）。
2. ♻️ **D-9 改写**到 `applyRunInterrupted`（`agentTaskProgress.ts`）—— 该处**有真实行为分支**
   （`running|retrying ⇒ failed` / `pending ⇒ skipped`）⇒ 判据可咬住变异（M-5 改为把
   `awaiting_action` 并入 running/retrying 分支 ⇒ 转红 ✔）。

**通用教训**：⭐ **「防御性登记」若在语义上与默认行为等价 ⇒ 它不是防线，是噪音**
⇒ 必须问「删掉它，行为变不变？」变 ⇒ 真防线；不变 ⇒ 只留注释（并确保注释说明了约束）。
同理，**变异定义必须命中真实的行为分支** ⇒ 「删掉等价语句」这类变异**永远不该转红**，
拿它当判据有效性证据是自欺。

### 4.6 实施期消费面审计追加：两处假「完成」归位（F-8 / F-9）

初版规格把 `executionTraceReducer` / `turnTimeline` 的 running/retrying 分支判为「自然正确」
（N-3/N-4 ⇒ 不显示「重试中」）—— **该判据成立，但只审了 running 分支**。
实施期把 `awaiting_action` 全部消费面过一遍时，发现**另外两条分支**会把它翻成假「完成」：

| # | 位置 | 缺陷映射 | 归位 |
|---|---|---|---|
| **F-8** | `turnTimeline.ts` `applyTimelineEvent('task_list'\|'task_update')` 的 status 三分支 | `awaiting_action` 不命中 `failed`/`needs_user`、不命中 `running`/`retrying` ⇒ 落 else ⇒ **`'done'`** ⇒ artifact 卡显示「查看结果 ↗ / 消耗积分」 | 并入 `needs_user` 同类 ⇒ `'failed'` |
| **F-9** | `executionTraceReducer.ts` `applyTaskUpdate` 的三分支 | `awaiting_action` 全不命中 ⇒ 新建 step 留 `'running'` ⇒ `finalizeExecutionTrace` 兜底 `completeStep` ⇒ **`'done'`** ⇒ 执行轨迹「✓ 完成」 | 并入 `needs_user` 同类 ⇒ `'waiting_user'` |

**可达性取证（决定纳入同单但不扩面）**：
- delivery `task_list` 帧由 `agent.service.ts` **直接 `queue.push` 到 SSE**（`deliveryExecutionTaskEvents`），
  **无 `gSeq`** ⇒ 不进 `executionEvents`（`agent.service.ts:3563` 的落库门槛依赖 `typeof ev.gSeq === 'number'`）
  ⇒ 刷新重放 `replayExecutionTraceEvents` 拿不到；
- 帧 items **无 `nodeId`**（`pi-events.ts:763` 仅 `id/title/status/activeForm/errorHint`）⇒ turnTimeline 产物分支不进；
- 前端 `AgentSideRail` 收到 `task_list` 后**只对 `task_update` 调 `trackTaskUpdate`**
  ⇒ executionTrace 实时写入路径也不进。

⇒ **两处当前均不可达**，零回归风险；但映射本身是**真错误**（不是 §4.5 那种等价噪音）：
「删掉归位，行为会变」（判据 RED 4/4 实测拿到 `'done'`）⇒ 是真防线。
本单主题即「状态诚实化」，若只修主链而留两处相反信号，未来接线（产物回链 / 帧落库）即复发
⇒ 同单归位，各 1 行生产代码 + 判据 D-12/D-13 + 变异 M-7/M-8（均按预期转红 ✔）。

**F-8 刻意不改 `errorText`**：`upsertArtifact` 在 `status === 'failed'` 时无论传入何值都兜底
「生成失败，可重试」⇒ 加 `|| item.status === 'awaiting_action'` 与默认行为**等价**（§4.5 教训）⇒ 不加。

## 5. 架构与契约（见 图 1）

**图 1 · 失败步状态投影决策树 —— 「有没有自动动作」是唯一的分岔点，且缺省步键时保守保持既有行为**

```mermaid
flowchart TD
    A["失败步 failed"] --> B{"事务态"}
    B -->|running| C["投影 failed"]
    B -->|awaiting_user| D["投影 needs_user（终态·既有）"]
    B -->|needs_repair| E{"该步有 autoEligible 动作？"}
    E -->|是| F["投影 retrying（非终态·既有）"]
    E -->|否| G["投影 awaiting_action（非终态·新增）"]
    E --> H["口径：repairActionsForStep 步键 .some autoEligible"]
    G --> I["前端 6 处登记 + 5 处自然正确"]
    I --> J["清单显示 等你处理"]
    J --> K["用户在画布手动重试素材 ⇒ A1 复活"]
```

**契约**：`deliveryExecutionTaskStatus(stepStatus, executionState, stepKey?)`
第三参**可选**：缺省时**保守投 `retrying`**（保持既有行为 ⇒ 既有测试一字不改 ⇒ 零回归）。
生产唯一调用点 `deliveryExecutionTaskEvents` **必传** `s.key`。

## 6. 前端登记面（见 图 2 / 图 3）

**图 2 · 词表层与呈现层的登记面 —— 漏任一处即渲染退化（值被降级成 `pending` / 文案回退成机器词）**

```mermaid
flowchart LR
    A["服务端 task_list 帧 status"] --> B["词表层 agentTaskProgress"]
    B --> C["F-1 TaskItemStatus 类型"]
    B --> D["F-2 KNOWN_ITEM_STATUSES"]
    B --> E["N-1 TERMINAL_STATUSES 不含"]
    A --> F["呈现层 turnChecklistView"]
    F --> G["F-3 文案 等你处理"]
    F --> H["F-4 排序 1"]
    A --> I["卡片层 AgentTaskProgressCard"]
    I --> J["F-5 文案 等你处理"]
```

图 2 覆盖**词表层与呈现层**（值会不会被丢弃、文案会不会回退成机器词）；
**映射层与收尾层**（画布上怎么显示、进度行说什么、回合中断怎么收敛）见图 3。

**图 3 · 映射层与收尾层的登记面 —— 决定「画布上怎么显示」「卡片何时结束」「进度行说什么」**

```mermaid
flowchart LR
    A["服务端 task_list 帧 status"] --> B["画布输出 agentCanvasOutputs"]
    B --> C["F-6 映射 failed 不 running"]
    A --> D["进度行 formatTaskProgressLine"]
    D --> E["N-2 不选为 current"]
    A --> F["轨迹标签 executionTrace / turnTimeline"]
    F --> G["N-3 N-4 不显示重试中"]
    A --> H["终态汇总 synthesizeSummary"]
    H --> I["N-5 不计入终态汇总"]
    A --> J["回合中断 applyRunInterrupted"]
    J --> K["D-9 不得收敛成终态"]
```

## 7. 数据与状态变更

| 面 | 变更 | 说明 |
|---|---|---|
| 画布数据 | **零** | 不新增节点字段、不改 `canvasData` 形状 ⇒ 不触发 P1-C 治理通道 |
| DB | **零** | 无 migration |
| API | **零** | 无新端点、无新参数 |
| 事务状态机 | **零** | `needs_repair` / `awaiting_user` 语义不动 |
| 事件载荷 | `task_list` 的 `items[].status` **取值域扩大 1 个** | 既有 7 值消费者全部兼容（前端已登记） |
| 前端词表 | +1 值 `awaiting_action` | 非终态 |

## 8. 纯函数与算法

```
deliveryExecutionTaskStatus(stepStatus, executionState, stepKey?):
  if stepStatus == "done"    → "done"
  if stepStatus == "running" → "running"
  if stepStatus == "failed":
      if executionState == "needs_repair":
          if stepKey 存在 且 该步无 autoEligible 动作 → "awaiting_action"
          else → "retrying"            # 缺省 stepKey ⇒ 保守保持既有行为
      if executionState == "awaiting_user" → "needs_user"
      else → "failed"
  else → "pending"
```

**判定式**（复用 E-4 唯一口径，**零新逻辑、零硬编码步名**）：

```
该步有 autoEligible 动作 ⟺ repairActionsForStep(stepKey).some(a => a.autoEligible)
```

## 9. 文件级改动清单

| 文件 | 改动 | 判据 |
|---|---|---|
| `apps/server/src/agent/pi-runtime/pi-events.ts` | `deliveryExecutionTaskStatus` 加第三参 + 条件化；`deliveryExecutionTaskEvents` 传 `s.key`；导入 `repairActionsForStep` | D-1…D-5 |
| `apps/server/src/agent/pi-runtime/pi-events.delivery-execution.test.ts` | **新增**用例（既有用例一字不改） | D-1…D-5 |
| `apps/web/src/components/agent/agentTaskProgress.ts` | F-1、F-2 | D-6 |
| `apps/web/src/components/agent/turnChecklistView.ts` | F-3、F-4 | D-10 |
| `apps/web/src/components/agent/AgentTaskProgressCard.vue` | F-5 | D-10 |
| `apps/web/src/components/agent/agentCanvasOutputs.ts` | F-6 | D-8 |
| `apps/web/src/components/agent/taskProgressReconcile.ts` | **零行为改动**（仅注释：说明 H-6 语义 + 警告不得把 `awaiting_action` 加进阻挡集） | D-9（落在 `applyRunInterrupted`） |
| `apps/web/src/components/agent/*.test.ts` | 新增/改写用例 | D-6…D-10 |

⚠️ **禁止改动**：`packages/shared/src/deliveryRepair.ts`（并行 PR 冲突面）、`apps/server/src/agent/delivery-runner.service.ts`（同上）。

## 10. 测试策略

1. **判据先红**：先写 D-1…D-10 ⇒ 必须**在缺陷形态下转红**（判据打在真实路径上）。
2. **变异自检**（证明判据咬得住）：

   | # | 变异 | 预期转红 |
   |---|---|---|
   | M-1 | 去掉条件化（回到一律 `retrying`） | D-1 |
   | M-2 | 把 `awaiting_action` 加进 `TERMINAL_STATUSES` | D-6 |
   | M-3 | 从 `KNOWN_ITEM_STATUSES` 删掉 `awaiting_action` | D-6 |
   | M-4 | `mapTaskStatus` 把 `awaiting_action` 映射成 `'running'` | D-8 |
   | M-5 | 回合中断把 `awaiting_action` 并入 running/retrying 分支（收敛成终态） | D-9 |
   | M-6 | `formatTaskProgressLine` 的 `current` 选取集加入 `awaiting_action` | D-7 |
   | M-7 | `turnTimeline` 归位回滚（`awaiting_action` 落 else ⇒ `'done'`） | D-12 |
   | M-8 | `executionTrace` 归位回滚（`awaiting_action` 留 running ⇒ finalize 翻 `'done'`） | D-13 |

3. **类型面**：vitest 只转译不类型检查 ⇒ **必须补 `tsc --noEmit`**（shared/server/web 各一次）。
4. **前端设计体系守卫**：改 `apps/web` 后必须跑 `design-token.test.ts`（本单不改样式 ⇒ 仅作回归保险）。
5. **全量回归**：`packages/shared` / `apps/server` / `apps/web` 三处 vitest 全绿（**分批跑**，避免 broker 耗尽）。
6. **生产取证**（部署后）：判据 = 真实会话走 generate 失败 ⇒ 清单显示「等你处理」而非「重试中」。

## 11. 风险

| # | 风险 | 处置 |
|---|---|---|
| R-1 | ⛔ **既有回归锁被误推翻**（把 `needs_repair` 一律改 `needs_user`） | 判据 D-4 保留；且新增值 ≠ `needs_user` ⇒ 结构上不可能误推翻 |
| R-2 | 词表登记漏一处 ⇒ 前端按 `pending` 降级 ⇒ **退化成新假信号** | §4.3 清单穷举 + D-6/D-8/D-9/D-10 覆盖 4 个高危面 + 变异 M-3 |
| R-3 | 前后端不同步上线 ⇒ 服务端先投新值 ⇒ 前端按 `pending` 降级 | **同一 PR 内原子交付**；部署顺序 = 同一镜像 ⇒ 无版本错配窗口 |
| R-4 | 与并行 PR 冲突 | 改动面与 #1133/#1134/#1135 **零文件重叠**（已核对） |
| R-5 | 「等你处理」但用户不知道做什么 | **已知边界**：`errorHint` 已带失败 clip 标识（`镜头节点生成失败:v1`）；完整可执行引导属 G-1b（用户拍板「零付费替换」路径）⇒ 本单只做状态诚实，不越界改 G-1b |
| R-6 | 回合中断时「等你处理」被并入终态汇总 | **已知边界**：`applyRunInterrupted` 既有语义（非本单引入）⇒ 不扩范围，登记备查 |
| R-7 | `awaiting_action` 与事务态 `awaiting_user` 混淆 | **命名硬约束**：状态值用 `awaiting_action`（动作），事务态保持 `awaiting_user`（人）⇒ 同文件不同层，判据 D-4/D-5 双锁 |
| R-8 | 「防御性登记」制造**虚假安全感** | 原 F-7 已移除（§4.5）：与默认行为等价的加固行是噪音且**遮蔽**真防线 ⇒ 只留注释 + 由 D-9 在真实行为分支上钉住 |
| R-9 | 消费面审计只审「显示重试中」而漏「显示完成」 | §4.6：补审 else/兜底分支 ⇒ F-8/F-9 归位 + D-12/D-13 + M-7/M-8；两处当前不可达但映射真错 ⇒ 同单修，零回归 |

## 12. 路线图

1. 阶段 0（本单前置，已完成）：回代码核实缺陷真实路径 + 等价物检索（E-1…E-9）。
2. 阶段 1：判据 RED（服务端 D-1…D-5 + 前端 D-6…D-10）。
3. 阶段 2：GREEN（服务端 1 文件 + 前端 5 文件）。
4. 阶段 3：验证（变异自检 6/6 + `tsc --noEmit` ×3 + 全量分批 + 静态门禁）。
5. 阶段 4：合并 / 部署 / 生产取证（**需用户单独授权**）。

## 13. 配图自检

- 图 1：决策树 ≤ 12 节点？实际 11 ⇒ 合规；判定节点用 `{"…？"}` ⇒ 合规；无 `<br/>`、无 `()` ⇒ 合规。
- 图 2：实绘 10 节点（≤ 12）✔；图 3：实绘 11 节点（≤ 12）✔
  ⚠️ 原稿曾画 18 节点（超限）且正文写了「实绘 11 节点」的**不实陈述** ⇒ 已按 §3.1「超了拆图（总览 + 细节）」
  拆成 图 2（词表层与呈现层，10 节点）+ 图 3（映射层与收尾层，11 节点）。
- 图注格式 `**图 N · 说明**` 独立行；§0 已登记图号；正文已交叉引用（§4.2 见 图 1、§4.3 见 图 2、§5 见 图 1）。
