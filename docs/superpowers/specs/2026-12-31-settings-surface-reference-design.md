# 设置类参考表面（Reference Surface）设计规格

> 2026-12-31。状态：已拍板并落地 P0–P1–P2（本轮打样页 = `SettingsPage` + `ProviderConfigDialog`）。
> 视觉基准截图：字体大小面板（暗 / 亮双主题）——`appearance` 以用户提供截图为准，本文逐项抄录为表。

## 1. 目标

把「用户最满意的那一版设置面板」从**一个做对的组件**升格为**可被继承的系统**：
后续任何 PC / 移动页面（存量改造 + 新开发）只拼原语与令牌，即可自然得到同一副面貌，
且被 CI 守卫钉住、不会随迭代漂移。

范围裁决（用户 2026-12-31）：
- 卡片 20px 圆角**先只在「设置 / 偏好 / 弹层」这类卡片面定型**，其余页面按批次迁移（P3 另立项）。
- 参考表面的**形状与密度**优先推全平台（新代码一律消费原语/令牌），**存量视觉替换**逐页走。
- 本轮范围 = P0（令牌 + 原语）→ P1（黄金参考页 + 守卫）→ P2（两个打样页 + 存量开关/滑槽迁移起点）。

## 2. 第一原则（吃满上游、不重复造轮子）

| 问题 | 结论 |
|---|---|
| 等价物检索 | 颜色层已有 `--lnk-*` L2 令牌 + `design-token.test.ts`；形状层**无**任何令牌（`grep 'radius' design-tokens.css` 仅 L1 阶梯 `xs..2xl`，20/14 不在阶梯内）；组件层**无**原语（`components/common` 仅 `AppEmptyState.vue`；`AppSwitch/AppSlider` 只在 `Design_system.md §3` 被写过、代码里 0 处）；共享开关 CSS 在 `main.css` 共享段（`.auto-approve-switch`）仅覆盖一种色调 |
| 接线优先于新建 | 不新建样式表：令牌追加进 `design-tokens.css` 的 `:root` 形状块；原语落 `components/ui/`（新目录，因既有 `common/shared` 是页面级而非基础件）；`FontSizeSettingsPanel` 重构为**原语拼装**，不新增任何它已具备的行为 |
| 禁造数 | 所有数值来自参考截图对应的真实实现（`FontSizeSettingsPanel.vue` 现行源码），非发明 |

## 3. 参考表面定义（抄自基准组件）

| 维度 | 值 | 令牌 / 原语 |
|---|---|---|
| 表面层级 | 页面 `surface-canvas` → 卡片 `surface-base` + 1px `border-subtle`；嵌套气泡 `surface-sunken` | `AppCard` |
| 圆角 | 卡片 20 · 气泡/嵌套块 14 · 胶囊 `radius-full` · 圆钮 50% | `--lnk-radius-card` / `--lnk-radius-bubble` / `--lnk-radius-full` |
| 密度 | 卡内边距 16（宽松场景 24）· 卡间 12–14 · 4px 网格 | `--lnk-card-pad` / `--lnk-card-gap` |
| 主操作 | pill `accent` 底 + `text-on-accent` 字 + 600 字重，高 36，默认每屏一个 | `AppPillButton` |
| 二级图标钮 | 圆形 40，`surface-base` 底 + 1px `border-subtle` | `AppIconButton` |
| 开关 | 轨道 44×26（`radius-full`，关 = `border-subtle`）· 旋钮 20 · 内缩 3 · 行程 18 · ON = `accent` | `AppSwitch`（`tone=warning` 用于「注意力态」如授权自动生成） |
| 滑槽 | 轨道 2px · 刻度 2×8 · 拇指 24 圆白实心（`--lnk-text-on-accent` + 成对 `--lnk-slider-thumb-border` + `shadow-sm`） | `AppSlider` |
| 文字 | 顶栏标题 `text-md` / 600；行标题 `text-base` / 500；辅助 `text-xs` / `text-muted` | 既有字号令牌 |

## 4. 令牌（P0）

追加于 `design-tokens.css` 的 `:root` 块（形状与主题无关 ⇒ 单定义、不进深/浅成对块）：

```
--lnk-radius-card: 20px;  --lnk-radius-bubble: 14px;
--lnk-card-pad: 16px;     --lnk-card-gap: 12px;
--lnk-switch-width: 44px; --lnk-switch-height: 26px; --lnk-switch-knob: 20px;
--lnk-switch-inset: 3px;  --lnk-switch-travel: 18px;
--lnk-pill-height: 36px;  --lnk-pill-pad-x: 16px;
--lnk-circle-control: 40px;
--lnk-slider-thumb: 24px; --lnk-slider-track: 2px;
--lnk-slider-tick-w: 2px; --lnk-slider-tick-h: 8px;
```

颜色型组件令牌**必须深浅成对**（与形状令牌单定义不同）：

```
:root, :root[data-theme='dark'] { --lnk-slider-thumb-border: rgba(255, 255, 255, 0.28); }
:root[data-theme='light']      { --lnk-slider-thumb-border: rgba(23, 25, 35, 0.45); }
```

> **2027-01-01 规格纠偏**：2026-12-31 立项时本表把「24px 白拇指」误写成 `surface-base` 填充，与卡片同色 ⇒ 双主题下填充对比度均 1.00:1，暗色黑投影不可见、亮色描边仅 1.60:1，○ 融进背景。纠偏为 `--lnk-text-on-accent` 恒白实心（与 `AppSwitch` 旋钮同族）+ 成对描边（暗色 0.28 勾边、白拇指压暗卡 17.3:1；亮色 0.45 合成 2.88:1 + `shadow-sm` 分离白压白）。因 S4 白名单清零且零消费方覆写拇指样式，**改 `AppSlider.vue` 一处即全站滑槽同步生效**。

## 5. 原语（P0，`apps/web/src/components/ui/`）

`AppCard` · `AppSwitch` · `AppSlider` · `AppPillButton` · `AppIconButton`（+ `index.ts` 桶导出）。
约束：只消费 `--lnk-*` 令牌；不写 PC/移动分支（容器壳决定全屏页还是弹层）；触控目标与
`:focus-visible` 外环沿用既有规范；`aria-checked` / `aria-valuetext` 语义不降级。

## 6. 守卫（P1，`apps/web/src/styles/reference-surface.test.ts`）

| 判据 | 内容 |
|---|---|
| S1 令牌存在且取参考值 | 形状令牌与 `--lnk-slider-thumb-border` 在 `design-tokens.css` 中定义且值等于 §4 |
| S2 黄金参考页消费原语 | `FontSizeSettingsPanel.vue` 必须导入并使用 `AppCard/AppSwitch/AppSlider/AppPillButton/AppIconButton`，且文件内无字面量 `border-radius: <n>px` / 无 44px 开关尺寸 |
| S3 开关唯一性（棘轮） | 全仓 `role="switch"` 只允许出现在 `ui/AppSwitch.vue` 与白名单文件（存量清单只减不增） |
| S4 滑槽唯一性（棘轮） | 全仓 `type="range"` 只允许出现在 `ui/AppSlider.vue` 与白名单文件（只减不增） |
| S5 圆角字面量棘轮 | `border-radius:\s*\d+px` 全仓计数 ≤ 基线（只减不增） |
| S6 滑槽拇指对比度（2027-01-01） | `AppSlider` 的 webkit / moz 拇指必须白实心 `--lnk-text-on-accent` + `--lnk-slider-thumb-border` + `shadow-sm`，不得回退 `surface-base`；描边令牌深浅成对且亮色 alpha ≥0.40 |
| S7 弹层次级 pill（2027-01-01 P3 · B3） | 设置面 9 文件不出现 `type="primary"`；`AppPillButton` 的 `tone="plain"` 复用 `--lnk-accent-subtle` / `--lnk-accent-border` / `--lnk-accent-text`，无字面量颜色；`ProviderConfigDialog` 渠道行「保存」消费 `tone="plain" size="sm"` |

## 7. 迁移（P2）

- `FontSizeSettingsPanel.vue`：清空本地样式中的形状字面量，改为原语拼装（= 黄金参考页）。
- `SettingsPage.vue`：3 个卡片 → `AppCard`；字体大小弹层容器圆角 → `--lnk-radius-card`。
- `ProviderConfigDialog.vue`：dialog 圆角 → `--lnk-radius-card`；内容区卡片 → `AppCard`；页脚「完成」→ `AppPillButton`；开关 → `AppSwitch`。
- `ProfilePane.vue`：两个手写开关（触感 / 授权自动生成）→ `AppSwitch`（后者 `tone="warning"`），删除本地重复 CSS。
- **2027-01-01 · P2 收尾批次**（PR 随附）：
  - `AutoApprovePanel.vue` / `VideoSettingsSelector.vue` / `SkillDiscoverPanel.vue`（2 处）开关 → `AppSwitch`；`styles/main.css` 的 `.auto-approve-switch` 全局共享段**整段删除**（全站开关唯一实现 = `AppSwitch`，S3 白名单清零）。
  - `AppSwitch` 补 `::after { inset: -7px }` 触控热区（视觉仍 44×26，命中面 58×40），承接 `SkillDiscoverPanel` 原 51×31 开关 `::after` 的 ≥44 触摸目标承诺。
  - `VideoSettingsSelector.vue` / `AudioVoiceSettingsSelector.vue`（3 处）/ `StoriesPage.vue` 的 `type="range"` → `AppSlider`（S4 白名单 12 → 9；剩余 9 处均为画布工具控件，已在 P3 · B1 全部迁移 ⇒ S4 白名单清零）。

## 8. 非目标

- 不推平全站圆角（P3 单独立项，按页面批次迁移）。
- ~~不替换三处 `.auto-approve-switch` 的全局 CSS 遗留~~（2027-01-01 已完成：迁移 `AutoApprovePanel.vue` 并删除 `main.css` 共享段；S3 白名单清零）。
- 不迁移画布工具类滑槽（剩余 9 处：笔刷/缩放/播放进度/裁剪微调）与全站圆角推平（P3 单独立项）。
- 不做 el-input / el-tabs 的 Element Plus 主题重皮（另立）。

## 9. 风险

- 形状令牌与主题无关、明确置于 `:root` L1 块（若在未来被放进深/浅成对块会触发 `design-token.test.ts` 成对性判断）；颜色型组件令牌（如 `--lnk-slider-thumb-border`）则必须在深/浅块严格成对定义。
- 白名单棘轮必须允许「迁移只减」：每次迁走一个文件就从白名单删除，新增必须走原语。
