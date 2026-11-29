/** 连接器参数准备钩子注册表：按 manifest 声明的钩子名取用，未注册时参数原样透传。 */
export type ConnectorHook = (
  args: Record<string, unknown>,
  ctx: { userId?: string; sessionId: string },
) => Record<string, unknown>

const registry = new Map<string, ConnectorHook>()

export function registerConnectorHook(name: string, hook: ConnectorHook): void {
  registry.set(name, hook)
}

export function applyPrepareArgs(
  name: string | undefined,
  args: Record<string, unknown>,
  ctx: { userId?: string; sessionId: string },
): Record<string, unknown> {
  return name && registry.has(name) ? registry.get(name)!(args, ctx) : args
}
