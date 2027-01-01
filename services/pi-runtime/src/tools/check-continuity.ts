/**
 * P2-c check_continuity 只读工具（spec 2027-01-01-p2c-writer-subrun-continuity §3.2 层①）。
 * 确定性连续性自检：server 端读 EPk 剧本节点 + EP(k-1) 账本节点，调 shared 纯函数比对。
 * tier=read——主会话与 writer profile 子会话共用（写手写完自调，主会话/审校角色可复用）。
 * fail-closed：episode 非法本地拒绝零网络触达；账本缺失/五小节缺失由 server 返回
 * ok:false（ledger_malformed），不静默空差异。
 */
import { Type } from "typebox";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";

function textResult(data: unknown): { content: [{ type: "text"; text: string }]; details: undefined } {
	return { content: [{ type: "text", text: JSON.stringify(data) }], details: undefined };
}

export function createCheckContinuityTools(client: NestClient): LnkpiTool[] {
	const base = { tier: "read" as const };
	return [
		{
			...base,
			name: "check_continuity",
			label: "连续性自检",
			description:
				"Deterministic continuity check for one episode: compares this episode's script against the " +
				"previous episode's ledger note (本集流水 · EPnn) — missing present-characters, broken promises, " +
				"unknown recurring names. Call once after writing an episode; a malformed or missing ledger " +
				"returns ok:false with code ledger_malformed (fix the ledger node, do not guess).",
			parameters: Type.Object({
				episode: Type.Integer({
					minimum: 1,
					maximum: 99,
					description: "刚写完的集号（1..99）",
				}),
			}),
			execute: async (_id, p: { episode?: number }, _u, tc: LnkpiToolContext) => {
				const episode = p?.episode;
				if (!Number.isInteger(episode) || episode! < 1 || episode! > 99) {
					return textResult({ ok: false, error: "episode_invalid：必须是 1..99 整数" });
				}
				try {
					const r = await client.post("/agent/internal/check-continuity", {
						sessionId: tc.sessionId,
						episode,
					}) as { code?: number; message?: string; data?: unknown };
					if (r?.code !== 0) {
						return textResult({ ok: false, error: `check_continuity_failed: ${r?.message ?? "unknown"}` });
					}
					return textResult({ ok: true, data: r.data });
				} catch (err) {
					return textResult({ ok: false, error: `check_continuity_failed: ${err instanceof Error ? err.message : String(err)}` });
				}
			},
		},
	];
}
