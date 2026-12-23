# lnkπ Agent 架构演进审视与关键迭代方向

> 日期：2026-12-23 ｜ 性质：**只读审视（零代码改动）** ｜ 基线：`origin/master` `bf3ae9a4a`  
> 方法：直读本仓源码 + vendor 0.99.2 只读镜像 + 上游 v1.11.0/1.11 npm 与 GitHub 一手资料 + Codex/Claude Code 生态最佳实践对照  
> 配套既有裁决：`docs/discussion/2026-12-22-pi-upstream-version-upgrade-research-discussion.md`（不升主线）、`docs/discussion/2026-12-22-openai-skydive-research-discussion.md`

---

## 0. 结论先行

**这个 agent 的工程质量远高于同类产品，但它的能力上限正在被三个「自造的软墙」锁死**，而不是被模型能力锁死。

| #      | 方向                                   | 一句话                                                    | 影响的用户能力                          |
| ------ | ------------------------------------ | ------------------------------------------------------ | -------------------------------- |
| **D1** | **提示词预算墙 → 上下文架构重排**                 | L6 硬线 3200 字符，实测**余量仅 2**；每加一项能力必须先删一条既有规则             | ⛔ **能力封顶**：新能力无法上线               |
| **D2** | **确认卡从「散文」升级为「可审阅的画布变更预览」**          | 用户确认的是一段说明文字，随后 Agent 自由建节点改连线，**全程无预览无 diff**         | ⛔ **信任断裂**：确认与结果不对账              |
| **D3** | **行为回归闸门（eval 进 CI + prompt 单一真相）**  | 39 条 golden case 从不进 CI；eval 注入的 prompt **已被生产删除**     | ⛔ **质量不可观测**：改了提示词无法回答变好还是变坏     |
| **D4** | **Subagent 从「只读调研」升级为「全能力 + 模型分层」**  | 子代理物理只读、继承父模型、无成本路由；上游 durable 已有 *ownership*/task/后台锚 | 🔶 **可并行度低**：批量创作场景无法扇出          |
| **D5** | **吃满上游 durable 的「概念 backport」（不换轨）** | 上游已原生实现 subagent 归属/后台任务/门禁 park/usage 账本，本仓全自建        | 🔶 **维护面偏大**：自建状态机 vs 上游原语       |
| **D6** | **Codemode：把「多工具编排」从上下文里搬出去**        | 47 工具 44 常驻；codemode 让模型写 JS 编排工具，**嵌套调用不进 LLM 上下文**   | 🔶 **工具选择准确率**：44 常驻已越过 30–50 拐点 |

**最高杠杆单点**：D1 + D3。两者加起来是「让新能力可上线 + 让质量可观测」，其余四项是在这之上放大收益。

**上游裁决对齐**：本报告**不主张**升级 `pi-agent-core` 或迁移 `pi-durable`——既有裁决（2026-12-22）已用一手证据否掉了这两条，D5 明确是「概念 backport 而非换轨」，与该裁决一致。

---

## 1. 现状核实：三堵墙的真实测量

### 1.1 D1 · 提示词预算墙（实测）

```
$ npx tsx scripts/prompt-lint.ts
prompt-lint: [warn] L6 组合 core+writeTools 静态段 2807 字符，已过预警线 2720（硬线 3200，余量 393）
prompt-lint: [warn] L6 组合 core+writeTools+genTools 静态段 3198 字符，已过预警线 2720（硬线 3200，余量 2）
prompt-lint: ok (/Users/4seven/workspace/pi-lnk/prompt-registry)，2 条预警
```

`core+writeTools+genTools` 这条生产主组合**只剩 2 个字符**。硬线定义在 `apps/server/src/agent/pi-runtime/prompt-registry.loader.ts:42`。

这不是一个孤立数字，它是一个**结构性死锁**：

```
prompt-registry 规则逐字点名工具（media_tool_policy.md 规则 4/5 一句话串起 8 个工具名）
        ↓
tiering.ts 铁律：「被资产点名 ⇒ 必须常驻」（services/pi-runtime/src/tools/tiering.ts:27-33）
        ↓
常驻工具 schema 每轮进上下文
        ↓
要加新规则 ⇒ 必须先删旧规则（预算 2 字符）
        ↓
要加新工具 ⇒ 要写进规则才有人知道它存在
        ↓
回到起点：越加越删，越删越加
```

**这条链上的每一环都核实过**：

- 规则确实点名工具：`prompt-registry/rules/media_tool_policy.md`、`canvas_daily_ops.md` 实测含 `upsert_media_node` / `set_node_text` / `connect_nodes` / `arrange_nodes` / `focus_nodes` / `create_nodes_batch` / `tool_search`
- 铁律确实存在：`tiering.ts:27-33`「⭐ 判定『某工具能否进延迟集』的唯一准绳 = **有没有资产（prompt 规则 / skills）按名字点名它**」
- 常驻集实测 **44 项**（`tiering.ts:67-202`，脚本计数），注册工具总数 **66 项** ⇒ **常驻率 67%**，延迟集只剩 22 项

**与生态对照**：Claude Code 的默认是 `tool_search` 开启、每次搜索最多加载 5 个最相关工具；Anthropic 明确「同时加载超过 30–50 个工具时工具选择准确率下降」，50 个工具可能吃掉 10–20K token。本仓 **44 常驻**已越过这条拐点。

### 1.2 D2 · 确认卡与画布变更之间没有对账关系

**确认卡渲染的全部内容**（`apps/web/src/components/agent/AskUserCard.vue:25`）：

```ts
plan?: { summary: string; explanation?: string; steps: { content: string; activeForm?: string }[];
         assumptions?: string[]; scope?: { inScope: string[]; outOfScope: string[] } }
```

**全部是散文与自然语言列表**，没有任何机器可读的结构（不新建哪些节点 / 不连哪些边 / 不删什么）。

**而写画布的工具不在门禁名单里**：`PLAN_GATED_TIERS = {gen, destructive, graph_batch, write_light}`（`services/pi-runtime/src/gate/plan-gate.ts:192`）——这只管「plan-pending 期间拦不拦」，**不是「写前要不要给用户看」**。plan 一旦 confirmed，写入立即发生。

运行时工具清单里**没有任何一个 preview / diff 类工具**（`services/pi-runtime/src/tools/` 全量 47 个文件，无 preview/diff/ghost 语义）。

**已有的正确定路**：服务端已经有一个**计划驱动**的交付执行器，它持有 `DeliveryPlan` 并以计划驱动事务推进（`apps/server/src/agent/delivery-execution.service.ts:30-46`），理由写得很清楚：

> 现状 `propose_generation → run_video_generation → video_timeline_create → …` 每一步都由**模型自由发起** ⇒「用户确认的到底是什么」「执行是否按确认走」都**无法机械判定**。

**这个洞察完全正确，但只被应用在了「视频交付链」这一条路径上。** 通用画布写路径仍然由模型自由发起。

**生态对照**：Codex 的 plan mode、Claude Code 的 plan mode 都在批准前呈现**将要发生的具体改动**。Anthropic 的一条硬数据更值得正视：**用户会批准约 93% 的权限提示**——所以加警告没用，正确解法是**把边界画准**（自主安全区 + 只在真越界时让人决策）。本仓当前形态等于「散文批准 + 无边界」，属于最需要重新划边界的那一端。

### 1.3 D3 · 行为回归闸门缺失（两处独立失效）

**失效一：eval 从不进 CI。**

```
$ grep -rn "eval" .github/workflows/
（空）
```

CI 只有 5 个 job：`spec-figures` / `deploy-guard` / `build` / `docker-build` / `registry-orphan-gc`（`.github/workflows/ci.yml:21-218`）。

而 eval CLI **已经按 CI 卡闸设计好了**（`services/pi-runtime/src/eval/cli.ts:15-26`），退出码语义完备：

| 码 | 含义                    | CI 该怎么做               |
| - | --------------------- | --------------------- |
| 0 | 全过                    | —                     |
| 1 | 有 case fail           | **卡闸**（行为退化）          |
| 2 | 环境问题（多数 case 是 error） | **别卡闸**（是上游坏了，不是行为坏了） |

**这套机制写好了，接线没接。** 39 条 golden case（`eval/golden-cases.ts` 12 条 + `eval/canvas-multiturn-cases.ts` 13 条 + 其他）从未在流水线跑过一次。

**失效二：eval 测的 prompt 与生产已经漂移。**

`eval/registry.ts:145` 注入 `PLAN_CONVENTION_TAIL`，内含：

```
⟦plan⟧[{"n":1,"title":"起稿"},{"n":2,"title":"配图"}]
每完成一项，单独一行输出：⟦task-done⟧<n>
```

而生产侧 `apps/server/src/agent/agent.service.ts:3727` 明确写着：

> C1：⟦plan⟧/⟦task-done⟧ 教学段已删除——模型改教 todo_write 工具

`eval/registry.ts:142-144` 自己承认：「两份副本会漂移……但**不会报错**」。

⇒ **当前 eval 若接入 CI，会用一个生产中不存在的 prompt 去判定生产行为，且这个漂移不会被任何机制发现。** 这是「假绿」的典型形态：闸门看上去在那里，实际测的是另一个系统。

### 1.4 D4 · Subagent 的三处能力天花板

`services/pi-runtime/src/session-manager.ts:3579` 的 `runSubagent` 实现是扎实的（干净子会话、只读白名单、超时/取消传播），但有三处设计上限：

| 天花板        | 实测                                                                                | 后果                                                                               |
| ---------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **物理只读**   | `gate/subagent.ts` 白名单只含读工具                                                       | 「派 5 个 agent 各出一版分镜」这类**创作扇出**无法做——而这正是画布产品的核心场景                                 |
| **继承父模型**  | `session-manager.ts:3628-3630` 传 `source.models / source.model / source.identity` | 调研子代理用主模型烧钱。Codex 明确用 `gpt-5.4-mini` 做探索、用主模型做规划；Claude Code 的 Explore 固定用 Haiku |
| **无后台任务锚** | 项目侧 `spawn_subagent` 的 background 模式自建（`tools/spawn-subagent.ts`）                 | 上游 durable 的后台子代理有**可 steer / 可 stop / 崩溃可恢复**的锚点，本仓没有                           |

**上游对照**：durable 已有 `ownership: { kind: "task", taskId }`（子会话归属父任务，崩了重跑能找到同一个子会话而不是重复创建）、`requestId` 幂等提交、`onAbort: "keep"`。见 `vendor/earendil-works/pi/packages/durable/test/examples/22-subagent-foreground.ts:29-52` 与 `packages/durable/README.md:313-340`。

### 1.5 D5 · 上游 durable 已原生化的能力（本仓全自建）

2026-12-22 的升级裁决已列出这张对照表（`docs/discussion/2026-12-22-pi-upstream-version-upgrade-research-discussion.md:54-63`）。核对代码后确认**成立**，且其中三项现在就有可挖的缺口：

| 本仓自建                                                       | 上游 durable 原语                                       | 本仓当前缺口                                                                                                                                                     |
| ---------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spawn_subagent` + task-ledger + 交回                        | Child Tasks / `defineSignal` / `SubmissionSettled`  | 本仓无归属索引 ⇒ 崩溃后重跑会**重复创建**子会话                                                                                                                                |
| delivery-runner tick（`needs_repair`/`awaiting_action` 状态机） | Task checkpoint + `restart_limit` + park/sleep/wait | 本仓 `needs_repair` 是**硬终态**（`decideRunnerStep` + `driver.recover()` 两处短路 + `advanceDeliveryExecution` 单调），续跑要显式 `resumeDeliveryExecution`——状态机复杂度已自建到接近上游水平 |
| 自建 metrics / usage 投影                                      | `pi.usage` 文档 + *`recordUsage`*`()` + `UsageDoc`    | 本仓 `metrics.ts` 1100 行自建；**模型看不到任何 token/成本预算**（唯一提示在 `session-manager.ts:2249-2265`，budget-10 时插一句「轮次预算将尽」）                                               |

### 1.6 D6 · Codemode：一个完全未接的上游能力

`vendor/earendil-works/pi/packages/codemode/` 在 vendor 镜像里躺着，**全仓 0 引用**（`grep` 确认 services/apps/packages/scripts/skills/prompt-registry 全无）。

它的能力（`packages/codemode/README.md`）：

> Runs model-written JavaScript in a QuickJS VM (compiled to WebAssembly) where the only capability is calling injected tools. **Nested tool calls never enter the LLM context**; only the script's output and return value do.

**为什么它对本仓特别值钱**：本仓的问题之一正是「批量操作需要模型发 N 次工具调用，每次结果都进上下文」。画布产品里「把 30 个节点排成网格」「给 20 个节点批量设参数」正是这种形状——codemode 让它变成**一次工具调用**。

⛔ 但必须诚实标注约束：**上游 0.99.2 的 harness 未提供 `ctx.executeTool()` 嵌套调用入口**（实测 `packages/agent/src/harness/` 全包无 `executeTool`；该能力在 `packages/coding-agent/src/core/nested-tool-calls.ts`，而本仓刻意不依赖 coding-agent）。⇒ **codemode 不是「装个包就能用」，需要先在 L2 层自建嵌套执行入口**。这是本报告里唯一「成本被低估」的一项，落地前必须先做 spike 证伪「自建嵌套入口的复杂度」。

---

## 2. 六个方向的详细设计

### D1 · 提示词预算墙 → 上下文架构重排（最高优先级）

**问题**：`余量 2` 使任何新能力都无法在不改现有规则的前提下上线。

**根因不是「字数不够」，是「提示词承担了它不该承担的功能」。** 当前 L6 静态段里塞的是**流程脚本 + 工具名清单**，而不是**能力契约**。

**方案（按依赖顺序，三步）**：

**Step 1 — 把工具专属引导彻底下沉到工具定义（已立项，做完）**  
`docs/superpowers/specs/2026-11-15-b123-upstream-primitives-design.md` 的 B-3 已经开了这条路：把 prompt-registry 里逐字点名工具的条文，等量搬进工具定义的 `promptGuidelines`。实测现状：只有 7 处 `promptGuidelines`（`todo.ts:315` / `propose-plan.ts:39` / `voicestudio-mcp.ts` 三处）。

B-3 选定的三个试点 `todo_write` / `propose_plan` / `ask_user` 中，**`todo_write` 与 `propose_plan` 已落地**（见上），**`ask_user` 尚未**。⇒ **先把 B-3 剩余面做完 + 扩到 `media_tool_policy` 点名的 8 个工具**，每完成一个，L6 余量实测上升，`prompt-lint` 可机检。

**Step 2 — 引入「规则 → 能力描述」改写（解耦点名）**  
把「用 X 工具做 Y」改写成「需要 Z 能力时用 Y」，工具名由**工具自身 description** 承担（`tiering.ts:121-129` 已经论证过这个模式对 `group_nodes` 三兄弟有效：「**官方模式：description 承担发现能力**」）。

⚠️ **必须同时拆掉 tiering.ts 的「点名 ⇒ 常驻」铁律**，否则 Step 2 会立刻撞上 §1.1 的死锁：规则不再点名 ⇒ 工具可下沉 ⇒ 常驻集收缩 ⇒ **这正是 D1 与 D6 的交汇点**。

**Step 3 — 把常驻集收缩到「不可替代的核心 + 描述发现」**  
目标：常驻 44 → **≤ 28**（`docs/agent/tool-framework-roadmap.html` §4 已定过这个目标，2026-10 至今未达成，因为前置的「减点名」没做）。  
判据用现成守卫：`pnpm verify-tool-tiering` 的 A1（常驻集 ⇄ 资产点名一致性）需**同步改判据**，否则会与新准绳冲突变红。

**验收锚**：

- `prompt-lint` 实测 L6 余量从 2 升到 **≥ 400 字符**（机器数，不是估计）
- 常驻工具数从 44 降到 ≤ 28，`verify-tool-tiering` 绿
- `tool_search` 生产 `outcome="hit"` 计数从当前近零变为**非零**（这是「货变多了」的可观测代理指标）

**风险**：Step 2 改写规则时，弱模型遵从度可能下降。缓解：分批改 + 每批跑 `eval`（前提是 D3 先把 eval 接进 CI）。

---

### D2 · 确认卡升级为「可审阅的画布变更预览」

**问题**：用户批的是散文，不是变更。

**方案：把 `delivery-execution.service.ts` 的「计划驱动」模式，从视频交付链推广到通用画布写路径。**

这个服务的设计理由（`delivery-execution.service.ts:30-46`）已经说清了缺口的本质：

> 「用户确认的到底是什么」「执行是否按确认走」都**无法机械判定**。

**落地形态（三段）**：

**① 协议扩展**：`propose_plan` 的 `steps` 从自然语言列表，扩出一个**可选的机器可读变更集**：

```
changes?: {
  nodes?: Array<{ op: "create" | "update" | "delete"; nodeId?: string; type?: string; label?: string; props?: Record<string, unknown> }>
  edges?: Array<{ op: "create" | "delete"; edgeId?: string; source: string; target: string }>
}
```

**⛔ 禁造数约束**：`nodeId` 必须是**已存在的真实 id** 或 `null`（新建），`source`/`target` 必须引用**已存在的 node id**。不得由模型编造 id。

**② 宿主侧渲染**：确认卡在散文之下加一个「将要发生的变更」区块——

- 节点：新增 N / 修改 M / 删除 K，展开可见每个节点的类型与标题
- 连线：新增 P / 删除 Q，可见「A → B」
- ⭐ **画布上叠加 ghost 预览**（半透明占位节点 + 虚线待建连线），用户可以直接在画布上看到结果

**③ 对账闭环**：confirmed 之后，服务端按这份变更集**执行**（而不是让模型自由发起），执行后产出**实际变更 diff**，与承诺的变更集比对；不一致时在交付收据里**明确标出差异**。

**③ 是这一项真正的价值**：它把「用户确认的到底是什么」从「无法机械判定」变成「可机械判定」，正是 `delivery-execution.service.ts` 想要的，但只在一条链路上实现了。

**为何不引入「沙箱预览执行」**（先在临时画布跑一遍再让用户看）：成本高（生成要真扣费）、状态复杂。**先做结构化预览 + 执行后对账**，收益/成本比高得多。

---


### D3 · 行为回归闸门：eval 进 CI + prompt 单一真相

**这是 D1/D2/D4 的前置**——没有它，任何改动都无法证明是变好还是变坏。

**① 修 prompt 漂移（先做，成本最低）**

`eval/registry.ts:145` 的 `PLAN_CONVENTION_TAIL` 与生产不一致。**修法不是删掉 eval 里的副本，而是消灭副本本身**：

- 把生产 prompt 组装抽成**单一导出函数**，生产与 eval 共用同一份组装结果
- 加一条断言：`eval 组装的静态段 === 生产组装的静态段`（逐字符相等）
- 这样漂移**在结构上不可能发生**，而不是靠「改提示词必查清单」这种人工纪律

⚠️ 注意本仓已有同类先例可复用：`prompt-registry.loader.ts` 的 `renderStatic()`（读磁盘）与 `prompt-registry.fallback.ts` 的内嵌常量，其一致性由 `pnpm prompt-lint` 的 L7 逐字符比对守护。**同一个手法，直接套用到 eval↔生产这条链上。**

**② eval 进 CI**

`.github/workflows/ci.yml` 加一个 job，调用已有的 `services/pi-runtime/src/eval/cli.ts`：

- 退出码 1 ⇒ **卡闸**（行为退化）
- 退出码 2 ⇒ **不卡闸**，标记为环境问题并告警（这正是 `cli.ts` 设计的语义，别浪费）

⚠️ **eval 需要真实模型与部署形态 runtime**（`eval/driver.ts:6-12`：「被测对象是**部署形态**的 pi-runtime」）。所以它**不能**放在普通 CI 的 build job 里——需要一个能起 runtime 的 job，且要有 BYOK 通道（`driver.ts` 已支持 `byok.ts` 读环境变量，绕开生产 AGNES 限流）。

**③ 补一条「零样本」守卫**  
`eval/registry.ts` 的 `chars` 字段已经在侧面暴露漂移，但「不会报错」。⇒ 把它变成**硬判据**：eval 报告里的静态段字符数与生产字符数不等 ⇒ 直接 fail。

---

### D4 · Subagent 升级为「全能力 + 模型分层 + 后台锚」

**分三刀，每刀独立可上线**：

**① 能力分层：给子代理一个「写」档位（不是全开，是分级）**  
当前 `gate/subagent.ts` 的白名单物理只读 ⇒ 创作扇出做不了。

|                        |                    |
| ---------------------- | ------------------ |
| 建议加 \`mode: "readonly" | "scoped_writer"\`： |

- `readonly`（现状）：调研、核对、找素材
- `scoped_writer`：**只允许写指定 node 集合 / 只允许调生成但不落画布**（生成到临时区，父代理决定是否采纳）

⚠️ **安全边界**：子代理写画布会与主代理并发写同一张画布 ⇒ 冲突面必须显式划定（限定 node 白名单 + 单写者纪律，与本仓 `AGENTS.md` 的画布写治理通道一致）。**这是「并行写危险」这条 Codex 教训的直接应用。**

**② 模型分层：调研子代理用便宜模型**  
`runSubagent` 现在传 `source.models / source.model`（继承父模型）。  
建议：子代理支持**独立的便宜模型覆盖**（项目已有 `SessionLlmOverride` 机制，`model-assembly.ts` 与 `session-manager.ts` 的 `llmOverride` 已具备）。  
收益直接可算：调研类子代理若占主模型成本的 30–40%，切到便宜模型是**净毛利提升**，不是技术炫技。

**③ 后台锚：吸收 durable 的 ownership 语义**  
上游做法（`durable/README.md:317-340`）：子会话用 `ownership: { kind: "task", taskId }` 归属父任务，崩了重跑能找到同一个子会话；提交用 `requestId` 保证幂等。  
⇒ 本仓 `runSubagent` 每次 `toSessionKey(...__sub_${randomUUID()})` **必然每次新建**（`session-manager.ts:3615`）⇒ 崩溃后重跑会**重复创建子会话并重复付费**。  
修法（不换轨、L2 自建）：给子会话记一份**归属索引**（父 taskId → 子 key），重跑先查索引。

---

### D5 · 上游 durable 的「概念 backport」（明确不换轨）

**边界重申**：本项**不主张**迁移 `pi-durable`、**不主张**升级 `pi-agent-core`——既有裁决（2026-12-22 §7）已用一手证据否掉。本项只做「把上游已验证的设计，逐刀搬进现有 L2」。

按「数据触发」排序（避免造死代码）：

| 优先级    | backport                               | 触发判据（可证伪）                                      | 落点                                                               |
| ------ | -------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| **P0** | **子会话归属 + 幂等提交**（D4③）                  | 已可触发：崩溃重跑重复创建子会话                               | `session-manager.ts:runSubagent` + `gate/subagent.ts`            |
| **P0** | **task checkpoint + restart_limit 语义** | 出现「交付执行器进程挂掉后状态机停在中间态」的生产样本                    | `apps/server/src/agent/delivery-*.service.ts`                    |
| **P1** | **usage 账本 → 让模型看得见成本**                | 直接对应 §1.5 的缺口：模型现在完全不知道 token/成本预算             | `services/pi-runtime/src/metrics.ts` + `session-manager.ts:2249` |
| **P1** | **门禁 park / 可恢复等待**                    | 出现「进程重启后交回件丢失/重复」的生产样本                         | `gate/plan-gate.ts` + `pending-registry.ts`                      |
| **P2** | **后台 compaction 不阻塞 idle**             | 观测 `pi_runtime_task_entry_truncated_total` 有样本 | `compaction-retention.ts`                                        |
| **P2** | **cache warming 主动预热**                 | 多 run 场景 `cacheRead` 占比异常                      | `model-assembly.ts`                                              |

**⛔ 反模式警告**：本仓已有一次「防御性登记 ≠ 防线」的实证教训（`needs_repair` 一律投「重试中」⇒ generate 步实为系统零动作 ⇒ 假信号）。⇒ **每条 backport 必须自带「正常路径零触发」的判据**，否则就是在造死代码 + 噪音源。

---

### D6 · Codemode 探索（先证伪，再立项）

**价值**：嵌套调用不进 LLM 上下文 ⇒ 批量编排从「N 次工具调用 + N 份结果」压成「1 次调用 + 1 份输出」。对画布产品的批量操作（排版网格、批量设参、批量连线）是**结构性**改善。

**⛔ 必须先证伪的两点**（不要跳过这一步直接立项）：

1. **嵌套执行入口要自建**：上游 0.99.2 harness 未提供 `ctx.executeTool()`（实测 `packages/agent/src/harness/` 全包无此符号），该能力在 `packages/coding-agent/src/core/nested-tool-calls.ts`，而本仓刻意不依赖 coding-agent（ADR-0001）。⇒ **spike 要回答的第一个问题是「自建嵌套入口 + 结果不入上下文的传递机制」的成本**。
2. **弱模型能否写出正确的编排脚本**：本仓历史教训（0.0.29/0.0.30 生产 E2E）证明弱模型会无视引导直调延迟工具、吃 vendor 硬编码的 `Tool X is unavailable` 且无恢复路径。⇒ codemode 若只对强模型可用，须明确**按模型能力分流**，不能默认全量开启。

**spike 判据**：

- 在 QuickJS sandbox 里能跑通「调用 3 个宿主工具 → 聚合 → 只返回摘要」的完整链路
- 宿主侧嵌套调用的**错误传播**语义明确（工具失败时脚本拿到什么）
- 编排脚本的**产物与逐工具直调等价**（判据：同一操作两条路径的画布最终态逐节点相等）

---

## 3. 优先级与依赖

```
D3 (eval 进 CI + prompt 单一真相)   ← 地基：无它则 D1/D2/D4 的效果不可证
   │
   ├──► D1 (预算墙重排：下沉 + 减点名 + 常驻收缩)
   │       │                        ← 与 D6 交汇：减点名才能让 tool_search 有货
   │       └──► D6 (codemode：批量编排)
   │
   ├──► D2 (变更预览 + 执行对账)
   │
   └──► D4 (subagent：能力分层 + 模型分层 + 归属幂等)
              │
              └──► D5 (durable 概念 backport，按数据触发逐刀)
```

**建议的起手顺序**（每一步都可独立上线、独立可验证）：

| 步 | 动作                                     | 判据                          | 预估 |
| - | -------------------------------------- | --------------------------- | -- |
| 1 | D3① prompt 单一真相 + ③ 零样本守卫              | eval 与生产静态段逐字符相等（硬断言）       | 小  |
| 2 | D3② eval 进 CI（退出码 1 卡闸 / 2 不卡闸）        | CI 出现 eval job              | 中  |
| 3 | D1 Step1 剩余：B-3 补完 + 扩到 8 个点名工具        | L6 余量 ≥ 400 字符（机器测）         | 中  |
| 4 | D4③ 子会话归属幂等（防重复付费）                     | 崩溃重跑不重复创建子会话                | 小  |
| 5 | D2 变更预览协议 + 宿主渲染（先不出 ghost）            | 确认卡含机器可读变更集                 | 中  |
| 6 | D1 Step2 规则改写 + Step3 常驻收缩 + 同步改 A1 判据 | 常驻 ≤ 28；tool_search hit > 0 | 大  |
| 7 | D4① ② 子代理能力/模型分层                       | 子代理走便宜模型；scoped_writer 有白名单 | 大  |
| 8 | D6 codemode spike（**先证伪**）             | 三条 spike 判据                 | 未知 |

### 3.1 执行顺序裁决（2026-12-23 20:40，基于实装状态复核）

**「充值后重跑纯 BYOK 基线」可以且应当放在最后**：它是 **D1 Step2/Step3 的验收前置**（改写提示词语义 + 收缩常驻集必须拿纯 BYOK 基线对账），而不是整个规格体系的前置。把基线放在所有「零语义变更 / 只补地基」的项落地之后测，基线反而更干净——它直接成为后续语义改写的唯一参照。

| 类别 | 项 | 状态 / 依据 |
|---|---|---|
| **可提前全量落地（已闭环）** | D3① prompt 单一真相（#1143，L6 余量 2→428，共享 `assembleStaticSegment`） | ✅ 已合并上线 |
| | D3③ 零样本守卫（`registry.parity.test.ts` J2 逐字符硬断言，L0 在 CI） | ✅ 已闭环；动态段盲区已显式声明 |
| | D3② eval 按需门禁 + 退出码分流 + S1–S11 + Step Summary 真判定（#1144/#1146） | ✅ 已合并上线，部署/取证/复测完成；复测抓到的 `--json` 重复 `degraded` 键缺陷由 #1148 修复 |
| | D2 确认卡变更预览 + 承诺执行对账（#1145，复用 `CanvasActionSchema`） | ✅ 已合并并经 runtime 部署激活（生产 dist `reservedNodeIds` / `plan-change-schema.js` 取证通过） |
| | D1 Step1 剩余（B-3 补完 + 工具引导下沉，L6 余量 428 ≥ 400 目标） | ✅ 已闭环（`prompt-lint` 1 条预警，硬线余量足） |
| **不提前实施** | D4③ 子会话归属幂等 | ⛔ 已裁决暂不立项：`subagent-task.service.ts` 已有 `requestId=subagent:${callId}`，上游无同 `toolCallId` 重试 |
| **必须等纯 BYOK 基线** | D1 Step2 规则改写 + Step3 常驻收缩 ≤28 + 同步改 A1 判据 | ⏳ 改提示词语义与工具可达性，无基线即不可证（报告 §4.3 + 用户 2026-12-23 授权口径） |
| **另立规格** | D4①② 子代理能力/模型分层、D6 codemode spike | 独立立项，不属本批规格 |

⚠️ **残留口径差**：`2026-12-23-prompt-single-truth-design.md` §9 T1 写「主组合 ≤2700」，实装为 2772（余量 428，满足报告 §2 D1 的「≥400 字符」验收锚但仍有 1 条 2720 预警）。继续压到 ≤2700 必然触及 `media_tool_policy` 的跨工具编排规则（规则 4/5/15），那已属 D1 Step2 语义改写范围 ⇒ **不提前动，留待基线后统一处理**。

---

## 4. 三条不要做的事

1. **不要为了「吃满上游」去吃没有产品载体的能力。** 本仓 2026-10-05 的自审已经写过这条（「先撑产品，别为吃而吃，产出 executionMode 这类零场景的死代码」），今天依然成立。D5 的每条都带**数据触发判据**，就是这条纪律的延续。
2. **不要把「工具数」当成能力指标去优化。** 44 常驻确实越过了 30–50 的准确率拐点，但收缩常驻集的**目的不是省 token，是让模型选得对**。判据必须是「任务完成率/工具误选率」，不是「常驻工具数下降」。⚠️ 本仓已有的反向教训：0.0.29/0.0.30 把工具全下沉后弱模型直调延迟工具吃 `Tool X is unavailable` ⇒ **下沉必须与资产点名同步减**（这正是 D1 Step2 排在 Step3 之前的原因）。
3. **不要在 D3 的闸门建好之前扩大改动面。** 当前状态下改提示词是**不可观测**的——CI 绿 ≠ 行为没变（eval 不在 CI + eval prompt 已漂移）。先把闸门建起来，再动规则、动工具、动门禁。

---

## 5. 一句话总结

> 这个 agent 的**工程质量**（上游原语消费、契约守卫、变异自检、状态机纪律）已经达到一线水准；它的**能力上限**却被三样东西卡住——**2 个字符的提示词预算**、**散文式的确认卡**、**不在 CI 里的行为闸门**。这三样都不是模型能力问题，都是可以在数周内拆掉的工程债。  
> 上游（durable 1.11 / codemode / Claude Code 的工具搜索与上下文分层）已经给出了答案，**但 2026-12-22 的裁决说得很对：不换轨，只 backport 概念**——本文第 2 节全部方案都遵守这条边界。

---

## 附：核实方法与一手来源

**本仓（只读）**：`services/pi-runtime/src/{session-manager.ts,tools/tiering.ts,gate/plan-gate.ts,gate/plan-gate-wiring.ts,tools/propose-plan.ts,tools/types.ts,tools/todo.ts,eval/{registry.ts,cli.ts,driver.ts,golden-cases.ts,canvas-multiturn-cases.ts},compaction-check.ts,compaction-retention.ts,metrics.ts,skills/loader.ts}`；`apps/server/src/agent/{agent.service.ts,delivery-execution.service.ts,delivery-runner.driver.ts,pi-runtime/prompt-registry.loader.ts}`；`apps/web/src/components/agent/{AskUserCard.vue,turnTimeline.ts,turnStatusBar.ts}`；`apps/server/src/skills/skills-parse.ts`；`prompt-registry/rules/*.md`；`.github/workflows/ci.yml`；`docs/agent/{architecture.md,tool-framework-roadmap.html}`；`docs/superpowers/specs/2026-11-15-b123-upstream-primitives-design.md`；`docs/superpowers/INDEX.md`；`docs/discussion/2026-12-22-*.md`

**vendor 0.99.2（只读镜像）**：`packages/agent/src/{agent.ts,agent-loop.ts,harness/*}`、`packages/agent/docs/harness.md`、`packages/durable/{README.md,src/tasks.ts,src/harness/tool.ts,test/examples/22-subagent-foreground.ts}`、`packages/codemode/README.md`、`packages/coding-agent/src/core/nested-tool-calls.ts`

**上游一手**：npm registry（`@earendil-works/pi-agent-core` / `pi-ai` / `pi-durable` / `pi-codemode` 全版本与 `dist-tags`）、`packages/{agent,ai,durable}/CHANGELOG.md` @ v1.11.0

**生态对照**：Anthropic《Effective context engineering for AI agents》《Claude Code skills/hooks/subagents 选型》《Claude Agent SDK tool search》；OpenAI Codex 文档（subagents、sandbox & approvals）；公开源码分析（Claude Code 七层压缩管线）

**本轮未做任何改动**：未修改任何代码/依赖/补丁，未提交、未开 PR、未部署。
