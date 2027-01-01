/** 工具装配与降级守卫：NEST env 齐全才启用工具，否则保持纯文本模式。 */
import { mkdirSync } from "node:fs";
import { isAbsolute } from "node:path";
import { NestClient, loadNestConfig } from "./nest-client.js";
import { createCheckContinuityTools } from "./check-continuity.js";
import { buildCanvasReadTools, buildCanvasWriteTools, buildUiCommandTools, buildAskUserTools, buildArrangeNodesTools, buildCanvasGroupTools, buildGenerationTools, buildAudioPostTools, buildVideoTimelineTools, buildWebTools, buildWebContentTools, buildDeleteNodesTools, buildReadDocumentTools, buildMemoryTools, buildCharacterCardTools, buildRemoveEdgesTools, buildRenderCanvasViewTools, buildViewCanvasMediaTools, buildReadMediaTools, buildValidateCanvasLayoutTools } from "./registry.js";
import type { LnkpiTool } from "./types.js";
import { buildTodoTools, isTodoToolEnabled } from "./todo.js";
import { createNestAssetContractOracle, createNestCanvasOracle, createNestGenerationOracle } from "./acceptance.js";
import { createProposePlanTool } from "./propose-plan.js";
import { createSpawnSubagentTool, createCollectSubagentTool } from "./spawn-subagent.js";
import { createVoiceStudioMcpTools } from "./voicestudio-mcp.js";
import { planGateEnabled } from "../runtime-config.js";
import type { Metrics } from "../metrics.js";
import type { PendingToolRegistry } from "../pending-registry.js";
import type { SubagentCoordinator } from "../gate/subagent.js";
import { McpClient, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { parseConnectorManifest, type ConnectorManifestRuntime } from "../connectors/manifest.js";
import { McpConnectorManager } from "../connectors/manager.js";
import { createConnectorTools } from "../connectors/adapter.js";
import { createConnectorAudit } from "../connectors/audit.js";
import { ConnectorGrantCache, bindConnectorGrants } from "../connectors/enabled.js";
import { ConnectorScopeManifests } from "../connectors/scopes.js";

let warned = false;

/** 超时覆盖表（对齐老链路档位）：10s 默认 / 120s grid / 210s image 系 / 330s audio / 690s video 系（B-5）。 */
export const TOOL_TIMEOUT_OVERRIDES: Record<string, number> = {
	"/agent/internal/grid-slice-image": 120_000,
	// 网页内容抓取（规格 2027-01-01 §8.7）：媒体下载/转存 ≤300s；热度发现 20s。
	"/agent/internal/fetch-web-content": 300_000,
	"/agent/internal/web-trending": 20_000,
	"/agent/internal/run-image-generation": 210_000,
	"/agent/internal/wait-image-generation": 210_000,
	"/agent/internal/run-text-generation": 210_000,
	// 被删历史（2026-10-17 prompt 节点下线）："/agent/internal/run-prompt-generation": 210_000 曾在此。
	// music 实测约 70s、官方 1–3 分钟；同步链路最坏情况（voice 1000 字切分多段串联）也需余量 ⇒ 330s。
	// 与 video 的 690s 同族（都是端点内阻塞，pi 侧无 wait_* 工具）。
	"/agent/internal/run-audio-generation": 330_000,
	"/agent/internal/run-video-generation": 690_000,
	"/agent/internal/wait-video-generation": 690_000,
};

export function resolveTools(metrics: Metrics): LnkpiTool[] {
	return resolveToolsWithClient(metrics).tools;
}

/** B-5：连同 client 一并返回——HITL Gate（checkGenerationGate）需要复用同一实例查画布 SSOT。
 * deps.registry（2026-09-30-ask-user-blocking B-1）：阻塞式确认类工具的等待注册表，透传给 ask_user。 */
export function resolveToolsWithClient(
	metrics: Metrics,
	deps: {
		registry?: PendingToolRegistry;
		coordinator?: SubagentCoordinator;
		// P1-B job 化：onNodeStatus/onRegisterGenerationWait 随等待臂退役（§4.1）——
		// 生成终态写者收归 Nest，runtime 不再广播 node_status、不再登记等待。
	} = {},
): { tools: LnkpiTool[]; client: NestClient | null; registry: PendingToolRegistry | null } {
	const cfg = loadNestConfig();
	if (!cfg) {
		if (!warned) {
			warned = true;
			console.warn(
				"[pi-runtime] NEST_BASE_URL/NEST_SERVICE_TOKEN not set — canvas tools disabled (pure-text mode)",
			);
		}
		// C1：todo_write 不依赖 Nest client——纯文本模式也可用（kill switch PI_RUNTIME_TODO_TOOL）。
		// C3：propose_plan 只依赖 registry 阻塞确认，纯文本模式（registry 存在）也可用。
		// C4：spawn_subagent 只依赖 coordinator（attach SessionManager 后），纯文本模式同样可用
		// （子会话工具表 = 白名单 ∩ 本进程已注册工具，纯文本模式下自然缩为 todo/plan/spawn）。
		const planTools = deps.registry && planGateEnabled() ? [createProposePlanTool(deps.registry, metrics)] : [];
		const spawnTools = deps.coordinator
			? [createSpawnSubagentTool(deps.coordinator, metrics), createCollectSubagentTool(deps.coordinator, metrics)]
			: [];
		return {
			tools: [...(isTodoToolEnabled() ? buildTodoTools() : []), ...planTools, ...spawnTools],
			client: null,
			registry: deps.registry ?? null,
		};
	}
	const client = new NestClient({
		...cfg,
		// M-3：超时覆盖表导出为常量以便测试断言
		timeoutOverrides: TOOL_TIMEOUT_OVERRIDES,
		onCall: (tool, _outcome, info) => {
			// tool_calls_total 的计数与耗时由事件层统一结算（见 spec §3.2）：本次调用同样会触发
			// harness 的 tool_start/tool_end，此处再计一次就是双计，故删掉计数调用。
			// 但 errorKind 必须留：它是 Nest 侧返回的结构化分类，比事件层拿 resultText 正则猜精确。
			// 体积观测（observeToolResult）**不**在此打：它已于 2026-10-04 统一移到 after_tool hook
			// （那里量的是真正进上下文的 content 字节，且覆盖本地工具），两处都打会双计。
			if (info?.errorKind) metrics.observeToolErrorKind(tool, info.errorKind);
		},
	});
	const hasTavily = !!process.env.TAVILY_API_KEY && process.env.TAVILY_API_KEY !== "REPLACE_ME";
	const tools: LnkpiTool[] = [
		// C1：todo_write 纯本地工具，不依赖 client（spec 2026-10-09-task-tool-design.md §3.1）。
		// C-2a/C-2b/D-1：生产注入三类 oracle（client 存在才注入；纯文本模式走零参 ⇒ 逐字节旧行为）。
		// 工具层不持 Metrics——经回调接线（与 propose_outcome 同款纪律）。
		...(isTodoToolEnabled()
			? buildTodoTools({
					oracle: createNestGenerationOracle(client),
					canvasOracle: createNestCanvasOracle(client),
					assetOracle: createNestAssetContractOracle(client),
					onAcceptanceOutcome: (outcome) => metrics.observeAcceptance(outcome),
					onAcceptanceKind: (kind) => metrics.observeAcceptanceKind(kind),
				})
			: []),
		// C3：propose_plan 同上——不依赖 client，registry 存在即可注册（kill switch PI_RUNTIME_PLAN_GATE）。
		...(deps.registry && planGateEnabled() ? [createProposePlanTool(deps.registry, metrics)] : []),
		// C4：spawn_subagent 同上——不依赖 client，coordinator 存在即可注册（spec 2026-10-10-c4-subagent-design.md §3.1）。
		// 刀A（spec 2026-11-14 §6.3）：collect_subagent_result 与 spawn 同条件注册（coordinator 存在即可，tier=read）。
		...(deps.coordinator ? [createSpawnSubagentTool(deps.coordinator, metrics), createCollectSubagentTool(deps.coordinator, metrics)] : []),
		...buildCanvasReadTools(client),
		// P2-c（spec 2027-01-01-p2c-writer-subrun-continuity §3.2）：check_continuity 确定性连续性自检
		// （tier=read；主会话与 writer profile 子会话共用；writer 白名单含它——幽灵用例钉住注册面）。
		...createCheckContinuityTools(client),
		// P0 感知闭环（2026-10-14）：view_canvas_media——画布/侧栏图片像素按需回流 tool result。
		...buildViewCanvasMediaTools(client),
		// VISP S-7（2026-11-05）：read_media——用户附件像素恢复路径（直注失败/事后回看）。
		...buildReadMediaTools(client),
		// P2（spec 2026-10-13 §2）：propose 结算归因回调——工具层不持 Metrics（2026-10-04 纪律），
		// 经观察者回调接线；label 归一（stale_status:* 白名单折叠）在 metrics 侧单点完成。
		...buildCanvasWriteTools(client, deps.registry, {
			onProposeOutcome: (reason) => metrics.observeProposeOutcome(reason),
			onSidebarRefBind: (outcome) => metrics.observeSidebarRefBind(outcome),
			onProposeMissingRefs: () => metrics.observeProposeMissingRefs(),
			onNestZodReject: (endpoint) => metrics.observeNestZodReject(endpoint),
		}),
		...buildUiCommandTools(),
		...buildAskUserTools(deps.registry),
		...buildArrangeNodesTools(client),
		// 分组工具组（2026-10-21）：tier=ui_command，走 canvas_command 前端执行。
		// ⛔ 不能改走 Nest 端点——saveCanvas 整份覆盖会把 Agent 建的组静默抹掉。
		...buildCanvasGroupTools(client),
		...buildGenerationTools(client),
		// Seed-Audio 1.5 资产变换（2026-12-31 P1）：分轨 / 翻配，延迟集（tool_search 激活）。
		...buildAudioPostTools(client),
		...buildVideoTimelineTools(client),
		// VoiceStudio P2（spec 2026-11-24-voicestudio-p1p2 §5）：MCP 桥四工具。
		// env 门在工厂内（OMNIVOICE_MCP_URL/OMNIVOICE_API_KEY 缺任一 ⇒ []，零注册零感知）；
		// 进延迟集（不动 ALWAYS_ON——A2 幽灵项禁令），skill 指引走 tool_search 通道。
		...createVoiceStudioMcpTools(client),
		...(hasTavily ? buildWebTools() : []),
		// 网页内容抓取 / 热度发现（规格 2027-01-01）：常驻；不受 TAVILY 开关影响（web_trending 缺 key 自行 degraded）。
		...buildWebContentTools(client),
		...buildDeleteNodesTools(client),
		...buildReadDocumentTools(),
		...buildMemoryTools(client),
		// 角色卡 P0：六个延迟 CRUD 工具（1 张四格三视图图 + 1 个音色；全在延迟集）
		...buildCharacterCardTools(client),
		...buildRemoveEdgesTools(client),
		// present 批次（2026-10-03 spec §5.1）：只读 SVG 卡片渲染，无条件注册。
		...buildRenderCanvasViewTools(client),
		// VISP Phase 2 Path C（2026-11-06 spec §2.1 S-4）：确定性布局校验，无条件注册。
		...buildValidateCanvasLayoutTools(client),
	];
	return { tools, client, registry: deps.registry ?? null };
}

/** Server 下发的纯 JSON manifest 经本地 TypeBox schema 校验后才可使用。 */
export function setConnectorManifests(raw: unknown[]): ConnectorManifestRuntime[] {
	return raw.map(parseConnectorManifest);
}

/** 本仓库唯一的 McpClient 构造点；适配器/管理器/集成测试只消费此处产出的 client。 */
export async function createClientFromManifest(m: ConnectorManifestRuntime, opts?: { ensureRoot?: string }): Promise<McpClient> {
	if (m.transport.kind === "stdio" && opts?.ensureRoot && isAbsolute(opts.ensureRoot)) {
		// 生产实证（2026-11-29）：数据根目录不存在 ⇒ server-filesystem 启动即退出
		// ⇒ "MCP connection closed"。spawn 前 mkdir -p；失败原样抛出 ⇒ connect 失败 ⇒ fail closed。
		mkdirSync(opts.ensureRoot, { recursive: true });
	}
	const c = new McpClient({ name: "pi-lnk-runtime", version: "1.0.0" });
	const transport = m.transport.kind === "stdio"
		? new StdioTransport({ command: m.transport.command, args: m.transport.args })
		: new StreamableHttpTransport({
				url: m.transport.url,
				headers: m.auth.kind === "token"
					? { Authorization: `Bearer ${process.env[m.auth.envVar] ?? ""}` }
					: {},
			});
	await c.connect(transport as Parameters<McpClient["connect"]>[0]);
	return c;
}

/**
 * 按 CONNECTORS_ENABLED 门异步装配连接器工具。默认关闭 ⇒ 零工具、零网络、零客户端。
 * 每次工具执行前同步授权缓存（userId 缺失时 refresh 会清空缓存 ⇒ fail closed）。
 *
 * fix round 2（C1）：会话级隔离——运行时调用走 per-scope client（key 含 userId:sessionId，
 * 不同 scope 不同 stdio 子进程与数据目录）；revoke/授权失效时驱逐对应 scope 的
 * manifest 缓存并断开 client（grants.setHooks → manager.closeFor）。
 */
export async function buildConnectorTools(
	client: NestClient,
	manifests: ConnectorManifestRuntime[],
	grants: ConnectorGrantCache,
	registry?: PendingToolRegistry,
	bootstrapRootOf?: (manifest: ConnectorManifestRuntime) => string | undefined,
): Promise<LnkpiTool[]> {
	if (process.env.CONNECTORS_ENABLED !== "true") return []
	// M3：token 凭据缺失 ⇒ 启动期显式 error 并跳过注册该 connector（绝不发送空 Bearer）。
	const usable = manifests.filter((m) => {
		if (m.auth.kind === "token" && !process.env[m.auth.envVar]) {
			console.error(
				`[pi-runtime] connector ${m.id} requires token env "${m.auth.envVar}" but it is unset — skipping registration (empty Bearer is not allowed)`,
			)
			return false
		}
		return true
	})
	const manager = new McpConnectorManager({ createClient: createClientFromManifest })
	const scopes = new ConnectorScopeManifests(client)
	grants.setHooks({
		// C1-5：scope 不可见/失效 ⇒ 删除其 manifest 缓存并断开对应 client（close 抛错不外溢）。
		onRevoked: async (userId, sessionId, connectorId) => {
			const entry = scopes.peek(userId, sessionId, connectorId)
			scopes.evict(userId, sessionId, connectorId)
			if (entry) {
				try {
					await manager.closeFor(entry.manifest, { userId, sessionId })
				} catch {
					/* 断连失败不影响授权 fail closed；下次重建时重试 */
				}
			}
		},
	})
	const tools = await createConnectorTools({
		manifests: () => usable,
		manager,
		bootstrapRootOf,
		isEnabled: (sessionId, connectorId) => grants.isEnabled(sessionId, connectorId),
		resolveScope: (userId, sessionId, connectorId) => scopes.get(userId, sessionId, connectorId),
		registry,
		audit: createConnectorAudit(client),
	})
	bindConnectorGrants(grants)
	for (const t of tools) {
		const original = t.execute
		t.execute = async (id, params, onUpdate, tc, invocation, context) => {
			await grants.refresh(tc?.sessionId ?? "", tc?.userId ?? "")
			return original(id, params, onUpdate, tc, invocation, context)
		}
	}
	return tools
}
