/**
 * D2 承诺变更集的 TypeBox 同构 schema 与新建节点 id 签发（spec
 * docs/superpowers/specs/2026-12-23-d2-plan-change-preview-design.md §3.2）。
 *
 * ⚠️ pi-runtime 不依赖 @lnkpi/shared（依赖面仅 upstream / typebox / fastify），
 * 故此处与 `packages/shared/src/planChangeSet.ts` 的 zod schema 双端同构，
 * 由 `apps/server/src/agent/pi-runtime/plan-change-parity.test.ts` 逐字段钉住等价，禁止漂移。
 */
import { Type, type Static } from "typebox";

export const PLAN_CHANGE_OP_LITERALS = [
  "add_node",
  "update_node",
  "remove_node",
  "add_edge",
  "remove_edge",
] as const;

export const PlanChangeActionSchema = Type.Object({
  // ⚠️ 必须显式枚举（Type.Union([...].map(...)) 在 TypeBox 1.3.7 下静态类型退化为 never）
  type: Type.Union([
    Type.Literal("add_node"),
    Type.Literal("update_node"),
    Type.Literal("remove_node"),
    Type.Literal("add_edge"),
    Type.Literal("remove_edge"),
  ]),
  payload: Type.Object({
    id: Type.Optional(Type.String()),
    nodeType: Type.Optional(Type.String()),
    position: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() })),
    data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
    source: Type.Optional(Type.String()),
    target: Type.Optional(Type.String()),
  }),
});

export const PlanChangeSetSchema = Type.Array(PlanChangeActionSchema, {
  maxItems: 40,
  description:
    "可选的机器可读画布变更承诺（CanvasAction 的 5 类意图 op 子集）：add_node 需给一个占位 id 与白名单 nodeType，服务端会签发正式 id 并随确认卡展示；其余操作的 id/source/target 必须引用现有节点或承诺内新建的占位 id。不得编造服务端专属字段（status/url/generationRecordId 等）。",
});

export type ProposePlanChange = Static<typeof PlanChangeActionSchema>;
export type ProposePlanChangeSet = Static<typeof PlanChangeSetSchema>;

export interface IssuedPlanChanges {
  changes: ProposePlanChange[];
  reservedNodeIds: string[];
}

/**
 * 为承诺内 add_node 签发服务端权威 id，并同步改写承诺内所有引用该占位 id 的边与节点操作。
 * - 签发前缀 `plan-chg-<callId 末 8 位字母数字>-<seq>`：避开固定前缀碰撞，会话内唯一，消除「模型编 id 必偏差」的假红。
 * - 缺 id 的 add_node 直接拒绝（无占位映射可改写，避免产出不可对账的脏承诺）。
 * - 纯函数：不修改入参。
 */
export function issuePlanChangeIds(
  changes: readonly ProposePlanChange[],
  callId: string,
): IssuedPlanChanges | null {
  const placeholderToReserved = new Map<string, string>();
  const reservedNodeIds: string[] = [];
  const suffix = callId.replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "0";
  const prefix = `plan-chg-${suffix}-`;
  for (const a of changes) {
    if (a.type !== "add_node") continue;
    const placeholder = a.payload.id;
    if (!placeholder) return null;
    if (placeholderToReserved.has(placeholder)) return null;
    const reserved = `${prefix}${reservedNodeIds.length}`;
    placeholderToReserved.set(placeholder, reserved);
    reservedNodeIds.push(reserved);
  }
  const mapped = changes.map((a) => {
    const p = a.payload;
    const id = p.id !== undefined ? (placeholderToReserved.get(p.id) ?? p.id) : p.id;
    const source = p.source !== undefined ? (placeholderToReserved.get(p.source) ?? p.source) : p.source;
    const target = p.target !== undefined ? (placeholderToReserved.get(p.target) ?? p.target) : p.target;
    return {
      type: a.type,
      payload: {
        ...p,
        ...(id !== undefined ? { id } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(target !== undefined ? { target } : {}),
      },
    } as ProposePlanChange;
  });
  return { changes: mapped, reservedNodeIds };
}
