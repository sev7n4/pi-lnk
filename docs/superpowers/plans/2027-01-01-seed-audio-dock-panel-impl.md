# Seed-Audio 1.5 专用 dock 面板 + 变换回执 UI 实施计划

规格：`docs/superpowers/specs/2026-12-31-seed-audio-dock-panel-design.md`（2027-01-01 用户确认：①翻配默认派生成片 video 并自动连线、`includeVideo` 可关；②dock 发起变换即执行、服务端自动建锚点；③面板不显示积分数、不加 BYOK 徽标，与既有 `AudioDockPanel` 一致）。

第一原则自检（与规格 §4 一致）：全部接线既有能力面（`audioTasks` / `voices` / `resolveNodeRefs` / `generateAudio` / `startAudioTransform`+`runAudioTransform` / `persist` / `useMediaInspector.locateNodeHandler`），不新建模型、不新造生成引擎、不新造参考状态。

## 里程碑

| # | 内容 | 主要落点 |
|---|---|---|
| M1 | 语种码表（官方核对 30 项）+ 前端任务规则/校验器/生成选项纯函数 | `packages/shared/src/seedAudio.ts`、`apps/web/src/constants/seedAudio.ts` |
| M2 | 生成链路参数透传（DTO / controller / 前端 API / generateForNode / agent 回退） | `studio.controller.ts`、`studio-api.ts`、`useNodeGeneration.ts`、`agent-canvas-tools.service.ts` |
| M3 | 变换用户通道 + 自动连线 + 成片派生 | `audio-transform.launch.ts`（新）、`audio-transform.controller.ts`（新）、`agent-canvas-tools.service.ts`、`agent.module.ts` |
| M4 | SeedAudio 专用 dock 面板 + 路由分派 + 上传泛化 | `SeedAudioDockPanel.vue`（新）、`DockStudioRouter.vue`、`DockRefStrip.vue`、`useDockLocalMediaUpload.ts`（新） |
| M5 | `seedAudioTransform` 回执 UI（节点卡 / 检查器 / 定位派生 / 变换后画布刷新） | `CanvasNodeAudio.vue`、`CanvasNodeVideo.vue`、`MediaInspectorDrawer.vue`、`CanvasPage.vue`、`DockStudioToolbar.vue` |

## 关键裁决（实现口径）

1. **BYOK 展示**：Seed 面板底部动作条 = `UniversalModelSelector` + 主按钮，不渲染 `DockCreditBadge`、不加 BYOK 徽标（用户 2027-01-01 裁决）。
2. **语种码表**：按官方《Seed-Audio-1.5 教程 · 多语种支持》视频翻配 30 项落 `packages/shared/src/seedAudio.ts`（`zh/en/ja/ko/de/fr/pt-BR/th/id/vi/ms/fil/it/ru/nl/pl/tr/sv/es-ES/es-MX/ar/pt-PT/fi/da/no/cs/hu/el/ro/hi`），源语言仅中/英。
3. **文本 ref 不阻断**：`resolveMergedPrompt` 会把文本 ref 并入提示词（既有机制）；校验只对**媒体 ref（image/video/audio）**做「已挂但不属于当前任务 ⇒ 阻断」。
4. **变换源选择器**：dock 面板只持有当前节点 + `refs`（上游）；分轨候选 = 当前节点（audio 且有 url）+ audio refs；翻配候选 = video refs（视频节点侧快捷入口属 §12 P3-a，本包不做）。
5. **变换发起后刷新**：`POST /audio-transform/start` 返回 `anchorNodeId`；面板 `emit('transformStarted')` → `DockStudioRouter` → `DockStudioToolbar` → `CanvasPage.handleAudioTransformStarted`：`loadSession()` 后按 5s 轮询 `loadSession()` 直到锚点终态（或约 12 分钟上限）。不自动改选中节点。
6. **自动连线**：用户态 `persist([add_node 锚点, add_edge 源→锚点])`；agent 态 `startAudioTransform` 的 persist 补 `add_edge(源→锚点)`；`runAudioTransform` 派生动作追加 `add_edge(锚点→各派生)`。源节点全程不改写。
7. **定位派生**：复用 `useMediaInspector` 的 `locateNodeHandler`（CanvasPage 注册 `handleHistoryLocate`）；payload 扩 `nodeIds?: string[]`，`nodeIds` 分支先行短路：过滤出仍在画布的 id → `focusNodesByIds(valid)`（全不存在则提示「当前画布中没有找到对应节点」）。

## 测试与验收

- 服务端：`audio-transform.launch.test.ts`（正反用例 + 双入口接线断言）、`agent-canvas-tools.audio-transform.test.ts`（用户态建锚点+加边+派生+成片开关+源不改写）、DTO 透传（studio.controller 测试）。
- 前端：`seedAudio.test.ts`（校验器全表正反 + `buildSeedAudioGenerateOptions` 互斥）、`SeedAudioDockPanel.test.ts`（分派/置灰/提交入参/上传 accept）、`useNodeGeneration` Seed 分支、回执 UI 正反用例。
- 全量：三包 `tsc --noEmit`、相关 vitest、`design-token.test.ts`、`verify-spec-figures`。
