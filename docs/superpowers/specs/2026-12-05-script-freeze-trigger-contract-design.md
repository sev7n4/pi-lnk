# 规格 · 剧本冻结触发契约（确认卡「这是剧本冻结」标识 + 服务端自动投影）

> 日期：2026-12-05 · 类型：docs-only 规格，**停审阅 gate**
> 父规格：`2026-12-05-series-git-workflow-design.md`（剧集版 Git 工作流总纲，刀 1 批次 B）
> 状态：🟢 living（已实施，待 PR / CI / 合并）
> 取证基线：GitHub 权威 master `7804f660515a22a626f65f1b346af85b9f126cdc`（刀 1 #1064 squash 合并点）

## 1. 根因（master `7804f660` 取证）

刀 1 批次 A 已把六卡点的对话 answer + 意见回路接通（`note` 全链透传、`revise` 结算、前端 proposal 对话路由，PR #1064 已上线）。但**确认①「冻结剧本」仍无写者**：剧本正文落在画布 `text-1` 节点上，Story 表却没有任何动作把「剧本已定稿」这件事写进锁定列。

| 缺口 | 证据 |
|---|---|
| Story 三列存在但无写者 | `apps/server/prisma/schema.prisma:334-336`：`contentHash` / `lockedAt` / `lockedVersion` 列在；`StoriesService` 仅 `list/create/findOne`（`stories.service.ts:15-52`），全仓零 `update` 写这些列 |
| 剧本文本节点是种子节点 | `stories.service.ts:25-27`：建剧时硬编码 `id:'text-1', type:'text'`，`data.prompt = synopsis ?? title` |
| `propose_plan` 的 `execute` 是通用确认 | `propose-plan.ts:101` 题面固定 `id:"plan_confirm"`；`149-157` 只按 plan_confirm 值置 gate，无法区分「这是剧本冻结确认」还是「拆集确认」或「任意多步方案确认」 |
|  Later 门无事实可判 | 总纲 §3.2：剧本冻结应走 `Story.lockedVersion / lockedAt / contentHash`；无写者 ⇒ 溯源链在剧本段断裂 |

**用户已拍板（2026-12-05）**：采用方案 B（服务端在剧本 text 节点写点按 Story 关联自动投影），身份锚取「`Story.sessionId` 关联到该 session + 节点 id 精确匹配 `text-1`」（而非按 type 推断第一个 text 节点）。

## 2. 第一原则：等价物检索结论表

| 候选承载点 | 检索结论 | 判定 |
|---|---|---|
| `propose_plan.scope`（`inScope/outOfScope`，`propose-plan.ts:59-66`） | 既有结构化字段，但语义是「给用户看的范围校准文案」，模型随口可写、非机器可判 | ❌ 语义错配 |
| `PendingInterruption.kind` 列（`schema.prisma:493`） | 列在，但 `openGate` 两处竞争写（`agent.service.ts:4015` 不带 kind、`:4173` 带 `toolName`），且已存在行**不更新 kind**（`pending-interruption.service.ts:107-114`） | ❌ 不可靠且语义=工具名 |
| `waitForUser` 的 `meta`（`pending-registry.ts:79`） | 仅 runtime 内存；`onSettled` 广播不带 meta（`index.ts:78`） | ❌ 服务端 durable 层拿不到 |
| 新增 DB 列 / 新增冻结工具 / 新端点 | 需 migration、需 skill 引导、与批次 A「零新增审核设施」验收（总纲 §5.6）冲突 | ❌ 驳回 |
| **question 对象加 `intent` 字段** | `extractCanvasCommands`（`pi-events.ts:483`）只校验 type、questions 整份透传；`openGate({questions})`（`agent.service.ts:4015`）把 questions 落进 `PendingInterruption.questionsJson`（`pending-interruption.service.ts:99`） | ✅ **采用**：零 schema 变更、前端零改动，与批次 A 的 `note` 同构（借现成 JSON 列穿透） |

## 3. 契约设计（已拍板，本规格不再提供候选项）

### 3.1 标识声明（runtime 侧）

- `propose_plan` 工具参数新增**可选**枚举 `intent`，闭集当前只含 `"script_freeze"`（未来其他卡点若需标识，另行闭集扩展，禁止自由字符串）。
- 传入时：question 对象（现 `id:"plan_confirm"` 那个，`propose-plan.ts:101`）多带 `intent: "script_freeze"`；不传时 question 对象逐字不变（老会话、其他确认卡零回归）。
- **producer 契约（终审修订，必须落地）**：`skills/drama-script-writing/SKILL.md` 为 confirmed script freeze 的**唯一 producer**——QA 闸门全 PASS 后才可调用 `propose_plan` 并显式传 `intent:"script_freeze"`；确认卡于是带「这是剧本冻结」标识。用户 `execute` 且无 note 才落 `text-1.data.content`；带 note 或非 execute 一律重提议，不落正文、不声称已冻结。其他 `propose_plan` 调用不传此参数。
- 只加 runtime 参数、不改 skill = **无写者**，视为本契约未完成；终审据此拦下前版实现。

### 3.2 穿透链路（不改任何中间层）

```
propose_plan(intent:"script_freeze")
  → question.intent（propose-plan.ts 的 canvasCommands）
  → tool_execution_update 快照 → extractCanvasCommands（pi-events.ts:483，questions 整份透传）
  → openGate({questions})（agent.service.ts:4015）
  → PendingInterruption.questionsJson（已有 JSON 列，零 migration）
```

### 3.3 消费：双条件判定（服务端写点，方案 B 落点）

剧本正文是**确认后**才由 agent 写进 `text-1` 的，因此冻结发生在「正文真正落盘那一刻」，抓到的才是真实内容指纹。两条件同时成立才投影：

1. **确认事实锚**：该会话存在一条门满足——`questionsJson` 含 question 的 `intent === "script_freeze"`，`status === "answered"`，`answerJson["plan_confirm"]` 含 `"execute"`，且 **`answerJson.__note` 不存在**（带意见=提修改=不冻结，与批次 A 的 `revise` 语义一致）。
2. **身份锚**：本次落盘的是该 Story 关联 session 的节点 `id === "text-1"`（`Story.sessionId` 关联 + 精确 id 匹配，已拍板）；`Story.sessionId` 为空则 fail-closed。

同时满足时，以 `text-1` 的**正文 `data.content`** 确定性计算内容指纹（终审修订：画布唯一渲染正文的字段是 `data.content`，`CanvasNodeText.vue:149`；`data.prompt` 是已下线的旧标题字段，`stories.service.ts:28` 种子只写 prompt 不写正文，绝不能当指纹锚；禁采信模型自报），在同一服务端写点事务内投影：

- `Story.contentHash = contentHash(content)`
- `Story.lockedAt = now`
- `Story.lockedVersion = 递增整数`（既有列是 int；从 null 起为 1）

门快照取「该会话最近一条 answered 门」（`orderBy createdAt desc`，`status:'answered'`）；一行即可判，不需要全表扫描。冻结发生在正文落盘那一刻，之后新增的确认卡不改变已锁事实（`lockedVersion` 非空即跳过）。

### 3.4 写点选型（取证后的诚实落点）

服务端画布写入有两条独立路径，**无公共收口**：

| 路径 | 位置 | 是否挂投影 |
|---|---|---|
| agent 画布落盘 | `agent-canvas-tools.service.ts:4910 persist` | ✅ 主写点——剧本正文由 skill 经 agent 工具写入，这是正文落盘的权威路径 |
| 客户端 PATCH | `sessions.service.ts:139 patchCanvas` → `applyCanvasActions`（`:178`） | ❌ 不挂（见 §5 诚实边界） |

投影逻辑与 `canvas-op-write.ts` 的治理纪律同构：事务内读最新 → 判定 → 与画布写同事务写 Story 列，避免「事务外读快照」的丢更新窗口。

## 4. 失败模式（全部 fail-closed）

| 场景 | 行为 |
|---|---|
| 用户带 `note` 回复确认卡 | 不冻结（意见≠授权，批次 A `revise` 语义） |
| 门 `status` 为 timeout / aborted / expired | 不冻结 |
| 写点不是 `text-1`（含 drama skill 产出的 EP01 等新建 text 节点） | 不冻结；producer 必须把定稿正文同步写回种子 `text-1.content` |
| `text-1` 只有 `data.prompt`、没有 `data.content`（种子形状）或 content 空白 | 不冻结；标题/梗概不算定稿正文 |
| `Story.sessionId` 为空 / 找不到 Story | 不冻结 |
| `questionsJson` 解析失败 / 无 `intent` | 不冻结 |
| 重复落盘 / 已存在 `lockedVersion` | 幂等，不覆盖已冻结事实 |
| 正文与已锁 `contentHash` 不同（冻结后又改稿） | **不自动重锁**；需用户重新走一次确认①（总纲「不可变历史」原则） |

## 5. 诚实边界

- **客户端直改 text-1 不触发冻结**：用户手动在画布编辑 `text-1` 走 `patchCanvas`，不挂投影（§3.4）。冻结事实只由 agent 正文落盘路径产生，这是方案 B 的确定性边界；若产品后续要求手动编辑也锁定，属新拍板项。
- **不新建 workflow 引擎、Episode 表、新工具、新端点、新 DB 列**；复用 `/answers`、`PendingInterruption.questionsJson`、`Story` 既有列与 `contentHash` 纯函数。
- **不承诺门可判**：本 spec 只补「剧本冻结写者」；后续门能否判仍依赖刀 2/3 的版本链与 role 契约（总纲 §4）。
- **`intent` 闭集只一个值**：不开放自由字符串，避免模型自造标识绕过确认门（第一原则第 3 条禁造数）。
- 冻结内容是 `text-1.data.content` 的指纹（终审修订）——`prompt` 是标题/旧字段，不进指纹；若正文再次迁移字段（如结构化剧本节点），投影判据与 producer 两者须同步修订，不能静默沿用旧字段。
- **客户端直改 text-1.content 仍不触发冻结**（走 `patchCanvas`），producer 只经 agent 落盘路径；手动编辑要锁定属新拍板项。
- **drama skill 未带 `intent` 调 `propose_plan`，或带 intent 但不写 `text-1.content`**：链路可通电但无冻结事实，视为契约违约；终审已据此拦下前版。

## 6. 验收标准（供后续 plan 展开）

1. **零 schema 变更**：`git diff` 无 `prisma/schema.prisma`、无 migration。
2. **零回归**：不传 `intent` 的所有 `propose_plan` 调用题面、答案键 `plan_confirm`、tool_result 逐字不变。
3. **正例**：drama skill QA PASS 后带 `intent:'script_freeze'` 调 `propose_plan` → 确认卡带「这是剧本冻结」标识 → 用户对话回 `execute`（无 note）→ agent 写 `text-1.data.content` → `Story` 三列同事务落库，contentHash 与该正文确定性一致。
4. **反例全覆盖**：§4 八种失败模式各有断言；尤其带 note 回复、只有 `prompt` 无 `content`、冻结后改稿三条。
5. **幂等**：同一次冻结重复落盘 / 重复结算，`lockedVersion` 不递增、事实不被覆盖。
6. **可溯源**：从 `Story.lockedVersion` 能反查到那条 `intent='script_freeze'` 的 `PendingInterruption`（threadId + callId），满足总纲 §5.3「事实可追溯、不依赖模型自报」。
7. **producer 存在性**：`skills/drama-script-writing/SKILL.md` 含显式 `intent:"script_freeze"` 调用步骤 + `set_node_text(node_id:"text-1", content:...)` 冻结落笔步骤；两者缺一即视为未完成（终审门禁）。

## 7. 自审记录

- **第一原则**：§2 逐项检索 5 个候选，4 个驳回、1 个采用；零新表、零新工具、零新端点、零 migration。
- **拍板对齐**：方案 B 与身份锚「前者」均为用户 2026-12-05 明确拍板，规格不重复提供候选项；§3.4 写点选型是取证后的实施细节，不推翻拍板。
- **事实纪律**：所有行号锚定 GitHub 权威 master `7804f660`；「无公共收口」「三列无写者」均给反向对照（两条写点路径 / `StoriesService` 方法清单）。
- **范围检查**：单一契约（确认卡标识 + 自动投影），可由一份实施计划覆盖；刀 2/3/4 不在本 spec 内。

## 8. 实施结果（本地实施，待 PR / CI / 合并）

> 以下数字仅来自本地已提交的 Task 1–3 报告；未跑 CI / 全量回归，不在此声称未实测的数字。
> **终审修订说明**：下列 Task 1/2 的 runtime intent 与判定纯函数仍有效；Task 3 的正文锚（`data.prompt`）已被 §3.3 修订为 `data.content`，且前版缺 drama skill producer。修订见 `docs/superpowers/plans/2026-12-05-script-freeze-anchor-and-producer-fix.md`，其数字另行回填；不得把本节前版数字当最终交付证据。

- Task 1（`946c277`，`feat(script-freeze): propose_plan 增加可选 intent 闭集标识`）：`services/pi-runtime/src/tools/propose-plan.test.ts` 全文件测试 **11/11 pass**（`node --import tsx --test --test-concurrency=1`）；`services/pi-runtime` 下 `npx tsc --noEmit` exit 0。传 `intent:"script_freeze"` 时 question 顶层带标识；不传时 `intent` 键不出现、question 逐字不变。
- Task 2（`ca60443`，`feat(script-freeze): 冻结判定纯函数与 fail-closed 反例测试`）：`apps/server/src/agent/script-freeze-projection.service.test.ts` **5/5 pass**（vitest 单文件；fail-closed 反例覆盖坏 JSON、无 intent、带 note、非 answered、`plan_confirm` 不含 `execute`）。
- Task 3（`d0fed06`，`feat(script-freeze): agent 落盘事务内投影 Story 锁定三列`）：同一投影测试文件 **9/9 pass**（纯函数 5 例 + 投影 4 例）；画布回归 `agent-canvas-tools.service.test.ts` + `agent-canvas-tools.set-node-content.test.ts` **159/159 pass**；`apps/server` 下 `tsc --noEmit -p tsconfig.json` exit 0。投影在 `persist()` 的同一 `tx` 内执行，`@Optional()` 注入缺失时既有手工构造路径零行为变化。
- 零 schema 变更：`git diff --name-only 6973d18..d0fed06` 仅涉及 `services/pi-runtime/src/tools/propose-plan.ts`、`services/pi-runtime/src/tools/propose-plan.test.ts`、`apps/server/src/agent/script-freeze-projection.service.ts`、`apps/server/src/agent/script-freeze-projection.service.test.ts`、`apps/server/src/agent/agent-canvas-tools.service.ts`、`apps/server/src/agent/agent.module.ts`；无 `prisma/schema.prisma`，无 migration。
- 前版已知缺口（终审定性为**契约未完成**，不是可接受边界）：前版投影锚取 `text-1.data.prompt`，但画布正文唯一渲染字段是 `data.content`（`CanvasNodeText.vue:149`），且 `drama-script-writing` 无 `propose_plan(intent:'script_freeze')` producer。已由 §3.1/§3.3/§5 修订 + 配套计划收口。
- 范围收口：本任务仅做文档状态回填、索引同源重生成与文档门禁；未 push / 未开 PR / 未合并，CI 与全量回归数字不在本规格内声称。

### 终审修订实施结果（Task 1–3，本地实测）

> 以下只记本刀已提交的改动与实测数字；未跑 CI、未做生产验证，不声称未实测数字。取证基线仍为 `7804f660`。本节数字为最终交付证据，前面前版 §8 数字不得当作最终结论。

- Task 1（规格改稿，`6a3093b` `docs(script-freeze): 修订正文锚为 content 并补 skill producer 契约`）：docs-only；§3.1 producer 契约、§3.3 `data.content` 锚、§4/§5/§6/§8 同步修订，无测试、无 schema 改动。
- 计划测试计数更正（`0259f5f` `docs(script-freeze): 修正计划测试计数为 10/10`）：docs-only；把计划里的 11/11 更正为实测 10/10。
- Task 2（投影正文锚，`5b63599` `fix(script-freeze): 冻结指纹锚改用 text-1.data.content`）：TDD RED 阶段 2 失败（content 正例被拒、prompt-only 被误接受）；GREEN 阶段 `script-freeze-projection.service.test.ts` **10/10 pass**；画布回归 `agent-canvas-tools.service.test.ts` + `agent-canvas-tools.set-node-content.test.ts` **159/159 pass**；`tsc --noEmit -p tsconfig.json` exit 0。哈希输入只取 `text-1.data.content.trim()`，无 prompt fallback。
- Task 3（drama skill producer，`b4c1471` `feat(drama-script-writing): 补剧本冻结确认 producer`）：改前两条 producer 字符串缺失断言 exit 0；改后三条 grep 断言（`intent:"script_freeze"`、`set_node_text(node_id:"text-1", content:`、`^version: "0.2.0"$`）均 exit 0；`verify-claims: 7/7`（实施者与复核各一次）、`verify-links` exit 0。未跑 skill e2e，不声称该数字。
- 零 schema 变更：全链 `git diff --name-only 5d73004..HEAD`（本地可用基线；权威 `7804f660` 对象不在本 worktree）不含 `prisma/schema.prisma`、不含任何 migration；runtime `intent` 与事务内投影沿用前版已提交实现（`946c277` / `d0fed06`），本刀未重做。
- 状态：规格与实现已同源；本刀未 push / 未开 PR / 未合并 / 未部署 / 未做生产验证，待 PR / CI / 合并另行取证。
