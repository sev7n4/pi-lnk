import { isAbsolute } from "node:path"
import { Type } from "typebox"
import type { LnkpiTool, LnkpiToolContext } from "../tools/types.js"
import type { PendingToolRegistry } from "../pending-registry.js"
import type { ConnectorManifestRuntime } from "./manifest.js"
import { connectorToolName } from "./manifest.js"
import { decisionForTool, type ToolDecision } from "./policy.js"
import type { ConnectorScope, McpConnectorManager } from "./manager.js"
import type { ConnectorScopeRuntime } from "./scopes.js"
import { applyPrepareArgs } from "./hooks.js"
import { assertPathInsideRoot } from "./path-guard.js"
import type { ConnectorAuditDto } from "./audit.js"

export interface ConnectorAdapterDeps {
  manifests: () => ConnectorManifestRuntime[]
  manager: McpConnectorManager
  isEnabled: (sessionId: string, connectorId: string) => boolean
  /** C1-2：按 scope 解析运行时 manifest；undefined ⇒ fail closed（无目录不调用）。 */
  resolveScope: (userId: string, sessionId: string, connectorId: string) => Promise<ConnectorScopeRuntime | undefined>
  /**
   * bootstrap 目录构建期各 manifest 的数据根目录（来自内部端点 envelope 的 resolvedRoot）。
   * 生产实证（2026-11-29）：root 目录在 runtime 容器不存在 ⇒ stdio server 启动即退出
   * ⇒ discover failed。不传/返回 undefined ⇒ 不做目录保证（纯 HTTP connector 无影响）。
   */
  bootstrapRootOf?: (manifest: ConnectorManifestRuntime) => string | undefined
  registry?: PendingToolRegistry
  audit: (dto: ConnectorAuditDto) => Promise<void>
}

function summaryOf(result: unknown): string {
  const text = JSON.stringify(result) ?? String(result);
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** 走通用确认门；无 registry / 非明确批准一律不执行。 */
async function requireApproval(
  deps: ConnectorAdapterDeps,
  tc: LnkpiToolContext,
  callId: string,
  name: string,
): Promise<"approved" | "denied" | "timeout"> {
  if (!deps.registry) return "timeout"
  const res = await deps.registry.waitForUser(
    tc.sessionId,
    callId,
    "mcp_connector_write",
    120_000,
    { questionTitle: `确认执行 ${name}`, connectorTool: name },
    [{
      id: "approve",
      question: `确认执行 ${name}？`,
      options: [
        { label: "确认执行（推荐）", value: "yes" },
        { label: "取消", value: "no" },
      ],
    }],
  )
  if (res.status !== "answered" || res.answers.approve?.[0] !== "yes") return "denied"
  return "approved"
}

/**
 * 把每个连接器工具适配为运行时 LnkpiTool：工具名严格命名空间化，保持 deferred，
 * 决策为 fail closed（disabled / deny / 未批准 / 超时 / 中止 / 无注册表一律不执行）。
 */
export async function createConnectorTools(deps: ConnectorAdapterDeps): Promise<LnkpiTool[]> {
  const out: LnkpiTool[] = []
  for (const manifest of deps.manifests()) {
    // M2：目录构建失败必须留痕（warn + 审计 discover_failed），不得静默降级为空目录。
    let infos
    try {
      infos = await deps.manager.toolsFor(manifest, { ensureRoot: deps.bootstrapRootOf?.(manifest) })
    } catch (err) {
      console.warn(
        `[pi-runtime] connector ${manifest.id} discover failed (registered as empty):`,
        err instanceof Error ? err.message : String(err),
      )
      await deps.audit({
        userId: "bootstrap", sessionId: "bootstrap", connectorId: manifest.id,
        tool: "discover", decision: "discover", status: "discover_failed", durationMs: 0,
      })
      continue
    }
    for (const info of infos) {
      const name = connectorToolName(manifest.id, info.name)
      const decision: ToolDecision = decisionForTool(manifest, info.name, info.annotations)
      out.push({
        tier: "read",
        name,
        label: info.name,
        summary: `${manifest.label} · ${info.description ?? info.name}`.slice(0, 80),
        description: info.description ?? info.name,
        parameters: (info.inputSchema as ReturnType<typeof Type.Object>) ?? Type.Object({}),
        execute: async (id, args: Record<string, unknown>, _onUpdate, tc) => {
          const started = Date.now()
          // M6：userId 缺失时省略审计字段而非写空串（审计按 userId 建索引，空串会污染维度）。
          const base: { userId?: string; sessionId: string } = { sessionId: tc.sessionId }
          if (tc.userId) base.userId = tc.userId
          if (!deps.isEnabled(tc.sessionId, manifest.id)) {
            await deps.audit({
              ...base, connectorId: manifest.id, tool: info.name,
              decision: "disabled", status: "rejected", durationMs: Date.now() - started,
            })
            return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: `connector ${manifest.id} 未启用` }) }] }
          }
          if (decision === "deny") {
            await deps.audit({
              ...base, connectorId: manifest.id, tool: info.name,
              decision: "deny", status: "rejected", durationMs: Date.now() - started,
            })
            return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "工具被连接器策略拒绝" }) }] }
          }
          // C1-2：per-scope 运行时 manifest + Server 签发的 resolvedRoot。缺失 ⇒ fail closed。
          const scope = await deps.resolveScope(tc.userId ?? "", tc.sessionId, manifest.id)
          if (!scope) {
            await deps.audit({
              ...base, connectorId: manifest.id, tool: info.name,
              decision: "scope_missing", status: "rejected", durationMs: Date.now() - started,
            })
            return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "连接器在本会话不可用（未授权或授权失效）" }) }] }
          }
          let finalDecision: ToolDecision | "approved" | "denied" | "timeout" = decision
          if (decision === "prompt") {
            const d = await requireApproval(deps, tc, id, name)
            finalDecision = d === "approved" ? "approved" : d
            if (d !== "approved") {
              await deps.audit({
                ...base, connectorId: manifest.id, tool: info.name,
                decision: d, status: "rejected", durationMs: Date.now() - started,
              })
              return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "用户未批准执行" }) }] }
            }
          }
          const prepared = applyPrepareArgs(manifest.hooks?.prepareArgs, args, base)
          // I2-2：resolvedRoot 缺失/非绝对 ⇒ fail closed 拒绝调用（不再静默跳过守卫）。
          if (!scope.resolvedRoot || !isAbsolute(scope.resolvedRoot)) {
            await deps.audit({
              ...base, connectorId: manifest.id, tool: info.name,
              decision: finalDecision, status: "rejected", durationMs: Date.now() - started,
              redactedSummary: "connector root unavailable",
            })
            return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: "连接器目录不可用（root 缺失或非绝对路径）" }) }] }
          }
          // I2-1 + M1：manifest 声明的路径型参数逐个过守卫；拒绝写入审计（rejected + 摘要）
          // 后返回显式错误，不再把异常抛给 harness。
          const declaredPathArgs = manifest.pathArgs?.[info.name]
          if (declaredPathArgs && declaredPathArgs.length > 0) {
            try {
              for (const argName of declaredPathArgs) {
                const value = prepared[argName]
                if (typeof value === "string") {
                  assertPathInsideRoot(scope.resolvedRoot, value)
                } else if (Array.isArray(value)) {
                  for (const element of value) {
                    if (typeof element === "string") assertPathInsideRoot(scope.resolvedRoot, element)
                  }
                }
              }
            } catch (err) {
              const reason = err instanceof Error ? err.message : String(err)
              await deps.audit({
                ...base, connectorId: manifest.id, tool: info.name,
                decision: finalDecision, status: "rejected", durationMs: Date.now() - started,
                redactedSummary: summaryOf({ error: reason }),
              })
              return { content: [{ type: "text", text: JSON.stringify({ ok: false, error: `路径越界被拒绝：${reason}` }) }] }
            }
          }
          // C1-4：运行时调用走 per-scope client（scope manifest 的 transport 已解析到本会话目录）。
          // ensureRoot：spawn 前 mkdir -p 会话数据目录（生产实证：目录缺失 ⇒ stdio server 启动即退出）。
          const callScope: ConnectorScope = { userId: tc.userId ?? "", sessionId: tc.sessionId }
          const result = await deps.manager.call(scope.manifest, info.name, prepared, callScope, {
            ensureRoot: scope.resolvedRoot,
          })
          await deps.audit({
            ...base, connectorId: manifest.id, tool: info.name,
            decision: finalDecision, status: "succeeded", durationMs: Date.now() - started,
            redactedSummary: summaryOf(result),
          })
          return { content: [{ type: "text", text: JSON.stringify(result) }], details: result }
        },
      } as LnkpiTool)
    }
  }
  return out
}
