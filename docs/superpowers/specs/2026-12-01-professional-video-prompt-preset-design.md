# 专业级长镜头分镜提示词模板体系设计规格

- **状态**：已复审并进入实施（commit / push / merge / deploy / 生产取证另需单独授权）
- **日期**：2026-12-01
- **分支约定**：`feat/professional-video-prompt-preset`，隔离 worktree 基于远端 master `a055c1503ce3068a72c78913896fea60e93a03ff`；不得在旧 `docs/reference-slot-prompt-spec` worktree 上实施，因为该 worktree 仍保留 #1047 已合并的旧本地改动
- **一句话**：为视频节点建立六类结构化 prompt preset（风格 / 配色 / 构图 / 节奏 / 相机镜头 / 时间分段），preset ID 写入 `node.data.videoPromptPreset`，prompt 拼装层展开正文，server 在 `proposeGeneration` 做结构硬门、runtime 做语义软提醒；不把模板正文塞进 prompt-registry 或 `videoSettings`，不在本期引入第二层 LLM prompt-mode。

---

## 0. 配图索引（结构图两类，随本文档演进）

本文档只含结构图，一律 Mermaid 内嵌；不含从竞品截图复制的视觉资产。图表达的是数据流与判定树，不依赖真实比例 / 位置 / 形状。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | preset 选择、节点落盘、prompt 展开、硬门与软提醒的数据流 | §5 | 评审时确认“模板如何被调用、在哪里可审计” |
| 图 2 | 内嵌 Mermaid | 结构硬门判定树：字段合法性、marker、时间分段、auto 解析 | §8 | 明确机器能判什么、不能判什么 |

---

## 1. 目标（5 条，均可验收）

1. **稳定调用模板**：agent 生成视频 prompt 时，能通过专用工具 `set_video_prompt_preset` 显式选择五类基础模板（风格 / 配色 / 构图 / 节奏 / 相机），并把选择结果落到 `node.data.videoPromptPreset`。
2. **长镜头时间分段**：当 `videoSettings.duration >= 8` 且 `continuousTake=true` 时，必须提供连续、不重叠、覆盖 `[0, duration]` 的时间分段；~~4/5 秒短镜禁止写时间分段~~（**2026-12-31 废止**：`duration<8` 不再禁写，见 §4.6 变更注与新规格 §12.3 Q4）。
3. **专业覆盖**：初始 catalog 覆盖用户提供的竞品截图中清晰可见的风格 / 配色 / 构图 / 节奏项，以及用户明确给出的相机机身 / 镜头 / 焦距 / 光圈枚举。
4. **可审计、可拦截**：server 在 `proposeGeneration` 阶段校验 preset ID 合法性、单选约束、`auto` 是否解析成具体值、marker 是否写入 prompt、时间分段是否连续；不合法则 fail-closed，且不发生状态转移。
5. **不重复造轮子**：复用 `imagePromptingGuide` 的 catalog/resolver 模式、`videoPromptSlotContract` 的纯函数 + 硬门模式、`video-prompt-contract` 的 after_tool 软提醒模式；不新建 gate 引擎，不把模板正文塞进 prompt-registry 预算。

---

## 2. 范围（含明确不做）

### 2.1 本刀实施交付

规格通过后，本刀实施以下产物：

- `packages/shared/src/videoPromptPresetCatalog.ts`：六维静态 catalog 与枚举。
- `packages/shared/src/videoPromptPresetContract.ts`：resolve / validate / assert marker 纯函数。
- `packages/shared/src/index.ts`：导出新模块。
- `apps/server/src/agent/agent-canvas-tools.controller.ts` / `.service.ts`：`set_video_prompt_preset` internal endpoint 与 service 方法。
- `apps/server/src/agent/agent-canvas-tools.service.ts`：`proposeGeneration` 视频分支新增 preset 结构硬门。
- `services/pi-runtime/src/tools/canvas-write.ts`：新增 `set_video_prompt_preset` 工具 schema。
- `services/pi-runtime/src/tools/video-prompt-contract.ts`：新增语义质量软提醒。
- `skills/drama-storyboard/SKILL.md`、`skills/drama-motion-video/SKILL.md`、`skills/drama-qc-review/SKILL.md`：新增调用与审片护栏。
- `scripts/verify-video-prompt-preset-docs.ts` + `package.json`：文档契约校验。

### 2.2 实施顺序

按依赖顺序分四段实施，每段先失败测试再实现：

1. shared catalog + contract。
2. server endpoint/service + propose 硬门。
3. runtime tool schema + after_tool 软提醒 + tiering 白名单。
4. 3 个 skills + 文档契约脚本 + 全链路验证。

### 2.3 明确不做

| 不做 | 依据 |
|---|---|
| 不改 prompt-registry 正文 | `PROMPT_SPEC.md` 当前静态预算余量仅 23 字符；把六类模板正文塞进去会触发 L6 硬线 |
| 不把 preset 塞进 `videoSettings` | `videoSettings` 会随 generation request 出网；模板是内容结构，不是 provider 生成参数 |
| 不新增 web UI | 本期由 agent 通过工具调用，用户通过节点 prompt 与 `node.data.videoPromptPreset` 审计；UI 另立刀 |
| 不在本期引入 prompt-mode / LLM 重试 | C 方案改变 agent 行为面；本期先把 B 的结构化基础做实，catalog 预留 `example/useWhen/promptScaffold` 供 C 后续消费 |
| 不复制竞品视觉资产 | 只使用截图中清晰可见的 preset 名称作为 label；正文由本项目自行编写 |
| 不改 `drama-script-writing` / `drama-character-design` / `drama-scene-worldview` / `drama-audio-design` / `video-timeline-editing` | 它们不是长镜头 prompt 模板的拥有者；项目风格圣经仍是上游事实，冲突时以风格圣经为准 |
| 不做 VLM / 审美评分硬门 | 风格、配色、构图是否“高级”属于语义质量；机器只能判结构与可观测事实 |

---

## 3. 等价物检索结论

| 候选资产 | 结论 | 本规格如何使用 |
|---|---|---|
| `packages/agent/src/prompt-modes/`（`PromptModeDefinition`、`generatePromptContent()`、分类与重试） | 可复用但未选中 | 作为 C 阶段的扩展点；catalog 预留 `example/useWhen/promptScaffold` |
| `packages/shared/src/imagePromptingGuide/`（`GenerationScene`、`listGenerationScenes()`、`resolveGuideRequest()`） | 可复用模式 | 复用“静态 catalog + 解析 + 参数门禁”的组织方式；不复用其 `guideSceneId` 单值字段 |
| `packages/shared/src/videoPromptSlotContract.ts` | 强等价物 | 复用“纯函数 analyze/validate + server hard fail + after_tool 纠偏”的接线模式 |
| `services/pi-runtime/src/tools/video-prompt-contract.ts` | 强等价物 | 复用 after_tool 软提醒通道，新增 preset 质量提醒，不改 prompt-registry |
| `packages/agent/src/prompt-modes/modes/commercial-storyboard-presets.ts` | 局部等价物 | 借鉴节奏枚举与秒级 beat 写法；不复用商业 AITO 专属文案 |
| `skills/drama-storyboard/SKILL.md` 镜头表景别 / 角度 / 运动词表 | 局部等价物 | 作为构图与相机运动的上游契约，不把六类模板塞进镜头表 schema |
| `skills/drama-motion-video/SKILL.md` 七段 motion prompt | 落点 | 在其中新增“模板段”与 marker 要求，保留“图管外观、prompt 管时间”铁律 |
| 相机机身 / 胶卷 / 镜头 / 焦距 / 光圈字段 | 无等价物 | 需新建枚举；只表达视觉意图，不伪造真实拍摄元数据 |

---

## 4. 六类 catalog 边界

### 4.1 style（14，单选 / auto）

古偶仙侠风、武侠江湖风、新中式美学风、民国谍战风、港风复古风、年代怀旧风、都市精英风、中式民俗怪谈风、高美感风、末日废土风、3D国漫风、2D国风动画风、国风经典美术片风、粘土动画风。

每条 preset 至少定义：`id`、`label`、`promptScaffold`、`negativeScaffold`、`useWhen`、`example`、`marker`。

### 4.2 color（16，单选 / auto）

暗黑绿色调、清冷蓝色调、月光蓝色调、暖阳金色色调、荒原燃烧色调、暗红夜幕色调、粉紫暮色调、暖沙褐色调、黑白光影色调、红金迷醉色调、复古红绿色调、朦胧霓虹色调、马卡龙色调、红蓝幻境色调、蓝紫流金色调、缤纷糖果色调。

每条 preset 至少定义：`id`、`label`、`promptScaffold`、`negativeScaffold`、`useWhen`、`example`、`marker`。主色 / 辅色 / 对比关系 / 色温倾向写在 `promptScaffold` 内；hex 是可选增强，不作为硬门。

### 4.3 composition（12，单选 / auto）

三分法构图、中心对称构图、对角线构图、十字形构图、L形构图、S形构图、圆形构图、金字塔构图、放射线构图、黄金螺旋构图、框架构图、水平线构图。

每条 preset 至少定义：`id`、`label`、`promptScaffold`、`negativeScaffold`、`useWhen`、`example`、`marker`。`promptScaffold` 必须覆盖主体位置、视线引导、留白、与景别的关系。

### 4.4 rhythm（9，单选 / auto）

一镜到底、舒缓平稳、多景别交替、蒙太奇快切、升格变速、抽帧拖影、正反交替、渐进加速、交叉剪辑。

长镜头只应单选 `一镜到底` / `舒缓平稳` / `渐进加速` / `升格变速` 等兼容 one continuous take 的节奏；`蒙太奇快切` / `交叉剪辑` / `多景别交替` / `正反交替` 与 `continuousTake=true` 冲突时，硬门拒绝并提示拆镜或关闭 continuousTake。每条 preset 至少定义：`id`、`label`、`promptScaffold`、`negativeScaffold`、`useWhen`、`example`、`marker`。

### 4.5 camera（四槽位，各单选 / auto）

- 机身（10）：Sony Venice、Arri Alexa35、Arri Alexa65、Red V-Raptor、Panavision DXL2、Arricam LT、Arriflex 435、IMAX Keighley、IMAX film camera、auto
- 镜头（11）：Zeiss Ultra Prime、Cooke SF 1.8x、Canon K-35、Cooke S4、Cooke Panchro、Arri Signature Prime、Helios、Panavision C-series、Panavision Primo、Hawk Class X、auto
- 焦距（8）：8mm、14mm、24mm、35mm、50mm、75mm、125mm、auto
- 光圈（4）：f/1.4、f/4、f/11、auto

展开只写视觉意图（景深、畸变、肤色过渡、运动稳定性），不写成真实器材事实声明。每个 `auto` 槽位必须写成 `auto→具体枚举值`，具体值必须命中对应四槽位白名单。

### 4.6 timeSegments（多段，条件必填）

- 触发条件：读取 `node.data.videoSettings.duration`；当 `duration >= 8` 且 `continuousTake=true` 时必填。
- 每段：`{ startSec, endSec, action }`。
- 区间必须连续、不重叠、不超界，并覆盖 `[0, duration]`。第一段 `startSec` 必须为 `0`，最后一段 `endSec` 必须等于 `duration`。
- 每段只写一个变化；禁止把静帧外观重述成多段。
- 短镜（4/5 秒或任意 `duration < 8`）不写时间分段；写了则 hard fail，提示拆镜或加长时长。
  - ⚠️ **2026-12-31 变更（已被取代）**：该条由 `docs/superpowers/specs/2026-12-31-drama-storyboard-structured-script-form-design.md` §12.3 二次裁决**废止** —— 删 `duration < 8 && hasSegments` 的 fail 分支，任何合法时长都允许逐段 `timeSegments`（连续性/覆盖校验照跑）；护栏改为段密度提示。理由：行业实践（Seedance 2.5「5 秒建议 2–3 个时间戳」/ Kling 4.0 分段示例）+ 模型最小时长本就是 4s（`<4s` 门不可达）。本行保留为历史记录，实施以新规格为准。
- `continuousTake=false` 时允许 `timeSegments` 缺省；若提供，仍必须满足连续、不重叠、覆盖声明规则。

---

## 5. 架构与数据流

见 图 1 了解 preset 从选择、落盘、prompt 展开到硬门与软提醒的完整数据流。

*图 1 · preset 从选择、落盘、prompt 展开到硬门与软提醒的完整数据流。*

```mermaid
flowchart TD
  A[agent 判断视频模板] --> B[set_video_prompt_preset IDs + auto resolved]
  B --> C[server 校验 catalog / 单选 / auto / 时间分段]
  C -->|通过| D[写 node.data.videoPromptPreset]
  C -->|拒绝| E[返回可行动 reason]
  D --> F[resolveVideoPromptPreset 展开 prompt blocks]
  F --> G[agent 合成节点 prompt]
  G --> H[proposeGeneration 结构硬门]
  H -->|通过| I[pending_confirm / 自动生成]
  H -->|拒绝| E
  I --> J[after_tool 语义软提醒]
```

### 5.1 新模块

- `packages/shared/src/videoPromptPresetCatalog.ts`
  - 六维静态 catalog
  - `listVideoPromptPresets()` / `getVideoPromptPreset()`
  - `formatPresetCatalogForSystem()`（为后续 C 预留，本期不注入 prompt-registry）
- `packages/shared/src/videoPromptPresetContract.ts`
  - `resolveVideoPromptPreset(preset)` → `{ blocks, markers, warnings }`
  - `validateVideoPromptPreset({ preset, duration })` → verdict
  - `assertPromptHasPresetMarkers({ prompt, preset })` → verdict
- `packages/shared/src/index.ts` 导出上述模块。

### 5.2 新工具与端点

- Runtime tool：`set_video_prompt_preset`
- Server endpoint：`POST /agent/internal/set-video-prompt-preset`
- Service method：`AgentCanvasToolsService.setVideoPromptPreset()`
- 写入：仅 `node.data.videoPromptPreset`，不碰 `videoSettings`、不改 provider 请求体、不自动改写 prompt 正文。

### 5.3 节点数据契约

```ts
interface VideoPromptPresetSlot {
  id: string // concrete preset id 或 'auto'
  resolved: string // concrete label；id='auto' 时必须给出
}

interface VideoPromptPresetData {
  style: VideoPromptPresetSlot
  color: VideoPromptPresetSlot
  composition: VideoPromptPresetSlot
  rhythm: VideoPromptPresetSlot
  camera: {
    body: string // concrete enum 或 'auto→concrete enum'
    lens: string
    focal: string
    aperture: string
  }
  timeSegments?: Array<{ startSec: number; endSec: number; action: string }>
  continuousTake?: boolean
}
```

- `style/color/composition/rhythm` 的 `id='auto'` 时，`resolved` 必须是同维度 concrete label。
- `camera` 四槽位每槽必须是白名单 concrete value 或 `auto→白名单 concrete value`；裸 `auto` 视为未解析。
- 工具返回展开 blocks 与 markers；agent 负责把 marker 与 blocks 合成节点 prompt；`proposeGeneration` 负责检查最终结果。

### 5.4 与既有契约的关系

- `videoPromptSlotContract` 先校验对象引用槽位；preset 硬门后校验模板结构。两者都失败时，以先执行的槽位契约 reason 为准。
- 本规格不替代 `T1` 不进视频模型、`@I1` 是侧栏芯片、画布引用写 `(I1)` 等既有规则。
- `videoPromptPreset` 缺失时不静默兜底；已有视频节点在生成前必须调用 `set_video_prompt_preset` 补齐。该兼容风险在 §11 登记。

---

## 6. marker 规则

固定 marker 格式：

```text
[风格=港风复古风]
[配色=复古红绿色调]
[构图=三分法构图]
[节奏=一镜到底]
[相机=Sony Venice+Cooke S4+35mm+f/4]
```

`auto` 写法：

```text
[风格=auto→都市精英风]
[配色=auto→清冷蓝色调]
[构图=auto→三分法构图]
[相机=auto→Sony Venice+Cooke S4+35mm+f/4]
```

硬门规则：

1. marker 使用 ASCII 方括号 `[ ]` 与中文维度名，格式为 `[维度=值]`。
2. 每个维度必须且只能出现一个 marker；`相机` marker 必须包含四段，用 `+` 分隔，顺序为 `body+lens+focal+aperture`。
3. `auto` 必须写成 `auto→具体值`，且具体值必须命中对应 catalog 白名单；裸 `auto` 拒绝。
4. marker 必须与 `node.data.videoPromptPreset` 计算出的 expected marker 完全一致；不接受只写中文 label 而节点仍是 auto 的形式。
5. 硬门只检查 marker 存在、格式合法、值与 preset 契约一致；不检查长段 scaffold 是否逐字出现。这样 agent 有自然表达空间，机器仍有稳定锚点。

---

## 7. 软提醒规则

after_tool 新增 `VIDEO_PRESET_QUALITY_REMINDER`，只提醒、不 hard fail；沿用现有 `upsert_media_node(target_type=video)` 成功后的注入点，不新增 after_tool 拦截逻辑：

1. 是否只写“高级感 / 电影感 / 氛围感”等空话，没有写具体视觉参数。
2. 是否把风格与配色写成同一件事（如“港风 + 港风色”重复占位）。
3. 是否重述静帧外观，而不是写变化。
4. 相机 marker 是否只列器材名，没有写景深 / 畸变 / 运动稳定性的视觉意图。
5. 长镜头是否多动作抢注意力，是否与 one continuous take 冲突。

提醒不得改变工具 args、不得吞掉错误、不得在错误结果上追加；仍遵循“先截断、后拼接、无提醒返回同长度数组”的既有纪律。

---

## 8. 硬门判定树

见 图 2；机器只判结构与可观测事实，不判审美质量。

*图 2 · proposeGeneration 阶段结构硬门判定树，机器只判结构与可观测事实。*

```mermaid
flowchart TD
  A[proposeGeneration video] --> A0[既有 videoPromptSlotContract]
  A0 -->|拒绝| R0[既有 ref slot reason]
  A0 -->|通过| B{videoPromptPreset 存在?}
  B -->|否| R1[invalid_prompt_preset]
  B -->|是| C{六维齐全且单选?}
  C -->|否| R1
  C -->|是| D{ID 在 catalog / auto 已解析?}
  D -->|否| R1
  D -->|是| E{prompt 含全部 marker?}
  E -->|否| R2[missing_prompt_preset_marker]
  E -->|是| F{需要时间分段?}
  F -->|是且缺失/断裂| R3[invalid_time_segments]
  F -->|否但写了时间段| R3
  F -->|通过| G{节奏与 continuousTake 冲突?}
  G -->|是| R4[incompatible_preset_combination]
  G -->|否| PASS[进入既有状态转移]
```

新增 reason 必须沿用现有可行动错误风格：`confirmed:false + reason + message`，不得静默兜底，不得写入 `pending_confirm`、不得递增 proposalEpoch。

四个新增 reason：

| reason | 触发 |
|---|---|
| `invalid_prompt_preset` | preset 缺失、字段缺失、单选维度多值、ID 非法、auto 无具体值或具体值不在 catalog |
| `missing_prompt_preset_marker` | prompt 缺 marker、marker 格式错、marker 与 preset 不一致 |
| `invalid_time_segments` | 长镜头缺时间段、时间段断裂/重叠/超界/不覆盖、短镜写了时间段 |
| `incompatible_preset_combination` | `continuousTake=true` 与快切/交叉剪辑/多景别交替/正反交替冲突 |

---

## 9. skill 改动清单

### 9.1 必改 3 个 skills

| Skill | 改动 |
|---|---|
| `skills/drama-motion-video/SKILL.md` | 七段结构新增“模板段”；明确 `set_video_prompt_preset` 调用时机、marker 格式、时间分段触发条件、相机视觉意图写法 |
| `skills/drama-storyboard/SKILL.md` | 镜头表与静帧 prompt 增加“风格 / 配色 / 构图 / 节奏槽位来源”说明；不改镜头表字段 schema |
| `skills/drama-qc-review/SKILL.md` | 登记 4 个新 reason；把模板 marker 与时间分段纳入 L0 机器硬门，审美质量仍保留人工审片 |

### 9.2 不改 5 个 skills

`drama-script-writing`、`drama-character-design`、`drama-scene-worldview`、`drama-audio-design`、`video-timeline-editing`。

理由：它们分别是剧本、角色资产、项目风格圣经、音频、成片剪辑的拥有者，不是单镜头视频 prompt 模板的拥有者；项目风格圣经仍作为 preset 选择时的上游约束，冲突时以风格圣经为准。

### 9.3 不改 prompt-registry 正文

仅保持已有 `@I1` / 画布 `(I1)` 规则；新增模板正文不进静态预算。

---

## 10. 测试与验收

### 10.1 纯函数 / catalog

- catalog 完整性：四类 label 数量分别为 14 / 16 / 12 / 9；相机四槽位数量为 10 / 11 / 8 / 4；ID 与 marker 唯一。
- `validateVideoPromptPreset()`：合法单选、非法 ID、缺维度、auto 无 resolved、auto→值不在 catalog、多选中冲突、时间分段断裂、短镜写时间段、长镜缺时间段。
- `assertPromptHasPresetMarkers()`：全 marker 通过、缺单个 marker、auto marker 格式错、相机槽位不全、marker 与 preset 不一致。

### 10.2 server 集成

- `proposeGeneration` 缺 preset → `invalid_prompt_preset`，节点不转移状态。
- prompt 缺 marker → `missing_prompt_preset_marker`。
- 时间段断裂 → `invalid_time_segments`。
- `continuousTake=true` + `蒙太奇快切` → `incompatible_preset_combination`。
- 合法 preset + 合法 prompt → 进入既有 pending_confirm / auto 分支。
- 槽位契约错误同时存在时，仍先返回既有 ref slot reason。

### 10.3 runtime 工具

- `set_video_prompt_preset` schema 暴露六维与相机四槽位。
- 工具返回展开 blocks、markers 与 expected prompt section。
- after_tool reminder 包含 5 条语义质量提醒。
- 新增工具进入 write 核心链路白名单，且 tiering 测试通过。

### 10.4 文档契约

新增 `verify-video-prompt-preset-docs.ts`，校验 3 个 skills、shared catalog/contract 与 runtime reminder 包含必要字符串；接入 `package.json` script。

### 10.5 验收口径

| 验收项 | 通过标准 |
|---|---|
| 模板调用 | agent 可通过专用工具一次写入五类基础 preset；长镜头可补时间分段 |
| 结构硬门 | 所有结构错误 fail-closed，且不污染节点状态或 epoch |
| 语义软提醒 | 只追加提醒，不 hard fail，不改变 args |
| 文档覆盖 | 3 改 5 不改与 4 个 reason 登记完整 |
| 预算 | prompt-registry 静态字符数不变 |
| 回归 | 既有 `videoPromptSlotContract` 全部判据仍通过 |

---

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| catalog 太大导致 agent 选择困难 | `useWhen` 摘要注入 system/fewShot；本期不进 prompt-registry，后续 C 消费 |
| 器材名诱发虚假“真实拍摄”声明 | 展开只写视觉意图；软提醒禁止伪造拍摄元数据 |
| 风格与配色 / 构图互相打架 | 单选 + `incompatible_preset_combination` 只判已知硬冲突；其余交人工审片 |
| 时间分段与“一镜一动作”冲突 | 只在 `duration>=8 && continuousTake=true` 必填；~~短镜写了就拒~~（**2026-12-31 废止**：短镜可写分段，见 §4.6 变更注） |
| 已有视频节点没有 preset，生成时被硬门拒绝 | 这是 fail-closed 的预期行为；skills 明确生成前必须先调用 `set_video_prompt_preset`，错误信息给出可行动修复提示 |
| 用户希望前端选择器 | 本期明确不做；node.data 结构已为后续 UI 预留 |

---

## 12. 后续 C 方案扩展点（不在本期实施）

当 B 上线并抽样发现“结构合法但 prompt 文本质量仍不稳定”时，另立 C 规格：

- 新增 `professional_video_storyboard` prompt-mode。
- 读取 catalog 的 `promptScaffold / negativeScaffold / example / useWhen`。
- 引入 fewShot 与失败重试。
- 继续写入同一 `node.data.videoPromptPreset`，不改本期硬门契约。

本期只预留字段，不实施 C。
