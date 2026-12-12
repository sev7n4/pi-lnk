# 交付收据渲染层真机取证 + 「执行收据在提议卡上不可见」缺陷

> 日期：2026-12-12
> 关联：`2026-12-12-commercial-video-planning-gap-design.md`（第二层缺口，#1113→`02437dd4`）
> 关联：`2026-12-12-skill-trigger-probe-window-alignment-defect.md`（探针窗口错位，#1115→`5c05f9fa`）
> 关联：PR #1112（`05359e31`）—— 豆包对标 P1-b「分镜提示词展示」的唯一落点
> 关联：`2026-12-09-one-confirm-video-chain-design.md` FR-2（执行收据）

---

## 1. 审计问题与结论摘要

**问题**：上一轮的 UI CDP 真机取证，是否覆盖了「完整实现」并验证了？

**答**（三段分开说，不能混）：

| 范围 | 状态 | 依据 |
|---|---|---|
| **触发面**（模型会不会加载这个 skill） | ✅ **已验证** | #1115 取证：target n=4 双通道 4/4、control n=4 4/4、无 `unknown`、题材互斥成立 |
| **策划方法论落地 + plan 生成 + plan 落库** | ✅ **已验证** | 真机事件链 + 服务端 DB 事实（§3.2） |
| **提议卡上的「执行收据」渲染（P1-b 落点）** | ❌ **未验证，且实测为缺陷** | ⭐ §3.1 的决定性对照：**正常交互路径下收据区不渲染** |

⭐ **本单的真实产出不是「补测通过」，而是一个可复现的产品缺陷**：
**服务端把 `deliveryPlan` 直写进了数据库，但没有推送给前端 ⇒ 提议卡上的执行收据（条数/时长/预算/分镜表）用户看不到。**

---

## 2. 为什么上一轮没发现（缺口在哪）

#1115 的真机取证**止步于 `propose_generation`**（服务端事件层），**提议卡主体从未被看到过**
⇒ 下列三个命题在 #1115 之后没有任何证据：

| # | 命题 | #1115 时的状态 |
|---|---|---|
| Q1 | 模型写出的 `delivery_plan` 是否**通过** `validateDeliveryPlan` | 只知 `beats` 是字符串数组（**只排除 `bad_beats` 一个 reason**） |
| Q2 | 计划是否真的**落库**到 `node.data.deliveryPlan` | 未验 |
| Q3 | 前端是否**真的渲染**出「执行收据」区与分镜表 | 未验 |

⭐ **单元测试替代不了**：P1-b 的验收是 `AgentTurnTimeline.deliveryReceipt.test.ts`（11 个用例，覆盖
「有 plan ⇒ 渲染 / 无 plan ⇒ 不渲染 / 非法 plan ⇒ 不渲染 / 预算缺失 ⇒ 不显示预计 0 /
终态折叠 ⇒ 收据不重复渲染 / ≥2 beat ⇒ 表格 / ===1 beat ⇒ 段落 / 无 beats ⇒ 不渲染」）。
但它的输入是**构造的 props** ⇒ 证明不了「生产上模型写出的 plan 真能走到 DOM」这最后一公里。

---

## 3. 取证结果

探针：`scripts/prod-delivery-receipt-probe.mjs`（与 `prod-skill-trigger-probe.mjs` 分工：
后者管**触发面**，本探针管**渲染层**）。判据 = **DOM 通道 + 服务端数据通道双通道互证**，
任一缺失只输出诊断、不下结论。

### 3.1 ⭐ 决定性对照实验（同一会话内，唯一变量 = reload）

会话 `cmxjxyzlj01ktpd01v3erexjp`，探针第 5 轮。**同一张提议卡、同一态（`state-expired`）、同一份服务端数据**，
唯一变量是「前端是否重新拉全量 canvasData」：

| 判据 | reload 前 | reload 后 |
|---|---|---|
| `[data-test="delivery-receipt"]` | ❌ **不存在** | ✅ **存在** |
| 收据 chips | — | `执行收据` / `5 条` / `共 30s` / `1080p` / `fe6193a2:1622`（含**计划指纹**） |
| `.rc-clip` 条数 | 0 | **5** |
| 提议卡态 | `state-expired` | `state-expired`（**同一个态**） |

⇒ `reloadState: RECEIPT_PRESENT_AFTER_RELOAD`。

**该对照与第 3 轮（reload 前 absent / 中途 reload 后 present）、第 4 轮（无 reload，全程 absent）三方一致。**

### 3.2 服务端数据通道（同一会话）

| 判据 | 实测值 |
|---|---|
| `node.data.deliveryPlan` | ✅ 存在（`status=pending_confirm`，`proposalEpoch=1`） |
| plan `version` / `kind` / `confirmKind` | `1` / `simple` / `execution` ✅ |
| `clips` 数 | 5（与 reload 后 DOM 的 5 条 `.rc-clip` **一致**） |
| `clips[].beats` 元素类型 | **全部 `string`** ✅（#1113 的 schema 对齐修复真实生效） |
| `clips[].nodeId` | 真实画布节点 id ✅ |
| `timeline.export` | 六字段齐全 ✅ |

⇒ **Q1 ✅ / Q2 ✅**；**Q3 在「前端拿到数据」的前提下 ✅（reload 后证明），但在正常交互路径下 ❌。**

### 3.3 机制链（代码级核实，非推测）

| # | 事实 | 出处 |
|---|---|---|
| 1 | propose 的写**包含** `deliveryPlan`：`update_node.data = { status:'pending_confirm', proposalEpoch, ...inlineDataPatch }`，`inlineDataPatch.deliveryPlan = normalizedPlan` | `agent-canvas-tools.service.ts:1706-1722` |
| 2 | 该写由 **Nest 内部工具直写**（`applyOrStage`），**不经 runtime 事件流** | `agent.service.ts:779` 注释：「不重写 canvasData 主通道（**Nest 内部工具已直写**）」 |
| 3 | 前端画布节点的更新通道**只有** agent 事件流的 `canvas-actions` | `CanvasPage.vue:6644` `@canvas-actions="handleAgentActions"` → `applyActionsToFlow` |
| 4 | 服务端**没有**任何画布广播机制 | `grep -rE 'canvas_updated\|canvas:update\|broadcastCanvas' apps/server/src` → **0 命中** |
| 5 | 前端收据投影是 **fail-closed**：`d.deliveryPlan` 为 undefined ⇒ 不渲染收据区 | `useProposalNodeData.ts`（`if (d.deliveryPlan !== undefined && …) { validateDeliveryPlan … }`） |
| 6 | `deliveryPlanReceipt` 内部第一行即复用 `validateDeliveryPlan` ⇒ 两套校验集实为一套 | `deliveryPlanReceipt.ts:86` |
| 7 | runtime 的 `base.actions` **本身含** `deliveryPlan`；**阻塞分支**在 `canvas-write.ts:1012` 把它**替换**为 `liveActions`（或超时/拒绝分支干脆不带 `actions`）⇒ 提议时刻动作从未下发 | `canvas-write.ts:564` / `:676` / `:1012` / `:840-847` |
| 8 | `ASK_USER_BLOCKING` 缺省 **true** ⇒ 生产走阻塞分支；阻塞 ⇒ `tool_execution_end` 延迟到用户确认/超时之后 | `runtime-config.ts:317-319` |
| 9 | `onUpdate`（B-6）通道已在 `ask_user` 上用于「进等待前下发卡片载荷」，`extractCanvasActions` 的 update 分支读 `partialResult.details.actions` | `ask-user.ts:122` / `pi-events.ts:535-558` |

⇒ **缺陷定性（不是组件坏了）**：
**服务端直写的 `deliveryPlan` 没有推送到前端 ⇒ 前端 store 永不含该字段 ⇒ 收据区按 fail-closed 正确地不渲染
⇒ 用户在提议卡上永远看不到执行收据（除非手动刷新页面）。**

⭐ **与 FR-2 直接冲突**：`2026-12-09-one-confirm-video-chain-design.md` FR-2 写的是
「简单成片类**在确认前**必须产出执行收据」+「执行收据必须是一张卡，不是散落在回答段落里的自然语言说明」
⇒ **用户无法在确认前审阅条数/时长/分镜表**，该产品意图在当前实现下落空。

### 3.4 差异定位：为什么**阻塞**路径丢、**非阻塞**路径不丢（2026-12-12 代码级核实）

runtime 的 `propose_generation` 工具在 `client.post("/agent/internal/propose-generation")`（`canvas-write.ts:564`）
拿到的 `base` **本身就含**带 `deliveryPlan` 的动作：

```
base.actions = [{ type:'update_node', payload:{ id, data:{ status:'pending_confirm', proposalEpoch, deliveryPlan } } }]
```

（Nest 侧产出点：`agent-canvas-tools.service.ts:1815-1825`，`inlineDataPatch.deliveryPlan` 并入 `data` 后随 `actions` 返回。）

但**三条分支对这个 `base.actions` 的处置完全不同**：

| 分支 | 代码 | `details.actions` 内容 | `deliveryPlan` 是否随工具结果下发 |
|---|---|---|---|
| **非阻塞**（B-5 off / 无 registry） | `canvas-write.ts:676` `return withWriteSignal(base, 1)` | `extractActions(base)` = **提议时刻动作（含 `deliveryPlan`）** | ✅ **会** |
| **阻塞·确认**（生产默认） | `canvas-write.ts:1012` `details: { ...baseWrapped.details, actions: liveActions }` | **被替换**为 `liveActions`（`start-*` 的 generating 快照） | ❌ **丢** |
| **阻塞·超时/拒绝/批注** | `canvas-write.ts:840-847` | `details` **完全没有 `actions` 键** | ❌ **丢** |

⇒ **判据（可证伪的差异预测）**：`ASK_USER_BLOCKING` 缺省 **true**（`runtime-config.ts:317-319` `parseBool(env.ASK_USER_BLOCKING, true)`），
生产走**阻塞**分支 ⇒ 提议工具的 `tool_execution_end` **要等用户确认/超时才发生** ⇒
即便 `base.actions` 里有 `deliveryPlan`，此刻前端也拿不到。
本轮真机复现正是阻塞分支（模型卡在 `ask_user` ⇒ 阻塞开关为开）⇒ **与预测一致**。
反向验证：把 `ASK_USER_BLOCKING` 置 off（非阻塞）时，`base.actions` 会随 `tool_execution_end` 下发 ⇒ 收据**应当**出现。

⭐ **这解释了「为什么不是所有提议都缺收据」**：不是提议路径整体没产出，而是**阻塞分支把它替换掉了**。
也解释了为什么上一轮没看出差别 —— 上一轮只验了「服务端有 plan」，没验「前端有没有收到那条动作」。

---

## 4. 修法候选（**建议，未实施** —— 本单不擅自改行为）

按第一原则「吃满上游、接线优先于新建」：

| 方案 | 做法 | 评价 |
|---|---|---|
| **A（推荐，已按代码级核实修正）** | 在 runtime `propose_generation` 的**阻塞分支**，把 `base.actions`（含 `update_node.deliveryPlan`）经**既有 `onUpdate`（B-6）通道**在**进入阻塞等待之前**下发一次 | **零新增通道**：`onUpdate` ⇒ `tool_execution_update` ⇒ Nest `extractCanvasActions` 的 update 分支（`pi-events.ts:535-558`，读 `partialResult.details.actions`）⇒ 派生 `canvas_action` ⇒ 前端 `@canvas-actions` ⇒ `applyActionsToFlow` ⇒ `mergeNodeData` 键级 merge（幂等）。`ask_user` 已有同形先例（`ask-user.ts:122` 在 `waitForUser` 前 `onUpdate?.(uiResult(...))`）⇒ **复用既有范式，不新建机制**。落库侧已有「Nest 已直写 ⇒ skip re-apply」（`agent.service.ts:4845`）⇒ 不重复写库 |
| A′（**已否决**） | 直接把 `base.actions` 塞进阻塞分支的**返回 `details.actions`** | ⛔ **会重犯已修的「胶囊残留」事故**：`canvas-write.ts:1007-1011` 明写「base 里的提议时刻 pending_confirm 动作绝不透传，否则已完成节点被重新打回待确认」（`b6bae69d` #656 的生产实证）。而 `mergeNodeData` 守卫 1 只丢 `status`、**其余字段照并** ⇒ `deliveryPlan` 会落进**已终态**节点，复活历史缺陷 ⇒ **否决** |
| B | 前端提议卡出现时主动回拉该节点 | 新增 N 次读请求；且回拉时机与提议卡渲染时序耦合，脆弱 |
| C | 服务端 propose 后广播画布更新 | 服务端当前**没有**画布广播机制 ⇒ 等于**新建**一条通道 ⇒ 违反「不重复造轮子」 |

⚠️ **A 的实施要点（勿踩）**：
1. 下发时机必须在 `registry.waitForUser(...)`（`canvas-write.ts:687`）**之前** ⇒ 此时节点尚未被用户确认，
   `pending_confirm` 是**真实状态**而非陈旧回灌 ⇒ 不违反胶囊残留的禁令。
2. 只下发 `base.actions`（提议时刻），**不得**改 `liveActions`（`start-*` 的 generating 快照）那一条既有语义。
3. `onUpdate` 载荷会被 `events-journal` 持久化（`events-journal.ts:45-61` 含 `tool_execution_update`）⇒ 重连重放时
   该动作会被再投一次 ⇒ 但 `mergeNodeData` 是键级 merge ⇒ **幂等**，且守卫 1/2 会挡住对终态的状态回写。
4. `deliveryPlan` 已在 `CLIENT_FORBIDDEN_NODE_DATA_KEYS`（`apps/web/src/utils/canvasDiff.ts:40-64`）⇒
   前端**回写 diff** 时不会把它带回去 ⇒ 与 #1111 的保护一致，无需额外处理。

⛔ **本单只出规格与建议，实施需单独授权**（且 A 涉及 runtime 事件语义，须先补单测：
至少覆盖「阻塞分支在 waitForUser 前已下发一次含 deliveryPlan 的 update」「非阻塞路径行为逐字节不变」）。

---

## 5. 探针自身的 5 个缺陷（本轮暴露并已修）

> ⚠️ 这些是**取证工具**的缺陷，不是产品缺陷。但每一个都会让真机取证给出**错误结论**，值得留档。

| ID | 缺陷 | 后果 | 修法 |
|---|---|---|---|
| **D1** | `mintJwt(cfg)` 缺 `apiContainer` | `docker exec undefined printenv JWT_SECRET` ⇒ 探针启动即崩 | cfg 补 `apiContainer` |
| **D2** | `openCanvasTab` **无条件**点击 `button.agent-fab` | 侧栏本已展开时 ⇒ **反向折叠** ⇒ 提议卡被挤出视口，截图只剩画布 | 改用「可见输入框」判据：可见⇒不点；不可见⇒点后复查，仍不可见再点一次 |
| **D3** | 等 `propose_generation` **落库后**才开始采样 DOM | 错过「提议卡在场」的窗口 | **并行采样**：DOM 与服务端事件同时推进，服务端事实源降为每 2 轮采一次 |
| **D4** | 未处理 **Auto 授权**（用户偏好 `autoApproveGenerations=auto`） | propose 后**自动确认** ⇒ 提议卡折叠成 `proposal-folded` ⇒ 收据区**额外**缩短可见窗口 | 探针跑前切 `manual`，`finally` 原样恢复 |
| **D5** | 没有**回答 `ask_user`** 的能力 | Auto=manual 时 runtime 的 `waitForUser` **真的阻塞** ⇒ 模型卡在第 5 个工具调用，永远走不到 propose | 点第一个 `button.ask-chip`（单题单选路径 `pick()` 直接 `emit('submit')`，无需另点提交） |

⭐ **D4 是最隐蔽的一个**：Auto 偏好是**用户级**设置，**不随新建会话重置** ⇒ 探针必须显式切换并恢复。
⚠️ 但要强调：**D4 不是本缺陷的成因** —— 第 4/5 轮都已把 Auto 关掉，收据区**依然**不渲染（直到 reload）。

---

## 6. 未覆盖分支（如实记录，不充数）

| 分支 | 覆盖情况 | 说明 |
|---|---|---|
| `beats.length >= 2` ⇒ 渲染**分镜表**（表格） | ❌ **真机未覆盖** | 第 4 轮模型给了每镜 2 条 beat（`beatsShape: ["string,string", ×5]`）⇒ **数据侧满足条件**，但因收据区整体未渲染（无 reload）⇒ 表格分支未现形。第 5 轮每镜 1 条 beat ⇒ 走「===1 ⇒ 段落」分支（正确）。该分支目前**仅**由单元测试覆盖。 |
| 「确认 → 执行器 → 逐镜生成 → 收据」 | ✅ **已由 #1114 真机覆盖** | 见 `2026-12-12-delivery-needs-repair-resume-and-retry-button-fix-design.md` §13.2/§13.3（积分实扣、`GenerationRecord` 新增、事务 `needs_repair→running→completed`、steps 走完 `generate/timeline/render`）。本探针**不点确认**，故不重复消耗积分与算力。 |
| 「≥2 beat 表格 + 确认后执行」同时成立 | ❌ 未覆盖 | 两者的组合无证据。 |

---

## 7. 其它产品事实（规格未记录，建议回填）

1. **执行收据只在提议卡「未折叠」形态渲染**：`proposalFolded(nodeId)` 为真（该节点已有 `kind==='artifact'` 的 part）
   ⇒ 卡片折叠成单行 `proposal-folded` ⇒ 收据区（位于 `v-else` 分支）**不再渲染**。
2. ⭐ **Auto 授权模式下用户看不到执行收据**：`autoApproveGenerations='auto'` ⇒ propose 后**自动确认** ⇒ 立刻进入折叠态
   ⇒ 收据区一闪即逝。`2026-11-22-generation-auto-approve-gate-design.md` **未记录**这一后果。
   ⚠️ 这是**第二重**问题（第一重是本单的缺陷）⇒ 即便修好 §4 的推送，授权模式下的可见窗口仍然极短。
3. **成本可见性**：实测 `budget={}` ⇒ 收据**不显示**「预计 N 积分」（`deliveryPlanReceipt` 只在
   `budget.estimatedCost !== undefined` 时给值）⇒ 与单元测试「预算缺失 ⇒ 不显示『预计 0』」一致，**不造数**。
   ⇒ 若要展示预算，需要模型在 plan 里给出 `budget.estimatedCost`（skill 未强制）。

---

## 8. 复现命令

```bash
# 探针（生产真实 UI 路径；跑前自动把探针账号的 Auto 切 manual，跑完恢复）
LNKPI_BASE_URL=http://119.29.173.89:8888 \
LNKPI_JWT_SUB=<探针账号 userId> \
LNKPI_SHOT_DIR=/tmp/lnkpi-receipt-probe \
node scripts/prod-delivery-receipt-probe.mjs

# 判读（report.json）
#   verdict.reloadState = RECEIPT_PRESENT_AFTER_RELOAD
#      且 verdict.receiptAfterReload = true
#      且 verdict.receiptRendered = false
#      ⇒ 「前端 store 缺 deliveryPlan」被坐实（缺陷复现）
#   verdict.verified = true
#      ⇒ 收据区在正常交互路径下即可见（缺陷已修）
```

---

## 9. 结论

- **触发面**：✅ 已验证（#1115，n=4 双通道）。
- **策划 + plan 生成 + plan 落库**：✅ 已验证（本单 §3.2）。
- **提议卡收据渲染**：❌ **实测缺陷** —— 服务端直写 `deliveryPlan` 未推送前端 ⇒ 收据区在正常交互路径下不渲染
  （reload 后可渲染 ⇒ 渲染能力完好，缺的只是数据到达）。
- 修法候选见 §4，**推荐 A（零新增通道）**，⛔ 实施需单独授权。
- 探针 5 个取证工具缺陷已修（§5），修法可复用。
- 未覆盖分支见 §6，如实登记。

---

## 10. 实施记录（方案 A，2026-12-12）

> 授权：用户批准按 §4 方案 A 实施（先补单测）。本节记录落点、通道核验与验收判据。

### 10.1 落点与范围

| 项 | 内容 |
|---|---|
| 修改 | `services/pi-runtime/src/tools/canvas-write.ts`：`propose_generation` **阻塞分支**在 `registry.waitForUser(...)` **之前**经既有 `onUpdate`（B-6）通道下发一次 `base.actions`（提议时刻快照，含 `deliveryPlan`） |
| 修改 | `services/pi-runtime/src/tools/canvas-write.test.ts`：新增 4 条用例（前置下发 / 非阻塞逐字节不变 / 门禁短路不下发 / `onUpdate` 抛错不炸主链路） |

**严格只改 `services/pi-runtime`**：Nest 侧（propose 产出点 / `extractCanvasActions`）与前端投影
（`useProposalNodeData` / `deliveryPlanReceipt`）**零改动** ⇒ 沿用既有链路的既有语义，不新建任何机制。

### 10.2 实施内容

```ts
// 进阻塞等待之前：把提议时刻动作（含 deliveryPlan）经既有 B-6 onUpdate 通道下发一次
const proposeActions = extractActions(base);
if (proposeActions.length > 0) {
    try {
        onUpdate?.({
            content: [{ type: "text", text: JSON.stringify({ status: "proposed", nodeId: p.node_id }) }],
            details: { ok: true, actions: proposeActions },
        });
    } catch {
        /* 进度上报绝不在工具主链路上炸（progress-ticker 同纪律） */
    }
}
```

§4 的 4 条实施要点逐条落地：

| # | 要点 | 落地方式 |
|---|---|---|
| 1 | 时机在 `waitForUser` **之前** | 落点即 `registry.waitForUser(...)` 调用前一行；单测用「下发瞬间 `reg.hasPending("s1") === false`」把「前置」锁死（不是靠代码位置自证） |
| 2 | 只下发 `base.actions`，不动 `liveActions` | 只读 `base`；`liveActions` 的既有下发点（start 成功后）与既有语义**逐字节不变** |
| 3 | 重放幂等 | 载荷进 `events-journal` ⇒ 重连重放会再投一次；`mergeNodeData` 是键级 merge ⇒ 幂等；守卫 1/2 挡住对终态节点的状态回写 |
| 4 | `deliveryPlan` 回写保护 | 已在 `CLIENT_FORBIDDEN_NODE_DATA_KEYS` ⇒ 前端回写 diff 不会把它带回去，无需额外处理 |

### 10.3 端到端通道核验（逐跳代码出处，非推断）

| # | 跳 | 出处 |
|---|---|---|
| 1 | Nest propose 产出的动作**含** `deliveryPlan` | `apps/server/src/agent/agent-canvas-tools.service.ts`：`inlineDataPatch.deliveryPlan = normalizedPlan` ⇒ `actions[0].payload.data = { status:'pending_confirm', proposalEpoch, ...inlineDataPatch }` |
| 2 | runtime 取到该动作 | `canvas-write.ts`：`base = await client.post("/agent/internal/propose-generation", …)` ⇒ `extractActions(base)` |
| 3 | `onUpdate` 载荷进入事件 | vendor `pi-agent-core`：`publishUpdate(partial)` ⇒ `tool_update` 事件**整包携带** `partialResult`（含 `details`） |
| 4 | 事件名归一 | `services/pi-runtime/src/session-manager.ts` 的 `EVENT_MAP`：`tool_update` → `tool_execution_update` |
| 5 | Nest 提取并派生 `canvas_action` | `apps/server/src/agent/pi-runtime/pi-events.ts` 的 `extractCanvasActions` update 分支读 `event.data.partialResult.details.actions`；`CanvasActionSchema.payload.data` 是 `z.record(z.unknown())` ⇒ `deliveryPlan` **不会被 zod 丢弃** |
| 6 | 前端落地 | `apps/web/src/composables/useCanvasActions.ts` 的 `applyActionsToFlow` ⇒ `@lnkpi/shared` 的 `applyCanvasActions` ⇒ `mergeNodeData`（键级 merge） |
| 7 | 收据渲染 | `apps/web/src/composables/useProposalNodeData.ts`：`d.deliveryPlan !== undefined` ⇒ `validateDeliveryPlan` ⇒ `deliveryPlanReceipt` ⇒ 提议卡 `<div v-if="proposalReceipt(part.nodeId)" data-test="delivery-receipt">` |

⇒ **零新增通道**：与 `ask-user.ts` 的「进等待前下发卡片载荷」先例、以及本工具自己的 start 快照先例完全同构。

### 10.4 单测（4 条；TDD：先红后绿）

| 用例 | 判据 |
|---|---|
| 阻塞分支在**进入等待之前**已下发含 `deliveryPlan` 的 `update_node` | `updates[0].details.actions` 逐字节等于提议时刻动作；且下发瞬间 `reg.hasPending("s1") === false`；且后续 live 快照不夹带 `pending_confirm`/`deliveryPlan` |
| 非阻塞路径（B-5 off）行为逐字节不变 | 零 `onUpdate`；`details.actions` 仍等于提议时刻动作 |
| 门禁短路（`confirmed=false`）不下发 | 零 `onUpdate` |
| `onUpdate` 抛错不炸主链路 | 工具仍正常 resolve（`confirmed=true`） |

**红阶段实测**：改代码前第 1 条用例失败，且失败原因正是缺陷本身 —— `updates[0]` 拿到的是
`{status:'generating'}` 的 live 快照（当时**唯一**会发的 onUpdate），而非含 `deliveryPlan` 的提议时刻动作。

门禁：`services/pi-runtime` 全量 **2283/2283 通过**；`tsc --noEmit` 通过；
`verify:details` / `verify-tool-contract` / `verify-tool-tiering` 全通过。

### 10.5 行为变化（生产复测须盯的三点）

1. ⭐ **提议节点的 `status:'pending_confirm'` 现在会实时到画布**（此前阻塞分支下前端从未收到该状态，
   节点一直显示 draft）。这是**事实对齐**（节点此刻确实待确认），但属**可观测行为变化**，复测时须确认
   节点状态显示与确认卡不打架。
   - ⭐ **方向与既有修复一致（不是新副作用）**：`apps/web/src/composables/useCanvasActions.ts` 的
     `deriveProposeConfirmAnchor` 注释明写「覆盖『update_node{pending_confirm} 随 tool_result 迟到』的整个
     窗口期（**2026-10-29 生产事故：等待期节点恒 draft ⇒ 确认面 / 磁贴提议内容全部消失**）」⇒ 前端早就
     期待这条动作，2026-10-29 的补救是加 `'part'` 锚兜底；本单让该动作**提前到达**（等回 2026-10-29 事故前的
     预期时序），`'status'` 锚在等待期即可用。
   - 连带影响：画布节点组件（`CanvasNodeImage/Audio/Video`）的待确认态会真实显示；选区批量生成会把待确认
     节点判为 `pending_confirm` 阻断（此前是 draft 不阻断）——语义更正确（待确认节点本就不该被批量生成）。
2. 收据渲染**仍受两个既有闸门约束**：提议卡未折叠（`proposalFolded(nodeId)` 为假）+ `deliveryPlan`
   通过 `validateDeliveryPlan`。§7.2 的「Auto 授权下一闪即逝」**第二重问题不在本单范围**。
3. **无副作用面**：本单只动 runtime 工具层，不改 Nest / 前端 / 落库 / 计费；`mergeNodeData` 键级 merge 幂等，
   守卫 1/2 挡住对终态节点的状态回写；重连重放会再投一次但不产生二次效果。

### 10.6 部署提醒（⛔ 不随 api 部署自动上线）

`services/pi-runtime/**` **不在 `deploy.yml` 的 paths include 里** ⇒ 合并本单**不会**自动部署 pi-runtime。
上线须另走 `runtime-deploy.yml`（`workflow_dispatch`，tag = 合并后的 commit sha）；
真版本核验：`curl http://127.0.0.1:30100/healthz`（CVM 侧）。

### 10.7 生产复测判据

```bash
LNKPI_BASE_URL=http://119.29.173.89:8888 LNKPI_JWT_SUB=<探针账号 userId> \
LNKPI_SHOT_DIR=/tmp/lnkpi-receipt-probe node scripts/prod-delivery-receipt-probe.mjs
```

| 判据 | 期望（修复后） |
|---|---|
| `verdict.receiptRendered` | `true`（修复前 `false`） |
| `verdict.verified` | `true`（收据渲染 + plan 落库 + beats 全为 string 三条件同时成立） |
| **`reloadCompare.before.receiptFound`** | **`true`**（⭐ 决定性：reload **之前**就有收据 ⇒ 前端 store 已含 `deliveryPlan`；修复前为 `false`） |
| `reloadCompare.after.receiptFound` | `true`（reload 后仍可见，与修复前一致） |

反向交叉验证（可选）：`ASK_USER_BLOCKING=off` 时收据**本就**应出现（§3.4 的差异预测）⇒ 两条路径一致即闭环。
