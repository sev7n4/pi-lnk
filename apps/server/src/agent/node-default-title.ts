/**
 * 画布节点默认标题（2026-12-31 默认命名治理）。
 *
 * 与 web 端 `apps/web/src/components/agent/artifactMeta.ts` 的 `defaultArtifactTitle` 同口径：
 * 缺省标题回落中文类型名（图片/视频/音频/文本），无法识别类型统一「产物」。
 * ⛔ 不得回落英文内部类型 token（`audio`/`image`）或「未命名」。
 */
const DEFAULT_NODE_TITLE_BY_TYPE: Record<string, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  text: '文本',
}

export function defaultNodeTitle(nodeType: string): string {
  return DEFAULT_NODE_TITLE_BY_TYPE[nodeType] ?? '产物'
}
