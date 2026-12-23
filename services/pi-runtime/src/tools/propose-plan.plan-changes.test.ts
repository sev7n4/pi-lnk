import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Value } from "typebox/value";
import { createProposePlanTool } from "./propose-plan.js";
import { PlanChangeSetSchema, issuePlanChangeIds, type ProposePlanChange } from "./plan-change-schema.js";
import { resetTodoStoreForTest } from "./todo.js";
import { resetPlanState } from "../gate/plan-gate.js";
import type { PendingToolRegistry } from "../pending-registry.js";
import type { Metrics } from "../metrics.js";

const metrics = { observePlanProposed() {}, observePlanDecision() {}, observePlanGateBlocked() {}, observePlanAssumptions() {} } as unknown as Metrics;
const stubRegistry = (resolution: Awaited<ReturnType<PendingToolRegistry["waitForUser"]>>) =>
  ({ waitForUser: async () => resolution }) as unknown as PendingToolRegistry;
const invocation = { invocationId: "inv", operationId: "op", turnId: "t", getMemo: async () => undefined, setMemo: async () => {} };
const ctx = { abortSignal: undefined, value: () => undefined, toString: () => "test" };

describe("D2 承诺变更 id 签发", () => {
  it("签发 reservedNodeIds 并同步改写 add_edge / update_node 引用，不改入参", () => {
    const input: ProposePlanChange[] = [
      { type: "add_node", payload: { id: "tmp-a", nodeType: "text", data: { title: "标题" } } },
      { type: "add_edge", payload: { source: "n1", target: "tmp-a" } },
      { type: "update_node", payload: { id: "tmp-a", data: { title: "新标题" } } },
    ];
    const snapshot = JSON.stringify(input);
    const r = issuePlanChangeIds(input, "toolcallA1B2C3D4");
    assert.ok(r);
    assert.deepEqual(r.reservedNodeIds, ["plan-chg-A1B2C3D4-0"]);
    assert.equal(r.changes[0]!.payload.id, "plan-chg-A1B2C3D4-0");
    assert.equal(r.changes[1]!.payload.target, "plan-chg-A1B2C3D4-0");
    assert.equal(r.changes[2]!.payload.id, "plan-chg-A1B2C3D4-0");
    assert.equal(JSON.stringify(input), snapshot);
  });

  it("add_node 缺 id 或重复占位 ⇒ 拒绝签发", () => {
    assert.equal(issuePlanChangeIds([{ type: "add_node", payload: { nodeType: "text" } }], "c1"), null);
    assert.equal(issuePlanChangeIds([
      { type: "add_node", payload: { id: "dup", nodeType: "text" } },
      { type: "add_node", payload: { id: "dup", nodeType: "text" } },
    ], "c1"), null);
  });

  it("TypeBox schema 接受合法承诺、拒绝非意图 op 与超限", () => {
    assert.equal(Value.Check(PlanChangeSetSchema, [
      { type: "add_node", payload: { id: "tmp", nodeType: "image", data: { title: "图" } } },
      { type: "remove_edge", payload: { id: "e1" } },
    ]), true);
    assert.equal(Value.Check(PlanChangeSetSchema, [{ type: "set_viewport", payload: {} }]), false);
    assert.equal(Value.Check(PlanChangeSetSchema, Array.from({ length: 41 }, () => ({ type: "remove_edge", payload: { id: "e" } }))), false);
  });
});

describe("propose_plan 变更承诺透传", () => {
  beforeEach(() => {
    resetTodoStoreForTest();
    resetPlanState("canvas-1");
  });

  it("execute：changes 经 question.plan / details.plan / onUpdate 透传，confirmed 携带 reservedNodeIds", async () => {
    const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
    let update: unknown;
    const res = await t.execute!(
      "toolcallA1B2C3D4",
      {
        summary: "建一张图",
        steps: [{ content: "建节点" }],
        changes: [
          { type: "add_node", payload: { id: "tmp-1", nodeType: "image", data: { title: "图" } } },
          { type: "add_edge", payload: { source: "n1", target: "tmp-1" } },
        ],
      },
      (u) => { update = u; },
      { sessionId: "canvas-1" } as never,
      invocation as never,
      ctx as never,
    );
    const details = res.details as { plan: { confirmed: boolean; changes?: ProposePlanChange[]; reservedNodeIds?: string[] }; canvasCommands: Array<{ questions: Array<{ plan?: { changes?: ProposePlanChange[] } }> }> };
    assert.equal(details.plan.confirmed, true);
    assert.deepEqual(details.plan.reservedNodeIds, ["plan-chg-A1B2C3D4-0"]);
    assert.equal(details.plan.changes?.[0]!.payload.id, "plan-chg-A1B2C3D4-0");
    assert.equal(details.plan.changes?.[1]!.payload.target, "plan-chg-A1B2C3D4-0");
    assert.equal(details.canvasCommands[0]!.questions[0]!.plan?.changes?.[0]!.payload.id, "plan-chg-A1B2C3D4-0");
    const text = (res.content[0] as { text: string }).text;
    assert.match(text, /plan-chg-A1B2C3D4-0/);
    assert.match(text, /必须使用这些服务端签发 id/);
    assert.ok(JSON.stringify(update).includes("plan-chg-A1B2C3D4-0"));
  });

  it("无 changes 时缺省键不出现（旧方案卡零变化）", async () => {
    const t = createProposePlanTool(stubRegistry({ status: "answered", answers: { plan_confirm: ["execute"] } }), metrics);
    const res = await t.execute!(
      "call-plain",
      { summary: "纯文本方案", steps: [{ content: "写文案" }] },
      () => {},
      { sessionId: "canvas-1" } as never,
      invocation as never,
      ctx as never,
    );
    const details = res.details as { plan: Record<string, unknown>; canvasCommands: Array<{ questions: Array<{ plan: Record<string, unknown> }> }> };
    assert.equal("changes" in details.plan, false);
    assert.equal("changes" in details.canvasCommands[0]!.questions[0]!.plan, false);
    assert.equal("reservedNodeIds" in details.plan, false);
  });
});
