# RUNBOOK：MCP Connector 启用 / 判据 / 回退 / 审计

对应规格：`docs/superpowers/specs/2026-11-29-mcp-connector-design.md`
本期打样 connector：`filesystem-demo`（stdio，`@modelcontextprotocol/server-filesystem@2.4.1`）。

## 1. 默认关闭（Server 与 Runtime 同一开关）

`CONNECTORS_ENABLED`（需精确等于字符串 `"true"`）同时门控两侧，关闭时的实际行为：

- **Runtime**（`services/pi-runtime/src/tools/config.ts`）：连接器装配直接返回空数组 ⇒ 零工具、零网络、零 MCP 客户端；`tool_search` 与工具面均不出现任何 `mcp__*` 工具。
- **Server**（`apps/server/src/connectors/connectors-enabled.guard.ts`）：用户态 `GET /api/connectors`、grant/revoke，与内部 `manifest`/`audit`/`active` 端点一律返回 **503**，错误信息点名 `CONNECTORS_ENABLED`。
- **前端**：连接器入口按钮仍可点开面板，但列表请求 503 ⇒ 面板显示行内错误（不伪装成空目录）；工具面不出现连接器工具。
- Token 型 connector 在 Runtime 启动期若 env 凭据缺失：显式 error 日志并跳过注册该 connector（不发送空 Bearer）。

会话级隔离（fix round 2）：运行时 manifest 按 scope（`userId:sessionId:connectorId`）懒加载并缓存；MCP client 按 scope 独享 stdio 子进程，数据目录为 `$CONNECTOR_DATA_ROOT/<userId>/<sessionId>`。revoke 或授权失效时，对应 scope 的 manifest 缓存被驱逐、stdio 子进程被断开。

## 2. 启用步骤

1. **Server 配置数据根目录**：给 Server 进程设置 `CONNECTOR_DATA_ROOT`（未设置时回退 `/tmp/lnkpi-connectors`）。每个会话的数据目录为 `$CONNECTOR_DATA_ROOT/<userId>/<sessionId>`，由 Server 签发：`POST /internal/connectors/manifest` 返回 envelope `{ manifest, resolvedRoot }`（`resolvedRoot` 即替换后的绝对路径），并注入 stdio 命令的 `$CONNECTOR_ROOT`。Catalog 在 `apps/server/src/connectors/catalog.ts` 维护，新增 connector 即追加 manifest（路径型工具需声明 `pathArgs` 供 runtime 守卫校验）。
2. **Server 开启开关**：给 Server 进程设置 `CONNECTORS_ENABLED=true`，connector API 从 503 恢复正常。
3. **Runtime 开启开关**：给 Runtime 进程设置 `CONNECTORS_ENABLED=true`。Runtime 启动期以 bootstrap scope 拉取 manifest 构建工具目录；运行时按会话 scope 懒加载 manifest 并懒启动 stdio 子进程。
4. **用户侧 grant**：登录用户对目标会话调用 `POST /api/connectors/:id/grant`，body 为 `{ "sessionId": "..." }`。会话级授权，不跨会话自动继承。

> ⚠️ **部署顺序约束**：Runtime 启动期以 bootstrap scope 调用 `POST /internal/connectors/manifest`，并**要求响应为 envelope `{ manifest, resolvedRoot }`**。旧版 Server（返回裸 manifest）与新版 Runtime 组合会 fail closed、零工具注册。因此 **Server 与 Runtime 必须同批次发布/回滚**（Server 先于或同时于 Runtime，且回滚时两者一起回），不可单边滚动。

## 3. 判据（逐条可观测）

| 判据 | 观测方式 |
|---|---|
| 列表出现 filesystem-demo | `GET /api/connectors` 返回含 `id: "filesystem-demo"` |
| grant 状态回流 | grant 后 `GET /api/connectors` 该项 `status` 翻转为 `"ready"`、`toolCount` > 0；revoke 后回到 `"available"`；revoke 之后该会话内工具调用 fail closed |
| 工具可发现 | 对话内 `tool_search` 能命中 `mcp__filesystem-demo__*`（如 `mcp__filesystem-demo__read_file`） |
| 会话目录隔离 | manifest envelope 的 `resolvedRoot` = `$CONNECTOR_DATA_ROOT/<userId>/<sessionId>`；不同会话的 stdio 子进程与数据目录互不可见 |
| 写操作有确认卡 | approval=prompt 工具（含注解缺失的 fail-closed 工具）调用前必须弹出确认卡；拒绝则不落盘 |
| 路径守卫全覆盖 | `pathArgs` 声明的每个参数（含 `move_file` 的 destination、`read_multiple_files` 数组元素）越界即被拒并审计 `rejected`；`resolvedRoot` 缺失/非绝对时整次调用 fail closed |
| 停用后消失 | revoke 后同一会话 `tool_search` 不再返回该 connector 的工具，且其 stdio 子进程被断开 |

## 4. 回退

1. 对目标会话调用 `DELETE /api/connectors/:id/grant`（撤销 grant）；或直接将 Runtime 的 `CONNECTORS_ENABLED` 改为 `false`/unset 并重启 Runtime ⇒ 不注册任何 connector 工具，前端入口恢复占位。
2. **数据目录保留，不删除**：`$CONNECTOR_DATA_ROOT` 下的会话数据原样保留，回退动作不涉及任何删除操作。
3. 回退不需要迁移：`connector_grants` / `connector_audits` 表保留但无新读写。

## 5. 审计查询

审计写入 Prisma 模型 `ConnectorAudit`，物理表名 `connector_audits`（索引 `[userId, createdAt]`），字段含 `userId / sessionId / connectorId / tool / decision / status / durationMs / redactedSummary / createdAt`。只写摘要，不写凭证或原文。

按维度查询示例（Server 数据库）：

```sql
-- 按用户
SELECT * FROM connector_audits WHERE userId = ? ORDER BY createdAt DESC;
-- 按会话
SELECT * FROM connector_audits WHERE sessionId = ? ORDER BY createdAt DESC;
-- 按 connector
SELECT * FROM connector_audits WHERE connectorId = 'filesystem-demo' ORDER BY createdAt DESC;
```

注意：审计写入为 fire-and-forget（Runtime 侧失败吞错不阻断主链路），排查异常调用时以 Server 库中记录为准，缺失不等于未调用，需结合 Runtime 日志核对。
