# Seed-Audio 1.5 专用 dock 面板 + 变换回执 UI 设计规格

状态：已评审确认（2027-01-01 用户确认：①翻配默认派生成片 video 并自动连线、`includeVideo` 可关；②dock 发起变换即执行、服务端自动建锚点；③面板不显示积分数、不加 BYOK 徽标，与既有面板一致）
前置：Seed-Audio 1.5 P0/P1（生成四类任务 + 分轨/翻配变换）已上线（PR #1202，squash `69b777ae2`）；agent 可用性补口（attach_refs 收 audio / 预置音色回填 / skill 与 prompt-registry 同步）见 PR #1214。
分支约定：实现走 feature 分支 + PR + squash merge。

> 本规格只定 **Seed-Audio 1.5 在画布 dock 的专属面板**（任务导向的交互 + 变换下游派生/连线）
> 与 **`seedAudioTransform` 回执的前端呈现**（节点卡 / 检查器，不放 dock）。
> 不改 Seed-Audio 的上游协议、不改 BYOK 优先与平台渠道关闭的裁决、不加新模型。
> 竞品截图仅作交互参考，本规格的视觉稿为自绘 SVG（见 图 2），不复刻竞品像素。

## 0. 配图索引

本文档的图分两类：**结构图**以 Mermaid 内嵌；**视觉稿**以 `assets/` 下 SVG 附件承载（相对路径）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | dock 面板选择与六类任务分派 | §5.1 | 路由/组件边界验收 |
| 图 2 | SVG 附件 `assets/seed-audio-dock-panel-1-layout.svg` | 面板两态视觉稿（左：生成态·参考音频；右：变换态·视频翻配） | §6.1 | 面板分区/字段/防呆提示验收基准 |
| 图 3 | 内嵌 Mermaid | 变换发起 → 锚点创建 → 派生节点与自动连线 | §5.2 | 下游自动连线（翻配→成片 video）验收 |
| 图 4 | 内嵌 Mermaid | 生成类任务数据通路（dock → 节点 data → DTO → studio → provider） | §5.3 | 「参数真的到达上游」接线验收 |
| 图 5 | 内嵌 Mermaid | `seedAudioTransform` 回执的三处呈现 | §5.4 | 回执 UI 落点与降级验收 |

## 1. 目标（可验收）

1. **用户选到 Seed-Audio 1.5 时，dock 变成「任务导向」的专用面板**：六类任务（文生音频 / 参考音频 / 参考图 / 参考视频 / 音频分轨 / 视频翻配）各有一套自洽表单，互斥约束在提交前显式拦住并说明原因，不静默丢弃参数。
2. **生成类参数真正到达上游**：`task_type`、`output_format`、`sample_rate`、`speech_rate`、`loudness_rate`、`pitch_rate`、`watermark` 从 dock 落到节点 data，再经前端生成入口与服务端 DTO 进入 `studio.generateAudio`（现状 DTO 与前端生成入口均未透传 `taskType` 等字段，Seed-Audio 从 dock 根本发不出去）。
3. **变换类（分轨 / 翻配）在 dock 可发起，且下游自动派生并连线**：翻配默认在完成后自动派生一个**成片 video 节点**并连线（`includeVideo` 默认 true，可关）；分轨派生 N 个音轨节点；源节点永不被替换。
4. **`seedAudioTransform` 回执落在节点卡与检查器**（不放 dock）：锚点卡一眼看出「分轨 · N 轨」或「翻配 · 日语 · 成片」，并可定位派生节点；检查器给出音轨/字幕/用量明细。

## 2. 范围（含明确不做）

**做**

- `SeedAudioDockPanel.vue`：六类任务 chip、参考素材条（含音频/视频本地上传）、提示词（`@音频N` 插入）、预置音色、参数抽屉、校验提示条、生成/开始变换按钮（**不显示积分数、不显示 BYOK 徽标**，底部动作条与既有 `AudioDockPanel` 同构——用户 2027-01-01 裁决）。
- 生成链路补齐：`GenerateAudioDto` 透传、`studio.controller` 传参、前端 `AudioGenerateOptions` / `useNodeGeneration.generateForNode` 读取节点 data 组装 Seed 参数、`runAudioGeneration`（agent 路径）同字段回退读取。
- 变换用户通道：`POST /audio-transform/start`（AuthGuard），服务端建任务锚点 + 自动连线 + detached worker 复用 `runAudioTransform`；worker 补「锚点→派生节点」与「源→锚点」连线。
- `seedAudioTransform` 回执 UI：锚点节点卡摘要（`CanvasNodeAudio`）、检查器区（`MediaInspectorDrawer`）、成片 video 节点卡角标与字幕入口、派生音轨卡序号/类型角标。

**明确不做**

- 不新增/修改任何模型或上游协议字段；不改 `audioKind` 三分类（Seed-Audio 仍在 `design` 分类下）。
- 不改 agent 的 `separate_audio_tracks` / `dub_video` 确认门（仍走 `propose_generation` → `pending_confirm`）。
- 不在 dock 内渲染回执摘要/轨道列表（用户明示：回执放节点卡或检查器）。
- 不做视频节点侧独立「翻配」快捷入口（列为 §12 后续包）。
- 不做 30 语种的手工维护界面；不做术语表自动翻译。
- 不新增价格承诺：面板不写死「N 积分/分钟」文案。

## 3. 与既有规格的关系

| 既有约定 | 本文档关系 |
|---|---|
| Seed-Audio P0/P1（#1202）后端契约：`buildSeedAudioGenerationRequest`、`assertSeedAudioTaskDeclared`、`generateSeedAudioTransform`、`seedAudioTransform` 字段 | **不变**；本规格只补前端入口与用户态变换通道（复用同一 service/worker） |
| `skills/drama-audio-design/SKILL.md` 0.5.0（六类任务约束与提示词契约） | 本规格的前端校验规则与其逐条对齐（§8 R-1～R-12），不新增与 skill 冲突的口径 |
| `2026-11-02-p1c-write-path-governance-design.md`（画布写治理） | 变换锚点创建/派生节点落地必须走既有 `persist` / 事务内 applier，不新增白名单外整份写 |
| 设计令牌（`docs/design/Design_system.md`、`design-tokens.css`） | 面板只消费 L2/L3 令牌，不新增 hex/颜色；视觉稿仅示意布局 |

## 4. 设计原则与第一原则自检

**第一原则声明**：本设计不新增判据引擎/新数据字段（除必要的节点参数键与 DTO 透传字段）；所有约束复用既有目录声明（`audioTasks` / `voices`）与上游 provider 校验；前端不放宽、不重写服务端规则。

| 项 | 等价物检索结论 | 决策 |
|---|---|---|
| 任务能力判定「是不是 Seed-Audio / 支持哪些任务」 | `packages/shared/src/studioModelCatalog.ts` 已有 `StudioModelEntry.audioTasks` + `supportsAudioTask()` | **接线**：面板族按 `entry.audioTasks?.length` 分派，**不按 modelKey 硬编码** |
| 预置音色清单 | `StudioModelEntry.voices`（PR #1214 已声明 34 个 + DB 回填） | **复用** `VoiceModelSelector` + `getModelEntry().voices` |
| 参考素材挂载/顺序/编号 | `resolveNodeRefs`（含 audio 边与 localRefs）、`DockRefStrip`、`useDockLocalImageUpload`、`refOrder` | **接线**：复用条带与排序；上传 composable 扩 `mediaType/accept`，不另起一套 ref 状态 |
| 生成入口 | `useNodeGeneration.generateForNode` 的 `audio` 分支 → `studioApi.generateAudio` → `studio.generateAudio` | **接线**：扩参数对象与 DTO，不新建生成端点 |
| 变换执行/派生/回执 | `startAudioTransform` + `runAudioTransform`（#1202） | **复用**：用户态入口只补「锚点自动创建 + 免 pending_confirm 校验」，worker 共享；不写第二份派生逻辑 |
| 节点卡摘要/检查器 | `NeoBaseNode` footer、`CanvasNodeAudio`、`MediaInspectorDrawer` + `assetMeta` 透传 | **接线**：读 `data.seedAudioTransform` 渲染，不新增全局 store |
| 画布写入 | `AgentCanvasToolsService.persist`（已有治理通道）、`add_edge` CanvasAction | **复用** |
| 变换发起校验（prompt/源类型/目标语种） | `startAudioTransform` 内联校验 | 抽为共享 helper，两入口共用，避免文案/口径漂移 |

## 5. 架构与契约

### 5.1 组件分派（图 1）

```mermaid
flowchart TD
  A["选中 audio 节点"] --> B{"目录条目声明 audioTasks?"}
  B -->|否| C["AudioDockPanel（既有三分类）"]
  B -->|是| D["SeedAudioDockPanel"]
  D --> E{"所选任务"}
  E -->|4 类生成| F["生成表单：参考条 + 提示词 + 音色 + 参数抽屉"]
  E -->|分轨| G["变换表单：源音频 + 分轨策略"]
  E -->|翻配| H["变换表单：源视频 + 目标语种 + 选项"]
  F --> I["emit patch / generate（沿用 dock 协议）"]
  G --> J["POST /audio-transform/start"]
  H --> J
  C --> K["模型切到 Seed-Audio 后转 D"]
```

**图 1 · dock 面板选择与六类任务分派**：说明面板按「模型能力声明」而非模型名硬编码分派；两类表单的提交出口不同（生成走既有 `generate` 事件，变换走新用户态端点）。

- `DockStudioRouter.vue`：`node.type === 'audio'` 时，用 `resolveGenerationModel('audio', data.audioModel)` → `getModelEntry` → `supports` 判定（`entry.audioTasks?.length`）选择 `SeedAudioDockPanel`，否则 `AudioDockPanel`。两面板都自带 `UniversalModelSelector`，切换模型即 `emit('patch', { audioModel })` → 下次渲染按新模型条目换面板；不新增路由、不加 `isSeedAudio` 全局开关。
- `SeedAudioDockPanel.vue` 的 props/emits 与 `AudioDockPanel.vue` 完全同形（`node/upstream/refs/mentions/generating/readonly`；`patch/removeRef/generate/close`），`DockStudioRouter` 只需多一个分支。
- 新增 `apps/web/src/constants/seedAudio.ts`（纯函数与常量，便于单测）：
  - `SEED_AUDIO_TASK_OPTIONS`：六个任务 `{value, label, group:'generate'|'transform'}`；
  - `SEED_AUDIO_TASK_RULES`：每类任务的 refs 约束/是否用音色/是否用提示词/是否用韵律参数（表驱动，模板只按表渲染与置灰）；
  - `SEED_AUDIO_LANGUAGES`：翻配目标语种（30 项，**实现前以官方文档核对并一次落 shared 常量**；本规格不杜撰码表）；
  - `validateSeedAudioTaskInput(...)`：§8 的纯校验器；
  - `buildSeedAudioGenerateOptions(data)`：从节点 data 组装 `AudioGenerateOptions`（§5.3）。

### 5.2 变换用户通道与自动派生/连线（图 3）

```mermaid
flowchart TD
  SRC["画布源节点 video 或 audio"] --> API["POST /audio-transform/start"]
  UI["Dock 变换表单提交"] --> API
  API --> N1["建任务锚点 audio 并 add_edge 源→锚点"]
  N1 --> W["runAudioTransform（detached worker）"]
  W --> N2["派生音轨 audio ×N：add_edge 锚点→音轨"]
  W --> N3["includeVideo 默认开：派生 成片 video：add_edge 锚点→成片"]
  W --> N4["锚点写 seedAudioTransform 回执"]
  W --> N5["字幕 URL 挂成片节点与回执"]
```

**图 3 · 变换发起与自动派生/连线**：说明“翻配会不会下游自动连一个视频节点”的裁决——默认会：完成后派生一个成片 video 节点并由锚点连边；关掉开关则不出该节点。源节点全程不被修改。

**端点契约**（新增 `AudioTransformController`，放在 `apps/server/src/agent/`，写法沿用 `VideoTimelineBrowserController` 先例）：

- `POST /audio-transform/start`，`@UseGuards(AuthGuard)`，`userId` **只取 `req.user.sub`**（不信任 body）。
- Body（DTO 校验）：
  `sessionId: string`、`sourceNodeId: string`、`taskType: 'separate_audio' | 'dubbing_video'`、
  `model?: string`（默认面板当前模型 key `doubao-seed-audio-1-5`）、`prompt?: string`（仅分轨）、
  `targetLanguage?: string`（仅翻配必填）、`glossary?: {source,target?}[]`（≤20）、`customSubtitleUrl?: string`、
  `dialogueEnhancement?: 'off'|'low'|'medium'|'high'`、`loudnessMode?: 'fixed'|'adaptive'`、
  `includeVideo?: boolean`（默认 true）、`outputFormat?: string`、`sampleRate?: number`。
- 返回：`{ anchorNodeId: string, status: 'generating' }`（立即返回；上游最长 10 分钟级）。

**服务端步骤**（`AgentCanvasToolsService.startUserAudioTransform`，与 `startAudioTransform` 共用校验 helper，避免两份口径）：

1. `loadOwnedSession(sessionId, userId)` 取画布；源节点存在、有 `url`、类型与 `taskType` 匹配（分轨=audio，翻配=video）。
2. 口径校验与 `startAudioTransform` 同源：分轨必须给拆分策略 prompt；翻配**禁传 prompt**、必填 `targetLanguage`；术语表与 `customSubtitleUrl` 互斥；术语表 ≤20。
3. 新建任务锚点：`id = nextNodeId('audio')`，位置 `{ x: source.x + 360, y: source.y }`，`data`：`title`（分轨「音频分轨 · <源标题>」／翻配「视频翻配 · <源标题> → <语种>」）、`status: 'generating'`、`audioKind: 'design'`、`audioModel: <model>`、`audioTaskType: taskType`、`audioTransform: { taskType, sourceNodeId, ...(targetLanguage ? { targetLanguage } : {}) }`、`...(prompt ? { prompt } : {})`、`generationStartedAt`。
4. `persist(sessionId, [add_node 锚点, add_edge { source: sourceNodeId, target: anchorNodeId }])`。
5. `void runAudioTransform({...})` detached（与 agent 路径同一 worker）。
6. 失败语义沿用：API 层 4xx 直接抛（不建锚点、不扣费）；上游失败由 `studio.generateSeedAudioTransform` 退款并把锚点置 `error` + 可判读文案。
7. **不加 `pending_confirm` 要求**：人类点击即确认；agent 路径的确认门保持不变。

**worker 改动（两条路径统一图结构）**：

- 起始 `add_edge(source → anchor)`：用户态路径在步骤 4 已建；agent 路径在 `startAudioTransform` 的 persist 里补一条同形 `add_edge`（源→锚点）。
- 完成后为每个派生节点补 `add_edge(anchor → 派生节点)`（音轨与成片 video 都连）；`runAudioTransform` 的派生列表追加 edge actions。
- 锚点 `seedAudioTransform` 结构不变（`taskType/recordId/sourceNodeId/tracks/subtitles/subtitlesSource/videoUrl?/usage/derivedNodeIds/videoNodeId?/mainUrl?`）。
- **翻配成片**：`includeVideo !== false`（默认）且上游返回 `videoUrl` ⇒ 派生 `成片 video` 节点（标题「翻配成片 · <源标题>」，挂 `subtitlesUrl` / `subtitlesSourceUrl`、`transformRecordId`、源/锚点回指）；`includeVideo === false` 时**不**创建成片节点，字幕仍进锚点回执（检查器可下载）。
- **分轨**：派生 1–6 个音轨 audio 节点（`trackIndex` / `trackType` / `trackDescription`）。
- 布局：派生节点 `x = anchor.x + 360`，`y = anchor.y + i * 180`，成片 video 排在音轨之后（与现有 worker 布局一致）。
- 不自动改用户当前选中节点（避免抢焦）；完成的可见性靠锚点节点卡摘要 + 新节点出现在右侧。

### 5.3 生成类数据通路（图 4）

```mermaid
flowchart LR
  D["SeedAudioDockPanel 写 node.data.audioTaskType 等"] --> G["useNodeGeneration.generateForNode"]
  G -->|"AudioGenerateOptions 新增字段"| API["POST /studio/audio/generate（DTO 补齐透传）"]
  API --> S["studio.generateAudio"]
  S --> B["buildSeedAudioGenerationRequest"]
  B --> P["SeedAudioProvider（ark-http）"]
```

**图 4 · 生成类任务数据通路**：说明 dock 写进节点 data 的参数必须一路透传到 provider；本规格新增的接线点在 `generateForNode` 的选项组装与 `GenerateAudioDto`。

**节点 data 字段（新增，扁平命名沿用现有 `audio*` 前缀）**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `audioTaskType`（**既有**） | `AudioTaskType` | 生成类四选一：`text_to_audio` / `reference_audio` / `reference_image` / `reference_video`；未选视为无效（不推断） |
| `audioVoice`（**既有**） | `string` | 预置音色裸 id（`speaker://` 前缀由服务端归一） |
| `audioOutputFormat` | `'mp3'\|'wav'\|'pcm'\|'ogg_opus'` | 默认 `mp3` |
| `audioSampleRate` | `number` | 可选；`ogg_opus` 仅 48000 |
| `audioSpeechRate` | `number` | 可选，[-50,100] |
| `audioLoudnessRate` | `number` | 可选，[-50,100] |
| `audioPitchRate` | `number` | 可选，[-12,12] |
| `audioWatermark` | `boolean` | 默认 `false`（不加水印） |

**接线点**：

1. `apps/server/src/studio/studio.controller.ts` 的 `GenerateAudioDto` 增加可选字段 `taskType`、`include`、`watermark`、`outputFormat`、`sampleRate`、`speechRate`、`loudnessRate`、`pitchRate`（class-validator 装饰器与既有字段同风格），并在 `generateAudio` 控制器方法里传入 `studioService.generateAudio` 的 options（service 侧 options 类型已具备这些字段，仅 DTO/controller 漏传）。
2. `apps/web/src/services/studio-api.ts` 的 `AudioGenerateOptions` 增加同名字段；`generateAudio` 的 post body 已用 `{ text, ...options }` 展开，无需改请求体组装。
3. `apps/web/src/composables/useNodeGeneration.ts` 的 `audio` 分支：当 `kind === 'design'` 且当前模型条目声明 `audioTasks` 时，用 `buildSeedAudioGenerateOptions(data)` 的结果替代现有 `roles/scripts/instruction` 分支（不再发它们）；非 Seed 的 StepFun design 路径逐字不变。残缺/未选任务时由 dock 校验拦住，服务端仍以 `assertSeedAudioTaskDeclared` 显式 400 兜底。
4. `apps/server/src/agent/agent-canvas-tools.service.ts` 的 `runAudioGeneration`：`include/watermark/outputFormat/sampleRate/speechRate/loudnessRate/pitchRate` 增加 `node.data.audio*` 回退读取（与既有 `taskType` 回退同模式），保证 agent 与 dock 对同一节点行为一致。

### 5.4 `seedAudioTransform` 回执呈现（图 5）

```mermaid
flowchart LR
  W["runAudioTransform 完成"] --> R["锚点 data.seedAudioTransform"]
  R --> C["锚点卡摘要：类型 / 语种 / 轨数 / 派生数"]
  R --> I["检查器「Seed-Audio 变换」区"]
  C --> L["定位并选中派生节点"]
  R --> V["成片 video 卡「翻配成片」角标"]
  V --> S["字幕下载入口"]
```

**图 5 · 回执的三处呈现**：说明回执只在节点卡与检查器出现（不进 dock），且全部从节点 data 读取、无回执时不渲染。

| 落点 | 文件 | 内容 | 降级 |
|---|---|---|---|
| 锚点卡摘要条 | `CanvasNodeAudio.vue` | `data.seedAudioTransform` 存在时在播放器下方显示一行：`分轨 · 3 轨` 或 `翻配 · 日语 · 成片 + 2 轨`；右侧「定位派生」按钮（逐个选中/居中 `derivedNodeIds` 中仍存在的节点） | 无回执 / 回执字段缺失 ⇒ 整行不渲染；`derivedNodeIds` 为空 ⇒ 只显示摘要无按钮 |
| 检查器区 | `MediaInspectorDrawer.vue` | 打开锚点检查器时（`target.assetMeta` 携带 `seedAudioTransform`，`CanvasNodeAudio.openMediaInspector` 补传 `assetMeta`）在「信息」tab 增「Seed-Audio 变换」区：任务类型、目标语种、各音轨（序号/类型/描述/下载）、字幕（成片字幕/源字幕/外部字幕）、用量时长、记录 id；派生节点提供「定位」 | 无回执 ⇒ 整区不渲染；无字幕/无成片字段 ⇒ 对应行省略 |
| 派生卡角标 | `CanvasNodeAudio.vue`（音轨）/ `CanvasNodeVideo.vue`（成片） | 音轨卡显示「轨 1 · 人声」一类角标（读 `trackIndex`/`trackType`）；成片视频卡显示「翻配成片」角标与字幕下载入口（`subtitlesUrl`/`subtitlesSourceUrl`） | 字段缺失时不显示角标，不影响播放 |

## 6. 面板交互规格

### 6.1 视觉稿（图 2）

![Seed-Audio dock 面板两态视觉稿](assets/seed-audio-dock-panel-1-layout.svg)

**图 2 · Seed-Audio dock 面板两态视觉稿**：左为生成态（任务=参考音频），右为变换态（任务=视频翻配）；编号①–⑫对应图上图例，也是 §6.2/§6.3 的分区验收基准。

### 6.2 分区（自上而下）

1. **头部**（`DockToolbarShell type="audio"`）：标题「音频 · Seed-Audio 1.5」+ `UniversalModelSelector`（`modality="audio"`、`audio-kind="design"`）+ 关闭。
2. **参考素材条**（`DockRefStrip`）：仅生成态显示；芯片显示「音频N」（按 refs 中 audio 类型出现顺序从 1 编号；拖拽即改顺序），非音频芯片照常显示类型键（`I1`/`V1`）。`+` 按钮按当前任务决定上传 `accept` 与 `mediaType`（见 §7 表）。上传组件把 `useDockLocalImageUpload` 泛化为 `useDockLocalMediaUpload({ mediaType, accept })`（新增参数，旧调用点行为不变）。
3. **任务 chip 组**：`SEED_AUDIO_TASK_OPTIONS`；生成类 4 个与变换类 2 个之间画分隔线；选中任务持久化到 `data.audioTaskType`（变换类也写，方便下次打开回忆上次选择；实际运行读当前 chips 状态）。`readonly`（生成中/上传中）时全部 chip 禁用。
4. **表单区（按任务互斥渲染）**：
   - 生成态：`DockPromptSection`（占位符按任务切换）+ 音色选择器（仅参考音频/参考视频）+ 约束提示条。
   - 变换态：参考条隐藏，改「源资产」选择器（分轨列有 `url` 的 audio 节点，翻配列有 `url` 的 video 节点；默认选中当前节点若类型匹配且有 `url`，否则首个候选，无候选则禁用并提示「画布上还没有可用的音频/视频节点」）+ 任务特有字段（分轨：拆分策略输入框，必填；翻配：目标语种下拉，必填）+ 选项区。
5. **参数抽屉**：可折叠，默认折叠只显示「输出格式 / 采样率」两项；展开后显示语速/响度/音高（仅生成类）与水印开关（默认关）。分轨/翻配不渲染语速/响度/音高（provider 对其显式报错）。
6. **底部动作条**：左侧 `UniversalModelSelector`（与既有 `AudioDockPanel` 同构）；**不渲染 `DockCreditBadge`、不加 BYOK 徽标**（用户 2027-01-01 裁决：BYOK 用户自行承担方舟费用、与本产品积分无关；定价档拍板前不显示任何积分/费用文案，保持与既有面板一致）；右侧主按钮：
   - 生成态：`DockGenerateButton`（`disabled = !generating && !validate.ok`），hover/title 展示阻断原因；保留现有 `DockGenerateButton` 组件。
   - 变换态：普通主按钮「开始分轨（派生新节点）」/「开始翻配（派生新节点）」，本地 `busy` 状态防连点，成功后提示「已创建任务节点，结果将派生到右侧」。

### 6.3 变换态字段与选项

| 字段 | 适用 | 控件 | 约束/默认 |
|---|---|---|---|
| 源视频 | 翻配 | 选择器（列有 url 的 video 节点） | 必填；源语音仅中/英（提示文案，不做客户端拦截） |
| 源音频 | 分轨 | 选择器（列有 url 的 audio 节点） | 必填 |
| 拆分策略 prompt | 分轨 | 文本输入 | 必填；占位提示「描述声源特征，如：人声（女主、普通话、中音）、钢琴伴奏、环境雨声」 |
| 目标语种 | 翻配 | 下拉（30 项）+ 显示 code | 必填；**翻配不渲染提示词输入框**，改为说明条「翻配不传提示词：自动识别台词并翻译」 |
| 同时输出成片视频 | 翻配 | 开关/复选 | 默认**开** ⇒ 完成后派生并连线成片 video 节点；关 ⇒ 只出配音音轨 + 字幕 |
| 人声增强 | 翻配 | 下拉 关/低/中/高 | 默认不传（由服务端默认） |
| 响度模式 | 翻配 | 下拉 固定/自适应 | 默认不传 |
| 术语表 | 翻配 | 行内键值对列表，上限 20 | 与「外部字幕 URL」**互斥**：一侧有内容另一侧置灰并提示 |
| 外部字幕 URL | 翻配 | 文本输入 | 同上互斥；格式 srt |
| 输出格式 / 采样率 | 分轨、翻配 | 下拉 | 同生成态；默认 mp3 / 不传 |

### 6.4 提示词与 `@音频N` 插入

- Seed 面板的 mention 选项由面板自己构造：audio ref 的 label 为 `音频N`（N = 该 ref 在 audio refs 中的序号），插入文本为 `@音频N `（**不是** `@A1`）；image/video ref 不提供 mention 选项（官方无 `@图片/@视频` 绑定语法）。
- 提示词占位按任务切换，并常驻提示「台词写进引号内」「时间码 `[起:止]` 行尾加 `<end_of_timestamp>`」。
- 提示词上限 10000 字符（计数显示；超限阻断并提示）。

## 7. 任务约束表（校验与置灰依据；与 skill 0.5.0 对齐）

| 任务 | 需要 refs | 允许的 ref 类型 | 本地 `+` 上传 | 音色 | 提示词 | 阻断条件（`validateSeedAudioTaskInput`） |
|---|---|---|---|---|---|---|
| `text_to_audio` | 无 | — | 隐藏 | 不显示 | 必填 | 任何 ref 存在；空/纯空白 prompt |
| `reference_audio` | 1–6 audio | audio（可含 localRefs） | `audio/*` | 可选，占 1 个名额 | 必填 | `audioRefs + (voice?1:0)` 为 0 或 >6；存在 image/video ref |
| `reference_image` | 恰好 1 image | image | `image/*` | 不显示 | 必填 | image 数 ≠ 1；存在 audio/video ref |
| `reference_video` | 恰好 1 video + 0–6 audio | video + audio | `video/*`（+可补 audio） | 可选，占 1 个名额 | 必填 | video 数 ≠ 1；存在 image ref；`audioRefs + (voice?1:0)` >6 |
| `separate_audio` | 不读 refs | — | 隐藏 | 不显示 | 必填（拆分策略） | 源为空；源类型非 audio；策略为空 |
| `dubbing_video` | 不读 refs | — | 隐藏 | 不显示 | **不得有** | 源为空；源类型非 video；目标语种为空；术语表 >20；术语表与外部字幕 URL 同填 |

- 阻断项以中文原因列在提示条（图 2 ⑦），生成/开始按钮置灰；**任何已挂载但当前任务不需要的 ref 都按阻断处理**（不静默忽略——避免「以为挂上去了其实没传」）。
- 校验只做客户端可判定的面；时长（2–30s/≤180s）、上游能力限制等由服务端/上游兜底并如实报错。

## 8. 纯函数与单测要求

1. `validateSeedAudioTaskInput`（web constants/seedAudio）：覆盖 §7 全表，每条阻断规则至少一正一反用例；**变异自检**：删除任一阻断分支 ⇒ 对应用例必红。
2. `buildSeedAudioGenerateOptions(data)`：按任务输出互斥字段（音色仅 `reference_audio`/`reference_video`；韵律参数仅生成四类；`watermark` 默认 false 且仅在 true 时输出；`taskType` 必带）；生成四类各一用例 + 非法任务返回 `null`。
3. `buildAudioTransformLaunch` 共享校验 helper（server）：分轨/翻配正反用例（prompt 必填/禁传、源类型、目标语种、术语表互斥与上限）；`startAudioTransform` 与 `startUserAudioTransform` 双入口复用同一 helper（接线断言：两处均调用）。
4. `useNodeGeneration.generateForNode` audio 分支：新增用例断言 Seed 模型时 `studioApi.generateAudio` 入参含 `taskType` 及参数、不含 `roles/scripts/instruction`；非 Seed design 入参逐字段不变（存量用例保留）。
5. 服务端 DTO 透传：`studio.controller` 路由单测（或既有 controller 测试模式）断言请求体的 `taskType/watermark/outputFormat/...` 进入 `studioService.generateAudio` 的 options。
6. `runAudioTransform`：派生动作含 `add_edge(anchor→派生)`；用户态入口含 `add_node` + `add_edge(源→锚点)`；`includeVideo:false` 时无成片节点动作；`includeVideo` 缺省时有成片节点动作。
7. 节点卡/检查器 UI 测试（mount）：无回执不渲染任何 Seed 变换元素（负向）；有回执时锚点卡摘要文案正确、检查器区列出轨道数、成片卡角标存在（正向）；变异自检：把条件反转 ⇒ 负向用例必红。
8. 路由分派测试：`entry.audioTasks` 非空 ⇒ 渲染 `SeedAudioDockPanel`；为空 ⇒ `AudioDockPanel`（不按 modelKey 字符串断言，用目录条目属性断言）。

## 9. 文件级改动清单

**新增**

- `apps/web/src/components/canvas/dock-studio/panels/SeedAudioDockPanel.vue`
- `apps/web/src/constants/seedAudio.ts`（+ `.test.ts`）
- `apps/web/src/components/canvas/dock-studio/shared/useDockLocalMediaUpload.ts`（或泛化既有 `useDockLocalImageUpload` 并保留导出兼容）
- `apps/server/src/agent/audio-transform.controller.ts`（`AudioTransformController`，AuthGuard）
- `apps/server/src/agent/audio-transform.launch.ts`（共享校验/启动参数 helper，+ `.test.ts`）
- 规格资产：`docs/superpowers/specs/assets/seed-audio-dock-panel-1-layout.svg`

**修改**

- `apps/web/src/components/canvas/dock-studio/DockStudioRouter.vue`：audio 分派按能力声明二选一。
- `apps/web/src/components/canvas/CanvasNodeAudio.vue`：锚点摘要行 + 音轨角标 + 检查器补传 `assetMeta`。
- `apps/web/src/components/canvas/CanvasNodeVideo.vue`：成片角标 + 字幕下载入口。
- `apps/web/src/components/media/MediaInspectorDrawer.vue`：「Seed-Audio 变换」区（读 `assetMeta.seedAudioTransform`）。
- `apps/web/src/services/studio-api.ts`：`AudioGenerateOptions` + 新增 `startAudioTransform(dto)` 客户端方法。
- `apps/web/src/composables/useNodeGeneration.ts`：audio 分支按能力走 `buildSeedAudioGenerateOptions`。
- `apps/server/src/studio/studio.controller.ts`：`GenerateAudioDto` 补字段 + controller 透传。
- `apps/server/src/agent/agent-canvas-tools.service.ts`：`runAudioGeneration` 参数回退读取；`startAudioTransform` 共用 helper 并补 `add_edge(源→锚点)`；`runAudioTransform` 补 `add_edge(锚点→派生)`；新增 `startUserAudioTransform`。
- `apps/server/src/agent/agent.module.ts`：注册 `AudioTransformController`（若放 agent 模块）。
- 相关测试文件（见 §10）。

## 10. 测试策略与验收标准

**测试层次**：纯函数单测（§8.1–8.3）→ composable 单测（§8.4）→ 服务端 controller/service 单测（§8.5–8.6）→ 组件 mount 测试（§8.7–8.8）→ 类型检查（`tsc --noEmit` 三包）→ 构建。前端设计令牌测试（`design-token.test.ts`）与相关静态契约必须同跑。

| 编号 | 验收标准（可判） |
|---|---|
| AC-1 | 模型条目声明 `audioTasks` 的 audio 节点渲染 `SeedAudioDockPanel`；否则渲染 `AudioDockPanel`；两面板切模型可互转（单测） |
| AC-2 | 六个任务 chip 齐全且分两组；切任务后参考条的 `+` 上传 `accept` 随之变化（`audio/*` / `image/*` / `video/*` / 隐藏） |
| AC-3 | §7 表中每条阻断条件都有对应提示条文案且按钮置灰（正反用例齐） |
| AC-4 | 参考音频任务：audio refs 芯片按顺序显示「音频1…」，拖拽排序更新 `refOrder`；音色计入 ≤6 名额（`audioRefs=6` 且选了音色 ⇒ 阻断） |
| AC-5 | 点参考芯片「@」插入 `@音频N `；提示词区不含 `@A1` 插入路径 |
| AC-6 | 生成态提交的后端入参（`studioApi.generateAudio`）含 `taskType` + 非默认参数；`watermark` 未开时不带 `watermark: true` |
| AC-7 | 翻配提交后服务端创建锚点 audio 节点 + `add_edge(源视频→锚点)`；完成后派生成片 video + 音轨节点，且 `add_edge(锚点→成片)`、`add_edge(锚点→音轨)`；`includeVideo:false` 无成片节点 |
| AC-8 | 分轨完成后派生 N 个音轨节点并连边；源音频节点 data 未被改写（url/status 不变） |
| AC-9 | 锚点卡显示「分轨 · N 轨」/「翻配 · 语种 · 成片」摘要并可定位派生节点；无回执时节点卡与检查器零 Seed 变换元素 |
| AC-10 | `pnpm --filter ... test` 相关套件、三包 `tsc --noEmit`、`verify-spec-figures` 全绿 |

## 11. 风险

| 风险 | 说明与缓解 |
|---|---|
| DTO 补齐遗漏 | `studio.generateAudio` 的 options 类型已含字段但 controller 未传；实现时以单测钉死每个字段透传，防「前端发了服务端收不到」 |
| agent 路径加边改变既有行为 | `startAudioTransform` 补 `add_edge(源→锚点)` 会改变 agent 变换动作图；先跑既有 `audio-post`/transform 相关测试，逐条评估失败是否预期；若不希望影响 agent 路径，则边只在用户态路径加（待实现时以最小回归面为准） |
| 锚点重复节点 | 用户态变换会多一个锚点 audio 节点（承载进度/回执）；符合「源不替换」裁决，且与 agent 路径同构 |
| 并发/重复点击 | 按钮本地 busy 防连点；同一源重复发起会产生多个任务锚点（v1 不阻止，按独立任务计费；如需要可后续加去重） |
| 音频/视频本地上传 | `persistMediaUrl`/上传服务对 audio/video MIME 的支持需实现前核实；不支持则 `+` 仅保留图片/音频中已支持项并在提示条说明「从画布连线挂载」 |
| 30 语种码表 | 仓内无现成清单；实现前按官方文档核对后落 shared 常量，不凭记忆写 |
| 计费文案 | 定价档未拍板；面板**不显示积分、不显示 BYOK 徽标**（2027-01-01 用户裁决），保持与既有 `AudioDockPanel` 底部动作条一致 |
| 布局遮挡 | 自动派生节点按固定偏移布局，可能与既有节点重叠（与现有 worker 同风险）；沿用现状，不回退为整图重排 |

## 12. 后续包（本包外）

- **P3-a 视频节点侧快捷入口**：选中 video 节点时在工具行/检查器给「翻配」入口（复用同一 `POST /audio-transform/start`）。
- **P3-b 变换任务去重/取消**：同源并发去重、任务取消与退款联动。
- **P3-c 定价档落地**：定价档（按秒/按轨或免费 BYOK）拍板后，面板底部补真实计费信息。
- **P3-d 音频上传/素材库选择**：`+` 支持从资产库选音频而非仅本地上传。

## 13. 配图规范自检

实现/合并前在仓库根运行：

```
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-31-seed-audio-dock-panel-design.md
```

（本规格起草时已按 SPEC-CONVENTIONS 逐条核对：图号 1–5 连续、每图有图注且正文引用、mermaid 标签加引号且无 `<br/>` 且每图 ≤12 节点、视觉稿为自绘 SVG 并带编号图例。自检输出在评审记录中附。）
