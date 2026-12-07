# 规格：多 beat 长镜头叙事（B 项，已拍板轻量立项）

日期：2026-12-07
状态：**已拍板 = 轻量立项，分两阶段；不做平台级多 beat 编辑器**（原「立项候选，待拍板」已升级）
关联：A 项 `docs/superpowers/specs/2026-12-07-drama-shot-duration-capability-design.md`（已完成并上线 `8017eab22`）
基线：权威 HEAD `8017eab22`；worktree `.worktrees/multi-beat-b`
落地状态（2026-12-07）：**阶段一已落**（skill 文案 + 静态门禁 `verify-drama-b-docs`，本地全绿 + 变异自检转红）；**阶段二未启动**（出片通道待恢复，见 §4）

## 0. 拍板结论（2026-12-07）

- **B-1 立项形态**：轻量，分两阶段。阶段一＝零成本准备（skill 长镜头变体 + seedance reference prompt 契约核实，不依赖出片）；阶段二＝出片通道恢复后真实对比 QC。
- **不立项**：平台级多 beat 编辑器、新的第四 UI 模式、新模型/新路由——第一原则判定为重复造轮子，明确排除在本规格外。
- **门槛**：阶段二 QC 不通过或 prompt 契约不支持，如实记录并维持现状（一镜一信息点），不强推。
- **B-2**：角色换声决策另见 `docs/superpowers/specs/2026-12-07-multi-role-voice-design.md`，其结论（沿用 VoiceStudio 音色库 + 定妆图参考，不靠视频自带音频造音色库）是本规格的音频分工前提。

## 1. 诉求（用户原话归纳）

当前短剧分镜视频节点是「一镜一个信息点、5s 一段、首帧 i2v」，S01A–S01E 五镜只覆盖 ~25s。用户希望：

- 单节点承载**分段时间轴**（`[0-1s]…[4-7s]…[11-12s]`）的多 beat 叙事；
- 一节点覆盖更多剧情，EP01 至少 1 分钟，一集 2–3 分钟时节点数大幅减少。

## 2. 第一原则：等价物检索结论表

| # | 候选新增物 | 检索到的等价物 | 结论 |
|---|---|---|---|
| 1 | 支持长时序/多参考的新模型 | **seedance 2.5 已接线**：`videoModelCapabilities.ts:53` `SEEDANCE_25_TASK_TYPES=['auto','reference','edit','extend']` + `supportedTaskTypes` 已暴露；`upstreamRouting.ts` apimart 路由已上；`videoModelProfiles.ts` 双 gateway（standard `seedance-2.5` / flash `seedance-2-5-flash`） | **不引新模型**，复用 seedance 2.5 的 `reference` task type |
| 2 | 新的「多参考」UI 模式 | 平台 `reference_to_video` 模式（`VideoDockPanel.vue`）仅 MiniMax H3 有；但 seedance 2.5 的 `reference` 是 **task type**，走 `supportedTaskTypes`，与 H3 的 `videoMode` 是两套接线 | **不新增第四模式**，B 走 seedance task type 路径；H3 路径保持独立 |
| 3 | 新的多 beat 提示词结构 | `drama-motion-video` 六/七段结构明确「只写什么在变、一镜一信息点」；`drama-storyboard` §0.3.1 已声明「静帧不写时间分段，时间分段只在长镜头视频阶段追加」——**时间分段概念已在协议层预留** | **不造全新范式**，扩展 drama-motion-video 的 motion prompt，增加「长镜头分段」变体 |
| 4 | 时长上限突破 12s | agnes-2.5-flash max=12s、seedance 2.0 max=15s；多 beat 12s 已够起步；更长靠末帧续接（skill §72 已有） | **不突破模型上限**，分段在 12–15s 内做，更长靠续接 |
| 5 | 平台级多 beat 时间轴编辑器 | 画布已有文本节点承载镜头表、video 节点参数承载 duration；分段是 prompt 文本契约，不是画布数据结构 | **不新建编辑器**，分段进 prompt；可视化编辑若日后确有诉求另立项 |

**结论**：B 的技术底座（模型、路由、能力声明、协议预留）**已全部存在**，无需上游改造。真正要做的只有「skill 范式的长镜头变体 + agent 驱动」，属于内容工程而非平台工程。

## 3. 关键设计问题与处置

1. **一致性风险**：单节点 12s 多 beat 比 5s 单 beat 更容易身份/几何漂移。skill §54 明确「越长越易漂移」是反对长镜头的原始理由。→ 阶段二用真实出片对比取证，不过闸就维持现状。
2. **提示词契约**：seedance 2.5 的 `reference` task type 是否接受分段时间轴 prompt（vs 单段 motion 描述）？→ 阶段一核实：本地 adapter 已确认 `input.taskType → nativeParams.omni_reference_task_type`（`generation-adapter.ts:1051`）+ `video-provider.ts:378` body 透传；真实上游是否接受分段语义待出片验证，不臆断。
3. **生成参数接线**：seedance 2.5 `generateAudio:true` 自带音频与 `drama-audio-design` TTS 二选一冲突。→ 按 B-2 决策，视频 `generateAudio=false`，换声走 VoiceStudio 音色库，不靠视频自带音频。
4. **失败成本**：12s 单节点失败重出比 5s 贵。→ 阶段一仍先用便宜测试档验证 prompt，通过后再按交付时长出（遵守 A 项纪律）。

## 4. 两阶段实施

### 阶段一 · 零成本准备（不依赖出片通道）

**范围**（纯 skill 文案 + 静态断言，无平台代码、无 DB、无 migration）：

1. `skills/drama-motion-video/SKILL.md` 增加「长镜头分段变体」章节：
   - 触发条件：用户明确要单镜头覆盖多事件 / 分段时间轴，且目标模型 duration.max 允许（遵守 A 项：取 `duration.max`，不硬写）。
   - 写法：`[t0-t1s] 事件A；[t1-t2s] 事件B …` 分段时间轴 + 每段只写「什么在变」（沿用七段结构的相机/主体/动作约束），总时长 ≤ duration.max。
   - 铁律保留：静帧不成立镜头仍做不成；一段一信息点；先便宜测后按镜头表重出。
   - 引用形态：分段 prompt 是 motion 提示词变体，不是新工具、不点名延迟工具（`verify-tool-tiering` A1 红线）。
2. `skills/drama-storyboard/SKILL.md` §0.3.1 预留句回指：长镜头视频阶段的时间分段见 drama-motion-video 变体章节，静帧阶段仍不写分段。
3. 静态断言门禁（复用 `scripts/verify-*-docs.ts` 模式）：断言变体章节关键约束句存在、未点名延迟工具；变异自检删除关键句转红。
4. seedance reference prompt 契约核实报告：读取本地 adapter/provider 契约（已完成于本规格 §2-3），明确「上游语义待出片验证」为阶段二门槛，不伪造结论。

**阶段一验收**：本地 skill 静态门禁全绿 + 变异自检转红 + 契约核实报告落盘。**不触发部署面**（仅 skill 文档 + scripts；如需上线 skill 文案另行授权 deploy/runtime-deploy）。

### 阶段二 · 真实对比 QC（出片通道恢复后）

**前置条件**：apimart/fal 出片通道恢复（当前 2026-12-07 取证：机场订阅节点失联，apimart/fal 走 overseas 代理全 Timeout，服务器侧无法修复，需用户外部动作）。未恢复则阶段二不启动，阶段一成果保持。

**范围**：在真实画布用 seedance 2.5 reference task 生成一个 12s 多 beat 节点，与 5s×N 拼接做对比：

- 一致性：逐 beat 核身份（人脸/服装）、几何（场景布局）、时间落点（beat 边界是否落在指定秒段）。
- 成本：12s 单节点 vs 5s×N 的 credit / 重出率。
- 门槛：一致性不过或 prompt 契约不支持分段时间轴 ⇒ 如实记录、维持现状（一镜一信息点），不强推、不造新范式。

**阶段二验收**：真实出片 QC 报告（通过 / 不通过两态都可接受，禁止无证据宣告通过）。

## 5. 不变量与风险

- 遵守 A 项纪律：任何镜头时长 ≤ 目标模型 `duration.max`；超出拆镜或换模型。
- 遵守 B-2 音频分工：视频 `generateAudio=false`，换声走音色库，无双重人声。
- skill 遵守度非 100%，硬门仍在参数层 `validateGenerationParams`；本规格不声称模型必然遵守。
- 平台级多 beat 编辑器不在本规格范围；「后续再考虑」= 阶段二 QC 通过且确有可视化诉求时另立规格。

## 6. 与 A 项、B-2 的关系

- A 项（已上线 `8017eab22`）：建立「镜头表时长 ≤ 模型 duration.max」纪律，B 全程遵守。
- B-2（音色库决策）：建立「换声走 VoiceStudio 音色库 + 定妆图参考，不靠视频自带音频」，B 阶段二出片按此分工。
