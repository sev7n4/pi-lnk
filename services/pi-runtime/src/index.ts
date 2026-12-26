/**
 * pi-runtime 服务入口（bootstrap，spec §6.2.0 B2 骨架 → B8 实流 → §9 路由抽取）
 *
 * 职责只剩「装配依赖 → buildApp → listen → 启 sweeper」。
 * 路由本身在 app.ts（可被 `app.inject` 测试）；会话生命周期在 SessionManager。
 */
import { buildApp } from "./app.js";
import { SessionManager, isSubagentSessionKey } from "./session-manager.js";
import { assembleModel } from "./model-assembly.js";
import { Metrics, VERSION } from "./metrics.js";
import { loadRuntimeConfig } from "./runtime-config.js";
import { SkillRegistry, approxTokens } from "./skills/registry.js";
import { buildConnectorTools, resolveToolsWithClient, setConnectorManifests } from "./tools/config.js";
import { ConnectorGrantCache, bindConnectorGrants } from "./connectors/enabled.js";
import { setToolVisibility } from "./tools/tiering.js";
import { GenerationGateStore, checkGenerationGate, GATE_REJECT_ERROR_CODES } from "./gate/generation-gate.js";
import {
	clearPlanRunFlag,
	getToolsetNarrow,
	isPlanPending,
} from "./gate/plan-gate.js";
import { registerPlanGateHooks } from "./gate/plan-gate-wiring.js";
import {
	derivePlanDisclosureState,
	registerPlanDisclosureHook,
} from "./gate/plan-disclosure-wiring.js";
import { registerRunEndHooks } from "./gate/subagent-barrier.js";
import { registerProposeGateHooks } from "./gate/propose-gate.js";
import { registerToolRejectionFlag } from "./tool-rejection-flag.js";
import { registerCanvasIdBindingHooks } from "./tools/canvas-id-binding.js";
import { SubagentCoordinator } from "./gate/subagent.js";
import { SubtaskLedger } from "./gate/subtask-ledger.js";
import { PendingToolRegistry } from "./pending-registry.js";
import { applyTrustBoundary, countTrustBoundaryActions } from "./trust-boundary.js";
import { sanitizeMalformedToolCalls } from "./tool-call-sanitizer.js";
import { registerResultSignalListener } from "./result-signal-wiring.js";
import { governImagePayload } from "./payload-images.js";
import { readRecord, readStringField, readBooleanField } from "./hook-contract.js";
import { appendVideoContract } from "./tools/video-prompt-contract.js";
import { appendCameraShapeTrace } from "./tools/preset-shape-guard.js";
import {
	DEFAULT_TOOL_DETAILS_MAX_CHARS,
	DEFAULT_TOOL_RESULT_MAX_CHARS,
	capToolDetails,
	capToolResult,
	measureToolResult,
} from "./tool-result-budget.js";

const PORT = Number(process.env.PORT ?? 8100);
const HOST = process.env.HOST ?? "0.0.0.0";

/**
 * 「大到不可能真实」的上下文窗口阈值（2026 年主流模型 ≤ 1M，且 1M 那档多为声明值而非可用值）。
 * 超过它就要求运维显式声明真实窗口，否则告警。
 */
const SUSPICIOUS_CONTEXT_WINDOW = 400_000;

const metrics = new Metrics();
// 阻塞式确认类工具（ask_user）的等待注册表（2026-09-30-ask-user-blocking）：
// 同一实例三处共享——工具域（ask_user waitForUser）、/answers + /pending 端点、abort 联动。
//
// 等待生命周期广播（2026-10-01）：等待**开始**就发 `waiting_user{status:"waiting"}`，
// 结束发 `{status:"resolved"}`。原因：阻塞工具的 tool_result 在等待结束后才到，前端
// 拿它反推「等待中」在本语义下恒不成立 → 整段等待期显示「生成回复中 · Ns」= 用户看到的卡死。
// 派发按画布会话 id 定位会话（registry 键同域）；命中 0 个会话静默（会话可能在别的实例）。
const registry = new PendingToolRegistry({
	onWaitStart: ({ sessionId, callId, toolName, timeoutMs, meta, questions }) => {
		const nodeId = typeof meta?.nodeId === "string" ? meta.nodeId : undefined;
		// 题面透传（2026-11-30 生产实证）：mcp_connector_write 确认卡依赖 waiting_user
		// 携带 questions，前端才能渲染可交互卡（此前只下发 nodeId ⇒ 前端仅 notice 兜底，
		// 用户无批准入口 ⇒ 120s 超时 denied）。spread 透传（保留 ask_user 的 multiSelect）。
		const qs = Array.isArray(questions)
			? questions.map((q) => ({
					id: q.id,
					question: q.question,
					options: (q.options ?? []).map((o) => ({ label: o.label, value: o.value })),
					...("multiSelect" in q && (q as { multiSelect?: boolean }).multiSelect ? { multiSelect: true } : {}),
				}))
			: undefined;
		manager.dispatchWaitingUser(sessionId, {
			status: "waiting",
			toolName,
			callId,
			timeoutMs,
			...(nodeId ? { nodeId } : {}),
			...(qs && qs.length > 0 ? { questions: qs } : {}),
		});
	},
	onSettled: ({ sessionId, callId, toolName, status }) => {
		manager.dispatchWaitingUser(sessionId, { status: "resolved", toolName, callId, reason: status });
		// 阻塞等待结算指标（2026-10-02 补：此前 ask_user / propose_generation 一块零指标，
		// 排障答不出「卡片超时率多少」）。挂在这里而不是工具层：一处覆盖所有 pending 工具，
		// 也免去给每个工具改签名 ; toolName/status 本来就是 hook 的既有入参。
		metrics.observePendingOp(toolName, status);
	},
});
// C4：spawn_subagent ↔ SessionManager 的解耦中转（PendingToolRegistry 同款装配顺序）：
// 同一实例两处共享——工具域（spawn 工具 tryRun）、manager 构造后 attach(runSubagent 实现)。
// 刀A（spec 2026-11-14-subagent-contract-d2-nonblock-design.md §6.4）：D2 子任务账本——
// dataRoot 复用 loadRuntimeConfig 真源（生产 PI_RUNTIME_DATA_DIR 落在 PVC，pod 重启可取证）。
const subtaskLedger = new SubtaskLedger(loadRuntimeConfig(process.env).dataRoot);
const subagentCoordinator = new SubagentCoordinator(subtaskLedger);
// P1-B job 化（2026-11-01）：onNodeStatus/onRegisterGenerationWait 接线随等待臂退役——
// 生成终态写者收归 Nest（结算点直发 notify-generation），runtime 工具域即返 job handle，
// 不再持有终态等待、不再广播 node_status、不再登记等待。
const { tools, client: nestClient } = resolveToolsWithClient(metrics, {
	registry,
	coordinator: subagentCoordinator,
});

// P1-1（spec 2026-12-07-plan-gate-state-disclosure-design.md）：先注册 plan-pending 态查询。
// setToolVisibility 为合并语义——下方 connectors 块再叠加 grants 钩子时不会吞掉本钩子。
// 状态从既有 isPlanPending 派生（sessionId 键域 = canvasSessionId ?? pi 键，与 plan-gate 同公式）。
// ⭐ L1（spec 2026-12-13 §4.2）：同时给出 `narrowed`（工具是否真被物理摘除）——
// miss 文案按它分支：L1 常态下常驻工具从未被移除，说「临时隐藏」就是错的。
setToolVisibility({
	getGateState: (sessionId) => ({
		pending: isPlanPending(sessionId),
		narrowed: getToolsetNarrow(sessionId).narrowed,
	}),
});

// 连接器装配（CONNECTORS_ENABLED=true 且 Nest client 存在才生效；纯文本模式零工具/零网络）。
// 必须在 SessionManager 构造之前完成：toolTiers / toolEnsemble 都从 tools 快照派生。
if (nestClient && process.env.CONNECTORS_ENABLED === "true") {
	try {
		// C1-1：启动期 bootstrap 拉取仅用于构建工具目录（工具名/描述/schema 与 scope 无关）。
		// C1-3：内部端点返回 envelope `{ manifest, resolvedRoot }`；目录构建只消费 manifest，
		// 运行时 per-scope manifest 由 ConnectorScopeManifests 按会话懒加载。
		const raw = await nestClient.post("/internal/connectors/manifest", {
			connectorId: "filesystem-demo",
			userId: "bootstrap",
			sessionId: "bootstrap",
		})
		const envelope = raw as { manifest?: unknown }
		if (typeof envelope !== "object" || envelope === null || !envelope.manifest) {
			throw new Error("manifest endpoint did not return a { manifest } envelope")
		}
		const manifests = setConnectorManifests([envelope.manifest])
		// 生产实证（2026-11-29）：bootstrap 目录构建也必须保证数据根目录存在（spawn 前 mkdir -p），
		// 否则 stdio server 启动即退出 ⇒ discover failed ⇒ 目录注册为空。
		const bootstrapRoot =
			typeof (envelope as { resolvedRoot?: unknown }).resolvedRoot === "string"
				? (envelope as { resolvedRoot: string }).resolvedRoot
				: undefined
		const bootstrapRootOf = (m: { id: string }) => (m.id === manifests[0]?.id ? bootstrapRoot : undefined)
		const grants = new ConnectorGrantCache(nestClient)
		const connectorTools = await buildConnectorTools(nestClient, manifests, grants, registry, bootstrapRootOf)
		tools.push(...connectorTools)
		bindConnectorGrants(grants)
		// 会话级可见性：tool_search 候选池按授权缓存过滤；搜索前同步缓存。
		setToolVisibility({
			isToolVisible: (sessionId, toolName) => grants.isToolVisible(sessionId, toolName),
			onBeforeSearch: (sessionId, userId) => grants.refresh(sessionId, userId ?? ""),
		})
	} catch (err) {
		console.warn(
			"[pi-runtime] connector bootstrap failed (fail-closed, no connector tools):",
			err instanceof Error ? err.message : String(err),
		)
	}
}

// D-η'：进程内扫描一次 skills 目录（缺省 ./skills；PI_RUNTIME_SKILLS_DIR 覆盖）。
// 目录缺失/为空时 indexBlock=""、tools=[]，会话行为与未配置 skills 逐字节一致。
const skillRegistry = new SkillRegistry(process.env.PI_RUNTIME_SKILLS_DIR ?? "./skills", metrics);
metrics.setSkillsLoaded(skillRegistry.entries.length);
metrics.setSkillsPromptTokens(approxTokens(skillRegistry.indexBlock)); // follow-up-1：index 常驻 token 观测

// B-5 HITL Gate（roadmap D3）：确认权收归 harness。
// ① before_tool：run_* 双重校验（同轮自批拦截 + 画布 SSOT pending_confirm），fail-closed；
// ② after_tool：propose_generation 成功 → 记录本轮提议（① 的数据源）；
// ③ onPrompt：用户轮计数（区分「同轮自批」与「跨轮确认后执行」）。
// ④ transform_context（审计 #8）：进 LLM 前的信任边界——本轮工具结果来源标注 + 目标复述。
// P0-① 会话常驻后：onSessionCreated 只在新建/重建时触发，onPrompt 每轮触发——
// 「同轮」判定因此从「每轮重建恒为 0」变成真实递增的轮号，语义反而更准。
const gateStore = new GenerationGateStore();
// C3：before_tool 事件只带 toolName，tier 查注册面（注册表外工具 tier=undefined → 放行）。
const toolTiers = new Map(tools.map((t) => [t.name, t.tier]));
const manager = new SessionManager(
	tools,
	undefined,
	undefined,
	undefined,
	{
		onSessionCreated(sessionId, harness) {
			gateStore.resetSession(sessionId);
			// hook 层共用的运行时开关：一次解析，避免每个 hook / 每次工具调用重复读 env。
			const hookCfg = loadRuntimeConfig(process.env);
			// ⓪ isError 语义补正（spec 2026-11-14-iserror-rejection-flag-design.md）：
			//    必须排在**所有** after_tool listener 之前——hooks.ts 链式 replace 下，
			//    后注册者才看得到 event.isError=true 并让自身 !event.isError 分支正确短路。
			registerToolRejectionFlag(harness.hooks);
			// Canvas 写链 id 结构性绑定（spec 2026-10-16 §4.1 P1b，事故 cmv95a7sd000fqh01k1za6w1g）。
			// ⭐ 注册序即正确性（HookMap 多 listener 链式 replace，后注册者看到前者的 patch）：
			// ① after_tool 先于下方既有 after_tool —— 捕获要看到未截断全文；
			// ② before_tool 先于下方 plan-gate / generation-gate —— gate 的 Nest 存在性校验
			//    验的才是重写后的正确 id（旧 id 可能 404 造成误导性拦截）。
			registerCanvasIdBindingHooks(harness);
			harness.hooks.on("after_tool", async (event) => {
				if (event.toolName === "propose_generation" && !event.isError) {
					// args / details 是 JsonValue，上游不保证结构。不再 as 强转：形态不符时
					// 给出可判读的 reason 并留痕（此前静默 undefined ⇒ 本轮提议没被记录、
					// gate 跨轮放行悄悄失效，且没有任何日志）。
					const nodeId = readStringField(event.args, "node_id", "after_tool.args");
					if (!nodeId.ok) {
						console.warn(
							`[pi-runtime] after_tool args 与契约不符（fail-soft，跳过本轮提议记录）：${nodeId.reason}`,
						);
					} else {
						// B-2：阻塞确认后 details.confirmed=true → gate 视同跨轮放行（spec §4.3）
						const confirmed = readBooleanField(event.details, "confirmed", "after_tool.details");
						// A1（2026-11-02 死循环护栏）：无副作用失败（missing_refs）不锁重提议——
						// 模型补绑 refs 后必须能在同轮重提议；其余结算一律锁到本 user turn 结束。
						// 刀 2（spec 2026-12-08 §2.2）：门禁类拒绝（invalid_ref_slots /
						// missing_object_slot_section / invalid_mode_or_capability /
						// ref_upstream_not_ready）同样是**无副作用失败**——提议没落盘、节点仍在
						// draft，没有任何东西被结算。旧语义把它当「结算」⇒ 被拒一次即锁死本轮
						// （生产事故 S2：上游出图后同轮重提被 latch 拦，节点停在 draft）。
						// 这里把它标成 rejected：交给 propose-gate 的拒绝预算判定（默认 2 次/轮），
						// 预算内允许模型自我纠正重提，超预算才拦并要求如实告知用户。
						let transient = false;
						let rejected = false;
						const drec = readRecord(event.details, "after_tool.details");
						if (drec.ok) {
							const sig = readRecord(drec.value._signal, "after_tool.details._signal");
							if (sig.ok) {
								const ec = readStringField(sig.value, "errorCode", "after_tool.details._signal.errorCode");
								if (ec.ok) {
									if (ec.value === "missing_refs") transient = true;
									else if (GATE_REJECT_ERROR_CODES.has(ec.value)) rejected = true;
								}
							}
						}
						gateStore.markProposed(sessionId, nodeId.value, {
							confirmed: confirmed.ok && confirmed.value,
							transient,
							rejected,
						});
					}
				}
			// 统一上限（审计「缺统一上限」）：体积观测全量接线 + 越界兜底截断。
			// 观测放在开关之前——即使治理关掉，也要能回答「一条结果占了多少上下文」。
			const size = measureToolResult(event.content);
			if (size.bytes > 0) metrics.observeToolResult(event.toolName, size.bytes);
			// 图生视频 prompt 契约纠偏（spec §5.2）：upsert_media_node 落成 video 节点 →
			// 工具结果末尾附提醒，给模型「propose 前改写 prompt」的确定性修正窗口。
			// 只加文本，不改写 args、不拦截工具；纠偏段拼在**截断后** content 末尾
			// （先截断后拼接，保证不被吞）；独立于 toolResultBudget 开关
			// （纠偏不是治理特性，关治理不关纠偏）。无需纠偏时保持逐字节旧行为（return undefined）。
			if (hookCfg.toolResultBudget === false) {
				const patched = appendVideoContract(event.content, event.toolName, event.isError, event.args);
				const traced = appendCameraShapeTrace(patched, event.toolName, event.isError, event.args);
				return traced.length === event.content.length ? undefined : { content: traced };
			}
			const capped = capToolResult(event.content, hookCfg.toolResultMaxChars ?? DEFAULT_TOOL_RESULT_MAX_CHARS);
			if (!capped.trimmed) {
				const patched = appendVideoContract(event.content, event.toolName, event.isError, event.args);
				const traced = appendCameraShapeTrace(patched, event.toolName, event.isError, event.args);
				return traced.length === event.content.length ? undefined : { content: traced };
			}
			metrics.observeToolResultTrim(event.toolName);
			const patched = appendVideoContract(capped.content, event.toolName, event.isError, event.args);
			return { content: appendCameraShapeTrace(patched, event.toolName, event.isError, event.args) };
			});
			// P1 信号 listener（spec 2026-10-12-tool-details-contract-design.md §4/§6）：
			// ⭐ 必须注册在上方合并 after_tool listener 之后——HookMap 多 listener 链式 replace
			// （hooks.ts:305-324），后注册者看到前者的 patch，截断 marker 与信号行的叠加序
			// 「正文→截断→信号」依赖此顺序。kill switch 在 wiring 内判定
			// （hookCfg.resultSignals === false 不注册，回滚 = 环境变量一行）。
			registerResultSignalListener(harness.hooks, hookCfg, { tiers: toolTiers, metrics });
			// P2-a（2026-12-26）：details 体积上限。**必须注册在信号 listener 之后**——
			// 信号 listener 读 `details._signal`，若先截断会把信号读成占位结构。
			// 只治理磁盘/账本体积：details 不进模型上下文（openai-completions 只取 content）。
			harness.hooks.on("after_tool", async (event) => {
				try {
					const capped = capToolDetails(
						event.details,
						hookCfg.toolDetailsMaxChars ?? DEFAULT_TOOL_DETAILS_MAX_CHARS,
					);
					if (!capped.trimmed) return undefined;
					metrics.observeToolDetailsTrim(event.toolName);
					return { details: capped.details as never };
				} catch (err) {
					console.warn("[pi-runtime] after_tool details cap failed (fail-soft):", err);
					return undefined;
				}
			});
			// 2026-11-28 根因修复（cmx05m9d2）：畸形 toolCall 结构卫生，必须注册在 trust boundary
			// **之前**——HookMap 多 listener 链式 replace，后注册者看到前者 patch，复述与来源标注
			// 才不会给即将被剔除的坏 toolResult 加头。纯函数 fail-soft；off = 逐字节旧行为。
			if (hookCfg.toolCallSanitization !== false) {
				harness.hooks.on("transform_context", async (event) => {
					try {
						const out = sanitizeMalformedToolCalls(event.messages);
						if (!out) return undefined;
						console.warn(
							`[pi-runtime] transform_context 剔除畸形工具调用：toolCall=${out.removedCalls} toolResult=${out.removedResults}`,
						);
						metrics.observeToolCallSanitization(out.removedCalls, out.removedResults);
						return { messages: out.messages };
					} catch (err) {
						// 结构卫生失败不得阻断会话：坏消息最坏退回旧行为（上游 400 可判读）。
						console.warn("[pi-runtime] tool-call sanitizer failed (fail-soft):", err);
						return undefined;
					}
				});
			}
			// 审计 #8：trust boundary（目标复述 + 工具结果来源标注）。
			// 纯文本模式也注册（无 toolResult 时复述仍有价值）；off = 逐字节旧行为。
			// fail-soft：纯函数不 throw；压缩摘要走 generateSummary 独立请求路径，不经本 hook。
			if (hookCfg.trustBoundary !== false) {
				harness.hooks.on("transform_context", async (event) => {
					const out = applyTrustBoundary(event.messages);
					if (!out) return undefined;
					const stats = countTrustBoundaryActions(event.messages);
					metrics.observeTransformContext(stats.goalReinjected, stats.annotatedToolResults);
					return { messages: out };
				});
			}
			// T2 图片治理（spec §3.2）：历史图片渐进降级 + 本轮优先裁剪 + 超限剔除。
			// 常开（低风险只减不增）；vendor 的 before_payload 分发本身对 handler 异常 fail-soft，
			// 这里再包一层 try/catch 双保险：治理炸了就 payload 原样放行。
			harness.hooks.on("before_payload", async (event) => {
				try {
					// payload 是 unknown：`{...payload}` 在 null / 字符串 / 数组时会静默产出
					// 残缺对象（除 messages 外的字段全丢）且看起来仍是个正常对象 —— 先判形态，
					// 坏就原样放行（不治理），而不是交付一份缺字段的 payload。
					const shaped = readRecord(event.payload, "before_payload.payload");
					if (!shaped.ok) {
						console.warn(
							`[pi-runtime] before_payload payload 与契约不符（fail-soft，原样放行）：${shaped.reason}`,
						);
						return undefined;
					}
					const result = governImagePayload(shaped.value, hookCfg.directImageHistoryRounds ?? 2, 4);
					if (result.trims.length === 0) return undefined; // 零变更零拷贝
					for (const t of result.trims) metrics.observeBeforePayloadTrim(t.reason);
					return { payload: { ...shaped.value, messages: result.messages } };
				} catch (err) {
					console.warn("[pi-runtime] before_payload image governance failed (fail-soft):", err);
					return undefined;
				}
			});
			// C3 Plan 确认门（spec 2026-10-10-plan-gate-design.md §3.3/§3.4）：与 generation-gate
			// 并存不合并（节点级 SSOT vs transcript 快照两套语义）。键域 = canvasSessionId ?? key
			// （与 propose_plan 的 tc.sessionId、session-manager 播种三方一致，#74 解耦语义）——
			// canvasSessionId 每轮可能自愈（doCreate），传解析器现算而非捕获值（终审 Important #2）。
			// 必须挂在 if (!nestClient) 之前——propose_plan 纯文本模式也可用（与 config.ts 注册面一致）。
			// C4（评审 I1）：子会话跳过——plan-gate 是主对话语义（spec c4 §3.6 明文排除），
			// 子 harness 挂钩会在共享键上回灌/拦写主会话的闸门状态。
			if (!isSubagentSessionKey(sessionId)) {
			registerPlanGateHooks(harness, {
				planKey: () => manager.getCanvasSessionId(sessionId) ?? sessionId,
				tiers: toolTiers,
				metrics,
				// L0 还原权威面（base）：装配期常驻全集——与 healToolsetOnResume 同源。
				// 必填是强约束：漏注入 ⇒ 还原退回记账路径 ⇒ 生产事故形态复现。
				base: () => manager.getBaseToolNames(),
			});
				// P0-1（spec 2026-12-07-plan-gate-state-disclosure-design.md）：门禁收缩写工具后
				// 向模型显式披露「临时不可用 + 恢复路径」，堵住「工具消失→误判平台没有」的
				// 认知断链。状态从既有 isPlanPending/getToolsetNarrow 派生（零新字段）；
				// 注册在 transform_context 既有 sanitizer/trust-boundary handler 之后（链式共存）。
			registerPlanDisclosureHook(harness, {
				planKey: () => manager.getCanvasSessionId(sessionId) ?? sessionId,
				// ⭐ L1：状态派生**下沉**到 derivePlanDisclosureState（接线层）——
				// 生产接线与单测共用同一实现 ⇒ 杜绝「替身重写生产逻辑 ⇒ 判据假绿」。
				stateOf: (key) => derivePlanDisclosureState(key),
			});
			}
			// P1（spec 2026-11-15）：唯一 before_run_end handler——合成 plan-gate 续跑 + 后台子任务结果回注。
			// registerPlanGateHooks 内部的 before_run_end 已移除，只留 before_tool 拦写；
			// followUp 注入统一由 registerRunEndHooks 承担，避开上游 last-write-wins。
			// 必须挂在 if (!nestClient) 之前——纯文本模式同样可能需要 barrier 收口。
			registerRunEndHooks(harness, {
				sessionId,
				coordinator: subagentCoordinator,
				resolvePlanKey: () => manager.getCanvasSessionId(sessionId) ?? sessionId,
				metrics,
			});
			if (!nestClient) return undefined; // 纯文本模式无工具，Gate 无用武之地
			const gateClient = nestClient;
			// A1 propose 单飞门（2026-11-02 老黄牛死循环护栏，RCA v2 §4-A1）：同节点同时刻
			// 至多一个未结算提议、同 user turn 至多一次 propose 结算。必须在
			// registerCanvasIdBindingHooks（上方）之后注册——before_tool 链式 replace，
			// 本门要看到改写后的正确 node_id。与 generation-gate（run_* 门禁）并存不合并。
			registerProposeGateHooks(harness, {
				sessionKey: sessionId,
				store: gateStore,
				registry,
				client: gateClient,
				canvasKey: () => manager.getCanvasSessionId(sessionId) ?? sessionId,
				metrics,
			});
			harness.hooks.on("before_tool", async (event) => {
				const check = await checkGenerationGate(gateStore, gateClient, sessionId, event.toolName, event.args, {
					// #74 解耦语义：SSOT 查询必须带画布会话 id —— 本闭包只有 pi 会话键，
					// 拿键查 Nest get-node 404 → 全部 run_* 被 fail-closed 假阳性拦截（2026-09-29 冒烟实证）。
					canvasSessionId: manager.getCanvasSessionId(sessionId),
				});
				if (!check.allowed) {
					// 2026-10-04：不再手写 tool_calls_total（`error,kind="gate_blocked"` /
					// `ok,kind="retry"`）。HITL 拦截**自带 tool_end 事件**（block 走工具结果返回），
					// 由事件层统一结算，此处再计一次就是双计。gate_blocked 归因改由
					// 事件层的 resultText 正则分类与 retry_scheduled 事件承担。
					return { block: { reason: check.reason ?? "generation gated" } };
				}
				return undefined;
			});
			return undefined;
		},
		onPrompt(sessionId) {
			gateStore.bumpUserTurn(sessionId);
			// C3：新用户轮 = 新 run，清执行信号（不动 pending——确认前绝不执行）。
			clearPlanRunFlag(manager.getCanvasSessionId(sessionId) ?? sessionId);
		},
	},
	skillRegistry,
	undefined,
	// P0-① 观测：compaction 成败计数（spec §5.7）
	(result) => metrics.observeCompaction(result),
	// F-01：压缩「跳过理由」计数。不注入则 skips 指标恒为空，验收判据第 1 条
	// （skips_total 有累加 = 判定链路在跑）无法成立——这条比触发本身更容易被漏掉。
	metrics,
	// 审计 #6/#7：压缩完成 → 摘要落 Nest ContextSnapshot（W18 表激活）。
	// fail-soft：上报失败只留痕，不影响会话；纯文本模式（无 Nest client）跳过。
	{
		onSnapshot: (payload) => {
			if (!nestClient) return;
			nestClient
				.post("/agent/internal/save-context-snapshot", payload)
				.catch((err) => {
					console.warn("[compaction-summary] snapshot persist failed (fail-soft):", err);
				});
		},
	},
);

manager.setPendingRegistry(registry);
// C4：spawn 工具的 runner 落地（SessionManager#runSubagent 兼容 SubagentRunner——第 3 参可选）。
// attach 必须在首个 prompt 之前：spawn 可发生在任何会话的任何一轮。
subagentCoordinator.attach(manager);

const app = buildApp(manager, { metrics, version: VERSION, logger: true, registry });

// 启动期自检（spec §11）：模型未声明 contextWindow 时阈值型 compaction 永不触发
// （只剩 overflow 兜底）——必须留痕，否则表现为「长会话突然 400」。
// 只探测 env 装配路径（BYOK 渠道的 contextWindow 由 Nest 覆盖时随会话带入）。
try {
	const { model, providerId } = assembleModel(undefined);
	const declared = model.contextWindow;
	if (!declared) {
		app.log.warn(
			{ model: model.id, provider: providerId },
			"model has no contextWindow declared; threshold-based auto-compaction may never trigger",
		);
	} else if (declared > SUSPICIOUS_CONTEXT_WINDOW) {
		// Review Focus #1 的「假修好」防线：provider 可能把窗口声明得远大于真实值
		// （agnes 侧实测 source of truth = 1_000_000），此时阈值高到永不触及，
		// 而 skips_total{below_threshold} 照常累加 —— 从指标看一切正常，实际一次都没压缩。
		const override = loadRuntimeConfig(process.env).compactionContextWindow;
		if (override === undefined) {
			app.log.warn(
				{ model: model.id, provider: providerId, declared, threshold: declared - 16_384 },
				"declared contextWindow is implausibly large and PI_RUNTIME_COMPACTION_CONTEXT_WINDOW is unset; compaction may never trigger (set the override to the model's real window)",
			);
		}
	}
} catch (err) {
	// 凭据缺失等装配期错误：不影响启动（真正用到时会在 create 里报 503），只留痕。
	app.log.warn(
		{ err: err instanceof Error ? err.message : String(err) },
		"model assembly probe failed at startup; skipping contextWindow self-check",
	);
}

// 内存句柄 TTL 回收 + 磁盘 LRU（spec §5.4）：随进程启动，进程退出自动失效。
manager.startSweeper();

const start = async () => {
	try {
		await app.listen({ port: PORT, host: HOST });
		app.log.info(`pi-runtime listening on ${HOST}:${PORT}`);
	} catch (err) {
		app.log.error(err);
		process.exit(1);
	}
};

void start();
