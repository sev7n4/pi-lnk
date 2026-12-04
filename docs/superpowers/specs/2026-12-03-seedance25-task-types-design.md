# Seedance 2.5 draft/edit/extend 任务接入 设计规格（第3刀）

日期：2026-12-03 ｜ 分支：`feat/seedance25-tasks` ｜ 前序：#1054（agnes 归位）、#1056（统一判据第1刀）

## 0. 等价物检索结论（第一原则）

| 需求 | 既有等价物 | 结论 |
|---|---|---|
| 容量上限（图30/视频10/音频10） | `profile.max*Refs` + `clampVideoGenerationInput`（已通用） | **复用**，只填 2.5 profile 数值 |
| 视频/音频/图参考请求体 | apimart `video_urls`/`audio_urls`/`image_with_roles` | **复用** |
| 任务类型显式表达 | 上游 `omni_reference_task_type` 参数 | **净新增**（上游独有，无内部等价物） |
| draft 样片两阶段 | 上游 `draft=true` | **净新增**（上游独有） |
| 前置条件校验 | `videoModeForbidsAspectRatio` + generationDiagnostics 中文文案 | **模式复用**（新谓词 + 新文案） |
| 判据接线 | `resolveNativeVideoMode`（#1056） | **扩展** taskType 维度，不另造判据 |
| fail-closed 能力门 | `NativeVideoModeDecision.supported` | **复用** |

## 1. 上游语义（火山引擎 LAS，专项规格附录已核实）

- `omni_reference_task_type`: `auto`(默认) / `reference` / `edit` / `extend`。
- `draft=true`：样片两阶段（2.5 独有）。
- `edit`：**必须** 有 `reference_video`、`ratio=adaptive`、`duration=-1`。
- `extend`：**必须** 有 `reference_video`、`ratio=adaptive`。
- 容量：图 1–30、视频 ≤10（单段 2–30s、总 ≤30s）、音频 ≤10；2.5 支持纯音频参考。
- 分辨率：2.5 支持 4K/30s；2.5 Flash 仅 480p/720p。

## 2. 关键决策

### D1：不扩 `VideoGenerationMode` 枚举
专项规格 §178 已定调：**编辑/延长/样片属于任务类型，不是参考媒体模式问题**。
⇒ edit/extend 用独立显式字段 `videoTaskType` 表达，`videoMode` 仍走 `reference_to_video` 语义通道。
理由：避免 UI 枚举、DTO、判据、诊断文案四面开花；且 `edit/extend` 与 `reference_to_video` 共享同一请求体骨架（references）。

### D2：判据内聚（单一真相源）
`resolveNativeVideoMode` 新增 L1.5 taskType 分派：
- `input.taskType ∈ {edit, extend}` → 能力门（`cap.supportedTaskTypes` 含该值）→ `nativeMode: 'edit' | 'extend'`；
- 模型无 `supportedTaskTypes`（含 seedance-2.0 全系）→ `supported:false` + 中文可操作错误。
- `NativeVideoMode` 扩 `'edit' | 'extend'`；`NativeVideoModeCapabilities` 增 `supportedTaskTypes?: string[]`。

### D3：前置条件校验 fail-closed（新谓词，模式复用 videoModeForbidsAspectRatio）
`videoTaskTypePreconditions({ taskType, videos, ratio, duration }) -> string | null`：
- edit：`videos<1` → 「编辑任务需要至少 1 条参考视频」；`ratio!=='adaptive'` → 「编辑任务画幅须为自适应(adaptive)」；`duration!==-1` → 「编辑任务时长须为 -1（跟随参考视频）」。
- extend：`videos<1`；`ratio!=='adaptive'`（duration 允许 -1）。
- 校验位置：adapter（buildVideoProviderOptions 入口，与既有校验同层），不满足直接 throw（同 reference_to_video 超限的既有行为）。

### D4：draft 是成本/质量开关，不是模式
`draft?: boolean` 从 `videoSettings` 透传 → providerOptions.draftPreview → body.draft=true。
能力门：`cap.supportsDraftPreview`，不支持时 reject「当前模型不支持样片模式」。

### D5：catalog + profile 双补
- `studioModelCatalog`：新增 `seedance-2.5`、`seedance-2.5-flash`（providerBinding 同 2.0，params 增 taskType/draft 标记）。
- `videoModelCapabilities`：seedance-2.5 家族 `supportsFirstFrame/FirstLastFrame/ReferenceToVideo/VideoRef/AudioRef=true`、`maxImageRefs=30`、`maxVideoRefs=10`、`maxAudioRefs=10`、`supportedTaskTypes=['auto','reference','edit','extend']`、`supportsDraftPreview=true`；Flash 限 480p/720p（allowedResolutions）。
- gateway id 解析：`doubao-seedance-2[.-]5` 归入 2.5 家族（沿用 2.0 的 family 判据模式）。

### D5.5（生产取证新增）：修正 seedance-2.0 能力声明缺口
2026-12-03 第2刀生产取证实锤：seedance-2.0 `supportsReferenceToVideo=false` 与上游文档矛盾
（专项规格附录 L167：2.0 支持 `reference_image`≤9 / `reference_video`≤3 / `reference_audio`≤3）。
第1刀 fail-closed 门把错误声明变成了硬拒（显式 reference_to_video 直接 throw）
与错误降级（2 图 image_to_video 落 `first_last` 而非 omni reference）。
⇒ 本刀把 2.0 全家族（2.0/2.0-min/2.0-fast/2.0-face）`supportsReferenceToVideo` 改为 `true`：
- 显式 reference_to_video → 放行，走既有 `image_urls` 通道（与上游 omni-reference 一致）；
- 2 图 count 兜底 → `reference`（对齐 agnes #1054 的多图语义）。
回归锁：判据矩阵 + adapter 两用例。

### D6：透传链
`VideoStartBody.videoTaskType/draft` → canonical request → adapter → `providerOptions.omniReferenceTaskType/draftPreview` → apimart body `omni_reference_task_type`/`draft`。
meta：`effectiveNativeMode='edit'|'extend'`、`modeReason='task:edit'` 等、`draftPreview` 可观测。

## 3. 边界与非目标

- UI 不动（API/agent 工具先行；UI chip 后续刀）。
- 视频参考「单段 2–30s、总 ≤30s」时长约束：本刀只做数量 clamp，时长约束列 follow-up（需引用视频元数据，信号源不在本刀范围）。
- agnes 音视频参考（第4刀范围）不碰。
- 2.0 家族行为零变化（无 supportedTaskTypes ⇒ taskType 一律 fail-closed 拒绝，含回归锁）。

## 4. 验证门

- TDD 红→绿：判据矩阵（edit/extend × 能力有无 × 前置条件 × draft）+ adapter 校验 + provider body + 2.0 回归锁（taskType 被拒）。
- 四处变异自检转红后恢复。
- shared/agent 全量 + 两包 tsc + CI 全绿。
- 生产取证（合并部署后）：容器 import dist 断言 edit/extend 判据与 body 构造；真实 edit 任务复测留待有参考视频素材的会话。

## 5. 生产复测缺陷与热修（2026-12-04 附录，只追加）

生产复测（master `6435f623`，镜像 `lnkpi-api:6435f623…`）三连实测：

| 用例 | 结果 | 判据 |
| --- | --- | --- |
| extend（body 路径，1 视频参考+adaptive） | ✅ 记录 `cmx8noapt0011ue01jl0mne8y` | `effectiveNativeMode=extend`/`modeReason=task:extend`/`nativeParams.omni_reference_task_type=extend`/`refWire=apimart_multimodal` 全中；终态 failed=上游 `model_not_found`（`doubao-seedance-2.5` 网关分组未开通，环境性非缺陷） |
| draft（text_to_video） | ✅ 记录 `cmx8np40q001bue01dbe6ux2a` | `nativeParams.draft=true` 落库、无 taskType 串扰 |
| edit（duration=-1） | ❌ HTTP **500** | 日志实锤 `编辑任务时长须为 -1`：canonical 折叠层把 -1→5，前置条件必然拒绝 |

### D-H1 canonical 折叠层吃掉 `duration=-1`（计划外缺口）

`buildCanonicalVideoRequestFromBody`（server）与 `pickDuration`（shared，node 路径）均为
「`n > 0` 否则折 5」，规格只覆盖到 clamp 层（T6）——canonical 层是盲区。edit 上游契约
`duration=-1`（跟随参考视频）经 video/start 全链不可达；测试各层孤立通过、全链组合无覆盖，
属「分层单测全绿但集成死路」典型。

**修复（server-only，shared/node 路径不动——node 路径尚无 taskType 来源，前端接线留后续刀）：**
`videoTaskType ∈ {edit, extend}` 且 `body.duration === -1` 时保留 -1（规格 D-H1：extend 亦允许 -1）；
其余行为逐字节不变（非 edit/extend 的 -1 仍折 5，回归锁）。

### D-H2 门禁裸 Error → HTTP 500

adapter 三处门禁（L0 统一判据拒绝、taskType 前置条件、draft 能力门）抛裸 `Error`，
service 仅包 `Seedance1xUnsupportedError` ⇒ 用户输入类拒绝落 500。

**修复：** 新增类型化域错误 `VideoGenerationGateError extends Error`（agent 包导出），
三处门禁改抛；service catch 扩为 `instanceof Seedance1xUnsupportedError || VideoGenerationGateError`
→ `BadRequestException(err.message)`。语义与既有 refPreflight/白名单拒绝（400）一致；
unifiedMode 拒绝（第1刀既有行为 500）顺带归位为 400，属缺陷修复面而非行为回归。

### 验证门（热修）

- TDD 红→绿：canonical 保留 -1（edit/extend）+ 非扩散回归锁（其他 taskType 的 -1 仍折 5）；
  三处门禁 instanceof 断言；service 包装断言。
- 变异自检：preserve 条件翻转、instanceof 去除，各自转红后恢复。
- shared/agent/server 相关测试 + 三包 tsc + CI 全绿后暂停，合并-部署待单独授权。
