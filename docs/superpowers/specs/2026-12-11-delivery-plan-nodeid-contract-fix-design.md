# 交付计划 clips[].nodeId 契约修复设计

> 日期：2026-12-11
> 触发：第三轮生产 UI CDP 真机验证——一次确认成功（`waiting_user resolved reason=answered`），
> 但自动成片链未闭环。回生产 dist + 源码核实出根因。
> 关联规格：`2026-12-11-delivery-execution-runner-design.md` §1.4 / §1.6 / §2.5 / FR-B11。

## 1. 真机事实（SSOT 取证）

生产 session `cmxiqx0vk010vt001zh2r3n1s`：

1. 用户一次确认成功：事件流 `waiting_user resolved reason=answered`。
2. 但执行事务瞬时 `state=needs_repair`，`generate` 步 `status=failed`，
   `detail=缺少镜头节点 id`。
3. 最终画布：anchor 节点 `status=generating`（常规单节点生成），第二条仍 `draft`，
   无 timeline 草稿、无 render、无 MP4。整条自动链没跑通。
4. 模型这次**成功产出了合法计划**（audio 枚举、export 六字段、budget `{}`、无 beats/preflight）——
   说明前两轮 schema 修复（#1107/#1108）生效，问题不在 audio/budget。

## 2. 根因分析（systematic-debugging Phase 1）

### 2.1 断裂面：`clips[].nodeId` 从产出侧到消费侧全程缺失

沿数据流逐层核实（全部在最新 master `c7d8689` 源码）：

| 层 | 位置 | 事实 |
|---|---|---|
| 模型可见 schema | `services/pi-runtime/src/tools/canvas-write.ts:508-518` | `clips[{role,durationSec,modelKey,beats?,refNodeIds?,audio?}]`——**从未提 nodeId**；最小骨架的 clip 也无 nodeId |
| validator | `packages/shared/src/deliveryPlan.ts:176-191`（`validateClip`） | 不校验 nodeId；`DeliveryClip.nodeId?: string` 是可选（`:52`） |
| normalize | `packages/shared/src/deliveryPlan.ts:302` | `...(c.nodeId !== undefined ? {nodeId} : {})`——可选带出 |
| 执行器决策 | `packages/shared/src/deliveryRunner.ts:121-125` | `plan.clips.map(c => c.nodeId)`，**缺 id 即 `缺少镜头节点 id` fail** |
| 授权范围 | `apps/server/src/agent/delivery-authorization.ts:35-44` | `deliveryPlanScope` 取 `clips.nodeId ∪ sourceNodeIds`——缺 nodeId 则 clip 不在授权范围 |

⇒ 模型按工具描述能产出「validator 判合法」的计划，但执行器**永远**判 needs_repair。
这是稳定的契约断裂，不是偶发。与 #1107（audio/export/preflight）、#1108（budget/骨架）
是同一类「模型可见 schema 与消费侧契约不一致」。

### 2.2 关于「确认后 plan 变 null」

真机最终快照里 `deliveryPlan=null / deliveryExecution=null`。逐层核实所有写路径：

- 执行事务 `writeExecution`（`delivery-execution.service.ts:224-239`）走
  `transactGovernedCanvasOps` 的局部 `update_node`，只写 `deliveryExecution` 键，浅合并不删 plan。
- 常规生成 `VideoGenerationOrchestrator.start`（`video-generation.orchestrator.ts:56-68`）的
  `update_node` payload 只含 `status/generationStartedAt/prompt`，浅合并不删 plan。
- `stripServerOwnedAssetFields`（`agent-canvas-tools.service.ts:195-227`）的剥离集合不含交付字段。
- 前端 `useCanvasActions` 的 `update_node` 是键级 merge（`canvasDiff.ts:8` 明示）。
- 全库无 `deliveryPlan: null` 的显式写入。

⇒ 没有任何稳定写路径会清空 plan。该现象来自本次真机的**多轮交互污染**
（同一 session 反复重提 propose、超时、聚焦指令重发），不是可复现的架构缺陷。
**不为此加 speculative 修复**（systematic-debugging：无根因不动手）。

### 2.3 关于「双启动」（确认臂同时跑常规生成 + 执行器）

`canvas-write.ts:919-957` 确认臂先调 `start-video-generation` 再调 `delivery-execution/start`。
规格 §1.4 已把「一次确认授权整批无处安放」登记为真实缺口，§2.5 拍板方案 X
（计划锚点授权）并已在 A4b-2 落地：`authorizeDeliveryTarget` 对范围内节点放行，
执行器成为 clip 节点的唯一执行路径。双启动本身不阻断成片——
常规生成只处理 anchor 自身，执行器按 plan 派发全部 clip（含 anchor，靠
`generationRecordId` 幂等去重）。**在 plan 带 nodeId 的前提下，两路径可共存**。
⇒ 本轮不改确认臂行为（属规格已拍板范围，且真机未证明其独立致错）。

## 3. 第一原则：等价物检索结论表

| # | 候选等价物 | 检索方式 | 结论 |
|---|---|---|---|
| 1 | validator 强制 nodeId 必填 | `validateClip` / `DeliveryClip` 类型 | ❌ 不采用。规格 §1.6 明确"由模型提供、缺失即 needs_repair（用户修复）"，必填化违反规格且牵动 6+ 测试 fixture 与收据卡渲染 |
| 2 | 服务端从 `refNodeIds`/画布推导 nodeId | `delivery-authorization.ts`、`deliveryPlan.ts` | ❌ 不采用。规格 §1.6 禁止"造节点"，服务端不推导 |
| 3 | 沿用现有执行器 fail-closed（needs_repair） | `deliveryRunner.ts:121-125`、`delivery-authorization.test.ts` | ✅ 保留。行为正确，无需改 |
| 4 | 模型可见 schema 描述 + 最小骨架补 nodeId | `canvas-write.ts:508-518` 描述段、`canvas-write.test.ts` schema 断言 | ✅ 采用。唯一缺口在产出侧引导；接线优先于新建，不新增字段/引擎 |

⇒ 修复落在**已有结构化数据面**（工具 schema 描述 + 骨架示例），零字段新增、零 migration。

## 4. 修复范围（最小）

1. `services/pi-runtime/src/tools/canvas-write.ts`：
   - `delivery_plan` 描述里 `clips[]` 增加 `nodeId`（画布已存在视频节点 id、必填、服务端不推导/不新建、缺失整链 needs_repair）。
   - 最小合法骨架的每个 clip 补 `nodeId`；`timeline.sourceNodeIds` 同样指向真实节点 id。
   - 顺带修复骨架根对象**缺失闭合 `}`** 的既有笔误（#1108 引入；旧测试只做字符串包含未解析 JSON 故漏检）。
2. `services/pi-runtime/src/tools/canvas-write.test.ts`：
   - 新增 schema 断言（nodeId 语义）+ 骨架 JSON 解析断言（每个 clip 带非空 nodeId）。

不变：validator、normalize、执行器、授权、确认臂、任何 fixture。

## 5. 验收判据

- `canvas-write.test.ts` 全绿（106/106）；变异自检：移除骨架 nodeId ⇒ 测试红。
- pi-runtime 全量测试无回归。
- 真机复测：模型再产出计划时带 nodeId ⇒ 执行器 `deliveryPlanScope` 覆盖 clip ⇒ 不再 needs_repair。
  （真机复测需单独授权部署后进行。）
