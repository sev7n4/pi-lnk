# 缺口 C 规格：回合外终态简报的「送达兜底」（agent 通道 + 系统事件通道 双轨）

> 状态：已实施（2026-12-09）—— 实施期回代码核实 + 生产只读取证的**勘误已回填本文**
> （见 §2 补充实测、§3.3 勘误、§5.1 勘误、§6 C8/C9、§8 首例风险）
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

> **2026-12-09 补充实测（实施期，用于定批处理参数）**：
> 口径同上（终态 + `sessionId`/`nodeId` 非空 + 未标记）：
>
> | 指标 | 实测值 | 用途 |
> |---|---|---|
> | 终态记录总数 | 6852 | — |
> | **轨道 B 候选面（24h ~ 30d）** | **32 条**（video 18 / image 14） | **回填影响面 = 32 条**，分 9 个会话 |
> | 其中有 `AgentThread` 的会话 | **8 个** | ⇒ 实际可落库 ≈ 30 条 |
> | 无线程会话 | 1 个 | ⇒ 落 `no-thread` 标记，不落消息 |
> | 未标记总数（不限时间） | 4947（其中 >30d 4913 条） | ⇒ **>30d 不回填**，防历史大回填生效 |
> | `metadata IS NULL` 的终态记录 | **0 条** | ⇒ §5.1 的 `metadata IS NULL` 段是防御性兜底，生产无影响 |
> | `undeliverable:` 标记计数 | **0 条** | ⇒ 再次印证缺口①（封顶从未触发） |
> | `role='user'` + `[系统事件·` 的 AgentMessage | **0 条** | ⇒ 本设计是**生产首例**（见 §3.3 勘误） |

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
- 后端已有两处**同源**的系统事件文本（**证明这个文案约定是既有范式，不是新发明**）：
  - `turn-auto-resume/turn-auto-resume.service.ts:129` → `[系统事件·回合中断] …`
  - `generation-recovery/generation-recovery.service.ts:179` → `[系统事件·生成失败] node=… refund=…`
- ⚠️ **对称性缺口**：**失败**有系统事件回注，**成功**没有 ⇒ 成功侧只能靠 agent 回合简报。

> 🔴 **勘误（2026-12-09 实施期回代码核实 + 生产取证，原文断言有误）**
>
> 原稿写「后端已有两处**同构回注入口** ⇒ Nest 侧直接落库这条路是既有范式」。**不成立**：
> 回读源码，这两处都是把系统事件**文本作为 agent 回合的输入**（`drainConversation` /
> `buildMessage` ⇒ 走一次完整 agent 回合，由**模型复述**后落库），**不是** Nest 侧直接写
> `AgentMessage`。生产库实证佐证：`AgentMessage` 中 `role='user'` 且内容命中
> `[系统事件·` 的行 = **0 条**（全库 13561 条消息、2690 条 user 消息）⇒ **该落库路径在
> 生产上从未被走过**。
>
> ⇒ 修正后的结论：**前端承载是既有范式（判据 + 渲染 + 单测齐备），但「Nest 侧直接落
> 系统事件消息」是生产首例**。影响：
> ① 实现上「前端零改动」仍成立（判据只看 `role` + 前缀，不依赖消息来源）；
> ② **上线后必须做前端实测**（用户打开会话看到「系统」标签卡片）⇒ 列入生产复测清单，
> 不以「既有单测覆盖」代替真机验证。
> ③ 既有两处仍**不改成** Nest 直落 —— 它们要的是「让模型接着做事」，语义不同。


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

- **捞取面**：终态 + `sessionId`/`nodeId` 非空 + **pending 口径**（无 marker 或
  `undeliverable:*`）+ `now-30d < updatedAt < now-24h`（agent 通道已放弃）
  ⇒ 与轨道 A 的 10min 回看窗**时间上互斥**。
  - 🔴 **实施期勘误（两处，均由回代码发现）**：
    1. **`undeliverable:*` 必须纳入候选**。原文只写「无 `agentTurnNotified` 键」⇒ 会漏掉
       **L3 封顶后被轨道 A 放弃**的那批。缺口①修复后（attempts 落库），BYOK 会话投递
       连续 6 次失败即落 `undeliverable:session-gone` ⇒ 轨道 A 停手；而 L1 只在 24h 窗口内
       尝试 ⇒ **超 24h 后彻底无人处理**。这批恰恰是最该兜底的 ⇒ 候选面必须含它
       （与 L1 的 pending 判定同构：`isBriefPendingOutcome`）。
    2. **必须单列 `metadata IS NULL` 段**。Prisma 的 `metadata: { not: { contains: X } }`
       在 SQL 里是 `NOT (NULL LIKE '%X%')` = `NOT NULL` = **NULL ⇒ 行被排除**
       ⇒ `metadata` 为空的记录**既进不了候选、也进不了 L1 的未标记查询**（L1 同款洞）。
       生产实测：`metadata IS NULL` 的终态记录 = **0 条** ⇒ 该段是**防御性兜底**，
       生产上不构成实际影响（**不因此改动 L1**，避免扩大范围）。
- **marker**：`agentTurnNotified = 'system-event:<recordId>'`
  ⇒ 轨道 A 的「未标记」查询（`metadata NOT CONTAINS 'agentTurnNotified'`）不再命中它；
  L1 的 `undeliverable:` 段也不命中；`isBriefPendingOutcome` 对它返回 false（终态）。
  ⇒ **三条腿互斥、互不干扰**。
- **归属**：需 session→thread 归属（`AgentThread` 最近一条）⇒ 与轨道 A 同源同法。
  - **无线程** ⇒ 落 `agentTurnNotified='system-event:no-thread'`（与轨道 A 的 `no-thread`
    同款语义：无人消费，不重扫）⇒ 否则每轮白占 take 配额。
- **落库**：`runWithMessageSeq` 取号 ⇒ `AgentMessage.create`（`role='user'`，
  `content` 以 `[系统事件·` 开头），字段全部取自记录事实。
  - 🔴 **实施期勘误**：原文只写了 `[系统事件·生成完成]`，但候选含 `failed` 终态 ⇒
    **必须按 status 分文案**（`[系统事件·生成完成]` / `[系统事件·生成失败]`）；
    两者都命中前端同一前缀判据 ⇒ 前端仍零改动。
  - **幂等**：marker 写失败时下一轮会重扫 ⇒ 落库前按 `recordId` 指纹查既有兜底消息，
    命中则只补 marker、不重复落库（否则用户会看到两条一样的系统卡片）。
- **失败降级**：落库失败只 warn，不影响轨道 A 与 reaper 主链路（fail-soft）。
- **可达性说明**：查询层预筛已是内存判定的**超集** ⇒ 主流程里的内存 marker 判定在当前
  预筛下**不可达**（典型的「埋点不可达 ⇒ 假阴性」陷阱）⇒ 保留它作为口径漂移的第二道
  防线，并**单独导出为纯函数直接单测**（可达），而不是让它躺在不可达分支里蒙混过关。


### 5.2 明确不做（避免造轮子 / 避免越界）

- ❌ 不新增消息 role（复用 `role='user'` + 前缀约定）
- ❌ 不做前端改动（既有 `isUserSystemEvent` 判据直接命中）
- ❌ 不做主动推送（Push/邮件/站内信）—— 见 §7
- ❌ 不改 runtime 的 `ensureLoaded` 身份预检（apiKey 不落盘是安全红线，改不了）

---

## 6. 验收判据

| # | 判据 |
|---|---|
| C1 | 一条超 24h 未送达的终态记录 ⇒ 兜底扫描后落库一条 `role='user'` + `[系统事件·生成完成]`（`status='failed'` 时为 `[系统事件·生成失败]`）的 AgentMessage |
| C2 | 该消息 `metadata.outOfTurn` 不设（它不是 agent 产出）、`runId` 为空（无对应 run）⇒ 不冒充 agent 回合 |
| C3 | 兜底落库后，轨道 A 不再对它发起 notify（marker 短路） |
| C4 | 兜底落库后，L1 补投不再对它发起 notify（marker 非 pending） |
| C5 | 同一 record 重复扫描 ⇒ **不重复落库**（marker 短路 + 落库前指纹查重，幂等） |
| C6 | 落库失败 ⇒ warn 且不崩 reaper 主链路（fail-soft） |
| C7 | 前端零改动：`isUserSystemEvent` 对落库消息判定为 true（既有单测覆盖该判据） |
| C8 | `undeliverable:*` 的记录（L3 封顶后轨道 A 放弃）**也**进候选 ⇒ 缺口①修复后不会留下新盲区 |
| C9 | 用户主动取消（`metadata.errorCode='cancelled'`）⇒ 跳过且**不落 marker**（不污染补投语义） |

> ⚠️ **C7 的边界**（实施期勘误，见 §3.3）：前端**判据与渲染**是既有范式，但生产上
> `role='user'` + `[系统事件·` 的消息 = **0 条** ⇒ 本路径是**生产首例** ⇒ C7 只证明
> 「代码路径成立」，**不证明「用户真的看到了」** ⇒ 上线后须做真机前端复测。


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
| 历史 4959 条未标记存量被一次性落库 ⇒ 刷屏 | 兜底扫描**带上限**（每次 N 条，默认 10）+ 只捞「近 30 天」⇒ **实测回填面 = 32 条**（>30d 的 4913 条不回填），存量分批消化，不做历史大回填 |
| 同一会话短时间多条终态 ⇒ 多条系统事件 | 按 session 聚合为一条汇总消息（可选，见实现期）；至少按 record 幂等（本次实现按 record 粒度，未做 session 聚合 —— 32 条分散在 8 个会话，聚合收益有限，留待观测后再定） |
| 兜底消息冒充 agent 产出 | `role='user'` + 系统事件前缀 + 不设 `metadata.outOfTurn`/`runId` ⇒ 前端渲染为系统卡片，不冒充助手 |
| 与轨道 A 竞态（同一 record 两侧同时投） | marker 单写者：兜底落库前先查 marker；轨道 A 落 marker 后兜底跳过（幂等键已存在）。⚠️ 实测上两者**时间上互斥**（>24h vs 10min 回看窗）⇒ 该竞态在当前参数下不可达 |
| **生产首例 ⇒ 前端渲染未经真机验证** | §3.3 勘误：`role='user'` + `[系统事件·` 的消息生产上 **0 条** ⇒ 上线后**必须**真机复测（用户打开会话应看到「系统」标签卡片），不以单测替代 |
| 兜底消息带「编辑/复制」用户操作行 | 已知体验瑕疵（role='user' 复用用户气泡壳）⇒ 本期不改前端（零改动纪律）；若用户反馈再单独立项 |

