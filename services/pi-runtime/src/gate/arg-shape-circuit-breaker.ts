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
