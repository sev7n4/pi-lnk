# 画布正文写入契约闭合（正文写入失效修复）

> 事故单：`cmxpmwjrh0b4ao201ealwkll2`（2026-12-16 12:32–12:38 生产）
> 分支：`fix/canvas-write-content-contract`
> 状态：实施中（规格先于代码）
> 前序：#451（2026-10-17 `upsert_prompt_node` 下线）、`turn-text-node-guard.ts`（2026-11-07 事故遗留观测）

## 0. 一句话

Agent 用 skill 明文教它的参数调用写工具，而工具 schema **没有这个参数**、TypeBox 默认**不拒未知字段**、
工具回执是**入参回声** —— 三者叠加使「正文」在工具边界上蒸发，而 Agent 用同一份自造证据宣称「已写好」。

## 1. 生产取证（已闭合）

会话 `cmxpmwjrh0b4ao201ealwkll2`（threadId 同名），生产 sqlite `/app/apps/server/data/lnkpi.db`。

| 取证面 | 事实 |
|---|---|
| 落库 | `text-1797395666188-25` → `data.content = ""`（长度 0）；`text-1797395687900-26` → **无 content 键**；两者 `status=draft` |
| 对照组 | `digest-canvas`（系统管道写的画布总览）→ `content` 长 4710 ⇒ 画布落库管道正常，**只有 Agent 写入通道坏了** |
| 模型意图（AgentEvent g=1595 s=33） | `upsert_media_node` 的 args 里**有完整大纲正文 2172+ 字** |
| 落库动作（g=1596 s=34） | `add_node` payload 的 `data` 里 **`content` 键消失** |
| 工具回执（g=1596 s=35） | `{"ok":true,"nodeId":...}` + 回显**不含 content 的 action** ⇒ 模型据此判定"写好了" |
| 全轮工具调用 | `load_skill / ask_user×3 / recall_memory / todo_write×2 / upsert_media_node×2 / connect_nodes` —— **从未调用 `set_node_text`** |
| 服务端守卫（12:34:57 日志） | `turn_text_nodes_unfilled session=… nodes=text-…-25,text-…-26 — 本轮新建文本节点仍为 draft 且无正文，assistant 不应声称已完成` ⇒ **系统当场识别了，但只 warn 不阻断** |
| 用户损失 | 大纲 2172 字 + EP01 完整剧本，**既不在画布、也不在聊天里**（只存在于 AgentEvent ledger） |

## 2. 根因：三层契约互相矛盾，skill 赢出

```
skills/drama-script-writing/SKILL.md:74  →  「upsert_media_node（prompt 作标题、content 为正文）」
services/pi-runtime/src/tools/canvas-write.ts:142-147
                                          →  schema: {target_type, prompt, title?, node_id?}   ← 无 content
prompt-registry/rules/media_tool_policy.md:11
                                          →  「upsert_media_node 建节点，按需 set_node_text 填参」  ← 正确
skills/drama-audio-design/SKILL.md:42    →  「回代码核实：upsert_media_node 只写 prompt/title」  ← 正确
```

模型加载的是**最具体最后加载**的 skill，于是照错的做。**模型不是幻觉了参数，是 skill 教它传了一个工具不接受的参数。**

### 四个断点（都在契约层，不在模型层）

| # | 断点 | 实证 |
|---|---|---|
| 1 | 参数未声明 + schema 静默放行 | TypeBox 默认不拒未知字段（仓库内实测 `loose ⇒ Check:true`） |
| 2 | `execute` 从不读 `p.content` | 不进请求体、不报错 ⇒ 意图零信号蒸发 |
| 3 | tool_result 是**入参回声** | 回显的是入参派生的 action，不是效果读回；用它验证结构上不可能失败 |
| 4 | Agent 没有读回能力 | `get_node` 工具存在且返回 content，但**不在 ALWAYS_ON 名单** ⇒ 落延迟集 ⇒ 本仓实测 tool_search 触发率 0 ⇒ **事实不可达** |

### 能力回归溯源

`#451`（`9ec543f2e`，2026-10-17）下线带 `prompt+content` 全量覆盖语义的 `upsert_prompt_node`，留言
「文案写入统一走 `upsert_media_node(target_type='text')`」—— 但后者**从来没有 content 参数**。
从那天起，「建即带正文」这项能力在工具面上**无归属**，至今 60 天。

### 为什么复发：上一次修的是点位，不是契约

同族事故 **2026-11-07 `cmw56hqit00nck801povzca3e`**：正文被 `set_node_text` 写进**上一轮的旧节点**，
新节点留在 `draft` + 空 content，assistant 回「✅ 已完成！已在画布上新增 HTML 总结节点」。
当时修法是「pi-runtime 跨轮 id 纠偏」，`turn-text-node-guard.ts` 留作观测。
**触发路径完全不同（正文被静默丢弃，不是写错节点），却撞上同一个检测器、产出同一个结局。**

三种声明被混为一谈：

> ① 工具**接受**了请求（receipt）→ ② 动作**发生**了（state）→ ③ 想要的**状态存在**（comparison）

只有 ③ 是「完成」，而平台只验了 ①。

## 3. 上游与生态对齐（已核实，非凭印象）

### 3.1 上游 pi（本仓 vendor 内，已逐行核实）

| 事实 | 出处 |
|---|---|
| 工具入参用 TypeBox schema 校验 | `vendor/…/packages/ai/src/utils/validation.ts:317` `validateToolArguments` |
| 校验失败抛错 | 同上，`throw new Error(errorMessage)` |
| **校验链真实在 durable lane 上** | `vendor/…/packages/agent/src/harness/runtime/drive/tools.ts:447` → `prepareToolCall` → `execution/tools.ts:93` `validateToolArguments` |
| 校验失败 ⇒ **回喂模型可自愈** | `execution/tools.ts:67` `immediateError(...)` → `createErrorToolResult(message)`，`isError=true`、`terminate=false` |
| 本仓 runtime 走 durable lane | `services/pi-runtime/src/session-manager.ts:22` 导入 `AgentHarness`（vendor `packages/agent`）；⛔ **不进 legacy `agent-loop.ts`**（该文件注释亦明确记载「durable `AgentHarness` 走 `Lane` 运行时、根本不进 agent-loop」） |

**TypeBox 行为实测（仓库自带 typebox 1.3.7，在 `services/pi-runtime` 内跑）**：

```
loose  (现状 schema)      => Check: true  | Errors: []
strict (additionalProperties:false) => Check: false | Errors: ["must not have additional properties"]
Value.Convert(strict, args) => 保留 content 键（不丢弃） ⇒ 不会「静默删字段后再放行」
```

⇒ 闸门一**只需给 schema 加 `additionalProperties: false` 一个开关**，零新机制，且复用上游既有校验链。

### 3.2 生态共识（Codex / Claude Code / 通用 agent 工程）

- **「2xx 响应或模型自述不是恢复证据」**（Codex 系）；Claude Code 有公开 issue 记录文件被静默截断，
  结论是**每次写后查字节数**。
- **完成单位 = 经独立读回验证的世界状态**，不是上下文里一条绿工具消息。
- **「could not verify」是合法终态，编造成功不是。**
- 回读的是**状态**，比对的是**意图** —— 不是比对工具自己的回声（同源回声结构上不可能失败）。

## 4. 方案：四道闸门

> 每道闸门**独立生效**：任一道缺失，其余仍能拦住本次事故；不做「全部-or-nothing」的单点修复。

### 闸门一｜契约闭合 —— 吃满上游 pi，零新机制

所有**写工具** schema 开 `additionalProperties: false`。

- 触发路径（生产同款）：模型传 `content` → 上游 `validateToolArguments` 抛错 → `createErrorToolResult(isError:true)`
  → **回喂模型** → 模型当场知道该用 `set_node_text` → 自愈重试。
- 上游自身 `protocol.ts` / `session-worker.ts` 就是这么写的；本仓 40+ 工具一个没开。
- ⚠️ **必须验证**：`Value.Convert` 不丢弃未知字段（已实测），否则会「删字段后放行」＝ 换一种静默。

### 闸门二｜能力对齐 —— 回归而非新建

`upsert_media_node` 的 `target_type === 'text'` 分支持**可选 `content`**：

- **不新增工具**：`upsert_prompt_node` 的能力原样回归现役工具，与 `set_node_text` 形成 create/update 对称。
- **媒体节点传 content 直接 fail-closed**：复用 `setNodeContent` 既有拒绝规则（`agent-canvas-tools.service.ts:2051`）。
- 同步修正 `skills/drama-script-writing/SKILL.md:74` 的错误契约。

> 备选（skill 强制「建 + set_node_text」两步）**更弱**：两步之间任何一次静默失败都复现本 bug，单步原子写才稳。

### 闸门三｜效果回读 —— 治本的那一层

写工具落库后**从 SSOT 读回节点**，与入参逐字段比对（长度 + hash），证据放进 `tool_result` 的 `details`
（沿用既有 `withWriteSignal` 的 `details` 约定，**不新造协议**）。

- 比对不过 ⇒ 工具**直接报错** ⇒ 模型立刻自愈。
- 读回走既有 `POST /agent/internal/get-node`（Nest 侧 `getNode` 从画布 SSOT 读），**不新造端点**。
- ⚠️ **读回的是状态，不是入参回声** —— 这是与断点 3 的本质区别。

> ⚠️⚠️ **取值层级必须与真实生产形状一致（2026-12-16 生产取证修正）**：
> `NestClient.post` 返回的是 `payload.data`（**已拆 `{code,message,data}` 包络**）
> ⇒ 服务端返回的 `writeVerified` 在**响应顶层**，不是 `data.writeVerified`。
> 首版实现读 `data.data.writeVerified` ⇒ 恒 `undefined` ⇒ **闸门三在生产上从未生效**，
> 而配套测试桩恰好也造了同款错层级 ⇒ **判据假绿**。
> ⇒ 现在：① 断言同时接受顶层与 `.data`（顶层优先）；② 证据**上提到 `details.writeVerified`**（结构化可读，
> 不必解析 content 文本 JSON）；③ 测试桩改成**生产真实形状**，并由判据钉死。
> 详见 §6.1 的 M11/M12。

### 闸门四｜收束强制 —— 两级（可救则救，不可救则不许说谎）

```
本轮新建文本节点收束后仍为 draft + 空正文
        │
        ├─ ledger 里有模型原始 tool_call args 的 content
        │     ⇒ 【自动补写】用该 content 回填节点（本次事故可 100% 救回）
        │       补写后仍走闸门三读回校验
        │
        └─ ledger 里没有 content
              ⇒ 【不许说谎】阻断「已完成」声明 ⇒ 画布节点标「待填写」
                 + assistant 被告知「产物未落地，不得声称已完成」
```

**裁决依据（见 §7）**：优先「自动补写」而非「阻断」，因为阻断会让用户拿到一句道歉而不是内容；
但「不可救」时必须阻断 —— 编造成功不是合法终态。

> ⚠️ 自动补写的数据来源是 **AgentEvent ledger 里模型原始 tool_call args**（不是模型重新生成），
> 补写内容 = 模型原本的意图，语义无损。

#### ⚠️ 闸门四的「定位」必须确定性，不能靠顺序猜（2026-12-16 生产取证修正）

首版 L1 只在「模型显式给了 `node_id`」时记录意图，而**创建场景**（`upsert_media_node` 新建节点）
模型**无从得知**服务端分配的 nodeId ⇒ 意图被整体丢弃 ⇒ **L1 永不触发** ⇒ 事故里
1915 + 657 字正文**根本拿不回来**（事故两次 `upsert_media_node` 的 args 均无 `node_id`，生产取证实证）。

修法（**不靠顺序猜，靠 `toolCallId` 确定性配对**）：
`tool_call` 与 `tool_result` 共享 `toolCallId`；`tool_result.result.details.actions[0].payload.id`
= 那次调用**真实创建**的节点 id ⇒ 「模型想写什么」与「写到了哪个节点」由同一个 toolCallId 绑定 ⇒ **无歧义**。

生产实证（事故会话，2026-12-16 取证）：

| gSeq | 事件 | toolCallId | content | actions[0].payload.id |
|---|---|---|---|---|
| 1595 | tool_call | `call_5493c0090bec450d955d799b` | 1915 字 | —（创建场景无 node_id） |
| 1596 | tool_result | `call_5493c0090bec450d955d799b` | — | `text-1797395666188-25` |
| 1964 | tool_call | `call_41d5c6a4b06045bc962c7386` | 657 字 | — |
| 1965 | tool_result | `call_41d5c6a4b06045bc962c7386` | — | `text-1797395687900-26` |

⇒ 1915 字 ↔ `text-…-25`、657 字 ↔ `text-…-26` **精确对应**。

#### ⚠️ 跨回合污染必须防（2026-12-16 修正）

L1 读 ledger 若只按 `threadId`，会把**上一回合**的 tool_call content 一并捞进来
⇒ 顺序兜底可能把**旧回合的正文写进本回合的新节点**（张冠李戴比空节点更危险 —— 用户无从察觉）。

⇒ ① 有 `runId` 时按 `(threadId, runId)` 精确取本回合
（生产实证：AgentEvent 40465 行仅 1 行 `runId` 为 NULL ⇒ 覆盖近乎完整）；
② 无 `runId` 时**禁用顺序兜底**（确定性配对仍安全：nodeId 不跨回合），
宁可走 L2 标「待填写」，也不写错内容。

## 5. 等价物检索（不重复造轮子 · AGENTS.md 第一原则）

| 需求 | 既有等价物 | 结论 |
|---|---|---|
| 未知参数 fail-closed | 上游 `validateToolArguments` + TypeBox `Compile` | **复用**，开 `additionalProperties:false` 即可 |
| 建即带正文 | `upsert_prompt_node`（#451 下线）的全量覆盖语义 | **回归**到现役工具，不新造工具 |
| 效果读回 | Nest `getNode` + `POST /agent/internal/get-node`；`upsertDigestNode` 已是「直写 persist + 读回」模式 | **复用**，不新端点 |
| 结果证据字段 | `withWriteSignal` 的 `details` 既有约定 | **扩展**，不新造协议 |
| 空正文检测 | `turn-text-node-guard.ts` 现成判据 `findUnfilledDraftTextNodes` | **升级**，不重写 |
| 正文救回 | AgentEvent ledger 已存模型原始 args | **直接复用** |
| 意图 ↔ 节点定位 | `toolCallId` 在 tool_call / tool_result 间共享；`tool_result.details.actions[].payload.id` 是真实节点 id | **直接复用**（不新造关联表） |
| 回合隔离 | `AgentEvent.runId`（pi-runtime operationId，落库唯一键的一半） | **直接复用** |
| 工具契约漂移检测 | — | **无等价物**，需新增判据（§6 判据 1） |

## 6. 判据（防假绿，缺一不可）

| # | 判据 | 咬得住的缺陷 |
|---|---|---|
| 1 | **契约守卫**（`scripts/verify-tool-args-drift.ts`，接入 CI）：扫描 `skills/` + `prompt-registry/` 中以「参数角色」出现的参数名，必须 ⊆ 工具 schema 声明 | 本次 skill 漂移 |
| 2 | **schema 守卫**：写工具传未声明字段 ⇒ 报错回喂模型（`prepareArguments` 归一 + 跨工具错投拦截） | 断点 1 |
| 3 | **效果判据**：`upsert_media_node(content=…)` 后从画布 SSOT 读回，`data.content` 必须等于入参 | 断点 2（变异自检：删掉 content 映射 ⇒ 必红） |
| 4 | **端到端**：用**独立读路径**断言正文非空（不采信写路径自证） | 断点 3 |
| 5 | **零告警判据**：正常路径下 `turn_text_nodes_unfilled` 必须零命中 | 闸门四误报 |
| 6 | **回喂判据**：读回不通过时工具必须抛错（`isError`）⇒ 模型可自愈 | 断点 1 的「报错但模型看不到」变体 |
| 7 | **证据层级判据**：读回证据必须能被 runtime 在**生产真实形状**（顶层）上取到，并上提到 `details.writeVerified` | 闸门三「层级错 ⇒ 恒放行」 |
| 8 | **生产数据回归判据**（`turn-text-node-closure.prod-regression.test.ts`）：用事故会话**真实 ledger 形状**做 fixture ⇒ 两份正文各自精确归位 | L1「创建场景定位不到 ⇒ 永不触发」 |
| 9 | **跨回合隔离判据**：无 runId 时顺序兜底必须禁用 ⇒ 零命中 | L1「张冠李戴」 |
| 10 | **画布写治理白名单判据**（`canvas-write-governance.test.ts`）：闸门四新增的 2 个 `canvasData` 写点必须登记进 `agent.service.ts` 白名单（1→3），且逐处给出合规理由（事务内读 → applier op → 事务内写回 + staged 守卫） | 新写点绕过 P1-C 治理通道 / 漏审计登记 |

> ⚠️ **判据 10 的教训（CI 实证）**：闸门四 L1/L2 补写落在 `agent.service.ts` 内而非 `canvas-op-write.ts`，
> 首版只跑「本单相关测试文件」全绿 ⇒ **CI 全量 3561 个测试里唯一红的正是治理守卫**（登记 1 / 实际 3）。
> ⇒ 新增任何 `canvasData` 写点后，**必须跑 server 全量**（不能只跑改动文件），
> 且改白名单是**审计动作**：逐处核实事务/staged/applier 三要素后才可加数，不得为转绿直接改数字。

### 6.1 变异自检结果（已执行，非声明）

| 变异 | 改回缺陷形态 | 目标判据 | 结果 |
|---|---|---|---|
| M1 | runtime `assertWriteVerified` 提前 return（关闭闸门三） | runtime 判据「读回不通过 ⇒ 抛错」 | ✅ **RED**（fail 1） |
| M2 | runtime 不透传 `content`（回到原事故形态） | runtime 判据「content 透传到 Nest body」 | ✅ **RED**（fail 1） |
| M3 | runtime 关闭跨工具错投拦截 | runtime 判据「set_node_text 传 title ⇒ 报错指向 update_node」 | ✅ **RED**（fail 1） |
| M4 | runtime 关闭别名归一 | runtime 判据「node_idx→node_id / text→content」 | ✅ **RED**（fail 2） |
| M5 | server `addNodesBatch` 不落 `content` | server 判据「data.content 真落库 + status=completed」 | ✅ **RED**（fail 1） |
| M6 | server `compareWriteIntent` 恒返回 match=true | server 判据「读回证据 match=true」 | ✅ **RED**（fail 1） |
| M7 | `compareWriteIntent` 在 match=true 时只给意图侧摘要（模拟入参回声） | shared 判据「两侧摘要都存在」+ server 判据「读回侧摘要必须存在」 | ✅ **RED**（shared fail 1 / server fail 1） |
| M8 | `buildBackfillActions` 不写 `content`（闸门四 L1 补写失效） | server 判据「补写动作的 data.content 就是模型原始正文」 | ✅ **RED**（fail 1） |
| M9 | `upsert_media_node` schema 删掉 `content` 声明 | 契约守卫「skill 教了 schema 不接受的参数」 | ✅ **RED**（精确报出 `upsert_media_node.content`） |
| M10（反向） | skill 里删掉 `content` 的参数描述 | 契约守卫 | ✅ **GREEN**（证明判据只抓真漂移，不报枚举值 `text`） |
| M11 | runtime 断言只读 `.data.writeVerified`（删掉顶层取值 ⇒ 回到层级错形态） | runtime 判据「读回不通过 ⇒ 抛错」（生产形状） | ✅ **RED**（fail 1，精确指向目标判据） |
| M12 | runtime 删掉 `details.writeVerified` 上提 | runtime 判据「证据上提到 details」×2 | ✅ **RED**（fail 2） |
| M13 | server 删掉 `toolCallId` 配对（回到「只认 node_id」形态） | 判据 8「创建场景定位」+「两次创建不串台」+「兜底不覆盖事实」 | ✅ **RED**（fail 3） |
| M14 | server 忽略 `allowOrderFallback=false`（跨回合兜底不禁用） | 判据 9「跨回合零命中」 | ✅ **RED**（fail 1） |
| M15 | 治理白名单 `agent.service.ts` expected 3→1（模拟漏登记新写点） | 判据 10「写点必须登记」 | ✅ **RED**（精确报「登记 1 与实际 3 不符」+ 打印合规理由） |

> ⚠️ 变异残留纪律：每次变异后**回读验证**并全仓扫 `MUTATION` 标记；
> M5 曾在下一轮测试中残留，导致一次「假失败」——已定位并还原（见当日日志）。
> M11–M15 每一轮都已**还原 + 全仓扫描确认零残留** + 复跑转绿。
> M15 的还原曾因 shell 复合命令中途报错（exit 13）导致 `cp` 未执行、变异残留 ——
> 靠**回读 `expected` 值 + 与备份 `diff`** 才捕获；⇒ 变异还原后必须**独立回读验证**，不可假设 `cp` 成功。

### 6.2 判据设计的两个关键取舍

**① 闸门一不做「全量 strict」——生产取证否决了它。**
全量 `additionalProperties: false` 会把约 **9%** 的正常意图从「成功」变成「当场失败」
（生产取证：近 3000 次 tool_call）。故改为**定向**：
上游原生 `prepareArguments` 做**别名归一**（静默救回，零失败）+ `execute` 入口拦**跨工具错投**（报错回喂）。
⚠️ `additionalProperties: false` 仍是**已验证可行**的选项（上游 `validateToolArguments` 会拒绝未知字段，
实测 `Check:false / "must not have additional properties"`，且 `Value.Convert` **不丢弃**未知字段 ⇒ 不会「静默删字段再放行」），
本单不用它是**范围决策**，不是技术不可行。

**② 静态扫描器（判据 1）是「替身」，必须先证明它咬得住真缺陷。**
首版正则漏掉了真实缺陷（`content` 是中文括号里的「参数角色」而非 `tool.param` 形态），
且对 `text`（枚举取值）产生假阳性。修正过程：
**句子级归属**（一句只出现一个工具才判）→ **角色词规则**（反引号词后紧跟「传/为/作/填/写」才算参数）→
**枚举值排除**。修正后精确命中 1 处真实漂移、零假阳，并用 M9/M10 双向变异自检锁定。

**③ 「替身重写生产逻辑 ⇒ 判据必然假绿」——本次实测又踩了一次（M11）。**
runtime 测试桩若把服务端响应当成 `{data:{writeVerified}}`（**未拆包络**），
而真实 `NestClient.post` 返回的是**已拆包络**的 `{writeVerified}` ⇒
断言读 `.data.writeVerified` 时恰好命中 ⇒ 闸门三在生产上恒放行也测不出来。
⇒ **桩的形状必须等于生产形状**；凡涉及跨进程边界的判据，先用生产取证确认那一层的真实结构再写桩。
（这与仓库既有教训「替身里重写生产逻辑 ⇒ 判据必然假绿」同源，本单把它落成了具体动作：
先在生产 sqlite 上把 `tool_call` / `tool_result` 的真实 JSON 形状打出来，再照抄进 fixture。）

### 6.3 静态门禁

⚠️ **vitest 只转译不类型检查** ⇒ 本地「测试全绿」**不覆盖类型面** ⇒ 提交前必须补类型检查
（shared `tsc` / server `tsc` / runtime `tsc` / web `vue-tsc` 各一次）。
实证：PR #1134 首跑 CI 红在 `packages/shared build`（TS2345），本地 vitest 全绿 ⇒ **「全绿」≠「可构建」**。

本单实际执行：`shared tsc` ✅ / `server tsc` ✅ / `runtime tsc` ✅ / `web vue-tsc` ✅。

### 6.4 镜像约束（重要）

⛔ `pi-runtime` 的依赖面**刻意不含 `@lnkpi/shared`**（加进来会拖入整个 zod 依赖树并改镜像构建链；
既有先例：`canvas-group.ts` 的 `GROUP_COLOR_KEYS`）。
⇒ 别名表**只有一份**（runtime 侧 `write-intent-guard.ts`），
静态扫描脚本 `scripts/verify-tool-args-drift.ts` **直接读 runtime 源码**提取它 ⇒ 两处不可能漂移。


## 7. 闸门四收束语义裁决（产品决策）

见 §4 闸门四。核心取舍：

| 方案 | 用户体感 | 治本程度 | 裁决 |
|---|---|---|---|
| A 只 warn（现状） | 差（拿到一句谎话） | 零 | ✗ |
| B 只阻断「已完成」 | 差（拿到一句道歉） | 中（说真话但没产物） | ✗ |
| C 只自动补写 | 好 | 中（但 ledger 无 content 时失效） | ✗ |
| **D 两级（能补则补，不能补则不许说谎）** | **好** | **高** | **✓ 采纳** |

补充原则（agent 工程视角）：

1. **「完成」的定义必须收窄为「经独立读回验证的世界状态」**（不是 receipt、不是 action）。
2. **可恢复优先于阻断**：用户要的是内容，不是一句道歉；但「不可救」时必须说真话。
3. **声明与事实的偏离必须可机器检出**（闸门三 + 守卫升级），不能只靠日志。
4. **不留「静默」出口**：任何写通道都必须要么「成功且被验证」，要么「明确失败」。

## 8. 待办 / 范围

- [ ] 闸门一：写工具 schema `additionalProperties:false`
- [ ] 闸门二：`upsert_media_node` 支持 `content`（text 分支）+ 媒体节点 fail-closed + 修 skill
- [ ] 闸门三：写后读回 + `details` 证据
- [ ] 闸门四：守卫升级为两级收束（自动补写 / 阻断说谎 + 画布标「待填写」）
- [ ] 判据 1–6 + 变异自检 + `tsc --noEmit`
- [ ] 生产取证：新会话端到端验证 content 真落库；复现缺陷形态时守卫生效

### 明确不在本次范围

- 不新增工具（不引入 `upsert_prompt_node` 复活体）。
- 不改 `turn-text-node-guard` 的检测判据本身（只升级它的处置）。
- 不动 `prompt-registry` 的组合/降级常量结构（仅修 `drama-script-writing` skill 的错误契约行）。
