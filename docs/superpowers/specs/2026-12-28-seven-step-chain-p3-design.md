# 剧情七步链路 P3 规格：篇幅参数分支 · 生产接线与全链路探针 · 入口硬分流

> 状态：草案（待评审） · 日期：2026-12-28 · 前置：P0（#1170）/ P1（#1172）/ P2（#1173）均已合并 master
> 上位规格：`docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`（§3 / §5.1 / §5.2 / §5.3 / §7.2 AC-9 / §12 P3 行）
> 实施计划：`docs/superpowers/plans/2026-12-28-seven-step-chain-p3.md`

## 1. 目标与范围

P3 是七步链路线图的**最后一个包**，目标三条：

| 包 | 交付 | 对应上位规格 |
|---|---|---|
| **P3-A 篇幅参数分支** | `drama_long` 不再是死分支：篇幅参数（集数 / 单集时长 / 结构）成为**计划内、被摘要覆盖**的字段 | §12 P3 行 / §3「长片仅调整篇幅参数」 |
| **P3-B 生产接线与全链路探针** | 阶段产物在**生产**上可被发现与推进（不再依赖进程内 directive）；一条能在生产跑通 **S1→S5** 的取证链路（S6/S7 因缺生产阶段执行器不可达，见 §7 待裁决 7） | §12 P3 行 / AC-9「剧情类请求可走完 S1–S7」 |
| **P3-C 入口硬分流** | 商业 / 纯生成请求**不建链、不产生 `CreationChain` 行**；链内 format / 篇幅参数不可中途切换 | §5.1 / §7.2 AC-9 |

⚠️ **P3 闭环 P2 遗留的 I-6 之 S2–S5 部分**：`setStageDirective` 零生产调用方 ⇒ P0–P2 的所有护栏此前**仅单测层可达**；
P3-M3 用**画布发现**路线让 **S2 / S3 / S4 / S5** 在生产上可被发现与推进（这四个阶段是**可发现阶段**）；
**S6 / S7 仍是 `not_discoverable` ⇒ 生产上恒判死 `missing_stage_directive`**（无阶段执行器）⇒
**「S1→S7 全链路」在当前代码下不可达**，M4 的取证上限 = **S1→S5**（见 §7 待裁决 7）。

## 2. 现状取证（2026-12-28 逐条回代码核实，非凭印象）

| # | 事实 | 证据 |
|---|---|---|
| F1 | `compilePlan(format)` 对 `drama_short` / `drama_long` 产出**完全相同的阶段契约**，只有 `format` 字段不同 ⇒ **`drama_long` 是死分支** | `apps/server/src/agent/creation-chain.service.ts:162-178` |
| F2 | `ChainPlan` 只有 `{format, stages, gates}`，**无篇幅参数**；`validateChainPlan` 不校验格式以外的篇幅 | `packages/shared/src/creationChain.ts:25-28, 77-119` |
| F3 | 建链入口**生产可达**：`GET /api/creation-chains/:sessionId?create=true` 在事务内建链 + 7 阶段行；`format` **硬编码 `'drama_short'`** | `apps/server/src/agent/creation-chain.controller.ts:38-70` |
| F4 | UI 的「启动剧情七步链路」按钮在**所有 PC 画布**无条件渲染（只受 `!canvasChromeHidden && !isMobileLayout` 门控）⇒ **商业画布也会建链** ⇒ 违 AC-9 | `apps/web/src/pages/CanvasPage.vue:6409-6418`、`CreationChainStrip.vue:117-128, 218-219` |
| F5 | 建链后**没有阶段执行器**：`setStageDirective` 全仓零非测试调用方 ⇒ 第一 tick 即 `missing_stage_directive` ⇒ **用户点了就坏**（链进 `needs_repair`） | `apps/server/src/agent/creation-chain.service.ts`（`stageDirectives` 仅测试注入） |
| F6 | `CreationChain.storyId` 列存在但建链时**从不写入**；服务端另有 `story.findFirst({ sessionId })` 兜底 | `creation-chain.controller.ts:55-63` / `creation-chain.service.ts:210-211` |
| F7 | `Story.episodeCount`（Int, default 1）**服务端零消费方**（仅 web 展示 + `stories.service.create` 写入） | `apps/server/src/stories/stories.service.ts:41` |
| F8 | 篇幅参数的真值在**散文**里：`skills/drama-script-writing/SKILL.md`——短剧单集 60–90 秒 / 150–220 字 / 一卡 8–12 集 / 二卡 26–30 集；长剧集三幕 25%/50%/25%、全剧 ≥9 个可视化 beat；S3/S4 的节点命名约定 `EPnn 梗概 · <剧名>` / `EPnn 剧本 · <剧名>` | `skills/drama-script-writing/SKILL.md:44-69, 88-101` |
| F9 | pi-runtime 镜像**不含** `packages/`（独立性被 `independence.test.ts` 焊死）⇒ runtime 重发只为送 `skills/**` | `.github/workflows/runtime-deploy.yml:179-186`、`services/pi-runtime/src/independence.test.ts` |

## 3. 设计决策

### D1 篇幅参数：**skill 散文是 SSOT，shared 常量是机读镜像，门禁钉死防漂移

- `packages/shared/src/creationChain.ts` 新增：
  ```ts
  export interface ChainLengthProfile {
    /** 单集时长目标区间（秒）；长片侧不约束单集时长 ⇒ 缺省 */
    episodeDurationSec?: { min: number; max: number }
    /** 单集字数目标区间（中文字）；短剧侧约束 */
    episodeChars?: { min: number; max: number }
    /** 三幕占比（长片侧）；缺省 = 不约束 */
    actRatios?: readonly number[]
    /** 全剧最少可视化 beat（长片侧） */
    minVisualBeats?: number
  }
  export const CHAIN_LENGTH_PROFILES: Record<ChainFormat, ChainLengthProfile>
  ```
  数值逐字取自 F8 的 skill 散文（短剧 60–90 / 150–220；长片 0.25,0.5,0.25 / 9）。
- **漂移防线**：新增门禁 `scripts/verify-drama-length-profile-contract.ts`，断言
  ① shared 常量与 skill 散文里的**同一批数字**一致（用 markdown 容错正则，正反双向断言：skill 缺数字 ⇒ 红；shared 数字被改 ⇒ 红）；
  ② `commercial-video-planning` 零改动（沿用既有门禁口径）。
- ⛔ **禁造数**：不得引入 skill 里没有的数字；不得让模型自报集数/时长当判据。

### D2 篇幅参数进计划 ⇒ 被摘要覆盖 ⇒ 链内不可切换（AC-9 后半句）

- `ChainPlan` 增字段 `length: ChainLengthProfile`；`compilePlan(format)` 按 D1 填入；`validateChainPlan` 校验 `length` 必须是 `CHAIN_LENGTH_PROFILES[format]` 的**等价物**（逐字段相等，不接受自造区间）。
- ⚠️ **摘要覆盖必须显式补齐**（2026-12-28 回代码核实）：`chainPlanDigest` 当前只归一化
  `{format, stages, gates}` 三个字段 ⇒ **不加 `length` 就是假判据**；且 `tick()` 用**库里的 `planJson`**
  重算摘要、与库内 `planDigest` 恒等 ⇒ 摘要检查实际只能检出「库被篡改」。
  ⇒ 链内不可切换的**真正防线**是三层：①`?format=` 对已有链被忽略（AC-2b）；②摘要覆盖 `length`（AC-2a）；
  ③库内计划被篡改 ⇒ `plan_digest_mismatch`（AC-2c）。
- ⚠️ 兼容性：`validateChainPlan` 对**缺 `length`** 的旧计划保持放行（不破坏已落库的 planJson），但服务端**以落库的 `planJson` 为准**（见 D5）。

- ⭐⭐ **D2b 篇幅参数的类型面真相**（2026-12-28 复核发现 ⇒ 已实现，AC-13）：
  兼容旧链与「类型面强制」是**一对矛盾**，必须显式拆开，否则只能二选一（要么类型谎报、要么新链可能缺 `length`）：

  | 面 | 做法 | 理由 |
  |---|---|---|
  | **类型声明** | `ChainPlan.length?: ChainLengthProfile`（**可选**） | 既有链落库 `planJson` 里**确实没有** `length` ⇒ 写成必填就是**类型谎报** ⇒ 将来消费方写 `plan.length.episodeDurationSec.min` 会在旧链上拿到 `undefined` 而 TS 不拦 ⇒ 运行时崩 |
  | **新链构造** | `compileChainPlan(format): ChainPlan & { length: ChainLengthProfile }` | 生产侧唯一构造器 ⇒ 新编译出的计划在类型面**必须**带 `length`（收窄不丢） |
  | **服务端构造** | `CreationChainService.compilePlan` 同样返回收窄类型 | 同上；⚠️ 必须 `return plan`（编译结果）而非 `v.plan`（`validateChainPlan` 的返回类型是 `ChainPlan` ⇒ 会把收窄丢掉；`validateChainPlan` **只读不改**，两者是同一对象） |
  | **读取** | `resolveChainLength(plan): ChainLengthProfile` = **唯一安全读入口** | 有 `length` ⇒ 原样返回；**无** `length`（旧链）⇒ 回落到 `CHAIN_LENGTH_PROFILES[plan.format]`（同 format 的 skill 散文 SSOT ⇒ 旧链也能拿到正确约束；**禁造数**：不新造常量、不硬编码单一值）；`format` 非法 ⇒ **抛错**（不返回 `undefined`、不瞎猜默认） |
  | **写入** | ⛔ **绝不**把回落值写回 `plan`；⛔ `validateChainPlan` **不得**补齐 `length` | 回落值一旦落进计划 ⇒ 摘要变化 ⇒ **既有链全部变 `needs_repair`** ⇒ 回落只允许发生在**读取侧** |
  | **摘要** | `chainPlanDigest` 归一化含 `length`（可选值）⇒ `JSON.stringify` **省略 `undefined`** | 旧链归一化串与旧版（`{format, stages, gates}`）**逐字节一致** ⇒ 不误判 `plan_digest_mismatch` |

  ⛔ **消费方不得直接读 `plan.length`** ⇒ 一律走 `resolveChainLength`。
  ⭐ **类型层负向判据**：`@ts-expect-error` 挂在 `tsc --noEmit` 上（⛔ **vitest 只转译、不做类型检查** ⇒ 挂在 vitest 上是假判据；CI 里 `packages/shared build` 会跑 tsc ⇒ 判据在 CI 咬得住）。
  **咬住的方向**：有人把 `ChainPlan.length` 改回必填 ⇒ `@ts-expect-error` 变未使用 ⇒ `tsc` 报 **TS2578** ⇒ CI 红（变异点 M-I 实测：退出码 2 + `TS2578`）。


### D3 入口硬分流的机器判据 = **「该 session 归属某个 Story 项目」**

- 依据上位规格 §5.1「剧情类 = `drama-*` 既有路由描述与 `StoriesPage` 项目入口」⇒ **StoriesPage 项目入口 = `Story` 行**（`stories.service.create` 同时建 Session + Story 并以 `Story.sessionId` 关联）。
- 建链时：查 `story.findFirst({ sessionId })` ⇒ **查不到 ⇒ 拒绝建链**（`400`，且**不产生任何 `CreationChain` 行**）⇒ 商业 / 纯生成画布拿不到链。
- 同时把 `storyId` **写入** `CreationChain.storyId`（消掉 F6 的空字段；该列已存在 ⇒ **零迁移**）。
- UI 同步门控：无 Story 项目时不渲染「启动剧情七步链路」按钮（服务端仍是最终防线，UI 只是不给出无效入口）。
- ⚠️ 判据是**结构性归属**，不是关键词猜测（不引入题材分类器、不让模型判断「这是不是剧情」）。

### D4 建链请求接受 `format`（闭集，默认 `drama_short`）；零迁移

- `GET /api/creation-chains/:sessionId?create=true&format=drama_long` ⇒ 服务端校验闭集 ⇒ 非法值 400。
- `CreationChain.format` 列已存在（F3）⇒ 零迁移。
- UI 在启动入口提供「短剧 / 长剧集」二选一（默认短剧）。

### D14 ⭐ 生产取证推翻「按 `梗概`/`剧本` 字面量匹配」的发现规则（2026-12-28 生产 sqlite 全量扫描）

> 取证：生产库 `/app/apps/server/data/lnkpi.db`，扫全部 **798** 个画布的 `canvasData`，解析节点 `data.title` / `data.prompt` / `edges`。

| # | 事实 | 证据 |
|---|---|---|
| F14 | **S2 约定成立**：真实节点标题 = `全剧大纲 · 《无声反击》` ⇒ 前缀 `全剧大纲 · ` 可用 | 34 个画布含「全剧大纲」；抽样节点 `{id:"text-1793160387484-17", type:"text", title:"全剧大纲 · 《无声反击》", prompt:"全剧大纲 · 《无声反击》", dataKeys:[title,manifestKey,prompt,status,textModel,content]}` |
| F15 | ⭐ **`title` 与 `prompt` 在新建节点上完全相同** ⇒ 双字段容错口径正确 | 同上；`dataKeys` 顺序与 `addNodesBatch` 的 `nodeData` 构造逐字段对应 |
| F16 | ⭐⭐ **生产真实分集标题是 `EP01 归来 · 声纹追凶`（集标题在中间），不是 skill 约定的 `EP01 梗概 · <剧名>`** ⇒ **按 `梗概`/`剧本` 字面量匹配会命中 0 个节点（静默失效）** | 52 个画布有 `EPnn` 节点：其中 **29 个是旧形态（标题含集标题、无 `梗概`/`剧本` 字面量）**，仅 **3 个**命中 `梗概\|剧本` 字面量（且形态各异：`EP01 第一笔的代价`、`EP01 屋檐下一把伞 · 伞下老友（定稿剧本）`、`EP01 最后一盏暖灯 · 剧本`） |
| F17 | **旧形态画布只有一层分集节点**（8 节点 / 7 连线：大纲 → EP01..EP06）⇒ **结构上也分不出 S3/S4** | `cmvqnj64q0009nx01feemo0uj`：`原创定位·声纹追凶 → 全剧大纲·声纹追凶 → EP01..EP06` |
| F18 | 11 个画布**有两层分集**（EP→EP 连线）⇒ 新约定下的 S3→S4 两层结构在生产里**存在** | `canvasesWithTwoEpisodeTiers=11` |
| F19 | **S5 镜头表节点标题不固定**（`分镜脚本完整版本` / `manifestKey:"storyboard_script"`）⇒ S5 **必须走数据驱动**发现（`data.storyboard`），标题匹配无效 | 生产**零个**节点带 `data.storyboard`（P1 今天才上线该写入路径）；7 个画布含 "storyboard" 字符串均来自 skill 链描述或 `manifestKey` |

**D14 结论（改写 D5 的 S3/S4 发现规则）**：
- ⛔ **不得**用 `EP(\d{2}) 梗概 · ` / `EP(\d{2}) 剧本 · ` 这种**字面量**规则做 S3/S4 的判据 ——
  它在生产上命中 **0 个节点**（F16）⇒ 会伪装成「画布上还没产物」，实为**规则写错** ⇒ 典型假绿。
- ✅ **权威规则 = skill 当前约定**（P0 随 skill 更新今天上线，runtime 刚补发 ⇒ **新产出**遵守）：
  `EP(\d{2}) 梗概 · ` / `EP(\d{2}) 剧本 · `。
- ✅ **必须同时具备「旧形态诊断」**：发现到 `EP(\d{2}) <集标题> · <剧名>` 这类**旧形态**节点时，
  **不要**静默当成 S3 或 S4（分不出 ⇒ 误分类比找不到更糟：会把「剧本」当「梗概」⇒ S4 冻结锚到梗概节点），
  而应给出**可执行**的失败原因（如 `stage_artifact_legacy_ep_title`），
  提示「按当前 skill 约定重新产出各集节点」。
- ⚠️ F17 说明旧形态画布**结构上也分不出两层** ⇒ 不能靠 edges 兜底分类 S3/S4。
  ⇒ 因此「两层判定」只能在**新约定成立时**用（F18 的 11 个画布）。
- ⚠️ F19 ⇒ S5 一律走 `data.storyboard`（数据驱动），**绝不**按标题。

### D5 阶段产物**画布发现**（生产接线的核心）：从「进程内 directive」到「画布真实节点」

**问题**：F5 —— 生产里没有 directive，链建起来即坏。

**解法（最小且不推翻 P0–P2）**：给 `CreationChainService` 增加一个**画布发现器**，在**没有进程内 directive** 时按**阶段产物锚点的既有命名约定**从画布回读该阶段的真实产物，合成等价的 directive：

| 阶段 | 画布发现规则（源自 F8 的 skill 节点命名约定） | 产物 |
|---|---|---|
| S1 | Story 项目行（`Story` 表的既有行） | 立项 |
| S2 | 节点标题 `全剧大纲 · <剧名>` | 1 个 |
| S3 | 节点标题 `EPnn 梗概 · <剧名>`（`nn` 两位集号） | N 个（一集一节点） |
| S4 | 节点标题 `EPnn 剧本 · <剧名>` | N 个 |
| S5 | 镜头表节点（其 `data.storyboard` 落机检输入） | 1 个 |
| S6 | 由 S5 确定性编译产出（不需发现） | 1 个 |
| S7 | 说明单 + 审片报告（由 S6 计划 + 执行器产出） | ≥2 个 |

- 发现到的产物 ⇒ 服务端**只核验、不代写**（画布 SSOT 已在画布上 ⇒ 不重复写）；阶段事实（`artifactNodeId(s)` + `artifactHash`）从**画布真实正文**算（沿用 P1/P2 既有口径）。
- 既有进程内 directive 路径**保留**（测试与未来「服务端代写」模式都还能用）⇒ P0–P2 的 101 个测试**不需要重写**。
- ⛔ **不引入「生产后门」**：不新增任何「仅探针可用」的注入口令；发现器走的是与生产完全相同的代码路径。

**为什么不做「服务端派发 agent turn」**：那需要把 skill 调起、轮次驱动、产物回收整套接进链路（远超 P3 最小面）；**用户驱动的真实对话里 skill 本来就在写画布**，链路的职责是**核验并推进**，不是代写。

### D5b 发现路径的落地形态（M3 已实现 ⇒ 回填，2026-12-28）

| 条款 | 内容 | 为什么 |
|---|---|---|
| **只读快照走治理通道** | 发现路径复用 `transactGovernedCanvasOps`，`build` 回调取快照后**返回 `null`** ⇒ outcome = `skipped_no_ops` ⇒ `session.canvasData` **完全不写** | ⛔ 不新造绕过治理通道的画布读取函数（改服务端画布面 ⇒ 必须走合规通道）；且「零画布写」是**通道语义保证**（`build` 返回 null ⇒ 直接 return，不进 `applyCanvasActions`） |
| **发现结果三态** | `discovered` / `not_discoverable`（S1·S6·S7）/ `not_found` | 必须区分「**不需发现**」与「**发现不到**」⇒ 否则 S6/S7 会被误报成「画布上没产物」 |
| **S4 冻结投影逐字一致** | 发现路径的 S4 与写路径**同位置、同判定、同错误类型**地调 `ScriptFreezeProjectionService.projectOnTextWrite`；失败 ⇒ `ChainFreezeProjectionError` ⇒ reason 精确 `script_freeze_projection_failed` | 写路径既定不变量：「**S4 标 done ⇒ `Story.contentHash` 非 null**」。发现路径不投影 ⇒ 链说「已冻结」而 `Story` 实际未锁 ⇒ **硬门语义失效**；且投影内部 `if (story.lockedVersion !== null) return false`（只投影一次）⇒ 不投影会把冻结时点漂移到「用户事后改稿时」。⚠️ 投影与阶段事实 upsert **同事务** ⇒ 失败一起回滚 ⇒ 零半成品 |
| **快照不可用的 reason 要可区分** | 治理通道退让（`skipped_staged`，**可恢复**：staged 应用后即可发现）/ 会话不存在 ⇒ `canvas_snapshot_unavailable`；「画布上确实没有产物」仍用 `missing_stage_directive` | 「staged 退让」不是「没产物」⇒ 混报会让用户以为画布缺东西 |
| **旧形态判定只在 S3/S4 生效** | `legacyEpisodeTitles` 仅在 S3/S4 判定 ⇒ S2 不被旧形态分集节点误卡 | 旧形态画布的大纲节点是**合规**的 S2 产物 |
| **`artifactHash` 口径逐字一致** | 单节点 = `computeArtifactHash(content)`；多节点 = `computeArtifactHash(JSON.stringify(按 nodeId 排序的 [nodeId, content]))`（与写路径**同一函数**） | 否则 S3/S4 多节点阶段的 hash 与写路径不一致 ⇒ `anchorViolation` 误判 |
| **发现不是重跑** | 发现路径**不**推进 `autoRerunCount` | 发现 ≠ 自动重跑 ⇒ 不得消耗有界重跑预算 |

⚠️ **已知差异（如实登记，不假装一致）**：发现路径是「**读快照**（事务 A）→ **写阶段事实**（事务 B）」，写路径是「读+写**同事务**」⇒ 两者之间存在一个窗口，期间画布被并发改动会让记录的 hash 陈旧。
当前**无功能影响**（`anchorViolation` 只校验锚点与 hash 的**存在性**，不比对 hash 与当前正文；用户事后改稿同样不被通知 —— 属既有设计局限，非 M3 引入）。
⇒ **不为消除此窗口而重构事务边界**（成本高、收益为 0）；若将来引入「hash 与正文一致性」校验，须**同时**覆盖两条路径。


### D15 ⭐「产物尚未沉淀」= **等待**，不是判死（P3-M3 补全波 · 缺口 A）

**问题（回代码核实）**：M3 的发现路径把「画布上发现不到产物」直接判 `needs_repair`（**终态**）⇒

1. 生产上阶段产物由**用户**在真实对话里产出 ⇒ 链在用户产出产物**之前**就已终态化
   ⇒ **画布发现路径在生产上几乎永远用不上**；
2. `needs_repair` **不自动重试**（§5.3）⇒ 用户产出产物后链也不会自己恢复。

**与上位规格 §5.3 图 2 的关系（如实登记，不假装一致）**：
上位规格图 2 的原文是

```
F --> G{"产物已沉淀且指纹一致？"}
G -->|否| C
C = needs_repair 交回        （原文：B -->|否| C["needs_repair 交回"]）
```

⇒ **上位规格在「服务端派发阶段执行器」的模型下，把「产物未沉淀」判为 `needs_repair`**。
本包取的是「**画布发现**」模型（服务端**没有**派发执行器这一步 ⇒ 「产物未沉淀」的真实含义是
「**用户尚未产出**」）⇒ 故改为「**等待**」。
> ✅ **已裁决（2026-12-29，用户裁决）**：**等待 + 上界后交回**（不是裸等待）。
> 具体上界与口径见 **D15b**（等待上界 = 30 分钟 ⇒ 超时 ⇒ `needs_repair` + reason `stage_artifact_timeout`）。
⚠️ 这是**对上位规格 §5.3 图 2 的有意偏离**（上位规格在「服务端派发执行器」模型下判 `needs_repair`；本包取「画布发现」模型，服务端**没有**派发这一步 ⇒ 折中为「**等待 + 上界后交回**」），
显式登记在此，不含糊。

**决策（三分法，判据互斥）**：

| 情形 | 判据 | 结果 |
|---|---|---|
| ① **无 directive**（生产常态）⇒ 发现路径**发现不到** | 画布真实节点里没有该阶段的合规产物 | ⭐ **等待**：`state` 仍 `running`、阶段仍 `pending`、`currentStage` 不变 ⇒ 返回 `{kind:'noop'}` ⇒ `tick()` 的 `case 'noop'` 直接返回 ⇒ **零状态改动** ⇒ 下一 tick 再试 |
| ② **有 directive 但内容不完整**（nodeId / content 缺一） | 执行器已被派发却给不出完整产物 ⇒ 不可自愈 | **判死**：`needs_repair` + reason `missing_stage_directive`（**保持**原语义） |
| ③ **其余真异常** | 旧形态 `stage_artifact_legacy_ep_title` / 集数不符 `episode_count_mismatch` / S5 缺机检输入 `missing_storyboard_anchor` / 快照不可用 `canvas_snapshot_unavailable` / S6·S7 无执行器 / S1 未在建链时完成 | **判死**（reason 各自精确） |

- ⛔ 等待语义**仅限可发现阶段**（S2 / S3 / S4 / S5）；S1 / S6 / S7 走 `not_discoverable` 分流 ⇒ 恒判死。
- ⚠️ **`canvas_snapshot_unavailable` 保持 repair**（本轮**不顺手改**）：治理通道 staged 退让是**可恢复**状态，
  但当前实现判死；此取舍**如实登记**（见 §7 待裁决 5）。
- **等待态的可观测性**：链停在 `running` + 阶段 `pending` ⇒ web 链路条显示「**待开始**」（现状，web 本次不改）；
  链**仍在 runner 活跃集合**（`running` 非终态 ⇒ 不摘除）⇒ 5s 一 tick ⇒ 用户产出后**自动推进**。
- **判据**：P3-AC-14（runtime 单测 + 变异自检 M-P / M-R）。

### D15b ⭐ 等待**上界** = 30 分钟 ⇒ 超时**交回**（用户裁决：等待 + 上界后交回）

**问题**：裸等待 ⇒ 链可能**永久悬挂**（用户一直不产出产物 ⇒ 链永远 `running` + 阶段永远 `pending` ⇒ 无人察觉）。

**裁决（用户，2026-12-29）**：**等待 + 上界后交回** —— 某阶段等待超过 **30 分钟**仍未沉淀 ⇒ 转 `needs_repair` 交回用户
（与上位规格 §5.3 图 2 的「交回」口径一致，但**不是裸等待** ⇒ 链不会永久悬挂）。

| 项 | 取值 / 口径 | 依据 |
|---|---|---|
| **上界** | `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS = 30 * 60 * 1000`（**30 分钟**） | ⛔ **用户裁决** ⇒ 禁造数（不得自造其它数值）。常量落在 `packages/shared/src/creationChain.ts` |
| **触发条件** | 该阶段 `status === 'pending'`（尚未沉淀、正在等）**且** `nowMs` 与 `facts.chainUpdatedAtMs` **都存在** **且** `nowMs - chainUpdatedAtMs > 上界` | 只对「正在等」的阶段生效；`done` / `stale` / `failed` 不是等待 |
| **结果** | `{ kind: 'repair', stageId: <该阶段>, reason: 'stage_artifact_timeout' }` ⇒ 链 `needs_repair` + 阶段 `detail = 'stage_artifact_timeout'` | 与其它判死 reason 同一套「精确可执行原因」口径 |
| **计时基准** | ⭐ **链级 `CreationChain.updatedAt`**（`facts.chainUpdatedAtMs`，**既有列** ⇒ 零新字段 / 零迁移） | 链的 `updatedAt` 在「上一阶段完成 / 链状态变化」时刷新 ⇒ **≈ 当前阶段进入等待的时刻**；等待态**零状态改动**（不写库）⇒ 等待期间该值**不变** ⇒ 计时稳定；上一阶段完成 ⇒ 下一阶段计时从此刻开始 |
| **⛔ 为什么不能用 stage 级 `updatedAt`** | `CreationChainStage.updatedAt` = **该阶段行**的最后写入时刻 ⇒ S3 完成后，S4 那一行的 `updatedAt` **仍是建链时刻** ⇒ 若前面阶段花了 40 分钟，S4 一进入等待就「已超时 40 分钟」⇒ **立即误判超时** | 这是**零新字段**方案里最容易踩的坑 ⇒ 判据 3（边界）与判据 11（未超时仍等待）都覆盖了它 |
| **判定入口** | 仍走**单一判定入口** `decideChainStep`（shared 纯函数）；**时钟只能由调用方传入**（第 4 参 `opts.nowMs`）⇒ 函数体内绝不调 `Date.now()`（保持纯函数可测） | `Date.now()` 只在**服务端边界**（`CreationChainService.tick`）取 |
| **向后兼容** | `opts.nowMs` **缺省** ⇒ **不判超时**（既有 3 参调用点行为**零变化**）；`facts.chainUpdatedAtMs` 缺省 ⇒ **不判超时** | 纯函数缺省即不判 ⇒ 老调用点零改动即可编译且行为不变 |
| **优先级（位置纪律）** | 排在「摘要不符 → repair」「终态 noop」「`failed` → repair」「`stale` 自动重跑 / 硬门确认」「`done` 分支」「硬门 handoff」**之后**，⛔ 排在最终 `dispatch` **之前** | 更强的信号优先；硬门 handoff 优先 ⇒ S4 未冻结 ⇒ 链进 `awaiting_user` ⇒ 下一 tick 直接 noop ⇒ **不会**撞超时判定（交回 ≠ 等待） |
| **边界** | 差值**恰好等于**上界 ⇒ **不**超时（严格 `>`，不是 `>=`） | 写死并断言（判据 3） |
| **恢复路径** | 交回后走**既有**重入路径（`POST /:chainId/impact/confirm` + `evidence=impact_reconfirmed` ⇒ `applyImpact`）⇒ 链回 `running` 且**计时基准随写入刷新** ⇒ 用户产出产物后自动推进 | ⛔ 不新造端点 |

⚠️ **已知副作用（如实登记，不假装一致）**：超时判定落在 `decideChainStep` 内（**dispatch 之前**）⇒
**非可发现阶段**（S1 / S6 / S7）的 `pending` 阶段也会命中它 ⇒
**建链于 D16 之前的旧链**（S1 `pending`）在「开闸后第一个 tick」若距建链已 > 30 分钟，
首报 reason 会是 `stage_artifact_timeout`（而不是 `s1_not_completed_at_creation`）⇒
**终态与恢复路径不变**（同样 `needs_repair`、同样不自动重试；用户重入后第二次 tick 仍会给出 `s1_not_completed_at_creation`）
⇒ 差别只在**首报 reason 的精确度**。
新链（S1 建链即 `done`，D16）**不受影响**。
⇒ 若将来要求「旧链首报 reason 仍精确」，需把超时判定**限定在可发现阶段**（S2 / S3 / S4 / S5）——
本轮**不做**（偏离任务书的触发条件「`status === 'pending'`」⇒ 登记待裁决）。

- **判据**：P3-AC-16（shared 纯函数单测 1–9 + server 集成单测 10–12 + 变异自检 **M-S / M-T / M-U**）。

### D16 ⭐ S1 完成判据 = **Story 行就绪** ⇒ 建链即完成（P3-M3 补全波 · 缺口 B）

**问题（回代码核实）**：服务端**没有任何把 S1 标 `done` 的路径**（只有 `markRepair('S1', ...)`）⇒
建链后链的第一个 tick：`decideChainStep` 选 S1（pending）⇒ `dispatch S1` ⇒ 无 directive ⇒
发现路径对 S1 返回 `not_discoverable` ⇒ **第一 tick 必 repair**。

**判据（依据三条，逐条可核）**：

1. **代码契约（SSOT）**：`packages/shared/src/creationChain.ts` 的
   `CHAIN_STAGE_OUTPUT_ANCHOR.S1 = 'story_row'` 且 `CHAIN_STAGE_INPUT_ANCHOR.S2 = ['story_row']`
   ⇒ **S1 的产出就是 Story 行**（不是画布节点）。
2. **建链门已保证前提**：`apps/server/src/agent/creation-chain.controller.ts` 的建链门要求
   「该 session 归属某个 Story 项目」（`tx.story.findFirst({where:{sessionId,userId}})`）⇒ **Story 行存在**。
3. **上位规格 §5.3**：「S1 软门**不进入** `awaiting_user`，仅展示确认卡并**继续推进**」⇒ S1 不阻断推进。

⇒ **裁决：建链成功时把 S1 直接标 `done`**，链从 **S2** 开始推进（S1 软门确认卡仍是 web 端展示，不阻断）。

| 项 | 取值 | 依据 |
|---|---|---|
| 就绪判据 | **Story 行存在**（建链门保证） | ⛔ **不看 `Story.status`** —— 该列**全仓无任何写入方** ⇒ 不可作判据 |
| 锚点 id | `story_row` | ⛔ **从编译后的计划契约取**（`plan.stages.find(s => s.stageId === 'S1').outputAnchor`）⇒ shared 常量口径，**禁硬编码字面量**；**不需要**改 `packages/shared`（`CHAIN_STAGE_OUTPUT_ANCHOR` 未导出也不必导出） |
| hash | Story 行 `title` / `synopsis` / `episodeCount` 的确定性摘要 | 用既有 `computeArtifactHash`（⛔ **不新造 hash 算法**） |
| 链起点 | `creationChain.currentStage`：`S1` → **`S2`** | 建链事务内改 ⇒ 与建链**同事务** ⇒ 失败一起回滚 ⇒ **零半成品链** |
| schema | **零变更 / 零迁移** | 只写既有列（`status` / `artifactNodeId` / `artifactHash` / `confirmed` / `autoRerunCount` / `staleFromStage` / `detail`） |

⚠️ **与上位规格 §5.2 表「S1 三锚点」的差异（如实登记）**：§5.2 的 S1 输出锚点是
「① `Story` 行 ② 风格圣经与世界观参数 memory ③ 立项 brief text 节点」**三锚点**；
本包取的是**单一**锚点（Story 行）⇒ **memory 与 brief 节点未纳入机检**（发现器对 S1 直接
`not_discoverable`）⇒ 属**已知未覆盖项**（不影响推进口径：S2 的输入锚点就是 Story 行）。

⚠️ **`'story_row'` 会不会流到用户可见的影响面？—— 已核实：不会**（判据打在这条上）：
`chainImpact(plan, fromStage)` 的 `affectedStages` 是 `fromStage` 的**下游依赖者**闭包
（`dependsOn` 是 S1→S2→…→S7 的线性链）⇒ **S1 永不出现在任何 `affectedStages`** ⇒
`previewImpact` 只收集 `impact.affectedStages` 的锚点 ⇒ **`affectedNodeIds` 绝不包含 `'story_row'`**
（判据：`creation-chain.controller.test.ts` 的「D16：S1 锚点不流入用户可见的**影响面**」用例，
对 `S1..S6` 六个 `fromStage` 逐个断言）。
⚠️ **已知副作用（如实登记）**：链事实 API（`GET /api/creation-chains/:sessionId` → `stages[].artifactNodeId`）
会回 `'story_row'`，web 链路条据此渲染 S1 的「定位产物」按钮（该 id 不是真实画布节点 ⇒ 点不到）。
本轮**不改 web**（web 侧属展示层，取证与修复留待后续）。

- **判据**：P3-AC-15（runtime 单测 + 变异自检 M-Q）。

### D6 S5 的机检输入从**画布真实结构**派生（不靠模型自报）

- P1 已把 S5 机检输入落进 `node.data.storyboard`（跨进程可恢复）。生产态下该元数据由**执行器写入画布**时携带；服务端**不信任其自报**，仍按既有口径核验：资产节点存在性与类型、绑定目标在资产清单内、`modelKey` 一致、镜头表与正文一致。
- ⛔ 若 S5 节点缺少 `data.storyboard` ⇒ `missing_storyboard_anchor` ⇒ `needs_repair`（**不猜、不补**）。

### D7 全链路生产探针（沿用 `prod-*.mjs` 家族形态）

- 探针用**真实浏览器会话**驱动生产 UI：① 在 StoriesPage 建项目（选短剧 / 长剧集 + 集数）⇒ ② 进入画布 ⇒ ③ 让 drama skill 产出各阶段产物 ⇒ ④ 观察链路推进（S1→S7）⇒ ⑤ 取证：
  - 链路 `state` 逐阶段推进、`format` 与建链请求一致；
  - S3/S4 节点数 = 计划集数（**从真实画布计数**，非自报）；
  - S7 降级说明单含三要素 + 「未出片」，且**无**禁词；
  - **商业路径零回归**：在非剧情画布上**不产生** `CreationChain` 行（直接查生产 sqlite 计数）。
- ⛔ 探针**不新增生产后门**：走的是真实 UI + 真实对话 + 真实落库。

### D8 商业路径零回归（AC-9 前半句）

- 回归集：商业画布（广告 / 带货 / UGC）**不发起点链请求**；UI 无入口；服务端即使被直接调用也拒绝建链（无 Story ⇒ 400 + 零行）。
- `commercial-video-planning` skill **零改动**（沿用 P0 起的既有门禁口径）。

### D10 计划集数的真值来源 = **`Story.episodeCount` 既有列**（消掉 F7，零迁移）

- F7：`Story.episodeCount`（Int, default 1）服务端**零消费方** ⇒ 它的值由用户在 StoriesPage 建项目时设定，
  是**用户显式声明的计划集数**，不是模型自报、也不是服务端造数。
- D3 已把「该 session 归属某个 Story 项目」定为硬分流判据 ⇒ 建链时**必然**能取到 `Story` 行
  ⇒ **计划集数直接取 `story.episodeCount`**（零新字段、零迁移）。
- `ChainLengthProfile` 只承载**约束区间**（来自 skill 散文 SSOT，见 D1）；
  **实际集数**是 `Story.episodeCount` 的实例值 ⇒ 二者职责分离，互不覆盖：
  - `length`（计划内，被 digest 覆盖）= 约束（单集时长/字数/三幕占比/最少 beat）；
  - `episodeCount`（实例值，来自 Story 行）= 本项目实际集数，用于 S3/S4 集数核验。
- ⛔ 禁造数：**不得**在 `ChainPlan` 里新增 `episodeCount` 字段（那是新造数 + 双真值）；
  服务端每次核验都从 `Story` 行现读（Story 行是 SSOT）。
- ⚠️ 边界：`episodeCount` 缺省为 1（Prisma default）⇒ 值为 1 时**不做集数核验**（不判 `needs_repair`），
  只在 >1 时按「S3/S4 节点数 ≠ 集数 ⇒ repair」核验（避免 default 值造成假红）。

### D11 阶段产物发现 = **画布真实节点**（D5 的判定细节补充）

> ⚠️ **2026-12-28 回代码核实修正**：初稿写的「节点标题字段 = `node.data.prompt`」**不准确**。
> 平台对「节点标题」的规范取法是 `data.title`（`agent-canvas-tools.service.ts:166` 的 `nodeTitle()`：
> `data.title ?? data.label ?? data.name`），**`prompt` 不在其列**；而 `upsert_media_node` 的写入路径
> **建节点与更新节点不一致**：

| 路径 | `data.title` | `data.prompt` |
|---|---|---|
| **新建**（`addNodesBatch`，`agent-canvas-tools.service.ts:1298-1303`） | `item.title` = `input.title?.trim() \|\| input.prompt.trim() \|\| targetType` | `input.prompt ?? ''` |
| **更新既有节点**（`upsertMediaNode`，`1466-1470`） | **仅当显式传 `title` 才写**（否则保留旧值） | **总是被写**（可能是空串） |

- ⇒ **发现规则必须双字段容错**，取值口径：
  ```
  title = String(node.data?.title ?? '').trim() || String(node.data?.prompt ?? '').trim()
  ```
  （`title` 优先；`prompt` 兜底。⚠️ 更新路径下 `data.title` 可能是旧值 ⇒ 匹配时应**两个字段都试**，
  任一命中即算命中，避免「标题被改写后突然发现不到产物」。）
- ⚠️ 平台自己的 `nodeTitle()` **不含** `prompt` 兜底 ⇒ 发现器不能直接复用它（否则会漏掉「只写了 prompt」的节点）。
- **正文**字段 = `node.data.content`（唯一）；⛔ 非 text 节点的 `content` 不可写（工具层 fail-closed）。
- 发现规则用**前缀 + 结构化分隔**（如 `EP(\d{2}) 梗概 · `），不是整串全等
  ⇒ 剧名后缀（`· <剧名>`）不参与匹配 ⇒ 换剧名不破发现。
- 发现只接受 `type === 'text'` 且 `data.content` 非空的节点 ⇒ 空节点不算产物。
- ⚠️ **skill 的建节点口径是「`prompt` 作节点标题」**（`skills/drama-script-writing/SKILL.md` §输出物分层）⇒
  新建节点满足 `title === prompt` ⇒ 双字段容错可覆盖新旧两条路径。

### D12 生产实况两条硬发现（2026-12-28 生产取证得出，**改变 P3 的落地顺序与取证口径**）

> 取证方式：生产 sqlite（容器内 `/app/apps/server/data/lnkpi.db`，`node --experimental-sqlite`）
> + 容器 env（`docker exec lnkpi-api env`）+ `/opt/lnkpi/.env` + 容器内 dist 内容 grep。

| # | 实况 | 证据 | 对 P3 的影响 |
|---|---|---|---|
| **F10** | **`CREATION_CHAIN_RUNNER_ENABLED` 在生产未设置** ⇒ `CreationChainRunner.onModuleInit` 的 `if (env !== 'true') return` 命中 ⇒ **timer 从不起 ⇒ 链永远不 tick** | 容器 env 无该键；`/opt/lnkpi/.env` 无该键（对比 `DELIVERY_RUNNER_ENABLED=true` 在 line 84） | ①生产上链建起来后**停在 `state='running'` / `currentStage='S1'` / S1 `pending`，既不推进也不报错**（不是 `needs_repair` —— 因为 runner 压根没跑）；②**开闸顺序约束（红线）**：**在 P3-B（画布发现器）落地之前绝不可开该闸**，否则每个新建链会在第一个 tick 撞 `missing_stage_directive` ⇒ 全部落 `needs_repair` |
| **F11** | **`VIDEO_TIMELINE_RENDER_ENABLED=true` 在生产已开**（`/opt/lnkpi/.env` line 78；Dockerfile 默认 `false` 被覆盖；`lnkpi-vt-worker` 容器在跑） | `/opt/lnkpi/.env:78`；`isVideoTimelineRenderEnabled()` 只认 `process.env` 字面量 `'true'` | ①P2 的 **S7 降级口径（`checkDegradeDelivery`：三要素 + 未出片 + 无禁词）不是生产路径** —— 生产走 `checkRequiredProducts`（渲染开：≥2 产物 + 审片报告）；②⇒ **M4 探针的取证断言必须按渲染态分支**，不能只断言降级口径；③⚠️ 「裁决 3 = 渲染开关保持 false」与生产实况**不一致** —— 那是「本路线图不改开关」的纪律，**不等于**生产当前是关的；翻转开关是运维决策，需用户单独授权 |

**D12 派生结论（写进 P3 顺序约束）**：
1. **M3（画布发现器）必须先于「开 `CREATION_CHAIN_RUNNER_ENABLED`」** —— 否则开了就是批量 `needs_repair`。
2. **M4 探针按渲染态分支断言**（渲染开 ⇒ 审片报告 + ≥2 产物；渲染关 ⇒ 三要素 + 未出片 + 无禁词），
   断言复用 shared 的**同一口径函数**（`checkRequiredProducts` / `checkDegradeDelivery`），不另造判定。
3. **开闸本身需要用户单独授权**（生产 `.env` 变更 + 重启 api 容器）⇒ 不在本路线图的默认动作里。
4. **AC-8「生产 `CreationChain` 行数不增长」当前是「恒真」** —— 生产 `CreationChain` 行数 = **0**（取证时），
   说明**至今无人建过链**；该判据在 P3-M1 上线**且**有人点过启动之前，**不能证明门在起作用**。
   ⇒ M4 必须补「**主动在商业画布上触发建链 ⇒ 被拒 ⇒ 行数仍为 0**」的**主动探针**，而不是被动数行数。

### D13 生产取证基线（2026-12-28 16:34 快照，供 M4 对照）

| 项 | 值 |
|---|---|
| api 容器镜像 | `lnkpi-api:608a179deb24f65634f8a7b809ce38d4471888f3`（= P2 sha；#1174/#1175 只改 `apps/web/**` ⇒ paths-filter 跳过 api 重建，**属正确行为**） |
| web dist | `/opt/lnkpi/web/dist`（含 `CanvasPage-*.js` ⇒ 链路 UI 已在生产） |
| 入口 | `http://119.29.173.89:8888/` HTTP 200；`/api/health` = `{"ok":true,"service":"lnkpi-api"}` |
| 容器内 P2 证据 | `creation-chain.service.js` 含 `delivery_execution_unavailable` / `delivery_plan_anchor_drift`；`packages/shared/dist/degradeDeliveryContract.js` 含 `DEGRADE_DELIVERABLE_ELEMENTS` + `checkDegradeDelivery` + `checkRequiredProducts` |
| 生产库计数 | `CreationChain` = **0** 行；`Story` = 11 行（10 行有 `sessionId`）；`Session` = 1043 行 |

### D9 不动的部分

- S7 渲染开关仍保持 `false`（裁决 3）；S7 降级口径与 P2 修复波完全一致，不在 P3 改动范围。
- 不改 `needs_repair` 重入语义、不改自动重跑上界（3 次）。
- 不做跨项目资产库、不做多用户协作（§3 范围外）。

## 4. 验收判据（AC）

| # | 判据 | 验证方式 |
|---|---|---|
| P3-AC-1 | `compilePlan('drama_short')` 与 `compilePlan('drama_long')` 的**阶段契约完全相同**、**篇幅参数不同** ⇒ 长片只调篇幅参数 | shared 单测 + 变异自检（改 `length` ⇒ 必红） |
| P3-AC-2 | 摘要覆盖 `length`（AC-2a 纯函数：改 `length` ⇒ digest 变化）+ 已有链 `?format=` 被忽略（AC-2b）+ **库内 `planJson` 的 `length` 被篡改** ⇒ `plan_digest_mismatch` ⇒ `needs_repair`（AC-2c，须真构造篡改） | shared 单测 + server 集成单测 + 变异自检 |
| P3-AC-3 | 篇幅参数常量与 skill 散文**双向钉死**（skill 缺数字 ⇒ 门禁红；shared 改数字 ⇒ 门禁红） | 新门禁 + 插入型/替换型变异自检 |
| P3-AC-4 | 无 Story 的 session 建链 ⇒ **拒绝且零 `CreationChain` 行** | controller 单测（断言 `creationChain.create` 零调用）+ 生产探针计数 |
| P3-AC-5 | 有 Story 的 session 建链 ⇒ 建链成功且 **`storyId` 被写入** | 单测（断言落库字段） |
| P3-AC-6 | 建链 `format` 非法值 ⇒ 400；合法值 ⇒ 计划 `length` 随之变化 | 单测 |
| P3-AC-7 | 画布发现器：按命名约定回读 S2/S3/S4 产物；发现数 ≠ 计划集数 ⇒ `needs_repair` | 单测（真实画布夹具）+ 变异自检 |
| P3-AC-8 | 商业画布零回归：UI 无入口 + 服务端拒绝 + 生产 `CreationChain` 行数不增长 | 回归集 + 生产探针 |
| P3-AC-9 | **生产探针**：生产上 **S1→S5** 走通（真实 UI 驱动）；**S6 判死 `missing_stage_directive`** 作为**已知缺口**如实登记（不粉饰成「已闭环」） | 生产探针（真实 UI 驱动）+ M4 取证报告 |
| ⭐ **P3-AC-9 状态注（2026-12-29 M4 生产实证）** | **S1→S3 已走通**（生产 DB 阶段行实证：`S2:done` 锚点=大纲节点 id、`S3:done`；产物落画布后 **runner 5s tick 自动发现并推进**）；**S4 被 §7 待裁决 9 的投影冲突挡死**（`script_freeze_projection_failed`，写路径先锁 ⇒ 发现路径投影必失败）⇒ **S4/S5 当前不可达**；**S6/S7** 仍受待裁决 7（零执行器）限制 ⇒ **AC-9 全量达成仍待两个裁决落地**。⛔ **本状态注只登记事实，不改 AC-9 表述、不改实现**（同 §7 第 8/9 条的裁决口径） | M4 取证报告 §11 / §12 |
| P3-AC-10 | 计划集数取 `Story.episodeCount`（既有列）⇒ **零新字段**；`ChainPlan` 内**不存在** `episodeCount` 字段 | shared 单测（断言 plan 结构无该键）+ schema 零迁移 |
| P3-AC-11 | 画布发现只认 `type==='text'` 且正文非空 ⇒ 空节点不计数；发现数 ≠ `Story.episodeCount`（>1 时）⇒ `needs_repair` | 单测（真实画布夹具）+ 变异自检 |
| P3-AC-13 | **篇幅参数的类型面真相**（D2b）：①`ChainPlan.length` 类型**可选**（既有链运行时确实缺 ⇒ 不谎报）⇒ 直接解引用被 TS 拦住（`@ts-expect-error` 负向判据，挂在 `tsc --noEmit`）；②`compileChainPlan` / `compilePlan` 返回**收窄类型** ⇒ 新链类型面必带 `length`；③`resolveChainLength` 是唯一读入口：旧链回落同 format SSOT、非法 format 抛错、**绝不写回**（写回 ⇒ 旧链摘要变化 ⇒ 全部 `needs_repair`） | shared 单测（运行时三态）+ **类型层负向判据**（`tsc` ⇒ TS2578）+ 变异自检（M-H 回落 / M-I 改回必填） |
| P3-AC-12 | **旧形态分集标题**（`EP01 归来 · 声纹追凶`，中间是集标题）⇒ **不得**被当成 S3 或 S4（生产 29/52 个画布是旧形态；误分类会把「剧本」当「梗概」⇒ S4 冻结锚错）⇒ 必须给可执行的 `stage_artifact_legacy_ep_title` 失败原因 | 单测（生产真实标题夹具）+ 变异自检 |
| P3-AC-14 | ⭐ **等待语义**（D15）：画布上**发现不到**产物 ⇒ 链**仍 `running`** + 阶段**仍 `pending`** + `currentStage` 不变（**不判死**）；放入合规产物后**下一 tick 自动推进**；**真异常**（有 directive 但不完整 / 旧形态 / 集数不符 / S5 缺机检输入 / S6·S7 无执行器）**仍判死** | server 单测（`creation-chain.discovery.test.ts` 判据 1/2/3a/3b/4a/4b/4c）+ 变异自检（M-P / M-R） |
| P3-AC-15 | ⭐ **S1 建链即完成**（D16）：建链后 S1 行 `status='done'`（锚点 = `story_row` + hash 非空）+ `currentStage='S2'` + 其余 6 阶段**仍 `pending`**；且 `'story_row'` **不流入**用户可见影响面（`affectedNodeIds`） | server 单测（`creation-chain.controller.test.ts` 判据 5 + 影响面用例）+ 变异自检（M-Q） |
| P3-AC-16 | ⭐ **等待上界**（D15b）：pending 阶段等待 **> 30 分钟**（`CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`）仍未沉淀 ⇒ `needs_repair` + reason **精确** `stage_artifact_timeout`；未超时 ⇒ **仍 `running` / 仍 `pending`**（等待语义不被破坏）；计时基准 = **链级 `CreationChain.updatedAt`**（⛔ 不用 stage 级）；差值**恰好等于**上界 ⇒ 不超时；`opts.nowMs` / `facts.chainUpdatedAtMs` 缺省 ⇒ **不判超时** | shared 单测（`creationChainStep.test.ts` 判据 1–9）+ server 集成单测（`creation-chain.discovery.test.ts` 判据 10–12）+ 变异自检（M-S / M-T / M-U） |

## 5. 里程碑（每个里程碑独立可合并、独立取证）

| 里程碑 | 内容 | 依赖 |
|---|---|---|
| **M1** | D3/D4/D8：入口硬分流（服务端拒绝 + `storyId` 写入 + `format` 参数 + UI 门控） | — |
| **M2** | D1/D2：篇幅参数分支（shared 常量 + 计划字段 + 门禁 + 摘要覆盖） | M1 |
| **M3** | D5/D6：画布发现器 + S3/S4 集数核验 | M2 |
| **M4** | D7：全链路生产探针 + 生产取证 | M3 |

⚠️ M4 依赖生产上「真实对话产出各阶段产物」⇒ 若用户的生产账号不具备该能力（skill 未装 / 额度不足），M4 降级为「服务端契约取证 + 探针脚本交付」，并在报告中如实声明未取证的部分。

⛔ **顺序红线（D12 派生）**：生产 `CREATION_CHAIN_RUNNER_ENABLED` **未设置** ⇒ 链永不 tick。
**开闸必须在 M3 落地之后**，否则每个新建链第一个 tick 就撞 `missing_stage_directive` ⇒ 批量 `needs_repair`。
⇒ 「开闸」是一次**独立的、需要用户单独授权**的生产变更（改 `/opt/lnkpi/.env` + 重启 api 容器），
**不属于 M4 的默认动作**；M4 未获授权时按上面的降级口径交付。

## 6. 范围外

- 渲染开关开启与成片交付（裁决 3，本路线图保持 false）。
- 题材策略注册表（裁决 1：硬分流不并入七步链）。
- 链内**新增**确认门或改变三处硬门语义。
- 跨项目资产库、多用户协作、电影长片独立制片流程。

## 7. 待裁决

1. **P3-B 的执行器来源**：本规格取「画布发现」路线（用户驱动的真实对话产出产物，链路只核验推进）。若用户期望「链路自动派发 agent turn 产出各阶段产物」，那是另一条更大的设计（需接 skill 调起 + 轮次回收），应另立规格。
2. **M4 的生产取证账号**：全链路探针需要真实 drama 对话产出 S1–S4 产物。若暂无该账号，M4 降级交付（见 §5 注）。
3. ⭐ **是否开 `CREATION_CHAIN_RUNNER_ENABLED`（生产闸门）**（2026-12-28 生产取证新增，D12 F10）：
   - 现状：生产**未设置** ⇒ 链永不 tick ⇒ **P0–P2 的全部护栏在生产上目前只有「建链」这一步可达**。
   - ⛔ **前置约束**：**必须先落 M3（画布发现器）**，否则开了就是每个新建链第一个 tick 撞 `missing_stage_directive` ⇒ 批量 `needs_repair`。
   - ⇒ 需要用户单独授权的一次生产变更：改 `/opt/lnkpi/.env` 加 `CREATION_CHAIN_RUNNER_ENABLED=true` + 重启 `lnkpi-api` 容器。
   - 不开的后果：M4 只能交付「服务端契约取证 + 探针脚本」，**全链路 S1→S7 在生产上走不通**。
4. ⭐ **生产渲染开关与「裁决 3」的口径差异**（2026-12-28 生产取证新增，D12 F11）：
   - 现状：生产 `VIDEO_TIMELINE_RENDER_ENABLED=true`（已开），而裁决 3 的原话是「本路线图**不改**开关」。
   - ⇒ **不冲突**（本路线图确实没改它），但**P2 重点验收的 S7 降级口径（`checkDegradeDelivery`）在生产上走不到**。
   - 需要用户确认的口径：M4 的 S7 断言**按渲染态分支**（本规格已按此写），还是**要为了验证降级口径而临时翻转生产开关**（运维动作 + 风险，需授权）。
   - ⛔ 本规格**默认不翻转**生产开关。
5. ⭐ **`canvas_snapshot_unavailable` 是否也该改成「等待」**（2026-12-29 P3-M3 补全波登记，D15）：
   - 现状：**保持现状 = repair**（治理通道 staged 退让 / 会话不存在 ⇒ 判死）。本轮**不顺手改**。
   - 取舍理由：staged 退让是**可恢复**状态（staged 应用后即可发现）⇒ 语义上更像「等产物」；
     但它与「画布上确实没有产物」是**不同成因**（前者是通道退让，后者是用户尚未产出）
     ⇒ 若改等待，需要额外的「退让次数 / 超时」上界，否则链可能**永久停在等待态**而无人察觉。
   - ⇒ 需要用户裁决：是否在后续把「快照不可用」也并入等待语义（并补超时上界），或维持判死。
   - ⭐ **2026-12-29 更新（D15b 已落地）**：「等待」路径的**超时上界基础设施已就位**
     （`CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS` + 链级 `updatedAt` 计时基准 + `stage_artifact_timeout` reason）
     ⇒ 若将来把「快照不可用」也并入等待语义，**可直接复用**同一套上界口径（不必再造计时基准），
     但**成因不同**（退让 vs 用户未产出）⇒ 是否复用同一上界仍需用户裁决。
6. ⭐ **等待上界的数值本身**（2026-12-29 **已裁决**，D15b）：30 分钟（用户裁决）⇒ 已在实现中落地为
   `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`；**若将来要改数值**，只需改这一个常量（判据 2 / 3 会守住「不误杀 / 不提前」）。
   - ⛔⭐⭐ **2026-12-29 M4 生产实证推翻该数值的可用性**（不改裁决、只登记事实）：
     生产链 `cmy8j87zp00urnt01y9qgkavb` 在建链后 **30.02 分钟**（`createdAt=09:57:15Z` → `updatedAt=10:27:16Z`）判死
     `stage_artifact_timeout`，而用户的 S2 产物（`全剧大纲 · …`）与 S3 产物（`EP01/02/03 梗概 · …`）
     在 **10:29:59Z / 10:30:24Z** 才落地 ⇒ **产物比判死晚 1.7–3.2 分钟**；探针直到 10:45:36Z 末轮仍是 `needs_repair`。
     ⇒ 成因是**真实交互周期本身**：ask_user 门只有 **120 秒**（`timeoutMs=120000`）+ 单个 agent 回合约 **4 分钟**，
     用户走完一个阶段常需多轮往返 ⇒ **单阶段就可能超过 30 分钟** ⇒ 30 分钟这个「按墙钟」的数值
     **在真实节奏下会先于用户产出产物而到期**。⇒ 数值是否仍取 30 分钟、或改为「按交互次数 / 按阶段」，
     已随第 8 条一并提请用户裁决（**本轮不改实现、不改本条裁决**）。
7. ⭐⭐ **S6 / S7 的生产阶段执行器缺口**（2026-12-29 **用户已裁决：M4 收窄为 S1→S5，S6/S7 另立 P3-B**）：
   - **事实（回代码核实，非推测）**：`creationChainDiscovery.ts` 的三态判定里 **S1 / S6 / S7 一律 `not_discoverable`**
     ⇒ 上层按「无指令」既有语义处理 ⇒ 必判死 `missing_stage_directive`；
     且 `setStageDirective` 全仓**非测试命中仅定义本身** ⇒ **零生产调用方** ⇒ 没有阶段执行器可产出这两个阶段的产物。
   - ⇒ **「S1→S7 全链路」在当前代码下不可达**；本规格 AC-9 原写的「S1→S7 走通」**与实现不一致** ⇒ 已按裁决收窄为 **S1→S5**。
   - ⇒ **P3-B 的新范围**：落地 S6 / S7 的**生产阶段执行器**（含 S6 确定性切片的产出路径、S7 执行器与付费硬门），
     属**另立规格 / 另开包**，不在 M4 内顺手补（避免「取证与实现同框 ⇒ 证据等级下降」）。
   - ⚠️ **本裁决只改本规格的表述**，⛔ **未改上位规格** `2026-12-27-seven-step-creation-chain-architecture-design.md`。
8. ⛔⭐⭐ **`needs_repair` 的救回路径缺失**（2026-12-29 M4 生产实证新增，**待用户裁决**）：
   - **事实（回代码 + 生产双证）**：`creationChainStep.ts` 里 `facts.state === 'needs_repair'` ⇒ **直接 `noop`**
     ⇒ 判死后**永久不再推进**（哪怕产物随后全部落地）。
     而**唯一**能改链状态的端点是 `POST /api/creation-chains/:id/impact/confirm`（`CHAIN_REENTRY_PRECONDITIONS = ['impact_reconfirmed']`）
     ⇒ 它把受影响阶段标 **`stale`** ⇒ `decideChainStep` 对 stale 非硬门阶段返回 **`autoRerun`** ⇒ 走**执行器**路径
     ⇒ 而 `setStageDirective` **零生产调用方** ⇒ 必判死 `missing_stage_directive`。
     ⇒ **净效果**：一条因「等待上界到期」落 `needs_repair` 的链，**没有任何用户可用路径能回到「画布发现」路径**。
   - **候选修法（⛔ 本轮不擅自改，属交付语义）**：① 让 `needs_repair` 在「画布上产物已就位」时**自愈回 `running`**
     （幂等、零写画布）；② 给 `needs_repair` 一条**保持发现路径**的重入端点（不经过 `stale`→`autoRerun`）；
     ③ 把等待上界改成「按交互次数 / 按阶段」而非固定墙钟（见第 6 条）。
   - ⛔ 本轮**只登记，不改实现**；修法需用户裁决后另立包（涉及链状态机语义）。
9. ⛔⭐⭐ **S4 冻结的「写路径先锁 vs 发现路径强制再投影」冲突**（2026-12-29 M4 生产实证新增，**待用户裁决**）：
   - **事实**：`skills/drama-script-writing/SKILL.md` 步骤 7 规定「确认 `execute` 后**第一件事**必须 `set_node_text` 写定稿
     （确认后的第一份正文写入即冻结锚，服务端自动投影 `Story.contentHash/lockedAt/lockedVersion`）」；
     而**写路径**（`agent-canvas-tools.service.ts`）与**发现路径**（`creation-chain.service.ts` 的 S4 标 done）
     都会调 `ScriptFreezeProjectionService.projectOnTextWrite`，而它内部 `if (story.lockedVersion !== null) return false`
     ⇒ **写路径先锁 ⇒ 发现路径投影必失败 ⇒ 必判死 `script_freeze_projection_failed`**（非偶发竞态，是必然）。
   - **生产实证**：第二轮链 `cmy8kmpl601svnt011pwoj16t` 的 `Story.lockedAt=10:41:16Z`（写路径）
     ⇒ 随后 `POST /confirm` 拉回 `running` ⇒ **下一 tick 立刻** `needs_repair`，`S4.detail='script_freeze_projection_failed'`。
   - ⚠️ **代码注释与实现自相矛盾**：注释写「`projectOnTextWrite` 内部 `lockedVersion !== null ⇒ return false` ⇒ **只投影一次**」，
     而实现是「**强制再投影 + false 即抛错判死**」⇒ 「只投影一次」被写成了「只许我投影，别人锁过我就死」。
   - **候选修法（⛔ 本轮不擅自改）**：① 投影**幂等化**（已锁且 hash 与本次锚点一致 ⇒ 视为成功，不抛错）；
     ② 发现路径发现「Story 已由写路径锁」⇒ 只**校验** hash 一致性，不重复投影；
     ③ 冻结唯一 producer 收敛到写路径，发现路径只核验。
   - ⇒ **净效果**：**S4 在生产上不可达 `done`** ⇒ S5 机检无法触达 ⇒ AC-9「S1→S5 走通」当前**不可能达成**。

---

### ⭐ 2026-12-29 21:11 用户裁决状态注（第 6 / 8 / 9 条已裁决落地，原文保留）

用户已拍板「按建议推进」，第 6 / 8 / 9 条的最终修法与设计契约见
[`2026-12-29-creation-chain-auto-create-liveness-freeze-design.md`](./2026-12-29-creation-chain-auto-create-liveness-freeze-design.md)
与配套实施计划 [`2026-12-29-creation-chain-auto-create-liveness-freeze.md`](../plans/2026-12-29-creation-chain-auto-create-liveness-freeze.md)：

| 条 | 裁决结论 |
|---|---|
| **6**（等待上界） | **废止 30 分钟墙钟**（`CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`），改由 `AgentEvent` / `PendingInterruption` / `Session.updatedAt` 三份既有账本判活；停滞宽限 10 分钟（用户裁决，仅 agent 已收工且无活门时生效），停滞交回用户且产物到位可自愈 |
| **8**（`needs_repair` 无救回路径） | `SELF_HEALING_DETAILS` 内的停滞/冻结原因允许重新判定并随产物到位自愈回 `running`；硬门交回与真失败仍保持终态护栏 |
| **9**（S4 冻结投影冲突） | 采候选 ③ 的等价表述 **「单一写者 + 读事实」**：写路径仍是唯一冻结 producer；链只核验 `Story.lockedVersion` 与 `contentHash` 一致，区分 `script_not_frozen` / `script_modified_after_freeze` |
| **附带（C1 重审）** | **撤掉画布起步链路 UI**（格式下拉 + 启动按钮），链改由 skill 参数卡的 `format` 结构化回答自动建立；进度条是否挪出画布**单独裁决** |
