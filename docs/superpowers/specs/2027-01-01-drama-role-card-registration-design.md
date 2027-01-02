# Drama Role Card 同款登记（审校 / 分镜师 / 配音导演）——立项规格

- 日期：2027-01-01 · 状态：**v2 已裁决（§6 两点裁决完成 + 自审三处修正）**
- v1 → v2：①裁决点 1 gate 挂 CI（依据：文档 gate 进 CI 是本仓主流惯例，`verify-drama-b-docs` / `verify-drama-shot-duration-docs` 均在 ci.yml；s3-layer / beat 仅本地是异态不是范式；gate 纯文件断言零 flake 面）；②裁决点 2 **不登记** `addNodesBatch` 缺口——取证推翻草案倾向：该「缺口」全文档仅 P2-c §7 一行孤立记载、无调研支撑，且名称含混（`addNodesBatch` 是 Nest 方法名，runtime 工具是 `create_nodes_batch`）；分镜师是主会话角色、`create_nodes_batch` 本就在其工具面内，**当前形态无真实功能缺口**；角色卡登记无法精确表述的治理缺口违反「禁造数 / 禁自报」。缺口保留在 P2-c §7 roadmap，未来分镜师子 run profile 立项时由该包规格处理；③自审修正三处：审校触发时机统一（§3.1/§5）、script-writing 版本号 0.9.1 → **0.10.0**（新增强制协议要求属流程性变更）、配音卡锚点改为字面存在的 `run_audio_generation` / `profile_id` / `verify-drama-b-docs`。
- 包序：P2-c.1（P2-c #1234 `d9ffd8db8` 闭环后的 D4 延后项）
- 上游承诺：P2-c spec §3.4「后续角色（审校/分镜师/配音导演）**同款登记**。零新引擎、零运行时开销。」

## 0. 配图索引

```mermaid
flowchart LR
	subgraph HOSTS["宿主 skill（人读面登记处）"]
		A["drama-script-writing<br/>0.9.0 → 0.10.0"]
		B["drama-storyboard<br/>0.9.0 → 0.9.1"]
		C["drama-audio-design<br/>0.5.0 → 0.5.1"]
	end
	subgraph CARDS["role card（本次新增，references/）"]
		D["role-card-continuity.md<br/>连续性审校"]
		E["role-card-storyboard.md<br/>分镜师"]
		F["role-card-voice-director.md<br/>配音导演"]
	end
	subgraph ANCHORS["机器面锚点（全部既有，SSOT）"]
		G["check_continuity<br/>ALWAYS_ON_TOOL_NAMES<br/>rubric-continuity.md"]
		H["validateStoryboardTable<br/>create_nodes_batch<br/>verify-storyboard-beat-contract"]
		I["run_audio_generation<br/>profile_id + 角色bible音色表<br/>verify-drama-b-docs"]
	end
	J["verify-drama-role-cards<br/>新 gate：三卡存在性 + 锚点串<br/>+ 宿主引用 + 变异自检（CI）"]
	A --> D
	B --> E
	C --> F
	D -.引用锚点.-> G
	E -.引用锚点.-> H
	F -.引用锚点.-> I
	J --存在性断言--> D & E & F
```

**图 1 · 三角色 role card 登记拓扑**：说明本包的全部产出物与绑定关系——三份 role card 分别落在各自宿主 skill 的 `references/`，卡片内容**只引用不抄录**机器面锚点（SSOT 在代码/既有 gate），新 gate 对三卡做存在性 + 锚点串断言并挂 CI。全部锚点与机制既有（§2），本包零运行时代码改动。

正文交叉引用：§3.1（图 1）、§3.3（图 1）。

| 图号 | 说明 |
|---|---|
| 图 1 | 三角色 role card 登记拓扑：宿主 skill → role card → 机器面锚点 + 新 gate 断言（§3.1/§3.3） |

## 1. 背景与问题

P2-c（#1234）为写手落了首个 role card：`skills/drama-script-writing/references/role-card-writer.md`（人设/目标/工具面/上下文最小集/交付契约/触发阶段六字段，机器面 SSOT 引用 `WRITER_TOOL_WHITELIST` 等常量名）。规格 §3.4 明确「后续角色（审校/分镜师/配音导演）同款登记」，本包兑现该项。

现状问题：

1. **角色散装**：三个角色的「人设 / 交付契约」散在 benchmark review 讨论（§5.3 九视角表）、各宿主 SKILL.md 的 QA 闸门与流程小节里，没有单一声明处；角色级目标/工具面/触发阶段无锚点可查。
2. **审校的机器层刚就位但无角色侧声明**：`check_continuity` 已常驻（tier=read，`ALWAYS_ON_TOOL_NAMES`），写手协议让写手自调；但**审校角色本身**（主会话侧对修改轮/用户改动后的集做账本比对）没有协议落点。
3. **漂移风险与写手卡同构**：三卡的「工具面」若抄录名单，会与机器面漂移——写手卡已立规「引用常量名、两处漂移以 gate 常量为准」，三卡沿用。

## 2. 等价物检索（第一原则三条）

| # | 需求 | 检索面 | 结论 |
|---|---|---|---|
| E-1 | role card 形态 | `references/role-card-writer.md`（P2-c） | **既有，零新形态**：六字段结构 + 锚点引用约定直接同款 |
| E-2 | 审校机器面 | `services/pi-runtime/src/tools/tiering.ts` `ALWAYS_ON_TOOL_NAMES`（check_continuity 常驻，P2-c）+ `packages/shared/src/continuity-check.ts` 纯函数 + `references/rubric-continuity.md`（LLM 层） | **全部既有**：审校卡只引用，零新工具 |
| E-3 | 分镜师机器面 | `packages/shared/src/storyboardBeatContract.ts` `validateStoryboardTable`（`verify-storyboard-beat-contract.ts` 从 SKILL.md 抽表真调用）+ `create_nodes_batch`（`canvas-write.ts:1428`，`items[].prompt` 必填契约见 `2026-12-31-storyboard-asset-batch-dispatch-design.md` 任务 7）+ SKILL.md QA 闸门（逐 Gate） | **全部既有**：分镜师卡锚到表契约 + gate 名 |
| E-4 | 配音导演机器面 | `run_audio_generation` 三类（`generation.ts:184`，voice/design/music；tiering.ts:192 在册）+ `profile_id` 绑定（角色 bible「角色→音色」表，克隆/设计走 voicestudio-mcp）+ `verify-drama-b-docs.ts` 关键句锁 | **全部既有**：配音卡锚到七 Gate + 绑定契约 |
| E-5 | gate 机制 | `scripts/verify-drama-s3-layer.ts` 的 `checkReferences()` files 数组 + 关键串断言 + env 子进程变异自检模式 | **既有，零新机制**：新 gate 按同款模式写 |
| E-6 | 宿主引用机制 | SKILL.md 写手协议引用 `references/role-card-writer.md`；storyboard/audio SKILL.md 已有 QA 闸门小节可挂引用 | **既有**：各宿主加一行引用即可 |

**取缔的中间方案**：为三角色建子 run profile / 新 gate 常量（三人皆**主会话角色**，无隔离子会话，套 writer 三件套是无中生有）；gate 并进三个既有 skill gate（`verify-drama-s3-layer` / `verify-storyboard-beat-contract` / `verify-drama-b-docs`）各加一段——三处分散断言 + 三处变异自检，收口碎；**收敛为一个新 gate `verify-drama-role-cards.ts`**（新产物家族一处收口，同款变异自检）。

## 3. 设计

### 3.1 三份 role card（同款六字段，图 1）

结构逐字段对齐 `role-card-writer.md`（引用 > 抄录；漂移以机器面为准）：

| 字段 | 连续性审校（script-writing） | 分镜师（storyboard） | 配音导演（audio-design） |
|---|---|---|---|
| **人设** | 剧本统筹型审读：只对账本与差异报告说话，不做文风改稿 | 镜头语言执行者：把剧本叙事要点翻译成可生成的镜头表 | 声音岗位：管「谁出声、怎么出声、何时不出声」 |
| **目标** | 产出连续性差异报告（确定性三差异 + 账本形态守卫） | 产出四件套：资产表 / beat 镜头表 / 提示词 / 参考绑定 | 产出逐镜配音方案：选声线 / 情绪档 / 时长预算 / 静默点 |
| **工具面** | `check_continuity`（常驻 tier=read）+ 画布读面；**主会话角色，无子 run 白名单** | 主会话全量画布读写 + 生成类；批量建节点走 `create_nodes_batch`（prompt 必填），表契约由 `validateStoryboardTable` 机器校验 | `run_audio_generation`（三类 kind）+ 音色克隆/设计（合规台账，`profile_id`）+ 转写回读 QC |
| **上下文最小集** | EPk 剧本节点 + EP(k-1) 账本节点（`check_continuity` 自取，无需内联） | 剧本节点 + IP bible（`recall_memory`）+ 已有资产节点 id | 剧本台词逐字文本 + 角色 bible「角色→音色」表 + 分镜时长格 |
| **交付契约** | 确定性差异报告（`missingCharacters`/`brokenPromises`/`unknownEntities`）+ `ledger_malformed` 先修账本 + LLM 层「模型意见」段（只观测不硬拦）；与 drama-qc-review（成片审片）**划界** | QA 闸门逐 Gate 自评 + PASS/REVISE/REJECT 结论；台词逐字不改写；prompt 必填进 `create_nodes_batch` | QA 闸门逐 Gate 自评 + PASS/REVISE/REJECT；`generateAudio=false` 二选一；不虚构已生成 |
| **触发阶段** | **用户修改轮后 + 冻结前 + 写手报告异常时**（「每集写完」的覆盖由写手自检回执承担，不双跑）；与写手自检的关系在卡内显式声明 | S5 / 用户点名分镜 | S4 后逐集 / 用户点名配音 |

### 3.2 机器面锚点（防漂移条款；锚点名全部字面可检）

每卡头部同款声明：「机器面 SSOT 是 <锚点名>——两处漂移时以机器面为准，本文件引用锚点名供门禁交叉校验」。锚点清单（全部既有、字面可 grep）：

- 审校：`check_continuity` / `ALWAYS_ON_TOOL_NAMES`（tiering.ts）/ `rubric-continuity.md`
- 分镜师：`create_nodes_batch` / `validateStoryboardTable`（packages/shared/src/storyboardBeatContract.ts）/ `verify-storyboard-beat-contract`
- 配音导演：`run_audio_generation`（generation.ts:184 三类）/ `profile_id` / `verify-drama-b-docs`

### 3.3 gate：`scripts/verify-drama-role-cards.ts`（新，挂 CI）

同款于 `verify-drama-s3-layer.ts` 的机制，四段判据：

1. **存在性**：三卡文件存在且六字段标题齐（人设/目标/工具面/上下文最小集/交付契约/触发阶段）；
2. **锚点串**：每卡含其机器面锚点名（§3.2 清单逐条）——防抄录名单，防锚点失引；
3. **宿主引用**：三个 SKILL.md 正文各含 `references/role-card-<x>.md` 引用（取 `## 变更记录` 前正文，变更记录历史记述不算）；
4. **划界声明**：审校卡含「drama-qc-review」划界句（连续性审校 ≠ 成片审片）。

变异自检：env 子进程注入变异文本 ⇒ gate exit 1，**零磁盘改写**（同款于 s3-layer 的 `SELFTEST_ENV` 模式）。

挂载：`package.json` 新增 `verify-drama-role-cards` script；**ci.yml 挂载**（`verify-drama-b-docs` 步骤之后，纯文件断言 <1s）。

### 3.4 宿主 SKILL.md 变更（最小面）

| 宿主 | 变更 | 版本 |
|---|---|---|
| drama-script-writing | 写手协议之后新增**审校复检**小节：触发时机（修改轮后/冻结前/写手报告异常）+ 引用 `references/role-card-continuity.md`；QA 闸门补「冻结前必须重跑连续性复检」 | 0.9.0 → **0.10.0**（新增强制协议要求，流程性） |
| drama-storyboard | 分镜师角色小节（QA 闸门后）+ 引用 `references/role-card-storyboard.md` | 0.9.0 → **0.10.1**（实施期修正：#1237 的 0.10.0 条目漏改 frontmatter ⇒ 先对齐 0.10.0 再 MINOR bump；同步 beat-contract / render-degrade 两处版本钉） |
| drama-audio-design | 配音导演角色小节 + 引用 `references/role-card-voice-director.md` | 0.5.0 → **0.5.1**（纯登记引用） |

各宿主变更记录追加一行（依据本 spec）。`verify-drama-s3-layer.ts` 的 references 存在性数组补 `['role-card-continuity.md', '连续性审校']`（既有 gate 顺带受益，不改其判据语义）。实施期补一条防漂移判据：**role card 不钉宿主 Gate 计数**（audio 已有 Gate 1–8，钉计数即漂移源）——卡写「逐 Gate 自评（以宿主 QA 闸门为准）」。

## 4. 判据（AC + 变异）

| # | 判据 | 变异自检（改回缺陷形态 ⇒ 必红） |
|---|---|---|
| AC-1 | 三卡存在且六字段齐（gate 判据 1） | 删任一卡任一字段标题 |
| AC-2 | 每卡锚点串在位（gate 判据 2） | 把审校卡 `check_continuity` 改成 `checkContinuityTool` |
| AC-3 | 三宿主 SKILL.md 正文引用在位（gate 判据 3） | 删 storyboard SKILL.md 引用行 |
| AC-4 | 划界声明在位（gate 判据 4） | 删「drama-qc-review」句 |
| AC-5 | gate 自身变异自检：变异文本 ⇒ 子调用 exit 1；无害变异 ⇒ 不红 | 换变异文本为无害串 ⇒ gate 必须不红 |
| AC-6 | `pnpm verify-spec-figures` 0 错误；`verify-drama-role-cards` / `verify-drama-s3-layer` / `verify-storyboard-beat-contract` / `verify-drama-b-docs` / `verify-claims` / `verify-links` 全绿 | — |

## 5. 风险

- **卡与 SKILL.md 内容漂移**：卡只写角色级声明（六字段），不复述 SKILL.md 数字档/流程——复述即漂移源。数字档仍只在 SKILL.md。
- **审校卡与写手自检重复**：写手协议已让写手自调 `check_continuity`。审校卡定位为**独立复检**，触发面收敛为「修改轮 / 冻结前 / 写手报告异常」，与写手自检（每集回执内嵌）显式分工，不双跑。
- **分镜师卡与 P2-b 既有协议重复**：分镜工序细节全在 SKILL.md 四阶段；卡只登记角色级目标与契约锚点，不抄工序。
- **零部署边界**：`skills/**` 不在 deploy.yml paths ⇒ api 镜像零触发；runtime 镜像含 skills ⇒ **要生效需 runtime-deploy**（合并后单独授权）。

## 6. 裁决记录（v2 已裁决）

1. **新 gate 挂 CI**：✅。文档 gate 进 CI 是本仓主流惯例（b-docs / shot-duration 均在 ci.yml）；gate 纯文件断言零 flake 面，成本 <1s。
2. **分镜师卡不登记 `addNodesBatch` 缺口**：✅ 不登记。取证：该缺口仅 P2-c §7 一行孤立记载、名称含混（Nest 方法名 vs runtime 工具名 `create_nodes_batch`）、当前主会话形态无真实功能缺口。保留 roadmap，分镜师子 run profile 立项时处理。
