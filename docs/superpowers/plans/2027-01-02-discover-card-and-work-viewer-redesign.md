# 实施计划：发现页作品卡与作品播放页重设计

对应规格：[`2027-01-02-discover-card-and-work-viewer-redesign-design.md`](../specs/2027-01-02-discover-card-and-work-viewer-redesign-design.md)

## 步骤

1. **WorkCard.vue**：删除 `.lnk-media-card` 外卡与白底信息区、hover 浮层「观看/分享」、类型角标与浏览量；改 `aspect-[10/7]` 全出血媒体，底部 `from-dim/80` 渐变 + 常驻三要素（项目名 / `❤`+点赞数 / 分享图标），hover 时三要素淡出且仅视频自动播放；`@media (hover: hover)` 限定 hover 行为，移动端恒显。
2. **CommunityPage.vue / DiscoverPane.vue**：骨架与栅格仅做必要对齐（保留 4 列 / 2 列与既有分类、搜索逻辑），确保两端复用同一 WorkCard。
3. **SharePage.vue + App.vue**：`share` 路由纳入沉浸式白名单；SharePage 改为深底全屏播放页，含自定义视频控制栏、信息条、动作胶囊与移动端安全区；点赞复用 `worksApi.like`，分享复用 `copyTextToClipboard`，`查看制作过程` 按 `sessionId` 条件渲染。
4. **测试与守卫**：重写 `WorkCard.test.ts` 判据（三要素 / hover 仅自动播放 / 淡出 / 点击分流）；更新 `home-profile-p3.guard.test.ts` 对 `.lnk-media-card` 的旧断言；新增 `SharePage.test.ts` 覆盖播放器、动作与排除付费按钮；补 `CommunityPage` / `DiscoverPane` 同构断言。
5. **验证**：定向 vitest、`tsc --noEmit`（web）、`pnpm --filter @lnkpi/web build`、`pnpm verify-spec-figures`、`theme-usage` 棘轮；必要时本地启动 dev server 用 CDP 只读 DOM 复核。

## 验收判据

- 发现页（PC 与移动）卡片为全出血 10:7 长方形，封面仅含项目名、❤点赞、分享；hover 仅自动播放且三要素不可见。
- 点击卡片进入 `/share/:id`，呈现参考图 3 的深底播放器 + 信息条形态（无红框付费按钮），移动端无溢出。
- 定向测试全绿，主题令牌棘轮不超标，构建通过。
