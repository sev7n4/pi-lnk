# 网页内容抓取与热度发现（`fetch_web_content` / `web_trending`）设计规格

状态：已拍板并实施（2027-01-01；M0 实测结论已回写 §2.1 / §6.1 / §7.2 / §13，实现与门禁结果见配套 PR）
前置：上一轮方案探讨（媒体直链抓取管线 / 「本轮产物」载体 / 合规边界）——本规格把该探讨落成可实施契约
分支约定：实现走 feature 分支 + PR + squash merge；**本规格与配套计划不含合并 / 部署 / 生产取证授权**，三者需单独授权。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图全部为**结构图**（内嵌 Mermaid），无 SVG 视觉稿（本包不新增独立页面，产物卡复用既有长条卡与查看器，以字段与令牌描述即可）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 两个新工具到「本轮产物」的总体链路 | §3 | 评审链路完整性；验收按图核对每一环有实现 + 有判据 |
| 图 2 | 内嵌 Mermaid | 是否建画布节点的 `ask_user` 决策流程 | §4 | 验收「问了 / 没问 / 超时默认」三分支语义，防每次弹卡或超时误建节点 |
| 图 3 | 内嵌 Mermaid | 非画布产物（方案 B）的 part 派生与消费链路 | §5 | 验收 live / 历史重放同源、去重与查看器复用 |
| 图 4 | 内嵌 Mermaid | 文本 / 小说抓取清洗管线 | §6 | 决定适配器边界与「付费/锁章拒绝」落点 |
| 图 5 | 内嵌 Mermaid | 热度发现与排序流程 | §7 | 验收时间窗过滤与「不编造热度」判据 |

## 1. 目标与用户裁决

### 1.1 目标（可验收）

1. **一个工具把「链接」变「本轮产物」**：用户或 agent 给出抖音 / B 站 / 红果短剧等分享文本或页面 URL、以及番茄小说等小说/文章 URL → agent 调工具 → 服务端解析 + 下载 + 校验 + 转存 → 该媒体/文档出现在「查看本轮产物」里（可预览、可被后续引用）。
2. **画布可选**：是否在画布建节点由 `ask_user` 问用户决定（用户本轮已明确表态或已有偏好时不再问）；**默认不建**（超时 / 中止 / 未表态）。
3. **文本纳入范围**：小说与长文（番茄小说及通用 SSR 章节页）走同一条产物链路；**只抓公开免费内容**，锁章 / 付费章一律拒绝。
4. **热度优先**：agent 主动发现内容时，「最近一周 / 当天流量最高」由 `web_trending` 提供平台口径的热度与时间窗，排序是显式纯函数，**不编造热度数字**。

### 1.2 用户裁决记录（2027-01-01）

| # | 裁决原文要点 | 落点 |
|---|---|---|
| A | 是否建画布节点由 `ask_user` 定：用户选「是」→ 建画布节点；选「否」→ 走方案 B（不强制上画布） | §4（流程）+ §5（方案 B 载体） |
| B | 媒体范围补充「文本」：可从番茄等主流小说网站抓取小说 | §6 |
| C | 补充：agent 主动网站搜索视频 / 文本时，优先选最近一周或当天流量最高的内容 | §7 |
| D | 「推进（是）」= 按仓库规范先落规格与计划（本包）；实施、合并、部署、生产取证另行授权 | 本规格 + 配套计划 |

> ⚠️ **对裁决 A 的一处工程修正（必须记录）**：方案 B 的「tool_result 派生产物 part」**不是「选否」的专属分支**——回代码核实，`node_status` 事件是**生成状态迁移**（`session-manager.ts:193` 注释「单个画布媒体节点的生成状态迁移（宿主侧合成）」），而 `uploadMediaToCanvas`（`agent-canvas-tools.service.ts:4614`）落节点后只写 `add_node` + 转存，**不派发 `node_status`** ⇒ 上传类节点**不会**自动出现在本轮产物里（`turnDeliveryItems` 只收 done 的 `artifact` part，`deliverySummary.ts:24-38`）。因此两条分支**共用** `fetched_media` part 作为「本轮产物」载体，差异只有两点：**是否存在 `nodeId`**（决定点开走画布节点查看器还是虚拟节点只读预览）与**是否多一步建节点**。详见 §5。

## 2. 现状事实基座（回 `origin/master` 核实）

| # | 事实 | 代码锚点 |
|---|---|---|
| T1 | 现有联网能力只有 `web_search`（Tavily，参数仅 `query` / `max_results`，**无时间窗与热度排序参数**）与 `web_fetch`（只接 `text/html`、`text/plain`，上限 2MB，输出 20k 字符窗口） | `services/pi-runtime/src/tools/web.ts:140-240` |
| T2 | `upload_media_to_canvas`（`tier: write_light`）支持 `url + media_type(image/video/audio) + title`，落节点后已带「外链转存平台存储并回写 URL」（fail-open）；**无 text 类型、无 add_to_canvas 语义** | `services/pi-runtime/src/tools/canvas-write.ts:182,1348+`、`apps/server/src/agent/agent-canvas-tools.service.ts:4614-4686` |
| T3 | 用户素材表 `UserAsset.kind` 仅 `image | video | audio`（服务与浏览器 DTO 双处约束） | `apps/server/src/assets/persist-remote.service.ts:32`、`apps/server/src/assets/assets.controller.ts:79-81` |
| T4 | 用户存储写入通道 = `StorageAdapter.putStream`（返回 `publicUrl`），转存服务已有「下载 → putStream → UserAsset upsert」完整事务与元数据序列化 | `persist-remote.service.ts:119-230`、`apps/server/src/storage/storage.adapter.ts` |
| T5 | `ask_user`：`tier: ui_command`、**常驻**；同一回合只允许调用一次（多题合并一卡）；超时返回**全部 skipped** 且提示「不要假设任何一题答案」「超时≠同意」 | `services/pi-runtime/src/tools/ask-user.ts:78-165`、`services/pi-runtime/src/tools/tiering.ts:201` |
| T6 | `write_light` 在 `PLAN_GATED_TIERS` 内（方案待确认时被拦），**平时无二次确认卡** ⇒ 不存在「先 ask_user 再确认门」的双重询问 | `services/pi-runtime/src/gate/plan-gate.ts:192` |
| T7 | 「本轮产物」= `turnDeliveryItems(parts, canvasNodes)`：只收 `kind==='artifact' && status==='done'`；长条卡 `AgentDeliveryLongCard` 接收 `{item, node, thumbUrl}` | `apps/web/src/components/agent/deliverySummary.ts:24-55`、`AgentTurnTimeline.vue:1107-1118` |
| T8 | 产物 part 可**由 `tool_result` 派生**并有成熟先例（角色卡：`CHARACTER_CARD_TOOLS` + `parseCharacterCardToolResult` + 稳定 id 幂等） | `apps/web/src/components/agent/turnTimeline.ts:495-620,984-999` |
| T9 | 产物查看器注入签名接受**虚拟节点对象** `{ id?, type: 'image'|'video'|'audio'|'text', data?, initialEdit? }`（不必是画布在册节点） | `apps/web/src/pages/CanvasPage.vue:3450`、`AgentTurnTimeline.vue:316-336` |
| T10 | Nest 工具转发默认超时 10s，可按**路径前缀**覆盖（如 `/agent/internal/run-video: 690_000`） | `services/pi-runtime/src/tools/nest-client.ts:28,70`、`config.ts:78` |
| T11 | 常驻工具 schema 预算门禁：基线约 14.5k approx tokens、预算 16k；新增常驻工具须过 `pnpm verify-tool-schema-budget` | `scripts/verify-tool-schema-budget.ts:38-42` |
| T12 | 工具分层 A1：被 `COMPOSED_IDS` 规则或 `skills/*.md` **按名点名**的工具必须在常驻集；延迟集工具发现率不可靠 | `scripts/verify-tool-tiering.ts:20-30`、`tiering.ts:1-60` |
| T13 | API 镜像已带 ffmpeg / ffprobe 与 Node 22（yt-dlp 独立二进制 + `--js-runtimes node` 可跑）；**缺 python** | `deploy/docker/Dockerfile.api` |
| T14 | api 容器带不可用的出网代理（`HTTP(S)_PROXY` + `NODE_USE_ENV_PROXY=1`）；媒体下载与 `httpGet` 已加「直连优先、失败回落」`fetchMediaWithEgressFallback`；**子进程不受其保护** | `apps/server/src/provider/outbound-fetch.ts` |
| T15 | `web_search` 的 `promptGuidelines` 证明「把用法写进工具描述」是既有合规下沉通道（B-3 先例） | `services/pi-runtime/src/tools/web.ts:148` |

**今日只读实测（CVM，2026-12-31~2027-01-01）**

| 探针 | 结果 | 含义 |
|---|---|---|
| `fanqienovel.com` 书页（`/page/7373660003258862617`） | HTTP 200 / 340KB / 0.46s，HTML 内含 `chapterList` 与 `/reader/<id>` 链接 | 目录可走 **SSR 页面**，不需要签名即可拿书信息与章节表 |
| 番茄首章阅读页（`/reader/7373660281324454425`） | HTTP 200 / 42KB，`<title>` 含「第1章 …在线免费阅读」 | 页面可达；**正文是否需字体映射还原未验证**（见 §6.3 未知项 U-2） |
| `https://api.bilibili.com/x/web-interface/popular`（带 UA + Referer） | `code:0`，`data.list[]` 含 `title/stat/pubdate` | 平台原生热度字段**可拿**（无 UA 时 `ranking/v2` 返回 `-352` 风控） |
| `www.qimao.com` / `www.qidian.com` / `www.douyin.com/hot` | 200 / **202** / 200 | 七猫可达待实测；**起点 202 = 反爬页**，首期不承诺；抖音热榜页可达、API 需 spike |
| `www.weibo.com/ajax/side/hotSearch` | 403 | 微博热榜首期不做（需 cookie/风控），不进入承诺面 |

### 2.1 M0 实测结论（2026-12-31~2027-01-01 实施前实测，据此裁剪首期承诺面）

| 能力 | 实测结论 | 首期落点 |
|---|---|---|
| B 站视频下载 | ✅ 公开 Web API（`x/player/pagelist` + `x/player/playurl`）匿名可用：单段 DASH-lite mp4，清晰度匿名上限 720p；CDN 下载需 `Referer: https://www.bilibili.com/` + 浏览器 UA | `BilibiliAdapter`（不依赖 yt-dlp；`durl.length>1` 归 `unsupported_site`） |
| 抖音 | ❌ 页面/接口 403（需登录 Fresh cookies） | `DouyinAdapter` 恒 `needs_login`（不收凭据） |
| 红果短剧 | ❌ 首期验证成本高（付费集/DRM 风险） | `routeByHost` 判 `unsupported_site`，P2 再立 |
| 番茄小说公开正文 | ⚠️ 书页 SSR `__INITIAL_STATE__` 可取目录；但首章正文 PUA 混淆约 55% ⇒ 不可读 | 首期只做「书信息 + 公开目录」（`dry_run` 可看锁章；正文 fail-closed `empty_content`，过短 `paid_chapter`）；字体映射 P2 再评估 |
| 通用章节页 / 长文 | ✅ Readability + Turndown 可读，同域「下一章」可翻页（实测站点可达） | `HtmlChapterAdapter`（默认 1 章、上限 5 章，`dry_run` 只回标题不落库） |
| 直链媒体 | ✅ 按 Content-Type 识别 image/video/audio，ffprobe 读时长/分辨率 | `DirectAdapter` |
| YouTube / TikTok | ❌ CVM 不可达 | `egress_blocked` / 不承诺（依赖 `fetchMediaWithEgressFallback` 失败回落） |
| 热度来源（无 query） | ✅ 仅 B 站 `popular`（带 UA+Referer）；`ranking/v2` `-352` 风控；微博 403；抖音需登录；番茄榜未过实测 | `WebTrendingService` 只接 B 站，其余进 `degraded` 明示，不造数 |
| yt-dlp | ⏸ 不进一期（B 站公开 API 已覆盖、抖音/红果不可用、下载服务不增二进制与镜像层） | 不改 `deploy/docker/Dockerfile.api`；见 §8 |

## 3. 产品定义：工具面

新增两个工具（均在 runtime 注册、**常驻**；schema 预算见 §10.3）：

### 3.1 `fetch_web_content`（链接 → 产物）

```
fetch_web_content({
  url: string,                       // 可传整段分享文本（正则抽第一个 URL；短链自动展开）
  kind?: 'auto'|'video'|'audio'|'image'|'text',  // 默认 auto（按响应/域名判定）
  quality?: 'best'|'<=1080p'|'<=720p',          // 仅音视频
  dry_run?: boolean,                 // 只解析不下载：返回标题/封面/时长/清晰度/集数/是否需登录/是否锁章
  chapters?: number,                 // 仅 text：抓取章节数，默认 1，上限 5
  add_to_canvas?: boolean,           // 默认 false；true 时落节点（复用上传通路）
  title?: string,                    // 可选自定义标题
})
```

`tier: write_light`（会落资产/可选落节点，进 plan-gate 拦截面、平时无二次确认卡——见 T6）。REST 落点：Nest 端点 `POST /api/agent/internal/fetch-web-content`，runtime 工具经 `NestClient` 转发并设路径超时覆盖（音视频下载/转码 ≤300s；text ≤120s）。

**成功返回（`data`，兼作展示快照——前端只读它派生产物卡，不二次查询）**

```jsonc
{
  "probe": false,
  "assetId": "…",            // UserAsset / 文档记录 id
  "kind": "video",           // image | video | audio | text
  "title": "…",
  "platform": "bilibili",    // 归一平台名；不认识的域 = "direct"
  "sourceUrl": "https://…",  // 规范化后的来源页
  "url": "https://<API_PUBLIC_URL>/api/uploads/…",  // 平台托管地址（持久）
  "contentType": "video/mp4",
  "sizeBytes": 12345678,
  // 媒体附加（按 kind 出现）
  "durationSec": 185, "width": 1080, "height": 1920,
  "stats": { "viewCount": 123456, "likeCount": 4567, "metricsSource": "bilibili.stat" }, // 平台原值，缺字段则整体省略
  // 文本附加
  "charCount": 12800, "chapterCount": 1, "format": "markdown",
  // 画布附加
  "nodeId": "node_xxx"       // 仅 add_to_canvas=true 且建节点成功时出现
}
```

**`dry_run: true` 返回（`probe: true`）**：`{ probe:true, kind, title, platform, durationSec?, formats?:[{quality,height}], episodes?:[{index,title,durationSec}], chapters?:[{index,title,locked}], needsLogin?:true, paywalled?:true }`——**不含 `assetId` / `url`** ⇒ 前端**不**据此建产物卡（判据：`probe !== true && assetId && url`）。

**错误码（分类返回，不抛裸异常；工具结果里给 `errorCode` + 一句人话建议）**

| errorCode | 何时 | 建议文案要点 |
|---|---|---|
| `invalid_url` | 抽不出合法 http(s) URL / 非允许协议 | 让用户给出可打开的链接或分享文本 |
| `unsupported_site` | 平台适配器未通过本版 spike 或域名不在白名单 | 明说「本版不支持该站点」，不假装重试 |
| `needs_login` | 上游明确要求登录态（如 B 站 1080p60 需 cookie、抖音部分内容） | 只降级清晰度或换直链；不索要账号密码 |
| `drm_protected` / `paid_chapter` | 付费 / 加密 / 锁章内容 | 明确拒绝并说明只抓公开免费内容 |
| `egress_blocked` | 出口不可达（如 YouTube / TikTok 在 CVM 不可达） | 说明需海外出口，本版不做 |
| `too_large` | 媒体 > 200MB 或文本 > 5MB 或时长 > 30min | 说明上限与可选清晰度 |
| `timeout` | 下载/转码超时 | 可重试一次（工具侧不自旋） |
| `empty_content` | 抽取正文为空（反爬页/纯图页） | 换直链或让用户复制正文 |
| `quota_exceeded` | 超每用户配额或全局并发满 | 告知下次可用时间 |
| `not_configured` | 未配 TAVILY / 存储等必需依赖 | 运维信息，不引导用户重试 |

### 3.2 `web_trending`（发现高流量候选）

```
web_trending({
  query?: string,                  // 有 query = 主题检索；无 query = 平台当前榜单
  window?: 'today'|'week',         // 默认 'week'
  platform?: 'all'|'bilibili'|'douyin'|'fanqie'|'weibo', // 默认 'all'（未通过 spike 的平台自动缺席，不静默冒充）
  limit?: number,                  // 1-20，默认 10
})
```

`tier: read`；Nest 端点 `POST /api/agent/internal/web-trending`（超时覆盖 20s）。返回：

```jsonc
{
  "window": "week",
  "items": [{
    "rank": 1,
    "title": "…", "url": "https://www.bilibili.com/video/BV…", "platform": "bilibili",
    "publishedAt": "2027-12-28T10:00:00Z",   // 平台给出才写
    "publishedAtUnknown": false,             // 平台不提供 ⇒ true（排在有日期项之后）
    "metrics": [{ "source": "bilibili.stat.view", "label": "播放", "value": 1234567 }],
    "rankReason": "平台榜单原序 #1"           // 显式说明为什么排这里
  }],
  "sourcesUsed": ["bilibili.popular"],
  "degraded": ["douyin: 未通过实测（needs spike）"]
}
```

**排序纯函数** `rankByPopularity(items, opts)` 落 `packages/shared`：只使用**平台原值**与**平台榜单原序**，缺字段不补 0 不估算；同输入同输出、零 `Date.now()`；排序原因写入 `rankReason`（可验收）。

图 1 把两个工具到产物的链路画在一起：热度发现只是候选来源之一，最终都必须落到 `fetch_web_content` 的下载/校验/转存与同一张产物卡上。

```mermaid
flowchart TD
  A["用户/agent：链接或搜索词"] --> B{"要发现高流量内容？"}
  B -->|是| C["web_trending：候选 + 平台热度"]
  C --> D["fetch_web_content"]
  B -->|否| D
  D --> E["适配器解析 + 下载 + 校验 + 转存"]
  E --> F["tool_result：assetId / url / nodeId?"]
  F --> G["本轮产物 fetched_media 卡"]
  G --> H{"有 nodeId？"}
  H -->|有| I["点开 = 画布节点查看器"]
  H -->|无| J["点开 = 虚拟节点只读预览"]
```

**图 1 · 工具面总体链路：热度发现产出候选，所有下载统一经 `fetch_web_content`，两条画布分支共用同一张产物卡。**

## 4. 裁决 A：是否建画布节点由 `ask_user` 决定

### 4.1 语义（三分支，缺一不可）

1. **本轮已明确表态**：用户本轮说过「放画布 / 加到画布 / 存到画布」⇒ `add_to_canvas=true`；说过「不用放画布 / 只看 / 发我看看」⇒ `false`。**不问**。
2. **存在已确认偏好**（`ask_user` registry 的「已确认偏好」段，或用户曾用 `save_memory(scope:'user')` 记过「抓取媒体默认加入/不加入画布」）⇒ 直接采用，**不问**（`ask_user` 描述本身即要求「已确认的偏好不得再问」）。
3. **未表态且无偏好**：先 `fetch_web_content(dry_run=true)` 拿元数据（以便同一张卡里合并「选哪一集 / 哪档清晰度 / 是否加入画布」），调用**一次** `ask_user`（同回合上限一次，多题合并），然后带 `add_to_canvas=<答案>` 执行。
   - 问法：选项首位放推荐项并标「（推荐）」：`只放到本轮产物（推荐）` / `同时加入画布` / `记住我的选择，以后都这样`（第三项选中时追加 `save_memory`）。
   - **超时 / 中止 ⇒ 一律视为 `add_to_canvas=false`**：`ask_user` 超时返回全部 `skipped` 并提示「不要假设任何一题答案」「超时≠同意」（T5）⇒ 不得把未答当同意去写画布；且方案 B 可逆（用户事后说一句「加入画布」即可 `upload_media_to_canvas` 补建，或 P2 的产物卡按钮）。
4. **纯文本/无画布场景**（纯文本模式 client 为空等）⇒ 直接 `false`，不问。

### 4.2 防「每次弹卡」

`ask_user` 是阻塞卡（每张各自等超时），描述明确禁止同回合连发多张。因此：

- 一次抓取链路 **至多 1 张卡**，把「选集 / 画质 / 是否加画布」合并成同一张多题卡（`questions.length ≥ 2`）。
- 仅在「③ 未表态且无偏好」且**确有画布可写**时才问；`dry_run` 已能确认是单集、单清晰度时仍需问「是否加画布」吗？→ **要问**（这是裁决 A 的明确要求），但只问这一题，避免再拆卡。
- 回答「记住我的选择，以后都这样」⇒ 立即 `save_memory(scope:'user')` 落一条偏好（复用既有记忆工具，**不新建偏好表/字段**）。

图 2 是这一决策的完整分支（含超时默认）。

```mermaid
flowchart TD
  A["收到媒体/文档链接"] --> B{"用户本轮已明确表态？"}
  B -->|是| C["采用用户意图"]
  B -->|否| D{"已有确认偏好？"}
  D -->|是| C
  D -->|否| E["dry_run 取元数据与候选集数/清晰度"]
  E --> F["ask_user：单卡合并 选集/画质/是否加画布"]
  F --> G{"用户作答？"}
  G -->|是| H["按答案设 add_to_canvas"]
  G -->|超时或中止| I["默认 add_to_canvas=false"]
  H --> J["fetch_web_content 执行"]
  I --> J
  C --> J
  J --> K["产物 = tool_result 派生卡，有 nodeId 与否见 §5"]
```

**图 2 · 是否建画布节点的 `ask_user` 决策流程：三分支（已表态 / 有偏好 / 要问）+ 超时默认不建节点。**

### 4.3 与「确认门」的关系（不是双重询问）

- `upload_media_to_canvas` 与 `fetch_web_content` 都是 `write_light`：**只在 `propose_plan` 待确认期间被拦**（T6），平时无二次确认卡。
- 因此 ask_user 是**唯一**一次询问，不存在「先问用户要不要建节点 → 再弹确认门」的双重卡。
- 但注意：若本轮存在待确认方案（plan pending），`write_light` 会被门禁拦下——此时工具返回 `needs_plan_confirm` 类提示（按既有 plan-gate 行为），不要在此处再调 `ask_user`（同回合已用完一次上限）。

## 5. 裁决 A 的载体：方案 B（`fetched_media` part）与去重

### 5.1 数据契约（前端 `TimelinePart` 新增一支）

```ts
| {
    kind: 'fetched_media'
    id: string                 // 稳定 id = `fetched-media:<assetId>`（重放幂等；同资产不叠加）
    assetId: string
    mediaKind: 'image' | 'video' | 'audio' | 'text'
    title: string
    url: string                // 平台托管 URL（缩略/预览/下载同源）
    platform?: string
    sourceUrl?: string
    durationSec?: number
    charCount?: number
    chapterCount?: number
    nodeId?: string            // add_to_canvas=true 且建节点成功时出现
    status: 'done' | 'failed'
    errorText?: string
  }
```

派生机制**逐字照搬角色卡先例**（T8）：`tool_result` 分支里 `FETCHED_CONTENT_TOOLS.has(name)` ⇒ `parseFetchedMediaToolResult(d.result)`（`probe===true` / `isError` / 缺 `assetId` 或 `url` ⇒ 不建 part；失败只在同 `toolCallId` 的 `tool` 行上体现，不伪造卡片）。**不新增 SSE 事件类型**、不写库、不碰 `executionEvents` 白名单——回执本身已在 `tool_result` 事件里持久化 ⇒ live 与历史重放同源。

### 5.2 `turnDeliveryItems` 扩展与去重

- 纳入条件：`kind === 'fetched_media' && status === 'done' && url && assetId`。
- `DeliveryItem` 改为 `{ key: string; nodeId?: string; assetId?: string; mediaKind?: string; nodeType: string; title: string; … }`，`key = nodeId ?? 'asset:' + assetId`（现有调用方 3 处按键访问：模板 `:key`、`deliveryViewerNodeOf(item.nodeId)`、`deliveryThumbOf(item.nodeId)`；改为按 `item.key` 取，`nodeId` 缺省时走虚拟节点路径）。
- **去重顺序**：先收集 `artifact`（现有行为不变），再收集 `fetched_media`；同 `nodeId` 已存在 artifact ⇒ 跳过 fetched 项（artifact 优先，既有画布生成物口径零变化）。无 `nodeId` 或 `nodeId` 不在 artifact 集 ⇒ 收录。
- 画布节点已删（`canvasNodes` 过滤）：对 `nodeId` 存在但不在画布中的条目**仍保留**且降级为虚拟节点只读预览（资产仍在平台存储，不应因节点删除而从产物清单消失）；这一点与 artifact 的「节点删了就从清单裁掉」不同，须在测试里写死。

### 5.3 打开与动作

- **点开**：`nodeId` 命中在册画布节点 ⇒ 既有路径（`deliveryViewer(node)`）；否则用**虚拟节点** `{ id: 'asset:'+assetId, type: mediaKind, data: { url, title } }` 走同一个注入的查看器（T9 签名已接受任意节点对象）。文本类先按 `url` 取文本（≤1MB）填 `data.content` 再开文本查看器；超限或失败 ⇒ 新标签打开 `url`。
- **编辑 / 定位 / 加入 Agent 引用**：无 `nodeId` 的条目**隐藏编辑与定位**（没有画布节点可定位、没有治理写目标——fail-closed）；「加入 Agent 引用」同样需要画布节点，隐藏；
- **「加入画布」按钮**（让用户反悔后补建节点）：列为 **P2 可选**（规格记录设计、不在 P1 承诺）：前端调新端点 `POST /api/web-content/assets/:assetId/attach-to-canvas`（AuthGuard），服务端走治理写通道 `transactGovernedCanvasOps`（AGENTS.md 硬约束：禁止事务外整份改 canvasData）建节点并返回 `nodeId`，前端就地回填 part 的 `nodeId`（仅本会话 UI 态；历史重放仍显示无 nodeId 的只读卡，不伪造）。P1 的兜底路径 = 用户说一句「把刚才那个加入画布」，agent 调 `upload_media_to_canvas`（URL 已是平台托管地址，零重复下载）。

图 3 是方案 B 的数据流（含去重与消费点）。

```mermaid
flowchart LR
  A["tool_result 事件（已持久化）"] --> B["turnTimeline 归约：parseFetchedMediaToolResult"]
  B --> C["fetched_media part，稳定 id = assetId"]
  C --> D["turnDeliveryItems 汇总"]
  E["artifact part（画布生成物）"] --> D
  D --> F["同 nodeId 去重：artifact 优先"]
  F --> G["AgentTurnTimeline 长条卡，key = nodeId 或 asset:assetId"]
  G --> H["点开：在册节点走既有查看器 / 否则虚拟节点只读预览"]
  G --> I["P2 加入画布：治理写通道补建节点"]
```

**图 3 · 方案 B 的产物 part 派生与消费链路：纯函数派生、稳定 id 幂等、与既有 artifact 按 nodeId 去重。**

## 6. 裁决 B：文本 / 小说范围

### 6.1 平台范围（首期承诺面，按今日实测与开源调研定）

| 平台 | 选型 | 依据 | 首期承诺 |
|---|---|---|---|
| 番茄小说（`fanqienovel.com`，含 App 分享文本里抽出的 URL） | `FanqieAdapter`：书页 SSR `window.__INITIAL_STATE__.page` 取书信息与公开目录；正文阅读页解析（PUA 混淆检测） | 实测书页 200/340KB 含 `chapterList` 与 `/reader/` 链接；**M0 实测首章正文 PUA 混淆约 55% ⇒ 正文暂不可读**；开源项目（FQWeb、fanqiecli、POf-L/Fanqie-novel-Downloader 等）需「签名 + 字体映射还原」，锁章无 SVIP 仅试读 | ⚠️ **首期只做书信息 + 公开目录**（Markdown 文档含书名/作者/简介/目录，`chapterCount:0` + `catalogCount` + note）＋正文 fail-closed（`empty_content` / 过短 `paid_chapter`）；字体映射还原 P2 再评估 |
| 通用小说站 / 长文（SSR 章节页、公众号文章等） | `HtmlChapterAdapter`：Readability + Turndown（复用 `web_fetch` 同款依赖链）+ 同域「下一章」链接翻页 | `web_fetch` 已证明 Readability/Turndown 在本仓库可用（T1）；受限在 2MB/单页，章节翻页由适配器负责 | ✅（默认 1 章，最多 5 章，必须显式给 `chapters`） |
| 七猫（`qimao.com`） | 观察名单 | 首页 200，但正文与目录接口未实测 | ⏳ P2（spike 通过才开） |
| 起点（`qidian.com`） | 观察名单 | 实测 202（反爬页） | ❌ 首期不做（`unsupported_site`） |
| 抖音 / 红果短剧 | — | M0 实测抖音 403 需登录；红果不开放 | ❌ 首期 `needs_login` / `unsupported_site`（P2 再立） |
| 晋江 / 其他 | — | 未实测 | ❌ 不承诺；域不在白名单即 `unsupported_site` |

> 开源选型纪律（不重复造轮子）：**不移植任何项目的解密/绕过代码**——只借鉴「需要哪些字段、走哪个公开页面」的结论；番茄只取**公开阅读页**能直接拿到的免费章正文，**不调用任何返回锁章全文的通道**（调研中已发现部分项目通过 App 渠道返回锁章全文，属绕过付费墙，**禁止**采用）。既有开源项目许可证与商用限制（如 MediaCrawler 非商用）不进入本包依赖。

### 6.2 文本管线

图 4 是文本/小说的完整链路（与音视频共用下载→校验→转存→产物卡，差异在解析与清洗）。

```mermaid
flowchart TD
  A["分享文本 / 短链 / 书页 URL"] --> B["抽 URL + 短链展开 + 规范化"]
  B --> C{"域路由"}
  C -->|番茄系| D["FanqieAdapter：目录 SSR + 章节公开页"]
  C -->|通用章节页| E["HtmlChapterAdapter：正文抽取 + 下一章翻页"]
  C -->|直链| F["DirectAdapter"]
  D --> G{"锁章或付费？"}
  G -->|是| H["拒绝：paid_chapter / drm_protected"]
  G -->|否| I["正文清洗：保留章节标题，去广告/水印"]
  E --> I
  F --> I
  I --> J["拼装 Markdown：书名/作者/来源 URL/章节"]
  J --> K["落盘 .md 并转存平台存储"]
  K --> L["tool_result：kind=text，charCount/chapterCount"]
```

**图 4 · 文本与小说管线：域路由分派适配器，锁章/付费在适配器内 fail-closed 拒绝，产物是单个 Markdown 文档。**

### 6.3 产出形态与未知项（诚实边界）

- **产物形态**：单个 Markdown 文档（书名 / 作者 / 来源 URL / 抓取时间 / 各章 `##` 分隔），存平台存储，`url` 为 `.md` 静态地址；`fetched_media` part 记 `mediaKind:'text'`、`charCount`、`chapterCount`。**不为每章建一条产物**（本轮产物清单按资产聚合）。
- **加入画布（`add_to_canvas=true`）**：建**文本节点**，但正文**不整本进 `canvasData`**——节点只放「书名 + 简介 + 章节清单 + 全文文档 URL」摘要（画布同步与治理写负载的边界约束；全文永远在文档产物里可点开）。文本节点数据字段沿既有 `set_node_text` 的 `content` 语义（`canvas-write.ts:265-290`）。
- **U-1（待实测）**：番茄公开阅读页拿到的是不是**可读汉字**（是否 PUA 字体混淆）→ P0 spike 用真实书页测（判据：抽出的正文能通过「汉字占比」与人工抽读）。若需字体映射，首期只做「映射表静态维护 + 失败即 `empty_content`」，不在首版内做逆向。
- **U-2（待实测）**：番茄书页 `chapterList` 是否含「是否锁章」标志；没有的话以公开阅读页返回长度（<300 字判锁章试读）判 `paid_chapter`——**判据必须宁可误拒不可误放**。
- **U-3（待实测）**：App 分享文本里番茄链接形态（短链/口令）解析；首期只认 `http(s)` 形态 URL，口令文本抽不出 URL ⇒ `invalid_url`。

### 6.4 合规硬边界（写进工具描述与规格，不可配置放开）

1. **只抓公开免费内容**：付费章 / 锁章 / DRM 内容一律 `paid_chapter` / `drm_protected`；不做登录墙绕过、不做会员 cookie 注入、不吸收任何原生解密代码。
2. **不做整本爬取**：`chapters` 默认 1、上限 5；不做站内搜索批量抓取/全站抓取；只处理**用户给的 URL** 或 `web_trending` / `web_search` 返回的候选链接。
3. **溯源与配额**：每条产物带 `sourceUrl/platform/title/author`；每用户 10 次/小时（成功计）、全局并发 3；不做重试风暴（失败即回 `errorCode`，由模型决定是否换链接）。
4. **删除通道**：产物落 `UserAsset`/文档记录，沿用既有资产删除；不写入任何第三方平台。

## 7. 裁决 C：热度优先（最近一周 / 当天流量最高）

### 7.1 信号原则：只认平台口径，不编造热度

- 「流量」只能来自**平台自带的排序或计数字段**：B 站 `stat.view/like/danmaku/pubdate` 与榜单原序、抖音热榜热度值（若 spike 通过）、番茄榜单位次。**我们自己不算、不估算、不用 LLM 凭印象排序**（AGENTS.md 禁造数原则）。
- 缺失字段的条目**保留但标注**（`publishedAtUnknown: true` / `metrics: []`），排在信息完整项之后，且工具文本必须写「发布时间未知（未做时间窗过滤）」——禁止把「榜单原序」说成「最近一周最高」。
- 每次返回都带 `rankReason` 与 `metrics[].source`，让模型能把「为什么是它」讲给用户，用户也能核对。

### 7.2 流程

图 5 是热度发现的完整流程。

```mermaid
flowchart TD
  A["web_trending：query 可选 / window=today 或 week / platform 可选"] --> B["候选发现：有 query 走 Tavily；无 query 走平台榜单接口"]
  B --> C["按规范化 URL 去重"]
  C --> D["补齐平台原生字段：播放/点赞/收藏/热度值与发布时间"]
  D --> E{"发布时间在窗口内？"}
  E -->|是| G["进入窗口内候选"]
  E -->|否或缺失| F["保留并标记 publishedAtUnknown，排最后"]
  F --> H["rankByPopularity：只用平台原值与原序"]
  G --> H
  H --> I["返回 rank / 平台原值 / 来源 / rankReason"]
```

**图 5 · 热度发现与排序：候选来自 Tavily 或平台榜单，排序只用平台原生字段，缺时间字段的条目诚实降级。**

- `window='today'`：取平台**当日榜单快照**（如 B 站热门 `popular`、抖音热榜），并用 `pubdate` 当日过滤（平台给就当即可）；`window='week'`：Tavily 检索可带时间范围（Tavily 接口有 `time_range` / `days`，实现时接入，属**接线既有供应方能力**），平台侧按 `publishedAt` ≥ now-7d 过滤。
- 无 `query` 时只走平台榜单；有 `query` 时两端并用：Tavily 候选 URL → 对可识别平台 URL 调 `fetch_web_content(dry_run=true)` 补 `stats`（B 站 yt-dlp metadata 含 `view_count/like_count/upload_date`）→ 再进 `rankByPopularity`。补齐字段的次数受 `limit` 限制（最多补 2×limit 个候选，防放大请求）。
- 平台可用性（M0 实测，见 §2.1）：B 站 ✅（带 UA/Referer；`ranking/v2` 返回 `-352` 风控 ⇒ 只用 `popular`）；抖音 ❌ 需登录（`needs_login`）；微博 ❌（403）；番茄榜 ⏳ 未过实测 ⇒ 无 query 时只走 B 站 `popular`，其余来源写入 `degraded` 明示，不冒充有数据。
- **Tavily 凭据单一真相（上线取证后收敛，v1.3）**：`TAVILY_API_KEY` 只存在于 pi-runtime 的 Helm Secret，与 `web_search` 共用 `services/pi-runtime/src/tools/tavily.ts` 的检索函数（`time_range: day|week` 接线供应方原生窗口、432 透传 detail、错误文案脱敏）。`web_trending` 在 runtime 侧完成检索，把清洗后的结果经内部 DTO 的 `searchResults` / 失败文案 `searchError` 传给 api；api 侧只做候选转换与 `rankByPopularity` 排序，**不读 api 容器的 `TAVILY_API_KEY`**，也不在请求体里传密钥。缺省 `searchResults`/`searchError` 的本地开发/单测路径保留 api 自检索能力。

### 7.3 提示词指引（写进工具描述 `description`/`promptGuidelines`，不新增 prompt 规则文件）

- `web_trending`：「用户说『最近/今天/本周最火、流量最高、爆款』时先用本工具拿带平台热度的候选，再 `fetch_web_content`；不要凭印象列链接；返回里 `publishedAtUnknown` 的条目不得声称符合时间窗」。
- `fetch_web_content`：「用户给分享文本/链接要下载媒体或小说时用本工具；先 `dry_run` 再按 §4 问是否加入画布（同回合 `ask_user` 只用一次，可合并选集/画质）；付费/锁章必须照实告知不支持」。

> 依 B-3 先例（T15）把用法写进工具自身描述，**不写新规则文件** ⇒ 不触发 prompt-registry 6 处同步；同时因工具在常驻集，schema 与描述随每轮下发。

## 8. 后端管线（少量新增，复用为主）

1. **路由纯函数**（`packages/shared/src/webContentRoute.ts`）：`extractShareUrl(text)`（从分享文本抽第一个 URL）→ `expandShortLink`（`v.douyin.com` / `b23.tv` / `novelquickapp.com/s/…`，最多 5 跳）→ `routeByHost(url)` 返回适配器名。零 IO、零随机。
2. **适配器**（`apps/server/src/media/web-content/adapters/`）：
   - `BilibiliAdapter`（**M0 实测后替代 `YtdlpAdapter` 的一期落点**）：只走公开 Web API（`pagelist` + `playurl`），不引入 yt-dlp 二进制、不改镜像；CDN 下载带 `Referer` + 浏览器 UA。
   - `YtdlpAdapter`：**不进一期**（B 站公开 API 已覆盖；抖音/红果不可用；下载服务不增二进制）。若 P2/P3 需接入，仍须 `--proxy ""` 且 spawn env 剔除 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`（T14：子进程不吃 Node 侧降级）、`--js-runtimes node`、禁 `--exec`、禁 shell。
   - `FanqieAdapter` / `HtmlChapterAdapter` / `DirectAdapter`：见 §6；`DouyinAdapter` 恒 `needs_login`；红果不进一期。
   - `TrendingAdapter`：M0 实测后仅接入 B 站 `popular`（其余来源进 `degraded`，不造数）。
3. **校验**：ffprobe 读 `duration/width/height/codec`（媒体）；字数/章节/编码校验（文本）；上限 200MB / 30min / 5MB；`assertSafeOutboundUrl` 拒私网回环（与既有下载同源）。
4. **转存**：下载落临时目录（`<tmp>/lnkpi-web-fetch/<random>`，`finally` 清理）→ 新增 `PersistRemoteService.persistLocalFile({ userId, kind, filePath, ext, contentType, label, metadata })`，内部复用既有 `storage.putStream` + `prisma.userAsset.upsert` 事务与元数据序列化（T4），`metadata` 存 `{ sourceUrl, platform, extractor, author, durationSec, width, height, charCount, fetchedAt }`。文本 `kind` 需扩 `UserAsset` 允许集（T3：`persist-remote.service.ts:32` 与 `assets.controller.ts:80` 的 `@IsIn` 两处同步扩 `'text'`；只扩枚举与默认扩展名/ MIME，不改表结构——SQLite 列为字符串）。
5. **可选建节点**：`add_to_canvas=true` 时调既有 `uploadMediaToCanvas`（URL 已是平台地址 ⇒ `parseUploadRefPath` 命中，**零重复下载**）。
6. **并发与配额**：进程内信号量（全局 3）+ 每用户 10 次/小时滑窗；超限 `quota_exceeded`。单实例 api 容器下够用；横向扩容时再上移为共享存储（记 §13 未决）。
7. **超时**：工具转发层 `/agent/internal/fetch-web-content` 覆盖 300s、`/agent/internal/web-trending` 20s（T10）；服务端下载另设 180s（沿 `openDownloadStream` DOWLNOAD_TIMEOUT）与每适配器上限。

## 9. 前端改动（小面）

| 文件 | 改动 |
|---|---|
| `apps/web/src/components/agent/turnTimeline.ts` | 新增 `fetched_media` part 与 `parseFetchedMediaToolResult`；`tool_result` 分支照角色卡先例挂载（T8） |
| `apps/web/src/components/agent/deliverySummary.ts` | `DeliveryItem` 增 `key/assetId/mediaKind/nodeId?`；`turnDeliveryItems` 纳入 `fetched_media` 并按 §5.2 去重 |
| `apps/web/src/components/agent/AgentTurnTimeline.vue` | 模板按键改为 `item.key`；`onDeliveryTileOpen` 增虚拟节点分支；`onDeliveryLongCardEdit/Add` 对无 nodeId 条目 no-op（隐藏按钮）；`deliveryThumbOf` 兼容 fetched 项 |
| `apps/web/src/components/agent/AgentDeliveryLongCard.vue` | 接受 `nodeId` 缺省；来源角标（平台）+ 时长/字数小字；无 nodeId 时隐藏定位/编辑/引用 |
| `apps/web/src/pages/CanvasPage.vue` | 文本类虚拟节点打开前按 `url` 取文本（≤1MB）填入 `data.content`（`utils/webContentVirtualNode.ts`），超限/失败退回新标签打开 `url`；`asset:` 虚拟 id 的一切画布写路径（内容保存 / 编辑 / 菜单动作）fail-closed |

令牌纪律：只消费现有 L2/L3 令牌（`design-tokens.css`），不新增 hex / `rgba(`；改完跑 `design-token.test.ts` 与 `palette-parity` 相关守卫（AGENTS.md）。

## 10. 判据与可观测性

### 10.1 单测（纯函数优先，新增文件均带测试）

- `extractShareUrl` / `expandShortLink` / `routeByHost`：分享文本、短链、非 http、私网、未知域、中文标点混排。
- `parseFetchedMediaToolResult`：正常快照 / `probe:true` 不建卡 / `isError` 不建卡 / 缺 `assetId` 不建卡 / 畸形 JSON 不崩 / 同 `assetId` 幂等。
- `turnDeliveryItems`：fetched 与 artifact 同 nodeId 去重（artifact 胜）；`canvasNodes` 缺省不过滤；节点已删仍保留 fetched 项；`key` 稳定。
- `rankByPopularity`：时间窗过滤；`publishedAtUnknown` 排最后且不从窗口内剔除；缺 metrics 不补 0；同输入幂等；`rankReason` 非空。
- `fetch_web_content` 端点：错误码映射表逐条（`paid_chapter` / `needs_login` / `too_large` / `quota_exceeded` …）；`add_to_canvas=false` 不调 `uploadMediaToCanvas`、`true` 调一次且用平台 URL。
- `ask_user` 相关：**无新增代码**（复用既有工具），判据落在「工具描述 / promptGuidelines 文本契约」测试：断言描述含「超时默认不加入画布」与「同回合只用一次」措辞（负向自检：删掉该句 ⇒ 红）。

### 10.2 变异自检（改回缺陷形态 ⇒ 目标判据必红）

1. 把去重逻辑去掉 ⇒ 同 nodeId 双卡用例红。
2. `probe:true` 也建 part ⇒ 「dry_run 不建卡」用例红。
3. 超时默认改成 `true` ⇒ 描述契约与端点默认用例红。
4. 锁章判定改成放行 ⇒ `paid_chapter` 用例红。
5. `rankByPopularity` 把 `publishedAtUnknown` 当窗口内 ⇒ 排序用例红。
6. `--proxy ""` 与 env 清理删掉 ⇒ 下载服务测试（注入假 spawn 断言 argv/env）红。

### 10.3 门禁（实施时逐条跑）

- `pnpm verify-tool-tiering`（新工具进常驻集 + 描述点名一致；A1–A4）
- `pnpm verify-tool-schema-budget`（**必测**：基线约 14.5k / 预算 16k，两个新工具可能顶到上限；超预算时的合规动作是本 PR 内**下沉同等 token 量的既有常驻工具**，须先证其无资产点名——不许改预算常量）。**实测结果**：两工具加入后 16171 > 16000 超限 ⇒ 按本节合规动作先**瘦身两工具自身 `description` / 参数 `description`**（非合规下沉，`promptGuidelines` 不计入预算、完整保留），复跑 15992 ≤ 16000 通过（余量仅 8 tok，后续新增常驻工具须先腾额度）。
- `pnpm verify-tool-tiering`（实测结果：A1–A5 通过；A5 要求常驻工具在 `apps/web/src/components/agent/toolPresentation.ts` 的 `TOOL_PRESENTATION` 注册，两新工具已补齐）
- `pnpm prompt-lint`（本包不改规则文件；若实施期发现需要写规则 ⇒ 改按 6 处同步）
- `pnpm verify-spec-figures`（本规格 5 张图）
- `tsc --noEmit` 三包（shared / server / web）+ 相关 vitest 套件

### 10.4 指标（命名沿用 `pi_runtime_*` 风）

- `web_content_fetch_total{platform,kind,outcome}`（outcome=ok/error:{code}）
- `web_content_fetch_duration_ms{kind}` 直方图
- `web_content_quota_rejected_total`
- `web_trending_requests_total{window,outcome}` / `web_trending_sources_total{source,outcome}`

## 11. 明确不做（本包）

- ❌ YouTube / TikTok（CVM 不可达；需海外出口，另行立项）与任何 DRM / 付费墙绕过（含红果付费集、番茄锁章、YouTube 受限内容）。
- ❌ 站点账号密码 / cookie 托管（`needs_login` 只降级或告知，不收凭据）。
- ❌ 批量爬取 / 站内搜索抓全站 / 定时抓取；无 scheduler。
- ❌ 整本进画布（文本节点只放摘要+全文 URL）。
- ❌ 「加入画布」按钮与端点（P2 可选，见 §5.3）。
- ❌ 自建统一下载服务（cobalt 等，AGPL 且不覆盖抖音/红果；见上一轮调研）。

## 12. 分期与工作量（估算，按 1 人日≈4h 有效编码）

| 阶段 | 内容 | 估算 | 退出判据 |
|---|---|---|---|
| P0 spike | 容器内装 yt-dlp 独立二进制；实测 B 站 / 抖音 / 红果分享链 / 番茄公开阅读页正文可读性；B 站榜单带 UA、抖音热榜、番茄榜单接口可用性 | 1–2 天 | 《平台 × 匿名可用性 × 清晰度/正文可读 × 需否 cookie》实测表；据此裁剪承诺面 |
| P1 服务端与工具 | 路由纯函数 + Direct/B 站 yt-dlp 适配 + 文本管线（番茄公开章 + 通用章节）+ `persistLocalFile` + 配额 + 两工具 + 端点 + 单测 | 4–6 天 | 端点级测试全绿 + 两工具注册且门禁绿 |
| P1 前端 | `fetched_media` part + deliverySummary 去重 + 长条卡 + 虚拟节点查看 | 2–3 天 | 单测全绿 + 预览页手测（live 与刷新重放同源） |
| P2 | 红果薄适配器、抖音（cookie 可选）、七猫/番茄榜 spike 通过项、`attach-to-canvas` 按钮、缓存去重（同 canonical id 不重复下载） | 3–5 天 | 各自 spike 通过才立 |
| P3 | 海外出口下 YouTube、多集合并、正文转语音等 | 另立项 | 需产品拍板与成本评估 |

## 13. 未决 / 待实测（不阻塞立项，阻塞对应承诺面）

| # | 事项 | 谁挡着 | 处理（含 M0 实测闭环） |
|---|---|---|---|
| U-1 | 番茄公开阅读页正文是否需字体映射 | FanqieAdapter 首期形态 | ✅ 已实测：首章正文 PUA 混淆约 55% 不可读 ⇒ 首期落「书信息 + 公开目录」+ 正文 fail-closed（`empty_content` / `paid_chapter`），明说正文暂不支持；字体映射 P2 再评估 |
| U-2 | 番茄锁章判定字段（`chapterList` 是否有 `locked`） | `paid_chapter` 判据 | ✅ 已实测：目录项无可靠锁章字段 ⇒ 采用正文长度阈值 fail-closed（<300 字判 `paid_chapter`，宁误拒不误放） |
| U-3 | 抖音/红果是否需 cookie 或补丁 | `platform=douyin` 与红果适配器 | ✅ 已实测：抖音 403 需登录 ⇒ 首期恒 `needs_login`（不收凭据）；红果首期 `unsupported_site`，P2 再立 |
| U-4 | 两工具进常驻集的 schema 预算余量 | 实施 PR 门禁 | ✅ 已闭环：瘦身两工具描述后 15992/16000；余量 8 tok 记 §10.3，后续需先腾额度 |
| U-5 | 配额在横向扩容下的正确性 | 单实例假设 | 现状 api 单容器；扩容前迁共享计数（记此处，不在本包做） |

## 14. 修订历史

| 日期 | 版本 | 说明 |
|---|---|---|
| 2027-01-01 | v1 草稿 | 首版：并入用户三点裁决（ask_user 定画布节点 / 文本小说纳入 / 热度优先）+ 工程修正（方案 B part 为两分支共用载体） |
| 2027-01-01 | v1.1 | 实施期回写：新增 §2.1 M0 实测表并据此裁剪承诺面（B 站公开 API 替代 yt-dlp、抖音 `needs_login`、红果 P2、番茄仅书信息+目录、热度仅 B 站 popular）；§6.1/§7.2/§8/§13 同步；§9/§10.3 补实施实况（虚拟节点工具文件、A5 展示注册、schema 预算瘦身后 15992/16000） |
| 2027-01-01 | v1.2 | 上线取证发现的回执失真修正：B 站适配器不再回传 `page.dimension`（原视频标称 1920×1080），`persistMedia` 合并元数据改为 **ffprobe 实测优先**（`mergeProbedMedia`），使 `<=720p` 实下 1280×720 的快照如实回执；补服务/适配器/纯函数三层判据与变异自检 |
| 2027-01-01 | v1.3 | 两套配置面漂移收敛（方案 B）：抽出 runtime 共用 `searchTavily` 供 `web_search`/`web_trending` 使用；`web_trending` 带 query 时由 runtime 检索并传 `searchResults`/`searchError` 给 api，api 不再依赖自身 `TAVILY_API_KEY`（§7.2）；补 runtime/api 三层判据与双侧变异自检 |
