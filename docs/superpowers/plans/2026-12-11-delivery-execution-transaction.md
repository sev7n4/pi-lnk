# A4b 执行事务 · 实施计划

日期：2026-12-11
规格：[A4b 执行事务（服务端以计划驱动）· 规格补充](../specs/2026-12-11-delivery-execution-transaction-design.md)
父计划：[交付物 2 实施计划](./2026-12-10-one-confirm-video-chain.md) §2 阶段 A / A4

**分支**：`feat/delivery-execution-transaction`（worktree `.worktrees/delivery-exec-tx`，基线 `origin/master` = `43f7b9a8`）

---

## 0. 实施面（由代码核实收敛，非拍脑袋）

| 步骤 | 落点 | 性质 |
|---|---|---|
| **S1** | `packages/shared/src/deliveryExecution.ts`（新建）：执行事务的类型 + 步骤表推导 + 状态机纯函数 | 新建（纯逻辑，无副作用） |
| **S2** | `apps/server/src/agent/delivery-execution.service.ts`（新建）：持有事务、推进步骤、落 `node.data.deliveryExecution` | 新建（Nest 服务） |
| **S3** | `apps/server/src/agent/agent-canvas-tools.service.ts`：确认后启动事务的接线点 | 接线 |
| **S4** | `apps/server/src/agent/agent-canvas-tools.controller.ts`：新增内部端点（启动/查询事务） | 接线 |
| **S5** | `apps/server/src/agent/pi-runtime/pi-events.ts` + `agent.service.ts`：服务端直接产 `task_list`/`task_update` | 接线（选项 a） |
| **S6** | `services/pi-runtime/src/tools/canvas-write.ts`：确认后调用启动端点 | 接线 |

**不做**：新生成链路 / 新确认机制 / 重试自愈 / 失败修复选项 UI（A4c）/ 前端协议改动。

---

## 1. S1：shared 纯逻辑层

### 1.1 类型

```ts
export type DeliveryExecutionState = 'running' | 'completed' | 'needs_repair'

export type DeliveryExecutionStepKey = 'generate' | 'timeline' | 'trim' | 'render'

export interface DeliveryExecutionStep {
  key: DeliveryExecutionStepKey
  status: 'pending' | 'running' | 'done' | 'failed'
  detail?: string
}

export interface DeliveryExecution {
  id: string
  planDigest: string
  state: DeliveryExecutionState
  steps: DeliveryExecutionStep[]
  createdAt: string
  updatedAt: string
}
```

### 1.2 纯函数（可单测，无 IO）

| 函数 | 职责 | 关键判据 |
|---|---|---|
| `deliveryExecutionSteps(plan): DeliveryExecutionStep[]` | 由计划推导步骤序列 | `clips[]` ⇒ 一个 `generate` 步；`timeline.sourceNodeIds` ⇒ `timeline`；`timeline.trims[]` 非空 ⇒ `trim`；`timeline.export` ⇒ `render` |
| `deliveryExecutionId(planDigest, sessionId): string` | 事务 id | 确定性（同计划同会话 ⇒ 同 id ⇒ 幂等） |
| `startDeliveryExecution(plan, planDigest, now): DeliveryExecution` | 建事务 | `state='running'`；步骤全 `pending` |
| `advanceDeliveryExecution(exec, key, status, detail?)` | 推进/标记某步 | 只允许 `pending→running→done/failed` |
| `completeDeliveryExecution(exec)` | 全部 done ⇒ `completed` | 仍有 pending/running ⇒ **不**置 completed |
| `failDeliveryExecution(exec, detail)` | 任一步失败 ⇒ `needs_repair` | **不重试**（归交付物 3） |

### 1.3 判据（AC-B1 / AC-B8）

- 步骤序列**由计划推导**，不接受外部传入（防止调用方塞计划外步骤）；
- `completeDeliveryExecution` 在有未完成步骤时**必须**不置 `completed`（变异自检④）；
- `advanceDeliveryExecution` 不得让 `done` 退回 `pending`（幂等/单调）。

---

## 2. S2：Nest 服务

### 2.1 职责

```
DeliveryExecutionService {
  start({sessionId, userId, nodeId})   // 读 node.data.deliveryPlan → 建/复用事务 → 落 node.data.deliveryExecution
  get({sessionId, userId, nodeId})      // 读事务
  advance(...)                          // 推进某步（由各执行点调用）
}
```

### 2.2 关键判据

| 判据 | 实现 |
|---|---|
| **AC-B4 fail-closed** | 计划缺失/非法 ⇒ **不建事务**、**不启动任何执行**；返回明确 `reason`（不抛 500，不静默继续） |
| **AC-B3 指纹比对** | 推进前比对当前 `deliveryPlanDigest` 与事务内 `planDigest`；不一致 ⇒ `needs_repair` + `detail='计划已变更'` |
| **AC-B8 幂等** | `deliveryExecutionId` 确定性 ⇒ 同节点重复启动 ⇒ 复用既有事务（返回 `deduped: true`），不产生第二个事务 |
| **AC-B4 不造节点** | `clips[]` 中缺 `nodeId` 的 clip ⇒ 该步 `failed` + detail ⇒ `needs_repair`；**不新建节点** |

### 2.3 事务落点

`node.data.deliveryExecution`（与 `node.data.deliveryPlan` 同域，见规格 §2.1）。

---

## 3. S3/S4/S6：接线

### 3.1 S3：确认后启动

**接线点核实结论**：`propose_generation` 只写 `pending_confirm`（Nest 侧），
**确认发生在 runtime 侧**（`pending-registry` → `answered/confirmed` ⇒ `markProposed({confirmed})`）
⇒ Nest **没有**「用户点了确认」的事件。

⭐ **因此启动点选在 runtime 侧**：确认后 runtime 调 Nest 的新内部端点启动事务。
（这与 A2 的接线同构：前端 submitAnswers ⇒ runtime 裁决 ⇒ runtime 调 Nest。）

### 3.2 S4：新增内部端点

```
POST /agent/internal/delivery-execution/start   { sessionId, userId, nodeId }
POST /agent/internal/delivery-execution/get      { sessionId, userId, nodeId }
```

（沿用既有 `{code:0,message,data}` 包络 + `x-lnkpi-service-token` 鉴权。）

### 3.3 S6：runtime 侧

`canvas-write.ts` 的 `propose_generation` 在**确认臂**（`confirmed: true`）之后，
调 start 端点启动事务；**未确认不得启动**。

---

## 4. S5：进度投影（选项 a）

### 4.1 实现

- `pi-events.ts` 新增 `deliveryExecutionTaskEvents(exec): TaskWireEvent[]`
  ⇒ 把执行事务的步骤映射为 `task_list` 的 items（`status` 用既有 `TaskItemStatus` 词表）。
- `agent.service.ts` 在 SSE 循环里，于事务状态变更后 `yield` 这些事件。

### 4.2 判据（AC-B7）

- 状态映射**必须**落在既有词表内（`pending`/`running`/`done`/`failed`/`needs_user`）；
- **不得**新增前端状态枚举；
- 事务 `state='needs_repair'` ⇒ 至少一个 item 的 status 为 `needs_user`。

---

## 5. 实施纪律（逐条对应父计划 §3）

1. **先规格后动手**（规格已写，待评审通过后实施）；
2. **禁造数**：事务字段缺失 ⇒ `undefined`，不填 0；
3. **确认不得被绕过**：启动事务**必须**发生在确认之后；
4. **变异自检随写随做**：每条 AC 至少 1 条变异用例；
5. **分支纪律**：master 不动；提交 → PR → 盯 CI → **合并/部署/取证单独授权**；
6. **回代码核实一切断言**：本计划的每一处行号均已核实（见规格 §1）。

---

## 6. 实施顺序

| # | 步 | 产出 | 判据 |
|---|---|---|---|
| 1 | S1 shared 纯逻辑 + 单测 | `deliveryExecution.ts` + `.test.ts` | AC-B1 / AC-B8 |
| 2 | S1 变异自检 | — | 变异自检③④ |
| 3 | S2 Nest 服务 + 单测 | `delivery-execution.service.ts` + `.test.ts` | AC-B3 / AC-B4 |
| 4 | S4 端点 + DTO 测试 | controller | — |
| 5 | S3/S6 接线 | service + runtime | AC-B5（确认后才启动） |
| 6 | S5 进度投影 | pi-events + agent.service | AC-B7 |
| 7 | 全量测试 + `vue-tsc`/类型检查 | — | — |
| 8 | 提交 + PR + 盯 CI | — | 合并/部署另行授权 |

---

## 7. 未闭环项（必须显式登记，不得假装闭环）

- ⚠️ **模型是否真会产出合法计划** ⇒ 行为问题（prompt/skill + 真机取证）。
  A4b 只保证「有计划就按计划走，没计划就不走」。
- ⚠️ **真实推进（发起 run_video_generation 等）由谁做** ⇒ 本计划只保证
  「事务状态机 + 步骤推导 + 幂等 + fail-closed + 进度投影」，
  **实际发起工具调用仍需 runtime/模型侧配合** ⇒ 属真机取证项。
- ⚠️ **A5 预检未接** ⇒ `preflight` 恒空 ⇒ 「预检失败不得静默生成」暂无服务端依据。
- ⚠️ **A4c 未接** ⇒ `needs_repair` 只有状态，**没有用户可选修复项**。
