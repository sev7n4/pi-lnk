# 分镜视频「引用槽位 + 提示词指代」规范设计规格

- **状态**：待评审（docs-only；只出规格，不改 skill 正文、不改产品代码、不发布）
- **日期**：2026-12-01
- **分支约定**：`docs/reference-slot-prompt-spec`，隔离 worktree；后续实现走 feature 分支 + PR + squash merge，合并/部署/生产取证另需单独授权
- **一句话**：把已经存在的数据层 `refKey`（`T1/I1/V1/A1`）升级成一条跨 skill 的「对象引用槽位 + 提示词指代」规范，并挂到既有 QA / 生成门禁上做**确定性强制机检**；不新增数据字段、不新建质量门引擎、不把主观一致性评分做成硬门。

---

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档只含结构图，一律 Mermaid 内嵌；**无视觉稿、无 SVG 附件**。表达的是槽位数据流与硬门判据，不依赖真实比例 / 位置 / 形状。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 从上游资产到 refKey、prompt、视频模型与 T1 边界的槽位数据流 | §5 | 评审时确认「引用从哪来、提示词写到哪、什么不会进模型」 |
| 图 2 | 内嵌 Mermaid | 强制 QA 闸门判定树与硬拒路径 | §8 | 定义哪些错必须 fail-closed，哪些只能观测，防把语义评分当硬门 |

---

## 1. 目标（3 条，均可验收）

1. **统一写法**：定义本项目的规范短标签为 `角色A(I1)`、`场景C(I3)`、`道具E(I4)`、`参考视频(V1)`、`参考音频(A1)`；同时明确 `@I1` 是侧栏芯片 key，不是画布连线引用；行业写法 `@图片1` / `@Image1` / `图1` / `@Video1` / `@Element1` 仅作为 provider 侧等价物说明，不直接进入本项目生成 prompt。
2. **明确改动面**：给出精确 skill 改动清单——**必改 3 个 skills，不改 5 个 skills**；另列非 skill 的必要代码 / 提示词护栏接线，避免「规范只在文档里」。
3. **强制机器判据**：把「prompt 中出现的 refKey 必须 ⊆ 节点实际解析出的 refs、类型必须匹配、T1 不得冒充视频模型可见引用、裸 `@I1` 不得混作画布引用」写成确定性 QA 闸门，纳入既有 `proposeGeneration` / `generation-gate` 链路。

---

## 2. 范围（含明确不做）

### 2.1 本刀交付

一份 docs-only 规格：行业等价物检索结论、标签契约、skill 改动清单、强制机器判据、测试与验收标准。**本刀不修改任何 `SKILL.md`、prompt-registry 或产品代码。**

### 2.2 后续实施范围

规格评审通过后，后续实现分刀进行：

- Skill 文案刀：改 3 个 skills。
- 纯函数与单测刀：新增槽位解析 / 校验纯函数，不新增画布字段。
- 工具描述与纠偏刀：补齐 agent 可见的 4 种 `videoMode` 与 after_tool 纠偏文案。
- 强制闸门刀：把校验接入 `proposeGeneration` 的视频分支，fail-closed。
- 观测刀：记录拦截原因计数；不接 VLM 硬门。

### 2.3 明确不做

| 不做 | 依据 |
|---|---|
| 不新增 `refKey` 前缀，不新增 `T2/I5/V2/A2` 之外的「对象类型字段」 | `packages/shared/src/nodeRefs.ts` 已有 `T/I/V/A + 序号` 的 SSOT，重复造字段违反第一原则 |
| 不把「关键帧生成」声明为第五种 `videoMode` | `VideoGenerationMode` 已固定四态；关键帧是 provider adapter 的接线方式，不是一等模式 |
| 不把「全能参考生成」新造为项目专有模式 | 项目一等对应是 `reference_to_video`，当前仅官方 H3 能力矩阵一等支持 |
| 不新增质量门引擎 / gate DSL / gate 数据表 | 复用既有 `generation-gate.ts`、`proposeGeneration`、`missing_refs`、after_tool 纠偏 |
| 不做 VLM / face embedding 相似度硬门 | 身份一致性应在生成时通过参考图条件注入；感知比对只可抽样观测 |
| 不改时间线 skill、剧本 skill、角色 / 场景 / 音频 skill | 它们不是 prompt 槽位写法与视频 QA 的拥有者，详见 §9.2 |
| 不让 `T1` 假装成视频模型可见参考 | `buildVideoReferenceBundle` 当前只消费 image/video/audio，text ref 不送达模型 |

---

## 3. 与既有规格 / 机制的关系

### 3.1 显式复用

| 既有资产 | 本规格如何使用 | 是否改动 |
|---|---|---|
| `packages/shared/src/nodeRefs.ts` 的 `T/I/V/A` refKey 分配 | 作为对象槽位编号的唯一来源；prompt 只引用它解析出的 key | 不改字段，只读复用 |
| `packages/shared/src/videoGeneration/resolveCanonicalVideoRequest.ts` | 作为模式与 refs 汇聚点；强制门在生成提案阶段读取其解析结果 | 不改语义，必要时接入校验调用 |
| `apps/server/src/agent/agent-canvas-tools.service.ts` 的 `missing_refs` fail-closed | 新增 `invalid_ref_slots` 与 `missing_object_slot_section` 两类可行动失败，沿用同一返回风格 | 后续刀改 |
| `services/pi-runtime/src/tools/generation-gate.ts` | 不新建门，复用既有 GATED_TOOLS 覆盖 `run_video_generation` 的事实 | 不改 |
| `services/pi-runtime/src/tools/video-prompt-contract.ts` | 已有 after_tool motion 纠偏；后续扩为「运动 + 槽位」纠偏 | 后续刀改 |
| `prompt-registry/rules/sidebar_vision.tail.md`、`media_tool_policy.md` | 明确 `@I1` 侧栏芯片语义保留，拓展文档但不改变用途 | 后续刀补一句 |
| `docs/superpowers/specs/2026-11-15-creative-domain-harness-quality-gates-design.md` | 本规格落在 L3「可执行判定器与契约」层，且只做确定性契约机检 | 不修订 |

### 3.2 显式不修订

- `2026-11-15-d1-creative-asset-contract-design.md`：D1 曾讨论给 `Shot` 加字段，但按「不造无人写入字段」原则作废。本规格**不复活 D1 字段**，把对象槽位写在 prompt 文本契约里。
- 视频模式能力矩阵：本规格不改变 `first_last_frame` / `reference_to_video` 的模型支持条件，只要求 skill 与机器判据说清何时可用。
- `drama-qc-review` 的 L1–L4 审片层级：本规格新增的是 L0 契约机检映射，不重排 L1–L4。

---

## 4. 行业等价物检索与裁决

### 4.1 检索结论表

| 来源 / 体系 | 官方或通行写法 | 它真正规定的是什么 | 本项目等价物 | 裁决 |
|---|---|---|---|---|
| Seedance / 即梦系 | `@图片1`、`图1`、`Image 1`；示例「`@Image 1` 的脸和发型」「`@Image 2` 的裙子」；「画面参考 `图片1` 的构图」「动作参考 `视频2`」 | 用序号指代上传素材，并说明每个素材负责什么；序号与上传顺序一致 | `I1/I2` 由 `resolveNodeRefs + refOrder` 稳定生成 | **采纳机制，不照抄符号** |
| Kling 4.0 PoYo 全能参考 | `@Image1`、`@Video1`、`@Element1`；同一主体用 2–4 张图绑成一个 element，第一张正面 | 图片、视频、元素分开计数，槽位职责显式；同一主体聚合 | `I*` 身份图、`V*` 运镜参考、`A*` 音频参考 | **采纳「一槽一职」，不改项目 key 前缀** |
| Wan / 阿里百炼 | `提示词 = 参考指代 + 动作 + 场景 + 台词 + 背景音乐`；中文写 `图n` / `视频n`，英文写 `Image n` / `Video n` | 参考指代先于动作；图和视频分开计数 | 本规格新增「对象引用段」置于 motion 六段之前 | **采纳顺序** |
| Runway Gen-4 具名参考 | 具名可复用 reference，可跨会话保存 | 引用应是稳定名字，不是每次重新描述长相 | `角色A(I1)` 中的名称 + refKey | **采纳「名字 + key」双锚** |
| ShotLock / 社区确定性封面检查 | 身份 ID 声明一次，镜头按 ID 引用；确定性 `--fail-on` 退出码 | 引用完整性是可机检的，像素一致性不是 | 本规格的 orphan refKey / 类型错配硬门 | **采纳为 L0 gate** |

### 4.2 总裁决

行业实践确实存在「引用槽位 + 提示词指代」，但**核心不是 `@` 这个字符**，而是三件事：

1. 每个素材有稳定槽位；
2. 每个槽位只负责一件事；
3. 提示词用槽位指代素材，而不是在文本里重新画一遍长相。

因此本项目应复用已有 `refKey`，而不是发明 `@角色A` 新数据格式；应写清 `I1` 管身份、`I3` 管场景、`V1` 管运镜、`A1` 管声音，而不是只写「参考上面那张图」。

### 4.3 产品 / 架构复核补充（2026-12-01 二次审阅）

| 复核问题 | 裁决 | 对规格的修正 |
|---|---|---|
| R5 原文「来自 drama skill 流程」不可机检，会导致同一 prompt 在不同入口得到不同结论 | 硬门必须只看工具能拿到的事实 | R5 触发条件改为：节点挂有可发送 ref 且 prompt 中出现任一 canonical slot 或对象引用段时，必须有合法对象引用段；完全不声称槽位的普通 prompt 走旧路径，不被误拦 |
| 用户示例使用 `V1=运镜参考`、`A1=角色B音色`，canonical 模板使用 `参考视频(V1)=...`；若只接受后者会误伤合法短写 | 解析器接受短写，skill 输出仍收敛到 canonical | 对象引用段允许 `名称(refKey)=职责` 与 `refKey=职责` 两种行式；机器只校验 key 与职责非空，不校验名称语义 |
| R6 原文把「模型能力匹配」与「refs 数量匹配」合并，server 侧没有稳定拿到 provider profile 的统一入口 | 不重复造能力判断；能力门禁沿用既有 `videoModelCapabilities` / adapter / preflight | R6 在 server 硬门只检 refs 数量：`first_last_frame` 需 2 张 image ref，`reference_to_video` 需至少 1 个 image/video/audio ref；模型支持与否由既有能力矩阵和 adapter fail-closed |
| `角色A@I1` 与 `@I1` 语义都要拦，但 provider 语法 `@Image1/@图片1` 若直接进 prompt 也会破坏项目 SSOT | 强制门只拦项目内两类误写，provider 语法由 skill 文档禁止 | R4 保持拦 `@I1/@V1/@A1/@T1` 与 `角色A@I1`；provider 语法不进入本项目生成 prompt，adapter 如需转换自行处理 |

---

## 5. 架构与契约

### 5.1 槽位数据流（见 图 1）

*图 1 · 这张图说明了资产图 / 音频 / 文本经画布连线变成 refKey 后，如何同时进入 prompt 槽位段、机器闸门和视频参考打包；重点标出 T1 只停在数据层，不进入视频模型。*

```mermaid
flowchart TD
  A["上游资产节点 角色 场景 道具 音频 文本"] --> B["画布连线或 localRefs"]
  B --> C["resolveNodeRefs 与 refOrder"]
  C --> D["refKey T1 I1 V1 A1"]
  D --> E["提示词对象引用段"]
  E --> F["强制 QA 闸门"]
  D --> G["buildVideoReferenceBundle"]
  G --> H["视频模型 入站参数"]
  E --> H
  D --> I["T1 仅数据引用 不进视频模型"]
  F --> J["孤儿槽位硬拒"]
```

### 5.2 规范短标签：两者都写，并标注区别

| 场景 | 写法 | 含义 | 是否进入本项目 video prompt | 机器判据 |
|---|---|---|---|---|
| 本项目画布连线引用（canonical） | `角色A(I1)`、`场景C(I3)`、`道具E(I4)`、`参考视频(V1)`、`参考音频(A1)` | 名称 + 数据层 refKey；用于 prompt 指代与槽位路由 | **是** | 解析 `(I1)` 形式，校验 key 存在且类型匹配 |
| 本项目约束里的短键 | `I1/I2 身份不变`、`I3 光位不变`、`I4 保持合上` | 复用 object slot 段定义的槽位，不重复描述长相 | **是** | 与 canonical 共用同一套 refKey 解析 |
| 本项目侧栏芯片 key | `@I1`、`@I2` | 侧栏上传 / 芯片 key，不是画布节点 id，也不是画布引用 | **否** | 裸 `@I1` 出现在 video prompt 的引用语境时 hard fail |
| 行业 / provider 等价写法 | `@图片1`、`图1`、`Image 1`、`@Video1`、`@Element1` | 行业资料中的槽位指代习惯，说明「素材 + 职责」 | **否** | 只作为 skill 文档注解；如需 provider 原生语法，由 adapter 内部转换 |
| 禁止混写 | `角色A@I1` | 把名称 + 侧栏芯片拼成假引用，语义不清 | **否** | hard fail；提示改为 `角色A(I1)` |

> 关键区别：`(I1)` 是**项目内部数据层 refKey 的提示词投影**；`@I1` 是**侧栏芯片的既有 UI key**。`@Image1 / @图片1 / 图1` 是**行业 provider 侧的等价物说明**。三者不可裸混。

### 5.3 一槽一职表

| 槽位 | 允许负责的职责 | 不允许负责的职责 |
|---|---|---|
| `I1 / I2` | 角色身份锚点：五官、发型、服装的像素身份来源 | 调度、光线、运镜；不在 prompt 里重述长相 |
| `I3` | 场景定场：布局、主光方向、空间关系 | 角色身份；不要拿场景图去锁脸 |
| `I4` | 道具状态：开合、左右手持状态、关键细节 | 剧情解释；只锁可见状态 |
| `V1` | 运镜 / 节奏参考，仅节奏与镜头能量 | 角色身份、场景布局、台词内容 |
| `A1` | 音色 / 台词声音参考 | 画面身份、动作、场景 |
| `T1` | 文本数据的合法数据引用 | **视频模型可见参考**：当前 `buildVideoReferenceBundle` 不消费 text ref，台词必须抄进 prompt，不能写 `T1` 让模型读 |

### 5.4 canonical video prompt v2 结构

`drama-motion-video` 的六段结构保留，新增第 0 段「对象引用段」；顺序固定：

1. **对象引用段**（有 image/video/audio ref 时必写）
2. Frame lock
3. Subject lock
4. Camera
5. Action
6. 环境次运动
7. Prohibitions

对象引用段模板：

```text
对象引用段
角色A(I1)=身份锚点：五官/发型/服装
角色B(I2)=身份锚点：五官/发型/服装
场景C(I3)=定场：布局/主光方向
道具E(I4)=状态：合上的蓝色文件夹
参考视频(V1)=运镜参考：仅节奏
参考音频(A1)=声音：角色B台词音色
```

随后才是 motion 内容，示例：

```text
镜头：MCU，固定机位；动作：I1 把 I4 递给 I2，I2 说“你确定？”
约束：I1/I2 身份不变；I3 光位不变；I4 保持合上；禁止新增物体/变形。
Frame lock：以上传静帧为精确首帧，构图与画面内容不变。
Subject lock：I1/I2 身份、服装和 I4 状态保持不变。
Camera：固定机位，不推进。
Action：I1 将 I4 递向 I2，I2 接住前停住。
环境次运动：仅衣摆轻微晃动。
Prohibitions：禁止变形、新增物体、文字变形、手部崩坏、背景替换。
```

> 对象引用段不是外貌描写段。它只做槽位路由：告诉模型「哪份素材负责哪件事」。

---

## 6. 主场景规格：用户给定时应该怎么写

### 6.1 输入事实

用户提供：

```text
角色A(I1)=身份锚点：五官/发型/服装
角色B(I2)=身份锚点：五官/发型/服装
场景C(I3)=定场：布局/主光方向
道具E(I4)=状态：合上的蓝色文件夹
V1=运镜参考（仅节奏）
A1=角色B台词音色
镜头：MCU，固定机位；动作：I1 把 I4 递给 I2，I2 说“你确定？”
约束：I1/I2 身份不变；I3 光位不变；I4 保持合上；禁止新增物体/变形。
```

### 6.2 规范输出要求

- 保留 `角色A(I1)` 形式，不改成 `角色A@I1`。
- `V1`、`A1` 补成 `参考视频(V1)`、`参考音频(A1)`，让职责显式。
- `A1` 对应的台词“你确定？”必须出现在 prompt 正文；不能写 `T1` 或假设模型能从 audio ref 中读台词。
- 若节点没有真实 V1 / A1 ref，机器门禁必须 hard fail，不允许「先写标签后补连线」。
- 若模型不支持 `reference_to_video`，skill 应改为 `image_to_video` 或 `first_last_frame` 路径，不得承诺全能参考生效。

---

## 7. 数据与状态变更

- **零新增字段**：不往 `CanvasNode.data`、`NodeRef`、`GenerationRefPayload`、`Shot` 加字段。
- **零新增 refKey 类型**：仍为 `T/I/V/A + 数字`。
- **数据层 SSOT 不变**：`refKey` 由 `resolveNodeRefs()` 消费 `edges + localRefs + refOrder` 后生成；prompt 只能引用结果。
- **refOrder 变更后果**：编号可能改变，引用它的 prompt 必须重写；机器 gate 通过 orphan refKey 捕获。
- **状态机不变**：不新增 gate 状态；沿用 `proposeGeneration` 的 `confirmed:false + reason + message` 风格。

---

## 8. 强制 QA 闸门：是机器审核，但不是语义评分

### 8.1 判定树（见 图 2）

*图 2 · 这张图说明了视频 prompt 进入提案前如何分流：确定性契约违规直接硬拒，语义与感知问题只观测 / 人工校准；硬拒经既有 rejectionResult 与 after_tool 链路上报。*

```mermaid
flowchart TD
  A["视频节点提案"] --> B{"prompt 中出现槽位或挂有参考"}
  B -->|否| C["放行 无槽位声明"]
  B -->|是| D["解析 refKey 与类型"]
  D --> E{"子集匹配且无 T 与裸 @I"}
  E -->|否| F["invalid_ref_slots 硬拒"]
  E -->|是| G{"引用段结构完整"}
  G -->|否| H["missing_object_slot_section 硬拒"]
  G -->|是| I{"模式与能力匹配"}
  I -->|否| J["invalid_mode_or_capability 硬拒"]
  I -->|是| K["放行进入 proposeGeneration"]
  F --> L["可行动 message 要求修 prompt 或连线"]
  H --> L
  J --> L
```

### 8.2 强制规则 R1–R7

| 规则 | 判据 | 级别 | 失败信息 |
|---|---|---|---|
| R1 | prompt 中所有 `(I<n>)` / `I<n>` 必须对应实际 image ref | hard fail | `I9 未在节点 ref 中找到，请先用 attach_refs 或 apply_sidebar_attachments 绑定` |
| R2 | prompt 中所有 `(V<n>)` / `V<n>` 必须对应实际 video ref；`(A<n>)` / `A<n>` 必须对应 audio ref | hard fail | `V1 是视频槽位，但节点未挂 video ref` |
| R3 | `T<n>` 不得作为视频模型可见引用 | hard fail | `T1 不会送达视频模型，请把台词或说明直接写进 prompt` |
| R4 | video prompt 不得用裸 `@I1/@V1/@A1/@T1` 或 `角色A@I1` 冒充画布引用 | hard fail | `@I1 是侧栏芯片 key，请改成 角色A(I1) 并确认画布连线` |
| R5 | 节点挂有可发送 ref 且 prompt 出现 canonical slot 或对象引用段时，必须有非空对象引用段；合法行式为 `名称(refKey)=职责` 或 `refKey=职责` | hard fail | `缺少对象引用段，请写 对象名(refKey)=职责，一槽一职` |
| R6 | server 硬门只检 refs 数量：`first_last_frame` 需 2 张 image ref；`reference_to_video` 需至少 1 个 image/video/audio ref；模型能力沿用既有能力矩阵 / adapter fail-closed | hard fail | `当前 refs 不足以支撑该模式，请补齐参考或切换模式` |
| R7 | 身份 / 光位 / 道具状态是否真的保持、运镜是否好看、声音是否匹配 | **不做硬门** | 只进 QC 人工审片与抽样观测 |

> 用户问「机器判据是做 QA 闸门机器审核吗」：答案是**是，但只审核可证伪的契约**。R1–R6 是强制机检；R7 不做模型自评硬门，避免把不可校准的主观判断伪装成确定性 gate。

### 8.3 失败原因统一

后续实现刀应把失败 reason 纳入既有风格，不新造状态机：

- `invalid_ref_slots`：孤儿 key、类型错配、T 引用、裸 `@I` 混写。
- `missing_object_slot_section`：drama 流程缺对象引用段。
- `invalid_mode_or_capability`：模式与 refs / 模型能力不匹配。

返回文案必须可行动：指出具体 key、具体修复工具或改 prompt 的方式，不输出泛泛的「质量不达标」。

---

## 9. 文件级改动清单

### 9.1 必改 skills：3 个

| # | 文件 | 改什么 | 不改什么 |
|---|---|---|---|
| 1 | `skills/drama-storyboard/SKILL.md` | 阶段一资产表增加「对象名 + 稳定 key 来源」说明；阶段四分镜 prompt 增加「对象引用段」；阶段五 ref 顺序与槽位顺序对齐；Gate 3 增加槽位齐备判据；变更记录升版 | 不改镜头表字段 schema，不新增 Shot 字段 |
| 2 | `skills/drama-motion-video/SKILL.md` | 六段结构前插入第 0 段「对象引用段」；Subject lock 改为用 `(I1)/(I4)` 指代；补模式选择条件与 `@I1` 冲突警告；Gate 0 增加孤儿 refKey 判据 | 不推翻「图管外观，prompt 管时间」铁律 |
| 3 | `skills/drama-qc-review/SKILL.md` | 增加 L0 引用槽位契约映射；列出 `invalid_ref_slots` / `missing_object_slot_section` / `invalid_mode_or_capability` 三类机器失败如何解读；明确它们不能替代人工审片 | 不重排 L1–L4，不新增审片结论类型 |

**结论：改 3 个 skills。**

### 9.2 明确不改 skills：5 个

| 文件 | 不改理由 |
|---|---|
| `skills/drama-script-writing/SKILL.md` | 负责剧本与 IP bible，不写视频 prompt，也不拥有 refKey |
| `skills/drama-character-design/SKILL.md` | 产出角色基准图；对象槽位只需引用其结果，无需改该 skill 的产出流程 |
| `skills/drama-scene-worldview/SKILL.md` | 产出场景基准图；同上 |
| `skills/drama-audio-design/SKILL.md` | 产出 A1 所指向的音轨；槽位职责在 motion-video 中写明即可 |
| `skills/video-timeline-editing/SKILL.md` | 负责成片拼接，不参与单镜视频 prompt 契约 |

**结论：不改 5 个 skills；本规格总计盘点 8 个短剧相关 skill，3 改 5 不改。**

### 9.3 非 skill 的必要接线

| 文件 | 后续改动 | 必要性 |
|---|---|---|
| `packages/shared/src/videoPromptSlotContract.ts`（新增纯函数文件） | 解析 `(I1)/I1/(V1)/V1/(A1)/A1/(T1)/T1` 与裸 `@I1` 混写；输出 `slots / orphanSlots / wrongTypeSlots / textSlots / forbiddenChipRefs` | 单一真相源，供 server 与 runtime 共用 |
| `packages/shared/src/videoPromptSlotContract.test.ts`（新增） | 覆盖合法、孤儿、类型错配、T1、裸 `@I1`、CRLF、中文标签、refOrder 变化 | 可证伪；无单测不算实现 |
| `apps/server/src/agent/agent-canvas-tools.service.ts` | 在 `proposeGeneration` 的 video 分支拿 `resolveNodeRefs` 结果做 R1–R6 校验；同时把 `validateGenerationParams` 的 `videoMode` 白名单从两态扩到四态 | 强制闸门落点 + agent 可写入模式；不改状态机 |
| `services/pi-runtime/src/tools/canvas-write.ts` | `video_mode` 描述从两种改为四种：`text_to_video / image_to_video / first_last_frame / reference_to_video`，并说明能力门禁 | agent 当前看不到后两种，是模式选择缺口 |
| `services/pi-runtime/src/tools/video-prompt-contract.ts` | after_tool 纠偏从「只讲运动」扩到「对象引用段 + 运动契约」 | 在 propose 前让 agent 自纠，降低硬门命中率 |
| `prompt-registry/rules/sidebar_vision.tail.md`、`prompt-registry/rules/media_tool_policy.md` | 补一句：`@I1` 永远按侧栏芯片解释，video prompt 引用画布 ref 必须写 `(I1)` | 防止 prompt-registry 与 skill 语义打架 |

> 这些不是新增「质量门框架」，而是把既有 ref / gate / reminder 串起来；第一原则三判据结论：等价物已存在，接线优先于新建，判据只认数据与文本事实，不造数、不自报。

---

## 10. 测试策略与验收标准

### 10.1 纯函数单测

必须覆盖：

1. 合法：`角色A(I1)` + 实际 `I1` image ref → pass。
2. 合法简写：`I1/I2 身份不变` → pass。
3. 孤儿：`I9` 但无 `I9` ref → `orphanSlots` 含 `I9`。
4. 类型错配：`V1` 但只有 image ref → `wrongTypeSlots` 含 `V1`。
5. T1：`参考文案(T1)` → `textSlots` 含 `T1`，hard fail。
6. 裸芯片：`@I1`、`角色A@I1` → `forbiddenChipRefs` 非空，hard fail。
7. 顺序变化：refOrder 调整后原 prompt 的 key 失效 → orphan 命中。
8. 多类型混合：I1/I2/I3/I4/V1/A1 均在位 → pass。
9. CRLF、中文标点、全角括号不误判为合法 refKey。
10. 没有槽位声明且没有 refs 的普通 video prompt → 不被误拦。
11. 对象引用段短写 `V1=运镜参考` 与 canonical `参考视频(V1)=运镜参考` 都解析成功，职责为空则失败。
12. `first_last_frame` 只有 1 张 image ref → `invalid_mode_or_capability`；`reference_to_video` 只有 text ref → 同样失败。

### 10.2 集成测试

- `proposeGeneration` video：prompt 含 `I9` 且无 ref → `{confirmed:false, reason:'invalid_ref_slots'}`。
- `proposeGeneration` video：prompt 含 `T1` → hard fail，message 说明 T1 不进模型。
- `proposeGeneration` video：合法 `I1/V1/A1` + 对象引用段 → 进入既有流程。
- `first_last_frame`：只有一张 image ref → `invalid_mode_or_capability`。
- `reference_to_video`：refs 不足（没有 image/video/audio ref）→ `invalid_mode_or_capability`；模型能力矩阵不支持由既有 adapter / preflight fail-closed，本刀不重复断言 reason。
- 工具 schema 静态断言：`canvas-write.ts` 的 `video_mode` 描述包含四种模式。

### 10.3 变异自检

至少三类变异必须让测试失败：

- 去掉 subset 校验 → 孤儿用例失败。
- 把 `I` 误映射为 video → 类型错配用例失败。
- 允许 `T1` 通过 → T1 用例失败。

### 10.4 规格自身验收

- `pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md` 退出码 0。
- 图 1 / 图 2 在 §0 索引、图注、正文引用齐全，Mermaid 首行类型合法，节点标签均加引号。
- 本规格明确回答「改几个 skills」：3 改 5 不改。
- 本规格明确回答「机器判据是否强制审核」：R1–R6 hard fail，R7 只观测 / 人工审片。

---

## 11. 风险

| 风险 | 后果 | 缓解 |
|---|---|---|
| `@I1` 历史语义根深蒂固 | agent 把侧栏芯片当画布引用 | skill 双写法对照 + R4 hard fail |
| `refOrder` 变化导致编号漂移 | 旧 prompt 引用错图 | R1 orphan 硬拒；资产基准图变更后重绑并重写 prompt |
| `T1` 被误以为模型可读 | 台词或说明失效 | R3 hard fail；skill 明写「台词抄进 prompt」 |
| 强闸门误伤非 drama 视频 prompt | 普通用户被拦 | 通用门只拦「声称了槽位」的 prompt；对象引用段硬门限 drama 流程语义 |
| 模型能力不匹配 | 承诺参考生成但 provider 不支持 | R6 复用 `videoModelCapabilities`，不靠 skill 文案承诺 |
| 把一致性做成 VLM 硬门 | 不可校准、成本不可控 | R7 明令不做硬门，只做抽样观测 |

---

## 12. 后续包 / 路线图

| 包 | 内容 | 授权 |
|---|---|---|
| P1 | 改 3 个 skills 文案：storyboard / motion-video / qc-review | 规格评审通过后单独授权 |
| P2 | 新增 shared 纯函数 + 单测 + 变异自检 | 单独授权 |
| P3 | 改 `canvas-write.ts` 工具描述与 `video-prompt-contract.ts` after_tool 纠偏 | 单独授权 |
| P4 | server `proposeGeneration` 接强制闸 + 集成测试 | 单独授权 |
| P5 | prompt-registry 语义对齐 + 拦截原因观测 | 单独授权 |
| P6 | 真实 UI 会话 / 生产取证：验证 agent 能稳定按槽位生成与自纠 | 需合并、部署、生产复测单独授权 |

---

## 13. 配图规范自检

待写入本文件后执行：

```bash
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md
```

结果记录（2026-12-01）：`env -u NODE_OPTIONS pnpm --dir /Users/4seven/workspace/pi-lnk/.worktrees/ref-slot-prompt-spec verify-spec-figures --file docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md` → 退出码 0；`1 篇在范围内，0 篇历史文档跳过，0 个错误，0 个警告`。
