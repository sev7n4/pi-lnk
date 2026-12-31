# 视频剪辑能力 P2-1：时间线片段缩略图条（filmstrip）设计规格

状态：待评审（brainstorming 产出，2026-12-31）
前置：[`2026-12-31-video-editing-frame-capture-design.md`](./2026-12-31-video-editing-frame-capture-design.md)（F0–F4 已上线；本包是其 §13 路线图 P2 第一批）
分支约定：实现走 feature 分支 + PR + squash merge。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图全部为**结构图**（内嵌 Mermaid），无 SVG 视觉稿（本包不新增独立页面，视觉变化发生在既有 `TimelineClip` 块内部，以代码块尺寸与令牌描述即可）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 缩略图条端到端链路（前端收集 → 能力位 → 接口 → 缓存 → 渲染） | §5 | 评审链路完整性；验收时按图核对每一环有判据 |
| 图 2 | 内嵌 Mermaid | 缓存键量化与并发槽决策 | §6 | 决定「何时跑 ffmpeg / 何时 0 成本」，验收幂等与预算判据 |
| 图 3 | 内嵌 Mermaid | 前端降级路径（能力位关 / 请求失败 / 产物不可用） | §8 | 保证「缩略图条失败 ⇒ 退回色块」，不阻断编辑 |

## 1. 目标（3 条，可验收）

1. **看得见**：V1 视觉轨上每个视频片段显示一条按片段时长铺满的缩略图带（filmstrip），取代纯色块。
2. **不贵**：每片段至多 1 次 ffmpeg 进程、1 个产物文件、1 个 HTTP 请求；重复查看 0 成本（文件级缓存）。
3. **不坏**：能力位关闭 / 抽帧失败 / 超时 / 缓存缺失任一情况，退回现有色块 + 标题，零报错、不阻断编辑。

## 2. 范围（含明确不做）

**交付**

- 服务端：`POST /api/video-timeline/thumbnails`（AuthGuard，浏览器通道）→ 单张横向雪碧图（sprite）。
- 能力位：`videoThumbnailStripEnabled`（env `VIDEO_THUMBNAIL_STRIP_ENABLED`），独立于 render / frameCapture。
- 前端：`TimelineClip` 渲染雪碧图；`VideoTimelineCard` 负责收集可视片段并发起请求（带缓存）。`compact`（移动）形态共用同一组件、不新增分支。
- 判据与变异自检。

**明确不做（本包）**

- ❌ 不做逐帧级缩略图（片段级 filmstrip 足够；逐帧仍是「截取单帧资产」的职责）。
- ❌ 不做服务端预生成/预热任务（按需 + 缓存即可，避免无人访问的素材消耗 CPU）。
- ❌ 不新建数据库表、不写入 `canvasData`（缩略图是**派生预览物**，非权威资产 ⇒ 不落 `frameCapture`、不建 `Material`/`UserAsset`、不进治理写通道）。
- ❌ 不引入新依赖（复用 API 镜像内既有 ffmpeg 5.1.9）。
- ❌ 不做移动端独立交互（沿用既有卡片）。

## 3. 现状事实基座（回代码核实）

| # | 事实 | 代码锚点 |
|---|---|---|
| T1 | 片段块当前只有色块 + 标题，无任何缩略图 | `apps/web/src/components/timeline/TimelineClip.vue`（`.tl-clip` 背景 `--lnk-accent-subtle`） |
| T2 | 视觉轨数据来自 `timeline.tracks`（video/image），片段源区间 `sourceInSec` / `sourceOutSec` | `packages/shared/src/canvas/videoTimeline.ts`、`VideoTimelineCard.vue::visualTracks` |
| T3 | 浏览器通道已有 `capture-frame` 端点与 AuthGuard，且**不包络**（直接返回 service 结果） | `apps/server/src/agent/video-timeline.controller.ts:176-181` |
| T4 | 帧截取服务已具备「归属校验 → 素材解析 → 本地化 → ffprobe → ffmpeg → 产物硬校验」全链路与可注入 runtime | `apps/server/src/agent/video-frame-capture.service.ts` |
| T5 | 素材归属 + SSRF 校验唯一通道 = `MediaService.resolveDownloadSource()` | `apps/server/src/media/media.service.ts` |
| T6 | 能力位经 `/api/agent/capabilities/list` 下发，前端 `useCapabilities()` 消费，fail-closed | `agent.service.ts:918`、`apps/web/src/composables/useCapabilities.ts` |
| T7 | 静态资源通过 `/api/uploads/<userId>/<file>` 提供，nginx 直出 | `apps/server/src/media/media.controller.ts` |
| T8 | API 镜像含 ffmpeg/ffprobe；`deploy/.env.production.example` 是环境变量模板 | `deploy/docker/Dockerfile.api`、`deploy/.env.production.example` |

## 4. 第一原则：吃满上游、不重复造轮子

**声明**：立项前过三判据——① 等价物检索；② 接线优先；③ 禁造数 / 禁自报。

| 候选 | 一手事实 | 结论 | 接线方式 |
|---|---|---|---|
| 既有帧截取服务 `VideoFrameCaptureService` | 每帧 1 进程、且**写 canvas 节点**（`transactGovernedCanvasOps`）；`extract` 用输入后 seek（精确但慢，30s 源 8 帧 7.7s 实测） | ⚠️ **不复用其写链路**，只复用「归属校验 / 素材本地化 / 产物校验」模式 | 新 `VideoThumbnailService` 复用 `MediaService` + 同款 runtime 端口模式；**不碰画布写** |
| `MediaService.resolveDownloadSource` | 已含归属 + SSRF 校验 | ✅ **直接复用** | 先校验后任何 IO |
| 仓库内既有「缩略图/封面」 | `Material.thumbnail` / `coverUrl` 都是**生成时快照或上游 URL**，不是按时间抽帧 | ❌ 不可用 | 不混用；本包产物是**派生预览物**，不带权威语义 |
| `ffmpeg tile` 滤镜 | 单进程一次解码出 N 联图（实测 8 联 1.75s / 19.7KB） | ✅ **直接采用** | 一条受约束命令 + 产物尺寸硬校验 |
| 浏览器 `<video>` + `canvas` 抽帧 | 需把视频拉进浏览器、CORS 污染、每片段重复解码 | ❌ 不采用（与帧截取 F0 结论一致） | 浏览器只发起请求与展示 |
| 数据库 | 缩略图是派生数据，无业务查询需求 | ❌ 不建表 | 文件级缓存 |

**检索结论**：零新增开源依赖、零新表、零画布写。

## 5. 架构与契约

图 1 是端到端链路；验收时按它逐环核对「有实现 + 有判据」。

```mermaid
flowchart LR
  A["时间线卡 收集可见片段"] --> B{"能力位已开?"}
  B -->|否| Z["保持色块 零请求"]
  B -->|是| C["POST video-timeline thumbnails"]
  C --> D["服务端 归属与 SSRF 校验"]
  D --> E{"缓存命中?"}
  E -->|是| F["返回雪碧图 URL"]
  E -->|否| G["单进程 ffmpeg tile 生成"]
  G --> H["落缓存文件"]
  H --> F
  F --> I["TimelineClip 背景铺满"]
```

**图 1 · 缩略图条端到端链路** —— 从片段收集到渲染的七个环节，也是判据覆盖清单：能力位关闭必须零请求（B→Z），缓存命中必须零 ffmpeg（E→F），产物必须经硬校验才落缓存（G→H）。

### 5.1 服务端接口契约

`POST /api/video-timeline/thumbnails`（`@UseGuards(AuthGuard)`，req.user.sub 为唯一 userId 来源）

请求：

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `sessionId` | string | 必填 | 归属校验用 |
| `nodeId` | string | 必填 | 画布上的**视频源节点** id（服务端解析 `data.url`，**不接受客户端传 URL**） |
| `sourceInSec` | number | ≥ 0 | 片段源入点 |
| `sourceOutSec` | number | > `sourceInSec` | 片段源出点 |
| `count` | number | 1..12 | 联数（前端按片段像素宽度算，见 §5.3） |

响应（200）：

```json
{ "url": "/api/uploads/<uid>/thumbnails/<key>.jpg",
  "tileCount": 6, "tileWidthPx": 160, "tileHeightPx": 90,
  "fromSec": 3, "toSec": 12 }
```

失败语义沿用既有浏览器通道（不包络，抛 HttpException）：
`403` 非本人会话 · `400 unknown_video_node|unsupported_source_type|invalid_range|ffprobe_failed|thumbnail_render_failed` · `503 视频缩略图能力未启用`。

### 5.2 前端消费契约

`VideoTimelineCard` → `TimelineClip` 新增 `thumb?: { url: string; tileCount: number } | null`：

- 有 `thumb` ⇒ `.tl-clip` 叠一层 `<span class="tl-clip-thumb" :style="{ backgroundImage: ... }">`，`background-size: 100% 100%`，把 `tileCount` 联等比铺满片段宽度；
- 无 `thumb`（能力位关 / 未加载 / 失败） ⇒ **DOM 与现状完全一致**（只有色块与标题），保证既有测试与视觉零回归；
- 移动端 `compact` 共用同一组件（AGENTS.md 规则 1：不在 API 组件新增 `isMobileLayout` 分支）。

### 5.3 联数规则（纯函数，可 golden）

`count = clamp(ceil(clipPx / 96), 1, 12)`（每联目标宽约 96px；`clipPx` 由既有 `axis.secToPx(clipDurationSec)` 得到）。
放 `packages/shared`，前端与服务端都用同一函数校验上界，避免两处口径分叉。

## 6. 缓存、量化与预算

图 2 是缓存键与并发决策。

```mermaid
flowchart TD
  A["请求 from to count"] --> B["量化 from 向下到 1s 网格"]
  B --> C["量化 to 向上到 1s 网格"]
  C --> D["count 夹到 1..12"]
  D --> E["key = sha1 userId url from to count tileW"]
  E --> F{"缓存文件存在?"}
  F -->|是| G["命中 不跑 ffmpeg"]
  F -->|否| H{"并发槽空闲?"}
  H -->|否| I["排队 单次超时 30s"]
  H -->|是| J["ffmpeg 单进程 tile 出雪碧图"]
  J --> K["校验产物存在且宽度 = count 乘 tileW"]
```

**图 2 · 缓存键量化与并发槽** —— 量化到 1s 网格是为了让「逐帧微调入出点」不产生缓存抖动（1/25s 步进的裁剪落回同一 key）；并发槽把 CPU 峰值钉死在 2 个 ffmpeg。

### 6.1 量化与 key

- `from = floor(sourceInSec)`，`to = ceil(sourceOutSec)`，并夹到 `[0, 探针时长]`（探针时长只在未命中时才知道 ⇒ **key 先按请求值算**，不依赖探针 ⇒ 命中路径 0 次 ffprobe）。
- `key = sha1(userId | sourceUrl | from | to | count | TILE_W)`。
- 缓存文件：`<uploadsRoot>/<userId>/thumbnails/<key>.jpg` ⇒ 对外的 URL 正好是 `/api/uploads/<userId>/thumbnails/<key>.jpg`，**复用 T7 静态通道，零新路由**。

### 6.2 预算（2026-12-31 生产容器实测，4 核）

| 路径 | 30s / 720p / 25fps 源，8 联 | 备注 |
|---|---|---|
| 权威抽帧（`-i` 后 `-ss`，逐帧进程） | 7.7s（串行） | 帧截取用；**不用于缩略图** |
| `-ss` 前移逐帧 | 3.0s | 近似帧 |
| 单进程 `select` 出多帧 | 1.65s | 8 个文件 |
| **单进程 `tile` 出 8 联雪碧图** | **1.75s / 19.7KB / 1 文件** | ✅ 本包采用 |
| `-ss` 前移 + `fps` + `tile` | 1.54s / 17.6KB | ✅ 实际命令形态 |

- 单片首次 ~1.5–1.8s CPU，之后**永久 0 成本**（文件缓存）；
- 并发槽 = 2（进程内信号量），排队超时 30s ⇒ 超时返回 `thumbnail_render_failed`，前端退回色块；
- 单文件 ~20KB，100 个片段 ≈ 2MB，可接受；不设清理任务（体量小，且文件名含内容键不易命中淘汰）；
- 前端只在**片段可见时**请求（懒加载），滚动/缩放不重复请求（同一 key 只发一次）。

### 6.3 命令形态

```
ffmpeg -v error -ss <from> -t <to-from> -i <localPath> \
  -vf "fps=<count/(to-from)>,scale=<TILE_W>:-2,tile=<count>x1" -frames:v 1 -y <out.jpg>
```

- `-ss` 在 `-i` **前**（快速 seek）⇒ 近似帧，缩略图是纯视觉派生预览、**非权威**，允许近似（与帧截取的精确要求区分）；
- `scale=W:-2` 保证高度为偶数（JPEG 友好）；
- 产物硬校验（复用帧截取 D-6 教训）：文件存在 + `0 < size <= 1MB` + 读 JPEG 头解析宽高 == `count × tileW`（`parseJpegDimensions`，新纯函数，golden 可测）。

## 7. 数据与状态变更

- 无数据库变更、无 Prisma migration。
- 无 `canvasData` 写入 ⇒ **不进** `canvas-write-governance.test.ts` 白名单（无新写点）。
- 文件系统新增目录 `<uploadsRoot>/<userId>/thumbnails/`（派生缓存，非用户资产）。
- 能力位：`videoThumbnailStripEnabled`（`VIDEO_THUMBNAIL_STRIP_ENABLED`，默认 `false`）。

## 8. 降级路径（见图 3）

```mermaid
flowchart TD
  A["片段渲染"] --> B{"能力位已开?"}
  B -->|否| E["退回色块 标题"]
  B -->|是| C{"已有缓存结果?"}
  C -->|是| D["铺雪碧图"]
  C -->|否| F["发起请求"]
  F --> G{"200 且 url 非空?"}
  G -->|是| D
  G -->|否| E
```

**图 3 · 前端降级路径** —— 三条失败分支（能力位关、请求非 200、返回空）都汇到同一个出口「退回色块」，因此缩略图条永远不可能阻断编辑主流程。

## 9. 判据（每条打在真实路径，可转红）

| # | 判据 | 打在哪 |
|---|---|---|
| AC1 | 能力位关闭 ⇒ 服务端 503，且**前端零请求**（spy 调用次数 = 0） | server service + web composable |
| AC2 | 雪碧图产物宽 == `count × TILE_W` 且非空（产物硬校验）；产物缺失/尺寸不符 ⇒ 抛错且**不落缓存文件** | server service |
| AC3 | 幂等：同 key 第二次请求**不调 `extract`**（runtime 注入计数器 = 1） | server service |
| AC4 | 同 key 命中返回**同一 URL**（字符串相等） | server service |
| AC5 | 非本人 session ⇒ 403；URL 只从画布节点取（客户端不可传 URL） | server service |
| AC6 | 量化：`sourceInSec=3.02/3.04` 与 `3.00` 落**同一 key**；`sourceOutSec=11.01` 与 `11.99` 落同一 key | shared 纯函数 |
| AC7 | `count` 夹取：客户端给 0 / 99 ⇒ 实际跑 `1` / `12`；`invalid_range`（out ≤ in）⇒ 400 | shared + server |
| AC8 | 降级：请求失败 / 能力位关 ⇒ `TimelineClip` **DOM 与现状一致**（无额外缩略图层，标题仍在） | web 组件测试 |
| AC9 | 命名与令牌：缩略图层只消费 L2/L3 令牌，无硬编码 hex/rgba | 既有 design-token 测试 + 新增断言 |
| AC10 | 既有测试零回归：`VideoTimelineCard` / `TimelineClip` 既有用例全绿 | web 全量 |

**变异自检（必须让目标判据转红）**

- M1：去掉产物尺寸校验 ⇒ AC2 应转红。
- M2：去掉缓存命中短路径（每次都跑 ffmpeg）⇒ AC3/AC4 应转红。
- M3：把 `floor/ceil` 量化改成直接取原值 ⇒ AC6 应转红。
- M4：把能力位判断挪到请求之后（前端先请求再判）⇒ AC1 应转红。

## 10. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 首次打开时间线 CPU 尖峰（N 片段 × 1.5s） | 并发槽 2 + 仅可见片段懒加载 + 文件缓存；超时 30s 降级色块 |
| 缓存目录膨胀 | 单文件 ~20KB；首批不清理（体量小）；路线图登记「按 LRU 清理」为后续 |
| 逐帧裁剪导致缓存 key 抖动 | 1s 网格量化（AC6） |
| 交叉污染：把缩略图当权威帧 | 产物无 `frameCapture` / 无 `Material` / 不进画布；文档明示派生预览 |
| 能力位误开导致未知负载 | 默认 `false`；生产开闸走 runbook + 本次实测预算 |

## 11. 分期与路线图

| 期 | 内容 | 状态 |
|---|---|---|
| **P2-1a（本包）** | 服务端雪碧图接口 + 能力位 + 前端 filmstrip + 缓存与降级 | 本次交付 |
| P2-1b（后续） | 缓存 LRU 清理、可视区预取、缩放时自适应联数 | 观察真实使用后再定 |
| P2-2（后续） | 帧资产一键标 `firstFrame/lastFrame` 权威（需用户显式确认，对齐 `assetContract.ts`，禁自动提升） | 未开始，需单独拍板 |

## 12. 一手证据（spike，2026-12-31，生产容器 `lnkpi-api`）

源：`ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=25:duration=30 -c:v libx264 -pix_fmt yuv420p`（9.9MB）。

| 测量 | 结果 |
|---|---|
| 8 帧串行、`-i` 后 `-ss`、scale=160 | 7704 ms |
| 8 帧串行、`-i` 后 `-ss`、scale=128 | 8209 ms |
| 8 帧并发（&）、scale=160 | 5936 ms（4 核下并发收益有限） |
| 8 帧串行、`-ss` 前移 | 3031 ms |
| 单进程 `select` 出 8 帧 | 1651 ms / 8 文件 / 29131 B |
| 单进程 `tile=8x1` | 1754 ms / 1 文件 / 19750 B / 图 1280×90 |
| `-ss` 前移 + `fps` + `tile=8x1` | 1540 ms / 17622 B |

⇒ 采用最后一行形态：单进程、单文件、~1.5s/片段、~18KB。

## 13. 配图规范自检

```bash
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-31-video-timeline-thumbnail-strip-design.md
```

## 14. 生产取证（2026-12-31，上线后）

### 14.1 交付与部署事实

| 项 | 值 |
|---|---|
| 合并 | PR #1211 squash → `79b2cbc69` |
| 部署 run | `52952149239` success（`lnkpi-api` / `lnkpi-vt-worker` 均重建 healthy，`/api/health` ok） |
| 能力位 | 生产 `.env` 注入 `VIDEO_THUMBNAIL_STRIP_ENABLED=true` 后 `docker compose up -d --force-recreate api`（⛔ 不加 `--remove-orphans`；`env_file` 只在容器创建时读，`restart` 不重读） |
| 能力位下发 | `GET /api/agent/capabilities/list` → `videoThumbnailStripEnabled = true` |
| 前端产物 | 生产 web bundle 含 `data-tl-clip-thumb` / `videoThumbnailStripEnabled` / `video-timeline/thumbnails`（chunk `CanvasNodeText.vue_vue_type_script_setup_true_lang-CRnqQNvs.js`，被 `CanvasPage` / `WorkflowPage` 引用） |

### 14.2 API 层探测（12/12 PASS）

fixture：`POST /api/sessions` 建隔离会话 → `PATCH /api/sessions/:id/canvas` 写 video 节点（`/api/uploads/<sub>/probe-golden.mp4`）→ `POST /api/agent/internal/video-timeline/create`（内部通道，`timeline` 属服务端专属 node.data 键）建时间线。

| # | 判据 | 实测 |
|---|---|---|
| A1 | 能力位下发 | `true` |
| A2 | 建隔离 session | 2xx |
| A3 | 画布写 video 节点 | 200 |
| A4 | 首次生成雪碧图 | 201（`tileCount=4, tileWidthPx=160, tileHeightPx=120, fromSec=0, toSec=3`） |
| A5 | `tileCount` / `tileWidthPx` 正确 | 4 / 160 |
| A6 | 产物可下载且为 JPEG | 200，13185 B，JPEG 魔数通过 |
| A7 | 雪碧图宽 == `count × 160` | 640 |
| A8 | 二次请求返回同一 URL | 相同 |
| A9 | 缓存命中显著更快 | 17 ms（首次 ~1.5 s 量级） |
| A10 | 逐帧微调（`0.02/2.98`）落回同一缓存 | 相同 URL |
| A11 | 非法区间（`in == out`） | 400 |
| A12 | 未带鉴权 | 401 |

### 14.3 用户视角探测（CDP 真实浏览器，9/9 PASS）

入口：`scripts/prod-thumbnail-strip-ui-probe.mjs`（复用 `prod-cdp-smoke.mjs` 的 `Cdp/mintJwt/dedupeTabs` 与 `lib/chrome-lifecycle.mjs`）。
流程：`mintJwt` → 隔离会话 fixture（同上）→ headless Chrome 打开 `/workflow/<sessionId>`（token 走 `Page.addScriptToEvaluateOnNewDocument` 注入）→ 等前端按能力位**自己**发请求并渲染缩略图层。

> 判据纪律：不能只断言「缩略图元素存在」。探针同时断言（a）背景图命中雪碧图 URL 契约、（b）图层铺满片段且 `pointer-events:none`、（c）标题仍在且 `z-index` 高于图层、（d）网络事件里是**浏览器**发出的 `POST /api/video-timeline/thumbnails` 且 2xx、（e）页面内 `new Image()` 真的 decode 出像素、（f）服务端直取产物为合法 JPEG 且宽度与页面解码一致。缺任一条都可能被「整块替换 / 样式有 url 但图 404 / 探针自己调 API 造图」骗过。

| # | 判据 | 实测 |
|---|---|---|
| U0 | 登录态注入成功 | `token=true, login=false` |
| U1 | 时间线片段渲染且可见 | `126×55`，`clips=1` |
| U2 | 缩略图层出现（`[data-tl-clip-thumb]`） | `thumbCount=1` |
| U3 | 背景图命中雪碧图 URL 契约 | `…/api/uploads/<sub>/thumbnails/c5e82315dbe072e52e6aa6181da153d8.jpg` |
| U4 | 图层铺满片段且不拦截交互 | `125×55` vs 片段 `126×55`，`pointer-events: none` |
| U5 | 色块与标题仍保留（叠层非替换） | 标题 `1 · 00:05`，宽 108，`z-index: 1` |
| U6 | 浏览器真实发出缩略图请求且 2xx | `201 POST /api/video-timeline/thumbnails` |
| U7 | 页面内真实解码成功且宽度为 160 整数倍 | `320×120`（2 联） |
| U8 | 产物可下载为合法 JPEG 且宽度=联数×160 | 200，7457 B，SOF `320×120`，与页面解码一致 |

截图存于 `/tmp/lnkpi-thumbnail-strip-ui/`（`01-clip-before-thumb.png` / `02-clip-with-thumb.png` / `03-final.png`）。探针默认视口 `2600×1300`（可用 `LNKPI_VIEWPORT_WIDTH/HEIGHT` 覆盖）：时间线卡挂在画布节点右侧、默认约 840px 宽，1440/1920 视口下会被右缘裁掉一半，截图看不全。
