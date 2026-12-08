# 缺口 C 规格：回合外终态简报的「送达兜底」（agent 通道 + 系统事件通道 双轨）

> 状态：设计定稿，待实施
> 关联：缺口 B B-1（`docs/superpowers/specs/2026-12-08-gap-b-outofturn-observability-design.md`）、
> 缺口 B 生产复读（`docs/ops/2026-12-08-drama-ux-probe-wave3.md` §19.8–19.9）

---

## 1. 决策题：「是否接受『用户不回来即丢』」

**结论：不接受「永久丢弃」，但接受「产物信息不主动推送」。**
采纳方案 = **双轨送达**（agent 简报通道 + 系统事件兜底通道）。

理由不是感觉，是三条回代码/生产核实过的事实（§2、§3）：

1. **产物信息本身不丢** —— 画布节点由 studio 侧**独立收敛**（`studio.service.ts:1289`
   `syncAgentNodeStatus(settled, {status:'completed', url})`），不依赖 agent 回合 ⇒
   用户下次打开画布，节点上有图/有视频、有 error 态。丢的是「agent 主动说的一句话」，
   **不是产物**。
2. **真正不可接受的是「用户回来了却收不到」** —— 生产实证：同一批 8 个视频，用户离开
   **26.8 小时**后回来，全部落在 L1 补投的 24h 窗口外 ⇒ 补投连**尝试都不做** ⇒
   这不是产品取舍，是**窗口与真实使用模式矛盾**（隔夜回来是常态）。
3. **修「拉长窗口」是错药** —— 窗口拉长到 7 天 ⇒ 用户回来时一次性收到 7 天的积压简报
   ⇒ ① 刷屏 ② 每条 pending 都要跑一次 agent 回合（LLM 成本 + 画布工具核实）。
   窗口越宽，副作用越大。

⇒ **正解不是拉长窗口，而是补一条零成本的兜底通道**：agent 通道保持 24h（实时、质量最优），
超龄未送达的记录改由 Nest 侧**直接落一条系统事件消息**（不跑 agent 回合、不依赖 runtime 会话）。

---

## 2. 生产实证（2026-12-08 生产库只读取证）

口径：`GenerationRecord` 终态记录（`status IN ('completed','failed')` 且 `sessionId` 非空）×
`agentTurnNotified` marker 分布。

| 时间桶 | delivered | 未标记 | no-thread | no-target |
|---|---|---|---|---|
| <1h | 0 | 0 | 0 | 0 |
| 1–24h | 59 | 1 | 0 | 0 |
| 1–3d | 58 | 1 | 0 | 0 |
| 3–7d | 133 | 9 | 0 | 1 |
| 7–30d | 542 | 22 | 24 | 14 |
| >30d | 303 | 4926 | 384 | 0 |

- **`undeliverable:session-gone` = 0 条** ⇒ L3 封顶从未触发过 ⇒ 印证缺口①
  （`agentTurnNotifyAttempts` 从不落库 ⇒ 计数恒 1 ⇒ 封顶分支不可达）。
- 近 7 天未标记 11 条，**全部是 video**；按「该记录之后该会话是否还有用户发言」拆分：
  - **8 条：用户回来过，但间隔 26.8h**（同一批，age 全部 127.1h）⇒ **超 24h 窗口 ⇒
    L1 补投的 `updatedAt >= now - maxAgeMs` 直接把它排除**，连尝试都没有。
  - **3 条：用户确实没回来**（99h / 51.4h / 1h）。
- ⇒ **「用户回来仍丢」是可复现的批量丢失**（一次事件丢 8 条），比「用户不回来」更该修。

---

## 3. 机制取证（全部回代码核实，非推断）

### 3.1 L1 补投的两个硬约束

`apps/server/src/agent/pi-runtime/late-generation-notify.ts` · `notifyPendingForSession`：

- **窗口**：`maxAgeMs` 默认 24h（env `LATE_NOTIFY_INJECT_MAX_AGE_HOURS` 可调）⇒
  过滤条件 `updatedAt: { gte: new Date(Date.now() - maxAgeMs) }`（L418）。
- **触发点**：只有一处 —— `agent.service.ts:3733` 附近，`await client.prompt(...)`
  **被接受之后** ⇒ **用户必须发言**才会补投；仅打开会话不发言 ⇒ 不补投。
- **补投链仍依赖 runtime 会话存活**：`notifyGeneration` → runtime `ensureLoaded` ⇒
  BYOK 离线会话恒 404（`ensureLoaded` 用平台默认身份预检，磁盘 133 个会话中 132 个是 BYOK）。

### 3.2 为什么「拉长窗口」会刷屏并烧 LLM

L1 补投走的是**完整 agent 回合**：`notify-generation` → runtime `followUp` → 新一轮 LLM
+ 画布工具核实 + 一句话简报。pending 记录 N 条 ⇒ N 次 agent 回合。

### 3.3 既有承载：宿主回注的系统事件（**吃满上游，不造新轮子**）

- 前端判据：`apps/web/src/components/agent/systemEventRender.ts`
  `SYSTEM_EVENT_PREFIX = '[系统事件·'`，`isUserSystemEvent(msg) = role==='user' && 前缀命中`。
- 前端渲染：`AgentSideRail.vue:3668` `agent-bubble-user--system`（左侧竖线 + 「系统」标签 +
  事件态卡片）⇒ **前端零改动**即可呈现宿主系统事件。
- 后端已有两处**同构**回注入口（**证明这条路是既有范式，不是新发明**）：
  - `turn-auto-resume.service.ts:129` → `[系统事件·回合中断] …`
  - `generation-recovery/generation-recovery.service.ts:179` → `[系统事件·生成失败] node=… refund=…`
- ⚠️ **对称性缺口**：**失败**有系统事件回注，**成功**没有 ⇒ 成功侧只能靠 agent 回合简报。

---

## 4. 等价物检索结论（第一原则）

| 问 | 答 |
|---|---|
| 上游内核有等价物吗？ | 无（这是 Nest 侧投递策略，非 agent 内核能力） |
| Nest 侧有等价物吗？ | **有且范式完整**：`generation-recovery` 的系统事件回注 + reaper 扫描模式 + `runWithMessageSeq` 取号 |
| 有造数/自报风险吗？ | 无：兜底消息的每个字段都来自 `GenerationRecord` 事实列（status/url/error/节点） |
| 需要新建消息 role 吗？ | **不需要**：`role='user'` + `[系统事件·` 前缀是既有约定 |

---

## 5. 设计：双轨送达

```
终态记录（GenerationRecord）
   │
   ├─ 轨道 A（agent 简报，现状，保留）──────────────┐
   │   reaper scan（10min 回看窗）→ notify-generation │
   │   → runtime followUp → agent 回合 → 落库气泡      │
   │   窗口 24h（不变）：实时、质量最优、成本可控      │
   │                                                  │
   └─ 轨道 B（系统事件兜底，新增）──────────────┐    │
       低频兜底扫描（超 24h 未送达 + 无 marker）  │    │
       → Nest 侧直接落 AgentMessage                │    │
         role='user' + `[系统事件·生成完成] …`      │    │
       → 用户下次打开会话即见（历史 SSOT）           │    │
       零 LLM / 零 runtime 依赖 / 不刷屏             │    │
                                                    ▼
                                       同一 record 只落一次（marker 互斥）
```

### 5.1 轨道 B 的判定与去重

- **捞取面**：终态 + `sessionId`/`nodeId` 非空 + **无 `agentTurnNotified` 键** +
  `updatedAt < now - 24h`（agent 通道已放弃）⇒ 与轨道 A 的 10min 回看窗**互斥**。
- **marker**：`agentTurnNotified = 'system-event:<recordId>'`
  ⇒ 轨道 A 的「未标记」查询（`metadata NOT CONTAINS 'agentTurnNotified'`）不再命中它；
  L1 的 `undeliverable:` 段也不命中；`isBriefPendingOutcome` 对它返回 false（终态）。
  ⇒ **三条腿互斥、互不干扰**。
- **归属**：需 session→thread 归属（`AgentThread` 最近一条）⇒ 与轨道 A 同源同法。
- **落库**：`runWithMessageSeq` 取号 ⇒ `AgentMessage.create`（`role='user'`，
  `content` 以 `[系统事件·生成完成] ` 开头），字段全部取自记录事实。
- **失败降级**：落库失败只 warn，不影响轨道 A 与 reaper 主链路（fail-soft）。

### 5.2 明确不做（避免造轮子 / 避免越界）

- ❌ 不新增消息 role（复用 `role='user'` + 前缀约定）
- ❌ 不做前端改动（既有 `isUserSystemEvent` 判据直接命中）
- ❌ 不做主动推送（Push/邮件/站内信）—— 见 §7
- ❌ 不改 runtime 的 `ensureLoaded` 身份预检（apiKey 不落盘是安全红线，改不了）

---

## 6. 验收判据

| # | 判据 |
|---|---|
| C1 | 一条超 24h 未送达的终态记录 ⇒ 兜底扫描后落库一条 `role='user'` + `[系统事件·生成完成]` 的 AgentMessage |
| C2 | 该消息 `metadata.outOfTurn` 不设（它不是 agent 产出）、`runId` 为空（无对应 run）⇒ 不冒充 agent 回合 |
| C3 | 兜底落库后，轨道 A 不再对它发起 notify（marker 短路） |
| C4 | 兜底落库后，L1 补投不再对它发起 notify（marker 非 pending） |
| C5 | 同一 record 重复扫描 ⇒ **不重复落库**（marker 短路，幂等） |
| C6 | 落库失败 ⇒ warn 且不崩 reaper 主链路（fail-soft） |
| C7 | 前端零改动：`isUserSystemEvent` 对落库消息判定为 true（既有单测覆盖该判据） |

---

## 7. 「主动推送」为何**不**在本期

- 当前形态下产物在画布节点上可见（§1-1）⇒ 用户回访即可见 ⇒ 推送的增量价值是
  「用户不回访时也知道」，而这需要**从零建通知基础设施**（后端零邮件/推送/站内信能力，
  已核实）⇒ 独立立项、单独评估 ROI。
- 触发升级的条件（写死，避免以后凭感觉争论）：
  ① 用户回访率显著下降，或 ② 兜底通道上线后仍有用户投诉「不知道视频好了」。
- ⇒ 本期**不做**，但**登记为独立立项候选**，并以兜底通道的落地数据作为决策输入。

---

## 8. 风险与边界

| 风险 | 处置 |
|---|---|
| 历史 4959 条未标记存量被一次性落库 ⇒ 刷屏 | 兜底扫描**带上限**（每次 N 条）+ 只捞「近 30 天」⇒ 存量分批消化，不做历史大回填 |
| 同一会话短时间多条终态 ⇒ 多条系统事件 | 按 session 聚合为一条汇总消息（可选，见实现期）；至少按 record 幂等 |
| 兜底消息冒充 agent 产出 | `role='user'` + 系统事件前缀 + 不设 `metadata.outOfTurn`/`runId` ⇒ 前端渲染为系统卡片，不冒充助手 |
| 与轨道 A 竞态（同一 record 两侧同时投） | marker 单写者：兜底落库前先查 marker；轨道 A 落 marker 后兜底跳过（幂等键已存在） |
