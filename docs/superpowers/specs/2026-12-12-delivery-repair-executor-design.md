# 交付事务自愈执行器（服务端）设计规格

> **状态**：**实施完成，待合并**（2026-12-12 立项 → 当日实施完毕；实施期新增 S-11~S-14 四处规格修订，见 §12.1.1）
> **上游规格**：`2026-12-12-delivery-repair-ladder-design.md`（交付物 3 · 自愈阶梯）§5 / §6 / §7 / §8 / §12
> **本单**：A2-2（上游 §8 实施计划的第二阶段）⇒ **服务端执行器**
> **不在本单**：A2-3（前端投影与修复项卡片）—— 但**跨端契约在本单定死**（见 §7）

---

## 1. 背景与范围

A2-1 已落地**纯函数层**（`packages/shared/src/deliveryRepair.ts`）：判定「该不该自动修 / 修哪个动作 / 还能不能修 / 修不了怎么交回」。
但它**不执行任何动作** ⇒ 生产上 `needs_repair` 事务仍然是**死路**：既不自动修，也不交回（交回需要 `awaiting_user` 迁移，而迁移只在纯函数里存在）。

本单把纯函数接到服务端既有执行链上：

```
A2-1 判定（纯）  →  A2-2 执行（IO）  →  既有 A4b 执行器动作（generate/timeline/trim/render）
```

### 1.1 范围（做什么）

| # | 内容 | 落点 |
|---|---|---|
| S1 | tick 内**自愈判定接线**（A1 resume 不适用时） | `apps/server/src/agent/delivery-runner.service.ts` |
| S2 | **prepare 阶段**：重入前置的达成（草稿重置）+ 正向证据生产 | 同上 |
| S3 | **动作适配器**：`RepairActionKind` → 既有 `RunnerAction` | 同上 |
| S4 | **交回迁移落库**：`needs_repair → awaiting_user` | `apps/server/src/agent/delivery-execution.service.ts` |
| S5 | **活跃集合**纳入 `awaiting_user`（并消除与 shared 的口径分叉） | `apps/server/src/agent/delivery-runner.driver.ts` |
| S6 | **进度投影契约**（服务端产出新状态值） | `apps/server/src/agent/pi-runtime/pi-events.ts` |

### 1.2 非目标（明确排除）

- ❌ **付费自动重试**（`resubmit_generate`）—— 自动路径新增付费恒等 0（沿用上游 §9）。
- ❌ **自动降级**（D-1 / D-2）—— 见 §2.3 的拍板覆盖。
- ❌ **跨事务编排 / `abandoned` 终态 / 交回超时兜底**（沿用上游 §9）。
- ❌ **新增 shared 的 `TimelineOp`**（不碰画布 op 词汇表 ⇒ 不影响前端浮层）。
- ❌ **改 A1 的 `resumeDeliveryExecution` 行为**（保持原样、独立）。
- ❌ **改 A2-1 的 `packages/shared/src/deliveryRepair.ts` 逻辑**（本单只调用它，不改它；理由见 §2.3）。

---

## 2. 落点与接线

### 2.1 tick 的三段结构（**现状**；注意与 §2.5 的**四段执行序**区分）

`delivery-runner.service.ts:239` 的 `tick()`：

```
① 读 SSOT（canvas → anchor → exec → plan → 指纹校验）
② if (exec.state === 'needs_repair') → A1 resume 判定（decideRunnerResume）
③ if (exec.state !== 'running') → noop        ← 非 running 一律短路
④ decideRunnerStep → advance / dispatch
```

### 2.2 A2-2 的插入点（⭐ 与 A1 的优先级）

⚠️ **② 已经捕获了全部 `needs_repair` 事务** ⇒ A2 的自愈判定**不能**另起分支，必须**接在 A1 resume 判定之后**：

```ts
if (exec.state === 'needs_repair') {
    const resumeDecision = decideRunnerResume({ ... })          // ← A1：零动作续跑
    if (resumeDecision.kind === 'resume') {
        ...既有 A1 逻辑（A1 成功 ⇒ 本轮直接返回）...
        return { ok: true, decision }
    }
    // ⭐ A2-2 新增：A1 不适用 ⇒ 走自愈判定
    return this.repairTick(input, { plan, exec, nodeStatuses })
}
```

**优先级：A1 resume 先、A2 repair 后。** 依据：

| 维度 | A1 `resume` | A2 `repair` |
|---|---|---|
| 触发条件 | 失败步**必须**是 `generate` **且**全部 clip 已 `completed` | 任何失败步 |
| 语义 | 「**外部**原因已消除」⇒ 复活事务 | 「**内部**主动修复」⇒ 再做一次动作 |
| 付费 | 零动作零付费 | 自动路径零付费（付费动作被闸拦） |
| 确定性 | 事实判定（画布 status） | 动作判定（幂等/前置/上界） |
| 上界 | `RESUME_MAX_COUNT` | 次数 3 / 总时长 10min / 单次 3min |

⇒ **A1 更便宜、更确定 ⇒ 先试**。两者**计数互不污染**（`resume#N` vs `repair#N` 前缀隔离，沿用上游 §5.7 / AC-C10）。

⚠️ **重叠区分析**（两者同时可能命中的唯一场景）：失败步 = `generate` **且**全部 clip 已 `completed`。
⇒ 此时 A1 命中（复活并继续推进，零动作）⇒ **A2 不会被调用** ⇒ 无歧义。
其余场景（A1 的 R1「失败步必须是 generate」把它排除掉的所有情形）⇒ A2 独占。

### 2.2.1 ⭐⭐ **A2 的适用域**（实施期新增，见 S-13）

⚠️⚠️ **「A1 不适用」是「此刻」的判定，不是「永远」的判定** ——
A1 的适用性**依赖画布事实**（用户手动重试 ⇒ clip 转 completed）⇒ 那个事实**会在未来发生**。

⇒ ⛔ **若 A2 对 `generate` 步立即交回（`needs_repair → awaiting_user`）**：
`decideRunnerResume` **只认 `needs_repair`**（`deliveryRunner.ts:286`）
⇒ **A1 的复活路径被永久关闭** ⇒ 用户手动重试成功后，事务**永远停在 `awaiting_user`**
⇒ 交付**永远不完成** ⇒ **A1（生产已验证的行为）被静默杀死**（症状：用户点了没反应，极难排查）。

⇒ **定案：A2 只接管「该步存在 `autoEligible` 动作」的步**：

| 失败步 | 候选动作 | `autoEligible` | A2 是否接管 |
|---|---|---|---|
| `generate` | `resubmit_generate`（**新增付费**） | ❌ `false` | **不接管**（留在 A1 域；事务留 `needs_repair`，**不交回**） |
| `timeline` | `retry_timeline_create` / `retry_export_writeback` | ✅ `true` | 接管 |
| `trim` | `retry_trim` | ✅ `true` | 接管 |
| `render` | `retry_render` | ✅ `true` | 接管 |

⭐ **口径唯一**：判据来自 shared 的 `repairActionsForStep()`（与 `decideRepair` 第 7 步**同一份动作清单 + 同一个 `autoEligible` 标志**）⇒ 执行层**不硬编码步名列表**、**不新造口径**。

⚠️ **「generate 失败的交回卡片」属 A2-3 的产品决策**：它必须与「用户选完 → 事务重新武装」的服务端入口**一起**做，否则「点了没反应」（同 R-C）。

### 2.3 ⭐ 与上游规格的同步修订（必须做，否则判据自相矛盾）

本轮拍板**覆盖**了上游 §5.8 / §10.1 的 D-e 结论：

| 项 | 上游原结论（已拍板） | 本轮新结论 | 处置 |
|---|---|---|---|
| **D-e 降级分级** | 「D-1 规格降级**自动**执行；D-2 内容降级交回」 | 「**自动路径不做降级**；D-1 只作为交回卡片的显式选项」 | ⚠️ **覆盖** ⇒ 修订上游 §5.3 降级分级小节 + §5.8 + §10.1 的 D-e 行 |
| **AC-C7** | 「降级可用时 ⇒ **产出降级产物**且带降级标注；不可用时 ⇒ 直接交回」 | 「自动路径**不产出**降级产物；降级只出现在交回选项里」 | ⚠️ **改判据**（否则判据与实现不一致 ⇒ 假绿） |
| **AC-C19** | 「D-1 规格降级：自动执行，产物带降级标注，事务终态带降级标记」 | 「D-1 降级**仅交回**，无自动产物、无事务降级标记」 | ⚠️ **改判据** |

⭐ **为什么不改 A2-1 的代码**（等价物检索结论）：`decideRepair` 第 8 步的降级分支（第 8 步 `degradableSpec` 存在 ⇒ 返回 `degrade`）**在执行层恒不触发** —— 只要 A2-2 **恒不传** `degradableSpec`，该分支自然不可达。

⚠️ 而 `degrade_spec` 动作本来也**不在** `repairActionsForStep()` 的任何一步候选里（只含 `resubmit_generate` / `retry_timeline_create` / `retry_export_writeback` / `retry_trim` / `retry_render`）⇒ 它**当前不可达**（与本轮决策一致）。

⇒ **零代码改动、零部署**；只改规格表述。若把 `degrade_spec.autoEligible` 改成 `false` 也**行为等价**（改不可达分支的标志位不改变任何输出）⇒ **不做**（零收益改动）。

### 2.4 ⭐ `reset_draft_status` 的执行原语：**零新增能力**（等价物检索结论）

上游 A2-1 把 `reset_draft_status` 定为 `retry_render` 的重入前置。但**服务端原本没有「重置草稿状态」的 API** ⇒ 初判需要新增能力。

⚠️ **回代码核实后结论相反 —— 不需要新增**：

| 事实 | 依据 |
|---|---|
| 渲染失败后草稿 status = **`'failed'`** | `video-timeline.worker.ts:230` 写 `{ status: 'failed', errorMessage }` |
| 要重新 render，草稿必须回到 `status='pending_confirm'` **且** `proposalKind='video_timeline_render'` | `decideRunnerStep` 的 `case 'render'`（`packages/shared/src/deliveryRunner.ts:242-257`） |
| `timelines.edit({ ops: [{ op: 'request_render' }] })` **正好**把草稿写成 `status:'pending_confirm' + proposalKind:'video_timeline_render' + proposalEpoch+1` | `apps/server/src/agent/video-timeline.service.ts:164-171` |

⇒ **既有 A4b 的 `render_propose` 动作就是「重置草稿到可渲染态」的现成实现** ⇒ **零新增能力、零新增 op、零 shared 改动**。

⭐⚠️ **「必须同 tick 内连续 `edit → render()`」是过度约束（初稿写错，见 §12.1 S-5）**：回代码核实发现**既有 A4b 链路本来就是两 tick 推进**：

```ts
// packages/shared/src/deliveryRunner.ts · decideRunnerStep case 'render'（原文）
// render 前置：必须先 propose-render 置 proposalKind（渲染端点不会自动 propose）
if (draft && (draft.status !== 'pending_confirm' || draft.proposalKind !== 'video_timeline_render')) {
  return { kind: 'dispatch', step: 'render', action: { type: 'render_propose', nodeId: execution.draftNodeId } }
}
return { kind: 'dispatch', step: 'render', action: { type: 'render', nodeId: execution.draftNodeId } }
```

⇒ 既有链路在 state='running' 时就是「**先 `render_propose`（下一 tick）再 `render`**」两拍 ⇒ **A2 自动路径复用同一拍序 ⇒ 中间那一 tick 草稿停在 `pending_confirm`，与既有 A4b 的正常中间态完全一致** ⇒ 用户在既有 A4b 里本来就看得见这个中间态 ⇒ **不构成 A2 特有的语义错误**（初稿把它当成 A2 的问题，是把既有行为误判为新风险）。

⚠️ **为什么这不算「绕过用户确认」**（上游 §7 风险项「自动修复绕过用户确认（烧钱）」）：自动重渲染**不改变时间线内容**（同一 `timeline` 重试）⇒ 用户对该时间线的确认仍然有效 ⇒ 绕过的是「**确认门**」，不是「确认**意图**」。且渲染走 `editly`（自建渲染器）**不产生新增付费**（与 A2-1 动作表 `retry_render.addsPayment = false` 一致）⇒ 成本闸不受威胁。

⭐ **再补一条独立事实**：`RunnerAction` 里 `render_propose`（`deliveryRunner.ts:51`）与 `render`（`:52`）**本来就是两个并列动作** ⇒ 「重置」与「渲染」在既有词汇表里**天然分离** ⇒ A2-2 **不需要把两者压进同一 tick**，也不需要自己发明组合动作。

### 2.5 执行序：预判 → prepare → 判定 → dispatch（⭐ 循环依赖与上界收口的解法，S-7）

⚠️ **循环依赖**：`decideRepair` 第 7a 步要求 `reentryReady['reset_draft_status'] === true` 才允许 `retry_render`；而「重置」本身是一个动作。

⇒ **解法：拆成两段**。

```
① 预判 decide（纯函数，A2-1；**不带证据**）
     d0 = decideRepair({ ..., reentryReady: {} })
     · d0.kind === 'repair'  ⇒ 该动作 reentry='none'（不需证据）⇒ 直接进 ③
     · d0.kind === 'handoff' 且 reason === 'no_auto_action_available'
                             ⇒ 缺证据 ⇒ 进 ② prepare 补证据
     · d0.kind === 'handoff' 且 reason ∈ {repair_count_exhausted,
       repair_time_exhausted, single_action_timeout, policy_ask_only}
                             ⇒ **上界/策略收口** ⇒ 直接交回，**不执行 prepare**（S-7）
② prepare（幂等、零付费、无判定）
     读草稿状态 ⇒ 决定是否重置（见下表）⇒ 产出 reentryReady.reset_draft_status
     重置失败 ⇒ 记一次失败尝试（计数 +1）并标记步失败 ⇒ 本 tick 结束（见 ⭐ S-6）
③ 判定 decide（纯函数，A2-1；**带证据**）
     d = decideRepair({ ..., reentryReady, renderQueued, draftNodeId, ... })
     · d.kind === 'repair'  ⇒ 进 ④ dispatch
     · d.kind === 'handoff' ⇒ 交回（awaiting_user）
④ dispatch（既有 A4b 动作）
     repairDeliveryExecution(exec, key) → state=running，该步重置为 pending
     ⇒ 下一 tick 由 decideRunnerStep 继续推进（既有链路，不新增推进逻辑）
```

⭐⭐ **S-7：为什么必须是「两段 decide」而不是「prepare 后再判定」**：

⚠️ **原序（prepare → decide）会让计数突破上界**：上界检查在 `decideRepair` **第 5 步**（`deliveryRepair.ts:380-392`），而 prepare 在 decide **之前** ⇒ 计数已达 `REPAIR_MAX_COUNT`(3) 时，prepare **仍会执行一次**；若 prepare 再失败 ⇒ 计数变 **4 > 3** ⇒ **上界被突破**（AC-D13 断言「计数为 3」会红）。

⇒ 修法：**先用不带证据的 `decideRepair` 预判一次**，按 `handoff.reason` 分类：

| 预判结果 | reason | 动作 | 理由 |
|---|---|---|---|
| `repair` | — | 直接 dispatch | 该动作 `reentry='none'`（已核实：只有 `retry_render` 需要 `reset_draft_status`，其余 5 个动作的 `reentry` 全是 `'none'`）⇒ 不需 prepare |
| `handoff` | `no_auto_action_available` | 进 prepare 补证据 | 唯一「缺证据」类 |
| `handoff` | `repair_count_exhausted` / `repair_time_exhausted` / `single_action_timeout` | **直接交回**，不 prepare | 上界已到 ⇒ 再 prepare 就是**白跑一次并可能把计数推到 4** |
| `handoff` | `policy_ask_only` | **直接交回**，不 prepare | 策略要求问用户 ⇒ 不该有任何自动动作 |

⭐ **为什么这是「零第二份口径」**：预判与判定**都调同一个 `decideRepair` 纯函数**、**读同一批上界常量**（`REPAIR_MAX_COUNT` / `REPAIR_MAX_TOTAL_MS` / `REPAIR_MAX_SINGLE_MS`）⇒ **判定权始终在 shared 一处**；执行层**不自建任何上界比较**（否则又是「第二份口径」的经典坑）。

⭐ **代价**：每 tick 多一次纯函数调用（`decideRepair` 无 IO）⇒ 可忽略。

⚠️ **预判不得产生副作用**：预判**不写 `repairAt=`**、**不落库**（§6.2「只在真正执行自动修复时写」）⇒ 只有 ③ 得到 `repair` 决策后才写。

⭐⭐ **prepare 的动作与失败处理必须「同源但分离」（S-6）**：

| 维度 | 复用既有 | 为什么不能完全照抄 |
|---|---|---|
| **调用** | ✅ 同一个 `timelines.edit({ ops:[{op:'request_render'}] })`（与既有 `render_propose` 分支**同 service、同 ops**） | — |
| **成功语义** | ✅ 完全一致（草稿 → `pending_confirm` + `video_timeline_render`） | — |
| **失败处理** | ⛔ **不能落进既有 `dispatch` 的 `render_propose` 失败分支** | 既有分支是 `advance({key:'render',status:'failed'})` ⇒ `failDeliveryExecution` 会把 `state` 置回 **`needs_repair`**，而 **`repair#N` 计数不增**（`repairDeliveryExecution` 从未被调用）⇒ 下一 tick 再次 prepare、再次失败 ⇒ **无限循环**，且 `repair_count_exhausted` 上界**永远不触发**（计数恒为 0）⇒ **三重上界全部失效** |

⇒ **prepare 自己调 service、自己处理失败**（不走既有 `dispatch`）：

```ts
// ✅ 正确：prepare 自行处理失败 ⇒ 失败也消耗一次计数
const res = await this.timelines.edit({ sessionId, userId, nodeId, ops: [{ op: 'request_render' }] })
if (!res.ok) {
  let next = repairDeliveryExecution(exec, stepKey, now)        // 计数 +1，步重置 pending，state=running
  next = failDeliveryExecution(next, stepKey, `prepare_failed:${res.error}`, now)  // 步 failed，state=needs_repair，保留 repair#N
  await this.execution.write(next)   // 落库
  return { kind: 'noop', reason: 'prepare_failed' }              // 本 tick 不再 decide
}
```

⇒ **计数语义**：`prepare` 失败**消耗一次重试计数**（它是一次真实的修复尝试，只是卡在重入前置）⇒ 至多 `REPAIR_MAX_COUNT`(3) 次 ⇒ 达上界后 `decideRepair` 交回（`repair_count_exhausted`）⇒ **上界真实生效**。

⚠️ **这与 AC-D4 的旧措辞冲突**：「重置未完成 ⇒ 交回，**不**消耗重试计数」⇒ **错**：若不消耗计数 ⇒ 无限重试（无上界）⇒ 已按 S-6 修订为「**消耗一次计数**，达上界后交回」（见 §8 AC-D4 / AC-D13）。

⭐ **`prepare` 的幂等性**：既有 `render_propose` 走 `timelines.edit({op:'request_render'})` ⇒ `status`/`proposalKind` 幂等；`proposalEpoch` 递增（**这正是它的用途**：让陈旧提议失效）。

⚠️ **`prepare` 的精确语义（不是「无条件重置」）**：判定 `retry_render` 需要 `reentryReady.reset_draft_status === true`（正向证据），而该证据**必须每 tick 都能给出** ⇒ prepare 必须**先读草稿状态再决定是否重置**：

| 草稿状态 | prepare 动作 | 证据 | 理由 |
|---|---|---|---|
| `'failed'` / `'error'`（渲染失败终态） | **重置**（`timelines.edit({op:'request_render'})`，同既有 `render_propose` 的 ops） | `true` | 重置后才是可渲染态；失败 ⇒ 记一次计数（S-6） |
| `'pending_confirm'` + `proposalKind='video_timeline_render'` | **不重置** | `true` | 已就绪（幂等：重置只会徒增 epoch） |
| `'generating'`（渲染中） | 不重置 | `false` | 未就绪；且 `renderQueued` 防重会挡住派发 |
| 其它 / 草稿缺失 | 不重置 | `false` | 未就绪 ⇒ 判定走交回 |

⚠️ **「已就绪 ⇒ 不重置」是幂等性的关键**：若每 tick 无条件重置 ⇒ `proposalEpoch` 无限增长 + 用户确认被反复作废（R-3）。

⭐ **「render 动作」不在 prepare 里派发**：prepare 只负责把草稿**重置到就绪态**并产出正向证据；`repairDeliveryExecution` 把事务推进到 `state='running'` + 该步 `pending` ⇒ **下一 tick 由既有 `decideRunnerStep` 的 `case 'render'` 派发 `render`**（草稿此时已就绪 ⇒ 直接命中 `render` 分支）⇒ **A2-2 不写任何渲染推进逻辑**（§2.4 的「同 tick 连续」红线已按 S-5 撤销）。

---

### 2.6 ⭐⭐ `RepairContext` 字段产出表（**实施可行性**，S-9）

⚠️ **S-9 的缺陷**：A2-1 的 `decideRepair(ctx)` 需要一个 **16 字段**的 `RepairContext`，而本单初稿**只提到了 3 个**（`reentryReady` / `renderQueued` / `draftNodeId`）⇒ **没有任何一个字段写明产出方**。

⇒ **实施者会被卡住**：他必须自己猜 `stepInFlight` / `fallbackMaterialAvailable` / `errorCode` / `autoTried` 从哪来 ⇒ 极可能**自造口径** ⇒ 判据失效。

⚠️ **最危险的是 `stepInFlight`**：它是 §4「单飞锁」的**唯一输入** ⇒ 若实施者拿不到可靠来源而**恒传 false** ⇒ 单飞锁的判定层防线**形同虚设**（虽然还有 state 守卫兜底，见下）。

⇒ **修法：逐字段写死产出方**（下表即实施契约）：

| 字段 | 产出方 | 取值口径 | 性质 |
|---|---|---|---|
| `exec` | `node.data.deliveryExecution` | 既有读法（`readExecution`） | 既有 |
| `plan` | `node.data.deliveryPlan` | 既有读法（`readPlan`） | 既有 |
| `policy` | `plan.repairPolicy ?? 'auto_then_ask'` | 计划未声明 ⇒ 默认自动后问 | 既有 |
| `currentPlanDigest` | `deliveryPlanDigest(plan)` | **既有纯函数**，不得自己实现 | 既有 |
| `now` | `new Date().toISOString()` | 执行层现取 | 既有 |
| `autoElapsedMs` | 该步 `detail` 的 **`repairAt=`** → `now - 首个 repairAt` | 无 `repairAt` ⇒ **0**（尚未开始修复） | 新增（服务端，S-8） |
| `singleActionStartedAt` | **派发前**取的时间戳（同一 tick 内有效） | 跨 tick 不需要落库 | 执行层 |
| **`stepInFlight`** | ⭐ **恒 `false`**（见下方论证） | — | **本单定死** |
| `renderQueued` | `GenerationRecord` 中存在 `queued|generating` 记录 | 跨进程有效 | 既有 |
| **`fallbackMaterialAvailable`** | ⭐ 画布上存在**其它** `completed` 生成节点（**不含**本事务涉及的 clip） | 见 S-10 | **本单定死** |
| `degradableSpec` | ⭐ **恒 `undefined`**（本轮不做降级，§2.3） | — | 本单定死 |
| `reentryReady` | `prepare` 阶段产出（§2.5 表） | 缺省 ⇒ 未就绪 | 新增（执行层） |
| `draftNodeId` | `exec.draftNodeId` | 缺失 ⇒ 草稿不存在 | 既有 |
| `failureReason` | 失败步的 `detail`（无则 `'步骤执行失败'`） | 与 `handoffDecision` 的兜底一致 | 既有 |
| `errorCode` | 失败步 `detail` 若能解析出 `ErrorCode` 则用之，否则 `'unknown'` | `ErrorCode` 取值见 `generationDiagnostics.ts:3-15` | 既有类型 |
| `autoTried` | 各步 `detail` 里的 `repair#N` 汇总成 `AutoTriedFact[]`（`{action, attempt, result}`） | 用户在交回前必须知情（§5.5） | 新增（执行层） |

⭐ **`stepInFlight` 恒 `false` 的论证**（三重保险，缺一不可）：

1. **进程级单飞已存在**：`driver.ts:142-144` 的 `tickOnce()` 有 `if (this.running) return` 守卫 ⇒ **同一进程内 tick 串行**；
2. **当前是单容器单进程**（生产 `lnkpi-api` 单容器）⇒ 跨进程并发不成立；
3. ⭐ **即使并发也不破上界**：两个 tick 若都读到旧 `exec`（`count=N`）⇒ 都算出 `count=N+1` ⇒ **计数不突破**（不是累加到 N+2）；且 `renderQueued` 防重会挡住重复排队；`repairDeliveryExecution` 把 `state` 置 `running` ⇒ 下一 tick `decideRepair` 第 1 步直接 `noop`（`state_not_needs_repair`）⇒ **不会重复修复**。

⇒ ⇒ **`stepInFlight` 恒 false 是安全的**，且有三重独立保险。⚠️ **但这是「当前部署形态下」的结论** ⇒ 登记为风险 **R-10**（若将来多实例部署，第 1 条保险失效，但第 2/3 条仍成立）。

⚠️ **反模式**：若实施者为了「看起来严谨」而自造一个 `stepInFlight` 口径（例如从 detail 解析）⇒ **那就是第二份口径** ⇒ 违反 §5.2 的同一纪律。

### 2.7 ⚠️ S-10：`fallbackMaterialAvailable` 恒 `false` ⇒ **D-2 选项永不出现**

⚠️ **拍板结论的落地缺口**：§2.3 拍板「D-2 内容降级**不自动**，进交回卡片由用户点选」⇒ 但 `buildRepairOptions` 里 `degrade_content` **仅在 `fallbackMaterialAvailable === true` 时才被加入交回选项**（`deliveryRepair.ts:287-292`）。

⇒ **若该字段恒 `false` ⇒ D-2 选项永不出现 ⇒ 用户在交回卡片里选不到「用已有素材替代」⇒ 拍板落不了地（功能缺失，不是体验问题）**。

⇒ **修法（产出方写死）**：`fallbackMaterialAvailable` = **画布上存在其它 `completed` 的生成节点，且不属于本事务涉及的 clip** ⇒ 语义直白（「有别的素材可用」），且与 D-2 的定义（「用已有素材替代」）一一对应。

⚠️ **口径边界（必须写死，否则又是分叉）**：
- 「其它」= **排除**本事务 `plan.clips[].nodeId` 覆盖的全部节点；
- 「素材」= **生成类节点**且 `data.status === 'completed'`（与 A1 的 `allClipsCompleted` 同口径：读 `node.data.status`）；
- ⛔ **不要求**素材的时长/内容是否匹配该镜头缺口（那是内容语义判断，本单不做）⇒ 交回卡片的选项**只承诺「有素材可选」**，具体选哪个由用户在 A2-3 的卡片里点。

⇒ **落点零新增**：判定只需读画布节点（执行层本就持有画布快照）⇒ 无新 IO、无新字段。

---

## 3. 动作适配器（`RepairActionKind` → `RunnerAction`）

> ⚠️⚠️ **实施期结论（S-11）：本节的适配器【整体不需要】** —— 回代码核实发现
> **既有 `decideRunnerStep` 已完整覆盖 A2-1 的全部四个修复动作**：
>
> | A2-1 动作 | 既有链路已覆盖？ | 既有派发点 |
> |---|---|---|
> | `retry_render` | ✅ | 草稿就绪（`pending_confirm` + `video_timeline_render`）⇒ `case 'render'` 派发 `{type:'render'}` |
> | `retry_export_writeback` | ✅ | 草稿已落库且 export 不匹配 ⇒ `case 'timeline'` 派发 `{type:'export_writeback'}` |
> | `retry_timeline_create` | ✅ | 草稿未落库 ⇒ `case 'timeline'` 派发 `{type:'timeline_create'}` |
> | `retry_trim` | ✅ | `case 'trim'` 派发 `{type:'trim'}` |
> | `resubmit_generate` | ⛔ | **付费** ⇒ 自动路径禁止（A2-1 已用 `autoEligible: false` 拦） |
>
> ⇒ **A2-2 只需「把失败步重置为 `pending` + 事务回 `running`」** ⇒ 下一 tick 由既有
> `decideRunnerStep` **正常推进** ⇒ **零适配器、零新动作、零第二套推进逻辑**。
>
> ⚠️ 下表**保留**（作为「为什么不需要适配器」的论证依据），**不是**实施清单。

A2-1 的动作种类与 A4b 的既有派发动作**不同构**，需要一个**显式适配表**（禁隐式映射、禁新建链路）：

| A2-1 动作 | 步 | → A4b `RunnerAction` | 备注 |
|---|---|---|---|
| **（prepare 阶段）重置草稿** | `render` | **不走 `dispatch()`** ⇒ 直接 `timelines.edit({op:'request_render'})`（与既有 `render_propose` **同 service、同 ops**） | ⭐ **同源但分离**（S-6）：成功语义与既有 `render_propose` 完全一致；但**失败处理必须自控** ⇒ 失败也消耗一次计数（既有 `dispatch` 的 `advance failed` 会让计数不增 ⇒ **无限循环 + 上界失效**） |
| `retry_render` | `render` | `{ type: 'render', nodeId }` | 前置：草稿已由 prepare 重置为就绪态；⚠️ 该 `render` **不由 A2-2 派发** ⇒ 下一 tick 由既有 `decideRunnerStep` 派发（§2.5） |
| `retry_export_writeback` | `timeline` | `{ type: 'export_writeback', nodeId, export }` | `export` = `plan.timeline.export` |
| `retry_timeline_create` | `timeline` | `{ type: 'timeline_create' }` | 仅当 `!exec.draftNodeId` |
| `retry_trim` | `trim` | `{ type: 'trim', nodeId, ops }` | `ops` = `timelineTrimOps(plan)`（既有导出） |
| `resubmit_generate` | `generate` | `{ type: 'generate', nodeIds }` | ⛔ **付费 ⇒ 自动路径禁止**（A2-1 已用 `autoEligible: false` 拦） |
| `degrade_spec` / `degrade_content` | — | **无对应** | 本轮决策：降级只交回（§2.3）⇒ 适配器**不实现**这两项 |

⭐ **适配器落点**：既有 `dispatch()` 的 `switch (action.type)` **不动** ⇒ 新增一个**前置**转换函数，把 `RepairActionSpec` 转成 `RunnerAction` 后**复用同一个 `dispatch()`** ⇒ 零重复执行逻辑、零第二真相源。

⚠️ **`retry_export_writeback` 的幂等键**是 `planDigest + 同参数 edit` ⇒ 适配器必须带上**当前计划的 export**（不是草稿里的旧值）⇒ 与 `decideRunnerStep` 的 `exportMatches` 判定同源。

⭐⭐ **S-5 的净效果：适配表从「5 行动作映射」变成「5 行动作映射 + 1 行 prepare 重置」⇒ 全部落在既有 `RunnerAction` 词汇表内（`generate` / `timeline_create` / `export_writeback` / `trim` / `render_propose` / `render`）⇒ A2-2 **不新增任何动作类型、不新增任何 service 方法**。**

⚠️⚠️ **实施期更正（S-11）**：上面这句里的「**不改 shared**」**不成立** —— 实施时被迫改了 shared 三处：
① `deliveryRepair.ts` 补包出口（A2-1 的 `deliveryRepair.ts` **从未被 `index.ts` 导出** ⇒ `decideRepair` 在包外 `not a function` ⇒ **本地测试绿 ≠ 集成可用**，S-12）；
② 新增纯函数 `ensureRepairAt()`（把「`repairAt=` 幂等」从服务层私有函数下沉到 shared ⇒ 消除「替身重写 ⇒ 判据假绿」）；
③ `deliveryExecution.ts` 新增 `DeliveryExecution.handoff` 字段 + `failDeliveryExecution` 保留 `repairAt=`（S-14 / D-R4）。
⇒ **「零 shared 改动」承诺由此不成立**（本单最贵的一处返工：代价 = 一次「以为能 import」的失败）。

---

## 4. 单飞锁（AC-C12）：**架构上天然满足**（论证 + 保留防线）

AC-C12：「自动重试与用户**手动**重试**不得并发**作用于同一 step」。

⭐ **回代码核实结论：当前架构下该冲突面为空**，理由：

| 路径 | 作用对象 | 与自动路径是否重叠 |
|---|---|---|
| 用户手动重试（`retryNodeGeneration`） | **生成节点**（`generate` 步） | ❌ 自动路径**永不**对 `generate` 步派发动作（唯一候选 `resubmit_generate` 付费 ⇒ 被闸拦）⇒ **不重叠** |
| 自动修复 | `timeline` / `trim` / `render` 步 | — |
| 自动修复 vs 自动修复 | 同一步 | ✅ **已被事务 state 守卫挡住**：`repairDeliveryExecution` 把 state 置 `running` ⇒ 下一 tick `decideRepair` 第 1 步（`state !== 'needs_repair'`）⇒ noop ⇒ **不重复修复、不重复消耗计数** |

⇒ **不需要新增锁**。

⚠️ **但保留两条既有防线**（不新增，只复用）：
1. **render 防重**（`renderQueued` 查 `GenerationRecord` 的 `queued|generating`）—— 跨进程有效，进程重启也不失效。
2. **用户显式动作优先**：若用户在自动修复期间手动重试，其动作直接改节点状态 ⇒ 自动路径下一 tick 读到新事实（`decideRunnerStep` 判定）⇒ 自动路径让位。**不额外加锁**（锁反而可能把用户动作挡在外面）。

⭐ **纪律**：本条要**写进判据**（AC-C12 的验证方式从「单测单飞锁」改为「单测证明自动路径永不碰 generate 步 + 单测证明 state 守卫阻止重复修复」），否则会出现「判据找不到对应实现 ⇒ 假绿」。

---

## 5. 交回迁移与活跃集合

### 5.1 交回落库（S4）

A2-1 已提供 `handoffDeliveryExecution(exec, key, detail?, now?)`（纯函数，`needs_repair → awaiting_user`）。
服务端需要把它**落库**。

⚠️ **禁复用 `advance`**：`advanceDeliveryExecution` 是**单调**的（`failed` 步不得改回）⇒ 交回与修复都必须走**新方法**。

⇒ 在 `DeliveryExecutionService` 新增**两个**公开方法（与既有 `resume()` 同构，A1 已有先例）：

| 方法 | 语义 | 守卫 |
|---|---|---|
| `repair(input)` | 落 `repairDeliveryExecution` 的结果（state → `running`，该步 → `pending`） | `state === 'needs_repair'` |
| `handoff(input)` | 落 `handoffDeliveryExecution` 的结果（state → `awaiting_user`） | `state === 'needs_repair'` |

⭐ **零新字段**：事务事实仍写在既有 `deliveryExecution`（`data.deliveryExecution`）与既有 `detail` 字段。

### 5.2 活跃集合（S5）—— 并消除口径分叉

⚠️ **现状分叉**（本单要消除的真实缺陷）：

| 位置 | 谓词 | 含 `awaiting_user`？ |
|---|---|---|
| `apps/server/src/agent/delivery-runner.driver.ts:66` | `(state === 'running' \|\| state === 'needs_repair')` | ❌ **不含** |
| `packages/shared/src/deliveryRepair.ts:196` `isActiveDeliveryExecution` | `running \|\| needs_repair \|\| awaiting_user` | ✅ 含 |

⇒ 若只改 driver 而不改 shared，或只改 shared 而不改 driver ⇒ **交回后无人推进**（AC-C18 失效，症状是「用户点了没反应」）。

⇒ **修法（消除重复实现，不是加第二份）**：`driver.ts` 的状态谓词**改用** shared 的 `isActiveDeliveryExecution`，但**保留 driver 原有的结构校验**（`typeof exec.id === 'string' && Array.isArray(exec.steps)`）。

⚠️ **不是整段替换**：driver 的 `isActiveExecution` 除了状态谓词，还有「结构完整性」校验（防止脏数据被当成活跃事务登记）。⇒ 正确改法是**只把状态判据那一段换成 shared 的函数**，结构校验原样保留：

```ts
function isActiveExecution(raw: unknown): raw is DeliveryExecution {
    if (!raw || typeof raw !== 'object') return false
    const exec = raw as DeliveryExecution
    return (
        isActiveDeliveryExecution(exec) &&      // ⭐ 状态谓词统一到 shared（唯一口径）
        typeof exec.id === 'string' &&            // ⭐ 结构校验保留（脏数据不得进活跃集合）
        Array.isArray(exec.steps)
    )
}
```

⇒ **接线断言（AC-D8）**：driver 里**不得**出现第二份状态谓词字面量（`state === 'running' || state === 'needs_repair' || …`）⇒ 静态断言：driver 源码中不含状态字面量比较 ⇒ 否则口径会再次分叉。

### 5.3 交回后的推进（AC-C18 / AC-C9）

`awaiting_user` 事务在 tick 里：
- `decideRepair` 第 1 步 ⇒ `state !== 'needs_repair'` ⇒ **noop**（不空转、不消耗 `repair#N` 计数）⇒ **AC-C17 由 A2-1 保证**；
- 但因为它**在活跃集合**里 ⇒ 5s tick 持续访问它 ⇒ 用户选完后（前端提交答案 → 状态变化）⇒ **下一 tick 就能继续推进** ⇒ **AC-C18 / AC-C9 满足**。

⚠️ **「用户选完」的落点**：上游 §5.6 定义了 A4c「用户可选修复项」契约，但**用户点选后如何回到 `running` 未在 A2-2 范围**。⇒ **A2-2 负责「交回 + 保持活跃」；用户点选后的状态转移属 A2-3（前端提交 → 服务端接收 → 转 `running`）**。
⚠️ 风险：A2-3 未落地前，`awaiting_user` 事务会**永久停在活跃集合**⇒ 每 5s 被访问一次（空转但无副作用、无计数消耗）。⇒ 可接受（与上游 §9「交回件超时兜底」为非目标一致），但**必须在 A2-2 规格里登记为已知悬挂**。

#### 5.3.1 ⭐⭐ **A2-3 的落地（2026-12-13 实施，闭合「两个已知悬挂」）**

**「用户选完」的完整链路**（本节是 A2-3 的**跨端接线契约**，实施细节见 §12.3）：

```
画布节点 data.deliveryExecution.handoff   ← 服务端唯一写者（落库，零 migration）
        │  fail-closed 解析（shared parseRepairHandoff）
        ▼
NeoBaseNode 徽标「需你处理」 + 画布级提示条   ← 非 turn 绑定（生产取证：任务清单是 turn 绑定 ⇒ 回合外交回零感知）
        │  用户点选某个修复项（只渲染服务端可执行白名单内的选项）
        ▼
POST /agent/delivery-execution/rearm（AuthGuard + 会话归属校验）
        │  守卫：awaiting_user + 选项∈交回件 + 选项∈服务端可执行白名单 + 计划指纹一致
        ▼
rearmDeliveryExecution（shared 纯函数）⇒ 事务回 running、失败步回 pending、交回件清除
```

⚠️⚠️ **三处「必须独立入口」的纪律**（本规格 §5.7 的延伸）：

| 入口 | 触发者 | 前置状态 | 语义 |
|---|---|---|---|
| `resume`（A1） | 自动（外部原因已消除） | `needs_repair` | **零动作**续跑 |
| `repair`（A2-2） | 自动（自愈判定层） | `needs_repair` | 派发**零付费**修复动作 |
| `rearm`（A2-3） | **用户显式点击** | `awaiting_user` | 重新武装（零付费动作） |

⇒ 三个入口**不得互相复用**（任一侧改动都可能破坏另一侧的已验证行为）。

⚠️⭐ **「用户主动选择 ⇒ 计数窗口重置」是本节最关键的一条语义**（否则用户点了没反应）：
交回时事务的自愈计数**通常已达上界**（`repair#3`）⇒ 若不清零，用户点完回到 `running`，
下一次失败立刻又触发 `repair_count_exhausted` ⇒ **又交回** ⇒ 用户点了等于没点。
⇒ **定案：用户主动选择 = 一轮新的自愈授权**（自动路径的次数上界只约束「自动」重试；
用户显式点击不消耗自动预算）。付费仍然零新增（付费动作不在可执行白名单内）。

⭐ **交回件与卡片的口径分界**（两处都是「事实」，不是同一件事）：

| 面 | 内容 | 语义 |
|---|---|---|
| **交回件** `handoff.repairOptions` | 服务端声明的**全部**候选（含付费 `resubmit_generate`、降级 `degrade_content`） | 「理论上可以做什么」 |
| **卡片按钮** | ⭐ **只渲染服务端可执行白名单**（`REARM_EXECUTABLE_KINDS` = 四个零付费重试动作） | 「**现在**点了真的有结果」 |

⚠️ 两个选项当前**不出现**在卡片上（已知缺口，非疏漏）：
- `resubmit_generate`（付费）：服务端**禁新增**付费端点；且前端既有 `retryNodeGeneration`
  生成的是**新节点**，接不回计划里固定的 `clip[].nodeId` ⇒ **点了也推进不了交付**；
- `degrade_content` / `degrade_spec`（降级）：服务端**无降级执行路径**（`degradableSpec` 恒 undefined
  ⇒ 降级分支不可达）⇒ 放上去必然点了没反应。

⇒ **口径纪律**：**宁可少给一个按钮，也绝不给一个点了没反应的按钮**。

---

## 6. 成本闸与时长上界

### 6.1 成本闸（AC-C3 / AC-C6）

- 自动路径**只**派发 §3 表中 `addsPayment === false` 的动作（4 个重试动作）⇒ 新增付费恒等 0。
- `resubmit_generate`（`addsPayment: true`）由 A2-1 的 `autoEligible: false` + `decideRepair` 第 7 步的 `.filter(a => a.autoEligible)` **双重拦住** ⇒ 执行层根本拿不到它。
- ⚠️ **执行层仍要独立设一道闸**（纵深防御）：适配器遇到 `addsPayment === true` 的动作 ⇒ **抛错并交回**，绝不派发。判据：AC-C6「任何新增付费动作 ⇒ 立即交回（不执行）」。

### 6.2 ⭐ 时长上界的时间源（本单必须解决的具体缺口）

A2-1 的 `decideRepair` 需要三个时间输入：`now` / `autoElapsedMs` / `singleActionStartedAt`。前两个**没有落库位置**。

| 输入 | 来源（本单设计） |
|---|---|
| `now` | `new Date().toISOString()`（执行层现取） |
| `singleActionStartedAt` | 执行层在**派发前**取的时间戳（同一 tick 内有效）⇒ 跨 tick 不需要落库 |
| `autoElapsedMs` | ⭐ **追加在既有 `detail` 里**：`repairAt=<ISO>`（**只追加一次**，用正则判断是否已存在）⇒ `autoElapsedMs = now - 首个 repairAt` |

⚠️⚠️ **S-8：`repairAt` 目前全仓不存在（零命中）** —— `grep -rn "repairAt" packages apps` 在**含测试**的范围内**零命中**；`autoElapsedMs` 只是 `decideRepair` 的 ctx 入参（`deliveryRepair.ts:321`），**没有任何生产方**。

⇒ ⇒ **本机制是「本单要新建的」，不是「复用的」** ⇒ 必须把落点写死，否则实施时会无从下手、或各写各的：

| 项 | 结论 |
|---|---|
| **谁写** | ⭐ **A2-2 的服务端执行层**（`delivery-runner.service.ts`），**不写 shared** ⇒ 维持「零 shared 改动」承诺 |
| **怎么写** | 在调用 `repairDeliveryExecution(exec, key, now)` **之前**，把 `repairAt=<ISO>` 追加进该步 `detail`（`detail` 是自由文本，**不新增字段**） |
| **为什么不会被覆盖** | `repairDeliveryExecution` 的实现是「保留 `priorDetail` 全文，只替换 `repair#N` 那一段」（`deliveryRepair.ts:481-488`）⇒ `repairAt=` **原样保留** ✔ |
| **幂等** | 写入前用正则判断 `detail` 是否已含 `repairAt=` ⇒ **已有则不重复写**（否则每 tick 追加一次 ⇒ 时长起点被不断刷新 ⇒ 总时长上界永不触发） |
| **何时写** | **只在 ③ 判定为 `repair` 且即将 dispatch 时写**（不是预判时写、不是每次 tick 写）⇒ 否则每 5s 写一次库 |
| **跨失败保留** | ⚠️⚠️ **本行原写「`failDeliveryExecution` 会合并 detail ⇒ `repairAt=` 在二次失败后保留」—— 生产实证不成立（S-16）**：在 `advance(failed)` 的组合路径下，`advanceDeliveryExecution` **先**整体替换 step ⇒ 旧标记已被抹 ⇒ `failDeliveryExecution` 的「合并」**合了个空** ⇒ 标记不保。⇒ 保留的真正责任人是 **`advanceDeliveryExecution` 保留既有 `detail`**（见 §6.4）⇒ **本行的保证条件必须与 §6.4 一起读** |

⚠️ **AC-D5 因此需要一条「存在性」前置断言**：判据不能只断言「只含一个 `repairAt=`」（若实现压根没写 ⇒ 断言 vacuously 通过）⇒ 必须同时断言「执行过一次自动修复后，该步 detail **确实含** `repairAt=`」。

⭐ **零新字段**：`detail` 本就是自由文本（A1 的 `resume#N` 已用它存计数）⇒ `repair#N` 与 `repairAt=` **并存**，互不覆盖。

⚠️ **写入时机**：**只在真正执行自动修复时**写 `repairAt`（不是每次判定都写）⇒ 否则每 5s 一次写库。
⚠️ **`failDeliveryExecution` 合并 detail**（A2-1 的 D-R3 修复）⇒ `repairAt=` 会在二次失败后**保留** ⇒ 累计时长不丢 ✔。

### 6.3 次数上界的执行纪律（⭐ **上游规格** §12.7 的直接后果）

⚠️ **上界是「调用纪律式」**：`repairDeliveryExecution` **不自守**次数上界（守卫在 `decideRepair`）。
⇒ **本单必须把调用序写成接线断言**（而非仅靠代码评审）：

```
decideRepair(...) → 拿到 kind === 'repair' 的决策 → 才允许调 repairDeliveryExecution(...)
```

⇒ **接线断言**（本单必交）：**任何** `repairDeliveryExecution` 的调用点，其上游**必须**存在 `decideRepair` 的 `repair` 决策分支（用**结构断言**或**行为断言**：绕过判定层直接调 ⇒ 计数会突破 `REPAIR_MAX_COUNT` ⇒ 测试必须红）。

⭐ **判据形态（AC-D6）**：**行为级集成断言**——构造一个已达上界（`repair#3`）的事务 ⇒ 跑一次 tick ⇒ 断言「**零派发** + 计数**未增** + 事务**已转 `awaiting_user`**」。
⚠️ 若实现绕过判定层直接调 `repairDeliveryExecution` ⇒ 计数会突破 3 ⇒ 该断言**必须红**。

⚠️ **为什么不用「直接调函数数 5 次」的写法**：那是**测 A2-1 的行为**，不是测 A2-2 的接线 —— 它无法自动发现「A2-2 违规调用」这件事。**只有走完整 tick 的集成断言**才能在实现绕过判定层时真的转红。

### 6.4 ⭐⭐ **标记存活的守门人**（跨阶段硬约束，2026-12-12 生产取证 S-16 追加）

⚠️ **上界（次数 / 时长）的唯一持久化载体是「步的 `detail` 自由文本」**（`resume#N` / `repair#N` / `repairAt=` 共存，零新字段）。
⇒ **因此 `detail` 的存活是上界成立的前置条件** ⇒ 必须把守门人写死，否则「上界」只是看起来存在。

| # | 守门人 | 义务 | 违反后果 |
|---|---|---|---|
| 1 | **`advanceDeliveryExecution`（shared）** | **单调推进只改 `status`**；未显式传 `detail` 时**保留既有 `detail`** | 计数与起点被抹 ⇒ 上界恒不触发 ⇒ 无界重试（render 步 ⇒ **无界付费渲染**） |
| 2 | **`DeliveryExecutionService.advance()`（server）** | **失败转移先做、单调推进后做**（`fail` → `advance`）⇒ 让「标记合并」拿到**旧** detail | 合了个空 ⇒ 同上 |
| 3 | **`failDeliveryExecution`（shared）** | 「标记合并」在**新** detail 上保留旧标记 | （本函数**本身是对的**；它的输入被上游清空了） |

⭐ **本条的通用形态**：**「合并/计数类逻辑」的正确性取决于它的输入是否完好** ——
判据若只测合并函数本身（纯函数层）⇒ **必然假绿**（输入被上游清空这件事，合并函数无从知晓）。
⇒ **判据必须落在「上游调用 + 合并函数」的组合上**（本单判据即落在 `DeliveryExecutionService.advance()` → `repair()` 的组合上）。

⚠️ **禁止的写法**：⛔ 「`advance` 时把 `detail` 重写成只有失败原因」⇒ 等价于抹标记；
⛔ 「`repair()` 时重新解析 `repair#N`」⇒ 解析的是已被抹的值 ⇒ 恒为 1。

---

## 7. 进度投影契约（跨端，AC-C22 / AC-C23）

### 7.1 现状问题（真实缺陷）

`apps/server/src/agent/pi-runtime/pi-events.ts:687` 的 `deliveryExecutionTaskStatus`：

```ts
if (stepStatus === "failed") return executionState === "needs_repair" ? "needs_user" : "failed";
```

⚠️ 前端 `TaskItemStatus` 词表（`apps/web/src/components/agent/agentTaskProgress.ts:1-8`）：
`pending | running | **retrying** | done | failed | needs_user | skipped`，
且 **`TERMINAL_STATUSES = ['done','failed','needs_user','skipped']`**（同文件 `:44`）。

⇒ **一个问题**：

**`needs_repair`（系统正在自动修）被映射成 `needs_user`（终态·等你处理）** ⇒ 前端 todo 面板会把「正在自动修复」当成「已结束，等你」⇒ **用户看不到进度、以为卡死或已结束** ⇒ AC-C22 不达标 + AC-C23 不达标。

### 7.2 本单定死的跨端契约（⭐ 复用既有的 `retrying`，前端词表零改动）

| 执行事务状态 | 失败步 ⇒ 前端任务状态 | 语义 | 是否终态 |
|---|---|---|---|
| `needs_repair` | **`retrying`**（**既有值**，非新增） | 系统正在自动修复 | ❌ **非终态** |
| `awaiting_user` | `needs_user`（既有） | 已交回，等你操作 | ✅ 终态 |
| 其它 | `failed`（既有） | 终态失败 | ✅ 终态 |

⇒ **服务端**（本单 S6）：`deliveryExecutionTaskStatus` 增 `awaiting_user` 分支；`needs_repair` ⇒ **`retrying`**（**不再** `needs_user`）。
⇒ **前端**（A2-3）：**词表零改动** —— `retrying` 已在既有链路上完整可用：

| 位置 | 现状 |
|---|---|
| `agentTaskProgress.ts:1-8` | `TaskItemStatus` 词表**已含** `retrying` |
| `agentTaskProgress.ts:44` | `TERMINAL_STATUSES` **不含** `retrying` ⇒ **非终态** ✔ |
| `agentTaskProgress.ts:47-56` | `KNOWN_ITEM_STATUSES` 白名单**已含** `retrying` ✔ |
| `turnChecklistView.ts:5` | 文案 `retrying: '重试中'` ✔ |
| `AgentTaskProgressCard.vue:18` | 文案 `retrying: '重试中'` ✔ |
| `executionTraceReducer.ts:481-483` | `running|retrying` ⇒ 标签「（重试中）」✔ |
| `agentCanvasOutputs.ts:53-54` | `case 'retrying': return 'running'` ✔ |

⚠️ **`retrying` 是「已声明但从不产出」的值**（全链路核实）：
- **服务端无任何 `retrying` 产出方** —— `packages/agent/src/tools/*-provider.ts` 里的 `retrying` 只是**日志文本**（`"... retrying in ${delayMs}ms"`），不是 task status；
- **前端亦无任何地方主动 SET `retrying`** —— 只在词表（`agentTaskProgress.ts:4`）与白名单（`:50`）里**声明**，其余全是**消费**分支。

⇒ 该值**有完整的消费链、无任何生产者** ⇒ 正好由本单补上 ⇒ **无生产者冲突、无语义混淆、不与任何既有场景抢用**。

⭐ **额外收益（范围缩减）**：
1. **AC-C23 由本单单端满足**（服务端产出 `retrying`，前端已有消费链）⇒ A2-3 剩下的只是「**修复项卡片**（交回选项 UI）」，**进度展示部分已被 `retrying` 覆盖**。
2. **部署顺序不再是硬约束** —— 前端白名单已含 `retrying`，且 `KNOWN_ITEM_STATUSES` 的注释明确「未知值按 `pending` 渲染」⇒ **即使 A2-2 先上，也不会丢项或误判完成**（`pending` 非终态）⇒ 无「前端不认识新状态」的窗口。
   ⚠️ 用户已拍板「A2-2 与 A2-3 同一次部署」⇒ 本单**保留该推荐**（一次发版更省事），但**该约束已不再具有风险含义**。

---

## 8. 验收判据（A2-2 部分）

| # | 判据 | 验证方式 | 对应上游 |
|---|---|---|---|
| AC-D1 | A1 resume 命中时**不**走自愈路径（零动作续跑优先） | 单测（构造 A1 可判定场景，断言无 repair 动作） | §2.2 |
| AC-D2 | A1 不适用时才进入自愈判定 | 单测（失败步 = render ⇒ 触发 A2） | §2.2 |
| AC-D3 | `prepare` 重置草稿后 `reentryReady.reset_draft_status === true`（正向证据） | 单测（断言重置调用发生 + 证据为 true） | §2.5 |
| AC-D4 | **重置未完成 ⇒ 不派发 retry_render**（前置未达成 ⇒ 本 tick 不进 decide） | 单测（重置失败 ⇒ 零 repair 动作派发） | AC-C15 |
| AC-D5 | `repairAt=` 只写一次；累计时长跨失败保留；⚠️ **并断言其存在**（S-8：执行过一次自动修复后该步 detail **确实含** `repairAt=` ⇒ 否则断言 vacuously 通过） | 单测（多轮后 detail 恰含 1 个 `repairAt=`；且未执行修复时**不含**） | §6.2 |
| AC-D6 | ⭐ **接线断言（行为级）**：一个**已达次数上界**的事务（`repair#3` 已写入）⇒ tick 后**不得派发任何动作**、计数**不得**增加、事务**必须**转 `awaiting_user`（交回）。⚠️ 若实现绕过 `decideRepair` 直接调 `repairDeliveryExecution` ⇒ 计数突破 3 ⇒ **必须红** | 单测（集成：构造上界事务 → 跑 tick → 断言零派发 + 已交回） | AC-C4 / §6.3 |
| AC-D7 | 适配器拒绝付费动作（抛错 ⇒ 交回，**不派发**） | 单测（隔离用例 + 变异自检） | AC-C3 / AC-C6 |
| AC-D8 | 交回后事务 `awaiting_user` **在活跃集合**（driver 与 shared 口径一致） | 单测 + **接线断言**（driver 不得自建谓词） | AC-C18 |
| AC-D9 | `awaiting_user` 态 tick **不派发任何动作**、**不**消耗 `repair#N` | 单测（计数不增 + 无 dispatch） | AC-C17 |
| AC-D10 | 进度投影：`needs_repair` ⇒ **`retrying`**（既有值、**非** terminal）、`awaiting_user` ⇒ `needs_user`；**不得**把 `needs_repair` 映射成 `needs_user` | 单测（逐值断言） | AC-C22 / AC-C23 |
| AC-D11 | 交回件 `repairOptions` 非空且每项带代价标注（**沿用 A2-1**）；⚠️ **并断言它「落库后仍在」**（S-14：交回件必须挂在事务上持久化 ⇒ 前端刷新后修复卡片不消失） | 单测（结构断言 + 落库断言 + 修复后清除断言） | AC-C8 |
| AC-D12 | 自动路径**零新增付费**：积分余额前后相等、`GenerationRecord` 条数不增 | 单测 + 真机取证 | AC-C1 |
| ⭐ **AC-D13** | **`prepare` 失败必须消耗一次重试计数**（S-6）：连续 N 次 `prepare` 失败 ⇒ `repair#N` 计数 = N；达 `REPAIR_MAX_COUNT` 后**必须停止重试并交回**（`repair_count_exhausted`）⇒ ⛔ **禁止无限循环** | 单测（连续 5 次 prepare 失败 ⇒ 计数为 3 且事务转 `awaiting_user`，**不得**出现第 4 次尝试） | 上游 AC-C4 / §6.3 |
| ⭐ **AC-D14** | **计数绝不突破 `REPAIR_MAX_COUNT`**（S-7）：已达上界（`repair#3`）的事务 ⇒ tick 后计数**仍为 3**（不得变 4）、**零 prepare 调用**（草稿状态/epoch 不得变） | 单测（构造上界事务 → 跑 tick → 断言计数 == 3 且 prepare 调用数 == 0） | 上游 AC-C4 |
| ⭐ **AC-D15** | **`RepairContext` 16 字段的产出方逐条落地**（S-9）：尤其 `stepInFlight` **恒 false**、`degradableSpec` **恒 undefined**、`policy` 缺省 `'auto_then_ask'`、`currentPlanDigest` 用**既有** `deliveryPlanDigest` | 单测（逐字段断言 ctx 取值）+ **静态断言**（执行层不得自建 `stepInFlight` 口径） | §2.6 |
| ⭐ **AC-D16** | **D-2 选项在有素材时确实出现**（S-10）：画布存在**其它** `completed` 生成节点 ⇒ 交回件 `repairOptions` 含 `degrade_content`；无素材 ⇒ 不含 | 单测（两场景各一） | §2.7 / AC-C8 |
| ⭐⭐ **AC-D17** | **A2 的适用域**（S-13）：失败步 = `generate`（唯一候选动作付费 ⇒ 无 autoEligible 动作）⇒ A2 **不修复**、**不交回**（事务留 `needs_repair`）⇒ ⛔ **A1 的复活路径不被关闭** | 单测（断言零 repair + 零 handoff + 状态仍 `needs_repair`）+ **接线断言**（域门判据来自 shared 的 `repairActionsForStep`，不硬编码步名） | §2.2.1 / AC-C17 |

> **变异自检最低集合**（本单新增，沿用上游纪律「变异必须按预期转红」）：
> 1. 去掉适配器的付费闸 ⇒ AC-D7 必须转红；
> 2. 去掉 `prepare` 的重置 ⇒ AC-D3 必须转红；
> 3. 让 `prepare` 在重置失败后仍放行 ⇒ AC-D4 必须转红；
> 4. 去掉 `repairAt` 的「只写一次」⇒ AC-D5 必须转红；
> 5. 去掉活跃集合里的 `awaiting_user` ⇒ AC-D8 必须转红；
> 6. 把 `needs_repair` 投影回 `needs_user` ⇒ AC-D10 必须转红；
> 7. ⭐ 去掉 `prepare` 失败时的「计数 +1」⇒ AC-D13 必须转红（断言「计数恒为 0 ⇒ 无限重试」）；
> 8. ⭐ 去掉「预判」段（直接 prepare 后判定）⇒ AC-D14 必须转红（计数会变 4 ⇒ **上界被突破**）；
> 9. ⭐ 把 `fallbackMaterialAvailable` 恒传 `false` ⇒ AC-D16 必须转红（**D-2 选项永不出现在交回卡片** ⇒ 拍板落不了地）。
>
> ⭐ **变异自检第 10 项**：把 `stepInFlight` 改成「从 detail 解析」等**自造口径** ⇒ AC-D15 的**静态断言**必须转红（执行层不得出现第二份单飞口径）。
> ⭐ **变异自检第 11 项**（实施期新增）：去掉 **S-13 的域门** ⇒ AC-D17 必须转红（`generate` 步会被交回 ⇒ A1 复活路径被永久关闭）。
> ⭐ **变异自检第 12 项**（实施期新增）：把 `ensureRepairAt` 的**幂等守卫**去掉 ⇒ AC-D5 必须转红（`repairAt=` 被反复刷新 ⇒ 总时长起点重置 ⇒ 总时长上界永不触发）。
> ⚠️⚠️ **第 12 项的由来（实施期踩坑）**：第一版实现把「`repairAt=` 幂等」写在**服务层私有函数**里 ⇒ 测试替身**重写了一份** ⇒ 变异后**测试仍全绿** ⇒ **判据假绿**。
> ⇒ 修法：把该规则下沉为 shared 的**纯函数** `ensureRepairAt()` ⇒ 生产与替身**共用同一份** ⇒ 变异必红。
> ⭐⭐ **方法论（新增）**：**替身里重写生产逻辑 ⇒ 判据必然假绿** —— 替身与生产会漂移，变异打不到真身。
> ⇒ 凡「替身必须忠实实现」的逻辑，**要么下沉到 shared 共用**，要么**替身直接调生产函数**。

---

## 9. 风险与回归面

| 风险 | 对策 |
|---|---|
| ~~**R-1 自动修复撞上用户确认门**~~ | ⛔ **已消解（S-5）**：初稿把「草稿停在 `pending_confirm`」当成 A2 特有风险 ⇒ 实为**既有 A4b 的正常中间态**（`decideRunnerStep` 本就两 tick 推进）⇒ 用户在既有流程里本就看得见该中间态 ⇒ **不构成新增语义错误** ⇒ 撤销「同 tick 连续」红线，改为「prepare 只重置、`render` 由既有链路下一 tick 派发」 |
| **R-2 绕过判定层调 `repairDeliveryExecution`** ⇒ 上界失效 ⇒ 无限自愈 | 接线断言 AC-D6（§6.3） |
| **R-3 prepare 每 tick 重置草稿** ⇒ epoch 无限增长 / 用户确认被反复作废 | prepare **先读草稿状态再决定**（§2.5 表）：只有 `'failed'` 才重置；已是 `pending_confirm` + 正确 `proposalKind` ⇒ 不重置（证据直接给 `true`） |
| **R-4 交回后永久悬挂**（A2-3 未落地时 `awaiting_user` 常驻活跃集合，每 5s 被访问） | 已知悬挂，**登记在案**（§5.3）；空转但零副作用、零计数消耗 |
| **R-5 前端不认识新状态值** ⇒ todo 面板丢项 | ⚠️ **已消解**：复用既有 `retrying`（前端词表/白名单/渲染分支**均已含**）⇒ 无新值可不认识；且白名单注释明确「未知值按 `pending` 渲染」⇒ 即使有未知值也不丢项 |
| **R-6 自动路径误触 generate 步** ⇒ 烧钱 | 适配器付费闸 + A2-1 的 `autoEligible` 双重拦截（AC-D7 / AC-C3） |
| **R-7 两处活跃集合口径继续分叉** | driver **改用** shared 的 `isActiveDeliveryExecution`（§5.2） |
| ⭐⭐ **R-8 `prepare` 失败 ⇒ 无限重试 + 三重上界全部失效**（S-6 派生） | `prepare` **自控失败路径**：失败 ⇒ `repairDeliveryExecution`（计数 +1）→ `failDeliveryExecution`（步 failed / 保留计数）⇒ 至多 3 次 ⇒ 达上界交回。**禁止**落进既有 `dispatch` 的 `advance failed`（计数不增 ⇒ 无限循环）。判据 **AC-D13** + 变异自检第 7 项 |
| ⭐ **R-9 计数突破上界**（S-7 派生）：prepare 在 decide 之前 ⇒ 计数已满时 prepare 仍跑一次 ⇒ 失败后计数变 4 | **两段 decide**：先「不带证据」预判 `decideRepair` ⇒ 上界类 reason 直接交回（**不执行 prepare**）⇒ 计数恒 ≤ 3。判据 **AC-D14** + 变异自检第 8 项 |
| ⭐ **R-10 `stepInFlight` 恒 false 的前提是「单容器单进程」**（S-9） | 三重保险：①driver 进程级单飞（`driver.ts:142-144`）②当前单容器单进程 ③即使并发也**不破上界**（两 tick 同读旧 exec ⇒ 计数同为 N+1；`state='running'` ⇒ 下 tick `noop`；`renderQueued` 防重）。⚠️ 若将来**多实例部署** ⇒ 第 ① 条失效（但 ②③ 仍成立）⇒ 本单登记在案 |
| ⭐⭐⭐ **R-11 交回 `generate` 步 ⇒ A1 的复活路径被永久关闭**（S-13 派生，**本单最高危**） | 交回 = `needs_repair → awaiting_user`，而 `decideRunnerResume` **只认 `needs_repair`** ⇒ 交回后 A1 永不触发 ⇒ 用户手动重试成功（全部 clip completed）后事务**永远停在 `awaiting_user`** ⇒ 交付**永远不完成** ⇒ **A1（生产已验证）被静默杀死**（症状：用户点了没反应）。**对策**：A2 只接管「该步存在 `autoEligible` 动作」的步（§2.2.1）⇒ `generate` 步**不交回**（事务留 `needs_repair`，与 A4b-2 现状一致 ⇒ 零回归）。判据 **AC-D17** + 变异自检第 11 项 |
| ⭐ **R-12 交回件只活在内存里 ⇒ 刷新后修复卡片消失**（S-14 派生） | 交回件挂 `DeliveryExecution.handoff`（画布 JSON ⇒ 零 migration）⇒ 前端单一读取点 `node.data.deliveryExecution.handoff`；修复后**必须清除**（否则与「正在自动修复」并存 ⇒ 两个真相源）。判据 **AC-D11**（含落库断言 + 清除断言） |
| **回归面** | 触碰 `delivery-runner.service.ts` / `delivery-runner.driver.ts` / `delivery-execution.service.ts` / `pi-events.ts`；⚠️ **实测须改 `packages/shared`**：`deliveryRepair.ts`（补包出口 + `ensureRepairAt` 纯函数 + `repairDeliveryExecution` 清交回件）、`deliveryExecution.ts`（`DeliveryExecution.handoff` 字段 + `failDeliveryExecution` 保留 `repairAt=`）⇒ **「零 shared 改动」承诺不成立**（S-12 / S-14） |
| **部署路径** | 本单改 `apps/server/**` ⇒ **命中 `deploy.yml` paths** ⇒ 触发一次冷构建部署；**不改 `package.json`**（避免额外触发） |

---

## 10. 实施计划（本单内部分步）

| 步 | 内容 | 门禁 |
|---|---|---|
| **A2-2-1** | 执行层接线：**三段执行序**（预判 `decideRepair` → `prepare` → 判定 `decideRepair`）+ 适配器 + `repair()` 落库 + `repairAt=` 写入 + **ctx 16 字段产出**（S-7 / S-8 / S-9 / S-10） | server 单测（AC-D1~D7 / D13~D16） |
| **A2-2-2** | 交回迁移 + 活跃集合统一 | server 单测（AC-D8~D9） |
| **A2-2-3** | 进度投影契约（服务端侧） | server 单测（AC-D10） |
| **A2-2-4** | 全量回归 + 变异自检（**8 项**） | 全量 server 测试通过 + 变异按预期转红 |
| **A2-2-5** | 与 A2-3 **同一次部署**（前端**词表零改动**；A2-3 只补「修复项卡片」UI） | 全量 web 测试通过 + 生产取证 |

⚠️ **A2-2-5 的前置**：A2-3 的前端工作必须与本单**同分支或同 PR**（否则无法同一次部署）⇒ 建议**同 PR**。

---

## 11. 拍板结果（2026-12-12，本轮）

| # | 问题 | 结论 | 状态 |
|---|---|---|---|
| 1 | D-1 规格降级的「可降什么」由谁决定？ | **自动路径不做降级**；D-1 只作为交回卡片的显式选项 | ✅ 已拍板（**覆盖上游 D-e**） |
| 2 | 「重置草稿状态」的服务端原语怎么补？ | 用户初选「新增服务端重置能力」⇒ ⚠️ **回代码核实后改为「零新增，复用既有 `render_propose`」**（§2.4） | ✅ **已确认**（2026-12-12：以**顶尖产品经理视角**复核后确认选「零新增复用」—— 三个候选口径对**用户可感知行为完全相同**（B 是 A 的一层包装，底层仍是 `request_render`）⇒ 行为零变化、契约 +1 ⇒ 收益成本比为负；B 唯一优势「准确失败标签」已被 A 的 `prepare_failed:` 内置 ⇒ **选 A**） |
| 3 | AC-C22/C23 怎么排？ | **A2-2 与 A2-3 同一次部署**（跨端契约本单定死） | ✅ 已拍板 |
| 4 | A1 resume vs A2 repair 优先级 | **A1 先、A2 后**（§2.2，本单论证：更便宜零付费 + 更确定，重叠区唯一且 A1 优先命中） | ✅ **已确认**（2026-12-12：用户拍板「A1 先、A2 后」） |
| 5 | ⭐ **A2 的适用域**（实施期新增，见 S-13） | **只接管「该步存在 autoEligible 动作」的步**（timeline / trim / render）⇒ `generate` 步**留在 A1 域**、**不交回** | ✅ **实施期定案**（依据：交回会**永久关闭 A1 的复活路径** ⇒ 交付永远不完成） |
| 6 | ⭐⭐ **A2-3 的可见性通道**（2026-12-13） | ⭐ **生产取证推翻了原推荐项**（原推荐「服务端补 SSE 投影」**不成立**）⇒ 定案：**复用既有 SSE `task_list` 帧作为「画布数据变了」的信号**（`deliveryExecutionTaskEvents` 投影，失败步状态 `needs_user`）⇒ **服务端零新增通道**；前端据此**局部**刷新 `deliveryExecution` 字段（不整页重拉画布） | ✅ **已实施**（2026-12-13）。⚠️ 取证推翻项：探针实测 `task_list` 帧**确实到达浏览器**（89 次轮询帧数 0→8）⇒ 原「服务端补投影」方案多余 |
| 7 | ⭐⭐ **A2-3 的卡片落点**（2026-12-13） | **画布侧、且非 turn 绑定**：`NeoBaseNode` 徽标（节点公共外壳 ⇒ 一处覆盖全部节点类型）+ **画布级提示条**（节点可能在视口外）+ **页面级浮层卡片**（节点内联会被固定尺寸裁掉） | ✅ **已实施**（2026-12-13）。⚠️ 取证推翻项：任务清单卡片（`AgentTaskProgressCard`）**已被移除**（两处测试断言「不得复生」）⇒ 对话侧是 turn 绑定 ⇒ 回合外交回**完全不可见** |
| 8 | ⭐⭐ **付费选项（重试生成）的兑现口径**（2026-12-13） | ⭐ **放回 A1 域的方案在当前架构下也兑现不了** ⇒ 定案：**服务端禁新增付费端点**（自动路径新增付费恒等 0 + §5.7 隔离纪律），且前端既有 `retryNodeGeneration` 生成的是**新节点**、接不回计划里固定的 `clip[].nodeId` ⇒ **卡片不提供该选项**（服务端白名单显式拒绝，不静默） | ✅ **已实施**（2026-12-13）。⚠️ 已知缺口登记：素材级重生成需要「clip 替换」通路 ⇒ **独立立项**，不在 A2-3 范围 |
| 9 | ⭐ **D-2 降级是否进卡片**（2026-12-13） | ⭐ **不进**：服务端**无降级执行路径**（`degradableSpec` 恒 undefined ⇒ 降级分支不可达）⇒ 放上去必然是「点了没反应」⇒ 等降级执行落地后再上 | ✅ **已实施**（2026-12-13）。交回件仍**声明**该候选（事实完整），但**卡片不渲染**（口径见 §5.3.1） |

---

## 12. 实施记录

### 12.1 立项后的对抗性自审（抓到的 10 处规格自身缺陷，已修）

规格初稿写完后做了**五轮**对抗性自审（把自己当评审人），抓到 **10 处「规格自己写错」**的地方 —— 这类缺陷比代码缺陷更危险（判据写歪 ⇒ 测试照歪判据写 ⇒ 假绿）：

| # | 缺陷 | 后果 | 修法 |
|---|---|---|---|
| **S-1** | AC-D6 原写「连续 5 次绕过判定层直接调 `repairDeliveryExecution` ⇒ 计数为 5 ⇒ 红灯」 | ⚠️ 那是**测 A2-1 的行为**，不是测 A2-2 的**接线** ⇒ **无法自动发现 A2-2 违规调用** ⇒ 判据形同虚设 | 改为**行为级集成断言**：构造已达上界（`repair#3`）的事务 ⇒ 跑 tick ⇒ 断言零派发 + 计数未增 + 事务已转 `awaiting_user` ⇒ 实现绕过判定层时**真的转红** |
| **S-2** | §5.2 原写「driver 改用 shared 的 `isActiveDeliveryExecution`」 | ⚠️ 照字面**整段替换** ⇒ 会丢掉 driver 原有的结构校验（`typeof exec.id === 'string' && Array.isArray(exec.steps)`）⇒ **脏数据会被登记进活跃集合** | 明确「**只替换状态谓词那一段**，结构校验原样保留」，并给出改写后代码；AC-D8 补**静态接线断言**（driver 源码不得出现第二份状态字面量比较） |
| **S-3** | §2.5 / R-3 原写「prepare 只在草稿处于失败终态时触发」 | ⚠️ 措辞把「触发重置」与「产出证据」混为一谈 ⇒ 实施时可能写成「每 tick 无条件重置」⇒ `proposalEpoch` 无限增长 + 用户确认被反复作废 | 给出**四行状态表**（`'failed'` 重置 / `'pending_confirm'`+正确 kind 不重置但证据为 true / `'generating'` 不重置证据 false / 其它 不重置证据 false） |
| **S-4** | §7 原写「前端 `TaskItemStatus` **没有**『自动修复中』⇒ 需新增 `repairing`」 | ⚠️ **等价物检索不彻底**：前端**早就有** `retrying`（词表 + 白名单 + `turnChecklistView` 文案「重试中」+ `executionTraceReducer` 标签「（重试中）」+ `agentCanvasOutputs` 分支），且**服务端无任何产出方**（provider 里的 `retrying` 只是日志文本）⇒ 让前端加一个**重复状态值**；并据此得出「部署顺序是硬约束」的**错误结论** | 改为**复用既有 `retrying`** ⇒ **前端词表零改动**；AC-D10 改为断言 `retrying`；**部署顺序约束消解**（白名单已含 `retrying`，且注释明确「未知值按 `pending` 渲染」⇒ 不会丢项/误判完成）；A2-3 范围缩减为「修复项卡片」 |
| **S-5** | §2.4 写「`render_propose` 是『请用户确认渲染』的门 ⇒ 自动路径**不能**停在 propose ⇒ 必须**同一 tick 内连续** `edit(request_render)` → `timelines.render()`」 | ⚠️ **把既有行为误判为新风险**：回代码核实发现**既有 A4b 链路本来就是两 tick 推进**（`decideRunnerStep` 的 `case 'render'`：草稿不对 ⇒ 派发 `render_propose`；**下一 tick** 草稿就绪 ⇒ 派发 `render`）⇒ 中间那一 tick 草稿停在 `pending_confirm` **是既有链路的正常中间态**，用户在既有 A4b 里本来就看得见 ⇒ **不构成 A2 特有的语义错误**。且该红线会逼实施者**压缩既有拍序**（把两个 tick 压成一个）⇒ 改的是既有语义，风险高于收益 | 撤销「同 tick 连续」红线：prepare 只负责**重置到就绪态**，`render` 动作**不由 A2-2 派发** ⇒ 下一 tick 由既有 `decideRunnerStep` 派发 ⇒ **A2-2 零新增渲染推进逻辑** |
| ⭐⭐ **S-6** | §2.5 写「prepare 重置失败 ⇒ **直接交回（不消耗重试计数）**」 | ⚠️⚠️ **会导致无限循环 + 三重上界全部失效**：既有 `dispatch` 的 `render_propose` 失败分支是 `advance({key:'render',status:'failed'})` ⇒ `failDeliveryExecution` 末尾 `state:'needs_repair'`（`deliveryExecution.ts:180`）⇒ 事务回 `needs_repair`，而 **`repair#N` 计数不增**（`repairDeliveryExecution` 从未被调用）⇒ 下一 tick 再次 prepare、再次失败 ⇒ **无限重试**；且 `repair_count_exhausted` 上界**永远不触发**（计数恒为 0）⇒ 与上游 §12.7 同源的**第 5 种形态**：实现没错、但**防线落在调用方** | 改为：**prepare 自己调 `timelines.edit`（同 service、同 ops，成功语义与既有 `render_propose` 一致）但失败处理自控** ⇒ 失败时 `repairDeliveryExecution`（计数 +1）→ `failDeliveryExecution`（步 failed / `state=needs_repair` / 保留计数）⇒ 至多 3 次 ⇒ 达上界后交回。**新增 AC-D13** + **变异自检第 7 项**；同时修订 **AC-D4**（旧措辞「不消耗计数」与上界语义冲突） |
| ⭐⭐ **S-7** | §2.5 执行序写成「**prepare → decide**」两段 | ⚠️ **会让计数突破上界**：上界检查在 `decideRepair` **第 5 步**，而 prepare 在 decide **之前** ⇒ 计数已达 3 时 prepare **仍会执行一次** ⇒ 若再失败 ⇒ 计数变 **4 > 3** ⇒ **上界被突破**（AC-D13 断言「计数为 3」会红）。根因是**收口点太晚** | 改为**三段「预判 → prepare → 判定」**：预判用**不带证据**的 `decideRepair`，按 `handoff.reason` 分类 —— 上界类（`repair_count_exhausted` / `repair_time_exhausted` / `single_action_timeout`）与策略类（`policy_ask_only`）**直接交回、不执行 prepare**；只有 `no_auto_action_available`（唯一「缺证据」类）才进 prepare。⭐ **零第二份口径**（预判与判定都调同一个纯函数、读同一批常量）。新增 **AC-D14** + **变异自检第 8 项** + **风险 R-9** |
| ⭐ **S-8** | §6.2 写「时长上界时间源 = `detail` 追加 `repairAt=<ISO>`」 | ⚠️ **判据测不到它声称要测的东西**：全仓 `grep -rn "repairAt" packages apps`（**含测试**）**零命中** ⇒ 该机制**根本不存在**；`autoElapsedMs` 只是 `decideRepair` 的 ctx 入参（`deliveryRepair.ts:321`），**无任何生产方** ⇒ 若实施者照判据写测试，AC-D5 会 **vacuously 通过**（断言「只含一个 `repairAt=`」在「一个都没有」时也成立） | 明确落点：**由 A2-2 服务端执行层写**（**不写 shared** ⇒ 维持「零 shared 改动」）⇒ 写入点 = 调 `repairDeliveryExecution` **之前**追加进该步 `detail`（`repairDeliveryExecution` 只替换 `repair#N`、保留全文 ⇒ `repairAt=` 不被覆盖）；**幂等**（已有则不重复写）；**只在 ③ 判定为 `repair` 时写**（预判不写）；AC-D5 补「存在性」断言（未执行修复时**不含**、执行过后**恰含 1 个**） |
| ⭐⭐ **S-9** | 全文**未写明 `RepairContext` 任一字段的产出方**（初稿只提到 `reentryReady` / `renderQueued` / `draftNodeId` 三项，而 `RepairContext` 实有 **16 字段**） | ⚠️ **实施可行性缺口**：实施者必须自己猜 `stepInFlight` / `fallbackMaterialAvailable` / `errorCode` / `autoTried` 的来源 ⇒ 极可能**自造口径** ⇒ 判据失效。⚠️ 最危险是 `stepInFlight`（§4 单飞锁的**唯一输入**）⇒ 拿不到可靠来源就**恒传 false** ⇒ 防线形同虚设 | 新增 **§2.6 ctx 字段产出表**（16 字段逐条写死：产出方 / 取值口径 / 既有 or 新增）。其中 `stepInFlight` **恒 false**，并给出**三重保险**论证（driver 进程级单飞 `driver.ts:142-144` + 单容器单进程 + 即使并发也不破上界：两 tick 同读旧 exec ⇒ 计数同为 N+1；`state='running'` ⇒ 下 tick `noop`；`renderQueued` 防重）。⚠️ 同时**登记 R-10**（多实例部署时第 1 条保险失效，但 ②③ 仍成立）。新增 **AC-D15** |
| ⭐⭐ **S-10** | §2.3 拍板「D-2 内容降级**不自动**，进交回卡片由用户点选」，但**没写 `fallbackMaterialAvailable` 怎么产出** | ⚠️ **拍板落不了地**：`buildRepairOptions` 里 `degrade_content` **仅在 `fallbackMaterialAvailable === true` 时才加入交回选项**（`deliveryRepair.ts:287-292`）⇒ 若恒 `false` ⇒ **D-2 选项永不出现** ⇒ 用户在交回卡片里**选不到**「用已有素材替代」⇒ **功能缺失**（不是体验问题） | 新增 **§2.7** 写死产出方：**画布上存在其它 `completed` 生成节点且不属于本事务涉及的 clip**（「其它」= 排除 `plan.clips[].nodeId` 全覆盖；「素材」= 生成类节点且 `data.status === 'completed'`，与 A1 `allClipsCompleted` 同口径）；⛔ **不**要求素材时长/内容是否匹配该缺口（内容语义本单不做）⇒ 卡片只承诺「有素材可选」，选哪个由用户在 A2-3 点。落点**零新增**（执行层本就持有画布快照）。新增 **AC-D16** + **变异自检第 9 项** |

### 12.1.1 ⭐ 实施期新增的 4 处自审（实施时抓到的规格缺口）

> ⭐ 这 4 处**不是**「代码写错了」，而是**规格自己漏了/写错了** ⇒ 同 S-1~S-10 的性质：
> 判据/契约有缺口 ⇒ 实施者会各自发挥 ⇒ 缺陷在实施后才暴露。

| # | 缺陷 | 后果 | 修法 |
|---|---|---|---|
| ⭐⭐ **S-11** | §3 写「需要一个**显式适配表**（`RepairActionKind` → `RunnerAction`）」，并把它列为实施项 | ⚠️ **凭空多出一层**：回代码核实发现**既有 `decideRunnerStep` 已完整覆盖 A2-1 的全部四个修复动作**（`retry_render` / `retry_export_writeback` / `retry_timeline_create` / `retry_trim`）⇒ 适配器是**重复造轮子** | 改为：**A2-2 只需「把失败步重置为 `pending` + 事务回 `running`」** ⇒ 下一 tick 由既有链路正常推进 ⇒ **零适配器、零新动作、零第二套推进逻辑**。§3 保留原表作为「为什么不需要适配器」的论证依据 |
| ⭐⭐ **S-12** | 全文承诺「**零 shared 改动**」（§3 尾 + §9 回归面 + §6 多处） | ⚠️⚠️ **集成直接失败**：A2-1 的 `packages/shared/src/deliveryRepair.ts` **从未被 `index.ts` 导出** ⇒ 服务端 `import { decideRepair } from '@lnkpi/shared'` 报 **`decideRepair is not a function`** ⇒ 而 A2-1 的单测**直接 import 源文件** ⇒ **本地测试全绿而集成不可用** | 补 `export * from './deliveryRepair'` ⇒ **「零 shared 改动」承诺不成立**（记为 §12.2 的返工项）。⭐ 方法论：**「本地测试绿」不等于「集成可用」** —— 纯函数层必须**从包出口**被消费，否则单测永远测不到「出口漏了」这一类缺陷 |
| ⭐⭐ **S-13** | §2.2 只说「A1 不适用 ⇒ 走 A2」，**没说 A2 什么时候**可以接管 `generate` 步 | ⚠️⚠️⚠️ **会杀死 A1**：交回 = `needs_repair → awaiting_user`，而 `decideRunnerResume` **只认 `needs_repair`** ⇒ 交回后 A1 永不触发 ⇒ 用户手动重试成功后事务**永远停在 `awaiting_user`** ⇒ 交付**永远不完成** ⇒ **A1（生产已验证）被静默杀死**（症状：用户点了没反应，极难排查）。根因：**「A1 不适用」是「此刻」的判定，不是「永远」的判定**（A1 的适用性依赖**未来的**画布事实） | 新增 **§2.2.1「A2 的适用域」**：A2 只接管「该步存在 `autoEligible` 动作」的步（timeline / trim / render）⇒ `generate` 步**留在 A1 域、不交回**（与 A4b-2 现状一致 ⇒ 零回归）。判据来自 shared 的 `repairActionsForStep()`（**同一份动作清单**）⇒ 不硬编码步名。新增 **AC-D17** + **R-11** + **变异自检第 11 项** |
| ⭐ **S-14** | §5.1 只定义了交回的**状态迁移**（`handoffDeliveryExecution` 落库），**没说结构化交回件（`repairOptions` / `autoTried`）落到哪**；而 AC-D11 却要求「**落库后仍在**」 | ⚠️ **判据与规格自相矛盾**：交回件不落库 ⇒ 前端（A2-3）刷新后**修复卡片消失** ⇒ 「用户选完没人推进」（AC-C18 失效） | 交回件挂 **`DeliveryExecution.handoff`**（画布 JSON ⇒ 零 migration、零新接口）⇒ 前端单一读取点 `node.data.deliveryExecution.handoff`；修复后**必须清除**（否则与「正在自动修复」并存 ⇒ 两个真相源）。新增 **R-12** + AC-D11 补落库断言与清除断言 |

⭐ **方法论**：规格自审要专门盯「判据是否真能测到它声称要测的东西」——
S-1 就是一个**判据测不到目标**的典型（测的是被测单元，不是接线）。
⭐ S-4 补一条：**说「X 不存在」之前，必须把等价物检索做到底** ——
本轮前三个收获都来自「找到了可复用的既有能力」，S-4 是**漏查了一个已存在但语义不明显的状态值**
（`retrying` 在词表里，但因「服务端没有产出方」而没引起注意）⇒
**「没有生产者」不等于「没有消费者」，更不等于「不存在」**。
⭐ 与上游 §12.7 同源：**跨阶段的东西必须写进接线断言**，不能靠「实现者记得」。
⭐⭐ **S-6 补一条更狠的**：**「失败路径」与「成功路径」必须分开审视** ——
S-6 里 prepare 的**成功**语义与既有 `render_propose` 完全一致（可以放心复用），
但**失败**语义若落进既有分支就会形成无限循环 ⇒
**复用既有能力时，必须逐条问「失败时会发生什么、谁来计数、谁负责收口」**。
⭐ **S-7**：**收口点必须早于消耗点** —— 上界检查在判定层、消耗在执行层 ⇒ 判定层若在消耗之后，边界值会被突破 ⇒
**要么把收口提前（预判），要么让消耗由判定层裁决（两段 decide）**。
⭐ **S-8**：**判据要断言「存在」，不只断言「不重复」** —— 「只含一个 X」在「一个都没有」时 **vacuously 通过**
⇒ 必须配一条「执行过后确实含 X」的**存在性**断言。
⭐ **S-9**：**跨模块接口必须逐字段写死产出方** —— 只写「用了 `decideRepair(ctx)`」等于没写；
实施者会自造口径 ⇒ 尤其**防线类字段**（`stepInFlight`）自造 ⇒ 防线形同虚设。
⭐ **S-10**：**拍板结论要验「它真的能落地」** —— 「D-2 进交回卡片由用户点选」这条，
若卡片选项受某个布尔闸控制而该闸恒 false ⇒ 拍板**等于没做** ⇒ 拍板后必须回查「选项的实际生成条件」。
⭐ **S-5 补一条**：**给既有行为贴「红线」之前，先确认那是不是既有行为** ——
本轮差点把「A4b 的两 tick 推进」当成「A2 的语义错误」⇒ 差点改坏既有语义。

### 12.1.2 ⭐⭐⭐ 生产取证抓到的 P0 缺陷（2026-12-12，CDP 真机）

> ⚠️ **这不是「规格写错」，是「规格写的防线在生产形态下根本没生效」** ——
> 本节两处缺口是**代码缺陷**，但**根因都是规格没把守门人写死**（同 S-6/S-7 的性质）。

#### (1) S-15：交回件选项与失败步不对齐（勘察期发现，**零测试覆盖**）

`buildRepairOptions(stepKey, …)` 对**所有**非 `generate` 步都返回 `retry_render` + `resubmit_generate`，
而 `repairActionsForStep(stepKey)` 才是按步的正确候选集（timeline ⇒ `retry_timeline_create` / `retry_export_writeback`；trim ⇒ `retry_trim`；render ⇒ `retry_render`）。

⇒ **timeline 步失败却给用户「重试渲染」** ⇒ 交回件的选项与可执行动作**系统性错配**。

⚠️ 该函数在 A2-1 时**零测试覆盖**（既有 `deliveryRepair.test.ts` 未断言它的输出形状）⇒ 缺陷静默存活到 A2-3 落地前。

⇒ **修法**：`buildRepairOptions` 改为**直接消费 `repairActionsForStep`**（同一份动作清单 ⇒ 零第二份口径），
并保留「付费项恒在末尾 + 标注 `addsPayment`」的既有语义。
⇒ 新增 `packages/shared/src/deliveryRepairOptions.test.ts`（逐步断言选项集合）。

#### (2) ⭐⭐⭐ S-16：**自愈计数标记被单调推进抹掉 ⇒ 三重上界全部失效**（P0）

**生产实证**（`scripts/prod-delivery-repair-probe.mjs` 真机取证，2026-12-12）：

| 观测项 | 实测值 | 期望值 | 结论 |
|---|---|---|---|
| 3 分钟内状态翻转次数 | **20+ 轮** `running ↔ needs_repair` | 至多 3 轮后交回 | ❌ **无限震荡** |
| 失败步 `detail` 里的计数 | **`repair#1` 恒为 1**（每轮被抹后重写） | 逐轮累积到 `repair#3` | ❌ **次数上界失效** |
| `repairAt=`（自动修复起点） | **每轮被刷新**（末轮 `2026-12-12T16:29:53.672Z`） | 只写一次 | ❌ **时长上界失效** |
| `handoff` | **`null`**（从未交回） | 达上界后落交回件 | ❌ **交回永不发生** |
| 事务终态 | 3 分钟后仍是 `running` | `awaiting_user` | ❌ **用户永远看不到提示** |

**根因链**（三跳）：

1. `DeliveryExecutionService.advance()` 对 `status === 'failed'` 的处理是
   **`advanceDeliveryExecution(execution, key, 'failed', detail, now)` → `failDeliveryExecution(next, key, detail, now)`**；
2. `advanceDeliveryExecution` **整体替换 step**（`const next: DeliveryExecutionStep = { key, status }`）⇒
   **旧的 `detail`（含 `resume#N` / `repair#N` / `repairAt=`）被丢弃**；
3. 随后的 `failDeliveryExecution` 执行「标记合并」（在**新** detail 上找旧标记）⇒ **合了个空** ⇒
   `deliveryRepairCount` **恒为 0** ⇒ `REPAIR_MAX_COUNT` / `REPAIR_MAX_TOTAL_MS` **永不触发**。

⚠️⚠️ **为什么既有单测全绿（假绿的第三种形态）**：
既有测试**直接调 `failDeliveryExecution`**（纯函数层）⇒ 合并逻辑在**纯函数层是对的**；
缺陷在**调用方的两段组合**（`advance(failed)` = advance + fail）里 ⇒ **纯函数层单测永远测不到**。
（同 S-12「import≠调用」同型 ⇒ ⭐ **「本地 TS 测试绿 ≠ 线上跑的产物对」**。）

⚠️⚠️ **生产风险等级**：若失败步是 `render`，`retry_render` 会反复派发 ⇒
**无界付费渲染**（成本事故）⇒ 本条定为 **P0**。

⇒ **修法（三处，缺一不可）**：

| # | 落点 | 修法 |
|---|---|---|
| 1 | `packages/shared/src/deliveryExecution.ts` `advanceDeliveryExecution` | **未显式传 `detail` 时保留既有 `detail`**（单调推进只改 `status`，不抹事实） |
| 2 | `apps/server/src/agent/delivery-execution.service.ts` `advance()` | **失败转移先做、单调推进后做**：`failDeliveryExecution(execution, …)`（合并标记）→ 再 `advanceDeliveryExecution`（幂等 no-op，因该步已是 `failed`） |
| 3 | `apps/server/src/agent/pi-runtime/pi-events.ts` `deliveryExecutionTaskEvents` | `errorHint` **只对 `failed` 步下发**（否则已完成的步会残留计数标记，被前端渲染成错误提示） |

⇒ **判据（必须打在组合路径上）**：`apps/server/src/agent/delivery-execution.service.test.ts` 新增 3 组
—— ①三轮失败后 `repair#3` 与 `repairAt=` 仍在；②`repairAt=` 起点不被刷新；③**跨步计数**（render 步修 2 次后完成，
timeline 步再失败时事务级计数仍为 2 ⇒ 否则**已完成步上的计数被抹 ⇒ 事务级上界被突破**）。
⇒ **变异自检**：`~/.workbuddy/probes/p0_repair_counter_mutation_check.py`（2/2 按预期转红）。

⭐ **S-16 补一条方法论**：**「防线写在纯函数里」≠「防线生效」** ——
`failDeliveryExecution` 的合并逻辑**本身没错**，错的是**调用顺序**把它的输入清空了。
⇒ **凡是「多个纯函数被组合调用」的场景，判据必须落在组合层，不能只测单个纯函数。**
（与 S-1「测被测单元 ≠ 测跨阶段接线」同源，但更隐蔽：S-1 是**跨阶段**，S-16 是**同模块内的组合顺序**。）

#### (3) ⭐ 本次取证附带确认的两个事实（非缺陷，但影响 A2-3 设计）

| # | 事实 | 对 A2-3 的影响 |
|---|---|---|
| F-1 | ⚠️ **已修正（2026-12-13）**：原写「探针抓到的 SSE `task_list` 帧**确实到达浏览器**（89 次轮询里帧数单调 0→8）」—— **这是假绿**：那 8 帧**全部是 heartbeat**，**没有一帧携带交付执行信息**（A2-3 上线后复测：`nonHeartbeatFramesSeen: []`、`frameTotal: 3` 全 heartbeat）。真实事实见 **S-17** | ~~A2-3 的进度侧不必另造通道~~ ⇒ **推翻了**：「task_list 帧在交付自愈路径上从来不会到达浏览器」 |
| F-2 | 但 `checklist` **恒为 0** ⇒ 任务清单**没有渲染** ⇒ 任务清单是 **turn 绑定**（需有助手消息宿主），探针会话无对话轮次 ⇒ 无宿主 | ⇒ **修复项卡片不能挂在 turn 上**，必须挂在**画布节点**上（`node.data.deliveryExecution.handoff`）⇒ 与 S-14 的单一读取点一致 |

#### (4) ⭐⭐⭐ S-17：**交回状态在回合外永不可见** ⇒ 用户必须手动刷新页面（P1，2026-12-13 A2-3 上线后 CDP 复测命中）

**（1）现象**：A2-3 上线（PR #1128，master `dc2180f2`）后的生产 CDP 复测：
交回态**一切就绪**（`afterReloadBanner: true`「1 个交付待处理节点」、`afterReloadBadges: 1`、
点徽标 ⇒ 卡片出现且**只含 2 个可执行选项**（付费项 `resubmit_generate` 被正确过滤）、
点选项 ⇒ 服务端 `awaiting_user → running` + `handoff` 清除 ⇒ **交互闭环成立**），
**但** `autoVisibleBanner: false` / `autoVisibleBadges: 0` ⇒ **不刷新页面就完全不可见**。

**（2）根因（代码事实 + 生产实测双向锁定）**：
`delivery_execution` → `task_list` 帧的桥接**只存在于 `streamFromPiRuntime`**（`agent.service.ts` 的回合执行路径），
其订阅生命周期**绑定在 agent 回合执行期间**；而交付自愈由 5s tick 推进、**交回（`awaiting_user`）发生在回合之外**
⇒ 回合外交回时**没有任何订阅者** ⇒ `delivery_execution` 事件被丢弃 ⇒ 前端 `AgentSideRail` 的
`shouldNotifyDeliveryExecutionChanged` **永不触发** ⇒ 画布侧永不自动可见。
生产侧独立佐证：交回后 10 秒内浏览器 `frameTotal` 停在 3 且**全为 heartbeat**（`nonHeartbeatFramesSeen: []`）。

**（3）修法**：把该桥接**提升到 `runEventStream`**（前端 SSE 长连接的**唯一**入口，`/api/agent/runs/events`）：
新增 `deliveryExecutionUnsub` 补桥（与既有 `credit_tx` / `turn_ack` / `user_utterance` 补桥**同款范式**）：
`queue.push(帧)` + **`notify?.()`**（⚠️ 必须唤醒：主循环阻塞在 `await new Promise(resolve => notify = resolve)`，
不唤醒则帧要等下一次自然事件才被 drain ⇒ 实测「交回后 10s 内零帧到达」）+ `finally` 里退订。
⭐ **前端零改动**：帧形态沿用既有 `deliveryExecutionTaskEvents`（`task_list` + `dexec:` 前缀 id）⇒ A2-3 的既有信号源直接生效。

**（4）判据（打��真实缺陷路径）**：`apps/server/src/agent/agent.service.delivery-execution-bridge.test.ts` 4 条 ——
刻意让 mock 的 pi 客户端**不产生任何帧** ⇒ **唯一可能出现的帧就是补桥推入的那一帧** ⇒ 断言不会假绿；
⚠️ 反面：只断言「调用了 `subscribeSessionDeliveryExecution`」是假绿（**import≠调用**）⇒ 必须断言**帧真的到达消费者**。
⇒ 变异自检 **3/3 按预期转红**（M1 删 `queue.push` ⇒ 3 failed / M2 删 `notify?.()` ⇒ 3 failed / M3 删退订 ⇒ 1 failed）。

**（5）诚实边界**：
- 本单只修「**可见性通道**」，**不改任何交付语义**（不碰阶梯、不碰上界、不碰选项集合）。
- 路由键一致性（订阅键 `threadId||sessionId` vs emit 键 `sessionId`）沿用既有 `turn_settled` 补桥的同款约束，
  **fork 线程的不对称不在本单修**（既有缺口，非本单引入）。
- ⓘ 「回合内交回」时 `streamFromPiRuntime` 与 `runEventStream` **各有**一份桥，但前端**只消费 `/runs/events` 一条流**
  （`useAgentObserver.ts`：「本端主流已并入 GET /runs/events 通道」）⇒ **不产生重复帧**（按 `dexec:` id 合并亦幂等）。

#### (5) ⭐⭐⭐ S-18：**旁观模式丢弃 `task_list` 帧 ⇒ 交回信号到不了画布**（P1，S-17 上线后第二轮复测命中）

**（1）现象**：S-17 上线（master `8cee1576`）后复测 —— **服务端侧已修好**：
`autoVisibleFrames` = **9 个 `task_list` 帧**（S-17 之前是 0 个非 heartbeat 帧）⇒ 交回状态真的推进到浏览器了。
**但 DOM 仍未更新**（`autoVisibleBanner: false` / `autoVisibleBadges: 0`）⇒ 断链在**前端消费侧**。

**（2）根因（代码事实）**：`useAgentObserver` 的 `onEvent` 是**排他分派**——
只有 `ownTurnViaObserver === true`（**本端回合**）才走 `handleEvent`（内含 `task_list` 分支）；
**旁观模式只处理 5 种帧**（`text_delta` / `canvas_action` / `turn_settled` / `credit_tx` / 终态），
`task_list` 被**静默丢弃**。而 `ownTurnViaObserver` 初值 `false`、仅在本端回合期间置位 ⇒
**画布页恒为旁观模式** ⇒ 交回帧永远进不了 `handleEvent` ⇒
`shouldNotifyDeliveryExecutionChanged` 永不执行 ⇒ 画布永不自动可见。

**（3）修法**：判定**置于 ownTurn / 旁观分支之前** ⇒ 两种模式都能触发；
判定复用既有纯函数 `shouldNotifyDeliveryExecutionChanged`（**零第二份口径**）。

⭐⭐ **不新增注入契约键**（CI 实证的硬约束）：agent rail 的注入契约是**冻结**的
（`scripts/verify-agent-rail-gates.py` G3 棘轮：总量 ≤ 84 **且**逐点不超 `INJECTION_BASELINE`）——
第一版实现新增 `onDeliveryHandoff` 回调 ⇒ CI 红：`useAgentObserver` 14/13、`callback_keys` 21/20。
⇒ 改用**合成事件**复用既有 `handleEvent` 键：`delivery_handoff` 类型在宿主 `handleEvent` 有专属分支
⇒ **零副作用**（不碰 taskProgress / 不 scrollToBottom / 不触发任务列表轮询），
且**会话归属检查不被绕过**（判定仍在 `useAgentObserver` 内）。
⭐ **保留** `handleEvent` 里 `task_list` 分支原有的那条 emit（**响应体流**路径需要）；
两者都触发时画布侧 `refreshDeliveryExecutions` 是幂等 merge ⇒ 双发无害。

**（4）判据**：`apps/web/src/components/agent/useAgentObserver.deliveryHandoff.test.ts` **5 条**（**行为级**）——
捕获 `createFollowUpTailListener` 收到的 `onEvent`，喂**真实帧形态**，
断言宿主 `handleEvent` 收到 `delivery_handoff` **合成帧** ⇒ 咬得住「帧到了但没通知」这一层；
⛔ 不用静态断言（「源码里含 `delivery_handoff`」**证明不了**生产形态会触发）。
⇒ 变异自检 **3/3 按预期转红**（M1 删合成调用 ⇒ 2 failed /
M2 退回原缺陷形态「只有本端回合才处理」⇒ 1 failed / M3 判定恒真 ⇒ 1 failed）。

⚠️ **等价变异留痕**：原拟 M3「去掉 `payload.type === 'task_list'` 检查」是**等价变异**——
判定函数自带 `Array.isArray` 守卫 ⇒ 非 `task_list` 帧本就没有 `items` ⇒ 行为不变 ⇒ 换成本条「判定恒真」形态。

**（5）诚实边界**：
- 只补**可见性通道**，不改任何交付语义；不改旁观模式对其它帧的既有语义（仍只处理 5 种帧）。
- 会话归属检查（`getSessionId() !== sharedChannelSessionId`）**不被绕过**，并有专门判据锁住。

### 12.2 实施记录

> **分支**：`feat/delivery-repair-executor`（基于 master `e4d2288d`）。
> **实施日期**：2026-12-12。

#### 12.2.1 落点清单（4 个文件 + shared）

| 文件 | 改动 |
|---|---|
| `apps/server/src/agent/delivery-runner.service.ts` | **主战场**：三段执行序（`repairTick`）+ ctx 构造（`buildRepairContext`，导出以便逐字段断言）+ `prepareRepair` / `applyRepair` / `handoffNow` + 域门（S-13）+ `autoElapsedMsFrom` / `autoTriedFacts` / `hasFallbackMaterial` |
| `apps/server/src/agent/delivery-execution.service.ts` | 新增 `repair()` / `handoff()` 两个公开方法（A2-1 的两个迁移的落库入口，同构于既有 `resume()`） |
| `apps/server/src/agent/delivery-runner.driver.ts` | 活跃集合谓词改用 shared 的 `isActiveDeliveryExecution`（**只换状态谓词，结构校验原样保留**） |
| `apps/server/src/agent/pi-runtime/pi-events.ts` | 进度投影：`needs_repair` ⇒ **`retrying`**、`awaiting_user` ⇒ `needs_user`（复用既有前端词表值，**前端零改动**） |
| `packages/shared/src/deliveryRepair.ts` | ① 补包出口（`index.ts`，S-12）② 新增纯函数 `ensureRepairAt()` ③ `repairDeliveryExecution` 清过期交回件 |
| `packages/shared/src/deliveryExecution.ts` | ① `DeliveryExecution.handoff` 字段（S-14）② `failDeliveryExecution` 合并正则纳入 `repairAt=`（D-R4） |

#### 12.2.2 实施期发现的 4 处规格缺口

见 §12.1.1 的 **S-11 / S-12 / S-13 / S-14**（其中 S-13、R-11 是**阻断级**：若照原规格实施 ⇒ **A1 的复活路径会被永久关闭** ⇒ 交付永远不完成）。

#### 12.2.3 返工记录（诚实记账）

| 返工 | 原因 | 代价 |
|---|---|---|
| 补 `export * from './deliveryRepair'` | S-12：A2-1 的纯函数层**从未被包出口导出** ⇒ 服务端 `import { decideRepair }` 报 `not a function` | **「零 shared 改动」承诺不成立**；A2-1 单测直接 import 源文件 ⇒ 一直全绿 |
| `ensureRepairAt` 从服务层下沉到 shared | 变异自检 M4 **未转红** ⇒ 判据假绿（替身重写了生产逻辑） | 一次变异自检跑（≈8 分钟）才发现 |
| 交回件落库（`DeliveryExecution.handoff`） | S-14：规格只定义了状态迁移、没定义交回件持久化 ⇒ 与 AC-D11 自相矛盾 | shared 再加 1 个字段 |
| 域门（S-13） | 实施期发现「交回 generate ⇒ A1 被杀死」 | 1 处域门 + AC-D17 + R-11 |

#### 12.2.4 验收证据

| 项 | 结果 |
|---|---|
| 新增/修改单测 | `delivery-repair-executor.test.ts`（**20 个**）+ `delivery-runner.driver.test.ts`（+4）+ `delivery-runner.resume.test.ts`（替身补 `repair`/`handoff`，断言域保护）+ `pi-events.delivery-execution.test.ts`（+3） |
| 变异自检 | **11 项全部按预期转红**（脚本：`~/.workbuddy/probes/a22_mutation_check.py`，逐项「变异 → 跑判据 → 还原」） |
| 全量回归 | `packages/shared` + `apps/server` + `apps/web` 全绿 |
| 规格门禁 | `pnpm verify-spec-figures` 通过 |

⚠️⚠️ **变异自检脚本的一条硬教训**：第一版脚本被 `SIGTERM` 杀掉时，`finally` **未跑完** ⇒ **两处变异残留在源码里**（`awaiting_user` 从活跃集合消失、域门被置 `false`）⇒ 后续自检的锚点「0 命中」⇒ 差点得出「判据不成立」的**错误结论**。
⇒ 脚本已加 **SIGTERM/SIGINT 处理器**（收到信号即还原全部文件）⇒ **且每次改完文件必须回读验证**。


---

### 12.3 ⭐⭐ **A2-3 实施记录（2026-12-13）：前端修复项卡片 + 服务端重新武装入口**

> **分支**：`feat/delivery-repair-handoff-card`（基于 `fix/delivery-repair-counter-loss`）。
> **目的**：闭合「两个已知悬挂」——
> ①`awaiting_user` 事务在活跃集合常驻、**用户看不到任何提示**；
> ②「generate 失败的交回卡片」缺服务端入口 ⇒ **用户点了没反应**。

#### 12.3.1 落点清单

| 层 | 文件 | 内容 |
|---|---|---|
| shared | `packages/shared/src/deliveryRepair.ts` | `rearmDeliveryExecution`（重新武装纯函数）+ `REARM_EXECUTABLE_KINDS`（服务端可执行白名单）+ `parseRepairHandoff`（**跨端唯一**的交回件 fail-closed 解析器）+ `buildRepairOptions` 按步对齐（S-15） |
| shared | `packages/shared/src/deliveryRearm.test.ts` | 11 条判据（**从包出口消费**，遵 S-12 教训） |
| 服务端 | `apps/server/src/agent/delivery-execution.service.ts` | `rearm()` 方法（独立入口 + 计划指纹守卫） |
| 服务端 | `apps/server/src/agent/agent.controller.ts` | `POST /agent/delivery-execution/rearm`（`AuthGuard` + 会话归属校验；**DTO 层白名单** = 四个零付费动作，纵深防御） |
| 服务端 | `apps/server/src/agent/delivery-execution.rearm.test.ts` | 6 条判据（**打在服务层组合路径上**，遵 P0 教训） |
| 前端 | `apps/web/src/composables/useDeliveryHandoff.ts` | 交回件读取层（fail-closed + 可执行选项过滤） |
| 前端 | `apps/web/src/components/canvas/DeliveryRepairCard.vue` | 修复项卡片（失败原因 + `autoTried` 事实 + 选项按钮 + 精确失败提示） |
| 前端 | `apps/web/src/components/canvas/NeoBaseNode.vue` | 节点外壳徽标「需你处理」（一处覆盖全部节点类型） |
| 前端 | `apps/web/src/components/agent/deliveryExecutionSignal.ts` | 交回信号判定（**纯函数**，可单测） |
| 前端 | `apps/web/src/components/agent/AgentSideRail.vue` | SSE `task_list` 帧 ⇒ `deliveryExecutionChanged` 事件（**只在 `needs_user` 时**触发） |
| 前端 | `apps/web/src/pages/CanvasPage.vue` | 画布级提示条 + 页面级浮层卡片 + **局部**刷新 `deliveryExecution` |
| 前端 | `apps/web/src/services/canvas-api.ts` | `rearmDeliveryExecution` 客户端 |

#### 12.3.2 三条关键实现口径

| # | 口径 | 理由 |
|---|---|---|
| 1 | ⭐ **用户主动选择 ⇒ 自愈计数窗口重置**（`repair#N` 归零 + `repairAt=` 清除） | 交回时计数通常**已达上界**（`repair#3`）⇒ 不清零 ⇒ 用户点完下一次失败立刻又交回 ⇒ **点了等于没点** |
| 2 | ⭐ **卡片只渲染服务端可执行白名单**（四个零付费重试动作） | 付费项（无执行路径 + 接不回 `clip[].nodeId`）与降级项（`degradableSpec` 恒 undefined ⇒ 分支不可达）放上去必然点了没反应 ⇒ **宁可少给按钮** |
| 3 | ⭐ **局部刷新而非整页重拉** | 整页 `loadSession()` 会置 `canvasLoadState='loading'`（期间整份保存被守卫拦住）⇒ 打断用户编辑。⛔ 安全前提已核实：画布唯一落库通道是 `PATCH /sessions/:id/canvas`（剥离 `CLIENT_FORBIDDEN_NODE_DATA_KEYS`，含 `deliveryExecution`；整份 PUT 早已被服务端关闭）⇒ **前端改内存绝不回写** |

#### 12.3.3 验收证据

| 项 | 结果 |
|---|---|
| 新增判据 | shared **11** + 服务端 **6** + 前端 **18**（读取层 7 / 卡片 5 / 节点徽标 5 / 信号与接线 6） |
| 变异自检 | **6/6 按预期转红**（脚本：`~/.workbuddy/probes/a23_rearm_mutation_check.py`）—— M1 计数窗口重置 / M2 选项须在交回件内 / M3 可执行白名单 / M4 fail-closed 解析 / M5 计划指纹守卫 / M6 前端卡片只渲染可执行项 |
| 全量回归 | `packages/shared` + `apps/server` + `apps/web` 全绿；shared/server/web `tsc` 绿 |
| 规格门禁 | `pnpm verify-spec-figures` 通过 |

⚠️ **变异自检脚本的一条新教训（与 §12.2.4 同源但不同形）**：
第一版脚本用 `['node', './node_modules/.bin/vitest']` 调 vitest ⇒ `.bin/vitest` 是 **shell 包装脚本**（非 JS）
⇒ `node` 报 `SyntaxError: missing ) after argument list` ⇒ **零测试执行** ⇒ 6 个变异全部被误判成「未转红」。
⇒ 修正：**直接执行** `./node_modules/.bin/vitest`；并新增 **`executed(out)` 健全性校验**（输出里必须有 `Tests N passed/failed` 摘要）
⇒ 「没跑起来」与「跑了没红」从此可区分。
⭐ 这与 §12.2.4 的「变异残留」是**同一类假阴性的两个形态**：一个让变异没生效，一个让判据没执行。

#### 12.3.4 已知缺口登记（本单**不**解决）

| # | 缺口 | 后果 | 建议 |
|---|---|---|---|
| G-1 | **素材级重生成无通路**（`resubmit_generate` 兑现不了）：前端 `retryNodeGeneration` 生成的是**新节点**，接不回计划里固定的 `clip[].nodeId` | 用户在「素材坏了」场景下拿不到出路（卡片只给本步重试） | 独立立项「clip 替换」通路 |
| G-2 | **降级执行路径不存在**（`degradableSpec` 恒 undefined ⇒ 降级分支不可达） | D-1 / D-2 不能进卡片 | 独立立项（需新字段或硬编码降级规则） |
| G-3 | ~~交回件无超时兜底~~（`awaiting_user` 可无限期停留） | 事务长期占活跃集合（空转、零副作用） | ✅ **已闭环（2026-12-13）**：**24h 未处理 ⇒ 驱动停止对该事务的无谓 tick**（每 5s 一次的画布读取 + 守卫判定）；⛔ **不撤销交回件、不改事务状态、不摘出活跃集合** ⇒ 修复项卡片仍显示可点、用户点选后**立即**恢复推进（摘集合会导致 60s 恢复扫描延迟 ⇒ 踩「点了没反应」红线）⇒ 见 `2026-12-13-delivery-handoff-timeout-design.md` |
| G-4 | ~~旁听/多端看不到交付执行进度~~（原判据「`runEventStream` 不订阅 `delivery_execution`」**已过期**：S-17 已把补桥提升到 SSE 长连接） | 旁观者看不到自愈状态 | ✅ **已闭环（2026-12-13）**：真实残余根因 = **总线事件路由键不一致**（订阅键 `threadId||sessionId` vs emit 键 api `sessionId` ⇒ 会话「重跑」后两键不等 ⇒ 事件 100% 丢弃 ⇒ 旁听端看不到交回）⇒ 见 `2026-12-13-sse-bus-session-route-key-design.md`（**订阅侧双键**、emit 侧零改动；同根因一并归一 `credit_tx`/`turn_settled`/`turn_ack`/`turn_not_submitted`） |

#### 12.3.5 部署影响

改 `apps/server/**` + `apps/web/**` + `packages/shared/**` ⇒ **命中 `deploy.yml` paths ⇒ 触发冷构建**（20–25min，吃 2–3GB）。

#### 12.3.6 ⭐ 旁路门禁登记：`pc-canvas-legacy-scope` V2 快照（2026-12-13，CI 49009671975 首跑红）

**（1）失败面**：CI job「Verify spec figures」→「Verify pc canvas legacy scope (NO_MERGE ratchet)」`FAIL V2 行数漂移: CanvasPage.vue`。
其余 V1/V3/V4/V5/V6/V7 全 PASS ⇒ **失败面只有一处，且只在 `CanvasPage.vue` 一项**（逐项比对：其余 9 项 `lines` 漂移均为 0、`prod_refs` 无漂移）。

**（2）根因**：V2 判据 = 「manifest 登记的 `lines` **必须等于**真实计算值」⇒ A2-3 把交回件宿主接进画布页（`refreshDeliveryExecutions` + `useDeliveryHandoff` + 提示条 + 浮层）⇒ `CanvasPage.vue` 6922 → **7058 行（+136）** ⇒ 快照漂移。

**（3）处置：只改 `inventory[CanvasPage.vue].lines` 一个字段**（6922 → 7058）。

⛔ **不得用 `--emit-manifest` 整体覆盖 fixture** —— 实测 `--emit-manifest` 会连带重算 `append_only_prefix_bytes` / `append_only_prefix_sha256`
（母规格在 master 上已**只追加**增长 34217 → 37706 字节 ⇒ **不是本次改动造成的**），
而这两个字段的语义是「**历史只追加前缀**的字节数与其 sha256」（V5 用它校验「母规格 §1–§15.8 字节级不变」），
改成当前全长 ⇒ `tail` 为空 ⇒ V5「缺少 §15.9 状态回填」必红
⇒ **整体覆盖等于把一个 V2 失败换成一个 V5 失败**。

**（4）护栏强度未被削弱**（逐项声明）：未改动 `protected` 名单 / `verdict`（仍 `NO_MERGE`）/ `delete_targets`（仍 `[]`）/
判据逻辑（V1–V7 源码一行未动）/ `pc-visual-baseline.json` / `append_only_prefix_*`。

**（5）变异自检**（证明 V2 仍咬得住，不是我改弱的判据）：`CanvasPage.vue` 追加 1 行 ⇒ `FAIL V2`（exit 1）⇒ 还原（md5 逐字节一致）⇒ `VERDICT ALL_PASS NO_MERGE_NO_DELETE_TARGET`。

**（6）护栏语义澄清**：`CanvasPage.vue` **不在** `protected` 名单内（`protected` = 四个 legacy 组件 + `NodeRenderer` + `MobileNodeTile` + `NodeTileView`），
它属 `CONSUMERS`（消费方页面）⇒ 本次属「**快照需同步登记**」的正常路径。
母规格 §15.9(4) 的「不得修改 fixture」限定在「**若将来以产品需求驱动重启合并**」的条件句内；
本单既未合并任何 legacy 组件、也未删除任何代码 ⇒ **不落在该条件句内**。
