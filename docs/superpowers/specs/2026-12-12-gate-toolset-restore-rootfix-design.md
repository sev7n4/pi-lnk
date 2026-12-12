# 门禁声明集还原根治（L0/L2/L3/L4）设计规格

- **状态**：待评审
- **日期**：2026-12-12
- **来源**：生产会话 `cmx78m7kg05aoo801dvkuqlsm`（`http://119.29.173.89:8888/workflow/cmx78m7kg05aoo801dvkuqlsm`）——用户已确认方案，agent 仍回复「执行这整条链（补资产→18 视频→时间线→渲染→QC）都依赖**写/生成工具**，本会话没有，读工具绕不过去」。
- **一句话**：缺陷**不是**「模型幻觉」，而是 `applyToolsetOverlay` 的窄化分支用**空名单覆盖了有效摘除记账**，导致 execute 后的「还原」退化为**空转写回**，写工具永久不可见；本规格把还原从**差分记账**改为**幂等投影重算**（对齐上游 plan-mode 的 `toolsBeforePlanMode` 语义），并补齐披露对称性、指标去假绿、压缩摘要纪律。
- **本单范围**：L0（还原幂等化）+ L2（披露对称化与过期过滤）+ L3（指标去假绿）+ L4（压缩摘要纪律）。
  **L1（门禁改 before_tool 阻断 + schema 保留）单开一单**——它是架构级改动（改变门禁表达方式），影响面覆盖全部 plan 流程，须独立评审。

---

## 0. 配图索引

| 图号 | 类型 | 说明 |
|---|---|---|
| 图 1 | 结构图（flowchart） | 声明集两种范式对比：差分记账 vs 幂等投影，及其失效点 |
| 图 2 | 时序图（sequenceDiagram） | 生产事故的精确竞态序列（seq 12518→12521）与三处放大器 |

---

## 1. 根因（生产取证，非推断）

### 1.1 决定性物证：声明集变更全史

生产 runtime pod 内 `/data/sessions/cmx78m7kg05aoo801dvkuqlsm-256b43b2/sessions/*.jsonl` 的
`pi.lane.config` 持久化（vendor `lane.setActiveTools` 的落盘面，是声明集的**权威取证面**），
逐次 diff 写入前后值：

```
seq=2     tools=44 (+44)              初始（常驻全集 44 + tool_search）
seq=1829  tools=45 (+get_node)        tool_search 激活（vendor addedToolNames 原生并入）
seq=3598  tools=46 (+list_model_options)
seq=11284 tools=27 (-19 gated)        narrow #1 ⇒ 记账 removed=19 ✅
seq=11551 tools=46 (+19)              healToolsetOnResume（runtime 重启后 resume）⇒ 记账 (false,[])
seq=11557 tools=27 (-19)              before_run 收缩（pending!=narrowed）⇒ 记账 (true, 19 名) ✅
seq=11732 —— 无 lane.config 写入 ——    propose_plan timeout#2 → after_tool narrow
                                      → computeNarrow(current=27) = []
                                      ⇒ setToolsetNarrow(key,true,[]) ⚠️★ 有效摘除名单被空名单覆盖
seq=12520 tools=27 (identicalToPrev=true, +0/-0)  ★★ 决定性物证
                                      execute 后的「还原」写回与窄化态**逐字节相同**
                                      ⇒ computeRestore(current=27, removed=[]) = 27 ⇒ 空转
seq=12521 toolResult propose_plan details.decision=execute
seq=22299 tools=46 (+19)              后续某次 resume heal 终于救回（太晚）
```

**判定**：`seq=12520` 的 `identicalToPrev=true`（写入值与前一次写入值逐字节相同）证明还原**根本没还原**。
注意 seq=11732 那次窄化**没有产生 lane.config 写入**——因为 `removed.length === 0` 时提前 `return`，
所以**盘上零痕迹**，只能靠「还原写回值 == 窄化态值」反推。**只看「是否发生了写入」「是否打了 restore 指标」都抓不到。**

### 1.2 精确竞态序列

```
seq=12510 pi.pending.assistant_frame toolcall_end
seq=12513 pi.branch.tip
seq=12516 pi.op.tool_args
seq=12518 pi.pending.entry          ← lnkpi.task kind=plan decision=execute（用户已确认）
seq=12519 pi.lane.state
seq=12520 pi.lane.config tools=27   ← 写工具 0/8（execute 之后仍窄）
seq=12521 pi.pending.entry toolResult propose_plan details.decision=execute
```

### 1.3 代码级根因（一行代码）

`services/pi-runtime/src/gate/plan-gate-wiring.ts:137-157`：

```ts
if (narrow) {
  const removed = computeNarrow(current, tiers);
  if (removed.length === 0) {
    // 无 gated 写工具（纯读会话）：仍记账，防 before_run 每轮重试差分。
    setToolsetNarrow(planKey, true, []);        // ⚠️ 空名单覆盖上一次的有效摘除名单
    return;
  }
  ...
  setToolsetNarrow(planKey, true, removed);
} else {
  const { narrowed, removed } = getToolsetNarrow(planKey);
  if (!narrowed) return;
  await lane.setActiveTools(computeRestore(current, removed), context); // removed=[] ⇒ 原样放回
  setToolsetNarrow(planKey, false, []);         // 记账永久归零
  metrics.observeToolsetGateNarrow?.("restore"); // ⚠️ 空转也计 restore ⇒ 生产 metrics 全绿
}
```

**`removed.length === 0` 被当成「纯读会话、无 gated 工具」，但它同样意味着「已经窄化过了、这轮无需再摘」。**
生产上 seq=11732 的第二次 `propose_plan timeout` 触发了窄化分支，此时当前集已是 27（gated 已摘），
`computeNarrow` 返回 `[]` ⇒ 有效的 19 项摘除名单被空名单覆盖 ⇒ 30 秒后 execute 触发还原，
`computeRestore(27, []) = 27` ⇒ **写工具永久消失**（直到下一次 resume heal）。

### 1.4 这是 #906 同族缺陷的「第二入口」

`services/pi-runtime/src/gate/toolset-overlay.ts:39-50` 的文件注释**已自述** #906 机理：
`narrowedRemoved` 记账是进程内存态（plan-gate store LRU），重启即失；重启后 resume 播种 `pending=true`
⇒ before_run 重收缩时 `computeNarrow(current)` 返回 `[]` ⇒ `setToolsetNarrow(key,true,[])` 把 removed 覆成空
⇒ 之后 execute 还原 `computeRestore(current, [])` 原样放回收缩集 ⇒ gated 写工具**永久**不可见。

**#914 的治愈（`healToolsetOnResume`，session-manager.ts:1620）只覆盖了「重启 + resume」这一个入口**；
**同进程内「已窄化态下再收缩一次」同样触发 `computeNarrow=[] ⇒ 覆写为空`，这条路径从未被治愈。**

### 1.5 三个放大器：让空转变成「静默的绝望」

| # | 缺陷 | 证据 | 后果 |
|---|---|---|---|
| ① | **空转写回 + 记账归零** | seq=12520 写回值与窄化态逐字节相同 | 丢失恢复所需的唯一信息，永久不可逆 |
| ② | **指标假绿** | `observeToolsetGateNarrow("restore")` 在 removed 为空时仍打点 | 生产 metrics `narrow=1/restore=2` 全绿，监控完全失明 |
| ③ | **披露窗口错配** | `buildPlanDisclosure` 仅在 `pending && narrowed` 注入；execute 后 pending=false ⇒ 披露立即消失 | 实测 8 次 tool_search miss **全部 `gateHint=false`** ⇒ 模型面对完全沉默的失败 |

**外加认知固化**：压缩摘要把「工具不可用」写成 `Tool limitation (confirmed)` / `session-level constraint` /
`reloading may restore write tools` ⇒ 后续每轮复述、从不复查。

### 1.6 模型当时的判断是**事实正确**的

5 次 `tool_search` miss（03:46:58–03:48:52Z）全部落在窄化窗口内 ⇒ 模型看到的是工具真的消失、
搜索真的找不到 ⇒ 「本会话没有写工具」是**对当时 declared set 的正确描述**，不是幻觉。

> ⚠️ **对第一轮结论的显式推翻**：本次诊断的第一轮曾判「写工具一直可用、模型误判」。
> 该结论**不成立**，已由 `pi.lane.config` 声明集变更全史推翻。**教训沉淀**：
> 「声明集变更史」这类持久化取证面只记录**状态变更**、不记录**记账变更** ⇒
> 判「还原是否真的还原」必须比对**写入前后值是否相同**（identicalToPrev），不能只看「是否发生了写入」。

---

## 2. 上游与行业等价物检索（第一原则：吃满上游、不重复造轮子）

| 候选资产 | 结论 | 本规格如何使用 |
|---|---|---|
| **上游 `vendor/.../examples/extensions/plan-mode/index.ts:104-114`**：`enablePlanModeTools` 快照 `toolsBeforePlanMode = pi.getActiveTools()`，`restoreNormalModeTools` 用 `pi.setActiveTools(toolsBeforePlanMode)` **整体替换**（不是合并差分）；`persistState()` 把 `toolsBeforePlanMode` 写进 `plan-mode` custom entry 落盘 | **强等价物**（成熟模式） | ⭐ **L0 的落点**：把「差分记账 + 合并加回」改为「**幂等投影重算**」——语义等价于上游的「整体替换」，但用**纯函数**实现，不持跨会话快照（保留本仓 fork 陷阱规避优势） |
| **上游同文件 `:198-210`（`pi.on("context")`）**：非 plan-mode 时**过滤掉过期** `[PLAN MODE ACTIVE]` 上下文 | **强等价物** | ⭐ **L2-b**：披露消息落进 transcript 后会**永久残留**（实测生产 transcript 里 `方案确认态` marker 0 命中 ⇒ 本仓 `transform_context` 注入的 user 消息**未**持久化，但上游 `before_agent_start` 注入的是**持久** entry）⇒ 需按上游语义加**过期披露过滤** |
| **上游同文件 `:211-250`（`before_agent_start`）**：`[PLAN MODE ACTIVE]` ↔ `[EXECUTING PLAN - Full tool access enabled]` **对称注入** | **强等价物** | ⭐ **L2-a**：解锁时也注入「已恢复 + 工具清单」，消除「模型不知道写工具回来了」 |
| **上游 `vendor/.../src/extensions/tool-search/tool.ts`**：候选池**实时计算** `getAllTools() ∩ isSearchable(exposure) ∩ 未激活`；`ToolExposure` 五态（`direct`/`model-only`/`codemode`/`deferred`/`hidden`） | **强等价物** | 本仓 `tool_search` 是**装配期快照**（`deferred[]`），窄化后写工具不在池中 ⇒ 必然 miss。**本单不改**（属 L1 单开的 token 优化层重构），但 L2 的披露必须**如实说明**「搜不到 ≠ 不存在」 |
| **本仓 `toolset-overlay.ts:54` `computeConverged(base, activated)`** + `:62` `pickActivatedBySearch(entries)` | **强等价物**（已存在，未被正确使用） | ⭐ **L0 核心**：两个函数**已经实现**了「幂等投影」的数学，#914 只把它们用在 resume 路径 ⇒ **零新造轮子**，本单把它们用在 execute 还原路径 |
| **本仓 `session-manager.ts:1620` `healToolsetOnResume`** | **强等价物**（已存在的正确范式） | ⭐ L0 直接**复用**其口径：`base ∪ activated`，其中 `base = getToolEnsemble().activeToolNames`、`activated = pickActivatedBySearch(transcript)`。生产 seq=11551 的 heal 结果 46 = base 44 + activated 2 ⇒ **口径已被生产验证** |
| **本仓 `plan-gate.ts` `isPlanPending` / `getToolsetNarrow` / `seedPlanState`** | **数据已在手**（零新字段） | 披露状态、指标状态全部从既有函数派生 |
| **本仓 `metrics.ts` `observeToolsetGateNarrow(kind)` / `observeToolSearch(outcome, activated, gatePending)`** | **半等价物** | L3 扩展既有 counter（加维度），不建新监控栈 |
| **本仓 `compaction-summary.ts` `COMPACTION_RETENTION_INSTRUCTIONS`** | **强等价物**（已存在） | ⭐ **L4**：在既有 4 类保留项上追加第 5 类纪律（模型自报约束不得升格为 confirmed 事实），零新机制 |
| **Codex 双正交开关**：`sandbox_mode`（能力边界）× `approval_policy`（何时问你），工具**始终在列表** | **行业最佳实践** | ⭐ **L1 的依据**（本单不实施，单开一单）：本仓让「物理摘 schema」同时承担「能力门禁」与「token 优化」两个职责 ⇒ 一坏俱坏。Codex 证明这两件事本该解耦 |
| **Claude Code reason code 措辞纪律**：工具搜索不可用时改说「Do not call them」而非「Do not search for them」，并承诺「will be announced here」 | **行业最佳实践** | L2-a 的措辞口径：解锁时明确承诺「写工具已恢复，可用」 |

**三判据自检**：①等价物全部检索到（上游 plan-mode ×3 处、上游 tool-search、本仓 `computeConverged`/`pickActivatedBySearch`/`healToolsetOnResume`/`plan-gate`/`metrics`/`compaction-summary`、Codex、Claude Code）；②全部走**接线**——不新建还原机制（复用 `computeConverged`）、不新建注入机制（复用 `transform_context`）、不新建监控栈（扩既有 counter）、不新建摘要通道（扩既有 instructions）；③**禁造数**——状态全部来自 `isPlanPending`/`getToolsetNarrow`/`getActiveTools` 真实数据面，**删除** `plan-disclosure.ts:58` 硬编码的「18 次」（那是编造的数字，本次会话实际 miss 8 次）。

---

## 3. 目标与判据（逐条可验收）

### L0 · 还原幂等化（治本核心）

- **L0-1**：`applyToolsetOverlay` 的窄化分支**禁止覆写摘除名单**。`removed.length === 0` 时只记状态位、**保留原有名单**。
  实现落点：`plan-gate.ts` 新增**独立函数** `markToolsetNarrowed(key)`（只翻 `toolsetNarrowed` 状态位、**不动** `narrowedRemoved`）
  ——与「`setToolsetNarrow(key, true)` 不传第三参」语义等价，但**意图显式**（避免下一个人再次把第三参补成 `[]`）。
- **L0-2**：还原改为**幂等投影重算**——目标集 = `computeRestore(current, computeRestored(base, activated))`，
  其中 `base` = 常驻全集（`getToolEnsemble().activeToolNames`），`activated` = transcript 累计的 tool_search 激活集。
  ⚠️ **保留 D4「合并加回」语义**（`computeRestore` 的 current-first 合并）：只把「从记账取 removed」换成「从投影算」，
  ⇒ 窄化窗口内 tool_search 激活的延迟工具**不丢**（既有 `B-1 还原保护 tool_search 激活` 用例钉住该语义，**不得**改成纯投影替换）。
  **完全摆脱对 `narrowedRemoved` 记账的依赖** ⇒ 记账丢失/被覆写/进程重启都**不再影响正确性**。
- **L0-2b**：`base` 取值器在 `registerPlanGateHooks` 的 opts 里**必填**（TS 强制）——
  漏注入 ⇒ 编译期即红，不给「静默退回记账路径」留口子（那正是生产事故形态）。
  `activated` 可选：缺省时由 wiring 从 lane 的 transcript 现算（`lane.findEntries` + `pickActivatedBySearch`，与 #914 同源）。
- **L0-3**：还原**幂等**——重复调用结果相同；零偏差（目标集与当前集相同）时**不写盘**（cache 零扰动），
  且**不得**计 restore 成功（见 L3）。
- **L0-4**：窄化分支仍需**摘除**当前集里的 gated 工具（这是窄化的定义，不变）；差别只在**记账不覆写**。
- **L0-5**：`base` 与 `activated` 的来源必须是**权威面**：`base` 来自 `getToolEnsemble().activeToolNames`（装配期常量口径），
  `activated` 来自 transcript（`pickActivatedBySearch`）——**不新建字段、不引入模型自报**。

> ⚠️ **L0 的取舍说明**：上游用的是「快照 + 整体替换」，本规格用「投影 + 重算」。
> 两者语义等价（还原到「未窄化时的声明集」），但重算版**不持快照** ⇒
> ① 跨进程重启天然正确（无需把快照落盘）；② 无 fork 陷阱（子会话算自己的 base/activated）。
> **代价**：每次还原需读一次 transcript 求 `activated`——`pickActivatedBySearch` 是纯内存扫描，成本可接受。

### L2 · 披露对称化与过期过滤

- **L2-a（对称注入）**：解锁（execute）时也注入一条「**已恢复**」披露，内容含**恢复的工具清单**与
  「此前『临时不可用』的告知已失效，现在可以直接调用」——对齐上游 `[EXECUTING PLAN - Full tool access enabled]`。
  注入落点复用既有 `transform_context` hook（零新机制）。
  ⚠️ **一次性信号**：恢复事件由 `plan-gate.ts` 的 `markToolsetRestored(key, tools)` 登记、
  `consumeRestoreSignal(key)` 消费即清 ⇒ 每轮重复注入会膨胀上下文（上游 EXECUTING PLAN 同款一次性语义）。
  「恢复事实」与「工具清单」**分离**：清单可为空，但恢复事实本身必须告知模型。
- **L2-b（过期披露过滤）**：披露消息一旦落进 transcript 会**永久残留**（本仓当前 `transform_context` 注入的是
  **未持久化**的 user 消息，实测 marker 0 命中；但上游 `before_agent_start` 注入的是**持久** entry）。
  按上游 `pi.on("context")` 语义加**过期过滤**：非 pending 态时，从上下文里滤掉仍含 `【方案确认态】` 的旧披露。
  ⇒ 本仓按「若注入消息被持久化则过滤」的**防御式**口径实现（幂等 marker 已能定位）。
- **L2-c（措辞纪律）**：披露文案**禁止**编造数字（删掉 `plan-disclosure.ts:58` 的「本轮已发生过 18 次无效搜索」——
  那是硬编码常量，与实际次数无关）。改为**不含计数的定性表述**。
- **L2-d（对称性自检）**：pending 态注入「临时不可用 + 恢复路径」；非 pending 态注入「已恢复 + 工具清单」。
  两者**互斥且成对** ⇒ 任一态下模型都有明确认知。

### L3 · 指标去假绿

- **L3-1**：`observeToolsetGateNarrow` 扩展为**带维度**：`kind`（narrow/restore）× `outcome`
  （`applied` / `noop`）。**`restoredCount === 0`（或 removed 为空导致未实际还原）不得计 `restore` 成功**，
  改计 `noop`——消掉「空转也打 restore」的假绿。
- **L3-2**：新增**异常态探测**：`state_mismatch` =「**写盘之后写工具仍不在声明集**」——
  判据 = 还原写盘**后**重读 lane，若 `base ∩ gated` 中仍有工具不在声明集 ⇒ 打点。
  ⚠️ **判据方向是关键**：初版写成「零差异 **且** `base ∩ gated ≠ ∅`」，但零差异 ⇒ `current == desired`
  ⇒ `desired ⊇ base` ⇒ `current` 已含全部 gated 工具 ⇒ **声明集是完整的** ⇒ 该判据**方向反了**
  （会在声明集完整时误报，而真正的异常形态反而打不出来）⇒ 已改为「**写盘后仍缺**」。
  ⚠️ 「写盘后仍缺」是**可达**的：vendor 可能因 `activeToolNames ⊆ config.tools` 校验或白名单收敛
  裁掉写工具 ⇒ 写盘「成功」但写工具仍不可见 ⇒ 正是本次事故形态 ⇒ 必须可观测。
  另设 `everNarrowed` 记账位区分「门禁摘过工具后的恢复」与「纯读会话本来就无 gated 工具」——
  只有前者才播报恢复事件（避免每轮注入噪音）。
- **L3-3**：指标**不得**引入高基数标签（沿用既有 Map + 有限 key 范式）。

### L4 · 压缩摘要纪律

- **L4-1**：模型自报的会话约束（如「本会话没有写工具」）**不得**在压缩摘要里被升格为 **confirmed 事实**
  （`Tool limitation (confirmed)` / `session-level constraint` 这类表述即属违规）。
  落地方式：在既有 `COMPACTION_RETENTION_INSTRUCTIONS` 追加第 5 类保留项 + 纪律句（零新机制）。
- **L4-2**：摘要中**工具可用性**的表述必须锚定「门禁状态」这一真实数据面，而非模型自述。
- **L4-3**：`COMPACTION_RETENTION_INSTRUCTIONS` 有 **800 字符**上限约束（`compaction-summary.ts:38`）——
  追加内容后**必须**仍在限内（追加约 90 字符，原文约 340 字符 ⇒ 有余量）。

### 非目标（明确不做）

- **L1**（门禁改 `before_tool` 阻断 + schema 保留）：**本单不做**，单开一单。理由见 §2 Codex 对照。
- 不改 `tool_search` 的候选池机制（属 L1 的 token 优化层重构）。
- 不放宽 `execute` 唯一解锁路径（安全底线，见 #1075 规格 §P0-2）。

---

## 4. 图 1：声明集两种范式对比

```mermaid
flowchart TD
    subgraph A["范式 A（现状）差分记账"]
        A1["narrow: current 减 gated"] --> A2["记账 removed"]
        A2 --> A3["restore: current 加 removed"]
        A3 --> A4["记账 removed 依赖进程内存"]
        A4 --> A5["记账被覆写或重启丢失"]
        A5 --> A6["restore 退化为空转写回"]
    end
    subgraph B["范式 B（目标）幂等投影"]
        B1["base 常驻全集"] --> B3["computeConverged base 加 activated"]
        B2["activated transcript 累计激活"] --> B3
        B3 --> B4["目标集与记账无关"]
        B4 --> B5["重复调用结果相同"]
        B5 --> B6["重启或覆写都不影响正确性"]
    end
    A6 -.->|"本规格改造方向"| B4
```

**图 1 · 这张图说明了「记账驱动」的还原为何会因记账本身可被覆写而永久失效，
而「投影重算」的还原无论记账状态如何都能算出正确目标集——差别不在实现复杂度，
而在正确性是否依赖可变状态。**

## 5. 图 2：生产事故精确竞态与三处放大器

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as propose_plan 工具
    participant G as plan-gate 记账
    participant L as lane 声明集
    participant M as 模型

    Note over G,L: 窄化窗口已建立（27 工具 / gated 0-8）
    P->>G: seq 12518 decision=execute（记账 pending=false）
    G->>L: seq 12520 setActiveTools 27（还原空转 identicalToPrev=true）
    L-->>M: declared set 仍无写工具
    M->>M: tool_search 连续 miss（gateHint=false 静默）
    Note over M: 压缩摘要把误判固化 confirmed 事实
```

**图 2 · 这张图说明了用户确认（execute）到写工具真正回来之间存在一个空窗，
且该空窗内三处放大器同时失明（指标计成功、披露已消失、搜索不提示）⇒
模型面对的是一次「完全沉默的失败」，只能得出「本会话没有写工具」。**

---

## 6. 实施落点（文件级）

| 层 | 文件 | 改动 |
|---|---|---|
| L0 | `services/pi-runtime/src/gate/toolset-overlay.ts` | 新增 `computeRestored(base, activated)`（= `computeConverged` 的**语义别名**：还原面专用命名，口径与 resume 治愈面必须一致）；保留 `computeNarrow`/`computeRestore`（`computeRestore` 仍是「合并加回」的执行者） |
| L0 | `services/pi-runtime/src/gate/plan-gate-wiring.ts` | 窄化分支改调 `markToolsetNarrowed`（不覆写名单）；还原分支改投影重算 + 零偏差不写盘；`base`（必填）/`activated`（可选）由 opts 注入；`state_mismatch` 异常探测 |
| L0 | `services/pi-runtime/src/gate/plan-gate.ts` | 新增 `markToolsetNarrowed`（只翻状态位）、`markToolsetRestored`/`consumeRestoreSignal`（L2 一次性恢复信号）、`consumeEverNarrowed`（区分「曾窄化过」与「纯读会话」）；`setToolsetNarrow` 在 `narrowed=true` 时置 `everNarrowed` |
| L0 | `services/pi-runtime/src/session-manager.ts` | 新增 **public 只读** `getBaseToolNames()`（= `getToolEnsemble().activeToolNames`）——与 `healToolsetOnResume` 的 base 参数**同源**；只读访问器，**非**声明集写点 |
| L0 | `services/pi-runtime/src/index.ts` | 向 `registerPlanGateHooks` 注入 `base` 取值器（惰性，现算）；向 `registerPlanDisclosureHook` 注入 `restored`/`restoredTools`（消费一次性恢复信号） |
| L2 | `services/pi-runtime/src/gate/plan-disclosure.ts` | 新增 `RESTORE_MARKER` + `buildRestoreDisclosure`；删硬编码「18 次」；措辞纪律 |
| L2 | `services/pi-runtime/src/gate/plan-disclosure-wiring.ts` | 对称注入 + 过期披露过滤（`stateOf` 扩 `restored`/`restoredTools`） |
| L3 | `services/pi-runtime/src/metrics.ts` | `observeToolsetGateNarrow(kind, restoredCount?)` 加 `outcome` 维度（applied/noop）；新增 `observeToolsetGateAnomaly(kind)` + Prometheus 渲染 |
| L4 | `services/pi-runtime/src/compaction-summary.ts` | `COMPACTION_RETENTION_INSTRUCTIONS` 追加第 5 类保留项与纪律句 |

**单写者纪律**：declared set 的写点**仍只有** `plan-gate-wiring.ts`（L0 不新增写点；`session-manager.ts` 新增的是**只读**访问器）。
自审（`grep -rn "setActiveTools" services/pi-runtime/src --include="*.ts" | grep -v test`）：
`plan-gate-wiring.ts` 3 处（窄化 / 还原 / resume heal）+ `session-manager.ts:3554`（子代理白名单收敛，**既有**、不同上下文）⇒ 无新增写点。

## 7. 验收判据

1. **单元**（`services/pi-runtime/src/gate/toolset-restore.test.ts`，
   `src/gate/plan-disclosure-symmetry.test.ts`，`src/metrics-disclosure-integrity.test.ts`）：
   ① 窄化分支在 `removed=[]` 时**不覆写**已有记账（生产形态：**after_tool** 二次窄化）；
   ② 还原在记账被清空 / 被覆写后**仍能**还原出完整集（`computeRestored(base, activated)` 口径）；
   ③ 还原幂等且零偏差**不写盘**；
   ④ 披露在 pending 态注入「临时不可用」、在解锁态注入「已恢复 + 清单」（互斥成对）；
   ⑤ 过期披露被过滤（pending 态不过滤）；
   ⑥ 指标：空转计 `noop` 不计 `restore`；`state_mismatch` 可观测（写盘后仍缺 gated 工具 ⇒ 打点；
   正常还原 ⇒ 零告警）；零样本不渲染数据行。
2. **变异自检**（本单新增硬门禁）：9 个变异各改**一个变量**，目标判据必须**转红**——
   M1 窄化覆写记账 / M2 还原退回记账依赖 / M3 outcome 恒 applied / M4 异常态不计数 /
   M4b 去掉写盘后校验 / M5 压缩纪律句缺失 / M6 解锁态不注入 / M7 过期不过滤 / M8 恢复编造计数。
   脚本：`~/.workbuddy/probes/l0_l2_l3_l4_mutation_check.py`（须挂信号处理器 + 每次改完**回读验证**，
   防 SIGTERM 半途 ⇒ 变异残留 ⇒ 后续结论错）。
3. **回归**：`services/pi-runtime` 全量 `node --test` 绿；`pnpm typecheck` 绿。
4. **静态门禁**：`pnpm verify-spec-figures`（本规格含 2 张 Mermaid 图 ⇒ 须登记图号与图注）。
5. **生产取证**：待用户授权后合并 + 走 `runtime-deploy.yml`（**本单改 `services/pi-runtime/**`
   ⇒ 不命中 `deploy.yml` paths ⇒ api 镜像不重建；runtime 须手动 `workflow_dispatch`**），
   再造一个「确认后写工具仍不可见」的场景复测。

### 7.1 实施期自审记录（判据自身的缺陷，与代码缺陷同等重要）

> 纪律来源：既有教训「**判据要测到它声称要测的东西**」——断言写在纯函数层但缺陷在调用方兜底 ⇒ 假绿。

1. **原 L0-1 / L0-2 / L0-3 判据打在 `before_run` 路径上 ⇒ 假绿，已修订**。
   原因：`before_run` 有 `pending === narrowed` 短路 ⇒ 二次 `before_run` **根本不会进窄化分支**
   ⇒ 「二次窄化覆写记账」这条缺陷**从未被触发**；同理「还原幂等」因 `if (!narrowed) return`
   短路而**因错误原因通过**。
   而生产覆写发生在 **after_tool**（`propose_plan` 终态触发，无短路）⇒ 判据已全部改打 after_tool 路径
   （`toolset-restore.test.ts` 头部注释已写明该理由）。
2. **变异自检 9/9 转红** ⇒ 判据确实咬住缺陷（非「跑过了」当证据）。
3. **既有测试的适配**：`registerPlanGateHooks` 新增**必填** `base` ⇒ 5 个既有测试文件共 15 处调用点
   需补权威面（`plan-gate-wiring.test.ts` 8 / `session-manager.plan-gate.test.ts` 4 /
   `toolset-heal.test.ts` 1 / `turn-budget.integration.test.ts` 1 / `index.ts` 1 生产接线）。
   **必填是刻意的**：漏注入 ⇒ 静默退回缺陷路径 ⇒ 编译期即红。
4. **既有语义不得被改动**：D4「合并加回」（窄化窗口内 tool_search 激活的延迟工具不丢）由既有
   `B-1 还原保护 tool_search 激活` 用例钉住 ⇒ 还原目标集实现为
   `computeRestore(current, computeRestored(base, activated))`（**合并**，非纯替换）。
5. **第二处判据自身缺陷（方向反了）**：初版 `state_mismatch` 判据 = 「还原**零差异** 且
   `base ∩ gated ≠ ∅`」。推演发现**方向反了**：零差异 ⇒ `current == desired` ⇒ `desired ⊇ base`
   ⇒ `current` 已含全部 gated 工具 ⇒ **声明集是完整的** ⇒ 该条件命中时恰恰**没有事故**
   ⇒ ①会在声明集完整时误报（指标变噪音）②真正的异常形态（「写盘成功但写工具仍不可见」）**打不出来**。
   ⇒ 改为「**写盘之后**重读 lane，仍缺 `base ∩ gated` ⇒ 打点」，并补 `L0-5`（vendor 裁剪写工具 ⇒ 必须打点）
   与 `L0-5 b`（正常还原 ⇒ 零告警，防「假绿变假红」）。
   ⭐ 教训：**判据的方向也要推演**——「看起来能触发」不等于「触发时代表的问题成立」。

## 8. 风险与回滚

| 风险 | 缓解 |
|---|---|
| 投影重算的 `activated` 依赖 transcript 扫描，transcript 极长时成本上升 | `pickActivatedBySearch` 是纯内存单遍扫描；沿用 #914 resume 路径同一口径（生产已验证） |
| 解锁态披露注入增加上下文体积 | 复用既有幂等 marker；只注入一次（状态位翻转即停） |
| L2-b 过期过滤误滤用户自己发的同名文本 | 过滤**只针对**带专用 marker 的披露消息（marker 唯一且带版本前缀） |
| 改动 `metrics.ts` 影响既有 Prometheus 契约 | 扩维度不换指标名，既有 `kind` 标签保留 |
| 回滚 | 全部改动集中在 `services/pi-runtime/src/gate/` + `metrics.ts` + `compaction-summary.ts`，
单文件回退即可；`PI_RUNTIME_PLAN_STATE_DISCLOSURE=off` 可单独关披露 |
