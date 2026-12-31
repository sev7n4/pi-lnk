# 规格：短剧分镜脚本结构化表单（剧本 → 分镜，S5 分镜的录入契约）

状态：**已拍板 · 可进入实施计划**（2026-12-31 语义对齐稿 + 当日 Q1–Q7 全部裁决；其中 Q3「分镜镜头景别/运镜推理」与 Q7「资产批量派发」按裁决**另立规格**，见 §12.1 移交清单）。**2026-12-31 二次裁决**：Q2 改为「补镜头、不要求 Σ=单集时长、不显示差额」；Q4 改为「**放开 `<8s` 分段**（取消按 duration 的禁令，改以每段 1 秒密度做软建议）」——详见 §12.3。
前置：
- `2026-12-26-storyboard-beat-group-form1-design.md`（已上线：Beat 时间轴 + `V01·Sxx` 分组 + `validateStoryboardTable`）
- `2026-12-26-multishot-video-node-form2-design.md`（待立项：一节点多硬切镜头，**本规格只做数据准备，不启用形态2**）
- `2026-12-27-seven-step-creation-chain-architecture-design.md`（七步链：本规格属 S5 的输入/编辑面，不改阶段序列）
- `2026-12-28-seven-step-chain-p3-design.md`（S5 发现走 `data.storyboard` 数据驱动）
- `2026-12-07-drama-shot-duration-capability-design.md`（`duration.max` 能力接线，本规格复用）
- `2026-12-07-multi-beat-long-shot-design.md`（长镜头分段变体）
- 用户 2026-12-31 语义对齐原文（分镜 / 分镜镜头 / 台词旁白 / 音效 / 光影运镜五条规则）

分支约定：实现走 feature 分支 + PR + squash merge；**合并 / 部署 / 生产取证 / 复测需单独授权**。本规格只落文档，不改生产。

---

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档只含**结构图**（Mermaid 内嵌），无视觉稿：表单布局细节留待实施计划阶段按 `docs/design/Design_system.md` 墨流 Ink Flow 令牌出组件稿。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 集 → 分镜 → 分镜镜头 → 六个内容通道的层级关系 | §1.2 | 对齐「分镜=视频节点、分镜镜头=时间线区间」的语义，避免与既有 Shot/Shot ID 混淆 |
| 图 2 | 内嵌 Mermaid | 结构化表单 → 校验 → 派生镜头表 → 既有 S5/S6 契约与下游资产/提示词的数据流 | §5.1 | 确认单一真源、派生投影与两条下游消费路径，防止双写与假绿 |

## 1. 语义对齐（先定词，再定契约）

### 1.1 术语表（本规格唯一口径）

| 术语 | 英文/字段 | 定义 | 对应既有代码概念 |
|---|---|---|---|
| **集** | Episode | 分镜脚本的规划范围。一集有**单集时长** `durationSec`（秒） | S4 的 `EPnn 剧本` 节点；篇幅约束见 `ChainLengthProfile.episodeDurationSec` |
| **分镜** | Unit（表中一行） | **一次视频生成单元 = 一个视频节点**。字段：分镜号、时长、剧情描述、光影氛围、运镜、台词/旁白、音乐音效 | 既有镜头表的 `Vxx` 分组；S6 `DeliveryClip`（`role=Vxx`）；**不是**既有 `Sxx` 行 |
| **分镜镜头** | Beat（分镜内时间线段） | 一个分镜按时间线拆出的子段 `[t0,t1]`，**每段单独携带**剧情描述 / 光影氛围 / 运镜 / 台词旁白 / 音效 六个内容通道 | 既有 Beat 时间轴；序列化后 = 一行 `Vxx·Sxx`（Shot ID 行）；结构上 **extends `VideoPromptPresetTimeSegment`** |
| **分镜数** | Unit count `N` | 本集**视频节点数量** = 分镜行数；由单集时长与目标模型时长能力决定（§6.1） | S6 `clips.length` |
| **分镜时长** | `unit.durationSec` | 该分镜对应视频节点的**生成参数时长**（`video_duration`）；也是该分镜全部「分镜镜头」区间之和 | `DeliveryClip.durationSec` |
| **分镜镜头时长** | `beat.endSec - beat.startSec` | 该时间段占用的秒数；同一分镜内必须连续、不重叠、从 0 起、末段收在 `unit.durationSec` | `VideoPromptPresetTimeSegment` 的 `startSec/endSec` |

> ⚠️ **命名冲突预告**：既有 `drama-storyboard` skill 把一行叫「镜头（Shot）」，`Sxx` 是镜号。新语义下**分镜 ≠ 镜头**：分镜是视频节点，分镜镜头是时间线段。本规格的机读字段一律用 `unit`（分镜）与 `beat`（分镜镜头），⛔ 不新增 `shot` 字段指代分镜；UI 文案一律用「分镜 / 分镜镜头」，截图底部「镜头数」「＋ 添加镜头」应改为「分镜数」「＋ 添加分镜」。

### 1.2 层级与五个硬规则

见 图 1：**一个分镜对应一个视频节点；分镜内部按时间线拆成若干分镜镜头；六个内容通道是每个分镜镜头的字段，而不是各自独立的一条时间轴。**

```mermaid
flowchart TD
  E["集 Episode / 单集时长"] --> S["分镜 Unit / 1 个视频节点 / 分镜时长"]
  S --> B["分镜镜头 Beat / 时间线区间 t0-t1"]
  B --> F1["剧情描述 action"]
  B --> F2["光影氛围 lighting"]
  B --> F3["运镜 camera"]
  B --> F4["台词 / 旁白 dialogue"]
  B --> F5["音乐音效 sound"]
```

*图 1 · 语义层级：分镜是一行一视频节点，分镜镜头是该节点内的时间线区间，五个内容通道共享同一条主时间轴。*

**硬规则（逐条落到 §6 校验与 §7 判据）：**

1. **①切分规则（分镜数 = 视频节点数）**：按**集**规划。给定单集时长 `T` 与目标视频模型的能力（`resolveVideoModelCapabilities` 的 `minDuration / maxDuration / allowedDurations`），**默认方案**产出 `N` 个分镜与各自时长 `D_i`，满足 `N = min{ n | 存在合法 D_1..D_n, ΣD_i = T }`、每个 `D_i` 是模型合法时长、`ΣD_i = T`。**分镜数 = 调用的视频节点数**，`D_i` 直接作为该视频节点生成参数的时长。
   - ⚠️ **`ΣD_i = T` 只是默认方案的求解目标，不是硬校验（Q2 二次裁决）**：用户可增删分镜、改时长，**不要求各分镜时长总和等于单集时长**；`script.durationSec` 退化为**规划目标/展示值**，⛔ 不设 `episode_duration_mismatch` 这类等值校验、⛔ 底栏不提示差额。
   - 算术校核：用户举例「3×60/12=45」按单集 3min 计应为 **15 个/集**（180÷12），若为 3 集则全剧 45 个；本规格按**每集独立规划**，`N = ceil(T / Dmax)` 只是连续时长档位下的最小解（离散档位需按 §6.1 可行性求解）。
   - **单集时长 `T` 的来源（Q1 裁决：项目已有该能力，不新增、不改 profile）**：`T` 是**用户给定的实例值**——用户未指定时由既有 `ask_user` 参数卡推荐（`skills/drama-script-writing` 步骤 1 的 `duration` 题，短剧推荐 `60–90 秒/集`，来自 `CHAIN_LENGTH_PROFILES.drama_short.episodeDurationSec`），用户可选推荐项**也可自定义填写**（如 2–3 分钟）。⛔ 本规格**不改** profile 数值 / skill 散文 / `verify-drama-length-profile-contract` 门禁；profile 只作**推荐区间**，不作合法区间 ⇒ 自定义时长落在区间外**仅提示不阻断**。每集独立（`script.episode` + `script.durationSec`）。
2. **②分镜镜头规则**：每个分镜**必须**拆成 ≥1 个分镜镜头，用时间线区间表达；区间写法 `0s-2s`、`2.5s-4.5s`（兼容 `[0-2s]` / `0–2s`）；**同一分镜内全部区间连续、不重叠、从 0 起、末段终点 = 该分镜时长**（`Σ(end-start) = durationSec` 由连续性自动保证，不单独放行缺口）。分镜镜头**不得跨分镜**（一个时间段只属于一个视频节点）。
3. **③台词/旁白规则**：每个分镜镜头的 `dialogue` 是数组，每条必须显式标 **`dialogue`（对白）/ `monologue`（独白）/ `narration`（旁白/解说）** 三型之一；**对白四要素**（Q6 裁决）：**谁说什么**（`speaker` + `text`）、**是独白还是对话**（`kind`；`monologue` 还必须写 `inner` 显式区分「内心独白（画外心声，口型不动）」与「出声自语」）、**对话对象是谁**（`addressee`，可写人名 / `众人` / `镜头外`）、**站在什么位置**（`speakerPosition`，如「画面左侧，背对镜头」；**同一分镜镜头内 ≥2 条非旁白台词时每条必填**，单人台词可选）。**没有对白/旁白 = 空数组**，UI 仍显示时间区间行但内容留空；⛔ 不得把台词写进剧情描述冒充已标注。
4. **④音效规则**：每个分镜镜头的 `sound` 是数组（同段可多轨并存：`sfx` 动效 + `ambience` 环境底噪 + `bgm` 配乐），按时间线逐段描述；每条 `kind ∈ {sfx, bgm, ambience, silence}`（动效 / 配乐 / 环境氛围 / 设计性静默）；细节写入自由文本 `description`（闭集只表达**轨道**，不表达音色）；无音效 = 空数组；**`silence` 语义收紧为「主动留白」**（关键反转前的静默点：该区间无对白、无动效、无配乐，含 BGM 骤停）——它是一条**设计声明**而非「没写」，故与其它 cue **互斥**（同段含 `silence` 时不得再写其它 cue，校验 `sound_silence_conflict`）。
5. **⑤光影与运镜规则**：**每个分镜镜头**的 `lighting`（光影氛围）与 `camera`（运镜）都是必填非空字段，严格挂在该分镜镜头的时间区间上；⛔ 不允许「整个分镜只写一条运镜」或把运镜并进剧情描述。**但「镜头内多硬切 + 按剧情节奏推理景别/机位/运镜」不在本规格范围**（Q3 裁决）：本规格只负责把逐分镜镜头的 `camera`/`lighting` **结构化承载下来**，推理与生成侧能力另立规格（§12.1 H-1）。
6. **⑥`<8s` 分镜照样逐段下发（Q4 二次裁决：放开分段）**：**删除** `validateVideoPromptPreset` 的「`duration<8` 禁写 `timeSegments`」禁令；任何合法时长的分镜都按 beat 逐段写 `timeSegments`（`composeUnitMotionSegments` **恒返回分段**，不再有 `null` 分支）。护栏从「按时长封禁」改为「**按段密度软建议**」：`validateStoryboardScript` 给出 `warnings`（不阻断）——平均每段不足 1 秒时提示「段过密，模型可能丢段」。理由与证据见 §12.3。

### 1.3 表单列与结构化字段对照

| 表单视觉列（截图） | 字段 | 归属 | 必填 | 说明 |
|---|---|---|---|---|
| 表头「画面风格」 | `visualStyle` | 脚本级 | 否 | 文本；不替代 `videoPromptPreset` 的风格 label 白名单 |
| 表头「画面比例」 | `aspectRatio` | 脚本级 | 是（默认项目统一比例） | 如 `16:9` / `9:16`，需在模型 `allowedAspectRatios` 内 |
| 表头「音乐风格」 | `musicStyle` | 脚本级 | 否 | 文本，供配乐/音效设计参考 |
| 分镜号 | `unit.unitId` | 分镜 | 是 | 每集从 `01` 起两位编号（允许三位），唯一；映射 `V{unitId}` |
| 时长 | `unit.durationSec` | 分镜 | 是 | 数值秒；必须是目标模型合法时长 |
| 剧情描述 | `beat.action` | 分镜镜头 | 是 | 复用既有 `VideoPromptPresetTimeSegment.action` 字段名，可直接喂区间校验器 |
| 光影氛围 | `beat.lighting` | 分镜镜头 | 是 | 光源/色温/情绪变化 |
| 运镜 | `beat.camera` | 分镜镜头 | 是 | 景别/角度/运动/动机的自由描述 |
| 台词/旁白 | `beat.dialogue[]` | 分镜镜头 | 否（可空） | `{kind, speaker?, addressee?, speakerPosition?, inner?, text}`；UI 前缀 `台词 · 许曼 → 顾砚辞（画面右侧）：` / `独白 · 沈知意（内心）：` / `旁白：` |
| 音乐音效 | `beat.sound[]` | 分镜镜头 | 否（可空） | `{kind, description}`；`silence` 允许空描述且与其它 cue 互斥 |

## 2. 目标与范围

### 2.1 目标（三条，均可验收）

1. **录入即结构化**：分镜脚本以结构化表单录入/编辑，落地为 `@lnkpi/shared` 的确定性契约 `StoryboardScript`；单集时长 + 目标模型能力 → 分镜切分方案（分镜数、每分镜时长）可确定计算，不靠模型自报秒数。
2. **一份真源、两路消费**：结构化脚本是**编辑面真源**，确定性序列化出既有 11 列镜头表供 S5 机检与 S6 `storyboardToClips`（**零改动既有编译链**）；同时直接作为下游「资产管理（资产表/资产图）」与「分镜提示词 / motion 时间分段」的输入契约。
3. **规则机检**：§1.2 五条硬规则全部有纯函数校验与变异自检；非法保存被阻断且指名分镜号 / 分镜镜头区间与原因。

### 2.2 明确不做

- 不新建生成引擎、不新增视频/音频模型、不改 `DeliveryPlan` / `DeliveryExecution` 4 步语义、不开 `VIDEO_TIMELINE_RENDER_ENABLED`。
- **不新增七步链阶段**：本规格属 S5「分镜」的录入/校验面；不新增 S6 之前的新阶段。
- **不含「下一步：资产管理」的资产批量派发**（Q7 裁决）：从分镜表推理资产清单（角色三视图 + 音色 / 场景 / 道具）→ 批量调图片、音频节点写提示词 → 批量提议生成 → 回填 `assetNodeIds/nodeBindings` —— 全部**另立规格**（§12.1 H-2）。本规格只负责产出它要消费的结构化输入（`StoryboardScript` + `deriveAssetPromptInput`）。
- **不含「分镜镜头景别/机位/运镜的节奏推理」与形态2（多硬切）启用**（Q3 裁决）：本规格只承载逐分镜镜头的 `camera`/`lighting` 结构化字段，**不**启用 `multiShot`、**不**改 `validateVideoPromptPreset` 的节奏互斥（快切族 rhythm 与 `continuousTake` 互斥），景别/机位（平视/仰视/近拍/跟拍/过肩/推拉摇移环绕）× 节奏（一镜到底/蒙太奇快切/升格变速/抽帧拖影/正反交替/渐进加速）的**推理与生成能力另立规格**（§12.1 H-1）；本规格把数据契约定到「形态2 可无损承载」。
- 不改 `S1–S4` 阶段锚点、不改 `needs_repair` 重入语义、不做跨项目资产库、不做多用户协作。
- 不改常驻提示词规则（`prompt-registry` 静态段预算已满）；不改 `commercial-video-planning`。

## 3. 与既有规格/实现的关系（显式）

| 既有项 | 关系 | 说明 |
|---|---|---|
| S5 11 列镜头表（`validateStoryboardTable`） | **兼容并复用，不废弃** | 结构化脚本**序列化**为 11 列 markdown（一分镜镜头一行 `Vxx·Syy`），既有校验器与 S6 编译器原样消费；旧写法（纯 markdown、无 `script`）继续合法 |
| `storyboardToClips`（S6） | **零改动** | 一个 `Vxx` 分组 = 一个 `DeliveryClip`；`durationSec = 分镜时长`、`beats = 全局偏移后的剧情描述` ⇒ `clips.length === units.length` 天然成立 |
| S5 机检 `verifyStoryboardMachineCheck` | **扩展** | 有 `data.storyboard.script` 时追加 `validateStoryboardScript` 与「序列化表 == `content`」漂移校验；无 `script` 走原逻辑 |
| 七步链 S5 发现（`data.storyboard` 数据驱动） | **复用** | 表单保存是生产上往 `data.storyboard` 写入的**真实用户动作**（此前只有 directive 注入路径），不新增阶段不新增端点 |
| `validateTimeSegmentIntervals` / `TIME_SEGMENT_MARKER` | **复用 + 一处必要扩展** | 区间校验器直接吃 `StoryboardBeat[]`（因为 extends `VideoPromptPresetTimeSegment`）；`TIME_SEGMENT_MARKER` 当前只认整数秒（`(\d+)`），**必须扩展到小数**（`2.5s-4.5s`），并补既有消费方回归 |
| `validateVideoPromptPreset` 的 `duration<8` 禁写 timeSegments | **改（Q4 二次裁决）** | 删除该禁令（`duration<8 && hasSegments ⇒ fail` 分支整条移除）；`duration>=8 && continuousTake=true` 时必须给分段的口径不变；`<8s` 有分段时照常跑 `validateTimeSegmentIntervals` 连续性校验。上游原规格 `2026-12-01-professional-video-prompt-preset-design.md` §4.6 第 4 条加变更注；`skills/drama-motion-video` 同步删「短镜禁止写时间分段」 |
| 形态2 多硬切 | **仅数据准备（Q3 裁决）** | 每分镜镜头独立 `camera` 使形态2 可表达；本期不下发 `multiShot`、不承诺硬切生成质量；景别/机位/运镜的节奏推理另立规格（§12.1 H-1） |
| 篇幅参数 `ChainLengthProfile` | **不改数值（Q1 裁决）** | `drama_short.episodeDurationSec = 60–90s` 继续作**推荐区间/卡片默认选项**；本集实际时长以用户选择或自定义为准，落 `StoryboardScript.durationSec`；不改 profile、不改 skill 散文、不改 `verify-drama-length-profile-contract` 门禁 |
| 音频资产分类 `AudioKind = 'voice' | 'design' | 'music'` | **映射复用，不新建模型分类** | `dialogue/narration` → `voice`（旁白同 voice）；`sfx/ambience/silence` → `design`；`bgm` → `music`（见 §8.3） |

## 4. 第一原则：等价物检索结论表

| # | 候选新增物 | 检索到的等价物（回代码核实） | 结论 |
|---|---|---|---|
| 1 | 时间段正则 | `anchorPhraseContract.ts:24` `TIME_SEGMENT_MARKER`（`[0-4s]` / `0–4s：`）已是单一真源，但只匹配整数秒 | **扩展不新建**：正则数值组改 `(\d+(?:\.\d+)?)`，共享给 beat 解析与 preset |
| 2 | 区间连续性/覆盖校验 | `videoPromptPresetContract.ts:174` `validateTimeSegmentIntervals(segments, duration)`（从 0 起、连续、不重叠、末段收在 duration） | **不新建**：`StoryboardBeat extends VideoPromptPresetTimeSegment` ⇒ 直接调用；仅把相等判断改 λ 容差（浮点） |
| 3 | 分镜镜头结构 | `VideoPromptPresetTimeSegment = { startSec, endSec, action }` | **复用字段名**：`StoryboardBeat` 在其上加 `lighting/camera/dialogue/sound`，零转换喂 preset |
| 4 | 分镜分组与编译 | `parseStoryboardShotId`（`V01·S01`）、`validateStoryboardTable`、`storyboardToClips` | **接线**：`unitId` → `V{unitId}`，一个分镜镜头序列化为一行 `Vxx·Syy`；S6 一行不改 |
| 5 | 模型时长能力 | `resolveVideoModelCapabilities(modelKey, gatewayModelId)` 返回 `minDuration/maxDuration/allowedDurations` | **不新建表**：切分算法只吃能力对象，数字 SSOT 留在 `@lnkpi/shared`；skill 不硬编码 12s |
| 6 | S5 机检输入载体 | `node.data.storyboard`（`ChainStoryboardMeta`：`table/modelKey/gatewayModelId/assetNodeIds/nodeBindings`） | **扩展可选 `script`**：零 DB 迁移、零新节点类型；无 `script` 兼容旧表 |
| 7 | 画布写通道 | `PATCH /api/sessions/:id/canvas`（`update_node`）；`storyboard` 不在 `SERVER_OWNED_NODE_DATA_KEYS` | **复用既有唯一写通道**，不新造端点、不新造写接口 |
| 8 | 音频 kind | `studioModelCatalog.ts:7` `AudioKind = 'voice' | 'design' | 'music'`；`drama-audio-design` 按 kind 分三类 | **映射复用**：脚本侧 `dialogue/narration/sound.kind` 映射到既有 `run_audio_generation` 三类，不新建音频模型分类 |
| 9 | 下游提示词 preset | `VideoPromptPresetData.timeSegments` + `validateVideoPromptPreset` | **复用**：`composeUnitMotionSegments` 产出既有 `VideoPromptPresetTimeSegment[]`；遵循既有硬门（§8.2） |
| 10 | 表单 UI | 全仓检索「分镜脚本编辑 / 光影氛围 / 资产管理」仅命中文档（无既有组件） | **必须新建**（无等价物）；但只做录入控件，复用 `design-tokens.css` L2/L3 令牌与既有画布节点 PATCH 通道 |

> 结论：**缺的是「结构化录入契约 + 表单 + S5 机检扩展」三件**，生成/编译/执行全在既有链路上接线；不新造模型、不新造阶段、不新造节点类型、不新造存储表。

## 5. 架构与契约

### 5.1 数据流总览

见 图 2：结构化脚本是编辑面真源；序列化产物（11 列镜头表）进入既有 S5/S6 契约；资产管理与分镜提示词**直接读结构化脚本**，不再反向解析 markdown。

```mermaid
flowchart LR
  A["分镜脚本表单 StoryboardScript"] --> B["validateStoryboardScript"]
  B -->|非法| E["阻断保存 / 指名分镜号与区间原因"]
  B -->|通过| C["serializeStoryboardScriptToTable"]
  C --> D["S5 镜头表文本 content"]
  A --> M["data.storyboard.script"]
  D --> G["validateStoryboardTable 既有契约"]
  G --> H["storyboardToClips 既有 S6 编译"]
  A --> I["资产管理：资产表 / 资产图"]
  A --> J["分镜提示词 / motion 时间分段"]
```

*图 2 · 结构化表单经校验后分两路：序列化出 11 列镜头表喂既有 S5 机检与 S6 编译器；结构化本身直接喂下游资产拆分与分镜提示词，避免下游再解析 markdown。*

### 5.2 结构化契约（`packages/shared/src/storyboardScriptContract.ts`，新增）

```ts
/** 分镜脚本结构化契约 v1（web-safe 纯类型 + 纯函数；零 IO、零 DB）。 */
export const STORYBOARD_SCRIPT_VERSION = 1 as const

/** 台词三型（Q6 裁决）：对白 / 独白 / 旁白。 */
export type StoryboardSpeechKind = 'dialogue' | 'monologue' | 'narration'

export interface StoryboardDialogueLine {
  /** 必须显式区分 对白 / 独白 / 旁白（§1.2 规则③） */
  kind: StoryboardSpeechKind
  /** 说话人：dialogue / monologue 必填；narration 可省（缺省即「旁白」） */
  speaker?: string
  /** 对话对象（仅 dialogue 必填，非空）：人名 / 「众人」 / 「镜头外」 */
  addressee?: string
  /** 站位与朝向（如「画面左侧，背对镜头」）：同一分镜镜头内 ≥2 条非旁白时每条必填 */
  speakerPosition?: string
  /** 仅 monologue 必填（boolean，禁留空暗示）：true = 内心独白（画外心声，口型不动）；false = 出声自语 */
  inner?: boolean
  text: string
}

export type StoryboardSoundKind = 'sfx' | 'bgm' | 'ambience' | 'silence'

export interface StoryboardSoundCue {
  kind: StoryboardSoundKind
  /** silence 允许空串（设计性静默）；其余 kind 必填非空 */
  description: string
}

/** 一个分镜镜头：结构上兼容 VideoPromptPresetTimeSegment（{startSec,endSec,action}）。 */
export interface StoryboardBeat extends VideoPromptPresetTimeSegment {
  /** 剧情描述 → VideoPromptPresetTimeSegment.action */
  action: string
  /** 光影氛围（必填） */
  lighting: string
  /** 运镜（必填） */
  camera: string
  /** 台词/旁白；空数组 = 本段无对白/旁白 */
  dialogue: StoryboardDialogueLine[]
  /** 音乐音效；空数组 = 本段无音效 */
  sound: StoryboardSoundCue[]
}

/** 一个分镜 = 一个视频节点 = 表单一行。 */
export interface StoryboardUnit {
  /** 分镜号：两位（或三位）数字字符串，如 '01'；每集从 01 起编 */
  unitId: string
  /** 分镜时长 = 该视频节点生成参数时长；= Σ(beat 时长) */
  durationSec: number
  /** 分镜镜头（≥1），覆盖 [0, durationSec] */
  beats: StoryboardBeat[]
}

export interface StoryboardScript {
  version: typeof STORYBOARD_SCRIPT_VERSION
  /** 集号 1..99 */
  episode: number
  /** 单集时长（规划目标）：默认方案按它切分；**不要求** = Σ unit.durationSec（Q2 二次裁决） */
  durationSec: number
  /** 画面风格（表单表头，可空） */
  visualStyle?: string
  /** 画面比例，如 '16:9' / '9:16'（表单表头） */
  aspectRatio: string
  /** 音乐风格（表单表头，可空） */
  musicStyle?: string
  units: StoryboardUnit[]
}
```

**字段纪律（禁造数 / 禁双真值）：**
- 不存「分镜数」字段：`units.length` 即分镜数；不存「总时长」以外的派生秒数。
- **单集时长只有一处真值 = `script.durationSec`**（每集独立，EP01 可 62s、EP02 可 90s）；⛔ 不再另存「项目级单集时长」字段，⛔ 不从 `CHAIN_LENGTH_PROFILES` 反推本集时长（那是推荐区间，不是实例值）。
- 不存 `shots` / `shotId` 字段：分镜镜头就是 `beats`，与既有 Beat 同义；序列化时的 `Syy` 按 **beats 下标**确定性生成（`S01` 起）。
- 画面风格/音乐风格是**内容描述**，不是 preset 权威 label；下游写 preset 仍必须走 `list_video_prompt_presets` 白名单，不得把这里的文本直接当 label 传。
- 角色/道具/场景的绑定仍走既有 `nodeBindings`（`Vxx` → 资产节点 id）与资产表；本规格不为「让表单好看」新造无人消费的资产字段。

### 5.3 存储形态（零迁移）

S5 镜头表节点（`type: 'text'`，`data.content` 为序列化后的 11 列 markdown）的 `data.storyboard` 扩展为：

```ts
export interface ChainStoryboardMeta {
  table?: string
  modelKey?: string
  gatewayModelId?: string
  assetNodeIds?: string[]
  nodeBindings?: Record<string, string>
  /** 新增可选：结构化分镜脚本（编辑面真源）。缺省 = 旧路径，纯 markdown 镜头表继续合法 */
  script?: StoryboardScript
}
```

- 保存表单（走既有 `PATCH /api/sessions/:id/canvas` 的 `update_node`，一次写入）：
  `data.content = serializeStoryboardScriptToTable(script)`；`data.storyboard = { ...原 meta, script, table: content }`。
- **保存闸门（Q7 裁决）**：`modelKey`（或 `gatewayModelId`）必须在保存前选定（`validateStoryboardScript` 需要模型时长能力 `caps` 才能判合法档位）；表单保存一次写入 `content / table / script / modelKey`。`assetNodeIds` / `nodeBindings` **不由表单写入**，由资产管理规格（§12.1 H-2）产出后回填。
- ⚠️ **保存 ≠ S5 完成**：`verifyStoryboardMachineCheck` 第 7 步「资产锚点缺失 ⇒ `storyboard_asset_anchor_missing`」**口径不变** ⇒ 表单保存后 S5 仍不 complete，直到资产回填；这是**正确行为**（防止用空资产占位糊过 S5），不因表单落地而放宽。
- 缺 `modelKey` 时表单可打开、可编辑，但**不可保存**（`storyboard_input_missing` 口径不变）。
- 不新增 Prisma 表/列、不新节点类型、不新增 API 端点。

## 6. 纯函数与算法

全部落 `packages/shared/src/storyboardScriptContract.ts`，导出经 `packages/shared/src/index.ts`；零 `Date.now()`、零随机、同输入同输出（可做 digest）。

### 6.1 `planEpisodeUnits({ episodeDurationSec, capabilities })` — 分镜切分方案

输入：单集时长 `T`（秒，>0，整数），目标模型能力 `{ minDuration, maxDuration, allowedDurations? }`（来自 `resolveVideoModelCapabilities`）。
输出：`{ ok: true, units: Array<{ unitId: string; durationSec: number }> } | { ok: false, reason: 'episode_duration_out_of_range' | 'episode_duration_unrepresentable' }`。

**单集时长初值 `T` 的确定顺序（Q1 裁决，确定性、禁解析散文）**：
1. 已保存的 `data.storyboard.script.durationSec`（回读，最高优先）；
2. 表单里用户输入 / 编辑的值（自定义时长直接生效）；
3. 用户参数卡的结构化答复（`PendingInterruption` 的 `duration` 题答案；**区间值 ⇒ 取区间上限并对齐到模型最大合法档位**；自定义值 ⇒ 原值取整）；
4. 以上皆无 ⇒ `CHAIN_LENGTH_PROFILES[format].episodeDurationSec` 的**上限**（`drama_short` ⇒ 90s）作为初始推荐值，并显式提示用户可改。
⛔ 不从 `EPnn 剧本` / `EPnn 梗概` 正文里解析时长（散文非数据面，禁造数）；⛔ 不把 profile 区间当合法区间（合法性只看 §6.2 的模型档位与整除性）。

算法（确定性）：
1. 合法时长集合 `L`：若 `allowedDurations` 非空 ⇒ 过滤出 `[minDuration, maxDuration]` 内的离散整数；否则 ⇒ `[minDuration..maxDuration]` 整数区间（边界取整）。
2. 先判 `T < min(L)` ⇒ `episode_duration_out_of_range`；`T` 非正整数 ⇒ 校验失败。
3. 最小分镜数 `N0 = max(1, ceil(T / max(L)))`；从 `n = N0` 递增枚举，判定「`T` 能否表示为 `n` 个 `L` 中元素之和」（有界背包 DP，`O(n·T)`，`T≤数分钟` 可忽略）；第一个可行的 `n` 即 `N`。枚举上界 `ceil(T / min(L)) + 1` 仍不可行 ⇒ `episode_duration_unrepresentable`（如 `allowedDurations=[5,10]`、`T=12` 无解）。
4. 构造具体 `D_i`：**从前往后贪心取「不超过剩余可表示上界的最大合法值」**（等价于尽量用长分镜、末段吸收余数），同时保证每个 `D_i ∈ L`；同一 `T`/能力必得同一序列。
5. 返回 `unitId = String(i+1).padStart(2, '0')`。

示例（可测）：
- agnes-video-2.5-flash（`min=4, max=12` 连续档）、`T=180` ⇒ `N=15`，`D_i=12`×15；`T=62` ⇒ `N=6`，`[12,12,12,12,10,4]`（而非 5×12+2 因为 2<min）。
- 离散档 `allowedDurations=[5,10]`、`T=12` ⇒ `episode_duration_unrepresentable`；`T=15` ⇒ `N=2`、`[10,5]`。
- 同一输入两次调用逐字段相等（digest 稳定）。

> 产品口径（Q2 二次裁决）：系统只给**默认切分方案**（尽量用满合法上限、余数落末段）；用户可在表单里改时长、增删分镜，**甚至让总时长不等于单集时长**。**硬校验只看**：每分镜时长为模型合法档位 + 每分镜 beat 自洽（§6.2）。⛔ 不设「Σ = 单集时长」的等值校验，⛔ 不设「N 必须等于计划数」的判据，⛔ 底栏不显示差额（过度设计）。`script.durationSec` 仅作规划目标与展示；表单「＋ 补镜头」= 在序列末尾追加一个分镜（`unitId` 续号），语义是**补拍/补漏**，不改动既有分镜、不要求补齐总额。

### 6.2 `validateStoryboardScript(script, caps)` — 规则机检

返回 `{ ok: boolean; errors: Array<{ code: string; unitId?: string; beatIndex?: number; message: string }>; warnings: Array<{ code: string; unitId?: string; beatIndex?: number; message: string }> }`；**errors 是 fail-closed 阻断，warnings 只提示不阻断**（前端可高亮不拦保存）；所有违例一次性列出（前端可定位到格）。
`warnings` 只有一条：`beat_density_high` —— 某分镜 `durationSec / beats.length < 1`（平均每段不足 1 秒），提示「段过密，模型可能丢段」（Q4 二次裁决：用密度软建议替代按时长封禁）。

| code | 判据 | 对应规则 |
|---|---|---|
| `invalid_script` | 形状/版本非法、`episode` 不在 1..99、`aspectRatio` 缺省或不在模型 `allowedAspectRatios` | 契约 |
| `empty_units` | `units.length === 0` | ① |
| `invalid_unit_id` / `duplicate_unit_id` | `unitId` 不匹配 `/^\d{2,3}$/` 或重复 | ① |
| `invalid_unit_duration` | `durationSec` 非有限正数、非整数（模型档位为整数秒）、不在 `[minDuration,maxDuration]`、或有 `allowedDurations` 时不在该集合内 | ① |
| `invalid_episode_duration` | `script.durationSec` 非正整数、`< 1` 或 `> 3600`（自定义时长以模型档位可表示为准；**不按 profile 区间卡**） | ①（Q1） |
| `invalid_episode_duration` | `script.durationSec` 非正整数、`< 1` 或 `> 3600`（自定义时长以模型档位可表示为准；**不按 profile 区间卡**） | ①（Q1） |
| `empty_beats` | 某分镜 `beats.length === 0` | ② |
| `invalid_beat_interval` | `startSec/endSec` 非有限、`end<=start`、首段 `start!==0`、与前段不连续（容差 1e-6）、末段 `end !== durationSec`（容差 1e-6） | ② |
| `missing_beat_field` | `action` / `lighting` / `camera` 去空白后为空 | ②⑤ |
| `dialogue_invalid_kind` | `kind` ∉ `{dialogue, monologue, narration}` | ③ |
| `dialogue_missing_speaker` | `kind ∈ {dialogue, monologue}` 且 `speaker` 去空白为空 | ③ |
| `dialogue_missing_addressee` | `kind === 'dialogue'` 且 `addressee` 去空白为空 | ③（对话对象是谁） |
| `dialogue_missing_inner` | `kind === 'monologue'` 且 `typeof inner !== 'boolean'`（禁留空暗示） | ③（独白 vs 内心独白） |
| `dialogue_missing_position` | 同一 beat 内非 `narration` 条数 ≥2，且其中某条 `speakerPosition` 为空 | ③（多人对话必须交代站位） |
| `dialogue_empty_text` | `text` 去空白为空 | ③ |
| `sound_invalid_kind` | `kind` ∉ 闭集四值 | ④ |
| `sound_missing_description` | `kind !== 'silence'` 且 `description` 去空白为空 | ④ |
| `sound_silence_conflict` | 同一 beat 的 `sound` 同时含 `silence` 与其它 kind（`length > 1`） | ④（`silence` = 主动留白，与其它轨互斥） |

备注：
- `dialogue: []` 与 `sound: []` 合法（= 该段无对白/无音效）；但 `dialogue` / `sound` 字段本身缺失按 `invalid_script` 拒绝（防旧数据混入歧义）。
- 区间判定直接复用 `validateTimeSegmentIntervals(beats, durationSec)`（`StoryboardBeat[]` 结构兼容），把其「不连续/末段」文案映射到 `invalid_beat_interval`；不重写第二份区间逻辑（禁双真值）。
- 时间容差：把 `validateTimeSegmentIntervals` 的 `segment.startSec !== previousEnd` 与 `previousEnd !== duration` 改为 `Math.abs(a-b) > 1e-6`，满足 `2.5+4.5=7` 类小数；既有整数用例不受影响。

### 6.3 `serializeStoryboardScriptToTable(script)` — 确定性派生 11 列镜头表

一个分镜镜头 = 一行 `V{unitId}·S{beatIndex+1}`；行内 Beat 用**局部偏移** `[0-Δs]`，由 `validateStoryboardTable` 的分组全局偏移还原分镜时间轴：

| 11 列 | 取值 |
|---|---|
| Shot ID | `V${unitId}·S${pad2(i+1)}` |
| Beat | `[0-${Δ}s] ${beat.action}；运镜：${beat.camera}；光影：${beat.lighting}`（数字去尾零，如 `2s` / `2.5s`） |
| 景别 / 角度 / 主体 | `—`（不臆造拆分：`camera` 是自由文本，不硬拆词） |
| 运动 | `${beat.camera}` |
| 时长 | `${Δ}s` |
| Action | `${beat.action}` |
| Blocking | `—` |
| Audio | 拼接：`台词 · ${speaker}：${text}` / `旁白 · ${speaker ?? '旁白'}：${text}` / `${kind}：${description}`；全空写 `静默`（仅当 sound 含 `silence`）否则 `—` |
| 连续性锚点 | `${beat.lighting}` |

- 表中**固定 11 列**，不新增列；表头级样式字段（画面风格 / 画面比例 / 音乐风格）只存 `data.storyboard.script`，**不进 11 列表**（避免 validator 外的自由文本行破坏表解析）。

- 表的表头行与分隔行按既有规范示例 11 列输出；末尾不追加任何自由文本（`validateStoryboardTable` 遇非表行即停）。
- **漂移判定**：`serializeStoryboardScriptToTable(script).trim()` 必须逐字符等于 `data.storyboard.table.trim()` 与节点 `data.content.trim()`；任一不等 ⇒ `storyboard_form_table_drift`。
- 兼容性：序列化结果 `Σbeat(=Δ) === 行时长(Δ)`、分组覆盖 `[0, ΣΔ] = [0, unit.durationSec]`、分组总时长 ≤ `maxDuration` ⇒ 既有 `validateStoryboardTable(table,{maxDuration})` 必过。

### 6.4 下游 motion 分段与提示词正文（Q4 二次裁决：**任何时长都逐段**）

```ts
/** 恒返回分段：unit.beats 一一映射；覆盖 [0, durationSec]（无 8s 门、无 null 分支）。 */
export function composeUnitMotionSegments(unit: StoryboardUnit): VideoPromptPresetTimeSegment[]
/** 提示词正文：每 beat 一行 `[t0-t1s] action；运镜：camera；光影：lighting`（任何时长同样逐段）。 */
export function composeUnitMotionPromptText(unit: StoryboardUnit): string
```

- `composeUnitMotionSegments`：`unit.beats.map(b => ({ startSec: b.startSec, endSec: b.endSec, action: `${b.action}；运镜：${b.camera}；光影：${b.lighting}` }))`；覆盖 `[0, durationSec]`，**任何合法时长**都可原样通过 `validateVideoPromptPreset`（`<8s` 不再被拒，`>=8s` 且 `continuousTake=true` 仍强制要求分段）。
- `composeUnitMotionPromptText`：逐行 `[t0-t1s] ...`；与 `timeSegments` 同源同序（一个给结构字段，一个给提示词正文，禁两份口径）。
- 段密度**不在这里拦**：过密只由 `validateStoryboardScript` 的 `warnings.beat_density_high`（平均每段 <1s）提示；本函数不阻断、不静默删段。
- 台词/音效**不并入**视觉 action（避免视觉模型把台词当画面文字画出来）；由 §8.3 走音频通道。
- 两者都是纯函数、确定性（同输入同输出），不绕过任何门、不发请求。

### 6.5 `deriveAssetPromptInput(script)`（只读视图）

为「资产管理」与「分镜提示词」提供按分镜聚合的只读视图（不落库、可现算）：每分镜 `{ unitId, durationSec, beats: [{ startSec, endSec, action, lighting, camera, dialogue, sound }] }`，以及按分镜去重后的 `dialogueBySpeaker`（供配音资产表对齐角色/音色）。⛔ 不做 NLP 实体抽取（角色/场景/道具仍由既有 S5 阶段一从结构化剧情 + 剧本提取，写入既有资产表文本节点）。

## 7. 状态、写入与机检接线

### 7.1 写入链路（一次保存，原子语义）

1. 用户在表单编辑 → 前端运行 `validateStoryboardScript` 做即时提示（**服务端仍是最终防线**，前端校验不算判据）。
2. 点「下一步：资产管理」（或保存）→ 校验通过后构造 `content = serializeStoryboardScriptToTable(script)`，通过 `PATCH /api/sessions/:id/canvas` 发 `update_node`：`data.content`、`data.storyboard = {...原meta, script, table: content}`；若当前画布无 S5 节点，先 `add_node`（`type:'text'`，`title` 用 `EPnn 分镜脚本` 或 `分镜脚本完整版本` 保持现状）。
3. 不写 `status/generationRecordId/...` 等 `SERVER_OWNED_NODE_DATA_KEYS`；不绕过 `transactGovernedCanvasOps`（客户端 PATCH 走既有 sanitize 通道）。

### 7.2 服务端 S5 机检扩展（`apps/server/src/agent/creation-chain.service.ts` `verifyStoryboardMachineCheck`）

判定顺序（一次返回首个精确 reason，口径唯一，写路径与发现路径共用）：

1. `!sb?.modelKey` ⇒ `storyboard_input_missing`（不变）
2. `!table.trim()` ⇒ `storyboard_table_missing`（不变）
3. `resolveVideoModelCapabilities(sb.modelKey, sb.gatewayModelId)`
4. **新增**：若 `sb.script` 存在 ⇒ `validateStoryboardScript(sb.script, caps)` 失败 ⇒ `storyboard_script_invalid`（detail 可带首条 `{code,unitId,beatIndex}`，保持既有 reason 字符串契约：`storyboard_script_invalid`，细节进日志/detail）
5. **新增**：若 `sb.script` 存在 ⇒ 序列化串 vs `sb.table` vs `content` 任一不等 ⇒ `storyboard_form_table_drift`（既有 `storyboard_table_drift` 只覆盖 `sb.table` vs `content`，保留不动）
6. `validateStoryboardTable(table, { maxDuration }).ok` 失败 ⇒ `storyboard_table_invalid`（不变）
7. 资产节点 / 绑定校验不变（`storyboard_asset_anchor_missing`）

- `sb.script` 缺省 ⇒ 第 4/5 步跳过 ⇒ **旧纯 markdown 路径行为逐字节不变**。
- S6 `storyboardToClips` 仍只吃 `table`（序列化产物），**零改动**；`clips.length === script.units.length`、`clip.durationSec === unit.durationSec` 由 §6.3 结构保证，并由接线断言钉死。
- `data.storyboard.script` 变化会导致 S5 节点 `content` 变化 ⇒ 既有 `artifactHash` 口径自然变化；回溯/影响面与自动重跑沿用七步链既有机制，本规格不改。

### 7.3 S5 发现路径

`creationChainDiscovery.discoverS5` 已按 `data.storyboard` 对象存在 + `type==='text'` + `content` 非空发现，**无需改动**；表单保存使生产上首次有真实用户动作写入 `data.storyboard`。`data.storyboard` 为空但 `manifestKey` 含 storyboard ⇒ 仍 `missing_storyboard_anchor`（fail-closed，不猜）。

## 8. 下游消费契约

### 8.1 资产管理（「下一步」目标步）

- 输入：`StoryboardScript`（只读）+ 既有 S4 冻结剧本 + IP bible/角色卡。
- 产物：沿用 `drama-storyboard` 阶段一/二 — 资产表 text 节点（角色/场景/道具/音频四类，标注「已有节点 id / 缺失」）+ 缺失资产补齐（付费动作仍走 `propose_generation` 确认门，不因表单保存自动触发）。
- 对齐：每个资产出现位置应能回指 `unitId`（+ 可选 beat 序号），供后续资产绑定（`nodeBindings`: `Vxx` → 资产节点 id）与分镜提示词参考槽位使用；不新增资产表字段口径，只要求资产表新增「出现分镜」列可由 `unitId` 表达。

### 8.2 分镜提示词与视频节点

- **一个分镜 → 一个视频节点**：`durationSec = unit.durationSec`；画面比例取 `script.aspectRatio`（校验在模型白名单内）；风格/配色/构图/节奏/相机 label 仍由 `list_video_prompt_presets` → `set_video_prompt_preset` 权威给定，不直接抄 `visualStyle/musicStyle`。
- **时间分段下发（Q4 二次裁决后）**：
  - **任何合法时长都逐段写** `timeSegments = composeUnitMotionSegments(unit)`，覆盖 `[0, durationSec]` ⇒ 通过 `validateVideoPromptPreset`（该函数已删 `<8s` 禁令）。`duration>=8 && continuousTake=true` 仍强制要求有分段（口径不变）。
  - 提示词正文用 `composeUnitMotionPromptText(unit)`（与分段同源同序）；`<8s` 不再降级为单段描写。
  - **段密度纪律（导演口径，非硬门）**：4–5 秒分镜建议 2–3 段；8–10 秒建议 3–5 段；每段只给**一个**主要动作或摄影机指令（依据见 §12.3 证据）。过密触发 `warnings.beat_density_high`（平均每段 <1s），提示不阻断。
  - 若同一分镜内 `camera` 出现景别/机位跳变 ⇒ 该分镜属**形态2 语义**；本期 `validateVideoPromptPreset` 不放行快切族 rhythm + `continuousTake` 组合，按现状：要么作为连续镜头的提示词引导，要么拆成两个分镜（推荐：`camera` 逻辑变化 ≥ 硬切时拆 `unit`，既有 skill「语义边界拆段」同口径）。形态2 启用后仅需把 `multiShot=true` 接进 preset，不改本契约。
- **台词/旁白**：`dialogue[]` 是配音/字幕/音画对齐的唯一来源（`speaker` + `text` + 区间秒数，`kind` 区分台词/旁白）；中文语速软校验可提示「字数÷区间秒数 超出约 4–5 字/秒」为 warning（不阻断，仅提示，避免假红）。
- **音频分工**：视频 `generateAudio=false` 时按既有 `drama-audio-design` 出 TTS/音效/BGM；`generateAudio=true` 时按项目级既有二选一口径，脚本侧不重复配音。

### 8.3 音频 kind 映射（复用既有三类）

| 脚本侧 | 既有 `AudioKind` | 去向 |
|---|---|---|
| `dialogue` 对白 | `voice` | 配音资产（角色音色 `profile_id`）+ 对白对象的站位写进视觉 `action` 的 blocking 参考；**台词原文逐字不改**（skill 既有红线） |
| `monologue` 独白（`inner=false` 出声） | `voice` | 角色自言自语（画面内出声，口型随之） |
| `monologue` 独白（`inner=true` 内心） | `voice` | **画外心声**：音频走配音轨、视频提示词显式写「画外音 / 口型不动」，下游不得把它并入视觉 action |
| `narration` 旁白 | `voice` | 旁白配音（`speaker ?? '旁白'`） |
| `sound.kind = sfx / ambience / silence` | `design` | 多角色台词 + 音效/氛围（`silence` 作为显式静默点标注，不生成音频节点） |
| `sound.kind = bgm` | `music` | 配乐 BGM `caption` 来源（叠加 `script.musicStyle`） |

## 9. 表单 UI 契约（产品规格，组件实施细节留计划）

> 视觉遵循 `docs/design/Design_system.md` 墨流 Ink Flow：只消费 `design-tokens.css` L2/L3 令牌，禁新增 hex/rgba；改样式跑 `design-token.test.ts`。移动端编排归 `components/mobile/` 壳层（AGENTS.md 移动端规则），不在 PC 组件新增 767px 补丁。

1. **入口与载体**：S5 阶段产物（分镜脚本节点）上的「编辑分镜脚本」打开「分镜脚本编辑」弹窗/面板；表头三字段（画面风格 / 画面比例 / 音乐风格）对应 `script.visualStyle / aspectRatio / musicStyle`。
2. **表格七列固定顺序**：分镜号｜时长｜剧情描述｜光影氛围｜运镜｜台词/旁白｜音乐音效；一行 = 一个分镜；每行固定显示 `分镜号` 与 `时长`；单元格按**同一主时间轴**逐行渲染 `0s-2s 内容`。
3. **主时间轴单一来源**：分镜镜头列表只定义一次（在「剧情描述」格或行内时间轴条上增删/合并/拆分），其余五列自动按同一区间对齐；⛔ 不允许各列各自写不同时间边界（否则「严格按时间线」无法机检）。
4. **空值呈现**：无台词/旁白、无音效的区间仍占位显示时间前缀/留空（与用户示例一致），不写「无」；有内容时台词/旁白必须带前缀 `台词 · 许曼：…` / `旁白 · 沈知意：…`。
5. **单集时长 + 分镜切分助手**：表头「单集时长」是可编辑数字（**推荐值预填 + 允许自定义**，Q1 裁决：默认取 `drama_short` 推荐上限 90s 或参数卡答复，用户可改任意合法值，如 180s）；修改时长 ⇒ 即时调用 `planEpisodeUnits({episodeDurationSec, capabilities})` 给出「分镜数 N + 各分镜时长」默认方案并**提示是否重排**（不静默覆盖用户已编辑的行）。时长落在 profile 推荐区间外**只提示不阻断**。底栏只显示 `分镜数：N`（**必须叫分镜数，不叫镜头数**；⛔ 不显示差额、⛔ 不做「Σ = 单集时长」校验——Q2 二次裁决）。`＋ 补镜头` 在序列末尾追加一个分镜（`unitId` 续号，语义 = **补拍/补漏**）：只校验新分镜本身时长合法 + beat 自洽，**不要求总时长回到单集时长**。
6. **台词/旁白控件（Q6 裁决）**：每行可加多条；一条 = 一个 chip/行内表单，字段 `类型（对白/独白/旁白）· 说话人 · 对话对象 · 站位 · 内心独白开关 · 文本`；类型为「对白」时「对话对象」必填、为「独白」时「内心」开关必填（无默认值，未选即报错）；同一时间线段非旁白条数 ≥2 时「站位」输入框标必填并给出占位提示（`例：画面左侧，背对镜头`）；空 = 该段无台词（不写「无」）。
7. **保存闸门与保存按钮（Q7 裁决）**：保存前必须已选目标视频模型（未选 ⇒ 禁用保存并提示「先选目标视频模型」）；`validateStoryboardScript` 不通过 ⇒ 保存禁用/点后高亮首个错误格（提示 `分镜02 · 2s-6s：对白缺少对话对象` 这类定位文案）。按钮文案 **「保存分镜脚本」**；保存后提示「已保存，资产拆分由资产管理继续」（资产派发本身另立规格，不在本表单内做假按钮）。
8. **模型选择**：表单显示当前目标视频模型及其实时上限（如 `12s/镜`）；切换模型即重跑 `planEpisodeUnits`/校验，超上限分镜标红并阻断（截图示例里 `13s` 行在 max=12s 的模型下必须被拒，除非换模型或改短）。
9. **演示样例（用户给的分镜 01，10s）**：应可原样录入为 1 个 `unit`（`unitId:'01'`, `durationSec:10`）+ 5 个 beats（0–2 / 2–6 / 6–7 / 7–8 / 8–10）；`dialogue` 在 2–6 为 `{kind:'dialogue', speaker:'许曼', addressee:'顾砚辞', speakerPosition:'画面右侧，挽住顾砚辞手臂，抬眼看向沈知意', text:'知意，不会连我和砚辞当年的事，还介意吧？'}`、8–10 为 `{kind:'dialogue', speaker:'顾砚辞', addressee:'许曼', speakerPosition:'画面右侧，横在许曼身前', text:'她不是故意'}`，0–2 / 6–7 / 7–8 为 `[]`；`sound` 五段齐全（含 `sfx` 杯盏碰响 / `ambience` 宴会厅低声交谈等）。该样例作为 `storyboardScriptContract.test.ts` 的黄金夹具。

## 10. 文件级改动清单（统筹，按里程碑落地）

| 层 | 文件 | 职责 |
|---|---|---|
| shared | `packages/shared/src/storyboardScriptContract.ts`（新增） | 类型 + `planEpisodeUnits` + `validateStoryboardScript` + `serializeStoryboardScriptToTable` + `composeUnitMotionSegments`（`<8s` 返 `null`）+ `composeUnitMotionPromptText` + `deriveAssetPromptInput` |
| shared | `packages/shared/src/anchorPhraseContract.ts` | `TIME_SEGMENT_MARKER` 数值组支持小数（`(\d+(?:\.\d+)?)`），单一真源扩展 |
| shared | `packages/shared/src/videoPromptPresetContract.ts` | `validateTimeSegmentIntervals` 相等比较改 1e-6 容差（不改变整数/既有语义） |
| shared | `packages/shared/src/index.ts` | 导出新契约 |
| server | `apps/server/src/agent/creation-chain.service.ts` | `ChainStoryboardMeta` 加 `script?`；`verifyStoryboardMachineCheck` 增两步（`storyboard_script_invalid` / `storyboard_form_table_drift`）；无 `script` 路径零变化 |
| web | `apps/web/src/components/storyboard/StoryboardScriptEditor.vue`（新增，路径可按现有目录风格调整） | 七列表单 + 主时间轴编辑 + 切分助手 + 校验定位 + 保存/下一步 |
| web | `apps/web/src/composables/useStoryboardScript.ts`（新增） | 载入 `data.storyboard.script` / 调 shared 校验与序列化 / 走 `PATCH /api/sessions/:id/canvas` 保存 |
| web | S5 产物面板 / 链路条入口（定位现有 `CreationChainStrip.vue` 或产物卡组件） | 增加「编辑分镜脚本」入口（不新增阶段）；「下一步资产」入口由资产规格（§12.1 H-2）接续，本规格不放点了没反应的假入口 |
| skills | `skills/drama-storyboard/SKILL.md`（0.8.0，流程性变更） | 阶段三改为先产出/回填结构化表单口径；资产拆分与提示词消费结构化字段；**同步 `scripts/verify-storyboard-beat-contract.ts` 等静态门禁** |
| skills | `skills/drama-motion-video/SKILL.md`（0.10.0，流程性变更） | 消费 `StoryboardScript` 的分镜镜头（`composeUnitMotionSegments`）与 `durationSec`；明确 `<8s` 不写 preset timeSegments、形态2 未启用口径 |
| docs | `docs/README.md` | 登记本规格 |
| tests | `packages/shared/src/storyboardScriptContract.test.ts`、`apps/server/src/agent/creation-chain.discovery.test.ts`（新增用例）、`apps/web` 组件静态/交互测试 | 见 §11 |

> 改动 `skills/**` 与 `apps/server/**` 会触发部署面（deploy + runtime-deploy），合并后上线需单独授权；本规格只落文档。

## 11. 测试策略与验收标准

**测试策略**：纯函数层单测 + 变异自检（把修复改回缺陷形态 ⇒ 目标判据必红）；跨层接线断言（表单序列化 → 真 `validateStoryboardTable` → 真 `storyboardToClips`）；提交前 `tsc --noEmit`（shared/server/web 各一次，因 vitest 只转译不类型检查）；门禁 `pnpm verify-spec-figures`、`verify-storyboard-beat-contract`、`verify-drama-b-docs`、`verify-tool-tiering` 全绿。

| # | 验收判据 | 验证方式 |
|---|---|---|
| AC-1 | **分镜 = 视频节点**：对含 N 分镜的脚本，序列化表经真 `validateStoryboardTable` 通过，再经真 `storyboardToClips` 产出 `clips.length === N`；逐个 `clip.durationSec === unit.durationSec`、`clip.role === 'V'+unitId`、`clip.beats` 与分镜镜头逐段对齐（全局偏移、连续覆盖） | shared 单测（黄金样例 + 多分镜夹具）+ 变异自检（改一个 duration ⇒ 断言红） |
| AC-2 | **时间线硬规则**：缺口/重叠/非 0 起/末段未收满/跨分镜/空 beats/零时长 全部被 `validateStoryboardScript` 拒；`Σ(beat)=unit.durationSec`；小数秒 `2.5s-4.5s` 正确解析；**`Σ(unit) ≠ script.durationSec` 必须合法**（负向判据：不得出现 `episode_duration_mismatch`）；平均每段 <1s 时输出 `warnings[code=beat_density_high]` 且 `ok` 仍为 true | 参数化单测 + 变异自检（删连续性检查 ⇒ 必红；把等值校验加回去 ⇒ 必红） |
| AC-3 | **五字段规则**：`lighting`/`camera`/`action` 任一为空被拒；`dialogue` 非法 kind / 对白缺 speaker / 对白缺 addressee / 独白缺 `inner` 布尔 / 空 text 被拒；**同段 ≥2 条非旁白且某条缺 speakerPosition ⇒ 被拒**、单人缺站位 ⇒ 合法；`dialogue:[]`、`sound:[]` 合法；`sound` 非法 kind / 非 silence 空描述被拒；`silence` 单独合法、`silence` 与其它 kind 同段 ⇒ `sound_silence_conflict` | 单测 + 变异自检（逐条删判据 ⇒ 对应码必红） |
| AC-4 | **分镜切分算法**：`T=180,max=12,min=4` ⇒ 15 个 12s；`T=62` ⇒ 6 个合法和 62；`T=181` ⇒ N=16 且 Σ=181、每个 ∈[4,12]；离散 `allowed=[5,10],T=15` ⇒ `[10,5]`；`T=12` ⇒ `episode_duration_unrepresentable`；**校验不引用 `CHAIN_LENGTH_PROFILES`**（把 `T=180` 送进 `validateStoryboardScript` 仍合法、无 profile 相关错误码；profile 只作 UI 推荐）；同输入两次结果相等（deterministic digest） | 单测（`planEpisodeUnits` + `validateStoryboardScript`）+ 变异自检（把 profile 区间当合法区间 ⇒ T=180 必红） |
| AC-5 | **单一真源与漂移**：`serializeStoryboardScriptToTable` 幂等；脚本改字段而 table/content 未改 ⇒ 服务端 `storyboard_form_table_drift`；只有 table 无 script ⇒ 仍走旧路径通过；缺 `modelKey` ⇒ `storyboard_input_missing` | server 单测（真实 `verifyStoryboardMachineCheck` 经 tick/发现入口）+ 变异自检 |
| AC-6 | **既有链路零回归**：无 `script` 的旧镜头表所有既有单测（`storyboardBeatContract` / `storyboardToClips` / `creationChainDiscovery` / `creationChainStep` / controller / 七步链测试）全绿；`TIME_SEGMENT_MARKER` 扩小数后既有整数用例全绿 | 全量相关测试 + 独立基线对照 |
| AC-7 | **下游接线（Q4 二次裁决）**：`composeUnitMotionSegments` **对 4s/5s/8s/12s 各分镜都返回分段**且逐个通过真 `validateVideoPromptPreset`（修复前 5s 必红 ⇒ 翻转证据）；**`validateVideoPromptPreset` 删禁令的负向判据**：`duration: 5` + 覆盖 `[0,5]` 的分段 ⇒ `ok: true`；不连续/不覆盖仍 ⇒ `invalid_time_segments`；`duration: 8` 且 `continuousTake=true` 无分段仍 ⇒ `invalid_time_segments`；`composeUnitMotionPromptText` 与 `timeSegments` 同序同边界（逐段断言 `[t0-t1s]`）；`AudioKind` 映射表（对白 / 出声独白 / 内心独白 / 旁白 / sfx / ambience / silence / bgm）逐项断言；`deriveAssetPromptInput` 输出回指 `unitId` | 接线单测（调用真校验器，不写替身）+ 变异自检（把禁令加回去 ⇒ 4s/5s 用例必红） |
| AC-8 | **表单契约（UI）**：七列顺序固定；主时间轴只有一处编辑源（其余列按同一 segments 渲染，静态契约测试断言无独立时间输入）；空台词/旁白显示空内容不报错；台词支持**多条**且对白/独白/旁白的必填项按类型切换；底栏文案为「分镜数」且**不出现差额/合计提示**；「＋ 补镜头」追加分镜后**不因总时长不等于单集时长而报错**；`beat_density_high` 仅提示不拦保存；单集时长可自定义（超推荐区间仅提示不阻断）；未选模型 ⇒ 保存按钮禁用；保存按钮文案为「保存分镜脚本」；`13s` 超 `max=12` 被阻断；保存走既有 PATCH 且不写 server-owned keys | 组件单测 + 静态契约测试 + `design-token.test.ts` |
| AC-9 | **门禁与类型面**：`pnpm verify-spec-figures --file <本文件>` 0 error；shared/server/web `tsc --noEmit` 绿；`verify-storyboard-beat-contract` 等既有门禁全绿 | 本地命令 + CI |

## 12. 裁决记录（2026-12-31，Q1–Q7 全部已拍板）

> 裁决已回写进 §1.2 硬规则、§5.2 契约、§6 算法、§8 下游、§9 UI、§11 AC。本节保留**裁决理由**，防止后来者把已决事项当"待定"重复讨论。

### 12.1 七项裁决

| # | 议题 | 裁决 | 理由（含对目标的贡献） |
|---|---|---|---|
| Q1 | 单集时长口径 | **维持现有能力，不改 profile**：`T` 由用户给定（参数卡推荐 `60–90 秒/集`，可一键接受**也可自定义**，如 2–3 分钟）；`StoryboardScript.durationSec` 为本集真值；profile 只作推荐区间 | 项目已有「用户未指定 ⇒ 卡片推荐 + 可自定义」的既有能力（`drama-script-writing` 步骤 1 的 `duration` 题）。再立第二套区间只是多一个会和用户选择打架的「合法区间」；合法性应由**模型时长档位**决定，而不是由内容篇幅决定 |
| Q2 | 分镜时长分配与手动加镜 | ~~初裁「`Σ = 单集时长`」~~ ⇒ **二次裁决（以此为准）**：增删分镜/改时长**不要求总和等于单集时长**；`＋ 补镜头` = 追加一个分镜（补拍/补漏语义）；底栏只显示分镜数、**不显示差额**、不做等值校验 | 分镜数是导演决策不是算术题（长镜头 12s、蒙太奇 4s）；硬卡总和 = 逼用户为凑数加废镜头，也会把「补一个镜头」逼成「必须删一个」；差额提示是过度设计（用户 2026-12-31 二次裁决，见 §12.3） |
| Q3 | 形态2 / 分镜镜头景别运镜推理 | **另立规格**（§12.2 H-1）。本规格只做结构化承载（每分镜镜头独立 `camera`/`lighting`），不启用 `multiShot` | 用户的正确要求是让模型**按剧情节奏推理**景别/机位/运镜（平视·仰视·近拍·跟拍·过肩·推拉摇移环绕 × 一镜到底·蒙太奇快切·升格变速·抽帧拖影·正反交替·渐进加速），这是**生成侧能力 + 真实出片 QC**，与「录入契约」是两件事；硬塞进本规格会让数据契约被未验证的生成能力绑死 |
| Q4 | `<8s` 分镜的 timeSegments | ~~初裁「维持硬门」~~ ⇒ **二次裁决（以此为准）**：**放开**——删 `validateVideoPromptPreset` 的 `<8s` 禁令；任何合法时长都逐段下发；护栏改为 `warnings.beat_density_high`（平均每段 <1s 提示，不阻断） | 初裁是凭经验判断，**用户指出行业最佳实践需要分段**；取证后确认（见 §12.3）：Seedance 2.5 明确「5 秒视频建议 2–3 个时间戳」「每段只放一个动作/摄影机指令」，Kling 4.0 示例把 10 秒切成 3 段（含 3.5s 的段）。**不选「把硬门降到 `<4s`」**：模型最小时长本就是 4s（`videoModelProfiles` 最小 `minDuration=4`）⇒ `<4s` 的分支永远不可达，是**死规则 + 噪音**（与「防御性登记若与默认行为等价就不是防线」同一条教训），不如整条删掉 |
| Q5 | 音效是否闭集结构化 | **闭集四值 + 自由文本 `description`**，且 `silence` 语义收紧为「主动留白」（与其它 cue 互斥、与空数组严格区分） | **导演判断**：混音是三轨思维（对白轨 / 动效环境轨 / 配乐轨），`sfx/bgm/ambience` 正好对上，细节（"轻微杯盏碰响"）全交给 `description` 自由文本 ⇒ 闭集**不损失表达力**，只损失"能机检什么"。反过来自由文本：无法保证 BGM 有设计、无法机检静默点、下游 `drama-audio-design` 还得再解析一遍（会重犯"散文当数据面"的老毛病）。`silence` 收紧是为了让「反转前静默」这种高价值设计点**可判定**，同时防止用户用 `silence` 糊掉漏写的音效 |
| Q6 | 同段多条台词/旁白 | **支持多条**；三条硬要求落字段：`kind ∈ {dialogue,monologue,narration}`（对话/独白/旁白）、`addressee`（对话对象，对白必填）、`speakerPosition`（站位，同段 ≥2 条非旁白时每条必填）、`inner`（独白必填：内心 vs 出声） | 短剧高价值场次都是**多人对话 + 站位调度**（撞杯那场就是三人三角站位）；模型只知道"谁说了什么"而不知道"谁站在哪、对着谁说、说不说得出口"，生成出来就会两人同框正对镜头说台词。**站位是 blocking 的输入，不是装饰**；`inner` 分离是因为内心独白**不能带口型**（否则成片会出现人不开口却在说话的废片） |
| Q7 | `modelKey` 与「下一步资产管理」 | **表单保存闸门 = 已选模型 + 脚本校验通过**；写 `content/table/script/modelKey`；`assetNodeIds/nodeBindings` 由资产派发规格回填（§12.2 H-2）；**保存 ≠ S5 完成**（`storyboard_asset_anchor_missing` 不变） | 把「用户说的下一步」当数据契约会做出假按钮（点了没反应，正是 A2-3 红线）；资产派发是**独立的大能力**（推理资产清单 → 批量建图片/音频节点 → 批量提议生成），需要自己的规格与付费闸门；本规格只保证它拿到的是结构化输入而不是 markdown |

### 12.2 移交清单（另立规格，本规格不实施）

| # | 规格 | 触发来源 | 边界（本规格已定，H 规格不得改） | 必须自行取证的事 |
|---|---|---|---|---|
| H-1 | **分镜镜头摄影推理规格**（景别 / 机位 / 运镜 × 剧情节奏） | Q3 裁决 | 输入 = `StoryboardScript` 的逐分镜镜头 `action/lighting/camera`；输出 = 每分镜镜头的摄影语言（景别·角度·机位·运动·节奏 tag）与是否需硬切；**不得改本规格的字段名与校验码**；形态2 启用需动 `validateVideoPromptPreset`（快切族 rhythm 与 `continuousTake` 互斥） | ① 既有等价物检索：`videoPromptPresetContract` 的 rhythm/preset label 白名单、`drama-motion-video` skill 的运镜词汇、`2026-12-26-multishot-video-node-form2-design.md`、`2026-12-07-multi-beat-long-shot-design.md`；② 真实出片 QC 门槛（哪些节奏在哪个模型上真能出）；③ `<8s` 分段是否放开（Q4 留的复评口） |
| H-2 | **资产管理批量派发规格**（分镜表 → 资产清单 → 批量生成 → 提议确认） | Q7 裁决 + 用户截图 | 输入 = `StoryboardScript` / `deriveAssetPromptInput`；产物 = 角色（**三视图 + 音色**，锁脸锁声）/ 场景 / 道具 资产节点 + 回填 `assetNodeIds/nodeBindings`；**付费动作一律走 `propose_generation` 确认门**，不得无确认批量扣费 | ① 既有等价物检索：`CharacterCard` / 角色卡三视图、`AudioKind='voice'` 音色资产、`drama-storyboard` 阶段一资产表、`drama-character`/场景 skill、批量图片/音频生成与 `propose_generation` 批量提案；② 一根连线连到「组资产节点」的既有分组节点能力（截图口径：`分镜表 v2` ——连到→ `资产整理1` 组）；③ 成本上界与失败重入（A2/A2-2 纪律） |

### 12.3 二次裁决（2026-12-31 15:50，用户回复后修正）

**Q2 · 不再要求 Σ = 单集时长**：用户明确「不一定要 100% 约束各镜时长总和等于单集时长；手动加镜头语义 = 补镜头；底栏无需提示差额，过度设计」。
落地：删 `episode_duration_mismatch` 校验码（§6.2）；`script.durationSec` 只作规划目标（§5.2 字段纪律改为「单集时长 = 规划目标」）；UI 底栏只显示分镜数、`＋ 补镜头` 追加即合法（§9 第 5 条）；AC-2/AC-4/AC-8 加负向判据。

**Q4 · 放开 `<8s` 分段，整条删禁令**：

| 证据 | 内容 | 对判据的作用 |
|---|---|---|
| 代码现状 | `packages/shared/src/videoPromptPresetContract.ts:202` `duration < 8 && hasSegments ⇒ fail`；该规则来自 `docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md` §4.6「短镜（4/5 秒）不写时间分段」——**原始依据是经验判断，无出片 QC 记录** | 说明这条门不是实测结论，可以被有证据的判断替代 |
| 代码现状 | `videoModelProfiles.ts` 多个 profile `minDuration: 4`（个别 5）⇒ **合法时长里不存在 <4s** | 判「把硬门降到 `<4s`」**永远不可达** ⇒ 死规则；要么删、要么留，留就是噪音 |
| 行业实践（联网） | Seedance 2.5 时间戳提示词指南：「**5 秒视频建议 2–3 个时间戳**，8–10 秒 3–5 个；每段只放一个明确的动作或摄影机指令」「对于五秒长的镜头，三个时间戳通常比五个挤在一秒内的指令更实用」；官方模板 `[0s] / [2s] / [4s]` 正好是 4–5 秒片 | 支持**放开**（短镜分段是主流做法），且给出**段密度**而不是时长的正确护栏 |
| 行业实践（联网） | Kling 4.0 分镜简报示例把 10 秒切 `0–3.5s / 3.5–7s / 7–10s`，并强调「每镜只给一个运镜」（推近 + 环绕同镜 = 最容易崩的点） | 同向支持；同时印证「一段一主指令」应写进 skill 正文（→ H-1 P1 取闭集 tag 的理由之一） |
| 反向自保 | 新增的 `warnings.beat_density_high`（平均每段 <1s）仍能提示过密，且**不阻断** | 保持「不靠硬门救质量、靠提示与 QC」 |

落地：`validateVideoPromptPreset` 删 `<8s` 分支（`validateTimeSegmentIntervals` 的连续性/覆盖校验对任何时长照跑）；`composeUnitMotionSegments` 恒返回分段；`composeUnitMotionPromptText` 恒逐段带时间戳；`drama-motion-video` skill 同步改口径；上游 preset 规格 §4.6 加变更注；AC-7 加「5s 分段必过 + 禁令回滚即红」双向判据。

---

## 13. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 双真值（结构化脚本 vs 序列化表手改） | S5/S6 消费与表单不一致 | 单一真源 + 每次机检比对序列化串 == table == content（`storyboard_form_table_drift`）+ 表单保存同事务/同请求写入 |
| `TIME_SEGMENT_MARKER` 扩小数影响既有消费方（anchor 覆盖、preset） | 回归 | 共享单测 + 全量相关测试 + 独立基线对照；只扩数值组不改分隔符 |
| 表单单集时长与 `drama_short` 推荐区间不一致 | 用户以为被门禁挡住 / 反向以为 profile 已改 | Q1 已裁决：profile 只作推荐；校验不引用 profile（AC-4 断言）；UI 超区间仅提示 |
| 每分镜镜头独立运镜被误当作「已支持多硬切」 | 出片质量不达预期 | §8.2 显式记录形态2 未启用；UI 提示「同分镜内机位跳变建议拆分镜」；推理能力落 H-1 |
| 短镜（4–5s）段数过密（如 5s 塞 5 段）模型丢段 | 成片漏动作 / 节拍被吞 | `warnings.beat_density_high`（平均每段 <1s）提示不阻断；skill 正文写「4–5s 建议 2–3 段、8–10s 3–5 段、每段一条主指令」；出片 QC 归 H-1 |
| 删掉 `<8s` 禁令后误以为「长镜也可以不写分段」 | 长镜提示词退化为一大段 | `duration>=8 && continuousTake=true` 必须给分段的分支**未动**（AC-7 有正面断言） |
| 多人对白缺站位 / 内心独白未标 `inner` | 成片出现「两人同框对镜头说话」「不开口却有台词」 | Q6 字段 + `dialogue_missing_position` / `dialogue_missing_inner` 校验；`inner` 必填布尔（无默认值） |
| 资产派发被当成"本规格的下一步"顺手实现 | 范围失控 + 付费批量化风险 | Q7 已裁决移交 H-2：本规格不放资产按钮逻辑；`deriveAssetPromptInput` 只做只读视图，不含任何生成调用 |
| 表单保存后 S5 仍未 complete（缺 `assetNodeIds`）被当成 bug 修掉 | 用空资产占位糊过 S5 机检 ⇒ 下游分镜提示词拿不到资产锚点 | §5.3 明确「保存 ≠ S5 完成」是正确行为；⛔ 不得放宽 `storyboard_asset_anchor_missing` |
| 表单写入 `data.storyboard.script` 后 S5 产物 hash 变化触发回溯 | 下游 stale | 沿用既有 `chainImpact` 与有界自动重跑机制，本规格不改语义；UI 保存时展示影响面（沿用既有模式） |

## 14. 配图规范自检

已运行 `pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-31-drama-storyboard-structured-script-form-design.md`：**1 篇在范围内，0 个错误，0 个警告**（R1–R8 全通过）。
