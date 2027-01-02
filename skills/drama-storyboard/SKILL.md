---
name: drama-storyboard
version: "0.11.0"
description: 短剧/漫剧分镜拆解：把剧本或一句创意拆成分镜提示词与参考对象（角色/场景/道具/音频）。用户要「做一段短剧 / 短片 / 剧情片段 / 镜头」但还没给分镜表时**先看本 skill**——负责拆镜头、生成角色与场景基准卡、给每镜一条可执行提示词。也适用于：拆分镜、出分镜提示词、镜头表、beat 拆解、剧本转分镜、提取资产清单、道具图、配音或音效节点，或提到分镜、storyboard、shot list、镜头语言、景别、轴线。产出静帧分镜包（资产表 + 镜头表 + 提示词 + 参考绑定）；图生视频与 motion 提示词走 drama-motion-video skill。
---

# 短剧/漫剧分镜包生成（剧本 → 分镜 + 参考对象）

## 何时使用

用户要把剧本转成可生成的分镜包，包括：

- 剧本解析、资产清单提取（这部剧需要哪些角色 / 场景 / 道具 / 音频）
- 分镜拆解、beat 拆解、镜头表、shot list
- 分镜提示词、镜头语言设计（景别 / 角度 / 运动）
- 道具图、配音 / 音效 / BGM 节点与提示词
- 参考对象绑定（哪个镜头该参考哪些角色图 / 场景图 / 道具图）
- 泛化的"把这段剧本变成能出图的镜头"需求

**图生视频与 motion 提示词走 drama-motion-video skill；配音与声音设计走 drama-audio-design skill；审片与一致性审计走 drama-qc-review skill；成片剪辑 / 合成 / 发布由 `video-timeline-editing` 承接——服务端渲染开关 `VIDEO_TIMELINE_RENDER_ENABLED` 关闭时按降级口径交付逐镜素材 + timeline 草稿 + 说明单（不得声称已出片），开关开启且用户确认后才交付成片节点**。上游：drama-script-writing（剧本 + IP bible）、drama-character-design（角色图）、drama-scene-worldview（场景图）。本 skill 是它们的下游，也是**缺失资产的补齐者**。

## 输入契约（开工前先取）

- **剧本**：画布上的文本节点（先 tool_search 搜「画布」加载概览工具取节点清单 / 读节点正文）；无剧本时先转 drama-script-writing
- **IP bible**：`recall_memory` 取 logline / 主角三角 / 人物名录 / 世界观要点——**别让用户重述已知信息**
- **已有资产**：画布上已有的角色图 / 场景图 / 道具图 / 音频节点；查到节点 id 才能在绑定阶段引用

## 阶段一：资产解析（Asset Breakdown）

从剧本逐集提取四类资产，产出一张**资产表**（写成文本节点，标题 `资产表 · <剧名>`）：

| 类别 | 提取内容 | 分类 |
|---|---|---|
| 角色 | 名称、首次出场集数·场次、剧情功能、是否有图（节点 id） | 主角 / 配角 / 群演（群演不单独建模） |
| 场景 | 场景名、内/外景、时段、出现集数、是否有图 | 主场景 / 过场场景（过场可复用主场景视角） |
| 道具 | 名称、剧情意义、涉及人物、出现集数、是否有图 | **hero prop**（剧情关键）/ **action prop**（角色使用）/ **set dressing**（环境陈设） |
| 音频 | 对白、独白（VO）、音效（SFX）、配乐（BGM 情绪） | 三类均可生成：对白/VO = `voice`；SFX/多角色台词 = `design`；BGM = `music` |

- 每项标注「**已有**（节点 id）/ **缺失**」——缺失才进阶段二，已有资产**不得重复生成**
- **消费结构化字段（0.8.0 起，流程性变更）**：若画布已有分镜脚本结构化表单保存的 `data.storyboard.script`（`StoryboardScript`），资产表与资产提示词**直接消费结构化字段**（分镜 `unitId` / 分镜镜头 `beat` 的 `action`·`lighting`·`camera`·`dialogue[]`·`sound[]` / 按人去重的台词视图 / 资产提示词输入视图），**不得反向解析 markdown 镜头表**；资产表「出现分镜」列用 `unitId` 表达。机读字段一律用 `unit`（分镜 = 视频节点）与 `beat`（分镜镜头 = 时间线段），⛔ 不新增 `shot` 字段指代分镜
- 群演、过场场景、set dressing 明确标注"不单独建模，用通用描述 + 复用主资产"，防资产表膨胀

## 阶段二：补齐缺失资产

- **角色图** → 转 drama-character-design（带上剧本给的首次出场描述与主角三角）
- **场景图** → 转 drama-scene-worldview（带上剧本给的出场标注：内/外景、时段）
- **道具图** → 本 skill 内完成，用轻量锚点（道具版身份锁）：`名称 + 材质（词+hex）+ 尺寸比例 + 固定细节（Logo / 文字 / 磨损状态 / 开合状态）+ 不可变项`；`upsert_media_node(target_type="image")` 建档，hero prop 单独出图，set dressing 并入场景图解
- **音频**：按 `kind` 分三类，**三类都可生成**（`run_audio_generation` 按 `kind` 选分类，见 `drama-audio-design`）：
  - **对白 / VO（`kind: "voice"`，默认）** → `upsert_media_node(target_type="audio")`：角色名 + 情绪 + 语气 + 语速 + 台词原文；VO 标注是否与画面同步（J-cut 声音先入 / L-cut 声音后出）；建节点后经 `propose_generation` → `run_audio_generation` 出音轨
  - **多角色台词 + 音效 + 氛围（`kind: "design"`）** → 同建 audio 节点，调用时传 `roles`（角色→音色表）+ `scripts`（台词段，`()` 内为语气、`[]` 内为音效）；SFX 仍要写进镜头表 Audio 列（具体声音事件 + 时间点"耳光声 00:03"）作为设计意图记录
  - **配乐 / BGM（`kind: "music"`）** → 传 `caption`（风格描述）；情绪曲线 + 强度 + 起止点（"压抑钢琴，随反转爬升，00:40 处收"）写进 `caption` 与镜头表 Audio 列；纯音乐（无歌词）加 `instrumental: true`
  - ⚠️ **按诉求选分类，不要一律落 `voice`**（要 BGM 却出配音 = 冒充）；某一 `kind` 的模型不可用时工具会显式报错，如实转达，**不要静默换成别的分类**
- 资产补齐走 `propose_generation` 等用户确认，确认前不调 `run_*`

## 阶段三：结构化分镜脚本（分镜 → 分镜镜头）与 11 列镜头表

- **两条落盘通路（2027-01-02 澄清，D3）**：① **agent 工具通路（本 skill 主通路）**——直接产出 11 列 markdown 镜头表落 `分镜表 · <剧名>` 文本节点，同一次调用带 `storyboard: { model_key, episode }`；服务端写入硬门校验（见下）不合格即 400 拒绝并回喂条目，按条修正后重试同一调用。② **结构化表单通路**——`data.storyboard.script`（`StoryboardScript`（校验口径 `validateStoryboardScript`），七列表单：分镜号｜时长｜剧情描述｜光影氛围｜运镜｜台词/旁白｜音乐音效）是**画布表单编辑面**的真源，由「编辑分镜脚本」表单与资产派发维护，经 `@lnkpi/shared` 确定性序列化（`serializeStoryboardScriptToTable`）投影成同款 11 列镜头表；`script` / `table` / `assetNodeIds` / `nodeBindings` **不由本 skill 写入**（传了会被 400 拒绝）。两通路共用 S5 机检（`validateStoryboardTable` + 内容契约 `validateStoryboardFidelity`）。术语：**分镜 `unit` = 一个视频节点**；**分镜镜头 `beat` = 时间线上的一个区间**；UI 文案一律「分镜 / 分镜镜头」「分镜数」「＋ 补镜头」。**若画布已有 `data.storyboard.script`**，资产表/提示词/下游消费以其结构化字段为准（不得反向解析 markdown）；**否则按本 skill 直接产出的 11 列镜头表执行**，不要把「结构化优先」理解为「必须先填表单才能出分镜」
- **分镜与分镜镜头契约（字段口径）**：
  - 分镜：`unitId`（两位数字号，如 `01`）、`durationSec`（必须是目标模型合法时长档位，先 `tool_search` 搜「模型选项」读取工具取 `duration.max`，勿直呼其名）、`beats[]` 连续覆盖 `[0, durationSec]`
  - 每个分镜镜头**必填** `action`（剧情描述）、`lighting`（光影氛围）、`camera`（运镜），严格挂在该分镜镜头的时间区间上；⛔ 不允许「整个分镜只写一条运镜」或把运镜并进剧情描述
  - 台词/旁白三型：`dialogue`（对白：必填说话人 `speaker` + 对话对象 `addressee`）、`monologue`（独白：必填 `speaker` + `inner` 布尔；`inner=true` 内心独白口型不动、`false` 出声自语）、`narration`（旁白：`speaker` 可省，缺省按「旁白」）；三型都必填 `text`；**同一分镜镜头内非旁白条数 ≥2 时每条都必须写 `speakerPosition`（站位，如「画面左侧，背对镜头」）**；空 = 该段无台词（⛔ 不写「无」）
  - 音乐音效闭集：`sfx`（动效）/ `bgm`（配乐）/ `ambience`（环境）/ `silence`（主动留白）；除 `silence` 外必填 `description`；**`silence` 独占该段，不得与其它音效并存**
  - 音频 kind 映射沿用既有三类：`dialogue / monologue / narration → voice`；`sfx / ambience / silence → design`；`bgm → music`（详见 drama-audio-design）
  - **段密度软建议（导演口径，非硬门）**：4–5s 建议 2–3 段、8–10s 建议 3–5 段、每段只给一条主指令（一个主要动作或摄影机指令）；平均每段 <1s 只报警告，不阻断
  - **不设「Σ 分镜时长 = 单集时长」校验**：单集时长只是规划目标；「＋ 补镜头」= 在序列末尾续号追加一个分镜（补拍/补漏语义），不要求补齐总额；底栏只显示分镜数
  - **形态2 与逐分镜镜头摄影推理本期不启用**：本 skill 只负责把逐分镜镜头的 `camera` / `lighting` 结构化承载下来；景别·机位·运镜 × 剧情节奏的推理能力与一节点多硬切（形态2）另立规格
- **分镜表节点落盘（S5 机检输入元数据）**：把分镜表写成文本节点（标题 `分镜表 · <剧名>`）时，**同一次 `upsert_media_node` 调用带上 `storyboard: { model_key: <目标视频模型 ref>, episode: <集号> }`**（ref 先 `tool_search` 搜「模型选项」读取视频模型工具取，勿直呼勿自造；`episode` 1..99 整数）。该元数据是 S5 发现（`data.storyboard` 数据驱动）与 S5 机检 modelKey 闸的输入——缺了它链路条看不到分镜产物、`编辑分镜脚本` 表单也打不开；画布有 `EPnn 剧本` 节点时 `episode` 必填且须与集号一致。`script` / `table` / `assetNodeIds` / `nodeBindings` **不由本 skill 写入**（由表单与资产派发维护；传了会被 400 拒绝）
- **写入硬门（2027-01-02，D1/D4/D5）**：含 11 列镜头表的正文落盘前由服务端确定性校验，任一不满足即 **400 拒绝且不落库**（回喂逐条问题 + 修正指引，按条修正后**重试同一写入调用**）：
  - **结构/时间轴**：表头固定 11 列顺序；每行 Beat **各自从 0 秒起**（`[0-Ns]`，行内局部时间轴，不是全剧全局时间）；`Σ(beat 区间) == 时长列数值`；`Vxx` 分组连续且总时长 ≤ `duration.max`（`validateStoryboardTable` 全过）
  - **台词忠实度（L2）**：对应集 `EPnn 剧本` 中的**每一句台词都必须逐字进入 `Audio` 列**——不得改写、缩写、省略、用「…」截断（可跨相邻镜 Audio 承接，但每个字都要在；台词写进 Action/Blocking 等其它列不算）
  - **逐行工艺项（L3）**：景别 / 角度闭集；运动 = 闭集运动词开头 且 非 `static` 必须带动机词（揭示/跟随/权力/不安/尺度/强调/反转/铺垫/留白/节奏/距离/压迫/悬念/递进/建立/情绪/对比/冲突/对峙/收束）；**连续性锚点每行都必须含光线状态**；`Audio` 不得为空（静默写「静默」）；主体不得为空
  - **元数据**：`storyboard: { model_key, episode }` 与镜头表**同一次调用**携带；缺 model_key 或（画布有对应集剧本时）缺 episode 同样 400
  - 自查口径：`@lnkpi/shared` 的 `validateStoryboardFidelity(markdown, { maxDuration, scriptText })`（纯函数，与服务器硬门同一实现）——写完先按它自查，不靠模型自报通过

### 按集分镜协议（0.10.0 起，S5 逐集化）

- **按集产出**：用户要求重写第 k 集分镜（或逐集流水线中逐集产出）时，落盘**单集分镜节点**（一集一节点），`upsert_media_node` 的 `storyboard` 元数据**带 `episode: k`**（1..99 整数，非法 400）——该字段是服务端 S5 集内回溯的集号锚点（画布发现与服务端校验共用同一派生口径），缺了它用户无法对该集做「按集回溯」。
- **锚点优先级**：结构化 `script.episode`（表单真源）优先于顶层 `episode`；两者都缺 ⇒ 节点是整段形态（用户只能整段回溯，带集号请求会被 400 拒绝——fail-closed，不猜不补）。
- **旧整段节点不删除不覆盖**：按集重写时新节点追加落盘，原整段节点保留（发现面按集号子集工作）；禁止把多集内容合并写进一个带 `episode` 的节点（集号锚点必须与节点内容真实对应）。
- **禁止事项不变**：`script` / `table` / `assetNodeIds` / `nodeBindings` 仍不由本 skill 写入（表单与资产派发维护；传了会被 400 拒绝）。

### Beat 拆解与 11 列镜头表（既有形态1，兼容并保留）

- **beat 拆解**：每个场景拆出**可视觉化的叙事锚点**（长剧集/漫剧标准 ≥9 beat；短剧按"钩子 → 冲突 → 反转 → 钩子"拆 4–6 镜）
- **镜头表**字段（一行一镜，顺序固定：Shot ID → Beat → 景别 → 角度 → 主体 → 运动 → 时长 → Action → Blocking → Audio → 连续性锚点，共 11 列）：

| 字段 | 说明 |
|---|---|
| Shot ID | `S03A` 形式（场景号 + 镜序），**每场重新起编**，不跨全剧连编。**节点分组前缀**：同一视频节点承载的相邻镜在镜号前加 `V01·`（如 `V01·S01`、`V01·S02`）；裸 `Sxx` 表示一镜一节点，兼容旧写法。同一 `Vxx` 的行必须在表中**连续排列** |
| Beat | **时间轴 + 叙事目的**（不是画面内容）：写 `[t0-t1s] 叙事目的/变化；[t1-t2s] …`，与视频阶段 `timeSegments: { startSec, endSec, action }` 一一对应；**每行 Beat 各自从 0 秒起**（`[0-时长s]`，行内局部时间轴；下游按行序拼接为全局时间轴），`Σ(beat 区间) == 时长列数值`、连续不重叠、覆盖 `[0, 时长]`；⛔ 不得把全剧/全局时间写进行内 Beat（如第二行写 `[3-6s]` 会因不从 0 秒起被硬门 400 拒绝）。静帧提示词阶段仍不写分段，时间轴只写在镜头表 Beat 列供视频阶段消费 |
| 景别 | ECU / CU / MCU / MS / MLS / LS / WS / EWS |
| 角度 | 平视 / 高角 / 低角 / 鸟瞰 / 荷兰角 / OTS（须注明"谁的肩"） |
| 主体 | 本镜镜头主体（角色 / 道具 / 场景），可与对象引用段槽位对应 |
| 运动 | static / pan / tilt / dolly / truck / crane / zoom / handheld + **动机**（闭集词：揭示 / 跟随 / 权力 / 不安 / 尺度 / 强调 / 反转 / 铺垫 / 留白 / 节奏 / 距离 / 压迫 / 悬念 / 递进 / 建立 / 情绪 / 对比 / 冲突 / 对峙 / 收束；非 static 不写动机会被硬门拒绝） |
| 时长 | **数值秒数**（如 `3s` / `12s`，不得写成区间串）——**写前先 `tool_search` 搜「模型选项」读取工具，取目标模型的 `duration.max`**（该工具在延迟集，勿直呼其名），本镜预估及 `Vxx` 分组总时长均不得超过该上限；超出即拆镜或换模型，禁止硬写一个模型给不了的秒数 |
| Action | 画面内发生了什么变化 |
| Blocking | 人物位置、运动路径、视线方向、屏幕方向 |
| Audio | 对白 / SFX / BGM / 静默。**剧本每句台词必须逐字写进对应镜头的 Audio 列**（说话人 + 台词原文；不得改写、缩写或省略号截断） |
| 连续性锚点 | 角色外观、道具状态、光线、服装、场景朝向 |

- **节点分组与合并判据（形态1：一节点 = 一镜多 beat 连续镜头）**：`Vxx` 分组内各镜必须属于**同一连续时空、同一机位逻辑**，按语义边界拆 beat 或拆分组——地点变 / 主要说话人变 / 画面需精确文字 / 一段超三个独立物理动作 ⇒ 另起 `Vxx` 分组或拆镜；不得把跨场景硬切硬塞进一个连续镜头。`Vxx` 分组总时长必须 ≤ `duration.max`，且由下游设 `continuousTake=true` 并写覆盖 `[0, Σ时长]` 的时间轴。一镜单 beat 的裸 `Sxx` 仍合法
- **确定性校验**：`@lnkpi/shared` 的 `validateStoryboardTable(markdown, { maxDuration })` 提供纯函数校验（Σbeat == 时长、区间连续覆盖、分组连续与总时长上限），产出 `VideoPromptPresetTimeSegment[]` 形状；写完镜头表后按该口径自查，不得臆测秒数

**规范示例（11 列 + Beat 时间轴 + `V01` 分组；门禁从此表抽取并跑真实校验器）：**

| Shot ID | Beat | 景别 | 角度 | 主体 | 运动 | 时长 | Action | Blocking | Audio | 连续性锚点 |
|---|---|---|---|---|---|---|---|---|---|---|
| V01·S01 | [0-3s] 建立空间与距离：车厢全景推近 | WS | 平视 | 空车厢 | dolly 缓慢推入·建立距离 | 3s | 城市光带滑过窗外 | 苏晚左、林远舟右，180°轴线 | SFX 地铁嗡鸣 | 冷蓝荧光；车厢(I3) |
| V01·S02 | [0-2s] 铺垫：苏晚低头看手机 | MS | 平视 | 苏晚 | static 固定 | 2s | 碎发遮右耳，表情平淡 | 靠窗，视线落膝上手机 | 底噪持续 | 冷蓝荧光；苏晚(I1)灰法医立领+解剖刀盒 |
| V01·S03 | [0-3s] 施压：林远舟摊开图纸保持距离 | MS | 平视 | 林远舟 | static 固定 | 3s | 未抬头，耳后铅笔 | 与苏晚对坐，视线落图纸 | 纸张轻摩擦 | 冷蓝荧光；林远舟(I2)白衬衫+旧帆布包 |
| V01·S04 | [0-4s] 触发：报站声起，手机滑落 | CU | 高角 | 手机与膝部 | tilt 随手机下移·跟随 | 4s | 手机从膝盖滑落砸地 | 苏晚微僵，视线转向地面 | SFX "啪"，BGM 静默一拍 | 黄色便签背面朝上；冷蓝荧光不变 |

- **景别服务于信息量**：远景给地理关系、中景给关系与动作、特写给决策与情绪、插入给证据；**复杂运动只留给真正需要的时刻**
- **运动必须有动机**（揭示信息 / 跟随动作 / 改变权力关系 / 制造不安 / 建立尺度）——"能动就动"是新手病

## 阶段四：分镜提示词

每条分镜 prompt 按固定结构（顺序不换，防随机变化）：

1. **对象引用段**：先做槽位路由，一槽一职；格式 `对象名(refKey)=职责`，短写 `refKey=职责` 也合法（禁写 `(P1, image-xxx)` 逗号括号清单，门禁按 `missing_object_slot_section` 硬拒）。例：`角色A(I1)=身份锚点：五官/发型/服装`、`角色B(I2)=身份锚点：五官/发型/服装`、`场景C(I3)=定场：布局/主光方向`、`道具E(I4)=状态：合上的蓝色文件夹`、`V1=运镜参考（仅节奏）`、`A1=角色B台词音色`。这里的 `(I1)` 是画布连线 refKey；`@I1` 是侧栏芯片 key，不能混写
2. **fidelity lock 段落**：角色锚点原文（`recall_memory` 取）+ 场景身份 + 道具状态——**连续性锚点必须写进每条 prompt，不要假设模型记得上一镜**
3. **镜头规格**：景别 + 角度 + 运动 + 镜头感（"35mm 感、浅景深""长焦压缩"）
4. **动作与调度**：谁在哪、在做什么、视线朝向（可拍动作，不写心理）；动作里直接用 `I1/I2/I3/I4` 指代对象，不重复外貌描述
5. **光线与情绪**：光源方向 + 时段 + 色温（词 + hex）
6. **质量词**：画风关键词（与项目风格圣经一致）+ 显式排除项（无水印、无字幕、无设定外元素）

- 建节点：`upsert_media_node(target_type="image", prompt=..., title="S03A · 场景名")`
- **每镜只描述一个瞬间的变化**；一个镜头里塞两件事就拆成两镜
- **`T1`=内容来源**：文本节点（分镜提示词/台词）连线挂 T 槽，生成时全文确定性并入视频提示词；对象引用段声明 `分镜提示词(T1)=内容来源`，不必抄进 prompt 正文

### 视频模板槽位来源（交给 drama-motion-video）

静帧 prompt 只描述一个瞬间，不写 `0-2s / 2-5s` 时间分段（静帧阶段仍不写分段）；但要把会影响后续 motion prompt 的槽位来源整理清楚。**视频阶段的时长、逐段 timeSegments 与提示词正文直接消费结构化脚本的分镜镜头**（`unit.durationSec` / `beat.action` / `beat.lighting` / `beat.camera`；分段与正文由 `@lnkpi/shared` 的确定性函数生成，任何合法时长都逐段下发，`<8s` 不再禁写；台词/旁白与静默点直接读 `dialogue[]` / `sound[]`，音效不并入视觉 action）：

- **风格槽位**：沿用项目风格圣经与角色/场景基准图，交给 `drama-motion-video` 先 `list_video_prompt_presets` 查权威 label，再经 `set_video_prompt_preset` 落成 `[风格=...]`
- **配色槽位**：从场景定场图与光线情绪列提取主色/辅色/对比关系，落成 `[配色=...]`
- **构图槽位**：镜头表的景别、角度与画面重心落成 `[构图=...]`，不与对象引用段 `(I1)` 混淆
- **节奏槽位**：镜头表的运动与时长落成 `[节奏=...]`；只有进入视频阶段才追加时间分段（任何合法时长都逐段下发，`<8s` 不再禁写），静帧阶段仍不写分段。分段时间轴的触发条件与写法见 `drama-motion-video` 的「长镜头分段变体」章节（多 beat 单节点，待真实出片 QC）

## 阶段五：参考对象绑定

- **角色/场景基准卡（B-0）**：出图/绑定前先经 `tool_search` 搜「记忆」加载画布记忆读写能力，检索或固化一张基准卡——角色卡含定妆/基准图 refKey + anchor phrase（逐字锚定短语）+ 音色 `profile_id` + 性格/不可变项；场景卡含定场图 refKey + anchor phrase + 布局/光线不可变项。**一剧一卡、一角色一卡、跨镜复用**；后续分镜与 motion prompt 只读卡、不重编锚点，已有卡不得重复生成，缺失才走人物多视图（character-turnaround）/ 场景世界观补齐并回填
- **数据层（决定生成时参考什么）**：`attach_refs`（画布图）/ `apply_sidebar_attachments(mode=localRefs)`（侧栏附件）；ref 顺序**先角色后场景再道具**，与对象引用段的槽位顺序一致；出镜角色镜头必挂角色基准图，场景还原镜头必挂定场图
- **视觉层（画布可见的关系）**：`connect_nodes` 从资产图连向引用它的分镜节点（角色图 → 该角色出镜的每个分镜；场景图 → 该场景的各镜）；`arrange_nodes(along_edges)` 分层展开
- **绑定检查**：每个出现角色的镜头都必须有对应 ref；同一角色的多镜用**同一张**基准图（不要各镜各挂一张不同版本）；对象引用段的 anchor phrase 必须来自对应基准卡且与卡内逐字一致，不得跨镜自造同义改写
- 参考对象**按用途路由**，不做"灵感堆砌"：构图参考 / 连续性参考（角色设定图、场景定场图、道具板）/ 负面参考（明确不要什么）；**禁止**让模型克隆在世艺术家、真实品牌、版权角色或未授权影片的具体画面

## 阶段六：音频对齐

- 音频节点与分镜节点的顺序对齐：J-cut（声音先于画面切入）/ L-cut（声音延续到下一镜）
- 静默也是设计：**关键反转前的静默点必须显式标注**，不要用 BGM 填满
- 情绪峰值位置对齐剧本的情绪曲线（剧情 skill 已定义）；峰值镜头优先给特写与静止机位

## QA 闸门

- **Gate 1 剧本忠实度（服务端硬门已机器执行）**：beat 是否覆盖该场全部叙事要点；**剧本每句台词是否逐字进入 Audio 列**（服务端写入硬门对缺失/改写/截断直接 400 拒收，机检未过不得声称 Gate 1 通过）；情绪峰值与时长目标是否在时间轴上对齐
- **Gate 2 连续性**：180° 轴线是否跨越（对话双方视线方向必须对视，不得同向）；视线匹配、屏幕方向、动作匹配（Match on Action）是否成立；道具状态 / 服装 / 光线在镜间是否一致
- **Gate 3 参考绑定齐备**：出现角色的镜头是否都挂了角色 ref；场景图 / 道具图是否齐；同一角色是否复用同一基准图；prompt 中的对象引用段是否与实际 refKey 一一对应（T 槽合法，内容随生成送达），是否有孤儿 key / 裸 `@I1`；对象引用段的 anchor phrase 是否来自角色/场景基准卡且逐字一致
- **Gate 4 镜头语言有效性**：每个运动是否有动机；景别是否服务于信息；是否存在"为动而动"或堆镜头
- **Gate 5 版权与合规**：无克隆在世艺术家 / 品牌 / 版权角色；无真实人物与真实品牌露出；敏感内容按剧本红线处理

**评审结论**：PASS 交付 / REVISE 局部重画（指出哪一 gate 哪一镜）/ REJECT 重做。不虚构已修复。

## 分镜师角色（0.9.1 登记）

本 skill 的执行角色是**分镜师**：镜头语言执行者，把剧本叙事要点翻译成可生成的镜头表——台词一个字不改，只做镜头化呈现；每一镜都有信息职责。角色档案（人设 / 目标 / 工具面 / 上下文最小集 / 交付契约 / 触发阶段）见 `references/role-card-storyboard.md`；工序细节以本 skill 四阶段为准，档案不复述。

## 常见踩坑对照表

| 踩坑 | 后果 | 对策 |
|---|---|---|
| OTS 反向对切 | 两人看向同一侧，不成对视 | 每场首格画轴线示意，全程同侧 |
| 忘挂参考图 | 角色脸漂移、场景变样 | 绑定检查：逐镜核对 ref 齐备 |
| 假设模型记得前镜 | 道具开合状态、服装在镜间跳变 | 连续性锚点写进**每条** prompt |
| 运动无动机 | 画面"能动就动"，观感廉价 | 每个运动必须写出它要完成什么 |
| 镜头堆积 | 1 分钟塞 30 镜，节奏碎 | 按 beat 定量，一个镜头一个变化 |
| 只写"电影感" | 提示词无信息量，出图随机 | 写景别 / 角度 / 运动 / 光线四件具体项 |
| 资产表膨胀 | 群演、陈设都单独建模 | 明确标注不单独建模项 |

## 与上下游的交接

- **上游**：剧本 skill 的 IP bible（人物名录、情绪曲线）+ 角色 / 场景 skill 的 bible 与基准图——全部经 `recall_memory` 与画布读工具取，不要求用户重述
- **下游**：drama-motion-video（结构化脚本的分镜镜头 / 镜头表 → motion 提示词 → 图生视频；优先消费 `StoryboardScript` 的 `durationSec` / `beats[]` 字段）、drama-audio-design（镜头表的 Audio 列 → `run_audio_generation` 三类音频：voice 配音 / design 多角色台词+音效 / music 配乐 BGM）、drama-qc-review（审片与派发修复）；本 skill 的镜头表（含 Beat / Blocking / 运动 / 连续性锚点）是这三者的共同输入契约
- 剧本改动后：资产表与受影响镜头需重跑；角色 / 场景基准图变更时，引用它的分镜 ref 需重新绑定

## 规则与边界

- 不虚构已出图；确认前不调用 `run_*`
- 芯片 key（`@I1/I2`）不是画布节点 id；禁止 `connect_nodes` 连芯片；prompt 引用画布 ref 一律写 `(I1)`，不要把两者拼成 `角色A@I1`
- 已有资产不得重复生成；资产表标注"不单独建模"的项不得进建模流程
- **图生视频、motion prompt、动态分镜不在本 skill 范围**（见 drama-motion-video skill）
- 剧本台词不得改写；本 skill 只做镜头化呈现

## 变更记录

**版本号语义**：`0.MAJOR.MINOR` —— MAJOR 表示流程性变更，MINOR 表示文案微调。

- **0.11.0** (2027-01-02)：**分镜表内容硬门 + 双通路契约澄清（流程性变更，D1/D2/D3/D4/D5）**——①阶段三新增「写入硬门」：含 11 列镜头表的正文落盘前服务端确定性校验（11 列固定顺序、每行 Beat 从 0 秒起、`Σ`==时长、`validateStoryboardTable`、`validateStoryboardFidelity`：剧本台词逐字进 Audio / 景别角度闭集 / 运动带动机 / 连续性锚点含光线 / Audio 非空），不合格 400 拒收并回喂条目；元数据 `storyboard: { model_key, episode }` 必须与镜头表同次调用（画布有对应 `EPnn 剧本` 时缺 episode 即 400）；②澄清两条落盘通路（agent 工具通路写 11 列 markdown 表；结构化 `StoryboardScript` 是表单编辑面真源、由表单/资产派发维护，agent 仍不写 `script`/`table`），消除「结构化优先 ⇒ 必须先填表单」的误读；③修正 Beat 列口径：每行各自从 0 秒起（行内局部时间轴），不得写全剧全局时间；④规范示例表按新硬门修正（运动带动机、逐镜光线、Beat 叙事目的）；⑤Gate 1 明确由服务端硬门机器执行。依据验收报告 `docs/discussion/2027-01-01-storyboard-fidelity-e2e-audit.md` D1–D5。
- **0.10.1** (2027-01-01)：**分镜师 role card 登记 + frontmatter 版本漂移修正（纯文档）**——新增「分镜师角色」小节，角色档案 `references/role-card-storyboard.md`（P2-c.1 同款登记：人设/目标/工具面/上下文最小集/交付契约/触发阶段，机器面锚点引用 `create_nodes_batch` / `validateStoryboardTable` / `verify-storyboard-beat-contract`）。顺带修正 frontmatter 漂移：0.10.0 条目（下条，#1237）登记时漏改 frontmatter（仍为 0.9.0），本次对齐到 0.10.0 再 MINOR bump 0.10.1；同步 `verify-storyboard-beat-contract` / `verify-drama-render-degrade-contract` 版本钉。依据 spec `2027-01-01-drama-role-card-registration-design.md`。零行为变更。
- **0.10.0** (2027-01-01)：**按集分镜协议（S5 逐集化）**——新增「按集分镜协议」小节：按集产出/重写第 k 集分镜时落盘单集节点且 `storyboard` 元数据带 `episode: k`（1..99 整数；非法 400；`script.episode` 表单真源优先、顶层为 agent 锚点通道），旧整段节点不删除不覆盖。依据 spec `2027-01-01-p2b-storyboard-per-episode-design.md` D6/D8。纯文案 + 元数据白名单扩一键，零流程变更。
- **0.9.0** (2027-01-01)：**分镜表节点带 `storyboard.model_key`（S5 机检输入元数据）**——`upsert_media_node` 落 `分镜表 · <剧名>` 文本节点时同次调用带 `storyboard: { model_key: <目标视频模型 ref> }`（ref 由 `tool_search` 搜「模型选项」读取，勿直呼勿自造），让 S5 发现（`data.storyboard` 数据驱动）与 S5 机检 modelKey 闸在表单首次保存之前就可用；`script`/`table`/`assetNodeIds`/`nodeBindings` 不由本 skill 写入（表单与资产派发维护）。依据 spec `2027-01-01-storyboard-script-reachability-design.md` §2 B。纯文案，零平台代码。
- **0.8.0** (2026-12-31)：**结构化分镜脚本表单口径（流程性变更）**——①阶段三改为优先产出/回填结构化 `StoryboardScript`（七列表单：分镜号｜时长｜剧情描述｜光影氛围｜运镜｜台词/旁白｜音乐音效；术语：分镜 `unit` = 视频节点、分镜镜头 `beat` = 时间线段），11 列镜头表降为确定性派生产物且必须与结构化脚本逐字一致，校验口径统一委托 `@lnkpi/shared`；②新增分镜镜头字段契约：`action` / `lighting` / `camera` 逐段必填、台词/旁白三型动态必填（对白⇒对话对象、独白⇒内心开关、同段 ≥2 非旁白⇒站位、旁白 speaker 可省）、音效闭集 `sfx/bgm/ambience/silence`（silence 独占）与既有三类音频映射；③删除「Σ 分镜时长 = 单集时长」等值校验（单集时长只作规划目标，「＋ 补镜头」= 续号追加、不要求补齐总额、底栏只显示分镜数）；④段密度改为软建议（4–5s 2–3 段、8–10s 3–5 段、每段一条主指令；过密仅警告），并明确形态2 与镜头摄影推理本期不启用；⑤阶段一/四/交接改为直接消费结构化字段、不反向解析 markdown；同步静态门禁 `scripts/verify-storyboard-beat-contract.ts`。依据 spec `2026-12-31-drama-storyboard-structured-script-form-design.md`。
- **0.7.1** (2026-12-28)：**成片口径按服务端渲染开关统一（文案微调）**——「成片剪辑 / 合成 / 发布不在平台能力面」补渲染开关分档：关闭时按降级口径交付逐镜素材 + timeline 草稿 + 说明单（不得声称已出片）；开启且用户确认后才交付成片节点。依据 spec `2026-12-27-seven-step-creation-chain-architecture-design.md` §3 / 裁决 3。纯文案，零平台代码。
- **0.7.0** (2026-12-26)：**Beat 时间轴 + 节点分组（形态1 一节点一镜多 beat，流程性变更）**——①阶段三 Beat 列从纯叙事目的升级为「`[t0-t1s]` 时间轴 + 叙事目的」，与 `timeSegments: {startSec,endSec,action}` 一一对应，时长列保持数值供 `duration.max` 与 preset 硬门消费；②Shot ID 支持 `V01·Sxx` 分组前缀，把相邻连续镜归到同一视频节点（裸 `Sxx` 兼容一镜一节点），配语义边界合并判据与 `Σ时长 ≤ duration.max`；③附规范示例 11 列表并接入 `@lnkpi/shared` `validateStoryboardTable` 确定性校验。依据 spec `2026-12-26-storyboard-beat-group-form1-design.md`。纯文案，零平台代码。
- **0.6.0** (2026-12-08)：**description 补用户入口词（刀 3-lite，文案微调）**——description 头部补「短剧 / 短片 / 剧情片段 / 镜头」等**真实用户入口词**并前置「先看本 skill」：旧文案只以「拆分镜 / 剧本转分镜 / 镜头表」等专业动作为入口，真实用户说的是「做个短剧片段」⇒ skills index 匹配不上 ⇒ 模型从不加载本 skill（load_skill 0/6）。依据 spec `2026-12-08-bible-knife-anchor-and-refslot-design.md` §1.3 根因 A（真实用户气泡「短剧/短片/剧情片段」匹配不上旧 description ⇒ load_skill 0/6 ⇒ A-1 无载体）与 §2 刀 3-lite。 纯文案，零平台代码。
- **0.5.0** (2026-12-07)：**角色/场景基准卡接线（B-0）**——阶段五落地一剧一卡/一角色一卡的 canvas memory 基准卡纪律：定妆/定场 refKey + anchor phrase + 音色 `profile_id` + 性格/不可变项；下游只读卡、不重编锚点。Gate 3 增加 anchor phrase 来自基准卡且逐字一致的软判据。零平台代码/DB/migration，依据 spec `2026-12-07-character-bible-asset-evaluation.md` §3.1。
- **0.4.0** (2026-12-07)：镜头表「时长」字段补**模型能力上限校验**——写秒数前先 `tool_search` 搜「模型选项」读取工具取 `duration.max`，预估不得超过；超出须拆镜/换模型，禁止硬写一个模型给不了的秒数。根因：EP01 会话 S01A/B 镜头表写 ~15s，但 `agnes-video-2.5-flash` 上限 12s，生成参数阶段被压成 5s，69s 的一场戏缩水成 25s。能力数字 SSOT 在 `@lnkpi/shared` 的 video profile，skill 不硬编码具体值。（工具名不写进 skill 正文：读类工具在延迟集，直接点名会触发 tiering A1 门禁且模型直调不可达。）
- **0.3.1** (2026-12-01)：**专业模板上游对齐**——阶段四新增风格/配色/构图/节奏槽位来源说明；明确静帧 prompt 不写时间分段，时间分段只在 drama-motion-video 的长镜头视频阶段追加。
- **0.3.0** (2026-12-01)：**引用槽位规范落地**——阶段四新增「对象引用段」，阶段五 ref 顺序与槽位顺序对齐，Gate 3 增加孤儿 key / 裸 `@I1` 检查；明确 `(I1)` 是画布 refKey，`@I1` 是侧栏芯片 key。
- **0.4.0** (2026-12-02)：**T 槽语义修正**（spec 2026-12-02-video-text-ref-verbatim）——撤销「T1 不进视频模型」：分镜提示词/台词文本节点连线挂 T 槽，内容在生成时确定性全文并入视频提示词；Gate 3 同步。
- **0.2.0** (2026-10-07)：**音频能力面订正（第二次，方向逆转）**——0.1.1 曾把音频拆成「对白/VO 可生成 + SFX/BGM 仅作说明」，那是当时 `run_audio_generation` 仅 TTS 的事实；现该工具已按 `kind` 支持三类（`voice` 配音朗读 / `design` 多角色台词+音效 / `music` 配乐 BGM），故撤掉「只做 TTS 配音」「SFX/BGM 无生成链路」表述，阶段二改为按 `kind` 分述并给出各自传参；资产表音频行与下游交接同步。混音（跨镜拼接、响度平衡）仍不在范围。
- **0.1.3** (2026-10-06)：**点名撤改**（配套读类工具下沉延迟集）——「剧本」输入改为「先 tool_search 搜『画布』加载概览工具」，不再写读工具名。
- **0.1.2** (2026-09-29)：下游指引落到实际 skill（drama-motion-video / drama-audio-design / drama-qc-review），镜头表明确为三者的共同输入契约。
- **0.1.1** (2026-09-29)：**音频能力面订正**——回代码核实 `run_audio_generation` 仅支持 TTS（generation.ts:100），故拆分为「对白/VO 可生成」与「SFX/BGM 仅作声音设计说明、不得声称已生成」；资产表音频行同步标注。
- **0.1.0** (2026-09-29)：初版。综合社区最佳实践，为短剧/漫剧分镜包生成调优：
  - beat 拆解 → 镜头表 → 分镜提示词的阶段划分借鉴 rainlib/ai-storyboard 的 beat breakdown / beat board / sequence board 流水线（≥9 beat 标准）
  - 景别（ECU→EWS）/ 角度（平视·高角·低角·鸟瞰·荷兰角·OTS）/ 运动（static·pan·tilt·dolly·truck·crane·zoom·handheld）/ 转场术语与 180° 轴线、视线匹配、Match on Action、屏幕方向规则借鉴 101-skills/storyboard-creation 与影视分镜通行规范
  - Shot ID / Beat / Blocking / Audio / 连续性锚点字段表、"连续性锚点必须写进每条 prompt（不假设模型记得前镜）"、参考六类路由（构图/连续性/负面参考…）、禁止克隆在世艺术家与版权角色借鉴 storyboard-previsualization（calesthio generative-media-skills）
  - hero prop / action prop / set dressing 道具分类借鉴 a5c-ai world-building；J-cut / L-cut 音画关系与静默点设计取自影视剪辑规范
  - 画布工具链：`upsert_media_node`（资产表 target_type=text；image·audio 分镜与音轨）/ `attach_refs` / `apply_sidebar_attachments` / `connect_nodes` / `arrange_nodes(along_edges)` / `propose_generation` / `focus_node`；跨会话走 `save_memory` / `recall_memory`

### 角色卡资产库（B-1，身份锚点唯一 SSOT）
- 建角色/引用角色前先经 `tool_search` 搜「角色卡」加载角色卡能力（在延迟集，勿直呼工具名）；**先查用户级角色卡库**，命中即直接使用该卡版本的四格三视图设定图与音色 `profile_id`，并把故事角色名录 `StoryCharacterRef` 与该卡对齐。
- 角色卡 = 1 张四格三视图合成图 + 1 个音色；**角色卡版本是身份锚点唯一 SSOT**。**不得把角色卡内容再抄一份进画布记忆基准卡**（防双写冲突），无卡时才回退 B-0 memory 文本基准卡补充叙事设定。
- 节点绑定角色卡后由服务端确定性注入锁定图与音色，agent 不可覆盖；改卡只追加新版本，旧绑定保持原版本。
