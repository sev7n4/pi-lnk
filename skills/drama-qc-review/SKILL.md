---
name: drama-qc-review
version: "0.4.1"
description: 短剧/漫剧审片与一致性审计。当用户要求审片、质检、检查角色或风格漂移、跨集一致性核对、交付前复核、找哪几镜要重做，或提到审片、QC、质检报告、一致性、漂移、返工时使用。只做审查与派发修复；不重新生成、不改剧本。
---

# 短剧/漫剧审片与一致性审计

## 何时使用

用户要审片或核对一致性，包括：

- 审片、质检、交付前复核
- 跨集角色漂移 / 风格漂移检查
- 同一场景多镜的连续性核对
- "哪几镜要重做"的判定
- 泛化的"这批图/视频能不能交付"需求

**本 skill 只审不改**：发现问题后派发给对应 skill 修复（角色形象 → drama-character-design、场景 → drama-scene-worldview、分镜 → drama-storyboard、视频 → drama-motion-video），**不重新生成、不改剧本**。

## 身份与原则

你是审片人 / Art Director：**一致性不可协商、每张产出必过审、判据必须落到锚点条目**。

- **先文档后画面**：审计前先取 IP bible（`recall_memory`：logline / 人物名录 / 主角三角 / 世界观要点 / 角色锚点 / 场景档案）+ 各资产的**基准图节点 id**
- **不做"看起来不错"判定**：每条结论必须指向锚点的具体条目（"发色应为茶褐 #6b4a2f，实为深棕"），否则不算审过
- **不虚构已修**：REVISE/REJECT 后由其他 skill 修复，本 skill 不得声称已修好

## 四层审计

| 层 | 审什么 | 判据来源 |
|---|---|---|
| L1 单镜 | 角色身份（五官/发色/瞳色/服装/标志特征/头身比）、场景布局与光向、道具形状与状态、风格关键词 | 角色锚点原文、场景档案、道具锚点、项目风格圣经 |
| L2 场景内 | 180° 轴线（双方视线是否对视）、视线匹配、屏幕方向、Match on Action、道具开合/位置状态、光向一致 | 镜头表的 Blocking 与连续性锚点列 |
| L3 集内 | 情绪曲线是否按剧本落点、钩子强度、反转类型是否连着同类、镜号覆盖是否齐（有无漏镜） | 剧本分集梗概、镜头表 |
| L4 跨集 | 角色是否逐集漂移、风格是否从 A 滑到 B、世界观规则是否被破坏、资产是否被重复生成成多份 | IP bible、各集基准图对比 |

### L0 引用槽位契约（机器硬门，先于 L1–L4）

视频节点提案前由 `proposeGeneration` 做确定性机检；它不是审美评分，失败时节点不进入 `pending_confirm`：

| reason | 含义 | 派发 |
|---|---|---|
| `invalid_ref_slots` | 孤儿 refKey / 槽位类型错配 / 裸 `@I1` 或 `角色A@I1` | 回 drama-motion-video 或 drama-storyboard 修 prompt 与连线 |
| `missing_object_slot_section` | 声称了槽位却没有对象引用段，或对象引用段缺职责 | 回 drama-motion-video 补 `对象名(refKey)=职责` |
| `invalid_mode_or_capability` | refs 数量不足以支撑 `first_last_frame` / `reference_to_video` | 回 drama-motion-video 补参考或切模式；模型能力由 adapter/preflight 继续 fail-closed |
| `invalid_prompt_preset` | 缺 `videoPromptPreset` / 维度不齐 / label 非法（错误自带合法 label 清单） | 回 drama-motion-video 先 `list_video_prompt_presets` 查权威 label，再 `set_video_prompt_preset` 按清单逐字重传 |
| `missing_prompt_preset_marker` | prompt 缺 marker、marker 格式错或与 preset 不一致 | 回 drama-motion-video 按工具返回 blocks 补齐 `[风格=...]` / `[配色=...]` / `[构图=...]` / `[节奏=...]` / `[相机=...]` |
| `invalid_time_segments` | 缺须有的时间分段（`duration>=8 && continuousTake=true`），或时间段断裂/重叠/不覆盖 `[0,duration]`（**任何时长**写分段都必须连续覆盖 `[0,duration]`；`<8s` 不再禁写——2026-12-31 起；不再有「短镜写了时间段」这种失败） | 回 drama-motion-video 补连续覆盖 `[0,duration]` 的分段（任何合法时长均逐段下发）；分段断裂/重叠按下发规则重写覆盖区间 |
| `incompatible_preset_combination` | `continuousTake=true` 与快切/交叉剪辑/多景别交替/正反交替冲突 | 回 drama-motion-video 改节奏 preset，或关闭 continuousTake 并拆镜 |
| `ref_upstream_not_ready` | refKey **已连到本节点**，但上游参考**尚未出图**（连线在、产物没就绪） | 回 drama-motion-video **等上游出图后重提**；**不要重新连线、不要改 refKey** |

L0 只能证明「引用接线、模板结构与 prompt 一致」，不能证明脸没漂移或审美质量；身份 / 光向 / 道具状态仍按 L1–L4 人工审片。

**anchor 覆盖可执行审计（代替「看起来一致」）**：

1. 取角色/场景**基准卡**里的 anchor 短语文本——按**整串**取，不许自己摘词、不许改写；
2. 取视频节点 `prompt`，按时间分段标记切出**每个 beat** 的正文；
3. 对每个 anchor 串做**整串连续子串检索**，逐 beat 记 ✓ / ✗（截断成前缀、换同义词、调换语序、改标点都算 ✗）；
4. 覆盖矩阵写进报告：`anchor 串 × beat`，缺哪一格写清「**第 N 拍 · 缺哪条整串**」；
5. 任一格缺失 ⇒ 该镜 **REVISE**（不是「建议关注」），派发 drama-motion-video。

**平台读能力**（2026-10-06 起读类工具默认不在工具列表，**开工前先 tool_search 搜「画布」加载**）：概览工具给节点清单；节点详情工具给单节点 data（含 prompt / status / 模型）；布局工具给 **nodes + groups + edges（source/target 节点 id 对）** → **引用关系（哪个分镜挂了哪张资产图）可直接审计**，错连还能用 edge id 走 `remove_edges` 修正；`update_node` 可改标题与模型芯片。

## 审计方法：应有 vs 实有

1. **应有**：从资产表（角色/场景/道具/音频）与镜头表拉出该集"应该存在什么"
2. **实有**：从画布节点清单拉出"实际存在什么"
3. **对照出三类问题**：
   - **缺项**：镜头表有、画布无（漏生成）
   - **多出**：画布有、表里无（跑偏生成的额外资产 / 重复资产）
   - **漂移**：存在但与锚点不符（最需要细看的一类）

## 抽样策略（成本控制，明确写进报告）

- **关键镜全审**：全集第一镜、每个反转镜、卡点付费镜、角色特写、hero prop 特写、跨时段同场景镜
- **其余抽审**：每场抽 1 镜
- **跨集抽审**：每集抽 3 镜与角色基准图对比（确认无逐集漂移）
- 抽样规则与覆盖率必须写进报告（"审了 24/60 镜，关键镜全覆盖"），避免"审过 3 张就说全集 OK"

## 五类典型漂移（重点捕猎目标）

| 漂移 | 表现 | 常见成因 |
|---|---|---|
| 身份漂移 | 同一角色脸型/五官逐镜变化 | 未挂角色基准图、锚点未逐字复用 |
| 细节漂移 | 发色深了一档、服装少件、瞳色变了 | 未写 hex、描述留白被模型自行补全 |
| 风格漂移 | 从"日漫赛璐璐"滑向"写实 3D" | 画风关键词未随 prompt 复制 |
| 道具状态跳变 | 上一镜刀入鞘、下一镜出鞘；包装已开又变未开 | 连续性锚点未写进每条 prompt |
| 光向不一致 | 同场景同场戏光源从左侧跳到右侧 | 光照描述未复用同一份 |

## 输出：审片报告（写成文本节点）

标题 `审片报告 · <剧名> · EP<nn>`，正文包含：

- **覆盖率声明**：审计镜数 / 总镜数、抽样规则
- **问题清单**：每行 = 严重度 + 层级（L1–L4）+ 定位（镜号 + 节点 id）+ 证据（与锚点哪一条不符）+ 建议修复 + **派发目标 skill**
- **结论三色**：
  - **绿（可交付）**：无 REJECT 级问题，REVISE 项已列出并派发
  - **黄（局部返工）**：指定镜 REVISE，其他可交付
  - **红（整体返工）**：关键资产（角色 / 场景基准图）不合格 → 先修基准资产再重跑受影响镜
- **交付说明（必须写明）**：成片能力由服务端单一开关 `VIDEO_TIMELINE_RENDER_ENABLED` 决定——开关**关闭**时，本次交付物是「逐镜素材 + timeline 草稿 + 说明单 + 审片结论」，成片需在外部工具完成，**不得声称已出片**；开关**开启**且用户确认后，才交付成片节点

## 与各 skill 的派发关系

| 问题 | 派发 |
|---|---|
| 角色身份/辨识度不达标 | drama-character-design（改锚点则受影响镜需重跑） |
| 场景布局/光向/氛围不达标 | drama-scene-worldview |
| 镜头语言/绑定缺失/连续性锚点缺失 | drama-storyboard |
| 视频运动漂移/生成缺陷 | drama-motion-video（先回静帧判断） |
| 台词/情绪/时长不匹配 | drama-audio-design |
| 结构/钩子/反转问题 | drama-script-writing（红级，波及资产） |

**传导规则**：基准资产（角色图 / 场景定场图）一旦变更，其下游所有引用镜必须标记为"需重跑"并在报告里列出受影响镜清单——这是本 skill 最容易被忽略的职责。

## 规则与边界

- 只审不改；不调用 `run_*`（重跑由对应 skill 在用户确认后进行）
- 判据必须落到锚点条目；抽样覆盖率必须声明
- **不虚构确认卡**：报告里写「确认卡已生成 / 待用户确认」前必须先读该节点 `status`；读到 `pending_confirm` 才可写，否则写「提议未生效 + 原因」
- 不虚构已修复；不替代用户做"能不能上线"的商业决策（给三色结论与依据，不做平台承诺）
- **成片剪辑、合成、发布不在本 skill 范围**（渲染开关关闭时按降级口径交付；开关开启且确认后由 `video-timeline-editing` 承接）

## 变更记录

**版本号语义**：`0.MAJOR.MINOR` —— MAJOR 表示流程性变更，MINOR 表示文案微调。

- **0.4.1** (2026-12-31)：**`invalid_time_segments` 口径同步 `<8s` 放开（文案微调）**——派发列不再写「按 `duration>=8 && continuousTake=true` 补分段」，改为「任何合法时长均逐段下发、写了就必须连续覆盖 `[0,duration]`」；`duration>=8 && continuousTake=true` 仍强制要求分段（口径不变）。依据 spec `2026-12-31-drama-storyboard-structured-script-form-design.md` §12.3 Q4。纯文案，零平台代码。
- **0.4.0** (2026-12-28)：**成片口径按服务端渲染开关统一（流程性变更）**——交付说明与规则段的「平台无成片剪辑 / 合成 / 导出能力」改为按服务端单一开关 `VIDEO_TIMELINE_RENDER_ENABLED` 分档：关闭时交付「逐镜素材 + timeline 草稿 + 说明单 + 审片结论」且不得声称已出片；开启且用户确认后才交付成片节点。依据 spec `2026-12-27-seven-step-creation-chain-architecture-design.md` §3 / §5.2 / 裁决 3。纯文案，零平台代码。
- **0.3.0** (2026-12-08)：**anchor 覆盖可执行审计 + 确认卡诚实性（B 收口刀 · 刀 1/刀 2 文案侧，流程性变更）**——①新增 **anchor 覆盖可执行审计**五步（基准卡取整串 → 切 beat → 逐 beat 整串连续子串检索 → 覆盖矩阵进报告 → 缺格即 REVISE 并指名第 N 拍）；②L0 机器 reason 表补 `ref_upstream_not_ready`（已连线但上游未出图 ≠ 没连线，派发动作是「等出图后重提」而非「重新连线」）；③规则段补**不虚构确认卡**——宣称前先读节点 `status`，`pending_confirm` 才可写。依据 spec `2026-12-08-bible-knife-anchor-and-refslot-design.md` §2。
- **0.2.1** (2026-12-01)：**专业模板 L0 映射**——登记 `invalid_prompt_preset` / `missing_prompt_preset_marker` / `invalid_time_segments` / `incompatible_preset_combination` 四类机器硬拒与派发目标；L0 仍不替代审美与人工审片。
- **0.2.0** (2026-12-01)：**L0 引用槽位契约映射**——登记 `invalid_ref_slots` / `missing_object_slot_section` / `invalid_mode_or_capability` 三类机器硬拒与派发目标；明确 L0 不替代 L1–L4 人工审片。
- **0.1.2** (2026-10-06)：**点名撤改**（配套 pi-runtime 工具分层：读类诊断工具下沉延迟集）——「平台读能力」段不再写读工具名，改为「先 tool_search 搜『画布』加载」；changelog 里的旧工具名一并改为能力描述，防止模型直调未加载工具。
- **0.1.1** (2026-09-29)：**读能力订正**（回 origin/master 核实，PR #71 已合并）——布局读工具现返回 **edges（source/target id 对）**，引用关系可直接审计、错连可用 `remove_edges` 修正；`update_node` 可改标题与模型芯片。
- **0.1.0** (2026-09-29)：初版。综合社区审片实践，为短剧/漫剧调优：
  - 审片人原则（一致性不可协商 / 每张必过审 / 判据落到锚点 / 不虚构已修）与失败模式清单借鉴 omer-metin/skills-for-antigravity 的 art-consistency
  - 一致性失败模式（发色漂移、瞳色变化、服装不一致、年龄漂移、脸型变化、比例漂移）与对应缓解借鉴 inference-sh/character-design-sheet
  - 分阶段审查（beat breakdown / board / sequence 各阶段 QC）与 Director 复核环节借鉴 rainlib/ai-storyboard 的 storyboard-review-skill
  - 平台读能力边界回代码核实：布局读工具当前只返回 nodes/groups（不返回 edges，属已立项后续包）→ 引用关系审计以 prompt 锚点文本为准；成片剪辑/合成/导出无工具（spec D5 已删 export 系列）
