# 七步创作链路 P1 实施计划：分镜与切片

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 S5 镜头表机检与 S6 切片确定性编译接入七步链，使「镜头表 → `DeliveryPlan.clips[]`」成为逐行对齐、零造数、零模型自报的可机检通路，满足 AC-4 / AC-5。

**Architecture:** 纯函数 `storyboardToClips` 下沉 `packages/shared`（调用既有 `validateStoryboardTable` / `validateDeliveryPlan` / `resolveVideoModelCapabilities`）；Nest 服务层只做事实组装、真节点核验与合规画布写入（`transactGovernedCanvasOps`），绝不自行生成业务正文。

**Tech Stack:** TypeScript、Vitest、NestJS、Prisma、`@lnkpi/shared`。

**Spec:** `docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md` §5.2 / §6.2 / §8.3 / §12（P1 行）/ §7.2 AC-4 / AC-5。

**基线 / 分支约定:** `origin/master`（`5c0226076`）；分支 `feat/creation-chain-p1`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints（第一原则声明）

- 等价物检索结论（已回代码核实）：
  1. 镜头表机检 = `packages/shared/src/storyboardBeatContract.ts:100 validateStoryboardTable(markdown,{maxDuration})` —— **直接调用，不重写校验器**；
  2. `duration.max` 真值 = `packages/shared/src/videoModelCapabilities.ts:38 resolveVideoModelCapabilities(modelKey, gatewayModelId).maxDuration` —— **接线，不硬编码秒数**；
  3. `clips[]` 数据结构与校验 = `packages/shared/src/deliveryPlan.ts:226 validateDeliveryPlan` / `deliveryPlanDigest` —— **复用，不新造 clip 结构**；
  4. 画布写 = `apps/server/src/sessions/canvas-op-write.ts transactGovernedCanvasOps` —— **唯一合法通道，不事务外 read-modify-write**。
- 接线优先于新建：`ChainStageDirective` 扩展既有注入口承载 S5 机检输入与 S6 编译输入；不新建第二套执行器框架，不新建资产库。
- 禁造数 / 禁自报：`nodeId` 必须命中真实画布节点 id；`artifactHash` 对 S6 取 `deliveryPlanDigest`；S6 的 `deliveryPlan` 必须等于从 S5 镜头表确定性重算的结果，拒绝 directive 自报计划。
- 裁决 3/4：S5 自动重跑禁触发 `run_*` 付费生图；`VIDEO_TIMELINE_RENDER_ENABLED` 本路线图内保持关闭。
- 判据纪律：每条核心 AC 做变异自检；vitest 只转译不类型检查，提交前 `tsc --noEmit`（shared/server/web 各一次）；命令 `NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`，全量 vitest 不并发 Bash。

## Review Focus

1. **S5 声称写完但镜头表 Σbeat ≠ 时长 / 超 `duration.max`** ⇒ 必须 `needs_repair` 且零画布写入（AC-4）。
2. **S6 自报一份与镜头表不一致的 `DeliveryPlan`，或凭空编造 `nodeId`** ⇒ 必须整链拒绝（`needs_repair`），不落 `node.data.deliveryPlan`（AC-5）。
3. **S5 自动重跑触发付费生图** ⇒ 副作用 spy 断言 `runGenerate` 零调用（裁决 4）。
4. **S6 产物 hash 用 directive 正文自报而非 `deliveryPlanDigest`** ⇒ 指纹不符必须被 `decideChainStep` 拦下（spec §6.1）。
5. **Vxx 分组连续镜与裸 Sxx 一镜一节点混排时行数/顺序/时长漂移** ⇒ 逐行对齐断言必须覆盖分组与裸镜两类。

---

### Task 1: `storyboardToClips` 确定性编译器（shared）

**Files:**
- Create: `packages/shared/src/storyboardToClips.ts`
- Create: `packages/shared/src/storyboardToClips.test.ts`
- Modify: `packages/shared/src/index.ts`（追加导出）

**Interfaces:**
- Consumes: `validateStoryboardTable` / `StoryboardTableVerdict`（`storyboardBeatContract.ts`）、`validateDeliveryPlan` / `DeliveryPlan` / `DeliveryClip` / `DELIVERY_PLAN_VERSION`（`deliveryPlan.ts`）、`resolveVideoModelCapabilities`（`videoModelCapabilities.ts`）、`TimelineExport`（`canvas/videoTimeline.ts`）。
- Produces: `StoryboardAssetNode`、`StoryboardNodeBinding`、`StoryboardToClipsInput`、`StoryboardToClipsResult`、`storyboardToClips(input): StoryboardToClipsResult`。供 Task 2 服务端 S6 阶段消费。

**Contract:**
```ts
export interface StoryboardAssetNode {
  id: string
  type: string
  data?: Record<string, unknown>
}
export interface StoryboardToClipsInput {
  storyboardTable: string
  /** 真实画布节点全集：nodeId 必须命中其中 id，否则整链拒绝 */
  assets: readonly StoryboardAssetNode[]
  /** 分组键（V01 / S01）→ 真实画布节点 id 的显式绑定；未绑定时按 assets[].data.shotId|videoNodeId 自动匹配 */
  nodeBindings?: Readonly<Record<string, string>>
  modelKey: string
  gatewayModelId?: string
  /** 显式能力上限（不传则取 resolveVideoModelCapabilities(...).maxDuration） */
  maxDuration?: number
  /** timeline.export 六字段真值；缺失或非法 ⇒ 拒绝（spec §8.3） */
  timelineExport: TimelineExport
  goal?: string
}
export function storyboardToClips(input: StoryboardToClipsInput):
  | { ok: true; plan: DeliveryPlan; verdict: StoryboardTableVerdict }
  | { ok: false; errors: string[] }
```
- 算法：由 `maxDuration` 调 `validateStoryboardTable` → 失败即返回其 errors；
- 逐 `verdict.groups`（有 `Vxx` 分组）与裸 `verdict.rows` 按**行序**产出 clip；
- 每个 clip 的 `nodeId` 从 `nodeBindings` 或 `assets[].data.shotId|videoNodeId` 解析，且必须命中 `assets` 中真实 id；任一键缺失/重复/不存在 ⇒ 返回 `errors` 并 `ok:false`；
- `beats` 为 `[start-end s] action` 字符串数组；`durationSec` 与镜头表逐项相等；`role` 取 `shotId` / `Vxx` 分组键；
- `timeline.sourceNodeIds` = 全部 clip 的 `nodeId` 按序；`timeline.export` 直接取入参；`budget.estimatedSeconds` = ΣdurationSec；`confirmKind: 'execution'`；`repairPolicy: 'auto_then_ask'`；
- 最终 `validateDeliveryPlan(plan)` 必须 `ok:true`，否则返回错误。

- [ ] **Step 1: 写失败测试（AC-4 / AC-5）**
  - 合法 11 列镜头表（含 `V01·S01` / `V01·S02` 分组 + 裸 `S03`），3 个真实资产节点，产出 plan 与镜头表逐行对齐、顺序一致、durationSec 相等、`validateDeliveryPlan` PASS；
  - 删一个真实节点 ⇒ 返回 `ok:false` 且错误含 `unknown_node_id`（禁造占位 id）；
  - 改镜头表一行 Beat/时长 ⇒ 输出 plan digest 必变（变异自检）；
  - `Σbeat ≠ 时长` 或超 `duration.max` ⇒ 返回 `ok:false` 且转调真实 `validateStoryboardTable` 的错误；
  - `timelineExport` 缺字段 ⇒ 返回 `ok:false`。
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 写最小实现**
- [ ] **Step 4: 跑测试 + `tsc --noEmit` 通过**

---

### Task 2: S5 机检接线 + S6 确定性编译接入（server）

**Files:**
- Modify: `apps/server/src/agent/creation-chain.service.ts`
- Create: `apps/server/src/agent/creation-chain.p1.test.ts`
- Modify: `apps/server/src/sessions/canvas-write-governance.test.ts`（仅在新增写点签名需要登记时）

**Interfaces:**
- Consumes: `storyboardToClips`、`validateStoryboardTable`、`resolveVideoModelCapabilities`、`validateDeliveryPlan`、`deliveryPlanDigest`、`isVideoTimelineRenderEnabled`。
- Produces: 扩展 `ChainStageDirective`：`storyboard?: { table: string; modelKey: string; gatewayModelId?: string; assetNodeIds: string[]; nodeBindings?: Record<string, string> }`、`deliveryPlan?: unknown`、`timelineExport?: TimelineExport`、`goal?: string`；S5/S6 阶段执行结果。

**Contract:**
- S5 `executeDirective` 前：若 `directive.storyboard` 存在，必调用 `validateStoryboardTable(table, { maxDuration: resolveVideoModelCapabilities(modelKey, gatewayModelId).maxDuration })`；不过 ⇒ `markRepair(chainId,'S5','storyboard_table_invalid')`，零画布写入；
- S5 资产/基准卡核验：`assetNodeIds` 每个 id 必须真实存在于画布节点且 `type` ∈ `['image','text']`；`nodeBindings` 的目标 id 必须全部在 `assetNodeIds` 内；缺失 ⇒ `markRepair(chainId,'S5','storyboard_asset_anchor_missing')`；
- S6 `executeDirective`：若 `directive.deliveryPlan` 存在，必须用 `storyboardToClips`（以 S5 阶段真实落库 `content` + `assetNodeIds`/`nodeBindings` + `timelineExport` 为输入）确定性重算，比对 `deliveryPlanDigest` 相等才允许落库；不等 ⇒ `markRepair(chainId,'S6','delivery_plan_drift')`；
- S6 画布 op 写 `data.deliveryPlan = plan`（同时 `data.content` 允许缺省，保留既有 `add_node/update_node` 合规通道），`artifactHash = deliveryPlanDigest(plan)`；若节点不存在或 `node.data.deliveryPlan` 实际落库与重算不一致 ⇒ `chain_artifact_mismatch` 并回滚；
- S5 自动重跑永不调用 `this.paid.runGenerate`（既有付费隔离已成立，补 spy 断言）。

- [ ] **Step 1: 写失败测试（AC-4 / AC-5 / 裁决 4）**
  - S5 非法镜头表 ⇒ `needs_repair` 且画布节点数不变；
  - S5 资产节点缺失 ⇒ `needs_repair`；
  - S6 自报漂移 `deliveryPlan` ⇒ `needs_repair`，`node.data.deliveryPlan` 不存在；
  - S6 合法确定性编译 ⇒ `node.data.deliveryPlan` 落库、`artifactHash === deliveryPlanDigest(plan)`、下一 tick `advance`；
  - S5 autoRerun 下 `paid.runGenerate` 零调用。
- [ ] **Step 2: 运行测试确认失败**
- [ ] **Step 3: 写最小实现**
- [ ] **Step 4: 单文件 vitest + `tsc --noEmit`（shared/server/web）**

---

### Task 3: 变异自检与全量回归

- [ ] 对「删 S5 `validateStoryboardTable` 调用」与「删 S6 digest 比对」两处做变异自检（信号处理器 + 改完回读验证 + 直接执行 `./node_modules/.bin/vitest` + JSON reporter），确认目标判据必红；
- [ ] 跑 shared 全量 vitest、server 相关单测与 `tsc --noEmit` 三包；
- [ ] 更新 `docs/README.md`（若需登记计划）。
