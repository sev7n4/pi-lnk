# 剧本冻结 parked 遗留收尾：中间态消除 + 刷新徽标恢复

> 日期：2026-12-06 · 类型：规格（🟢 living，代码已实施，待 PR / CI / 合并） · 分支基线：`001b66ff`（#1067 已合并）
> 三判据结论：①等价物检索——`story.create` 仅本服务与 `StoriesService.create` 两处，无「建行即落锁」现成封装；question part 无「字段级补全」现成函数，②接线优先——两处都在既有函数内扩展，零新工具/新表/新通道，③禁造数禁自报——判据全部落在服务端 JSON + DOM 可观测事实。

## 1. 背景与根因（代码取证）

#1067 让剧本冻结在真实 UI 会话首次落锁闭环，但最终评审与父规格各留一处非阻断遗留。本刀收尾这两处，均属**结构性中间态/展示缺口**，非功能失效，故可独立成刀。

### 1.1 遗留①：`catch` 吞错留下「有 Story 未锁」中间态

- 位置：`apps/server/src/agent/script-freeze-projection.service.ts:73-95`。
- 现状：查无 Story → `tx.story.create({ userId,title,sessionId })`（空锁行，`:80-82`）→ `tx.story.update({ contentHash,lockedAt,lockedVersion:1 })`（`:87-90`）。`try/catch` 吞掉任何异常并返回 false（`:92-95`）。
- 缺口：若 `create` 成功、`update` 失败（极端 ORM/约束错误），异常被 catch 吞掉，外层 `persistCanvasData` 的 `$transaction`（`agent-canvas-tools.service.ts:4927`）仍照常 commit ⇒ 库里留下一条 `lockedVersion:null` 的 Story 行。下次同会话正文写入虽能再锁（`lockedVersion!==null` 幂等判断仍放行），但中间态客观存在；且 catch 掩盖了失败原因，只留一条 warn 日志。
- 判据：这是「先建空行后补锁」的**两步写**结构固有风险，不是异常分支补丁能根治的。

### 1.2 遗留②：刷新恢复路径丢 `plan/intent`，冻结徽标消失

- 位置：`apps/server/src/agent/pi-runtime/pi-events.ts:236-245` 与 `apps/web/src/components/agent/turnTimeline.ts:1487-1499`。
- 现状：#1066 已在 `AskUserQuestion`（`pi-events.ts:427-433`）与 `QuestionItem`（`turnTimeline.ts:28-35`）类型声明补 `intent?: 'script_freeze'`，实时 SSE 路径的 `ask_user` 事件因 `extractCanvasCommands` 原样透传 `questions`（`pi-events.ts:449-450,462-465`）而带 `intent`，徽标正常显示。
- 缺口在**刷新恢复路径**：
  1. `waiting_user` 事件的 questions 白名单 map（`pi-events.ts:238-243`）只透传 `id/question/options/multiSelect`，**不含 `intent`/`plan`**；
  2. 刷新后 `reconcileTimelineInterruption`（`turnTimeline.ts:1487-1499`）已有 question part 时，仅当 `questions` 为空才回填（`:1494`），已有 questions 则整体不更新（`:1497` return）⇒ 即便 state API（`pending-interruption.service.ts:217-239`，返回原始 `questionsJson` 含 intent/plan）带回了 intent，也不会补进已存在的卡。
- 结果：确认卡出现后刷新页面，「这是剧本冻结」徽标与内联方案丢失（卡的题面/按钮仍在，不影响回答动作）。父规格已声明该恢复路径范围外，本刀收尾。

## 2. 修复方案

### 2.1 遗留①：建行即落锁——把两步写合并为一次 `create`

`projectOnTextWrite` 查无 Story 且 session 存在时，**一次 `create` 直接带齐三列**：

```ts
story = await tx.story.create({
  data: {
    userId: session.userId,
    title: session.title,
    sessionId,
    contentHash: hash,
    lockedAt: new Date(),
    lockedVersion: 1,
  },
})
return true
```

- 指纹 `hash` 的计算（`:86`）必须上移到建行决策之前（正文已提取，hash 无副作用）。
- 删除后续 `if (story.lockedVersion !== null) return false` + `tx.story.update(...)` 两步——仅在「已有 Story」分支保留幂等判断（已有且已锁 ⇒ false，已有未锁 ⇒ update 落锁，维持旧会话兼容）。
- 结构：门判据 → 正文提取 → hash → 查 Story →（无）一次 create 带锁 /（有）幂等判断 + update → return true。零新增写者、零新表。
- `catch` 保留（fail-closed 语义不变），但因不再有「create 成功 update 失败」的两步窗口，吞错不再产生未锁中间态。

### 2.2 遗留②：白名单补字段 + reconciliation 字段级补全

1. `pi-events.ts:222-227` 的 `waiting_user.questions` 类型声明补 `plan` 与 `intent?: 'script_freeze'`；`:238-243` 的 map 透传两字段（沿用现有 `...(cond ? {k:v}:{})` 风格，与 `AskUserQuestion` 字段形状一致）。
2. `turnTimeline.ts:1487-1499` 的 existing 分支：把「仅 questions 为空才整体覆盖」改为**字段级补全**——对每个 existing question，若某字段（`plan`/`intent`）缺失而 state 侧对应项有值，则补上；`status` 与其余字段行为零改动。无对应项时保持现状。
3. 不新增事件类型、不改 state API、不改 DOM 模板——`AskUserCard.vue` 的徽标渲染（#1066 已加）读 `intent` 即自动恢复。

## 3. 零改动边界（binding）

- `isScriptFreezeApproved` 门判据、`sha256(content.trim()).slice(0,12)` 指纹算法、语义锚（按 `changedNodeIds` 取首个非空 text）、`data-test` 徽标文案：全部零改动。
- 不改 schema / migration / 写点调用方 / state API / DOM 模板 / pi-runtime 执行逻辑 / skill。
- 后端仅改 `script-freeze-projection.service.ts` 与其测试；前端仅改 `pi-events.ts`、`turnTimeline.ts` 与其测试。

## 4. 验收判据

| # | 判据 | 可观测证据 |
|---|---|---|
| 1 | 查无 Story + session 存在 → 一次 create 带齐 `contentHash/lockedAt/lockedVersion:1`，**无 update 调用** | server 单测：create mock 入参含三列、update mock 0 调用 |
| 2 | create 抛错 → catch 吞错返回 false，**不产生任何未锁行**（因无先行 create） | server 单测：create mock reject → false、无后续写 |
| 3 | 已有未锁 Story → 仍走 update 落锁（旧会话兼容） | server 单测：story 传入 lockedVersion:null → update 被调用 |
| 4 | 已有已锁 Story → 幂等跳过，零 create 零 update | server 单测 |
| 5 | `waiting_user.questions` map 透传 `intent`/`plan` | pi-events 层测试（若现有测试框架覆盖）或前端恢复测试 |
| 6 | 刷新恢复时已有 question part 缺 `intent` → 从 state 侧补全，徽标可恢复 | web 单测：reconciliation 后 question.intent==='script_freeze' |
| 7 | 字段级补全不覆盖已有非空字段、不改 status 逻辑 | web 单测：已有 intent 不被改、status 原样 |
| 8 | 全量测试无新增失败（server 4 例预存 generation-reaper 失败除外） | server + web 全量 |

## 5. 失败模式与不变量

- **不变量**：冻结是「一次成功写」——要么 Story 行带锁存在，要么不存在；不存在「有 Story 未锁」中间态（已有旧数据因兼容分支仍可收敛）。
- **不变量**：刷新前后确认卡语义一致——`intent` 丢失只影响徽标展示，不影响回答动作与服务端门判据。
- **失败模式**：极端 ORM 错误仍被 catch 吞掉返回 false（fail-closed，冻结不生效但画布正文已落库）——与 #1067 行为一致，本刀不改。
- **范围外**：`waiting_user` 的 `plan` 在部分旧事件里本就不存在，补全仅在 state 侧有值时发生；旧会话不回溯。
