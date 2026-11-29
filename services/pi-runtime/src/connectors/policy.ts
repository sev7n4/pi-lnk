import type { ConnectorManifestRuntime } from './manifest.js'

export type ToolDecision = 'auto' | 'prompt' | 'deny'

export function decisionForTool(
  manifest: ConnectorManifestRuntime,
  toolName: string,
  annotations?: Record<string, unknown>,
): ToolDecision {
  const { allow, deny, approval } = manifest.toolPolicy
  if (deny?.includes(toolName)) return 'deny'
  if (allow && !allow.includes(toolName)) return 'deny'
  if (approval === 'deny') return 'deny'
  if (approval === 'prompt') return 'prompt'
  return annotations?.readOnlyHint === true ? 'auto' : 'prompt'
}
