# P3 · 参考表面全站推平（Surface Rollout）设计规格

> 2027-01-01。状态：**B0 / B1 / B3 与 B2 的 B/C/D 类已完成，B2 的 A 类（画布节点卡）暂缓**（用户 2026-12-31 裁决「同意 P3 单独立项」，2027-01-01 裁决「先做 B、C、D」，并先行推进 B3 次级 pill 与 B2 对照清单）。
> 前置：`docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md`（参考表面定义与 P0–P2 已上线）。
> 基准页 / 原语 / 守卫：`FontSizeSettingsPanel.vue` · `apps/web/src/components/ui/` · `apps/web/src/styles/reference-surface.test.ts`。

## 1. 目标

把 P0–P2 已验证的「设置 / 偏好 / 弹层卡片面」参考表面，按**页面批次**推广到全站，
让存量页面的圆角、卡片面、主操作与控件形态收敛到同一套令牌与原语，同时保持每批可独立验收、可回滚。

## 2. 第一原则（吃满上游、不重复造轮子）

| 问题 | 结论 |
|---|---|
| 等价物检索 | 令牌（`--lnk-radius-card` / `--lnk-border-*` / `--lnk-switch-*` / `--lnk-pill-*` / `--lnk-slider-*`）、原语（`AppCard` / `AppSwitch` / `AppSlider` / `AppPillButton` / `AppIconButton`）、守卫（S1–S5 棘轮）均已在 P0–P2 落地；本阶段**不新增**令牌族或第二套原语 |
| 接线优先于新建 | 只做「存量页面 → 原语 / 令牌」接线；迁移一个文件就删除一个 `border-radius: <n>px` 字面量 / 从 S3–S4 白名单移除一项；已有 `--lnk-radius-*` 阶梯（`xs..2xl`）继续服务非卡片场景，不推翻 |
| 禁造数 | 所有形状值取自参考表面（§3 表），不凭页面重设计发明新值；每批视觉差异需人工拍板后才落代码 |

## 3. 继承面（与 `Design_system.md` §3.10 同源，不另立数值）

| 维度 | 参考值 | 令牌 / 原语 |
|---|---|---|
| 表面层级 | 页面 `surface-canvas` → 卡 `surface-base` + 1px `border-subtle`；嵌套块 `surface-sunken` | `AppCard` |
| 圆角 | 卡片 20 · 气泡 14 · 胶囊 `radius-full` · 圆钮 50% | `--lnk-radius-card` / `--lnk-radius-bubble` |
| 密度 | 卡内边距 16（宽松 24）· 卡间 12–14 | `--lnk-card-pad` / `--lnk-card-gap` |
| 主操作 | pill `accent` 高 36 / 600 字重；单屏一个 | `AppPillButton` |
| 次操作 | pill `plain` 高 24（`size="sm"` 对齐 `el-button size="small"`）：`--lnk-accent-subtle` 浅底 + `--lnk-accent-border` 描边 + `--lnk-accent-text` 文字；零新颜色令牌 | `AppPillButton` |
| 图标钮 | 圆形 40，`surface-base` + `border-subtle` | `AppIconButton` |
| 开关 | 44×26 / 20 旋钮 / 3 内缩 / 18 行程；热区 58×40；全站唯一实现 | `AppSwitch` |
| 滑槽 | 2px 轨道 / 2×8 刻度 / 24 圆拇指 + `shadow-sm` | `AppSlider` |

## 4. 批次划分

| 批次 | 范围 | 退出判据 |
|---|---|---|
| **B0**（已完成） | 设置 / 偏好 / 弹层卡片面：`SettingsPage`、`ProviderConfigDialog`、`FontSizeSettingsPanel`、`ProfilePane`、`AutoApprovePanel`、`VideoSettingsSelector`、`AudioVoiceSettingsSelector`、`SkillDiscoverPanel`、`StoriesPage` 的开关与设置滑槽 | 已合并（#1217 + 收尾 PR）；S3 白名单 0 项；S4 白名单 9 项 |
| **B1** 画布工具滑槽（✅ 已完成，2027-01-01） | `style/reference-surface.test.ts` S4 白名单剩余 9 处：笔刷大小（`AnnotateOverlay` / `NodeElementEditOverlay` / `NodeInpaintOverlay` / `InpaintPanel` / `RefineSelectionPanel`）、缩放 / 播放进度（`CanvasBottomLeftControls` / `VideoTimelineCard` / `NodeViewerView`）、裁剪微调（`CropToolPanel`）——已全部迁到 `AppSlider`（含 11 个 input 实例） | 9 处全部消费 `AppSlider`；S4 白名单 0 项；画布交互无回归（移动端缩放/选点手势不受 `touch-action: pan-y` 影响） |
| **B2** 普通内容卡片圆角 | 已产出 A/B/C/D 四类迁移前/后双主题 1:1 对照清单。**B/C/D ✅ 已完成（2027-01-01 用户拍板「先做 B、C、D」）**：19 处字面量按语义收敛——B 侧栏/抽屉内容卡（`AgentSideRail` 6 处 + `MediaInspectorDrawer` 3 处）与 C 移动端发现卡（`DiscoverPane` 2 处）→ `var(--lnk-radius-card)`（20px）；用户气泡 `.agent-bubble-user` 与 D 通知/下拉气泡面（`DockNoticeLayer`、`MultiSelectToolbar`、`RefineDock`、`RefineOutpaintDock`、`GuidePickerPopover`、`RefineToolRail` 共 7 处）→ `var(--lnk-radius-bubble)`（14px）；面板内小按钮/色块/输入框不动。**A 类画布节点卡（`neo-node.css`）暂缓不动** | S5 基线 255 → 236；新增 S8 逐选择器钉死 19 处接线；双主题 DOM 只读取证 borderRadius 与横向溢出 |
| **B3** 弹层次级 pill（✅ 已完成，2027-01-01） | 先定次级形制：原 `el-button type="primary" plain` 实为浅底描边次级操作，非 accent 实心主操作 ⇒ `AppPillButton` 增 `tone="plain"` + `size="sm"`（复用 `--lnk-accent-subtle` / `--lnk-accent-border` / `--lnk-accent-text`，新增形状令牌 `--lnk-pill-height-sm:24px` / `--lnk-pill-pad-x-sm:12px`）；`ProviderConfigDialog` 渠道行「保存」（`tone="plain" size="sm"`）与 `StoriesPage` 新建故事弹层「创建并进入画布」（`tone="accent"`）两处收口（设置/弹层面 `type="primary"` 清零） | 设置面 9 文件 `type="primary"` 0 命中（S7）；弹层仍单屏一个 accent 主操作；行为测试不回归 |

**不做**：Element Plus 基础组件的主题重皮（`el-input` / `el-tabs` 等）另立规格；不改信息架构与文案；不改颜色令牌（P0 已守护对比度）。

## 5. 每批验收判据

1. `reference-surface.test.ts` S1–S8 全绿；本批减少的字面量/白名单**同步下调**（只减不增，禁止改高基线）。
2. `design-token.test.ts` 全绿（不新增令牌，故不得出现成对性/阶梯回归）。
3. 受影响组件既有测试 + 新增/更新契约测试全绿；`vue-tsc -b` 退出 0。
4. 视觉变化批次必须给出**双主题**（dark / light）DOM 只读取证，至少断言：
   - 卡片的 `getComputedStyle(...).borderRadius`；
   - 开关 44×26 / 旋钮 20 / 热区；
   - 滑槽刻度数与拇指直径；
   - 横向溢出 `scrollWidth - clientWidth === 0`。
   取证方法沿用 #1217 上线取证脚本（只读 CDP + 本地铸造 JWT；不向生产写数据）。
5. 合并 / 部署 / 生产取证按 `docs/agent/delivery.md` 单独授权；生产部署后需过入口 200 + 新产物含本次变更类名/令牌。

## 6. 风险与约束

- **视觉改版需单独拍板**：B2 属于改版式，不得混进「修 bug」或纯重构 PR；每类卡片单独给对照截图。
- **棘轮只减不增**：迁走一个文件必须同时删白名单条目（S3/S4 已有 stale 检查）并下调 S5 基线；禁止用 `--emit-manifest` 等方式绕开。
- **移动端形态**：移动端外壳已有 `components/mobile/` 唯一所有者（`AGENTS.md` 规则），本阶段不新增 `isMobileLayout` 分支，跨端差异由容器壳承担。
- **画布交互回归风险**：B1 的缩放/播放进度/笔刷滑槽处于 canvas 手势链上，迁移后需实测触摸拖动不触发送择/滚动（`AppSlider` 已带 `touch-action: pan-y`）。

## 7. 排期建议

1. ~~B1（9 处滑槽，机械迁移 + 契约测试，独立 PR）~~ ✅ 2027-01-01 已完成（S4 白名单清零；接口保持：`@change` 语义的裁剪微调仍走原生 `change`、播放/笔刷走 `update:modelValue`）→ 2. ~~B3（弹层次级 pill 变体，设置面唯一 `type="primary"` 收口）~~ ✅ 2027-01-01 已完成（S7）→ 3. ~~B2 · B/C/D（19 处卡片面 / 气泡面圆角收敛到成对令牌）~~ ✅ 2027-01-01 已完成（S8；S5 255 → 236）→ 4. B2 · A（画布节点卡 `neo-node.css` 16 → 20，用户暂缓；待连线锚点与密集节点视觉复核后另行拍板）。
