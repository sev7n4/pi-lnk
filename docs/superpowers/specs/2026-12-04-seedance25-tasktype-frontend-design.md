# Seedance 2.5 任务类型前端接线设计

> 2026-12-04 立项。后端全链已上线（#1058 + #1061）：`videoTaskType`/`draft` 从
> `POST /api/studio/video/start` body → canonical → 编排 → adapter → 上游 body 全链可达，
> edit 前置条件（≥1 视频参考 + adaptive + duration=-1）服务端 fail-closed，canonical 对
> edit/extend 保留 -1。本刀只做 **apps/web 接线**，不改任何后端文件。

## 1. 现状

- `useVideoModelCapabilities(videoModel)` composable 已包 shared
  `resolveVideoModelCapabilities` → `capabilities.supportedTaskTypes`（仅 seedance-2.5 非空）
  与 `capabilities.supportsDraftPreview` 天然可用，无需新增 API。
- 请求链：VideoDockPanel（UI）→ node data → `useNodeGeneration.startGenerationFor` →
  `studioApi.startVideoGeneration(…15 个位置参数…)` → body。`videoMode`/`settings` 已走
  node data（`data.videoMode`/`data.videoSettings`）。

## 2. 设计

### F-1 UI（VideoDockPanel.vue）

- `capabilities.supportedTaskTypes?.length > 0` 时渲染「任务类型」chips：
  自动（auto）/参考（reference）/编辑（edit）/延长（extend）；缺省选中 auto。
- `capabilities.supportsDraftPreview` 时渲染「样片（两阶段）」开关（draft）。
- **edit 前置引导**（与服务端 fail-closed 同口径，前端先拦）：
  - 选 edit 时：强制 `aspectRatio='adaptive'`、`duration=-1` 写入 settings（用户可感知；
    切走 edit 不自动还原）；视频参考 <1 时 edit chip 禁用 + 提示文案。
  - extend：强制 adaptive；duration 不强制（服务端允许 -1，UI 不造默认）。
- chips 仅在 supportedTaskTypes 非空时出现——其他模型 UI 零变化（回归面为零）。

### F-2 状态与持久化

- node data：`data.videoTaskType`（string）、`data.draft`（boolean）；
  切模型时若新模型 `supportedTaskTypes` 为空 → 清空两值（防脏数据透传）。

### F-3 请求透传

- `studioApi.startVideoGeneration` 追加两个位置参数 `videoTaskType?: string`、
  `draft?: boolean`（沿既有位置参数风格）→ body `videoTaskType`/`draft`。
- `useNodeGeneration` 从 `data.videoTaskType`/`data.draft` 读取并传入。

### F-4 明确不做

- 不做任务类型的 agent 会话（SSE/画布 agent）接线；不做 duration=-1 的时长选择器特殊态
  （edit 强制写入即可）；不改后端。

## 3. 验证门

- TDD 红→绿：chips 渲染条件（supportedTaskTypes 空/非空）、edit 强制 adaptive+(-1)、
  edit 无视频参考禁用、draft 开关、切模型清空、payload 透传（useNodeGeneration → api mock）。
- 变异自检 ×2：渲染条件翻转、payload 字段删除，各转红后恢复。
- web 相关测试 + web tsc + CI 全绿后暂停，合并-部署待授权。
