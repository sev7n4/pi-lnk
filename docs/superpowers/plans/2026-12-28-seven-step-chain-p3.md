# 七步创作链路 P3 实施计划：篇幅参数分支 · 生产接线与全链路探针 · 入口硬分流

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让 `drama_long` 不再是死分支（篇幅参数成为计划内字段）、把「入口硬分流」落成机器判据（商业画布绝不建链）、让阶段产物在**生产**上可被发现与推进（闭环 P2 遗留 I-6），并交付一条能在生产跑通 S1→S7 的取证链路。满足 P3-AC-1..11。

> ⭐ **2026-12-29 状态注（Goal 的后半句已按用户裁决收窄；原文保留，不篡改历史记录）**：
> 「跑通 S1→S7」在当前代码下**不可达** —— S6/S7 是 `not_discoverable` 阶段且**零生产调用方**
> （`setStageDirective` 仅定义本身）⇒ 无阶段执行器 ⇒ M4 取证上限 = **S1→S5**；
> **S6/S7 执行器另立 P3-B**。规格 AC-9 已同步收窄（见 spec §7 待裁决 7）。
> ⇒ 「闭环 P2 遗留 I-6」只对 **S2–S5** 成立。

**Architecture:** 判定继续全下沉 shared（`ChainLengthProfile` / `CHAIN_LENGTH_PROFILES` / `validateChainPlan`），server 只做事实组装与合规画布写入；篇幅约束的**散文 SSOT 是 skill**，shared 常量是机读镜像，由**新门禁双向钉死**防漂移；入口硬分流的判据是**结构化归属**（session 是否归属某个 `Story` 项目），不是关键词猜测；生产接线走**画布发现**（从画布真实节点回读阶段产物，服务端只核验不代写），既有进程内 directive 路径保留 ⇒ P0–P2 的 101 个测试零重写。

**Tech Stack:** TypeScript、NestJS、Vue 3、Vitest、`@lnkpi/shared`；墨流 Ink Flow L2/L3 设计令牌；`tsx` 静态门禁。

**Spec:** `docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`（D1–D11、P3-AC-1..11、M1–M4）。
上位规格：`docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md` §3 / §5.1 / §5.2 / §7.2 AC-9 / §12 P3 行。
前置：P0（#1170）/ P1（#1172）/ P2（#1173）均已合并 master。

**基线 / 分支约定:** `origin/master`（`608a179de`）；分支 `feat/creation-chain-p3`；**合并 / 部署 / 生产取证需单独授权**。
**执行方式:** Subagent-driven（每 Task 派实现者 + 独立 review + 修复波闭环）。

## Global Constraints（第一原则声明）

- 等价物检索结论（已回代码核实，**不凭印象**）：
  1. **篇幅约束真值** = `skills/drama-script-writing/SKILL.md`（短剧 60–90 秒 / 150–220 字；长剧 25%/50%/25% / ≥9 beat）—— skill 是 SSOT，shared 只做机读镜像，**不改 skill 散文**；
  2. **计划集数** = `Story.episodeCount`（既有列，Prisma default 1）—— **零新字段、零迁移**；`ChainPlan` 内**不得**新增 `episodeCount`（否则双真值 + 造数）；
  3. **节点标题字段** = `node.data.prompt`（正文 `node.data.content`）—— `upsert_media_node` 既有落库口径，**不新造标题字段**；
  4. **门禁模式** = `scripts/verify-drama-s3-layer.ts`（env-var 注入式变异自检，**零磁盘写入**）—— 复用，不另造门禁框架；
  5. **画布写通道** = `transactGovernedCanvasOps`（`apps/server/src/sessions/canvas-op-write.ts`）—— 发现器**只读**画布，零新增写点；
  6. **阶段事实口径** = `chainPlanDigest`（`@lnkpi/shared/creationChain.server`）—— 摘要覆盖 `length` ⇒ 链内不可切换。
- 接线优先于新建：**不新建**执行器框架、**不新建**集数字段、**不新建**标题字段、**不新建**门禁框架。
- 禁造数 / 禁自报：篇幅约束的每个数字都必须能在 skill 散文里找到出处；集数取用户设定的 `Story.episodeCount`，**不得**让模型自报集数/时长当判据。
- 裁决 3/4：`VIDEO_TIMELINE_RENDER_ENABLED` 保持 `false`；S7 降级口径与 P2 完全一致，**不在 P3 改动范围**；不新增确认门、不改三处硬门语义、不改自动重跑上界（3 次）。
- ⛔ **不引入生产后门**：发现器走与生产完全相同的代码路径；**不新增任何「仅探针可用」的注入口令**。
- 判据纪律：核心 AC 做变异自检；提交前 `tsc --noEmit`（shared/server/web 各一次）；`NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；全量 vitest 不并发 Bash。
- ⚠️ **vitest 只转译不类型检查** ⇒ 提交前必须补 `tsc --noEmit`（项目硬判据）。
- ⚠️ **web 侧 `tsc` 有既有错误基线** ⇒ 改动后必须与 master 基线**逐条 diff**（本轮基线见 Task 1 Step 0）。

## Review Focus

1. **入口硬分流有洞** ⇒ 商业画布仍能建链 / 仍产生 `CreationChain` 行 ⇒ AC-4/AC-8 必红（**断言 `creationChain.create` 零调用**，不是只断言 HTTP 状态）。
2. **判据打在「缺陷真实发生的代码路径」上** ⇒ 只读模式（`?create` 缺省）被顺手改成也建链 / 拒绝逻辑放在事务外导致行已落库 ⇒ 必须落在**事务内、create 之前**。
3. **篇幅参数与 skill 漂移** ⇒ shared 数字被改而门禁不红 / skill 数字被删而门禁不红 ⇒ AC-3 双向自检（**替换型 + 插入型**）。
4. **`length` 没被摘要覆盖** ⇒ 链内改 `length`/format 不触发 `plan_digest_mismatch` ⇒ AC-2 变异自检（改 `length` 必红）。
5. **画布发现器把空节点/非 text 节点当产物** ⇒ 计数虚高 / 集数核验假绿 ⇒ AC-11 变异自检。
6. **发现器代写画布** ⇒ 违反「服务端只核验不代写」+ 画布写治理 ⇒ 发现路径**零** `transactGovernedCanvasOps` 写。
7. **计划集数取错来源** ⇒ 从模型自报 / 新造字段取集数 ⇒ 违反禁造数（判据要断言 `ChainPlan` 内**不存在** `episodeCount` 键）。
8. **`Story.episodeCount` default=1 造成假红** ⇒ 未设集数的项目被判「集数不符」⇒ 边界必须显式（值 ≤1 不核验）。

---

### Task 0: 基线取证（无代码改动，只建立对照）

**Files:** 无（只读）

- [x] **Step 0.1: 记录 web `tsc` 基线错误数**
  ```bash
  cd apps/web && ./node_modules/.bin/tsc --noEmit 2>&1 | grep -c "error TS"
  ```
  存下数字（基线），Task 1 结束时必须与改动后**逐条 diff 为空**。
- [x] **Step 0.2: 记录三包 vitest 基线**
  ```bash
  cd packages/shared && NODE_OPTIONS= ./node_modules/.bin/vitest run 2>&1 | tail -5
  cd ../../apps/server && NODE_OPTIONS= ./node_modules/.bin/vitest run 2>&1 | tail -5
  cd ../../apps/web && NODE_OPTIONS= ./node_modules/.bin/vitest run 2>&1 | tail -5
  ```
  ⚠️ web 侧存在既有 jsdom `ERR_REQUIRE_ESM` 环境问题（主仓基线同样报错）⇒ **非回归的最强证据 = 独立基线 worktree 对照**，不要把「全量只跑 N 个断言」当回归。
- [x] **Step 0.3: 记录现有门禁基线**
  ```bash
  cd /Users/4seven/workspace/pi-lnk
  npx tsx scripts/verify-drama-s3-layer.ts && echo S3_OK
  npx tsx scripts/verify-drama-render-degrade-contract.ts && echo DEGRADE_OK
  npx tsx scripts/verify-drama-b-docs.ts && echo B_OK
  npx tsx scripts/verify-drama-shot-duration-docs.ts && echo DURATION_OK
  ```

---

### Task 1 (M1): 入口硬分流 —— 服务端 Story 归属门 + `storyId` 写入 + `format` 参数 + UI 门控

**Files:**
- Modify: `apps/server/src/agent/creation-chain.controller.ts`
- Modify: `apps/server/src/agent/creation-chain.controller.test.ts`
- Create: `apps/server/src/agent/creation-chain.entry-gate.test.ts`
- Modify: `apps/web/src/pages/CanvasPage.vue`
- Modify: `apps/web/src/components/workflow/CreationChainStrip.vue`
- Modify: `apps/web/src/components/workflow/CreationChainStrip.test.ts`

**Interfaces:**
- Consumes: `prisma.story.findFirst({ sessionId })`、`prisma.creationChain.create`（既有）、`service.compilePlan(format)`（既有）。
- Produces: 建链请求的**唯一合法入口** = 「session 归属某个 `Story` 项目」。

**Contract:**
- **C1（服务端硬门，唯一防线）**：`GET /api/creation-chains/:sessionId?create=true` 在**事务内、`creationChain.create` 之前**查
  `prisma.story.findFirst({ where: { sessionId } })` ⇒ **查不到 ⇒ 拒绝（HTTP 400，reason=`session_not_story_project`）且零 `CreationChain` 行**。
  - ⚠️ 只读模式（`?create` 缺省）**不受影响**：无链返回 `null`（HTTP 200），零写库（既有行为不变）。
  - ⚠️ 拒绝必须在**事务内且在 create 之前** ⇒ 并发建链也不会漏出行。
  - ⚠️ 已存在的链**照常返回**（读路径不因缺 Story 而 400）⇒ 否则历史商业链不可读。
- **C2（`storyId` 写入）**：建链成功时 `data.storyId = story.id`（消掉 F6 空字段；列已存在 ⇒ 零迁移）。
- **C3（`format` 参数）**：`?format=drama_short|drama_long`（闭集，缺省 `drama_short`）⇒ 非法值 **400**（reason=`invalid_chain_format`）。
  - 计划按 `format` 编译（`service.compilePlan(format)`）⇒ `drama_long` 走真实分支（不再硬编码）。
  - ⚠️ **已存在的链**：`format` 取**库里的值**，忽略请求参数（链内不可切换，D2/AC-2）。
- **C4（UI 门控）**：无 Story 项目时**不渲染**「启动剧情七步链路」按钮（PC + 移动端壳层都算）。
  - 判据来源：web 侧已有的 Story 项目上下文（`useStories` / session→story 映射，**先做等价物检索**；
    若无现成映射，则最小新增一个只读查询，**不得**引入关键词猜测）。
  - 服务端仍是最终防线；UI 只是不给出无效入口（≠ 安全边界）。
- **C5（UI format 二选一）**：启动入口提供「短剧 / 长剧集」二选一（默认短剧）⇒ 选中值进 `?format=`。
  - 只在**有 Story 项目**时出现（跟随 C4）。

- [x] **Step 1: 写失败测试（AC-4 / AC-5 / AC-6 / AC-8）**
  - 无 Story 的 session + `?create=true` ⇒ HTTP 400 **且** `prisma.creationChain.create` **零调用**（spy 断言，不是只看状态码）；
  - 无 Story + 无 `?create` ⇒ HTTP 200 + `null` + 零写库（读路径不回归）；
  - 有 Story 的 session + `?create=true` ⇒ 建链成功 **且** 落库 `storyId === story.id`；
  - `?format=bogus` ⇒ 400 且零 `creationChain.create`；
  - `?format=drama_long` ⇒ 建链成功且 `plan.format === 'drama_long'`；
  - 已存在的链 + 请求带 `?format=drama_long` ⇒ 返回的 `plan.format` 仍等于**库里的** `format`（链内不可切换）；
  - UI：商业画布（无 Story 项目）⇒ 不渲染启动按钮；剧情画布 ⇒ 渲染且带 format 选择。
- [x] **Step 2: 运行测试确认失败**（记录每个用例的失败原因，确认是「未实现」而非「写错」）
- [x] **Step 3: 写最小实现**
  - controller：加 `assertStoryProject(sessionId)` + `format` 解析 + `storyId` 写入；拒绝路径**零写库**。
  - web：等价物检索 → 复用既有 Story 上下文；无则最小只读查询；按钮按「有 Story 项目」门控。
- [x] **Step 4: 单文件 vitest + `tsc --noEmit`（shared/server/web 各一次）+ web `tsc` 与 Task 0 基线逐条 diff**
- [x] **Step 5: 变异自检**（AC-4 / AC-6）
  - M-A：把服务端 Story 门改成「放行」（不查 Story）⇒ 「无 Story 建链被拒」用例必红；
  - M-B：把 `format` 校验改成「任意值都接受」⇒ 非法 format 用例必红；
  - M-C：把 `storyId` 写入删掉 ⇒ 「storyId 被写入」用例必红；
  - **判据口径**：首个 FAIL 用例名 == 目标用例名（用 `scripts/creation-chain-p2-fix-wave1-mutation.py` 的台架模式：
    备份 → 精确替换 → 回读校验 → 跑目标用例 → sha256 逐字节还原 + SIGTERM 处理器）。
- [x] **Step 6: 独立 review**（对抗性复审：找「入口硬分流有洞」的形态）

#### Task 1 实现回填（2026-12-28，规格与实现对齐）

**独立复审发现 3 Important + 4 Minor，已全部修复并经第二轮复核**（变异台架 **8/8** 精确命中）：

| 编号 | 级别 | 问题 | 修法 |
|---|---|---|---|
| F1 | Important | 读路径被 `format` 闭集校验越界（纯读请求带非法 `?format=` ⇒ 400） | `parseChainFormat` **收进** `if (!chain && createRequested)` 分支内（事务之前）⇒ 读路径/已有链完全不看 `format` |
| F2 | Important | P2002 兜底分支**绕过剧情项目门** | catch 分支取回链后事务外补 `assertStoryProjectOwner(sessionId, userId)` ⇒ 查不到 ⇒ 400 且**不返回那条链**；拒绝原因抽成单一来源 `storyProjectGateError()` |
| F3 | Important | 服务端门与 web 判据**不同源**（服务端只按 `sessionId`、web 拉全量） | 服务端门加 `userId` 过滤；`GET /api/stories` 加**可选** `?sessionId=` 过滤（**不新增端点**，缺省行为逐字段不变 ⇒ StoriesPage 零回归）；web 改用 `storiesApi.listBySession()` |
| F4 | Minor | tab 缩进噪音 | 恢复 2 空格 |
| F5 | Minor | 弱断言（`not.toContain(精确 URL)` 恒真） | 改为断言**所有** GET URL 均不含 `create=true` |
| F6 | Minor | 商业画布渲染 7 个「待开始」阶段 | `stripVisible` + 根 `v-if` ⇒ 商业画布**整条 strip 不渲染**；`<ol v-if="hasChain">` ⇒ 无链时不编造阶段；加载失败保留「失败+重试」但**不漏启动入口**（`canStart` 依赖 `storyProjectState==='ready'`） |
| F7 | Minor | 源码文本断言冒充判据 | 保留但标注为「源码形状守卫（防回归漂移）」，行为判据由 entry-gate 用例承担 |

**实际变异点**（`scripts/creation-chain-p3-m1-mutation.py`）：M-A/M-B/M-C/M-D + M-H（读路径越界）/M-I（P2002 绕门）/M-J（判据同源）/M-K（strip 恒渲染）⇒ **8/8 首个 FAIL 精确命中 + 源码逐字节还原**。

⚠️ **如实登记的两处「既有断言被改写/删除」**：
- entry-gate 的 `storyLookup` 形状断言由 `toHaveBeenCalledWith({where:{sessionId}})` **放宽**为 `objectContaining`（否则 M-J 变异会先红在它身上）⇒ userId 过滤改由 F3 行为级用例锁定；
- entry-gate 原「商业画布 ⇒ `creation-chain-no-story` 存在」被**删除**（该元素随 F6 不再可达）⇒ 改为断言整条 strip 不存在。
- ⛔ **无 `StoriesPage` 测试文件**（`src/pages/StoriesPage*.test.ts` 不存在）⇒ 用服务层 `where` 断言 + web 行为级断言替代，**不得声称「跑过 StoriesPage 测试」**。


---

### Task 2 (M2): 篇幅参数分支 —— shared 常量 + 计划字段 + 双向门禁 + 摘要覆盖

**Files:**
- Modify: `packages/shared/src/creationChain.ts`
- Modify: `packages/shared/src/creationChain.test.ts`
- Create: `packages/shared/src/creationChain.length.test.ts`
- Create: `scripts/verify-drama-length-profile-contract.ts`
- Modify: `package.json`（加 `verify-drama-length-profile-contract` script）

**Interfaces:**
- Consumes: 无（新增纯常量）。
- Produces: `ChainLengthProfile`、`CHAIN_LENGTH_PROFILES`、`ChainPlan.length`、`validateChainPlan` 的 `length` 校验。

**Contract:**
- **C6（常量形状）**：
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
  数值**逐字**取自 skill 散文：短剧 `{min:60,max:90}` / `{min:150,max:220}`；长剧 `actRatios=[0.25,0.5,0.25]` / `minVisualBeats=9`。
  - ⛔ **禁造数**：不得引入 skill 里没有的数字；短剧侧**不得**填 `actRatios` / `minVisualBeats`（那是长片约束）。
- **C7（计划字段）**：`ChainPlan` 增 `length: ChainLengthProfile`；`compilePlan(format)` 按 `CHAIN_LENGTH_PROFILES[format]` 填入。
  - ⚠️ **阶段契约完全相同**：两个 format 的 `stages` / `gates` **逐字段相等** ⇒ 长片只调篇幅参数（AC-1）。
- **C8（校验）**：`validateChainPlan` 校验 `length` **必须**是 `CHAIN_LENGTH_PROFILES[format]` 的等价物（逐字段相等；不接受自造区间 ⇒ 缺 `length` 或值不等 ⇒ errors）。
  - ⚠️ **兼容性**：`length` **缺省**的旧计划**保持放行**（不破坏已落库的 `planJson`）⇒ 校验只在 `length` 存在时比对。
    ⇒ 但**服务端以落库的 `planJson` 为准**（不重新编译覆盖旧计划）——「链内不可切换」靠摘要，不靠重编译。
- **C9（摘要覆盖 `length`）**：`chainPlanDigest` **当前只归一化 `{format, stages, gates}` 三个字段**
  （`packages/shared/src/creationChain.server.ts`）⇒ 必须**显式加入 `length`**，否则「摘要覆盖篇幅参数」是**假判据**。
  - ⚠️ **当前代码里「链内改 format/length 会被摘要挡住」并不成立**，原因有二（已回代码核实）：
    1. `chainPlanDigest` 不含 `length` ⇒ 改 `length` 不改摘要；
    2. `CreationChainService.tick()` 用的是**库里的 `planJson`**（`JSON.parse(chain.planJson)`）重算摘要，
       而 `facts.planDigest` 也来自库里 ⇒ **两者恒等** ⇒ 摘要检查实际只能检出「库被篡改」。
  - ⇒ 因此 AC-2 必须拆成**三条**可分别证伪的判据（见 Task 2 Step 1）：
    - **AC-2a（纯函数）**：`chainPlanDigest` 覆盖 `length` ⇒ 改 `length` ⇒ digest 变化（改 `format` 亦然）。
    - **AC-2b（行为，Task 1 已覆盖）**：已有链的 `?format=` 被忽略 ⇒ 取库里的值 ⇒ 链内 format 不可切换。
    - **AC-2c（行为，篡改场景）**：库里 `planJson` 的 `length` 被改（与存库的 `planDigest` 不一致）⇒
      `tick()` ⇒ `decideChainStep` 返回 `repair('plan_digest_mismatch')` ⇒ 链进 `needs_repair`。
      ⚠️ 该用例**必须真的构造篡改**（把 `planJson` 写成另一份 length 的计划），否则是恒真断言。
  - ⚠️ **兼容性**：既有链的库内 `planJson` **无 `length`** ⇒ 加字段后 `validateChainPlan` 对
    「缺 `length`」保持放行（C8）⇒ 既有链仍可 tick；且 `tick` 用库内计划重算摘要 ⇒ 旧链摘要仍自洽。
- **C10（门禁双向钉死）**：新脚本 `scripts/verify-drama-length-profile-contract.ts`：
  - ① **shared → skill**：shared 常量里的每个数字都能在 skill 散文里找到（markdown 容错正则，`**`/反引号/空白容错）；
  - ② **skill → shared**：skill 里那几个关键数字**必须**在 shared 常量里出现（skill 缺数字 ⇒ 红）；
  - ③ `commercial-video-planning` **零改动**（沿用既有门禁口径）。
  - **变异自检用 env-var 注入**（复用 `verify-drama-s3-layer.ts` 的 `DRAMA_S3_LAYER_MUTATION_SELFTEST` 模式，**零磁盘写入**）：
    - 替换型：把注入文本里的 `60–90` 改成 `61–90` ⇒ 脚本必须 exit 1；
    - 插入型：注入一段含**假数字**的散文 ⇒ 必须 exit 1。
- **C11（禁造数守卫）**：`ChainPlan` 内**不存在** `episodeCount` 键（判据：断言 plan 对象**没有**该键）⇒ 集数只走 `Story.episodeCount`（Task 3）。

- **C11b（篇幅参数的类型面真相 — AC-13 / spec D2b）**：兼容旧链与「类型面强制」是一对矛盾 ⇒ 必须拆开：
  - `ChainPlan.length` 类型**可选**（既有链落库 `planJson` 里确实没有 ⇒ 写成必填就是类型谎报）；
  - `compileChainPlan` / `CreationChainService.compilePlan` 返回**收窄类型** `ChainPlan & { length: ChainLengthProfile }`
    ⇒ 新链类型面必带 `length`；⚠️ service 必须 `return plan`（编译结果）而非 `v.plan`
    （`validateChainPlan` **只读不改**，两者同一对象；但 `v.plan` 类型是 `ChainPlan` ⇒ 会把收窄丢掉）；
  - 新增 `resolveChainLength(plan)` = **唯一安全读入口**：有 `length` 原样返回；无则回落
    `CHAIN_LENGTH_PROFILES[plan.format]`（同 format 的 skill 散文 SSOT ⇒ 禁造数）；`format` 非法 ⇒ **抛错**；
    ⛔ **只读不写**（绝不把回落值写回 `plan` ⇒ 会改摘要 ⇒ 旧链全部 `needs_repair`；`validateChainPlan` 同理不得补齐）；
  - ⛔ 消费方不得直接读 `plan.length`。
  - **类型层负向判据**：`@ts-expect-error` 挂在 `tsc --noEmit` 上（⛔ vitest 不做类型检查 ⇒ 挂 vitest 上是假判据）；
    **咬住方向**：改回必填 ⇒ `@ts-expect-error` 未使用 ⇒ `tsc` 报 **TS2578** ⇒ CI 红（变异点 M-I）。

- [x] **Step 1: 写失败测试（AC-1 / AC-2 / AC-11）**
  - `compilePlan('drama_short').stages` 与 `compilePlan('drama_long').stages` **逐字段相等**（`toEqual`）；`gates` 相等；`length` **不相等**；
  - `compilePlan(format).length` 与 `CHAIN_LENGTH_PROFILES[format]` 相等；
  - `validateChainPlan`：`length` 值被改 ⇒ `ok:false`；`length` 缺省 ⇒ `ok:true`（兼容性）；`length` 含自造区间 ⇒ `ok:false`；
  - `chainPlanDigest(plan)`：改 `length` ⇒ digest 变化（AC-2 前半）；改 `format` ⇒ digest 变化；
  - `plan` 内无 `episodeCount` 键（AC-11）。
- [x] **Step 2: 运行测试确认失败**
- [x] **Step 3: 写最小实现**（shared 常量 + 计划字段 + 校验 + 摘要核对）
- [x] **Step 4: 写门禁脚本 + 挂 `package.json` script；跑通（改 shared 数字 ⇒ 门禁红 / 改 skill 数字 ⇒ 门禁红，双向各验一次）**
- [x] **Step 5: 单文件 vitest + `tsc --noEmit`（shared/server/web 各一次，shared 的类型面会波到 server/web）**
- [x] **Step 6: 变异自检**（AC-1 / AC-2 / AC-3）
  - M-D：把 `CHAIN_LENGTH_PROFILES.drama_long` 的 `minVisualBeats` 改 9→8 ⇒ 「与 skill 一致」判据必红；
  - M-E：把 `compilePlan` 里 `length` 填成 `CHAIN_LENGTH_PROFILES.drama_short`（两个 format 都填短剧）⇒ AC-1 用例必红；
  - M-F：让 `chainPlanDigest` 只覆盖 `format`（不覆盖 `length`）⇒ AC-2 用例必红。
- [x] **Step 7: 独立 review**

---

### Task 3 (M3): 画布发现器 + 集数核验 —— 生产接线闭环（闭合 P2 遗留 I-6）

**Files:**
- Modify: `apps/server/src/agent/creation-chain.service.ts`
- Create: `apps/server/src/agent/creation-chain.discovery.test.ts`
- Create: `packages/shared/src/creationChainDiscovery.ts`（纯发现规则：标题匹配 + 集号解析）
- Modify: `packages/shared/src/index.ts`（`export * from './creationChainDiscovery'`）
- Create: `packages/shared/src/creationChainDiscovery.test.ts`

**Interfaces:**
- Consumes: `transactGovernedCanvasOps` 的**只读** canvas 快照、`prisma.story.findUnique`（`episodeCount`）。
- Produces: `discoverStageArtifacts(canvas, stageId, opts)` ⇒ 阶段产物节点 id 全集 + 正文。

**Contract:**
- **C12（发现规则，纯函数放 shared）**：按 skill §输出物分层的既有命名约定发现。
> ⚠️ **标题取值口径（2026-12-28 回代码核实，勿用初稿的「`data.prompt`」）**：
> 平台规范取法是 `data.title`（`agent-canvas-tools.service.ts:166` 的 `nodeTitle()` = `title ?? label ?? name`，
> **不含 `prompt`**）；而 `upsert_media_node` **建节点 / 更新节点写入不一致**：
> 新建（`addNodesBatch`）⇒ `data.title = input.title?.trim() \|\| input.prompt.trim()` 且 `data.prompt = input.prompt`；
> 更新（`upsertMediaNode`）⇒ `data.prompt` **总是被写**，`data.title` **仅当显式传 `title` 才写**（否则保留旧值）。
> ⇒ **必须双字段容错**：`title = data.title?.trim() || data.prompt?.trim()`，
> 且匹配时**两个字段都试**（任一命中即算命中）⇒ 避免「标题被改写后突然发现不到产物」。
> ⛔ **不得直接复用平台的 `nodeTitle()`**（它不含 `prompt` 兜底 ⇒ 会漏掉「只写了 prompt」的节点）。

  | 阶段 | 匹配（对 `title` 与 `prompt` **两个字段都试**） |
  |---|---|
  | S2 | 标题前缀 `全剧大纲 · ` ✅**生产已验证**（34 个画布命中；真实样例 `全剧大纲 · 《无声反击》`） |
  | S3 | 标题 `EP(\d{2}) 梗概 · `（skill 当前约定，P0 今天上线 ⇒ 新产出遵守） |
  | S4 | 标题 `EP(\d{2}) 剧本 · `（skill 当前约定） |
  | S5 | **数据驱动**：节点 `data.storyboard` 存在（机检输入随 S5 产物落库，见 P1）⛔ **绝不按标题**（生产镜头表节点标题是 `分镜脚本完整版本` / `manifestKey:"storyboard_script"`，不固定） |
  | S1 | `Story` 行（不走画布） |
  | S6 | 由 S5 确定性编译产出（不需发现） |
  | S7 | 由 S6 计划 + 执行器产出（不需发现） |

  - ⚠️ **前缀 + 结构化分隔**，不是整串全等 ⇒ 剧名后缀不参与匹配 ⇒ 换剧名不破发现；
  - ⚠️ 只接受 `type === 'text'` **且** `data.content` 非空 ⇒ 空节点不算产物（AC-11）。
  - ⚠️ 集号解析：`EP(\d{2})` ⇒ 序号 1..99；`EP1` / `EP001` **不匹配**（约定是两位）。
  - ⭐⭐ **旧形态必须 fail-closed 且给可执行原因（spec D14，生产取证得出）**：
    生产 52 个含分集节点的画布里 **29 个是旧形态**（标题 = `EP01 归来 · 声纹追凶`，**中间是集标题**，
    不含 `梗概`/`剧本` 字面量）⇒ **按字面量匹配会命中 0 个节点 ⇒ 伪装成「画布上还没产物」，实为规则写错（假绿）**。
    - ⇒ 发现到 `EP(\d{2}) <集标题> · <剧名>` 这类旧形态节点时，**不得**静默当成 S3 或 S4
      （旧形态画布**只有一层**分集节点 ⇒ 结构上也分不出 S3/S4 ⇒ 误分类会把「剧本」当「梗概」⇒ **S4 冻结锚到梗概节点**，
      比「找不到」更糟）；
    - ⇒ 必须给**可执行**的失败原因（如 `stage_artifact_legacy_ep_title`），提示「按当前 skill 约定重新产出各集节点」；
    - ⇒ **不得**靠 edges 兜底分类 S3/S4（旧形态 EP→EP 无连线；新约定下两层结构存在 ⇒ 仅在新约定成立时才可用）。
- **C13（发现优先于 directive）**：`executeStage` 在**没有进程内 directive** 时 ⇒ 用发现器合成等价 directive（`nodes: [{nodeId, content}]`）。
  - ⚠️ **服务端只核验不代写**：发现到的节点**不得**被 `add_node`/`update_node` 覆写 ⇒ 发现路径**零**画布写 op。
    - ⇒ 实现上：发现产物**不进入** `targets`（写路径），而是走**独立的「核验路径」**：比对既有锚点 + 正文哈希 ⇒ 更新阶段事实（`artifactNodeId(s)` / `artifactHash`）+ 标 `done`。
  - ⚠️ 既有进程内 directive 路径**完全保留** ⇒ P0–P2 的 101 个测试零重写（回归红线：单文件测试数不减）。
- **C14（集数核验）**：S3 / S4 阶段完成时 ⇒ 发现数 **≠** `Story.episodeCount` ⇒ `needs_repair`（reason=`episode_count_mismatch`）。
  - ⚠️ `episodeCount ≤ 1`（Prisma default）⇒ **不核验**（不判 repair，避免 default 造成假红）。
  - ⚠️ 集数来源 = `Story.episodeCount`（既有列）⇒ 零迁移、零新字段；**不得**从模型自报或 directive 取集数。
- **C15（S5 机检输入从画布回读）**：S5 的 `data.storyboard` 是既有落库元数据（P1 已做）⇒ 发现器直接读画布即可拿到 `modelKey` / `assetNodeIds` / `nodeBindings` ⇒ 无需 directive 注入。
  - ⛔ S5 节点缺 `data.storyboard` ⇒ `missing_storyboard_anchor` ⇒ `needs_repair`（**不猜、不补**）。
- **C16（零写点治理）**：发现路径**零** `transactGovernedCanvasOps` 写 ⇒ `apps/server/src/sessions/canvas-write-governance.test.ts` 的白名单**不新增条目**（若新增 ⇒ 门禁红 ⇒ 说明实现写错了）。

- [x] **Step 1: 写失败测试（AC-7 / AC-11）**
  - 发现器纯函数：真实画布夹具（节点标题 `全剧大纲 · 某剧` / `EP01 梗概 · 某剧` / `EP02 梗概 · 某剧` / `EP01 剧本 · 某剧`）⇒ 各阶段发现集正确；
  - 空正文节点 / 非 text 节点 ⇒ **不计入**（AC-11）；
  - `EP1` / `EP001` ⇒ **不匹配**（约定两位集号）；
  - 剧名后缀不同 ⇒ 仍能发现（前缀匹配）；
  - 集成：有 Story（`episodeCount=3`）+ 画布只有 2 个 `EPnn 梗概` ⇒ 链 `needs_repair`（reason=`episode_count_mismatch`）；
  - 集成：`episodeCount=1`（default）+ 画布 1 个梗概节点 ⇒ **不** repair（边界，AC-11/AC-7）；
  - 集成：发现路径 ⇒ 画布**零写 op**（spy `transactGovernedCanvasOps` 的 op 数组为空 / 或断言画布 JSON 未变）；
  - 回归：既有 101 个链路测试**仍全绿**（尤其 `creation-chain.p1/p2/rerun/service` 测试数不减）。
- [x] **Step 2: 运行测试确认失败**
- [x] **Step 3: 写最小实现**（shared 纯函数 + service 发现/核验分支）
- [x] **Step 4: 单文件 vitest（shared + server）+ `tsc --noEmit`（三包各一次）+ canvas-write-governance 门禁绿**
- [x] **Step 5: 变异自检**（AC-7 / AC-11）—— **实际编号见下方「实现回填」**（计划初稿的 M-G…M-J 与实现编号不一致，已按实现回填）
- [x] **Step 6: 独立 review**

#### Task 3 实现回填（2026-12-28，规格与实现对齐）

**实际变异点编号**（`scripts/creation-chain-p3-m3-mutation.py`，6 点全部「首个 FAIL 精确命中目标用例」+ 源码逐字节还原）：

| 编号 | 变异内容 | 红点用例 |
|---|---|---|
| M-J | 标题匹配改成「只看 `data.title`、不看 `data.prompt`」 | D11 双字段容错：只有 prompt 没有 title 时也能发现 |
| M-K | S3 前缀放宽（`EP(\d{2}) ` 即算 S3） | AC-12：旧形态分集标题 ⇒ `stage_artifact_legacy_ep_title` |
| M-L | 集数核验被去掉 | AC-7 / AC-11：发现数 ≠ `Story.episodeCount` ⇒ `episode_count_mismatch` |
| M-M | 多节点 `artifactHash` 的 nodeId 排序被去掉 | AC-7：多节点 hash 按 nodeId 排序（与写路径逐字一致） |
| M-N（修复波） | 发现路径的 S4 冻结投影被删掉 | F-1：发现路径 S4 标 done ⇒ `Story.contentHash` 非 null |
| M-O（修复波） | 发现路径 catch 的 `ChainFreezeProjectionError` 映射被去掉 | F-2/F-3：reason 精确 `script_freeze_projection_failed` |

**实现与计划初稿的偏差（已按实现回填，均为**收紧或补齐**，无放宽）**：
1. **S2 分隔符**：规格写 `全剧大纲 · `（含空格），生产老画布实为 `全剧大纲·声纹追凶`（无空格）⇒ 实现为「`全剧大纲` + **可选**空白 + `·`」⇒ 两形态都命中（不放宽匹配语义，只放宽空白）。
2. **旧形态判定取 fail-closed 超集**：生产存在 `EP01 屋檐下一把伞 · 伞下老友（定稿剧本）`、`EP01 最后一盏暖灯 · 剧本`（含「剧本」但不符合新约定）⇒ 规则为「凡 `EP(\d{2}) ` 且**不符合** S3/S4 新约定 ⇒ 一律判旧形态」⇒ 绝不误分类。
3. **S5 数据标记兜底**：除 `data.storyboard` 外，`data.manifestKey` 含 `storyboard`（生产 F19 的 `storyboard_script`）也算镜头表节点 ⇒ 但**缺机检输入时必报 `missing_storyboard_anchor`**（不猜、不补）。
4. **修复波补齐的三条**（超出计划初稿，均为与写路径对齐）：
   - **F-1** 发现路径 S4 补冻结投影（`projectOnTextWrite`），与写路径**同位置/同判定/同错误类型**，同事务 ⇒ 写路径既定不变量「S4 标 done ⇒ `Story.contentHash` 非 null」在发现路径同样成立；
   - **F-2** 发现路径 catch 补 `ChainFreezeProjectionError ⇒ script_freeze_projection_failed` 映射（否则被误报成 `stage_execution_failed`）；
   - **F-3** 快照不可用（治理通道退让 / 会话不存在）⇒ 独立 reason `canvas_snapshot_unavailable`，与「画布上确实没有产物」（`missing_stage_directive`）**可区分**。

#### Task 3 实现回填 · 第二波（P3-M3 补全：等待语义 + S1 完成判据，2026-12-29）

**两个同族缺口（回代码核实，非凭印象）**：

| 缺口 | 事实 | 后果 |
|---|---|---|
| **A · 缺「等待产物」语义** | 发现路径把「画布上发现不到」直接判 `needs_repair`（终态） | 生产上产物由**用户**产出 ⇒ 链在用户产出**之前**就终态化 ⇒ **画布发现路径在生产上几乎永远用不上**；且 `needs_repair` **不自动重试**（§5.3）⇒ 用户产出后链也不自己恢复 |
| **B · S1 没有完成判据** | 服务端**没有任何把 S1 标 `done` 的路径**（只有 `markRepair('S1', ...)`） | 建链后第一个 tick 必 dispatch S1 ⇒ 发现路径对 S1 返回 `not_discoverable` ⇒ **第一 tick 必 repair** |

**实现（本波）**：

- **F-A（缺口 A · 等待语义）**（`apps/server/src/agent/creation-chain.service.ts`）：
  - `executeDirective` 里**区分两种「没有 targets」**：
    ① `directive` **存在**但 `resolveDirectiveTargets` 为空（且 S6 特例不满足）⇒ **真异常** ⇒
    `markRepair('missing_stage_directive')`（**保持**原语义）；② `directive` **不存在** ⇒ 走画布发现路径（M3 既有逻辑）；
  - `executeDiscoveredStage` 里「需要发现但画布上发现不到」⇒ 由 `markRepair` 改为 **等待**：
    链状态**零改动**（`state` 仍 `running`、阶段仍 `pending`、`currentStage` 不变）⇒ 返回 `{kind:'noop'}`
    ⇒ `tick()` 的 `case 'noop'` 直接返回 ⇒ **零状态改动** ⇒ 下一 tick 再试；
  - ⛔ **仍判死**（不得被等待语义放过）：旧形态 `stage_artifact_legacy_ep_title` / 集数不符
    `episode_count_mismatch` / S5 缺机检输入 `missing_storyboard_anchor` / 快照不可用
    `canvas_snapshot_unavailable`（**保持现状**，取舍已登记到 spec §7 待裁决 5）/ S6·S7 无执行器 /
    S1 未在建链时完成（`s1_not_completed_at_creation`）。
- **F-B（缺口 B · S1 建链即完成）**（`apps/server/src/agent/creation-chain.controller.ts`）：
  建链**事务内**把 S1 写成 `status='done'`（锚点 = **计划契约**里的 S1 输出锚点 = `story_row`；
  hash = Story 行 `title`/`synopsis`/`episodeCount` 的确定性摘要，用既有 `computeArtifactHash`），
  `creationChain.currentStage` 由 `'S1'` 改为 `'S2'`；同事务 ⇒ 失败一起回滚 ⇒ **零半成品链**；
  ⛔ **零 schema 变更 / 零迁移**；⛔ **不改 shared**（`CHAIN_STAGE_OUTPUT_ANCHOR` 未导出也不必导出
  ⇒ 锚点 id 从编译后的计划契约取 ⇒ 仍是 shared 常量口径，禁硬编码字面量）。
- **F-C（规格回填）**：spec 新增 **D15「等待语义」** 与 **D16「S1 完成判据」**（含与上位规格 §5.2
  「S1 三锚点」的**已知差异**登记：代码契约取**单一**锚点 Story 行，memory 与 brief 节点**未纳入机检**）。

**实际变异点编号**（`scripts/creation-chain-p3-m3-mutation.py`，共 9 点，全部「首个 FAIL 精确命中目标用例」+ 源码逐字节还原）：

| 编号 | 变异内容 | 红点用例 |
|---|---|---|
| M-J | 标题匹配改成「只看 `data.title`、不看 `data.prompt`」 | D11 双字段容错 |
| M-K | S3 前缀放宽 | AC-12 旧形态 fail-closed |
| M-L | 集数核验被去掉 | AC-7 / AC-11 `episode_count_mismatch` |
| M-M | 多节点 `artifactHash` 的 nodeId 排序被去掉 | AC-7 hash 排序一致性 |
| M-N | 发现路径的 S4 冻结投影被删掉 | F-1 `Story.contentHash` 非 null |
| M-O | 发现路径 catch 的 `ChainFreezeProjectionError` 映射被去掉 | F-2 / F-3 reason 精确性 |
| **M-P（补全波）** | 把「发现不到 ⇒ 等待」改回「发现不到 ⇒ `markRepair`」 | **D15 判据 1**（等待语义） |
| **M-Q（补全波）** | 把 S1 建链时的 `done` 改回 `pending`（且 `currentStage` 改回 `'S1'`） | **D16 判据 5**（建链即完成） |
| **M-R（补全波）** | 把「有 directive 但不完整 ⇒ repair」改成「也等待」 | **D15 判据 3b**（真异常不放过） |

**本波新增/改写的判据**（用例数只增不减）：

| 判据 | 用例 | 文件 |
|---|---|---|
| 判据 1 | S2 无大纲节点 ⇒ 链仍 `running` / S2 仍 `pending` / `currentStage` 不变 / **零 `needs_repair` 写点** | `creation-chain.discovery.test.ts` |
| 判据 2 | 等待态下放入合规大纲节点 ⇒ 再 tick ⇒ S2 `done`（锚点 + hash 正确）⇒ 推进到 S3 | 同上 |
| 判据 3a / 3b | S6·S7 无 directive ⇒ 仍 `needs_repair` + `missing_stage_directive`；**有 directive 但不完整** ⇒ 仍 `needs_repair` + `missing_stage_directive` | 同上 |
| 判据 4a/4b/4c | 旧形态 / 集数不符 / S5 缺 storyboard ⇒ **仍 repair**（等待语义不得一起放过） | 同上 |
| 判据 5 | 建链后 S1 `done`（锚点 `story_row` + hash 非空）+ `currentStage='S2'` + 其余 6 阶段仍 `pending`；且 `'story_row'` **不流入** `affectedNodeIds` | `creation-chain.controller.test.ts` |

⚠️ **与计划初稿的偏差（均为语义变更导致，如实登记）**：
1. 既有 P0/P1 用例「tick：缺执行器指令 ⇒ needs_repair」**改写**为「缺执行器指令且画布无产物 ⇒ 等待」
   （D15 的直接后果；用例数不减、fail-closed「零画布写 / 不自造正文」的不变量保留）；
2. 既有 M3 用例「画布上无产物 ⇒ `missing_stage_directive`」**改写**为「⇒ 等待」（D15）；
3. ⛔ **未改** `packages/shared/src/creationChain.ts` / `creationChainDiscovery.ts`（M2 / D14 已闭环）——
   等待语义与 S1 判据**全部落在 server 侧**。

#### Task 3 实现回填 · 第三波（P3-M3：等待**上界** = 30 分钟 ⇒ 超时交回，2026-12-29）

**用户裁决**：D15 的「等待」**必须加上界** ⇒ 某阶段等待超过 **30 分钟**仍未沉淀 ⇒ 转 `needs_repair` 交回用户
（与上位规格 §5.3 图 2 的「交回」口径一致 ⇒ 链**不会永久悬挂**）。

**实现（F-1 … F-4）**：

- **F-1（shared 常量）**：`packages/shared/src/creationChain.ts` 新增
  `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS = 30 * 60 * 1000`（**用户裁决** ⇒ 禁造数）。
- **F-2（facts + 纯函数）**：
  - `ChainExecutionFacts` 新增**可选**字段 `chainUpdatedAtMs?: number`（**链级** `CreationChain.updatedAt` 的 epoch ms）；
  - `decideChainStep(plan, facts, currentPlanDigest, opts?: { nowMs?: number })` 新增**第 4 个可选参数**
    （既有 3 参调用点**零改动**即可编译且行为不变 ⇒ 向后兼容）；
  - 超时判定放在**单一判定入口** `decideChainStep` 内：阶段 `status === 'pending'` **且** `opts.nowMs` 与
    `facts.chainUpdatedAtMs` **都存在** **且** `nowMs - chainUpdatedAtMs > 上界` ⇒
    `{ kind: 'repair', stageId, reason: 'stage_artifact_timeout' }`；
  - ⏱️ **纯函数性**：时钟**只能**由调用方传入 ⇒ 函数体内**绝不**调 `Date.now()`；`opts.nowMs` 缺省 ⇒ **不判超时**。
- **F-3（server 接线）**：`apps/server/src/agent/creation-chain.service.ts`
  - `readFacts(...)` 复用**已查到的** `chain` 行填 `chainUpdatedAtMs = toEpochMs(chain?.updatedAt)`
    （**零新字段 / 零迁移**；`toEpochMs` 容错 `Date` / 字符串 / 其它 ⇒ 测试 fake 里 `updatedAt` 是字符串也不会抛 TypeError）；
  - `tick(...)` 调 `decideChainStep(v.plan, facts, chainPlanDigest(v.plan), { nowMs: Date.now() })`
    ⇒ **时钟只在服务端边界取**；
  - ⛔ **未改** `executeDiscoveredStage` 的等待分支（仍是「返回 noop、零状态改动」）。
- **F-4（判据 + 变异自检）**：见下表。

**⭐ 计时基准为什么用链级 `CreationChain.updatedAt`（而非 stage 级）**：

| | 链级 `CreationChain.updatedAt` ✅ | stage 级 `CreationChainStage.updatedAt` ❌ |
|---|---|---|
| 语义 | 链的**最后变更时刻**：上一阶段完成 / 链状态变化时刷新 ⇒ **≈ 当前阶段进入等待的时刻** | **该阶段行**的最后写入时刻 ⇒ S3 完成后 S4 那一行**仍是建链时刻** |
| 等待期间 | 等待态**零状态改动**（不写库）⇒ 值**不变** ⇒ 计时稳定 | 同左，但基准点错 |
| 误判形态 | 无 | 前序阶段花了 40 分钟 ⇒ S4 一进入等待就「已超时 40 分钟」⇒ **立即误判超时** |
| schema | **既有列** ⇒ 零新字段 / 零迁移 | 同左（但语义错） |

⇒ 结论：**只能用链级**。事实（`chainUpdatedAtMs`）经 `readFacts` 装配，判定**只在 shared 纯函数里**做。

**优先级（位置纪律，判据 6–9 逐条钉住）**：超时判定排在「摘要不符 → repair」「终态 noop」「`failed` → repair」
「`stale` 自动重跑 / 硬门确认」「`done` 分支」「硬门 handoff（`script_freeze_required` / `execution_confirm_required`）」
**之后**，⛔ 排在最终 `dispatch` **之前**。
⇒ 硬门阶段（S4/S7）：S4 未冻结 ⇒ `handoff` ⇒ 链进 `awaiting_user` ⇒ 下一 tick 直接 `noop` ⇒ **不会**撞超时判定。

**实际变异点编号**（`scripts/creation-chain-p3-m3-mutation.py`，共 **12** 点，全部「首个 FAIL 精确命中目标用例」+ 源码逐字节还原）：

| 编号 | 变异内容 | 红点用例 |
|---|---|---|
| **M-S（第三波）** | 把「等待超时」判定整段去掉（等待永不交回 ⇒ 链可永久悬挂） | **上界判据 1**（超过上界 ⇒ repair + reason 精确 `stage_artifact_timeout`） |
| **M-T（第三波）** | 把超时判定的 `>` 改成 `>=`（边界提前一拍） | **上界判据 3**（差值恰好等于上界 ⇒ 不超时） |
| **M-U（第三波）** | 把「缺省 `opts.nowMs` ⇒ 不判超时」的守卫改成「缺省 ⇒ 判超时」 | **上界判据 4**（`opts.nowMs` 缺省 ⇒ 不判超时） |

⚠️ **M-U 的形态偏差（如实登记）**：任务书原措辞是「把缺省时的行为改成『用 0 当 now』」——
但在 `elapsed = now - since` 的口径下 `now = 0` ⇒ `elapsed` **恒为负** ⇒ **恒不超时** ⇒ 该形态**咬不住**判据 4
（判据 4 不会红 ⇒ 台架会判「假绿」）。故改为**同守卫的等价可咬形态**（缺省 ⇒ 直接判超时），
咬住的**同一条**不变量：「缺省时钟 ⇒ 不判超时」。

**本波新增判据**（用例数只增不减）：

| 判据 | 用例 | 文件 |
|---|---|---|
| 判据 1 | pending 阶段等待 **> 上界** ⇒ `repair` + reason **精确** `stage_artifact_timeout` | `packages/shared/src/creationChainStep.test.ts` |
| 判据 2 | pending 阶段等待 **未超过**上界 ⇒ 仍 `dispatch`（不误杀） | 同上 |
| 判据 3（边界） | 差值**恰好等于**上界 ⇒ **不**超时（严格 `>` 而非 `>=`） | 同上 |
| 判据 4（向后兼容） | `opts.nowMs` **缺省** ⇒ 不判超时（仍 `dispatch`）⇒ 既有 3 参调用点行为零变化 | 同上 |
| 判据 5（向后兼容） | `facts.chainUpdatedAtMs` **缺省** ⇒ 不判超时 | 同上 |
| 判据 6（优先级） | 终态链（`awaiting_user`）+ 超时条件 ⇒ `noop`（不是 repair） | 同上 |
| 判据 7（优先级） | `done` 阶段 + 超时条件 ⇒ 走 **done 分支**（**不是** `stage_artifact_timeout`） | 同上 |
| 判据 8（优先级） | `stale` 阶段 + 超时条件 ⇒ 仍走**自动重跑**分支（不是 repair） | 同上 |
| 判据 9（优先级） | `planDigest` 不符 + 超时条件 ⇒ `plan_digest_mismatch`（不是 timeout） | 同上 |
| 判据 10 | 链 pending 且等待超过上界 ⇒ tick 后链 `needs_repair` + 阶段 `detail` 精确 `stage_artifact_timeout` | `apps/server/src/agent/creation-chain.discovery.test.ts` |
| 判据 11（回归红线） | 链 pending 且等待**未**超过上界 ⇒ tick 后链**仍 `running`**、阶段**仍 `pending`**、链级 `updatedAt` **不变**（计时稳定） | 同上 |
| 判据 12（端到端） | 等待超时交回后，用户走**既有**重入路径（`POST /:chainId/impact/confirm` + `evidence=impact_reconfirmed` ⇒ `applyImpact`）⇒ 链回 `running` 且能继续推进（S2 `done` ⇒ 链到 S3） | 同上 |

⚠️ **判据 7 的口径修正（如实登记）**：任务书写「`done` 阶段 + 超时条件 ⇒ 返回 `advance`」——
但既有实现里 `firstIncomplete` 只选「非 `done`」或「`done` 但锚点核验不通过」的阶段 ⇒ **`advance` 分支当前不可达**
（全部阶段 `done` 且锚点齐 ⇒ 直接 `complete`）。⇒ 判据 7 改为断言**可观测**的优先级：
「超时判定**不得**抢占 done 分支」（收到的 reason 是锚点核验原因 `missing_artifact_anchor`，**不是** `stage_artifact_timeout`）。

---

### Task 4 (M4): 全链路生产探针 + 生产取证

**Files:**
- Create: `scripts/prod-creation-chain-full.mjs`（真实浏览器形态，沿用 `prod-*.mjs` 家族）
- Create: `docs/agent/prod-creation-chain-probe.md`（取证报告模板 + 口径）

**Interfaces:**
- Consumes: 生产入口 `http://119.29.173.89:8888`；生产 sqlite（容器内 `/app/apps/server/data/lnkpi.db`）。
- Produces: 一条可重复执行的全链路取证脚本 + 一份如实记录的生产取证报告。

**Contract:**
- **C17（探针形态）**：沿用 `scripts/prod-cdp-smoke.mjs` 家族形态（CDP / 真实浏览器会话 + `mintJwt(cfg)` 认证）。
  - ① 在 StoriesPage 建项目（选 format + 集数）⇒ ② 进画布 ⇒ ③ 让 drama skill 产出各阶段产物 ⇒ ④ 观察链路推进 ⇒ ⑤ 取证。
- **C18（取证项）**：
  - 链路 `state` 逐阶段推进（S1→S7）、`format` 与建链请求一致；
  - S3/S4 节点数 = `Story.episodeCount`（**从真实画布计数**，非自报）；
  - S7 断言**按渲染态分支**（见下方「生产实况约束」）：渲染**开** ⇒ 审片报告 + ≥2 产物；
    渲染**关** ⇒ 三要素 + 「未出片」且**无**禁词。两条都复用 shared 的**同一口径函数**
    （`checkRequiredProducts` / `checkDegradeDelivery`），**不另造判定**；
  - **AC-8 必须主动取证**：⛔ 被动数行数是**恒真**（生产 `CreationChain` 行数 = 0，说明至今无人建过链）
    ⇒ 必须「**在商业画布上主动触发建链 ⇒ 被拒 ⇒ 行数仍为 0**」，并**记录被拒响应的 reason**。
- **C18b（渲染开关口径）**：探针**读生产真实开关**（`isVideoTimelineRenderEnabled()` 的服务端口径）决定走哪条断言，
  **不得**硬编码「渲染关」。⚠️ 生产实况是 **`VIDEO_TIMELINE_RENDER_ENABLED=true`**（`/opt/lnkpi/.env:78`），
  ⇒ 生产上走的是**渲染开**分支；P2 的降级口径（`checkDegradeDelivery`）**当前不是生产路径**，
  其有效性由**单测 + 门禁**保证（报告里要如实写明，不得宣称「降级口径已在生产验证」）。
- **C18c（runner 开闸顺序红线）**：⛔ **在 M3（画布发现器）落地之前，绝不可开 `CREATION_CHAIN_RUNNER_ENABLED`** ——
  否则每个新建链在第一个 tick 就撞 `missing_stage_directive` ⇒ 批量落 `needs_repair`。
  ⇒ 生产实况：**该开关未设置** ⇒ `CreationChainRunner.onModuleInit` 直接 return ⇒ **链永不 tick**
  （链会停在 `running` / `currentStage='S1'` / S1 `pending`，**既不推进也不报错**）。
  ⇒ **开闸本身需要用户单独授权**（改生产 `.env` + 重启 api 容器），**不在本路线图的默认动作里**。
  ⇒ M4 若未获开闸授权，**降级交付**为「服务端契约取证 + 探针脚本交付」并如实声明未取证项。
- **C19（⛔ 无生产后门）**：探针**不新增**任何注入口令 / 跳过开关 / 测试专用端点；走真实 UI + 真实对话 + 真实落库。
- **C20（降级声明）**：若生产账号不具备真实 drama 对话产出能力（skill 未装 / 额度不足 / 需人工对话）⇒
  M4 **降级交付**为「服务端契约取证 + 探针脚本交付」，并在报告中**如实声明未取证的部分**
  （spec §5 注；⛔ 不许把「脚本写好了」写成「链路跑通了」）。

- [ ] **Step 1: 写探针脚本骨架 + 取证项断言**（先落断言，再跑）
- [ ] **Step 2: 生产取证**（api/web 必须已到 P3 的 master sha；runtime 镜像 tag/digest 与 pod imageID 一致）
- [ ] **Step 3: 写取证报告**（逐项 PASS/FAIL + 未取证项如实标注）
- [ ] **Step 4: 独立 review**（对抗性复审：探针是否真在生产形态下取证，有无「测量窗口错位 / fixture 假红」）

---

## 交付与取证纪律（P3 专属）

- **合并 / 部署 / 生产取证需单独授权**（用户本轮已授权 1–4 步，但 P3 的合并仍需**明确确认**）。
- **stacked PR 拿不到 CI**（`ci.yml` 触发条件 `pull_request: branches:[master]`）⇒ 若 P3 分支 base 不是 master ⇒ 手工
  `gh workflow run ci.yml --ref feat/creation-chain-p3`；base 改回 master 后会自动触发。
- **并发合并期「PR CI 绿」可能背书旧 base** ⇒ 合并前 `gh pr view --json headRefOid,baseRefOid` 对齐 `origin/master`。
- **生产部署两条链独立**：`lnkpi-api`（docker）由 `deploy.yml` 触发；**pi-runtime（Helm/k8s）零自动部署** ⇒
  本轮若改了 `skills/**` ⇒ 必须手工 `gh workflow run runtime-deploy.yml --ref master -f tag=<短sha>`。
  ⚠️ `cancel-in-progress: false` 下**只保留最新 1 个 pending** ⇒ 派发后必须 `gh run list` 确认自己的 run 还在。
- **生产探针的 fixture 本身也会假红** ⇒ 部署前先跑同一探针留基线（记录 FAIL），部署后同一探针翻 PASS 才是真翻转证据。
- **判「已合并」**：squash 仓库用 `git diff --name-only origin/master <branch>` 为空 + `git status --porcelain` 为空。
- **master 恒等于 origin/master**；有未提交修改 ⇒ 先迁分支再 reset。

## 范围外（P3 明确不做）

- 渲染开关开启与成片交付（裁决 3）。
- 题材策略注册表（裁决 1）。
- 链内新增确认门 / 改变 S1 软门 / S4 冻结 / S7 执行三处硬门语义。
- 「链路自动派发 agent turn 产出各阶段产物」（spec §7 待裁决 1）—— P3 取**画布发现**路线；若要自动派发，须另立规格。
- 跨项目资产库、多用户协作、电影长片独立制片流程。
