# 规格：分镜 Beat 时间轴 + 节点分组（形态1 · 一节点一镜多 beat）

日期：2026-12-26
状态：**已拍板，实施中**（用户 2026-12-26 授权「先完成形态1后再立规格升级支持形态2」）
基线：`origin/master` `cbbe095e`；worktree `.worktrees/storyboard-beat-group`（分支 `feat/storyboard-beat-group`）
关联：
- `2026-12-01-professional-video-prompt-preset-design.md` §4.6（timeSegments 契约与 8s 阈值）
- `2026-12-07-drama-shot-duration-capability-design.md`（`duration.max` 能力接线）
- `2026-12-07-multi-beat-long-shot-design.md`（B-1 长镜头分段变体，阶段二 QC 未启动）
- `2026-12-07-longshot-default-and-ref-duty-design.md`（A-1 两阶段默认、A-2 参考职责）
- 形态2 升级规格见 `2026-12-26-multishot-video-node-form2-design.md`（本规格落地后再立）

## 0. 配图索引

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 镜头表 Beat 时间轴 → 确定性契约 → preset timeSegments → 视频节点的数据流 | §3 | 评审时确认「判据打在真实消费路径、无重复造轮」 |

## 1. 背景与问题（生产取证）

会话 `cmy2obdy2030umz014f3xkzap`（《末班车》EP01）：
- gSeq 6167 确实加载了 `drama-storyboard 0.6.0`，gSeq 11695 写入镜头表文本节点 `text-1798184750210-13`；
- 实际只写了 6 列 `# / 景别 / 画面描述 / 角色ref / 场景ref / 时长`，而 skill 阶段三规定 11 列固定顺序；
- 全会话 **0 次**「模型选项」读取工具调用（agent 在 gSeq 14049 臆测「模型默认 15s、多数模型最短 5s」），16 个 2–4s 镜头（合计 41s）被一律设为 `video_duration: 5`；
- 由此产生 16 个 5s 视频节点、无多 beat 时间轴，且目标节点 202 次 429 限流重试全失败。

根因分层：①镜头表缺 Beat 时间轴与节点分组 ⇒ 下游无从接线；②秒数来源无确定性证据 ⇒ 靠臆测；③「一镜 = 一个视频节点」未打破 ⇒ 节点数膨胀。本规格解决 ①② 与形态1 的 ③；形态2（一节点多硬切镜头）另立规格。

## 2. 第一原则：等价物检索结论表

| # | 候选新增物 | 检索到的等价物（回代码核实） | 结论 |
|---|---|---|---|
| 1 | 新的时间段正则 | `packages/shared/src/anchorPhraseContract.ts:24` `BEAT_MARKER` 已解析 `[0-4s]` / `0–4s：`（半角/全角连字符） | **不新建**：导出为 `TIME_SEGMENT_MARKER` 单一真源，新契约直接复用 |
| 2 | 新的区间连续性/覆盖校验器 | `packages/shared/src/videoPromptPresetContract.ts:174-196` `validateTimeSegments` 内含连续、不重叠、从 0 起、末段等于 duration 的循环 | **不新建**：下沉导出 `validateTimeSegmentIntervals(segments, duration)`，供 preset 硬门与镜头表契约共用；`>=8 && continuousTake` 策略仍只留在 preset 硬门 |
| 3 | 新的 `timeSegments` 结构 | `VideoPromptPresetTimeSegment = { startSec, endSec, action }`（`videoPromptPresetContract.ts:29-31`） | **不新建**：镜头表 Beat 解析结果直接使用该形状，可零转换喂给 `set_video_prompt_preset` |
| 4 | 新的模型上限表 | `resolveVideoModelCapabilities`（`videoModelCapabilities.ts:37`）+ `listNodeModelOptions` 已暴露 `duration:{min,max,allowed}` | **不新建**：镜头表契约只接受调用方传入 `maxDuration`，数字 SSOT 仍在 `@lnkpi/shared` |
| 5 | 新的「节点分组」数据表/列 | 镜头表 Shot ID 列本身可承载 `V01·S01` 前缀 | **不新增列/表**：分组从 Shot ID 解析，backward-compatible（裸 `S01` = 一镜一节点） |
| 6 | 11 列强制硬门 | 现有 `validateVideoPromptPreset` / `validateVideoPromptSlotContract` 在 `propose_generation` 路径硬拒；11 列是 markdown 文案约定、无结构化消费方 | **不做 11 列硬门**：只做「Beat 时间轴 ↔ 时长 ↔ `duration.max` ↔ 分组」的确定性契约 + skill 示例表静态门禁 |

## 3. 设计（形态1：一节点 = 一镜多 beat 连续镜头）

### 3.1 镜头表契约（11 列不变，两处升级）

- **Beat 列复合化**：写 `[t0-t1s] 叙事目的/变化；[t1-t2s] …`，与 `VideoPromptPresetTimeSegment` 一一对应；静帧提示词阶段仍不写分段（`verify-drama-b-docs.ts` 既有约束保持）。
- **时长列保持数值**（如 `12s`）：`validateVideoPromptPreset` 依赖数值 `duration`，不得改成区间串。
- **Shot ID 前缀表分组**：`V01·S01`、`V01·S02`… 表示同属视频节点 `V01`；裸 `S01` 表示一镜一节点（兼容旧写法）。同组行须在表中连续，组内 Beat 时间轴按行序拼接连续覆盖 `[0, Σ时长]`，且 `Σ时长 ≤ duration.max`。

见 图 1 了解从镜头表到视频节点的完整数据流。

```mermaid
flowchart TD
  A[drama-storyboard 写 11 列表] --> B[Beat 列时间轴 + Shot ID 分组前缀]
  B --> C[storyboardBeatContract 纯函数校验]
  C -->|Σbeat=时长 且连续覆盖 且≤duration.max| D[VideoPromptPresetTimeSegment 数组]
  C -->|违例| E[指名行号与原因，回修镜头表]
  D --> F[drama-motion-video 回读镜头表与基准卡]
  F --> G[set_video_prompt_preset: continuousTake=true]
  G --> H[validateVideoPromptPreset 硬门 + 生成]
```

*图 1 · 镜头表 Beat 时间轴经确定性契约转为 preset timeSegments 并落入单节点多 beat 生成的数据流。*

### 3.2 `@lnkpi/shared` 纯函数契约

新增 `packages/shared/src/storyboardBeatContract.ts`（零 IO、零 DB）：

- `parseStoryboardShotId(raw)`：`/^(V\d+)\s*[·•]\s*(S\d+[A-Z]?)$/i` → `{ videoNodeId, shotId }`；裸 `Sxx` → `{ videoNodeId: undefined, shotId }`。
- `parseStoryboardBeats(cell)`：复用 `TIME_SEGMENT_MARKER` 抽出 `{ startSec, endSec, action }[]`，action 为标记后的正文。
- `validateStoryboardTable(markdown, opts?: { maxDuration?: number })`：解析含 `Shot ID / Beat / 时长` 表头的 markdown 表，逐行校验 `Σ(beat 区间) === 时长`、调用 `validateTimeSegmentIntervals` 保证连续覆盖 `[0, duration]`；分组校验行连续、组内 beat 拼接覆盖 `[0, Σ时长]`、总时长 ≤ `maxDuration`。
- `buildGroupTimeSegments(verdict)`：把分组拼接结果直接产出为 `VideoPromptPresetTimeSegment[]`，供后续接线（本规格不做 server 自动写入，避免新增无人消费的调用路径）。

### 3.3 skill 文案落地

- `drama-storyboard 0.7.0`（MAJOR 流程性变更）：阶段三镜头表 Beat 列复合时间轴、Shot ID 分组前缀、时长数值与 `duration.max` 校验、语义边界合并规则；附一份**规范示例 11 列表**（供静态门禁抽取验证）。
- `drama-motion-video 0.9.0`（MAJOR 流程性变更）：先 `tool_search` 搜「读节点」回读镜头表与基准卡；消费 `V01·S01/S02/...` 分组，`continuousTake=true` + 时间轴覆盖 `[0, duration]`；保留「一镜 → 一段 motion 描述」与 anchor phrase 整串逐 beat 复制；形态2（多硬切镜头）不在本版。

### 3.4 静态门禁

新增 `scripts/verify-storyboard-beat-contract.ts`：①从 `skills/drama-storyboard/SKILL.md` 抽取规范示例表文本，**调用真实 `validateStoryboardTable`**（非复刻逻辑）并断言通过；②断言两份 skill 的关键约束句存在；③变异自检：把示例表某行 Beat 区间改短、或把 `V01` 组总时长改超 `maxDuration`，真实校验器必须转红。

## 4. 验收判据

1. `packages/shared/src/storyboardBeatContract.test.ts`：覆盖单 beat / 多 beat / 分组拼接 / 非连续分组 / 区间缺口 / 区间重叠 / 末段未覆盖 / `Σbeat ≠ 时长` / 超 `maxDuration` / 裸 Shot ID 兼容；每条配变异自检。
2. `pnpm verify-storyboard-beat-contract`、`pnpm verify-drama-b-docs`、`pnpm verify-drama-shot-duration-docs`、`pnpm verify-video-prompt-preset-docs`、`pnpm verify-tool-tiering`、`pnpm verify-spec-figures` 全绿。
3. `packages/shared` `tsc --noEmit` 绿（vitest 只转译不检查类型，必须补）。
4. 门禁咬得住：删示例表关键行 / 改坏区间 ⇒ 退出码 1；删 skill 关键句 ⇒ 退出码 1。
5. 本规格只落分支，**不合并、不部署、不改生产数据**（合并/部署/取证/复测需单独授权）。

## 5. 不变量与风险

- 第一原则：全部复用既有正则、区间校验器与 `timeSegments` 形状，零新工具、零新数据表、零新 UI 模式。
- A1 红线：skill 正文只写「`tool_search` 搜『读节点』/『模型选项』」，不点名延迟工具。
- 「长镜头分段变体待真实出片 QC」仍如实保留；形态1 是提示词形态与契约默认，不宣称必然一次出片成功。
- 不做 11 列强制硬门（列齐 ≠ 质量，且会挡住合法简表路径）；确定性判据只打在会真实导致下游失败的「时间轴/时长/分组/能力上限」上。
- 形态2 要求扩展 preset 契约与每 shot block 的槽位映射，见独立规格。

## 6. 与形态2 的关系

形态1 交付后，形态2（`一节点 = 多硬切镜头`）才立规格升级：放开 `continuousTake=true` 与快切族 rhythm 的互斥、把分段语义从 `[t0-t1s] 事件` 扩展为 `[t0-t1s] Shot N: 景别/角度/运动 + 动作`、补每 shot block 的 refs/anchor 映射，并以真实出片对比 QC 为启用门槛。
