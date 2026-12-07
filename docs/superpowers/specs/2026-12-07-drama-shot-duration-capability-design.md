# 规格：短剧分镜时长按模型能力约束（A 项）

日期：2026-12-07
状态：待审（规格先行，实施在后）
分支：`docs/drama-shot-duration`（worktree 隔离，基线 `b4124f4020e86890f27116c670d39c26861da2e3`）

## 1. 背景与问题（生产取证）

会话 `cmxcr3jkh005fn701jzmz9ah4`（《重逢前夜》EP01）的 S01A–S01E 五个视频节点：

- 镜头表（`drama-storyboard` 产出，事件 g22959）写 **~15s/镜、总≈69s**（S01A/B 明写 `~15s`）；
- 实际落生成参数时（g25976–25996）五个节点全被改成 **`video_duration:5`**、模型 `agnes-video-2.5-flash`；
- `agnes-video-2.5-flash` 的 profile 上限是 **maxDuration=12s**（`packages/shared/src/videoModelProfiles.ts:292`），所以镜头表写的 15s 对目标模型本身就是非法值。

结果：规划 69s 的一场戏实际只生成 25s（5×5s），且模型跳过了 skill §69「便宜测通过后按真实时长出 take」那一步。

**问题定性**：不是上游能力缺失，是「镜头表时长」与「模型能力上限」之间没有校验接线，且 skill 工作流约束被跳过。

## 2. 目标 / 非目标

**目标**
1. 让 agent 写镜头表时能拿到目标视频模型的真实 duration 上限，不再凭空写 15s 给 12s 模型。
2. 让 skill 明确「便宜测通过后必须按镜头表真实时长重出」，杜绝把最短测试档当最终交付。
3. 超上限时 fail-closed：拆镜或换模型，不允许静默接受。

**非目标**
- 不改上游模型、不改 duration clamp 算法本身。
- 不做多 beat 分段叙事 prompt（那是 B 项，另立规格）。
- 不动画面/音频/参考模式相关设计。

## 3. 第一原则：等价物检索结论表

| # | 候选新增物 | 等价物检索 | 结论 |
|---|---|---|---|
| 1 | 新建「模型时长上限」查表工具 | `resolveVideoModelCapabilities`（`packages/shared/src/videoModelCapabilities.ts:37`，导出于 `index.ts:44`）已返回 `minDuration/maxDuration/allowedDurations`；server 已依赖 `@lnkpi/shared` | **不新建**，接线既有函数 |
| 2 | 在 skill markdown 里硬编码各模型 maxDuration 数字 | 数字会随模型上下架漂移，违反单一真源；已有 capability 是 SSOT | **否决**，skill 只描述「如何取」，不写死值 |
| 3 | 新建镜头表时长校验器（server 侧） | `clampVideoDuration`（`index.ts:270`）+ `validateGenerationParams`（参数落盘层）已在；缺的只是「agent 写镜头表前能看到上限」 | **不新建校验器**，补能力字段进 `list_model_options` 即可 |
| 4 | 复用 `list_generation_scenes` 的 `duration hint` | 场景注册表有 `DurationHint='short'\\|'medium'\\|'long'`（`imagePromptingGuide/types.ts:16`），但它表达投放意图、非模型硬上限 | **可辅助但不替代**：skill 可引用它选意图档，硬上限仍取 capability |

## 4. 设计

### 4.1 能力字段接线（server，最小）

`apps/server/src/agent/agent-canvas-tools.service.ts` 的 `listNodeModelOptions`：video 条目新增 `duration?: { min: number; max: number; allowed?: number[] }`，值来自 `resolveVideoModelCapabilities(model, gatewayModelId)`。

- 仅 video 模态加该字段（image/audio/text 不动）。
- 对非视频模型返回缺省无所谓——build 按 modality 分支，只有 video 调 capability。
- 该字段是**附加**，不改变现有 ref/model/channelId 等契约，向后兼容。

### 4.2 skill 纪律（两份 markdown）

`skills/drama-storyboard/SKILL.md`：
- 镜头表「时长」字段说明补：写秒数前先 `list_model_options(modality="video")` 取目标模型的 `duration.max`；预估时长**不得超过**该上限；超过即拆镜或换模型，禁止硬写。
- 变更记录 +0.2.1（流程性，MINOR→取 MAJOR 位：0.3.0）。

`skills/drama-motion-video/SKILL.md`：
- §52-54 时长策略补：镜头表时长是**交付目标**，不是测试档；§69 的「最短便宜测」通过后**必须按镜头表时长重出**才能交付。
- §72 延长策略保持不变（末帧续接），但明确「先满足镜头表时长，再谈续接」。
- QA Gate 4 强化：交付时长与镜头表不一致即 REVISE。
- 变更记录 +0.2.0（流程性变更）。

### 4.3 不做什么

- 不在 skill 里写"agnes max=12 / seedance max=15"这类数字——数字只在 capability 里。
- 不改 `clampVideoDuration`（已在参数层工作）。
- 不把 duration 上限写进 `set_node_generation_params` 的校验错误文案（现有报错已带 allowed）。

## 5. 验收判据

1. **能力字段**：`listNodeModelOptions` 单测断言 video 条目带 `durationRange={min:4,max:12}`（agnes-2.5-flash）与 `{min:4,max:15}`（seedance standard）；image 条目无该字段。
2. **skill 文案**：静态断言两份 SKILL.md 含关键约束句（便宜测后按镜头表重出、不得超过 duration.max、超上限拆镜/换模型）。
3. **变异自检**：把 skill 关键句删掉 → 断言转红。
4. **本地门禁**：server 相关单测 + `tsc --noEmit` 通过。
5. **不变量**：现有 `list_model_options` 返回契约测试全绿（附加字段不破坏）。

## 6. 风险与边界

- skill 是 prompt 文档，遵守度不是 100%；真正的硬门仍在参数层 `validateGenerationParams`。本项把「能看到上限」补上，但不声称模型一定遵守。
- `list_model_options` 增加字段会让返回体略大（每个 video 条目 +3~4 数字），可忽略。
- 改 `skills/**` 与 `apps/server/**` 均触发部署面：合并后须手工发 deploy + runtime-deploy（单独授权）。

## 7. 与 B 项的关系

本项解决「已有模型上，时长规划不越界」。B 项（多 beat 分段叙事）解决「单节点覆盖更多剧情」，需要长时序/多参考模型（seedance 2.5 的多模态参考 / MiniMax H3 参考生成）+ 新 skill 范式，另立规格。本项不阻塞 B，但 B 的镜头表时长仍须遵守本项的 capability 上限纪律。
