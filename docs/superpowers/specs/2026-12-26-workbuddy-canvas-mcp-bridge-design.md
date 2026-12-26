# WorkBuddy 外部 Agent 画布接入（路径 B：薄 MCP 桥）设计规格

状态：待评审（brainstorming 产出，2026-12-26）
前置：`docs/workflow/README.md`（`lnkpi.workflow` 对外交换契约）、`docs/superpowers/specs/2026-11-29-mcp-connector-design.md`（方向相反的入站 MCP 连接器）
分支约定：实现走 `feat/workbuddy-canvas-mcp-bridge` + PR + squash merge；合并/部署/生产取证需单独授权。

## 0. 配图索引（结构与视觉两类，均随本文档演进）

本文档的图分两类：**结构图**一律以 Mermaid 内嵌；**视觉稿**以 `assets/` 下的 SVG 附件承载（相对路径引用）。

| 编号 | 形式 | 内容 | 位置 | 用途 |
|---|---|---|---|---|
| 图 1 | 内嵌 Mermaid | 薄 MCP 桥的分层与用户态 API 通道 | §5.1 | 验收「零服务端改动 + 仅用户态鉴权」的结构边界 |

## 1. 目标

1. 让 WorkBuddy 通过标准 MCP stdio 协议操作本项目的画布会话：读画布、按 ops 写画布、向画布 agent 发消息并协同确认卡。
2. 对 pi-lnk 的代码、构建、部署、运行时保持零改动、零依赖变更、零触发面影响；故障面完全收敛在桥进程内。
3. 不绕过任何既有用户态守卫（归属校验、画布写治理、HITL 确认门、积分与配额计费、幂等与意图去重）。

## 2. 范围（含明确不做）

**本期做**：独立零依赖 Node MCP stdio server，落 `scripts/workbuddy-canvas-mcp/`；8 个 `lnkpi_*` 工具；项目级 `.workbuddy/mcp.json` 配置模板；Node 内置 `node:test` 契约测试。

**本期不做**：
- 不直接暴露 `POST /api/studio/*` 生成端点（生成由画布 agent 自身链路发起，保留计划、确认门与计费语义）。
- 不访问 `/api/agent/internal/*`，不读取或持有 `LNKPI_INTERNAL_SERVICE_TOKEN` / `AGENT_RUNTIME_SERVICE_TOKEN`。
- 不自动批复确认卡：`lnkpi_answer_pending` 仅由人工在 WorkBuddy 侧显式调用。
- 不改 `package.json` / `pnpm-lock.yaml` / `apps/**` / `packages/**` / `services/**` / `prompt-registry/**` / 数据库。
- 不实现 MCP resources / prompts / OAuth / 远程 HTTP transport / 多租户凭据托管。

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
| 画布写通道与 op 语义 | `PATCH /sessions/:id/canvas` → `sessions.service.patchCanvas` → `sanitizeClientOps` → `applyCanvasActions` | **直接接线**，桥不重复实现服务端字段白名单 |
| 画布创作与计划/确认/计费 | `POST /api/agent/chat/conversation`（SSE）+ `POST /api/agent/sessions/:id/answers` | **直接接线**，不绕过画布 agent |
| 工作流交换 schema | `@lnkpi/shared` 的 `validateWorkflow` / `remapWorkflowIds` | 本规格不生成工作流文件，沿用路径 A，不重复造 |
| MCP 协议 SDK | `@modelcontextprotocol/sdk` 在 `pnpm-lock.yaml` 中仅作传递依赖，未声明为根依赖 | **不新增依赖**：引入会改 `pnpm-lock.yaml` ⇒ 命中 `deploy.yml` paths ⇒ 触发 20–25min 冷构建，破坏零部署保证；改用手写零依赖 stdio NDJSON JSON-RPC 2.0 最小实现（`initialize` / `ping` / `tools/list` / `tools/call`） |
| 测试运行器 | Vitest 属 workspace 依赖，桥在 `scripts/` 不属任何包 | 使用 Node 内置 `node:test` + `node:assert/strict`，零依赖可跑 |

## 5. 架构与契约

### 5.1 分层与通道边界

```mermaid
flowchart LR
  A["WorkBuddy 对话"] --> B["薄 MCP 桥 stdio"]
  B --> C["tools.mjs 白名单"]
  C --> D["api.mjs Bearer JWT"]
  D --> E["pi-lnk 用户态 API /api"]
  E --> F["AuthGuard 归属校验"]
  F --> G["画布 ops 事务 / 画布 agent / 计费"]
  B -. 禁止 .-> H["/api/agent/internal/*"]
```

**图 1 · 薄 MCP 桥的分层与用户态 API 通道**：所有工具经固定白名单与用户态 Bearer JWT 进入 `/api`，`AuthGuard` 之后的既有守卫保持不变；`/api/agent/internal/*` 为硬隔离禁区，桥源码与运行时都不得触达。

### 5.2 传输与协议

- stdio、逐行 NDJSON 的 JSON-RPC 2.0；`initialize` 回显客户端 `protocolVersion`（缺省 `2024-11-05`），`capabilities: { tools: {} }`，`serverInfo: { name: 'lnkpi-canvas-bridge', version: '0.1.0' }`。
- 支持 `notifications/initialized`（无响应）、`ping`、`tools/list`、`tools/call`；未知方法返回 `-32601`，未知工具/非法参数返回 `-32602`，内部异常返回 `-32603` 且不泄露 token。
- 工具返回 `{ content: [{ type: 'text', text }], isError? }`，文本为结构化 JSON 字符串。

### 5.3 环境变量与配置模板

| 变量 | 必填 | 说明 |
|---|---|---|
| `LNKPI_BASE_URL` | 是 | 例如 `http://119.29.173.89:8888`，启动时校验为 http(s) |
| `LNKPI_JWT` | 是 | 用户自己的 Bearer JWT；只用专用测试账号短期凭据，禁止主账号长期 token |

每次出网请求固定带 `Authorization: Bearer <LNKPI_JWT>` 与 `x-lnkpi-canvas-client: workbuddy`（后者进入既有 `canvasPatchMetrics.clientId` 观测），响应包装统一 `{ code, message, data }`，`code !== 0` 映射为工具错误。

配置模板 `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example`：项目级 `.workbuddy/mcp.json` 已被 `.gitignore:34,42` 忽略，写入后需在 WorkBuddy 连接器管理页点「信任」才生效。

### 5.4 工具契约（8 个，最小闭环）

| 工具名 | 方法/路径 | 关键入参 | 写/读 | 护栏 |
|---|---|---|---|---|
| `lnkpi_list_sessions` | `GET /api/sessions` | 无 | 读 | — |
| `lnkpi_get_canvas` | `GET /api/sessions/:sessionId` | `sessionId` | 读 | — |
| `lnkpi_patch_canvas_ops` | `PATCH /api/sessions/:id/canvas` | `sessionId`, `ops[]` | 写 | `ops` 1–200；形状为 `{type, payload}`；服务端 `sanitizeClientOps` 为唯一字段权威 |
| `lnkpi_post_agent_message` | `POST /api/agent/chat/conversation` | `sessionId`, `message`, `threadId?`, `idempotencyKey?` | 写 | 自动生成随机 `Idempotency-Key`（除非显式传）；消费 SSE，按帧类型过滤心跳，返回结构化终态摘要而非原始流 |
| `lnkpi_get_thread_state` | `GET /api/agent/threads/:threadId/state` | `threadId` | 读 | — |
| `lnkpi_get_thread_events` | `GET /api/agent/threads/:threadId/events` | `threadId`, `since?`, `limit?` | 读 | `limit` 1–500 |
| `lnkpi_get_pending_liveness` | `GET /api/agent/sessions/:id/pending-liveness` | `sessionId`, `threadId` | 读 | `threadId` 必填（与 runtime 会话键对齐） |
| `lnkpi_answer_pending` | `POST /api/agent/sessions/:id/answers` | `sessionId`, `threadId`, `callId`, `answers`, `decision?`, `note?` | 写 | **`threadId` 必填且非空白**，缺则本地 fail-closed 不发包；不提供自动批复策略 |

> 会话键不变量：runtime 会话键为 `threadId?.trim() || sessionId`。凡涉及阻塞等待与确认卡的工具，桥强制 `threadId` 非空，避免静默 `{ok:true,deduped:true}` 假成功。

## 6. 打样/主场景规格

一次典型创作协同（全部由 WorkBuddy 自然语言触发，确认卡不自动批复）：

1. `lnkpi_list_sessions` 或 `lnkpi_patch_canvas_ops` 在专用会话中建立分镜骨架。
2. `lnkpi_post_agent_message` 发起创作要求（如「为这三个分镜生成配图」），桥消费 SSE 直到 `[DONE]` 或错误帧，返回 `{ frameCounts, terminal, error }`。
3. 若 SSE 中出现等待确认信号，WorkBuddy 告知用户；用户明确同意后，才显式调用 `lnkpi_answer_pending`（带 `threadId` + `callId`）。
4. `lnkpi_get_pending_liveness` 判 `hasLivePending === false` 作为回答被真实消费的证据；`lnkpi_get_thread_state` 的 `status === 'complete'` 作为回合终态证据。

图 1 中的通道边界在该场景下保证：桥既不创建新的画布写者，也不替用户越过确认门。

## 7. 数据与状态变更

**零**：不新增数据库表/字段、不新增环境变量到服务端、不修改任何现有文件；仅新增 `scripts/workbuddy-canvas-mcp/` 目录与规格/计划文档。

## 8. 纯函数与算法（含单测要求）

| 单元 | 职责 | 必测判据 |
|---|---|---|
| `dispatchRpc(request, deps)` | JSON-RPC 方法分发 | `initialize` 回显版本；未知方法 `-32601`；`tools/call` 不触发任何 HTTP 的边界情况 |
| `TOOLS` / `validateToolArgs(name, args)` | 工具白名单与入参校验 | 恰好 8 个 `lnkpi_*`；`answer_pending` 与 `pending_liveness` 缺 `threadId` 直接失败且不发包；`ops` 超 200 拒绝 |
| `callApi(path, opts, deps)` | 唯一出网口 | 必带 Bearer 与 `x-lnkpi-canvas-client: workbuddy`；`code !== 0` 映射错误；HTTP 401/403/409 原样透出状态 |
| `summarizeSse(chunks)` | SSE 帧解析与终态判定 | 仅 heartbeat 帧不得判终态；按帧类型与载荷计数；`[DONE]` 判终态 |

**变异自检要求**：实现完成后至少做 3 处变异（删 `threadId` 强制、放宽 `ops` 上限、把 heartbeat 计入终态），目标判据必须转红并回读恢复。

## 9. 文件级改动清单

| 路径 | 性质 | 说明 |
|---|---|---|
| `scripts/workbuddy-canvas-mcp/server.mjs` | 新增 | stdio NDJSON + JSON-RPC 2.0 分发入口 |
| `scripts/workbuddy-canvas-mcp/tools.mjs` | 新增 | 8 个工具定义与入参校验 |
| `scripts/workbuddy-canvas-mcp/api.mjs` | 新增 | 唯一 HTTP 出网口与错误映射 |
| `scripts/workbuddy-canvas-mcp/sse.mjs` | 新增 | SSE 帧解析与终态摘要 |
| `scripts/workbuddy-canvas-mcp/server.test.mjs` | 新增 | `node:test` 契约判据，注入 fake fetch |
| `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example` | 新增 | WorkBuddy 项目级 mcp.json 模板（无真实凭据） |
| `docs/superpowers/specs/2026-12-26-workbuddy-canvas-mcp-bridge-design.md` | 新增 | 本规格 |

## 10. 测试策略与验收标准

- **本地定向**：`node --test scripts/workbuddy-canvas-mcp/*.test.mjs` 全绿；3 处变异自检 RED-OK 并回读恢复。
- **静态契约**：桥源码禁止出现 `agent/internal`、`x-lnkpi-service-token`、`studio/` 字面量；`package.json` 与 `pnpm-lock.yaml` 零改动。
- **规格校验**：`pnpm verify-spec-figures` 0 错误。
- **真机验收（需用户单独授权，不在本批次执行）**：WorkBuddy 配好项目级 `mcp.json` 并点「信任」→ 状态灯绿 → `tools/list` 列出 8 个工具 → 在专用测试会话完成一次读画布 + ops 写 + agent 对话 + 人工确认卡协同，并用 `canvasPatchMetrics` 的 `clientId=workbuddy` 佐证来源。

## 11. 风险

| 风险 | 缓解 |
|---|---|
| 手写 MCP 协议与 WorkBuddy 客户端版本不兼容 | `initialize` 回显 `protocolVersion`；真机验收以状态灯与 `tools/list` 为准，失败只影响桥不影响仓库 |
| JWT 明文落盘 | 模板只写占位符；约定专用测试账号短期 token；`.workbuddy/` 已 gitignore |
| 自动重试触发真实积分消耗 | 桥不做自动重试；`post_agent_message` 默认生成随机幂等键，重试语义交还用户 |
| API 演进导致桥失效 | 故障面仅在桥；8 个工具契约由本地判据与后续 CI 静态扫描守护 |

## 12. 后续包 / 路线图

- 若后续决定服务端原生暴露 MCP Server（路径 C），本规格的 8 个工具契约可作为服务端实现的接口基准；届时不再满足「零服务端改动」。
- 若后续要开放 `studio/*` 直接生成，需另立规格明确限流、配额与血统连续性，不并入本期。

## 13. 配图规范自检

`pnpm verify-spec-figures` 在分支 worktree 实测：`522 篇在范围内，229 篇历史文档跳过，0 个错误，6 个警告`；本篇 `✓ docs/superpowers/specs/2026-12-26-workbuddy-canvas-mcp-bridge-design.md`，无错误、无警告（图 1 编号、图注、正文引用、§0 索引齐全）。
