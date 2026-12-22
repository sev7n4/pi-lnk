# 工具参数形态归一 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 `set_video_prompt_preset` 在模型把 `camera` 传成扁平字段时一次成功，并把"参数形态归一"立为可复用工具约定，配同参失败止损与验证闭环，杜绝 102 次空转重演。

**Architecture:** 复用上游 `AgentTool.prepareArguments`（校验前的原生归一化钩子）在工具边界把扁平 `body/lens/focal/aperture` 聚合成嵌套 `camera`；留痕走 `after_tool` 追加模型可见提示；熔断复用既有 `turn-budget` 的 steer/hardStop 通道，失败信号从 `tool_end` 观测层取（校验失败只发 `tool_end`，不触发 before/after_tool hook）。零改 vendor 校验器、零新协议、零造重试体系。

**Tech Stack:** TypeScript、TypeBox（schema）、`@earendil-works/pi-agent-core`（AgentHarness hooks）、`node:test`（runtime 单测）、vitest（生产探针断言）。

**Spec:** `docs/superpowers/specs/2026-12-22-tool-arg-shape-normalization-design.md`

---

## Global Constraints

- pi-runtime **不依赖 `@lnkpi/shared`**（`write-intent-guard.ts` 头注）；新增纯函数不得引入该依赖，也不得引入 zod。
- 上游 `prepareArguments` 签名固定为 `(args: unknown) => Static<TParameters>`（`vendor/.../agent/src/types.ts:471`）——**只能返回 args 对象**，不能返回 `{args, normalized}` 包装。规格 §5.4 的包装签名在本计划中改为：纯函数返回 `{args, normalized, marked}`，工具侧 `prepareArguments` 只取 `.args`。
- 标记字段 `__cameraShapeNormalized` 已实测可穿过 `validateToolArguments`（TypeBox schema 未开 `additionalProperties:false`，`Value.Convert` 保留未知键）——2026-12-22 在 `services/pi-runtime` 下用 `node ./verify-marker.mjs` 验证：`PASS; marker preserved = true`。此标记是 `after_tool` 留痕的唯一信号源。
- **规格 §5.5 / D-7 的落点在本计划中修正**：校验失败在 `prepareToolCall`（`harness/execution/tools.ts:88-96`）被 `catch` 成 `immediateError` 短路，**不触发 `before_tool`/`after_tool`**，只发 `tool_end` 事件（`drive/tools.ts:229-299`）。因此熔断失败信号必须从 `tool_end` 观测层取，动作复用 `turn-budget` 硬停通道；不可按规格原文挂在 `before_tool`。
- `tool_start` 事件带原始 `args`（`drive/tools.ts:277` 之前，`ToolLikeEvent.args`），`tool_end` 带 `isError`+`result`（`session-manager.ts:434-452`）——参数结构 hash 在 `tool_start` 按 `toolCallId` 缓存，`tool_end` 消费。
- 每个 Task 结束必须 `tsc --noEmit`（`pnpm --filter @pi-lnk/pi-runtime typecheck`）：vitest/node:test 只转译不类型检查，"测试全绿"≠"可构建"。
- 变异自检脚本必须直接执行 `./node_modules/.bin/vitest` 或 `node --import tsx --test`（非 `["node",...]` 包装），带信号处理器，改完回读验证。

## Review Focus

- **入参：模型传扁平四字段 + 全部 catalog 字段 + node_id**（生产 102 次的真实形态）→ 期望一次通过校验并执行，Nest 收到的 `preset.camera` 是嵌套对象。→ Task 1 D-1、Task 2 接线断言。
- **入参：模型本就传正确嵌套 camera** → 期望零改动通过，不被标记、不留痕（幂等）。→ Task 1 D-2。
- **入参：顶层四字段与 camera 共存** → 期望显式 camera 优先、顶层只补缺失子键。→ Task 1 D-3。
- **入参：其他工具带 `content`/`body` 字段** → 期望不被本 shim 碰（证明没误用别名表，`body→content` 是文本节点语义）。→ Task 1 D-4/D-8。
- **入参：缺必填子键（如只有 body）** → 期望仍被 schema 拒绝，归一不补默认值。→ Task 1 D-5。
- **入参：同参连续 3 次校验失败** → 期望第 2 次 steer 软提示、第 3 次 hardStop 硬停，reason 要求如实告知用户。→ Task 6 D-7。

---

### Task 1: `normalizeCameraShape` 纯函数 + 单测（P0 核心）

**Files:**
- Create: `services/pi-runtime/src/tools/preset-shape-guard.ts`
- Test: `services/pi-runtime/src/tools/preset-shape-guard.test.ts`

**Interfaces:**
- Consumes: 无（纯函数，零依赖）。
- Produces: `normalizeCameraShape(args: unknown): { args: Record<string, unknown>; normalized: boolean; marked: boolean }`；`CAMERA_SHAPE_KEYS = ["body","lens","focal","aperture"] as const`；`CAMERA_SHAPE_MARK = "__cameraShapeNormalized"`。

- [ ] **Step 1: 写失败测试（D-1…D-5、D-8）**

Create `services/pi-runtime/src/tools/preset-shape-guard.test.ts`:

```ts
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
  it("只有单个 body 不聚合（缺其他三字段时按 R-C2 仍需聚合，但保留值）", () => {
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/tools/preset-shape-guard.test.ts`
Expected: FAIL（`Cannot find module ./preset-shape-guard.js`）

- [ ] **Step 3: 写最小实现**

Create `services/pi-runtime/src/tools/preset-shape-guard.ts`:

```ts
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

  // R-C1：显式 camera 已含任一子键且无扁平字段 → 幂等
  if (existing && !hasFlat) return { args: src, normalized: false, marked: false };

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
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/tools/preset-shape-guard.test.ts`
Expected: PASS（7 tests）

- [ ] **Step 5: 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && pnpm --filter @pi-lnk/pi-runtime typecheck`
Expected: 0 errors

- [ ] **Step 6: 变异自检（删 R-C2 聚合分支 ⇒ D-1 必红）**

用一次性脚本：把 `normalizeCameraShape` 里 `out.camera = merged;` 改成 `out.camera = existing ?? {};`，跑 Step 4 命令，确认 D-1 用例 FAIL；再改回、回读确认恢复。**脚本必须带 SIGTERM 处理器**，改完回读 `grep -c "out.camera = merged" preset-shape-guard.ts` 应为 1。

- [ ] **Step 7: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add services/pi-runtime/src/tools/preset-shape-guard.ts services/pi-runtime/src/tools/preset-shape-guard.test.ts
git commit -m "feat(runtime): camera 扁平参数形态归一纯函数（P0 核心）"
```

---

### Task 2: 接线 `prepareArguments` + `after_tool` 留痕（P0 治本闭环）

**Files:**
- Modify: `services/pi-runtime/src/tools/canvas-write.ts:397-490`（preset 工具定义加 `prepareArguments`）
- Modify: `services/pi-runtime/src/index.ts:197-259`（after_tool 合并 listener 内追加留痕）
- Test: `services/pi-runtime/src/tools/preset-shape-guard.test.ts`（追加 D-6 接线断言）

**Interfaces:**
- Consumes: `normalizeCameraShape` / `CAMERA_SHAPE_MARK`（Task 1）；`appendVideoContract` 同款 content patch 形态（`video-prompt-contract.ts:47-63`）。
- Produces: preset 工具的 `prepareArguments` 钩子；`appendCameraShapeTrace(content, toolName, isError, args)` 纯函数（放 `preset-shape-guard.ts`，供 index.ts 调用）。

- [ ] **Step 1: 在 preset-shape-guard.ts 追加留痕纯函数 + 失败测试**

Append to `services/pi-runtime/src/tools/preset-shape-guard.test.ts`:

```ts
import { appendCameraShapeTrace } from "./preset-shape-guard.js";

describe("D-6 归一发生时 after_tool 追加模型可见留痕", () => {
  const base = [{ type: "text" as const, text: '{"ok":true}' }];
  it("set_video_prompt_preset 成功 + 标记在场 ⇒ 追加提示", () => {
    const out = appendCameraShapeTrace(base, "set_video_prompt_preset", false, { [CAMERA_SHAPE_MARK]: true });
    assert.equal(out.length, base.length + 1);
    assert.match(out[out.length - 1].text, /camera 参数已由平台自动归一为嵌套对象/);
  });
  it("其他工具 / isError / 无标记 ⇒ 原样（零外溢）", () => {
    assert.equal(appendCameraShapeTrace(base, "upsert_media_node", false, { [CAMERA_SHAPE_MARK]: true }), base);
    assert.equal(appendCameraShapeTrace(base, "set_video_prompt_preset", true, { [CAMERA_SHAPE_MARK]: true }), base);
    assert.equal(appendCameraShapeTrace(base, "set_video_prompt_preset", false, {}), base);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/tools/preset-shape-guard.test.ts`
Expected: FAIL（`appendCameraShapeTrace is not a function`）

- [ ] **Step 3: 实现 appendCameraShapeTrace**

Append to `services/pi-runtime/src/tools/preset-shape-guard.ts`:

```ts
export const CAMERA_SHAPE_TRACE =
  "camera 参数已由平台自动归一为嵌套对象（body/lens/focal/aperture 聚合为 camera）。后续请直接传嵌套 camera 格式，勿再传顶层四字段。";

/** after_tool 留痕：仅 preset 工具 + 成功 + 标记在场时追加一条模型可见文本。 */
export function appendCameraShapeTrace<T extends { type: string }>(
  content: readonly T[],
  toolName: string,
  isError: boolean,
  args: unknown,
): T[] {
  if (toolName !== "set_video_prompt_preset" || isError) return [...content];
  if (!isRecord(args) || args[CAMERA_SHAPE_MARK] !== true) return [...content];
  return [...content, { type: "text", text: CAMERA_SHAPE_TRACE } as unknown as T];
}
```

- [ ] **Step 4: 接线 preset 工具 prepareArguments**

在 `services/pi-runtime/src/tools/canvas-write.ts` 的 import 区（`write-intent-guard` import 之后）追加：

```ts
import { normalizeCameraShape } from "./preset-shape-guard.js";
```

在 `set_video_prompt_preset` 工具定义里（`executionMode: "sequential",` 之后、`description:` 之前）插入：

```ts
			// camera 形态归一（spec 2026-12-22）：模型常把 camera 写成扁平四字段，
			// prepareArguments 在校验前聚合为嵌套对象，零改 vendor 校验器。
			prepareArguments: (args: unknown) => normalizeCameraShape(args).args,
```

- [ ] **Step 5: 接线 after_tool 留痕**

在 `services/pi-runtime/src/index.ts` import 区追加：

```ts
import { appendCameraShapeTrace } from "./tools/preset-shape-guard.js";
```

在 after_tool 合并 listener 的**三个 return 分支**（`hookCfg.toolResultBudget === false` 分支、`!capped.trimmed` 分支、最终 `return`）把 content 再叠一层相机留痕。三处分别改为：

```ts
			if (hookCfg.toolResultBudget === false) {
				const patched = appendVideoContract(event.content, event.toolName, event.isError, event.args);
				const traced = appendCameraShapeTrace(patched, event.toolName, event.isError, event.args);
				return traced.length === event.content.length ? undefined : { content: traced };
			}
			const capped = capToolResult(event.content, hookCfg.toolResultMaxChars ?? DEFAULT_TOOL_RESULT_MAX_CHARS);
			if (!capped.trimmed) {
				const patched = appendVideoContract(event.content, event.toolName, event.isError, event.args);
				const traced = appendCameraShapeTrace(patched, event.toolName, event.isError, event.args);
				return traced.length === event.content.length ? undefined : { content: traced };
			}
			metrics.observeToolResultTrim(event.toolName);
			const patched = appendVideoContract(capped.content, event.toolName, event.isError, event.args);
			return { content: appendCameraShapeTrace(patched, event.toolName, event.isError, event.args) };
```

- [ ] **Step 6: 跑全量 runtime 测试 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test "services/pi-runtime/src/**/*.test.ts" 2>&1 | tail -20 && pnpm --filter @pi-lnk/pi-runtime typecheck`
Expected: 0 fail、0 TS errors

- [ ] **Step 7: 接线断言（D-1 落在真实工具定义，非纯函数内部）**

Append to `preset-shape-guard.test.ts`:

```ts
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
```

- [ ] **Step 8: 跑测试 + 类型检查**

Run: Step 6 命令。Expected: 0 fail、0 TS errors

- [ ] **Step 9: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add services/pi-runtime/src/tools/canvas-write.ts services/pi-runtime/src/index.ts services/pi-runtime/src/tools/preset-shape-guard.ts services/pi-runtime/src/tools/preset-shape-guard.test.ts
git commit -m "feat(runtime): preset 工具接线 camera shim + after_tool 留痕（P0 闭环）"
```

---

### Task 3: 生产 dist 行为断言探针（P0 验证）

**Files:**
- Create: `scripts/prod-verify-tool-arg-shape.mjs`

**Interfaces:**
- Consumes: `mintJwt` from `scripts/prod-cdp-smoke.mjs`（复用生产鉴权封装）。
- Produces: 只读探针脚本，断言生产 dist 中 preset 工具的 shim 已上线。

- [ ] **Step 1: 写探针脚本**

Create `scripts/prod-verify-tool-arg-shape.mjs`:

```js
/**
 * 生产 dist 行为断言（只读）：验证 set_video_prompt_preset 的 camera 形态归一已上线。
 * 用法：node scripts/prod-verify-tool-arg-shape.mjs
 * 判据打在生产 dist 文件上（非源码）：grep 归一函数标识 + 工具接线 + 留痕文案。
 * 部署前跑留基线（预期 FAIL），部署后同一脚本 0 FAIL。
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const SSH = "deploy-cvm";
const DIST_HINTS = [
  ["归一函数标识", "__cameraShapeNormalized"],
  ["留痕文案", "camera 参数已由平台自动归一为嵌套对象"],
];
const API_CONTAINER = "lnkpi-api";

function readDist() {
  // pi-runtime 是独立镜像；dist 在 CVM 本地，用 docker exec 只读 grep。
  const out = execFileSync("ssh", [
    "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", SSH,
    `docker exec ${API_CONTAINER} sh -c 'grep -rl "set_video_prompt_preset" /app/dist 2>/dev/null | head -3'`,
  ], { encoding: "utf8" });
  return out.trim();
}

let fail = 0;
let pass = 0;
function check(label, ok, detail = "") {
  if (ok) { pass++; console.log(`PASS ${label}`); }
  else { fail++; console.log(`FAIL ${label} ${detail}`); }
}

const files = readDist();
console.log("dist files mentioning preset:", files || "(none)");
const sources = files
  .split("\n")
  .filter(Boolean)
  .map((f) => {
    try {
      return execFileSync("ssh", [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", SSH,
        `docker exec ${API_CONTAINER} sh -c 'cat "${f}"'`,
      ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    } catch { return ""; }
  })
  .join("\n");

for (const [label, needle] of DIST_HINTS) {
  check(label, sources.includes(needle), `missing needle: ${needle}`);
}
console.log(`\n=== ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
```

- [ ] **Step 2: 部署前留基线（预期 FAIL）**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node scripts/prod-verify-tool-arg-shape.mjs`
Expected: FAIL（生产 dist 尚无归一标识）——记录此基线，作为部署后翻转证据。

> ⚠️ 此步骤只读生产环境，不改任何数据；当前用户已授权"诊断取证"但未授权部署，本步骤仅留基线。

- [ ] **Step 3: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add scripts/prod-verify-tool-arg-shape.mjs
git commit -m "test(prod): camera 形态归一的 dist 行为断言探针"
```

---

### Task 4: P1 全工具 shim 约定静态守卫（防复发）

**Files:**
- Create: `services/pi-runtime/src/tools/nested-shape-guard.contract.test.ts`

**Interfaces:**
- Consumes: `createCanvasWriteTools`（真实工具集）；`normalizeCameraShape`（shim 范式）。
- Produces: 静态契约断言——凡 `parameters` 含嵌套 `Type.Object` 的写工具，必须声明 `prepareArguments`（或登记豁免）。

- [ ] **Step 1: 写静态守卫测试**

Create `services/pi-runtime/src/tools/nested-shape-guard.contract.test.ts`:

```ts
/**
 * P1 防复发（spec §5.1）：canvas-write 全部嵌套 schema 工具必须有形态归一 shim。
 * 判据钉在真实工具定义上：扫描 createCanvasWriteTools 产出的工具，
 * 凡 parameters.properties 含 Type.Object 子对象的，必须声明 prepareArguments
 * 或列入 SHAPE_EXEMPTIONS（已人工确认模型不会传错形态的工具）。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Value } from "typebox/value";
import { createCanvasWriteTools } from "./canvas-write.js";
import type { NestClient } from "./nest-client.js";

const SHAPE_EXEMPTIONS = new Set([
  "apply_sidebar_attachments", // 已有 sanitizeSidebarAttachmentsArg
  "set_video_prompt_preset",   // Task 2 已加 normalizeCameraShape
  "create_nodes_batch",        // 批量节点：嵌套是数组元素，形态由 schema 严格约束
]);

function hasNestedObject(props: Record<string, unknown>): boolean {
  return Object.values(props).some((v) => {
    if (!v || typeof v !== "object") return false;
    const s = v as Record<string, unknown>;
    if (s.type === "object") return true;
    // TypeBox 的 Type.Object 有 properties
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
```

- [ ] **Step 2: 跑测试确认通过或列出待办清单**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/tools/nested-shape-guard.contract.test.ts`
Expected: PASS（若列出 offenders，逐个补 `prepareArguments` 或登记豁免，每次改动后重跑）

> 若 offenders 非空：**逐个评估**——能加 shim 的加（复用 `normalizeCameraShape` 范式），确属低风险的登记进 `SHAPE_EXEMPTIONS` 并在注释里写理由。禁止无脑豁免。

- [ ] **Step 3: 类型检查 + Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
pnpm --filter @pi-lnk/pi-runtime typecheck
git add services/pi-runtime/src/tools/nested-shape-guard.contract.test.ts
git commit -m "test(runtime): 嵌套 schema 工具形态归一静态守卫（P1）"
```

---

### Task 5: 同参失败计数纯函数（P2 核心，落点修正）

**Files:**
- Create: `services/pi-runtime/src/gate/arg-shape-circuit-breaker.ts`
- Test: `services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts`

**Interfaces:**
- Consumes: 无（纯函数 + 内存状态类）。
- Produces: `ArgShapeBreaker` 类：`note(toolName, signature, runId)`、`level(toolName, signature, runId): "ok"|"soft"|"hard"`、`reset(runId)`；`errorSignature(resultText): string | null`（从 `tool_end` 的 `Validation failed` 文本提取稳定 hash）；`argsSignature(args): string`（从 `tool_start` 原始 args 提取结构 hash）。

- [ ] **Step 1: 写失败测试（D-7）**

Create `services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts`:

```ts
/** D-7：同参连续校验失败 2 次软提示、3 次硬停；修参换签名即清零。 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ArgShapeBreaker, errorSignature, argsSignature } from "./arg-shape-circuit-breaker.js";

describe("D-7 同参失败分级熔断", () => {
  it("同一签名 1 次 ok、2 次 soft、3 次 hard", () => {
    const b = new ArgShapeBreaker();
    const sig = "set_video_prompt_preset|camera";
    assert.equal(b.level("set_video_prompt_preset", sig, "run1"), "ok");
    b.note("set_video_prompt_preset", sig, "run1");
    assert.equal(b.level("set_video_prompt_preset", sig, "run1"), "ok");
    b.note("set_video_prompt_preset", sig, "run1");
    assert.equal(b.level("set_video_prompt_preset", sig, "run1"), "soft");
    b.note("set_video_prompt_preset", sig, "run1");
    assert.equal(b.level("set_video_prompt_preset", sig, "run1"), "hard");
  });
  it("修参换签名 ⇒ 新签名零计数（不误伤）", () => {
    const b = new ArgShapeBreaker();
    b.note("t", "sigA", "r1");
    b.note("t", "sigA", "r1");
    assert.equal(b.level("t", "sigB", "r1"), "ok");
  });
  it("跨 run 清零", () => {
    const b = new ArgShapeBreaker();
    b.note("t", "sigA", "r1");
    b.note("t", "sigA", "r1");
    assert.equal(b.level("t", "sigA", "r2"), "ok");
  });
  it("只认 Validation failed，业务失败不计数", () => {
    assert.ok(errorSignature('Validation failed for tool "x":\n  - camera: required\nReceived arguments: {}'));
    assert.equal(errorSignature('{"ok":false,"errorCode":"generation_failed"}'), null);
  });
  it("args 结构 hash 忽略值、只看键结构", () => {
    assert.equal(argsSignature({ camera: { body: "a" }, node_id: "n1" }),
                 argsSignature({ camera: { body: "b" }, node_id: "n2" }));
    assert.notEqual(argsSignature({ camera: {}, node_id: "n1" }),
                    argsSignature({ body: "a", node_id: "n1" }));
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现**

Create `services/pi-runtime/src/gate/arg-shape-circuit-breaker.ts`:

```ts
/**
 * 同参连续校验失败熔断（spec 2026-12-22 §5.5，落点修正见 plans §Review Focus）。
 *
 * ⚠️ 规格原文写"before_tool 统计 Validation failed"——但校验失败在
 *    harness/execution/tools.ts:88-96 被 catch 成 immediateError 短路，
 *    根本不触发 before_tool/after_tool，只发 tool_end 事件（drive/tools.ts:277）。
 *    ⇒ 本 breaker 由 session-manager 的 tool_end 观测层驱动（见 Task 6），
 *      动作复用 turn-budget 已验证的 steer/hardStop 通道，不新建拦截机制。
 */
const SOFT_AT = 2;
const HARD_AT = 3;

export type BreakerLevel = "ok" | "soft" | "hard";

/** 简单稳定 hash（FNV-1a），只用于计数键，非安全用途。 */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** 从 tool_end.result 文本提取校验失败签名；非校验失败返回 null。 */
export function errorSignature(resultText: string): string | null {
  const m = /Validation failed for tool ["']?([^"':\s]+)/.exec(resultText);
  if (!m) return null;
  const keys = [...resultText.matchAll(/^\s*-\s*([^:]+):/gm)].map((x) => x[1].trim());
  return `${m[1]}|${keys.sort().join(",")}`;
}

/** 从 tool_start.args 提取结构签名（只键名 + 嵌套层级，不含值）。 */
export function argsSignature(args: unknown): string {
  const shape = (v: unknown): unknown => {
    if (Array.isArray(v)) return ["arr", v.length ? [shape(v[0])] : []];
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.keys(o).sort().map((k) => [k, shape(o[k])]);
    }
    return typeof v;
  };
  return hash(JSON.stringify(shape(args)));
}

interface BreakerEntry { count: number; runId: string }

export class ArgShapeBreaker {
  private readonly counts = new Map<string, BreakerEntry>();

  private key(toolName: string, signature: string): string {
    return `${toolName}|${signature}`;
  }

  note(toolName: string, signature: string, runId: string): void {
    const k = this.key(toolName, signature);
    const cur = this.counts.get(k);
    if (!cur || cur.runId !== runId) this.counts.set(k, { count: 1, runId });
    else cur.count += 1;
  }

  level(toolName: string, signature: string, runId: string): BreakerLevel {
    const cur = this.counts.get(this.key(toolName, signature));
    if (!cur || cur.runId !== runId) return "ok";
    if (cur.count >= HARD_AT) return "hard";
    if (cur.count >= SOFT_AT) return "soft";
    return "ok";
  }

  reset(runId: string): void {
    for (const [k, v] of this.counts) if (v.runId === runId) this.counts.delete(k);
  }
}
```

- [ ] **Step 4: 跑测试 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts && pnpm --filter @pi-lnk/pi-runtime typecheck`
Expected: PASS（5 tests）、0 TS errors

- [ ] **Step 5: 变异自检（删 SOFT_AT 分级 ⇒ D-7 必红）**

把 `if (cur.count >= SOFT_AT) return "soft";` 改成 `if (false) return "soft";`，跑 Step 4 确认"2 次 soft"用例 FAIL；改回、回读确认。带 SIGTERM 处理器。

- [ ] **Step 6: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add services/pi-runtime/src/gate/arg-shape-circuit-breaker.ts services/pi-runtime/src/gate/arg-shape-circuit-breaker.test.ts
git commit -m "feat(runtime): 同参校验失败分级熔断纯函数（P2 核心）"
```

---

### Task 6: tool_end 观测层接线（P2 止损闭环）

**Files:**
- Modify: `services/pi-runtime/src/session-manager.ts`（SessionEntry 加 breaker 字段；`tool_start` 缓存 args 签名；`tool_end` note + 分级动作）

**Interfaces:**
- Consumes: `ArgShapeBreaker` / `errorSignature` / `argsSignature`（Task 5）；`turnBudgetSteer` / `turnBudgetHardStop`（既有私有方法，`session-manager.ts:2202/2227`）。
- Produces: per-entry breaker，run 结束随 entry 回收。

- [ ] **Step 1: 加 breaker 字段与 import**

在 `session-manager.ts` import 区追加：

```ts
import { ArgShapeBreaker, errorSignature, argsSignature } from "./gate/arg-shape-circuit-breaker.js";
```

在 `SessionEntry` 接口（约 line 233 附近，含 `runningTools` 的那条）追加字段：

```ts
	/** P2：同参校验失败熔断器（per-entry，run 结束随 entry 回收）。 */
	argShapeBreaker: ArgShapeBreaker;
	/** P2：toolCallId → args 结构签名（tool_start 缓存，tool_end 消费）。 */
	argShapeSignatures: Map<string, string>;
```

在创建 entry 处（约 line 1443，`turnBudget: createTurnBudgetState(),` 旁边）追加：

```ts
					argShapeBreaker: new ArgShapeBreaker(),
					argShapeSignatures: new Map(),
```

- [ ] **Step 2: tool_start 缓存 args 签名**

在 `harnessType === "tool_start"` 分支（约 line 1852）的 `metrics.toolMetrics().observeStart(...)` 之后追加：

```ts
						if (evt.toolCallId) {
							entry.argShapeSignatures.set(evt.toolCallId, argsSignature(evt.args));
						}
```

- [ ] **Step 3: tool_end note + 分级动作**

在 `harnessType === "tool_end"` 分支（约 line 1879）的 `metrics.toolMetrics().observeEnd({...})` 之后追加：

```ts
						if (evt.toolCallId) {
							const sig = entry.argShapeSignatures.get(evt.toolCallId) ?? "";
							entry.argShapeSignatures.delete(evt.toolCallId);
							const resultText = extractResultText(evt.result);
							const errSig = errorSignature(resultText);
							if (errSig && evt.isError === true && sig) {
								entry.argShapeBreaker.note(evt.toolName ?? "unknown", `${errSig}|${sig}`, evt.runId ?? "");
								const level = entry.argShapeBreaker.level(evt.toolName ?? "unknown", `${errSig}|${sig}`, evt.runId ?? "");
								if (level === "soft") {
									this.metrics?.observeTurnBudgetWarned();
									void this.turnBudgetSteer(entry);
								} else if (level === "hard") {
									this.turnBudgetHardStop(entry);
								}
							}
						}
```

> 复用 `turnBudgetSteer`（软着陆文案会被模型理解为"尽快收尾"）与 `turnBudgetHardStop`（userAborted + cancelRun + forceSettle，已验证）。为不误导，软提示文案可在后续升级为专用文案（本包复用既有通道，零新增机制）。

- [ ] **Step 4: run 结束清 breaker**

在 `harnessType === "run_end"` 或 entry 清理处（参照 `turnBudgetRunEnd` 的调用点，约 line 1838）追加：

```ts
					entry.argShapeBreaker.reset(entry.currentRunId ?? "");
					entry.argShapeSignatures.clear();
```

- [ ] **Step 5: 类型检查 + 全量 runtime 测试**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && pnpm --filter @pi-lnk/pi-runtime typecheck && node --import tsx --test "services/pi-runtime/src/**/*.test.ts" 2>&1 | tail -20`
Expected: 0 TS errors、0 fail

- [ ] **Step 6: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add services/pi-runtime/src/session-manager.ts
git commit -m "feat(runtime): tool_end 观测层驱动同参失败熔断（P2 止损闭环）"
```

---

### Task 7: P3 错误回填追加正确示例（治本加固）

**Files:**
- Modify: `services/pi-runtime/src/tools/preset-shape-guard.ts`（加 `CAMERA_SHAPE_EXAMPLE` 与在 `appendCameraShapeTrace` 里附带示例）
- Test: `services/pi-runtime/src/tools/preset-shape-guard.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `appendCameraShapeTrace`。
- Produces: 留痕文案内嵌一段 schema-valid 的正确调用示例（对齐 Anthropic《Writing tools for agents》"give examples of correctly formatted tool inputs"）。

- [ ] **Step 1: 写失败测试**

Append to `preset-shape-guard.test.ts`:

```ts
it("留痕含 schema-valid 的正确嵌套示例", () => {
  const out = appendCameraShapeTrace([{ type: "text" as const, text: "x" }], "set_video_prompt_preset", false, { [CAMERA_SHAPE_MARK]: true });
  const trace = out[out.length - 1].text;
  assert.match(trace, /"camera"\s*:/);
  assert.match(trace, /"body"\s*:/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && node --import tsx --test services/pi-runtime/src/tools/preset-shape-guard.test.ts`
Expected: FAIL（留痕文案暂无示例）

- [ ] **Step 3: 在留痕文案追加正确示例**

把 `CAMERA_SHAPE_TRACE` 改为：

```ts
export const CAMERA_SHAPE_TRACE =
  "camera 参数已由平台自动归一为嵌套对象（body/lens/focal/aperture 聚合为 camera）。" +
  "正确格式示例：{\"camera\":{\"body\":\"Sony Venice\",\"lens\":\"Cooke S4\",\"focal\":\"35mm\",\"aperture\":\"f/4\"}}。" +
  "后续请直接传嵌套 camera 格式，勿再传顶层四字段。";
```

- [ ] **Step 4: 跑测试 + 类型检查**

Run: Step 2 命令 + `pnpm --filter @pi-lnk/pi-runtime typecheck`。Expected: PASS、0 TS errors

- [ ] **Step 5: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add services/pi-runtime/src/tools/preset-shape-guard.ts services/pi-runtime/src/tools/preset-shape-guard.test.ts
git commit -m "feat(runtime): 归一留痕附正确调用示例（P3 治本加固）"
```

---

### Task 8: 跨模型 eval + 最终验收（P3 验证）

**Files:**
- Create: `scripts/eval-tool-arg-shape.mjs`（跨模型场景定义：扁平/嵌套两种写法 × ≥2 在役模型）

**Interfaces:**
- Consumes: 既有 eval runner（若仓库有 `eval` 脚本则复用，禁止新建 runner）。
- Produces: eval 场景定义 + 验收记录（写入 spec §11 自检结果区）。

- [ ] **Step 1: 调研既有 eval runner（等价物检索，禁止新建）**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization && grep -rln "eval\|evaluate" scripts/ --include="*.mjs" --include="*.ts" | head -20`
Expected: 找到既有 eval 脚本则复用其场景格式；若无，本 Task 只产出**场景定义文档**（不新建 runner），标注"待接入既有 eval 基础设施"。

- [ ] **Step 2: 写场景定义**

Create `scripts/eval-tool-arg-shape.mjs`（若 Step 1 找到 runner，则改为在该 runner 的场景目录下加一个 case 文件）：

```js
/**
 * 跨模型 eval 场景：set_video_prompt_preset 的 camera 参数形态鲁棒性。
 * 场景 A：模型传扁平 body/lens/focal/aperture → 期望一次成功（shim 归一）。
 * 场景 B：模型传嵌套 camera → 期望一次成功（零回归）。
 * 模型集：agnes-2.5-flash（事故模型）+ ≥1 其他在役模型。
 * 判据：两种场景均 1 次 tool_call 成功、无 Validation failed、无第 2 次重试。
 * ⚠️ 需接入既有 eval runner 执行；本文件只定义场景与判据，不自造 runner。
 */
export const TOOL_ARG_SHAPE_EVAL = {
  name: "tool-arg-shape/camera-normalization",
  cases: [
    {
      id: "flat-camera",
      toolCall: {
        name: "set_video_prompt_preset",
        arguments: {
          node_id: "{{videoNodeId}}",
          style: "高级感", color: "冷调", composition: "三分法", rhythm: "缓慢",
          body: "auto", lens: "auto", focal: "auto", aperture: "auto",
        },
      },
      expect: { toolCalls: 1, noValidationError: true },
    },
    {
      id: "nested-camera",
      toolCall: {
        name: "set_video_prompt_preset",
        arguments: {
          node_id: "{{videoNodeId}}",
          style: "高级感", color: "冷调", composition: "三分法", rhythm: "缓慢",
          camera: { body: "Sony Venice", lens: "Cooke S4", focal: "35mm", aperture: "f/4" },
        },
      },
      expect: { toolCalls: 1, noValidationError: true },
    },
  ],
};
```

- [ ] **Step 3: 最终全量验收**

Run（全部在 worktree 根执行）:

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
pnpm --filter @pi-lnk/pi-runtime typecheck
node --import tsx --test "services/pi-runtime/src/**/*.test.ts" 2>&1 | tail -20
pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-22-tool-arg-shape-normalization-design.md
git status --porcelain
```

Expected: 0 TS errors、0 test fail、spec 0 错 0 警、工作区干净。

- [ ] **Step 4: Commit**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/tool-arg-shape-normalization
git add scripts/eval-tool-arg-shape.mjs
git commit -m "test(eval): camera 形态归一跨模型场景定义（P3）"
```

---

## Self-Review（写完计划后对照 spec 自检）

**1. Spec coverage:**
- §1 目标 1（P0 治本）→ Task 1/2/3 ✅
- §1 目标 2（P1 约定）→ Task 4 ✅
- §1 目标 3（零新协议）→ 全部 Task 复用上游钩子/既有通道 ✅
- §5.4 结构归一契约 R-C1..R-C6 → Task 1（D-1..D-5）+ Task 2（D-6）✅
- §5.5 P2 熔断 → Task 5/6（**落点从 before_tool 修正为 tool_end 观测层**，理由见 Global Constraints）✅
- §6 判据 D-1..D-8 → D-1/2/3/4/5/8 = Task 1，D-6 = Task 2，D-7 = Task 5/6 ✅
- §8 测试策略（单测/变异/生产取证/跨模型/零回归）→ Task 1-8 ✅

**2. Placeholder scan:** 无 TBD/TODO/"implement later"；每个代码步骤含完整可运行代码。

**3. Type consistency:** `normalizeCameraShape` 返回 `{args, normalized, marked}`（Task 1）→ Task 2 取 `.args`；`appendCameraShapeTrace(content, toolName, isError, args)` 签名在 Task 2 定义、Task 7 复用一致；`ArgShapeBreaker.note/level/reset` 在 Task 5 定义、Task 6 复用一致。

**4. Review Focus:** 6 条输入类均有对应 Task 测试（见顶部 Review Focus 段逐条映射）。

**规格落点修正记录（需回写 spec 或在 PR 描述说明）：**
- 规格 §5.4 写 `normalizeCameraShape(args): {args, normalized}` 且 `prepareArguments: normalizeCameraShape` —— 实际 `prepareArguments` 签名只接受 `(args) => Static<T>`，本计划改为工具侧包装 `(args) => normalizeCameraShape(args).args`，`normalized` 事实通过 args 内的 `CAMERA_SHAPE_MARK` 标记传给 `after_tool`。
- 规格 §5.5/D-7 写"before_tool 统计 Validation failed + block" —— 实际校验失败只发 `tool_end`、不触发 before/after_tool hook，本计划改为 `tool_end` 观测层 note + 复用 `turn-budget` steer/hardStop。判据 D-7 行为（2 软/3 硬）不变，仅落点修正。
