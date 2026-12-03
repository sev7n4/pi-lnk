// services/pi-runtime/src/tools/asset-oracle.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { judgeAuthorityRef, judgeDurationBudget, judgeIdClosure } from "./asset-oracle.js";

test("idClosure: 孤儿引用 ⇒ reject 且证据带合法 ID 清单", () => {
  const v = judgeIdClosure({ registeredIds: ["hero", "scene-1"], referencedIds: ["hero", "ghost"] });
  assert.equal(v.verdict, "reject");
  assert.deepEqual(v.evidence?.unknownIds, ["ghost"]);
  assert.deepEqual(v.evidence?.registeredIds, ["hero", "scene-1"]);
});
test("idClosure: 一名多实体（registered 重复）⇒ reject", () => {
  const v = judgeIdClosure({ registeredIds: ["hero", "hero"], referencedIds: ["hero"] });
  assert.equal(v.verdict, "reject");
});
test("idClosure: 全部引用已登记 ⇒ pass；只有一侧空不是零证据 ⇒ pass（不扩大改造面）", () => {
  assert.equal(judgeIdClosure({ registeredIds: ["hero"], referencedIds: ["hero"] }).verdict, "pass");
  assert.equal(judgeIdClosure({ registeredIds: ["hero"], referencedIds: [] }).verdict, "pass");
});
test("idClosure: 两侧皆空 ⇒ reject insufficient_registry（禁 vacuous pass）", () => {
  const v = judgeIdClosure({ registeredIds: [], referencedIds: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_registry");
  assert.deepEqual(v.evidence, { registered: 0, referenced: 0 });
});
test("authorityRef: 零权威 ⇒ reject insufficient_authority（禁 vacuous pass）", () => {
  const v = judgeAuthorityRef({ authorities: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_authority");
  assert.deepEqual(v.evidence, { authorities: 0 });
});
test("durationBudget: 零时长行 ⇒ reject insufficient_rows（禁 vacuous pass）", () => {
  const v = judgeDurationBudget({ rows: [] });
  assert.equal(v.verdict, "reject");
  assert.equal(v.reason, "insufficient_rows");
  assert.deepEqual(v.evidence, { rows: 0 });
});

test("authorityRef: 同维度多权威 ⇒ reject（spec §6.1-2）", () => {
  const v = judgeAuthorityRef({
    authorities: [
      { dimension: "face", materialId: "m1", accepted: true, pinned: true },
      { dimension: "face", materialId: "m2", accepted: true, pinned: true },
    ],
  });
  assert.equal(v.verdict, "reject");
  assert.deepEqual(v.evidence?.conflicts, ["face"]);
});
test("authorityRef: 未验收或未钉版本 ⇒ reject；合法唯一 ⇒ pass", () => {
  assert.equal(judgeAuthorityRef({
    authorities: [{ dimension: "face", materialId: "m1", accepted: false, pinned: true }],
  }).verdict, "reject");
  assert.equal(judgeAuthorityRef({
    authorities: [{ dimension: "face", materialId: "m1", accepted: true, pinned: true }],
  }).verdict, "pass");
});

test("durationBudget: 中文台词字数 > durationSec×4.5 ⇒ reject（判据读 Shot 结构化 durationMs，禁自报数）", () => {
  const v = judgeDurationBudget({ rows: [{ shotId: "s1", durationMs: 2000, dialogueChars: 10 }] });
  assert.equal(v.verdict, "reject"); // 2s × 4.5 = 9 字上限，10 字超
  assert.deepEqual(v.evidence?.overshoot, [{ shotId: "s1", limit: 9, actual: 10 }]);
});
test("durationBudget: 恰好等于上限 ⇒ pass；无 durationMs 行 ⇒ reject（证据不足，禁采信自报）", () => {
  assert.equal(judgeDurationBudget({ rows: [{ shotId: "s1", durationMs: 2000, dialogueChars: 9 }] }).verdict, "pass");
  assert.equal(judgeDurationBudget({ rows: [{ shotId: "s1", dialogueChars: 5 }] }).verdict, "reject");
});

test("空证据闭集：任意空/缺失证据形态，三 judge 永不返回 pass（对齐 pi evals blocked 语义）", () => {
  // 每个用例 = [描述, 实际 verdict]；空证据形态的全部变体必须 reject
  const cases: Array<[string, "pass" | "reject"]> = [
    ["idClosure 双空", judgeIdClosure({ registeredIds: [], referencedIds: [] }).verdict],
    ["authorityRef 空", judgeAuthorityRef({ authorities: [] }).verdict],
    ["durationBudget 空", judgeDurationBudget({ rows: [] }).verdict],
    ["idClosure 空登记+孤儿", judgeIdClosure({ registeredIds: [], referencedIds: ["ghost"] }).verdict],
    ["durationBudget 仅缺字段行", judgeDurationBudget({ rows: [{ shotId: "s1", dialogueChars: 5 }] }).verdict],
  ];
  for (const [label, verdict] of cases) {
    assert.notEqual(verdict, "pass", `${label} 不得 vacuous pass`);
  }
});
