# 单 UI 视频时间线工作台实施计划（2026-12-24）

> 目标：以已拍板原型为唯一 UI，把当前 `VideoTimelineCard.vue` 的迷你时间线原地升级为「上沿整块预览窗 + 图标化工具条 + V1/A1/A2 多轨」的完整编辑器。移动端与 PC 端**共用同一个组件、同一套 DOM 与交互**，仅通过尺寸令牌体现差异。

## 1. 第一原则声明（AGENTS.md）

**吃满上游、不重复造轮子**：

| 项 | 等价物检索结论 | 接线策略 |
|---|---|---|
| 编辑历史（撤销/重做/提交） | `useVideoTimelineEditSession.createEditSession` 已存在，重放调用 `@lnkpi/shared` 的 `applyTimelineOps` | 直接接线，不另造状态机 |
| 时间轴坐标/刻度/片段/音轨/播放头 | `components/timeline/{useTimelineAxis,TimelineRuler,TimelineClip,TimelineAudioLane,TimelinePlayhead}` 已存在 | 直接复用，修 `axis.totalSec` 为响应式 computed 以支持 op 改时长 |
| 提交写回 | `submitTimelineOps` + `fetchTimelineSources` 已存在，与 agent 工具走同一 `service.edit()`/事务写治理 | 直接接线；提交成功后用服务端回读 timeline `session.reset()` |
| 播放壳 | 渲染成片 / 片段原 url 均来自画布节点与 `track.url`，预览窗用原生 `<video>`；全屏放大仍复用 `editor.openMediaPreview` | 就地播放不跳走，全屏是可选视口动作 |
| 图标体系 | `design-tokens.css` 的 `--lnk-icon-*`、`--lnk-icon-stroke` 与现有 `mobileVisualLanguage.guards.test.ts` G-16（禁字符图标） | 全部改为内联 SVG，24px 网格 / 1.5px 描边 / 带 `title` 与具体禁用原因 |
| 预览合成 | 浏览器端无合成器，`editly` 服务端渲染需十余分钟 | **禁造数/禁自报**：成片播 `data.url`；草稿按播放头切当前 `track.url` 并显式标注「片段预览 · 非合成」；真合成预览不纳入本次 |

## 2. 目标结构（单一 UI，无模式切换）

```
VideoTimelineCard.vue（唯一组件 · PC 与移动端共用）
├─ 预览窗（整块上沿，无独立顶栏 / 无属性面板）
│  ├─ 左上角角标：成片预览 / 片段预览 · 非合成
│  ├─ <video> 画布（按 export 比例居中，不造占位帧）
│  └─ 底部叠层：播放/暂停 SVG + MM:SS:FF 帧级时间码（25fps）+ 进度滑杆 + 全屏 SVG
├─ 图标工具条（全 SVG，无文字按钮；缩放倍率与时间码除外）
│  ├─ 编辑组：分割 / 删除 / 裁入 / 裁出 / 左移 / 右移
│  ├─ 历史组：撤销 / 重做 / 放弃（重置）
│  ├─ 音频组：＋音频 / 音量＋ / 音量－ / 静音
│  └─ 输出与视口组：保存编辑 / 导出成片 / 适应屏幕 / − / 倍率 / ＋
└─ 多轨区（共享 axis + 同一横向滚动容器）
   ├─ TimelineRuler（点击 seek）
   ├─ V1 行（V1 标签 + TimelineClip × N，拖拽 trim）
   ├─ TimelineAudioLane A1 / A2
   └─ TimelinePlayhead（贯穿 ruler + V1 + A1/A2，6px 吸附）
```

坏数据防御：`visualDurationSec <= 0` 或任一视觉轨 `durationSec` 非有限正数时显示「时间线数据异常 · 重新加载 / 恢复上次可用版本」，不渲染黑轨（与上线后的服务端 `validateTimeline` 形成前后双保险）。

## 3. 落点清单

| 文件 | 动作 |
|---|---|
| `apps/web/src/components/canvas/VideoTimelineCard.vue` | 原地重构为唯一完整工作台（预览窗、图标工具条、多轨、编辑会话、提交与导出、坏数据态、手势隔离） |
| `apps/web/src/components/timeline/useTimelineAxis.ts` | `totalSec` 由静态 `ref` 改为 `computed(() => Math.max(0, options.totalSec()))`，使 split/trim 改时长后刻度与 contentWidth 同步 |
| `apps/web/src/components/canvas/CanvasNodeVideo.vue` | 时间线节点走独立工作尺寸（800×520）；删除 `timelineEditorOpen` / `openTimelineEditor` / `requestTimelinePlay` 与 `VideoTimelineEditorOverlay` 引用；卡片直接持有会话与提交 |
| `apps/web/src/components/canvas/dock-studio/DockStudioRouter.vue` | `isTimelineNode` 在 `nodeType === 'video'` 前短路返回 `null`，阻断 `VideoDockPanel` |
| `apps/web/src/components/agent/presentation/NodeTileView.vue` | 时间线分支渲染同一个 `VideoTimelineCard`（`compact` 尺寸参数）；`tileSize` 对时间线节点返回紧凑工作尺寸（360×480） |
| `apps/web/src/components/canvas/VideoTimelineEditorOverlay.vue` | 删除（能力已并入卡片） |
| `apps/web/src/components/mobile/MobileVideoTimelineTile.vue`、`VideoTimelineStudio.vue` | 删除（PC/移动不再分叉两套 UI） |
| 相关单测与静态契约 | 重写 `VideoTimelineCard.test.ts`，删旧浮层/移动双套单测，更新 `NodeTileView.timeline.test.ts`、`viewUnification.guards.test.ts`、`mobileVisualLanguage.guards.test.ts` |

## 4. 手势与尺寸纪律

1. PC 画布节点：根 `<section>` 无 `nodrag` 可拖；所有按钮、滑杆、ruler、轨道、播放头 `nodrag` + `@pointerdown.stop`，避免与 vue-flow 拖拽/框选抢事件。
2. 移动端：根 `<section>` 上 `@click.stop` + `@touchstart/touchmove/touchend/touchcancel.stop` 隔离 `MobileNodeTile` 的长按与单击 viewer；共享组件不读 `isMobileLayout`、不含媒体查询。
3. 尺寸差异仅由 `compact` 控制的 CSS 变量表达（预览窗最小高、图标命中区、轨道行高、间距、字号）；移动端图标命中区 ≥ `var(--lnk-touch-target)`。
4. 颜色只用 L2/L3 语义令牌（`--lnk-surface-*`、`--lnk-accent-*`、`--lnk-border-*`、`--lnk-text-*` 等），不新增 hex / `rgba(` / 字符图标。

## 5. 验证判据

- 单一入口：时间线节点单击零出现 `VideoDockPanel`；移动端瓦片也渲染 `[data-vt-workbench]`，无 `[data-mvt]` / `[data-vts-studio]` / `[data-vt-overlay]`。
- 结构一致：PC 与 compact 模式的 DOM 选择器集合完全一致（同一模板），仅尺寸令牌不同。
- 图标化：工具条按钮均为图标（`<svg>`），无字符图标，且每个可禁用控件有非空具体 `title`。
- 交互闭环：选中片段→分割→撤销→重做→保存提交正确 op；trim 手柄产生 trim op；音频按钮产生对应 op；导出在能力开启时发 `request-render`；坏数据态不渲染黑轨。
- 门禁：`design-token.test.ts`、相关定向 vitest、`tsc --noEmit`（shared/server/web）、`verify-tool-tiering`、`verify-claims`。

## 6. 授权边界

本计划只覆盖前端 UI 与静态契约；完成后提交 PR，**不合并、不部署、不做生产取证**，等待单独授权。
