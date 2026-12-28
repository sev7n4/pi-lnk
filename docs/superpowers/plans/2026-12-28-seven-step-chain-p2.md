# 七步创作链路 P2 实施计划：成片降级与回溯

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 S7 接到既有 `DeliveryExecution` / `DeliveryRunnerService` 的 4 步 tick 上并统一渲染关闭时的降级交付口径，补齐回溯影响面 UI、审片报告与有界自动重跑端到端取证，满足 AC-6 / AC-7 / AC-8 / AC-12。

**Architecture:** 编排层仍只做阶段准入、事实组装与合规画布写入；S7 的付费执行与降级判定完全复用既有 `DeliveryRunnerService` / `decideRunnerStep` / `decideRepair`（G-2 硬编码降级规则），不新建渲染或合成通道；降级诚实性判据复用 `isVideoTimelineRenderEnabled` 单一来源。

**Tech Stack:** TypeScript、NestJS、Vue 3、Vitest、`@lnkpi/shared`；墨流 Ink Flow L2/L3 设计令牌。

**Spec:** `docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md` §5.2 / §5.3 / §6.2 / §7.2 AC-6/7/8/12 / §12（P2 行）。前置：P1（`storyboardToClips` + S5/S6 接入）。

**基线 / 分支约定:** `origin/master` + P1 增量；分支 `feat/creation-chain-p2`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints（第一原则声明）

- 等价物检索结论（已回代码核实）：
  1. S7 执行器 = `apps/server/src/agent/delivery-runner.service.ts:257 tick({sessionId,userId,nodeId})` + `delivery-execution.service.ts:157 start` —— **直接接线，不重写 4 步执行器**；
  2. 降级判定 = `packages/shared/src/deliveryRunner.ts decideRunnerStep` + `deliveryRepair.ts decideRepair`（G-2 已上线硬编码降级规则）—— **零新增降级分支**；
  3. 渲染开关单一来源 = `packages/shared/src/videoTimelineRenderCapability.ts isVideoTimelineRenderEnabled` —— **不另读 env 或前端构建期变量**；
  4. 影响面纯函数 = `packages/shared/src/creationChain.ts chainImpact` + `creationChainStep.ts decideChainStep`（P0 已建）—— **接线取证，不重写第二份口径**；
  5. 确认门 = `PendingInterruption`（`isScriptFreezeApproved`）+ `POST /confirm` —— **复用，不新建确认表**。
- 接线优先于新建：`CreationChainService` 可选注入 `DeliveryRunnerService`（依赖单向，不成环）；`ChainStageDirective` 扩展既有字段承载 S7 降级交付说明单/审片报告，不新建执行器框架。
- 禁造数 / 禁自报：S7 的 `DeliveryPlan` 必来自 S6 真实锚点，`artifactHash` 取真实落库内容摘要；渲染关时不得出现渲染成片节点、不得声称已出片。
- 裁决 3/4：本路线图内 `VIDEO_TIMELINE_RENDER_ENABLED` 保持 `false`；S7 永不自动重跑；S5 自动重跑零 `run_*`；非付费阶段有界自动重跑上界 3 次（事务级 `autoRerunCount`）。
- 判据纪律：核心 AC 做变异自检；提交前 `tsc --noEmit`（shared/server/web 各一次）；`NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；全量 vitest 不并发 Bash。

## Review Focus

1. **S7 绕过硬门②直接 tick 或自动重跑触发付费 `run_*`** ⇒ `needs_repair`/`handoff`，副作用 spy 零调用（AC-7/12）。
2. **渲染关时文案声称「已出片」或产出渲染成片节点** ⇒ 诚实性断言必红（AC-8）。
3. **有界自动重跑只测上界内推进、不测达上界停派发** ⇒ 双向判据（命中 ≤3 且达 3 后 `needs_repair` + 零后续派发）。
4. **S4 回溯后自动越过剧本冻结硬门** ⇒ 必须 `confirmHardStage('S4')` 且 `pendingScriptFreezeApproved` 为真（AC-11/12）。
5. **S7 节点没有合法 `DeliveryPlan` 锚点就被当成 S7 完成** ⇒ 锚点核验必红（AC-1/6）。

---

### Task 1: S7 复用 DeliveryExecution tick + 降级交付与审片报告（server）

**Files:**
- Modify: `apps/server/src/agent/creation-chain.service.ts`
- Create: `apps/server/src/agent/creation-chain.p2.test.ts`
- Modify: `apps/server/src/sessions/canvas-write-governance.test.ts`（仅在新增写点签名需要登记时）

**Interfaces:**
- Consumes: `DeliveryRunnerService.tick`、`DeliveryExecutionService.start`、`validateDeliveryPlan`、`deliveryPlanDigest`、`isVideoTimelineRenderEnabled`。
- Produces: S7 `dispatch` 分支接线与降级交付/审片报告锚点。

**Contract:**
- S7 `dispatch` 前必须存在 S6 真实 `delivery_plan` 锚点且 `validateDeliveryPlan` PASS，否则 `markRepair(chainId,'S7','missing_delivery_plan_anchor')`；
- S7 `dispatch` 且 `confirmed===true`（硬门②已确认）时，若注入了 `DeliveryRunnerService`，按 S6 计划锚点调用 `runner.tick({ sessionId, userId, nodeId })` 驱动既有 4 步；**仅 `dispatch` 可调用，autoRerun 永不可达**（S7 不在 `CHAIN_AUTO_RERUN_ELIGIBLE`）；
- `isVideoTimelineRenderEnabled()` 为 false 时：
  - S7 产物节点文案必须包含「逐镜素材」「timeline 草稿」「说明单」并明示「渲染开关未启用，未出片」；禁止「已出片 / 已合成 / 成片已导出」；
  - 落「审片报告」节点（由 S7 directive 提供真实报告正文，服务只核验与落库，不自造审片结论），同样遵守诚实性断言；
- 开关为 true 且用户确认后，才允许出现渲染成片节点（本路线图内开关保持 false，测试双态覆盖）。

- [ ] **Step 1: 写失败测试（AC-6 / AC-8）**
  - 无 S6 `DeliveryPlan` 锚点 ⇒ S7 `needs_repair` 且 `runner.tick` 零调用；
  - 硬门②已确认 + 合法 S6 锚点 ⇒ `runner.tick` 被调用一次，S7 落降级交付与审片报告节点；
  - 渲染关时产物文案诚实性断言；`awaiting_user` 确认后下一 tick `running` 推进；
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 写最小实现**
- [ ] **Step 4: 单文件 vitest + `tsc --noEmit`**

---

### Task 2: 有界自动重跑与付费隔离端到端取证（shared + server）

**Files:**
- Modify: `apps/server/src/agent/creation-chain.p2.test.ts`（或新建 `creation-chain.rerun.test.ts`）

**Contract / 判据（AC-7 / AC-12 双向）:**
- `chainImpact(plan, 'S4')` 闭包含 S5/S6/S7 不含 S1/S2/S3；`autoRerunStages ⊆ {S2,S3,S5,S6}`；`manualConfirmStages` 含 S7；
- `applyImpact('S4')` ⇒ S5/S6/S7 标 stale；连续 tick 中 S5/S6 在 `autoRerunCount ≤ 3` 内实际自动重跑并推进，达到上界后转 `needs_repair` 且**零后续自动派发**；
- S7 stale 恒返回 `handoff('execution_confirm_required')`，`paid.runGenerate` 与 `runner.tick` 零调用；
- S5 autoRerun 下零 `runGenerate` 调用；
- 受影响 S4 未确认冻结批准时 `confirmHardStage('S4')` 拒绝，不得自动越过硬门①；
- 变异自检：把 `CHAIN_AUTO_RERUN_MAX` 改为 `Infinity` 或删上界守卫 ⇒ 上界用例必红。

- [ ] **Step 1: 写失败测试**
- [ ] **Step 2: 写最小实现（若仅需接线修正）**
- [ ] **Step 3: vitest + 变异自检**

---

### Task 3: UI 影响面预览全阶段开放 + 降级口径（web）

**Files:**
- Modify: `apps/web/src/components/workflow/CreationChainStrip.vue`
- Create/Modify: 相关组件测试（若有）

**Contract:**
- 开放 S5/S6/S7 真实状态展示与回溯影响面入口（S1–S6 均可预览），去掉 P0 占位遮罩；
- S7 状态标签标「降级交付：逐镜素材 + timeline 草稿 + 说明单」，渲染开关关闭时明示「未出片」，不声称已出片；
- 色值只用墨流 L2/L3 令牌，不改移动端编排归属；跑 `design-token.test.ts`。

- [ ] **Step 1: 写测试/断言**
- [ ] **Step 2: 修改组件**
- [ ] **Step 3: vitest + `tsc --noEmit`**

---

### Task 4: skills 降级口径统一 + 回归

- [ ] 修订 `skills/drama-storyboard/SKILL.md`、`skills/drama-motion-video/SKILL.md`、`skills/drama-qc-review/SKILL.md` 中与 `video-timeline-editing 1.1.0` 矛盾的「平台无成片剪辑/合成/导出能力」句，统一为「渲染开关关闭时交付逐镜素材 + timeline 草稿 + 说明单，不得声称已出片；开关开启且确认后才交付成片节点」；**`skills/commercial-video-planning/SKILL.md` 零改动**；
- [ ] 全量 shared/server/web vitest + `tsc --noEmit` 三包；
- [ ] 变异自检汇总与 PR 正文取证记录。
