---
name: commercial-video-planning
version: "0.1.0"
description: 商业/广告/UGC 视频策划与交付（品牌 TVC、抖音带货、小红书种草视频、信息流广告、产品宣传片、企业宣传片、商品短视频、口播测评视频）。用户说「做条广告视频」「拍个产品宣传片」「做条抖音带货视频」「小红书种草视频」「信息流投放素材」「企业宣传片」「商品短视频」时使用——负责商业策略（USP/受众/节奏模型）→ 分镜表 → 结构化交付计划 → 一次确认成片链。反例划界：短剧/剧情类视频不走本 skill（走 drama-* 系列）；静态商品图/白底图/主图不走本 skill（走 ecommerce-product-photo）；成片剪辑、合成、发布走 video-timeline-editing。本 skill 只覆盖策划与交付计划，不覆盖剪辑。
---

# 商业 / 广告 / UGC 视频策划与交付

> **定位**：广告与商业视频在短剧工序链之外**唯一的正例去处**。短剧链（`drama-*`）在 2026-12-12 的题材边界里明确把「广告 / 带货 / UGC 口播 / 企业宣传片」划为反例，本 skill 承接它们。
>
> **方法论出处**：商业分镜策划框架（USP 句式 / 三节奏模型 / 品类视觉语法 / 强制表格 / 质量校验锁）见 Studio 侧 `commercial_storyboard` 提示模式与规格 `docs/superpowers/specs/2026-08-05-commercial-storyboard-design.md`。**本 skill 不复制其中的品类视觉语法表、品牌参数库与金样例**——那是数据，要查真值，不靠记忆；本 skill 只承载「方法论判据 + 交付计划产出契约」。

---

## 何时使用 / 何时不走

| 场景 | 走哪条路 |
|---|---|
| 品牌 TVC / 产品宣传片 / 抖音带货 / 小红书种草视频 / 信息流广告 / 企业宣传片 / 商品短视频 | ✅ **本 skill** |
| 短剧 / 剧情片段 / 漫剧镜头 | ❌ 走 `drama-storyboard` + `drama-motion-video`（剧情链） |
| 静态商品图 / 白底图 / 电商主图 / 模特上身图 | ❌ 走 `ecommerce-product-photo`（图片域） |
| 成片剪辑 / 多段拼接 / 导出发布 | ❌ 走 `video-timeline-editing`（本 skill 只到交付计划） |
| 纯生图 / 纯生视频（无策划诉求） | ❌ 走通用媒体生成路径（`media_tool_policy`） |

---

## 第 0 步 · 投放位规格先查真值（禁凭记忆写数值）

比例、分辨率、张数、时长档、是否配乐——这些是**投放位场景包的字段**，不是你能默记的常识。

1. 调 `list_generation_scenes` 查场景。
2. 命中电商投放组（`ecom_douyin` 抖音带货 / `ecom_xiaohongshu` 小红书种草）⇒ 用它给的 `aspectRatio` / `resolution` / `count` / `durationHint` / `generateAudio`。
3. 调 `set_node_generation_params`（带 `guide_scene_id`）把参数**落进节点**，不要让用户自己去 dock 选——「只建节点不落参数」视为未完成。
4. 没有匹配场景 ⇒ 按行业惯例推断，并在交付时一句话说明依据。

> **禁**自己写「抖音就是 9:16 竖版」这类记忆值：场景包是唯一真值，查不到就声明推断。

---

## 第 1 步 · 商业策略六要素（缺项就问，不要臆造）

| 要素 | 取值要求 |
|---|---|
| **品类** | 具体品类（汽车 / 美妆 / 家电 / 食品 / 3C…）——决定镜头语言与卖点角度 |
| **核心卖点 USP** | **只允许 1 个**，句式：「通过 X，帮你在 Y 场景下实现 Z」 |
| **目标受众** | 年龄 + 身份/职业 + 核心焦虑（三项都要有） |
| **投放平台与时长** | 决定节奏模型（见第 2 步） |
| **战役阶段** | 认知 / 考虑 / 转化 —— 决定叙事基调与 CTA 强度 |
| **合规边界** | 禁夸大与绝对化用语、禁未授权代言、禁平台违禁词；平台规则不确定就声明不确定 |

- 用户没说**品类 / 卖点 / 受众** ⇒ 一次 `ask_user` 问清，不要挤牙膏式多轮追问。
- 用户没说时长 ⇒ 按平台默认（抖音/前贴片 → 短；官网/发布会 → 中；TVC/形象片 → 长），并**在交付前一句话声明**你的取值与依据。

---

## 第 2 步 · 节奏模型按时长映射

| 时长 | 节奏模型 | 镜头密度 | 硬要求 |
|---|---|---|---|
| ≤ 15s | 闪电切割 | 3–5 镜，每镜 2–4s | **前 1 秒必须抓注意力**；单卖点单 CTA |
| ≈ 30s | AIDA（注意→兴趣→欲望→行动） | 4–6 镜 | 一个卖点讲透 + 一个 CTA 落版 |
| ≥ 60s | 沉浸移情 | 6 镜以上 | 品牌故事 / 场景代入，弱化硬广 |

- 用户只说「抖音 / 前贴片 / 快闪」⇒ 闪电；「官网 / 发布会」⇒ AIDA；「TVC / 周年 / 形象片」⇒ 沉浸。
- **品类视觉语法**（每类商品的镜头语言）查 Studio 侧策划模式或规格文档，**不要凭印象编一套**。

---

## 第 3 步 · 分镜表（8 列）→ 结构化交付计划

**给人看、给确认卡看的分镜表**（8 列）：

| 序号 | 时长(秒) | 景别与视角 | 画面内容 | 镜头运动 | 营销文案(旁白/大字) | 声音设计 | 剪辑节奏 |
|---|---|---|---|---|---|---|---|

**落到机器执行口径**（`propose_generation` 的 `delivery_plan`）：

| 表格列 | 交付计划字段 |
|---|---|
| 序号 | `clips[]` 的下标 + `role`（如 `shot1` / `B-roll` / `产品特写`） |
| 时长(秒) | `clips[].durationSec`（**必须 > 0**） |
| 景别与视角 + 画面内容 + 镜头运动 + 营销文案 | `clips[].beats[]` 的**每一项一个字符串**，一镜一拍：<br>`"0-4s 运镜:固定缓慢推；画面:湿石板反光、雨幕朦胧；文案:雨夜，也很好走"` |
| 声音设计 | `clips[].audio`：`'model' \| 'none' \| 'asset'`（**字符串枚举，禁写 true/false**） |
| 剪辑节奏 | 各镜 `durationSec` 之和 ≈ 成片总长；`timeline.title` |

> ⚠️ **`beats` 是字符串数组，不是对象数组**。写成 `[{"start":0,"end":4,...}]` 会被服务端整链判为非法计划 → 事务进 `needs_repair`，用户拿到的是一条坏链。

---

## 第 4 步 · 先建节点 + 写每镜 motion 提示词，再提计划

**顺序不能反**：计划引用的节点必须先存在，否则 `nodeId` 校验失败。

1. **建节点**：`upsert_media_node`（或 `create_nodes_batch`）为每一镜建一个 **video 节点**，记下每个节点 id。
2. **落参数**：对每个节点调 `set_node_generation_params`（带 `guide_scene_id` 与投放位参数）。
3. **写 motion 提示词**：`set_node_text` 把每镜的运动提示词写进对应节点。
   - **商品身份锁**：商品的外观描述（类别形态 / 主色材质 / 固定细节）先锁成**一段固定描述**，在每个 beat 里**逐字重复同一串**，不换同义词、不改标点。
   - **身份交给参考图**：用户给了商品图就挂上（`apply_sidebar_attachments` / `attach_refs`），文字只写「这一拍发生了什么变化」，不要用文字复述外观去和参考图打架。
   - **多 beat 单节点**（一镜多拍）：按 `[0-4s] …；[4-8s] …` 的时间分段写，段间**连续、不重叠、覆盖 [0, duration]**。
   - 每镜时长不得超过该视频模型的能力上限；超了就拆镜。
4. **连线**（需要时）：`connect_nodes` 把镜头串成顺序。

---

## 第 5 步 · 一次确认（硬门，不做软确认）

- 调 `propose_generation`，**`node_id` 必须是 video 节点**（交付计划只允许挂在视频节点上），并携带 `delivery_plan`。
- `delivery_plan` 的**外层参数名是 `delivery_plan`，内部键是驼峰**（`version` / `kind` / `goal` / `confirmKind` / `repairPolicy` / `clips[]` / `timeline` / `budget`）。
- **最小合法骨架**（照抄再改值）：

```json
{
  "version": 1,
  "kind": "simple",
  "goal": "一条 12 秒抖音带货成片",
  "confirmKind": "execution",
  "repairPolicy": "auto_then_ask",
  "clips": [
    { "role": "shot1", "durationSec": 12, "modelKey": "agnes-video-2.5-flash",
      "nodeId": "画布上真实的视频节点id", "audio": "none",
      "beats": ["0-4s 运镜:固定缓慢推；画面:产品特写；文案:…"] }
  ],
  "timeline": {
    "title": "成片",
    "sourceNodeIds": ["画布上真实的视频节点id"],
    "export": { "fileName": "final.mp4", "resolution": "1080p", "format": "mp4",
      "volume": 1, "muted": true, "keepFullAudioTail": false }
  },
  "budget": {}
}
```

- `clips[].nodeId` 必须是**画布上真实存在的视频节点 id**；服务端**不推导、不新建**，缺失则整链 `needs_repair`，需用户修复。
- `timeline.export` **六个字段全必填**（即使无音频也要写 `volume` / `muted` / `keepFullAudioTail`）。
- `budget` 必填对象（可写 `{}`）。
- `preflight` **省略**（服务端预检写入，**不要自报通过**）。
- 确认卡弹出后**等用户确认**，不要在同一轮自行推进生成。

---

## 质量校验清单（提交前逐条自检）

- [ ] USP 只有 **1 个**，且是「通过 X，帮你在 Y 场景下实现 Z」句式
- [ ] 投放位参数来自 `list_generation_scenes` 查到的场景，不靠记忆
- [ ] 节奏模型与时长匹配（≤15s 闪电 / ≈30s AIDA / ≥60s 沉浸）
- [ ] 每镜至少 1 条 beat，**beat 是字符串**不是对象
- [ ] beats 覆盖整镜时长，段间连续、不重叠
- [ ] `clips[].nodeId` 与 `timeline.sourceNodeIds` 都是**真实存在**的节点 id
- [ ] 商品身份描述在每个 beat 里逐字一致
- [ ] ≤15s 档：**前 1 秒有钩子**
- [ ] 无夸大 / 绝对化用语
- [ ] 每个视频节点的 prompt 非空（建时带或 `set_node_text` 写）
- [ ] 参数已落节点（不是让用户去 dock 选）

---

## 常见错误

| 错误 | 后果 | 修法 |
|---|---|---|
| `beats` 写成对象数组 | 整链 `needs_repair` | 每项写一个**字符串** |
| `nodeId` 填了不存在的 id | 整链 `needs_repair` | 先建节点，再提计划 |
| 只建节点不落参数 | 用户还得自己去 dock 选，视为未完成 | `set_node_generation_params` 落参数 |
| 每个 beat 重新描述商品外观 | 后段商品变形 / 换款 | 身份锁描述逐字复制，身份交给参考图 |
| 一镜塞满多场景多说话人 | 中后段漂移、运镜乱切 | 按语义边界拆镜，一镜一拍 |
| 把广告视频当短剧拍 | 走错 skill、产出剧情分镜 | 记住本 skill 是广告/UGC 的正例去处 |

---

## 变更记录

- **0.1.0**（2026-12-12）：初版。依据 `docs/superpowers/specs/2026-12-12-commercial-video-planning-gap-design.md`（第二层缺口立项：通用广告/UGC 策划能力）。
  - 立项结论：**能力早已存在**（`commercial_storyboard` 策划框架 + `imagePromptingGuide` 电商投放场景包 + `DeliveryPlan` 多镜头交付层），缺口是「触发面窄 + 挂错载体 + 无 skill 承载 + 策划与计划之间缺桥」。本 skill 是**接线件**，不是新引擎：零新数据字段、零新交付通道、不改常驻提示词规则（常驻静态段预算已满，题材/路由判据只能落 skill description 渐进披露）。
  - 平台差异（抖音 / 小红书 / 信息流）**不拆成多个 skill**：策划骨架同构，投放位参数真值在 `imagePromptingGuide` 场景包，由 `list_generation_scenes` 运行时查；拆多个 skill 会让同一组参数出现两份引用（第二真相源）。
  - `beats` 的字符串数组口径与 `DeliveryPlan` 校验器（`packages/shared/src/deliveryPlan.ts`）对齐；同批补齐 runtime 工具描述里对 `beats` 类型的显式声明（此前模型看不到类型，易写成对象数组）。
