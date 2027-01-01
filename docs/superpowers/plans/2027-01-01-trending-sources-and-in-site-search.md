# 实施计划：热榜源扩展与 B 站站内搜索接入

状态：已实施（对应规格 `docs/superpowers/specs/2027-01-01-trending-sources-and-in-site-search-design.md`；合并 / 部署 / 生产取证 / 复测需单独授权）
授权边界：**仅实施与本地验证**；提交/开 PR/盯 CI 需按当轮授权执行，**合并 / 部署 / 生产取证 / 复测需单独授权**。
分支纪律：从 `origin/master` 切 feature 分支（如 `feat/trending-sources-and-bili-search`），不在 master 直接改。

## 里程碑

| # | 里程碑 | 动作 | 退出判据 |
|---|---|---|---|
| M0 | spike 复核（已完成） | 生产 api 容器只读探测 §2 的 14 项端点，记录字段与 3 连稳定性 | 已产出 §2 事实表；承诺面按实测裁剪 |
| M1 | shared 契约扩展 | `packages/shared/src/webTrendingRank.ts`：`TrendingCandidate` / `RankedTrendingItem` 增 `resultKind?: 'media'\|'topic'`，透传且不改变既有排序行为 | shared 单测全绿 + `tsc --noEmit` |
| M2 | 纯映射函数 + 单测 | `apps/server/src/media/web-content/trending/` 新增 `web-trending-sources.ts`：三个热榜映射 + B 站搜索映射 + `<em>`/实体清洗 + 番茄 PUA 检测常量；配套 `web-trending-sources.test.ts` | §7.1 全部断言绿；§7.2 变异自检 1–5 逐条转红后恢复 |
| M3 | 服务接线 | `WebTrendingService.trending` 接抖音（主+备）、微博、B 站 ranking/v2 回退与去重、`query` 路径接 B 站 `wbi/search/type?order=pubdate`；全部候选进 `rankByPopularity`；`degraded` 文案按 §4.2/§5.1 | `web-trending.service.test.ts` 全绿；既有单测不回归 |
| M4 | runtime 工具文案 | `services/pi-runtime/src/tools/web-content.ts` 更新 `web_trending.description` 与 `promptGuidelines`（`resultKind='topic'` 边界、第 1 页 20 条边界）；按 schema 预算同步瘦身，保证相对 master 增量 ≤ 0 | `verify-tool-tiering`、`verify-tool-schema-budget` 通过；runtime 单测全绿 |
| M5 | 规格回写与门禁 | 规格状态转「已拍板并实施」；跑全量门禁 | `verify-spec-figures`、`pnpm prompt-lint`、三包 `tsc --noEmit`、相关 vitest 全绿 |

## 实施顺序与关键约束

1. **先纯函数再接线**：M2 的四个映射函数零 IO，先写判据再接 `fetchJson`，避免把风控/网络不确定性混进契约测试。
2. **接线优先**：所有 HTTP 获取复用 `web-content-io.ts` 的 `fetchJson` + `BROWSER_UA` + `fetchMediaWithEgressFallback`；排序一律复用 `rankByPopularity`，禁止在 `WebTrendingService` 里另写 `sort`。
3. **不新增工具 / 依赖**：`web_trending` 已有 `query/platform/window/limit` 与 `searchResults` 通道；schema 预算逼近上限，只微调描述并等量瘦身。
4. **风控是常态**：三源全部保留 `degraded`；抖音主备、B 站 popular+ranking/v2 互为回退；任何源 412/-352/403/空列表都只降级不报错中断。
5. **话题 ≠ 媒体**：`resultKind:'topic'` 的抖音/微博热榜 URL 是搜索入口，prompt 明确禁止把它当成 `fetch_web_content` 的下载输入。

## 验证清单（提交前逐条执行）

- [x] `pnpm --filter @lnkpi/shared build` 后三包类型检查（shared/server `tsc --noEmit` 0 错；web `vue-tsc --noEmit` 0 错）
- [x] `NODE_OPTIONS= ./apps/server/node_modules/.bin/vitest run` 相关套件（49/49 绿：shared `webTrendingRank` 9 + server `web-trending-sources` 8 + `web-trending.service` 10 + `adapters` 22）；runtime `web-content.test.ts` 12/12 绿
- [x] §7.2 五条变异自检逐条执行并回读确认源码恢复（5/5 RED，恢复后 GREEN）
- [x] `pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-01-trending-sources-and-in-site-search-design.md`（0 错 0 警）
- [x] `pnpm verify-tool-tiering`（全绿）与 `pnpm verify-tool-schema-budget`（起点 `origin/master` 16127 → 改后 16100，**-27 tok**；既有超 16000 基线为并行 PR 累积，未改预算常量）；`pnpm prompt:lint` ok
- [x] 确认 `git status --porcelain` 无临时探针文件残留（`/tmp/probe-hot-search-*.mjs` 仅在生产 CVM/容器内）

## 上线取证（需单独授权后执行）

- 生产 api 容器内调 `POST /agent/internal/web-trending` 三组：`platform=all` 无 query、`query=<topic>&window=today`、`platform=all&query=<topic>&window=week`。
- 断言：`sourcesUsed` 含本次真实可用源；`items[].rankReason` 非空；`resultKind='topic'` 与 `'media'` 语义正确；`degraded` 逐条对应实际不可用源；全空场景仍返回「不要凭印象编造榜单」。
- 风控波动复验：间隔数分钟重复一次，记录 `sourcesUsed` 变化，不把单次 200 写成永久承诺。
