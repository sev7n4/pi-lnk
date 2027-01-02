# P2-c.2 分镜师子 run = storyboard profile — 设计规格（v1）

> 日期：2027-01-02 · 状态：已定稿（用户裁决：立项窄 v1；分镜单形态＝引用型由 PM/架构师裁决，依据 §3.3）
> 前置事实：P2-c（#1234，writer profile + check_continuity）已上线；2027-01-02 生产探针（`spike/storyboard-subrun-probe` `3c18219f9`）证明 profile 子 run 机制可用（3 turns / 9.56s）并暴露分镜师上线三缺口；#1240（分镜硬门 `validateStoryboardFidelity` + SKILL 0.11.0）已把「写入即校验」落成 400 回喂。

## 0. 配图索引

**摘要**：`storyboard` = 第三个子代理 profile——干净空会话 + 分镜面白名单（读剧本/模型选项，写分镜表与逐镜提示词节点）+ 引用型分镜单（主会话不读剧本全文，子 run 自读）+ per-profile system prompt；回执经既有 barrier 回注主会话；S5 发现仍只认 `data.storyboard`。

| 图号 | 说明 |
|---|---|
| 图 1 | 分镜师子 run：引用型分镜单 → 子 run 自读 → 落分镜表 + 逐镜提示词 → 回执回注（§3.1） |

正文交叉引用：§3.1（图 1）、§4（图 1 链路为 AC-7 断言对象）。

**图 1 · 分镜师子 run：引用型分镜单 → 子 run 自读 → 落分镜表 + 逐镜提示词 → 回执回注**

```mermaid
graph TD
    A["主会话 / skill 分镜单协议"] -->|"spawn_subagent profile=storyboard"| B["分镜师子 run / 干净空会话 + 分镜面白名单"]
    B -->|"读剧本节点 id / 资产节点 / 模型选项"| C["画布"]
    B -->|"写分镜表 text 节点 + storyboard 元数据 / 逐镜提示词节点"| C
    D["S5 发现 / data.storyboard 数据驱动"] --> C
    B -->|"终报告回执 / 落点节点 id + 镜数 + model_key"| A
```

## 1. 背景与问题

2027-01-02 生产实测（探针 `scripts/prod-subagent-profile-probe.mjs`，`3c18219f9`）以 `spawn_subagent(profile:"writer")` 跑「剧本 → 分镜表」任务：子 run 3 turns / 9.56s 完成、真实建出 `EP01 分镜表` 节点（804 字 5 镜表格）、`SubagentTask.profile='writer'` 落库、`/data/sessions/subtasks.jsonl` 两行齐全。**机制通，但分镜师上线差三件：**

1. **无 `storyboard` profile**：`SubagentProfile` 只有 `explore | writer`；writer 白名单无模型选项读取工具（子会话 tiering 强制 off、无 `tool_search`）⇒ 模型自造 `model_key` 被 400 拒 ⇒ 回退纯文本建节点 ⇒ 节点 `data.storyboard = null` ⇒ **S5 数据驱动发现 `missing_storyboard_anchor`**（`creationChainDiscovery.ts` 的 `DISCOVERY_STORYBOARD_KEY`，绝不按标题猜）。这不是质量瑕疵而是**断链**。
2. **子 run system prompt 仍共享只读调研文案**：`session-manager.ts` 的 `SUBAGENT_SYSTEM_PROMPT`（「你是只读调研子代理……禁止写画布」）对 writer 也生效——与 writer 写面白名单**自相矛盾**（存量隐患：本次模型没被拦住纯属运气）。storyboard 若上线会继承同一矛盾。
3. **子 run 无 load_skill**：分镜输出契约（11 列表头/逐行 Beat 从 0 秒/台词逐字进 Audio/连续性锚点含光线/`storyboard` 元数据/提示词六段）读不到宿主 skill ⇒ 必须由**分镜单内联**。

另外：S5 已逐集化（P2-b 0.10.0；#1240 0.11.0 写入硬门 + S5 机检共用同一 `validateStoryboardFidelity`）。若逐集量级下在主会话做分镜表 + 逐镜提示词，主上下文与写手同构地膨胀——P2-c 已用子 run 解决写手侧，分镜是下一个同构点。

## 2. 等价物检索（第一原则三条）

| # | 需求 | 检索面 | 结论 |
|---|---|---|---|
| E-1 | profile 机制 | P2-c 既有（`gate/subagent.ts` 白名单/预算/提示 + `session-manager.ts` 子会话构建 + spawn schema）；`SubagentTask.profile` 列已存在 | **全部既有，零新引擎**：只加 profile 分支（白名单 / 预算 / 提示 / 枚举 / 落库白名单） |
| E-2 | 分镜表写面与元数据 | `upsert_media_node` 已支持 `storyboard:{model_key, episode}`（`canvas-write.ts` + `agent-canvas-tools.service.ts` `allowedStoryboardKeys=['modelKey','gatewayModelId','episode']`；#1240 写入硬门 400 回喂 + S5 机检同契约） | 既有；**不新造工具/字段/校验** |
| E-3 | 合法模型 ref 读取 | `list_model_options`（`tools/canvas-read.ts`，tier=read 延迟集；子会话 tiering off ⇒ 进白名单即直接可调） | 既有；进 storyboard 白名单 |
| E-4 | 分镜契约与校验 | `@lnkpi/shared` `validateStoryboardTable` / `validateStoryboardFidelity` / `validateStoryboardScript` 既有（#1240） | 不新造；子 run 靠 400 回喂纠错（硬门即自检通道） |
| E-5 | 角色档案 | `references/role-card-storyboard.md`（P2-c.1）既有 | 引用不抄录；补子 run 形态一句 |
| E-6 | 回执/账本通道 | `spawn_subagent` / `collect_subagent_result` / `subtasks.jsonl` / `SubagentTask`（D2 单据） | 既有 |

**被检索取缔的中间方案**：① 把 writer 白名单直接加 `list_model_options` 兼做分镜——语义错位、白名单不再最小、观测面混淆（profile 只有 writer）；② server 新建 `dispatch_storyboard_episode` 编排入口——第二编排脑（P2-c v1 已否决同款）；③ 子会话加 load_skill——新机制（skill 索引/注入语义），本包不做；④ 在 skill 正文写 `get_node` / `list_model_options` 字面——A1 红线（延迟集工具点名），禁止。

## 3. 设计

### 3.1 D1 `storyboard` profile（白名单 + 预算）

`SubagentProfile = "explore" | "writer" | "storyboard"`；机器面 SSOT 仍 `gate/subagent.ts`：

| profile | 白名单 | turn | TTL |
|---|---|---|---|
| explore | 既有只读集 | 30 | 5min |
| writer | todo_write / get_node / set_node_text / upsert_media_node / check_continuity | 40 | 10min |
| **storyboard** | `todo_write` / `get_node`（读剧本 + 资产节点）/ `recall_memory`（IP bible 角色锚点原文）/ `list_model_options`（合法模型 ref + duration.max）/ `upsert_media_node`（分镜表 text 节点带 storyboard 元数据；逐镜 image 提示词节点）/ `set_node_text`（表修订） | **30** | **10min** |

- **永不进**（继承 C4 §3.3 不变量）：付费生成（propose_generation / run_audio_generation 等）、嵌套 `spawn_subagent`、`ask_user`。
- 并发仍共享全局槽 2（不建独立池，同 writer 理由：逐集天然串行）。
- 函数扩三分支：`isSubagentTool(name, profile)` / `subagentTurnBudget(profile)` / `subagentTimeoutMs(profile)`（explore / writer 语义与常量不变 ⇒ 零回归）。
- ⚠️ **隐藏触点**：`apps/server/src/agent/subagent-task.service.ts` 的 profile 落库白名单硬编码 `'writer' || 'explore'` ⇒ 不加 `'storyboard'` 则 D2 单据 profile 落 null（观测面丢失）。

### 3.2 D2 per-profile system prompt（同包修 writer 矛盾）

`subagentSystemPrompt(profile): string` 落在 `gate/subagent.ts`（与白名单同文件）；`session-manager.ts` 子会话 build 处替换共享只读常量：

- `explore`：原文不变（含「只读调研子代理」）。
- `writer`：剧本写手子代理——按写作单写 `EPnn 剧本` 与 `本集流水` 文本节点；可调 `check_continuity` 自检并自改一轮；不生成付费媒体 / 不反问 / 不嵌套；终报告结论先行。
- `storyboard`：分镜师子代理——按分镜单读剧本节点 / 资产 / 模型选项，产出分镜表 text 节点（同一次调用带 `storyboard:{model_key, episode}`）与逐镜提示词节点；写前遵守分镜单内联的宿主契约；不生成付费媒体 / 不改剧本与账本节点 / 不反问；终报告结论先行。

判据（负向 + 正向互锁）：`writer` / `storyboard` 的 prompt **不含**「只读调研子代理」「禁止写画布」；`explore` 必须含「只读调研子代理」（防常量被删成空串的假绿）。

### 3.3 D3 分镜单协议（引用型 + 契约内联）

- **形态决策：引用型**。task 只写：EPk 剧本节点 id、资产节点 id 清单（如有）、集号 k、落点标题、**输出契约**（见下）、终报告要求。主会话**不读剧本全文**（token 零消耗），子 run 用白名单内的读工具自读。
  - 对比：writer 的「内联最小集」切片很小（S2 要点 + 梗概 + 账本关键行）；分镜的最小输入是**剧本全文**，内联会让主会话先把剧本读进上下文 ⇒ 省上下文目的落空一半。驳回内联型与混合型（后者两种输入真源易漂移）。
- **契约内联**（子会话无 load_skill）：分镜单必须自带 —— 11 列固定表头与顺序；**每行 Beat 各自从 0 秒起**、`Σ(beat 区间) = 时长列`；**剧本每句台词逐字进 Audio 列**（不改写/不截断）；逐行景别/角度闭集、非 `static` 运动带动机词、连续性锚点含光线、Audio/主体非空；`storyboard:{model_key, episode:k}` 与镜头表**同一次 `upsert_media_node` 调用**携带；`script/table/assetNodeIds/nodeBindings` 禁写；提示词六段结构；落点标题 `分镜表 · <剧名>`；终报告 ≤4K（落点节点 id / 镜数 / model_key / 逐镜提示词节点数 / 与剧本出入 / 自评）。
  - 来源 = 宿主 SKILL.md「分镜表节点落盘」「写入硬门」「阶段四」；**协议文本中不得出现延迟集工具字面量**（`get_node` / `list_model_options` 属下沉集 ⇒ 用中文描述；A1 门禁会红）。
  - **违规纠正通道 = 既有 400 硬门回喂**（服务端逐条问题 + 指引）⇒ 子 run 按条修正后**重试同一调用**（30 turn 预算留足 1–2 轮纠错）。
- **v1 边界（窄）**：只承 **阶段三分镜表 + 阶段四逐镜提示词**。
  - 非目标：阶段一/二 资产解析与补齐（付费生成 + 确认门）；阶段五参考绑定（attach 写面）；阶段六音频对齐（另一 skill 的角色）。
- **触发**：S5 逐集分镜 / 用户点名按集分镜；主会话按 skill 分镜单协议自主派发；链 runner 零改动（同 P2-c D3）。
- **落盘语义**：新增节点（按集一节点）；不覆盖旧整段节点；冻结/治理走既有 P1-C。
- 见 图 1：主会话零剧本 token，子 run 自读；S5 发现仍以 `data.storyboard` 为唯一锚。

### 3.4 D4 变更面

| 层 | 文件 | 变更 |
|---|---|---|
| runtime | `services/pi-runtime/src/gate/subagent.ts` | `SubagentProfile` + `STORYBOARD_TOOL_WHITELIST` / 预算 + `subagentSystemPrompt(profile)`（SSOT） |
| runtime | `services/pi-runtime/src/session-manager.ts` | 子会话 `systemPrompt` 改 `subagentSystemPrompt(profile)`；删除本地共享只读常量 |
| runtime | `services/pi-runtime/src/tools/spawn-subagent.ts` | schema profile 枚举 + 透传（非法值 fail-closed） |
| server | `apps/server/src/agent/subagent-task.service.ts` | profile 落库白名单补 `'storyboard'` |
| skill | `skills/drama-storyboard/SKILL.md` | 新增「分镜单协议」小节；version **0.11.0 → 0.12.0**；变更记录 |
| skill | `skills/drama-storyboard/references/role-card-storyboard.md` | 工具面 / 触发阶段补子 run 形态一句（锚点不变） |
| 门禁 | `scripts/verify-storyboard-beat-contract.ts` | 版本钉 0.12.0 + 新增锚点串「分镜单协议」 |
| 门禁 | `scripts/verify-drama-render-degrade-contract.ts` | 版本钉 0.12.0 |

### 3.5 D5 非目标

- 宽版四件套（资产表 / 资产补齐 / 参考绑定 / 音频对齐）
- 链 runner 任何改动；load_skill 进子会话；新工具 / 新共享契约 / 新 DB 字段（`SubagentTask.profile` 既有 String 列）

## 4. 测试策略与 AC

| AC | 判据 | 面 |
|---|---|---|
| AC-1 | `SubagentProfile` 含 storyboard；`isSubagentTool(name,'storyboard')` = 白名单；白名单每名字在注册面（幽灵工具）+ 不含付费 / 嵌套 / ask_user；explore / writer 回归不变 | `gate/subagent.test.ts` |
| AC-2 | 预算：storyboard 30 / 10min；explore 30 / 5min、writer 40 / 10min 不变 | `gate/subagent.test.ts` |
| AC-3 | `subagentSystemPrompt`：explore 含「只读调研子代理」；writer / storyboard 不含该串与「禁止写画布」且各含写面 / 分镜语义；session-manager 子会话用 profile 提示（writer 子会话 ≠ 只读） | `gate/subagent.test.ts` + `session-manager.subagent*.test.ts` |
| AC-4 | spawn_subagent schema profile 枚举含 storyboard + 透传（coordinator `opts.profile`）+ 非法拒绝 | `tools/spawn-subagent.test.ts` |
| AC-5 | server 落库：profile='storyboard' ⇒ 落 'storyboard'；非法 ⇒ null | `subagent-task.profile.test.ts` |
| AC-6 | 分镜 SKILL 0.12.0 + 分镜单协议在位 + 两钉同步；`verify-drama-role-cards` / `verify-tool-tiering`（A1）/ `verify-claims` / `verify-spec-figures` 全绿 | 门禁脚本 |
| AC-7 | **上线判据（部署后生产探针）**：子 run completed + `SubagentTask.profile='storyboard'` + 节点 `data.storyboard.modelKey` 合法（在视频可选模型集内）且 `episode=k` + S5 发现命中 + 子 run 工具调用 ⊆ 白名单 + 零付费 | 生产探针（spike 分支脚本改造） |

**变异自检**：删 storyboard 分支（回落 explore 集）⇒ AC-1 红；提示改回共享只读 ⇒ AC-3 红；白名单删 `list_model_options` ⇒ AC-1 红（存在断言）；server 不加白名单 ⇒ AC-5 红。

## 5. 风险

- **模型自造 model_key**：白名单含模型选项读取且硬门 400 回喂 ⇒ 探针仍断言 `modelKey` ∈ 可选集（FAIL 则收紧分镜单文案）。
- **回合 / 时间预算**：实测纯文本 3 turns / 9.56s；分镜带逐镜提示词 + 1–2 轮 400 纠错 ⇒ 30 turn / 10min 余量 ≥10×；超限走既有 `budget_exceeded` 失败回执。
- **分镜单过长**：契约内联（11 列 / 六段 / 硬门条款）让 task 比写作单长。缓解：只内联「必守项清单」，不下抄示例表；生产验收看落点表头与镜数。
- **A1 红线**：协议文案不得出现延迟集工具字面量（`get_node` / `list_model_options`）→ 由 `verify-tool-tiering` 兜。
- **输出面污染**：`set_node_text` 可改任意 text 节点 ⇒ 分镜单显式「不改剧本 / 账本节点」+ 写面治理由既有 P1-C 承担（同 writer）。

## 6. 路线图位置

紧接 P2-c（writer profile）/ P2-c.1（role card）之后：兑现 P2-c §7 的「分镜师子 run profile」；#1240（分镜硬门 0.11.0）是其前置（硬门给子 run 提供 400 自纠通道）。剩余未闭项：rubric-localization（出海，独立立项）。

## 7. 待用户裁决（v1）

- 已定：立项窄 v1（用户 2027-01-02 裁决）；分镜单形态 = 引用型（PM/架构师裁决，依据 §3.3）。
