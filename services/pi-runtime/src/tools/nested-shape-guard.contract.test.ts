/**
 * P1 防复发（spec §5.1）：canvas-write 全部嵌套 schema 工具必须有形态归一 shim。
 * 判据钉在真实工具定义上：扫描 createCanvasWriteTools 产出的工具，
 * 凡 parameters.properties 含 Type.Object 子对象的，必须声明 prepareArguments
 * 或列入 SHAPE_EXEMPTIONS（已人工确认模型不会传错形态的工具）。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";

const SHAPE_EXEMPTIONS = new Set([
  "apply_sidebar_attachments", // 已有 sanitizeSidebarAttachmentsArg
  "set_video_prompt_preset",   // Task 2 已加 normalizeCameraShape
  "create_nodes_batch",        // 批量节点：嵌套是数组元素，形态由 schema 严格约束
]);

/** 判断一个 schema 属性是否为嵌套对象（TypeBox Type.Object 带 properties 且 type=object）。 */
function hasNestedObject(props: Record<string, unknown>): boolean {
  return Object.values(props).some((v) => {
    if (!v || typeof v !== "object") return false;
    const s = v as Record<string, unknown>;
    if (s.type === "object" && !!s.properties) return true;
    return !!s.properties && typeof s.properties === "object";
  });
}

describe("P1：嵌套 schema 写工具必须带 prepareArguments", () => {
  it("扫描真实工具集，无裸奔的嵌套对象参数工具", () => {
    const tools = createCanvasWriteTools({ post: async () => ({}) } as never as NestClient);
    const offenders: string[] = [];
    for (const tool of tools) {
      if (SHAPE_EXEMPTIONS.has(tool.name)) continue;
      const props = (tool.parameters as unknown as { properties?: Record<string, unknown> }).properties;
      if (!props || !hasNestedObject(props)) continue;
      const hasShim = typeof (tool as unknown as { prepareArguments?: unknown }).prepareArguments === "function";
      if (!hasShim) offenders.push(tool.name);
    }
    assert.deepEqual(offenders, [], `裸奔的嵌套工具: ${offenders.join(", ")}`);
  });
});
