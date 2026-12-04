# Seedance 2.5 task types 接入 实施计划（第3刀）

规格：`docs/superpowers/specs/2026-12-03-seedance25-task-types-design.md`
分支：`feat/seedance25-tasks`（worktree `.worktrees/seedance25-tasks`，base=`6d0eeba9` 内容已同步）

## 步骤

### T1 shared 判据扩展（TDD 红→绿）
1. `videoModelCapabilities.test.ts` 增红测试：
   - seedance-2.5/2.5-flash：`supportsFirstFrame/FirstLastFrame/ReferenceToVideo/VideoRef/AudioRef=true`、容量 30/10/10、`supportedTaskTypes` 四值、`supportsDraftPreview=true`、Flash `allowedResolutions=['480p','720p']`。
   - seedance-2.0：`supportedTaskTypes` 为空（undefined）⇒ 回归锁。
2. `resolveNativeVideoMode` 红测试：
   - taskType=edit/extend + 2.5 cap + videos≥1 → `nativeMode='edit'/'extend'`，reason=`task:edit`。
   - taskType=edit + 2.0 cap → `supported:false` + 中文错误。
   - taskType=edit + videos=0 → `supported:false`（前置条件在 adapter 校验，判据只管能力门；此处锁「无 supportedTaskTypes 拒绝」）。
3. 实现绿：`NativeVideoMode` 扩枚举、`NativeVideoModeCapabilities.supportedTaskTypes?`、L1.5 分派。

### T2 前置条件谓词（TDD 红→绿）
1. `videoModelProfiles.ts` 增 `videoTaskTypePreconditions`，红测试覆盖 edit 三条 + extend 两条 + 通过路径。
2. 文案进 `generationDiagnostics`（中文可操作）。

### T3 catalog + profile（TDD 红→绿）
1. `studioModelCatalog.ts` 增 seedance-2.5 / seedance-2.5-flash 条目。
2. `videoModelCapabilities.ts` 按 D5 填值；`videoModelProfiles.ts` gateway id 家族判据 `doubao-seedance-2[.-]5`。
3. 现有 seedance-2.0 测试全部保持绿（零变化锁）。

### T4 adapter 校验与透传（TDD 红→绿）
1. `generation-adapter.test.ts` 红测试：
   - 2.5 + videoTaskType=edit + 1 视频参考 + ratio=adaptive + duration=-1 → 通过，meta `effectiveNativeMode='edit'`、providerOptions `omniReferenceTaskType='edit'`。
   - edit 缺参考视频 → throw（含中文文案）。
   - edit ratio≠adaptive / duration≠-1 → throw。
   - draft=true + 2.5 → providerOptions.draftPreview=true；2.0 + draft → throw。
2. `VideoProviderGenerateOptions` 增 `omniReferenceTaskType?/draftPreview?`；adapter 入口调 `videoTaskTypePreconditions`。

### T5 provider body（TDD 红→绿）
1. `video-provider.test.ts` 红测试：apimart 请求体含 `omni_reference_task_type` 与 `draft`（仅当设置时）。
2. apimart 分支实现。

### T6 server DTO 透传（红→绿）
1. `VideoStartBody` 增 `videoTaskType/draft`；`buildCanonicalVideoRequestFromBody` 透传。
2. server 测试锁透传。

### T7 全量门禁
- shared/agent/server 相关测试全绿；两包 tsc；四处变异自检转红后恢复。

### T8 提交 + REST 推分支 + PR + 盯 CI
- base_tree=master 真实 tree；PR 描述带等价物检索表。
- CI 全绿后暂停，等用户授权合并-部署-取证。

## 风险
- `duration=-1` 与 clamp 的交互（clampVideoGenerationInput 可能拒绝负值）→ T6 时验证，必要时在 clamp 按 taskType 放行 -1。
- worktree 依赖软链已就绪（本次含 apps/server）。

## T9 热修（2026-12-04 附录：复测缺陷 D-H1/D-H2）

1. TDD 先红：`video-generation-request.util.test.ts`（edit/extend + duration=-1 保留；非扩散锁）。
2. `generation-adapter.ts`：新增 `VideoGenerationGateError`，三处门禁改抛；`index.ts` 补导出。
3. `studio.service.ts`：catch 扩 instanceof → BadRequestException；service 测试补包装断言。
4. 变异自检 ×2 转红恢复；shared/agent/server tsc + 相关测试全绿。
5. REST 推 `feat/seedance25-edit-hotfix`（基于 master `e96ccc2d`）→ PR → CI 全绿暂停。
