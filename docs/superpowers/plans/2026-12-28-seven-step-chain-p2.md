# 七步创作链路 P2 实施计划：成片降级与回溯

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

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

- [x] **Step 1: 写失败测试（AC-6 / AC-8）**
  - 无 S6 `DeliveryPlan` 锚点 ⇒ S7 `needs_repair` 且 `runner.tick` 零调用；
  - 硬门②已确认 + 合法 S6 锚点 ⇒ `runner.tick` 被调用一次，S7 落降级交付与审片报告节点；
  - 渲染关时产物文案诚实性断言；`awaiting_user` 确认后下一 tick `running` 推进；
- [x] **Step 2: 运行测试确认失败**
- [x] **Step 3: 写最小实现**
- [x] **Step 4: 单文件 vitest + `tsc --noEmit`**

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

- [x] **Step 1: 写失败测试**
- [x] **Step 2: 写最小实现（若仅需接线修正）**
- [x] **Step 3: vitest + 变异自检**

---

### Task 3: UI 影响面预览全阶段开放 + 降级口径（web）

**Files:**
- Modify: `apps/web/src/components/workflow/CreationChainStrip.vue`
- Create/Modify: 相关组件测试（若有）

**Contract:**
- 开放 S5/S6/S7 真实状态展示与回溯影响面入口（S1–S6 均可预览），去掉 P0 占位遮罩；
- S7 状态标签标「降级交付：逐镜素材 + timeline 草稿 + 说明单」，渲染开关关闭时明示「未出片」，不声称已出片；
- 色值只用墨流 L2/L3 令牌，不改移动端编排归属；跑 `design-token.test.ts`。

- [x] **Step 1: 写测试/断言**
- [x] **Step 2: 修改组件**
- [x] **Step 3: vitest + `tsc --noEmit`**

---

### Task 4: skills 降级口径统一 + 回归

- [x] 修订 `skills/drama-storyboard/SKILL.md`、`skills/drama-motion-video/SKILL.md`、`skills/drama-qc-review/SKILL.md` 中与 `video-timeline-editing 1.1.0` 矛盾的「平台无成片剪辑/合成/导出能力」句，统一为「渲染开关关闭时交付逐镜素材 + timeline 草稿 + 说明单，不得声称已出片；开关开启且确认后才交付成片节点」；**`skills/commercial-video-planning/SKILL.md` 零改动**；
- [x] 全量 shared/server/web vitest + `tsc --noEmit` 三包；
- [x] 变异自检汇总与 PR 正文取证记录。

---

## 验收取证（2026-12-28）

### 类型面（vitest 不覆盖 ⇒ 必须单独跑）

| 包 | 命令 | 结果 |
|---|---|---|
| shared | `pnpm --filter @lnkpi/shared exec tsc --noEmit` | ✅ exit 0 |
| server | `pnpm --filter @lnkpi/server exec tsc --noEmit` | ✅ exit 0 |
| web | `pnpm --filter @lnkpi/web exec tsc --noEmit` | ⚠️ 281 条错误，**与 master 基线逐条完全一致**（`diff` 空）⇒ 零新增 |

> ⚠️ 踩坑：worktree 里 `services/pi-runtime/node_modules` 未安装 ⇒ shared 的 `tsc`
> 报 `TS2307: Cannot find module 'typebox'`（跨包 `planChangeSet.parity.test.ts`
> 引到 pi-runtime）。**不是代码回归**，是 worktree 安装缺口；补链
> `services/pi-runtime/node_modules` 后转绿。

### 测试面

| 范围 | 结果 | 基线对照 |
|---|---|---|
| shared 全量 | ✅ 96 文件 / 1161 测试 | master 95 文件 / 1155 测试 ⇒ **+1 文件 +6 测试**（`storyboardToClips` 5 + `storyboardBeatContract` 1）|
| server 全量 | ⚠️ 336 文件，8 失败文件 | 7 个是 `*.sqlite.integration.test.ts`（hook 超时/原生 sqlite 缺失）+ 1 个出网 `api.deepseek.com`；**同批文件在 master 上同款失败**，且文件内容与 master 逐字节一致 ⇒ 零回归 |
| web 全量 | ✅ 601 文件 / 4955 测试 | 分 6 块跑（broker 单次读上限 8192 ⇒ 整跑会崩）；`ProviderConfigDialog` 一例为并发下 5s 超时，**单跑通过（2.5s）**且与 master 逐字节一致 |
| server 链路条 | ✅ 48 测试（p1 12 + p2 4 + rerun 9 + service 23）| — |
| web 链路条 | ✅ 21 测试（strip 14 + interaction 7）| — |
| web 设计令牌 | ✅ 99 测试（`design-token.test.ts`）| P2 改过 UI ⇒ 按 Task 3 必跑 |

### 静态门禁

`pnpm verify-drama-render-degrade-contract`（新增）✅ · `pnpm verify-storyboard-beat-contract` ✅
（同步两处版本 pin 0.7.0→0.7.1 / 0.9.0→0.9.1）· `verify-spec-figures` ✅ · `verify-links` ✅
· `verify-drama-b-docs` ✅ · `verify-drama-s3-layer` ✅

### 变异自检汇总（2026-12-28 实测，驱动器 `/tmp/mutation-selftest.py`）

方法：逐条把**生产代码**改回缺陷形态 ⇒ 目标判据必须转红 ⇒ 改完**回读校验**并恢复原文件
（变异脚本挂 SIGTERM 处理器，避免被杀后残留污染后续结论）；直接执行
`./node_modules/.bin/vitest` + JSON reporter 取失败用例名 + `numTotalTests > 0` 健全性校验。

| # | 变异（改坏生产代码） | 实测 |
|---|---|---|
| M01 | S5 机检输入缺失守卫失效 | 🔴 命中「S5 缺机检输入」 |
| M02 | `validateStoryboardTable` 校验失效 | 🔴 命中「Σbeat ≠ 时长」 |
| M03 | 空资产清单放行 | 🔴 命中「资产清单为空」 |
| M04 | 资产节点存在性校验失效 | 🔴 命中「资产节点不存在」 |
| M05 | 资产节点类型校验失效 | 🔴 命中「资产节点类型非 image/text」 |
| M06 | 绑定目标越界放行 | 🔴 命中「绑定目标不在资产清单内」 |
| M07 | `modelKey` 覆盖检查失效 | 🔴 命中「modelKey 与 S5 不一致」 |
| M08 | `delivery_plan` 漂移检查失效 | 🔴 命中「内容漂移」 |
| M09 | `storyboard_table` 漂移检查失效 | 🔴 命中「镜头表与正文不一致」**（首轮为绿 ⇒ 补判据后转红）** |
| M10 | S7 缺 `DeliveryPlan` 锚点放行 | 🔴 命中「锚点缺失」 |
| M11 | 降级诚实性检查整体失效 | 🔴 命中「声称已出片」**（首轮变异只关半边条件 ⇒ 补全后转红）** |
| M12 | S7 不再调用 `DeliveryRunnerService.tick` | 🔴 命中「复用 tick」 |
| M13 | 自动重跑上界守卫失效 | 🔴 命中「达上界转 needs_repair」 |
| M14 | S7 被塞进自动重跑集合 | 🔴 命中「S7 永不进入自动重跑集合」 |
| M15 | `chainImpact` 付费过滤被去掉 | 🔴 命中「付费阶段永不进 autoRerunStages」**（首轮为绿 ⇒ 补判据后转红）** |

⇒ **15/15 变异全部转红**。

### 首轮假绿的三条 ⇒ 补判据（不是改判据）

| 假绿 | 根因 | 处置 |
|---|---|---|
| M09 绿灯 | `storyboard_table_drift` 守卫**无任何用例覆盖**（守卫在、判据不在） | 补「S5 directive 镜头表与落库正文不一致 ⇒ repair`storyboard_table_drift`」用例 |
| M11 绿灯 | 变异只把 `if (!A || B)` 改成 `if (false || B)` ⇒ **只关掉「须含三要素」半边**，「禁声称已出片」半边仍在 ⇒ 守卫实际未失效 | 变异改为**整段条件**替换（行级替换）⇒ 诚实性用例转红 |
| M15 绿灯 | 契约上 `paid === (stageId === 'S7')`（`creationChain.ts:99`）⇒ **S7 是唯一付费阶段**；而 S7 本就不在 `CHAIN_AUTO_RERUN_ELIGIBLE` ⇒ 付费过滤**恒等价于无**（与默认行为等价 ⇒ 是噪音不是防线） | 补「付费的 S5 ⇒ 不入 autoRerunStages」用例把该过滤**单独逼出来** |

### 门禁脚本自带自检

`scripts/verify-drama-render-degrade-contract.ts` 内置两层：
① 内存变异（3 份 skill × 3 个关键句 = 9 条）② 子进程注入变异文本。
子进程**转红原因必须命中被破坏的不变量**（否则判为假绿）；临时文件写在 `tmpdir()`，
**绝不改写被跟踪的 SKILL.md**（结束前回读比对）。

### 风险台账：波 2 复审后的未修项（2026-12-28）

| # | 未修项 | 口径 | 处置 |
|---|---|---|---|
| N1 | **交付失败补偿在崩溃路径上丢失** ⇒「S7 标 done 但未交付」在**进程崩溃**时仍可达 | 补偿 `markRepairAfterDeliveryFailure()` 在**事务外**；窗口**覆盖整个交付执行**（`start` + `runner.tick`，真实渲染可达**分钟级**），不是「提交 → 失败检测」的毫秒级间隔。非崩溃路径已由 F1-1/F1-2/F1-3 闭合 | **控制者裁决：本波不修**（修法要么拆掉「画布写 + 阶段 upsert 同事务」不变量，要么改 S7 tick 语义导致每 tick 重派发 S7）⇒ **转入 P3**；实现者报告 §6.3 已按真实窗口更正措辞 |
| I-6 | **生产可达性为零**：`setStageDirective` 零生产调用方（阶段执行器不存在）+ `CREATION_CHAIN_RUNNER_ENABLED` / `DELIVERY_RUNNER_ENABLED` 在 `deploy/`、`.github/` 零设置 | ⇒ AC-6 / AC-8 护栏目前**仅单测层可达** | **控制者裁决：不在 P2 内接线** ⇒ 待用户裁决是否在 P3 落地（最小面：真实阶段执行器 + 部署开关 + 端到端取证） |
| W-N3 | **审片报告靠内容标记识别 ⇒ 固有残余**：同一批产物里**多个都含审片标记**时，无法区分「哪个才是审片报告」 | 例：两个产物都同时含三要素与审片标记 ⇒ 配对判定成立（∃ r∈R、d∈D、r≠d）⇒ 判 `ok:true`；说明单 + 另一条「三要素 + 审片」类产物仍可充当审片报告 | **控制者裁决：不收紧**（收紧会重新引入 W-N1 的顺序依赖误伤：审片报告正文罗列三要素时会被误判）⇒ **如实登记为内容标记法的固有残余**，不是实现偏离 spec |

⇒ 三项均**不计入 P2 的「已修」**，实现者报告头部与 §6 已按如实口径登记（详见 `.superpowers/sdd/2026-12-28-seven-step-chain-p2/fix-wave-1-report.md` 的「修复波 2 / 修复波 3」两节）。
