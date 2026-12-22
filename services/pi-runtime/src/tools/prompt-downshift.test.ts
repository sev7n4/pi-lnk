/**
 * P1 等量置换对账（spec 2026-12-23-prompt-single-truth-design.md §4.1 / 判据 ②③）。
 *
 * ## 为什么需要这个测试
 *
 * 「把规则文字下沉到工具定义」这件事，**天然容易做成半吊子**：
 * 只改 registry 不改工具（或反之）⇒ 文字凭空消失 ⇒ 模型少了一条纪律 ⇒
 * 行为静默退化，而**没有任何报错**。
 *
 * 本仓已有先例（`session-manager.tool-guidelines.test.ts` 的 B-3 对账），
 * 本文件把同一纪律扩到 P1 的全部迁移条目。
 *
 * ## 判据落点纪律
 *
 * ⭐ 判据打在**两侧的真实产物**上：
 * - 工具侧 = 真实工具工厂产出的 `promptGuidelines`（不是手抄常量）。
 * - registry 侧 = **真实磁盘规则文件**经生产 loader 装配出的静态段（不是手抄常量）。
 *
 * ⛔ 若两侧都用「手抄常量」做对照 ⇒ 常量本身漂移时测试仍绿 ⇒ **假绿**。
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createArrangeNodesTools } from "./arrange-nodes.js";
import { createCanvasWriteTools } from "./canvas-write.js";
import { buildWebTools } from "./web.js";
import { createGenerationTools } from "./generation.js";
import { createUiCommandTools } from "./ui-command.js";
import type { LnkpiTool } from "./types.js";

const SELF_DIR = dirname(fileURLToPath(import.meta.url));
const REGISTRY_DIR = join(SELF_DIR, "../../../../prompt-registry/rules");

/** 延迟集工具名（从 ALWAYS_ON 的补集推导，与 tiering.ts 同源）。 */
const DEFERRED_NAMES = [
	"clone_voice",
	"design_voice",
	"transcribe",
	"list_voices",
	"undo",
	"redo",
	"apply_asset_to_node",
	"delete_nodes",
	"duplicate_node",
	"grid_slice_image",
	"open_image_editor",
	"save_node_to_asset_library",
	"upload_media_to_canvas",
];

/**
 * P1 迁移清单：registry 规则 id → 迁入的工具名 → 迁走的原文片段（逐字）。
 *
 * ⚠️ 「迁走的原文片段」取自**迁移前**的规则正文（可 git diff 回溯）。
 * 判据 = 该片段**必须**出现在对应工具的 guidelines 里，且**不得**再出现在 registry 侧。
 */
interface Migration {
	rule: string;
	tool: string;
	text: string;
}

const MIGRATIONS: Migration[] = [
	{
		rule: "canvas_daily_ops",
		tool: "arrange_nodes",
		text: "整理/排版/铺开节点用 arrange_nodes（grid 无序 / along_edges 有向）；对齐/居中用 align（六向），等距用 distribute（轴向，≥3 个）；勿自算坐标；它只重排不改内容。",
	},
	{
		rule: "canvas_daily_ops",
		tool: "create_nodes_batch",
		text: "多节点用 create_nodes_batch。",
	},
	{
		rule: "canvas_daily_ops",
		tool: "attach_refs",
		text: "引用已有媒体节点用 attach_refs。",
	},
	{
		rule: "canvas_daily_ops",
		tool: "web_search",
		text: "查外部资料用 web_search / web_fetch（须给来源）。",
	},
	{
		rule: "canvas_daily_ops",
		tool: "focus_nodes",
		text: "排完节点用 focus_nodes 带入视口。",
	},
	{
		rule: "gen_tool_policy",
		tool: "cancel_generation",
		text: "用户要取消：调用 cancel_generation（优先 generation_record_id，否则 node_id 取画布摘要），如实转述；仅 generating 可取消，其余如实说明。",
	},
	{
		rule: "gen_tool_policy",
		tool: "run_audio_generation",
		text: "run_audio_generation 按 kind 分三类：voice 配音朗读、design 多角色台词+音效、music 配乐/BGM；选错分类或无该分类模型时如实说明，禁冒充。",
	},
];

/** 真实工具集合（registry 侧取真实磁盘文件，工具侧取真实工厂产物）。 */
function collectTools(): LnkpiTool[] {
	const client = {} as never;
	return [
		...createArrangeNodesTools(),
		...createCanvasWriteTools(client),
		...buildWebTools(),
		...createGenerationTools(client),
		...createUiCommandTools(),
	];
}

function guidelineText(toolName: string): string {
	const t = collectTools().find((x) => x.name === toolName);
	assert.ok(t, `工具 ${toolName} 未在真实工具集中找到`);
	return (t.promptGuidelines ?? []).join("\n");
}

function ruleBody(ruleId: string): string {
	const raw = readFileSync(join(REGISTRY_DIR, `${ruleId}.md`), "utf8");
	// frontmatter 之后是 body（L5 约定：body 后最多一个换行）。
	const parts = raw.split("---");
	return parts.length >= 3 ? parts.slice(2).join("---") : raw;
}

describe("P1 · 提示词预算回收：等量置换对账", () => {
	it("迁走的每条原文都逐字出现在对应工具的引导里（工具侧 = 真实工厂产物）", () => {
		for (const m of MIGRATIONS) {
			const g = guidelineText(m.tool);
			assert.ok(
				g.includes(m.text),
				`${m.tool} 的工具级引导缺少迁走的原文：「${m.text}」\n` +
					`  ⇒ 规则与工具定义不同步 ⇒ 该条纪律凭空消失（行为静默退化且无报错）。`,
			);
		}
	});

	it("迁走的原文不再出现在 registry 侧（避免双份 ⇒ 预算没回收）", () => {
		for (const m of MIGRATIONS) {
			const body = ruleBody(m.rule);
			assert.equal(
				body.includes(m.text),
				false,
				`${m.rule} 仍含已迁走的原文「${m.text}」⇒ 双份 ⇒ L6 预算未回收（且模型会看到两遍）`,
			);
		}
	});

	it("registry 侧仍有**其它**纪律留存（下沉不得整条搬空）", () => {
		// canvas_daily_ops 仍须保留 tool_search 触发纪律（规则 20/22）——
		// 它们是**跨工具**纪律（tool_search 本身是元工具），不属任何单一工具 ⇒ 不下沉。
		const body = ruleBody("canvas_daily_ops");
		assert.ok(body.includes("tool_search"), "canvas_daily_ops 丢失了 tool_search 触发纪律");
		// gen_tool_policy 仍须保留「仅对已 propose_generation 的节点调用」纪律（跨工具生成门）。
		const gen = ruleBody("gen_tool_policy");
		assert.ok(gen.includes("pending_confirm"), "gen_tool_policy 丢失了生成确认门纪律");
	});

	it("迁入的引导只提到**常驻集**工具（延迟集工具名不得进 prompt）", () => {
		// ⭐ 本判据与 scripts/verify-tool-tiering.ts 的 A2b 同源，但落在**运行时真实工具集**上
		// （脚本侧是源码扫描，判据面不同 ⇒ 互为交叉验证）。
		// ⛔ 关键：**迁入的引导文本本身**不得提到延迟集工具的名字
		// （否则该名字经渲染进 prompt，而其 schema 不下发 ⇒ 看得见调不到）。
		for (const m of MIGRATIONS) {
			const g = guidelineText(m.tool);
			for (const n of DEFERRED_NAMES) {
				assert.equal(
					new RegExp(`\\b${n}\\b`).test(g),
					false,
					`${m.tool} 的引导点名了延迟集工具 \`${n}\` ⇒ 该名字会进 prompt 而 schema 不下发`,
				);
			}
		}
	});
});
