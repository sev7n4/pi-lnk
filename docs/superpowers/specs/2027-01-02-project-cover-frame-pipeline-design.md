# 项目封面首帧生产与本地上传封面设计（2027-01-02）

> 承接 `2027-01-01-project-title-and-cover-design.md` §12 后续包与 `2027-01-02-project-card-naming-and-token-migration-design.md` 上线后的生产现状。
> 目标：补齐「视频首帧」数据生产链路（自动 + 存量回填），并打通本地图片上传作为项目封面的入口。
> **第一原则（AGENTS.md）**：等价物检索 → 接线优先于新建 → 禁造数 / 禁自报。本单三条链路全部复用既有能力，零新增数据表、零新增 `canvasData` 字段。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图均为 Mermaid 内嵌结构图。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 视频首帧数据生产与消费总览 | §4.1 | 验证 P1/P2 共享同一抽帧实现且零列表路径 IO |
| 图 2 | 内嵌 Mermaid | 本地图片上传封面与指针落库链路 | §4.3 | 验证上传落盘、治理写通道与置顶指针的接线次序 |

## 1. 背景与生产现状（只读取证，2027-01-02 20:00）

| 事实 | 观测值 | 结论 |
|---|---|---|
| 生产视频节点 | 867 个含 `canvasData` 会话中 1016 个 video 节点，其中 323 个 `completed`、364 个有 `data.url` | 存量可回填池真实存在 |
| 首帧产物覆盖 | `video.data.coverUrl` = 0，`frameCapture` 抽帧节点 = 0 | `readCover` 第 1 层在生产上完全空转 |
| 视频 URL 形态 | 部分为 `blob:`（不可服务端下载），多数为 `https://platform-outputs.agnes-ai.space/...`（HEAD 200，约 741KB） | 回填须过滤 `blob:` 并复用 `MediaService.resolveDownloadSource` 的 SSRF + 归属校验 |
| 运行时能力 | API 镜像自带 `ffmpeg 5.1.9` / `ffprobe 5.1.9`，`VIDEO_FRAME_CAPTURE_ENABLED=true`，`API_PUBLIC_URL=http://119.29.173.89:8888` | 抽帧与本地上传的前置条件已具备，无需新增依赖或开关 |
| 线上封面口径 | `readCover` 四层优先级：0 置顶指针 → 1 视频首帧（`video.data.coverUrl` / `frameCapture.sourceNodeId` 抽帧 image）→ 2 最近图片 → 3 平台默认图 | 只要产出带 `frameCapture.sourceNodeId` 的 completed 首帧节点，第 1 层立即生效 |

## 2. 第一原则：等价物检索（逐项结论）

| 需求 | 上游等价物 | 结论 |
|---|---|---|
| ffmpeg 抽首帧 + 落盘 + 持久化 | `VideoFrameCaptureService.capture()`（`apps/server/src/agent/video-frame-capture.service.ts`）：`resolveDownloadSource` 归属/SSRF → `ffprobe` → `planFrameCapture({mode:'first'})` → `ffmpeg -frames:v 1` → PNG 尺寸校验 → 用户上传目录 → `persistRemote` → `transactGovernedCanvasOps` 写 `add_node` | ✅ **直接接线**，不重写 IO，不新造服务 |
| 首帧幂等 | `findExistingFrame()` 以 `(sourceNodeId, sourceUrl, atSec)` 为键，预检 + 事务内复检 | ✅ 复用 |
| 首帧被封面消费 | `readCover()` 第 1 层已消费 `frameCapture.sourceNodeId` 抽帧 image 节点 | ✅ 复用 ⇒ **不需再写 `video.data.coverUrl`**（见 §3 裁决） |
| 视频生成成功漏斗 | `AgentCanvasToolsService.waitVideoGeneration()`（agent 路径唯一 `videoOrchestrator.wait` 调用点） | ✅ 在该处补接线，无需跨模块 DI 反转 |
| 本地图片上传落盘 | `UploadService.saveUserFile()`（50MB 上限，返回 `/api/uploads/<userId>/<fileName>`） | ✅ 复用；封面入口额外收紧到 10MB + 图片魔数 |
| 画布节点落库 | `transactGovernedCanvasOps()`（事务读最新 → `applyCanvasActions` → staged 守卫） | ✅ 复用，避开 P1-C 丢更新窗口 |
| 自定义封面指针 | `Session.pinnedCoverNodeId` + `PATCH /agent/canvas/cover` | ✅ 复用，零 schema 变更 |

## 3. 范围与关键裁决

### 3.1 交付范围
1. **P1 · 视频生成成功自动抽首帧**：视频成功终态后异步调用 `capture({ mode:'first' })`，fail-soft，不阻塞生成主流程。
2. **P2 · 存量视频首帧回填**：新增容器内一次性 CLI（Nest 应用上下文），批量扫描并调用**同一个** `capture({ mode:'first' })`，幂等、限速、跳过 `blob:`、逐条留痕。
3. **P3 · 上传本地图片作为项目封面**：`POST /agent/canvas/cover/upload`（multipart）→ 落盘 + 治理写 `add_node` + 置顶指针；`ProjectCoverPicker` 增「上传本地图片」入口。

### 3.2 对原规格 §12 的修订裁决
`2027-01-01-project-title-and-cover-design.md` §12 写「写入既有 `video.data.coverUrl`」。本单**修订为**：由 `capture({ mode:'first' })` 生成带 `data.frameCapture.sourceNodeId` 的 completed 首帧 image 节点，经 `transactGovernedCanvasOps` 落库，并由 `readCover` 第 1 层消费。理由：

1. `readCover` 第 1 层已等价消费该结构（`A4` 判据已锁）；
2. 若再写 `video.data.coverUrl` 属于同一首帧 URL 的双份数据面，增加一次治理写且两份可能漂移；
3. 首帧节点同时是画布上的可见可复用产物，符合「不造数」与「接线优先」。

### 3.3 明确不做
- ⛔ 不在 `GET /agent/canvas/list`、`GET /api/sessions` 路径做下载 / ffprobe / ffmpeg（列表接口只做只读 JSON 解析）。
- ⛔ 不新增数据库列、不新增 `canvasData` 字段、不改 `pinnedCoverNodeId` 语义。
- ⛔ 不为回填新增常驻定时器；回填是一次性显式执行的 CLI 动作。
- ⛔ 上传图片不做裁剪（裁剪属独立编辑能力，留后续包）；只做格式/大小校验。

## 4. 详细设计

### 4.1 P1 与 P2 共享首帧生产链路

见 图 1。视频生成成功与存量回填两条入口最终都收敛到 `VideoFrameCaptureService.capture({ mode:'first' })`，写入首帧 image 节点；列表只读 `readCover` 第 1 层。

```mermaid
flowchart TD
  A["视频生成成功终态"] --> B["waitVideoGeneration 成功分支"]
  C["存量回填 CLI"] --> D["scanCompletedVideos 跳过 blob 与已有首帧"]
  B --> E["VideoFrameCaptureService.capture mode=first"]
  D --> E
  E --> F["resolveDownloadSource 归属与 SSRF"]
  F --> G["ffprobe + planFrameCapture"]
  G --> H["ffmpeg -frames:v 1 + PNG 校验"]
  H --> I["persistRemote + transactGovernedCanvasOps"]
  I --> J["首帧 image 节点 frameCapture.sourceNodeId"]
  J --> K["readCover 第 1 层只读消费"]
```

**图 1 · 视频首帧生产与消费总览**：两条入口共享同一抽帧实现，画布写入只经治理通道，列表接口零 IO。

#### 4.1.1 P1 接线点
`AgentCanvasToolsService.waitVideoGeneration()`：在 `emitGenerationFailure(...)` 之后，当 `result.status === 'completed' && result.url` 时触发 `void this.captureProjectCoverFrame(input).catch(...)`（fail-soft，仅 `logger.warn`，绝不改变 `result`）。

- 注入：`@Optional() private readonly frameCapture?: VideoFrameCaptureService`（构造器可选注入，保持既有单测构造不变）。
- 入参：`{ sessionId: input.sessionId, userId: input.userId, nodeId: input.nodeId, mode: 'first' }`。
- 门控：`isVideoFrameCaptureEnabled()` 已在 `capture()` 内；关闭时直接 `ServiceUnavailableException` 被 catch 吞掉，零副作用。
- 异步形态：不 `await` 在主返回链上，避免 ffmpeg 30s + 下载拖慢生成回合；但单测通过 `await` 被注入的 promise 断言接线。

#### 4.1.2 P2 存量回填 CLI
新增 `apps/server/src/agent/project-cover-backfill.worker.ts` + `project-cover-backfill.worker.module.ts`（参照 `video-timeline.worker.ts` 的 `NestFactory.createApplicationContext` 模式）：

- `ProjectCoverBackfillModule` 仅 `imports: [AssetsModule]`（`AssetsModule → MediaModule → PrismaModule`），`providers: [VideoFrameCaptureService, ProjectCoverBackfillService]`，无控制器、无定时器。
- `ProjectCoverBackfillService.scanOnce({ limit, dryRun })`：读 `Session.canvasData`，筛选 `type==='video' && data.status==='completed' && data.url` 且 `!data.coverUrl` 且画布中无匹配 `frameCapture.sourceNodeId` 的节点；排除 `blob:` 与音视频扩展名之外的 URL。
- 每条调用 `capture({ sessionId, userId: row.userId, nodeId, mode:'first' })`，串行 + 单条 try/catch（fail-soft），输出 `{ total, attempted, succeeded, deduped, failed, skipped }` JSON 汇总。
- 在 `apps/server/package.json` 注册 `backfill:project-cover-frames` 脚本；部署后在容器内执行（**执行本身涉及生产画布写，需单独授权**）。

### 4.2 治理约束（P1-C）
- 首帧写入与上传封面写入一律经 `transactGovernedCanvasOps(..., { onStaged: 'conflict' })`（用户交互类）或 `'skip'`（后台回填类），⛔ 禁止事务外 read-modify-write 整份 `canvasData`。
- `canvas-write-governance.test.ts` 白名单零新增写点（复用 `video-frame-capture.service.ts` 与新增的上传封面服务，后者登记合规理由）。

### 4.3 P3 本地图片上传封面

见 图 2。上传落盘复用 `UploadService`，节点落库复用治理通道，置顶指针复用既有 `CanvasService.setCover`。

```mermaid
flowchart TD
  A["ProjectCoverPicker 上传按钮"] --> B["POST /agent/canvas/cover/upload"]
  B --> C["AuthGuard + 10MB + 图片魔数校验"]
  C --> D["UploadService.saveUserFile"]
  D --> E["transactGovernedCanvasOps add_node image"]
  E --> F["CanvasService.setCover 置顶指针"]
  F --> G["emit pick nodeId 刷新列表"]
  G --> H["readCover 第 0 层返回上传图"]
```

**图 2 · 本地图片上传封面链路**：上传文件先成为画布图片节点，再置顶为项目封面，零 schema 变更。

#### 4.3.1 服务端
- `CanvasController` 新增 `@Post('cover/upload') @UseGuards(AuthGuard) @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } }))`，Body 带 `id`（画布 id）。
- `CanvasService.uploadCover(id, userId, file)`：
  1. `assertSessionOwned(id, userId)`（复用既有属主校验，防跨账号写）；
  2. 校验 MIME ∈ `{image/png,image/jpeg,image/webp,image/gif}` 且文件头魔数匹配（防把 `.mp4`/HTML 伪装成图片）；
  3. `uploadService.saveUserFile(userId, file.buffer, file.originalname, file.mimetype)` 返回 `url`；
  4. `transactGovernedCanvasOps(prisma, id, () => ({ ops:[{ type:'add_node', payload:{ id: coverNodeId, nodeType:'image', position:{x:960,y:220}, data:{ url, title:'上传的项目封面', status:'completed', coverUpload:true }}}] }), { onStaged:'conflict' })`；
  5. `await this.setCover(id, userId, coverNodeId)`（置顶指针）；
  6. 返回 `{ coverUrl: url, coverNodeId, pinnedCoverNodeId: coverNodeId }`。
- `CanvasModule` 导入 `UploadModule` 以注入 `UploadService`。

#### 4.3.2 前端
- `canvasApi.uploadCover(id, file)`：`POST /agent/canvas/cover/upload`（FormData：`id` + `file`）。
- `ProjectCoverPicker.vue`：新增「上传本地图片」按钮与隐藏 `<input type="file" accept="image/png,image/jpeg,image/webp,image/gif">`；选中后调 `canvasApi.uploadCover`，成功后 `$emit('pick', coverNodeId)`（由 `useProjectManager.applyCover` 刷新列表并关闭弹层）；失败显示内联错误文案，不留半状态。
- 设计令牌：新按钮复用 `.cover-action` 既有类，不新增裸 hex/rgba/非 4px 间距。

## 5. 可测判据（TDD 先红后绿）

| 编号 | 判据 | 变异自检（改回缺陷形态 ⇒ 必红） |
|---|---|---|
| F-1 | `waitVideoGeneration` 在 `status==='completed' && url` 时以 `mode:'first'` 调 `frameCapture.capture`，且入参 `sessionId/userId/nodeId` 逐字段一致 | 删该调用 ⇒ 判据红 |
| F-2 | `status!=='completed'` 或无 `url` 时 `capture` 零调用；`capture` 抛错时 `waitVideoGeneration` 仍返回成功且不抛 | 去掉 try/catch 或放宽状态门 ⇒ 判据红 |
| F-3 | `capture` 仍经 `transactGovernedCanvasOps` 写首帧节点，且 `readCover` 第 1 层命中该节点 | 删 `frameCapture.sourceNodeId` ⇒ 判据红 |
| B-1 | `scanCompletedVideos` 只选 `completed` + 有 `url` + 无 `coverUrl` + 无匹配 `frameCapture` 的视频节点 | 去掉 `completed` 过滤 ⇒ 判据红 |
| B-2 | `blob:` / 非 http(s) URL 被排除；`dryRun` 模式零 `capture` 调用 | 去掉 `blob:` 过滤或让 dryRun 调用 capture ⇒ 判据红 |
| B-3 | 单条 `capture` 失败不中断批次，汇总计数正确（fail-soft） | 把 try/catch 移到循环外 ⇒ 判据红 |
| B-4 | `ProjectCoverBackfillModule` 的真实 Nest 应用上下文可解析 `ProjectCoverBackfillService` 与 `VideoFrameCaptureService`（与 `VideoTimelineWorkerModule` 同构，直接 provide `MediaService`/`PersistRemoteService`，不导入带 controller 的 `MediaModule`/`AssetsModule`） | 去掉 `MediaService` 或 `PersistRemoteService` provider ⇒ 判据红 |
| U-1 | `uploadCover` 校验属主 + MIME + 魔数，非法输入 400/404 且零落盘、零画布写 | 去掉魔数校验 ⇒ 判据红 |
| U-2 | 合法图片经 `UploadService.saveUserFile` → `transactGovernedCanvasOps` `add_node` → `setCover` 置顶，返回 `coverNodeId` 且 `readCover` 第 0 层命中 | 去掉 `setCover` ⇒ 判据红 |
| U-3 | `ProjectCoverPicker` 有上传入口并调用 `canvasApi.uploadCover`，成功后 `emit('pick', coverNodeId)` | 删按钮或改 emit 参数 ⇒ 判据红 |
| G-1 | 治理守卫 `canvas-write-governance.test.ts` 全绿；列表接口零 ffmpeg 调用 | 新增事务外写点 ⇒ 判据红 |

## 6. 风险与降级

1. **ffmpeg 超时 / 视频外链过期**：单条 30s 超时 + fail-soft；自动抽帧失败不影响生成结果，回填汇总计入 `failed`，可重跑（幂等键保底）。
2. **存储成本**：首帧 PNG ≤ 10MB（实际 320×180 级别约数十 KB），经 `persistRemote` 走既有用户资产通道；回填按 `--limit` 分批，避免一次性打满磁盘。
3. **首帧节点进入画布**：用户生成视频后画布会多一枚「首帧」image 节点（`capture()` 既有行为），属可复用产物；如用户删除该节点，自动封面降级到第 2 层图片或平台默认图，不产生死链。
4. **上传图片作为节点**：上传图进入画布图片节点，因此会出现在「更换封面」选项列表中；`pinnedCoverNodeId` 失效时自动降级，不裂图。
5. **并发与 staged**：`onStaged` 守卫保证不覆盖用户暂存区；并发重复抽帧由 `findExistingFrame` 事务内复检去重。

## 7. 部署与验收（需单独授权）

- 改动命中 `apps/server`、`apps/web`、`packages/**` ⇒ 触发 `deploy.yml`；不命中 `services/pi-runtime/src/` ⇒ 无需 runtime 部署。
- 部署后只读验收：镜像 sha、dist 含新接线、`PATCH /agent/canvas/cover/upload` 端点鉴权、Web chunk 含上传入口。
- 容器内真实 dist 行为断言：F-1/F-2/U-1/U-2 用例对应生产实现。
- 存量回填执行属**生产写操作**，须单独授权后按 `--limit` 分批执行并留汇总日志；不在部署时自动触发。

## 8. 后续包（本次不做）
- 上传封面图片裁剪 / 压缩；
- 视频尾帧、指定时刻帧作为封面；
- 封面图 CDN 化与多尺寸派生。
