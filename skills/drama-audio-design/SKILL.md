---
name: drama-audio-design
version: "0.5.1"
description: 短剧/漫剧配音与声音设计。当用户要求配音、旁白、台词念白、选声线、调情绪或语速、做音效与配乐、音画对齐、设计静默点、克隆或设计专属音色、对生成音频做转写回读 QC、用 Seed-Audio 1.5 做参考生音频/音频分轨/视频翻配时使用。覆盖 run_audio_generation 的三类能力：voice 配音朗读、design 多角色台词+音效+氛围、music 配乐/BGM，Seed-Audio 1.5 显式任务与分轨/翻配，以及本地声纹引擎的音色克隆/设计与音频转写。
---

# 短剧/漫剧配音与声音设计

## 何时使用

用户要处理短剧/漫剧的声音，包括：

- 配音、台词念白、旁白（VO）、选声线
- 情绪演绎、语速调整、音画对齐
- 音效清单、BGM 情绪曲线、静默点设计
- 用用户自己的参考音频**克隆专属音色**、按文字描述**设计全新音色**（本地声纹引擎）
- 对生成/上传的音频**转写回读**（台词保真核对、字幕、听写）
- 泛化的"这集的声音怎么做"需求

**能力面**：音频统一走 `run_audio_generation`，按 `kind` 分三类（详见下方能力边界）。上游：drama-storyboard（镜头表的 Audio 列 + 镜头时长）、drama-motion-video（镜头时长与 `generateAudio` 决策）。

## 能力边界（回代码核实，别越界承诺）

| 项 | `kind` | 是否有生成链路 | 说明 |
|---|---|---|---|
| **对白 / 旁白 TTS** | `voice`（默认） | ✅ 有 | `run_audio_generation`；节点参数支持 voice / emotion / language / speed / volume / pitch |
| **多角色台词 + 音效 + 氛围** | `design` | ✅ 有 | 传 `roles`（角色→音色表）+ `scripts`（台词段，`()` 内为语气、`[]` 内为音效）+ `instruction`（≤500 字整体演绎指导） |
| **配乐 / BGM** | `music` | ✅ 有 | 传 `caption`（风格描述）+ 可选 `lyrics`；纯音乐（无歌词）用 `instrumental: true` |
| **Seed-Audio 1.5 四类生成** | `design`（模型分类）+ `task_type` | ✅ 有（**仅 BYOK 方舟**） | `task_type` 必填：`text_to_audio` / `reference_audio` / `reference_image` / `reference_video`；参考素材来自节点已挂的 refs（见下「Seed-Audio 1.5」节） |
| **音频分轨 / 视频翻配** | `design` + `task_type` | ✅ 有（**仅 BYOK 方舟**） | `separate_audio` / `dubbing_video` 不走 `run_audio_generation`：是**资产变换**，用前 `tool_search` 激活（搜「分轨」/「翻配」），结果**派生新节点**、源节点不替换 |
| **混音 / 音量平衡** | — | ❌ 无 | 不在平台能力面，仍只给说明单 |
| **视频自带音频** | — | ⚠️ 视模型 | 视频节点的 `generateAudio` 开启时模型自带音频 → 与 `voice` **二选一**，避免双重人声 |

⚠️ **`kind` 必须按用户诉求选，不要默认全落 `voice`**：要音效/多角色/氛围走 `design`，要 BGM/配乐走 `music`。
⚠️ 某一 `kind` 的模型不可用时工具会**显式报错**——如实转达并说明该分类暂不可用，**不要静默换分类**（那是拿错分类冒充用户要的东西），更不要声称已生成。

可用的 TTS 参数（节点参数，来自 dock / 账号偏好）：

- **voice**：dock 可选 `female-1`（女声·温柔）/ `male-1`（男声·沉稳）/ `narrator`（旁白·磁性）；账号偏好默认 `female-shaonv`
- **emotion**：`neutral` 中性 / `happy` 欢快 / `sad` 低沉 / `serious` 严肃（**只有 4 档**，不要编造更细的情绪值）
- **language**：zh / en / ja
- **speed** / **volume** / **pitch**：数值微调

⚠️ **agent 侧的写权限边界**（回代码核实）：`upsert_media_node` 只写 prompt / title；`update_node` 只能改 **title 与模型芯片**（image_model / video_model / text_model / audio_model，ref 须来自模型选项列表工具（先 tool_search 搜「模型」加载））——**改不了**节点的 emotion / speed / pitch 等 dock 参数（登记在规格 §12 后续包）。所以本 skill 的做法是：**把情绪演绎写进节点 prompt 与说明单，并明确提示用户在 dock 调整参数**——不要声称已设置参数。

## 流程

1. **取上游**：镜头表的 Audio 列（每镜对白 / SFX / BGM / 静默）+ 各镜时长 + 剧本台词原文（**台词不得改写**）
2. **建台词表**：逐镜列「镜号 / 说话人 / 台词原文 / 情绪 / 时长格」
3. **声线分配**（全剧一次定，不许逐镜换）：
   - 主角 / 主要配角各占一个 voice，**同一角色全剧同一 voice**
   - 旁白统一用 `narrator`；旁白与角色对白不要用同一 voice
   - 角色声音气质与角色定位一致（从角色 bible 的性格取：毒舌老板娘 ≠ 女声·温柔）
   - **角色→音色绑定登记进角色 bible**：多角色台词（`kind="design"`）要建「角色 → voice / profile_id」表，一个角色一个 id、全剧复用；专属音色用下面的克隆/设计工具产 `profile_id` 后登记（用前 `tool_search` 搜「音色」激活，勿直呼其名）。**定妆图只管身份外观、音色只管声音，两者解耦**——图进视频节点的参考图（见 `drama-motion-video` 的多模态参考），声进本 skill 的 `roles`，不要指望「用视频全能参考生成一段视频」产出可复用音色（视频产物是文件，不是音色 id，此为能力错配）
4. **情绪映射**（剧本情绪 → 4 档 + 参数微调）：

| 剧本情绪 | emotion | speed | pitch |
|---|---|---|---|
| 对峙 / 愤怒 / 威胁 | serious | 1.1 | +1 |
| 悲伤 / 低沉 / 绝望 | sad | 0.9 | −1 |
| 甜点 / 欢快 / 打脸爽感 | happy | 1.05 | 0 |
| 平静叙事 / 交代信息 | neutral | 1.0 | 0 |

5. **时长校验（关键）**：中文约 **4–5 字/秒** → 台词字数上限 ≈ 镜头时长 × 4.5

| 镜头时长 | 台词上限（约） |
|---|---|
| 4 s | 16–20 字 |
| 5 s | 20–25 字 |
| 10 s | 40–50 字 |
| 15 s | 60–75 字 |

   超长处理优先级：**拆分镜 → 提速（≤1.15）→ 精简台词（须用户确认，不得擅自改剧本）**
6. **建节点 + 生成**：`upsert_media_node(target_type="audio", prompt=台词+情绪说明, title="EP01 · S03A 对白")` → `propose_generation` → 用户确认后 `run_audio_generation`（**按需传 `kind`**：纯对白用默认 `voice`；多角色台词+音效用 `kind="design"` + `roles` + `scripts`；BGM/配乐用 `kind="music"` + `caption`，纯音乐加 `instrumental: true`；**模型是 Seed-Audio 1.5 时 `kind="design"` + 必填 `task_type`，参考素材先用 `attach_refs` 挂到该节点**）；`focus_node` 定位
7. **音画对齐**：J-cut（声音先于画面切入）/ L-cut（声音延续到下一镜）/ 同步（对白与画面同起）；在镜头表 Audio 列标注
8. **静默设计**：反转前、情绪峰值前留静默——**不要用 BGM 填满每一秒**；静默点必须显式标注而非漏写
9. **声音设计说明单**（与已生成的音频并存，用来记录设计意图与剪辑期仍需人工的部分）：
   - SFX：具体声源 + 动作 + 环境音 + 时间点（"耳光声，干净室内，00:03"）
   - BGM：配乐风格 + 情绪曲线 + 强度 + 起止点（"压抑钢琴，随反转爬升，00:40 收"）
   - 逐项标注**已由 `kind=design` / `kind=music` 生成**，还是**需用户或剪辑环节补做**（如跨镜拼接、响度平衡）

## Seed-Audio 1.5（火山方舟 · BYOK）

模型 `doubao-seed-audio-1-5`（目录分类 `design`，方舟协议）能力远大于云 TTS：**四类互斥生成任务 + 分轨 + 翻配**。**平台渠道未开、只走用户自有方舟 Key（BYOK）**——渠道未配置会**显式报错**，如实转达，不换道、不静默退回别的模型。

### 任务对照表（`task_type` 必填，无默认值；未声明即被拒）

| 任务 | `task_type` | 需要的画布 refs | 说明 |
|---|---|---|---|
| 文生音频 | `text_to_audio` | 无 | 台词/音效/氛围全写在 prompt；≤10000 字符 |
| 参考音频生 | `reference_audio` | **1–6 段 audio**（或 `voice` 指定音色） | 音色参考（`@音频1`…）；每段 2–30s、合计 ≤180s |
| 参考图生 | `reference_image` | **恰好 1 张 image** | **不能与音频/视频同传**（上游互斥）；仅取人物特征匹配音色 |
| 视频参考生 | `reference_video` | **恰好 1 段 video** + 可选 ≤6 audio | 无 `@视频` 语法，模型自行读画面 |
| 音频分轨 | `separate_audio` | 源节点=画布上 1 个 audio | 不是 `run_audio_generation`；见下「分轨 / 翻配」 |
| 视频翻配 | `dubbing_video` | 源节点=画布上 1 个 video | **禁止传 prompt**；源语音仅中/英 |

**挂 refs 的方法**：画布上已有音频/图片/视频节点 → 目标 audio 节点 `attach_refs(node_id, ref_order=[源节点 id…])`（顺序即 `@音频1`、`@音频2` 的编号顺序）。**不要**用 `voice` 之外再塞音频 refs 超过 6 个（音色 id 与参考音频共用 6 个名额）。侧栏芯片走 `apply_sidebar_attachments`，不走 `attach_refs`。

### 提示词契约（官方硬约束，违反即产出不对）

- **台词必须写进 prompt 并加引号**：模型不会自己补台词、`只朗读引号内台词`，**不朗读**角色名、时间码和说明文字。
- **时间码**：`[起始秒:结束秒]` 控件，行尾加 `<end_of_timestamp>`；可覆盖对白、音乐、音效、环境声。
- **多参考音频绑定**：按 ref 顺序写 `@音频1`、`@音频2`（如「`@音频1` 是女主，`@音频2` 是男主」）；`@音频N` 的顺序 = `attach_refs` 里的 `ref_order`。
- **纯配乐 / 环境音**无需台词（**背景音乐仅支持纯音乐，不支持人声歌唱**——要写歌/唱词就用 `kind="music"` 的 StepAudio 音乐模型，不要用 Seed-Audio）。
- **语种**：生成类不支持语种参数（`language` 是 `metadataOnly`，会被丢弃）——语种由 prompt/台词自动识别（21 种），**不要传 `language`/`emotion`/`speed`/`volume`/`pitch`**；要调速/响度/音高用 Seed-Audio 原生参数 `speech_rate`（[-50,100]）、`loudness_rate`（[-50,100]）、`pitch_rate`（[-12,12]），且**分轨/翻配不支持这三个参数**。

### 分轨 / 翻配（资产变换，结果派生新节点）

1. 两个工具在**延迟集**：先 `tool_search` 搜「**分轨**」或「**翻配**」激活（正文不点名工具）。
2. **确认流程**：先在锚点 audio 节点 `propose_generation`（写 title/prompt，如「音频分轨：<源标题>」「视频翻配：<源标题> → 日语」）→ 用户确认 → 再调对应变换工具（`node_id`=确认后的锚点 audio 节点，`source_node_id`=画布已有的源 audio/video 节点，**源节点不替换**）。
3. **结果 = 派生新节点**：分轨→每轨一个 audio 节点（带 `trackType` 说明）；翻配→音频 + 字幕 + **成片 video 节点**（默认 `include_video=true` 才出成片）。锚点节点落 `completed` 并带 `seedAudioTransform` 回执摘要。
4. **分轨 prompt 必须描述声源特征**（性别/音高/台词原文/材质/动作）——模型**无法**凭外貌、衣着、画面位置识别声源；≤6 轨。
5. **翻配不传 prompt**；必填 `target_language`（30 语种，如 `en`/`ja`/`es-MX`）；可选 `glossary`（≤20 词对，与 `custom_subtitle_url` 互斥）/ `dialogue_enhancement`（off/low/medium/high）/ `loudness_mode`（fixed/adaptive）；源视频语音**仅支持中文或英文**，其它语种会失败（如实转达）。

## QA 闸门

- **Gate 1 台词保真**：TTS 文本与剧本台词**逐字一致**（未改写、未擅加语气词解释性内容）
- **Gate 2 情绪一致**：emotion 档位与剧本情绪峰值一致；同一场情绪不来回跳档
- **Gate 3 时长匹配**：语速 × 字数 ≤ 镜头时长格；无溢出、无硬挤
- **Gate 4 声线一致**：同角色全剧同一 voice（或同一 `profile_id`）；旁白独立；无两角色共用一声线；角色 bible 的「角色→音色」表与 `kind="design"` 的 `roles` 一致
- **Gate 5 不重复出声**：视频 `generateAudio=false` 与本 skill 的 TTS 二选一决策被遵守，无双重人声；定妆图仅作视频参考图，未被冒充为音色来源
- **Gate 6 静默有效**：关键静默点已标注且未被 BGM 覆盖
- **Gate 7 分类正确**：每次 `run_audio_generation` 的 `kind` 与用户诉求一致（要 BGM 却落 `voice` 即 FAIL）；该 `kind` 模型不可用时如实说明、无静默换分类
- **Gate 8 Seed-Audio 显式任务**（用 Seed-Audio 1.5 时）：`task_type` 已显式传且与诉求/参考素材一致（`reference_image` 不得同时挂音频/视频 refs；`dubbing_video` 不传 prompt 且带目标语种；分轨 prompt 写了声源特征）；未把 `language`/`emotion`/`speed` 当生效参数承诺；分轨/翻配结果如实说明「派生新节点」而非「替换了源节点」

**评审结论**：PASS / REVISE（指出哪一 gate 哪一镜）/ REJECT。不虚构已生成。

## 配音导演角色（0.5.1 登记）

本 skill 的执行角色是**配音导演**：声音岗位，管「谁出声、怎么出声、何时不出声」——台词逐字保真是输入前提，产出是让每段声音在正确的位置由正确的声线以正确的情绪出现。角色档案（人设 / 目标 / 工具面 / 上下文最小集 / 交付契约 / 触发阶段）见 `references/role-card-voice-director.md`；流程细节以本 skill「流程」与「克隆与设计声线」小节为准，档案不复述。

## 常见踩坑对照表

| 踩坑 | 后果 | 对策 |
|---|---|---|
| 声称已设置 emotion 参数 | 用户以为已生效 | agent 只能写 prompt + 提示用户在 dock 调 |
| 台词超时长 | 配音被截断或赶字 | 先查字数上限，拆分镜优先 |
| 逐镜换声线 | 角色"变声" | 全剧一次分配，登记进角色 bible |
| 写更细的情绪值 | 参数被静默忽略 | 只用 4 档 emotion |
| 擅自改台词凑时长 | 违反剧本保真 | 改词必须用户确认 |
| BGM 铺满全程 | 无呼吸感、反转无力 | 显式设计静默点 |
| 开 generateAudio 又出 TTS | 双重人声 | 项目级二选一 |
| 要 BGM 却默认 `kind=voice` | 生成的是配音，冒充了配乐 | 按诉求显式传 `kind="music"` |
| 该 `kind` 模型不可用就换分类 | 拿错东西冒充用户要的 | 如实说明该分类不可用，不静默换 |
| Seed-Audio 没传 `task_type` | 被显式拒绝（无默认值） | 四类任务必填：text_to_audio / reference_audio / reference_image / reference_video |
| 参考图任务又挂了音频/视频 refs | 上游互斥直接失败 | `reference_image` 只挂 1 张图，清掉音频/视频 refs |
| 翻配传了 prompt 或没给目标语种 | 请求被拒/语种不对 | 翻配只给 `target_language`，不写台词 |
| 分轨 prompt 只写「把这段分开」 | 模型认不出声源 | 写声源特征：性别/音高/台词原文/材质/动作 |
| 拿 `language`/`emotion`/`speed` 当 Seed-Audio 生效参数 | 参数被丢弃（metadataOnly）还承诺有效 | 语种/情绪写进 prompt；调速用 `speech_rate`/`loudness_rate`/`pitch_rate` |

## 规则与边界

- 不虚构已生成；确认前不调用 `run_audio_generation`
- **`kind` 按诉求选**：配音朗读 `voice`（默认）/ 多角色台词+音效+氛围 `design` / 配乐 BGM `music`；选错或该分类模型不可用时如实说明，**禁冒充、禁静默换分类**
- 台词逐字保真；精简或改写须用户明确同意
- 声线分配与情绪映射表登记进 IP bible（`save_memory`），供后续集复用
- **成片混音（跨镜拼接、响度平衡）仍不在本 skill 范围**——只给说明单

## 克隆与设计声线（本地声纹引擎）

本地声纹引擎（VoiceStudio）在云模型之外提供**角色音色资产化**能力：克隆（用参考音频复刻）与设计（按描述凭空造声）。两者都返回一个**音色 id**（profile_id）——把它作为 `run_audio_generation` 的 `voice` 参数即可用该音色出声，同角色全剧复用同一 id。

这些工具在**延迟集**里，用前先激活：调 `tool_search` 搜「**音色**」可激活克隆 / 设计 / 音色列表三件，搜「**转写**」激活音频转写（见下一节）。

### 克隆（参考音频 → 音色 id）

- **合规硬边界（违反即拒绝并说明）**：只接受**用户上传到本画布/侧栏的音频**（uploads 引用，侧栏音频素材行 `A{n}` 的 `url=` 字段）；外部 URL 与他人素材一律不可用。调用前向用户确认**拥有该声音的权利**；克隆产物默认带 AI 水印与来源标记。
- 参考音频质量：5–30 秒**干净单人语音**（无 BGM、无混响）效果最好；音频过短/重名/质检不过会**显式报错**——如实转达引擎报错原文，不要换云端音色冒充克隆结果。
- 落库名自动加 `lnk-<用户>-` 前缀（审计用），展示名用传入的 name。

### 设计（文字描述 → 音色 id）

- 描述映射到固定属性词表：性别 / 年龄 / 音高 / 风格 / 英语口音 / **中文方言**（sichuan、dongbei 等）。映射不到任何属性的描述会被拒绝并返回 `unmatched` 词——把 unmatched 原样转达并请用户改描述，**不要自己硬造音色**。
- 典型用法：角色 bible 里的气质描述（"毒舌老板娘，四十岁，沙哑低沉"）→ 设计音色 → id 登记进角色 bible。

### 与云 TTS 的关系

本地声纹引擎的音色只在选**本地引擎模型**时生效（模型选择卡会出现本地引擎项）；云模型的 voice 参数不认本地音色 id。引擎不可用时生成链路**显式报错**——告知用户可切云端模型，不静默换道。

## 转写回读 QC

对生成/上传的音频做**语音转文字**，是 Gate 1（台词保真）的机器核对手段：配音生成后转写回读，与剧本台词逐字比对，不一致即 FAIL（截断、漏句、吞字都能抓出来）。

- 工具在延迟集：`tool_search` 搜「**转写**」激活。入参用画布音频节点 id 或 uploads 音频引用（二选一）。
- 长音频转写耗时较长属正常；中文短音频秒级返回。
- 除 QC 外，也是字幕/听写的入口（用户说"把这段音频转成文字"时用它）。

## 变更记录

**版本号语义**：`0.MAJOR.MINOR` —— MAJOR 表示流程性变更，MINOR 表示文案微调。

- **0.5.0** (2026-12-31)：**Seed-Audio 1.5（火山方舟，BYOK）接入**——新增「Seed-Audio 1.5」节（四类互斥任务 `task_type` 对照表、挂 refs 方法、官方提示词契约：引号台词/时间码 `<end_of_timestamp>`/`@音频N` 绑定/纯配乐不唱词/语种自动识别、`speech_rate/loudness_rate/pitch_rate` 原生参数）、分轨与翻配流程（延迟集用前 `tool_search` 搜关键词；确认后派生新节点、源节点不替换；分轨描述声源特征、翻配不传 prompt 且源视频仅中/英）；能力边界表新增两行、流程第 6 步补 Seed-Audio 分支、新增 Gate 8 与 5 条踩坑；description 补 Seed-Audio 触发词。
- **0.4.0** (2026-12-07)：**多角色换声绑定（B-2 推荐方案，流程性变更）**——流程步骤 3 与 Gate 4/5 明确「角色→voice/profile_id 绑定登记进角色 bible」、`kind="design"` 的 `roles` 全剧复用、定妆图只管外观与音色解耦、视频 `generateAudio=false` 二选一；明确否决「用视频全能参考生成视频来造音色库」（视频产物是文件不是音色 id，能力错配）。音色库用既有 clone/design（产 `profile_id`，tool_search 搜「音色」激活，正文不点名延迟工具）。决策见 spec 2026-12-07-multi-role-voice-design.md。
- **0.3.0** (2026-11-24)：**本地声纹引擎接入**（VoiceStudio P2，spec 2026-11-24-voicestudio-p1p2-implementation-spec.md §5）——新增「克隆与设计声线」「转写回读 QC」两节：克隆（合规三件套：仅自有参考音频 + 声音权利确认 + AI 水印/来源标记；落库名 `lnk-<用户>-` 前缀）、设计（属性词表 + unmatched 如实转达）、转写（Gate 1 台词保真的回读核对手段）。四件工具全在**延迟集**，激活方式 = `tool_search` 搜「音色」/「转写」——**正文刻意不出现工具名字面量**（verify-tool-tiering A1 红线：skill 点名延迟工具 = 模型直调吃 vendor unavailable）。克隆音色的 `profile_id` 作为 `run_audio_generation` 的 `voice` 参数使用（VS OpenAI 兼容层按精确 id 解析，spec §5.2）。
- **0.2.0** (2026-10-07)：**音频三分类能力统一**（配套 `run_audio_generation` 扩 `kind` 与内联参数）——删除「音乐/音效生成不在范围」类声明，能力边界表改按 `kind`（`voice` / `design` / `music`）列出并标注各自的传参；说明单第 9 步改为区分「已生成」与「需人工补做」；新增 Gate 7 分类正确性与两条踩坑；混音仍不在范围。规则侧同步：prompt 规则 23 由「只做配音」改为按 `kind` 描述三类。
- **0.1.2** (2026-10-06)：**点名撤改**（配套读类工具下沉延迟集）——「ref 须来自模型选项列表工具」不再写工具名，改为「先 tool_search 搜『模型』加载」。
- **0.1.1** (2026-09-29)：**权限边界订正**（回 origin/master 核实，PR #71 已合并）——`update_node` 已上线但仅支持 title + 模型芯片（ref 须来自模型选项列表工具（先 tool_search 搜「模型」加载）），仍**改不了** emotion / speed / pitch 等 dock 参数，故「agent 只能写 prompt + 提示用户在 dock 调」的结论不变、表述改准。
- **0.1.0** (2026-09-29)：初版。综合行业配音与声音设计实践，为短剧/漫剧调优：
  - 声音三分类（人声 / 音效 / 配乐）与「voice = 台词 + 情绪 + 语气 + 语速」的描述公式借鉴 Alibaba Model-Studio 视频提示词的 Sound formula
  - 4 档情绪映射与参数微调、语速-时长约束（中文 4–5 字/秒）、静默点设计取自短剧配音与剪辑通行做法
  - **能力边界回代码核实**：`run_audio_generation` 仅 TTS（generation.ts:98-102）；节点参数 voice / emotion(neutral·happy·sad·serious) / language(zh·en·ja) / speed / volume / pitch 见 `constants/dockAudio.ts`；`generateAudio` 见 `shared/src/index.ts:200`；agent 侧无节点参数写权限（`update_node` 属 §12 后续包）
