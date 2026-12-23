# D2 确认卡变更预览与执行对账设计

> 日期：2026-12-23 ｜ 性质：规格（评审稿） ｜ 基线：`origin/master` `c7b23103e`
> 上游依据：`docs/discussion/2026-12-23-agent-architecture-evolution-review.md` §1.2 / §2 D2 / §3 步 5
> 关联：`2026-11-15-a3-propose-plan-assumptions-design.md`、`2026-11-11-propose-plan-visibility-design.md`、`2026-10-10-plan-gate-design.md`

## 0. 配图索引

本文档结构图一律以 Mermaid 内嵌，随文 diff、随文演进。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 承诺变更从签发到对账的三进程链路 | §3.1 | 明确每段落点与数据权威，避免双执行器 |
| 图 2 | 内嵌 Mermaid | 意图维度对账的匹配与偏差判定 | §4.3 | 判据基准：区分意图偏差与服务端派生字段回写 |

## 1. 事实纠偏与产品决策

### 1.1 报告 §1.2 的两处失实

审视报告写「运行时工具清单里没有任何 preview / diff 类工具」「确认卡无机器可读结构」，据此建议新造 `changes: { nodes, edges }` 协议并由服务端按该变更集接管执行。回代码核实后：

| 报告表述 | 代码事实 | 影响 |
|---|---|---|
| 无机器可读变更集 | `packages/shared/src/agentContract.ts` 的 `CanvasActionSchema`（8 类 op）+ `packages/shared/src/canvasActionApplier.ts` 的 `applyCanvasActions`（双端唯一 applier）已是画布变更 SSOT；`stagedActions` 是既有的「暂存不落盘 → 提交」通路 | 新造 `changes:{nodes,edges}` 会产出第二套变更方言，违反第一原则 |
| 无 preview / confirm 对账 | `composition.service.ts:95-250` 的 `preview → confirm`（hash 承诺 + 幂等落地 + `lastImportedHash`）；`delivery-execution.service.ts` 的 `DeliveryPlan` + `deliveryPlanDigest` | 对账范式已存在，只是未覆盖通用 `propose_plan` 路径 |

⇒ 本单**不新造变更方言、不接 `stagedActions`、不建第二执行器**，改为复用 `CanvasAction` 意图子集 + 既有投影/事件通道。

### 1.2 决策一：承诺 + 事后对账（不做服务端接管执行）

通用 `propose_plan` 覆盖「多步写画布且做法需拍板」的任务，其中大量步骤含**真付费、异步、节点 id 运行时才产生**的生成类工具。要求确认瞬间声明完整变更集，只会逼模型编造 id 与数据（踩禁造数红线），或让对账永远「有偏差」而噪音化。服务端接管执行的既有先例 `DeliveryPlan` 只适用于固定 step key 的视频交付链；泛化会与 `plan-gate` L1（门禁只拦 before_tool、工具声明集恒定）形成双执行器，并引入 `AgentService → DeliveryExecutionService → AgentCanvasToolsService` 的循环依赖风险（`delivery-execution.service.ts:35-40` 记录的 #398 部署事故）。

用户最直观的信任断裂是「不知道批了什么」+「做了什么没被告知」。结构化预览解决前者、对账收据解决后者；事后对账已闭合这两点，「阻止偏差」留待 L1 基线对账有数据后按高置信场景升级。

`stagedActions` 接线被否决：`session.stagedActions` 在场期间所有其他写 409 且有 TTL 过期清空，与多步执行/生成直接冲突，会踩 A2-3「点了没反应」红线。

### 1.3 决策二：本轮不做画布 ghost 预览

信任断裂是信息契约问题而非视觉呈现问题；确认卡内「将要发生的变更」区块（增删统计 + 明细）已让承诺可见可核对。ghost 需在画布层新增占位节点、虚线边、与 VueFlow 选中/拖拽/主题/移动端壳层的交互（`AGENTS.md` 移动端编排约束），成本跨进渲染层、收益边际。报告 §3 路线表本身亦写「先不出 ghost」。

### 1.4 三条防假绿 / 假红硬化

1. **服务端签发新建节点 id**：`propose_plan` 在确认前为承诺内 `add_node` 签发 `plan-chg-<callId 末 8 位字母数字>-<seq>`（避开固定前缀碰撞），替换模型占位 id 并同步改写边引用；`confirmed` 返回值携带 `reservedNodeIds` 与「必须使用这些 id」的强约束。从根上消除「模型编 id 必偏差」的假红，且服务端签发不等于编造（禁造数约束成立）。
2. **对账打在真实落库动作上**：采集 `agent.service.ts` 与 `agent-canvas-tools.service.ts` 合规写点的实际 `CanvasAction[]`（`canvas-write-governance.test.ts` 守卫全部写点），不采信模型自报；任何写路径均覆盖，包括绕过预期路径。
3. **只比对承诺声明的意图维度**：比对 op 类型 + 目标 id + 边连通性 + 承诺声明的 data 键；忽略生成完成回写的 `status` / `url` / `generationRecordId` / `deliveryExecution` 等服务端派生字段，否则对账 100% 假红。

## 2. 第一原则：等价物检索（吃满上游、不重复造轮子）

| # | 候选能力 | 检索结论 | 本单处置 |
|---|---|---|---|
| 1 | `CanvasActionSchema` / `applyCanvasActions` | `@lnkpi/shared` 的画布 op SSOT，双端唯一 applier | **接线优先**：承诺集定义为其 5 类意图 op 子集，不另立节点/边方言 |
| 2 | `stageCanvasActions` / `commitStage` / `rollbackStage` | 既有暂存不落盘通路，但 staged 在场全局 409 + TTL 过期 | **不接线**（§1.2），保留免责结论 |
| 3 | `composition.service.ts` preview→confirm | 既有 hash 承诺 + 幂等对账范式，但绑定 composition 专用载荷 | 复用「承诺快照 + 校验」思路，不复用其侧车列 |
| 4 | `delivery-execution.service.ts` DeliveryPlan + digest | 既有服务端计划驱动 + digest 对账，但仅视频交付链 | 复用「承诺 digest」思路，不泛化执行器 |
| 5 | `AskUserCard.vue` 的 `plan.{assumptions,scope}` | 已有声明式区块与缺省键不出现纪律（A-3 先例） | 同形态扩展 `plan.changes`，旧卡零变化 |
| 6 | `SessionEventBus` 的 `delivery_execution` 事件 | 已有非工具结果派生的服务端进度通道与无迟到回放纪律 | 同族新增 `plan_reconciliation` 易失事件，不新造总线 |
| 7 | `sanitizeClientOps` / `CLIENT_FORBIDDEN_NODE_DATA_KEYS` | 既有服务端专属字段白名单口径（web 与 server 各存一份、靠文本逐字 ratchet 防漂移） | 下沉为 `@lnkpi/shared` 的 `SERVER_OWNED_NODE_DATA_KEYS`，三处接线到同一 Set；既有双端 ratchet 判据升级为「同源引用 + 无手写副本」 |

## 3. 架构与流程

### 3.1 三进程链路

承诺的签发在 pi-runtime，权威校验与对账在 Nest，渲染在 web；三进程的数据权威面见 图 1。

```mermaid
flowchart TD
  A["propose_plan 入参 changes"] --> B["pi-runtime 签发 reservedNodeIds"]
  B --> C["canvas_command ask_user<br/>question.plan.changes"]
  C --> D["Nest pi-events 权威校验<br/>PlanCommitmentStore"]
  D --> E["AskUserCard 渲染变更区块"]
  C --> F["confirmed 返回值<br/>强约束 reservedNodeIds"]
  F --> G["模型按承诺调用写工具"]
  G --> H["Nest 合规写点落库<br/>实际 CanvasAction[]"]
  H --> I["reconcilePlanCommitment<br/>意图维度比对"]
  D --> I
  I --> J["SessionEventBus<br/>plan_reconciliation"]
  J --> K["前端对账收据"]
```

**图 1 · 说明**：承诺变更由 pi-runtime 签发后经既有 `ask_user` 通道到 Nest 权威校验与前端渲染；对账只读真实落库动作，与模型自报和执行器解耦。

### 3.2 承诺集协议与签发

- **形状**：`PlanChangeSet = PlanChangeAction[]`，`PlanChangeAction` 为 `CanvasAction` 的 5 类意图 op 子集（`add_node` / `update_node` / `remove_node` / `add_edge` / `remove_edge`），排除 `set_viewport` / `set_groups` / `set_composition_run_group`。
- **schema 单一真相**：形状定义在 `packages/shared/src/planChangeSet.ts`（zod 派生 TS 类型）；`services/pi-runtime` 不依赖 `@lnkpi/shared`（依赖面仅 upstream / typebox / fastify），故 `propose_plan` 用 TypeBox 定义同构 schema，由 `services/pi-runtime/src/tools/plan-change-parity.test.ts` 逐字段钉住两处等价（同 `registry.parity.test.ts` 范式），禁止漂移。
- **静态校验**（`validatePlanChangeSet`）：
  - op 白名单 + `payload.data` 复用 `sanitizeClientOps` 的禁写字段口径；
  - `add_node` 必须有 `payload.id` 与 `nodeType ∈ NODE_TYPES`；
  - `update_node` / `remove_node` / `add_edge` / `remove_edge` 引用的节点 id 必须属于「确认时画布已存在节点」∪「承诺内 `add_node` 的新建 id」（引用闭包）；
  - 承诺数量上界（默认 40 条），超限不渲染变更区块、回退纯散文确认卡（fail-soft，不阻塞确认）。
- **签发与占位替换**：pi-runtime 侧对每个 `add_node` 以 `plan-chg-${callId.slice(0, 8)}-${seq}` 替换模型给的占位 `id`，并把承诺内所有引用该占位 id 的边同步改写；模型在 `confirmed` 返回值收到 `reservedNodeIds` 与「新建节点必须使用这些 id」的约束。
- **透传**：写入 `question.plan.changes`（供确认卡）与 `details.plan.changes`（供 transcript / eval）；缺省键不出现。

### 3.3 确认卡渲染与对账收据

- `AskUserCard.vue` 的 `AskUserQuestion.plan` 增可选 `changes` 字段（与 `pi-events.ts` 同构，内联避免跨包 import server 类型）；在 `scope` 区块之后渲染「将要发生的变更」：新增 / 修改 / 删除节点数、新增 / 删除连线数，可展开逐条明细（op 类型、节点类型与标题、边 `A → B`）。
- 样式只消费 `--lnk-*` L2/L3 令牌（`design-token.test.ts` 成对性守卫）；`changes` 缺省时旧确认卡 DOM 零变化。
- 对账收据经 `SessionEventBus` 的 `plan_reconciliation` 易失事件投递（与 `delivery_execution` 同纪律：无迟到回放、双键订阅），前端 `turnTimeline.ts` 按稳定 id `notice:plan-reconciliation:<digest>` 投影为既有 `notice` part（matched=info / deviated=warn，偏差明细走 `detail` 悬停），**渲染层零改动**。

## 4. 判据与变异自检

### 4.1 判据必须打在真实行为分支

| 层 | 判据 | 咬住的真实缺陷 |
|---|---|---|
| `@lnkpi/shared` | `validatePlanChangeSet` 单测：合法集、非法 op、越界引用、派生字段污染、超限 | 承诺集不可执行 / 禁造数 |
| `pi-runtime` | `propose_plan` 单测：changes 透传、id 签发与边引用改写、`confirmed` 携带 reservedNodeIds；parity 测试钉住 TypeBox 与 zod 同构 | 承诺与执行 id 契约脱节、双 schema 漂移 |
| `apps/server` | `pi-events` 投影测试：权威校验拒绝脏承诺 ⇒ 不渲染变更区块；`reconcilePlanCommitment` 单测：一致 / 偏差 / 派生字段忽略 / **无承诺零事件** | 假绿（脏承诺被渲染）、假红（派生字段误报）、噪音（普通会话发事件） |
| `apps/web` | `AskUserCard` 渲染测试：无 changes 时旧 DOM 不变；有 changes 时统计与明细可见 | 缺省键不出现纪律、预览不可见 |

### 4.2 对账口径

对账输入为「承诺变更集」与「实际落库 `CanvasAction[]`」，两者归一到意图键 `(op, targetId, declaredDataKeys)`，判定规则见 图 2；`add_edge` 额外比对 `(source, target)` 连通性。精确匹配集合记为 matched；仅在承诺中出现的记为 `promised_only`；仅在实际中出现的记为 `landed_extra`（**服务端派生字段回写产生的动作不进此集合**，由 §1.4.3 的字段过滤在归一阶段剔除）。`status = matched` 当且仅当 `deviations.length === 0`。

```mermaid
flowchart TD
  A["承诺 CanvasAction[] + 实际 CanvasAction[]"] --> B["归一：意图键 + 声明 data 键"]
  B --> C["剔除服务端派生字段动作"]
  C --> D{"目标 id 与 op 在双方集合内？"}
  D -->|是且 data 键一致| E["matched"]
  D -->|仅承诺有| F["promised_only 偏差"]
  D -->|仅落库有| G["landed_extra 偏差"]
  D -->|data 键不同| H["field_mismatch 偏差"]
  E --> I["status=matched"]
  F --> J["status=deviated"]
  G --> J
  H --> J
```

**图 2 · 说明**：对账在意图维度判定一致与偏差，服务端派生字段回写在归一阶段剔除，避免把生成完成回写误报为承诺违约。

### 4.3 变异自检（每条必红，且源码恢复）

1. 把「无承诺不发对账事件」改为无条件发 ⇒ 普通会话判据转红；
2. 把「忽略派生字段」改为全字段比对 ⇒ 生成完成回写场景判据转红；
3. 去掉 `validatePlanChangeSet` 的引用闭包校验 ⇒ 越界引用判据转红；
4. 去掉 `propose_plan` 的 id 签发与边引用改写 ⇒ id 契约判据转红。

**实录**：M1–M4 逐条执行，4/4 目标判据转红且源码回读恢复（脚本带 SIGTERM/SIGINT 处理器，防变异残留）。

### 4.4 静态与类型门禁

`pnpm verify-spec-figures`（R1–R8）、`pnpm verify-claims`、`pnpm verify-links`、`pnpm prompt:lint`，以及 `shared` / `server` / `web` / `pi-runtime` 四处 `tsc --noEmit`（vitest 只转译不类型检查，全绿不等于可构建）。

## 5. 风险与边界

- **不阻止偏差**：本单产出可观测收据，不改变执行器的自由度；承诺集亦不进入 `stagedActions`，不阻塞任何现有写路径。
- **覆盖盲区**：对账只覆盖 `propose_plan` 的 `confirmed=true` 会话；未调用 `propose_plan` 的会话不产生承诺与收据（零噪音）。实际动作取自 `finalizeTurn` 的 `canvasActions`（`tool_execution_end.details.actions` → `persistCanvasEntities` 落库通道）；Nest 内部工具经 `AgentCanvasToolsService.persist` 直写的动作不进入该集合，不计入对账（不伪称全覆盖）。
- **易失性**：`plan_reconciliation` 与 `delivery_execution` 同为易失投影，不保证迟到回放；本单未将其写入 `executionEvents`，刷新后收据不保留（承诺卡本身仍由 `canvas_command` 落库恢复）。
- **前端环境基线**：web 侧存在既有 `ERR_REQUIRE_ESM` 导致 169 文件加载失败的环境问题；判「非回归」须以主仓基线同文件对照为准，不得直接声称全量通过。
- **后续顺序**：D2 闭环后，以 L1 基线对账（`eval-regression.yml` 需人工配 secret 并 dispatch）为前提，再推进 D1 Step2/Step3 规则改写与常驻收缩。
