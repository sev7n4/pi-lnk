# 实施计划：Agnes 2.5 关键帧模式误传 aspect_ratio 根治

> 配套规格：`docs/superpowers/specs/2026-12-03-agnes25-keyframe-aspect-ratio-design.md`
> 基线：worktree `fix/agnes-keyframe-aspect` @ `2eac9f51`（origin/master，gh api 核对远端 HEAD 一致）

## 步骤

### 0. 准备（已完成）
- [x] 生产取证：会话 `cmx6a6uws01x8o801z4wksnh2` + 失败任务 2 条 + 近 50 条同型 7 条，JWT 只读查询
- [x] 上游官方文档核对：keyframe 模式禁止 `aspect_ratio`，示例体逐字段对照
- [x] 上游 pi-agent 源码核对：`prepareToolCall` 执行前归一化 + 校验哲学
- [x] 扫远端分支/PR：无同题重复劳动
- [x] 开隔离 worktree + 规格落地

### 1. TDD 红：先写失败测试
- [ ] `packages/shared/src/generationDiagnostics.test.ts`
  - 生产 `errorRaw`（含 `keyframe mode cannot set aspect_ratio`）→ 断言返回精确中文文案，且**不**含「一次只能生成 1 张」
  - `mapMessageToErrorCode(同原文) === 'invalid_input'`（保持）
- [ ] `packages/agent/src/tools/video-provider.test.ts`
  - 2 图 + `refWire:'agnes_keyframes'` + `aspectRatio:'16:9'` → body `not.toHaveProperty('aspect_ratio')`，
    `mode:'keyframe'` / `size:'720P'` / `first_frame` / `last_frame` 保持
  - text 模式（无图）仍带 `aspect_ratio`（已有测试补强断言）
  - reference 模式（单图）仍带 `aspect_ratio`（补强断言）
- [ ] `packages/agent/src/studio/generation-adapter.test.ts`
  - 2.5 flash + 2 图（keyframe）→ `providerOptions.aspectRatio === undefined` +
    `meta.droppedFields` 含 `{field:'aspectRatio'}`
  - v2.0 + 2 图行为不变（断言 `providerOptions.aspectRatio` 保持 '16:9'）
- [ ] 跑三个 test 文件确认**红**（改实现前）。

### 2. 绿：实施（三处 + 一处文案）
- [ ] `packages/shared/src/videoModelProfiles.ts`：新增 `videoModeForbidsAspectRatio(mode)` 纯谓词
- [ ] `packages/agent/src/studio/generation-adapter.ts`：
  在 refWire 决策完成后，2.5 family + keyframe → drop `providerOptions.aspectRatio` + 记 `droppedFields`
- [ ] `packages/agent/src/tools/video-provider.ts`：
  `buildAgnes25VideoBody` 用 shared 谓词决定 `aspect_ratio` 是否写入
- [ ] `packages/shared/src/generationDiagnostics.ts`：
  `translateUpstreamFailure` 加 `keyframe mode cannot set <param>` 精确文案分支（在 invalid_input 通用分支前）
- [ ] 跑步骤 1 的三个 test 文件确认**绿**。

### 3. 变异自检
- [ ] 临时回退 provider 的 `aspect_ratio` 条件 → provider 测试必须红
- [ ] 临时回退 adapter 的 drop → adapter 测试必须红
- [ ] 临时回退文案分支 → diagnostics 测试必须红
- [ ] 全部恢复后重跑确认绿。

### 4. 验证（本机 4 核，串行）
- [ ] worktree 依赖借用主仓 node_modules（跨包软链指本 worktree，避免旧代码假绿）
- [ ] 定向 vitest：shared（generationDiagnostics / videoModelProfiles）、agent（video-provider / generation-adapter）
- [ ] `vue-tsc -b`（不加 `--noEmit`）
- [ ] 相关包全量 vitest：shared + agent（server/web 本刀无源码改动，按 CI 结果判定）

### 5. 提交 + PR（合并需单独授权）
- [ ] commit：`fix(video): 2.5 关键帧模式不再传 aspect_ratio，并给出可操作错误文案`
- [ ] 用 `gh api` 推分支 + 建 PR（git push 502 已知）
- [ ] 盯 CI 全绿 + mergeStateStatus CLEAN
- [ ] **暂停**：等用户授权后再 squash 合并 / 部署 / 生产取证复测

### 6. 生产取证复测（授权后）
- [ ] 原会话同模型 + 2 参考图重新生成，断言成功出片 + `errorCode` 非 invalid_input
- [ ] `GenerationRecord.metadata.droppedFields` 含 aspectRatio 降级记录
- [ ] 写回取证结论到当日日志
