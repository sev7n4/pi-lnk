/**
 * P2-c check_continuity 只读工具测试（spec 2027-01-01-p2c-writer-subrun-continuity §3.2）。
 * fake NestClient 捕获 POST path/body；断言 episode 校验 fail-closed + 端点契约透传。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { createCheckContinuityTools } from "./check-continuity.js";
import type { NestClient } from "./nest-client.js";

type Call = { path: string; body: Record<string, unknown> };

function fakeClient(response: unknown): { client: NestClient; calls: Call[] } {
	const calls: Call[] = [];
	const client = {
		post: async (path: string, body: Record<string, unknown>) => {
			calls.push({ path, body });
			return response;
		},
	} as unknown as NestClient;
	return { client, calls };
}

function textOf(res: unknown): Record<string, unknown> {
	const r = res as { content: Array<{ type: string; text: string }> };
	assert.equal(r.content[0]?.type, "text");
	return JSON.parse(r.content[0]!.text) as Record<string, unknown>;
}

const noopUpdate = async () => {};
const invocation = {};

describe("check_continuity 工具", () => {
	it("注册形状：name/tier=read/参数 schema 含 episode 1..99", () => {
		const { client } = fakeClient({ code: 0, data: {} });
		const tools = createCheckContinuityTools(client);
		assert.equal(tools.length, 1);
		const tool = tools[0]!;
		assert.equal(tool.name, "check_continuity");
		assert.equal(tool.tier, "read");
		const props = (tool.parameters as { properties: Record<string, { minimum?: number; maximum?: number }> }).properties;
		assert.equal(props.episode?.minimum, 1);
		assert.equal(props.episode?.maximum, 99);
	});

	it("合法调用：POST /agent/internal/check-continuity 带 sessionId+episode，data 透传", async () => {
		const payload = { ok: true, missingCharacters: ["林晚"], brokenPromises: [], unknownEntities: [] };
		const { client, calls } = fakeClient({ code: 0, data: payload });
		const tool = createCheckContinuityTools(client)[0]!;
		const res = await tool.execute("id1", { episode: 2 } as never, () => {}, { sessionId: "sess1" } as never, {} as never, undefined as never);
		const body = textOf(res as { content: Array<{ type: string; text: string }> });
		assert.equal(body.ok, true);
		assert.deepEqual(body.data, payload);
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.path, "/agent/internal/check-continuity");
		assert.deepEqual(calls[0]!.body, { sessionId: "sess1", episode: 2 });
	});

	it("episode 非法：fail-closed 本地拒绝，不打 client", async () => {
		const { client, calls } = fakeClient({ code: 0, data: {} });
		const tool = createCheckContinuityTools(client)[0]!;
		for (const bad of [0, -1, 100, 1.5]) {
			const res = await tool.execute("id2", { episode: bad } as never, () => {}, { sessionId: "s" } as never, {} as never, undefined as never);
			assert.equal(textOf(res).ok, false, `episode=${bad} 应拒绝`);
		}
		assert.equal(calls.length, 0, "非法 episode 零网络触达");
	});

	it("server 端 code!==0：ok:false 带错误信息", async () => {
		const { client } = fakeClient({ code: 1, message: "boom" });
		const tool = createCheckContinuityTools(client)[0]!;
		const res = await tool.execute("id3", { episode: 2 } as never, () => {}, { sessionId: "s" } as never, {} as never, undefined as never);
		const body = textOf(res as { content: Array<{ type: string; text: string }> });
		assert.equal(body.ok, false);
		assert.match(String(body.error), /boom/);
	});
});
