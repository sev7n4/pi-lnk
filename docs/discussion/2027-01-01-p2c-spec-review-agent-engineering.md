# P2-c 立项规格评审（agent 工程视角）— 推翻 D1 选型，重构为「profile 化写手子 run」

> 日期：2027-01-01 · 评审对象：`2027-01-01-p2c-writer-subrun-continuity-design.md` 草案 v1
> 方法：上游源码取证（vendor/earendil-works/pi）+ 本仓 runtime/ server 代码取证 + C4 原始规格回读 + 行业对标（Claude Code subagents / Codex session-worker / WorkBuddy 专家包）
> 结论先行：**v1 的 D1（server 编排派生独立会话）选型错误，D2 层① 把协议文本当数据解析脆，D3 编排工具属多余面。修订为 runtime 内 fork + writer profile，server 侧编排面整体砍掉。**

## 1. 上游取证：pi-agent-core 与 Codex 同源产品给了什么

### 1.1 上游核心包（packages/agent）没有 subagent，但有三个更底层的原语

| 原语 | 位置 | 对本问题的意义 |
|---|---|---|
| **Session fork** | `harness/session/fork.ts` + `fork-policy.ts`：`createForkSnapshot`，`ForkOptions` 支持 `scope: "branch"` + entry 选择 + position | **部分分叉是一等原语**——fork 不必然继承全量父 transcript，entry 集可选。这直接推翻「fork = 全量上下文拷贝，无法做上下文最小集」的直觉 |
| **Harness skills** | `harness/skills.ts`：SKILL.md frontmatter + `formatSkillInvocation` + references 相对路径解析 | skill 是上游一等概念；「方法论 references 渐进披露」不是 WorkBuddy 发明，是上游 harness 契约 |
| **Lane / declared set** | `lane.getActiveTools / setActiveTools`（toolset-overlay.ts 消费的 vendor 双向接口） | 会话级工具面运行态读写，host 不持快照——**per-session 工具档案的机制面已存在** |

### 1.2 Codex 同源产品（packages/coding-agent experimental）的多 agent 形态

`session-worker-manager.ts` + `coordinator-entry.ts`：**coordinator + session worker**——每个 worker 是独立进程、独立 session key、chord 控制通道（token + control address）、demand-based 启动、15s 启动超时 / 10s 关停超时。加上 `pi-agent-core` 的 `BACKGROUND_CONTEXT` / `TODO_CONTEXT` 上下文类型。

启示：业界最接近的形态（Anthropic 内部 Codex 类产品）选择的是「**进程级隔离 + 控制协议**」，适合跨仓重活；而 C4 已落的「**进程内 fork 隔离 + 工具面收窄 + 报告回流**」适合会话内派生。P2-c 的写手属于后者——单仓画布写、分钟级、需要帧透出与用户观测。**不需要为它引入进程级 worker 模型**（那是给 eval runner / 跨服务重活预留的形态）。

### 1.3 Claude Code / WorkBuddy 的同构经验

- Claude Code subagent（Task 工具）：per-subagent **工具白名单 + 独立上下文 + 结构化终报告**。白名单是 subagent 定义的一部分，不是全局常量。
- WorkBuddy 专家 = 人设 + 方法论 references + 绑定技能 + 工具/连接器白名单 + 交付契约与确认门；技能 = SKILL.md + references 渐进披露。
- 共同点：**「角色」的工程落点是「工具面 + 上下文边界 + 交付契约」三元的绑定**，人设文本只是最表层。

## 2. 本仓取证：C4 与 runtime 现状

1. **C4 一期把「可写工具 / 专家团」列为非目标（§2），是二期预留而非架构律**。`gate/subagent.ts` 注释「白名单按副作用面三类划分」是 Explore 型合同的安全边界；`SUBAGENT_TOOL_WHITELIST` 是**全局常量**，不是 profile 化设计——这是 C4 一期的收窄，不是终态。
2. **子会话本来就是 fork 实现的**：`session-manager.ts:3719 runSubagent` → `repo.fork`（子键 `${source.id}__sub_${forkId}`）→ `lane.setActiveTools(sub.subagentToolNames, ctx)`（L3789）做工具面覆盖。**fork 后工具面定制点已存在**，白名单换成 profile 只是常量 → map。
3. **全链观测面已齐**：帧透出 → Nest `subagent-task.service`（D2 单据，fail-open）→ `subagent-barrier` 回注（`composeBarrierFollowUp`）→ `collect_subagent_result`。TTL 300s/turn 30/并发 2 三件套硬编码，profile 可带自己的三件套参数（写手 10min 合理）。
4. **写面治理成熟**：`set_node_text` / `upsert_media_node` 都是 runtime 注册工具；`upsert_media_node.storyboard` 白名单（P2-b D8）刚扩 episode。写手 profile 白名单 = `todo_write` + `get_node` + `set_node_text` + `upsert_media_node`（∩ 已注册面），分镜生成类付费工具不进。
5. **上游 fork 原语支持裁剪**：`ForkOptions.scope="branch"` + entry 选择 ⇒ 「上下文最小集」可实现为 fork 裁剪（C4 §4-7 二期预留项），不需要 server 侧组装注入。

## 3. v1 规格缺陷逐条（自我否定）

| # | v1 设计 | 缺陷 | 修订 |
|---|---|---|---|
| ① | D1：server 编排派生独立会话（`writer-run.service.ts` 走 `chat/conversation` 形态） | **重复造轮子 + 第二编排脑**：fork 隔离/三件套/帧透出/D2 单据/barrier/collect 全部既有，server 侧重来 = 失败重入面 ×2、观测投影缺失、与 creation-chain 形成两条派发路径；且违反本仓 review §9.1 既有裁决「专家是产品层打包，子 agent 是执行层载体」——把执行层载体的活安排给了产品层 | **runtime 内 writer profile**：`spawn_subagent` 加 `profile` 参数（`explore` 缺省 / `writer`），profile = 白名单 ∩ 三件套参数的绑定；server 编排面砍掉 |
| ② | 上下文最小集 = server 读画布内联进首条 user 消息 | fork 继承全量父 transcript，server 注入只增不减 ⇒ 「上下文隔离」名不副实；且组装逻辑散在 server，无法被其他角色复用 | **fork 裁剪**（上游原语）：写手 fork 选 entry 集 = 上下文最小集（S2 骨架/本集梗概/四清单/账本/EPk-1 剧本对应 entry），由 runtime 按派发参数裁剪 |
| ③ | 回执 = server 解析账本五小节 markdown 取「分场清单/与大纲出入」两节 | **把协议文本当数据解析**——skill 协议是给人看与给模型看的，模型偶发不守格式 ⇒ 解析脆；且回执真源混在用户面 artifact 里 | 回执 = **子 run 终报告本身**（工具返回值，天然结构化边界，`collect_subagent_result` 既有通道）；账本五小节保持纯用户面 artifact；连续性比对另起确定性工具（见 ⑤） |
| ④ | D3：server 新编排工具 `dispatch_writer_episode` | spawn 本来就是模型自主行为（C4 §3.1 原设计）；server 再立一个派发工具 = 平行派发入口 + 幂等/冲突门重做一遍 | 砍掉。冲突防覆盖由写面既有治理承担（`set_node_text` 到已冻结节点被 P1-C 治理拦截；`upsert_media_node` 标题契约由 skill 协议 + 发现器兜底） |
| ⑤ | D2 层① 纯函数比对由 server 在回执合成时调用 | 比对结果若只在回执里，写手**没机会自改**（差异报告到不了子 run 循环内）；「注入重写轮」v1 里没有机制承载 | **连续性比对做成确定性只读工具 `check_continuity`**（tier=read，主会话与 writer profile 都可用）：写手写完自调 → 拿结构化差异 → 自改一次 → 报告里带差异摘要。专家 = 「确定性校验器工具化」，主会话/后续审校角色同样可复用（不是写手专用） |

## 4. 修订后的 P2-c 架构（v2）

**一句话：写手子 run = spawn_subagent 的 writer profile（runtime fork 裁剪 + 写面白名单 + 独立三件套），连续性审校 = check_continuity 确定性工具 + rubric LLM 只报；server 零新编排服务。**

```
主会话（skill 写手协议驱动）
  └─ spawn_subagent(profile="writer", task=单集写作单, trimEntries=[最小集 entry])
        ├─ fork 裁剪：只带上下文最小集（上游 ForkOptions entry 选择）
        ├─ 工具面：todo_write / get_node / set_node_text / upsert_media_node / check_continuity
        ├─ 写：EPk 剧本节点 + 本集流水账本节点（既有画布契约，P2-b 发现器零新契约）
        ├─ 自检：check_continuity（确定性）→ 自改一次（写手协议既有条款）
        └─ 终报告 = 结构化回执（分场清单 + 与大纲出入 + 差异摘要）→ barrier 回注主会话
```

- **观测**：帧透出 + D2 单据照常（profile 进单据字段，Nest 观测零新面）。
- **失败重入**：主会话重新 spawn 即重入；子 run 失败回执 reason 枚举复用 C4 既有 status。
- **server 改动收窄为**：① `subagent-task` 单据加 profile 透传字段；② `check_continuity` 的 server 实现读画布两节点 + 调 shared 纯函数（`packages/shared/src/continuity-check.ts` 照旧新增）；③ skill 0.9.0 写手协议升级（含 profile 派发参数与 trim 清单）。

### 4.1 与行业形态的对齐声明

| 维度 | Claude Code subagent | Codex session-worker | P2-c v2 |
|---|---|---|---|
| 隔离单位 | 会话（Task） | 进程（chord 控制） | 会话（fork） |
| 工具面 | per-subagent 白名单 | worker 进程全量+插件选择 | **per-profile 白名单** |
| 上下文 | 独立 fresh | 独立 fresh | **fork 裁剪到最小集** |
| 回流 | 终报告文本 | 消息协议 | 终报告 + barrier 回注 |
| 生命周期 | 主 agent 控制 | coordinator demand 化 | 主 agent 控制（三件套兜底） |

选 fork 而非进程级的理由：写手与主会话共享同一画布数据面（fork 天然同 store 语境）、分钟级任务不值得进程成本、观测/单据/barrier 全复用。

## 5. 「专家 = 角色 + 方法论 + 技能」的落角点审计（回答用户之问）

你的拆解是对的，且与 WorkBuddy 专家包同构：**专家 = 人设 + 方法论（references）+ 技能 + 工具白名单 + 交付契约**。但本仓的现状是**散装**——每个要素都有落点，却没有一个绑定层把它们钉成「角色」。逐项审计：

| 要素 | 本仓落点（真实文件） | 层 | 现状缺陷 |
|---|---|---|---|
| **人设/角色** | `skills/drama-script-writing/SKILL.md` 前置段 + `prompt-registry/rules/*.md`（组合进系统提示词） | 表达层 | 人设散在 skill 与 prompt 两处，无单一角色档案 |
| **方法论/思考框架** | `skills/*/references/method-*.md`（长剧/短剧方法）、`rubric-*.md`（5 视角评分表） | 表达层 | 已渐进披露 ✓；但 rubric 与「谁在什么阶段触发」无绑定 |
| **目标** | 派发任务文本（spawn task）+ 链阶段完成闸（`creation-chain.service.ts` 各 stage gate） | 编排层 | 目标只活在当次任务文本里，无角色级目标声明 |
| **流程/分工** | 七步链 S1–S7 状态机（server 权威）+ skill 协议小节（写手协议/分镜协议） | 编排层 | 链是机器流程，skill 是模型流程，两面对齐靠文档纪律（门禁脚本兜底） |
| **任务拆解** | C1 `todo_write` + spawn task 文本 + 逐集派发（P2-b episode 通道） | 执行层 | ✓ |
| **工具链** | tier 装配初值 + `toolset-overlay`（运行态收窄）+ 子会话白名单（`gate/subagent.ts`）+ 写治理（P1-C 机器守卫） | 治理层 | 白名单目前全局单份，**profile 化后 per-role 白名单才有了落点** |
| **交付契约/确认门** | `awaiting_user` 交回态 + 完成闸/冻结确认 + 卡片白名单（A2-3） | 治理层 | ✓ |

**结论**：本项目缺的不是要素，是**角色档案（role card）绑定层**。v2 的 writer profile 恰好是第一个需要它的场景——profile 的机器面 SSOT 是 gate 常量（`WRITER_TOOL_WHITELIST` + 三件套参数），人读面落在 `skills/drama-script-writing/references/role-card-writer.md`（人设/目标/工具面/上下文最小集/交付契约/触发阶段的绑定声明，引用 gate 常量名做交叉校验锚点）。后续任何新角色（审校、分镜师、配音导演）按同款约定登记，rubric 触发时机、工具面、链阶段从此有单一绑定声明可查——这是把「专家」从散装升级为工程对象的最小代价路径，不新建引擎、不加新概念面。

## 6. 待裁决点（v2 版，替换 v1 §8）

1. **profile 参数进 `spawn_subagent` vs 新工具 `spawn_writer`**：v2 草案倾向 profile 参数（一个工具一种心智，C4 单工具契约延续）；新工具的好处是 schema 自说明。倾向前者。
2. **fork 裁剪的最小集清单**：由派发参数显式列 entry（主 agent 决定，灵活）还是由 runtime 按 skill 声明固定（纪律强、灵活弱）。倾向：派发参数 + skill 协议声明清单 + `check_continuity` 兜底（账本不在上下文里时写手自然发现并报缺料）。
3. **写手并发与预算**：写手 profile 三件套建议 TTL 10min / turn 40 / 并发 1（写是重活且互相依赖 EP(k-1)，并发无收益）。是否同意。
