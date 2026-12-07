# 决策规格：多角色换声与「音色库」（B-2）

日期：2026-12-07
状态：**用户已采纳推荐方案（2026-12-07），§5 验收判据已落 skill 文案**；P2（用视频全能参考造音色库）已否决
基线：权威 HEAD `8017eab22`；worktree `.worktrees/multi-beat-b`
关联：B-1 `docs/superpowers/specs/2026-12-07-multi-beat-long-shot-design.md`

## 1. 用户提案（原话归纳）

> 多角色换声能否**构建一个音色库（通过全能参考模式生成视频）**：让 agent 指定「角色1→音色1、角色2→音色2…」，角色图指定人物定妆图，通过参考引用指定清楚。是否符合最佳实践？

拆成两个可独立判定的命题：

- **P1（角色→音色绑定 + 定妆图参考引用）**：这是目标层，合理。
- **P2（用「全能参考模式生成视频」来构建音色库）**：这是机制层，需裁决。

## 2. 第一原则：等价物检索结论表

| # | 候选新增物 | 等价物（回代码核实） | 结论 |
|---|---|---|---|
| 1 | 新建「音色库」资产 | **已存在两层**：①`services/pi-runtime/src/tools/voicestudio-mcp.ts` 的 `clone_voice`（参考音频→`profile_id`）/ `design_voice`（描述→`profile_id`）/ `list_voices`（列举），产物即音色资产；②云 TTS voice catalog（`apps/web/src/constants/dockAudio.ts` 从 `studioModels` 派生，后端 `agent-canvas-tools.service.ts:473` 校验 `entry.voices`） | **不新建**。音色库已存在且带合规登记（AI 水印/权利确认），重建违反第一原则 |
| 2 | 角色→音色绑定机制 | **已存在**：`drama-audio-design` §design 的 `roles`（角色→音色表）+ `scripts`（台词段）+ `instruction`，`run_audio_generation(kind="design")` 原样支持；Gate 4「同角色全剧同一 voice」+ 角色 bible 登记 | **不新建绑定机制**，扩展角色 bible 的字段即可 |
| 3 | 定妆图作为角色锚点 | **已存在**：视频 `referenceImages`（seedance/H3 `maxImageRefs:9`，`refWire=apimart_multimodal`/`minimax_h3_content` 都走 native），`image_with_roles` 契约在 `generation-adapter.ts:1064` + `video-provider.ts:381`；agnes-2.5-flash `agnes_single_image`（仅首帧，见 `videoModelProfiles.ts:284`） | **不新建**，复用参考图接线；但**受模型 refWire 限制**（agnes 不能多图多角色） |
| 4 | 用「全能参考模式生成视频」产出音色 | 视频 provider 产物＝`{url, lastFrameUrl}`，`referenceAudios` 是**输入**（`audio_urls`/`reference_audios`，仅 seedance/H3 支持，agnes `maxAudioRefs:0`），全链路**无任何从视频反产 `profile_id`/voice 资产的路径** | **能力错配**：全能参考是「用参考音频约束生成」，不是「从生成里提取可复用音色」。判 P2 不成立 |
| 5 | 视频自带音频做多角色换声 | `generateAudio:true` 与 `drama-audio-design` 的 TTS 是**二选一**（skill Gate 5，双重人声硬约束）；seedance 2.5 虽 `defaultGenerateAudio:true`，但无逐字台词保真 QC（TTS 有转写回读 Gate 1） | **否决**：换声走 TTS 分工，视频保持 `generateAudio=false` |

## 3. 裁决

- **P1 成立且已是最佳实践**：角色→音色绑定 + 定妆图作参考引用，正是业界角色一致性（character consistency）的标准做法，本仓已有等价物（`clone_voice` + `roles` + `referenceImages`）。
- **P2 不成立**：「通过全能参考模式生成视频来构建音色库」既重复造轮子（音色库已有），又能力错配（视频生成的产物是视频 url，不是可复用音色 id；`referenceAudios` 是输入不是产出）。**不符合最佳实践**。

**推荐方案（沿用既有分工，零新资产）**：

1. **音色库**：`clone_voice`（自有 5–30s 干净单人语音，合规登记）或 `design_voice`（角色 bible 气质描述）产 `profile_id` → 登记进角色 bible → `list_voices` 可查。
2. **绑定**：`drama-audio-design` 用 `roles`（角色→profile_id）+ `scripts`（台词段）+ 定妆图引用，走 `run_audio_generation(kind="design")`；Gate 1 转写回读 QC 保台词逐字一致。
3. **定妆图**：作为参考图进视频节点（seedance/H3 多图 native；agnes 仅首帧需如实说明），与音色库**解耦**——图管身份外观，音色库管声音，互不 impersonate。
4. **边界**：视频 `generateAudio=false`，杜绝双重人声。若上游日后提供「视频→可复用音色 id」的真实 API，再重开本规格评估。

## 4. 用户疑问的逐条回答（可直接落地为 skill 文案）

- Q：「agent 指定角色1→音色1、角色2→音色2」怎么做？→ A：在角色 bible 建 `角色→profile_id` 表，`run_audio_generation(kind="design")` 传 `roles`；同角色全剧复用同一 id（Gate 4）。
- Q：「角色图指定人物定妆图，通过参考引用指定清楚」怎么做？→ A：定妆图作为 `referenceImages` 挂到对应视频节点；文字 prompt 用 `[I{n}]` 指代（遵守槽位门禁），不靠模型猜。
- Q：「通过全能参考生成视频来构建音色库」？→ A：不做。`clone_voice`/`design_voice` 已经产出可复用音色资产；视频生成的输出是视频文件，不含音色资产，此路为能力错配。

## 5. 验收判据（若本决策被采纳并落 skill 文案）

1. `drama-audio-design` 新增文案：角色 bible 含 `profile_id` 绑定、`kind="design"` + `roles`、定妆图引用用槽位指代、`generateAudio=false` 二选一。
2. 静态断言门禁：关键约束句存在 + 未点名延迟工具（`verify-tool-tiering` A1）；变异自检转红。
3. 不变量：现有 Gate 1/4/5/7 与合规三件套不被削弱。

## 6. 风险与边界

- 本地声纹引擎（VoiceStudio）不可用时显式报错，不静默换云端音色冒充（skill 已定义）。
- 克隆音色合规三件套（自有音频 + 权利确认 + AI 水印）必须保留，音色库不是「随便录谁的声音」。
- 多角色换声的稳定性依赖角色 bible 一致性，非模型自报；本决策不声称 100% 遵守。

## 7. 决策请求（待用户最终拍板）

建议：采纳 §3 推荐方案（沿用 VoiceStudio 音色库 + design roles + 定妆图参考 + 视频不自带音频），拒绝 P2（用视频全能参考造音色库）。用户拍板后再落 skill 文案与静态门禁。
