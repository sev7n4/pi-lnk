# 实施计划：分镜脚本结构化表单可达性修复（解死锁）

日期：2027-01-01
规格：`docs/superpowers/specs/2027-01-01-storyboard-script-reachability-design.md`
基线：`origin/master` `1862aca10`
分支：`fix/storyboard-script-write-path`

## 任务分解

### T1 · B · runtime 工具通道（`services/pi-runtime/src/tools/canvas-write.ts`）

- `upsert_media_node` 参数表新增 `storyboard`（`Type.Optional(Type.Object({ model_key?, gateway_model_id? }))`），仅当存在时映射为 body `{ modelKey, gatewayModelId }` 发往 `/agent/internal/upsert-media-node`；
- 同步 `prepareArguments` 的别名表（`UPSERT_MEDIA_NODE_FIELDS`）必要时不加别名（新字段直接声明，防误投靠 `detectCrossToolMisroute` 既有表，不动）；
- 测试：`services/pi-runtime/src/tools/canvas-write.test.ts` 增加一条——带 `storyboard: { model_key }` ⇒ body 出现 `storyboard: { modelKey }`；不带时 body 不含 `storyboard` 键（零回归）。

### T2 · B · 服务端落库与校验（`apps/server/src/agent/agent-canvas-tools.controller.ts` + `.service.ts`）

- DTO `UpsertMediaNodeDto` 加 `@IsOptional() @ValidateNested()` 的 `storyboard?: { modelKey?: string; gatewayModelId?: string }`（或等价 class-validator 写法）；
- `upsertMediaNode`：
  - 允许键白名单 `['modelKey', 'gatewayModelId']`，出现其它键 ⇒ 400；
  - `storyboard` 只允许 `targetType === 'text'`（更新既有非 text 节点同拒）⇒ 400；
  - `modelKey` 存在时：`normalizeModelRef('video', modelKey)` ⇒ 必须 `!fallback` 且 `selectableModels(userId).video.includes(ref)`，否则 400（与 `update_node` R-2/R-3 同口径）；
  - 写入：更新路径 `data.storyboard = { ...(existing.data.storyboard ?? {}), ...storyboardMeta }`；创建路径把 storyboard 透传给 `addNodesBatch` item → `nodeData.storyboard`；
- 测试：`apps/server/src/agent/agent-canvas-tools.write-contract.test.ts`（或既有 upsertMediaNode 测试文件）加 AC-1/2/3 三条。

### T3 · B · skill 文案（`skills/drama-storyboard/SKILL.md`）

- 阶段三落「分镜表」节点处：补一句「建分镜表 text 节点时带上 `storyboard: { model_key: <目标视频模型 ref> }`（ref 取自 `list_model_options(modality="video")`，不要自造）」；版本号按 skill 约定自增（0.8.0 → 0.9.0）。
- 检查 `prompt-registry.fallback.ts` 是否有同句（skills 不走 prompt-registry ⇒ 无同步点，实施时回核一次）。

### T4 · A · 链路条入口常驻（`apps/web/src/components/workflow/CreationChainStrip.vue`）

- S5 行按钮条件改为 `stage.stageId === 'S5'`；`:data-edit-storyboard-node-id="stage.artifactNodeId ?? ''"`；`@click="emit('edit-storyboard', stage.artifactNodeId ?? '')"`；
- 测试更新：`CreationChainStrip.test.ts`（源码断言改新条件）与 `CreationChainStrip.interaction.test.ts`（「S5 无锚点」用例从「不渲染」改判为「渲染且 emit ''」——旧判据被 AC-4 取代）。

### T5 · A/C · 编辑器 + 组合式函数（`useStoryboardScript.ts`、`StoryboardScriptEditor.vue`、`CanvasPage.vue`）

- `useStoryboardScript`：
  - `modelKey`/`gatewayModelId` 接受 `string | Ref<string | undefined>`（`toValue`）；`capabilities/validation` 随 ref 变化重算；
  - `nodeId` 可选：`buildStoryboardSaveOps({ nodeId?: string | null, episode?, … })` 无节点 ⇒ 生成 `add_node` op（`id = text-${Date.now()}-${randomId 片段}`，`data = { title, content, storyboard }`）；有节点 ⇒ 现行 `update_node`；
  - `save()` 返回值补 `nodeId` 与 `created` 标志。
- `StoryboardScriptEditor.vue`：
  - `nodeId` prop 改可选；
  - 表头新增「目标视频模型」`<select data-testid="target-model">`，选项 `listModels('video')`；选中同步 `modelKey/gatewayModelId` ref；
  - 保存成功 emit `saved` 增带 `nodeId` / `created`；
  - 空状态提示沿用「未选目标视频模型（保存已禁用）」。
- `CanvasPage.vue`：
  - `storyboardEditorOpen` 驱动浮层；`openStoryboardEditor(nodeId: string)` 允许空串（`storyboardEditorNodeId = nodeId || null`）；
  - `onStoryboardSaved`：`created` ⇒ `void loadSession()` 回拉；否则既有 `patchNodeData`；
  - 浮层模板条件 `v-if="storyboardEditorOpen"`。
- 测试：`useStoryboardScript.test.ts`（无节点 add_node / 有节点 update_node / 不写 server-owned 键 / 响应式 modelKey）、`StoryboardScriptEditor.test.ts`（模型下拉可选、未选禁用、无 nodeId 保存走 add_node）。

### T6 · 门禁与验证

- 定向 vitest：web 4 个文件 + server 写契约测试 + runtime canvas-write 测试；
- `tsc --noEmit`：shared / server / web 各一次（本仓纪律：vitest 不类型检查）；
- `pnpm verify-spec-figures`（新规格无图，0 error 即可）、`pnpm verify-claims` 如有涉；
- 开 PR（`fix/storyboard-script-write-path` → `master`），CI 全绿后按用户授权再合并/部署/取证（**合并/部署/取证需单独授权**）。

## 明确不做

见规格 §3。
