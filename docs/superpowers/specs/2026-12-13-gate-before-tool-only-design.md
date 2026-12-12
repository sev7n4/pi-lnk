# 门禁能力/可见性解耦（L1）设计规格

> 承接 `2026-12-12-gate-toolset-restore-rootfix-design.md`（L0/L2/L3/L4，已合并 `916a6f59`）。
> 本单做 **L1**：把 plan 门禁的能力边界从「物理摘 schema」彻底移到「调用前阻断」，让声明集**恒定不变**。

## 0. 配图索引

| 图号 | 类型 | 说明 | 章节 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 门禁机制解耦前后对比（双路径耦合 → 单一阻断） | §5 | 理解 L1 为何是结构性根治而非又一层补丁 |
| 图 2 | 内嵌 Mermaid | pending/execute 状态机下的「声明集恒定 vs 能力阻断」时间线 | §6 | 主场景验收基准 |

## 1. 目标

1. **声明集恒定**：plan 门禁**不再物理摘除**任何工具的 schema ⇒ 声明集在会话生命周期内**零写入** ⇒
   「写工具永久不可见」这一类缺陷**结构性不可能**发生（而非修好某个 bug）。
2. **能力门禁不降级**：pending 态调用 gated 写工具**仍被 fail-closed 阻断**（唯一解锁 = 用户确认），
   阻断语义与现状**逐条等价**。
3. **模型认知永不漂移**：工具始终在模型列表里 ⇒ 模型不可能再得出「本会话没有写/生成工具」这种与事实相反的结论。

## 2. 范围（含明确不做）

### 2.1 本单做

- 动态窄化/还原路径**下线**（默认）：`after_tool` 窄化、`before_run` 收敛、窄化记账（`narrowedRemoved` /
  `everNarrowed` / `restoredTools`）不再产生。**代码保留但默认不可达**——
  `PI_RUNTIME_PLAN_TOOLSET_NARROW=true` 时旧窄化路径**完全可达**（回滚态，L0 已修对 ⇒ 无事故面）。
- `before_tool` 门禁升级为**唯一能力防线**：保留 fail-closed 判定，**强化拒绝文案**（reason code 纪律）。
- **存量窄化态迁移**：生产盘上已落盘的窄化 lane config，在 resume 时被**幂等投影重算**收敛回
  `base ∪ activated`（复用 #914 `healToolsetOnResume`，已生产验证）。
- **披露语义同步改写**：pending 态披露从「工具已被临时移除」改为「工具仍在列表、但被门禁阻断」；
  `tool_search` 的 gateHint miss 文案同步改写（禁造数 + 语义诚实）。
- **回滚出口**：新增独立 env 开关 `PI_RUNTIME_PLAN_TOOLSET_NARROW`（默认 `off` = 不窄化），
  可单独回到旧行为而不必关掉整个门禁。

### 2.2 本单不做（明确排除）

- **不做 L2'（门禁改 `before_tool` 之外的第二机制）**：不引入 `ToolExposure` 五态改造（上游已有，但本仓
  `LnkpiTool` 未接 exposure 字段 ⇒ 改造面覆盖全部 54 个工具，超出本单范围，且不解决本事故）。
- **不删 `healToolsetOnResume`**：它是存量窄化态的唯一迁移手段，且本身零缺陷（生产已验证）。
- **不改 tool_search 的候选池/打分/阈值语义**：只改 miss 文案。
- **不动 prompt-registry**：L6 的 3200 字符硬线是**规则文案**预算，与工具 schema 体积无关（§4.3 实测澄清）。
- **不合并 `generation-gate`（HITL）**：两者语义不同（节点级 SSOT vs transcript 快照），本仓既有规范明确不合并。

## 3. 与既有规格的关系

| 既有规格 | 关系 |
|---|---|
| `2026-12-12-gate-toolset-restore-rootfix-design.md`（L0/L2/L3/L4） | **显式修订**：L0 把「记账驱动的还原」改对；L1 把**记账本身**删掉。L0 修 bug，L1 消除 bug 的结构性成因。 |
| `2026-12-07-plan-gate-state-disclosure-design.md` | **显式修订**：披露条件与措辞随语义变化（见 §4.2）。 |
| `2026-11-16-b1-gate-toolset-narrow-plan.md`（B-1 窄化） | **默认下线**：B-1 的窄化机制保留代码但默认关闭（`PI_RUNTIME_PLAN_TOOLSET_NARROW=off`）。 |
| `2026-10-10-plan-gate-design.md` | **不变**：`before_tool` fail-closed 判定、豁免名单、唯一解锁路径全部保留。 |

## 4. 规范与判据

### 4.1 上游与生态等价物检索（先吃满上游，不重复造轮子）

| # | 来源 | 机制 | 语义要点 | 对本单的结论 |
|---|---|---|---|---|
| E1 | `vendor/…/coding-agent/src/core/extensions/types.ts:494-510` | `ToolExposure` 五态（`direct`/`model-only`/`codemode`/`deferred`/`hidden`）；**"The active tool set (`getActiveTools`/`setActiveTools`) is the set declared to the model."** | 上游把**能力边界表达为「模型可见性」**：`hidden`=注册但不可达，`deferred`=延迟可搜 | 「schema 保留」在上游就等于**不调 `setActiveTools`**；上游范式本身就是物理摘除 ⇒ 本仓沿用上游范式就是沿用事故面 |
| E2 | `vendor/…/coding-agent/src/core/extensions/types.ts:494-496` | "Callable" means callable **from other tools** through `ctx.executeTool()` | `model-only` = 模型可调、别的工具不可调 | 上游五态里**没有**「模型可见但调用被拒」这一态 ⇒ 该空缺由 hook 层补（E3） |
| E3 | `vendor/…/agent/src/harness/agent-harness.ts:464` | `before_tool` hook 契约：`result: { args?; block?: { reason: string; terminate?: boolean } }` | 上游**原生**支持调用前阻断 | L1 所需机制**上游已有** ⇒ 不新建机制（接线优先） |
| E4 | `vendor/…/extensions/tool-search/tool.ts:191-206` | `isSearchable(exposure)` 只认 `codemode`/`deferred`；候选池 = `getAllTools() ∩ isSearchable ∩ 未激活` | `tool_search` **找不回常驻工具**（本仓生产实测 8 次 miss 全 `gateHint=false`） | 常驻写工具的可见性**不能**靠 tool_search 兜底 ⇒ 摘了就真没了 |
| E5 | `vendor/…/examples/extensions/plan-mode/index.ts` | `toolsBeforePlanMode = pi.getActiveTools()` 快照 → `pi.setActiveTools(toolsBeforePlanMode)` 整体替换 → `persistState()` 落 custom entry | 上游 plan mode 是**用户显式切换模式**（离散、一次性、用户主导） | 上游范式的前提是「模式切换」，本仓是「确认卡点」⇒ 前提不成立（§4.1.1） |
| E6 | Codex | `sandbox_mode`（能力边界）× `approval_policy`（何时问你）**双正交开关**；工具**始终在列表** | 能力边界与询问策略解耦 | 行业主流范式：**能力门禁不靠隐藏实现** ⇒ L1 对齐此范式 |
| E7 | Claude Code | 工具始终在列表 + permission 机制拒绝调用 + **reason code** 措辞纪律（说清「为何被拒」「何时恢复」） | 拒绝必须自解释 | L1 的 block reason 必须按此纪律改写 |
| E8 | 本仓 `gate/generation-gate.ts` | `before_tool` HITL 门禁（与 plan gate 并存不合并） | 本仓既有范式：能力门禁走 `before_tool` | L1 沿用同一 hook 面，无新机制 |
| E9 | 本仓 `gate/plan-gate-wiring.ts` `healToolsetOnResume`（#914） | 幂等投影重算 `base ∪ activated`，零偏差零写盘 | 生产已验证（seq=11551 heal 得 46 = base 44 + activated 2） | **存量窄化态迁移的现成手段**，直接复用 |
| E10 | 本仓 `services/pi-runtime/src/tools/tiering.ts:223-229` | `getGateState` 仅用于 miss 文案的诚实披露 | 本仓既有「禁造数」纪律：状态从既有数据面派生 | 披露/gateHint 文案改造**不得引入新状态面** |
| E11 | 本仓 `gate/plan-gate.ts` `PLAN_GATED_TIERS` / `PLAN_EXEMPT_TOOLS` | gated = {gen, destructive, graph_batch, write_light}；豁免 = {todo_write, spawn_subagent} | 判定口径 | L1 **不动**这两个集合（判定等价性硬要求） |

#### 4.1.1 为何上游范式不适用于本仓（关键论证）

上游 plan mode 的前提是**模式切换**：用户显式进入/退出 plan 模式 ⇒ 声明集切换是**离散的、用户主导的、
可预期的**⇒ 一个快照 + 整体替换即可，**无需记账**。

本仓 plan gate 的语义是**确认卡点**：`propose_plan` 工具在**阻塞等待**用户点确认期间禁止写画布；
用户的选择（execute / keep / refine / timeout）**在同一会话内反复翻转**声明集，且翻转时机由
**模型工具终态**驱动而非用户显式命令 ⇒ 必须记账 ⇒ 记账可被覆写 ⇒ **事故面**。

⇒ 结论：不是「上游实现有 bug」，而是「上游范式的前提在本仓不成立」。L1 = 换范式，不是打补丁。

### 4.2 披露语义规范（禁造数 + 语义诚实）

| 场景 | 旧文案（窄化语义） | L1 新文案（阻断语义） |
|---|---|---|
| pending 态披露 | 「已被**临时**从你的可用工具列表移除」 | 「工具**仍在你的列表**里，但当前被门禁**阻断**——调用会被拒绝」 |
| pending 态 tool_search miss | 「常驻工具因方案待确认被门禁临时隐藏，tool_search 搜不到它们」 | 「常驻工具本来就在你的列表里，**不需要搜索**；当前被门禁阻断」 |
| 解锁态披露 | 「已恢复到你的可用工具列表」 | 「门禁已解除，现在可以直接调用」（工具本就在列表，无需「恢复」） |

**禁止**：任何「已被移除 / 不在列表 / 搜不到 / 隐藏」等在 L1 语义下不成立的措辞；
任何编造计数（如「本轮已发生 N 次无效搜索」）。

**豁免**：窄化开关**打开**（回滚态）时，披露文案**仍用旧语义** ⇒ 披露层按「实际是否真被摘」分支，
不硬编码单一措辞。

### 4.3 token 代价实测（硬数据，非估计）

本地真实装配（`resolveToolsWithClient`，与生产同 commit 同装配路径；本地 54 工具，生产 46）：

| 口径 | 数值 |
|---|---|
| gated 工具数 | **27**（占工具总数 50%） |
| gated 声明集体积（schema + description） | **25898 字符** |
| 全部声明集体积 | 44919 字符 |
| gated 占比 | **57.7%** |
| 摘除 gated 可省（粗估 ÷3.5） | **~7399 token / 请求**（全量 ~12834 token） |
| tier 分布 | `write_light` 18（18937 字符）/ `gen` 5（4018）/ `graph_batch` 2（2163）/ `destructive` 2（780） |

**L1 的代价窗口精确到「pending 且模型仍在发请求」**：pending 态模型通常处于 `propose_plan` **阻塞等待**
态（不产生新请求 ⇒ 无 schema 发送 ⇒ 零代价）；真实代价出现在 `keep`/`refine`/`timeout` 之后模型继续
同 run 工作、而门禁仍 pending 的窗口。

**澄清（避免误判）**：L6 的 `STATIC_BUDGET_CHARS = 3200` 是 **prompt-registry 规则文案**的字符预算，
与工具 schema 体积**完全无关** ⇒ L1 不触碰 L6 硬线、不需要改 prompt-registry。

### 4.4 判据（可验收，逐条对应 §9 改动）

> **判据纪律**（承接 L0 教训）：每条判据必须打在**缺陷真实发生的代码路径**上；路径上若有短路/早退，
> 判据会「因错误原因通过」⇒ 假绿。本单判据**全部**打在 `before_tool` / `after_tool` / `resume` 生产形态上。

| # | 判据 | 落点 |
|---|---|---|
| **L1-1** | pending 态下 gated 工具**仍在声明集**（声明集零变化、零写盘） | `after_tool` 窄化点已下线 ⇒ 断言 `setActiveTools` **从未被调用** |
| **L1-2** | pending 态调用 gated 写工具 ⇒ `before_tool` **block**（fail-closed），reason 含恢复路径 | `before_tool` 生产形态 |
| **L1-3** | execute（用户确认）后调用 gated 写工具 ⇒ **不被 block** | `after_tool`(execute) → `before_tool` 联动 |
| **L1-4** | 豁免工具（`todo_write`/`spawn_subagent`）在 pending 态**不被 block** | `before_tool` 生产形态 |
| **L1-5** | **存量窄化态迁移**：盘上 lane config = 窄化集 ⇒ resume 后收敛到 `base ∪ activated`（写工具全部回来） | `healToolsetOnResume` 生产路径 |
| **L1-6** | pending 态披露**含**「仍在列表/被阻断」语义且**不含**「移除/不在列表」 | 披露纯函数 |
| **L1-7** | `tool_search` miss 的 gateHint **不含**「临时隐藏/搜不到」 | `tiering.ts` 文案 |
| **L1-8** | 窄化开关 `=true` ⇒ **恢复旧窄化行为**（可回滚） | `after_tool` 生产形态 |
| **L1-9** | 窄化开关缺省（`off`）⇒ 全程**零** `setActiveTools` 调用 | 全链路计数 |
| **L1-10** | **多轮序列零写入**：`pending→execute→keep→execute` 反复切换 ⇒ 声明集**始终零写盘**（窄化开关关闭时） | 全链路写盘计数（最硬的行为判据） |
| **L1-11** | **门禁解除信号端到端**：execute 后注入「门禁已解除」披露，且**只注入一次**（消费即清） | 接线层 + **生产派生函数**（非替身） |
| **L1-12** | **披露注入的接线层断言**：pending 态（`narrowed=false`）时 `transform_context` **必须**注入待确认披露 | 接线层（变异自检 M2 实证：纯函数层判据够不到接线层的条件判断 ⇒ 假绿） |

## 5. 架构与契约

### 5.1 机制解耦前后对比（见 图 1）

当前（L0 后）：**同一条机制**同时承担两件事——

- 能力门禁：`before_tool` block（fail-closed，**正确性**）
- token 优化：`applyToolsetOverlay` 物理摘 schema（fail-open，**优化**）

两件事共用「gated tier 集合 + 会话状态」，且**优化侧失败会污染能力侧**：一旦还原不发生，
写工具永久不可见 ⇒ 能力门禁**事实上失效**（模型无法写画布）。

L1：能力门禁**独占** `before_tool`；声明集**恒定**（零写入）⇒ 优化侧不存在 ⇒ 不可能污染能力侧。

**图 1 · 门禁机制解耦前后对比**——左图的「能力」与「优化」共用一条有状态链路 ⇒ 链路的任何缺陷都会同时摧毁两者；右图把能力完全交给无状态的 `before_tool` 判定、把优化整条移除 ⇒ 能力侧不再有任何可变状态可失败。
```mermaid
flowchart LR
  subgraph BEFORE["现状（L0 后）：双职责耦合于一条有状态链路"]
    P1["plan pending"] -->|模型调用| B1["before_tool block<br/>（fail-closed·能力）"]
    P1 -->|工具终态| N1["applyToolsetOverlay<br/>物理摘 schema（fail-open·优化）"]
    N1 -->|记账| M1["narrowedRemoved<br/>（进程内存·可变状态）"]
    M1 -->|execute| R1["还原（依赖记账）"]
    R1 -.->|记账丢失/被覆写| X1["写工具永久不可见<br/>⇒ 能力门禁事实失效"]
  end
  subgraph AFTER["L1：能力独占无状态判定，声明集恒定"]
    P2["plan pending"] -->|模型调用| B2["before_tool block<br/>（fail-closed·唯一能力防线）"]
    P2 -->|工具终态| N2["仅写任务账本<br/>（无声明集写入）"]
    B2 -->|execute 解锁| B3["放行·直接可调"]
  end
```

## 6. 打样/主场景规格

### 6.1 主场景：待确认 → 确认 → 写画布（见 图 2）

**图 2 · pending/execute 状态机下的「声明集恒定 vs 能力阻断」时间线**——「工具是否可用」由**门禁状态**决定而**不再由声明集形状**决定：声明集在整条时间线上**一条写入都没有**，阻断（pending）与放行（execute）都由 `before_tool` 单点判定 ⇒ 修复前那种「execute 已确认但写工具仍不可见」的形态**在结构上不再可能**。
```mermaid
sequenceDiagram
  participant M as 模型
  participant T as before_tool
  participant S as 声明集
  M->>M: propose_plan（阻塞等待用户）
  Note over S: 声明集 = base ∪ activated（恒定）
  M->>T: 尝试调 set_node_text（pending）
  T-->>M: block + reason（门禁阻断·说明恢复路径）
  Note over S: 零写入
  M->>M: 用户点「开始执行」⇒ decision=execute
  M->>T: 调 set_node_text
  T-->>M: 放行·直接执行
  Note over S: 零写入（execute 不再触发任何声明集变更）
```

**验收基准（逐条可观测）**：

| 步骤 | 期望 |
|---|---|
| pending 态 | 声明集**零变化**；`pi.lane.config` **无新写入** |
| pending 态调用写工具 | 被 block，reason 含「仍在列表/被阻断」+ 恢复路径 |
| execute 后调用写工具 | **放行**，写盘成功 |
| 全程 | `pi_runtime_toolset_gate_narrow_total` 增量 **= 0**（窄化完全下线） |
| 全程 | `pi_runtime_plan_gate_blocked_total` 按实际阻断次数递增 |

### 6.2 存量窄化态迁移场景

**输入**：生产盘上 lane config 是窄化集（如 27 个工具，缺 19 个写工具）⇒ 会话 resume。

**期望**：`healToolsetOnResume` 幂等投影重算 ⇒ 收敛到 `base ∪ activated` ⇒ 写工具**全部回来**；
零偏差时**零写盘**。

## 7. 数据与状态变更

| 状态 | 变化 |
|---|---|
| `plan-gate.ts` 记账（`toolsetNarrowed`/`narrowedRemoved`/`everNarrowed`/`restoredTools`） | **下线**（窄化开关关闭时恒空）；API 保留但仅回滚态使用 |
| `plan-gate.ts` 新增 `unblocked` | **新增**：门禁解除一次性信号（`markPlanDecision(key,"execute")` 置位，消费即清）——L1 下工具从未被移除 ⇒ 旧的「已恢复工具」信号恒不产生 ⇒ 必须有独立信号承载「门禁状态翻转」 |
| `plan-disclosure-wiring.ts` 新增 `derivePlanDisclosureState(key)` | **新增**：披露状态的**唯一**派生面。**index.ts 与单测共用同一实现** ⇒ 杜绝「替身重写生产逻辑 ⇒ 判据假绿」 |
| `computeNarrow`/`computeRestore` | 运行时**不再调用**（导出保留供回滚态与既有单测） |
| `computeRestored`/`computeConverged` | **保留**（`healToolsetOnResume` 与回滚态共用） |
| `PI_RUNTIME_PLAN_TOOLSET_NARROW` | **新增**，默认 `off`（不窄化）⇒ 逐字节旧行为需显式开启 |
| `PI_RUNTIME_PLAN_GATE` | **不变**（默认 on）；off ⇒ 三钩子不注册（既有回滚出口） |
| `PI_RUNTIME_PLAN_STATE_DISCLOSURE` | **不变**（默认 on）；off ⇒ 零注入 |

**不新增任何持久化状态面**（禁造数纪律：披露/gateHint 的状态全部从既有 `isPlanPending` /
`getToolsetNarrow` 派生）。

## 8. 纯函数与算法（含单测要求）

| 纯函数 | 位置 | 语义 | 单测要求 |
|---|---|---|---|
| `buildPlanDisclosure` | `gate/plan-disclosure.ts` | 输入 `{pending, narrowed, removed?}` ⇒ pending 时产出披露；措辞按 `narrowed` 分支（窄化=移除语义 / 阻断语义） | 阻断语义含「仍在列表」；**不含**「移除/不在列表」；窄化态走旧措辞；`pending=false` ⇒ undefined；kill switch off ⇒ undefined |
| `buildRestoreDisclosure` | 同上 | 解锁态披露；L1 语义改为「门禁已解除，可直接调用」 | 不含「恢复到列表」；不含编造计数 |
| `planGateBlockReason`（新增） | `gate/plan-gate.ts` | 产出 `before_tool` 的 block reason（reason code 纪律：说清为何被拒 + 如何恢复 + 恢复后会告知） | 含恢复路径关键词；不含编造计数；**不**承诺「工具会被移除」 |
| `toolSearchMissHint`（既有文案改写） | `tools/tiering.ts` | gateHint 文本 | 不含「临时隐藏/搜不到」；含「本来就在列表/不需要搜索」 |
| `computeConverged` | `gate/toolset-overlay.ts` | 幂等投影重算 | 既有单测保持；**新增**「base 含 gated ⇒ 结果必含 gated」断言 |

**禁造数**：本单**不得**引入任何「发生过 N 次」类计数，除非该计数来自可观测的真实数据源。

## 9. 文件级改动清单

| # | 文件 | 改动 |
|---|---|---|
| 1 | `services/pi-runtime/src/gate/plan-gate-wiring.ts` | `applyToolsetOverlay` **保留但被窄化开关门控**（回滚态可达，默认**不可达**）；`after_tool` 只在开关 on 时调它；删除 `before_run` 收敛钩子（窄化默认下线 ⇒ 无收敛目标）；`before_tool` 改用 `planGateBlockReason` |
| 2 | `services/pi-runtime/src/gate/plan-gate.ts` | 新增 `planGateBlockReason`；记账 API 标注「仅回滚态使用」 |
| 3 | `services/pi-runtime/src/gate/plan-disclosure.ts` | 披露条件 `pending && narrowed` → `pending`；措辞按 `narrowed` 分支；`buildRestoreDisclosure` 措辞改写 |
| 4 | `services/pi-runtime/src/gate/plan-disclosure-wiring.ts` | 披露接线适配新条件与新状态面；新增 `derivePlanDisclosureState`（状态派生唯一面，生产与测试共用）；过期过滤改为**双向**（非 pending 滤「待确认」、pending 滤「已解除」） |
| 5 | `services/pi-runtime/src/tools/tiering.ts` | gateHint miss 文案改写（按 `narrowed` 分支：阻断语义 vs 移除语义） |
| 6 | `services/pi-runtime/src/runtime-config.ts` | 新增 `planToolsetNarrowEnabled(env)`（默认 off） |
| 7 | `services/pi-runtime/src/index.ts` | 披露 `stateOf` 适配（`narrowed` 语义）；窄化开关接线 |
| 8 | `services/pi-runtime/src/session-manager.ts` | **保留** `healToolsetOnResume` 调用（存量迁移）；确认不受窄化下线影响 |
| 9 | `services/pi-runtime/src/metrics.ts` | 窄化指标语义注释更新（窄化默认下线 ⇒ 指标恒 0 是**正常态**而非「未生效」）；`plan_gate_blocked` 为主力门禁指标 |
| 10 | `docs/superpowers/specs/2026-12-13-gate-before-tool-only-design.md` | 本规格 |
| 11 | `docs/superpowers/plans/2026-12-13-gate-before-tool-only.md` | 实施计划 |
| 12 | `services/pi-runtime/src/gate/*.test.ts`（新增/修改） | L1 判据单测（§4.4） |

**单写者纪律**：L1 后 declared set 的**动态**写点数 **1 → 0**（`applyToolsetOverlay` 保留代码但被
`PI_RUNTIME_PLAN_TOOLSET_NARROW` 门控，默认关闭 ⇒ **不可达**）；剩余唯一可达写点是
`healToolsetOnResume`（存量窄化态的**一次性迁移治愈**，非动态路径）。

## 10. 测试策略与验收标准

1. **单元**：新增 L1 判据单测（§4.4 十条逐条覆盖），断言必须打在 `before_tool`/`after_tool`/`resume`
   生产形态上（**不得**打在有短路的路径上）。
2. **变异自检**（本单新增硬门禁）：每个变异只改**一个变量**，目标判据必须**转红**——
   M1 窄化门控移除 / M2 披露条件退回 `pending && narrowed` / M3 披露文案回退「移除」措辞 /
   M4 gateHint 回退「隐藏」措辞 / M5 撤销 `healToolsetOnResume` 保留 / M6 窄化开关默认值反转 /
   M7 block reason 退化 / M8 门禁解除信号不置位。
   脚本：`~/.workbuddy/probes/l1_mutation_check.py`（须挂信号处理器 + 每次改完**回读验证**，
   防 SIGTERM 半途 ⇒ 变异残留 ⇒ 后续结论错；且必须校验 `# tests > 0`，
   不得把「变异后测试没跑」误判为「红了」）。
   **实测 8/8 转红**；其中 M2 首轮**未**转红 ⇒ 抓到「L1-6 打在纯函数层、够不到接线层」的假绿
   ⇒ 补 L1-12 接线层断言后转红（判据缺陷与代码缺陷同等重要）。
3. **回归**：`services/pi-runtime` 全量 `node --test` 绿（基线 2312 pass）；`tsc --noEmit` 绿；
   `pnpm verify-spec-figures` 0 错误。
4. **静态审计**：`grep setActiveTools` 在 `src/`（非测试）只命中 `healToolsetOnResume` 一处。
5. **生产取证**（需单独授权）：合并 → `runtime-deploy.yml`（tag = squash 后 sha）→ 造
   「pending → execute → 写画布」场景复测，判据 = `pi.lane.config` **零新写入** + 写工具调用成功。

## 11. 风险

| # | 风险 | 缓解 |
|---|---|---|
| R1 | pending 态多付 ~7400 token/请求（§4.3） | 窄化开关可秒级回滚；pending 态模型通常处于阻塞等待态 ⇒ 真实代价窗口窄 |
| R2 | 模型在 pending 态反复尝试写工具 ⇒ 每次被 block，浪费 turn | ① 披露明确告知「被阻断 + 如何恢复」（§4.2）；② block reason 含恢复路径；③ 阻断本身是 fail-closed 的**期望行为**（模型必须知道边界） |
| R3 | 存量窄化态未迁移 ⇒ 老会话写工具仍不可见 | `healToolsetOnResume` 保留并在 resume 路径执行（L1-5 判据覆盖） |
| R4 | 下线窄化后，某个依赖「pending 态工具不可见」的下游逻辑失效 | 已排查：`isPlanPending` 的下游仅 3 处（披露 / gateHint / before_tool），全部随本单同步改写；无其它依赖 |
| R5 | 披露措辞与实际语义不符 ⇒ 模型认知**更差** | 披露按「实际是否真被摘」分支；判据 L1-6/L1-7 直接断言措辞 |
| R6 | 回滚态（窄化开关 on）与新语义并存 ⇒ 两套措辞漂移 | 披露层单一入口按 `narrowed` 分支；回滚态判据 L1-8 覆盖 |

## 12. 后续包 / 路线图

- **L1'（可选，另立单）**：把 gated 写工具从「常驻」改为上游 `ToolExposure` 的 `deferred` 语义
  （tool_search 可发现）——这是**上游原生**的 token 优化路径，但会改变 tool_search 的工具目录语义，
  影响面覆盖 54 个工具的装配，须独立评估。
- **门禁与 HITL 的进一步收敛**：`generation-gate` 与 `plan-gate` 目前是两条 `before_tool` 判定，
  口径相近但语义不同（节点级 SSOT vs transcript 快照）⇒ 维持不合并，但可共用心跳/指标面。

## 13. 配图规范自检

- 图号连续：图 1、图 2（R2 ✅）；每张图有图注且图注说明「这张图说明了什么」（R3 ✅）；
  正文均引用图号（R4 ✅）；§0 配图索引齐备（R1 ✅）。
- 校验脚本：`pnpm verify-spec-figures`（结果见实施记录）。
