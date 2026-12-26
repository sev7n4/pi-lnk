# WorkBuddy 外部 Agent 画布接入（路径 B：薄 MCP 桥）设计规格

状态：v2（2026-12-26 对抗性复审后重写；v1 的协议层、工具契约、错误语义已推翻）
前置：`docs/workflow/README.md`（`lnkpi.workflow` 对外交换契约）、`docs/superpowers/specs/2026-11-29-mcp-connector-design.md`（方向相反的入站 MCP 连接器）
分支约定：实现走 `feat/workbuddy-canvas-mcp-bridge` + PR + squash merge；合并/部署/生产取证需单独授权。
复审可追溯：附录 A 记录 v1 每条缺陷的处置；附录 B 记录一项**不在本批次**的独立安全发现。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**以 `assets/` 下的 SVG 附件承载（相对路径引用）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 薄 MCP 桥的分层、双栈握手与归属前置校验 | §5.1 | 验收「零服务端改动 + 仅用户态鉴权 + 桥不自成越权放大器」 |
| 图 2 | 内嵌 Mermaid | submit + poll 回合生命周期 | §6.1 | 验收「回合不被宿主超时打断 + 确认卡不自动批复」 |

## 1. 目标

1. 让 WorkBuddy 通过标准 MCP stdio 协议操作本项目的画布会话：读画布（投影式，非全量 dump）、按 ops 写画布、向画布 agent 提交创作意图并**观察**回合、协同确认卡。
2. 对 pi-lnk 的代码、构建、部署、运行时保持零改动、零依赖变更、零触发面影响；故障面完全收敛在桥进程内。
3. 不绕过任何既有用户态守卫（归属校验、画布写治理、HITL 确认门、积分与配额计费、幂等与意图去重）。
4. 桥**不成为越权放大器**：即使所依赖的读端点自身缺守卫，桥也必须独立完成归属校验（§5.6）。

## 2. 范围（含明确不做）

**本期做**：独立零依赖 Node MCP stdio server，落 `scripts/workbuddy-canvas-mcp/`；11 个 `lnkpi_*` 工具（5 读 / 1 写 / 5 对话）；项目级 `.workbuddy/mcp.json` 配置模板；Node 内置 `node:test` 契约测试。

**本期不做**：
- 不直接暴露 `POST /api/studio/*` 生成端点（生成由画布 agent 自身链路发起，保留计划、确认门与计费语义）。
- 不访问 `/api/agent/internal/*`，不读取或持有 `LNKPI_INTERNAL_SERVICE_TOKEN` / `AGENT_RUNTIME_SERVICE_TOKEN`。
- 不自动批复确认卡：`lnkpi_answer_pending` 仅由人工在 WorkBuddy 侧显式调用；桥不提供任何自动裁决策略。
- 不改 `package.json` / `pnpm-lock.yaml` / `apps/**` / `packages/**` / `services/**` / `prompt-registry/**` / 数据库。
- 不实现 MCP resources / prompts / OAuth / 远程 HTTP transport / 多租户凭据托管 / Tasks 扩展。
- **不修复**附录 B 的服务端发现（用户单独开分支 PR）。

## 3. 与既有规格的关系

| 既有资产 | 关系 |
|---|---|
| `docs/workflow/README.md` | 互补：路径 A 是文件交换契约，本规格是其上的在线操作通道；两者共用同一用户态画布写主通道 |
| `2026-11-29-mcp-connector-design.md` | 方向相反且互不重叠：既有连接器是 pi-runtime 作 **MCP 客户端**消费外部工具，本规格是 WorkBuddy 作 **MCP 客户端**消费 pi-lnk 用户态 API |
| `2026-11-02-p1c-write-path-governance-design.md` | 继承：桥的画布写必须走 `PATCH /sessions/:id/canvas` 的 ops 语义，不新造写方言 |

## 4. 第一原则：等价物检索结论表

> 任何新增判据/工具/字段立项前必须回答「上游与既有代码是否存在可复用等价物」，接线优先于新建。

| 需求 | 等价物 | 决策 |
|---|---|---|
| 画布写通道与 op 语义 | `PATCH /sessions/:id/canvas` → `sessions.service.patchCanvas` → `sanitizeClientOps` → `applyCanvasActions` | **直接接线**；桥不重复实现服务端字段白名单，但**必须在本地收窄** op 类型与 nodeType（§5.5） |
| 画布创作与计划/确认/计费 | `POST /api/agent/chat/conversation` + `POST /api/agent/sessions/:id/answers` | **直接接线**，不绕过画布 agent |
| 回合观察 | `GET /api/agent/threads/:threadId/state`（`status`/`lastGSeq`/`pendingInterruption`/`subagentTasks`/`interruption`）、`GET /api/agent/threads/:threadId/events`（gSeq 游标）、`GET /api/agent/chat/reconcile` | **直接接线**；不使用 `GET /agent/thread-timeline`（**死端点**，注释载明「随老 runtime 退役 → 恒 null」，前端 3 处调用已清除） |
| 工作流交换 schema | `@lnkpi/shared` 的 `validateWorkflow` / `remapWorkflowIds` | 本规格不生成工作流文件，沿用路径 A，不重复造 |
| MCP 协议实现 | 上游 `@earendil-works/pi-mcp`（`vendor/earendil-works/pi/packages/mcp`，**零依赖自研协议栈**，仅依赖 `cross-spawn`，MIT，适配官方 SDK v1.29.0） | **不 import**（它是 **client**，无 server 侧；且 vendor 未构建），但**以它为规格基准**：`protocol/types.ts`（`SUPPORTED_PROTOCOL_VERSIONS`、`ToolAnnotations`、错误码）、`protocol/jsonrpc.ts`（`parseJsonRpcMessage`）、`transports/stdio.ts`（framing / 16MB 上限 / 关闭时序） |
| 官方 MCP SDK | `@modelcontextprotocol/sdk` 在 `pnpm-lock.yaml` 中仅作 `@google/genai` 的 **optional peerDependency**，无任何包声明依赖，根 `node_modules` 未安装 | **不新增依赖**：引入会改 `pnpm-lock.yaml` ⇒ 命中 `deploy.yml` paths ⇒ 触发 20–25min 冷构建，破坏零部署保证 |
| 测试运行器 | Vitest 属 workspace 依赖，桥在 `scripts/` 不属任何包 | 使用 Node 内置 `node:test` + `node:assert/strict`，零依赖可跑 |

**上游与生态的硬基准（本规格必须遵守，非参考）**

| 基准 | 来源 | 对本规格的约束 |
|---|---|---|
| 服务端**不得回显**客户端不支持的协议版本；不支持时回自己最新 | `packages/mcp/src/protocol/types.ts` 注释 | §5.2 版本协商 |
| stdio framing：`\n` 分隔、容忍行尾 `\r`、空行跳过、单消息上限 16MB | `transports/stdio.ts`、`transports/transport.ts` | §5.2、§8 |
| 进程关闭时序：stdin close → 500ms grace → SIGTERM → `closeTimeoutMs` → SIGKILL（进程组） | `transports/stdio.ts` | 桥必须在 stdin 关闭后自行退出 |
| 工具名 ≤64 字符、`[A-Za-z0-9_-]`；`inputSchema` 必须是 object 且**须有 `properties`**（部分 provider 拒绝无 properties 的 object schema） | `coding-agent/.../mcp/tools.ts` `MAX_TOOL_NAME_LENGTH` / `toParameters`、pi-mcp README | §5.5 工具命名与 schema |
| 宿主按 **20KB** 中间截断模型可见文本，全文落 0600 temp 文件给路径 | `coding-agent/.../mcp/tools.ts` `MCP_OUTPUT_MAX_BYTES = 20 * 1024` | **禁止返回全量 canvasData**（§5.5） |
| 宿主默认工具超时 30s（pi-mcp）/ 60s（Codex `tool_timeout_sec`）；`notifications/progress` 会重置客户端超时 | `client.ts` `DEFAULT_REQUEST_TIMEOUT_MS`、`handleProgress → armTimeout`；Codex MCP 文档 | §6 回合必须异步化 |
| `instructions` **前 512 字符必须独立表达完整意思** | Codex MCP 文档 | §5.7 |
| `default_tools_approval_mode = writes` ⇒ 未标 `readOnlyHint` 的工具请求审批 | Codex MCP 文档 | §5.5 全标注解 |
| 启动超时默认 10s（Codex `startup_timeout_sec`） | Codex MCP 文档 | 桥启动**不得**做网络探测 |

## 5. 架构与契约

### 5.1 分层、双栈握手与归属前置校验

```mermaid
flowchart LR
  A["WorkBuddy 对话"] --> B["薄 MCP 桥 stdio"]
  B --> C["tools.mjs 白名单 + 本地入参校验"]
  C --> D["api.mjs Bearer JWT + x-lnkpi-canvas-client"]
  D --> E["pi-lnk 用户态 API /api"]
  E --> F["AuthGuard 归属校验"]
  F --> G["画布 ops 事务 / 画布 agent / 计费"]
  C --> H["归属前置校验 GET /api/sessions"]
  H --> F
  B -. 禁止 .-> I["/api/agent/internal/*"]
  B -. 禁止 .-> J["studio/* 直接生成"]
```

**图 1 · 薄 MCP 桥的分层、双栈握手与归属前置校验**：所有工具经固定白名单与用户态 Bearer JWT 进入 `/api`；读画布的工具在出网前**必须**先经有守卫的 `GET /api/sessions` 完成归属校验（原因见 §5.6）；`/api/agent/internal/*` 与 `studio/*` 为硬隔离禁区，桥源码与运行时都不得触达。

### 5.2 传输与协议（双栈）

- stdio、逐行 NDJSON 的 JSON-RPC 2.0；framing 按上游 `transports/stdio.ts`：以 `\n` 分隔、容忍行尾 `\r`、跳过空行、单条消息上限 16MB（超限报错而非静默截断）。
- 进程生命周期：stdin 关闭即自行退出（上游宿主会在 500ms 后 SIGTERM、再 SIGKILL）；桥不得在启动阶段发起任何网络请求。

**双栈握手（本规格对规范 MUST 的有意偏离，理由见 §11 风险 R1）**

| 收到 | 桥行为 |
|---|---|
| `initialize` | 按 **2025-11-25** 应答：若客户端 `protocolVersion` 在支持集内则回显，否则回**桥支持的最新版本**（禁止回显不支持的版本）；回 `capabilities: { tools: {} }`、`serverInfo`、以及 §5.7 的 `instructions`；随后接受 `notifications/initialized`（无响应） |
| `server/discover` | 必答（2026-07-28 规定必须实现，且定位为 STDIO 上的向后兼容探测）：宣告支持的协议版本集、capabilities、`serverInfo` |
| 请求 `_meta` 带 `io.modelcontextprotocol/protocolVersion: "2026-07-28"` | **无状态模式**：每个 result 带 `resultType: "complete"`；不依赖任何连接级上下文；跨请求状态一律由工具入参显式传递（`sessionId` / `threadId` / 游标） |
| 请求缺 `_meta` 必填字段 | **不拒绝**，降级按 2025-11-25 语义处理（见 R1） |
| `ping` | 回 `{}` |
| `tools/list` | 回固定顺序的工具数组（2026-07-28 要求确定性顺序以命中 prompt cache）；无状态模式下附带 `ttlMs` / `cacheScope` 缓存提示 |
| `tools/call` | 见 §5.5 与 §5.3 |
| 未知方法 | `-32601` |

支持版本集（按上游 `SUPPORTED_PROTOCOL_VERSIONS`）：`2026-07-28`、`2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`。

**桥不实现**：`resources/*`、`prompts/*`、`subscriptions/listen`、MRTR 的 `input_required` 结果（确认卡不走 MRTR，走 `answer_pending` 工具）、Tasks 扩展（2026-07-28 已把 Tasks 迁出核心协议，`Tool.execution` 与 `tools/call.task` 均已移除）。

### 5.3 错误通道（三分类，按 MCP 规范）

| 情形 | 通道 | 桥行为 |
|---|---|---|
| 请求不满足 `tools/call` 形状（缺 `name`、`arguments` 非 object） | JSON-RPC `-32602` | 协议错误，客户端不可原样重试 |
| 未知工具名 | `isError: true` result（官方 SDK 形态；规范示例为 `-32602`，两者客户端都应处理） | 文本写明工具名与可用工具清单 |
| **入参类型错误 / 越界 / 业务拒绝**（`ops` 超限、`threadId` 缺失、归属不符、409、401、`code !== 0`、写后回读不符） | **`isError: true` result** | 文本写明字段与合法取值，让模型用修正后的参数重试；**不得**降级为协议错误 |
| 桥自身故障（未捕获异常、stdout 写失败） | JSON-RPC `-32603` | 不泄露 token；内部细节只进 stderr |

### 5.4 环境变量与配置模板

| 变量 | 必填 | 说明 |
|---|---|---|
| `LNKPI_BASE_URL` | 是 | 例如 `http://119.29.173.89:8888`；启动时**仅本地**校验为 http(s)，不发网络请求 |
| `LNKPI_JWT` | 是 | 用户自己的 Bearer JWT；只用专用测试账号短期凭据，禁止主账号长期 token |

每次出网固定带 `Authorization: Bearer <LNKPI_JWT>` 与 `x-lnkpi-canvas-client: workbuddy`（后者进入既有 `canvasPatchMetrics.clientId` 观测面），**包括 `submit_agent_message` 的流式原始响应**（统一经 `createClient.callRaw`，避免绕过 401 与 `code !== 0` 校验）。响应包装统一 `{ code, message, data }`，`code !== 0` 映射为 `isError` result。

⚠️ **JWT 有效期 7 天且服务端无 refresh 机制**（`auth.module.ts` `expiresIn: '7d'`；登录走手机验证码）。桥对 401 必须返回**可行动**错误文本（说明 token 已过期、需重新登录取新 JWT），不得只回状态码。

配置模板 `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example`：项目级 `<项目目录>/.workbuddy/mcp.json`（已被 `.gitignore` 忽略），写入后需在 WorkBuddy「插件 → MCP 服务器 → 配置 MCP」保存并确认状态灯变绿。

### 5.5 工具契约（11 个 = 5 读 / 1 写 / 5 对话）

**读（5）**

| 工具名 | 端点 | 关键入参 | 护栏 |
|---|---|---|---|
| `lnkpi_list_sessions` | `GET /api/sessions` | 无 | 响应本就不含 `canvasData`（服务端 `findAll` 显式瘦身）；桥不得请求额外字段 |
| `lnkpi_list_nodes` | 归属校验 + `GET /api/sessions/:id` | `sessionId`, `type?`, `status?`, `limit?` | **本地投影**：每节点只回 `id`/`type`/`status`/`title`/`position`/`边计数`；`limit` 默认 50、上限 200；输出必须 < 20KB（§4 宿主截断基准），超限则收窄并报实际条数 |
| `lnkpi_get_node` | 归属校验 + `GET /api/sessions/:id` | `sessionId`, `nodeId` | 单节点详情；剥离 base64 / 大体积内联载荷（改为返回引用与尺寸） |
| `lnkpi_get_canvas_outline` | 归属校验 + `GET /api/sessions/:id` | `sessionId` | 只回拓扑：节点 id/type/状态、边 source→target、侧车分组概览、节点计数；**不回节点 data** |
| `lnkpi_get_thread_state` | `GET /api/agent/threads/:threadId/state` | `threadId` | 返回 `status`(`in_progress`/`complete`)/`lastGSeq`/`pendingInterruption`/`subagentTasks`/`interruption`；服务端 `assertThreadOwner` 已做归属校验 |

**写（1）**

| 工具名 | 端点 | 关键入参 | 护栏 |
|---|---|---|---|
| `lnkpi_patch_canvas_ops` | `PATCH /api/sessions/:id/canvas` | `sessionId`, `ops[]` | 见下方「写侧四条硬护栏」 |

**写侧四条硬护栏**

1. **op 类型本地收窄**：只允许 `add_node` / `update_node` / `remove_node` / `add_edge` / `remove_edge`。**禁止** `set_groups` 与 `set_composition_run_group`（`sanitizeClientOps` 允许，但二者是**全量替换**语义的侧车 op，误写会整体覆盖分组），**禁止** `set_viewport`（对创作无意义且有 `isViewportUsable` 闸门）。
2. **nodeType 本地收窄**：`add_node.payload.nodeType` 必须 ∈ `image` / `video` / `audio` / `text`（`NODE_TYPES` 全集）。`prompt` / `group` / `shot` / `sceneComposer` 已下线、`mediaInput` / `videoComposition` / `worldModel` 有意不支持 —— 提交它们会被**静默丢弃**。另 **`add_node` 必须携带客户端生成的非空 `payload.id`**（`CanvasActionSchema` 中该字段为 optional，但写后回读校验需要稳定标识，故在桥侧设为必填）。
3. **`ops` 1–200**（服务端 `ArrayMaxSize(200)`）；形状 `{ type, payload }`；`add_node` 与 `remove_edge` 的 `payload.id` 必填非空（前者为写后回读的稳定标识，后者因服务端 `canvasActionApplier.ts:184` 按 `id` 删边、缺 id 会静默 no-op）；服务端 `sanitizeClientOps` 为字段权威，桥不重复实现服务端字段白名单。
4. **写后回读校验（必需）**：`PATCH` 的响应 `{ applied: N }` 中 **N = `sanitized.length`（白名单后数量），不等于实际生效数**；`droppedOps` / `strippedKeys` / `onSkipped`（`node_not_found` / `duplicate_edge` / `invalid_viewport`）**全部只进 `console.warn` 与内存 metrics，不进响应**。因此桥必须在提交后重新读取画布，逐条核对本次 ops 声称的节点/边是否真的落地，并返回 `{ submitted, applied, verified, mismatches[] }`；`verified < 期望` ⇒ `isError: true` + 明细。

**对话（5）**

| 工具名 | 端点 | 关键入参 | 护栏 |
|---|---|---|---|
| `lnkpi_submit_agent_message` | `POST /api/agent/chat/conversation` | `sessionId`, `message`, `threadId?`, `selectedNodeIds?`, `skillId?`/`skillIds?`, `model?`, `force?`, `idempotencyKey?` | **立即返回**，不阻塞等终态（§6）。按响应 `Content-Type` 分派：`application/json` ⇒ 生产 flag-on 的 ack；`text/event-stream` ⇒ flag-off 兼容路径（见 §6.3）。`selectedNodeIds` 是项目核心契约「画布选中 = agent 默认指代」的**唯一上行字段**（≤200），不传则「这个/这几个」无指代 |
| `lnkpi_get_turn_events` | `GET /api/agent/threads/:threadId/events` | `threadId`, `since?`, `limit?` | `since` = gSeq **严格大于**；`limit` 1–500；`nextCursor` 权威输出（超尾返回空数组 + `nextCursor` 不变，非 404）。⚠️ 服务端 `.catch(() => [])` ⇒ **DB 异常时静默返回空数组**，桥必须把「空且 `nextCursor` 未推进」与「真无新事件」区分开报告 |
| `lnkpi_get_turn_reconcile` | `GET /api/agent/chat/reconcile` | `threadId`, `sinceSeq?` | 断流后对账的查真入口，作回合终态的**第二通道互证**（与 `get_thread_state` 交叉验证，不单信其一） |
| `lnkpi_get_pending_liveness` | `GET /api/agent/sessions/:id/pending-liveness` | `sessionId`, `threadId` | `threadId` **必填非空白**（runtime 会话键 = `threadId?.trim() \|\| sessionId`，漏带会查错键）。⚠️ 服务端 `catch → return true` ⇒ runtime 不可达时恒 true，桥必须把 `true` 报告为「不确定」而非「有阻塞」 |
| `lnkpi_answer_pending` | `POST /api/agent/sessions/:id/answers` | `sessionId`, `threadId`, `callId`, `answers`, `decision?`, `note?` | **`threadId` 必填非空白**，缺则本地 fail-closed 不发包（否则 runtime 静默返回 `{ok:true,deduped:true}` 假成功）。`decision` ∈ `answer`/`decline`。**不提供任何自动批复策略**；判生效只信 `get_pending_liveness` 变 false |

**注解（全部工具必填，宿主 `writes` 审批模式依赖它）**

| 工具 | `readOnlyHint` | `destructiveHint` | `idempotentHint` | `openWorldHint` |
|---|---|---|---|---|
| 5 个读工具 | `true` | `false` | `true` | `false` |
| `lnkpi_patch_canvas_ops` | `false` | `true`（含 `remove_node`） | `false` | `false` |
| `lnkpi_submit_agent_message` | `false` | `false` | `false` | `true`（触发真实 LLM 回合与积分） |
| `lnkpi_answer_pending` | `false` | `true`（越过 HITL 确认门） | `false` | `false` |

⚠️ MCP 规范要求客户端**把注解视为不可信**（除非来自可信服务器）。因此注解只是**纵深防御的一层**：桥自身仍必须 fail-closed（`threadId` 强制、归属校验、op 收窄、写后回读），不得把安全寄托在注解上。

### 5.6 归属前置校验（桥侧自防，零服务端改动）

读画布的三个工具（`list_nodes` / `get_node` / `get_canvas_outline`）依赖 `GET /api/sessions/:id`，而该端点**当前无 `AuthGuard`**（详见附录 B）。为使桥不成为越权放大器：

1. 桥在读取任何画布前，**必须**先调 `GET /api/sessions`（**有守卫**：`AuthGuard` 验签 + `findAll(userId)` 只回本人会话）。
2. 目标 `sessionId` 不在本人列表内 ⇒ **本地拒绝、不发 `GET /sessions/:id`**、`isError: true`。
3. **禁止**用「解码 JWT payload 的 `sub` 与响应体 `userId` 比对」替代本校验 —— 该端点不验签，`sub` 由调用方自报，伪造 JWT 即可绕过（此条列入变异自检）。

### 5.7 `instructions`（前 512 字符必须独立成立）

`initialize` 与 `server/discover` 响应中的 `instructions` 用于承载**跨工具约束**。前 512 字符必须独立表达完整意思（Codex 明确要求），内容至少包含：

- 本服务器操作的是 pi-lnk 画布会话；画布**选中 = agent 的默认指代**，说「这个/这几个」时必须把节点 id 放进 `selectedNodeIds`。
- 创作回合是分钟级的：**必须**用 `submit_agent_message` 提交后轮询 `get_turn_state` / `get_turn_events`，**禁止**假设提交即完成。
- 确认卡**只能由人批准**：模型不得自行调用 `answer_pending`。
- 写画布只走 `patch_canvas_ops`；写后必须看 `verified` 字段，`verified < submitted` 表示有 op 被服务端丢弃。
- 不要请求整份画布 JSON；用 `list_nodes` / `get_node` / `get_canvas_outline`。
- 速率与成本：每次 `submit_agent_message` 都是一次真实 LLM 回合并消耗积分，不要重试、不要并发刷。

## 6. 打样/主场景规格

### 6.1 submit + poll 回合生命周期

```mermaid
sequenceDiagram
  participant W as WorkBuddy
  participant B as 薄 MCP 桥
  participant A as pi-lnk 用户态 API
  W->>B: submit_agent_message(sessionId, message, selectedNodeIds)
  B->>A: POST /agent/chat/conversation
  A-->>B: JSON ack (flag on) / SSE (flag off)
  B-->>W: { threadId, acked } 立即返回
  loop 轮询（WorkBuddy 自定节奏）
    W->>B: get_thread_state(threadId)
    B->>A: GET /agent/threads/:id/state
    A-->>B: status / lastGSeq / pendingInterruption
    B-->>W: 状态摘要
    W->>B: get_turn_events(threadId, since=lastGSeq)
    B->>A: GET /agent/threads/:id/events
    A-->>B: events[] + nextCursor
    B-->>W: 事件增量
  end
  W->>B: 人工确认后 answer_pending(sessionId, threadId, callId, answers)
  B->>A: POST /agent/sessions/:id/answers
  B-->>W: 回执
  W->>B: get_pending_liveness(sessionId, threadId)
  B-->>W: hasLivePending === false 作为真实消费证据
```

**图 2 · submit + poll 回合生命周期**：提交与观察解耦，桥永不阻塞到回合终态，因此不受宿主 30–60s 工具超时约束；确认卡只在人工明确同意后由 `answer_pending` 提交，生效证据取 `pending-liveness` 变 false。

### 6.2 主场景步骤

一次典型创作协同（全部由 WorkBuddy 自然语言触发，确认卡不自动批复）：

1. `lnkpi_list_sessions` 选定**专用会话**（避免与人机混编同会话，见 §11 R4）。
2. `lnkpi_get_canvas_outline` / `lnkpi_list_nodes` 读现状（投影式，不 dump 全量）。
3. `lnkpi_patch_canvas_ops` 建立分镜骨架，**检查 `verified === submitted`**；不等则读 `mismatches` 修正后重试。
4. `lnkpi_submit_agent_message` 发起创作要求（带 `selectedNodeIds` 指代目标），立即拿到 `threadId`。
5. 轮询 `lnkpi_get_thread_state` + `lnkpi_get_turn_events` 观察进展；终态需 `get_thread_state.status === 'complete'` **与** `get_turn_reconcile` 交叉互证。
6. 若 `pendingInterruption` 非空，WorkBuddy 告知用户；**用户明确同意后**才显式调 `lnkpi_answer_pending`。
7. `lnkpi_get_pending_liveness` 变 false 作为回答被真实消费的证据。

### 6.3 flag-off 兼容路径（已知限制）

生产 `STREAM_MAIN_FROM_PIRUNTIME=on`（2026-11-11 容器 `printenv` 实证；`deploy/docker-compose.prod.yml` 中**没有**该变量，是 T8 canary 手工注入 `/opt/lnkpi/.env`）。flag-on 时 POST 只回 JSON ack、回合由后台 drain、事件另走权威通道 —— 本规格的主路径。

flag-off 时 POST 响应体是**逐字节不变**的旧 SSE 流，且客户端断连与服务端 generator 生命周期的解耦**是 flag-on 才有的性质**。因此桥在 flag-off 下**不得主动断开 POST 流**；本地超时上限设为 55s（低于宿主 60s 默认），超时返回 `{ terminal: false, timedOut: true, threadId }` 并如实说明「回合可能因断连被回收，请改用 poll 观察」。该路径标记为**降级兼容**，不进首期主判据。

## 7. 数据与状态变更

**零**：不新增数据库表/字段、不新增环境变量到服务端、不修改任何现有文件；仅新增 `scripts/workbuddy-canvas-mcp/` 目录与规格/计划文档。

## 8. 纯函数与算法（含单测要求）

| 单元 | 职责 | 必测判据 |
|---|---|---|
| `dispatchRpc(request, deps)` | JSON-RPC 方法分发 + 双栈握手 | `initialize` 协商（支持集内回显、否则回最新）；`server/discover` 有应答；无状态模式 result 带 `resultType`；缺 `_meta` 必填字段**不拒绝**；未知方法 `-32601`；非法 JSON / 超 16MB 报错不静默截断 |
| `framing`（行解析与写出） | stdio NDJSON | 容忍 `\r`、跳过空行、跨 chunk 半行拼接、超限报错 |
| `TOOLS` / `validateToolArgs(name, args)` | 工具白名单与入参校验 | 恰好 11 个 `lnkpi_*`；工具名 ≤64 字符且仅 `[A-Za-z0-9_-]`；每个 `inputSchema` 是 object 且**有 `properties`**；`answer_pending` 与 `get_pending_liveness` 缺 `threadId` 直接失败且**不发包**；`ops` 超 200 拒绝；op 类型与 nodeType 收窄生效 |
| `assertSessionOwnership(sessionId, deps)` | 归属前置校验 | 不在 `GET /api/sessions` 列表内 ⇒ 本地拒绝且**不发** `GET /sessions/:id`；**禁止**用 JWT `sub` 比对替代（变异自检项） |
| `projectCanvas(canvas, opts)` | 画布投影 | 输出恒 < 20KB；不泄漏 base64 / 内联大载荷；`outline` 不含节点 `data` |
| `verifyOpsApplied(before, after, ops)` | 写后回读校验 | `applied` 只代表白名单后数量；回读能识别 `node_not_found` / `duplicate_edge` / 非法 nodeType 造成的未落地，并在 `verified < submitted` 时判 `isError` |
| `callApi(path, opts, deps)` | 唯一出网口 | 必带 Bearer 与 `x-lnkpi-canvas-client: workbuddy`；`code !== 0` → `isError`；401 返回可行动文本；409 原样透出状态与语义（staged / remove_node 保护）；`get_turn_events` 空数组且 `nextCursor` 未推进时如实标注 |
| `classifyError(err)` | 错误三通道 | 入参/业务类 → `isError` result；形状类 → `-32602`；桥自身故障 → `-32603` 且不泄露 token |
| `parseSubmitResponse(res)` | ack / SSE 分派 | 按 `Content-Type` 判别；flag-off 不主动断流 |

**变异自检要求（至少 8 处，目标判据必须转红并回读恢复）**

1. 删 `threadId` 强制（`answer_pending` / `pending_liveness`）
2. 放宽 `ops` 上限到 201+
3. 放宽 op 类型白名单（放行 `set_groups`）
4. 放宽 nodeType 白名单（放行 `shot`）
5. 归属校验改用 JWT `sub` 比对（必须红 —— 证明它不是有效防线）
6. 关闭写后回读校验（`verified` 恒等于 `submitted`）
7. 把 heartbeat / 空事件数组当作「回合有进展」
8. 把 `pending-liveness` 的 `true` 当作「确有阻塞」而非「不确定」

## 9. 文件级改动清单

| 路径 | 性质 | 说明 |
|---|---|---|
| `scripts/workbuddy-canvas-mcp/server.mjs` | 新增 | stdio framing + JSON-RPC 2.0 分发 + 双栈握手入口 |
| `scripts/workbuddy-canvas-mcp/tools.mjs` | 新增 | 11 个工具定义、注解、入参校验 |
| `scripts/workbuddy-canvas-mcp/api.mjs` | 新增 | 唯一 HTTP 出网口、归属前置校验、错误映射 |
| `scripts/workbuddy-canvas-mcp/canvas.mjs` | 新增 | 画布投影（nodes / node / outline）与写后回读校验 |
| `scripts/workbuddy-canvas-mcp/turn.mjs` | 新增 | 回合观察（state / events 游标 / reconcile / liveness）与 ack-SSE 分派 |
| `scripts/workbuddy-canvas-mcp/errors.mjs` | 新增 | 错误三通道分类 |
| `scripts/workbuddy-canvas-mcp/server.test.mjs` | 新增 | `node:test` 契约判据，注入 fake fetch |
| `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example` | 新增 | WorkBuddy 项目级 mcp.json 模板（无真实凭据） |
| `docs/superpowers/specs/2026-12-26-workbuddy-canvas-mcp-bridge-design.md` | 新增 | 本规格 |
| `docs/superpowers/plans/<本规格实施计划>.md` | 新增 | 实施计划（writing-plans 产出） |

## 10. 测试策略与验收标准

- **本地定向**：`node --test scripts/workbuddy-canvas-mcp/*.test.mjs` 全绿；§8 的 8 处变异自检 RED-OK 并回读恢复。
- **结构判据**：通道边界与**图 1** 一致（读画布工具出网前必经归属前置校验；`/api/agent/internal/*` 与 `studio/*` 零触达）；回合生命周期与**图 2** 一致（提交立即返回、观察靠轮询、确认卡只由人工提交）。
- **静态契约**：桥源码禁止出现 `agent/internal`、`x-lnkpi-service-token`、`studio/` 字面量；禁止整份 `canvasData` 原样回传给模型；`package.json` 与 `pnpm-lock.yaml` 零改动；`git status` 除新增目录外干净。
- **规格校验**：`pnpm verify-spec-figures` 0 错误。
- **真机验收（需用户单独授权，不在本批次执行）**：
  1. **宿主行为探测（先做，决定 §5.2 目标版本是否需调整）**：WorkBuddy 配好项目级 `mcp.json` 并保存 → 状态灯绿 → 观测它发的是 `initialize` 还是带 per-request `_meta`、是否校验 `resultType`、是否支持 `notifications/progress`、工具超时阈值、是否对 >20KB 输出截断、审批模式是否按 `readOnlyHint` 分流。
  2. `tools/list` 列出 11 个工具且注解正确。
  3. 在专用测试会话完成：读画布（投影）+ ops 写（含一次故意非法 nodeType，验证 `verified < submitted` 被报出）+ submit/poll 观察 + 人工确认卡协同。
  4. 用 `canvasPatchMetrics` 的 `clientId=workbuddy` 佐证来源。

## 11. 风险

| 风险 | 缓解 |
|---|---|
| **R1 宿主协议版本落后于 2026-07-28** ⇒ 纯无状态桥会拒绝其每个请求（规范要求 `_meta` 必填字段缺失即 `-32602`），方案归零 | **双栈 + 宽松降级**（§5.2）：收到 `initialize` 走 2025-11-25 语义；缺 `_meta` 必填字段不拒绝。这是**对规范 MUST 的有意偏离**：拒绝的代价是整个方案不可用，宽松的代价只是没用上新特性。真机验收第 1 项先探测宿主行为再定是否收紧 |
| R2 手写协议与宿主版本不兼容 | 以上游 `pi-mcp` 实现为规格基准（§4）；framing / 关闭时序 / 错误码逐条对齐；失败只影响桥不影响仓库 |
| R3 JWT 明文落盘 + 7 天必失效 | 模板只写占位符；约定专用测试账号短期 token；`.workbuddy/` 已 gitignore；401 返回可行动文本 |
| R4 与人机混编同一会话 ⇒ 写冲突 | `canvasPatchMetrics` 会把不同 `clientId` + 2s 内 + 键相交记为 `stale_conflict`；约定**专用会话**；`stagedActions` 在场时 409 要求 `commitStage`/`rollbackStage`，而这两个在**内部工具面**，桥无合法手段解除 ⇒ 只能等画布 agent 收束，桥必须如实报告该语义而非笼统说 409 |
| R5 自动重试触发真实积分消耗 | 桥不做自动重试；`submit_agent_message` 的幂等键语义两难（随机键 = 无幂等保护、网络重试会重放真实回合；稳定键命中则返回「上一轮仍在处理中」文本帧且**无结构化标记**）⇒ 桥侧维护提交状态机，**同一 `idempotencyKey` 不重复提交**，并把命中回执如实标注 |
| R6 意图级去重静默吞掉提交 | 同 thread + 同意图 + 60s ⇒ `turn_not_submitted`；`force` 作为逃生舱暴露给 WorkBuddy，并在 `instructions` 说明 |
| R7 API 演进导致桥失效 | 故障面仅在桥；11 个工具契约由本地判据与后续 CI 静态扫描守护 |
| R8 宿主截断大输出 | 投影式读取（§5.5）保证输出 < 20KB；真机探测确认实际阈值 |

## 12. 后续包 / 路线图

- 若后续决定服务端原生暴露 MCP Server（路径 C），本规格的 11 个工具契约可作为服务端实现的接口基准；届时不再满足「零服务端改动」。
- 若后续要开放 `studio/*` 直接生成，需另立规格明确限流、配额与血统连续性，不并入本期。
- 若宿主确认支持 `notifications/progress`，可在 `submit_agent_message` 上叠加 progress 保活作为增强（不进首期判据）。
- 若附录 B 的服务端发现修复落地，桥的归属前置校验**仍保留**（纵深防御，不因上游修复而撤除）。

## 13. 配图规范自检

`pnpm verify-spec-figures` 在分支 worktree 实测：`522 篇在范围内，229 篇历史文档跳过，0 个错误，6 个警告`；本篇 `✓`，无错误、无警告（图 1 / 图 2 编号、图注、正文交叉引用、§0 索引齐全）。⚠️ 复审过程实证：v2 初稿曾因「正文未引用 图 1 / 图 2」触发 2 条 `[R4]` 警告（总警告 6→8），在 §10 补结构判据交叉引用后回到 `✓`、总警告回到基线 6。

## 附录 A · v1 缺陷处置对照（复审可追溯）

| 编号 | v1 缺陷 | v2 处置 |
|---|---|---|
| A1 | 生产 `STREAM_MAIN_FROM_PIRUNTIME=on`，POST 只回 JSON ack，事件走 `GET /runs/events`；v1「消费 POST SSE 到 `[DONE]`」整条失效 | §5.5 `submit_agent_message` 按 `Content-Type` 分派 + §6.1 submit/poll；终态判据改为 `get_thread_state.status` 与 `get_turn_reconcile` 互证；§6.3 标注 flag-off 已知限制 |
| A2 | 宿主默认超时 30–60s vs 回合分钟级 ⇒ 阻塞工具必然超时 | §6 全面异步化；`notifications/progress` 降级为后续增强（§12） |
| A3 | `PATCH` 响应 `applied` = 白名单后数量 ≠ 实际生效数，`droppedOps`/`strippedKeys`/`onSkipped` 不进响应 | §5.5 写侧护栏 4「写后回读校验」+ §8 `verifyOpsApplied` + 变异自检 6 |
| A4 | 返回全量 `canvasData` 会被宿主按 20KB 中间截断 | §5.5 读工具全部改为投影；§8 `projectCanvas` 判据「输出恒 < 20KB」 |
| B1 | 缺 `annotations` ⇒ 宿主 `writes` 审批模式失效 | §5.5 注解表全覆盖 + 「注解不可信 ⇒ 桥仍须 fail-closed」 |
| B2 | 错误通道映射反了（入参/业务错误被降级为协议错误） | §5.3 三分类 + §8 `classifyError` |
| B3 | 「回显客户端 protocolVersion」= 谎报能力 | §5.2 版本协商改为支持集内回显、否则回最新；补 `server/discover` |
| B4 | 缺 `instructions` | §5.7（前 512 字符独立成立） |
| B5 | 漏 `selectedNodeIds`（项目核心契约「选中 = 指代」） | §5.5 `submit_agent_message` 入参 + §5.7 instructions |
| B6 | 漏 `force`（意图去重静默 `turn_not_submitted`） | §5.5 入参 + §11 R6 |
| B7 | 幂等键两难 | §11 R5（桥侧提交状态机） |
| B8 | op 类型与 nodeType 未收窄（侧车 op 全量替换、非法 nodeType 静默丢弃） | §5.5 写侧护栏 1、2 + 变异自检 3、4 |
| B9 | staged 409 死锁（解除手段在内部工具面） | §11 R4 明确语义 |
| B10 | JWT 7 天必失效且无 refresh | §5.4 + §8 `callApi` 401 可行动文本 |
| C1 | 「agent 调 agent」盲等 | §6.1 回合可观察（state / events 游标 / reconcile） |
| C2 | 并发护栏缺失 | §11 R4（专用会话） |
| C3 | 无成本护栏 | §5.7 instructions + §11 R5 |
| C4 | 「手写协议」需以上游为基准 | §4 硬基准表 |
| C5 | 缺 `structuredContent` / `outputSchema` | 实施计划阶段落地（§9 `tools.mjs`），本规格只定契约方向 |
| C6 | 启动不得做网络探测 | §5.2、§5.4 |
| D1 | 变异自检不足 | §8 扩到 8 处 |
| D2 | 真机验收缺宿主探测 | §10 第 1 项 |
| D3 | 静态契约不足 | §10 静态契约补「禁整份 canvasData 回传」 |

## 附录 B · 独立安全发现（**不在本批次**，用户单独开分支 PR）

`GET /api/sessions/:id` **无 `@UseGuards(AuthGuard)`，且 controller 未传 `userId`**：

- 位置：`apps/server/src/sessions/sessions.controller.ts:59-63`（`findOne(@Param('id') id)`），实现 `sessions.service.ts:96`（`findOne(id, userId?)` 第二参**可选**，仅当传入才做 `ForbiddenException` 归属校验）。
- 全局守卫核实：`app.module.ts` **无** `APP_GUARD`；`main.ts` **无** `useGlobalGuards` ⇒ 该路由确实匿名可达，返回**全量 `canvasData`**（含用户素材与提示词）。
- 同类无守卫端点（同一路由文件）：`GET /agent/chat/threads`、`GET /agent/chat/user/messages`、`GET /agent/runtime-health`、`GET /agent/prompt-registry`、`POST /agent/chat/optimize-prompt`。
- **不可简单加守卫**：`ReplayPage.vue:104` 与 `useSessionRedirect.ts:21` 依赖这些端点，`/replay/:sessionId` 与 `/share/:id` 是分享/回放场景；且暴露面过度 —— `ReplayPage` 只消费 `title`，却拿到全量 `canvasData`。
- 建议方向（需产品决策 + 独立规格）：公开访问只回公开字段（剥离 `canvasData`），或引入分享 token；并核实 `/replay` `/share` 路由是否要求登录（本规格**未完成**该核实，不下结论）。
- 桥侧处置：§5.6 归属前置校验 —— 桥不依赖该端点的守卫，也不成为放大器。
