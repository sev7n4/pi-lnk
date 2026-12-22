/**
 * P2 止损接线断言（spec 2026-12-22 §5.5，落点修正：tool_end 观测层驱动）。
 * 行为正确性由 arg-shape-circuit-breaker.test.ts 的 D-7 判据保证；
 * 本文件只钉死"接线确实到位"——四段缺一不可：
 *   ① SessionEntry 持 breaker + args 签名缓存；
 *   ② tool_start 按 toolCallId 缓存 args 结构签名；
 *   ③ tool_end 从 result 提取校验失败签名、note + 分级动作（soft/hard）；
 *   ④ run_end 清 breaker + 缓存。
 */
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const src = readFileSync(new URL("../session-manager.ts", import.meta.url), "utf8");

describe("P2 同参失败熔断接线（tool_end 观测层）", () => {
  it("import 并实例化 ArgShapeBreaker，SessionEntry 持有 breaker + 签名缓存", () => {
    assert.match(src, /import\s*\{[^}]*ArgShapeBreaker[^}]*\}\s*from\s*"\.\/gate\/arg-shape-circuit-breaker\.js"/);
    assert.match(src, /argShapeBreaker:\s*ArgShapeBreaker/);
    assert.match(src, /argShapeSignatures:\s*Map<string,\s*string>/);
    assert.match(src, /argShapeBreaker:\s*new ArgShapeBreaker\(\)/);
  });

  it("tool_start 缓存 args 结构签名，tool_end 消费并删除", () => {
    const cacheIdx = src.indexOf("entry.argShapeSignatures.set(evt.toolCallId, argsSignature(evt.args))");
    const consumeIdx = src.indexOf("entry.argShapeSignatures.get(evt.toolCallId)");
    const deleteIdx = src.indexOf("entry.argShapeSignatures.delete(evt.toolCallId)");
    assert.ok(cacheIdx > 0, "tool_start 缓存 args 签名");
    assert.ok(consumeIdx > 0, "tool_end 消费 args 签名");
    assert.ok(deleteIdx > 0, "tool_end 消费后删除，防泄漏");
    assert.ok(cacheIdx < consumeIdx, "先缓存后消费");
  });

  it("tool_end 只认校验失败签名，note + 分级 steer/hardStop", () => {
    assert.match(src, /errorSignature\(resultText\)/);
    assert.match(src, /entry\.argShapeBreaker\.note\(/);
    assert.match(src, /entry\.argShapeBreaker\.level\(/);
    const steerIdx = src.indexOf("level === \"soft\"");
    const hardIdx = src.indexOf("level === \"hard\"");
    assert.ok(steerIdx > 0, "soft 分级触发 steer");
    assert.ok(hardIdx > 0, "hard 分级触发 hardStop");
    assert.ok(src.indexOf("void this.argShapeSteer(entry)") > steerIdx, "soft 用独立 argShapeSteer");
    assert.ok(src.indexOf("this.argShapeHardStop(entry, tool)") > hardIdx, "hard 用独立 argShapeHardStop");
  });

  it("arg-shape 中止不污染 turn-budget 语义（独立 reason / 幂等闸 / 指标）", () => {
    // 独立方法存在
    assert.match(src, /private async argShapeSteer\(entry: SessionEntry\)/);
    assert.match(src, /private argShapeHardStop\(entry: SessionEntry, toolName: string\)/);
    // 独立 reason（不是 turn_budget）
    assert.match(src, /cancelRun\("arg_shape_failed"\)/);
    // 独立幂等闸，不碰 turnBudget.settled
    const hardStopBody = src.slice(
      src.indexOf("private argShapeHardStop"),
      src.indexOf("startSweeper()"),
    );
    assert.match(hardStopBody, /entry\.argShapeStopped = true/);
    assert.ok(!hardStopBody.includes("turnBudget.settled"), "arg-shape 硬停不得设 turnBudget.settled");
    assert.ok(!hardStopBody.includes("observeTurnBudgetExceeded"), "arg-shape 硬停不得递增 turn-budget 指标");
    // soft 不得复用 turn-budget 文案/指标
    const steerBody = src.slice(src.indexOf("private async argShapeSteer"), src.indexOf("private argShapeHardStop"));
    assert.ok(!steerBody.includes("observeTurnBudgetWarned"), "arg-shape soft 不得递增 turn-budget 指标");
    assert.match(steerBody, /ARG_SHAPE_SOFT_HINT/, "soft 用独立文案常量");
  });

  it("run_end 清 breaker + 签名缓存（跨 run 不串）", () => {
    assert.match(src, /entry\.argShapeBreaker\.reset\(/);
    assert.match(src, /entry\.argShapeSignatures\.clear\(\)/);
  });
});

import { readFileSync as rfs } from "node:fs";
const idxSrc = rfs(new URL("../index.ts", import.meta.url), "utf8");

describe("D-6 接线：index.ts after_tool 三分支均追加 camera 留痕", () => {
  it("import appendCameraShapeTrace 且三个 return 分支都调用（删任一分支 ⇒ 本测试红）", () => {
    assert.match(idxSrc, /import\s*\{[^}]*appendCameraShapeTrace[^}]*\}\s*from\s*"\.\/tools\/preset-shape-guard\.js"/);
    const calls = idxSrc.match(/appendCameraShapeTrace\(/g) ?? [];
    // 1 次 import 里的名字不算调用；实际调用应 ≥3（三个分支各一次）
    assert.ok(calls.length >= 3, `after_tool 三分支各需一次 appendCameraShapeTrace，实际 ${calls.length} 处`);
  });
});
