import type { NestClient } from "../tools/nest-client.js"

const ACTIVE_ENDPOINT = "/internal/connectors/active"
const TOOL_PREFIX = "mcp__"
/** 短 TTL：授权真源在 Server，runtime 只在会话内做短时缓存；过期即 fail closed。 */
const GRANT_TTL_MS = 30_000

/** 授权失效回调（fix round 2 C1-5）：scope 不再可见时驱逐其 manifest 缓存与 client 槽位。 */
export interface ConnectorGrantHooks {
  onRevoked?: (userId: string, sessionId: string, connectorId: string) => Promise<void> | void
}

/**
 * 工具名 → connectorId。`undefined` = 非连接器工具；`""` = 畸形连接器名（一律不可见）。
 */
function connectorIdOf(toolName: string): string | undefined {
  if (!toolName.startsWith(TOOL_PREFIX)) return undefined
  const end = toolName.indexOf("__", TOOL_PREFIX.length)
  return end < 0 ? "" : toolName.slice(TOOL_PREFIX.length, end)
}

/**
 * 每会话授权缓存。Server 是 grant 真源；未 refresh 的会话、过期缓存、缺失 userId
 * 一律视为未授权（fail closed）。
 *
 * fix round 2 C1-5：refresh 判定某 connector 从可见集消失（revoke / 查询失败 / userId 缺失）
 * 时触发 onRevoked 钩子，同步删除该 scope 的 manifest 缓存并断开对应 client。
 */
export class ConnectorGrantCache {
  private readonly bySession = new Map<string, Set<string>>()
  private readonly refreshedAt = new Map<string, number>()
  private readonly userIdBySession = new Map<string, string>()
  private hooks: ConnectorGrantHooks = {}

  constructor(private readonly client: NestClient) {}

  /** bootstrap 期注入驱逐回调（buildConnectorTools 装配 manager/scopes 后调用）。 */
  setHooks(hooks: ConnectorGrantHooks): void {
    this.hooks = hooks
  }

  /** 对单个失效 connector 触发驱逐；回调失败不阻断授权流（fail-soft）。 */
  private async evictConnector(sessionId: string, connectorId: string): Promise<void> {
    const userId = this.userIdBySession.get(sessionId)
    if (!userId || !connectorId) return
    try {
      await this.hooks.onRevoked?.(userId, sessionId, connectorId)
    } catch {
      /* 驱逐失败留待下次 refresh 重试；授权本身已 fail closed */
    }
  }

  async refresh(sessionId: string, userId: string): Promise<void> {
    if (!userId) {
      const prev = this.bySession.get(sessionId) ?? new Set<string>()
      this.bySession.set(sessionId, new Set());
      this.refreshedAt.delete(sessionId);
      for (const id of prev) await this.evictConnector(sessionId, id)
      return;
    }
    const last = this.refreshedAt.get(sessionId);
    if (last !== undefined && Date.now() - last < GRANT_TTL_MS) return;
    try {
      const ids: unknown = await this.client.post(ACTIVE_ENDPOINT, { sessionId, userId });
      const active = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
      const prev = this.bySession.get(sessionId) ?? new Set<string>()
      this.bySession.set(sessionId, active);
      this.userIdBySession.set(sessionId, userId);
      this.refreshedAt.set(sessionId, Date.now());
      // C1-5：从可见集消失的 connector ⇒ 驱逐 scope manifest + client。
      for (const id of prev) {
        if (!active.has(id)) await this.evictConnector(sessionId, id)
      }
    } catch {
      // 授权查询失败按未授权处理：清掉本会话缓存，后续 isEnabled/isToolVisible 一律 false；
      // 此前可见过的 connector 全部驱逐（C1-5）。
      const prev = this.bySession.get(sessionId) ?? new Set<string>()
      this.bySession.set(sessionId, new Set());
      this.refreshedAt.delete(sessionId);
      for (const id of prev) await this.evictConnector(sessionId, id)
    }
  }

  private fresh(sessionId: string): boolean {
    const last = this.refreshedAt.get(sessionId);
    return last !== undefined && Date.now() - last < GRANT_TTL_MS;
  }

  /** 仅使时间戳过期（保留可见集）：下次 refresh 强制走 Server 重验，用于 revoke 测试与强制失效。 */
  expire(sessionId: string): void {
    this.refreshedAt.delete(sessionId)
  }

  isEnabled(sessionId: string, connectorId: string): boolean {
    if (!connectorId || !this.fresh(sessionId)) return false;
    return this.bySession.get(sessionId)?.has(connectorId) ?? false;
  }

  isToolVisible(sessionId: string, toolName: string): boolean {
    const connectorId = connectorIdOf(toolName);
    if (connectorId === undefined) return true;
    if (!connectorId) return false;
    return this.isEnabled(sessionId, connectorId);
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
    this.refreshedAt.delete(sessionId);
  }
}

let boundGrants: ConnectorGrantCache | undefined;

/** bootstrap 期绑定授权缓存，供无 cache 入参的 {@link isConnectorToolVisible} 使用。 */
export function bindConnectorGrants(cache: ConnectorGrantCache): void {
  boundGrants = cache;
}

/** 非连接器工具恒可见；连接器工具仅在已绑定缓存且会话已授权时可见。 */
export function isConnectorToolVisible(sessionId: string, toolName: string): boolean {
  if (connectorIdOf(toolName) === undefined) return true;
  return boundGrants?.isToolVisible(sessionId, toolName) ?? false;
}
