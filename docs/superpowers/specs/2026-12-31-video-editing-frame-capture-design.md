# 视频剪辑能力规划与帧截取（首帧 / 尾帧 / 当前帧）设计规格

状态：已评审并实施（2026-12-31）；用户已授权提交-开PR-合并部署-上线取证-复测验证。§15 回填实施期裁决与 F0 spike 一手证据。  
日期：2026-12-31  
上游规格（已闭环，本规格不推翻）：

- [`2026-11-25-video-timeline-editor-design.md`](./2026-11-25-video-timeline-editor-design.md)（P0：Editly + FFmpeg 渲染内核、两节点模型、3 个 agent 工具）
- [`2026-11-27-video-timeline-editor-p1-interaction-design.md`](./2026-11-27-video-timeline-editor-p1-interaction-design.md)（P1：就地浮层、`split`、双通道同构）
- [`2026-11-27-video-timeline-editor-p2-capcut-parity-design.md`](./2026-11-27-video-timeline-editor-p2-capcut-parity-design.md)（P2：贯穿播放头、音频波形、移动全屏壳）
- [`2026-12-09-video-export-runtime-capability-design.md`](./2026-12-09-video-export-runtime-capability-design.md)（导出按钮运行时能力位，消除构建期漂移）  
  范围：`packages/shared`、`apps/server`、`apps/web`、`services/pi-runtime`、`skills/`、`deploy/` 与测试门禁。  
  分支约定：实现走 feature 分支 + TDD + 变异自检 + PR + squash merge；合并 / 部署 / 生产取证需单独授权。

---

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**以 `assets/` 下的 SVG 附件承载（相对路径引用）。本规格不含视觉稿（交互布局沿用 `VideoTimelineCard.vue` 现有工作台，不新增空间关系）。

| 编号  | 形式         | 内容                         | 位置   | 用途                 |
| --- | ---------- | -------------------------- | ---- | ------------------ |
| 图 1 | 内嵌 Mermaid | 帧资产与既有时间线渲染链路的分层关系         | §5.1 | 评审「接线而非新建」的结构依据    |
| 图 2 | 内嵌 Mermaid | 首帧 / 尾帧 / 当前帧 / 指定时刻的解析决策树 | §6.2 | 判据与单测 golden 的分支清单 |
| 图 3 | 内嵌 Mermaid | 服务端确定性抽帧 → 落库 → 画布写回链路     | §7.2 | 安全 / 治理 / 零付费判据的落点 |

---

## 1. 目标（3 条，可验收）

1. **帧资产能力**：用户与 agent 都能从任意自有视频节点，按「首帧 / 尾帧 / 当前帧 / 指定时刻」确定性抽取一帧，落为画布 `image` 节点与用户资产，可用于封面、图生视频首尾帧参考、时间线图片素材；零付费、跨端一致、可归属校验。
2. **帧级剪辑补齐**：在既有时间线工作台补齐帧级播放头步进、精确时间码定位、「裁到播放头」与「设为入点 / 出点」等交互，全部表达为既有 `TimelineOp`，不新建第二套编辑语义。
3. **能力诚实**：所有可点按钮必须有真实内核兑现路径；能力未就绪时禁用并给出具体原因；明确登记「不抄清单」，杜绝死按钮。

---

## 2. 范围（含明确不做）

### 2.1 本规格交付范围

| 层       | 交付内容                                                                      |
| ------- | ------------------------------------------------------------------------- |
| L0 帧资产  | 服务端 FFmpeg 精确单帧抽取；首帧 / 尾帧 / 当前帧 / 指定时刻；幂等复用；落 `image` 节点 + 用户资产 + 连线      |
| L0 入口   | 工作台图标化工具栏 + 普通视频节点查看器 + agent 工具 `video_frame_capture`（双通道同一 service）     |
| L1 帧级精修 | ←/→ 逐帧步进、时间码精确输入、裁到播放头（单 `trim`）、设为入点/出点（`trim` 帧对齐）、撤销/重做沿用既有会话栈 |
| L2 资产衔接 | 帧节点写入 `frameCapture` 溯源元数据；为后续「图生视频首/尾帧参考」提供结构化候选（**本包不自动改写权威**）          |

### 2.2 明确不做（首期）

- 不做浏览器 `canvas.toBlob` 上传作为**帧产物来源**（浏览器仅用于预览与发送时刻，见 §4.2）。
- 不做批量抽帧 / 连续缩略图条（P2，需并发与缓存预算评估）。
- 不做转场、字幕 / 文字动画、贴纸、画中画、特效、滤镜、调色、关键帧动画、曲线变速、降噪、音频闪避、AI 踩点 / 分离、多轨视频叠加 —— 与 P2 §5.7「不抄清单」一致，Editly 0.14.2 无兑现路径。
- 不自动把截出的帧提升为 `authority.firstFrame / lastFrame`（避免把用户操作当成模型自报权威，第一原则③）。
- 不新增节点类型、不新建 GenerationRecord 状态机、不新建媒体存储通道、不新增 npm 依赖。

---

## 3. 与既有规格的关系 + 现状事实基座

本规格**承接** P0/P1/P2 与 2026-12-09 运行时能力位规格，不修订其已定语义；唯一新增的是「帧资产」这一此前缺失的分支，以及帧级交互补齐。

### 3.1 回代码核实的既有事实（F1–F14）

| #   | 事实                                                                                                                                 | 代码锚点                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| F1  | 时间线已有 11 个 `TimelineOp`，双通道共用同一 `applyTimelineOps` 纯函数                                                                             | `packages/shared/src/canvas/videoTimeline.ts:52-309`                                                                          |
| F2  | 编译内核 = Editly 0.14.2，禁用默认转场；`fps` 固定 25                                                                                            | `packages/shared/src/canvas/videoTimeline.ts:373-446`                                                                         |
| F3  | 渲染 worker 用 `ffprobe` 实测成片时长；并发受任务队列控制                                                                                             | `apps/server/src/agent/video-timeline.worker.ts:46-70,95-196`                                                                 |
| F4  | **API 镜像已装 `ffmpeg`（含 `ffprobe`）**，路径 `/opt/editly` 隔离安装 editly；抽帧无需 vt-worker / xvfb / editly                                     | `deploy/docker/Dockerfile.api`（`apt-get install ... ffmpeg`）                                                                  |
| F5  | 前端工作台已于 2026-12-24 收敛为**单一组件、PC/移动共用**，`compact` 仅切 CSS 尺寸令牌，不增删 DOM                                                               | `apps/web/src/components/canvas/VideoTimelineCard.vue:21-31`                                                                  |
| F6  | 工作台预览窗已有真实 `<video data-vt-preview-video>`、`playheadSec`、`previewStartOffset` 与 `previewBadge`（「片段预览 · 非合成」 / 「成片预览」）              | `apps/web/src/components/canvas/VideoTimelineCard.vue:128-160,模板`                                                             |
| F7  | 工具栏已图标化，每个按钮有 `data-vt-*` 锚点与具体 `title` 禁用原因；`@pointerdown.stop` + `nodrag` 防误触                                                    | `apps/web/src/components/canvas/VideoTimelineCard.vue` 模板 `.vt-toolbar`                                                       |
| F8  | 画布写唯一合法通道 = `transactGovernedCanvasOps`，新增写者须在 `canvas-write-governance.test.ts` 白名单登记                                             | `apps/server/src/sessions/canvas-op-write.ts`、`AGENTS.md` 变更影响面矩阵                                                             |
| F9  | 素材归属与 SSRF 校验复用 `MediaService.resolveDownloadSource()`；落库复用 `PersistRemoteService.persistRemote({kind:'image'})`                   | `apps/server/src/media/media.service.ts:32-79`、`apps/server/src/assets/persist-remote.service.ts:29-72`                       |
| F10 | 已有运行时能力端点 `/api/agent/capabilities/list` + `useCapabilities()`，前端禁用态按能力位 fail-closed                                               | `apps/server/src/agent/agent.service.ts`、`apps/web/src/composables/useCapabilities.ts`、2026-12-09 规格 §5                       |
| F11 | agent 侧已有 3 个常驻工具（`video_timeline_create/edit/render`），tier 分别 `write_light`/`write_light`/`gen`；内部端点统一 `{code:0,message,data}` 包络 | `services/pi-runtime/src/tools/video-timeline.ts`、`apps/server/src/agent/video-timeline.controller.ts:38-66`                  |
| F12 | 已存在浏览器侧「当前帧」取图：`NodeViewerView.vue::captureBaseImage()` 对 `<video>` `pause()` + `drawImage` + `toBlob`，用于圈选标注底图；跨域污染即诚实降级          | `apps/web/src/components/agent/presentation/NodeViewerView.vue`（`captureBaseImage` / `onCapsuleAnchor`）                       |
| F13 | 已存在 `lastFrameUrl` 字段与 `AUTHORITY_DIMENSIONS=['face','firstFrame','lastFrame','scene','prop']`                                     | `packages/agent/src/tools/video-provider.ts`、`packages/shared/src/canvas/assetContract.ts`                                    |
| F14 | 上传与同源媒体代理已存在（`/api/uploads/<userId>/<file>`、`resolveMediaUrl`、`sameOriginApiMediaUrl`）                                             | `apps/web/src/composables/useMediaUpload.ts`、`apps/web/src/services/media-url.ts`、`apps/server/src/media/media.controller.ts` |

### 3.2 关键等价物辨析（防「看起来已实现」误判）

| 近似物                                                               | 为什么**不是**帧截取能力                                                                                                                   | 本规格如何处置                                                                |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `lastFrameUrl`（F13）                                               | 它是**上游视频生成模型返回的尾帧 URL**（如智谱 provider），仅当模型给出时存在；`zhipu-video-provider.test.ts` 明确「不冒充 lastFrameUrl」；`build-media-info.ts` 只拿它补宽高 | ❌ 不复用为尾帧截取；本规格从**已有视频文件**本地抽帧，零付费、与模型无关                                |
| `captureBaseImage()`（F12）                                         | 只服务标注底图：结果不落库、不成节点、无归属校验，跨域无 CORS 时直接降级为纯文字                                                                                      | ⚠️ 仅复用其「先 `pause()` 再取帧」的交互教训；**不作为权威产物来源**                            |
| `coverUrl` / `thumbnail`（`canvas-cover.ts`、`material.service.ts`） | 是节点/会话/作品封面指针，多为生成时快照或上游 URL，并非按用户指定时刻从视频确定性抽取                                                                                   | ❌ 不混用；帧产物一律走 `frameCapture` 溯源                                         |
| `VIDEO_TIMELINE_RENDER_ENABLED`                                   | 控制的是十余分钟的重渲染（Editly + xvfb + 并发槽），而抽帧是 1 次 `ffmpeg -frames:v 1` 读操作，API 镜像已具备                                                    | ✅ **独立能力位** `videoFrameCaptureEnabled`；render 关时截帧仍可用，避免把轻量能力绑死在重能力开关上 |

---

## 4. 第一原则：吃满上游、不重复造轮子

**声明**：任何新增判据 / 工具 / 数据字段 / 引擎，立项前必须过三判据——① 等价物检索；② 接线优先于新建，判据锚到既有结构化数据面；③ 禁造数 / 禁自报。

### 4.1 开源等价物检索结论表

| 候选                          | 一手事实                                                              | 结论         | 本方案如何接线                            |
| --------------------------- | ----------------------------------------------------------------- | ---------- | ---------------------------------- |
| `ffmpeg` / `ffprobe` 5.1.9  | 已在 `Dockerfile.api` 安装；spike 实测可用；`-ss` + `-frames:v 1` 可精确单帧 PNG | ✅ **直接采用** | 只封装一条受约束的命令与端口注入，不引入剪辑库            |
| `mifi/editly@0.14.2`        | P0 已采纳为合成内核，无「导出单帧」API                                            | ⚠️ 不用于抽帧   | 帧抽取走 ffmpeg；时间线编辑仍编译为 Editly spec  |
| `ffmpeg.wasm` / `WebCodecs` | 需把媒体下载到浏览器，重复归属校验且 CORS 污染风险高                                     | ❌ 不采用      | 浏览器只传 `atSec`，不做客户端编码              |
| `video.js` / `plyr` 等播放器    | 与既有 `<video>` + `openMediaPreview` 预览壳重复                          | ❌ 不采用      | 复用 F6 预览窗与 `sameOriginApiMediaUrl` |

**检索结论**：零新增开源依赖。

### 4.2 本项目等价物检索结论表

| 需求        | 仓库等价物                                                                                               | 结论        | 本方案如何接线                                                                      |
| --------- | --------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| 帧时刻口径     | `clipDurationSec` / `visualDurationSec` / *`validateTimeline`*（F1）                                  | ✅ 单一真相源   | 帧时刻解析纯函数直接消费这些函数，不另算总长                                                       |
| 素材下载与归属   | `MediaService.resolveDownloadSource()` + `openDownloadStream()`（F9）                                 | ✅ 直接复用    | 抽帧前先过归属 + SSRF，临时目录按 job id 隔离并清理                                            |
| 产物落库      | `PersistRemoteService.persistRemote({kind:'image'})`（F9）                                            | ✅ 直接复用    | 产出 `/api/uploads/<userId>/vf_<uuid>.png` 并登记用户资产                             |
| 画布写入      | `transactGovernedCanvasOps`（F8）                                                                     | ✅ 唯一合法写通道 | 一次事务内 `add_node(image)` + `add_edge(source→frame)`；登记白名单合规理由                 |
| 能力下发与禁用提示 | `/api/agent/capabilities/list` + `useCapabilities()`（F10）                                           | ✅ 直接复用    | 新增布尔字段 `videoFrameCaptureEnabled`，fail-closed                                |
| 预览与播放头    | `VideoTimelineCard.vue` 的 `playheadSec` / `previewStartOffset` / `previewBadge`（F6）                 | ✅ 直接复用    | 「当前帧」的 `atSec` 由既有播放头与片段区间推导，不新增播放状态                                         |
| 工具注册与发现   | `services/pi-runtime/src/tools/{registry,tiering}.ts`、`skills/video-timeline-editing/SKILL.md`（F11） | ✅ 直接复用    | 新增 `video_frame_capture` 进常驻 `write_light` 集，skill 正文按名点名                    |
| 协议包络      | `envelope()`（F11）                                                                                   | ✅ 直接复用    | agent internal 端点用 `{code:0,message,data}`；浏览器端点不包络，与现有双通道一致                 |
| 帧溯源元数据    | `packages/shared/src/canvas/assetContract.ts` 的 `AUTHORITY_DIMENSIONS`（F13）                         | ⚠️ 仅对齐术语  | `frameCapture.mode` 用 `first/last` 与 `firstFrame/lastFrame` 语义对齐，但**本包不改权威** |

### 4.3 禁造数 / 禁自报约束

- 抽帧输入 `url` 必须由**服务端按 `nodeId` 从画布解析**，不接受模型或前端传入裸 URL。
- 帧率与时长优先取服务端 `ffprobe` 实测；不可得时用 1/25 s 兜底并**显式标 `frameRateEstimated:true`**，禁止把兜底值冒充实测（延续 P0 `durationEstimated` 纪律）。
- 播放头未落在真实视频片段上时，返回 `playhead_not_on_video`，**禁止用最近片段或占位图顶替**。
- 截帧成功必须有服务端事实：PNG/JPEG 文件头校验 + 实测宽高 > 0 + 资产落库返回 `persistedUrl` + 画布回读存在该 `image` 节点；前端 `toBlob` 的成功回调不作为产物判据。
- 按钮未接线时禁用并给出具体原因，不画假控件。

---

## 5. 架构与能力分层

### 5.1 帧资产链路与既有渲染链路的关系

图 1 说明帧资产是**与渲染并列的旁路分支**：素材节点既可被时间线编译成成片，也可直接被确定性抽帧成 `image` 节点，再回流为时间线图片素材或创作参考，不改动既有 `data.timeline` 与确认门语义。

```mermaid
flowchart LR
  A["画布素材节点 video/image/audio"] --> B["时间线草稿 data.timeline"]
  B --> C["显式确认渲染"]
  C --> D["成片 video 节点"]
  A --> E["帧时刻解析 shared 纯函数"]
  B --> E
  D --> E
  E --> F["服务端 FFmpeg 精确抽帧"]
  F --> G["PersistRemoteService 落库"]
  G --> H["image 节点 + frameCapture"]
  H --> I["时间线图片片段 / 首尾帧参考候选"]
```

**图 1 · 帧资产旁路与原时间线渲染链路的分层关系，用于评审「接线而非新建」边界**

三条不变量：

1. **帧抽取 ≠ 生成**：不创建 `GenerationRecord`、不触发积分扣减、不进 `GATED_TOOLS`；它是读操作 + 资产沉淀。
2. **帧抽取 ≠ 时间线编辑**：截帧不修改 `data.timeline`；用户想把它放进时间线，需显式走 `add_visual`（手工或 agent）。
3. **双通道同构**：Web 按钮与 agent 工具产生完全相同的 `frameCapture` 契约，走同一 service 与同一写通道。

### 5.2 产品能力全景矩阵（完善剪辑能力的边界）

| 能力                                | 现状          | 本规格Position  | 兑现路径                                |
| --------------------------------- | ----------- | ------------ | ----------------------------------- |
| 拼接 / 排序 / 裁剪 / 分割 / 复制 / 删除       | ✅ P0–P2 已上线 | 保持           | 既有 `TimelineOp`                     |
| 双音轨 / 波形 / 音量 / 静音 / 音频分割         | ✅ P2 已上线    | 保持           | 既有 `TimelineOp` + `useNodeWaveform` |
| 贯穿播放头 / 缩放 / 横滑 / 吸附              | ✅ P2 已上线    | 保持           | `useTimelineAxis` + 共享原子组件          |
| 撤销 / 重做 / 保存≠渲染 / 确认门             | ✅ P1–P2 已上线 | 保持           | `EditSession` + `request_render`    |
| 替换源素材（零付费）                        | ✅ G-1b 已上线  | 保持           | `replace_source`                    |
| **首帧 / 尾帧 / 当前帧 / 指定时刻截取**        | ❌ 缺口        | **P0 主交付**   | 服务端 FFmpeg + `image` 节点             |
| **逐帧步进、时间码精确定位**                  | ❌ 仅粗粒度拖动    | **P0 主交付**   | 纯前端 UI，改 `playheadSec`              |
| **裁到播放头 / 设为入点出点**                | ⚠️ 需手工两步组合  | **P0 交付**    | 单 `trim`（见 §15 实施裁决） / `trim` |
| 片段连续缩略图条                          | ❌ 仅色块/首帧占位  | P2（成本评估后）    | 批量抽帧 + 幂等缓存                         |
| 帧资产一键标为 `firstFrame/lastFrame` 权威 | ❌ 未接线       | P2（需用户显式确认）  | 对齐 `assetContract.ts`，禁自动提升         |
| 转场 / 字幕 / 特效 / 滤镜 / 变速 / 画中画      | ❌ 内核不支持     | **不做（不抄清单）** | 无兑现路径 ⇒ 不提供按钮                       |

---

## 6. 帧截取核心规格


### 6.1 用户场景与入口

| 场景         | 用户说法             | 入口                                  | 期望产物                           |
| ---------- | ---------------- | ----------------------------------- | ------------------------------ |
| 拿首帧做图生视频起点 | 「把这段视频第一帧截出来当参考」 | 视频节点 / 选中片段 / agent                 | `image` 节点 `<标题> · 首帧`         |
| 拿尾帧做续镜头    | 「截最后一帧，接着往下生成」   | 同上                                  | `image` 节点 `<标题> · 尾帧`         |
| 定格当前画面     | 「就停在这一帧，截下来」     | 工作台预览窗「截当前帧」                        | `image` 节点 `<标题> · 00:03.20 帧` |
| 精确时刻取帧     | 「取第 2.5 秒那一帧」    | agent `video_frame_capture` / 时间码输入 | 同上                             |

**「当前帧」的双语义必须拆清（产品关键裁决）**：

- 时间线工作台存在两种预览（F6）：`成片预览`（播 `finalVideoUrl`）与 `片段预览 · 非合成`（按播放头切当前片段源视频）。
- 因此「当前帧」有两个可能来源：**成片播放头时刻** `playheadSec`（需先解析其落在哪个视觉片段，再换算到该片段源时刻）；**选中片段的源时刻** `sourceInSec + (playheadSec - clipStart)`。
- **裁决**：Web 工作台以「**预览窗此刻画面**」为所见即所得权威 —— 即播放头所在视觉片段的源时刻；若用户选中的片段与播放头所在片段不一致，按钮 `title` 明确提示「播放头不在选中片段内，先定位播放头」，禁用而不静默截错片段。选中片段独立菜单里的「首帧 / 尾帧」按该片段的 `sourceInSec / sourceOutSec` 计算，与播放头无关。
- 成片节点（有 `data.url`）上截当前帧，直接按 `video.currentTime`（暂停后取值，F12 教训）作为源时刻。

### 6.2 帧时刻解析纯函数契约

新增 `packages/shared/src/canvas/videoFrameCapture.ts`（纯函数，可 golden 单测，不碰 IO）：

```ts
export type FrameCaptureMode = 'first' | 'last' | 'current' | 'at'
export type FrameCaptureScope = 'source' | 'timeline'

export interface FrameCaptureInput {
  mode: FrameCaptureMode
  scope?: FrameCaptureScope          // 缺省 'source'
  sourceDurationSec: number          // ffprobe 实测源时长；> 0
  sourceFps?: number                 // ffprobe 实测 r_frame_rate；缺省 25 且标记 estimated
  atSec?: number                     // mode='at' 必填，绝对源时刻
  clip?: {
    sourceInSec: number
    sourceOutSec: number
    timelineStartSec: number
    type: 'video' | 'image'
  }
  playheadSec?: number               // mode='current' 必填
  visualClips?: Array<{              // scope='timeline' 时必填，用于解析播放头命中片段
    nodeId: string
    type: 'video' | 'image'
    sourceInSec: number
    sourceOutSec: number
    timelineStartSec: number
    timelineEndSec: number
  }>
}

export type FrameCapturePlan =
  | { ok: true; atSec: number; frameIndex: number; frameDurationSec: number; frameRateEstimated: boolean }
  | { ok: false; error: 'invalid_source_duration' | 'playhead_not_on_video' | 'clip_out_of_range' | 'invalid_at_sec' | 'missing_playhead' }
```

图 2 给出四种模式与两种 scope 的完整分支；这是单测 golden 与判据 AC1 的分支清单，任何未登记的分支视为规格缺口。

```mermaid
flowchart TD
  A["请求 mode 与 scope"] --> B{"mode?"}
  B -->|first| C["入点 sourceIn 或 0"]
  B -->|last| D["出点减一帧时长"]
  B -->|at| E["校验绝对源时刻"]
  B -->|current| F{"scope?"}
  F -->|source| G["sourceIn 加播放头偏移"]
  F -->|timeline| H["定位播放头所在视觉片段"]
  H --> I{"命中视频片段?"}
  I -->|否| J["playhead_not_on_video"]
  I -->|是| G
  C --> K["clamp 并量化到帧"]
  D --> K
  E --> K
  G --> K
```

**图 2 · 四种抽帧模式与两种时间坐标系的解析决策树，用于单测 golden 与错误码验收**

解析规则（写死为纯函数，禁止调用方各算一份）：

1. `frameDurationSec = 1 / (sourceFps ?? 25)`；`sourceFps` 缺失或非法 ⇒ `frameRateEstimated = true`。
2. **首帧**：`atSec = clip ? clip.sourceInSec : 0`。
3. **尾帧**：`out = min(clip?.sourceOutSec ?? sourceDurationSec, sourceDurationSec)`；`atSec = max(in, out - frameDurationSec)`。⛔ **不用 `out` 直接 seek** —— 视频容器末帧的 `duration` 处 seek 常返回空帧（spike 必验）。
4. **当前帧 / `scope='source'`**：`atSec = clip.sourceInSec + (playheadSec - clip.timelineStartSec)`，必须落在 `[clip.sourceInSec, clip.sourceOutSec - frameDurationSec]`，否则 `clip_out_of_range`。
5. **当前帧 / `scope='timeline'`**：在 `visualClips` 中找 `timelineStartSec <= playheadSec < timelineEndSec` 的片段；未命中、命中 `image` 或越界 ⇒ `playhead_not_on_video`；命中后转规则 4 换算源时刻。
6. `mode='at'`：`atSec` 必须有限且落在 `[in, out - frameDurationSec]`；否则 `invalid_at_sec`。
7. **帧量化**：`frameIndex = Math.floor(atSec / frameDurationSec)`，`quantizedAt = frameIndex * frameDurationSec`；该值作为幂等键的一部分。
8. `image` 节点不支持抽帧（本身即静态图，直接复制即可），工具层返回 `unsupported_source_type:image`，避免假装抽帧。

### 6.3 服务端确定性抽帧链路

图 3 说明一次抽帧从入口到画布回读的全链路；每一步都锚到 F8–F11 的既有等价物，唯一新增的是「受约束的 ffmpeg 单帧命令」与 `frameCapture` 元数据。

```mermaid
flowchart TD
  A["Web 或 agent 入口"] --> B["同一 Nest service"]
  B --> C["ownedSession 与 resolveDownloadSource"]
  C --> D["ffprobe 实测 fps 与时长"]
  D --> E["ffmpeg 精确单帧"]
  E --> F["校验 PNG 头与尺寸"]
  F --> G["persistRemote kind=image"]
  G --> H["transactGovernedCanvasOps"]
  H --> I["add_node image 与 add_edge"]
```

**图 3 · 服务端确定性抽帧、资产落库与治理写回链路，用于安全与零付费判据落点**

契约细节：

- **端点**：
  - 浏览器 `POST /api/video-timeline/capture-frame`（`AuthGuard`，body `{ sessionId, nodeId, mode, atSec?, scope?, clipNodeId?, playheadSec? }`）；
  - agent internal `POST /api/agent/internal/video-timeline/capture-frame`（`AgentInternalGuard`，多 `userId`，统一 `{code:0,message,data}` 包络）；
  - 两者共用 `VideoFrameCaptureService.capture()`，差异仅在鉴权与 `userId` 来源（对齐 F11）。
- **源解析**：`nodeId` 必须是当前 session 画布上 `type==='video'` 且 `data.url` 非空的节点；由 `MediaService.resolveDownloadSource(userId, url, undefined, sessionId)` 下载到按 job id 隔离的临时目录；跨账号 403、SSRF 拒绝、超时 180s 沿用 F9 既有口径。
- **实测**：先 `ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate,width,height -show_entries format=duration -of json` 取得真实 fps / 时长；失败则整单失败，不猜测帧率（若仅 fps 缺失，允许 25 兜底并标 `frameRateEstimated:true`）。
- **抽帧命令**（P0 spike 固化参数后写死）：精确语义优先用「输入后 seek」`ffmpeg -v error -i <local> -ss <quantizedAt> -frames:v 1 -y <out>.png`；若 spike 证明长视频性能不可接受，允许「前置近似 seek + 后置精确 seek」组合，但 golden 必须对同一 fixture 产出逐像素一致的帧。限制：`timeout 30_000ms`、输出 ≤ 10MB、文件头用 `parsePngDimensions`（F9 家族）验真。
- **产物落库**：落到 uploads 根 `/api/uploads/<userId>/vf_<uuid>.png`，经 `PersistRemoteService.persistRemote({ userId, url, kind:'image', label, sessionId, sourceNodeId })` 登记资产；`label` 为 `<源标题> · 首帧 / 尾帧 / mm:ss.ff 帧`。
- **画布写回**：`transactGovernedCanvasOps` 一次事务内 `add_node(image)` +  
  `add_edge(sourceNodeId → frameNodeId)`；节点 data：
  ```ts
  {
    url: persisted.persistedUrl,
    title: label,
    status: 'completed',
    mediaInfo: { width, height },          // ffprobe / PNG 实测，与 image 节点既有形态一致
    frameCapture: {
      mode, scope, atSec: quantizedAt, frameIndex,
      frameRateEstimated, sourceNodeId, sourceUrl,
      timelineNodeId?, clipNodeId?, capturedAt,
    },
  }
  ```
  新增写者须在 `canvas-write-governance.test.ts` 白名单逐条登记合规理由；**不**改草稿 `data.timeline`、**不**创建 `GenerationRecord`。
- **幂等**：按 `sourceUrl + quantizedAt + 输出规格` 查同 session 已有 `frameCapture` 节点；命中则直接返回既有 `nodeId` 与 `deduped:true`，不重复落盘、不重复建节点（同 G-1b「零付费、幂等」纪律）。
- **能力位**：`packages/shared/src/videoFrameCaptureCapability.ts` 定义 `isVideoFrameCaptureEnabled()`（单一来源），由 `/api/agent/capabilities/list` 下发 `videoFrameCaptureEnabled`；与 `isVideoTimelineRenderEnabled` **独立**。禁用或探测失败时端点返回结构化 `503`，前端禁用并给出原因。

### 6.4 双通道入口与 UI 契约

- **工作台 `VideoTimelineCard.vue`**（PC / 移动共用同一组件，F5）：
  - 预览窗叠加入口 `data-vt-capture-current`：「截当前帧」，点击按 §6.1 裁决解析播放头所在片段的源时刻；禁用条件：`badData`、无 `mode==='current'` 可解析视频片段、能力位关闭。
  - 工具栏下拉 `data-vt-capture-menu`：「首帧 / 尾帧 / 当前帧 / 指定时刻…」，作用于**当前预览源**（成片预览取成片，片段预览取播放头片段）；选中片段时菜单标题显示片段名。
  - 选中片段上下文操作「取首帧 / 取尾帧」（按该片段 `sourceIn/Out`，与播放头无关）。
  - 所有新按钮遵守既有 `nodrag` + `@pointerdown.stop` + 内联 SVG + `title` 具体禁用原因；桌面热区 ≥24px，移动端 ≥44px（`var(--lnk-touch-target)`）；样式只用 design-tokens L2/L3，禁新 hex / `rgba(` 文字色。
  - 截帧成功后在预览窗下方显示轻量回执「已截取 · <标题>」并提供「定位到画布节点」入口，**不自动跳转、不自动插进时间线**。
- **普通视频节点查看器 `NodeViewerView.vue`**：在视频节点全屏壳加「首帧 / 当前帧 / 尾帧」按钮，调用同一端点；复用其「先 `pause()` 再读 `currentTime`」纪律（F12），但产物来源仍是服务端。
- **agent 工具** `video_frame_capture`：
  - tier `write_light`，进常驻集，在 `skills/video-timeline-editing/SKILL.md` 正文按名点名（满足 `verify-tool-tiering` A1）。  
  - 入参 `{ source_node_id, mode: 'first'|'last'|'current'|'at', at_sec?, scope?, timeline_node_id?, clip_node_id?, playhead_sec? }`。
  - 返回 `{ ok:true, nodeId, title, atSec, frameIndex, frameRateEstimated, deduped }`；失败返回结构化错误码（对齐 §6.2）。
  - 不进 `GATED_TOOLS`，无需确认门（零付费读操作）。

---

## 7. 帧级剪辑能力补齐（不造新 op）

### 7.1 交互清单与 op 映射

| 交互                 | 用户价值              | 实现路径（零新内核）                                                                       | 原子性                |
| ------------------ | ----------------- | -------------------------------------------------------------------------------- | ------------------ |
| ← / → 逐帧步进         | 精确定位分割点 / 截帧点     | 改 `playheadSec ± frameDurationSec`（用预览源实测 fps，缺省 1/25）；Shift+方向键 ±1s             | 纯本地 UI 态，不入 op     |
| 时间码输入定位            | 「跳到 00:03.20」精确剪辑 | 输入框解析 mm:ss.ff → `playheadSec`，走既有 `seek`                                        | 纯本地 UI 态           |
| 裁到播放头（保留左侧 / 保留右侧） | 一键去掉前半或后半         | 单 `trim(source_in_sec / source_out_sec)`（实施期裁决，见 §15） | 单 op 原子，撤销一步回退 |
| 设为入点 / 设为出点        | 把当前帧设为片段起点 / 终点   | `trim(source_in_sec / source_out_sec)`，`atSec` 先按 §6.2 量化到帧                      | 单 op，沿用既有 `trim`   |
| 波纹删除               | 删片段后后续自动前移        | 既有 `remove` + `trackOrder` 天然闭合（P2 已验证）                                          | 沿用                 |
| 撤销 / 重做            | 误操作可回退            | 既有 `EditSession`（F1/P1）                                                          | 沿用                 |

⛔ **禁止新增 `set_playhead` / `crop_to_playhead` 之类 op**：播放头是纯前端 UI 态（P2 §5.2 已立规）；「裁到播放头」必须表达为既有 `TimelineOp`，否则会造成双通道语义分叉与 `validateTimeline` 绕行。实施期回代码核实：`split` 生成的新片段 id 由 `ctx.nextId()` 动态产生（前端 `vtseg_prev_N` / 服务端 `vtseg_<uuid>`），故 `split + remove(新 id)` 跨通道无法同构 ⇒ 最终裁决为**单 `trim` op**（见 §15）。

### 7.2 预览诚实性护栏

- 草稿工作台继续显示 `片段预览 · 非合成`（F6），截帧按钮的 tooltip 必须写明「截取当前预览视频的对应帧」，避免用户误以为截的是已合成成片。
- 当 `isFinalPreview === false` 且播放头跨越片段边界时，预览窗 `<video>` 切源期间禁止截帧（按钮临时禁用），防止截到切源前的旧帧（「测量窗口错位」类假信号）。

---

## 8. 数据与状态变更

- **新增 `data.frameCapture`（仅帧节点）**：结构化溯源，字段见 §6.3；普通 `image` 节点无此字段，渲染/展示路径零变化。
- **不新增节点类型**：帧节点 = 现有 `image` 节点（F1 `NODE_TYPES` 白名单不变）。
- **不新增 `TimelineOp`**：帧截取不是时间线编辑操作；帧级精修复用既有 `split/remove/trim`。
- **用户资产表**：复用 `PersistRemoteService.persistRemote({kind:'image'})` 的 `userAsset` 记录，不新建表。
- **能力端点**：`CapabilitiesData` 新增 `videoFrameCaptureEnabled?: boolean`（与 `videoTimelineRenderEnabled` 同源风格，布尔元信息、不泄露内部 URL）。
- **隔离与清理**：ffmpeg 临时目录按 job id 隔离，成功/失败/超时 `finally` 清理；输出文件写入前不拼接用户输入（文件名由服务端 `vf_<uuid>.png` 生成）。

---

## 9. 纯函数与算法（含单测要求）

`videoFrameCapture.ts` 必须纯函数且可注入 clock / 无 IO：

| 函数                                         | 必须覆盖的 golden 用例                                                                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planFrameCapture(input)`                  | 首帧 = 入点（含裁剪入点 ≠ 0）；尾帧 = 出点 − 一帧（非 EOF）；当前帧 scope=source 与 scope=timeline 结果一致；播放头落在图片/空隙 ⇒ `playhead_not_on_video`；`at` 越界/NaN ⇒ `invalid_at_sec`；fps 缺失 ⇒ `frameRateEstimated:true` 且用 1/25；帧量化幂等 |
| `frameNodeTitle(sourceTitle, mode, atSec)` | 长标题截断 ≤48 字、时间码 `mm:ss.ff` 格式、首/尾/时刻三种后缀                                                                                                                                                           |
| `isVideoFrameCaptureEnabled()`             | `'true'` ⇒ true；缺省 / `'false'` / 任意其他值 ⇒ false（与 `isVideoTimelineRenderEnabled` 同风格）                                                                                                               |

**变异自检要求**：把「尾帧减一帧」改成「直接用出点」、「播放头未命中返回最近片段」、「能力位硬编码 true」三处分别做变异，对应判据必须转 RED。

---


## 10. 文件级改动清单（预计，以实施计划为准）

| 层 | 文件 | 变更 |
|---|---|---|
| shared | `packages/shared/src/canvas/videoFrameCapture.ts`（新增）+ `index.ts` | 帧时刻解析纯函数、标题生成、能力位判据 |
| server | `apps/server/src/agent/video-frame-capture.service.ts`（新增） | 归属校验、ffprobe、ffmpeg 抽帧、落库、治理写回、幂等 |
| server | `apps/server/src/agent/video-frame-capture.service.test.ts`（新增） | golden + 端口注入单测 + 变异自检 |
| server | `apps/server/src/agent/video-timeline.controller.ts` / `video-timeline.controller.ts` | 浏览器 + internal 两端点，共用 service |
| server | `apps/server/src/agent/agent.service.ts` | 能力端点下发 `videoFrameCaptureEnabled` |
| server | `apps/server/src/sessions/canvas-write-governance.test.ts` | 新增写者白名单登记合规理由 |
| web | `apps/web/src/services/capabilities-api.ts` + `useCapabilities.ts` | 类型与四态能力状态 |
| web | `apps/web/src/components/canvas/VideoTimelineCard.vue` | 预览窗「截当前帧」、菜单、精修交互 |
| web | `apps/web/src/components/agent/presentation/NodeViewerView.vue` | 视频节点三帧入口 |
| web | 对应 `.test.ts` + `design-token.test.ts` + 移动端三静态契约 | DOM 判据与令牌/防误触门禁 |
| runtime | `services/pi-runtime/src/tools/video-frame-capture.ts`（新增）+ `registry.ts` / `tiering.ts` + 单测 | `video_frame_capture` 常驻 `write_light` 工具 |
| skills | `skills/video-timeline-editing/SKILL.md` | 按名点名新工具与三帧用法 |
| ops | `docs/ops/RUNBOOK-video-timeline-enable.md` | 登记帧能力位与 render 开关的独立性 |

---

## 11. 测试策略与验收标准

### 11.1 判据表（每条打在真实代码路径，可转红）

| # | 判据 | 验证方式 |
|---|---|---|
| AC1 | 首帧 / 尾帧 / 当前帧 / `at` 的解析纯函数 golden 全过，尾帧不等于出点 | 单测 + 变异（删减一帧 ⇒ RED） |
| AC2 | 用 25fps、3s 的 golden 视频真实抽帧，首帧 = 第 0 帧、尾帧 = 第 74 帧，PNG 头与尺寸合法 | 端口注入单测 + ffmpeg 实跑；变异（EOF seek）⇒ RED |
| AC3 | 精确帧而非关键帧近似：对含场景切换的 fixture，同一 `atSec` 重复抽帧逐字节一致 | 实跑对比 |
| AC4 | 跨账号 `nodeId`、伪造裸 URL、SSRF 目标全部拒绝且不写画布 | 权限单测 |
| AC5 | 画布写回走 `transactGovernedCanvasOps`，草稿 `data.timeline` 字节不变；治理白名单已登记 | 治理测试 + 前后 diff |
| AC6 | 整个过程 `GenerationRecord` 新增数为 0、积分消耗为 0 | 集成断言 |
| AC7 | Web 与 agent 两条入口产出相同 `frameCapture` 契约（除 `capturedAt`） | 双通道集成对比 |
| AC8 | 能力位关闭 / 探测失败时按钮禁用且 tooltip 非空；端点返回 503 | `useCapabilities` 时序锁 + 端点单测 |
| AC9 | 播放头落在图片 / 空隙时返回 `playhead_not_on_video`，无节点创建 | 单测 + 集成 |
| AC10 | 同 `sourceUrl + quantizedAt` 二次调用 `deduped:true`，画布仅 1 个帧节点 | 幂等测试 |
| AC11 | 帧级精修「裁到播放头」= 单 `trim` op（双通道同构），撤销一步还原 | reducer / service 单测 |
| AC12 | 既有 P0/P1/P2 测试、design-token、移动端三静态契约、行数棘轮全绿 | 本地全量门禁 |
| AC13 | 生产 CDP 取证：工作台三帧按钮可见可点，服务端回读帧节点与 `frameCapture` 一致；移动端热区 ≥44px | 复用 `scripts/prod-cdp-smoke.mjs` 能力，需部署后单独授权 |

> AC2 / AC3 / AC13 需要真实 FFmpeg 或部署后环境；其余 PR 前可闭环。**部署与生产取证需单独授权**。

### 11.2 禁用的假判据（历史教训对照）

- ⛔ 不用「按钮存在」当能力可用：必须同时断言服务端事实（PNG 落库 + 画布回读）。
- ⛔ 不用浏览器 `toBlob` 成功当抽帧成功：它是标注降级路径，跨域污染即失败（F12）。
- ⛔ 不用 `lastFrameUrl` 非空当尾帧截取已实现：那是模型返回值（F13）。
- ⛔ 不用 `import.meta.env.*` 当能力开关：沿用 2026-12-09 规格，只认服务端运行时能力位。
- ⛔ 不新增「帧截取」op 到 `TimelineOp` 再断言其存在：它是旁路资产能力，不是时间线编辑。

---

## 12. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 输入后 seek 对长视频性能差 | 30s 超时 + P0 spike 对比「前置近似 seek + 后置精确 seek」；golden 逐像素对齐后才写死 |
| 尾帧 EOF seek 得到空帧 / 黑帧 | `planFrameCapture` 固定减一帧时长；AC2 golden 锁第 74 帧 |
| 帧率元数据缺失导致量化偏差 | ffprobe 实测优先；兜底 1/25 且标 `frameRateEstimated:true`，与编译 fps=25 同源 |
| 与「生成能力」混淆造成计费预期错误 | 独立能力位、不进 `GATED_TOOLS`、UI 明示「本地抽帧 · 不消耗积分」 |
| 画布写治理白名单漏登记 ⇒ CI 红 | 实施第一步即登记 `canvas-write-governance.test.ts` 合规理由 |
| 双通道语义分叉（前端自算 `atSec`） | `planFrameCapture` 下沉 shared，Web 与 agent 都只传 mode / playheadSec / clipNodeId，由服务端统一解析 |
| 移动端新增按钮破坏防误触或行数棘轮 | 沿用同一 `VideoTimelineCard.vue`（F5），不新增 `isMobileLayout` 分支；跑三静态契约与棘轮审计 |
| 截帧产物被误当权威参考 | `frameCapture` 仅作溯源，不写 `authority`；提升权威需 P2 显式用户确认 |

---

## 13. 分期与路线图

| 期 | 内容 | 解锁条件 |
|---|---|---|
| **F0（spike）** | ffmpeg 精确单帧命令、性能与尾帧 golden、PNG 尺寸校验；确认 API 镜像口径 | 无需部署，容器内实跑 |
| **F1（核心）** | `videoFrameCapture.ts` + `VideoFrameCaptureService` + 两端点 + 治理白名单 + 能力位 | F0 通过；TDD + 变异自检 |
| **F2（双入口）** | 工作台三帧入口 + `NodeViewerView` 三帧入口 + `video_frame_capture` 工具 + skill 点名 | F1 合并 |
| **F3（帧级精修）** | 逐帧步进、时间码定位、裁到播放头、设为入点/出点 | F2 合并 |
| **F4（取证）** | 部署后 CDP 用户视角取证 + 既有启用态 `ENABLE_ALL_PASS` 不回归 | 需单独授权部署 |
| **P2（后续包）** | 片段连续缩略图条、帧资产一键标 `firstFrame/lastFrame` 权威、淡入淡出等内核 spike 后再议 | 资源与内核 spike 结论 |

---

## 14. 配图规范自检

按 `docs/superpowers/SPEC-CONVENTIONS.md` 执行：

```bash
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-31-video-editing-frame-capture-design.md
# ✓ 1 篇在范围内，0 篇历史文档跳过，0 个错误，0 个警告（exit 0，2026-12-31）
```

- 图 1 / 图 2 / 图 3 均为内嵌 Mermaid，节点数分别为 9 / 12 / 9，均 ≤ 12；标签一律引号包裹，不含 `<br/>` 与 `()`。
- §0 配图索引已登记全部图号；每图紧邻 `**图 N · 说明**` 图注；正文 §5.1 / §6.2 / §7.2 已交叉引用图号；相邻两图之间以正文段落隔开。

---

## 15. 实施期裁决与 F0 spike 一手证据（2026-12-31）

### 15.1 F0 spike 实证（API 容器内 ffmpeg 5.1.9）

在 `lnkpi-api` 容器内以 `ffmpeg -f lavfi -i testsrc2=size=320x180:rate=25:duration=3 -c:v libx264 -pix_fmt yuv420p` 生成 25fps / 3.0s / 75 帧 golden 视频，`ffprobe` 实测 `r_frame_rate=25/1, nb_frames=75, duration=3.000000`：

| 抽帧时刻 | 命令结果 | 文件 | PNG 尺寸 | md5 |
|---|---|---|---|---|
| `t=0`（首帧，第 0 帧） | 成功 | 19823 B | 320×180 | `7e5f4f8e86af6f73e8c67c055a81966a` |
| `t=2.96`（尾帧，第 74 帧） | 成功 | 27375 B | 320×180 | `749083d981be24644918aae01cf32003` |
| `t=2.96` 重复抽帧 | 成功 | 27375 B | 320×180 | `749083d981be24644918aae01cf32003`（逐字节一致，AC3） |
| `t=3.00`（EOF，禁止路径） | **exit 0** | **文件不存在** | — | — |

⇒ 两条硬判据被一手实证：① 尾帧必须 `出点 − 一帧时长`（`2.96`）；② 仅靠 `ffmpeg` 退出码判成功是假绿，服务端必须校验产物存在 + PNG 头 + 实测宽高（`parsePngDimensions`）。

### 15.2 实施期裁决

| # | 裁决 | 依据 |
|---|---|---|
| D-1 | 「裁到播放头（保留左/右）」由原规划 `split` + `remove` 改为**单 `trim` op** | 回代码核实 `packages/shared/src/canvas/videoTimeline.ts` 的 `split` 片段 id 由 `ctx.nextId()` 生成：前端预览 `vtseg_prev_N`、服务端 `vtseg_<uuid>`。若 `remove` 按预览新 id，则提交到服务端必报 `unknown_track`（双通道语义分叉）。单 `trim` 语义等价、零新 op、单历史步撤销。对应回填 §2.1 / §5.2 / §7.1 / §11.1 AC11。 |
| D-2 | 截帧回执提供「查看帧」入口（复用 `editor.openMediaPreview`），不画「定位到画布节点」假按钮 | `VideoTimelineCard` 有三个消费方，`canvasEditor` store 无节点定位 API；按「按钮必须有真实兑现路径」硬约束，回执给真实可点的帧预览，并显示帧节点 id。 |
| D-3 | 幂等检查双层：抽帧前预检（避免重复 ffmpeg / 落盘）+ `transactGovernedCanvasOps` 事务内二次查（防并发双写） | AC10「不重复落盘、不重复建节点」要求预检；并发两请求同时过预检时仍需事务内兜底。 |
| D-4 | `renderEnabled` / `captureEnabled` 两个 prop 类型改为 `boolean \| null` + `withDefaults` 显式 `null` 默认值 | **Vue 对 `Boolean` 类型 prop 做布尔转换**（缺省 ⇒ `false`，不是 `undefined`）。写成 `boolean` 时 `props.renderEnabled ?? 能力位` 永远取到 `false`（`false` 非 nullish）⇒ **能力位形同虚设、按钮恒禁用**。既有 `renderEnabled` 已踩中此坑（生产渲染按钮恒禁用）；新 `captureEnabled` 若沿用旧写法会立刻重蹈。`boolean \| null` + 显式 `null` 默认值解除转换，「未注入」与「显式 false」得以区分。 |
| D-5 | 「当前帧」在**非成片预览**下的可截取条件收紧为「播放头必须落在 video 片段上」 | 原判定 `!isFinalPreview && !strictActiveVisual` 只排除「空隙」，而 `strictActiveVisual` 命中的是**任意视觉片段**（含 image）⇒ 播放头落在图片片段时会落到下一条分支、报「当前预览不是视频画面」。按 §6.1「绝不拿相邻片段顶替」的语义，落在图片片段与落在空隙同属「播放头不在视频片段上」，归并为一条判定、给出同一原因。 |
| D-6 | 服务端补「产物真实存在且 PNG 合法」硬校验（`stat` + `parsePngDimensions`） | F0 spike 实证：`-ss` 到 EOF 时 **ffmpeg 退出码为 0 但不产出文件**。若只信退出码，会把空产物当成功并落库坏帧节点。对应新增单测两条（无产物 / 非法 PNG ⇒ 失败且零画布写入）。 |

### 15.3 判据执行记录

- `pnpm verify-spec-figures --file ...`：0 错误 / 0 警告。
- `packages/shared`：`videoFrameCapture.test.ts` + `videoFrameCaptureCapability.test.ts` 11/11 绿；全量 102 文件 / 1235 断言绿。
- `apps/server`：`video-frame-capture.service.test.ts`（8 条）+ `agent.service.capabilities.test.ts` + `canvas-write-governance.test.ts` + 既有时间线测试 34/34 绿。
- `apps/web`：`VideoTimelineCard.frameCapture.test.ts` 5/5 绿；既有 `VideoTimelineCard.test.ts` 17/17 绿（D-4 未引入回归）。
- **变异自检（判据是否真咬得住）**：
  - 变体 A（去掉服务端产物存在性校验）⇒ 新增两条服务端判据 RED ⇒ 补齐后复跑 GREEN。
  - 变体 B（尾帧直接 seek 到 `outSec`）⇒ shared 3 条 RED。
  - 变体 C（播放头落图片时回退相邻视频片段）⇒ shared 1 条 RED。
  - 变体 D（去掉 `withDefaults` 包装，退回 `defineProps`）⇒ web 2 条 RED（能力位失效路径）。
  - 变体 E（`withDefaults` 默认值改 `undefined`）⇒ **仍全绿** ⇒ 说明解除布尔转换的关键是「**有 default**」而非具体值；保留 `null` 以表达「未注入」。
- 类型检查：`packages/shared` / `apps/server` / `services/pi-runtime` `tsc --noEmit` 0 错；`apps/web` `vue-tsc --noEmit` 0 错（裸 `tsc` 不解析 `.vue` 的报错为既有噪声）。

### 15.4 生产上线取证与复测（2026-12-31）

**上线口径**：帧截取是**独立能力位** `VIDEO_FRAME_CAPTURE_ENABLED`（不依赖 `VIDEO_TIMELINE_RENDER_ENABLED`，因为轻量读操作不需要渲染 worker）。能力位默认关闭 ⇒ 上线须显式开闸，否则「代码已上线但按钮恒灰」。

**开闸方式**：生产 `/opt/lnkpi/.env` 幂等 upsert `VIDEO_FRAME_CAPTURE_ENABLED=true`。
⚠️ `env_file` **只在容器创建时读取** ⇒ 改 `.env` 后必须 `docker compose up -d --force-recreate api`（`restart` 不重读）。
⛔ 重建时**不加 `--remove-orphans`**（会波及带 `video-timeline` profile 的 `vt-worker`）。
✅ `.env` 手工键可跨部署存活（deploy.yml 的 Sync 步骤「备份并还原」既有 `.env`）。

**取证一：API 层端到端（真实 ffmpeg + 真实落库）**
探针 `scripts/prod-frame-capture-probe.mjs`（生产隔离 session，不污染用户画布）：

| 判据 | 结果 |
|---|---|
| 能力位下发 `videoFrameCaptureEnabled` | 开关前 `false` ⇒ 开闸 + 重建容器后 `true` |
| 双通道端点存在性 | `POST /api/video-timeline/capture-frame` 与 `POST /api/agent/internal/video-timeline/capture-frame` 均存在（未带凭据时 401 = 路由已上线） |
| 首帧 | `atSec=0` / `frameIndex=0` / 320×240 / `deduped=false` |
| 尾帧 | `atSec=2.96` / `frameIndex=74`（**末帧，非 EOF**） |
| 指定时刻 | 请求 `atSec=1.5` ⇒ 量化到 `atSec=1.48` / `frameIndex=37`（量化到帧边界 = 设计行为） |
| 产物真实性 | 三个 URL 均 200 + PNG 魔数 `89504e470d0a1a0a` 合法；字节 14322 / 18262 / 16685 ⇒ md5 互异（证明真抽了不同帧） |
| 幂等 | 同参重复请求 ⇒ `deduped=true`，不新增节点 |
| 画布落库 | 3 个 `type='image'` 节点，各带 `data.frameCapture`（`mode`/`scope`/`atSec`/`frameIndex`/`sourceNodeId`/`sourceUrl`/`capturedAt`） |

**取证二：用户视角 UI（真实浏览器 CDP）**
探针 `scripts/prod-frame-capture-ui-probe.mjs`（PC 1440×900，真实登录态 + 真实点击）：8/8 PASS。

| 判据 | 结果 |
|---|---|
| 截帧菜单按钮渲染且可点 | `disabled=false`，标题「从当前预览视频截取首帧 / 尾帧 / 指定时刻」 |
| 三个截帧入口齐全且可点 | 首帧 / 尾帧 / 指定时刻 + 时间码输入框全部 `enabled`（**判别式**：不能只断言「按钮存在」，全坏也会过） |
| 点「截取首帧」→ 回执 | 「已截取 · probe-golden · 首帧」+「查看帧」入口 |
| 服务端取证 | 画布新增 `frameCapture` 节点，`sourceNodeId` 指向真实源节点，`atSec=0` |
| 产物可下载 | 200 + 合法 PNG（14322 B） |

⚠️ **UI 复测的三个真实坑（均已踩过并修）**：
1. **token 注入必须用 `Page.addScriptToEvaluateOnNewDocument`**：在 `about:blank` 上 `Runtime.evaluate` 写 `localStorage` 会写进**空白页自己的 origin**（localStorage 按 origin 隔离）⇒ 站点上仍是未登录态（页面显示「登录」）⇒ 后续所有 DOM 判据全灭。
2. **`timeline` / `status` 是服务端专属 `node.data` 键**（`SERVER_OWNED_NODE_DATA_KEYS`）⇒ 客户端 `PATCH /canvas` 会被**剥掉** ⇒ 造时间线 fixture 必须走服务端单一写者通道 `POST /api/agent/internal/video-timeline/create`（`x-lnkpi-service-token`）。
3. **成功语义是 2xx**：创建会话 / 创建时间线 / 抽帧新建节点都返 **201** ⇒ 只认 200 的判据会把真成功判成 FAIL（假红）。

**判据自身的三处修正（探针 bug，非产品缺陷）**：
- 产物 URL 拼接：`persistedUrl` 已是 `/api/uploads/...` 全路径 ⇒ 必须拼 `BASE`（不是 `BASE + '/api'`）⇒ 否则拼成 `/api/api/...` 假 404。
- md5 必须在 `push` **之前**算：浅拷贝拿不到后赋值的 `__md5` ⇒ 会误报「三帧同图」。
- 「帧图可下载」用 `fetch` 而非 `curl`：容器内直连 `3001` 与经 nginx `:8888` 两条链路都实测 200。

### 15.5 上线遗留与后续

| 项 | 状态 |
|---|---|
| `VIDEO_FRAME_CAPTURE_ENABLED` 生产开闸 | ✅ 已开（`.env` 幂等 upsert + `--force-recreate` 生效） |
| api/web 部署 | ✅ PR #1199（`f4bac134`）→ hotfix #1201（`bc6dc017`）→ 部署护栏 hotfix #1204（`a71d1c49`）；生产 `lnkpi-api` / `lnkpi-vt-worker` 均跑 `a71d1c493d` 且 healthy |
| pi-runtime（agent 工具 `video_frame_capture`） | ✅ 手动 `runtime-deploy.yml`（tag = master 短 sha `a71d1c49`，`feature_grep=video_frame_capture` / `feature_file=tools/video-timeline.js`）；13 步全 success（含 digest/env/healthz 三重校验）；生产 `GET /healthz` ⇒ `version=a71d1c49`；镜像 `127.0.0.1:5000/pi-runtime:a71d1c49` 内 `grep -c video_frame_capture` = 1 |
| agent 内部通道（runtime 工具的同一后端） | ✅ `POST /api/agent/internal/video-timeline/capture-frame` 直连实测：首帧 201/第 0 帧、尾帧 201/第 74 帧；**反证**：错误 `x-lnkpi-service-token` ⇒ 401 ⇒ 确走 `AgentInternalGuard`（非免鉴权） |
| 探针脚本入库 | ✅ `scripts/prod-frame-capture-probe.mjs`（API 层）+ `scripts/prod-frame-capture-ui-probe.mjs`（用户视角），PR #1205（`49779879`）合并；`docs/**` 与 `scripts/**` 不在 `deploy.yml` 触发路径 ⇒ 合并零部署副作用（实测合并后未产生新 deploy run） |
| 遗留 | 生产留有若干**探针隔离 session**（标题 `frame-capture-probe-*` / `frame-capture-ui-*` / `agent-internal-probe-*`）与 golden 素材 `uploads/<uid>/probe-golden.mp4` ⇒ 属可回收的测试数据，不影响业务 |

