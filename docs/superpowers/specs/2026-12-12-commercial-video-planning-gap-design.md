# 第二层缺口立项 — 通用广告 / UGC / 商业视频策划能力

- **状态**：设计稿·立项结论（**docs-only**：未改产品代码 / 未 commit / 未推 PR / 未部署；停在用户审阅 gate）
- **日期**：2026-12-12
- **前置**：#1112 豆包对标 P0（题材边界）+ P1-a/P1-b，squash `05359e31`，已合并部署
- **触发依据**：P0 把「广告 / 带货 / UGC 口播 / 企业宣传片」明确**划出**短剧工序链、指向「通用媒体生成路径」（`skills/drama-motion-video/SKILL.md:4`）。**划界之后必须给这些题材一个正例去处，否则就是「有反例、无正例」的悬空路由** —— 这就是本立项的由来。
- **取证基准**：本地 master = `origin/master` = `05359e31`（零差异）；本文所有代码事实取自工作树（该树已与 origin/master 完全一致，见 §5 复现命令）。

---

## 0. 一句话结论

> **第二层缺口不是「没有策划能力」，而是「策划能力早已实现、却挂在错载体上，且触发面窄到真实用户永远命中不了」。**
> 载体决策：**新增 1 个题材无关的 skill（承载真实用户入口词 + 复用既有策划框架），并把既有的 `commercial_storyboard` 策划层与 `DeliveryPlan` 交付层接线**。
> **零新引擎 / 零新数据字段 / 零新交付通道 / 不动常驻提示词规则。**

---

## 1. 等价物检索（AGENTS.md 第一原则三关）

| # | 候选命题 | 已存在的等价物（master `05359e31`） | 结论 | 依据 |
|---|---|---|---|---|
| 1 | 新建「商业策划引擎」（USP / 受众 / 节奏 / 品类语法 / 质量校验） | **`commercial_storyboard` promptMode 已完整实现**：战略输入层（USP 句式「通过X，帮你在Y场景下实现Z」+ 目标受众 + 战役阶段）+ 三种节奏模型（≤15s 闪电切割 / ≈30s AIDA / ≥60s 沉浸移情）+ 品类视觉语法 + **8 列强制表格** + 质量校验清单 + 3 组 few-shot 金样例 | **驳回新建**；内容层已存在，只差接线与触发 | `packages/agent/src/prompt-modes/modes/commercial-storyboard.ts`；`…/commercial-storyboard-presets.ts:23/72/112/115/137/169/200`（250 行）；`…/commercial-storyboard-validate.ts:12`（校验器，`generate.ts:151` 调用） |
| 2 | 新建「投放位模板体系」（抖音 / 小红书 / 信息流规格） | **`imagePromptingGuide` 场景包已含投放位**：小红书种草（3:4 / 1K / x2 承载前后对比）、抖音带货（**modality: 'video'** / 9:16 / durationHint short / generateAudio） | **驳回新建**；且 `media_tool_policy` §15 已把「投放平台/模板」路由接到 `list_generation_scenes → guide_scene_id` | `packages/shared/src/imagePromptingGuide/scenes/ecom/x1-xiaohongshu.ts`、`x2-douyin.ts`；`prompt-registry/rules/media_tool_policy.md:15` |
| 3 | 新建「多镜头交付 / 逐项交付通道」 | **`DeliveryPlan` 题材无关**：`kind / clips[] / timeline / budget / confirmKind / repairPolicy` + A4b 执行器 + `deliveryPlan → deliveryReceipt` 投影 | **驳回新建**；直接复用 | `packages/shared/src/deliveryPlan.ts:226`（`validateDeliveryPlan`）、`deliveryPlanReceipt.ts` |
| 4 | 照搬豆包的「生成前软确认」 | 本项目已有硬门 `propose → pending_confirm SSOT → 同轮拦截` | **驳回照搬**；沿用硬门 | `docs/agent/delivery.md`；#1112 决策记录 |
| 5 | 新建「工序模板体系」 | **`canvas/recipes/` 已有 4 个模板**（电商套图 / 图生视频 / 三视图 / 分镜成片），含槽位填充 `fillRecipeSlots` + 编译成画布 `compileRecipeToWorkflow` + `lintRecipe` + `applyDelta` | **驳回新建**；如需物料矩阵则**加模板**，不加体系 | `packages/shared/src/canvas/workflowRecipe.ts`；`packages/shared/src/canvas/recipes/*.json` |
| 6 | 新建「数据字段」承载策划产物 | 无必要：策划产物落到既有 `node.data.deliveryPlan`（唯一权威来源），执行收据落 `deliveryReceipt` | **零新增字段** | `apps/server/src/agent/agent-canvas-tools.service.ts:1685/1698/1706`（落库与校验路径） |
| 7 | 新增常驻规则把「广告走通用路径」写进提示词 | 常驻预算已无余量：`core+writeTools+genTools` = **3198/3200**（L6 硬线），任何新增即触发 `prompt-lint` 失败 | **不新增常驻规则**；题材/路由判据只能落 **skill description（渐进披露）** | `prompt-registry/rules/*`；实测基线 3198/3200 |

---

## 2. 缺口准确定位（不是「没有能力」，是四个断点）

| ID | 断点 | 事实 | 后果 |
|---|---|---|---|
| **G1** | **触发面窄到真实用户命中不了** | `classify.ts:16` 仅在 `商业分镜\|品牌分镜\|品牌广告\|营销战役\|TVC\|问界\|AITO\|汽车广告\|15秒\|30秒\|60秒\|抖音前贴\|发布会暖场\|品牌形象片\|闪电切割\|AIDA` 命中 | 真实用户说的是「**做个抖音带货视频**」「**拍个产品宣传片**」「**小红书种草视频**」「**信息流广告**」——**全部匹配不上**。与 `drama-storyboard` 0.6.0 的根因 A **完全同型**（真实用户入口词缺失 ⇒ 模型从不加载） |
| **G2** | **挂错载体：对话路径根本走不到它** | `commercial_storyboard` 的**唯一**消费点是 Studio 提示词生成器（`apps/server/src/studio/studio.service.ts:1006` 与 `:2928`）；agent 画布侧唯一的 promptMode 落点是 `agent-canvas-tools.service.ts:2687`，且**仅当** `pipeline === 'turnaround_image' \|\| isProductFourPanelPrompt(prompt)` 才触发 | 用户在**对话里**说「做 30 秒品牌 TVC 分镜」，规划框架用不上；模型只能凭通用知识瞎编 |
| **G3** | **没有 skill 承载 ⇒ 悬空路由** | `skills/` 共 11 个，**无任何商业/广告策划 skill**；P0 已把广告/UGC 从短剧链划出并指向「通用媒体生成路径」，而那条路径只有**单节点** scene 模板 + 参数 | 划界之后**没给正例去处**：用户说「做广告视频」→ 匹配不到任何 skill → 落进单节点生成，拿不到多镜头策划与逐项交付 |
| **G4** | **策划 → 交付无桥** | `commercial_storyboard` 产出是**文本表格**（8 列：序号/时长/景别与视角/画面内容/镜头运动/营销文案/声音设计/剪辑节奏）；`DeliveryPlan` 要的是**结构化** `clips[].beats[]` | 两者不能直接对接；需要确定「表格 → plan」的桥由谁承担（见 §4 未拍板项 ④） |

> **G4 的正面证据**：8 列表格与 `beats[]` 语义高度同构（序号≈beat 序、时长≈beat 时长、画面内容≈beat 画面、镜头运动≈运镜、营销文案≈旁白、剪辑节奏≈节奏）。**桥接是「结构化对齐」问题，不是「新建引擎」问题。**

---

## 3. 载体决策

### 3.1 决策

**新增 1 个题材无关 skill（暂名 `commercial-video-planning`），把三样既有能力接线起来；不加引擎、不加字段、不加通道、不动常驻规则。**

| 策划环节 | 载体（既有，不新建） | skill 的职责 |
|---|---|---|
| 商业策略（USP / 受众 / 战役阶段） | `commercial_storyboard` 的战略输入层 | **引用**其规则（SSOT 仍在 presets），不复制数值 |
| 节奏模型（≤15s / ≈30s / ≥60s） | `COMMERCIAL_RHYTHM_PRESETS` | **引用**，不复制 |
| 品类视觉语法 | `VISUAL_GRAMMAR_BY_CATEGORY` | **引用**，不复制 |
| 投放位参数（9:16 / 3:4 / 1K / durationHint / generateAudio） | `imagePromptingGuide/scenes/ecom/*` | **引用**，不复制 |
| 分镜表结构（8 列） | `COMMERCIAL_STORYBOARD_TABLE_HEADER` | **引用**；产出仍以结构化 plan 落库 |
| 多镜头交付 / 逐项交付 | `DeliveryPlan`（`clips[]` + `beats[]` + `timeline`） | 策划产物**直接按 `DeliveryPlan` schema** 产出并落 `node.data.deliveryPlan` |
| 生成前确认 | 既有 `propose → pending_confirm SSOT → 同轮拦截` | 不动 |
| 执行 / 收据 | A4b 执行器 + `deliveryPlan → deliveryReceipt` 投影 | 不动 |
| 题材路由（正例召回） | **skill description**（渐进披露，因常驻预算 3198/3200 无余量） | 真实用户入口词写进 description |

### 3.2 为什么不选其它载体

| 候选载体 | 否决理由 |
|---|---|
| **新常驻规则**（写进 `prompt-registry/rules/`） | 预算 `3198/3200` 已满 ⇒ 必然触发 `prompt-lint` L6 硬线失败；且常驻提示词每轮都付费，题材判据本可渐进披露 |
| **新 promptMode**（如 `commercial_ugc_script`） | `commercial_storyboard` 已覆盖策划内容层；再开一个 mode 是**第二真相源**，且不解决 G1（触发面）—— 真实用户入口词仍进不来 |
| **直接扩 `drama-*` skill** | 与 P0 刚立的题材边界**直接冲突**（P0 明确「广告/UGC 不是剧情镜头、不走 drama 链」）；扩 drama 会把刚落地的划界推倒 |
| **新引擎（策划 DSL / 判定器）** | 违反「等价物检索 → 只接线 → 禁造数/禁自报」；策划框架已是 250 行 presets + 校验器，无需第二个 |
| **只扩 `media_tool_policy`** | 那是常驻规则（预算满）；且它只能给**单节点**参数，给不了多镜头策划产物（G3 无解） |

### 3.3 skill 的最小边界（proposal，待评审）

- **只做「策划」**：brief → USP/受众/节奏 → 分镜表 → **结构化 `deliveryPlan`**；不做生成执行、不做成片剪辑（后者走 `video-timeline-editing`）、不做静态商品图（走 `ecommerce-product-photo`）。
- **不做视频以外**：图文/海报/详情页不在范围（走 `imagePromptingGuide` 场景包 + `ecommerce-product-photo`）。
- **产出必须能被 `validateDeliveryPlan` 接受**（`clips[].nodeId` 必填且指向画布真实节点，见 #1110 契约）。
- **反例划界**（与 P0 同型写法）：短剧/剧情类不走本 skill（走 `drama-*`）；静态商品图不走本 skill（走 `ecommerce-product-photo`）。

---

## 4. 未拍板项（需用户裁决）

| # | 问题 | 选项 | 我的倾向 |
|---|---|---|---|
| ① | **skill 数量** | A. 1 个通用商业策划 skill（内部分平台分支）<br>B. 拆 2 个（品牌 TVC / UGC 种草） | **A**：B 会让常驻 skill 索引翻倍，而两者的策划骨架（USP/节奏/表格）完全同构，只有投放位参数不同 —— 而投放位参数真值已在 `imagePromptingGuide` |
| ② | **如何接线 `commercial_storyboard`** | A. skill 内**引用**其规则（presets 仍 SSOT，纯文案，零代码）<br>B. 新增工具参数把 agent 路径接到 promptMode 引擎 | **A 先行**：B 是代码改动且会引入「skill 规则 vs promptMode 规则」双份表达；若 A 的真实命中率达标则 B 不必做 |
| ③ | **是否要 `canvas/recipes` 模板** | A. 不做（策划产物直接落 `deliveryPlan`）<br>B. 加 `commercial-video-ugc.json`（物料矩阵：主视频 + 封面 + 多版本） | **A 先行**；B 只在确认需要「一稿多版物料」时才做 |
| ④ | **「表格 → plan」的桥由谁承担** | A. 模型直接按 `DeliveryPlan` schema 输出（策划框架当写作规范）<br>B. 后端解析表格文本转 plan | **A**：B 要写脆弱的表格解析器；A 的风险是模型 schema 漂移 —— 用 `validateDeliveryPlan` 兜（与 #1107 修过的「模型可见 schema 与校验器不一致」是同一类风险，须同批对齐） |
| ⑤ | **是否需要生产取证** | 先做静态/单测，还是必须真机多轮验证触发率 | **必须真机**：G1 是「触发面」命题，静态指标回答不了「模型会不会用这个 skill」——按 `staged-rollout-behavior-probe` 纪律，须发一版 + 打探针 |

---

## 5. 复现命令（本文所有代码事实）

```bash
# 1) 策划层已实现
ls packages/agent/src/prompt-modes/modes/commercial-storyboard*.ts
grep -n "COMMERCIAL_RHYTHM_PRESETS\|VISUAL_GRAMMAR_BY_CATEGORY\|COMMERCIAL_STORYBOARD_TABLE_HEADER\|COMMERCIAL_QUALITY_CHECKLIST" \
  packages/agent/src/prompt-modes/modes/commercial-storyboard-presets.ts
# 2) 注册 + 触发面窄
grep -n "commercial_storyboard" packages/agent/src/prompt-modes/registry.ts
sed -n '16p' packages/agent/src/prompt-modes/classify.ts
# 3) 唯一消费点 = Studio；agent 路径只在 turnaround/four-panel 触发
grep -n "generatePromptFromUserInput" apps/server/src/studio/studio.service.ts
sed -n '2687p' apps/server/src/agent/agent-canvas-tools.service.ts
# 4) 投放位场景包 + 常驻路由
ls packages/shared/src/imagePromptingGuide/scenes/ecom/
grep -n "list_generation_scenes" prompt-registry/rules/media_tool_policy.md
# 5) 交付层题材无关
grep -n "validateDeliveryPlan" packages/shared/src/deliveryPlan.ts
# 6) 工序模板体系
ls packages/shared/src/canvas/recipes/
```

---

## 6. 建议的下一步顺序

1. **先做等价物之上的「接线」最小实现**：只落 skill（description 真实入口词 + 策划规则引用 + 结构化 `deliveryPlan` 产出），**零平台代码**。
2. **同批对齐「模型可见 schema ↔ `validateDeliveryPlan`」**（#1107 的同类风险，见 §4-④）。
3. **真机多轮触发率取证**（按 `staged-rollout-behavior-probe`：分级下发 + 生产探针，**不用静态指标推断模型行为**）。
4. §4 的 ①–⑤ 逐项拍板后再决定是否扩到 recipe 模板 / 工具级接线。

---

## 7. 与本轮已交付工作的关系

- **P0（题材边界）已落地**（#1112 → `05359e31`）：广告/UGC 明确不走短剧工序链 —— **它创造了本缺口（G3 悬空路由）**，本立项是它的补全，不是重复。
- **P1-b（分镜表展示）已落地**：`beats[]` 的展示层（≥2 表 / =1 段 / 0 不渲染）**已就位** ⇒ 本立项产出的 `beats[]` 有现成的展示与收据投影，**零新增展示区**。
- **A4b 执行器**已上线：策划产物一旦落成合法 `deliveryPlan`，即可走「一次确认 → 逐镜生成 → 收据」闭环，**零新执行通道**。

---

## 8. 实施与取证结果（2026-12-12，闭环）

### 8.1 §6 顺序的三步已全部走完

| 步 | 状态 | 落点 |
|---|---|---|
| ① 接线最小实现（只落 skill，零平台代码） | ✅ 已落地 | PR #1113 → `02437dd4`（已合并部署） |
| ② 同批对齐「模型可见 schema ↔ `validateDeliveryPlan`」 | ✅ 同批落地 | `canvas-write.ts` 显式声明 `beats` 为 `string[]` + 骨架示例带 beats + 回归锁 + 变异自检 |
| ③ 真机多轮触发率取证 | ✅ 已完成 | 见 §8.2 |

### 8.2 G1（触发面窄）已闭环 —— 真机触发率

**上线验证**（部署前 → 部署后）：`GET /skills` 12→**13**（含 `commercial-video-planning`）；`pi_runtime_skills_loaded` 12→13；`pi_runtime_prompt_skills_tokens` 2160→**2418**；`healthz.version` `05359e31`→`02437dd4`。

**触发率真机取证**（生产真实 UI 路径，服务端事实判据，每样本一个全新会话）：

| arm | 目标 skill | n | 指标通道 | 事件通道 | invalid |
|---|---|---|---|---|---|
| target（抖音带货视频需求） | `commercial-video-planning` | 4 | **4/4** | **4/4** | 0 |
| control（短剧镜头需求） | `drama-motion-video` | 4 | **4/4** | **4/4** | 0 |

- **对照组建在**：短剧需求稳定命中 `drama-motion-video`，且 `commercial-video-planning` 计数全程未增 ⇒ **题材互斥划界生效**，不是「什么请求都往新 skill 上引」。
- **无 `unknown` 分量** ⇒ 模型没有猜错 skill 名。
- ⭐ **n=4 是方向信号，不是概率结论**（n<12 纪律）；能下的结论是「**新 skill 的 description 已能稳定把商业/带货类真实用户请求路由到 `load_skill`**」。
- 取证工具自身在该轮暴露了**测量窗口错位假阴性**（计数判新回复 + one-at-a-time 排队），已单独出缺陷单并修复：`2026-12-12-skill-trigger-probe-window-alignment-defect.md`（PR #1115）。

### 8.3 G2/G3/G4 均已在真机链路上闭合

真机事件链（服务端 `events.jsonl`）显示模型**按 skill 的规定顺序**执行：

`load_skill{commercial-video-planning}`（本轮第一个工具调用）→ `list_generation_scenes{modality:"video"}`（**G4 的投放位真值**）→ `ask_user`（**USP 单一句式**，一次确认硬门）→ `create_nodes_batch`（**G3 的 5 镜分镜表落成画布节点**）→ `set_node_generation_params{guide_scene_id:"ecom_douyin", video_aspect:"9:16"}`（**投放位场景包真值**）→ `set_node_text`（**商品身份锁逐字复制 + `[0-5s]` 时间分段**）→ `propose_generation{delivery_plan.clips[].beats:[...]}`（**结构化交付计划**）。

- ⭐ **`beats` 是字符串数组** ⇒ 第②步的 schema 对齐真实生效，**整链未落入 `needs_repair`**。
- ⭐ **G2（挂错载体）已消解**：策划框架不再依赖 `commercial_storyboard` 那个「只在 Studio 可达」的 promptMode —— 新 skill 自带方法论判据 + 引用既有真值，**对话路径直接可用**。
- 画布实证（真机截图）：策略节点写明「USP 单卖点『12小时保温』/ 受众通勤上班族 / 节奏模型 AIDA（≈30s，4-6 镜）/ 战役阶段 / 抖音 9:16」，并建 5 个 AIDA 镜节点（钩子→演示→场景→信任→CTA）⇒ **方法论完整落地**，不只是「加载了 skill」。

### 8.4 后续（未做，等决策）

- §4 的 ①–⑤ 已于 2026-12-12 拍板：①1 个 skill ②skill 内引用规则、零代码接线 ③**不做** canvas/recipes 模板 ④模型直出结构化 plan + `validateDeliveryPlan` 硬兜 ⑤必须真机取证（§8.2 已完成）。
- 剩余可选项：样本量提升到 n≥12（仅当需要概率结论时）；扩到 `canvas/recipes` 模板（**当前无实证需求**，不做）。

### 8.5 渲染层补测（2026-12-12）—— 触发面已验证；收据渲染**实测为缺陷**

⭐ **审计发现的缺口**：§8.2/§8.3 的真机取证**止步于 `propose_generation`**（服务端事件层），
**提议卡主体从未被看到过** ⇒ 「执行收据区（含分镜表）在生产上真机渲染过吗」**没有证据**。
且 P1-b 的验收是**组件单元测试**（`AgentTurnTimeline.deliveryReceipt.test.ts`，11 用例），
输入是**构造 props** ⇒ 替代不了生产真实数据流的最后一公里。

补测（`scripts/prod-delivery-receipt-probe.mjs`，DOM + 服务端双通道互证）结论：

| 命题 | 结论 | 硬证据 |
|---|---|---|
| plan 是否**通过** `validateDeliveryPlan` | ✅ | 服务端 `version=1/kind=simple/confirmKind=execution`、`timeline.export` 六字段齐全、`clips[].nodeId` 为真实节点 id；服务端 fail-closed（非法计划在确认卡弹出**之前**被拒）⇒ **提议卡能渲染 ⇒ 全量 reason 通过** |
| plan 是否**落库** | ✅ | `node.data.deliveryPlan` 存在（`status=pending_confirm`，`proposalEpoch=1`），`clips=5`，`beats` 元素类型**全为 string** |
| 提议卡收据区是否渲染 | ❌ **缺陷** | **同一会话内 reload 前后对照**（唯一变量 = 前端是否重拉全量 canvasData）：reload 前 `[data-test="delivery-receipt"]` **不存在**；reload 后**存在**（chips = `执行收据` / `5 条` / `共 30s` / `1080p` / `fe6193a2:1622`；5 条 `.rc-clip` 与服务端 `clips=5` 一致），**提议卡态前后同为 `state-expired`** |

⭐ **缺陷定性**：**服务端把 `deliveryPlan` 直写进 DB（Nest 内部工具直写，不经 runtime 事件流），
但前端画布更新只认 agent 事件流的 `canvas-actions`** ⇒ 前端 store 永不含该字段 ⇒
收据区按 fail-closed **正确地**不渲染 ⇒ **用户在提议卡上永远看不到执行收据**（除非手动刷新页面）。
⛔ **直接违反** `2026-12-09-one-confirm-video-chain-design.md` FR-2「在确认前必须产出执行收据」。

- ⚠️ **取证工具本身暴露 5 个缺陷**（每个都会让真机结论出错）：`mintJwt` 缺 `apiContainer` / 无条件点
  `agent-fab` 致**反向折叠**侧栏 / 等 propose 落库才采样**错过窗口** / 未处理 **Auto 授权** /
  缺**回答 `ask_user`** 能力（模型卡在第 5 个工具调用）—— 已修，详见
  `2026-12-12-delivery-receipt-render-truth-probe-design.md` §5。
- ⚠️ **未覆盖**：`beats.length >= 2 ⇒ 渲染分镜表（表格）` 这条分支真机未现形（第 4 轮数据侧已满足 2 beat，
  但收据区整体未渲染）⇒ 仍**仅**由单元测试覆盖。
- ⛔ **待产品/架构决策**：修法候选（推荐「零新增通道」方案）与 Auto 授权下收据可见窗口的第二重问题，
  见 `2026-12-12-delivery-receipt-render-truth-probe-design.md` §4 / §7.2。**本单不擅自改行为。**
- ✅ **修复已实施（2026-12-12，方案 A）**：经用户授权，按「零新增通道」方案落地 —— runtime 阻塞分支在
  `waitForUser` **之前**经既有 `onUpdate`（B-6）通道下发一次提议时刻动作（含 `deliveryPlan`）⇒ 前端 store
  不再缺该字段 ⇒ 提议卡收据区在**正常交互路径下**即可渲染。
  落点/通道核验/单测/复测判据见 `2026-12-12-delivery-receipt-render-truth-probe-design.md` **§10**。
  ⚠️ 上线不走 api 部署：`services/pi-runtime/**` 不在 `deploy.yml` paths 内 ⇒ 须另走 `runtime-deploy.yml`。

