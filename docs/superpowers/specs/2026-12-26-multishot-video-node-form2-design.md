# 规格：一节点多硬切镜头（形态2 · multi-shot 视频节点升级）

日期：2026-12-26
状态：**待立项**（形态1 已落分支 `feat/storyboard-beat-group` 提交 `b89340646`；本规格在形态1 完成后立，等待拍板）
基线：`origin/master` `cbbe095e`；形态1 规格 `2026-12-26-storyboard-beat-group-form1-design.md`
关联：
- `2026-12-01-professional-video-prompt-preset-design.md` §4.4 / §4.6 / §8（rhythm 互斥与 timeSegments 硬门）
- `2026-12-07-multi-beat-long-shot-design.md` §4 阶段二（真实出片对比 QC 门槛）
- `2026-12-08-bible-knife-anchor-and-refslot-design.md` §2 刀 1/刀 2（anchor 整串与槽位硬门）

## 0. 配图索引

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 形态1 与形态2 的判定分叉、preset 契约扩展与 QC 门槛 | §3 | 评审时确认「何时允许硬切、哪些硬门需要同步升级」 |

## 1. 形态边界与诉求

- **形态1（已落）**：`一节点 = 一镜多 beat 连续镜头`，`continuousTake=true`，要求同机位逻辑与连续时空，8–12s 时间轴覆盖 `[0, duration]`。
- **形态2（本规格）**：`一节点 = 多硬切镜头（multi-shot）`，单次生成承载多个景别/机位不同的镜头（如 S06 便签 ECU → S07 脸色 CU → S08 递手机 MS），以进一步减少视频节点数。
- **行业依据**：Kling VIDEO 3.0 Multi-Shot（Custom 模式每镜指定时长/景别/动作，最多 6 镜，3–15s）；Veo 3.1 `[00:00-00:02]` timestamp（8s 内 4 段，模型决定切点与转场）；Sora 2 官方允许单 prompt 多 shot block（每 block 一相机设置 + 一主体动作 + 一光照配方）；Meta Muse Video 2 给出 `Shot 1, 0-3s … Shot 2, 3-6s …` 范例，但明言时间是 guidance 非精确约束，约 10s 为遵循度甜点；Seedance 2.0 多镜头叙事。
- **反向证据（决定启用门槛）**：Sora 2 建议短片段更可靠；Meta 指出长片段易漏 beat、加切、乱序；实测长片段采纳率约 25%。因此形态2 是**能力扩展 + 按语义选择**，不是默认强推。

## 2. 第一原则：等价物检索结论表

| # | 候选新增物 | 检索到的等价物（回代码核实） | 结论 |
|---|---|---|---|
| 1 | 新时间段解析 / 区间校验 | `TIME_SEGMENT_MARKER`（`anchorPhraseContract.ts:24`）、`validateTimeSegmentIntervals`（`videoPromptPresetContract.ts`）、`validateStoryboardTable`（`storyboardBeatContract.ts`） | **不新建**：形态2 直接复用三段既有契约，只扩展语义标注 |
| 2 | 多镜头 rhythm 白名单 | `VIDEO_PROMPT_RHYTHM_PRESETS`（9 个 label，含 `蒙太奇快切 / 交叉剪辑 / 多景别交替 / 正反交替`）与 `CONFLICT_RHYTHM_LABELS`（`videoPromptPresetContract.ts:75`） | **不新建词表**：扩展互斥判定条件，允许 `multiShot=true` 时配合快切族 |
| 3 | 每 shot 的引用槽位绑定 | `validateVideoPromptSlotContract`（`videoPromptSlotContract.ts`）节点级 refs + `objectSection` 一槽一职；`parseStoryboardShotId` / `buildGroupTimeSegments` | **接线优先**：优先在 `action` 文本内逐 shot 写 `对象名(refKey)=职责`，仅当实测槽位歧义时才新增可选 `shotRefKeys` 字段 |
| 4 | 新模型 / 新路由 / 新 UI 模式 | 已接线视频模型与 `timeSegments` 字段（preset 契约） | **不做**：形态2 是 prompt 结构变体 + preset 契约放宽，零新模型、零新 UI |

## 3. 设计

见 图 1 了解形态1/2 的分叉与启用门槛。

```mermaid
flowchart TD
  A[镜头表 Vxx 分组] --> B{组内是否同一连续时空与机位逻辑?}
  B -->|是| C[形态1: continuousTake=true, 一镜多 beat]
  B -->|否, 需硬切| D[形态2: multiShot=true, 多硬切镜头]
  C --> E[既有 validateVideoPromptPreset 硬门]
  D --> F[扩展 preset 契约: 允许快切族 + 每 shot 显式切点]
  E --> G[真实出片对比 QC]
  F --> G
  G -->|不过闸| H[维持形态1, 不强推]
```

*图 1 · 形态1 与形态2 的语义分叉、契约扩展与真实出片 QC 启用门槛。*

### 3.1 镜头表扩展（11 列不变）

- `Vxx` 分组允许包含硬切镜；Beat 列在每个时间段标 `Shot N: 景别/角度/运动 + 动作`，切点写成 `Hard cut to …`（与 `[t0-t1s]` 时间轴共存）。
- `validateStoryboardTable` 复用：`Σ(beat 区间) == 时长`、连续覆盖 `[0, Σ时长]`、分组总时长 ≤ `duration.max` 全部保持；新增软判据「同 `Vxx` 内若景别/机位跳变，必须标 `multiShot` 且每段带 Shot N」，不新增列。

### 3.2 preset 契约扩展（唯一代码改动面）

- `VideoPromptPresetData` 增可选 `multiShot?: boolean`（默认 false）。
- `validateVideoPromptPreset`：
  - `needsSegments = duration >= 8 && (continuousTake === true || multiShot === true)`；
  - `continuousTake === true && multiShot === true` 互斥（避免语义打架）；
  - `CONFLICT_RHYTHM_LABELS` 快切族仅在 `multiShot === true` 时放行，且每段必须含 `Shot N` 标记与连续切点；
  - ~~`duration < 8` 的短镜禁写分段规则保持不变。~~（**2026-12-31 注**：该禁令已按 `2026-12-31-drama-storyboard-structured-script-form-design.md` §12.3 Q4 **删除**——任何合法时长都允许 `timeSegments`；本规格引用的是旧规则，实施时以新规格为准）
- `expectedPresetMarkers` 与 `resolveVideoPromptPreset` 透传 `multiShot` 与 `timeSegments`，不改既有 marker 格式。

### 3.3 skill 文案

- `drama-storyboard 0.8.0`：分组判据补「形态2 多硬切镜头」与 `Shot N` 标记写法。
- `drama-motion-video 0.10.0`：新增「多硬切镜头变体」——每个 shot block 一相机设置 + 一主体动作 + 一光照配方；anchor phrase 逐 shot 整串复制；逐 beat 复用参考职责；`generateAudio=false` 保持与 TTS 二选一；明确提示时间落点为 guidance 非帧级约束。

### 3.4 阶段门槛（真实出片 QC）

启用前必须完成形态1（12s 多 beat）与形态2（12s 多硬切，如 S06–S08）及 `5s×N` 短镜拼接的三方对比 QC：
1. 一致性：逐 shot 核身份（人脸/服装）、几何（场景布局）、anchor 整串命中；
2. 切点：实测切点落点与计划的偏差（行业实测 ±0.5s 级，非帧级精确）；
3. 成本：单节点失败重出 vs 单镜失败重出的总生成次数、积分消耗；
4. 门槛：一致性不过或切点乱序 ⇒ 如实记录并维持形态1，不强推、不造新范式。

### 3.5 明确不做

平台级多 beat 时间轴编辑器、新模型/新路由、新 UI 模式（第一原则判为重复造轮子）。

## 4. 验收判据

1. `videoPromptPresetContract.test.ts` 扩展 `multiShot` allow/deny 用例（快切族放行、与 `continuousTake` 互斥、缺 Shot N 拒绝），变异自检转红。
2. `verify-storyboard-beat-contract.ts` 扩展形态2 示例表与关键句断言。
3. `pnpm -r build`、`pnpm verify-spec-figures`、`verify-tool-tiering` 全绿。
4. 真实出片对比 QC 报告落盘（通过 / 不通过两态皆可接受；禁止无证据宣告通过）。
5. 合并 / 部署 / 生产取证需单独授权，本规格不含上线动作。

## 5. 不变量与风险

- 形态1 的所有既有契约与单测保持向后兼容（`multiShot` 默认 false）。
- 单节点多硬切的失败代价与漂移风险高于单镜，上游限流期（429）优先形态1 或短镜，不以「节点数最少」为唯一目标。
- 真实出片 QC 未通过即维持形态1，不宣称形态2 为已验证最佳实践。
