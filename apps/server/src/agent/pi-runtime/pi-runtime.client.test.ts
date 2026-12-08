import { describe, expect, it, vi } from "vitest";
import {
	extractTextDelta,
	mapPiEventToUiEvent,
	type PiRuntimeEvent,
} from "./pi-events";
import { parseSseFrames, PiRuntimeError, PiRuntimeClient, QUEUE_MARK } from "./pi-runtime.client";

const baseEvent = (type: PiRuntimeEvent["type"], data: unknown): PiRuntimeEvent => ({
	type,
	lane: "main",
	ts: 1_700_000_000_000,
	data,
});

describe("B8 事件映射（11 → 现有 UI 事件，spec §8.5.2 最小集）", () => {
	it("message_update 的文本 delta → text_delta（实测形态：字段 event，类型 text_delta）", () => {
		const evt = baseEvent("message_update", {
			event: { type: "text_delta", delta: "你好" },
		});
		expect(mapPiEventToUiEvent(evt)).toEqual({ type: "text_delta", data: { text: "你好" }, ts: expect.any(Number) });
	});

	it("message_update thinking delta → null（Round 5 决定 UI 事件）", () => {
		const evt = baseEvent("message_update", {
			event: { type: "thinking_delta", delta: "..." },
		});
		expect(extractTextDelta(evt)).toBeNull();
		expect(mapPiEventToUiEvent(evt)).toBeNull();
	});

	it("兼容底层 Agent.subscribe() 字段名 assistantMessageEvent（type: text_delta）", () => {
		const evt = baseEvent("message_update", {
			assistantMessageEvent: { type: "text_delta", delta: "hi" },
		});
		expect(extractTextDelta(evt)).toBe("hi");
	});

	it("tool_execution_start → tool_call；end → tool_result（isError 透传）", () => {
		const start = mapPiEventToUiEvent(
			baseEvent("tool_execution_start", { toolCallId: "t1", toolName: "canvas_draft", args: {} }),
		);
		expect(start?.type).toBe("tool_call");
		const end = mapPiEventToUiEvent(
			baseEvent("tool_execution_end", {
				toolCallId: "t1",
				toolName: "canvas_draft",
				result: { ok: true },
				isError: false,
			}),
		);
		expect(end?.type).toBe("tool_result");
		expect((end!.data as { isError: boolean }).isError).toBe(false);
	});

	it("agent_end → done（status 透传）", () => {
		const evt = mapPiEventToUiEvent(baseEvent("agent_end", { status: "completed" }));
		expect(evt?.type).toBe("done");
		expect((evt!.data as { status: string }).status).toBe("completed");
	});

	it("未映射事件 pi_ 前缀透传", () => {
		const evt = mapPiEventToUiEvent(baseEvent("turn_start", { runId: "r1" }));
		expect(evt?.type).toBe("pi_turn_start");
	});
});

describe("B8 SSE 帧解析", () => {
	function sseStream(frames: string[]): ReadableStream<Uint8Array> {
		const enc = new TextEncoder();
		return new ReadableStream({
			start(controller) {
				for (const f of frames) controller.enqueue(enc.encode(f));
				controller.close();
			},
		});
	}

	it("解析 event/data 帧、忽略注释帧、跨 chunk 缓冲", async () => {
		const stream = sseStream([
			"event: agent_start\ndata: {\"type\":\"agent_start\"}\n\n",
			": heartbeat\n\n",
			"event: message_up",
			"date\ndata: {\"type\":\"message_update\"}\n\nevent: agent_end\ndata: {\"type\":\"agent_end\"}\n\n",
		]);
		const out = [];
		for await (const frame of parseSseFrames(stream)) out.push(frame);
		expect(out).toHaveLength(3);
		expect(out[0].event).toBe("agent_start");
		expect(out[1].event).toBe("message_update");
		expect(out[2].event).toBe("agent_end");
	});
});

describe("B8 PiRuntimeClient", () => {
	it("healthz 失败返回 null（不抛错，对齐老 runtime health 语义）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi-runtime:8100",
			fetchImpl: (async () => {
				throw new Error("ECONNREFUSED");
			}) as typeof fetch,
		});
		await expect(client.healthz()).resolves.toBeNull();
	});

	it("createSession 201 透传；非 201 抛 PiRuntimeError", async () => {
		const ok = new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "agnes-2.5-pro" }), {
			status: 201,
		});
		const client = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl: (async () => ok) as typeof fetch });
		await expect(client.createSession("s1")).resolves.toMatchObject({ provider: "agnes" });

		const conf = new Response(JSON.stringify({ error: "session exists: s1" }), { status: 409 });
		const client2 = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl: (async () => conf) as typeof fetch });
		await expect(client2.createSession("s1")).rejects.toThrow(/session exists/);
	});

	it("createSession 以 opts 对象透传 systemPrompt/userId/画布上下文", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.createSession("s1", {
			systemPrompt: "SYS",
			userId: "u1",
			attachments: [{ url: "https://x/a.png", mediaType: "image" }],
			mentionedKeys: ["I1"],
			refOrder: ["I1"],
			focusNodeId: "node-1",
		});
		expect(calls).toHaveLength(1);
		const body = JSON.parse(String(calls[0].init.body));
		expect(body.systemPrompt).toBe("SYS");
		expect(body.userId).toBe("u1");
		expect(body.mentionedKeys).toEqual(["I1"]);
		expect(body.focusNodeId).toBe("node-1");
		expect(body.attachments).toEqual([{ url: "https://x/a.png", mediaType: "image" }]);
		// K-1：不带 llm 时 body 里不应出现该键（旧 pi-runtime 忽略未知字段，但保持干净）
		expect(body.llm).toBeUndefined();
	});

	it("M1-3：createSession 透传 resources.skills（Nest 组装的用户技能注入 runtime）", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "m", status: "created" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		const skills = [
			{ name: "task-decomposition", description: "拆任务", content: "# 正文", filePath: "<virtual>/task-decomposition/SKILL.md", disableModelInvocation: false },
		];
		await client.createSession("s1", { resources: { skills } });
		const body = JSON.parse(String(calls[0].init.body));
		expect(body.resources).toEqual({ skills });
	});

	it("M1-3 负例：不传 resources 时 body 无 resources 键（M0 行为逐字节不变）", async () => {
		let captured = "";
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (_url: string, init?: RequestInit) => {
				captured = String(init?.body);
				return new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.createSession("s1");
		expect(JSON.parse(captured).resources).toBeUndefined();
	});

	it("hotfix：createSession 透传 canvasSessionId（画布会话 id 与 pi 会话键解耦）", async () => {
		// 回归锁（2026-09-29）：pi 会话键（第一个参数）可能是 `${画布id}:${后缀}` 的复合键，
		// 而工具要拿**画布** id 回查 Nest /agent/internal/*。必须单独透传，否则全部画布工具 404。
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ sessionId: "s1:t1", provider: "agnes", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.createSession("s1:t1", { canvasSessionId: "s1" });
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.sessionId).toBe("s1:t1");
		expect(body.canvasSessionId).toBe("s1");
	});

	it("hotfix：未传 canvasSessionId 时不发该字段（旧调用方 / 旧 runtime 兼容）", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.createSession("s1", { systemPrompt: "SYS" });
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.canvasSessionId).toBeUndefined();
	});

	it("K-1：createSession 带 llm 时整体透传（含能力字段）", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ sessionId: "s1", provider: "byok-abc", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.createSession("s1", {
			llm: {
				model: "deepseek-flash",
				apiKey: "sk-SECRET",
				baseUrl: "https://api.deepseek.com/",
				providerRef: "ch_1::deepseek-flash",
				source: "user",
				reasoning: false,
				contextWindow: 128_000,
				maxTokens: 8_192,
			},
		});
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.llm).toEqual({
			model: "deepseek-flash",
			apiKey: "sk-SECRET",
			baseUrl: "https://api.deepseek.com/",
			providerRef: "ch_1::deepseek-flash",
			source: "user",
			reasoning: false,
			contextWindow: 128_000,
			maxTokens: 8_192,
		});
	});

	it("红线⑤：createSession 失败时异常消息不含请求体（apiKey 不进日志）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "boom" }), { status: 500 })) as typeof fetch,
		});
		await expect(
			client.createSession("s1", {
				llm: {
					model: "deepseek-flash",
					apiKey: "sk-SECRET-DO-NOT-LEAK",
					baseUrl: "https://api.deepseek.com/",
					providerRef: "ch_1::deepseek-flash",
					source: "user",
				},
			}),
		).rejects.toThrow(/boom/);
		await expect(
			client.createSession("s1", {
				llm: {
					model: "deepseek-flash",
					apiKey: "sk-SECRET-DO-NOT-LEAK",
					baseUrl: "https://api.deepseek.com/",
					providerRef: "ch_1::deepseek-flash",
					source: "user",
				},
			}),
		).rejects.not.toThrow(/sk-SECRET-DO-NOT-LEAK/);
	});
});

describe("createSession 幂等契约（P0-①）", () => {
	it("201 status=created 与 200 status=resumed 都原样返回", async () => {
		const responses = [
			new Response(JSON.stringify({ sessionId: "s1:t1", provider: "agnes", model: "m", status: "created" }), {
				status: 201,
			}),
			new Response(
				JSON.stringify({ sessionId: "s1:t1", provider: "agnes", model: "m", status: "resumed", resumedFrom: "disk" }),
				{ status: 200 },
			),
		];
		let i = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () => responses[i++]) as typeof fetch,
		});
		expect((await client.createSession("s1:t1")).status).toBe("created");
		expect((await client.createSession("s1:t1")).status).toBe("resumed");
	});

	it("rebuilt 原样返回（BYOK 身份变更重建）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ sessionId: "s1:t1", provider: "byok-abc", model: "m", status: "rebuilt" }), {
					status: 200,
				})) as typeof fetch,
		});
		expect((await client.createSession("s1:t1")).status).toBe("rebuilt");
	});

	it("旧 runtime 响应缺 status 时按 created 容错（灰度期不抛）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ sessionId: "s1:t1", provider: "agnes", model: "m" }), {
					status: 201,
				})) as typeof fetch,
		});
		expect((await client.createSession("s1:t1")).status).toBe("created");
	});

	it("4xx/5xx 仍抛 PiRuntimeError（含 409）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "session exists: s1:t1" }), { status: 409 })) as typeof fetch,
		});
		await expect(client.createSession("s1:t1")).rejects.toThrow(/session exists/);
	});

	it("已删除 createSessionReplacingStale（负例锁：不再有「删了重建」路径）", () => {
		const client = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl: (async () => new Response()) as typeof fetch });
		expect((client as unknown as Record<string, unknown>).createSessionReplacingStale).toBeUndefined();
	});
});

describe("B8 pi-runtime client 杂项", () => {
	it("prompt 携带 forceSkills；listSkills 走 GET /skills", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				if ((init?.method ?? "GET") === "GET") {
					return new Response(
						JSON.stringify({ skills: [{ name: "x", description: "X skill" }] }),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({}), { status: 200 });
			}) as typeof fetch,
		});
		await client.prompt("s1", "hello", "main", { forceSkills: ["x"] });
		expect(calls).toHaveLength(1);
		const body = JSON.parse(String(calls[0].init.body));
		expect(body).toEqual({ text: "hello", lane: "main", forceSkills: ["x"] });

		const skills = await client.listSkills();
		expect(calls).toHaveLength(2);
		expect(calls[1].init.method).toBe("GET");
		expect(calls[1].url).toMatch(/\/skills$/);
		expect(skills).toEqual({ skills: [{ name: "x", description: "X skill" }] });
	});

	it("DELETE 不携带 content-type（空 body + json header 会 400）；POST 带", async () => {
		// 生产实测（2026-09-24）：Fastify 对「空 body + application/json」一律 400，
		// 导致 DELETE /sessions/:id 从未成功 → 会话泄漏 → 每轮 create 撞 409。
		const seen: Array<{ method: string; contentType?: string }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				const headers = (init?.headers ?? {}) as Record<string, string>;
				seen.push({ method: init?.method ?? "GET", contentType: headers["content-type"] });
				if ((init?.method ?? "") === "DELETE") return new Response(null, { status: 204 });
				return new Response(JSON.stringify({ sessionId: "s1", provider: "agnes", model: "m" }), {
					status: 201,
				});
			}) as typeof fetch,
		});
		await client.deleteSession("s1");
		await client.createSession("s2", { systemPrompt: "SYS" });
		expect(seen[0]).toEqual({ method: "DELETE", contentType: undefined });
		expect(seen[1]).toEqual({ method: "POST", contentType: "application/json" });
	});
});

describe("prompt 透传 turnContext（P0-①）", () => {
	it("body 带 turnContext；未传 forceSkills 时不发该字段", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ accepted: true }), { status: 202 });
			}) as typeof fetch,
		});
		await client.prompt("s1:t1", "你好", "main", {
			turnContext: { dynamicBlocks: ["CANVAS"], mentionedKeys: ["I1"] },
		});
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.turnContext.dynamicBlocks).toEqual(["CANVAS"]);
		expect(body.forceSkills).toBeUndefined();
	});

	it("未传 turnContext 时不发该字段（旧调用方兼容）", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ accepted: true }), { status: 202 });
			}) as typeof fetch,
		});
		await client.prompt("s1:t1", "你好");
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.turnContext).toBeUndefined();
		expect(body).toEqual({ text: "你好", lane: "main" });
	});

	it("202 视为成功；409 抛 PiRuntimeError（busy 可被上层识别）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () => new Response(JSON.stringify({ accepted: true }), { status: 202 })) as typeof fetch,
		});
		await expect(client.prompt("s1:t1", "你好")).resolves.toBeUndefined();

		const busy = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "session busy" }), { status: 409 })) as typeof fetch,
		});
		await expect(busy.prompt("s1:t1", "你好")).rejects.toThrow(/session busy/);
	});
});

describe("steer / followUp 队列客户端（2026-10-02 吃满 pi-agent 双模式）", () => {
	function harness(res: () => Response = () => new Response(JSON.stringify({ queued: true }), { status: 202 })) {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return res();
			}) as typeof fetch,
		});
		return { calls, client };
	}

	it("steer → /sessions/<key>/steer；followUp → /followup（路径不分叉）", async () => {
		const a = harness();
		await a.client.steer("s1:t1", "插话");
		const sa = JSON.parse(String(a.calls[0]!.init.body));
		expect(a.calls[0]!.url).toBe("http://x/sessions/s1%3At1/steer");
		expect(a.calls[0]!.init.method).toBe("POST");
		expect(sa).toEqual({ text: QUEUE_MARK.steer + "\n" + "插话", lane: "main" });

		const b = harness();
		await b.client.followUp("s1:t1", "尾随");
		expect(b.calls[0]!.url).toBe("http://x/sessions/s1%3At1/followup");
		const sb = JSON.parse(String(b.calls[0]!.init.body));
		expect(sb).toEqual({ text: QUEUE_MARK.followup + "\n" + "尾随", lane: "main" });
	});

	it("两条通道的事实标记必须不同（模型才知道这条是插进来的还是收尾接上的）", async () => {
		const a = harness();
		await a.client.steer("s1:t1", "插话");
		const sa = JSON.parse(String(a.calls[0]!.init.body)).text as string;
		const b = harness();
		await b.client.followUp("s1:t1", "尾随");
		const sb = JSON.parse(String(b.calls[0]!.init.body)).text as string;

		expect(sa.startsWith(QUEUE_MARK.steer)).toBe(true);
		expect(sb.startsWith(QUEUE_MARK.followup)).toBe(true);
		expect(sa).not.toBe(sb);
		// 用户原话必须完整保留在标记之后（标记是加在前面的，不是替换）
		expect(sa).toBe(`${QUEUE_MARK.steer}\n插话`);
		expect(sb).toBe(`${QUEUE_MARK.followup}\n尾随`);
		// 刻意是"标签"而不是长指令前缀：会话历史里不该出现大段提示词
		expect(QUEUE_MARK.steer.length).toBeLessThan(24);
	});

	it("自定义 lane 透传（vendor lane name，非硬编码 main）", async () => {
		const h = harness();
		await h.client.steer("s1:t1", "插话", "lane-b");
		expect(JSON.parse(String(h.calls[0]!.init.body)).lane).toBe("lane-b");
	});

	it("turnContext 仅在传入时携带（与 prompt 的透传口径一致）", async () => {
		const h = harness();
		await h.client.followUp("s1:t1", "尾随", "main", {
			turnContext: { focusNodeId: "n1", mentionedKeys: ["I1"] },
		});
		const body = JSON.parse(String(h.calls[0]!.init.body));
		expect(body.turnContext).toEqual({ focusNodeId: "n1", mentionedKeys: ["I1"] });

		const h2 = harness();
		await h2.client.followUp("s1:t1", "尾随");
		expect(JSON.parse(String(h2.calls[0]!.init.body)).turnContext).toBeUndefined();
	});

	it("202 {queued:true} → 返回 queued:true；缺字段仍视为成功（旧 runtime 容错）", async () => {
		const h = harness(() => new Response(JSON.stringify({ queued: true }), { status: 202 }));
		await expect(h.client.steer("s1:t1", "插话")).resolves.toEqual({
			queued: true,
			entryId: undefined,
		});

		const h2 = harness(() => new Response(JSON.stringify({ accepted: true }), { status: 202 }));
		await expect(h2.client.followUp("s1:t1", "尾随")).resolves.toEqual({
			queued: true,
			entryId: undefined,
		});
	});

	it("⭐ entryId 随入队回传（2026-10-20撤回键）：缺失时是 undefined 而非空串", async () => {
		const h = harness(() =>
			new Response(JSON.stringify({ queued: true, entryId: "pe-42" }), { status: 202 }),
		);
		await expect(h.client.steer("s1:t1", "插话")).resolves.toEqual({
			queued: true,
			entryId: "pe-42",
		});

		// 空串会被上层当成「有 key」而调撤回 ⇒ 必须原样透传 undefined
		const h2 = harness(() => new Response(JSON.stringify({ queued: true, entryId: "" }), { status: 202 }));
		expect((await h2.client.followUp("s1:t1", "尾随")).entryId).toBe("");
	});

	it("cancelQueued → POST /queue/cancel，outcome 原样透传不折成布尔", async () => {
		const h = harness(() => new Response(JSON.stringify({ outcome: "cancelled" }), { status: 200 }));
		await expect(h.client.cancelQueued("s1:t1", "pe-42")).resolves.toEqual({ outcome: "cancelled" });
		expect(h.calls[0]!.init.method).toBe("POST");
		expect(String(h.calls[0]!.url)).toContain("/queue/cancel");
		expect(JSON.parse(String(h.calls[0]!.init.body)).entryId).toBe("pe-42");

		// ⭐ 撤回失败时那一条消息**已在对话历史里**，折成布尔会让 UI 假装撤回成功
		const consumed = harness(() =>
			new Response(JSON.stringify({ outcome: "already_consumed" }), { status: 200 }),
		);
		await expect(consumed.client.cancelQueued("s1:t1", "pe-42")).resolves.toEqual({
			outcome: "already_consumed",
		});

		const missing = harness(() => new Response(JSON.stringify({ outcome: "not_found" }), { status: 200 }));
		await expect(missing.client.cancelQueued("s1:t1", "pe-42")).resolves.toEqual({
			outcome: "not_found",
		});
	});

	it("cancelQueued 遇到不认识的 outcome → 抛错，绝不静默当成功", async () => {
		const h = harness(() => new Response(JSON.stringify({ outcome: "whatever" }), { status: 200 }));
		await expect(h.client.cancelQueued("s1:t1", "pe-42")).rejects.toThrow(/unknown outcome/);
	});

	it(">=400 或 body.error → 抛 PiRuntimeError（带 status，上层可区分：steer 失败不该伪造成功）", async () => {
		const h = harness(() => new Response(JSON.stringify({ error: "queue rejected" }), { status: 500 }));
		const err = await h.client.steer("s1:t1", "插话").catch((e) => e);
		expect(err).toBeInstanceOf(PiRuntimeError);
		expect(err.message).toBe("queue rejected");
		expect((err as PiRuntimeError).status).toBe(500);

		const h2 = harness(() => new Response(JSON.stringify({ error: "bad lane" }), { status: 400 }));
		await expect(h2.client.followUp("s1:t1", "尾随")).rejects.toThrow(/bad lane/);
	});
});

describe("P0-③ streamEvents 断线重连", () => {
	const enc = new TextEncoder();
	/** 正常 SSE 响应：逐帧 enqueue 后正常关闭（clean end）。 */
	function sseResponse(frames: string[], status = 200): Response {
		return new Response(
			new ReadableStream({
				start(controller) {
					for (const f of frames) controller.enqueue(enc.encode(f));
					controller.close();
				},
			}),
			{ status },
		);
	}
	/** 中途断流的 SSE 响应：先发帧，10ms 后断流（模拟已投递帧随后网络中断；error 与 enqueue 同步时 undici 会丢弃缓冲帧）。 */
	function brokenStreamResponse(frames: string[]): Response {
		return new Response(
			new ReadableStream({
				start(controller) {
					for (const f of frames) controller.enqueue(enc.encode(f));
					setTimeout(() => controller.error(new TypeError("stream broken")), 10);
				},
			}),
			{ status: 200 },
		);
	}
	/** 对齐 pi-runtime /events 真实 wire format：NormalizedEvent = {type,lane,ts,seq,data}。 */
	const mkFrame = (id: number, type: string) =>
		`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({
			type,
			ts: 1,
			seq: id,
			data: { seq: id },
		})}\n\n`;

	// ── 缺口② B-3 分桶的信号源 ────────────────────────────────────────────────
	// arm 预挂等 SSE open 超时时，需要知道「超时是因为 runtime 明确 404（会话不可达
	// ⇒ 环境性）还是别的原因（⇒ 真异常）」。既有 `onError` 是**终止**信号：在
	// `retryOnMissing`（旁听流）下 404 会无限期重试 ⇒ onError 可能永远不触发，
	// 等它来判会等到天荒地老 ⇒ 必须有一个**每次失败立刻**上报的信号。
	it("B-3 ⭐：连接失败立即上报 onConnectError（404 带上 status；不等重连预算耗尽）", async () => {
		vi.useFakeTimers();
		try {
			let attempt = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					attempt++;
					if (attempt === 1) return new Response("not found", { status: 404 });
					return sseResponse([mkFrame(0, "agent_start")]);
				}) as typeof fetch,
			});
			const connectErrors: Array<{ status?: number; message: string }> = [];
			const cancel = client.streamEvents(
				"s1",
				() => {},
				() => {},
				{ retryOnMissing: true, onConnectError: (e) => connectErrors.push(e) },
			);
			await vi.advanceTimersByTimeAsync(0); // 首连 404
			// ⭐ 立刻可见（旧实现无此信号，只能等 120s 重连预算耗尽后的 onError）
			expect(connectErrors).toHaveLength(1);
			expect(connectErrors[0].status).toBe(404);
			expect(connectErrors[0].message).toContain("session not found");
			cancel();
		} finally {
			vi.useRealTimers();
		}
	});

	it("B-3 ⭐：非 HTTP 失败（网络错）上报 status=undefined（不臆造 status）", async () => {
		vi.useFakeTimers();
		try {
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					throw new TypeError("fetch failed");
				}) as typeof fetch,
			});
			const connectErrors: Array<{ status?: number; message: string }> = [];
			const cancel = client.streamEvents(
				"s1",
				() => {},
				() => {},
				{ retryOnMissing: true, onConnectError: (e) => connectErrors.push(e) },
			);
			await vi.advanceTimersByTimeAsync(0);
			expect(connectErrors.length).toBeGreaterThanOrEqual(1);
			expect(connectErrors[0].status).toBeUndefined();
			expect(connectErrors[0].message).toContain("fetch failed");
			cancel();
		} finally {
			vi.useRealTimers();
		}
	});

	it("断线后携带 lastEventId 重连，事件不丢不重", async () => {
		const calls: string[] = [];
		let attempt = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string) => {
				calls.push(url);
				attempt++;
				if (attempt === 1) return brokenStreamResponse([mkFrame(0, "agent_start")]);
				return sseResponse([mkFrame(1, "agent_end")]);
			}) as typeof fetch,
		});
		const seen: Array<{ seq?: number; type: string }> = [];
		const errors: unknown[] = [];
		const cancel = client.streamEvents(
			"s1",
			(e) => seen.push({ seq: e.seq, type: e.type }),
			(e) => errors.push(e),
		);
		await new Promise((r) => setTimeout(r, 400)); // 首次退避 250ms
		cancel();
		expect(seen.map((s) => s.type)).toEqual(["agent_start", "agent_end"]);
		expect(seen.map((s) => s.seq)).toEqual([0, 1]); // 顶层 seq（NormalizedEvent.seq）
		expect(errors).toHaveLength(0);
		expect(calls[1]).toMatch(/\/events\?lastEventId=0$/);
	});

	// ── 2026-11-03 Layer 3（蓝老虎复测）：订阅先于触发 ──────────────────────────
	// onOpen 是「订阅先于 notify」范式的锚点：连接建立（服务端已注册本订阅）后
	// 触发，调用方据此保证被触发的 run 的 agent_start 落在 from=now 窗口内。

	it("onOpen：连接建立即触发；404+retryOnMissing 重连成功后也触发", async () => {
		vi.useFakeTimers();
		try {
			let attempt = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					attempt++;
					if (attempt === 1) return new Response("not found", { status: 404 });
					return sseResponse([mkFrame(0, "agent_start")]);
				}) as typeof fetch,
			});
			const opened: number[] = [];
			const cancel = client.streamEvents(
				"s1",
				() => {},
				() => {},
				{ retryOnMissing: true, onOpen: () => opened.push(attempt) },
			);
			await vi.advanceTimersByTimeAsync(0); // 首连 404
			expect(opened).toEqual([]); // 未建立过连接，不触发
			await vi.advanceTimersByTimeAsync(260); // 退避 250ms 后重连成功
			expect(opened).toEqual([2]); // 第二次尝试（重连成功）触发一次
			await vi.advanceTimersByTimeAsync(100); // clean end 不再触发
			expect(opened).toEqual([2]);
			cancel();
		} finally {
			vi.useRealTimers();
		}
	});

	it("onOpen 回调抛错不破坏事件流（只 warn，不当作网络错误重试）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => sseResponse([mkFrame(0, "agent_start")])) as typeof fetch,
		});
		const seen: string[] = [];
		const errors: unknown[] = [];
		const cancel = client.streamEvents(
			"s1",
			(e) => seen.push(e.type),
			(e) => errors.push(e),
			{
				onOpen: () => {
					throw new Error("callback bug");
				},
			},
		);
		await new Promise((r) => setTimeout(r, 50));
		cancel();
		expect(seen).toEqual(["agent_start"]); // 事件照常投递
		expect(errors).toHaveLength(0);
	});

	it("404 终止不重连（会话已删除属预期终态）", async () => {
		let calls = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => {
				calls++;
				return new Response("not found", { status: 404 });
			}) as typeof fetch,
		});
		const errors: unknown[] = [];
		const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e));
		await new Promise((r) => setTimeout(r, 50));
		cancel();
		expect(calls).toBe(1);
		expect(errors).toHaveLength(1);
	});

	/**
	 * T1 客户端适配（2026-10-18 升级为快照 resync）：409 时先抓快照转 live，快照也不可得才**立即终止**，不���避重连。
	 *
	 * 背景（PR #156 留下的闭环）：服务端 `buffer` 溢出后 `shift()` 丢最旧事件，
	 * 客户端要的 `lastEventId` 若早于丢弃水位，重放必然残缺。服务端对此回
	 * `409 replay window expired`（而不是给一个断头的 200 流）。
	 *
	 * ⛔ **为什么必须特判，不能让它落进 `if (!res.ok)`**：
	 * 那条分支 `throw` 后进指数退避重连，而重连请求**仍带同一个 `lastEventId`**
	 * ⇒ 服务端**必然再次 409** ⇒ 空转到 `RECONNECT_BUDGET_MS`(120s) 耗尽。
	 * 即「重试一个必然失败的请求」——比直接失败更糟。
	 *
	 * 本例的断言要点：`calls === 1`（只请求一次，没进退避循环）+ `errors` 恰好 1 条。
	 */
	it("409 先试快照 resync；快照也不可得才立即终止（不进退避循环）", async () => {
		let calls = 0;
		const urls: string[] = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string) => {
				calls++;
				urls.push(String(url));
				return new Response(
					JSON.stringify({
						error: "replay window expired",
						reason: "requested events were evicted from the replay buffer",
						droppedFromSeq: 100,
						afterSeq: 0,
						recovery: "rebuild full timeline",
					}),
					{ status: 409, headers: { "content-type": "application/json" } },
				);
			}) as typeof fetch,
		});
		const errors: unknown[] = [];
		const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e));
		await new Promise((r) => setTimeout(r, 50));
		cancel();
		// ⭐ 核心断言：恰好两次请求（/events 409 → /snapshot 也 409 ⇒ 快照 resync 不可得才收口）
		expect(calls).toBe(2);
		expect(urls[0]).toContain("/events");
		expect(urls[1]).toContain("/snapshot");
		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(PiRuntimeError);
		expect((errors[0] as PiRuntimeError).status).toBe(409);
	});

	/**
	 * 回归锁（2026-10-18 快照 resync 升级后）：409 且快照也不可得时 **不重连**，
	 * 但**也不能把错误吞掉**——
	 * 必须以 `onError` 上报，让上层有机会走全量重建。
	 * （与 `body clean end` 的语义区别：那条是正常终态、不报错。）
	 */
	it("409 上报的 error 带 status=409（上层据此决定是否重建）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "replay window expired" }), {
					status: 409,
				})) as typeof fetch,
		});
		const errors: PiRuntimeError[] = [];
		const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e as PiRuntimeError));
		await new Promise((r) => setTimeout(r, 50));
		cancel();
		expect(errors).toHaveLength(1);
		expect(errors[0].status).toBe(409);
		expect(errors[0].message).toContain("replay window expired");
	});

	it("body clean end 直接返回，不重连、不触发 onError（turn 结束语义）", async () => {
		let calls = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => {
				calls++;
				return sseResponse([mkFrame(0, "agent_start"), mkFrame(1, "agent_end")]);
			}) as typeof fetch,
		});
		const seen: string[] = [];
		const errors: unknown[] = [];
		const cancel = client.streamEvents(
			"s1",
			(e) => seen.push(e.type),
			(e) => errors.push(e),
		);
		await new Promise((r) => setTimeout(r, 100));
		cancel();
		expect(seen).toEqual(["agent_start", "agent_end"]);
		expect(errors).toHaveLength(0);
		expect(calls).toBe(1);
	});

	it("onEvent 回调异常不重试（重连会重放已处理事件 → 状态重复累积），终止并上报", async () => {
		let calls = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => {
				calls++;
				return sseResponse([mkFrame(0, "agent_start"), mkFrame(1, "agent_end")]);
			}) as typeof fetch,
		});
		const errors: unknown[] = [];
		const cancel = client.streamEvents(
			"s1",
			() => {
				throw new Error("consumer bug");
			},
			(e) => errors.push(e),
		);
		await new Promise((r) => setTimeout(r, 100));
		cancel();
		expect(calls).toBe(1); // 不重连
		expect(errors).toHaveLength(1); // 异常上报
	});

	it("parseSseFrames 捕获 id 字段（增量重连 offset 的数据源）", async () => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode(mkFrame(5, "agent_start")));
				controller.close();
			},
		});
		const out: Array<{ id?: string }> = [];
		for await (const f of parseSseFrames(stream)) out.push(f as { id?: string });
		expect(out).toHaveLength(1);
		expect(out[0].id).toBe("5");
	});
});

describe("P0-③ 终审修复：重连预算按「连续失败窗口」计", () => {
	const enc = new TextEncoder();

	it("健康运行 130s 后断流仍重连（预算不从订阅起点计时）", async () => {
		vi.useFakeTimers();
		try {
			const calls: string[] = [];
			const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
			const enc2 = enc;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					calls.push("connect");
					return new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								controllers.push(controller);
								controller.enqueue(enc2.encode('id: 0\nevent: agent_start\ndata: {"type":"agent_start","ts":1,"seq":0}\n\n'));
								// 保持打开：模拟长任务期间连接一直健康
							},
						}),
						{ status: 200 },
					);
				}) as typeof fetch,
			});
			const errors: unknown[] = [];
			const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e));
			// 健康运行 130s（超过 120s 预算）
			await vi.advanceTimersByTimeAsync(130_000);
			expect(calls.length).toBe(1);
			// 断流 → 必须重连（修复前：deadline 已过 → 直接 504 终止）
			controllers[0]!.error(new TypeError("stream broken"));
			await vi.advanceTimersByTimeAsync(300); // 退避 250ms
			expect(calls.length).toBe(2);
			expect(errors).toHaveLength(0);
			cancel();
		} finally {
			vi.useRealTimers();
		}
	});

	it("持续网络失败 120s → 预算耗尽 onError(504) 终止（Review Focus 3）", async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					calls++;
					throw new TypeError("network down");
				}) as typeof fetch,
			});
			const errors: unknown[] = [];
			const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e));
			// 连续失败 120s+：退避 250ms→5s 封顶，有限次重试后 504
			await vi.advanceTimersByTimeAsync(130_000);
			expect(errors).toHaveLength(1);
			expect((errors[0] as { status?: number }).status).toBe(504);
			expect(calls).toBeGreaterThan(1);
			expect(calls).toBeLessThan(30); // 退避封顶保证有限次
			cancel();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("B-2 answer/getPending（ask_user 阻塞透传）", () => {
	it("answer POST /sessions/:id/answers，200 返回 {ok,deduped}", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ ok: true, deduped: false }), { status: 200 });
			}) as typeof fetch,
		});
		await expect(
			client.answer("s1:t9", { callId: "c1", answers: { choice: ["a"] }, answerId: "a1" }),
		).resolves.toEqual({ ok: true, deduped: false });
		expect(calls).toHaveLength(1);
		expect(calls[0]!.url).toContain(`/sessions/${encodeURIComponent("s1:t9")}/answers`);
		expect(calls[0]!.init.method).toBe("POST");
		const body = JSON.parse(String(calls[0]!.init.body));
		expect(body.callId).toBe("c1");
		expect(body.answers).toEqual({ choice: ["a"] });
		expect(body.answerId).toBe("a1");
	});

	it("answer 幂等响应（deduped:true）不抛错", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ ok: true, deduped: true }), { status: 200 })) as typeof fetch,
		});
		await expect(
			client.answer("s1", { callId: "c1", answers: { choice: ["a"] } }),
		).resolves.toEqual({ ok: true, deduped: true });
	});

	it("answer 非 2xx 抛 PiRuntimeError", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "boom" }), { status: 500 })) as typeof fetch,
		});
		await expect(client.answer("s1", { callId: "c1", answers: {} })).rejects.toThrow(/boom/);
	});

	it("getPending GET /sessions/:id/pending → {pending} | null", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				if (calls.length === 1) {
					return new Response(
						JSON.stringify({ pending: { callId: "c1", toolName: "ask_user" } }),
						{ status: 200 },
					);
				}
				return new Response(JSON.stringify({ pending: null }), { status: 200 });
			}) as typeof fetch,
		});
		await expect(client.getPending("s1:t9")).resolves.toEqual({
			callId: "c1",
			toolName: "ask_user",
		});
		expect(calls[0]!.url).toContain(`/sessions/${encodeURIComponent("s1:t9")}/pending`);
		expect(calls[0]!.init.method).toBe("GET");
		await expect(client.getPending("s1")).resolves.toBeNull();
	});

	it("getPending 非 2xx 按 null（降级路径，不抛错阻断对话）", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () =>
				new Response(JSON.stringify({ error: "boom" }), { status: 500 })) as typeof fetch,
		});
		await expect(client.getPending("s1")).resolves.toBeNull();
	});
});

describe("P0-A streamEvents live 订阅（跨轮重放修复）", () => {
	const enc = new TextEncoder();
	function sseResponse(frames: string[], status = 200): Response {
		return new Response(
			new ReadableStream({
				start(controller) {
					for (const f of frames) controller.enqueue(enc.encode(f));
					controller.close();
				},
			}),
			{ status },
		);
	}
	const mkFrame = (id: number, type: string) =>
		`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify({ type, ts: 1, seq: id, data: { seq: id } })}\n\n`;
	function urlsOf(framesFor: (attempt: number) => Response, count = 2): Promise<string[]> {
		return (async () => {
			const calls: string[] = [];
			let attempt = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async (url: string) => {
					calls.push(url);
					return framesFor(++attempt);
				}) as typeof fetch,
			});
			const cancel = client.streamEvents("s1", () => {}, () => {}, { live: true });
			await new Promise((r) => setTimeout(r, 400));
			cancel();
			return calls.slice(0, count);
		})();
	}

	it("live=true 首连带 ?from=now（只收未来事件，不重放上一轮缓冲）", async () => {
		const calls = await urlsOf(() => sseResponse([]), 1);
		expect(calls[0]).toBe("http://pi/sessions/s1/events?from=now");
	});

	it("live=true 断线重连改带 lastEventId，且不再叠加 from=now", async () => {
		// 必须用「断流」触发重连：clean close 会被视为 turn 结束而不重连（P0-③ 语义）
		const calls: string[] = [];
		let attempt = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string) => {
				calls.push(url);
				if (++attempt === 1) {
					return new Response(
						new ReadableStream({
							start(controller) {
								controller.enqueue(enc.encode(mkFrame(0, "agent_start")));
								setTimeout(() => controller.error(new TypeError("stream broken")), 10);
							},
						}),
						{ status: 200 },
					);
				}
				return sseResponse([mkFrame(1, "agent_end")]);
			}) as typeof fetch,
		});
		const cancel = client.streamEvents("s1", () => {}, () => {}, { live: true });
		await new Promise((r) => setTimeout(r, 400)); // 首次退避 250ms
		cancel();
		expect(calls[0]).toBe("http://pi/sessions/s1/events?from=now");
		expect(calls[1]).toBe("http://pi/sessions/s1/events?lastEventId=0");
	});

	it("live 缺省（旧调用方）首连不带 query，行为不变", async () => {
		const calls: string[] = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async (url: string) => {
				calls.push(url);
				return sseResponse([]);
			}) as typeof fetch,
		});
		const cancel = client.streamEvents("s1", () => {});
		await new Promise((r) => setTimeout(r, 80));
		cancel();
		expect(calls[0]).toBe("http://pi/sessions/s1/events");
	});
});

describe("T1 prompt 顶层 images 直通", () => {
	it("opts.images → body 顶层 images（不进 turnContext）", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ accepted: true }), { status: 202 });
			}) as typeof fetch,
		});
		await client.prompt("s1", "描述这张图", "main", {
			images: [{ name: "a.png", mimeType: "image/png", data: "QUJD" }],
		});
		const body = JSON.parse(String(calls[0].init.body));
		expect(body.images).toEqual([{ name: "a.png", mimeType: "image/png", data: "QUJD" }]);
		expect(body.turnContext).toBeUndefined();
	});

	it("不带 images 的旧调用 → body 无 images 键", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ accepted: true }), { status: 202 });
			}) as typeof fetch,
		});
		await client.prompt("s1", "你好");
		const body = JSON.parse(String(calls[0].init.body));
		expect(body.images).toBeUndefined();
	});
});

describe("2026-10-18 上游对齐：notifyGeneration / snapshot / 409 快照 resync", () => {
	it("notifyGeneration POST 结构化载荷并透传 delivered/reason", async () => {
		const calls: Array<{ url: string; init: RequestInit }> = [];
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async (url: string, init?: RequestInit) => {
				calls.push({ url, init: init as RequestInit });
				return new Response(JSON.stringify({ delivered: false, reason: "tool-wait-active" }), { status: 200 });
			}) as typeof fetch,
		});
		const out = await client.notifyGeneration("s1", { nodeId: "n1", status: "completed", kind: "视频" });
		expect(out).toEqual({ delivered: false, reason: "tool-wait-active" });
		expect(calls[0].url).toContain("/sessions/s1/notify-generation");
		const body = JSON.parse(String(calls[0].init.body));
		expect(body).toMatchObject({ nodeId: "n1", status: "completed", kind: "视频" });
	});

	it("notifyGeneration 非 2xx 抛 PiRuntimeError", async () => {
		const client = new PiRuntimeClient({
			baseUrl: "http://x",
			fetchImpl: (async () => new Response(JSON.stringify({ error: "nodeId is required" }), { status: 400 })) as typeof fetch,
		});
		await expect(client.notifyGeneration("s1", { nodeId: "", status: "completed" })).rejects.toThrow(/nodeId/);
	});

	it("snapshot GET /sessions/:id/snapshot；404 抛 PiRuntimeError(404)", async () => {
		const snap = { lane: "main", tipId: null, faulted: false, operation: null, queues: [], transcriptTail: [] };
		const ok = new Response(JSON.stringify(snap), { status: 200 });
		const client = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl: (async () => ok) as typeof fetch });
		await expect(client.snapshot("s1")).resolves.toMatchObject({ lane: "main" });

		const notFound = new Response(JSON.stringify({ error: "session not found" }), { status: 404 });
		const client2 = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl: (async () => notFound) as typeof fetch });
		await expect(client2.snapshot("s1")).rejects.toMatchObject({ status: 404 });
	});

	it("streamEvents 409 → 抓快照合成 snapshot 事件 → 强制 from=now 转 live（不再终止）", async () => {
		const calls: Array<string> = [];
		const enc = new TextEncoder();
		const snap = {
			lane: "main",
			tipId: "tip-1",
			faulted: false,
			operation: { id: "op1", kind: "run", status: "running", startedAt: 1, runningTools: [{ toolCallId: "t1", toolName: "run_video_generation" }] },
			queues: [],
			transcriptTail: [{ seq: 3, id: "e3", type: "message", role: "assistant", text: "生成中" }],
		};
		let eventsCall = 0;
		const fetchImpl = (async (url: string) => {
			calls.push(String(url));
			if (String(url).includes("/snapshot")) {
				return new Response(JSON.stringify(snap), { status: 200 });
			}
			eventsCall += 1;
			if (eventsCall === 1) {
				return new Response(JSON.stringify({ error: "replay window expired" }), { status: 409 });
			}
			// 第二次 /events（from=now）：推一条事件后保持流（由 cancel 收口）
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(
						enc.encode(`event: node_status\ndata: ${JSON.stringify({ type: "node_status", seq: 9, ts: 1, data: { nodeId: "n", status: "done" } })}\n\n`),
					);
				},
			});
			return new Response(body, { status: 200 });
		}) as typeof fetch;
		const client = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl });
		const seen: Array<{ type: string; data?: unknown }> = [];
		let err: unknown;
		const cancel = client.streamEvents(
			"s1",
			(e) => seen.push({ type: e.type, data: e.data }),
			(e) => {
				err = e;
			},
			{ live: true },
		);
		await new Promise((r) => setTimeout(r, 120));
		cancel();
		expect(err).toBeUndefined();
		// 事件序列：先 snapshot resync，随后 live 增量
		expect(seen[0]?.type).toBe("snapshot");
		expect((seen[0]!.data as { operation: { runningTools: unknown[] } }).operation.runningTools).toHaveLength(1);
		expect(seen.some((s) => s.type === "node_status")).toBe(true);
		// 第一次 /events 带 from=now（live 首连），第二次也是 from=now（forceLive，无 lastEventId）
		expect(calls.filter((u) => u.includes("/events")).every((u) => u.includes("from=now"))).toBe(true);
		expect(calls.some((u) => u.includes("/snapshot"))).toBe(true);
	});

	it("streamEvents 409 且快照也失败 → 维持原语义 onError(409) 立即终止", async () => {
		const fetchImpl = (async (url: string) => {
			return new Response(JSON.stringify({ error: "x" }), { status: 404 });
		}) as typeof fetch;
		const client = new PiRuntimeClient({ baseUrl: "http://x", fetchImpl });
		let err: unknown;
		const done = new Promise<void>((resolve) => {
			client.streamEvents("s1", () => {}, (e) => {
				err = e;
				resolve();
			});
		});
		await done;
		expect((err as { status?: number }).status).toBe(404);
	});
});

/**
 * ⭐⭐ 2026-10-24：`retryOnMissing` —— 404 的两种语义拆分。
 *
 * 根因（生产取证）：`GET /api/agent/runs/events` 实测 **47ms 断流**、15s 心跳从未发出。
 * pi-runtime 的 `GET /sessions/:key/events` 在 `manager.hasKey(key)` 为假时回 **404**，
 * 而 `hasKey` 查的是**内存 Map**（`session-manager.sessions`）：
 *   ① lane 只在**该 threadKey 上真的跑过一轮**时才创建；
 *   ② 未活跃 lane 被 sweeper 按 `sessionTtlMs`（默认 30 分钟）回收（只关内存、磁盘保留）。
 * ⇒ 「另一端还没在这个 thread 上发过消息」/「跑完超过 TTL」都会命中 404。
 *
 * 旧语义把 404 一律当「会话已删除」⇒ 立即 onError 终止 ⇒ 旁听流 47ms 断流。
 *
 * ⇒ `retryOnMissing`（**默认 false**，既有调用方语义不变）时：
 *   - 404 归入**退避重试**（等 lane 真的出现），**不消耗 120s 网络错误预算**；
 *   - 真删除的会话最多多等 120s 才放弃（旁听是只读旁路，延迟放弃无副作用）。
 */
describe("2026-10-24 streamEvents：404 = lane 未驻留（retryOnMissing）", () => {
	it("retryOnMissing 开启时 404 不终止：必须持续重试（等 lane 出现）", async () => {
		let calls = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => {
				calls++;
				return new Response("not found", { status: 404 });
			}) as typeof fetch,
		});
		const errors: unknown[] = [];
		const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e), { retryOnMissing: true });
		// 首次退避 250ms ⇒ 400ms 内至少应有 2 次探测
		await new Promise((r) => setTimeout(r, 700));
		cancel();
		expect(calls, "404 必须被重试（lane 可能稍后才被另一端创建）").toBeGreaterThanOrEqual(2);
		expect(errors, "404 不得触发 onError（那会让旁听流永久终止）").toHaveLength(0);
	});

	it("retryOnMissing 开启时 404 不消耗 120s 网络错误预算（否则旁听端永远接不上）", async () => {
		// 用 fake timers 推进「远超过 120s」：若 404 消耗预算 ⇒ 会 onError(504) 终止。
		vi.useFakeTimers();
		try {
			let calls = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					calls++;
					return new Response("not found", { status: 404 });
				}) as typeof fetch,
			});
			const errors: unknown[] = [];
			const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e), { retryOnMissing: true });
			// 推进 10 分钟（远超 120s 预算）
			await vi.advanceTimersByTimeAsync(600_000);
			cancel();
			expect(calls, "长时间 404 也必须持续探测").toBeGreaterThan(2);
			expect(errors, "404 不得因预算耗尽而终止（预算只针对真实网络错误）").toHaveLength(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("retryOnMissing 关闭（默认）时 404 仍是终态（既有调用方语义不变）", async () => {
		let calls = 0;
		const client = new PiRuntimeClient({
			baseUrl: "http://pi",
			fetchImpl: (async () => {
				calls++;
				return new Response("not found", { status: 404 });
			}) as typeof fetch,
		});
		const errors: PiRuntimeError[] = [];
		const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e as PiRuntimeError));
		await new Promise((r) => setTimeout(r, 50));
		cancel();
		expect(calls, "默认语义下 404 只请求一次").toBe(1);
		expect(errors).toHaveLength(1);
		expect(errors[0].status).toBe(404);
	});

	it("retryOnMissing 下 404 期间真实网络错误仍受 120s 预算约束（防真死循环）", async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const client = new PiRuntimeClient({
				baseUrl: "http://pi",
				fetchImpl: (async () => {
					calls++;
					// 交替：404（不消耗预算）与 500（消耗预算）
					return calls % 2 === 1
						? new Response("not found", { status: 404 })
						: new Response("boom", { status: 500 });
				}) as typeof fetch,
			});
			const errors: PiRuntimeError[] = [];
			const cancel = client.streamEvents("s1", () => {}, (e) => errors.push(e as PiRuntimeError), {
				retryOnMissing: true,
			});
			await vi.advanceTimersByTimeAsync(200_000);
			cancel();
			expect(errors.length, "真实网络错误耗尽 120s 预算后必须放弃（防无限重连打爆上游）").toBeGreaterThan(0);
			expect(errors[0]!.status).toBe(504);
		} finally {
			vi.useRealTimers();
		}
	});
});
