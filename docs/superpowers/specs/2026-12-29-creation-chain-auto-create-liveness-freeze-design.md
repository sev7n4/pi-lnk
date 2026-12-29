# 七步链 · 自动建链 / 活性判活 / 冻结事实核验 设计规格（2026-12-29 用户裁决落地）

> 日期：2026-12-29 · 分支：`feat/creation-chain-m4-prod-verify`
> 上游：[P3 规格](./2026-12-28-seven-step-chain-p3-design.md) §7 第 6/8/9 条 · [M4 生产取证报告](../../ops/2026-12-29-creation-chain-m4-ui-verify.md) §11/§12
> 本规格承接用户 2026-12-29 21:11「按建议推进」裁决，把 M4 暴露的三类缺陷从「登记待裁决」落成**设计契约**。
> **2026-12-29 23:55 生产取证修订**：PR #1181 合并部署后真实 UI 取证发现当前 `drama-script-writing` 参数卡把「单集格式/时长」题生成成 `id='duration'`（旧卡为 `id='format'`）⇒ 原 `id==='format'` 单值判据漏触发；§1/§4.1 已扩展为结构化 id 闭集 `format`/`duration` ∪ 题面+选项语义判据，A7-6/A7-7 补真实形状判据（修复分支 `fix/creation-chain-param-card-duration`）。

---

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**以 `assets/` 下的 SVG 附件承载（相对路径引用）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 自动建链 → 活性判活 → 可逆停滞的状态机 | §4.2 | 验收「墙钟判死已废止、产物到位即自愈」的唯一状态口径 |

---

## 1. 第一原则（吃满上游、不重复造轮子）

**任何新增判据 / 字段 / 引擎，立项前必须回答三条**：① 等价物检索；② 接线优先于新建；③ 禁造数 / 禁自报。

本设计**零新增数据库列、零迁移、零新增服务端接口、零新增 agent 工具**。逐项等价物检索结论：

| 需求 | 检索到的既有等价物 | 结论 |
|---|---|---|
| 「用户在做短剧」的结构化判据 | `skills/drama-script-writing/SKILL.md` 步骤 1 的 `ask_user` 参数卡（生产 DB `PendingInterruption` 实录：旧卡 `id:'format'`，当前卡 `id:'duration'` + 题面「单集时长按哪种标准？」+ 选项 `60–90 秒/集 快节奏短剧` / `60-90s`；`answerJson[该题 id]` 非空数组） | **接线**：以该结构化回答为建链触发点（id 闭集 `format`/`duration` ∪ 题面+选项语义判据），⛔ 不做用户提示词关键词猜测（P3-M1 复审已否决） |
| 建链事务与 S1 完成判据 | `creation-chain.controller.ts` 的 `GET :sessionId?create=true` 事务块（`storyProjectGateError` + `compilePlan` + `S1 done`） | **下沉复用**：抽成 `CreationChainService.createForSession()` 单一 producer，控制器与自动建链都调用它 |
| 链格式 `format` | `parseChainFormat()` 缺省 `drama_short`；`ChainFormat` 两档 stages/gates 逐字段相同，只差篇幅镜像 | **接线**：沿用缺省，⛔ 不自造「短剧/漫剧/短片 → drama_short/drama_long」的臆测映射 |
| agent 是否还在产出 | `AgentEvent`（按 `threadId` 的最新 `ts`/`createdAt`）、`PendingInterruption`（`status='pending'` + `expiresAt`）、`Session.updatedAt` | **接线**：三份既有账本组合判活，⛔ 不新建心跳/探活机制 |
| 剧本冻结事实 | `Story.lockedVersion` / `Story.contentHash`（既有列）；`projectOnTextWrite` 内的 `sha256(...).slice(0,12)` | **接线**：抽 `computeScriptFreezeHash()` 单一哈希口径，发现路径只读核验，⛔ 不另写一份 hash 逻辑 |
| 停滞后的用户可见性 | `CreationChainStage.detail` + `chainView`（适度补发 detail/reason 供侧栏展示） | **接线**：不改表结构 |

---

## 2. 用户裁决（2026-12-29 21:11）

| # | 裁决 | 边界 |
|---|---|---|
| **0** | **撤掉画布上的起步链路 UI**（`creation-chain-format` 下拉 + `creation-chain-start` 按钮）；链改由 **skill 参数卡的 `format` 回答自动建立**；链的全部记账/核验价值保留 | 「进度条是否挪出画布」**单独裁决**，本规格不迁；AC-9「商业/纯生成画布不静默建链」保持 |
| **1** | **废掉 30 分钟墙钟上界**；改用活性事实判活；`needs_repair` 可逆 / 停滞交回用户；画布无变化宽限窗口 = **10 分钟**（仅在 agent 已收工、无活门时生效）；门过期要可见 | 不改 `ask_user` 的 120 秒门本身；agent 侧「门过期后自动重问」独立修 |
| **2** | **S4 冻结改为「单一写者 + 读事实」**：写定稿路径仍是唯一冻结 producer；链只核验「已锁定且指纹一致」，区分 `script_not_frozen` 与 `script_modified_after_freeze` | 不改写路径的锁定时机与语义 |
| **3** | **合并 PR #1181**（修空 body → TypeError 的方向无关真 bug），与本次改动**同一发布窗口部署**；不单独部署 #1181 | #1181 只走 `deploy-web` job，api 镜像不重建 |

---

## 3. 问题与根因（生产实证）

### 3.1 C1 重审：链是观察者，不是驱动者

`creation-chain.service.ts` 的发现路径注释写明「**只核验、不代写**」「发现不是重跑」；真正驱动 agent 产出七步产物的是 `skills/drama-script-writing/SKILL.md`。建链的唯一硬门是「本用户的 Story 归属本 session」（结构性事实，用户建项目即成立）；`CreationChain.sessionId` 为 `@unique` ⇒ 一个 session 只有一条一次性进度记录。

而 `CreationChainStrip` 在无链态渲染的「篇幅下拉 + 启动按钮」，与 skill 步骤 1 参数卡里的 `format` 问题是**同一个决策问两遍**。⇒ 该 UI 不具备产品必要性，且违反「画布只放产出物」。

### 3.2 C8：超时根因不是 agent 慢，是墙钟猜人的耐心

第一轮生产链 `cmy8j87zp00urnt01y9qgkavb` / session `cmy8izza900u4nt01h59lkzcp`：

| 时刻 (UTC) | 事实 |
|---|---|
| 09:57:15 | 建链（S1 done，S2 pending） |
| 10:15:21 | 用户消息进入 |
| 10:16:01 | agent 发参数卡 `genre / format / platform / creative` |
| 10:18:01 | 门**静默过期**（`status='expired'`，用户无提示） |
| 10:19:32 | agent 回合收束 |
| 10:19:32 → 10:27:49 | **8 分 17 秒无人操作** |
| **10:27:16** | **链判死** `stage_artifact_timeout`（建链 +30.02 分钟） |
| 10:27:49 | 用户消息"继续，重新问一次" |
| 10:28:00 / 10:29:03 | 两道门被秒答 |
| **10:29:59 / 10:30:24** | **大纲 / 梗概落地（链死后 2.7 / 3.1 分钟）** |
| 终态 | 链永久 `needs_repair`；产物全部到位也不认 |

⇒ 三层根因：①链用墙钟猜人的耐心，区分不了「在写 / 在等人 / 已收工」；②门静默过期；③`needs_repair` 无主人（唯一重入端点走 stale→autoRerun→执行器零调用方→二次判死）。

### 3.3 C9：同一返回值在两处含义相反

`ScriptFreezeProjectionService.projectOnTextWrite` 在 `story.lockedVersion !== null` 时返回 `false`。
- 写路径（`agent-canvas-tools.service.ts`）**忽略返回值** ⇒ `false` = 「正常，没什么要做的」。
- 链路径（`creation-chain.service.ts` 两处）把 `false` 当**致命** ⇒ 抛 `ChainFreezeProjectionError` ⇒ `needs_repair`。

skill 步骤 7 明确写「用户确认后第一件事 `set_node_text` 写定稿（确认后的第一份正文写入即冻结锚，服务端自动投影）」且标「唯一的冻结 producer」⇒ 写路径先锁是**预期行为**，链再投影是**违反单一写者**。

生产实证：第二轮链 `cmy8kmpl601svnt011pwoj16t` 的 `Story.contentHash=e56035b650a8` 与首个 `EPnn 剧本` 节点（`text-1798540775615-22`，204 字）的 `sha256(content.trim()).slice(0,12)` **逐字相等**，证明冻结事实完全成立，仅因重复投影判死。

---

## 4. 架构与契约

### 4.1 自动建链（0 号）

**唯一触发点**：`POST /api/agent/sessions/:sessionId/answers` 成功返回后，服务端调用 `CreationChainService.autoCreateFromParameterAnswer(sessionId, userId, threadId)`：

1. `CreationChain.findUnique({ where: { sessionId } })` ⇒ 已有链则直接返回（`@unique` 幂等）。
2. 读 `PendingInterruption`：`threadId = threadId || sessionId`、`status='answered'`、按 `createdAt desc` 取最近一条；要求 `questionsJson` 数组含「单集格式/时长」结构化题：id ∈ `{format, duration}`（生产实测旧卡 `format` / 当前卡 `duration`）或题面含「格式/时长/形式」且选项含 `60–90 秒/集` / `短剧` / `漫剧` / `短片` 等时长规格；且 `answerJson[该题 id]` 为非空数组 ⇒ **结构化事实，零用户提示词关键词猜测**。
3. 校验 `Story` 归属（与既有 `storyProjectGateError` 同一口径：`findFirst({ where: { sessionId, userId } })`）⇒ 无 Story 则静默返回，不建链（AC-9 保持）。
4. 调 `createForSession(sessionId, userId, 'drama_short')` —— 从控制器抽出的**单一建链 producer**（同一事务、S1 随建链 `done`、currentStage=S2、`runner.register`）。

**web 侧**：
- 删除 `creation-chain-format` 下拉、`creation-chain-start` 按钮、`startChain()`、`selectedFormat`、`canStart`、`loadStoryProject()` 的启动入口职责；`stripVisible` 收窄为「有链或加载失败」⇒ **无链的非剧情画布与剧情画布都不再渲染任何起步 UI**。
- `creationChainApi.get()` 仍保留可选 `{create,format}`（探针与既有 API 契约不改），但 web 组件只读调用。

### 4.2 活性判活与可逆停滞（1 号）

**废止** `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`（30 分钟墙钟）与 `decideChainStep` 的 `stageArtifactWaitTimedOut` / `chainUpdatedAtMs` 超时分支。

**活性判据**（`CreationChainService.readLiveness(sessionId, nowMs)`，纯读既有三份账本）：

| 事实 | 来源 | 语义 |
|---|---|---|
| `liveGate` | `PendingInterruption` 最新 `status='pending'` 且 `expiresAt > now` | agent 在等用户 ⇒ **不判停滞** |
| `lastActivityAtMs` | `max(AgentEvent.ts/createdAt, Session.updatedAt, 过期门 updatedAt)` | 最后一次系统/用户活动 |
| `stalled` | `!liveGate && lastActivityAtMs !== undefined && now - lastActivityAtMs > CHAIN_STALL_GRACE_MS` | agent 已收工、无活门、画布/事件均 10 分钟无变化 ⇒ **停滞** |

`CHAIN_STALL_GRACE_MS = 10 * 60 * 1000`（**用户裁决**，与 30 分钟同理禁造数）。

**停滞落在缺陷真实发生处**：`decideChainStep` 对 `pending` 阶段只返回 `dispatch`（不再有时钟分支）；`executeDiscoveredStage` 在 `discovery.found.length === 0` 时调 `readLiveness`：
- `stalled === false` ⇒ `noop`（等待，零状态改动）；
- `stalled === true` ⇒ `handoff` 到 `awaiting_user` + 阶段 `detail='stage_artifact_stalled'`（**交回用户，不是判死**）；若当前已是该状态与原因 ⇒ `noop`（不刷 `updatedAt`）。

**可逆自愈**：`decideChainStep` 对 `needs_repair` / `awaiting_user` 不再一律 `noop`，而是当 `stage.detail ∈ SELF_HEALING_DETAILS` 时允许重新判定：

```
SELF_HEALING_DETAILS = {
  'stage_artifact_timeout',        // 旧链存量，判死后产物到位也应自愈
  'stage_artifact_stalled',        // 新停滞语义
  'script_freeze_projection_failed', // 旧链存量
  'script_not_frozen',
  'script_modified_after_freeze',
}
```

硬门交回（`script_freeze_required` / `execution_confirm_required`）与真失败（`plan_digest_mismatch`、`stage_artifact_legacy_ep_title`、`episode_count_mismatch`、`missing_stage_directive`、`canvas_snapshot_unavailable`、`auto_rerun_limit_reached` …）**不在集合内**，保持终态 noop ⇒ 不破坏既有护栏。

`executeDiscoveredStage` 在发现产物并标 `done` 时，**同事务**把链 `state` 复位 `running` ⇒ 下一 tick 继续推进。⇒ **产物晚到也能自动复活**。

图 1 给出自动建链到自愈的完整状态口径：

```mermaid
flowchart TD
  A["参数卡 format 回答"] --> B{"已有链?"}
  B -->|是| Z["noop 幂等"]
  B -->|否| C{"session 有 Story?"}
  C -->|否| Z
  C -->|是| D["createForSession: S1 done, cur=S2"]
  D --> E["runner 5s tick: dispatch"]
  E --> F{"画布发现产物?"}
  F -->|是| G["标 done + 链 running"]
  F -->|否| H{"readLiveness 停滞?"}
  H -->|否| I["noop 等待"]
  H -->|是| J["awaiting_user + stage_artifact_stalled"]
  J --> K{"产物到位 / 活性恢复?"}
  K -->|是| E
  K -->|否| L["noop 零写库"]
```

**图 1 · 自动建链以参数卡的结构化回答为唯一触发点；等待由活性事实驱动，停滞交回用户且可随产物到位自愈，不再存在 30 分钟墙钟判死。**

> 门过期可见：前端在 `PendingInterruption.status='expired'` 时显示「问题已过期，点这里重问」的提示（交互层独立改动，不改 120 秒门本身）。

### 4.3 冻结事实核验（2 号）

在 `script-freeze-projection.service.ts` 导出：

```ts
export function computeScriptFreezeHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 12)
}
export type ScriptFreezeVerifyFailure = 'script_not_frozen' | 'script_modified_after_freeze'
export function verifyScriptFreeze(
  story: { lockedVersion?: number | null; contentHash?: string | null } | null | undefined,
  discoveredContents: readonly string[],
): ScriptFreezeVerifyFailure | undefined
```

判定顺序（单一写者 = 写定稿路径，链只读核验）：
1. `story?.lockedVersion == null || story.contentHash == null` ⇒ `'script_not_frozen'`（真失败：未冻结）；
2. `discoveredContents.some((c) => computeScriptFreezeHash(c.trim()) === story.contentHash)` ⇒ `undefined`（**冻结成立**，锚点正文仍在且未改）；
3. 否则 ⇒ `'script_modified_after_freeze'`（冻结后锚点正文被改/被删）。

`projectOnTextWrite` 改为调用 `computeScriptFreezeHash(raw)`（**单一哈希口径**），其余写路径逻辑不动。

`creation-chain.service.ts` 的**两处** S4 投影（`executeDirective` 与 `executeDiscoveredStage`）统一改为：读 `Story` 行 → `verifyScriptFreeze(story, contents.map(c => c.content))` → 有失败原因则抛 `ChainFreezeProjectionError(reason)` → `markRepair(chainId, stageId, reason)`；`ChainFreezeProjectionError` 支持携带精确 reason（缺省兼容旧值 `script_freeze_projection_failed`）。

---

## 5. 判据与变异自检

| # | 判据（打在真实缺陷路径） | 变异自检 |
|---|---|---|
| A1 | `decideChainStep` 不再导/用 `CHAIN_STAGE_ARTIFACT_WAIT_TIMEOUT_MS`；`chainUpdatedAtMs` 缺省与超 24h 均不判 `stage_artifact_timeout` | 恢复墙钟分支 ⇒ 对应超时用例必红 |
| A2 | `readLiveness` 三态：活门 / 最近活动 / 10 分钟无变化 ⇒ 仅第三态判 `stage_artifact_stalled` | 把 `stalled` 恒 false ⇒ 停滞用例必红；恒 true ⇒ 活跃用例必红 |
| A3 | `needs_repair` + `stage_artifact_timeout` 且产物已到位 ⇒ 下一 tick `S2:done` 且链回 `running` | 恢复 `needs_repair → noop` ⇒ 自愈用例必红 |
| A4 | `needs_repair` + `plan_digest_mismatch` ⇒ 仍 noop（护栏不破） | — |
| A5 | `verifyScriptFreeze` 三态：未锁 ⇒ `script_not_frozen`；指纹一致 ⇒ OK；指纹不符 ⇒ `script_modified_after_freeze` | 把「已锁即成功」⇒ 篡改用例必红 |
| A6 | 发现路径在 Story 已锁且指纹一致时调 `projectOnTextWrite` 次数 = 0；S4 标 `done` | 恢复强制再投影 ⇒ 必红 |
| A7 | 参数卡 `format` 回答 ⇒ 自动建链一次且 `S1:done`/`cur=S2`；重复回答 ⇒ 幂等零重复行；无 Story ⇒ 不建链 | 去掉 `format` 判据 ⇒ 不建链用例必红 |
| A8 | `CreationChainStrip` 在有/无 Story 两种情形下均**不渲染** `creation-chain-start` / `creation-chain-format`，且只读 GET 不带 `create=true` | 放回启动按钮 ⇒ 必红 |
| A9 | `pnpm verify-spec-figures` 0 错误；`pnpm verify-claims` 全绿；`tsc --noEmit`（shared/server/web）与基线逐条 diff 为空 | — |

---

## 6. 影响面与明确不做的事

- **不改**：`ask_user` 120 秒门时长；写路径锁定时机；`CreationChain` / `CreationChainStage` / `Story` 表结构；`POST /api/creation-chains/:sessionId?create=true` 的 API 契约（探针仍可用）；上位规格 `2026-12-27-seven-step-creation-chain-architecture-design.md`。
- **不做**：进度条挪出画布（单独裁决）；S6/S7 生产执行器（P3-B）；`canvas_snapshot_unavailable` 语义（待裁决 5）；agent 侧「门过期自动重问」（独立包）。
- **生产副作用**：本设计落地后，自动建链会使**新回答参数卡**的短剧项目自动产生 `CreationChain` 行（既有存量链不动）。
