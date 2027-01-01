# 热榜源扩展与 B 站站内搜索接入（`web_trending` 增强）设计规格

状态：已拍板并实施（2027-01-01；生产只读 spike 结论见 §2，实现与判据见 §7；合并 / 部署 / 生产取证仍待单独授权）
前置：`docs/superpowers/specs/2027-01-01-web-content-fetch-trending-design.md`（主规格，以下称「主规格」）
分支约定：实现走 feature 分支 + PR + squash merge；**本规格与配套计划不含合并 / 部署 / 生产取证授权**，三者需单独授权。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图全部为**结构图**（内嵌 Mermaid）；本包不改 UI，无 SVG 视觉稿。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | `web_trending` 无 query 的多源热榜聚合与降级链路 | §4.1 | 验收各平台来源的接入/降级与不造数纪律 |
| 图 2 | 内嵌 Mermaid | 有 query 的 B 站站内搜索与 `rankByPopularity` 同源消费链路 | §5.1 | 验收窗口过滤、排序口径与强清洗 |

## 1. 目标与非目标

### 1.1 目标（可验收）

1. **补齐热榜源**：在既有 B 站 `popular` 之外，接入匿名可用的抖音热榜、微博热榜、B 站 `ranking/v2` 回退源；番茄榜与红果榜经 spike 判定不可读/无结构，显式写入 `degraded`，不冒充有数据。
2. **补 B 站站内搜索**：在 `web_trending(query)` 路径接入 B 站公开搜索接口，按「时间窗内播放量原值」产出候选，与 Tavily 候选**共用** `rankByPopularity`，不另写排序逻辑、不新增工具。
3. **登录态 spike 有结论**：热榜三源全部匿名可用、零 cookie；抖音/微博站内搜索需登录或跳 passport ⇒ 首期不做站内搜索登录态托管。
4. **诚实边界**：抖音/微博热榜产出的是**话题词 + 热度值 + 搜索入口**，不是可直接下载的视频 URL；工具描述与返回语义不得让模型误以为可把话题词直接交给 `fetch_web_content` 下载。

### 1.2 第一原则声明（AGENTS.md）

任何新增判据 / 工具 / 数据字段 / 引擎，立项前必须回答：① 等价物检索；② 接线优先于新建；③ 禁造数 / 禁自报。本规格逐项落在 §3，结论是**零新增工具、零新增 npm 依赖、零新增数据库字段、零新增 SSE/画布写通道**，只在既有 `WebTrendingService` 内新增三个纯映射函数与两条平台公开端点接线。

## 2. 生产只读 spike 事实基座（2027-01-01 17:20–17:30，api 容器直连，清空坏代理 env）

> 探针为只读 GET，无登录、无 cookie、无解密/绕过；同一端点 3 连测记稳定性。

| # | 端点 | 结果 | 字段与可用性结论 |
|---|---|---|---|
| S1 | `https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1`（UA+Referer） | 200 `code:0`，3/3 | 既有源，稳定；平台原序 + `stat.view/like/danmaku` + `pubdate` |
| S2 | `https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all`（UA+Referer） | 200 `code:0`，3/3 | **本次稳定**（M0 曾 -352 ⇒ 属波动风控）；可作 popular 并列/回退源，与 popular 按 bvid 去重 |
| S3 | `https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383`（UA+Referer `https://www.douyin.com/`） | 200 `status_code:0`，3/3 | `data.word_list[]` 50 条：`word / hot_value / position / event_time / group_id`；**匿名可用，无需登录** |
| S4 | `https://www.iesdouyin.com/web/api/v2/hotsearch/billboard/word/`（同 UA） | 200 `status_code:0` | `word_list[]` 50 条：`word / hot_value / label` + `active_time`；轻量备用源，与 S3 热度值一致 |
| S5 | `https://weibo.com/ajax/side/hotSearch`（UA+Referer `https://weibo.com/`） | 200 `ok:1`，3/3 | `data.realtime[]` 52 条：`word / num / rank / realpos / flag / label_name`；**本次稳定**（M0 曾 403 ⇒ 波动风控）；`data.hotgovs` 为置顶政务 |
| S6 | `https://fanqienovel.com/rank` | 200 SSR 64KB | `window.__INITIAL_STATE__.rank.book_list[]` 含 `bookId / wordNumber / lastChapterUpdateTime / readCount / category`；但 `bookName / author / abstract` **PUA 字体混淆约 55%**（如「探郎」）⇒ 标题不可读，不做字体映射还原 ⇒ 不输出榜单 |
| S7 | `https://www.hongguoduanju.com/` → 301 → `https://hongguoduanju.com/` | 200 HTML 160KB | 无 `__INITIAL_STATE__`，无可解析榜单结构 ⇒ 不承诺 |
| S8 | 第三方聚合 `https://60s.viki.moe/v2/douyin` / `/weibo` | 200，50 条 | 与直连 S3/S5 同源同值；`/bili` 429；`vvhan` / `imsyy` / `pearktrue` 均不可达 ⇒ **聚合源是更弱等价物，不引入** |
| S9 | `https://api.bilibili.com/x/web-interface/search/type?...&order=totalrank` | 200 `code:0`，20 条 | 返回 `bvid / title / play / like / danmaku / favorites / pubdate / duration / author`；`title` 含 `<em class="keyword">` 高亮需剥 |
| S10 | `https://api.bilibili.com/x/web-interface/wbi/search/type?...&order=click` / `order=pubdate` | 200 `code:0`，3/3 稳定 | `order=click` 首条为 2020 年老高播放视频（`play=123583511`）⇒ **today/week 窗口不能直接用 click 排序，否则候选全被窗口过滤** |
| S11 | `https://api.bilibili.com/x/web-interface/search/type?...&order=click` | 412 | 非 wbi 端点 + click 组合触发风控 ⇒ 统一走 wbi 端点，412/-352 进 `degraded` |
| S12 | 抖音站内搜索 `/aweme/v1/web/general/search/single/` | 200 `status_code:2483` | `status_msg: "请先登录，再继续搜索吧"` ⇒ 明确 `needs_login`，不做凭据托管 |
| S13 | 微博站内搜索 `s.weibo.com/weibo?q=` / `weibo.com/ajax/statuses/searchTopics` | 302 → `passport.weibo.com/visitor/...` | 访客跳转 ⇒ 不做登录态托管 |
| S14 | 番茄站内搜索 `/search?keyword=`、`/page/search?keyword=` | 404 | 无公开 web 搜索页 ⇒ `unsupported_site` |

> ⚠️ **spike 与主规格 M0 结论的差异（必须记录）**：M0 时抖音热榜被判 `needs_login`、微博热榜被判 403、B 站 `ranking/v2` 被判 -352；本次在生产 api 容器匿名直连全部 200 且 3/3 稳定。原因是**出口 IP 风控随时间/出口波动**，不是「永久可用」。因此实现必须对三源均保留 `degraded` 兜底与「双源互备」（抖音 S3+S4、B 站 popular+ranking/v2），不能把本次 200 写成永久承诺；同时**不把 `degraded` 从 M0 已裁剪的下载承诺面里删掉**——抖音视频下载仍 `needs_login`，热榜可用 ≠ 视频可下载。

## 3. 等价物检索与接线结论（第一原则落地）

| 候选等价物 | 检索结果 | 结论 |
|---|---|---|
| 新工具 `web_platform_search` | 既有 `web_trending` 已具备 `query/window/platform/limit` + `searchResults` 内部 DTO + `rankByPopularity` 消费链；常驻工具 schema 预算现状已逼近上限（主规格记录 `15992/16000`，本包实施起点 `origin/master=5612f6aa3` 实测 `16127/16000`） | **不新增工具**，扩展 `web_trending` 的 query 路径；本包描述与参数瘦身使预算降至 `16100/16000`（相对 master **-27 tok**，未改预算常量；超 16000 的 100 tok 为并行 PR 既有超基线） |
| OpenMediaCrawl / MediaCrawler / catbus / yt-dlp | 主规格 §6.1 与 §11 已裁决：不引入采集框架、不移植签名/绕过、不做批量与登录态托管；热榜与 B 站搜索均为单次匿名公开 GET | **不新增依赖**，复用 `web-content-io.ts` 的 `fetchJson` + `BROWSER_UA` + `fetchMediaWithEgressFallback` |
| 第三方热点聚合（60s / vvhan / imsyy） | S8：与直连同源同值或部分 429/不可达，且引入外部可用性耦合 | **不接入**，直连平台公开端点为单一真相 |
| `rankByPopularity` | `packages/shared/src/webTrendingRank.ts` 已有窗口过滤 + 平台原序/原值排序 + `rankReason` + `publishedAtUnknown` | **直接接线**，禁止在适配器或服务里另写排序 |
| 前端产物/卡片 | 热榜条目是文本候选而非产物；`web_trending` 已是 `tier:'read'` | **零前端改动** |

## 4. 热榜源扩展（无 `query` 路径）

图 1 给出无 query 时多源聚合与降级链路：每个源独立尝试，失败只写 `degraded`，任一源成功即产出候选，全失败时返回「不要凭印象编造榜单」。

```mermaid
flowchart TD
  A["web_trending 无 query"] --> B{"platform 过滤"}
  B -->|all / bilibili| C["B 站 popular + ranking/v2 按 bvid 去重"]
  B -->|all / douyin| D["抖音 hot/search/list，失败回落 iesdouyin"]
  B -->|all / weibo| E["微博 ajax/side/hotSearch"]
  B -->|all / fanqie| F["番茄：PUA 标题不可读 ⇒ degraded"]
  B -->|all / hongguo| G["红果：无榜单结构 ⇒ degraded"]
  C --> H["TrendingCandidate 数组"]
  D --> H
  E --> H
  H --> I["rankByPopularity 同源排序"]
  I --> J["items + sourcesUsed + degraded"]
```

**图 1 · 无 query 的多源热榜聚合：每源独立 fail-soft，番茄/红果显式 degraded，排序统一收敛到 rankByPopularity。**

### 4.1 映射契约（纯函数，与 `mapBilibiliPopular` 同风格）

- `mapDouyinHotList(payload)`：只取 `data.word_list[]` 中 `word` 非空且 `hot_value` 为有限非负数的项；产出
  `{ title: word, url: 'https://www.douyin.com/search/' + encodeURIComponent(word), platform: 'douyin', resultKind: 'topic', metrics: [{ source:'douyin.hot_list.hot_value', label:'热度值', value: hot_value }], order: position, ...(event_time>0 ? { publishedAt: new Date(event_time*1000).toISOString() } : {}) }`。
  `order` 用 `position`（榜单原序 1 起），与 `metrics` 同入 `rankByPopularity`；`order` 优先于 `metrics` 决定同平台内排序，符合「平台榜单原序」口径。
- `mapWeiboHotSearch(payload)`：`ok !== 1` 返回空；只取 `data.realtime[]` 中 `word` 非空且 `num` 有限非负的项；`url = 'https://s.weibo.com/weibo?q=' + encodeURIComponent(word_scheme ?? word)`，`platform:'weibo'`，`resultKind:'topic'`，`metrics:[{ source:'weibo.hot_search.num', label:'热度值', value: num }]`，`order: realpos ?? rank`；`data.hotgovs` 置顶政务不入候选（避免把非热度置顶当 Top 1）。
- `mapBilibiliRanking(payload)`：复用 `mapBilibiliPopular` 同口径字段（`bvid/title/pubdate/stat`），`platform:'bilibili'`，`resultKind:'media'`，并按 `bvid` 与 `popular` 去重（popular 优先）。
- `TrendingCandidate` / `RankedTrendingItem` 增 `resultKind?: 'media' | 'topic'`（有真实写入方与消费方，非造字段）：`'topic'` 表示「话题词 + 热度，需再检索/定位具体媒体」，`'media'` 表示「具体媒体 URL（可被 `fetch_web_content` 消费）」。既有测试字面量在 `resultKind` 缺省时保持兼容；三个新映射恒写入该字段。

### 4.2 失败与降级

| 情形 | 行为 |
|---|---|
| 单源 HTTP 非 200 / 超限 / 解析空 | 写 `degraded: '<platform>: <reason>'`，不影响其他源 |
| 抖音主接口失败 | 回落 S4 `iesdouyin` 轻量接口；两者均失败才 degraded |
| B 站 popular 失败 | 回落 ranking/v2；反之亦然；两者均失败才 degraded |
| 番茄榜 | 恒 `degraded: 'fanqie: 榜单书名字段 PUA 字体混淆，未做映射还原，不输出不可读榜单'` |
| 红果榜 | 恒 `degraded: 'hongguo: 首页无公开榜单结构化数据，首期不提供'` |
| 全源空 | 保持既有 `message: '所有平台来源均不可用（见 degraded）；不要凭印象编造榜单。'` |

## 5. B 站站内搜索（有 `query` 路径）

图 2 给出 `web_trending(query)` 的升级链路：runtime 仍只传 Tavily `searchResults/searchError`；api 侧新增 B 站站内搜索，与 Tavily 候选合并后交同一个 `rankByPopularity`。

```mermaid
flowchart TD
  A["web_trending query"] --> B["runtime: searchTavily day/week"]
  B --> C["api: searchResults 清洗为候选"]
  A -->|"platform=all 或 bilibili"| D["api: wbi/search/type order=pubdate"]
  D --> E{"200 且 code=0？"}
  E -->|是| F["mapBilibiliSearch：剥 HTML 高亮 + play/like/danmaku 原值"]
  E -->|否| G["degraded 写明风控"]
  C --> H["rankByPopularity 同源窗口过滤与排序"]
  F --> H
  H --> I["items + degraded"]
```

**图 2 · 有 query 的站内搜索与 Tavily 候选同源消费：B 站搜索按发布时间取第 1 页，再由 rankByPopularity 在窗口内按播放原值排序。**

### 5.1 请求与排序口径

- 端点：`https://api.bilibili.com/x/web-interface/wbi/search/type`，参数 `search_type=video&keyword=<encoded>&order=pubdate&page=1`，`BILI_HEADERS`（UA + `https://www.bilibili.com/` Referer），超时沿用 `WEB_CONTENT_LIMITS.apiTimeoutMs`。
- **为什么 `order=pubdate` 而不是 `click`**（S10 实证）：`today` = 近 24h、`week` = 近 7d，若按 `click` 取第 1 页，返回的是历史高播放存量（实测首条 2020 年视频），会被 `rankByPopularity` 的时间窗全部剔除 ⇒ 零窗口内样本。按 `pubdate` 取最新第 1 页 20 条，候选带 `pubdate` 与 `play` 原值，`rankByPopularity` 先按窗口过滤、再按 `metrics[0].value`（`play`）降序 ⇒ 「最近一周/当天流量最高」在可观测样本内成立。
- `mapBilibiliSearch(payload)`：只取 `type==='video'` 且 `bvid` 非空的项；`title` 必须先剥 `<em class="keyword">…</em>` 等 HTML 标签并解码常见实体（`&amp; &lt; &gt; &quot; &#39;`），禁止把 HTML 原样交给模型；`url = 'https://www.bilibili.com/video/' + bvid`；`publishedAt = new Date(pubdate*1000).toISOString()`（`pubdate` 缺失则不写，由 `rankByPopularity` 标 `publishedAtUnknown`）；`metrics` 依序写入 `play` / `like` / `danmaku` / `favorites`（只写有限非负值，缺字段不补 0）；`resultKind:'media'`；**不设 `order`**，让 `rankByPopularity` 以 `play` 原值排序。
- 与 Tavily 候选合并：B 站搜索结果在前（有真实平台热度原值），Tavily 候选在后（无热度、按确定性 tie-break）；同一 URL 去重，B 站结果优先。
- `degraded` 必须写明两条边界：① `bilibili.search: 仅取公开搜索第 1 页 20 条，非全站全量`；② `douyin.search: needs_login（status_code=2483），首期不提供站内搜索` / `weibo.search: 跳转登录访客页，首期不提供` / `fanqie.search: 404，首期不提供`（在 `platform='all'` 或对应平台时写入）。
- 站内搜索成功时，既有 `degraded` 中「检索候选未附带平台播放/点赞数（B 站 view 接口 412 风控）⇒ 仅按来源顺序保留」的文案**只针对 Tavily 候选**，不得与 B 站站内搜索候选混淆；若两项同时存在，应分别表述。

### 5.2 工具描述与 promptGuidelines（仅文本更新，不新增工具）

- `web_trending.description` 增：无 query 返回 B 站/抖音/微博平台热榜原序与热度原值；有 query 时叠加 B 站站内搜索第 1 页与 Tavily 时间窗检索；`resultKind:'topic'` 是话题词搜索入口、不是可直接下载的视频 URL。
- `promptGuidelines` 增：「热榜里的 `resultKind='topic'` 是话题词与搜索入口，不能把该 URL 直接交给 `fetch_web_content` 当作媒体下载；要拿到具体媒体需先定位到具体视频/文章 URL。」
- `fetch_web_content` 描述不改（避免 schema 预算增加）。

## 6. 明确不做（本包）

- ❌ 账号登录态 / cookie / QR 托管（S12/S13 的站内搜索直接 `degraded`）。
- ❌ 番茄 PUA 字体映射还原 / 任何解密或绕过代码（S6）。
- ❌ 抖音 / 微博 / 番茄 / 红果「热榜词条 → 具体视频」的二级解析与批量抓取。
- ❌ 站内搜索多页翻页（首期仅第 1 页 20 条）。
- ❌ 第三方热点聚合源依赖（S8）。
- ❌ 新增工具、新增 npm 依赖、新增数据库字段、改 `Dockerfile.api`。

## 7. 判据与变异自检

### 7.1 单测（纯函数优先）

| 判据文件 | 断言 |
|---|---|
| `web-trending.service.test.ts` 新增 describe | `mapDouyinHotList`：`hot_value` 原值、`order=position`、URL 编码、`resultKind='topic'`、缺 `hot_value` 剔除；`mapWeiboHotSearch`：`ok!==1` 空、`hotgovs` 不入候选、`num` 原值、`realpos` 原序；`mapBilibiliRanking`：与 popular 同口径且按 bvid 去重 |
| `web-trending.service.test.ts` 新增 describe | `mapBilibiliSearch`：剥 `<em class="keyword">` 与实体、`bvid` → 标准视频 URL、`play/like/danmaku/favorites` 原值且缺字段不补 0、无 `order`、`resultKind='media'`；非 `video` / 无 `bvid` 剔除 |
| `web-trending.service.test.ts` 新增 describe | 服务聚合：三源分别注入 fake fetch，断言 `sourcesUsed` 与 `degraded`；单源失败不影响其余；全空保留「不要凭印象编造榜单」；`query` 路径断言请求 URL 含 `order=pubdate`、2020 年老高播放项在 `today` 窗口被 `rankByPopularity` 剔除、窗口内按 `play` 降序、`rankReason` 非空 |

### 7.2 变异自检（改回缺陷形态 ⇒ 目标判据必红）

1. 把 `mapBilibiliSearch` 的 `order=pubdate` 改成 `order=click` ⇒ `today` 窗口断言红。
2. 去掉 `mapBilibiliSearch` 的 HTML 高亮剥离 ⇒ 标题含 `<em` 断言红。
3. 把 `mapDouyinHotList` 的 `hot_value` 写成固定 1 ⇒ 原值断言红。
4. 放行番茄 PUA 标题进候选 ⇒ fail-closed 断言红。
5. 把三源排序改回服务内自写排序而绕过 `rankByPopularity` ⇒ 窗口过滤 / `rankReason` 断言红。

### 7.3 门禁

- `pnpm verify-tool-tiering`（A5 展示覆盖；未新增工具，A1–A5 保持）
- `pnpm verify-tool-schema-budget`（本包对 `web_trending.description` 的增字须同步瘦身，保证**相对 origin/master 增量 ≤ 0**；若 master 基线已超 16000，须在本 PR 内下沉等量既有常驻工具或仅以「增量 0」记录并单独标注既有超基线，不许改预算常量）
- `pnpm verify-spec-figures`（本规格 2 张图）
- `tsc --noEmit` 三包（shared / server / web）
- `vitest`：`web-trending.service.test.ts`、`adapters.test.ts` 及相关 shared 纯函数测试

## 8. 授权边界

本规格与配套计划只定义契约与判据；**合并、部署、生产取证与复测需单独授权**。上线后须在生产 api 容器复核 §2 各源实时可用性（风控会波动），以实际 `sourcesUsed` / `degraded` 为准，不得拿本次 spike 的 200 当永久承诺。

## 9. 修订历史

| 日期 | 版本 | 说明 |
|---|---|---|
| 2027-01-01 | v1 草稿 | 并入生产只读 spike 结论；落多源热榜（抖音/微博/B 站双源）+ B 站站内搜索接线与判据 |
| 2027-01-01 | v1.1 已实施 | M1–M5 落地：`resultKind` shared 契约、纯映射与 PUA fail-closed、多源采集与同源排序、runtime 文案与 schema 预算 -27 tok；记录实施起点预算超基线 127 tok 为并行 PR 既有 |
