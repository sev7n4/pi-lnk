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
