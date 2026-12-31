# 设置类参考表面 · 实施计划（P0–P1–P2）

> 规格：`docs/superpowers/specs/2026-12-31-settings-surface-reference-design.md`

1. **P0-a 令牌**：`apps/web/src/styles/design-tokens.css` 的 `:root` 块追加 §4 形状令牌。
2. **P0-b 原语**：新建 `apps/web/src/components/ui/`：`AppCard.vue`、`AppSwitch.vue`、
   `AppSlider.vue`、`AppPillButton.vue`、`AppIconButton.vue`、`index.ts`。
3. **P0-c 黄金参考页**：重构 `components/settings/FontSizeSettingsPanel.vue` 为原语拼装，
   行为 / testid 不变；测试 `.fs-tick` 选择器改 `.app-slider-tick`。
4. **P1 守卫**：`apps/web/src/styles/reference-surface.test.ts`（S1–S5）+ 基线常量。
5. **P2 打样迁移**：`pages/SettingsPage.vue`、`components/canvas/ProviderConfigDialog.vue`、
   `components/mobile/ProfilePane.vue`。
6. **验证**：`design-token.test.ts`、`reference-surface.test.ts`、`FontSizeSettingsPanel.test.ts`、
   `SettingsPage.test.ts`、`ProviderConfigDialog.test.ts`、`ProfilePane.test.ts`；
   `tsc --noEmit`（web/shared/server）。
