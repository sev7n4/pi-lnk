# 缺陷单：交付事务 needs_repair 不可续跑 + 对话「重试生成」按钮无效

> 状态：**已评审拍板（2026-12-12）**：采纳 A1 + D2 走既有 `retryNodeGeneration`；A2（交付物 3 完整阶梯）另立单。
> 实施授权：T1–T4 实现 + 测试 + 开 PR，合并 + 部署同批授权。
> 严重度：S1（阻断「一句话一次确认成片」主链闭环）
> 发现时间：2026-12-12 00:05–00:40 CST（生产真机复测）
> 发现方式：生产 UI 用户行为侧 CDP 复测 + 生产 DB/日志取证 + 源码回溯
> 关联规格：`2026-12-09-one-sentence-video-delivery-requirements.md`（原则 8 / FR-11 / FR-12 / FR-13 / 交付物 3）、`2026-12-11-delivery-execution-runner-design.md`（AC-B15）
> 关联已合并修复：#1107 / #1108（schema 契约）、#1110（nodeId 契约）、#1111（交付字段免被客户端抹 null）

---

## 1. 一句话描述

一次确认后若视频生成失败（外部可恢复类失败），**用户即使重试成功，交付事务也永远停在 `needs_repair`**；而用户想重试时，对话里的「重试生成」**按钮点了没有任何反应**。两个缺陷串联 ⇒「一句话成片」在失败分支上彻底断链。

## 2. 真机事实（生产 SSOT 取证）

生产会话 `cmxj6doz9000qn301t4zwp83u`（部署 #1111 后新会话，干净）：

| 时刻(UTC) | 事实 | 取证 |
|---|---|---|
| 16:05:07 | 用户发出成片指令 | AgentMessage |
| 16:07:47 | 事务创建（`state=running`），生成记录创建 | `deliveryExecution.createdAt` / GenerationRecord |
| 16:07:52 | 模型回报「已提交执行收据并启动生成」 | AgentMessage |
| 16:18–16:23 | upstream `503 video_queue_full`（agnes 队列满），多轮退避重试 | 容器日志 `[AgnesVideoProvider] create failed (attempt N)` |
| 16:23:47 | 节点 `status=failed`、`errorCode=rate_limited`；事务 `state=needs_repair`，`generate=failed`，`timeline/render=pending` | `node.data` |
| 16:31:15 | 生成记录落终态 `failed` + 退款 30 积分 | GenerationRecord.updatedAt |
| 16:33–16:40 | 用户点击「重试生成」3 次 ⇒ **无 agent 回合、无新 GenerationRecord、无 upstream 尝试** | AgentMessage 仍只有 2 条；GenerationRecord 仍只有 1 条 |

终态快照（生产实取）：

```json
{
  "status": "failed",
  "errorCode": "rate_limited",
  "deliveryExecution": {
    "state": "needs_repair",
    "steps": [
      {"key": "generate", "status": "failed", "detail": "镜头节点生成失败:video-1797005120073-1"},
      {"key": "timeline", "status": "pending"},
      {"key": "render", "status": "pending"}
    ]
  },
  "deliveryPlan": "present"
}
```

> ⭐ `errorCode=rate_limited` 说明**既有错误码 SSOT 已正确分类**：按 FR-11 属 **F2 容量/排队 = 可恢复类**，按原则 8「可恢复失败必须先自愈，不得中途自我终止」⇒ 当前行为违反规格。

## 3. 缺陷清单

### D1（确证）：执行器把 `needs_repair` 当硬终态，外部成功后不续跑

三条独立的短路点，**任一条都足以让事务永不复生**：

1. **判定层**：`packages/shared/src/deliveryRunner.ts`
   ```ts
   export function decideRunnerStep(input: RunnerInput): RunnerDecision {
       const { plan, execution, ... } = input
       if (execution.state !== 'running') return { kind: 'noop' }   // ← 短路点 ①
   ```
   `DeliveryExecutionState = 'running' | 'completed' | 'needs_repair'`，**`needs_repair` 没有出边**。

2. **IO 层**：`apps/server/src/agent/delivery-runner.service.ts` → `tick()`
   ```ts
   const exec = this.readExecution(anchor)
   if (!exec || exec.state !== 'running') return { ok: true, decision: { kind: 'noop' } }  // ← 短路点 ②
   ```

3. **登记层**：`apps/server/src/agent/delivery-runner.driver.ts` → `recover()`
   ```ts
   if (isRunningExecution(node.data?.[DELIVERY_EXECUTION_KEY])) {   // ← 短路点 ③
       this.register(session.id, node.id)
   }
   ```
   ⇒ **`needs_repair` 事务根本不会被 tick 访问**。仅修判定层无效。

4. **步骤单调性**：`packages/shared/src/deliveryExecution.ts` → `advanceDeliveryExecution()`
   > 单调性：状态只能 `pending → running → done|failed`，已 `done`/`failed` 的步骤**不得**被改回。

   ⇒ 续跑**不能**靠复用 `advance()` 实现，必须新增一个**显式**的恢复转移（这是本单最需要评审的设计点，见 §6.2）。

**⇒ 后果**：即便用户手动重试让节点变成 `completed`，事务也永远停在 `needs_repair`，`timeline`/`render` 两步永不执行 ⇒ 无成片。

### D2（确证）：对话时间线「重试生成」按钮是**死按钮**

- 渲染条件：`AgentTurnTimeline.vue:716-722` —— `v-if="part.status === 'failed'"` ⇒ **只在失败态出现**。
- 事件：`onRetry(nodeId)` → `emit('retryNode', nodeId)` → `AgentSideRail.vue:3786` `@retry-node="emit('generateNode', $event)"` → `CanvasPage.vue:6650` `@generate-node="handleAgentGenerateNode"`。
- 处理器 `CanvasPage.vue:4799`：
  ```ts
  async function handleAgentGenerateNode(nodeId: string) {
    const node = nodes.value.find((n) => n.id === nodeId)
    if (!node) return
    const confirmed = (await agentRailRef.value?.confirmProposeWait?.(nodeId)) ?? false
    if (confirmed) return
    const data = (node.data ?? {}) as Record<string, unknown>
    if (data.status === NODE_PENDING_CONFIRM_STATUS) {   // ← 只有 pending_confirm 分支
      ...
      return
    }
    // ❗ 失败态 status='failed' ⇒ 两个分支都不命中 ⇒ 函数到此结束，什么都没做
  }
  ```
  **失败态（按钮唯一该出现的场景）必然落进无分支的静默返回** ⇒ 100% 无效，且无任何提示。

- **为什么逃过评审**：`CanvasPage.decisionSurface.test.ts:25` 的断言是**源码字符串存在性**（“页面里必须含 `handleAgentGenerateNode`”），从不断言它对失败节点有行为 ⇒ 典型假绿（对照既有教训「import≠调用」）。

### D3（**待复测，不作为缺陷**）：移动端瓦片「重试生成」

链路**代码上完整**：`NodeTileView.onRetryClick` → `emit('retry')` → `MobileNodeTile`（`@retry="$emit('retry')"`）→ `NodeRenderer`（`@retry="onTileRetry"`）→ `inject(CANVAS_NODE_RETRY_KEY)` → `CanvasPage.retryNodeGeneration`（`CanvasPage.vue:5441`）→ `generateForNode`。

- `CANVAS_NODE_RETRY_KEY` **仅** `CanvasPage.vue` 提供，而 `/workflow/:sessionId` 路由渲染的正是 `CanvasPage.vue` ⇒ provider 作用域**成立**。
- 真机点击无反应，但当时处于**对话视图**，该瓦片位于**隐藏的画布子树**（DOM 快照可见、坐标点击落空）⇒ **不能据此判定为缺陷**。
- ⇒ 列为**待复测确认项**（§9 Task 3）：宽/窄两种视口、元素可见时点击并抓服务端日志。**不为未证实的现象立缺陷**。

## 4. 第一原则：等价物检索结论表（吃满上游，不重复造轮子）

| 需求 | 既有等价物 | 结论 |
|---|---|---|
| 周期性重读画布事实 | `DeliveryRunnerDriver` 5s tick（`DELIVERY_RUNNER_TICK_INTERVAL_MS`） | **复用**，续跑判定挂在同一 tick，零新增通道 |
| 失败分类 | `packages/shared/src/generationDiagnostics.ts`：`ErrorCode` 闭集 + `mapMessageToErrorCode` + `VIDEO_QUEUE_FULL_MESSAGE_RE` | **复用**，不新增平行错误码（FR-11 明令） |
| 恢复策略映射 | 无（`repairPolicy` 有声明无消费者，见下） | 新增「错误码 → 恢复策略」映射层（FR-11 允许的新增层） |
| 计划指纹守卫 | `deliveryExecutionPlanMatches` / `advance()` 内的 `plan_changed` 守卫 | **复用**，续跑必须同样受守卫约束 |
| 重试动作通路 | `CanvasPage.retryNodeGeneration()`（已被瓦片/检查器/历史面板复用） | **复用**，D2 修复走同一函数，⛔ 不新建重试通路（既有纪律） |
| `repairPolicy` 语义 | `DeliveryPlan.repairPolicy ∈ {auto_then_ask, ask_only}`，**全库无消费者** | 本单不擅自定义其语义；建议后续单独拍板（见 §10 非目标） |

## 5. 缺陷间依赖（实施顺序不可颠倒）

```
D2（按钮能点）  ──►  用户能真正重试  ──►  节点 status 变 completed
                                                        │
                                                        ▼
                                          D1（事务能续跑）──► timeline/render/mp4
```

**先修 D2 再修 D1**：只修 D1，用户仍无入口把节点救回 `completed`（D2 挡住）；只修 D2，用户重试成功但事务仍死（D1 挡住）。两处都修才闭环。

## 6. 方案与取舍（拍板建议）

### 6.1 D2 修复（建议采纳，无分歧）

在 `handleAgentGenerateNode` 增加**失败态分支**，调用**既有** `retryNodeGeneration(nodeId)`：

```ts
// 失败态：走既有重试通路（与瓦片/检查器/历史面板同一条），⛔ 不新建重试通路
if (data.status === NODE_GENERATION_STATUS.error || data.status === NODE_GENERATION_STATUS.failed) {
    retryNodeGeneration(nodeId)
    return
}
```

- `retryNodeGeneration` 自带守卫：无 prompt ⇒ 就地提示「请先填写提示词」；带模型覆盖 ⇒ 清旧 `errorMessage/errorCode`。
- **必须**补**行为级**测试（不得再写源码字符串断言）：断言「失败节点点击重试 ⇒ 调用了重试通路 / 发出了生成请求」。

### 6.2 D1 修复：两个选项（**建议 A1**）

#### A1（推荐）：「续跑（resume）」——只恢复**失败原因已被外部消除**的步，**不自动发起新生成**

语义：当 `needs_repair` 事务的失败步，其失败原因**在画布事实里已不复存在**（如镜头节点已被用户重试成功 ⇒ `status=completed`）时，把事务恢复到 `running` 并让该步按**既有正常逻辑**重新判定（此时 generate 步会直接判定为 done，因为全部 clip 已 completed），随后继续 `timeline → render`。

判定规则（纯函数 `decideRunnerResume(input)`，放在 `packages/shared/src/deliveryRunner.ts`）：

| # | 规则 | 理由 |
|---|---|---|
| R1 | 仅当 `execution.state === 'needs_repair'` 且失败步为 `generate` | 其他步的失败原因不可由画布事实判定 |
| R2 | 恢复条件：**全部** clip 节点 `status === 'completed'` | 与 generate 步「全齐 completed 才 done」同口径 ⇒ 恢复后必然直接 done，不会触发新生成 |
| R3 | **不得**在「clip 仍 failed 但可重新派发」时恢复 | 那属于自动重试（A2），需预算上界，不得混进本单 |
| R4 | 恢复前校验 `planDigest` 未变（复用 `deliveryExecutionPlanMatches`） | 关键字段变更必须重新确认（FR-B3） |
| R5 | 恢复**次数有界**：单事务最多 N 次（建议 N=3），超出 ⇒ 保持 `needs_repair` | 防无限恢复循环 |
| R6 | 不可判定的失败（缺 nodeId / `plan_changed`）**不得**恢复 | 交回用户（三段式），不由机器兜底 |
| R7 | 恢复必须**留事实**：记录恢复次数与最近一次恢复时间/原因 | FR-11「每次恢复尝试必须留下事实」 |

**安全边界（关键）**：A1 **不产生任何新的付费生成**（R2 保证恢复时视频已存在），因此
- 不违反 FR-12「自愈不得跨越用户确认边界」；
- 不新增积分消耗；
- 不放松 generation gate（`pending_confirm` + `proposalKind` SSOT 校验原样保留）。

**改动面（最小，零 migration / 零新字段 / 零新通道）**：

| 文件 | 改动 |
|---|---|
| `packages/shared/src/deliveryExecution.ts` | 新增 `resumeDeliveryExecution(exec, key, now)`：**唯一**打破单调性的入口，带守卫（仅 `state==='needs_repair'` 且该步 `failed`） |
| `packages/shared/src/deliveryRunner.ts` | 新增 `decideRunnerResume(input)`：纯判定，输出 `resume` / `noop` + 理由 |
| `apps/server/src/agent/delivery-execution.service.ts` | 新增 `resume(...)`：写回 + `emitProgress`（复用既有写通道） |
| `apps/server/src/agent/delivery-runner.service.ts` | `tick()` 在 `exec.state !== 'running'` 短路**之前**插入恢复判定 |
| `apps/server/src/agent/delivery-runner.driver.ts` | `recover()` 登记范围扩到 `needs_repair`（否则永不被 tick 访问 —— 短路点 ③） |

> ⚠️ `resumeDeliveryExecution` 是**故意打破单调性**的单一入口，必须：
> ① 命名与注释显式标注「唯一例外」；② 带恢复次数上界（R5）；③ 有独立单测与变异自检。

#### A2（另立单，本单不做）：交付物 3 完整阶梯

自动重试 + 多路径降级 + 次数/时长/成本三重上界 + 尝试事实 + 三段式交回用户 + A4c 异常修复闸。工作量大且强依赖 A4c（当前「A4c 未接 ⇒ `needs_repair` 无用户可选修复项」）。**建议 A1 落地后另立单实施 A2**。

### 6.3 拍板建议

**采纳 A1 + D2 修复**（最小、可测、零新增风险面），A2 另立单；D3 先复测再定性。

## 7. 验收判据（可测）

| # | 判据 | 验证方式 |
|---|---|---|
| AC-1 | `needs_repair` 事务在「全部 clip 已 completed」时被恢复为 `running`，且 generate 步直接判定 done | 纯函数单测（`decideRunnerResume` + `resumeDeliveryExecution`） |
| AC-2 | 恢复**不**触发任何新的生成派发（无新 GenerationRecord、无积分扣减） | 单测 + 生产取证（记录数不增、积分不扣） |
| AC-3 | 「仅一个 clip 变 completed、其余仍 failed」⇒ **不恢复** | 纯函数单测（可变量传导锁） |
| AC-4 | `planDigest` 变化 ⇒ **不恢复**，保持 `needs_repair` | 纯函数单测 |
| AC-5 | 恢复次数达上界 ⇒ **不恢复** | 纯函数单测（边界） |
| AC-6 | 不可判定失败（缺 nodeId / `plan_changed`）⇒ **不恢复** | 纯函数单测 |
| AC-7 | `needs_repair` 事务**能被 tick 访问**（driver 登记范围覆盖） | driver 单测 + 生产取证（续跑真的发生） |
| AC-8 | D2：失败节点点「重试生成」⇒ 实际发起重试（**行为级断言**，非源码字符串断言） | 组件/页面级测试（mock 断言调用） |
| AC-9 | D2：重试成功使节点 `status=completed` 后，事务自动续跑并推进 `timeline → render` | 端到端（生产真机，见 §9 Task 5） |
| AC-10 | 既有判据不回归：`AC-B15`（任一步失败 ⇒ `needs_repair`，执行器层**不重试**）仍成立 | runner 既有单测全绿 |
| AC-11 | 「计划已变更」路径仍 fail-closed（不因新增恢复转移而放行） | `advance()` 既有测试全绿 |

**变异自检最低集合**：

1. 删除 R2（全部 completed 才恢复）⇒ **AC-3 必须转红**；
2. 删除 R4（digest 守卫）⇒ AC-4 必须转红；
3. 删除 R5（次数上界）⇒ AC-5 必须转红；
4. 把 R2 的「全部」改成「任一」⇒ AC-1/AC-3 必须转红（可变量传导）；
5. 恢复后不重置步骤状态 ⇒ AC-1 必须转红；
6. `recover()` 登记仍只认 `running` ⇒ AC-7 必须转红（**这条最易漏**：判定层对了但事务根本没被访问）。

## 8. 风险与回归面

| 风险 | 缓解 |
|---|---|
| 恢复转移打破步骤单调性 ⇒ 误把已 done 步打回 | `resumeDeliveryExecution` 只接受 `failed` 步；`done` 步拒绝；单测锁死 |
| 恢复绕过 plan 指纹守卫 ⇒ 关键字段变更后继续执行 | R4 强制校验；`advance()` 的 `plan_changed` 守卫不动 |
| 恢复引发重复付费生成 | R2/R3 保证恢复时不派发生成；AC-2 锁死 |
| driver 登记范围扩大 ⇒ tick 负载上升 | `needs_repair` 事务量级小；tick 单飞 + 已有 5s 间隔 |
| 恢复次数上界配置漂移 | 上界常量与配置读取路径在规格内固定，实现时写死并加边界测试 |
| D2 修复绕过 generation gate | `retryNodeGeneration` 为**用户显式点击**路径，既有 gate 语义不变；须在真机确认确认闸未被放松 |

## 9. 实施计划（分阶段，每阶段需单独授权）

| Task | 内容 | 产出 | 授权点 |
|---|---|---|---|
| T1 | 纯函数层 TDD：`resumeDeliveryExecution` + `decideRunnerResume`（红灯→绿灯）+ 变异自检 | shared 包 | 本单评审通过后 |
| T2 | 服务层：execution service `resume()` + runner `tick()` 插入恢复判定 + driver `recover()` 登记扩围 | server 包 | 同上 |
| T3 | **D3 复测**：宽/窄视口、元素可见时点击瓦片重试，抓服务端日志定性 | 复测结论（可能开新单/销号） | 同上 |
| T4 | D2 修复 + **行为级**测试（禁源码字符串断言） | web 包 | 同上 |
| T5 | 全量测试（web / server / shared）+ CI 绿 + 开 PR | PR | 合并/部署需**单独**授权 |
| T6 | 部署后生产真机复测：D2 点击 → 重试成功 → D1 自动续跑 → `timeline/render/mp4` 产物 | 取证报告 | 单独授权 |

> 依赖顺序：**T4 先于 T2 的真机验证**；T3 可与 T4 并行。
> ⚠️ 外部风险：`agnes-video` 队列满是**外部**条件（3h 内 3 成功 / 5 失败，间歇可用）。复测若遇持续限流，只能取证「续跑判定在节点变 completed 后被正确触发」，**不得**伪造 MP4 产物充数。

## 10. 非目标（明确排除）

- ❌ 交付物 3 的自动重试 / 降级 / 三段式交回 / A4c 异常修复闸（A2 另立单）。
- ❌ `repairPolicy`（`auto_then_ask` / `ask_only`）的语义定义与消费（无消费者是事实，但定义它需要产品拍板，不在本单）。
- ❌ 改写既有 `advance()` 单调性语义（只新增例外入口，不改原规则）。
- ❌ 为 D3（未证实）立缺陷。
- ❌ 任何合并 / 部署 / 生产开关操作（均需单独授权）。

---

## 11. 评审结论（2026-12-12，产品 + 架构双视角）

### 11.1 拍板结果

| 决策项 | 结论 |
|---|---|
| 恢复方案 | **采纳 A1**（仅恢复「失败原因已被外部消除」的步：全部 clip 已 completed 才恢复） |
| 恢复安全边界 | **不产生任何新的付费生成**、不越过确认边界、零 migration / 零新字段 / 零新通道、挂既有 5s tick |
| D2 重试通路 | **走既有 `retryNodeGeneration`**（⛔ 禁新建重试通路） |
| A2（交付物 3 完整阶梯） | **另立单**：自动重试 + 多路径降级 + 次数/时长/成本三重上界 + 尝试事实 + 三段式交回 + A4c |
| 实施授权 | T1–T4 实现 + 测试 + 开 PR，合并 + 部署同批授权 |

### 11.2 代码核实发现的 3 处规格缺口（**评审增量，必须在实现中修正**）

> 纪律：规格断言必须回代码核实；本节 3 条均为「读真实代码」发现，规格初稿遗漏或写错。

#### 缺口①（**阻断级**）：`recover()` 扩围**不足以**让 `needs_repair` 事务被访问——driver 会在 tick 后把它**踢出活跃集合**

规格 §6.2 写「`recover()` 登记范围扩到 `needs_repair`」。但读 `delivery-runner.driver.ts` 发现 `tickOnce()` 末尾：

```ts
// tick 后事务若已离开 running ⇒ 移出活跃集合（不永久占用）
const node = canvas.nodes.find((n) => n.id === nodeId)
if (node && !isRunningExecution(node.data?.[DELIVERY_EXECUTION_KEY])) {
    this.unregister(sessionId, nodeId)      // ← 短路点 ④（规格初稿漏）
}
```

`isRunningExecution()` 只认 `state === 'running'` ⇒ **一旦事务进入 `needs_repair`，下一次 tick 后立即被 `unregister`**。
⇒ 即便 `recover()` 扩围，也只能靠 `RECOVER_EVERY_TICKS=12`（**12 × 5s = 60s**）的周期扫描侥幸捞回一次，且 60s 内用户重试成功 ⇒ 事务根本不被访问 ⇒ **续跑不发生**。

**修正**：判定谓词必须区分「**活跃集合成员资格**」与「**可推进资格**」——
- 成员资格（`isActiveExecution`）：`running` **或** `needs_repair` ⇒ 二者都留在活跃集合；
- 可推进资格（`decideRunnerStep`）：仍只认 `running` ⇒ **不放松任何执行语义**。

⇒ **`needs_repair` 事务将常驻活跃集合**，5s tick 持续观察画布事实；一旦用户重试成功（clip 转 `completed`），下一次 tick 即触发恢复判定。**这才是「零新通道挂既有 5s tick」的真正落法**，也无需等 60s 扫描。

> 代价：`needs_repair` 事务不再被踢出 ⇒ 活跃集合会常驻这些节点。
> 缓解：恢复判定是**纯读 + 纯函数**，不写库、不产生副作用 ⇒ tick 成本仅一次画布读；且 §6.2 R5 恢复次数上界保证不会无限循环。

#### 缺口②（**语义级**）：`needs_repair` 事务**不能**被 `advance()` 直接改回 `running`——恢复必须走独立转移，且失败步要「重置为 pending」而非「置 running」

规格 §6.2 提到 `resumeDeliveryExecution` 是唯一打破单调性的入口，但没定义**恢复后该步的状态**。
读 `advanceDeliveryExecution()`：`pending → running → done|failed`，`done`/`failed` **不可改回**。

关键：`decideRunnerStep` 找的是第一个 `status === 'pending' || status === 'running'` 的步。
若恢复时把失败步置为 `running` ⇒ `decideRunnerStep` 会选它进入 `generate` 分支 ⇒ 在「全部 clip completed」时判定为 `done`（符合预期），**但**若判定条件有任何偏差，会走到 `dispatch generate` ⇒ **产生新的付费生成** ⇒ 违反 A1 的安全边界。

⇒ **修正**：恢复时把失败步重置为 **`pending`**（不是 `running`），并让 `decideRunnerStep` 在 `generate` 步**先判终态、后判派发**（现状已是此序，保留）。这样：
- 全部 clip completed ⇒ 立即 `done`，**不派发**（R2 保证）；
- 任何非全齐 ⇒ 仍会走到 dispatch ⇒ **但 R2 已保证恢复前提就是全齐**，且恢复次数有上界（R5）⇒ 最坏情况下的重复派发被 R5 封顶。

> ⚠️ 这是「防御纵深」的第二道闸：**R2（恢复前置条件）+ generate 步的「全齐 completed 才 done」是同一口径**（规格 §6.2 R2 已如此规定，实现时必须复用**同一常量与同一判定**，不得各写一份）。

#### 缺口③（**测试级**）：`resumeDeliveryExecution` 的「唯一例外入口」需要**可被变异自检捕获**的形态

规格 §7 变异自检第 5 条写「恢复后不重置步骤状态 ⇒ AC-1 必须转红」。但若实现把「重置」写成
`{ ...exec, steps: exec.steps.map(s => s.key === key ? { key, status: 'pending' } : s) }`，
删除「重置」会得到 `{ ...exec, state: 'running' }`（步仍 `failed`）⇒ `decideRunnerStep` 找不到 pending/running 的步 ⇒ 返回 `noop` ⇒ **AC-1 断言「generate 步直接判定 done」会红** ✅ 变异可捕获。
⇒ 结论：变异自检设计成立，但**必须把 AC-1 写成「恢复后 `decideRunnerStep` 判定为 `advance generate done`」的行为级断言**（而非「恢复函数返回某状态」的结构断言），否则变异会逃逸。

### 11.3 架构层决策建议（已采纳）

1. **恢复判定的唯一入口在 `packages/shared/src/deliveryRunner.ts`**（纯函数层），与服务层 IO 分离——与既有 `decideRunnerStep` 同范式，保持「判定可被完整单测 + 变异自检覆盖」的一致性。
2. **不新增任何 DB 字段、不做 migration**：恢复次数等事实落在**事务既有结构**内（`steps[].detail` 记最近一次恢复事实 + 事务既有 `updatedAt`）。⇒ **零 migration**成立。
   > ⚠️ 修正规格初稿「零新字段」的表述：恢复次数需要可持久化的计数位。
   > **决策**：用**既有 `DeliveryExecutionStep.detail` 字段**承载「已恢复 N 次」这一事实（`detail` 是既有可选字段，语义上是「机器可读补充说明」），不新增字段 ⇒ 「零新字段」依然成立。
   > 计数解析口径必须**写死**（如 `detail` 以固定前缀 `resume#N` 开头），不得用自由文本猜测。
3. **恢复必须幂等**：同一 tick 内重复判定 ⇒ 第二次因 `state` 已变 `running` 而不重复恢复（`decideRunnerResume` 首行守卫）。
4. **不放松 generation gate**：恢复路径只把事务状态拉回 `running`，**不**绕过 `authorizeDeliveryTarget`（R2 保证恢复时视频已存在，不需要新授权）。

### 11.4 产品层决策建议（已采纳）

| # | 建议 | 理由 |
|---|---|---|
| P1 | **A1 的用户可感知价值**是「用户重试成功后自动继续出片」，而不是「系统自动帮用户重试」 | 前者零成本、零确认边界争议；后者属 A2，需要预算上界与降级策略 |
| P2 | **D2 修复的收益大于 D1** | D2 是「用户意愿被丢弃」——用户想重试却完全无反馈；D1 是「系统不继续」。修 D2 后用户立刻感到系统「听懂了」 |
| P3 | **失败态重试必须有可见反馈** | 现 `retryNodeGeneration` 无 prompt 时会 patch `errorMessage: '请先填写提示词'`（已有），本单不新增提示文案；但需在真机确认失败节点**确实带 prompt**（交付链路的 clip 节点由 `propose_generation` 创建 ⇒ 带 prompt）⇒ 否则重试会静默失败。**已列为真机复测项** |
| P4 | **A2 另立单的边界必须写清** | A2 依赖 A4c（「`needs_repair` 无用户可选修复项」）与 `repairPolicy` 语义拍板 ⇒ 单独走规格评审，不在本单夹带 |
| P5 | **本单不承诺「外部限流下也能出片」** | `agnes` 队列满是**外部**条件 ⇒ 本单只保证「外部恢复后系统能续跑」，不保证「外部不挂」 |

### 11.5 验收判据补充（本次评审新增，编号接续 §7）

| # | 判据 | 验证方式 |
|---|---|---|
| AC-12 | `needs_repair` 事务在 tick 后**不被移出活跃集合**（成员资格含 `needs_repair`） | driver 单测（断言 `activeEntries()` 仍含该节点） |
| AC-13 | 恢复后失败步被重置为 `pending`，且 `decideRunnerStep` 判定为 `advance generate done`（**行为级断言**） | shared 单测 |
| AC-14 | 恢复幂等：同一事务连续两次恢复判定 ⇒ 第二次 `noop` | shared 单测 |
| AC-15 | D2：失败节点点「重试生成」⇒ **实际发起重试**（行为级，禁源码字符串断言） | web 组件级测试 |
| AC-16 | 失败节点**无 prompt** ⇒ 走既有 `retryNodeGeneration` 的守卫（提示补提示词），不得静默 | web 单测 |

### 11.6 变异自检补充（本次评审新增，接续 §7）

7. 恢复时把步置为 `running` 而非 `pending` ⇒ AC-13 必须转红（或至少 AC-1 转红）；
8. 把 driver 的成员资格谓词改回「只认 `running`」⇒ **AC-12 必须转红**（⚠️ 缺口① 的专属变异，最易漏）；
9. 恢复次数上界从「读 detail 计数」改为「恒 0」⇒ AC-5 必须转红；
10. 把 R2「全部 clip completed」改成「任一 completed」⇒ AC-3 必须转红（可变量传导锁）。

---

## 12. 实施记录（2026-12-12，T1–T4 落地）

### 12.1 落地清单

| Task | 产出 | 文件 |
|---|---|---|
| T1 | `resumeDeliveryExecution`（唯一打破单调性的入口）+ `decideRunnerResume`（纯判定）+ `allClipsCompleted`（**单一口径**）+ `deliveryResumeCount`（零新字段的计数解析） | `packages/shared/src/deliveryExecution.ts`、`packages/shared/src/deliveryRunner.ts` |
| T1 测 | 22 条断言（含 AC-1/3/4/5/6/13/14 + 隔离用例） | `packages/shared/src/deliveryResume.test.ts` |
| T1 变异 | 8 项变异全部按预期转红 | `scripts/delivery-resume-mutation.py` |
| T2 | `DeliveryExecutionService.resume()`（写回 + 投影）+ runner `tick()` 恢复分支 + driver 成员资格谓词扩围（缺口①） | `apps/server/src/agent/delivery-execution.service.ts`、`delivery-runner.service.ts`、`delivery-runner.driver.ts` |
| T2 测 | 7 条行为级断言（AC-9/2/3/4/6/5 + 写回失败） | `apps/server/src/agent/delivery-runner.resume.test.ts` |
| T4 | 失败态重试判据（纯函数）+ 页面接线（走既有 `retryNodeGeneration`） | `apps/web/src/utils/agentRetryIntent.ts`、`apps/web/src/pages/CanvasPage.vue` |
| T4 测 | 11 条行为级断言 + 4 条接线断言（**显式声明边界**：接线断言是结构断言，行为语义由纯函数承担） | `apps/web/src/utils/agentRetryIntent.test.ts`、`apps/web/src/pages/CanvasPage.retryIntentWiring.test.ts` |

### 12.2 实施中发现并修正的 2 处实现缺陷（**规格未预见**）

1. **恢复计数会被二次失败抹掉**（`failDeliveryExecution` 覆盖 `detail`）
   ⇒ R5 上界失效 ⇒ 可能无限恢复循环。
   ⇒ 修正：`failDeliveryExecution` 合并而非覆盖既有 `resume#N` 标记（失败原因本身不变）。
   ⇒ 变异 M7 专测此点。
2. **每 tick 只推进一步**（既有语义）
   ⇒ 恢复当 tick 推进 `generate → done`，**下一 tick** 才走 `timeline`。
   ⇒ 测试断言必须跨两个 tick 才能验证「续跑真的发生」（单 tick 断言会假失败）。

### 12.3 实施中新增的守卫（规格 §11.3 未列）

- **state 守卫与 status 守卫的隔离用例**：删除 `state !== 'needs_repair'` 守卫时，
  `status !== 'failed'` 守卫仍拦同一输入 ⇒ **变异等价逃逸**（M5 首次未转红）。
  ⇒ 新增隔离用例：目标步确实是 `failed`、但事务状态是 `running` ⇒ 只有 state 守卫能拦。
  ⇒ 这条是「变异等价陷阱」的典型案例：**两个守卫看起来冗余，实际各自独立生效**。

### 12.4 A2 另立单（交付物 3 完整阶梯）—— 范围与前置

**范围**：自动重试 + 多路径降级 + 次数/时长/成本三重上界 + 尝试事实 + 三段式交回用户 + A4c 异常修复闸。

**前置依赖**（本单**不**夹带，因各自需独立拍板）：

| 前置 | 现状 | 为何不夹带 |
|---|---|---|
| `repairPolicy`（`auto_then_ask` / `ask_only`）语义定义 | 全库**无消费者** | 定义它需要产品拍板「何时自动、何时问用户」 |
| A4c 异常修复闸 | 未接 ⇒ `needs_repair` 无用户可选修复项 | 需要「用户可选修复项」的完整交互设计 |
| 三段式交回（自动重试 → 降级 → 交回用户） | 未实现 | 需要与前端决策面（对话时间线）协同设计 |
| 预算上界（次数/时长/成本） | 无 | 需要与积分/计费口径对齐 |

**本单与 A2 的关系**：A1 负责「**外部恢复后**系统能续跑」（零成本、零确认边界争议）；
A2 负责「**外部没恢复**时系统自己能扛」（自动重试 / 降级 / 交回）。
⇒ 两者互补，**不重叠**。

### 12.5 残余风险与真机复测清单

| # | 风险 | 复测项 |
|---|---|---|
| R1 | `agnes` 外部限流 ⇒ 无法在真机上复现「视频成功」 | 若遇持续限流，只能取证「恢复判定在 clip 转 completed 后被正确触发」，**不得**伪造 MP4 产物充数 |
| R2 | 失败 clip 节点**缺 prompt** ⇒ `retryNodeGeneration` 守卫会提示「请先填写提示词」 | 真机确认交付链路的 clip 节点确实带 prompt（由 `propose_generation` 创建 ⇒ 带） |
| R3 | D3（移动端瓦片重试）代码链路完整但真机未复现 | 宽/窄视口、元素**可见**时点击并抓服务端日志；未证实前不立缺陷 |
| R4 | `needs_repair` 事务常驻活跃集合 ⇒ tick 负载上升 | 恢复判定是纯读 + 纯函数（不写库、无副作用）⇒ 成本仅一次画布读；且恢复次数有上界 |

### 12.6 全量测试证据（2026-12-12）

| 包 | 结果 |
|---|---|
| `packages/shared` | **986 tests / 82 files 全通过** |
| `apps/server` | **3442 tests / 307 files 全通过**（agent 1862 + 其余 1580） |
| `apps/web` | **4103 tests / 497 files 全通过**（utils+pages 760、components/agent 1412、components/canvas 825、mobile+composables 1191、其余 675） |
| 变异自检 | `scripts/delivery-resume-mutation.py` → **8/8 按预期转红** |

> ⚠️ 环境备注（非产品问题）：本机 WorkBuddy 沙箱会通过 `NODE_OPTIONS` 注入 fs shim，
> 把每次文件读变成一条 broker record ⇒ 8000+ 次读会打爆会话 8192 条缓冲
> （表现为 `Broker record capacity exhausted` / SIGTERM）。
> ⇒ 跑大批量测试时用 `NODE_OPTIONS= ./node_modules/.bin/vitest run ...` 清空该注入即可。

### 12.7 CI 两处失败与修正（评审后新增）

| # | 失败 | 根因 | 修正 |
|---|---|---|---|
| 1 | `Build monorepo` → `packages/shared build: TS2538: Type 'undefined' cannot be used as an index type` | `DeliveryClip.nodeId` 是可选字段 ⇒ `ids` 元素类型含 `undefined` ⇒ 不能直接作索引 | `allClipsCompleted` 内 `nodeStatuses[id as string]`（前置 `ids.some(id => !id)` 已保证非空） |
| 2 | `Verify spec figures` → `V2 行数漂移: CanvasPage.vue` | manifest 登记 `CanvasPage.vue` = 6912 行，本单 +10 行 ⇒ 登记漂移 | 手工只改 `lines` 字段（6912 → 6922） |

> ⚠️ **陷阱记录（值得写进规范）**：`--emit-manifest` **不能**用来重算该 manifest——
> 它会把 `append_only_prefix_bytes` 从**故意冻结**的 34217 重算为母规格当前全长 37706
> （并改 sha256）⇒ 等于把后追加内容重新纳入「历史段」⇒ **静默废掉 V5 的只追加检测**
> （今天仍能过 V5，但此后改写那 3489 字节不再被拦）。
> ⇒ 正确做法：**只改 `lines`**，与历史 bump（`5a041352` 6892→6911）形状一致。
> ⇒ 该 manifest 的 `prefix_bytes` 是**历史边界**，不是当前文件长度。

---

## 13. 生产取证（2026-12-12，PR #1114 合并部署后）

> 部署：master `d95ee0f6`（squash 合并）→ 镜像 `lnkpi-api:d95ee0f6`（healthy）→ web 产物含新判据
> （bundle 内 `function cle(e){return !e||!$u(e.status)?"none":"retry"}` + `if(cle(K)==="retry"){…}`）
> 验证标的：生产会话 `cmxj6doz9000qn301t4zwp83u`（此前卡在 `needs_repair` 的真实事务）。

### 13.1 恢复判定隔离断言（容器内**真实 dist 产物**）

| 判据 | 结果 |
|---|---|
| AC-1 全部 clip completed ⇒ 可恢复 | ✅ `resume` |
| AC-3 仅一个 completed、其余 failed ⇒ 不恢复 | ✅ `noop` |
| AC-4 计划指纹变化 ⇒ 不恢复 | ✅ `noop` |
| AC-13 恢复转移：state=running + generate 步重置为 pending + 计数 `resume#1` | ✅ PASS |

**4 PASS / 0 FAIL**（用 `/app/packages/shared/dist/` 的真实编译产物，非源码、非 mock）。

### 13.2 D2 真机：对话「重试生成」从死按钮变真发起（CDP 真机）

| 步骤 | 取证 |
|---|---|
| 点击前 | 对话时间线渲染「重试生成」按钮（`.btn-stop.danger`，`agent-turn-timeline` 内）；节点「赛博朋克城市夜景」显示「生成失败 · 可重试」；事务 `state=needs_repair` |
| 点击后 · 积分 | **78444 → 78414**（扣 30 积分 ⇒ **真实发起了付费生成**） |
| 点击后 · 节点 | 「生成失败 · 可重试」→「**视频生成中...**」；`errorCode` 清空 |
| 点击后 · 新记录 | `GenerationRecord` 新增一条 `type=video, status=generating`（此前只有 1 条 failed） |
| 点击后 · 对话时间线 | 出现「停止生成」「预扣 30 积分」⇒ **新回合真的开始了** |

⇒ 修复前：连点 3 次 ⇒ 无 agent 回合、无新 GenerationRecord、无上游尝试；
**修复后：一次点击 ⇒ 扣费 + 新记录 + 新回合**。

### 13.3 D1 真机：视频成功后事务**自动续跑**并走完 timeline → render

| 时刻 | 事务状态 | 生成记录 |
|---|---|---|
| T0 | `state=needs_repair` steps=`generate:failed,timeline:pending,render:pending` | `generating` |
| T+3min | **`state=running` steps=`generate:done,timeline:done,render:pending`** | `completed` |
| T+4min | **`state=completed` steps=`generate:done,timeline:done,render:done`** | `completed` |

⇒ **用户只点了一次「重试生成」**，其余全部由执行器自动推进（5s tick）：
视频成功 → 恢复判定成立 → `generate` 判 done → `timeline` 建草稿并写回 export → `render` 完成。

### 13.4 最终产物

| 产物 | 证据 |
|---|---|
| clip 节点 `video-1797005120073-1` | `status=completed`；`mediaInfo={kind:video,resolution:720p,aspectRatio:9:16,bytes:4826084}`；真实 MP4 URL（agnes-ai.space） |
| 时间线草稿节点 `vt_400bfc21-…` | `status=completed`；`proposalKind=video_timeline_render`；`timeline.export={fileName:cyberpunk_city_night.mp4,resolution:1080p,format:mp4,volume:1,muted:true,keepFullAudioTail:false}` |
| 前端 UI | 对话时间线显示「查看结果 ✓」「已结算 · 实扣 30 积分」「已生成 1 张 · 用时 2m 42s」；画布显示成片画面与播放按钮 |

### 13.5 结论

**「一句话一次确认成片」在失败分支上已闭环**：
外部限流导致失败 → 用户点「重试生成」（D2 修复：从死按钮变真发起）→ 视频成功 →
事务自动恢复并续跑（D1 修复：`needs_repair` 不再是硬终态）→ `timeline`/`render` 自动完成 → 成片。

⚠️ 边界仍诚实：**外部限流本身未被解决**（属 A2「自动重试 + 降级」范围）。
本单保证的是「外部恢复后系统能续跑」，不保证「外部不挂」。
