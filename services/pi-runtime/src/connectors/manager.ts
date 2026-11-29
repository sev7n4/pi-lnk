import type { McpClient } from '@earendil-works/pi-mcp'
import type { ConnectorManifestRuntime } from './manifest.js'

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: unknown
  annotations?: Record<string, unknown>
}

/** createClient 的可选参数：stdio 数据根目录保证。 */
export interface McpClientCreateOpts {
  /**
   * spawn 前由 createClient `mkdir -p` 的数据根目录。
   * 生产实证（2026-11-29）：root 目录不存在 ⇒ server-filesystem 启动即退出
   * ⇒ "MCP connection closed"。目录缺失必须在 spawn 前补齐，且 bootstrap
   * 目录构建（无 scope）与 per-scope 调用都要传。
   */
  ensureRoot?: string
}

/** 客户端的作用域（fix round 2 C1-4）：不同 scope 独享 stdio 子进程与数据目录。 */
export interface ConnectorScope {
  userId: string
  sessionId: string
}

export interface McpConnectorManagerDeps {
  createClient: (manifest: ConnectorManifestRuntime, opts?: McpClientCreateOpts) => Promise<McpClient>
}

export class McpConnectorManager {
  private readonly clients = new Map<string, Promise<McpClient>>()

  constructor(private readonly deps: McpConnectorManagerDeps) {}

  /**
   * client 槽位键：配置哈希（id + transport + auth）拼接 scope。
   * 无 scope = 启动期目录构建（bootstrap）；带 scope = 会话级隔离，key 含 sessionId，
   * 不同会话绝不复用同一子进程（跨会话数据隔离的硬边界）。
   */
  private key(manifest: ConnectorManifestRuntime, scope?: ConnectorScope): string {
    const cfg = `${manifest.id}:${JSON.stringify(manifest.transport)}:${JSON.stringify(manifest.auth)}`
    return scope ? `${cfg}:${scope.userId}:${scope.sessionId}` : cfg
  }

  private client(
    manifest: ConnectorManifestRuntime,
    scope?: ConnectorScope,
    opts?: McpClientCreateOpts,
  ): Promise<McpClient> {
    const k = this.key(manifest, scope)
    let c = this.clients.get(k)
    if (!c) {
      c = this.deps.createClient(manifest, opts).catch((err) => {
        this.clients.delete(k)
        throw err
      })
      this.clients.set(k, c)
    }
    return c
  }

  /** 仅用于启动期目录构建（工具名/描述/schema 与 scope 无关，可共用 bootstrap 客户端）。 */
  async toolsFor(manifest: ConnectorManifestRuntime, opts?: McpClientCreateOpts): Promise<McpToolInfo[]> {
    const client = await this.client(manifest, undefined, opts)
    // Upstream listTools() returns Tool[]; keep tolerating the { tools } envelope used by legacy fakes.
    const listed: unknown = await client.listTools()
    return Array.isArray(listed)
      ? (listed as McpToolInfo[])
      : ((listed as { tools?: McpToolInfo[] } | null)?.tools ?? [])
  }

  /** 运行时调用必须带 scope：走该 scope 独享的 client（不同 scope 不同 stdio 子进程/目录）。 */
  async call(
    manifest: ConnectorManifestRuntime,
    toolName: string,
    args: unknown,
    scope?: ConnectorScope,
    opts?: McpClientCreateOpts,
  ): Promise<unknown> {
    const client = await this.client(manifest, scope, opts)
    return client.callTool(toolName, args as Record<string, unknown> | undefined)
  }

  /** 按配置键断开（兼容既有调用方）；close 抛错也保证槽位被删除（台账 Task 3 deferred）。 */
  async close(key: string): Promise<void> {
    const c = this.clients.get(key)
    this.clients.delete(key)
    if (!c) return
    const client = await c
    try {
      await client.close()
    } finally {
      this.clients.delete(key)
    }
  }

  /** 断开某 scope 的 client：revoke/授权失效时由授权缓存回调。 */
  async closeFor(manifest: ConnectorManifestRuntime, scope: ConnectorScope): Promise<void> {
    await this.close(this.key(manifest, scope))
  }
}
