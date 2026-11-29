# 实施计划：节点生成状态投影修复（D2/D3/D4）

> 规格：`docs/superpowers/specs/2026-11-29-node-generation-projection-rca-and-fix-design.md`
> 基线：权威 master `7c37d154bc6a28ab0af321c9f8875ce37b86e565`（本地 7 文件 sha256 已核对全 MATCH）。
> 实施期推演修正：D1（gate 改动）为等价无操作，收敛为不改 gate（见规格 §4.1）。

## 改动清单（4 源文件 + 3 测试文件 + 2 文档）

| # | 文件 | 改动 |
|---|---|---|
| 1 | `apps/web/src/composables/useNodeGeneration.ts` | D2：`generateForNode` 分支 dispatch 前统一解绑 patch `{generationRecordId: null, errorCode: null, errorMessage: null}`（单一出处，覆盖 text/audio/image/video 全分支与全部入口） |
| 2 | `apps/web/src/utils/generationPollScope.ts` | D3 纯函数：`isRecordNewer` / `pickLatestRecordByNode`（修最老赢）/ `mayApplyReconcileRecord`（pre-terminal 只放行同记录修复） |
| 3 | `apps/web/src/pages/CanvasPage.vue` | D3 接线：`reconcileMissingGenerationRecords` 的 `byNodeId` 改用 `pickLatestRecordByNode`；patch 前过 `mayApplyReconcileRecord` |
| 4 | `apps/server/src/sessions/sessions-canvas-node-status.service.ts` | D4：`reconcileTerminal` 增加 `incomingCreatedAt` 参数 + 事务内 bound 记录排序守卫；新增返回分类 `skipped_stale` |
| 5 | `apps/server/src/studio/generation-reaper.service.ts` | D4 配套：B2 扫描 select 增加 `createdAt` 并传入 `reconcileTerminal` |
| 6 | `apps/web/src/utils/generationPollScope.test.ts` | 新建：最老赢复现 / 新者赢 / mayApplyReconcileRecord 全分支 |
| 7 | `apps/web/src/composables/useNodeGeneration.startUnbind.test.ts` | 新建：静态契约——unbind patch 单一出处、先于四分支 dispatch |
| 8 | `apps/server/src/sessions/sessions-canvas-node-status.service.test.ts` | 扩展：bound newer → skipped_stale / bound older → applied / bound 缺失 fail-open / 同 id → applied / 无 createdAt 参数（旧调用方）→ 行为不变 |

## TDD 顺序

1. RED：三个测试文件先写先跑，确认以「能力缺失」方式失败。
2. GREEN：按 1→4 最小实现，逐个跑绿。
3. 变异验证（每条断言须能红）：M1 删 D2 解绑行 / M2 破坏 pickLatestRecordByNode 排序 / M3 破坏 mayApplyReconcileRecord 守卫 / M4 删 D4 排序守卫。
4. 定向测试：web 5 文件 + server 2 文件（4 核纪律，不跑全量）。
5. 构建：`pnpm -r build`（后台，长超时）。
6. PR：按 delivery.md REST 模板从权威 master 构建（blob→tree→commit→ref→PR），compare 逐路径核对；合并-部署-生产取证-复测单独授权。

## 实施期变更记录（CI 驱动的两轮修正）

1. **D2 语义细化（既有行为测试对撞）**：CI web 全量 1 红——既有测试
   `keeps existing generationRecordId when structured error omits taskId` 钉死
   「再生成失败不得抹掉上一条绑定」。裁定：两个语义都正当（新记录可采纳 + 旧绑定
   不得丢），解绑改为**意图窗口语义**：尝试在拿到新记录前死亡 ⇒ patchGenerationError
   恢复 previousRecordId（仅节点当前无绑定时；taskId 权威分支优先；resolveStudioRecord
   已绑新 id 后抛错不得覆盖）。既有测试更新为新契约（restores previous …）。
   ⚠️ 教训：改 composable 必须把它的整份测试文件纳入定向跑——首轮漏跑
   `useNodeGeneration.test.ts`，是 CI 兜住的。
2. **V2 棘轮（pc-canvas-legacy-scope）**：CanvasPage.vue +19 行触发行数漂移。
   按既有协议（plans 2026-11-19/20 先例）同步 `scripts/fixtures/pc-canvas-legacy-manifest.json`
   的 CanvasPage.vue 行数 6892 → 6911（只写实测值），本地 `verify-pc-canvas-legacy-scope.py`
   ALL_PASS。

## 最终 PR 文件面（12 路径）

规格/计划原 10 路径 + `apps/web/src/composables/useNodeGeneration.test.ts`（契约更新）+
`scripts/fixtures/pc-canvas-legacy-manifest.json`（V2 棘轮实测值）。

## 明确不做（防顺手改）

- 不动 `generationPollGate.ts`（回归锚）。
- 不动 P1（排队可见性 / 409 幂等）与 P2（stale-object / flush 时序）——独立立项。
- 不新增任何数据字段、不改状态枚举、不动 UI 结构。
