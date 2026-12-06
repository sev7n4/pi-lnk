# 规格 · 剧本冻结 Story 存在性自愈（真实 UI 会话落锁根治）

> 日期：2026-12-06 · 类型：规格（待实施）
> 父规格：`2026-12-05-script-freeze-semantic-anchor-design.md`（语义锚，#1066 已上线）
> 状态：🟢 living（代码已实施，待 PR / CI / 合并）
> 取证基线：GitHub 权威 master `a30e1db7`（#1066 squash 合并点）+ 测试账号 `17279698698` 真实 UI 往返复测（会话 `cmxakxjpd0029t201n92wss50`）FAIL 实锤

## 1. 根因（生产实锤，非静态推断）

#1066 上线后，服务端 dist 行为断言 8/8 通过、门判据与语义锚全绿，但**真实 UI 会话往返复测仍 FAIL**：门条件与答复条件全中、正文确已写入，Story 仍无任何冻结记录——特性在真实链路里依旧是 no-op。

| 环节 | 事实 | 证据 |
|---|---|---|
| 徽标 + 门全中 | UI 确认卡渲染「这是剧本冻结」；重提议后点「开始执行」→ `waiting_user resolved reason=answered`，`answerJson={"plan_confirm":["execute"]}` 正确落库 | CDP `BADGE_OK at 116.8s`；服务端事件 seq 6978-6981 |
| 正文真写了 | agent confirm 后用 `set_node_text` 写入时间戳 id 节点定稿全文（10 节点） | 服务端事件 seq 7021/7022；语义锚工作正常 |
| 投影静默跳过 | `projectOnTextWrite` 在 `const story = await tx.story.findFirst({where:{sessionId}}); if (!story \|\| ...) return false` 处早退 | `script-freeze-projection.service.ts:64-65` |
| 会话无 Story | 生产库 784 个 Session 仅 5 个有 Story，且这 5 个的 `contentHash/lockedVersion` 全为 null；两个复测会话 `stories=0` | CVM 只读 SQLite 实查（2026-12-05） |
| Story 唯一创建入口 | `StoriesService.create`（`POST /stories`）才建 Story 并绑定 sessionId；UI 新建会话走 `POST /sessions`，**不建 Story** | `stories.service.ts:15-44` |

**结论**：这是继「字面锚 `text-1`」「producer 写错字段」之后的**第三层结构缺口**——前两刀修好了「写哪个节点、写哪个字段」，但投影的前提「存在 Story 行」在真实会话里从未成立。dist 断言只证明「给定 Story 行时逻辑正确」，未证明真实 producer 路径会产生 Story 行。

**用户已拍板（2026-12-06）**：采用**方案 1「投影内自愈补建 Story」**——`projectOnTextWrite` 查无 Story 时，用该 Session 的 `userId` + `title` 现场 `create` 一条绑定 `sessionId` 的 Story 行，再照常落锁。不改 schema、不改 UI、不改门判据、不改指纹算法。

## 2. 第一原则：等价物检索结论表

> 声明：新增判据/工具/字段/引擎前必须先过三判据（等价物检索 / 接线优先于新建 / 禁造数禁自报）。本规格逐项结论如下。

| 候选承载点 | 检索结论 | 判定 |
|---|---|---|
| `Session.userId` / `Session.title`（`schema.prisma:341-346`，均必填/有默认值） | 已存在，且 `Session` 与 `Story` 有 `stories[]` / `sessionId` 双向关系 | ✅ **复用**：自愈建行的两个字段从 Session 现成读取，无需新增字段或 migration |
| `tx.story.findFirst({where:{sessionId}})`（投影服务:64） | 已存在，是「Story 是否已绑定本会话」的权威查询 | ✅ **复用**：查无结果即触发自愈，不新增查询键或状态标记 |
| `prisma.story.create`（`stories.service.ts:34` 已在用；`Story` 模型 `userId/title/sessionId` 齐备） | 已存在的 ORM 入口；投影在事务 `tx` 内可直接调 `tx.story.create` | ✅ **接线优先**：复用现有模型与 ORM，不新增端点/工具/schema |
| `isScriptFreezeApproved(gate)`（投影服务:35） | 已存在，门 + 答复 + intent + 无 note 四项判定齐备，生产实证全中 | ✅ **复用**：门条件零改动，自愈只在门 approved 后发生 |
| `Story.lockedVersion !== null` 幂等（投影服务:65） | 已存在，非 null 即跳过 | ✅ **复用**：自愈建行后照常走幂等，不引入新计数器 |
| 指纹 = `sha256(content.trim())` 前 12 hex（投影服务:75） | #1065 既有算法，语义锚已验证 | ✅ **复用**：指纹输入与算法零改动 |
| 在 `POST /sessions` 侧建 Story（方案 2） | 需改会话创建链路；并非所有会话都是剧本创作会话，会造出无用 Story | ❌ 驳回：改动面跨到会话创建，且造无用数据 |
| 冻结改存独立表 / session 列（方案 3） | 需 migration；下游 skill 依赖 Story 取 IP bible，反增接线成本 | ❌ 驳回：违背「吃满上游、不重复造轮子」 |
| 新端点 / 新工具 / 新 DB 列 / `manifestKey` 语义标记 | 需 migration 或新工具面；与总纲「零新增审核设施」验收冲突 | ❌ 驳回 |

## 3. 契约设计

### 3.1 自愈分支：投影内查无 Story 即建行

在 `projectOnTextWrite` 现有流程中，仅替换「Story 存在性」这一段：

**现状**（投影服务:64-65）：
```ts
const story = await tx.story.findFirst({ where: { sessionId } })
if (!story || story.lockedVersion !== null) return false
```

**改为**：
```ts
let story = await tx.story.findFirst({ where: { sessionId } })
if (!story) {
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: { userId: true, title: true },
  })
  if (!session) return false
  story = await tx.story.create({
    data: { userId: session.userId, title: session.title, sessionId },
  })
}
if (story.lockedVersion !== null) return false
```

**判定条件（全部满足才落锁）**：
1. 门 approved：`isScriptFreezeApproved` 为真——**零改动**；
2. 正文存在：本次 `changedNodeIds` 中按序取第一个 `type==='text'` 且 `content.trim()` 非空的节点——**零改动**；
3. Story 存在性：查有则用、查无则从 Session 自愈建行再锁；Session 不存在则 fail-closed 返回 false；
4. 幂等：`lockedVersion !== null` 跳过——**零改动**。

**关键次序**：正文存在性判定（步骤 2）必须在自愈建行（步骤 3）**之前**——避免 prompt-only / 空白写入也造出空 Story 行。实现时把现有 `content` 提取循环上移到自愈分支之前。

### 3.2 事务与幂等

- 自愈 `create` + 落锁 `update` 均在调用方已开启的同一个 `tx` 内（写点 `persist` 事务），任一步失败整体回滚，不会留下「有 Story 行但没锁」的中间态。
- 并发两写入：SQLite 事务串行；第二个写入者进来时 `findFirst` 已能看到第一行（且 `lockedVersion` 非 null）→ 幂等跳过。不引入唯一约束或新锁。
- 自愈建行只带 `userId/title/sessionId` 三个必要字段；`synopsis` 走默认 `''`、`episodeCount` 默认 1、`contentHash/lockedAt/lockedVersion` 由后续 `update` 落值——与 `StoriesService.create` 的种子行字段集一致（不含 coverUrl 等非必要字段）。

### 3.3 不改的部分（边界）

- 门判据 `isScriptFreezeApproved`：零改动。
- 指纹算法与锚点语义：零改动（#1066 语义锚保持）。
- schema：零 migration（`Session`/`Story` 字段与关系已齐备）。
- UI / 确认卡徽标：零改动（#1066 已上线「这是剧本冻结」）。
- pi-runtime：零源码改动（本刀只改 apps/server）。
- 上游 producer（drama skill v0.3.0）：零改动。

## 4. 验收判据

| 场景 | 期望 | 证据形态 |
|---|---|---|
| 有 Story 行且未锁 | 落锁（既有路径不变） | 单测：`tx.story.update` 被调用，`contentHash/lockedVersion=1` |
| 无 Story 行 + 有正文 + Session 存在 | **自愈建行并落锁** | 单测：`tx.story.create` 入参 `{userId,title,sessionId}`，`update` 落锁；生产 UI 复测：Story 从 0→1 且三列非空 |
| 无 Story 行 + Session 不存在 | fail-closed，不建行不落锁 | 单测：`create`/`update` 均 0 调用 |
| 无 Story 行 + prompt-only/空白正文 | 不建行不落锁（次序判据） | 单测：`create`/`update` 均 0 调用 |
| Story 已锁（`lockedVersion=1`） | 幂等跳过，不建行不覆盖 | 单测：`create`/`update` 均 0 调用 |
| 门未 approved / 带 note | 不建行不落锁（门先行） | 单测复用既有门判据用例 |

## 5. 失败模式（六项）

1. **次序错**：先建行再判正文 → prompt-only 也造空 Story。判据：正文提取在自愈之前。
2. **Session 查不到仍硬建**：`userId` 取自空对象 → ORM 抛错或脏数据。判据：`!session` 时 fail-closed。
3. **幂等破坏**：自愈分支绕开 `lockedVersion !== null` → 重复锁。判据：自愈后仍走幂等判断。
4. **门判据旁路**：自愈在门判据之前 → 未批准也建行。判据：自愈只在门 approved 之后。
5. **指纹漂移**：自愈分支重算 hash 用不同字段 → 与既有不一致。判据：hash 代码零改动。
6. **UI 假阳性**：dist 断言绿但真实会话仍无 Story（本轮已踩）→ 必须以生产 UI 往返 Story 落锁为终判据，dist 断言只作及格线。

## 6. 等价物检索结论（三判据汇总）

- **等价物检索**：Session 已有 userId/title、Story 已有 create/findFirst/lockedVersion、门判据与指纹算法齐备——无新增设施需求。
- **接线优先于新建**：复用 `tx.session.findUnique` + `tx.story.create`，不新增端点/工具/schema/migration。
- **禁造数/禁自报**：自愈建行是**服务端基于真实 Session 事实的确定性动作**，不采信模型自报；验收只认生产 Story 三列非空 + UI 往返，不认 dist 断言自报。

## 7. 父规格关系与遗留边界

- 父规格 #1066 的 `waiting_user` 恢复路径丢 `plan`/`intent` 缺口，本刀明确不修（不在本刀范围）。
- 本刀不触碰审核回路刀 1 的 note/revise/proposal 路由（#1064 已上线）。
