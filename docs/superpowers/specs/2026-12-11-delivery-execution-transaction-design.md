# A4b 执行事务（服务端以计划驱动）· 规格补充

日期：2026-12-11
状态：设计（待用户评审）
上游：[一句话一次确认成片链 · 交付物规格](../specs/2026-12-09-one-confirm-video-chain-design.md) §4 / FR-4
父计划：[交付物 2 实施计划](../plans/2026-12-10-one-confirm-video-chain.md) §2 阶段 A / A4
前置已上线：A1（交付计划对象）· A2（自由文本确认）· A3（收据渲染）· A4a（产出方，落 `node.data.deliveryPlan`）

---

## 0. 结论摘要

A4b 要做的是父计划 §A4 前置核实收敛出的三件事中的**第①件**：

> **服务端持有 `DeliveryPlan`，以计划驱动执行。**

不是「再写一套编排」，也不是「模型自己按计划走」。

### 0.1 一句话定义

> 确认之后，**服务端**按 `node.data.deliveryPlan` 决定下一步该做什么、做完该做什么；
> 模型只在「需要新的创作判断」时才是决策者，**不得自行决定跳过/替换/重排计划中的步骤**。

### 0.2 与 A4c 的边界

| 步骤 | 归属 | 内容 |
|---|---|---|
| **A4b**（本次） | 交付物 2 | 计划驱动的**推进**（做什么、做完做什么）；执行中事务视图 |
| **A4c** | 交付物 2 | 失败 ⇒ `NEEDS_REPAIR` + FR-6 用户化修复选项 |
| 交付物 3 | 交付物 3 | 自愈阶梯（谁来重试）—— **A4b 不写重试逻辑** |

---

## 1. 代码核实（本节全部为回代码核实结论，非推测）

> 纪律：父计划 §1 要求「回代码核实一切断言」；记忆教训 #1095（据「既有范式」立论被证伪）。

### 1.1 `run_*` 是 job 化的 ⇒ 事务**不能**是同步阻塞串行

`services/pi-runtime/src/tools/generation.ts:122-132`（P1-B job 化，spec 2026-11-01 §4.1）：

```
start-* 即返 job handle（{generationRecordId}），回合即刻收口；
生成在 Nest 异步执行，终态由 Nest 写 SSOT + 结算点直发 notify-generation，
模型经 lane followUp 注入获知结果。
同步持至终态 / 进度 ticker / node_status 广播全部退役。
```

⇒ **推论 1**：执行事务的各步之间**天然跨回合**（视频生成最长 ~11min）。
⇒ **推论 2**：不存在「一个 HTTP 请求里跑完 生成→时间线→trim→render」的写法。
⇒ **推论 3**：事务推进必须由**事件驱动**（结算点 / 通知注入），不是由调用栈驱动。

### 1.2 Nest 侧**不存在**任何「执行事务」概念

全量搜索 `executionTransaction` / `ExecutionTransaction` / `deliveryExecution` / `taskState`
于 `apps/server/src/` + `packages/shared/src/` + `services/pi-runtime/src/` ⇒ **零命中**。

⇒ 执行事务是**新建**的（不是「接线既有物」）。必须守住第一原则：新建的是**编排层**，
不是新的生成链路、不是新的确认机制、不是新的状态存储体系。

### 1.3 「执行中」事务视图的现成载体 = `task_list` 事件 + 前端 todo 面板

| 层 | 事实 | 位置 |
|---|---|---|
| 事件 | `task_list` / `task_update` 由 **Nest** 从工具结果 `details.todo.diff` 提取 | `apps/server/src/agent/pi-runtime/pi-events.ts:585-660` |
| 状态映射 | `completed→done` / `in_progress→running` / 其余→`pending` | `pi-events.ts:619-626` |
| 前端协议 | `TaskItemStatus = pending｜running｜retrying｜done｜failed｜needs_user｜skipped` | `apps/web/src/components/agent/agentTaskProgress.ts:2-9` |
| 前端消费 | `applyTaskEvent` 消费 payload status | `agentTaskProgress.ts` |
| 前端渲染 | 执行中卡片主文案 = `activeForm ?? title` | `agentTaskProgress.ts:17-18` |

⭐ **`needs_user` 已在协议里** ⇒ FR-4 的「执行中 / 完成 / 需修复」三态**不需要新造状态枚举**。

⚠️ **但当前链路的绑定关系是「模型发 todo_write」**：
`todo_write` 是模型工具（`services/pi-runtime/src/tools/todo.ts:309`），
事件由 Nest 从**模型工具结果**里提取 ⇒ 若要「服务端按计划推进并投影进度」，
**必须有一条不依赖模型主动调用的进度投影通道**。

### 1.4 「计划缺失 ⇒ 不进入执行事务」的兜底是必需的

父计划 §A4 前置核实末段：

> ⚠️ **模型是否真会产出合法计划**是行为问题（需 prompt/skill 配合），
> 不能靠代码保证 ⇒ A4 必须保留「计划缺失 ⇒ 不进入执行事务 ⇒ 不静默按模型自由意图执行」的兜底。

⇒ 本规格把这条写成**硬判据**（AC-B4）。

### 1.5 既有编排先例与其边界

`apps/server/src/studio/video-generation.orchestrator.ts`（191 行）——
**单个视频生成任务**的编排（start + 轮询至终态，poll 超时 1_260_000ms）。

⇒ 可参考其「轮询 + 墙钟上限」的范式；
⇒ 但它**不覆盖**「多 clip → 时间线 → trim → render」的多步事务，
⇒ 且它走的是**同步轮询**路径（与 §1.1 的 job 化新语义并存，历史路径）⇒ **不可直接复用为事务编排器**。

### 1.6 确认链路已存在，A4b 不新建

- `GenerationGateStore.markProposed({confirmed})`（`generation-gate.ts:18-37`）
  ⇒ 确认后 `wasProposedThisTurn` 不判同轮自批；
- 放行依据是**节点状态**（`node.data.status === 'pending_confirm'`）
  ⇒ 一次确认后，所有 `pending_confirm` 节点都可 `run_*`；
- `video_timeline_render` 额外要求 `proposalKind === 'video_timeline_render'`
  （`generation-gate.ts:119`）⇒ render 授权必须走既有 propose-render 语义，**不得**放宽。

⇒ **A4b 的编排每一步仍必须走既有 gate 校验**，只把「同一用户轮内多次确认」放宽为
「一次确认授权批内多步」（父计划 §4 风险表第 1 行）。

---

## 2. 设计

### 2.1 执行事务对象（新建，落在 Nest 侧）

```
deliveryExecution: {
  id,                     // 事务 id
  sessionId,
  planDigest,             // 计划指纹（= deliveryPlanDigest）
  plan,                   // 归一化后的 DeliveryPlan 副本（服务端持有）
  state,                  // 'running' | 'completed' | 'needs_repair'
  step,                   // 当前步骤键（见 §2.2 步骤表）
  steps: [{ key, status, detail? }],   // 每步的执行事实（FR-8 可观测）
  createdAt, updatedAt
}
```

**存放位置**：`node.data.deliveryExecution`（与 `node.data.deliveryPlan` 同域）
⇒ **理由**：① 与计划同源同域，避免第二套状态存储；
② 画布节点本就是「用户可见对象的状态载体」；③ 前端投影路径现成（`useProposalNodeData` 读 `node.data.*`）。

**写入方**：Nest（`AgentCanvasToolsService` 或其新邻居服务）。

### 2.2 步骤表（计划 ⇒ 步骤的映射）

| step key | 由计划的哪个字段推出 | 既有落点 |
|---|---|---|
| `generate` | `clips[]`（每个 clip 一个视频节点） | `POST /agent/internal/start-video-generation` |
| `timeline` | `timeline.sourceNodeIds` | `POST /agent/internal/video-timeline/create` |
| `trim` | `timeline.trims[]` | `POST /agent/internal/video-timeline/edit`（ops） |
| `render` | `timeline.export` + 计划已授权 | `POST /agent/internal/video-timeline/propose-render` → `/render` |

⚠️ **步骤表不等于「自动生成节点」**：节点创建仍由模型在 propose 阶段完成（`clips[].nodeId` 可选，
存在则复用）。若计划里某个 clip 没有 `nodeId` ⇒ **该步无法推进 ⇒ 进 `needs_repair`**（不造节点）。

⭐ **M5 核实结果（2026-12-11，回代码）**：
`VideoTimelineService.render`（`apps/server/src/agent/video-timeline.service.ts:185-215`）
要求 `node.data.status === 'pending_confirm'` **且** `node.data.proposalKind === 'video_timeline_render'`
⇒ **render 必须先有 propose-render 落下的 proposalKind**，
且 **`render` 端点本身不会自动 propose-render**（`propose-render` 是独立端点），
⇒ 执行事务的 render 步**必须显式走两步**（propose-render ⇒ render），不得假设 render 会自举。
⚠️ 这与父计划 §1.2.1 表格里「内部自动 propose-render → render」的表述**不一致**
⇒ 以代码为准（记忆教训：断言必须回代码核实）。

### 2.3 推进规则（计划驱动的核心）

```
确认事件到达
  → 读 node.data.deliveryPlan
      ├─ 无 / 非法 ⇒ 不进入执行事务（AC-B4：不得静默按模型自由意图执行）
      └─ 有 ⇒ 建 execution（state=running），投影首屏「执行中」
  → 每步推进前：
      ├─ 校验计划指纹未变（planDigest 比对）——变了 ⇒ needs_repair（AC-B3）
      ├─ 校验该步的目标节点仍处于 gate 允许的状态（不放宽既有 gate）
      └─ 执行既有端点
  → 某步终态成功 ⇒ 标记该步 done ⇒ 推下一步
  → 某步终态失败 ⇒ state=needs_repair（**A4c 接管**，本次只负责置态与投影）
  → 全部步骤 done ⇒ state=completed
```

### 2.4 「执行中」事务视图

**一条既有通道，不新建**：复用 `task_list` / `task_update` 事件与前端 todo 面板。

| 事务步骤 | task item status | activeForm（执行中主文案） |
|---|---|---|
| 等待 `generate` 终态 | `running` | 「正在生成第 N 条镜头」 |
| `generate` 完成 | `done` | — |
| `timeline` | `running` | 「正在编排时间线」 |
| `trim` | `running` | 「正在校准时长」 |
| `render` | `running` | 「正在渲染成片」 |
| 全部完成 | `done` | — |
| 某步失败 | `needs_user` | 「需要你选择如何继续」 |

⭐ **但需一条「服务端主动投影」的通道**（§1.3：现有通道绑定模型主动调 `todo_write`）。

### 2.5 进度投影通道：选定**选项 a**（服务端直接产事件）

> 结论依据（回代码核实，2026-12-11）：

| 核实点 | 事实 | 位置 |
|---|---|---|
| Nest 的 SSE 循环已直接 `yield` task 事件 | `for (const task of extractTaskEvents(event)) { pushTraceEvent(...); yield task }` ⇒ **SSE 产出方在 Nest**，不限于 runtime | `apps/server/src/agent/agent.service.ts:4231-4234` |
| Nest 已有「不经模型」的独立通知通道 | 结算点 `notifyPendingForSession`（reaper + L1 store-and-forward）直发 runtime/前端 | `apps/server/src/agent/pi-runtime/late-generation-notify.ts:201/438` |
| 事件产出与工具结果的耦合点 | `extractTaskEvents` **只**从 `tool_execution_end` 的 `details.todo` 提取 ⇒ **模型不调 `todo_write` 就没有 task 事件** | `pi-events.ts:650-660` |

⇒ **选定 a**：让执行事务的状态变更经 Nest 的 SSE 通道**直接产出** `task_list`/`task_update` 事件
（不伪造工具结果）。
⇒ 代价：需在 Nest 增加一条「非工具结果派生」的 task 事件产出路径。
⇒ 收益：不污染「事件必须来自真实工具执行」的语义；前端协议零改动。

⚠️ **已排除 b**（服务端合成假 `todo_write` 工具结果）：那会让前端把服务端投影显示成模型调用，
且违反「事件来自真实工具执行」的既有语义。

### 2.6 不做什么（防越界）

| 不做 | 理由 |
|---|---|
| 不新建生成链路 | 复用 `start-video-generation` 等既有端点 |
| 不新建确认机制 | 复用 A2 的 `submitAnswers` + 既有 generation gate |
| 不写重试/自愈逻辑 | 归交付物 3（父计划 §5 边界） |
| 不做失败修复选项 UI | 归 A4c |
| 不做复杂方案卡（阶段 B） | 父计划 §2 阶段 B |
| 不改前端 todo 面板协议 | `TaskItemStatus` 已含 `running`/`needs_user` |
| 不复活 `ProposeConfirmOverlay` | 2026-11-22 用户拍板已退役，有测试断言其不存在 |

### 2.7 ⚠️ 本规格的落地被切成两段（本节是实施期的诚实切分）

**A4b-1（本规格已落地的那一段）**：

| 层 | 交付物 |
|---|---|
| S1 | `packages/shared/src/deliveryExecution.ts`：步骤推导 / 幂等 id / 单调推进 / 完成判定 / 失败置态（纯函数，18 条单测 + 7/7 变异自检） |
| S2 | `apps/server/src/agent/delivery-execution.service.ts`：服务端持有计划、fail-closed、指纹比对、幂等、落盘 `node.data.deliveryExecution`（19 条单测 + 6/6 变异自检） |
| S3/S4 | 内部端点 `delivery-execution/start` / `delivery-execution/get` + module 注册 |
| S5 | 进度投影：`SessionEventBus` 新增 `delivery_execution` 通道 → `agent.service.ts` 主路径订阅 → `pi-events.ts` 产 `task_list`（前端零改动） |
| S6 | runtime 确认成功臂调 `/delivery-execution/start`（仅 video 节点、失败不炸主链） |

**A4b-2（尚未落地）= 执行器**：把「步骤完成」变成「自动推进下一步」的那一层。

⚠️ **A4b-1 单独上线是惰性的**：事务建好后停在 `state='running'` + 首步 `pending`，
因为**没有任何代码调用 `advance()`** ⇒ 不会自动发起生成、不会自动编排时间线、不会自动渲染。
⇒ **A4b-2 未落地前，不得对外宣称「一次确认贯通成片」已闭环**。
⇒ A4b-2 的规格与实施计划见
[交付执行器规格](./2026-12-11-delivery-execution-runner-design.md) 与
[交付执行器实施计划](../plans/2026-12-11-delivery-execution-runner.md)。

### 2.8 执行器的关键代码事实（2026-12-11 回代码核实，供 A4b-2 直接引用）

| # | 事实 | 位置 | 对 A4b-2 的约束 |
|---|---|---|---|
| E1 | 视频生成是 **fire-and-forget**：`this.completeVideo(record.id, …).catch(console.error)` | `apps/server/src/studio/studio.service.ts:2354-2363` | 事务**不能**靠调用栈推进，必须读 SSOT |
| E2 | 生成终态**回写节点**：`syncAgentNodeStatus(existing, { status:'completed', url })` | `studio.service.ts:3324`（成功）/ `:3350`（BYOK `fallback_pending`） | ⇒ **统一可观测信号 = `node.data.status`** |
| E3 | Nest 侧 `startVideoGeneration` **不校验** `status==='pending_confirm'` | `apps/server/src/agent/agent-canvas-tools.service.ts:2851-2898`（gate 在 runtime `generation-gate.ts`） | ⇒ 服务端执行器**必须自带 gate 校验**，否则等于绕过确认 |
| E4 | `VideoTimelineService.create` **硬编码** export（`1080p` / `keepFullAudioTail:false` / `volume:1`） | `apps/server/src/agent/video-timeline.service.ts:87-93` | ⇒ 计划的 `timeline.export` 参数**会被丢弃** ⇒ 必须有一步把 export 写回 timeline |
| E5 | `create` 产出的草稿节点 id = `vt_<uuid>`，**只在运行时产生** | `video-timeline.service.ts:106` | ⇒ 事务必须记 `draftNodeId`，否则后续步无锚点 |
| E6 | render 授权由 `edit` 的 render-requesting op 触发（`reduced.requestsRender` ⇒ 置 `pending_confirm` + `proposalKind:'video_timeline_render'`） | `video-timeline.service.ts:164-170` | ⇒ render 步必须显式走 **edit(带 render 请求) ⇒ render** 两步 |
| E7 | render 端点只**建 queued 记录**；真正渲染在**独立进程**的 worker 里 | `video-timeline.service.ts:197-212` + `apps/server/src/video-timeline.worker.ts`（setInterval 3s） | ⇒ 执行器**不可能**靠进程内 hook 感知 render 完成 ⇒ 必须读 SSOT（草稿节点 `status`） |
| E8 | worker 完成时写草稿 `status:'completed'` + 新建成片节点 `vf_<uuid>`；失败写 `status:'failed'` | `apps/server/src/agent/video-timeline.worker.ts:160-189` / `:214-234` | ⇒ 同 E2，统一读 `node.data.status` |
| E9 | `DeliveryClip.nodeId` 是**模型提供**的，服务端不推导 | `packages/shared/src/deliveryPlan.ts:52` | ⇒ 缺失即 `needs_repair`（不造节点），不得兜底新建 |

---

## 3. 功能需求

### FR-B1 服务端持有计划

- 执行事务必须以 `node.data.deliveryPlan`（服务端写侧校验过的归一化副本）为唯一权威输入；
- 执行事务内必须持有计划副本与 `planDigest`；
- **禁止**从模型输出/自由文本/工具参数重新拼一份「像计划」的东西。

### FR-B2 计划缺失 ⇒ 不进入执行事务（fail-closed）

- 节点无 `deliveryPlan`、或 `deliveryPlan` 非法 ⇒ **不进入执行事务**；
- 此时**不得**按模型自由意图继续执行付费生成；
- 必须给出可观察事实（`deliveryExecution` 不存在，或 `state='needs_repair'` 且 `detail` 标明「无计划」）。

### FR-B3 计划变更 ⇒ 回到确认（AC6 机械判定）

- 事务推进前必须比对当前计划指纹与事务建立时的 `planDigest`；
- 不一致 ⇒ 不得继续执行 ⇒ 转 `needs_repair`（**由 A4c 呈现「变更需重新确认」**）。

### FR-B4 步骤推进由计划决定

- 步骤集合与顺序由计划字段决定（§2.2）；
- 模型不得跳过步骤、不得插入计划外步骤、不得自行改写步骤参数；
- 某步骤的目标缺失（如 clip 无 `nodeId`）⇒ 该步不可推进 ⇒ `needs_repair`（**不造数**）。

### FR-B5 每步仍走既有 gate

- 每一步执行前必须通过既有 `checkGenerationGate` 等价校验；
- **不得**为「跑通一句话」放宽 `pending_confirm` / `proposalKind` 的 SSOT 校验；
- render 必须仍走 `propose-render` ⇒ `render` 语义（既有 `acceptsTimelineProposal`）。

### FR-B6 单事务视图

- 用户在事务期间只感知「执行中 / 完成 / 需修复」；
- 内部步骤**不得**各自弹出用户可见确认；
- 内部工具调用日志可观测，但不作为用户确认点。

### FR-B7 事务事实可查（FR-8）

- 每个执行事务必须留下：分类结果、确认卡类型与确认时间、计划摘要、每个 clip 的
  GenerationRecord、时间线节点与 trim 后时长、render 记录与成片 URL、失败原因；
- **验收不得依赖「模型说完成了」**。

### FR-B8 幂等与重入

- 同一节点重复收到确认事件 ⇒ 不得重复创建执行事务；
- 事务进行中再次收到确认 ⇒ 视为**无操作**（不重启、不并行第二步）；
- 步骤重试（若发生）必须幂等：同一 step key 不产生两条并行记录。

---

## 4. 验收判据

| # | 判据 | 验证方式 |
|---|---|---|
| AC-B1 | 计划存在时，事务按 `clips → timeline → trim → render` 顺序推进，每步都有执行事实 | 状态机单测 + 事务事实快照 |
| AC-B2 | 事务推进中模型不得插队：模型额外发起的计划外工具调用不改变事务步骤序列 | 单测（事务步骤序列断言） |
| AC-B3 | 计划指纹变化 ⇒ 事务不再推进，转 `needs_repair` | 变异自检① |
| AC-B4 | 计划缺失/非法 ⇒ 不进入执行事务（fail-closed） | 变异自检② |
| AC-B5 | 每步执行仍受既有 gate 约束（未确认节点不得 `run_*`；render 需 `proposalKind`） | gate 单测 + 变异自检③ |
| AC-B6 | 事务期间不产生额外用户可见确认 | 事件流断言 |
| AC-B7 | 事务视图投影为**同一张**执行中卡片，状态取自 `TaskItemStatus` 既有枚举 | 前端投影单测 |
| AC-B8 | 事务幂等：重复确认不产生第二个事务 | 单测 |
| AC-B9 | 每步失败 ⇒ `needs_repair`（**不自愈、不重试**） | 单测 + 失败注入 |

> **变异自检最低集合**（针对 A4b 维度）：
> 1. 删除「计划指纹比对」⇒ AC-B3 必须转红；
> 2. 把 fail-closed 改成「计划缺失时按模型意图继续」⇒ AC-B4 必须转红；
> 3. 让某一步绕过既有 gate ⇒ AC-B5 必须转红；
> 4. 让模型可插入计划外步骤 ⇒ AC-B2 必须转红。

---

## 5. 风险与边界

| 风险 | 对策 |
|---|---|
| 执行事务绕过 gate 安全边界 | 每步仍走既有 gate 校验（FR-B5）；不放宽 `pending_confirm`/`proposalKind` |
| 模型自由改写计划 | 计划对象是 SSOT + 指纹比对（FR-B1/B3） |
| 新建第二套状态存储 | 事务落 `node.data.deliveryExecution`，与计划同域（§2.1） |
| 伪造工具结果投影进度 | 选项 a：服务端直接发事件，不伪造工具结果（§2.5） |
| 重复确认导致并行执行 | 幂等 + 重入保护（FR-B8） |
| 事务永不终止 | 每步有终态；失败 ⇒ `needs_repair`（A4c）；**本步不写超时/重试**（归交付物 3） |
| 与交付物 3 重复实现自愈 | 本步**只置态**，不重试（§0.2 边界） |

---

## 6. 未闭环项（必须显式登记）

- ⛔ **A4b-2 执行器未落地** ⇒ `advance()` **没有任何调用方** ⇒ 事务建好后停在
  `state='running'` + 首步 `pending` ⇒ **不会自动推进**（不发起生成 / 不编排时间线 / 不渲染）。
  ⇒ A4b-1 单独上线是**惰性**的；「一次确认贯通成片」**尚未闭环**。
  规格与计划：[交付执行器规格](./2026-12-11-delivery-execution-runner-design.md) ·
  [交付执行器实施计划](../plans/2026-12-11-delivery-execution-runner.md)。
- ⚠️ **模型是否真会产出合法计划** ⇒ 行为问题（需 prompt/skill + 真机取证）。
  A4b 只能保证「**有计划就按计划走，没计划就不走**」，不能保证「一定有计划」。
- ⚠️ **模型收到注入的 answer 后是否真会在同回合继续发起 `run_*`** ⇒ 行为验收项（生产取证）。
- ⚠️ **A5 预检未接** ⇒ `preflight` 恒为空 ⇒ 「预检失败不得静默生成」在 A4b 阶段仍无服务端依据。
- ⚠️ **A4c 未接** ⇒ `needs_repair` 只有状态，**没有用户可选的修复项**（FR-6 表格未落地）。
- ⚠️ **批量授权语义未定** ⇒ 一次确认授权「计划里的 N 个 clip 节点」，但那些节点各自仍是
  `pending_confirm`；服务端执行器如何在**不放宽**既有 gate 的前提下表达「这一次确认覆盖整批」
  （A4b-2 §2.5 待拍板）。
