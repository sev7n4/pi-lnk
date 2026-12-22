/**
 * 视频模板工具 camera 参数形态归一（spec 2026-12-22-tool-arg-shape-normalization-design.md §5.4）。
 *
 * 事故 cmxyed08l0pvnma01boqpf5sv seq=37：模型 102 次把 camera 写成扁平四字段，
 * 上游 validateToolArguments 报 `camera: must have required properties camera` 死循环。
 * 上游 edit 工具（vendor/.../coding-agent/src/core/tools/edit.ts:103-134）用
 * prepareArguments 做同类兼容 shim，本模块沿用该范式——零改 vendor 校验器。
 *
 * ⛔ 不复用 normalizeFieldAliases：其别名表 body→content 是文本节点正文语义，
 *    套用会把 camera.body:"auto" 错归一成顶层 content（见 spec §5.3）。
 */
export const CAMERA_SHAPE_KEYS = ["body", "lens", "focal", "aperture"] as const;
export const CAMERA_SHAPE_MARK = "__cameraShapeNormalized" as const;

export interface CameraShapeResult {
  args: Record<string, unknown>;
  normalized: boolean;
  marked: boolean;
}

type CameraObject = Record<string, string>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asCameraObject(value: unknown): CameraObject | null {
  if (!isRecord(value)) return null;
  const out: CameraObject = {};
  let any = false;
  for (const key of CAMERA_SHAPE_KEYS) {
    if (typeof value[key] === "string") {
      out[key] = value[key] as string;
      any = true;
    }
  }
  return any ? out : null;
}

/**
 * 把顶层扁平的 body/lens/focal/aperture 聚合进 camera。
 * - R-C1 camera 已是对象且含四键任一 → 幂等；
 * - R-C2 camera 缺席且顶层有四键任一 → 聚合；
 * - R-C3 共存 → 显式 camera 优先，顶层只补缺失子键；
 * - R-C4 非对象 → 原样；
 * - R-C5 其他键原样透传。
 * 不补默认值（R-C6：缺子键由 schema 拒绝）。
 */
export function normalizeCameraShape(args: unknown): CameraShapeResult {
  if (!isRecord(args)) return { args: {}, normalized: false, marked: false };
  const src = args as Record<string, unknown>;
  const existing = asCameraObject(src.camera);
  const flat: CameraObject = {};
  for (const key of CAMERA_SHAPE_KEYS) {
    if (typeof src[key] === "string") flat[key] = src[key] as string;
  }
  const hasFlat = Object.keys(flat).length > 0;

  // 无扁平字段 → 原样返回：R-C1（显式 camera 幂等）与 R-C4（无 camera 也无四字段）共用。
  // ⚠️ 必须在此早退，否则 {node_id, content} 会被错误地塞进空 camera 并误标（D-4 判据捕获过此 bug）。
  if (!hasFlat) return { args: src, normalized: false, marked: false };

  const merged: CameraObject = { ...(existing ?? {}) };
  for (const key of CAMERA_SHAPE_KEYS) {
    if (!(key in merged) && key in flat) merged[key] = flat[key];
  }
  const out: Record<string, unknown> = { ...src };
  for (const key of CAMERA_SHAPE_KEYS) delete out[key];
  out.camera = merged;
  out[CAMERA_SHAPE_MARK] = true;
  return { args: out, normalized: true, marked: true };
}
