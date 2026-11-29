# 实施计划：视频结算节点回写 + 终态记录发散对账（2026-11-29）

规格：`docs/superpowers/specs/2026-11-29-video-settle-node-rebind-design.md`
分支：`fix/terminal-record-node-rebind`（worktree `.worktrees/terminal-record-node-rebind`）

## 步骤

| # | 动作 | 判据 |
| --- | --- | --- |
| 1 | TDD：先写 `sessions-canvas-node-status.service.test.ts` 新用例（R1/R2/R3） | 未实现时 RED |
| 2 | 实现 `mergeNodeData` 新记录投影旁路 + completed 优先（纯函数 `isLegitimateNewRoundProjection` 导出） | 用例 1 全绿 |
| 3 | TDD：`reconcileTerminal` 发散回绑用例（R5）→ 实现（含绑定记录回读与 completed 优先） | 用例 2 全绿 |
| 4 | TDD：`generation-reaper.service.test.ts` 补 select（url/createdAt）与发散修复断言 → 改 reaper 传参 | 用例 3 全绿 |
| 5 | TDD：studio video settle 测试断言 `syncAgentNodeStatus` 调用 → `completeVideo` 三处补接线（R4） | 用例 4 全绿 |
| 6 | 变异自检：逐条禁用新增判定，对应用例必须红 | 变异 RED 清单留痕 |
| 7 | 全量门禁：`vitest`（相关包）+ `vue-tsc -b`（web 未动则跳过）+ server tsc | 全绿 |
| 8 | 文档：docs/README.md 登记、工作日志回填 | verify-claims 通过 |
| 9 | push + PR，盯 CI 全绿 | CI pass |
| 10 | **停**：合并/部署/生产复测单独授权 | — |

## 关键实现注记

- 放行条件 = `patchRecordId` 非空 && ≠ 节点现值 && nextStatus ∈ {completed, failed, error, fallback_pending}；
  completed 优先 = 节点 completed 时 {failed, error, fallback_pending} 投影拒绝（返回 rejected_transition，warn 留痕）。
- `reconcileTerminal` 发散分支需回读绑定记录（`findUnique select status, createdAt, url`）；
  候选取「completed 优先 → createdAt 新者优先」；节点与胜者已一致 ⇒ skipped_current。
- reaper 扫描 select 增补 `url`、`createdAt`，传入 reconcileTerminal。
- completeVideo 的 `existing` 行（findFirst 全量）天然带 sessionId/nodeId；material 路径两者为 null ⇒ syncAgentNodeStatus 自行早退。
