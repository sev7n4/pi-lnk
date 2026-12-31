# 实施计划 · 网页内容抓取与热度发现（2027-01-01）

> 规格 SSOT：[`2027-01-01-web-content-fetch-trending-design.md`](../specs/2027-01-01-web-content-fetch-trending-design.md)（状态：已拍板并实施，M0 实测与偏差已回写规格 §2.1）
> 实施偏差（M0 实测后按规格 §2.1 裁剪，其余按本计划落地）：B 站改走公开 Web API（`BilibiliAdapter`，不引入 yt-dlp）；抖音恒 `needs_login`；红果 `unsupported_site`（P2）；番茄首期只做书信息 + 公开目录、正文 fail-closed；热度无 query 仅 B 站 `popular`；schema 预算按规格 §10.3 以瘦身两工具自身描述达标（15992/16000），未下沉既有常驻工具。
> 纪律：分支开发（`feat/web-content-fetch`，从 `origin/master` 切）；master 恒等于 origin/master；提交前 `tsc --noEmit` 三包（shared/server/web）；**vitest 只转译不类型检查**（本地测试绿 ≠ 可构建）；**合并 / 部署 / 生产取证 / 复测需单独授权**。
> 本计划**只到 PR 就绪**；不合并、不部署。

---

## M0 · 前置 spike（先做，用实测裁剪承诺面）

- [ ] api 容器可用性：`docker exec lnkpi-api sh -c 'command -v ffmpeg ffprobe node yt-dlp; node -v'` 记录基线（预期 ffmpeg/ffprobe/Node 22 在，`yt-dlp` 不在）
- [ ] 镜像内落 `yt-dlp` 独立二进制（`deploy/docker/Dockerfile.api`：下载 Linux x86_64 release 二进制到 `/usr/local/bin/yt-dlp`，pin 版本号），构建后验证 `yt-dlp --version`
- [ ] 容器内出网实测（**子进程必须 `--proxy ""` 且 spawn env 剔除 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`**）：B 站 / 抖音 / 红果分享链各 1 条真实链接 → 记录能否下载、清晰度、是否要 cookie
- [ ] 番茄实测：书页 `chapterList` 字段结构（是否带锁章标志）；首章公开阅读页正文是否可读汉字（U-1/U-2）
- [ ] 平台榜单接口实测（带 UA + Referer）：`api.bilibili.com/x/web-interface/popular`、`ranking/v2`；抖音热榜、番茄榜单是否可匿名取（U-3）
- [ ] 产出《平台 × 可用性 × 清晰度/正文可读 × 需否 cookie × 接口风控》实测表，回写规格 §6.1 / §7.2 的承诺面与 §13 未决项
- [ ] **退出闸**：任一承诺面未过实测 ⇒ 对应平台从 P1 承诺面移除并在规格标注（不静默带病上线）

## M1 · shared 纯函数契约

文件：`packages/shared/src/webContentRoute.ts`（新）、`packages/shared/src/webTrendingRank.ts`（新）、`packages/shared/src/index.ts`（导出）、对应 `*.test.ts`（新）

- [ ] `extractShareUrl(text): string | null`：整段分享文本抽第一个 http(s) URL；容忍中文标点/换行包裹；非 http(s) 返回 null
- [ ] `normalizeUrl(url)`：去跟踪参数、统一 host 小写；`routeByHost(url): 'fanqie' | 'bilibili' | 'douyin' | 'hongguo' | 'generic-html' | 'direct' | 'unsupported'`
- [ ] `rankByPopularity(items, { window, nowMs })`（`nowMs` 由调用方注入，函数内零 `Date.now()`）：
  - 窗口过滤 `publishedAt`（窗口内 → 保留；窗口外 → 剔除并标 `rankReason:'发布时间超出窗口'`；缺失 → 保留 + `publishedAtUnknown:true` 且排末尾）
  - 排序键：平台原序/原值；缺 metrics 不补 0；同分按 `url` 字典序稳定
  - 输出 `rank`（1..n）与 `rankReason`（非空）
- [ ] 单测覆盖：混合有/无日期的输入、全缺日期、空列表、同输入幂等
- [ ] 变异自检：把 unknown 当窗口内 ⇒ 用例红；把缺 metrics 补 0 ⇒ 用例红

## M2 · 服务端管线（Nest）

文件：`apps/server/src/media/web-content/`（新目录）：`web-content-route.ts`、`ytdlp.adapter.ts`、`fanqie.adapter.ts`、`html-chapter.adapter.ts`、`direct.adapter.ts`、`web-content-fetch.service.ts`；`apps/server/src/assets/persist-remote.service.ts`（扩 `kind` + 新增 `persistLocalFile`）；`apps/server/src/assets/assets.controller.ts`（`@IsIn` 扩 `'text'`）；`apps/server/src/agent/agent-canvas-tools.controller.ts` + `agent-canvas-tools.service.ts`（新方法 `fetchWebContent`）；对应 `*.test.ts`

- [ ] `YtdlpAdapter`：固定参数数组 `execFile`（禁 shell / 禁 `--exec`）；spawn env 剔除代理变量 + `--proxy ""`；`--dump-single-json` 探测、`-f` 选择、`--merge-output-format mp4`、`--no-playlist`；超时与 stderr 截断进错误码映射
- [ ] `FanqieAdapter`：书页 SSR 取目录（`chapterList`）+ 公开阅读页正文抽取；锁章/付费 ⇒ `paid_chapter`（判据：`chapterList` 标志或正文长度阈值 fail-closed）；正文不可读 ⇒ `empty_content`（U-1 结论决定是否开）
- [ ] `HtmlChapterAdapter`：复用 Readability/Turndown 依赖链（与 `web_fetch` 同源）；同域「下一章」翻页，`chapters` 默认 1 上限 5
- [ ] `DirectAdapter`：流式下载 + `content-type` 白名单（拒把 HTML 当媒体入库——上一轮已点名的缺陷形态）
- [ ] 校验：ffprobe（媒体）/ 字数章节（文本）；上限 200MB / 30min / 5MB（文本）；`assertSafeOutboundUrl`
- [ ] `persistLocalFile({ userId, kind, filePath, ext, contentType, label, metadata })`：复用 `storage.putStream` + `userAsset.upsert`；`kind` 允许集扩 `'text'`（两处同步：`persist-remote.service.ts` 类型 + `assets.controller.ts` `@IsIn`）
- [ ] `fetchWebContent`：`dry_run` 分支只探测不下载；`add_to_canvas=true` 时在转存后调 `uploadMediaToCanvas`（平台 URL ⇒ 零重复下载）；错误码表逐条（`invalid_url` / `unsupported_site` / `needs_login` / `paid_chapter` / `drm_protected` / `egress_blocked` / `too_large` / `timeout` / `empty_content` / `quota_exceeded`）
- [ ] 配额与并发：每用户 10 次/小时（成功计）滑窗 + 进程内信号量 3；临时目录 `finally` 清理
- [ ] 端点：`POST /api/agent/internal/fetch-web-content`（服务令牌，包络 `{code,message,data}`）；Nest 侧不新增浏览器端点（P2 的 attach 另开）
- [ ] 单测：路由分派、适配器错误映射、`add_to_canvas` 调/不调、上限/配额、临时目录清理、spawn argv+env 断言（假 spawn 注入）

## M3 · 热度发现端点

文件：`apps/server/src/media/web-content/trending/`（`bilibili.trending.ts`、`web-trending.service.ts`）、`agent-canvas-tools.controller.ts`（`POST /api/agent/internal/web-trending`）、`*.test.ts`

- [ ] B 站：`popular` + `ranking/v2`（带浏览器 UA + Referer），字段 `title/bvid/pubdate/stat.*` 原样透出
- [ ] 抖音 / 番茄 / 微博：按 M0 spike 结论决定「启用」或「进 `degraded` 并明示」（未过实测不得返回编造数据）
- [ ] `query` 分支：Tavily `web_search`（接线既有供应方时间参数，若其支持）+ 候选补齐（对可识别平台 URL 调 dry_run 补 stats，最多 2×limit）
- [ ] 输出经 `rankByPopularity`；端点超时 20s
- [ ] 单测：无 query 只走榜单；`degraded` 文案；字段缺失不补 0；`sourcesUsed` 与实际一致

## M4 · runtime 工具（常驻 + 门禁）

文件：`services/pi-runtime/src/tools/web-content.ts`（新）、`services/pi-runtime/src/tools/config.ts`（注册）、`services/pi-runtime/src/tools/tiering.ts`（`ALWAYS_ON_TOOL_NAMES` 加两名）、`config.ts` 的 `TOOL_TIMEOUT_OVERRIDES`（`/agent/internal/fetch-web-content: 300_000`、`/agent/internal/web-trending: 20_000`）

- [ ] `fetch_web_content`（`tier:'write_light'`）：参数按规格 §3.1；`promptGuidelines` 写清「dry_run → ask_user 一次 → 执行」「付费/锁章照实告知」；描述文本含「超时默认不加入画布」「同回合 ask_user 只用一次」
- [ ] `web_trending`（`tier:'read'`）：参数按规格 §3.2；`promptGuidelines` 写清「最近/当天/本周最火先用本工具」「`publishedAtUnknown` 不得声称符合时间窗」「不要凭印象列链接」
- [ ] **门禁**：`pnpm verify-tool-tiering`（A1–A4：两工具在常驻集且与描述点名一致）
- [ ] **门禁**：`pnpm verify-tool-schema-budget`（基线约 14.5k / 预算 16k）；超预算 ⇒ 本 PR 内下沉等量既有常驻工具（须先证无 `COMPOSED_IDS` 规则与 `skills/*.md` 点名），**不许改预算常量**
- [ ] 单测：描述契约断言（含关键词，负向自检：删句即红）；tools 列表含两工具且 alwaysOn；超时覆盖已配

## M5 · 前端产物卡（方案 B）

文件：`apps/web/src/components/agent/turnTimeline.ts`、`deliverySummary.ts`、`AgentTurnTimeline.vue`、`AgentDeliveryLongCard.vue`、`apps/web/src/pages/CanvasPage.vue`

- [ ] `TimelinePart` 增 `fetched_media` 支（字段按规格 §5.1）；`parseFetchedMediaToolResult` 照 `parseCharacterCardToolResult` 写法（`probe!==true && assetId && url` 才建）；`tool_result` 分支挂 `FETCHED_CONTENT_TOOLS = new Set(['fetch_web_content'])`；稳定 id `fetched-media:<assetId>`
- [ ] `deliverySummary.ts`：`DeliveryItem` 增 `key/assetId/mediaKind/nodeId?`；`turnDeliveryItems` 收 `fetched_media` 并按 `nodeId` 与 artifact 去重（artifact 优先）；节点已删仍保留 fetched 项（与 artifact 的裁剪不同）
- [ ] `AgentTurnTimeline.vue`：模板 `:key="item.key"`；`deliveryViewerNodeOf` → 增 `virtualNodeOf(item)`；`onDeliveryTileOpen` 两分支（在册节点既有路径 / 虚拟节点）；`onDeliveryLongCardEdit/Add` 对无 `nodeId` 条目 no-op 且模板隐藏按钮；`deliveryThumbOf` 兼容 fetched 项
- [ ] `AgentDeliveryLongCard.vue`：`nodeId` 可缺省；来源角标（`platform`）+ `durationSec`/`charCount` 小字（仅现有 L2/L3 令牌）
- [ ] `CanvasPage.vue`：文本类虚拟节点打开前按 `url` 取文本（≤1MB）填 `data.content`；超限/失败 ⇒ 新标签打开
- [ ] 测试：`turnTimeline` 派生用例（正常/probe/error/畸形/幂等）；`deliverySummary` 去重与保留用例；组件静态契约（无 nodeId 隐藏按钮）；`design-token.test.ts` 绿
- [ ] 变异自检：去重删掉 ⇒ 双卡用例红；`probe:true` 建卡 ⇒ 用例红

## M6 · 门禁收口与 PR

- [ ] `pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md` 0 error / 0 warning
- [ ] `pnpm verify-tool-tiering`、`pnpm verify-tool-schema-budget`、`pnpm prompt-lint`（本包不改规则文件；若实施期需要写规则 ⇒ 改按 6 处同步并更新 `EXPECTED`）
- [ ] `tsc --noEmit`（shared / server / web）+ 相关 vitest 套件全绿（或 CI 全绿佐证）
- [ ] 开 PR（`feat/web-content-fetch` → master）：PR 描述附 M0 实测表、门禁结果、变异自检证据、§11 明确不做清单
- [ ] **停在此处**：合并 / 部署 / 生产取证 / 复测不在本计划授权内

---

## 风险与回滚

| 风险 | 缓解 | 回滚 |
|---|---|---|
| 平台接口/反爬随时变（yt-dlp extractor、B 站风控） | pin yt-dlp 版本 + 错误码分类 + 指标 `web_content_fetch_total{outcome}` | 环境变量 kill switch（`WEB_CONTENT_FETCH_ENABLED`，缺省开）关掉两工具注册 |
| 常驻 schema 预算超限 | M4 门禁 + 下沉等量常驻工具 | 撤两工具常驻（回到延迟集需同时改描述指引） |
| 番茄正文不可读 / 锁章判据误放 | M0 实测 + fail-closed 阈值 | 关闭 `FanqieAdapter`，保留通用章节页 |
| 出网代理阻断子进程 | `--proxy ""` + 清 env + M0 容器实测 | 子进程无降级能力，直接返回 `egress_blocked` |
