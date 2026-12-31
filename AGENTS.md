# PI-Lnk 项目 Agent 开发规范

> **本文件是 agent 在本仓库工作的入口规范**，只放「任何时候都要看得见」的内容：
> 项目目标、角色边界、系统地图、变更影响面矩阵、完成定义。
> 改动本文件时，**每条陈述都要回代码核实，不要凭印象写**。

## 规范体系结构

| 文件 | 内容 | 什么时候读 |
|---|---|---|
| **`AGENTS.md`（本文件）** | 项目目标 · 角色与边界 · 系统地图 · 变更影响面矩阵 · 完成定义 | **每次会话都读** |
| [`docs/agent/delivery.md`](./docs/agent/delivery.md) | 分支纪律 · 本地测试纪律 · 必须先做的事 · skill 路由 · PR 规范 | 要提交、开 PR、跑测试时 |
| [`docs/agent/architecture.md`](./docs/agent/architecture.md) | pi 内核版本 · pi-runtime 开发纪律 · 仓库结构 · 端口约定 | 动 vendor / pi-runtime / 部署配置时 |
| [`docs/agent/docs.md`](./docs/agent/docs.md) | 文档管理规范（去哪写、引用怎么处理、归档vs 删除） | 加删文档时 |
| [`docs/agent/environment.md`](./docs/agent/environment.md) | 本机环境（PATH、gh 位置、4 核限制） | 跑命令、排查环境问题时 |
| [`docs/design/Design_system.md`](./docs/design/Design_system.md) | **前端设计体系**：设计方向 · Design Tokens · 基础组件规范 · 文案 | **改 `apps/web` 任何 UI 前读** |

### 前端设计体系（改动 `apps/web` 前必读）

设计方向已定稿为**墨流 Ink Flow**（中性承载结构，品牌色只做点睛）。三条硬约束：

1. **令牌 SSOT 是 `apps/web/src/styles/design-tokens.css`**（三层：L1 原始 → L2 语义 → L3 组件）。
   组件**只允许消费 L2/L3，禁止直接引用 L1 色板**，禁止新增 hex / `rgba(` / `text-white` / `bg-[#`。
2. **每个 L2 变量必须在深色块与浅色块中同名成对**，且**文字色一律实色 hex**（禁止用 rgba 透明度当文字色
   —— 透明度文字的对比度随所在表面变化，单一令牌无法保证。旧 `--neo-text-muted` 就是因此只有 2.60:1）。
3. **主题是应用级关注点，不是画布页的模块副作用**。`data-theme` 必须由 `index.html` 的引导脚本设置，
   不得依赖任何懒加载路由的模块求值（历史缺陷：17 条路由里 16 条拿不到主题）。

一致性由 `apps/web/src/styles/design-token.test.ts` 守卫（成对性 / 对比度 / 引用完整性 / 阶梯单调），
**改令牌或组件样式后必须跑它**。⛔ 该测试故意不复用 `palette-parity.test.ts` 的 `luminance()`：
后者蓝通道系数用了 0.2992（应为 0.0722），实测偏差最大 3.58 且方向随含蓝量变化，会产出假绿。**修它时需同步复核其既有阈值。**

**参考表面（设置 / 偏好 / 弹层卡片面，2026-12-31）**：视觉基准 = `FontSizeSettingsPanel.vue`；
新 UI 先查 `apps/web/src/components/ui/` 原语（`AppCard` / `AppSwitch` / `AppSlider` / `AppPillButton` / `AppIconButton`），
形状 / 密度只消费 `--lnk-*` 形状令牌；禁止手写 `role="switch"` / `type="range"`、禁止新增圆角字面量
（守卫 `apps/web/src/styles/reference-surface.test.ts`）。规范见 `docs/design/Design_system.md` §3.10。

⚠️ **引用契约**：`分支纪律` / `文档管理规范` / `pi 内核版本` / `端口约定` 这几个章节名
被 ADR-0001 / 0008 / 0009 与 `charts/pi-lnk-runtime/README.md` 按名引用。
**改这些章节名必须同步改引用方**，否则静默断链。`pnpm verify-claims` 会校验这一点
（判据 2 扫的是**整个规范体系**，不只是本文件 —— 所以下沉到 `docs/agent/` 也算在位）。

### 移动端呈现（改动 `apps/web` 移动端分支前必读，2026-10-20 PR4 立规）

移动端画布页重构（方案 `docs/design/2026-10-19-mobile-canvas-ux-redesign.md`）落地后，
「移动端要不要改」这个判断必须有据可依，否则会在 PC 组件里长出补丁式媒体查询。四条规则：

1. **移动端编排只有一个所有者**：`components/mobile/` 下的壳层（`MobileCanvasShell`，PR5 落地）。
   页面级组件（`CanvasPage.vue` 等）**不再新增** `isMobileLayout` 条件分支；移动端形态差异
   收敛到壳边界。已有分支在 PR5 逐个搬迁，搬迁前改动要先问「这属于壳还是局部能力差异」。
2. **组件内允许的只有局部响应式差异**（走 `useAgentMobileLayout()`），且**禁止在 PC 组件里
   新增 767px media query 补丁**。现存三处是历史遗留（`DockStudioToolbar` 清位、
   `CanvasRefPickOverlay`、`AgentSideRail`），随各自下次改动上收。
3. **断点语义是二维的**：形态（`conversation / canvas-window / canvas-full`）× 能力集
   （`longPress / hover / finePointer / keyboardHint`）。手势分流消费「形态」，触控降级消费
   「能力集」。别把「视口窄」直接等同于「无 hover / 无键盘」——平板与折叠屏窗口会骗过单布尔判断。
4. **新增移动端专用呈现必须落 `components/mobile/` 或 `*Mobile*` 命名**，与 PC 组件对望；
   抽壳之前先确认它不是「壳的编排逻辑」（那种应该进壳，而不是新组件）。

配套判据：`CanvasPage.gestureWiring.test.ts`（手势单一出处）、`CanvasPage.mobileEntryWiring.test.ts`
（入口收敛）、`CanvasPage.mobileSelectionWiring.test.ts`（多选接线）三份静态契约把上述规则钉在代码里。

> ⚠️ **规则 3 状态注（2026-11-10，规范-实现漂移回填）**：上条「形态 × 能力集」是**设计目标，
> 不是已实现事实**。回真 master 代码核实：`apps/web/src/composables/useAgentMobileLayout.ts`
> 目前只按 `(max-width: 767px)` 返回单个 `isMobileLayout` 布尔，形态与能力集两个维度均**未拆分**；
> 能力集拆分被配对方案阻塞，裁决 `CONDITIONAL_DEFER`（依据与重启条件见
> `docs/design/2026-10-19-mobile-canvas-ux-redesign.md` §6.2 第 3 条、§6.5.1）。
> ⇒ 现阶段判断移动端形态以**单布尔现状**为实现依据，二维语义仅作设计方向，勿据此认为能力集
> 已可消费；拆分真正落地时必须同步回写本条并复核配套静态契约。本状态注零代码改动、
> 零行为变更，不改章节名、不删原文、不动冻结边界。

## 第一原则：吃满上游、不重复造轮子（最高优先级）

**任何新增判据 / 工具 / 数据字段 / 引擎，立项前必须先回答三条，缺一即驳回：**

1. **等价物检索**：上游内核（`@earendil-works/pi-agent-core`，版本见
   [`docs/agent/architecture.md`](./docs/agent/architecture.md)）与本项目既有代码
   （hook / 纯函数 / 数据面 / 定价 gate / 既有 model 列）中是否存在可复用等价物。
   判「不存在」必须 `grep -E` + 已知词反向对照取证，禁止凭印象。
2. **接线优先于新建**：存在等价物 ⇒ 只做**接线 / 重新锚定**；判据优先锚到**已存在的
   结构化数据面**（节点 id + `refOrder`、`SidebarAttachment.role`、`parentVersionId` 链、
   `generateVideo.duration` 入参 + `pricing.quote` 时点），**不为「让门可判定」新造
   无人写入的字段**。
3. **禁造数 / 禁自报**：不得把生成指令（`prompt`）、模型自报数字冒充判据证据
   （#815 教训；实证：`prompt` 是生成指令不是台词文本，2655 个媒体节点零 duration 字段、
   7 条 Material 零 authority metadata——2026-11-16 生产取证）。

**执行纪律**：**每份规格与实施计划必须显式携带本原则**（声明 + 逐项「等价物检索」结论表），
复审时对违反本条的方案一律驳回。实证案例：`docs/superpowers/specs/2026-11-15-d1-creative-asset-contract-design.md`
附录 D.7——`Shot` 加列 / `dialogueChars` 新字段 / prompt 派生台词 / D-1-DATA 造三字段
四个中间方案全部作废，三条 oracle 重锚既有锚点（零 migration 落地）。

## 项目目标

**打造以 `pi-agent-core` 为内核的 canvas agent，驱动画布的超创平台 lnk π。**

- 内核：`@earendil-works/pi-agent-core`（版本见 [`docs/agent/architecture.md`](./docs/agent/architecture.md)）
- 载体：画布（canvas）—— agent 的产出物是可交互的图，而非纯文本流
- 方向：视觉内容的生产与迭代（分镜 / 电商素材 / 角色与场景等），skills 资产在 `skills/`
- **交互契约**：画布**选中 = agent 的默认指代** —— 用户说「这个 / 这几个」时默认指当前选中对象；**指代 ≠ 授权**（写操作仍走确认门），**指代 ≠ 素材注入**（不自动进芯片，M3 D-A 保持）。规格见 [`docs/superpowers/specs/2026-10-06-selection-as-default-reference-design.md`](./docs/superpowers/specs/2026-10-06-selection-as-default-reference-design.md)（已拍板，实现待排期）

## 变更影响面矩阵

**改什么会静默坏掉。** 下表是踩过的坑，每一行都在生产或 PR 里付出过代价。

### 改服务端画布写 ⇒ 必须走治理合规通道（P1-C，机器守卫已上）

服务端**新建或修改任何写 `session.canvasData` 的代码**，必须走合规通道：
**op 语义 + 事务 + stagedActions 守卫**——优先复用 `apps/server/src/sessions/canvas-op-write.ts` 的
`transactGovernedCanvasOps`（事务内读最新 → `applyCanvasActions` → 事务内写回，
staged 在场 skip=退让 / conflict=409），或 persist 家族同款事务内 applier 模式。
**禁止事务外 read-modify-write 整份 canvasData**（丢更新窗口，红车事故同族形态）。
唯一例外：`session.create` 的种子/整份拷贝（duplicate/forkCanvas/stories 种子）。

**机器守卫**：`apps/server/src/sessions/canvas-write-governance.test.ts` 全目录扫描
所有写点签名（`canvasData: JSON.stringify(...)` / copy-through / 裸局部变量——历史
`canvas.service` 用 `data: { ...data, canvasData }` spread 逃过前两类签名，C2② 时补堵）
并对白名单逐文件核对数量；新增未登记写点 ⇒ CI 直接红，失败信息指路合规通道。
白名单条目各带合规理由，**改白名单 = 审计动作**，PR 必须给出依据。
⭐ 整份 PUT 的 canvasData 写入已于 2026-11-03 关闭（C2②）：两个 PUT 端点带 canvasData
⇒ 整包忽略 + `canvas_put_rejected` 打点，画布唯一合法落库通道 = `PATCH /sessions/:id/canvas`。
规格：[`docs/superpowers/specs/2026-11-02-p1c-write-path-governance-design.md`](./docs/superpowers/specs/2026-11-02-p1c-write-path-governance-design.md)。

### 改提示词规则 ⇒ 同步 6 处，漏一处就静默

| # | 位置 | 漏掉的后果 |
|---|---|---|
| 1 | `prompt-registry/rules/<id>.md` | 规则不存在 |
| 2 | `prompt-registry/MANIFEST.yaml`（`contentHash` = `sha256(body.trimEnd())` 前 12 位；`version` 两处一致） | 完整性校验失败 |
| 3 | `prompt-registry.loader.ts` 的 `COMPOSED_IDS` | 不参与组合 |
| 4 | `prompt-registry.loader.ts` 的 `FALLBACK_BY_ID` 映射（仅此一处定义） | 降级路径与实际规则不一致 |
| 5 | 🔴 `prompt-registry.fallback.ts` 的**内嵌规则常量**（`CORE_RULES_PREFIX` / `MEMORY_SCOPE_RULES` / `WRITE_TOOLS_RULES` / `GEN_TOOLS_RULES` / `CANVAS_VIEW_POLICY` / `CANVAS_DAILY_OPS` …） | registry 加载失败时走降级路径（`renderStaticFallback`），**提示词与磁盘规则不一致，且无任何报错** |
| 6 | 🟡 `pi-prompt-assembler.service.test.ts` 的 `EXPECTED` 硬编码串 | 测试假绿 |

**同步判据**：`prompt-registry.loader.ts` 的 `renderStatic()`（读磁盘）== 内嵌 fallback 常量按 `FALLBACK_BY_ID` 组合的结果，**逐字符相等**。
**已机检**：由 `pnpm prompt-lint` 执行（独立流水线 `prompt-lint.yml`）——
`prompt-registry.loader.ts` 的 **L7** 校验逐条比对「磁盘 body == 内嵌常量」，不一致即 exit 1。
变异实测：把 `prompt-registry.fallback.ts` 里一个字改掉（`focus_nodes`→`focus_node`）⇒ 报
「canvas_daily_ops.md 的 body 与常量不一致」+ 退出码 1。**所以第 5 处不是"靠自觉"，别再当它没人管。**

⚠️ **降级路径的函数与常量是两回事，别只改一半**：
`renderStaticFallback()` **定义在 `prompt-registry.loader.ts:255`**（不是 assembler），
它**组合的是 `prompt-registry.fallback.ts` 里的内嵌常量**；
`pi-prompt-assembler.service.ts:136` 在 `snapshot.degraded` 时才调它（`agent.controller.ts:267` 同）。
⇒ 改规则正文要同时改**磁盘 .md** 和**内嵌常量**；只改一边 ⇒ 降级路径与正常路径给出不同提示词。

🔴 **本节曾被一个错误的"符号已不存在"结论带偏过一次（2026-10-06 当天修正）**：
当时的取证写法是 `git show $R:apps/…/loader.ts | grep -c <符号>`，返回 0，于是把第 5 处判成"失效指针"并写进了本文件。

**真因不是 grep，是 zsh 的参数修饰符**（已复现 33/33 次，可稳定重现）：

```zsh
R=c69d3fa4
echo $R:apps     # → /Users/…/c69d3fa4pps   ← `:a` 被当成「绝对路径」修饰符，apps 的 a 被吃掉
echo ${R}:apps   # → c69d3fa4:apps        ✅ 正确
```

⇒ git 收到的是一个不存在的路径 → `fatal: ambiguous argument …` → **stderr 被 `2>/dev/null` 吞掉** →
stdout 为空 → `grep -c` 输出 0 ⇒ 看起来"符号不存在"，实际是**命令拼错了**。
**正确写法：`git show ${REV}:<path>`（变量必须加花括号）。**

⇒ 该符号（`renderStaticFallback`）从 #114 起**从未消失**，用 pickaxe 可验：
`git log -S "renderStaticFallback" -- …/prompt-registry.loader.ts` 只有一条（引入）记录。

**留给自己的三条判据**：
1. 判「不存在」时，**先看命令有没有报 fatal**（别用 `2>/dev/null` 吞掉），再落盘复核一次；
2. **凡写进规范的工具故障断言，必须同处给出可复现命令**（由 `verify-claims` 判据 6 守）；
3. zsh 里**变量紧跟冒号**一律加花括号（`${R}:…`）—— 这是本仓最容易复发的静默失败形态。
⚠️ `FALLBACK_BY_ID` 只在 loader 定义（`:112`），`prompt-registry.fallback.ts` 里没有同名符号 ——
它靠**内容逐字相等**被约束，不是靠常量名对齐。
⚠️ 搜索时**别让命令错误伪装成"查不到"**：`2>/dev/null` 会把 `fatal:` 一起吞掉，
于是一个拼错的路径和一个真实缺失长得一模一样。历史教训见上面第 5 处的红框。
大范围扫描（如全仓 python 遍历）会超时（exit 137），此时缩小范围或用 `git grep -n -- <符号> -- <目录>`。

改完跑 `pnpm prompt:lint`（独立成 `prompt-lint.yml` 流水线，`ci.yml` 不覆盖它）。

⚠️ **L6 预算上限 3200 字符**：最紧组合 `core+writeTools+genTools+todoTools` 实测 **3132** ⇒ **余量 68 字符**
（2026-10-15 实测修正：本行旧的 3197/余 3 是 #329 时记的数，#394 与规则 4 v1.6.0 两次收紧后从未回同步。权威值见 `prompt-registry/PROMPT_SPEC.md` §5 budget-table，由 `scripts/gen-prompt-spec-map.ts` 机器生成、`--check` CI 守卫；本行手工同步，以 PROMPT_SPEC.md 为准，别按本行数字排期）。
`pnpm prompt:lint` 会打印实测值并对超预警线（2720 = 85%）给 warning。加规则前先跑它看余量，别按旧数字排期。

### 改工具分层 ⇒ 必答「哪个资产点名了它」

**新增工具默认进延迟集前，必须回答：`prompt-registry` 规则或 `skills/*.md` 里，哪个资产按名字点名了它？**
答不上来按「未点名」处理 ⇒ 必须常驻。

机理：`drive/tools.ts:686` 只把 `activeToolNames` 传给 `prepareToolCall`，
未激活的工具吃 vendor 硬编码的 `Tool X is unavailable`，**没有恢复路径**。

生产证据（PR #100）：40 次工具调用全落常驻集，`tool_search_activated_total` 为 0
⇒ 官方 Dynamic Tool Loading 触发率至今为 0。

⚠️ 已因此回归常驻：`arrange_nodes` / `set_node_generation_params` / `save_memory` / `focus_node` / `remove_edges`。
**`focus_node`（单数）≠ `focus_nodes`（复数）** —— 只差一个字母，极易踩错；
⚠️ **2026-10-06 起两者都常驻**（#216）：`canvas_daily_ops` 第 19 条点名的是**复数版**，
此前按「未被 skill 点名」把它留在延迟集 —— **判据漏了 prompt 规则这一侧**。

新增或变更工具须在 `services/pi-runtime/src/tools/tiering.test.ts` 显式声明归属。
完整四列登记（47 工具 × 点名资产 × 归属 × 触发话术）与可重跑扫描命令见
[`docs/agent/tool-capability-catalog.md`](./docs/agent/tool-capability-catalog.md)。

#### ⛔ 下沉常驻集的前置条件（2026-10-06 拍板）

`tool_search` 触发率至今为 0 ⇒ **现在下沉任何工具 = 功能直接不可达**
（尤其 `run_*`：用户点了确认却出不了图，是严重回归）。**顺序不能反**：

1. 在 skill 里补「工具不在你的列表里 ⇒ 先 `tool_search` 关键词」的线索；
2. 生产验证 `pi_runtime_tool_search_calls_total{outcome="hit"}` **首条出现**；
3. 才批量下沉（常驻 36→≤28 的目标记在 `tool-framework-roadmap.html` §4 P1）。

⚠️ 数据现状：常驻集里**零下发点名的只有 2 个**（`run_text_generation` / `run_prompt_generation`，
属 `tiering.ts` 的有意豁免）⇒ **只靠下沉到不了 28**，必须先减点名或把 skill 点名降级为中风险。

#### `skills/*.md` 的归属：段落级（2026-10-06 拍板）

| 层 | 归谁 | 约束 |
|---|---|---|
| 正文（垂类流程 / 步骤 / 话术） | **R1**（提示词工程线） | — |
| 尾部固定小节 `## 工具可用性`（「工具不在列表里先 `tool_search`」线索） | **R5**（工具框架线） | R1 改正文时**保留该小节**；R5 只追加/更新该小节 |

同文件不同段落 ⇒ git 冲突面小。⚠️ 改 `skills/**` 同样要手工 dispatch `runtime-deploy`（tag = master 短 SHA）。

### 改 vendor 消费 ⇒ 认清层次边界

`pi.on` / `pi.registerTool` / `registerCommand` / `ui.*` **全属 `pi-coding-agent`**
（交互式终端宿主，本项目**未依赖**）。`interface ExtensionAPI` 唯一实现在
`vendor/earendil-works/pi/packages/coding-agent/src/core/extensions/types.ts`
（原先此处只写了包内简路径「coding-agent / src / core / extensions / types.ts」—— 那种写法在仓库根定位不到，
2026-10-06 由新增的判据 7 抓出并改为上面的完整路径）。

⇒ `docs/extensions.md` 是扩展面**全景**，**不是 agent-core 能力清单**。
我们的事件源本来就是 vendor 的 `harness.events.on`（`session-manager.ts` 的 `attachEvents`）。

`vendor/` 目录**禁止业务 patch**（只允许记录版本与来源），否则 upmerge 时无法与上游对齐。

**升版前必跑 `pnpm verify-tool-contract`**（已接进 `ci.yml` 的 `Verify spec figures`）。
上游是 0.x、**没有 semver 兜底**，而 4 个 hook（`before_tool` / `after_tool` /
`transform_context` / `before_payload`）是靠**运行时读字段**消费的：上游把
`event.toolName` 之类的字段改名或删掉，消费方不会报错，只会静默 fail-soft
（功能悄悄没了，指标也看不出来）。该脚本比对 vendored HookMap 与我们实际依赖的
字段集合，漂移即 exit 1。自由形态字段（`details` / `args` / `payload`）的形态守卫
在 `services/pi-runtime/src/hook-contract.ts`——**不要用 `as` 强转后直接取属性**，
`{ ...payload }` 在 payload 为 null / 字符串时会静默产出残缺对象。

## 系统地图

改之前先知道东西在哪、改哪层会走哪条流水线。**这一节的所有事实都经实测核实，改动时先复核。**

### 请求链路

```
浏览器 → nginx(:8888) → Nest apps/server(:5100) → pi-runtime(K3s NodePort 30100，外网不可达)
        → vendor pi(services/pi-runtime) → 上游模型
```

- `AGNES_MODEL_ID` 线上是**空串**（`??` 不兜底）⇒ LLM 实际靠 BYOK 注入
- 生产库是 **SQLite**；`/opt/lnkpi/.env` 是维护态止血开关（改 `PI_RUNTIME_MODE` + `compose up -d --force-recreate api`）
- **画布 SSOT 在前端**（`saveCanvas` 整份覆盖）；`add_node` 有**两份 applier 必须同步**
- 前端**无 CSP**（`nginx.conf` 无该头）⇒ iframe sandbox 配错没有第二道防线

### 流水线触发面（改哪层走哪条）

| workflow | 触发条件 | 覆盖 |
|---|---|---|
| `ci.yml` | `push`(master) 走 paths-ignore；**`pull_request` 无任何 paths 过滤** | 全仓构建 + 测试 |
| `deploy.yml` | `push`(master) + paths 白名单：server / web / packages / deploy / prompt-registry / package.json / pnpm-lock / pnpm-workspace / .dockerignore / 自身 | api + web |
| `runtime-deploy.yml` | **纯 `workflow_dispatch`，无 push 触发** | pi-runtime |
| `prompt-lint.yml` | paths 触发：`prompt-registry/**`、`prompt-registry.*`、`prompt-lint.ts` | 提示词门禁 |
| `observability-watchdog.yml` | **`schedule`（每 30 分钟）+ `workflow_dispatch`，无 push 触发** | 观测巡检断言（须 SSH 进 CVM 跑，Prometheus 只在 NodePort 内网可达） |
| `disk-watchdog.yml` | **`schedule`（每 30 分钟）+ `workflow_dispatch`，无 push 触发** | 磁盘水位巡检断言（SSH 进 CVM 跑 `deploy/disk-watchdog.sh`，失败即 CI 红） |
| `eval-regression.yml` | **纯 `workflow_dispatch`，无 push / 无 schedule** | L1 行为回归按需门禁（部署形态 runtime + 真实模型；退出码 1 卡闸 / 2 环境告警；L0 契约层在 `ci.yml` 硬卡） |

⚠️ **最容易踩的静默失败**：改 `services/pi-runtime/**`、`skills/**`、`vendor/**` 后 push 到 master，
`runtime-deploy.yml` **不会自动跑** —— CI 全绿但线上没有任何变化。
这三类改动合并后必须手工发一次，且 **tag = master 的 commit 短 SHA**（非语义版号）。

### 测试纪律：本地跳全量，以 CI 为准

**本节只是指针，细则与 SSOT 在 [`docs/agent/delivery.md`](./docs/agent/delivery.md) 的「本地测试纪律」**
——改动请改那里，不要在这里维护第二份（两份必然漂移）。

三条最常踩的：

1. **全量是 CI 的活，本机不跑**。已核实：根 `test` = `pnpm -r --if-present test`，workspace 含 `apps/*`，
   `apps/web` 的 `test` = `vitest run` ⇒ `ci.yml` 的 `pnpm test` **已含 web 全量**，本地再跑是重复劳动。
2. **本机超时 ≠ 测试失败**。4 核 + 多窗口下 web vitest 极慢（单文件 39s 未结束、4 文件 8 分钟），
   这是环境天花板不是代码问题，**不得据此判定回归**。要判回归跑定向用例或看 CI。
3. **本地绿 ≠ CI 绿**：本地读工作区文件、CI 读提交内容 ⇒ **push 前 `git status --short` 必须为空**。

## 你的角色与边界

**关于「身份」的一句说明**：本文件不定义人格（沟通语气、主动性偏好）——那属于宿主层配置，
换模型/换宿主即失效且无法验证。这里只定义**你能做什么、什么必须先问人**，因为这部分与仓库强绑定。

### 必须先问人的红线

以下操作**一律先向人确认**，不要自行执行：

1. 动 `apps/server/prisma/schema.prisma` 或任何数据迁移
2. 动积分 / 扣分 / 退款逻辑
3. 改 `prompt-registry` 预算（L6 上限与当前余量见「变更影响面矩阵」）
4. 任何生产止血操作：改 `PI_RUNTIME_MODE`、改 helm values、重发镜像 tag
5. 向 master 直接提交

### 可自主决定的范围

以下可以自己决定，不必打断人：单文件改动、加测试、写文档、跑只读命令、
修 typo、改注释与格式化。前提是改动不触及上面的红线，且落在 DoD 的自检范围内。

### 越界信号

**「我不确定这条规则是否适用」⇒ 停下问，不要猜。**

这一条是本节最重要的。以下情形都适用它：
- 引用文档里的事实性数字前**先实测**（本文档不写会漂移的计数）
- 改动跨越了本文档没覆盖的层
- 需要绕过某条规则才能往下做

猜错的代价远高于问一句的代价。核实成本也就一条命令。
