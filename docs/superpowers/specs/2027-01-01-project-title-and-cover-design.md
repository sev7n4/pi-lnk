# 项目默认命名与封面可辨识性设计规格

> 状态：待评审（2027-01-01）· 待实施
> 起因：项目列表截图显示一排「项目 1 / 项目 2 / 未命名项目」无法区分；多数项目卡无封面，即使画布里已有图片产物也不显示；用户没有自定义封面入口。
> 分支约定：实现走 feature 分支 + PR + squash merge；**合并 / 部署 / 生产取证需单独授权**。

## 0. 配图索引

| 图号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 项目名从落库哨兵到内容派生再到用户改名的决策流 | §6.1 | 锚定「永不覆盖用户改名」与幂等稳定的判据落点 |
| 图 2 | 内嵌 Mermaid | 封面按类型分层的优先级与平台默认图兜底决策流 | §6.2 | 锚定「自定义覆盖 / 视频首帧 / 最近图片 / 平台默认图」四层判据落点 |

## 1. 目标与完成定义

1. **命名可区分且稳定**：用户忘记重命名时，项目列表仍能凭内容线索区分项目；同一项目在不同时间、不同列表顺序下名字不漂移；用户改名后永不被系统覆盖。
2. **封面按类型分层且不丢图**：未主动设置时，取最近成功视频的首帧（若已有产物）→ 最近成功图片 → 平台默认图兜底；有可渲染产物时项目卡必显示封面，不再出现「最新视频遮掉更早图片」或一排相同的「墨」印章。
3. **自定义封面有入口**：用户可从画布图片节点指定项目封面，也可在项目卡菜单更换或恢复自动，且两视图、移动端同构；自定义覆盖一切自动层级。

**完成定义**：§10 全部判据转绿 + 变异自检成立；`pnpm -r build` exit 0；`pnpm verify-spec-figures` exit 0；`canvas-write-governance.test.ts` 绿（零新增直接 `canvasData` 写点）。

## 2. 问题与根因（代码实证）

### 2.1 命名

- 落库：`CanvasService.create`（`apps/server/src/canvas/canvas.service.ts:62-66`）不传 `title` 时写死哨兵 `未命名项目`；`SessionsService.create` 同；Prisma `Session.title` 默认仍是历史值 `未命名画布`。全站唯一创建通道 `useProjectWorkspace.create`（`apps/web/src/composables/useProjectWorkspace.ts`）刻意零参调用，不做任何基于内容的命名。
- 展示：`CanvasService.list`（`canvas.service.ts:33-60`）把 `未命名项目` / `未命名画布` / 空串按 `updatedAt desc` 编号成 `项目 1`、`项目 2`……**只在响应里生成，不落库**；`displayCanvasTitle.ts` 则把空值、旧默认值、含 `smoke/e2e/test/tmp/temp` 或 `-长数字` 后缀的名字收口为 `未命名项目`，不编号。
- 两入口不一致：编号只走 `GET /agent/canvas/list`，`GET /api/sessions`（`SessionsService.findAll`）走 `displayCanvasTitle` 口径，同一项目在不同入口名字不同。
- 混排根因：`useProjectWorkspace.create` 把新建返回值（字面 `未命名项目`）乐观插入内存列表，且列表有 30s 新鲜期，刚建的几条与服务端编号结果同时出现。
- 核心缺陷：**编号随 `updatedAt` 漂移**（今天的项目 1 明天可能变项目 2），且 `项目 N` 零内容线索。

### 2.2 封面

- **无独立封面字段**：`Session` 表无 cover 列；`Story.coverUrl`、`Work.coverUrl` 分别服务故事与已发布作品，不服务创作空间项目卡。
- 服务端 `readCover`（`apps/server/src/canvas/canvas-cover.ts:39-77`）被 `CanvasService.list` 与 `SessionsService.findAll` 共用：遍历 `canvasData.nodes`，只认 `data.status === 'completed'` + `data.url` 非空 + `node.id` 非空，按 `generationStartedAt → createdAt → 数组下标` 取**最新一条**，返回 `{coverUrl, coverNodeId}`。`coverNodeId` 只用于打开项目时的 `focusNode` 深链，不参与渲染。
- 前端 `projectCoverFallback`（`apps/web/src/utils/projectCoverFallback.ts`）对空值与 `mp4/webm/mov/m4v/avi/mkv/wav/mp3/m4a/aac/ogg/flac` 扩展名走 `CanvasCoverFallback`（深底 + 按 `project.id` 确定性墨点纸纹 + 居中「墨」印章），其余渲染 `<img>`；无 `@error` 回退。
- **三条症状的直接原因**：
  1. **有图却无封面**：节点 `status` 非精确 `completed`、图只写在 `data.coverUrl` 而 `data.url` 为空、缺 `node.id`，或**后来生成的视频/音频节点抢走「最新」位置**——服务端只返回一个 URL，前端判非图片直接兜底，不回退到更早的图片。
  2. **只有视频**：`readCover` 返回 `.mp4`，前端正则判不可解码直接兜底；不播视频、不抽首帧、也不读视频节点的 `data.coverUrl` 海报。
  3. **只有文本**：无候选 ⇒ `coverUrl = null` ⇒ 墨点兜底；墨点虽按 id 不同，但「墨」印章一致，一排卡片辨识度低。
- **⭐ 关键数据面实证（2027-01-01 生产库只读统计）**：854 个有 `canvasData` 的项目中 526 个含视频节点、共 1004 个视频节点（318 个 `status='completed'` 且有 `url`），但视频节点带 `coverUrl` / `poster` / `frameCapture` 的数量**均为 0**；`completed` 图片节点 2147 个（338 个项目）。代码侧同样无任何写视频 `coverUrl` 的落库点，`works.service.ts` 等只读取该可选字段。
  ⇒ 「视频首帧优先」在**产品语义上成立**，但首帧数据当前不存在；本单先按「视频首帧（若已有产物）→ 最近图片 → 平台默认图」分层排序，**视频生成成功后自动抽首帧 + 存量 318 条回填单列后续包**，避免把 ffmpeg 重活塞进列表请求路径。

### 2.3 自定义入口

**目前没有。**「短剧 / TVC / 音乐流程都会生成封面」与实现不符——流程生成的只是画布节点产物，项目卡封面始终是 `readCover` 的自动派生。已有易混淆能力：
- `PublishNeoTVDialog.vue` 的「主成片节点」：发布**作品**时写 `Work.coverUrl`，不影响项目卡。
- `StoriesPage.vue` 的 `Story.coverUrl`：有字段但无编辑入口（种子数据是写死示例图）。
- 项目卡菜单 `ProjectCardMenu.vue` 只有「重命名 / 创建副本 / 删除」；画布顶部 `CanvasFloatingChrome.vue` 标题输入框走 title-only `canvasApi.update`。

## 3. 第一原则：吃满上游、不重复造轮子

**声明**：本单不新建命名引擎、不新建封面抽帧管线、不新增无人写入的元数据字段；全部落在既有数据面（Story.title、AgentMessage.role/content、Session.title/createdAt、canvasData 节点 `data.url`/`data.coverUrl`/`frameCapture`）与既有写通道上。

| 候选 / 等价物 | 位置 | 结论 |
|---|---|---|
| `Story.title` | `apps/server/prisma/schema.prisma` `model Story` | ✅ **复用**：用户 authored 的剧情/项目名，七步链已绑定 `sessionId`，零新增字段 |
| `AgentMessage` (`role`, `content`, `createdAt`) | `schema.prisma` `model AgentMessage` | ✅ **复用**：首条 `role='user'` 消息即用户原文，是权威 authored 文本；不采信 assistant 自报标题 |
| `Session.createdAt` | `schema.prisma` `model Session` | ✅ **复用**：稳定时间锚点，替代随 `updatedAt` 漂移的「项目 N」 |
| `data.coverUrl`（视频节点海报） | `apps/server/src/works/works.service.ts: node.data?.coverUrl \|\| url`、`apps/web/src/utils/sessionCover.ts` | ✅ **复用**：上游既有的视频封面字段，作为「视频首帧」第一层的数据入口；当前生产覆盖 0，由后续包自动填充 |
| `data.frameCapture` 抽帧 PNG 节点 | `apps/server/src/agent/video-frame-capture.service.ts`（`add_node(image)` + `status:'completed'` + `url: persisted.persistedUrl` + `frameCapture.sourceNodeId`） | ✅ **复用**：抽帧产物已是标准 image completed 节点且带 `sourceNodeId` 指向源视频，直接作为「视频首帧」来源，无需新算首帧 |
| `readCover` / `CanvasCover` | `apps/server/src/canvas/canvas-cover.ts` | ✅ **接线升级**：从「取最新一条」升级为「按类型分层取候选」，两个列表端点继续共用 |
| `CanvasCoverFallback` 墨流视觉 + 品牌默认图资产 | `apps/web/src/components/workflow/CanvasCoverFallback.vue`、`apps/web/public/brand/` | ✅ **复用**：平台默认图由既有墨点纸纹视觉固化而成（不新造视觉语言）；⛔ 不直接铺 `mascot-logo.png`（彩色透明底章鱼，与墨流体系与头像位禁令冲突） |
| `projectCoverFallback` + `CanvasCoverFallback` | `apps/web/src/utils/projectCoverFallback.ts`、`apps/web/src/components/workflow/CanvasCoverFallback.vue` | ✅ **接线升级**：共用同一 `isImageCoverUrl` 判定；兜底组件展示平台默认图并叠加项目名/引文角标以保留区分度 |
| `canvasApi.update` title-only PUT | `apps/web/src/services/canvas-api.ts`、`canvas.service.ts:68-85` | ✅ **复用**：改名通道不动；封面独立走新端点，避免 P1-C 整份 `canvasData` 治理面 |
| `transactGovernedCanvasOps` | `apps/server/src/sessions/canvas-op-write.ts` | ⚠️ **不采用**：本次不写 `canvasData`，置顶指针存 `Session` 列，零新增治理写点；**后续包**自动抽首帧写 `video.data.coverUrl` 时须经此通道 |
| `VideoFrameCaptureService` ffmpeg 管线 | `apps/server/src/agent/video-frame-capture.service.ts` | ⏭ **本单不接线**：视频生成成功后自动抽首帧属后续包；本单只消费该服务的既有产物，不在列表请求路径做下载/ffprobe/ffmpeg |
| `StudioService.recognizeElementName` 等识图命名 | `apps/server/src/studio/studio.service.ts` | ⚠️ **不采用**：面向图像元素标注，且要额外付费/外部模型调用；命名优先取用户原文，禁模型自报 |
| `prompt` 文本节点 | `canvasData.nodes[].data.prompt` | ⚠️ **不采用**：`prompt` 语义是生成指令不是台词文本（#815 教训），且可由 agent 写入；不作为项目名来源 |

## 4. 范围

### 4.1 本单做

1. **命名**：`create` 落库稳定时间锚点；新增 pure `resolveProjectTitle` 统一 `list` 与 `/api/sessions` 展示口径；移除漂移编号；`displayCanvasTitle` 同步识别系统名；乐观插入对齐。
2. **封面抽取**：`readCover` 升级为按类型分层——`用户置顶 → 最近成功视频首帧（若已有 data.coverUrl / frameCapture 产物）→ 最近成功图片 → 平台默认图兜底`；前后端共用 `isImageCoverUrl`；前端 `<img @error>` 回退；平台默认图由墨流视觉固化并叠加项目名/引文角标（仅用 L2/L3 令牌）。
3. **自定义封面**：`Session.pinnedCoverNodeId String?` additive 迁移；`PATCH /agent/canvas/cover`；项目卡菜单「更换封面」+ 画布节点「设为项目封面」（PC 与移动端 `mobileNodeActionPolicy` 二级操作表）。

### 4.2 本单明确不做

- ⛔ 不改 `Work.coverUrl` / `Story.coverUrl` 的发布与种子逻辑。
- ⛔ **不自动抽视频首帧、不回填存量 318 条 completed 视频**：本单只消费已有 `data.coverUrl` 与 `frameCapture` 产物（生产当前为 0）；自动生成与存量回填单列后续包（见 §12）。
- ⛔ 不引入 LLM 生成项目名或封面（禁自报、禁额外成本）。
- ⛔ 不支持上传任意图片文件作为项目封面（仅从该项目画布图片节点选择；上传留待后续包）。
- ⛔ 不写 `session.canvasData` 任何新字段（避开 P1-C 治理面与丢更新窗口）。

## 5. 架构与契约

### 5.1 共享纯口径模块

新增 `packages/shared/src/canvas/projectCard.ts`，导出五项纯函数供 server 与 web 共用（避免双端口径漂移）：

| 导出 | 输入 | 输出 | 职责 |
|---|---|---|---|
| `isUntitledProjectTitle(title, createdAt?)` | `string \| null \| undefined`, `Date \| string \| undefined` | `boolean` | **派生门控的唯一判据**：判定空串、`未命名项目`、`未命名画布`；`createdAt` 在场时还精确匹配 `formatSystemProjectTitle(createdAt)`（而非宽泛正则，防误伤用户改名）。⛔ 不引入自动 slug 词表——用户名为「test广告」等含 `test/smoke` 时仍属用户真实名，永不被派生覆盖 |
| `isAutoGeneratedSlug(title)` | `string \| null \| undefined` | `boolean` | 仅服务前端 `displayCanvasTitle` 的展示层收口：保留既有保守词表（独立词 `smoke/e2e/test/tmp/temp` 与 `-长数字` 后缀）；**不参与服务端派生门控** |
| `isImageCoverUrl(url)` | `string \| null \| undefined` | `boolean` | 非空、排除 `blob:`（生产有 `blob:https://...` 视频节点，刷新即失效）、排除音视频/音频扩展名、`data:video/*` 与 `data:audio/*`；`data:image/*` 与无扩展名 http(s)/相对路径视为可渲染图片 |
| `formatSystemProjectTitle(createdAt)` | `Date \| string` | `string` | `M月D日 HH:mm 新建`，取 `createdAt`，与列表顺序无关 |
| `deriveContentTitle(storyTitle, firstUserMessage)` | `string \| null`, `string \| null` | `string \| null` | `Story.title` 优先，否则首条用户消息清洗后截 24 字 + `…` |

`resolveProjectTitle` 是 server 侧组合函数（`apps/server/src/canvas/canvas-title.ts`），调用上述纯函数，不放在 shared（依赖 Prisma 批量查询结果）。

### 5.2 服务端契约

- `CanvasService.create(userId, title?)` 与 `SessionsService.create(userId, title?)`：`title` 缺省时一致写 `formatSystemProjectTitle(now)`；显式传入非空 `title` 时原样落库（保留兼容）。
- `CanvasService.list(userId)`：批量查 2 次（`Story` 与 `AgentMessage` 按 `sessionId in ids`），逐行调 `resolveProjectTitle`，`readCover(canvasData, pinnedCoverNodeId)`；响应新增 `pinnedCoverNodeId: string | null`（前端选择器回显）。
- `SessionsService.findAll(userId)`：`title` 与 `coverUrl` 改走同一 `resolveProjectTitle` / `readCover`，返回 `coverNodeId` 与 `pinnedCoverNodeId` 同口径。
- `SessionsService.findOne` / `findOneForViewer` 的**属主视图**：`title` 也走 `resolveProjectTitle`（单条查 Story / 首条 user 消息），保证「列表看到的名字 = 点进画布顶部看到的名字」；只读不写库。非属主公开回放仍返回原始 `title`，不泄露用户对话内容。
- `PATCH /agent/canvas/cover` body `{ coverNodeId: string | null }` → `CanvasService.setCover(id, userId, coverNodeId)`：
  - `null` = 恢复自动；
  - 先 `session.findFirst({ where: { id, userId } })` 做**属主校验**（不存在返回 `NotFoundException`），再校验该节点在 `canvasData.nodes` 中存在、`data.status === 'completed'`、且 `isImageCoverUrl(data.url || data.coverUrl)`；不满足返回 `400 BadRequestException('cover node is not a renderable image')`；
  - 只更新 `Session.pinnedCoverNodeId`；`Session.updatedAt` 带 `@updatedAt` 会随更新刷新 ⇒ 置顶后项目卡按更新时间自然前移，属可接受行为；绝不触碰 `canvasData`。

### 5.3 前端契约

- `ProjectCard` 增加 `pinnedCoverNodeId: string | null`；`ProjectManagerApi` 增加 `setCover(id, coverNodeId)`。
- `projectCoverFallback` 改为消费 `isImageCoverUrl`；两视图 `<img>` 加 `@error` 将本地状态置为回退。
- `CanvasCoverFallback` 新增可选 `title?: string`、`excerpt?: string`：有文字时渲染引文卡（墨点纸纹保留、印章缩为右上角标、正文为标题或首行文本，字号/颜色一律消费 L2/L3 令牌）；无文字时退化为既有墨点印章。
- `ProjectCardMenu` 新增「更换封面」，`@set-cover` 事件由 `ProjectGrid` / `ProjectList` 共享分发；选择器弹层列出该项目可渲染图片节点（缩略图 + 节点标题）+「恢复自动」。
- `mobileNodeActionPolicy` 新增 `pin-cover` 到 `MobileNodeActionKey` 与二级 `MOBILE_NODE_SECONDARY_ACTION_KEYS`，门控 `isImageCoverUrl(node.data?.url || node.data?.coverUrl)`；viewer 上下文剔除（与 `rename` 同）。

## 6. 主场景规格

### 6.1 默认命名

见 图 1：只有「未命名 / 系统建议名」才进入内容派生；一旦落库为用户真实名，派生永不介入。

```mermaid
flowchart TD
  A["Session.title 落库值"] --> B{"isUntitledProjectTitle?"}
  B -->|否: 用户真实名| Z["原样展示: 永不覆盖"]
  B -->|是: 哨兵或系统名| C{"有 Story 绑定?"}
  C -->|是| D["Story.title"]
  C -->|否| E{"有 role=user 消息?"}
  E -->|是| F["首条用户消息前24字"]
  E -->|否| G["createdAt 时间锚点"]
  D --> H["展示派生名: 幂等稳定"]
  F --> H
  G --> H
```

**图 1 · 项目名从落库哨兵到内容派生再到用户改名的决策流（判据 T-2..T-5 的落点）**

**命名细则**
- 新建瞬间即落库 `M月D日 HH:mm 新建`（`createdAt` 格式化），列表首屏与乐观插入天然一致，不再出现「未命名项目」与「项目 N」混排。
- 内容出现后（Story 创建或首条用户消息落库），`list`、`/api/sessions` 与属主视图 `GET /api/sessions/:id` 自动展示有内容线索的名字，**无需用户操作即可区分**；该派生名只在展示层产生，不隐式改库（避免读路径写库与 `lastSavedTitle` 基线漂移）。
- 用户首次编辑标题（画布顶部输入框或卡片行内重命名）时，把内容派生名预填进输入框作为建议值，用户确认后一次落库为真实名，此后永不覆盖。
- 首条用户消息清洗：去首尾空白、折叠换行与连续空格、剥除 markdown 强调符与列表前缀，超 24 字截前 24 字加 `…`；空消息（纯图片/表情）跳过，退到时间锚点。
- 存量 `未命名项目` / `未命名画布` 项目继续走派生，无需数据回填；`项目 N` 漂移编号彻底移除。
- 边界：用户显式手填字面哨兵 `未命名项目` 无法与存量未命名区分（沿用 `canvas.service.ts:10` 既有裁定，病态用例不区分）；除此之外任何字符串，包括含 `test/smoke` 或 `-长数字` 后缀的真实名，均受 `isUntitledProjectTitle` 保护不被派生覆盖。

### 6.2 默认封面与自定义入口

见 图 2：用户自定义覆盖一切自动层；未设置时按「视频首帧 → 最近图片 → 平台默认图」逐层降级，绝不把不可解码的视频/音频 URL 直接交给 `<img>`。

```mermaid
flowchart TD
  A["pinnedCoverNodeId 在场?"] -->|是| B{"节点存在且为可渲染图片?"}
  B -->|是| P["置顶封面 URL"]
  B -->|否| C
  A -->|否| C["第一层: 最近成功视频首帧"]
  C --> D{"有 data.coverUrl 或 frameCapture 产物?"}
  D -->|是| E["视频首帧 URL"]
  D -->|否| F["第二层: 最近成功图片"]
  F --> G{"有可渲染图片候选?"}
  G -->|是| H["图片 URL"]
  G -->|否| I["平台默认图 + 项目名角标"]
```

**图 2 · 封面按类型分层的优先级与平台默认图兜底决策流（判据 C-1..C-6 的落点）**

**封面细则**
- 时间序口径统一为 `generationStartedAt → createdAt → 数组下标` 倒序；所有层均要求 `node.id` 非空。
- **第 0 层（用户置顶）**：`pinnedCoverNodeId` 指向的节点存在且可渲染图片时直接采用；它是**指针**而非 URL 副本，节点被删除或不再可渲染时自动降级到自动候选，不出现裂图或死链。
- **第一层（最近成功视频的首帧）**：从两类既有产物按时间倒序取最新——①视频节点（`type='video'` 或 `data.url` 命中视频扩展名）的 `data.coverUrl`；②`frameCapture` 抽帧 image 节点（`data.frameCapture.sourceNodeId` 为非空字符串，`data.status==='completed'`）的 `data.url`。两者均命中 `isImageCoverUrl`。生产当前覆盖 0，自动生成留待后续包（见 §12）。
- **第二层（最近成功图片）**：`data.status === 'completed'` 的图片节点，依次检查 `data.url` / `data.coverUrl`，命中 `isImageCoverUrl` 按时间倒序取最新；视频/音频 URL 一律排除，解决「最新视频遮掉更早图片」。
- **第三层（平台默认图兜底）**：无上述产物时，`coverUrl = null`，前端渲染平台默认图——由现有 `CanvasCoverFallback` 墨点纸纹 + 「墨」印章视觉固化的**内联 SVG 墨流底图**（视觉上即一张平台默认封面图），并叠加项目展示标题或首个文本节点首行作为角标，保留项目间区分度；仅消费 L2/L3 令牌（`--lnk-surface-sunken`、`--lnk-fg-muted`、`--lnk-accent-subtle`、`--lnk-overlay-rgb` 等），遵守 `AGENTS.md` 设计体系三条硬约束。⛔ 不新建 `public/brand/*.svg` 外部静态图作为 `<img src>`：外部 SVG 是独立文档，**无法继承宿主 CSS 变量**，会导致主题不随 L2/L3 翻转或必须写死 hex（违反硬约束）；⛔ 不直接铺 `mascot-logo.png`（彩色透明底章鱼，与墨流语言及「不做头像位语言」裁定冲突）。
- `coverUrl` 与 `coverNodeId` 一同返回；`coverNodeId` 仍承担打开项目时的 `focusNode` 深链语义，pinned 在场时指向 pinned 节点。
- 自定义入口两处同构：
  1. 项目卡 `⋯ → 更换封面`（PC / 移动共享 `ProjectCardMenu`）→ 从该项目图片节点列表选择，或「恢复自动」。
  2. 画布节点菜单「设为项目封面」（PC 节点操作条 + 移动端二级「更多」`pin-cover`），仅可渲染图片节点可见。

## 7. 数据与状态变更

| 变更 | 类型 | 兼容性 |
|---|---|---|
| `Session.pinnedCoverNodeId String?` | additive 列 + 手写 SQLite migration（参照 `apps/server/prisma/migrations/20261230220000_character_card_binding_edge/migration.sql`） | 存量行 NULL = 自动封面，零回填、可原样回滚 |
| `CanvasCover` 增加 `pinnedCoverNodeId` | 响应字段 additive | 前端旧版本忽略新字段 |
| `ProjectCard` / `ProjectManagerApi` 增加置顶字段与方法 | 前端类型 additive | 与服务端同 PR 落地 |
| `Session.title` 新建落库值 | 行为变更（纯词表识别，零新列） | 存量哨兵值持续兼容；`displayCanvasTitle` 同步识别系统名 |
| `CanvasCoverFallback` 平台默认图 | 组件内内联 SVG 墨流底图 + 项目名/引文角标（零新增静态资产） | 纯前端组件，零 schema / 零 API 变更；直接消费 L2/L3 令牌，主题随令牌翻转 |

⛔ 不新增 `canvasData` 写点；`canvas-write-governance.test.ts` 白名单保持不变。

## 8. 纯函数与算法（含单测要求）

| 函数 | 单测要求 |
|---|---|
| `formatSystemProjectTitle` | 固定 createdAt 输出确定；同项目跨列表顺序/时间不变；时区口径明确 |
| `isUntitledProjectTitle` / `isAutoGeneratedSlug` | 覆盖空串、新哨兵、旧哨兵、精确匹配 `createdAt` 的系统名、与 `createdAt` 不符的同格式用户改名、含 `test/smoke` 的用户真实名（前者必须 false）、含 `smoke` 的自动 slug（后者 true 但不参与派生门控） |
| `deriveContentTitle` | Story 优先；无 Story 取首条用户消息；清洗换行/markdown/列表前缀；超 24 字截断加 `…`；纯空白/纯表情返回 null |
| `isImageCoverUrl` | `.png/.jpg/.webp/.gif/.svg` 与 `data:image/*`、无扩展名 http(s)/相对路径为 true；音视频扩展名、`data:video/*`、`data:audio/*`、`blob:`、空串为 false；带 query 的 URL 正确判扩展名 |
| `resolveProjectTitle` | 仅 `isUntitledProjectTitle` 为 true 时按 Story → 用户消息 → 时间锚点派生；任何用户真实名（含 `test/smoke/-1234567` 形态）原样返回；不写库 |
| `readCover(canvasData, pinnedCoverNodeId)` | 四层严格顺序：pinned 优先且失效降级 → 视频首帧（`data.coverUrl` / `frameCapture.sourceNodeId`）→ 最近成功图片 → `null`（平台默认图）；各层内部按 `generationStartedAt → createdAt → index` 倒序；最新视频不遮掉更早图片；坏 JSON 降级 `{coverUrl:null,coverNodeId:null}` 不抛错 |

## 9. 文件级改动清单

**shared**
- 新增 `packages/shared/src/canvas/projectCard.ts` + `projectCard.test.ts`

**server**
- `apps/server/prisma/schema.prisma` + 新增 `apps/server/prisma/migrations/<ts>_add_pinned_cover_node_id/migration.sql`
- `apps/server/src/canvas/canvas-cover.ts` + `canvas-cover.test.ts`（升级为按类型分层四层 + pinned）
- `apps/server/src/canvas/canvas.service.ts` + `canvas.service.cover.test.ts` + 新增 `canvas.service.title.test.ts`
- `apps/server/src/canvas/canvas.controller.ts`（新增 `PATCH cover`）
- `apps/server/src/sessions/sessions.service.ts` + `sessions.service.test.ts`（共用标题与封面口径）

**web**
- `apps/web/src/utils/displayCanvasTitle.ts`（复用 shared 判定）+ 对应测试
- `apps/web/src/utils/projectCoverFallback.ts`（复用 shared `isImageCoverUrl`）+ 对应测试
- `apps/web/src/components/workflow/CanvasCoverFallback.vue`（内联 SVG 平台默认图 + 项目名/引文角标；零新增静态资产）
- `apps/web/src/components/canvases/ProjectCardMenu.vue` + `ProjectGrid.vue` + `ProjectList.vue` + `types.ts` + `ProjectGrid.test.ts`
- 新增 `apps/web/src/components/canvases/ProjectCoverPicker.vue`（节点选择弹层）
- `apps/web/src/composables/useProjectWorkspace.ts` + `useProjectManager.ts` + `canvas-api.ts`（`setCover`）
- `apps/web/src/composables/mobileNodeActionPolicy.ts` + 对应测试
- 画布节点操作条与 `CanvasPage.vue` 接线「设为项目封面」

## 10. 测试策略与验收标准（判据 + 变异自检）

> 判据纪律：每条必须打在缺陷真实发生的代码路径，且以「改回缺陷形态 ⇒ 目标判据转红」证明咬得住；`vitest` 只转译不类型检查，提交前必须补 `pnpm -r build`。

| # | 判据 | 落点 | 变异自检 |
|---|---|---|---|
| T-1 | `create()` 不传 title 时落库 `M月D日 HH:mm 新建`，基于 `createdAt` | `canvas.service.title.test.ts` | 改回哨兵 `未命名项目` ⇒ T-1 转红 |
| T-2 | 同一项目 `updatedAt` 变化后 `list` 返回标题不变（无 `项目 N` 漂移编号） | 同上 | 恢复编号逻辑 ⇒ T-2 转红 |
| T-3 | 有 Story 绑定时优先用 `Story.title` | 同上 | 去掉 Story 查询 ⇒ T-3 转红 |
| T-4 | 无 Story 时取首条 `role='user'` 消息清洗后前 24 字 + `…` | `projectCard.test.ts` + `canvas.service.title.test.ts` | 改为取 assistant 消息或不截断 ⇒ T-4 转红 |
| T-5 | 用户真实名（含 `test广告` / `layout-smoke-1792588745` 等自动 slug 形态）永不被派生覆盖；仅精确哨兵与精确匹配自身 `createdAt` 的系统名进入派生 | `canvas.service.title.test.ts` + `projectCard.test.ts` | 把自动 slug 词表接入派生门控或无条件派生 ⇒ T-5 转红 |
| T-6 | `GET /agent/canvas/list`、`/api/sessions` 与属主视图 `GET /api/sessions/:id` 的标题逐字一致 | `sessions.service.test.ts` + `canvas.service.title.test.ts` | 任一入口回退旧口径 ⇒ T-6 转红 |
| T-7 | `create()` 乐观插入标题与 `list` 一致（无「未命名项目」/「项目 N」混排） | `useProjectWorkspace` 测试 + `displayCanvasTitle` 测试 | 前端仍插字面哨兵 ⇒ T-7 转红 |
| C-1 | 视频首帧优先于最近成功图片（即使图片生成时间更晚）；无首帧产物时退到图片，且最新视频/音频不遮掉更早图片 | `canvas-cover.test.ts` | 改回「取最新一条」或把图片层放视频层前 ⇒ C-1 转红 |
| C-2 | 视频首帧来自 `data.coverUrl` 或 `frameCapture.sourceNodeId` 指向该视频的抽帧 image 节点 | `canvas-cover.test.ts` | 只读 `data.url` 或丢掉 `sourceNodeId` 关联 ⇒ C-2 转红 |
| C-3 | `pinnedCoverNodeId` 优先于一切自动层（含视频首帧）；节点删除后降级不裂图 | `canvas-cover.test.ts` | 去掉 pinned 优先或去掉降级 ⇒ C-3 转红 |
| C-4 | 服务端与前端 `isImageCoverUrl` 同口径；`<img @error>` 回退平台默认图 | `projectCard.test.ts` + `projectCoverFallback` 测试 + `ProjectGrid.test.ts` | 前端仍用旧正则 ⇒ C-4 转红 |
| C-5 | 无产物时渲染内联 SVG 平台默认图 + 项目名/引文角标；仅消费 L2/L3 令牌（无外部静态图、无新增 hex/rgba） | `CanvasCoverFallback` 测试 + `design-token.test.ts` | 退回单一「墨」印章或新增 hex / 改为外部 `<img src>` ⇒ C-5 转红 |
| C-6 | 非法/跨用户/跨项目 `coverNodeId` 被 `PATCH cover` 拒绝；两视图与移动端入口同构 | `canvas.service.cover.test.ts` + `ProjectGrid.test.ts` + `mobileNodeActionPolicy.test.ts` | 去掉属主/节点校验或菜单分叉 ⇒ C-6 转红 |
| G-1 | 零新增直接 `canvasData` 写点 | `canvas-write-governance.test.ts` | 增写 `canvasData` ⇒ G-1 转红 |

**本地验证口径**：定向 vitest（`NODE_OPTIONS= ./node_modules/.bin/vitest run <文件>`）→ `pnpm -r build`（server/shared/web 全过类型面）→ `pnpm verify-spec-figures` → 变异自检脚本（finally 恢复原文并回读校验）。

## 11. 风险

1. **标题自定义识别误伤**：系统时间锚点若用宽泛正则识别，用户手填同格式名字会被当成系统名继续派生。缓解：仅在 `title === formatSystemProjectTitle(createdAt)` 精确匹配时视为系统名（与该项目自身 `createdAt` 绑定）。
2. **`list` 批量查询规模**：单次 `sessionId in ids` 查 `Story` 与 user `AgentMessage`，避免 N+1；需给 `AgentMessage` 既有索引 `@@index([sessionId, threadId, createdAt])` 复核查询计划，必要时限定 `role='user'` 取每条 session 最早一条（不用全表排序）。
3. **「打开即改名」的基线漂移**：本规格刻意**不在读路径隐式写 `Session.title`**，避免 `CanvasPage.lastSavedTitle` 与服务端标题不一致；只在用户主动编辑时固化。
4. **P1-C 治理面**：自定义封面若图省事写在 `canvasData.nodes[].data.pinnedCover` 会触发治理守卫与丢更新窗口 ⇒ 必须走 `Session.pinnedCoverNodeId` 列。
5. **视频首帧数据缺位**：526 个项目含 1004 个视频节点但 `coverUrl`/`poster`/`frameCapture` 覆盖为 0 ⇒ 本单第一层在生产上暂不命中，视频项目会落到第二层图片或平台默认图；该现状由后续包补齐，验收判据（C-1/C-2）用构造 fixture 验证代码路径，不以生产命中数冒充已生效。
6. **web 侧环境既有问题**：本机 web 全量因 jsdom `ERR_REQUIRE_ESM` 有 169 文件加载失败（既有环境问题，与改动无关），判回归须用独立基线 worktree 对照或定向用例。

## 12. 后续包 / 路线图

- **P1 · 视频生成成功自动抽首帧 + 存量回填（本优先级的数据生产链路）**：视频生成成功落库后异步抽首帧，写入既有 `video.data.coverUrl`（经 `transactGovernedCanvasOps` 治理通道，⛔ 不在 `GET /agent/canvas/list` 路径做下载/ffprobe/ffmpeg）；失败静默降级，不影响生成主流程；存量 318 个 `completed` 视频可后台批量回填。前置需评估 ffmpeg 运行时可用性与存储成本。
- 上传本地图片作为项目封面（含上传落盘与裁剪）。
- 项目名批量采纳建议名 / 列表批量重命名。

## 13. 配图规范自检

2027-01-01 实测 `pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-01-project-title-and-cover-design.md` ⇒ `1 篇在范围内，0 个错误，0 个警告`（exit 0）；全量 `pnpm verify-spec-figures` ⇒ `552 篇在范围内，0 个错误`（exit 0）。
2027-01-02 按封面分层优先级修订后重跑全量 `pnpm verify-spec-figures` ⇒ `552 篇在范围内，0 个错误`（exit 0）。
