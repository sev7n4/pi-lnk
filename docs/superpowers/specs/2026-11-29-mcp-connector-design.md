# 对话页 MCP 连接器端到端打通：架构规格（第一期）

> 基线：远端 master `7c37d154bc6a28ab0af321c9f8875ce37b86e565`。本地工作区当前落后且含无关未提交改动，本规格不触碰那些改动。
> 决策来源：2026-11-29 两节设计已获用户确认（信任模型 + 组件边界/安全判据）。
> 性质：架构规格。用户审阅确认后，再由 writing-plans 生成实施计划；合并/部署/生产取证需单独授权。

## 0. 范围声明

**本期做**：把对话页“+”里的连接器入口从占位改为可用；建立平台预置连接器目录；在 pi-runtime 建通用 MCP 桥；用一个官方开源免费 MCP server 打样；让 VoiceStudio MCP 能作为同一座桥上的另一个 connector 接入，而不再写第二套协议代码。

**本期不做**：用户自填任意 URL/Key 的 BYOK；完整 OAuth 服务商接入；MCP resources / prompts 暴露；连接器市场/审核后台；第三方 MCP server 公网直连。

**成功定义**：用户在对话页启用打样 connector 后，能通过 `tool_search` 使用其工具；只读工具自动执行，写工具经确认门批准后才执行；停用后工具消失；VoiceStudio 的四个 MCP 工具可通过 manifest + hooks 复用同一桥，无需新增 MCP 客户端代码（由契约测试证明）。

## 1. 当前事实与问题

| 事实 | 证据 |
|---|---|
| 对话页“连接器”入口存在但不可点 | `apps/web/src/components/agent/AgentSideRail.vue:4481-4496`，`disabled` + `title="待后续开发"` |
| 移动端同样置灰 | `apps/web/src/components/mobile/DiscoverPane.vue:92-96`，`connectors.disabled = true` |
| 非 vendor 目录只有一个 MCP 文件 | `services/pi-runtime/src/tools/voicestudio-mcp.ts`；`apps/server`、`packages`、`apps/web` 无 MCP registry/API/UI |
| VoiceStudio MCP 是专用静态桥 | 同文件 `:8-10` 明确“静态定义而非动态枚举 tools/list”；四工具写死在 `:299-541` |
| 生产未启用 VoiceStudio | 生产无 `voicestudio` 容器；`pi-runtime`/API 无 `OMNIVOICE_*` env |
| 上游能力被大量闲置 | `vendor/earendil-works/pi/packages/mcp/src/**`、`coding-agent/src/extensions/mcp/**` 已有 transport/OAuth/registry/codemode/tool adapter |

结论：不是“没有 MCP 能力”，而是**专用桥 + 占位入口**，缺少通用连接器产品链路。

## 2. 等价物检索结论表（第一原则：吃满上游、接线优先于新建）

| 需求 | 已有等价物 | 决策 |
|---|---|---|
| MCP 协议/JSON-RPC/SSE 解析 | `@earendil-works/pi-mcp` 的 `McpClient`、`McpTransport` | **直接复用**，禁自研 |
| stdio / Streamable HTTP | `StdioTransport`、`StreamableHttpTransport` | **直接复用**；打样用 stdio，HTTP 只留配置位 |
| OAuth/PKCE/401 重授权 | `AuthProvider`、`McpOAuthProvider`、`adaptOAuthProvider` | **保留接口**，本期不接具体服务商 |
| server 配置与作用域 | coding-agent `mcp.json {mcpServers}` + `McpServerRegistry`（global/project/extension） | **借鉴模型**，但改为平台预置 manifest + Server 下发 |
| 工具发现/命名/结果转换 | `client.listTools`、`createMcpToolName`、`convertMcpResult` | **直接复用/适配**，不重写 |
| 上下文膨胀治理 | `McpExposure=codemode\|deferred\|direct\|hidden`、tool_search | **复用 deferred/codemode**，默认不向模型全量暴露 |
| 写操作审批 | 上游 tool annotations（`readOnlyHint`/`destructiveHint`）+ 项目现有待确认门 | **接线复用**，不新建审批协议 |
| 工具调用展示 | `apps/web/src/components/agent/toolPresentation.ts` + AgentTurnTimeline | **复用**，只新增 connector 名称解析 |
| 会话状态与审计 | 现有 Prisma + `SessionEventBus` 模式 | **扩展两张表**，不新建事件总线 |
| VoiceStudio 资产→base64 / 合规台账 | `voicestudio-mcp.ts` 现有 `prepareArgs`/台账逻辑 | **抽成 hooks**，随 connector manifest 复用 |

## 3. 选型决策

### 3.1 信任模型：平台预置白名单（采纳）

- Codex 是本地开发者工具：`~/.codex/config.toml` + 受信任项目 + BYOK + per-tool approval，安全边界依赖“本地机器 + 开发者自管”（官方：`developers.openai.com/codex/mcp`、`codex/config-advanced` 中文镜像）。
- WorkBuddy 是多租户产品形态：平台预置连接器 + OAuth 逐项授权 + 组织级可见范围/黑名单（官方：`codebuddy.cn/docs/workbuddy/.../Connector`、`open.workbuddy.cn/docs/connector`）。
- pi-lnk 是 Web 多租户产品，直接抄 Codex 的任意 URL/Key 会引入 SSRF、凭证托管和越权；采用 WorkBuddy 式白名单，同时吸收 Codex 的工具级审批与 codemode 按需加载。

### 3.2 首个打样：官方 Filesystem MCP（采纳）

候选对比结论：

| 项目 | 许可证/成本 | 收益 | 打样适配 | 结论 |
|---|---|---|---|---|
| **Filesystem**（MCP 官方参考实现） | MIT/Apache-2.0，免费可商用 | 画布素材读写、生成产物落盘/回灌 | 双 transport、零鉴权、工具带 `readOnlyHint`/`destructiveHint`，可验证写审批 | **第一** |
| Fetch | MIT | 网页资料转 Markdown | 全只读，验不了写审批；需保留 SSRF 防护 | 备选 Phase 2 |
| Git | MIT/Apache-2.0 | 提示词/画布工程版本化 | 工具面偏大，业务相关性弱 | 备选 |
| Playwright MCP | Apache-2.0 | 网页截图直供画布 | 镜像/浏览器重、并发冲突、无一等 streamable HTTP | 不选 |

## 4. 架构设计

### 4.1 Server 侧：连接器目录与授权状态

新增：

- `apps/server/src/connectors/catalog.ts`：平台预置 manifest（代码内白名单，版本化）
- `apps/server/src/connectors/connector.service.ts`：可见性、授权状态、manifest 下发
- `apps/server/src/connectors/connector.controller.ts`：用户态 API
- Prisma 表：
  - `ConnectorGrant`：`userId`、`sessionId?`、`connectorId`、`status`、`grantedAt`、`revokedAt`
  - `ConnectorAudit`：`userId`、`sessionId`、`connectorId`、`tool`、`decision`、`status`、`durationMs`、`redactedSummary`、`createdAt`

manifest 字段（最小集）：

```ts
interface ConnectorManifest {
  id: string
  label: string
  description: string
  transport: { kind: 'stdio'; command: string; args: string[] } | { kind: 'streamableHttp'; url: string }
  auth: { kind: 'none' | 'token' | 'oauth'; envVar?: string } // 本期实现 none/token（平台 env 注入）；oauth 仅预留类型
  toolPolicy: { allow?: string[]; deny?: string[]; approval: 'auto' | 'prompt' | 'deny' }
  hooks?: { prepareArgs?: string; postProcessResult?: string } // 标识，不含代码
  scopes: { users?: string[]; workspaces?: string[] }
}
```

**边界纪律**：pi-runtime 有禁止依赖 workspace 包的 CI 守卫，因此 manifest 类型在 `packages/shared` 供 Server/Web 使用；Runtime 侧用本地 zod schema 校验 Server 下发的纯 JSON，并由跨包契约测试锁定两边字段一致。

最小 API：

- `GET /api/connectors`：可见 manifest + 当前 grant 状态
- `POST /api/connectors/:id/grant`：启用（带 `sessionId`）
- `DELETE /api/connectors/:id/grant`：停用
- `GET /api/internal/connectors/manifest/:id`：Runtime 拉取 manifest（内部鉴权）
- `POST /api/internal/connectors/audit`：Runtime 写审计摘要

### 4.2 Runtime 侧：通用 MCP 桥

新增 `services/pi-runtime/src/connectors/`：

- `manager.ts`：`McpConnectorManager`，按 `(connectorId,userId,sessionId,configHash)` 懒连接、复用、断开清理
- `adapter.ts`：复用 `McpClient.listTools` + `createMcpToolDefinition` 思路，转成本项目 `LnkpiTool`
- `policy.ts`：从 tool annotations 推导审批；**注解缺失按 destructive 处理（fail closed）**
- `hooks.ts`：`prepareArgs` / `postProcessResult` 注册表
- `audit.ts`：经 `NestClient` 回写审计摘要

工具规则：

- 名称：`mcp__<connectorId>__<toolName>`
- tier：`deferred`，由 `tool_search` 激活；默认不进 ALWAYS_ON
- 输出：复用上游结果转换与截断纪律，摘要进时间线，原文不塞系统上下文
- 连接错误：上游状态机/重连一次后显式报错，禁静默换道

### 4.3 前端

- `AgentSideRail.vue`：连接器按钮从 `disabled` 改为打开 `ConnectorSheet`
- 新增 `ConnectorSheet.vue`：列表、状态（`available/ready/needs_auth/error`）、启用/停用、工具数
- `apps/web/src/stores/connectors.ts`：列表/启用/停用状态
- 工具展示复用 `toolPresentation.ts`，只补 `mcp__<connector>__` 的显示名解析
- 写操作审批复用现有 `ask_user` / pending-interruption 卡片；卡面展示 connector、tool、目标路径/大小

## 5. 打样数据流（Filesystem）

1. 用户打开“+” → 连接器 → 看到 **Filesystem（示例）** → 启用。
2. Server 校验用户可见性，生成签名根目录 `root=/lnkpi/connector-data/fs/<userId>/<sessionId>`，写入 `ConnectorGrant`，下发 manifest 给 Runtime。
3. Runtime 以 `StdioTransport` 启动官方 filesystem MCP server，限定 root；`listTools` 发现工具并注册为 deferred。
4. 用户说“把这段整理成文件写进工作区”：
   - `tool_search` 找到 `mcp__filesystem-demo__write_file`；
   - `destructiveHint=true` ⇒ 触发确认门；拒绝则不执行并记 `denied` 审计；
   - 确认 ⇒ 执行 → 回读校验 → 时间线显示摘要 → 记 `approved/succeeded` 审计。
5. 用户说“读一下刚写的文件”：`readOnlyHint=true` ⇒ 自动执行并返回摘要。
6. 停用：断开 client、从 `tool_search` 移除工具、revoke grant；目录保留待清理策略。

## 6. 安全与审批

- 只加载白名单 manifest；Filesystem 仅允许 Server 签发的会话根，Runtime 执行前二次校验并拒绝 symlink 逃逸。
- 默认 `CONNECTORS_ENABLED=false`，按 connector 粒度启用；会话级授权，不跨会话自动继承。
- `approval=prompt` 的工具必须经现有确认门；注解缺失一律视为写操作。
- 工具数量、参数长度、结果大小上限；审计只写摘要，不写凭证或原文。
- 用户自填 URL 的 HTTP connector 在 Phase 2 才开放。本期支持平台白名单内的 stdio 与 streamableHttp（打样只启用 stdio），HTTP 强制 HTTPS + 固定域名，凭证来自服务端 env 而非用户输入，因此没有用户可控的 SSRF 面。

## 7. VoiceStudio 复用路径

VoiceStudio 是“同桥上的另一个 connector”，不是第二套实现：

1. 把现有 `voicestudio-mcp.ts` 的四工具改由 manifest 声明：`transport=streamableHttp(OMNIVOICE_MCP_URL)`、`auth=token(OMNIVOICE_API_KEY)`。
2. `prepareArgs` hook 承接“资产 URL → base64”逻辑；`postProcessResult` hook 承接 voice profile 合规台账。
3. 工具命中 `destructiveHint` 的 clone/design 默认走审批；read 族自动。
4. 契约测试断言：通用桥能加载 VoiceStudio manifest 并发现四个工具；Runtime 内不新增任何 `McpClient` 构造代码。
5. 生产部署仍受 8G 扩容前置约束；本规格不要求部署 VoiceStudio。

## 8. 测试与验收判据

### 8.1 自动测试

- 单元测试：manifest zod 校验、工具命名空间、policy 推导、hooks 注册、审计摘要脱敏。
- 契约测试：Server catalog 字段集合 == Runtime zod schema 字段集合；Server manifest 与 Runtime 收到的一致。
- 集成测试：用上游 `InMemoryTransport` 模拟 MCP server，验证发现/调用/断连；Filesystem 用真实 stdio server + 临时目录。
- 前端测试：连接器按钮可点、列表渲染、启用/停用状态、写审批卡出现与拒绝路径。
- 变异自检：删除“注解缺失按 destructive”判断 → 写审批测试必须变红；删除 root 二次校验 → 逃逸测试必须变红。

### 8.2 端到端判据（部署授权后执行）

- 对话页入口可点，列表出现 Filesystem（示例）。
- 启用后 `tool_search` 能找到 `mcp__filesystem-demo__*` 工具。
- 读工具自动返回内容；写工具拒绝时不落盘、确认后落盘且可回读。
- 停用后工具从 `tool_search` 消失，审计有对应记录。
- VoiceStudio manifest 可由同一桥加载，Runtime 代码无新增 MCP 协议实现。

## 9. 明确不在范围

- BYOK 自填 URL/Key、OAuth 服务商接入、resources/prompts 暴露。
- 连接器市场/审核后台、组织级策略下发。
- VoiceStudio 生产部署与 8G 扩容。
- 合并、部署、生产取证、CDP 复测（需单独授权）。

## 10. 风险与回退

| 风险 | 处置 |
|---|---|
| stdio 子进程在 K3s pod 的资源/清理 | 每会话懒启动、停用即断；进程数上限纳入配置 |
| 路径逃逸 | Server 签发 + Runtime 二次 resolve 校验；符号链接拒绝 |
| 上下文膨胀 | deferred/codemode，工具不进 ALWAYS_ON，结果摘要化 |
| 误放写操作 | 注解缺失 fail closed；写操作默认审批 |
| 上游 API 漂移 | 精确 pin `@earendil-works/pi-mcp@0.99.2`，契约测试锁定 |

**回退**：`CONNECTORS_ENABLED=false` + 撤销全部 grant ⇒ Runtime 不注册任何 connector 工具，前端入口恢复占位；数据表保留但无读写。

---

## 附：调研一手来源

- 上游 pi-mcp：`vendor/earendil-works/pi/packages/mcp/src/{client,auth-provider,transports,oauth}/**`
- 上游 coding-agent MCP：`vendor/earendil-works/pi/packages/coding-agent/src/extensions/mcp/**`、`core/mcp-servers.ts`
- Codex MCP：`https://developers.openai.com/codex/mcp`、`https://developers.openai.com/codex/config-advanced`
- WorkBuddy 连接器/MCP：`https://www.codebuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector`、`https://open.workbuddy.cn/docs/connector`
- Filesystem MCP：`https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem`

## 附：实施落点（2026-11-29 分支 `feat/mcp-connector`）

- 共享契约：`packages/shared/src/connectors/manifest.ts`（TypeBox schema、`ConnectorManifest`、`ConnectorSummary`、`connectorToolName`、`CONNECTOR_MANIFEST_SHAPE`）
- Server：`apps/server/src/connectors/{catalog.ts,connector.service.ts,connector.controller.ts,connectors.module.ts}`；迁移 `apps/server/prisma/migrations/20261129000000_mcp_connectors/`
- Runtime：`services/pi-runtime/src/connectors/{manager.ts,adapter.ts,manifest.ts,policy.ts,hooks.ts,audit.ts,enabled.ts,path-guard.ts}`；装配入口 `services/pi-runtime/src/index.ts`、`services/pi-runtime/src/tools/{config.ts,tiering.ts}`
- Web：`apps/web/src/stores/connectors.ts`、`apps/web/src/components/agent/ConnectorSheet.vue`、`apps/web/src/components/agent/AgentSideRail.vue`、`apps/web/src/components/agent/toolPresentation.ts`
- 运维：`docs/ops/RUNBOOK-mcp-connector.md`（默认关闭 / 启用步骤 / 判据 / 回退 / 审计查询）
