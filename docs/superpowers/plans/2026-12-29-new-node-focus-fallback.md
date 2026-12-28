# 新建节点自动聚焦静默失败修复实施计划

> 规格：`docs/superpowers/specs/2026-12-29-new-node-focus-fallback-design.md`
> 分支：`fix/new-node-fitview-fallback`（基于 `origin/master` = `d245a36b1`）
> 合并 / 部署 / 生产取证需单独授权。

## 1. 第一原则核对

| 项 | 结论 |
|---|---|
| 等价物检索 | 见规格 §3：`getTransformForBounds`（`@vue-flow/core` 公开出口）与 `getNodeSize`（本项目既有）均已存在 |
| 接线优先 | 不新建视口引擎；只把既有 `fitView` 失败出口接到 `getTransformForBounds` + `setViewport` |
| 禁造数 / 禁自报 | 判据以实际 `setViewport` 调用与视口数学为准，不以 `locateFlash` 或 `selected` 冒充聚焦成功 |

## 2. 实施步骤

1. **P0 规格与分支**：本规格 + 本计划 + worktree 分支（已完成）。
2. **P1 纯函数与接线器**：新增 `apps/web/src/composables/useCanvasNodeFocus.ts`
   - `computeFocusViewport(nodes, viewSize, options)`：`getNodeSize` 求包围盒 → `getTransformForBounds`
   - `focusNodesInViewport(flow, allNodes, ids, viewSize, options)`：`fitView` 优先、falsy 则兜底 `setViewport`
   - 泛型 sink 类型兼容 `vueFlowRef.value`（InstanceType<typeof VueFlow>）
3. **P2 接线**：`CanvasPage.vue` 三处 `fitView({nodes})` 改为 `await focusNodesInViewport(...)`：
   - `focusNodeById`（`:2070`）：成功后才 `triggerLocateFlash([id])`
   - `focusNodesByIds`（`:2090`）：成功后才 `triggerLocateFlash(valid)`
   - `handleAgentTurnComplete`（`:1968`）：用 `focusNodesInViewport` 替换裸 `fitView`
4. **P3 判据**：
   - 新增 `apps/web/src/composables/useCanvasNodeFocus.test.ts`（B-1/B-2/B-3）
   - 新增 `apps/web/src/pages/CanvasPage.newNodeFocusWiring.test.ts`（B-4/B-5）
   - 跑既有 `CanvasPage.mobileWalkthroughRound2.test.ts` / `CanvasPage.mobileEntryWiring.test.ts` / `CanvasPage.focusNodeQuery.test.ts` 防回归
5. **P4 验证**：定向 vitest → `vue-tsc -b` → 6 处变异自检 → 提交开 PR。
6. **P5 授权后**：合并 → 盯 deploy.yml → 生产 CDP 三入口复测（transform 改变 + 新节点在视口内）。

## 3. 验证口径

- **本地**：`NODE_OPTIONS= ./node_modules/.bin/vitest run <目标文件>` + `./node_modules/.bin/vue-tsc -b --pretty false`
- **变异自检**：用脚本把 `focusNodesInViewport` 的兜底分支与 `CanvasPage` 接线逐个还原成缺陷形态，断言目标判据精确转红，且脚本 finally 回读恢复原文
- **生产 CDP**：复用 `/tmp/pr1174-create-focus-probe-v3.mjs`（三入口真实鼠标事件 + 60ms 高频采样 transform + 节点视口内外判定），确认三入口 `transformChanged=true` 且新节点进入视口
