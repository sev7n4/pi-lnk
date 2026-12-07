# 方案确认门状态披露与工具搜索诚实性设计规格（P0+P1）

- **状态**：待评审
- **日期**：2026-12-07
- **来源**：会话 `cmxcr3jkh005fn701jzmz9ah4` 生产取证——用户方案确认卡 timeout 后说「好，继续推进」，模型 18 次 `tool_search` 找不到写工具，输出「当前平台画布文本节点创建工具不可用」，`canvasData=NULL` 一个节点未建。
- **一句话**：门禁 fail-closed 收缩写工具本身正确，缺陷在**状态未向模型披露**——本规格在既有 hook 上注入 plan-pending 状态说明、修正 `tool_search` miss 文案语义、补关联观测；**不改门禁判定、不放宽 execute 唯一解锁路径**。

---

## 1. 根因（生产取证，非推断）

事件流时间线（会话 `cmxcr3jkh005fn701jzmz9ah4`，thread `cmxcr3jkh005fn701jzmz9ah4`）：

| 时刻 | 事件 |
|---|---|
| g≈2481 | 模型调 `propose_plan`（方案确认卡） |
| g≈2511-2513 | 确认卡等 120s → `timeout` |
| g≈2514 | `decision:"timeout"`, `confirmed:false` → fail-closed 生效，`after_tool` 收缩 `write_light` 等 gated 写工具 |
| +2 分钟 | 用户说「好，继续推进」 |
| 最后一轮 | 模型 18 次 `tool_search`（`upsert_media_node`/`set_node_text`/`update_node`/`save_memory`）全部 miss → 输出「工具不可用」，`canvasData=NULL` |

代码侧印证：

- `gate/plan-gate.ts:102` `PLAN_GATED_TIERS = {gen, destructive, graph_batch, write_light}`；`canvas-write.ts` 的 `upsert_media_node`/`set_node_text` tier=`write_light` ⇒ 在 gated 内。
- `gate/toolset-overlay.ts` `computeNarrow` + `gate/plan-gate-wiring.ts` `after_tool`：`decision !== "execute"` 时 `setActiveTools` 把 gated 写工具**从模型 declared set 物理摘掉**；注释明写「写工具在常驻集，tool_search 无法找回」。
- `tools/tiering.ts:383-396`：`tool_search` miss 返回「以下目录仅供参考——这些工具当前【未激活，直接调用会报 unavailable】…完整目录」。目录只是**延迟池**，被门禁摘掉的常驻工具不在其中；把目录说成「完整目录」+「未激活」是语义错误。

**结论**：模型那句「不在我当前工具列表」是**事实陈述**，不是幻觉。它看到的是工具真的消失、搜索真的找不到、返回的目录里真的没有。根因是**门禁状态机的状态披露缺失 + 搜索返回语义错误**，不是模型能力问题，也不是单纯的上下文工程问题。强模型同样会得出「工具不可用」，只是措辞不同。

**被排除的替代归因**：生产 runtime tag `d104775c` 编译产物 `ALWAYS_ON_TOOL_NAMES` 含这两个工具、`PI_RUNTIME_TOOL_TIERING=true`；生产 API 未带 `AGENT_RULE_GROUPS` AB 覆盖。工具未下沉、无配置事故。

## 2. 上游与行业等价物检索（第一原则：吃满上游、不重复造轮子）

| 候选资产 | 结论 | 本规格如何使用 |
|---|---|---|
| 上游 `vendor/.../examples/extensions/plan-mode/index.ts:201-247`：`before_agent_start` 注入 `[PLAN MODE ACTIVE]` 状态消息（写工具禁用、其他可用、退出方式），退出注入 `[EXECUTING PLAN - Full tool access enabled]` | **强等价物**（成熟模式） | 照搬其「状态显式进上下文」思路，落点换成本仓现成 hook；不新建注入机制 |
| 上游 `vendor/.../extensions/tool-search/tool.ts:238`：miss 只返回 `No matching tools found.` | **强等价物**（诚实语义） | 对齐「miss 不甩误导目录」；本仓保留目录但必须标注「仅延迟池，常驻工具被门禁临时隐藏不在其中」 |
| 本仓 `index.ts:238/258` 已有 `transform_context` hook（已改 messages），`:269` 已有 `before_payload` hook（已改 payload.messages） | **强等价物**（接线点现成） | P0 状态注入复用 `transform_context` 的 `{messages}` 返回，零新机制 |
| 本仓 `plan-gate.ts` 的 `isPlanPending(key)` / `getToolsetNarrow(key)` | **数据已在手**（零新字段） | 状态披露与搜索诚实性都从这两个既有函数派生，不造「工具可用性」新字段 |
| 本仓 `metrics.ts` 的 `observeToolSearch(outcome, activated)` / `observeToolsetGateNarrow(kind)` | **半等价物** | 扩展为带 plan-pending 维度的观测，复用 counter 形态，不建新监控栈 |
| `AGENT_RULE_GROUPS` AB 注入通道 | 已排除 | 生产未带，且属配置面非能力面，不用 |

**三判据自检**：①等价物全部检索到（上游 plan-mode / 上游 tool-search / 本仓 transform_context / 本仓门禁状态 / 本仓 metrics）；②全部走**接线**——注入挂现成 hook、状态读现成函数、观测扩现成 counter；③**禁造数**——状态来自 `isPlanPending`/`getToolsetNarrow` 真实数据面，不把模型自报或 prompt 当判据。

## 3. 目标（4 项，均可验收）

### P0-1 状态披露（治本核心）
1. plan pending 且写工具已被收缩时，模型每轮上下文含一条**显式状态消息**：说明「方案待用户确认；写/生成类工具当前临时不可用；无需反复搜索；恢复路径=等待确认卡 execute 或重新 `propose_plan`」。
2. 该消息**幂等**：同一轮不重复注入（避免 347K+985K 长上下文雪上加霜）；基于既有 `isPlanPending`/`getToolsetNarrow` 判定，pending=false 或未被收缩时零注入。
3. 走 `transform_context`，fail-soft（异常原样放行）+ kill switch（env 一行关），off 时逐字节旧行为。

### P0-2 恢复语义（安全边界，**不改判定**）
4. 用户超时后说「好，继续推进」这类自然语言**不直接**置 `execute`（安全底线：`execute` 唯一解锁路径仍是确认卡）；状态披露把恢复路径**显式告知模型**（重新 `propose_plan` 征求确认），让模型自主走合规通道，而不是让系统猜用户意图绕过确认门。
   - 这是与「放宽 fail-closed」的**明确切割**：本规格**只披露、不代替用户确认**。
   - ⚠️ 此项为产品/安全语义决策点——若评审方要求「自然语言继续即可解锁」，需另立规格论证确认卡豁免条件，不在本刀。

### P1-1 搜索诚实性
5. `tool_search` miss 文案区分两类：
   - 会话 plan pending：追加「你当前处于方案待确认态：部分写工具（如 `upsert_media_node`/`set_node_text`）是**常驻工具**，因门禁被临时从工具列表移除，`tool_search` 无法找回；请等待确认或重新 `propose_plan`，不要反复搜索」。
   - 非 pending：对齐上游——**不甩「完整目录 + 未激活」误导组合**；改为「未找到匹配工具；以下为可按需加载的延迟工具目录（不含常驻工具）」。
6. 目录语义标注：无论哪类，明确「目录=延迟池，不含已在你列表里的常驻工具」，消除「平台没有此工具」的错误推断。

### P1-2 可观测
7. 新增 counter：plan-pending 期间 `tool_search` miss 次数（区分被门禁隐藏 vs 真的延迟池无匹配），让本次事故在指标层可见；fail-open、零新监控栈。

## 4. 范围（含明确不做）

### 4.1 本刀交付（推测文件，实施时以代码为准）
- `services/pi-runtime/src/gate/plan-gate.ts` 或新纯函数模块：状态消息构造（纯函数，锚 `isPlanPending`/`getToolsetNarrow`）。
- `services/pi-runtime/src/index.ts`：`transform_context` 挂注入 hook（复用现成点）。
- `services/pi-runtime/src/tools/tiering.ts`：`tool_search` miss 文案 + 可见性钩子传 plan-pending 判定。
- `services/pi-runtime/src/metrics.ts`：新增观测。
- 对应 `*.test.ts`：纯函数断言 + 接线断言 + 变异自检。

### 4.2 明确不做
| 不做 | 依据 |
|---|---|
| 不改 `execute` 唯一解锁路径 / 不放宽 fail-closed | 安全底线；本刀只披露状态 |
| 不改 `PLAN_GATED_TIERS` / `computeNarrow` / `before_tool` 拦截 | 门禁判定已被多轮生产验证正确 |
| 不新增「工具可用性」数据字段 / 端点 | 第一原则②，状态已在手 |
| 不改 skill 文案（drama-script-writing 等） | 补丁味重、散点不可扩展；已撤回该方案 |
| 不换模型 / 不动 prompt-registry | 非主因 |
| 不动前端确认卡交互 / 不自动把自然语言转 execute | 属 P0-2 语义决策，需单独授权 |

## 5. 实施计划（TDD，依赖顺序）

1. 基线：权威 HEAD `d104775c`；worktree `fix/plan-gate-disclosure`（基于 `4b552f20`，6 个核心文件已核 sha 与权威逐字节一致）。
2. **失败测试先行**：①状态消息纯函数——pending+narrowed 输出含恢复指引、pending=false 输出 undefined、narrowed=false 不注入；②接线断言——`transform_context` 注入后 messages 含状态消息；③tool_search miss——pending 文案含「常驻工具/被临时移除」、非 pending 无「完整目录+未激活」误导；④metrics——pending miss 被计数。
3. 实现 P0-1 纯函数 + hook 接线（fail-soft + kill switch）。
4. 实现 P1-1 文案（经 visibility 钩子把 plan-pending 判定传入 `createLoadToolsTool`，不改打分/阈值/激活语义）。
5. 实现 P1-2 观测。
6. **变异自检**：故意改坏每处实现，确认对应测试转红、exit≠0。
7. 门禁：pi-runtime 定向测试 + `tsc --noEmit`（若适用）→ PR → CI 全绿。合并 / 部署 / 生产取证 / 复测**另行单独授权**。

## 6. 风险与回滚

- **上下文膨胀**：状态消息只在 pending 期注入一次且短（<200 字），对 347K 上下文可忽略；kill switch 可一键关闭。
- **多 listener 覆盖**：`transform_context` 已有两个 handler（sanitizer + trust boundary），HookMap 链式 replace——新 handler 必须注册在它们**之后**并保留其返回，避免吞掉前序 patch；测试需断言链式共存。
- **状态消息被 trust boundary 误标注**：注入位置在 `transform_context` 末端（trust boundary 之后），避免被当工具结果加来源头。
- **回滚**：每个改动单点、env kill switch 默认可关，revert 单文件即可恢复逐字节旧行为。

## 7. 验收判据（可失败）

- 纯函数：pending+narrowed ⇒ 消息含「临时不可用」「重新 propose_plan」；pending=false ⇒ undefined；narrowed=false ⇒ undefined。
- 接线：pending 会话 `transform_context` 返回 messages 末条含状态串；非 pending 会话 messages 不变。
- 文案：pending miss 含「常驻工具」「被临时从工具列表移除」；非 pending miss **不含**「完整目录」+「直接调用会报 unavailable」组合。
- 观测：pending miss 一次 ⇒ counter +1；非 pending miss ⇒ 另一维度 +1。
- 变异：每个断言故意改坏实现后转红。
