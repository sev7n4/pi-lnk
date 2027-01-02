# 实施计划：项目封面首帧生产与本地上传封面（2027-01-02）

> 对应规格 `docs/superpowers/specs/2027-01-02-project-cover-frame-pipeline-design.md`。
> 纪律：分支优先（`.worktrees/project-cover-frame-pipeline`，分支 `feat/project-cover-frame-pipeline`）、TDD 先红后绿、变异自检、CI 行数护栏、`pnpm -r build`、合并/部署/生产写需单独授权。

## P0 环境准备
- [ ] 基于 `origin/master` 建隔离 worktree；`pnpm install --frozen-lockfile --offline`；`pnpm --filter @lnkpi/server exec prisma generate`。
- [ ] 核对该分支不含主仓其他未提交文档。

## P1 判据先行（F-1 / F-2 / F-3）
- [ ] 新建 `apps/server/src/agent/agent-canvas-tools.service.cover-frame.test.ts`：以轻量端口对象构造 `AgentCanvasToolsService` 的最小依赖，或抽出纯函数 `shouldCaptureProjectCoverFrame(result)` 到 shared 并断言接线调用。
- [ ] 断言成功终态以 `mode:'first'` 调 `frameCapture.capture({sessionId,userId,nodeId,mode:'first'})`；失败/无 url 零调用；capture 抛错不污染结果。
- [ ] 跑判据确认红。

## P2 P1 接线实现
- [ ] `AgentCanvasToolsService` 构造器 `@Optional() private readonly frameCapture?: VideoFrameCaptureService`；`waitVideoGeneration` 成功分支触发 fail-soft 首帧抽取。
- [ ] 复用 `VideoFrameCaptureService.capture` 既有 `findExistingFrame` + `transactGovernedCanvasOps` + `readCover` 第 1 层；零新增写点。
- [ ] 跑 P1 判据转绿 + 变异自检（删接线 ⇒ F-1 红）。

## P3 判据先行 + P2 存量回填 CLI（B-1 / B-2 / B-3）
- [ ] 新建 `apps/server/src/agent/project-cover-backfill.service.ts` 与 `project-cover-backfill.worker.module.ts`、`project-cover-backfill.worker.ts`。
- [ ] 写 `project-cover-backfill.service.test.ts`：筛选条件、`blob:` 排除、`dryRun` 零调用、单条失败 continue 汇总计数。
- [ ] 实现并跑判据转绿 + 变异自检（去掉 `completed` 过滤 / 去掉 try-catch ⇒ 对应判据红）。
- [ ] `apps/server/package.json` 注册 `backfill:project-cover-frames` 脚本。

## P4 判据先行 + P3 上传本地图片封面（U-1 / U-2 / U-3）
- [ ] 服务端：`CanvasService.uploadCover` + `CanvasController` `@Post('cover/upload')` + `CanvasModule` 导入 `UploadModule`。
- [ ] 判据：属主、MIME + 魔数、落盘、`transactGovernedCanvasOps` `add_node`、`setCover` 置顶、`readCover` 第 0 层生效。
- [ ] 前端：`canvasApi.uploadCover` + `ProjectCoverPicker.vue` 上传入口与错误态；`projectCardTokens.test.ts` / `ProjectCoverPicker.test.ts` 判据。
- [ ] 跑判据转绿 + 变异自检（去掉魔数校验 / 去掉 setCover / 删按钮 ⇒ 对应判据红）。

## P5 全量验证与护栏
- [ ] `pnpm -r build`（含 `tsc --noEmit` 类型面）。
- [ ] shared / server / web 定向判据全绿；`design-token.test.ts` 与 `theme-usage.test.ts` 全绿。
- [ ] `canvas-write-governance.test.ts` 全绿；若白名单需登记，逐条给出合规理由。
- [ ] `pnpm verify-spec-figures` 全绿；`verify-pc-canvas-legacy-scope.py` V1–V7 ALL_PASS（若改 `CanvasPage.vue` 精确同步 manifest 行数，禁用 `--emit-manifest`）。
- [ ] 规格判据回代码逐条核实触发路径，防短路早退与假绿。

## P6 提交开 PR
- [ ] 提交语义化 commit，推 `feat/project-cover-frame-pipeline`，开 PR，盯 CI 全绿。
- [ ] 合并 / 部署 / 生产回填写操作：单独向用户申请授权后再执行。
