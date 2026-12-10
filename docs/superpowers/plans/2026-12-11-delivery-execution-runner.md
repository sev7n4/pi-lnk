# A4b-2 交付执行器 · 实施计划

日期：2026-12-11
状态：计划（待用户评审；**阻塞于规格 §2.5 批量授权方案拍板**）
规格：[交付执行器规格](../specs/2026-12-11-delivery-execution-runner-design.md)
上游计划：[交付物 2 实施计划](./2026-12-10-one-confirm-video-chain.md) §2 阶段 A / A4

---

## 0. 实施面表

| # | 步骤 | 落点 | 验收 |
|---|---|---|---|
| R0 | **拍板批量授权方案**（规格 §2.5 X/Y/Z） | 用户 | — |
| R1 | gate 口径下沉 shared（单一来源） | `packages/shared/src/generationGate.ts`（新） | runtime 与 Nest 共用同一判定 |
| R2 | 执行器纯逻辑层（步骤派发 + 终态判定，**不碰 IO**） | `packages/shared/src/deliveryRunner.ts`（新） | 单测 + 变异自检 |
| R3 | Nest 执行器（读 SSOT → 派发 → 落事实） | `apps/server/src/agent/delivery-runner.service.ts`（新） | 单测 + 变异自检 |
| R4 | 事务对象加 `draftNodeId` | `packages/shared/src/deliveryExecution.ts` | 共享层单测 |
| R5 | 周期驱动（tick + 内存注册表 + 有界恢复扫描） | `apps/server/src/agent/delivery-runner.driver.ts`（新） | 单测（重启恢复） |
| R6 | 接线：`start` 后登记事务 | `delivery-execution.service.ts` | 单测 |
| R7 | 接线：模块注册 + 生命周期（`onModuleInit`/`onModuleDestroy`） | `agent.module.ts` | — |
| R8 | 全量测试 + 三包类型检查 | — | — |
| R9 | 提交 + PR + 盯 CI | — | 合并/部署另行授权 |

⭐ **R2 与 R3 的分工**（沿用 A4b 的 S1/S2 范式）：
R2 只做**纯函数**（给定「计划 + 事务 + 各节点状态」⇒ 得出「该执行哪一步、该步结论是什么」），
R3 只做**IO**（读画布、调用既有 service、写回事务）。
⇒ 终态判定逻辑可被完整单测覆盖，不依赖 DB。

---

## 1. R1：gate 口径下沉 shared（**先做，否则 R3 会造第二套口径**）

### 1.1 现状核实（回代码）

`services/pi-runtime/src/gate/generation-gate.ts`：

| 判定 | 位置 | 语义 |
|---|---|---|
| `node.data.status === 'pending_confirm'` | `:119`、`:204`、`:229` | 通用放行条件 |
| `node.data.proposalKind === 'video_timeline_render'` | `:119`、`:169` | render 额外条件 |
| `GenerationGateStore.markProposed({confirmed})` | `:18-37` | 同轮自批豁免 |

⚠️ **runtime 侧没有 shared 依赖**（记忆：A4a 核实结论「pi-runtime 持有 tool schema，
但 Nest 有 `@lnkpi/shared`、pi-runtime 没有」）⇒ 下沉 shared 时**必须先确认 pi-runtime 的依赖方向**：

- 若 pi-runtime 可以依赖 `@lnkpi/shared` ⇒ 直接下沉，两端共用；
- 若**不能**（依赖方向受限）⇒ 则**不能**下沉，只能把 Nest 侧的判定写成**独立的第二份**，
  并用**同一份测试向量**（跨包 fixture）锁住两端一致（否则静默分叉）。

⇒ **R1 的第一件事是核实 pi-runtime 的依赖方向**（读 `services/pi-runtime/package.json`）。

### 1.2 共享判定函数（草案）

```ts
// packages/shared/src/generationGate.ts
export type GateDecision =
  | { ok: true }
  | { ok: false; reason: 'not_pending_confirm' | 'missing_proposal_kind' | 'not_in_plan_scope' }

export function checkNodeGate(
  nodeData: Record<string, unknown>,
  opts: { toolName: string; /** 批量授权：允许的节点 id 集合（来自本事务的计划） */ planScope?: string[] },
): GateDecision
```

⚠️ **`planScope` 是批量授权的落点**（规格 §2.5 X）：
`planScope` 命中 ⇒ 允许「凭计划的一次确认」放行；未命中 ⇒ 必须节点自己 `pending_confirm`。

---

## 2. R2：执行器纯逻辑层

### 2.1 输入输出

```ts
export type RunnerInput = {
  plan: DeliveryPlan
  execution: DeliveryExecution
  /** 各节点当前状态（由 Nest 从画布读出后传入）。键 = 节点 id。 */
  nodeStatuses: Record<string, string>
  /** 草稿节点（timeline 步产出）的当前状态与 render 记录情况。 */
  draft?: { nodeId: string; status: string; renderQueued: boolean }
}

export type RunnerDecision =
  | { kind: 'noop' }                                   // 非 running / 无待办步骤
  | { kind: 'dispatch'; step: DeliveryExecutionStepKey; action: ... }   // 该执行某步
  | { kind: 'advance'; step: DeliveryExecutionStepKey; status: 'done' | 'failed'; detail?: string }  // 该步有结论
```

### 2.2 关键判据（与规格 §4 的 AC 对齐）

| 判据 | 实现要点 |
|---|---|
| AC-B10 | `generate`：**全部** clip 节点 `completed` ⇒ done；**任一** `error`/`failed` ⇒ failed；`fallback_pending` ⇒ **不算 done**（留在 running 等用户处理） |
| AC-B11 | `timeline` 产出 `draftNodeId` + **export 写回**清单（`fileName/resolution/format/volume/muted/keepFullAudioTail` 逐字段） |
| AC-B12 | `trim` 步存在 ⇔ `plan.timeline.trims` 非空（**口径锁**，非数值锁） |
| AC-B13 | `render` 防重：`draft.renderQueued` ⇒ 不再 `render()` |
| AC-B14 | gate：`planScope` 未命中且节点非 `pending_confirm` ⇒ **不派发 generate** |

⚠️ **AC-B10 的等价变异陷阱**：「全齐 completed」改成「任一 completed」是**可变量传导**型变异
⇒ 必须配「改输入 ⇒ 输出必变」的断言（记忆：数值锁易被等价变异绕过）。

---

## 3. R3：Nest 执行器

### 3.1 依赖（零循环依赖）

```
DeliveryRunnerService
  ├── PrismaService                  （读画布 / 写事务）
  ├── AgentCanvasToolsService        （startVideoGeneration）
  ├── VideoTimelineService           （create / edit / render）
  └── DeliveryExecutionService       （advance / 落盘 / 投影）
```

⚠️ **成环检查**：`AgentCanvasToolsService` **不得**反向注入 `DeliveryRunnerService`
⇒ 生成终态的推进靠 **tick 重读 SSOT**，不靠 hook（规格 §2.4 选定周期驱动的原因之一）。

### 3.2 tick 主流程

```ts
async tick(input: { sessionId: string; userId: string; nodeId: string }): Promise<void> {
  const exec = await this.execution.get(input)
  if (!exec || exec.state !== 'running') return
  const plan = await this.readPlan(input)          // 再校验一次（防御纵深）
  if (!plan) return                                 // fail-closed：不该发生（A4b-1 已挡）

  const view = await this.readNodeStatuses(input, plan, exec)
  const decision = decideRunnerStep({ plan, execution: exec, ...view })

  switch (decision.kind) {
    case 'noop': return
    case 'advance':
      await this.execution.advance({ ...input, key: decision.step, status: decision.status, detail: decision.detail })
      return
    case 'dispatch':
      await this.dispatch(input, plan, exec, decision)
  }
}
```

### 3.3 dispatch 的各步动作

| step | 动作 | 失败处理 |
|---|---|---|
| `generate` | 对每个未启动的 clip 节点：**先 gate 校验**（`planScope` 或节点自 `pending_confirm`）⇒ 再 `startVideoGeneration` | gate 不通过 ⇒ `advance('generate','failed','节点未获授权')` |
| `timeline` | `create({ sourceNodeIds })` ⇒ **写回 export** ⇒ 记 `draftNodeId` | `!ok` ⇒ `advance('timeline','failed', error)` |
| `trim` | `edit({ nodeId: draftNodeId, ops: trimOps })` | `!ok` ⇒ `advance('trim','failed', error)` |
| `render` | 草稿非 `pending_confirm` ⇒ `edit`(render 请求) ⇒ `render()` | `render` 抛错 ⇒ `advance('render','failed', msg)` |

⚠️ **`trimOps` 的形状**须回代码核实 `packages/shared/src/canvas/videoTimeline.ts` 的 `TimelineOp`
⇒ **禁自造 op 结构**（记忆：等价物检索必须比「同构」而非「同名」）。

---

## 4. R5：周期驱动

| 项 | 做法 |
|---|---|
| tick 间隔 | `DELIVERY_RUNNER_TICK_INTERVAL_MS`（默认 5s，可 env 覆盖） |
| 活跃集合 | `Map<sessionId, Set<nodeId>>`（进程内）；`start` 时登记 |
| 恢复扫描 | 启动时 + 每 N 轮：`Session.where({ updatedAt: { gte: 截止 } })` ⇒ 解析 `canvasData` 找 `state==='running'` 的事务 ⇒ 登记 |
| 截止时间 | 启动时 = `now`；周期扫描 = `now - 2h`（有界） |
| 生命周期 | `onModuleInit` 起 tick；`onModuleDestroy` 清 timer（⇒ **不留悬挂定时器**） |
| 并发保护 | 单飞（`running` 标志，同 `video-timeline.worker.ts` 范式）⇒ 慢 tick 不重叠 |

---

## 5. 实施顺序

1. R0 拍板（规格 §2.5）；
2. R1 核实 pi-runtime 依赖方向 ⇒ 定 gate 口径落点；
3. R2 纯逻辑层 + 单测 + 变异自检；
4. R3 Nest 执行器 + 单测 + 变异自检；
5. R4 事务对象加 `draftNodeId`（与 R2/R3 同批）；
6. R5 驱动 + 单测；
7. R6/R7 接线；
8. R8 全量测试 + 类型检查；
9. R9 提交 + PR + 盯 CI。

---

## 6. 风险与未闭环

| 项 | 说明 |
|---|---|
| ⛔ **阻塞** | 规格 §2.5 批量授权方案未拍板 ⇒ R1 之后全部停摆 |
| ⚠️ `trimOps` 形状 | 未核实 ⇒ R3 前必须回代码确认 `TimelineOp` 定义 |
| ⚠️ 恢复扫描成本 | `canvasData` 是 JSON blob ⇒ 有界扫描仍需实测；必要时改为「按 `updatedAt` 倒序 + 数量上限」 |
| ⚠️ 真机验证 | 执行器涉及**真实扣费与渲染** ⇒ 生产取证需单独授权，且必须先在预发验证 |
| ⚠️ A5 预检 | 未接 ⇒ 执行前无预检闸门 |
| ⚠️ A4c | 未接 ⇒ `needs_repair` 无用户可选修复项 |
