# 实施计划：G-2 D-1 规格降级（自动降 720p）

> 规格：`docs/superpowers/specs/2026-12-13-delivery-spec-degrade-design.md`。
> 用户拍板：D-1 规格降级 / 硬编码 1080p→720p / 自动降级 / 不改交付语义 / D-2 不做。
> 分支：从 master 开 `feat/delivery-spec-degrade`（独立 worktree），**不开在** G-1 系列分支上（本单不依赖 `replaceableNodeIds`）。

## 0. 第一原则：吃满上游三关（等价物检索结论表）

> 逐项摘录规格 §5，实施时逐条对照，违反即停。

| 需求 | 既有等价物 | 结论 |
|---|---|---|
| 降分辨率动作 | `TimelineOp.set_export{resolution:'720p'}` | 接线，不新建 |
| 触发规则 | `RepairContext.degradableSpec` + `decideRepair` 第 8 步 | 填值，不改判定 |
| 动作定义 | `REPAIR_ACTIONS.degrade_spec` | 复用 |
| 标注落点 | `DeliveryExecutionStep.detail` | 复用，不新增字段 |
| 草稿重置 | `timelines.edit({ops:[{op:'request_render'}]})` | 同一 service 同一 op |
| 步回可执行 | `execution.repair({key})` | 复用 A2 通路 |
| 计划指纹 | 不改 nodeId/plan | 无需重建事务 |

⇒ **零新建数据面 / 零新字段 / 零新 op**。

## 1. 前置核实（动手前）

- [x] 回读 `videoTimeline.ts` `set_export` allowlist 确含 720p；`video-timeline.service.ts` 默认 1080p。
- [x] 回读 `decideRepair` 第 5/8 步顺序（上界先于降级）、`repairActionsForStep` 不含 `degrade_spec`。
- [x] 已确认 `RunnerDraftView.exportSnapshot?: TimelineExport` 已存在且 `readDraftView` 已从草稿 `data.timeline.export` 读出 ⇒ **零新读取**，口径取 `draft.exportSnapshot?.resolution`。
- [x] 确认 `stripRepairWindowMarks` 只清 `repair#N`/`repairAt=`，`degraded:720p` 可存活（已读 `deliveryRepair.ts:628` ⇒ 成立；实施期变异验证）。

## 2. 实施步骤（TDD：先红后绿）

### T1 · 口径填值（shared 契约 + server 上下文）

- [x] **先写测试** `delivery-runner.service.test.ts` 追加 AC-G2-e：render+1080p ⇒ `degradableSpec={resolution:'720p',note}`；非 render / 非 1080p / 无草稿 ⇒ undefined。
- [x] `readDraftView` 补带 `resolution`（若缺）。
- [x] `buildRepairContext` ⑪ 由 `undefined` 改为按 §6.1 规则填值（取 `draft.exportSnapshot?.resolution`，零新读取）。
- [x] 跑测试转绿；`tsc --noEmit`（shared/server）。

### T2 · 执行器执行 degrade（打通执行分支）

- [x] **先写测试** 新增 `delivery-runner.spec-degrade.test.ts`：AC-G2-d（happy）/ f（720p 不再降）/ g（中途失败 fail-closed）/ h（标注保留）。
- [x] 在 `runRepair` 预判分支（line 440）把 `degrade` 从 `handoffNow` 改为新的 `applyDegrade()`：
  - `set_export(resolution:'720p')`（幂等）；
  - `request_render` 重置草稿；
  - `execution.repair({key})` 重置失败步（消耗 `repair#N`，纳入上界）；
  - 步 `detail` 追加 `degraded:720p`（走既有 `advance`/`repair` detail 通道）。
  - 中途任一失败 ⇒ 返回 fail-closed（不推进、不谎报）。
- [x] 在 `applyRepair`（line 578）的 `degrade` 兜底分支同步（两处口径一致，用同一 `applyDegrade`）。
- [x] shared `stripRepairWindowMarks` 确认保留 `degraded:720p` 标记（AC-G2-h；若被清则调整标记格式）。
- [ ] 跑测试转绿。

### T3 · shared 判定层补判据

- [x] `deliveryRepair.test.ts` 补 AC-G2-a/b/c 断言（note 口径、上界优先）。
- [x] 跑 shared 全量。

### T4 · 变异自检

- [x] 写 `~/.workbuddy/probes/g2_spec_degrade_mutation.py`（规格 §8 的 6 条变异），挂信号处理器 + 回读 + JSON reporter + 还原基线绿。
- [x] 实测 6/6 转红 + 4 基线绿。

### T5 · 全量 + 类型 + 规格校验

- [x] shared / server 全量 vitest。
- [x] `tsc --noEmit`（shared / server）；若 web 未改可略 `vue-tsc`。
- [x] `pnpm verify-spec-figures`（本单两份新文档）。
- [ ] ⚠️ server 全量可能出现 SQLite hook 超时（环境性）⇒ 用干净 worktree 基线对照确认为非回归（沿用 G-1b 方法）。

### T6 · 提交 + PR（不合并）

- [ ] 提交 `feat(delivery): G-2 D-1 规格降级 —— 重试耗尽后自动降 720p 重渲`。
- [ ] 推分支 + 开 PR（base=master，本单独立不 stack）。
- [ ] stacked/直 PR 的 CI：若自动 CI 未触发则 `gh workflow run ci.yml --ref <branch>` 手动 dispatch 并盯全绿。
- [ ] ⛔ 合并/部署/生产取证/UI 复测需用户单独授权。

## 3. 完成定义

- [ ] 9 条判据（AC-G2-a~h + 变异）全绿，且变异证明咬得住。
- [ ] 类型面（tsc）+ 规格面（verify-spec-figures）全绿。
- [ ] PR CI 全绿。
- [ ] 未合并/未部署（等授权）。

## 4. 风险与护栏

- **语义风险**：降分辨率虽 `altersSemantics:false`，但用户拿到的是 720p 而非 1080p ⇒ 必须在步 `detail` + 卡片可见处标注，禁静默降级。
- **上界风险**：降级必须消耗 `repair#N` 并受第 5 步约束；若漏计 ⇒ 突破 `REPAIR_MAX_COUNT`。
- **幂等风险**：720p 后不得再降；`set_export` 同值幂等。
- **接线风险**：degrade 执行有两处（`runRepair` 预判 + `applyRepair` 兜底）⇒ 必须共用同一 `applyDegrade`，禁两处各写一份。
