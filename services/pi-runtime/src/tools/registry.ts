/** 注册工厂：按批次组合工具集。后续批次（B-3+）在此追加，不改调用方。 */
import type { NestClient } from "./nest-client.js";
import type { LnkpiTool } from "./types.js";
import type { PendingToolRegistry } from "../pending-registry.js";
import { createCanvasReadTools } from "./canvas-read.js";
import { createCanvasWriteTools } from "./canvas-write.js";
import { createUiCommandTools } from "./ui-command.js";
import { createAskUserTools } from "./ask-user.js";
import { createArrangeNodesTools } from "./arrange-nodes.js";
import { createCanvasGroupTools } from "./canvas-group.js";
import { createGenerationTools } from "./generation.js";
import { createAudioPostTools } from "./audio-post.js";
import { createVideoTimelineTools } from "./video-timeline.js";
import { buildWebTools } from "./web.js";
import { buildWebContentTools } from "./web-content.js";
import { buildDeleteNodesTools } from "./delete-nodes.js";
import { buildReadDocumentTools } from "./read-document.js";
import { buildMemoryTools } from "./memory.js";
import { buildCharacterCardTools } from "./character-card.js";
import { buildRemoveEdgesTools } from "./remove-edges.js";
import { createRenderCanvasViewTools } from "./render-canvas-view.js";
import { createViewCanvasMediaTools } from "./view-canvas-media.js";
import { createReadMediaTools } from "./read-media.js";
import { buildValidateCanvasLayoutTools as createValidateCanvasLayoutTools } from "./validate-canvas-layout.js";

/** P0 批次：web_search/web_fetch（感知层）。TAVILY_API_KEY 未配置时由 config.ts 条件装配。 */
export { buildWebTools };

/** 2027-01-01：fetch_web_content / web_trending（网页内容抓取 + 热度发现）。 */
export { buildWebContentTools };

/** S4 批次：remove_edges（tier=write_light，复用 Nest remove-edges，id 来自 get_canvas_layout）。 */
export { buildRemoveEdgesTools };

/** P0 批次：delete_nodes（tier=destructive，复用 Nest remove-nodes）。 */
export { buildDeleteNodesTools };

/** P1 批次：read_document（tier=read，读 toolContext.attachments，零 Nest 改动）。 */
export { buildReadDocumentTools };

/** P1 批次：save_memory / recall_memory（跨会话记忆，走 Nest internal 端点）。 */
export { buildMemoryTools };

/** 角色卡 P0 批次：六个延迟 CRUD 工具（走 Nest internal 端点）。 */
export { buildCharacterCardTools };

export function buildCanvasReadTools(client: NestClient): LnkpiTool[] {
	return createCanvasReadTools(client);
}

/**
 * B-2 批次：写工具 + connect_nodes（自 B-6 提前）。
 * introduce_nodes_to_agent 属老链路 DEFERRED，默认不暴露（includeDeferred 显式开启）。
 * registry 可选注入（2026-09-30-ask-user-blocking B-2）：注入且开关开 → propose_generation 阻塞分支。
 * hooks.onProposeOutcome（P2）：propose 结算回调，config.ts 接线到 metrics（工具层不持 Metrics）。
 * hooks.onSidebarRefBind / onProposeMissingRefs / onNestZodReject（RB-D9，#407）：侧栏参考图绑定
 * 链路 outcome 观察者，config.ts 接线到 metrics 三方法（透传到 createCanvasWriteTools）。
 */
export function buildCanvasWriteTools(
	client: NestClient,
	registry?: PendingToolRegistry,
	hooks?: {
		onProposeOutcome?: (reason: string, confirmed: boolean) => void;
		onSidebarRefBind?: (outcome: "ok" | "invalid_params" | "upstream_error" | "short_circuit") => void;
		onProposeMissingRefs?: () => void;
		onNestZodReject?: (endpoint: string) => void;
	},
): LnkpiTool[] {
	// P1-B job 化：onNodeStatus/onRegisterGenerationWait/genTerminalWaitMs 随等待臂退役
	return createCanvasWriteTools(client, { registry, ...hooks });
}

/** UI_COMMAND 批次：5 个本地 UI 命令工具（不依赖 NestClient）。
 *  2026-10-04：去掉 `metrics` 形参——工具计数已由事件层统一结算（spec §3.2）。 */
export function buildUiCommandTools(): LnkpiTool[] {
	return createUiCommandTools();
}

/** ask_user 批次：向用户提问/选项卡工具（spec docs/superpowers/specs/2026-09-28-ask-user-tool-design.md，D1-D5 已拍板）。
 * registry 可选注入（2026-09-30-ask-user-blocking B-1）：注入且开关开 → 阻塞分支。
 * 2026-10-04：去掉 `metrics` 形参（计数移交事件层，见 spec §3.2）。 */
export function buildAskUserTools(registry?: PendingToolRegistry): LnkpiTool[] {
	return createAskUserTools(registry);
}

/** arrange_nodes 批次：自动排列节点工具（spec docs/superpowers/specs/2026-09-28-arrange-nodes-tool-design.md，D1-D5 已拍板）。
 * client 可选注入（2026-10-02 L2）：有则 execute 内只读校验 node_ids/edges 并富化工具结果。
 * 与 buildCanvasReadTools 同款 NestClient 实例，纯读不写。
 * 2026-10-04：去掉 `metrics` 形参——L3 by-mode 计数移交事件层，动态
 * `arrange_nodes_<mode>` label 正是 spec §3.2 要消除的基数风险。 */
export function buildArrangeNodesTools(client?: NestClient): LnkpiTool[] {
	return createArrangeNodesTools(client);
}

/**
 * 分组工具组（2026-10-21）：group_nodes / ungroup_group / set_group_color。
 *
 * ⛔ 三个都是 tier=ui_command，**走 canvas_command 前端执行**，不复用服务端已存在的
 * `/agent/internal/group-nodes` 等端点 —— `saveCanvas()` 是整份替换语义且服务端
 * 建组不发 SSE，前端内存里永远不会出现该 group 节点 ⇒ 用户下一次编辑就会把
 * Agent 建的组整份抹掉。详见 canvas-group.ts 文件头的完整推导。
 *
 * client 可选注入（L2 只读校验）：有则 execute 内先 get_canvas_layout 校验
 * node_ids / group_id 真实存在，把 missing / 拒绝理由写回结果让模型能自我纠错。
 * 与 buildArrangeNodesTools 同款实例，纯读不写。
 */
export function buildCanvasGroupTools(client?: NestClient): LnkpiTool[] {
	return createCanvasGroupTools(client);
}

/**
 * B-5/B-3 批次：5 个 run_* 生成工具（tier=gen）+ cancel_generation（tier=lifecycle）。
 * HITL 由 before_tool Gate 强制（generation-gate.ts），工具本身不含门禁逻辑。
 */
export function buildGenerationTools(client: NestClient): LnkpiTool[] {
	// P1-B job 化：deps 收缩（等待登记/node_status 广播退役，§4.1）
	return createGenerationTools(client);
}

/** Seed-Audio 1.5 资产变换两工具（2026-12-31 P1）：分轨 / 翻配（tier=gen，受确认门约束）。 */
export function buildAudioPostTools(client: NestClient): LnkpiTool[] {
	return createAudioPostTools(client);
}

/** 视频时间线三工具（2026-11-25）：create/edit 写草稿，render 受确认门约束。 */
export function buildVideoTimelineTools(client: NestClient): LnkpiTool[] {
	return createVideoTimelineTools(client);
}

/**
 * present 批次：render_canvas_view（tier=present，spec 2026-10-03 §5.1）。
 * 纯只读：只走 client.post /agent/internal/get-canvas-layout（Nest 转发层只有 post 方法，
 * 只读端点同样是 POST 语义），不 POST 任何写端点。
 */
export function buildRenderCanvasViewTools(client: NestClient): LnkpiTool[] {
	return createRenderCanvasViewTools({
		fetchLayout: async (sessionId) => client.post("/agent/internal/get-canvas-layout", { sessionId }),
	});
}

/** P0 感知闭环（spec 2026-10-14-view-canvas-media-design.md）：view_canvas_media
 *  （tier=read，按需读画布/侧栏图片像素，复用 image-refine fetcher，零 Nest 改动）。 */
export function buildViewCanvasMediaTools(client: NestClient): LnkpiTool[] {
	return createViewCanvasMediaTools(client);
}

/** VISP S-7 恢复路径（spec 2026-11-05-agent-canvas-visual-perception-design.md）：
 *  read_media（tier=read，直注失败/事后回看时经 Nest 唯一取图点回流像素）。 */
export function buildReadMediaTools(client: NestClient): LnkpiTool[] {
	return createReadMediaTools(client);
}

/** VISP Phase 2 Path C（同 spec §2.1 S-4）：validate_canvas_layout
 *  （tier=present，确定性布局校验；校验逻辑 = shared validateCanvasLayout 的镜像，
 *  parity 由 contract-mirror 测试锁；数据面只读 get-canvas-layout）。 */
export function buildValidateCanvasLayoutTools(client: NestClient): LnkpiTool[] {
	return createValidateCanvasLayoutTools(client);
}
