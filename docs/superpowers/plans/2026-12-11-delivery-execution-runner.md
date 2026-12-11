# A4b-2 交付执行器 · 实施计划

日期：2026-12-11
状态：**已实施（2026-12-11）** —— R0 已拍板 X；R1–R7 已落地，R8/R9（测试/PR）见规格 §7
规格：[交付执行器规格](../specs/2026-12-11-delivery-execution-runner-design.md)
上游计划：[交付物 2 实施计划](./2026-12-10-one-confirm-video-chain.md) §2 阶段 A / A4

---

## 0. 实施面表

| # | 步骤 | 落点 | 验收 |
|---|---|---|---|
| R0 | **拍板批量授权方案**（规格 §2.5 X/Y/Z） | 用户 | — |
| R1 | Nest 侧**显式授权判定**（不碰 pi-runtime，见下） | `apps/server/src/agent/delivery-authorization.ts`（新） | 单测 + 变异自检 |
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

## 1. R1：Nest 侧显式授权判定（**不碰 pi-runtime**）

### 1.1 ⭐ 2026-12-11 补核结论：原计划「gate 口径下沉 shared」**不成立**

初版计划打算把 gate 判定下沉到 `@lnkpi/shared` 让 runtime 与 Nest 共用。
**回代码核实后否决**：

| 核实点 | 事实 | 位置 |
|---|---|---|
| runtime 的依赖 | `services/pi-runtime/package.json` **无** `@lnkpi/shared`（只有 `@earendil-works/*` + fastify/jsdom/turndown/typebox） | `services/pi-runtime/package.json:14-23` |
| runtime 的构建 | Dockerfile 只 `COPY services/pi-runtime/package.json` + `pnpm install --filter @pi-lnk/pi-runtime` ⇒ **`packages/shared` 不在它的构建上下文里** | `services/pi-runtime/Dockerfile:6-16` |
| runtime 的 gate | 两层：①同轮自批 ②画布 SSOT `pending_confirm`（render 另需 `proposalKind`）+ V-γ 重试预算 + fail-closed | `services/pi-runtime/src/gate/generation-gate.ts:105-239` |

⇒ ⭐ **关键推论**：**服务端执行器根本不经过 runtime gate**（它直接调 `AgentCanvasToolsService`）
⇒ 执行器要写的判定是**它自己的**，与 runtime gate 管的不是一回事
⇒ **不需要改跨包依赖、不需要改 Dockerfile、不需要碰 pi-runtime**
⇒ 加 `@lnkpi/shared` 给 pi-runtime 反而是**引入构建面变更**（镜像变大 + 需验证 ESM/CJS 编译 + 全量重建）⇒ **不做**。

⭐ **额外收益**：clip 节点不在 `pending_confirm` ⇒ runtime gate 会拦住模型自己发起的 `run_*`
⇒ **模型插不进来是天然结果**，执行器成为唯一执行路径（FR-B4）。

### 1.2 R1 的实际内容

```ts
// apps/server/src/agent/delivery-authorization.ts
export type DeliveryAuthorization =
  | { ok: true; reason: 'plan_scope' | 'node_pending_confirm' }
  | { ok: false; reason: 'not_in_plan_scope' | 'not_pending_confirm' | 'plan_digest_mismatch' }

export function authorizeDeliveryTarget(input: {
  nodeId: string
  nodeStatus: string
  /** 本事务计划授权的节点集合（plan.clips[].nodeId ∪ plan.timeline.sourceNodeIds）。 */
  planScope: string[]
  /** 本事务的计划指纹（与节点上计划指纹一致性由调用方保证）。 */
  planDigest: string
}): DeliveryAuthorization
```

**判据**（三条同时锁）：
1. `nodeId` 必须在 `planScope` 内 ⇒ 否则 `not_in_plan_scope`（**授权范围有界**，FR-B11）；
2. 节点自己 `pending_confirm` ⇒ 放行（`node_pending_confirm`，常规路径）；
3. 节点**不在** `pending_confirm` 但**在** `planScope` 内 ⇒ 放行（`plan_scope`，方案 X 的批量授权）
   ⇒ ⚠️ 但必须额外确认「事务存在且 `state==='running'`」（由调用方保证）。

⚠️ **测试向量对齐**：把 runtime gate 与 Nest 授权判定**用同一组 fixture** 测
（`pending_confirm` 命中 / 不命中 / `proposalKind` 缺失 / 节点不存在）
⇒ 两侧语义钉在同一张表上 ⇒ 漂移会红。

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
| ✅ **R0 已拍板** | 方案 X（计划锚点授权）；Y 违背一次确认、Z 违反红线 |
| ✅ **已排除** | 「gate 口径下沉 shared / 改 pi-runtime 依赖 / 改其 Dockerfile」⇒ **不需要**（§1.1 已核实否决：执行器不走 runtime gate） |
| ✅ `trimOps` 形状 | 已核实：`TimelineOp.trim` 是 snake_case ⇒ `timelineTrimOps()` 显式映射（禁自造） |
| ⚠️ 恢复扫描成本 | 已用 `updatedAt >= now-2h` 有界扫描 + 内存注册表；生产规模仍建议实测 |
| ✅ 授权范围越界 | `planScope` 有界（FR-B11）⇒ 三层防御 + R1(A1)/R2(B14) 变异检出 |
| ⚠️ 真机验证 | **driver 默认关闭**（`DELIVERY_RUNNER_ENABLED` opt-in）⇒ 不授权就不扣费；取证用 `tickOnce()` 显式驱动 |
| ⚠️ A5 预检 | 未接 ⇒ 执行前无预检闸门 |
| ⚠️ A4c | 未接 ⇒ `needs_repair` 无用户可选修复项 |
| ⚠️ P2 余额前置 | 未接（不在 R1–R9；估价口径 `pricing.quote` 需单独设计，`plan.budget` 模型自报禁信） |
