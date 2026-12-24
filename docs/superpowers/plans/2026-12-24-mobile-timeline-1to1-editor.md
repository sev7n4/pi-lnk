# 移动端时间线 1:1 编辑浮层实施计划（A+B+C）

> 拍板：2026-12-24 用户采纳 A+B+C（含 1:1 编辑浮层）。
> 基线：`40311ca5a`（PR #1152 已合并部署，CDP 复测 7/7）。

## 第一原则（吃满上游、不重复造轮子）

本计划不新增第二套时间线组件、不新增数据字段、不重写生产逻辑；所有新增均为**接线或尺寸令牌**。

| 等价物 | 检索结论 | 本计划处置 |
|---|---|---|
| `VideoTimelineCard.vue` | 唯一时间线工作台（PC/移动共用，单 UI 已拍板） | B 直接复用，新增 `expanded` / `expand` 仅区分容器态 |
| `MOBILE_NODE_OPEN_VIEWER_KEY` / `MOBILE_NODE_OPEN_EDITOR_KEY` | `CanvasPage` provide → `NodeTileView` inject 的既有移动端浮层接线 | 同构新增 `MOBILE_NODE_OPEN_TIMELINE_EDITOR_KEY`，零新机制 |
| `MobileCanvasShell.vue` | 移动端编排唯一所有者（AGENTS.md 移动端规则 1） | 浮层打开/关闭与渲染由壳层拥有，节点瓦片保持纯渲染 |
| `requestTimelineRender` (`CanvasNodeVideo.vue:100`) | PC 已有渲染调用链（propose-render + render） | 下沉到 `useVideoTimelineEdit.ts` 共用，PC 与浮层同调一份 |
| `submitTimelineOps` (`useVideoTimelineEdit.ts`) | 工作台内部已直连服务端 edit 端点 | 浮层零新增持久化代码 |
| `TimelinePlayhead.vue` | 14px `::before` 命中区 | 新增 `hitWidth` 尺寸参数（默认 14），缩放态反向补偿，DOM 不变 |
| `mobileVisualLanguage.guards.test.ts` / `viewUnification.guards.test.ts` | 全屏 fixed 白名单 + 移动端专有组件白名单 | 新浮层按豁免理由显式登记，不改守卫强度 |

## 实测依据（生产 CDP，390×844 / 320×568 触屏模拟）

- 画布 `fitView` 缩放 ≈0.356 ⇒ `TIMELINE_COMPACT_SIZE 360×480` 屏幕仅 128×171px
- 21 图标折 5 行、实测 16px/个；预览窗 54px；时间线区 46px
- 320px 屏固定 360px 瓦片溢出；播放头 14px CSS 命中区经缩放仅 ≈5px

## A · 画布卡片层（纯尺寸令牌，DOM/交互不变）

- `NodeTileView.vue`：`TIMELINE_COMPACT_SIZE` 由固定 `{360,480}` 改为流体（按可用宽度 capped 420px、高度 capped 72dvh/520px），小屏不溢出。
- `VideoTimelineCard.vue` compact 样式：工具条 `flex-wrap: nowrap; overflow-x: auto; touch-action: pan-x` 单行横滑，预览窗 `flex: 1` 占满剩余高度；preview min-height 提升至 ≥150px。

## B · 1:1 编辑浮层（复用同一 `VideoTimelineCard`）

- `video-timeline-expand`：compact 且非 `expanded` 时，预览窗 ⤢ 从「媒体全屏预览」分流为 emit `expand`（打开 1:1 工作台浮层）；`expanded=true` 时仍走 `openMediaPreview`。同一按钮、同一语义「放大」，仅容器态不同。
- `MobileTimelineEditorSheet.vue`（`components/mobile/`）：全屏 sheet，顶部「‹ 返回画布」，主体 `<VideoTimelineCard compact expanded />`；`data-vt-mobile-editor` 标记；由 `MobileCanvasShell` 渲染与拥有。
- `CanvasPage`：状态 `mobileTimelineEditorNode` + `provide(MOBILE_NODE_OPEN_TIMELINE_EDITOR_KEY)`，传入 `MobileCanvasShell`。
- `NodeTileView`：inject 该键并向 `VideoTimelineCard` 接 `@expand`，瓦片本身零 store/router 依赖。

## C · 触控精度与判据

- `TimelinePlayhead` 新增 `hitWidth?: number`（默认 14）；`VideoTimelineCard` 在 compact 非 expanded 态传 36（0.356× ≈ 13px 屏幕命中），1:1 态传 14。
- 判据：组件单测（compact 工具条单行 / 流体尺寸 / expand 分流 / 浮层复用同一组件 / 命中区补偿）+ 静态守卫登记 + 变异自检 + 生产 CDP 移动端视口断言（卡片宽度、图标行数、图标命中、预览窗高度、触屏 scrub）。

## 授权边界

本计划只开分支、提 PR、盯 CI；合并 / 部署 / 生产取证 / 复测需单独授权。
