# 立项候选：多 beat 长镜头叙事（B 项）

日期：2026-12-07
状态：**立项候选，待拍板**（A 项完成后登记；未写实施计划、未动代码）
关联：A 项 `docs/superpowers/specs/2026-12-07-drama-shot-duration-capability-design.md`

## 1. 诉求（用户原话归纳）

当前短剧分镜视频节点是「一镜一个信息点、5s 一段、首帧 i2v」，S01A–S01E 五镜只覆盖 ~25s。用户希望：

- 单节点承载**分段时间轴**（`[0-1s]…[4-7s]…[11-12s]`）的多 beat 叙事；
- 一节点覆盖更多剧情，EP01 至少 1 分钟，一集 2–3 分钟时节点数大幅减少。

## 2. 第一原则：等价物检索结论表（决定立项可行性）

| # | 候选新增物 | 检索到的等价物 | 结论 |
|---|---|---|---|
| 1 | 支持长时序/多参考的新模型 | **seedance 2.5 已接线**：`videoModelCapabilities.ts:53` `SEEDANCE_25_TASK_TYPES=['auto','reference','edit','extend']` + `supportedTaskTypes` 已暴露；`upstreamRouting.ts:318` apimart 路由已上；`videoModelProfiles.ts:446` 双 gateway（standard `seedance-2.5` / flash `seedance-2-5-flash`） | **不引新模型**，复用 seedance 2.5 的 `reference` task type |
| 2 | 新的「多参考」UI 模式 | 平台 `reference_to_video` 模式（`VideoDockPanel.vue`）仅 MiniMax H3 有；但 seedance 2.5 的 `reference` 是 **task type**，走 `supportedTaskTypes`，与 H3 的 `videoMode` 是两套接线 | **不新增第四模式**，B 走 seedance task type 路径；H3 路径保持独立 |
| 3 | 新的多 beat 提示词结构 | `drama-motion-video` 六/七段结构明确「只写什么在变、一镜一信息点」；`drama-storyboard` §0.3.1 已声明「静帧不写时间分段，时间分段只在长镜头视频阶段追加」——**时间分段概念已在协议层预留** | **不造全新范式**，扩展 drama-motion-video 的 motion prompt，增加「长镜头分段」变体 |
| 4 | 时长上限突破 12s | agnes-2.5-flash max=12s、seedance 2.0 max=15s；多 beat 12s 已够起步；更长需靠末帧续接（skill §72 已有） | **不突破模型上限**，分段在 12–15s 内做，更长靠续接 |

**结论**：B 的技术底座（模型、路由、能力声明、协议预留）**已全部存在**，无需上游改造。真正要做的只有「skill 范式的长镜头变体 + agent 驱动」，属于内容工程而非平台工程。

## 3. 关键设计问题（待拍板，非技术阻塞）

1. **一致性风险**：单节点 12s 多 beat 比 5s 单 beat 更容易身份/几何漂移。skill §54 明确「越长越易漂移」是反对长镜头的原始理由。多 beat 是否值得，需用真实出片对比（5s×N 拼接 vs 12s 多 beat）取证后再定。
2. **提示词契约**：seedance 2.5 的 `reference` task type 是否接受分段时间轴 prompt（vs 单段 motion 描述）？需查上游 API 文档，必要时小样本试跑。
3. **生成参数接线**：seedance 2.5 支持 `generateAudio:true`，多 beat 段可自带对白音——但会与 `drama-audio-design` 的 TTS 二选一冲突，需明确 B 是否改为「视频自带音频」路线。
4. **失败成本**：12s 单节点失败重出比 5s 贵（时间 + credit），需评估批量策略。

## 4. 建议的立项形态（待拍板）

- **范围**：新增 `drama-motion-video` 的「长镜头分段」变体章节 + 一个 seedance 2.5 reference task 的复测用例；不改平台代码。
- **验收**：真实画布生成一个 12s 多 beat 节点，逐 beat QC（身份/几何/时间落点），对比 5s×N 的拼接成本。
- **门槛**：若 QC 不通过或 prompt 契约不支持，如实记录并维持现状（一镜一信息点），不强推。

## 5. 与 A 项的关系

A 项（已完成实施）建立「镜头表时长 ≤ 模型 duration.max」的纪律。B 项的多 beat 12s 必须遵守该纪律——分段总时长仍受模型上限约束，超出靠末帧续接。

## 6. 决策请求

请拍板：
- **B-1** 是否立项；若立项，是否按 §4 的「纯 skill 变体 + 复测」轻量形态，还是要做平台级多 beat 编辑器。
- **B-2** 多 beat 是否采用 seedance 2.5 自带音频（影响与 drama-audio-design 的分工）。

本文件仅为立项候选，未写实施计划、未动代码、未提交。
