# 交付物 2「一句话一次确认成片链」实施计划

日期：2026-12-10
规格：[一句话一次确认成片链 · 交付物规格](../../docs/superpowers/specs/2026-12-09-one-confirm-video-chain-design.md)
总需求：[一句话出多 beat 成片 · 需求规格](../../docs/superpowers/specs/2026-12-09-one-sentence-video-delivery-requirements.md)
分支：`feat/one-confirm-video-chain`（基于 master `00228f1e`）
worktree：`.worktrees/one-confirm-chain`

## 0. 第一原则声明（实施前复检）

| 判据 | 结论 |
|---|---|
| ① 等价物检索 | 已检索 propose/confirm/gate/late-answer/timeline 机制，**确认链路的 4 个环节全部有既有实现**，本交付物是**接线**不是新建（详见 §1） |
| ② 接线优先于新建 | 不新增第二套视频生成链路；不绕过 generation gate；不新建确认卡协议 |
| ③ 禁造数 / 禁自报 | 成功判据只认 GenerationRecord / 画布节点 / timeline / render / 成片 URL / ffprobe |

## 1. 等价物检索结论（**决定实施面的关键**）

规格 §1.2 的 M1–M8 已列机制名，但实施前必须回代码核实「是否真是同一条路径」——
（记忆教训：#1095 据「既有范式」立论被证伪，那两处都是「注入 agent 回合」而非 Nest 直落）。

### 1.1 逐处核实结果

| 规格编号 | 声称机制 | **核实后的事实** | 可否直接复用 |
|---|---|---|---|
| M4 | `GenerationGateStore.markProposed({confirmed:true})` 允许确认后的同轮 run_* | `services/pi-runtime/src/gate/generation-gate.ts:18-37` 确有 `confirmed` 字段；`wasProposedThisTurn` 在 `confirmed=true` 时返回 false ⇒ 不被判「同轮自批」 | ✅ 可复用 |
| M5 | `video_timeline_render` 额外要求 `pending_confirm` + `proposalKind=video_timeline_render` | `generation-gate.ts:166-170` `acceptsTimelineProposal()` 精确实现；`:204`/`:229` 两处放行分支都校验它 | ✅ 可复用 |
| M1 | `propose_generation` 阻塞等待用户确认 | `tools/canvas-write.ts:660-730`：**answered 必须映射成 confirmed**；确认臂只认**正证据**（`:725 confirmed:true`），终态本身无表决权 | ✅ 可复用 |
| M2 | `/sessions/:sessionId/late-answer` | `app.ts:584-620` 存在，`kind=answer|decline`，走 `manager.lateAnswerInject` | ⚠️ **只塞文本回模型，无结构化确认语义**（见 §1.2 缺口） |
| M3 | `pending-registry` 记录 answered/confirmed 并回传 confirmed | `pending-registry.ts` 有 `onSettled({status, confirmed})` 回调 | ✅ 可复用（但 pending 卡 ≠ 视频确认卡） |

### 1.2 真实缺口（**实施面由此确定**）

核实后，缺口不是「没有确认机制」，而是**三处具体断点**：

**缺口①：确认事实没有结构化载体**
`lateAnswerInject`（`session-manager.ts:2520-2552`）把确认转成纯文本
`"[迟到答案] 用户此前对提问（…）的回应…"` 塞回模型。
⇒ 模型**无法机械地**知道自己拿到的是「确认」还是「新一轮创作请求」。
⇒ 对应规格 FR-1 第 1/2 条：**自由文本"确认"必须优先结算 pending 卡，不得当作新创作请求追加**。
⇒ 现状：`[迟到答案]` 文本会被模型当成普通上下文，**下一句"再拍个片子"极可能被当成新一轮请求**。

**缺口②：没有"一次确认贯通"的执行事务**
现有 `run_video_generation` → `video_timeline_create` → `video_timeline_render` 三步
需要模型**逐个发起**，每步都可能自触发门禁拦截（`generation-gate.ts:204/229`）。
⇒ 对应规格 FR-4。
⇒ 现状：**每次 propose/render 都是独立回合**，这是"一句话出不了成片"的直接机制原因。

**缺口③：没有交付计划对象**
确认卡内容是模型自由生成的自然语言（`canvas-write.ts` 的 questions/meta），
**没有结构化的 `deliveryPlan`**（规格 §4.2）。
⇒ 对应规格 FR-2 / FR-3 / AC6（关键字段变更必须重新确认）。
⇒ 现状：**无法机械校验"确认的到底是什么"**，也无法保证"按计划执行、不得模型自由改写"。

### 1.2.1 ⚠️ 实施期间新发现：前端**已有**提案确认接线（初版等价物检索遗漏）

回代码核实 A2 落点时发现：`AgentSideRail.vue:1902-1923`（审核回路 ④⑤）**已经**把
「用户直接对话」接线成「对 proposal 卡的 answer 提交」：

```ts
if (!pendingQ && pendingP && pendingP.toolName === 'propose_generation') {
  const callId = resolveProposeCancelCallId(pendingP)
  if (callId) {
    agent.trackWaitingUser({ status: 'resolved', toolName: 'propose_generation', callId, reason: 'answered' })
    const result = await submitAnswers({ ..., callId, answers: {}, note: message.trim() }, answersPost)
    ...
    return   // ← 不落回普通新轮
  }
}
```

⇒ **初版规格 §1.2 的 M1–M8 没登记这条既有机制**（记忆教训：#1095 据「既有范式」立论被证伪，
   那些地方是「注入 agent 回合」而非 Nest 直落；本次同理 ⇒ 必须回代码核实每条断言）。

**但它有一个真实缺陷**（这才是 A2 的价值）：

> 它把**任何**对话消息**无条件**作为 answer 提交 ⇒ **用户说「取消」也会被当成确认** ⇒
> 想撤销却被确认执行 ⇒ 可能误触发付费生成。

⇒ A2 的正确形态不是「新建一条确认通道」，而是**给这条既有接线装上确定性意图判定**：
- `decline` ⇒ 走 `decision:'decline'`（runtime 以 aborted 交还）；
- `confirm` / `revise` ⇒ 走 answer（revise 的修改意见由 `note` 承载）；
- `new_request` / `unknown` ⇒ 落回普通新轮（不劫持用户消息，fail-closed）。

**两条路径的边界（不重叠）**：

| 层 | 端点 | 覆盖入口 | 角色 |
|---|---|---|---|
| 前端 `AgentSideRail.sendMessage` | `POST /sessions/:id/answers` | 对话页（主路径） | **主战场**：判定 + 决策 |
| 服务端 `AgentService.followUpPiRun` | `POST /runs/followup` | API 直调 / 移动端等非前端入口 | **兜底**：防止绕过前端时确认被当新请求 |

⇒ 两层用**同一份** shared 判定（`classifyFreeTextIntent`）⇒ 口径不分叉。

### 1.3 实施面收敛

基于上述，交付物 2 的实施**不是**新写视频链路，而是三处接线：

```
缺口① → 给既有提案确认接线装上确定性意图判定（前端主路径 + 服务端兜底）（FR-1）
缺口② → 确认后执行事务：把三步串成一个内部事务（FR-4）
缺口③ → 交付计划对象 + 确认卡渲染（FR-2 / FR-3 / AC6）
```

## 2. 分阶段实施（与规格 §7 一致）

### 阶段 A：简单成片闭环（本期）

| 步骤 | 内容 | 规格 | 验收 |
|---|---|---|---|
| A1 | **交付计划对象**：`deliveryPlan` 结构（§4.2）+ 类型 + 校验 | FR-2 / FR-3 | 类型单测 + 变异自检 |
| A2 | **自由文本确认解析**：pending 存在时，识别明确确认词 → 结算为确认，不追加为新创作请求 | FR-1 | 单测（AC3）+ 变异自检① |
| A3 | **确认卡渲染**：把 `deliveryPlan` 投影为前端可渲染的执行收据（条数/时长/模型/预算/三动作） | FR-2 | 组件单测 |
| A4 | **执行事务**：确认后按计划串起 生成→时间线→trim→render，中间不再打断用户 | FR-4 | 单测（AC4）+ 变异自检② |
| A5 | **预检**：素材可达 / 模型可用 / 预算 / beat 覆盖 | FR-5 | 单测（AC9） |
| A6 | **音频策略** | FR-7 | 单测 |

### A3 细化（2026-12-10 实施期间回代码核实后的结论）

⭐ **规格 FR-2 的「确认 / 修改 / 取消」三动作已有现成等价物** —— 对话时间线的 proposal 卡
（`AgentTurnTimeline.vue:729+`）本就有三动作：「落锚生成」/「参数微调」（aria-label）/
「取消」（aria-label），分别 emit `confirmProposal` / 打开微调 Sheet / `cancelProposal`
（走 `decision:'decline'`）。

⇒ **A3 不新建按钮组、不新建卡片**，只做两件事：

1. **收据内容**：把**权威**交付计划投影成执行收据
   （条数 / 每条 role+时长+beat / 参考 / 模型 / 音频策略 / 成片与时间线 / 预算 / 指纹）；
2. **指纹消费**：收据 digest 复用 `deliveryPlanDigest`（AC6 变更检测）——
   此前 A1 的 digest **零消费者**，A3 是它的第一个消费点。

⚠️ **形态边界（回代码核实，不是推测）**：

- 决策面**唯一在对话时间线 proposal 卡**（2026-11-22 用户拍板：画布只承担预览，
  `ProposeConfirmOverlay` 三钮整体退场，`.vue`/`.test.ts` 已删，
  `CanvasPage.decisionSurface.test.ts` 断言其不存在）
  ⇒ **A3 不得复活 overlay**（会被该既有测试直接判红 = 逆向改已退役的产品决策）。
- 收据的**权威来源** = `node.data.deliveryPlan`（与既有 `audioScripts` 等回执同路径）；
  前端**不得**从零散字段拼一份「像计划」的东西
  ⇒ 那会让用户看到的收据与系统实际执行的对象不是同一个（FR-2 的实质失败）。
- **fail-closed**：node data 上没有**合法** `deliveryPlan` ⇒ 整区不渲染
  （不造数、不假装有收据、绝不给「尽力而为的部分收据」）。

⚠️ **本步缺口（必须显式登记，不得假装已闭环）**：

`node.data.deliveryPlan` 的**写入方尚未接线** —— 计划须由模型/服务端在提议时产出并落盘，
归属 **A4（执行事务：服务端持有计划 ⇒ 才能保证「按计划执行、不得模型自由改写」与 AC6 的
「变更必须重新确认」可机械判定）**。

⇒ 本步交付的是**渲染层 + 契约 + 严格 fail-closed**；生产上收据区**暂不会出现**，
待 A4 接线后**无需改前端**即可生效。

### 阶段 B：复杂方案闭环（后续）
方案卡、分集/分镜计划、方案确认后自动执行、复杂预算与风险闸（FR-3 全量 / FR-5.6）。

## 3. 实施纪律（每条都对应一次真实踩坑）

1. **先规格后动手**：本计划与规格已评审（#1100 合并）；实施中若发现规格与代码冲突，
   **先回规格**再改代码，不得在代码里"顺手修正规格"。
2. **禁造数**：验收判据只认服务端事实（GenerationRecord / 节点状态 / timeline / render 记录 / 成片 URL / ffprobe），
   不认模型自述，不认"跑通了"。
3. **确认不得被绕过**：`pending_confirm` + `proposalKind` 的 SSOT 校验必须保留；
   任何"为了跑通一句话"而放宽 gate 的改动**一律拒绝**（规格 §8 风险条）。
4. **变异自检随写随做**：每条 AC 至少配 1 条变异用例（规格 §6 列了 4 条最低集合）。
5. **分支纪律**：master 不动；提交 → PR → 盯 CI → **合并/部署/取证单独授权**。
6. **回代码核实一切断言**：行号可能指向死代码（记忆 §35 教训）。每个"既有机制"断言已在 §1 逐处核实，
   实施中新增断言同样要核实。

## 4. 风险与对策

| 风险 | 对策 |
|---|---|
| 执行事务绕过 gate 安全边界 | 事务内部每一步仍走既有 `checkGenerationGate`，只把「同一用户轮内多次确认」放宽为「一次确认授权批内多步」 |
| 模型自由改写计划 | 计划对象是 SSOT；执行前校验计划摘要与确认时一致，不一致则回 `AWAIT_*_CONFIRM` |
| 成本放大 | 执行收据显示预算；超预算中止并回用户 |
| 分类误判 | 提供"改为简单直出 / 改为先定方案"切换入口（规格 §8） |
| 自由文本确认误判（把"先别做"当成确认） | 确认词表**白名单 + 否定词优先**；拿不准时**不结算**（fail-closed） |

## 5. 与其它交付物的边界

- **交付物 1**（已上线）：导出按钮读运行时能力位 —— 是本次的前置依赖，不改。
- **交付物 3**（未实施）：失败自愈阶梯 —— 规格已明确「谁来重试」归交付物 3；
  本交付物只负责**产出结构化失败事实 + 提供修复选项**（规格 FR-6 注）。
  ⇒ 本次**不得**在交付物 2 内私写重试逻辑。

---

### A4 前置核实（2026-12-10，实施 A3 时顺带查清 ⇒ 避免 A4 重复造轮子）

⭐ **A4 的执行骨架大概率已存在**（来自 A1 阶段已核实的 M4/M5）：

- **M4** `GenerationGateStore.markProposed({confirmed:true})` —— 允许**确认后的同轮 `run_*`**，
  SSOT `pending_confirm` 兜底。规格原文即「**一次确认后允许同批生成调用，不再强行拆成用户可见回合**」
  ⇒ 这已是「执行事务」的骨架（当前由**模型自由发起**各步，gate 只负责放行）。
- **M5** `video_timeline_render` 额外要求节点 `status=pending_confirm` 且
  `proposalKind=video_timeline_render` ⇒ 一次性收据授权 render，内部自动 propose-render → render。

⇒ A4 的真实缺口**不是**「再写一套编排」，而是三件事：

| 缺口 | 现状 | A4 要做的 |
|---|---|---|
| ① 计划无 SSOT | 计划由模型自由发起各步 ⇒ 「按计划执行」无机械保证 | 服务端持有 `DeliveryPlan`，以计划驱动执行 |
| ② 无「执行中」事务视图 | 内部步骤是独立回合 | 用户侧呈现为同一「执行中」事务（FR-4） |
| ③ 无失败修复闸 | 失败即停在回合 | `NEEDS_REPAIR` + FR-6 用户化选项（与交付物 3 阶梯衔接） |

⭐ **产出方（`node.data.deliveryPlan` 的写入）已有现成范式**：
`propose_generation` 的**音频内联参数**（`kind/voice/roles/scripts/caption/lyrics/instrumental`）
就是「**结构化参数随提议携带 ⇒ 落 node data ⇒ 确认卡只读展示**」的完整先例
（`useProposalNodeData` 的 `audioScriptsSegments/audioLyricsChars` 正是读它）。
⇒ 产出方应沿用同一范式：`propose_generation` 增加**可选** `delivery_plan` 参数 ⇒ propose 时落 node data。

⚠️ **硬事实约束（影响方案选型）**：`services/pi-runtime/package.json` **无 `@lnkpi/shared` 依赖**
（只有 pi-ai / pi-agent-core / pi-mcp / readability / fastify / jsdom / turndown / typebox）。

⇒ 校验落点三选一（**待拍板**）：

| 选项 | 做法 | 代价 |
|---|---|---|
| **a（推荐）** | **写侧透传 + 读侧校验**：pi-runtime 只把 `delivery_plan` 原样写进 node data，**不做 schema 校验**；校验在读侧（前端 `useProposalNodeData` 已 fail-closed；服务端可再校验一次） | **零新增依赖、零构建风险**（pi-runtime 是独立镜像，改依赖要重验构建） |
| b | pi-runtime 加 `@lnkpi/shared` 依赖，用 `validateDeliveryPlan` 在写侧拒 | 跨包依赖 + 镜像构建变更（该服务有独立 Docker 流程） |
| c | 校验放 apps/server（Nest 侧），pi-runtime 完全不碰 | 需要 Nest 侧新增写入路径 ⇒ 跨服务职责外扩 |

⚠️ 另注：**模型是否真会产出合法计划**是行为问题（需 prompt/skill 配合），
不能靠代码保证 ⇒ A4 必须保留「计划缺失 ⇒ 不进入执行事务 ⇒ 不静默按模型自由意图执行」的兜底。

### A4 前置核实（补）：generation gate 的放行口径 ⇒ 「一次确认贯通」的骨架**已存在**

`checkGenerationGate`（`gate/generation-gate.ts:182-239`）的放行依据是**节点状态**，不是回合：

1. 同轮自批检查 `wasProposedThisTurn`（同回合 propose→run 内存拦截）；
2. 画布 SSOT `node.data.status === 'pending_confirm'`（跨轮 / 跨会话重建均成立）；
3. `video_timeline_render` 额外要求 `proposalKind === 'video_timeline_render'`；
4. V-γ 重试预算**按 node_id 独立计**（同节点第 2 次 run 直接放行，第 3 次转 `ask_user`）。

⭐ **关键结论**：`src/index.ts:220` 在 after_tool 钩子里 `markProposed(sessionId, nodeId, { confirmed })`，
而 `confirmed` 取自**提议被确认**的工具结果 ⇒ 用户确认后 `wasProposedThisTurn` 不再判同轮自批
⇒ **A2「确认后不新起回合、直接继续」不会被 gate 的自批拦截拦住** ✓

⇒ 且放行按**节点状态** ⇒ **一次确认后，所有处于 `pending_confirm` 的节点都可 `run_*`**
⇒ 「一次确认贯通多 clip」的**骨架已存在**。

⇒ A4 的实际工作收敛为三件（不是「再写一套编排」）：

| # | 做什么 | 为什么现在做不到 |
|---|---|---|
| ① | 服务端持有 `DeliveryPlan`，以计划**驱动**执行 | 当前各步由模型自由发起 ⇒ 「按计划执行」无机械保证（FR-2 §4.2 要求） |
| ② | 内部步骤对用户呈现为**同一「执行中」事务** | 当前是独立回合/独立卡片（FR-4 要求） |
| ③ | 失败 → `NEEDS_REPAIR` + FR-6 用户化选项 | 当前失败即停在回合（FR-6 要求，且需与交付物 3 阶梯衔接） |

⚠️ **仍需真机验证（静态推不出）**：模型收到注入的 answer 后**是否真会在同回合继续发起 `run_*`**
⇒ 属 A4 的**行为验收项**（生产取证），不是代码判据。

---

### A4a 实施记录（2026-12-10，交付物 2 A4a：交付计划产出方）

**分支**：`feat/delivery-plan-producer`（基线 `origin/master` = `56e7b86f`，即 #1102 合并后的 master）。

#### A4a 的边界（做什么 / 不做什么）

| 做 | 不做（留给后续） |
|---|---|
| 交付计划的**写入方**：模型随提议携带 ⇒ 服务端写侧校验 ⇒ 落 `node.data.deliveryPlan` | A4b「按计划驱动执行」的编排（以计划串起 生成→时间线→trim→render） |
| 写侧**权威校验**（非法即 400，早失败） | A5 预检（素材可达 / 模型可用 / 预算 / beat 覆盖 ⇒ 写 `preflight`） |
| **禁自报**：剥离模型自述的 `preflight` | A4c 失败 → `NEEDS_REPAIR` + FR-6 用户化选项 |
| summary 回带计划指纹（FR-8 可观测） | 模型「真会产出合法计划」的行为验收（需 prompt/skill + 真机取证） |

#### 关键决策（回代码核实后的结论，非拍脑袋）

1. **校验落点**：上文的「三选一（待拍板）」已被**回代码核实推翻其前提** ——
   产出方并不在 pi-runtime，而在 **Nest 侧**（`propose_generation` 的内联参数先例
   `audioScripts/audioLyrics` 就在 Nest 落盘），且 **Nest 有 `@lnkpi/shared`**、
   **pi-runtime 没有**。
   ⇒ 最终形态 = **两段式**：pi-runtime **原样透传**（零新增依赖、零构建风险）
   ＋ Nest **写侧权威校验**（唯一口径持有者）。
   ⇒ 「方案 b（pi-runtime 加 @lnkpi/shared）」**不需要**，跨包依赖风险为零。

2. **`preflight` 必须剥离（禁自报）**：`DeliveryPreflight` 的注释写明
   「由服务端预检写入，不信任模型自述」，但若模型自己构造整个 `DeliveryPlan`，
   它就能自写 `preflight.passed: true`。
   ⇒ 依据 `DELIVERY_PLAN_KEY_FIELDS`（**preflight 刻意不在关键字段集里**）
   ⇒ 剥离它**不影响**「计划是否变更」的判定口径（AC6）⇒ 剥离是安全的。

3. **交付计划只属视频节点**：计划的 clips 是视频片段、timeline 导出 mp4/mov
   ⇒ 挂在图片/文本/音频节点上无意义，且会让 A3 收据渲染在错误的确认卡上。

4. **等价物检索结论**（第一原则）：
   - `DeliveryTimelinePlan.export` 与既有 `shared/canvas/videoTimeline.ts` 的
     `TimelineExport` **逐字段同构** ⇒ 改为**复用**（类型 + 分辨率白名单），
     不再平行维护第二份契约；
   - `pi-runtime` 的 `propose_plan`（C3 plan-gate）**不是**等价物
     （它是「整场多步任务方案 + todo 管道」，无 clips/timeline/budget 语义）；
   - `set_node_generation_params` / `update_node` 白名单 patch **不适用**
     （语义与写入时机都不同）⇒ 沿用 `propose_generation` 内联参数先例。

#### 跨层闭包锁（本次最容易被漏掉的一条）

两端各有一道校验：Nest 落盘用 `validateDeliveryPlan` + `normalizeDeliveryPlan`，
前端 A3 收据用 `validateDeliveryPlan(node.data.deliveryPlan)`。
若归一化产出的形状**不被自己的校验接受** ⇒ 写侧「成功落盘」而读侧当作「没有计划」
⇒ **收据静默不出现，零报错**（最难查的一类）。
⇒ 新增 shared 闭包锁：`normalizeDeliveryPlan` 的产物必须**仍是合法计划**。

#### 判据与变异自检

- shared：交付计划 22 条（含新闭包锁 1 条）/ 收据 9 条 / 时间线 22 条；
- apps/server：交付计划 7 条 + 控制器 DTO 30 条；
- pi-runtime：canvas-write 103 条（新增 2 条）。
- **变异自检 11 条全部精确转红**（含 3 条 DTO 装饰器的两种不同失效形态、
  2 条 runtime 透传、2 条 shared 闭包/契约漂移）。

⚠️ **未闭环（不得当已闭环）**：模型**是否真会**产出合法计划 ⇒ 行为问题，
需 prompt/skill 配合 + 真机取证；且 A4a 刚落盘的计划**尚无消费者**
（A4b 执行事务、A5 预检未接）⇒ 生产上收据区仍不会出现（除非模型自发带计划）。
