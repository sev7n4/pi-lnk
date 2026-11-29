import type { NestClient } from "../tools/nest-client.js"
import { parseConnectorManifest, type ConnectorManifestRuntime } from "./manifest.js"

const MANIFEST_ENDPOINT = "/internal/connectors/manifest"

/** 某 scope 的运行时 manifest：resolvedRoot 由 Server 签发（$CONNECTOR_ROOT 替换后的绝对路径）。 */
export interface ConnectorScopeRuntime {
  manifest: ConnectorManifestRuntime
  resolvedRoot: string
}

/**
 * 会话级 manifest 缓存（fix round 2 C1-2）：key = `userId:sessionId:connectorId`。
 * - 懒加载：该 scope 首次工具调用前经内部端点拉取并缓存；
 * - fail closed：refresh 失败 / 未授权 / 响应畸形 ⇒ 无 scope manifest ⇒ 调用被拒；
 * - revoke/失效：由 ConnectorGrantCache 回调 evict（client 槽位由 manager.closeFor 关闭）。
 */
export class ConnectorScopeManifests {
  private readonly byScope = new Map<string, ConnectorScopeRuntime>()

  constructor(private readonly client: NestClient) {}

  private key(userId: string, sessionId: string, connectorId: string): string {
    return `${userId}:${sessionId}:${connectorId}`
  }

  /** 同步读缓存（供 revoke 回调先取 manifest 再 evict+close）。 */
  peek(userId: string, sessionId: string, connectorId: string): ConnectorScopeRuntime | undefined {
    return this.byScope.get(this.key(userId, sessionId, connectorId))
  }

  /** 懒加载某 scope 的 manifest；任何失败都返回 undefined（fail closed），不抛错。 */
  async get(userId: string, sessionId: string, connectorId: string): Promise<ConnectorScopeRuntime | undefined> {
    if (!userId || !sessionId || !connectorId) return undefined
    const k = this.key(userId, sessionId, connectorId)
    const hit = this.byScope.get(k)
    if (hit) return hit
    try {
      const raw: unknown = await this.client.post(MANIFEST_ENDPOINT, { connectorId, userId, sessionId })
      const entry = parseEnvelope(raw)
      this.byScope.set(k, entry)
      return entry
    } catch (err) {
      console.warn(
        `[pi-runtime] scope manifest fetch failed (fail-closed, connector=${connectorId} session=${sessionId}):`,
        err instanceof Error ? err.message : String(err),
      )
      return undefined
    }
  }

  evict(userId: string, sessionId: string, connectorId: string): void {
    this.byScope.delete(this.key(userId, sessionId, connectorId))
  }
}

/** 内部端点 envelope（C1-3）：`{ manifest, resolvedRoot }`。resolvedRoot 允许缺失/非法地透传，
 * 由 adapter 路径守卫统一 fail closed（root 缺失/非绝对 ⇒ 拒绝调用），此处不重复判定。 */
function parseEnvelope(raw: unknown): ConnectorScopeRuntime {
  if (typeof raw !== "object" || raw === null) throw new Error("manifest envelope missing")
  const { manifest, resolvedRoot } = raw as { manifest?: unknown; resolvedRoot?: unknown }
  if (resolvedRoot !== undefined && typeof resolvedRoot !== "string") {
    throw new Error("manifest envelope resolvedRoot must be a string")
  }
  return { manifest: parseConnectorManifest(manifest), resolvedRoot: resolvedRoot ?? "" }
}
