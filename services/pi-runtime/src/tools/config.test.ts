import { test } from "node:test";
import assert from "node:assert/strict";
import { Metrics } from "../metrics.js";
import { resolveTools } from "./config.js";

test("env 缺失 → 纯文本模式只剩 todo_write（C1：todo 不依赖 Nest client，spec 2026-10-09-task-tool-design.md §3.1）", () => {
	const prev = { b: process.env.NEST_BASE_URL, t: process.env.NEST_SERVICE_TOKEN };
	delete process.env.NEST_BASE_URL;
	delete process.env.NEST_SERVICE_TOKEN;
	try {
		const tools = resolveTools(new Metrics());
		assert.equal(tools.length, 1);
		assert.ok(tools[0].name === "todo_write");
	} finally {
		if (prev.b !== undefined) process.env.NEST_BASE_URL = prev.b;
		if (prev.t !== undefined) process.env.NEST_SERVICE_TOKEN = prev.t;
	}
});

test("env 齐全（TAVILY 缺省）→ 65（2027-01-01 fetch_web_content/web_trending +2）", () => {
	process.env.NEST_BASE_URL = "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN = "tok";
	delete process.env.TAVILY_API_KEY;
	try {
		const tools = resolveTools(new Metrics());
		assert.equal(tools.length, 65);
		// 2027-01-01：网页内容抓取 / 热度发现无条件注册（不受 TAVILY 开关影响，常驻）
		assert.ok(tools.some((t) => t.name === "fetch_web_content" && t.tier === "write_light"));
		assert.ok(tools.some((t) => t.name === "web_trending" && t.tier === "read"));
		assert.ok(tools.some((t) => t.name === "set_video_prompt_preset" && t.tier === "write_light"));
		// 根治 P0/D2（2026-12-01）：权威 label 清单 discovery 工具必须与 set 同批常驻，
		// 否则 label 无处可查（生产取证：模型连猜 7 次全被拒）。
		assert.ok(tools.some((t) => t.name === "list_video_prompt_presets" && t.tier === "read"));
		// 2026-11-26 video-timeline：三工具必须常驻可达（tool_search 生产触发率为 0，延迟集等于不可达；verify-tool-tiering A1）。
		assert.ok(tools.some((t) => t.name === "video_timeline_create" && t.tier === "write_light"));
		assert.ok(tools.some((t) => t.name === "video_timeline_edit" && t.tier === "write_light"));
		assert.ok(tools.some((t) => t.name === "video_timeline_render" && t.tier === "gen"));
		assert.ok(tools.some((t) => t.name === "video_frame_capture" && t.tier === "write_light"));
		// P0 感知闭环（2026-10-14）：view_canvas_media 无条件注册（tier=read，常驻）
		assert.ok(tools.some((t) => t.name === "view_canvas_media" && t.tier === "read"));
		// VISP S-7（2026-11-05）：read_media 无条件注册（tier=read，常驻；R-V9 只读用户附件）
		assert.ok(tools.some((t) => t.name === "read_media" && t.tier === "read"));
		// VISP Phase 2 Path C（2026-11-06）：validate_canvas_layout 无条件注册（tier=present，常驻）
		assert.ok(tools.some((t) => t.name === "validate_canvas_layout" && t.tier === "present"));
		assert.ok(tools.some((t) => t.name === "todo_write" && t.tier === "write_light"));
		assert.ok(tools.some((t) => t.name === "upsert_media_node"));
		assert.ok(tools.some((t) => t.name === "connect_nodes"));
		assert.ok(tools.some((t) => t.name === "set_node_text"));
		assert.ok(tools.some((t) => t.name === "focus_node" && t.tier === "ui_command"));
		assert.ok(tools.some((t) => t.name === "ask_user" && t.tier === "ui_command"));
		assert.ok(tools.some((t) => t.name === "arrange_nodes" && t.tier === "ui_command"));
		// 分组工具组（2026-10-21）：三个都是 ui_command，走 canvas_command 前端执行。
		// ⛔ 不能改走 Nest 端点——saveCanvas 是整份覆盖语义，会把 Agent 建的组静默抹掉。
		for (const n of ["group_nodes", "ungroup_group", "set_group_color"]) {
			assert.ok(tools.some((t) => t.name === n && t.tier === "ui_command"), `${n} 必须注册为 ui_command`);
		}
		// 有意不支持（2026-09-28 拍板，spec D4）：老链路 DEFERRED 工具不暴露，此断言为回归锁
		assert.ok(!tools.some((t) => t.name === "introduce_nodes_to_agent"));
		assert.ok(tools.some((t) => t.name === "delete_nodes" && t.tier === "destructive"));
		// P1（spec 2026-09-29）：read_document + memory 两工具无条件注册
		assert.ok(tools.some((t) => t.name === "read_document" && t.tier === "read"));
		assert.ok(tools.some((t) => t.name === "save_memory" && t.tier === "write_light"));
		assert.ok(tools.some((t) => t.name === "recall_memory" && t.tier === "read"));
		// Phase3 F（spec 2026-10-08-pilnk-memory-product-adoption-scope.md §5 F）：delete_memory 注册
		assert.ok(tools.some((t) => t.name === "delete_memory" && t.tier === "destructive"));
		// spec S3（2026-09-29）：list_model_options 无条件注册（模型 ref 合法来源）
		assert.ok(tools.some((t) => t.name === "list_model_options" && t.tier === "read"));
		// 2026-10-03 生成参数预填：两个新工具无条件注册（场景清单是 guide_scene_id 的唯一来源）
		assert.ok(tools.some((t) => t.name === "list_generation_scenes" && t.tier === "read"));
		assert.ok(tools.some((t) => t.name === "set_node_generation_params" && t.tier === "write_light"));
		// spec S2（2026-09-29）：update_node 无条件注册（标题 + 芯片，白名单 fail-closed）
		assert.ok(tools.some((t) => t.name === "update_node" && t.tier === "write_light"));
		// spec S4（2026-09-29）：remove_edges 无条件注册（id 来自 get_canvas_layout）
		assert.ok(tools.some((t) => t.name === "remove_edges" && t.tier === "write_light"));
		// 角色卡 P0：六个延迟 CRUD 工具无条件注册（全进延迟集，verify-tool-tiering 守 A1）
		for (const n of [
			"character_card_list", "character_card_get", "character_card_create",
			"character_card_update", "character_card_delete", "character_card_bind",
		]) {
			assert.ok(tools.some((t) => t.name === n), `${n} 必须注册`);
		}
	} finally {
		delete process.env.NEST_BASE_URL;
		delete process.env.NEST_SERVICE_TOKEN;
	}
});

test("B-5：gen/lifecycle 工具已注册（31 总数）", () => {
	process.env.NEST_BASE_URL = "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN = "tok";
	try {
		const names = resolveTools(new Metrics()).map((t) => t.name);
		for (const n of [
			"run_image_generation",
			"run_video_generation",
			"run_text_generation",
			"run_audio_generation",
			"cancel_generation",
		]) {
			assert.ok(names.includes(n), `missing ${n}`);
		}
	} finally {
		delete process.env.NEST_BASE_URL;
		delete process.env.NEST_SERVICE_TOKEN;
	}
});

test("M-3：grid-slice-image 超时覆盖 120s（老链路第 4 档）", async () => {
	const { TOOL_TIMEOUT_OVERRIDES } = await import("./config.js");
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/grid-slice-image"], 120_000);
});

test("B-5：gen 工具超时档位对齐老链路（image/text 210s、audio 330s、video 690s）", async () => {
	const { TOOL_TIMEOUT_OVERRIDES } = await import("./config.js");
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/run-image-generation"], 210_000);
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/wait-image-generation"], 210_000);
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/run-text-generation"], 210_000);
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/run-audio-generation"], 330_000);
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/run-video-generation"], 690_000);
	assert.equal(TOOL_TIMEOUT_OVERRIDES["/agent/internal/wait-video-generation"], 690_000);
});

test("P0：TAVILY_API_KEY 齐全 → 67 个工具（web_search/web_fetch 注册；fetch_web_content/web_trending +2）", () => {
	process.env.NEST_BASE_URL = "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN = "tok";
	process.env.TAVILY_API_KEY = "test-key";
	try {
		const tools = resolveTools(new Metrics());
		assert.equal(tools.length, 67);
		assert.ok(tools.some((t) => t.name === "web_search" && t.tier === "read"));
		assert.ok(tools.some((t) => t.name === "web_fetch" && t.tier === "read"));
	} finally {
		delete process.env.NEST_BASE_URL;
		delete process.env.NEST_SERVICE_TOKEN;
		delete process.env.TAVILY_API_KEY;
	}
});

test("P0：TAVILY_API_KEY=REPLACE_ME 占位 → 视同未配置（65 个）", () => {
	process.env.NEST_BASE_URL = "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN = "tok";
	process.env.TAVILY_API_KEY = "REPLACE_ME";
	try {
		const tools = resolveTools(new Metrics());
		assert.equal(tools.length, 65);
		assert.ok(!tools.some((t) => t.name === "web_search"));
	} finally {
		delete process.env.NEST_BASE_URL;
		delete process.env.NEST_SERVICE_TOKEN;
		delete process.env.TAVILY_API_KEY;
	}
});

test("P0：ToolTier 枚举无 workflow_io/export（死 tier 已清理，spec D5）", async () => {
	const fs = await import("node:fs");
	const src = fs.readFileSync(new URL("./types.ts", import.meta.url), "utf8");
	assert.ok(!src.includes('"workflow_io"'), "workflow_io tier must be removed");
	assert.ok(!src.includes('"export"'), "export tier must be removed");
});

test("2026-10-03：render_canvas_view 必须在 config.ts 装配（registry 只导出未挂载 = 整功能死代码）", () => {
	process.env.NEST_BASE_URL = "http://127.0.0.1:1";
	process.env.NEST_SERVICE_TOKEN = "tok";
	try {
		const tools = resolveTools(new Metrics());
		// tier 一并断言：present tier 若被改回 read/write，装配位置就错了（spec §5.1 固定 present）
		const t = tools.find((x) => x.name === "render_canvas_view");
		assert.ok(t, "render_canvas_view 未注册——config.ts 的 tools 数组缺 ...buildRenderCanvasViewTools(client)");
		assert.equal(t.tier, "present");
	} finally {
		delete process.env.NEST_BASE_URL;
		delete process.env.NEST_SERVICE_TOKEN;
	}
});
