import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeCameraShape,
  CAMERA_SHAPE_MARK,
} from "./preset-shape-guard.js";

const FLAT = {
  node_id: "n1",
  style: "高级感", color: "冷调", composition: "三分法", rhythm: "缓慢",
  body: "auto", lens: "auto", focal: "auto", aperture: "auto",
};

describe("D-1 扁平四字段（生产 102 次形态）聚合为嵌套 camera", () => {
  it("聚合四字段、从顶层移除、打标记", () => {
    const r = normalizeCameraShape(FLAT);
    assert.equal(r.normalized, true);
    assert.equal(r.marked, true);
    assert.deepEqual(r.args.camera, { body: "auto", lens: "auto", focal: "auto", aperture: "auto" });
    for (const k of ["body", "lens", "focal", "aperture"]) assert.ok(!(k in r.args), `${k} 应从顶层移除`);
    assert.equal(r.args.node_id, "n1");
    assert.equal(r.args.style, "高级感");
    assert.equal((r.args as Record<string, unknown>)[CAMERA_SHAPE_MARK], true);
  });
});

describe("D-2 已嵌套 camera 幂等", () => {
  it("原样返回、不打标记", () => {
    const args = { node_id: "n1", camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" } };
    const r = normalizeCameraShape(args);
    assert.equal(r.normalized, false);
    assert.equal(r.marked, false);
    assert.deepEqual(r.args, args);
  });
});

describe("D-3 顶层与 camera 共存：显式优先 + 补缺", () => {
  it("显式 camera 的子键不被顶层覆盖，缺失子键被补", () => {
    const r = normalizeCameraShape({
      node_id: "n1",
      camera: { body: "Sony Venice", lens: "Cooke S4" },
      focal: "50mm", aperture: "f/2",
    });
    assert.equal(r.normalized, true);
    assert.deepEqual(r.args.camera, { body: "Sony Venice", lens: "Cooke S4", focal: "50mm", aperture: "f/2" });
  });
});

describe("D-4/D-8 content/body 不被误归一、其他工具零外溢", () => {
  it("set_node_text 形态的 content 不被改名", () => {
    const args = { node_id: "n1", content: "正文" };
    const r = normalizeCameraShape(args);
    assert.equal(r.normalized, false);
    assert.equal(r.args.content, "正文");
    assert.ok(!("body" in (r.args as Record<string, unknown>)));
  });
  it("只有单个 body 也聚合（R-C2 至少一个字段）", () => {
    const r = normalizeCameraShape({ node_id: "n1", body: "only" });
    assert.equal(r.normalized, true);
    assert.deepEqual(r.args.camera, { body: "only" });
  });
});

describe("D-5 缺必填子键仍交给 schema 拒绝（归一函数不补默认值）", () => {
  it("只补已有字段，不伪造缺失字段", () => {
    const r = normalizeCameraShape({ node_id: "n1", body: "auto" });
    assert.ok(!("lens" in (r.args.camera as Record<string, unknown>)));
  });
  it("非对象入参原样返回", () => {
    const r = normalizeCameraShape("not an object");
    assert.equal(r.normalized, false);
    assert.deepEqual(r.args, {});
  });
});

import { appendCameraShapeTrace } from "./preset-shape-guard.js";

describe("D-6 归一发生时 after_tool 追加模型可见留痕", () => {
  const base = [{ type: "text" as const, text: '{"ok":true}' }];
  it("set_video_prompt_preset 成功 + 标记在场 ⇒ 追加提示", () => {
    const out = appendCameraShapeTrace(base, "set_video_prompt_preset", false, { [CAMERA_SHAPE_MARK]: true });
    assert.equal(out.length, base.length + 1);
    assert.match(out[out.length - 1].text, /camera 参数已由平台自动归一为嵌套对象/);
  });
  it("其他工具 / isError / 无标记 ⇒ 内容不变（零外溢）", () => {
    assert.deepEqual(appendCameraShapeTrace(base, "upsert_media_node", false, { [CAMERA_SHAPE_MARK]: true }), base);
    assert.deepEqual(appendCameraShapeTrace(base, "set_video_prompt_preset", true, { [CAMERA_SHAPE_MARK]: true }), base);
    assert.deepEqual(appendCameraShapeTrace(base, "set_video_prompt_preset", false, {}), base);
  });
});

import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";

describe("D-1 接线：真实 preset 工具的 prepareArguments 归一扁平入参", () => {
  it("经过真实工具定义（含 prepareArguments）后 camera 是嵌套对象", () => {
    const tools = createCanvasWriteTools({ post: async () => ({}) } as never as NestClient);
    const tool = tools.find((t) => t.name === "set_video_prompt_preset");
    assert.ok(tool, "preset 工具应注册");
    const prepared = (tool as unknown as { prepareArguments: (a: unknown) => unknown }).prepareArguments(FLAT);
    assert.deepEqual((prepared as Record<string, unknown>).camera, {
      body: "auto", lens: "auto", focal: "auto", aperture: "auto",
    });
  });
});

describe("P3 留痕含 schema-valid 正确示例", () => {
  it("留痕内含 camera 嵌套示例（body 键可见）", () => {
    const out = appendCameraShapeTrace(
      [{ type: "text" as const, text: "x" }],
      "set_video_prompt_preset",
      false,
      { [CAMERA_SHAPE_MARK]: true },
    );
    const trace = out[out.length - 1].text;
    assert.match(trace, /"camera"\s*:/);
    assert.match(trace, /"body"\s*:/);
  });
});

import { ARG_SHAPE_SOFT_HINT, ARG_SHAPE_HARD_REASON } from "./preset-shape-guard.js";

describe("P2 熔断文案（spec §5.5：soft 含示例 / hard 含行动指令）", () => {
  it("soft 提示含正确嵌套示例与修参指令", () => {
    assert.match(ARG_SHAPE_SOFT_HINT, /"camera"\s*:/);
    assert.match(ARG_SHAPE_SOFT_HINT, /嵌套|修正|按.*格式/);
  });
  it("hard reason 含行动指令：结束本轮并如实告知用户", () => {
    assert.match(ARG_SHAPE_HARD_REASON, /结束本轮/);
    assert.match(ARG_SHAPE_HARD_REASON, /如实.*用户|告诉用户/);
  });
});

import { validateToolArguments } from "@earendil-works/pi-ai";

describe("D-6 真实链路：prepareArguments → 真实 validateToolArguments → after_tool 留痕", () => {
  it("扁平入参经真实工具定义 + 真实校验后，标记在场且 after_tool 能追加留痕", () => {
    const tools = createCanvasWriteTools({ post: async () => ({}) } as never as NestClient);
    const tool = tools.find((t) => t.name === "set_video_prompt_preset")!;
    const prepared = (tool as unknown as { prepareArguments: (a: unknown) => unknown }).prepareArguments(FLAT);
    // 真实上游校验（判据打在生产路径：不是断言归一函数内部）
    const validated = validateToolArguments(
      tool as never,
      { type: "toolCall", id: "tc-flat", name: "set_video_prompt_preset", arguments: prepared as never },
    ) as Record<string, unknown>;
    assert.deepEqual(validated.camera, { body: "auto", lens: "auto", focal: "auto", aperture: "auto" });
    assert.equal(validated[CAMERA_SHAPE_MARK], true, "标记须穿过真实校验到达 after_tool");
    // after_tool 据标记追加留痕
    const traced = appendCameraShapeTrace([{ type: "text" as const, text: "ok" }], "set_video_prompt_preset", false, validated);
    assert.equal(traced.length, 2);
    assert.match(traced[1].text, /camera 参数已由平台自动归一/);
  });
  it("无标记的合法嵌套入参经真实校验后不留痕（零回归）", () => {
    const tools = createCanvasWriteTools({ post: async () => ({}) } as never as NestClient);
    const tool = tools.find((t) => t.name === "set_video_prompt_preset")!;
    const nested = { node_id: "n1", style: "s", color: "c", composition: "cp", rhythm: "r",
      camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" } };
    const validated = validateToolArguments(tool as never, { type: "toolCall", id: "tc-nested", name: "set_video_prompt_preset", arguments: nested as never }) as Record<string, unknown>;
    assert.equal(validated[CAMERA_SHAPE_MARK], undefined);
    const traced = appendCameraShapeTrace([{ type: "text" as const, text: "ok" }], "set_video_prompt_preset", false, validated);
    assert.equal(traced.length, 1);
  });
});
