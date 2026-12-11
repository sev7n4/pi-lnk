# 缺陷单：交付事务 needs_repair 不可续跑 + 对话「重试生成」按钮无效

> 状态：**待评审**（规格先行，实现需单独授权）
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
