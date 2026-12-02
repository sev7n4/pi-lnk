# propose 门禁短路硬ening 实施计划（TDD）

规格：docs/superpowers/specs/2026-12-02-propose-gate-hardening-design.md

## Task 1（P0-a）runtime 通用门禁短路
- 测试先行：canvas-write.test.ts 新增 3 例（unknown reason 短路/无 registry.waitForUser+零轮询/outcome 归因+结构化透传）。
- 实现：canvas-write.ts propose 工具加通用 `confirmed:false` 短路分支（missing_refs 专属观测保留在前）。
- 跑：`node_modules/.bin/vitest run src/tools/canvas-write.test.ts`（nvm node24，单 worker）。

## Task 2（P0-b）start 分派 fail-closed
- 测试先行：新增 3 例（四型正确分派回归若无；无 summary→get-node 兜底调对 start-*；兜底未知→fail-closed 零 start 调用）。
- 实现：L708 改三段判定（summary.type 合法 → get-node 兜底 → fail-closed）。

## Task 3（P1）消息反模式强化
- shared videoPromptSlotContract.ts 三条消息 + shared 测试断言。
- skills/drama-motion-video + drama-storyboard 各一句；runtime video-prompt-contract.ts reminder 同步。
- 跑 shared vitest + Nest slot-gate 测试（apps/server）+ verify-video-prompt-preset-docs.ts。

## Task 4 收口
- runtime `vue-tsc`/tsc 构建（如有）、全量 pi-runtime vitest。
- 账本 progress.md、提交、REST 推分支、开 PR、盯 CI。
- 合并/部署/生产复测单独授权。
