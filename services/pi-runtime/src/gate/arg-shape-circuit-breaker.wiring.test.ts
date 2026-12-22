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
    assert.ok(src.indexOf("this.turnBudgetSteer(entry)") > steerIdx, "soft 分支复用 turnBudgetSteer");
    assert.ok(src.indexOf("this.turnBudgetHardStop(entry)") > hardIdx, "hard 分支复用 turnBudgetHardStop");
  });

  it("run_end 清 breaker + 签名缓存（跨 run 不串）", () => {
    assert.match(src, /entry\.argShapeBreaker\.reset\(/);
    assert.match(src, /entry\.argShapeSignatures\.clear\(\)/);
  });
});
