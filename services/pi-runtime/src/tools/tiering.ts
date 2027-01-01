/**
 * 工具渐进加载（审计 P0-④）——0.0.31 起对齐 pi 官方 Dynamic Tool Loading 模式
 * （vendor coding-agent docs/extensions.md:2365-2402）。
 *
 * 0.0.29/0.0.30 的教训（生产 E2E 实证）：把「延迟工具名单 + 索引块」塞进 system prompt，
 * 弱模型会无视引导直调延迟工具（名字就摆在面前），吃 vendor 硬编码的
 * "Tool X is unavailable"（无恢复路径，host 无法拦截：drive/tools.ts:686 只把 active
 * 工具传 prepareToolCall，before_tool hook 在其后）后放弃。
 *
 * 官方模式的两个关键差异：
 *   1) **全部工具注册进 config.tools**——延迟工具存在但不在 activeToolNames。
 *      vendor generation.ts:90 仍只下发 active 工具的 schema（省上下文的目标不变），
 *      同时 packages/ai 的 provider 级 deferred loading（tool_reference / tool_search_call）
 *      从此有了生效前提；「配置里存在但未激活」也是官方文档定义的合法形态。
 *   2) **不给模型名单，给搜索**——loader 语义从「按精确名字加载」改为「按关键词搜索并加载」。
 *      模型看不到延迟工具的名字 → 没有直调的诱因；需要某能力时先搜再调，
 *      命中即经 AgentToolResult.addedToolNames 激活（tool-placement.ts:204 原生合并，
 *      与官方 wrapper 的 setActiveTools 差集通道等价）。
 *
 * kill switch：PI_RUNTIME_TOOL_TIERING=off → 全部工具注册且全量激活、无 tool_search，
 * 行为与本模块引入前逐字节一致（Review Focus #4）。
 *
 * 常驻名单的硬约束：prompt 规则 4/5 逐字引用的写链路工具（upsert_media_node /
 * set_node_text / connect_nodes / apply_sidebar_attachments / propose_generation）
 * 不可延迟；run_* / cancel_generation 保留常驻（用户确认后当轮即用，双保险）。
 *
 * ⭐ 判定「某工具能否进延迟集」的唯一准绳 = **有没有资产（prompt 规则 / skills）按名字点名它**。
 * 点名 ⇒ 模型会直调 ⇒ 必须常驻；未点名 ⇒ 可延迟（靠 tool_search 发现）。
 * 依据 2026-10-03 生产取证（uptime 6.87h 窗口）：40 次工具调用全部落在常驻集，
 * `pi_runtime_tool_search_calls_total` **零个 outcome 标签**（即一次都没被调用）、
 * `tool_search_activated_total 0`。官方模式上线后 foldSearch2search 的**触发率仍为 0**，
 * 所以「进延迟集」对被子资产点名的工具等同于「不可达」——这是 arrange_nodes /
 * set_node_generation_params / save_memory / focus_node / remove_edges 留在常驻集的理由。
 *
 * 2026-10-06 减点名下沉（R1，roadmap P1「常驻 ≤28」）：读类诊断 9 工具
 * （get_canvas_summary / get_canvas_layout / get_node / list_generation_tasks /
 * get_generation_status / get_generation_diagnostic / list_user_assets /
 * read_document / list_model_options）下沉 —— 前提是**点名已同步撤掉**：
 * prompt 规则 20/21/12 改写为能力描述 + tool_search 指引（canvas_daily_ops、
 * gen_tool_policy），4 个 skill 中的点名改为「先 tool_search 搜读工具」
 * （drama-qc-review / drama-storyboard / ecommerce-product-photo / drama-audio-design）。
 * ⚠️ web_search / web_fetch / recall_memory / list_generation_scenes 虽在候选之列但保留常驻：
 * 前两者是闲聊问答的通用能力（模型自发调用），recall_memory 被 5 个 skill 写成编号步骤，
 * list_generation_scenes 被规则 15 直接约束「建节点后先查场景」。
 *
 * ⭐⭐ **2026-10-06 分级下发实验已做完，本批全量下沉（28）获实证支持**（R5 窗口提议 →
 * 先只下沉 5 个做最小实验 → 结果支持扩到全量；PR #222 → 本 PR）：
 *   - 实验形态：生产 runtime 先发「常驻 32 + 探针 5 个」，用真实模型（agnes-3.0-flash，
 *     用户 BYOK）对每个探针各打 2 轮真实话术，control 组验链路没坏。
 *   - **结果：`pi_runtime_tool_search_calls_total{outcome="hit"}` = 6，`miss`/`empty` = 0**
 *     （此前两窗口恒 0 —— 那是**没有动机**：能力全常驻，模型不需要搜）。分项：
 *     · 无「常驻替代品」的探针（list_model_options / read_document）→ **4/4 主动搜索且命中**；
 *     · 有替代品的探针（list_generation_tasks / get_generation_diagnostic）→ 2/6 搜索，
 *       其余用 get_canvas_summary「凑答」。
 *   - ⇒ **结论 1**：`tool_search` 对本模型**可达且有效**，「模型不会搜」的先验被推翻；
 *     旧取证（全常驻时 0 触发）不能用来推断「延迟即不可达」。
 *   - ⇒ **结论 2（本文件的设计铁律，比上面那条准绳更硬）**：**不要让某个常驻工具能给
 *     延迟工具的领域「凑一个部分答案」**——实测有替代品的场景里出现过一次**静默答错**：
 *     问「素材库里有什么」，模型调 get_canvas_summary 看到本画布为空就答「素材库还没有
 *     任何节点」（实际素材库有 18 张图，搜索后的样本答对了）。部分替代 ⇒ 幻觉，
 *     比「没有能力」更糟。故核心画布读能力（get_canvas_summary 等）**必须与整套读工具
 *     同进退**：要么一起常驻，要么一起延迟，不能留半个。
 */
import { Type } from "typebox";
import { toolSummary, type LnkpiTool, type LnkpiToolContext } from "./types.js";

export const ALWAYS_ON_TOOL_NAMES: ReadonlySet<string> = new Set([
	// read（画布 / 生成 / 资产 / 模型 / web / 文档 / 记忆读）
	// —— 2026-10-06 起 9 个读类诊断工具下沉（见文件头「减点名下沉」；已由分级下发实验
	// 实证支持：无替代品时模型 4/4 主动搜索命中），此处只留「有资产点名或通用自发调用」的读工具：
	"list_generation_scenes", // 规则 15「建节点后、propose 前先查场景」逐字约束
	// ⭐ 2026-10-07 提回常驻：工具描述自己写着「Call this first to understand the canvas」，
	//   但它在下沉集里 ⇒ 模型拿不到 schema ⇒ 退化成**逐个 get_node**（生产实测一次会话 10+ 次
	//   「查看节点」，244k tokens + 侧栏被流水淹没）。
	//   它是「省 schema token」的**主力反面案例**：单个 2104 token 的大头是 render_canvas_view，
	//   而 get_canvas_summary 只值几百 token ⇒ 提它的代价极小、收益是整条读链路。
	//   判据复核：**零规则/skill 点名**（减点名下沉的遗留），符合 catalog §2 一致性判据。
	"get_canvas_summary",
	// P0 感知闭环（2026-10-14）：T2 图片降级占位文案点名它作恢复路径（payload-images.labelFor
	// ⇒ 占位含 view_canvas_media(node_id:…)）——按「被点名 ⇒ 必须常驻」准绳必须常驻；
	// 且「看图」是高频刚需，延迟即不可达（tool_search 语义靠不住的教训见文件头）。
	"view_canvas_media",
	// read_media（VISP S-7）：恢复路径必须无门槛可达（直注失败时模型靠它自救），
	// 不得进延迟集——tool_search 触发率实测为 0，延迟即不可达（R-V10）。
	"read_media",
	// 侧栏文本素材全文读取（2026-11-15 粘贴芯片）：T* 芯片进 prompt 只有 200 字标签，
	// 全文只能靠本工具取回；延迟即不可达（搜索触发率实测 0，同恢复工具先例）。
	"read_document",
	// validate_canvas_layout（VISP Phase 2 Path C，R-V10）：确定性校验是「布局自述」的
	// 事实源闸门（R-V6），必须在模型自述「没重叠」的同一轮可用；且常驻工具
	// create_nodes_batch / arrange_nodes 会制造它要校验的场景（本文件铁律：
	// 常驻不得给延迟工具的领域凑部分答案）⇒ 延迟即不可达。
	"validate_canvas_layout",
	"web_search",
	"web_fetch",
	// 网页内容抓取 / 热度发现（规格 2027-01-01）：描述与 promptGuidelines 承担发现能力；
	// 两者互相配合（trending → fetch），必须同时常驻（本文件铁律：常驻不得给延迟领域凑部分答案）。
	"fetch_web_content",
	"web_trending",
	// P2-c（spec 2027-01-01-p2c-writer-subrun-continuity §3.2）：确定性连续性自检，tier=read；
	// skill drama-script-writing 0.9.0 写手协议按名字点名（写完必须自调）⇒ 按「被点名 ⇒ 必须常驻」
	// 准绳提常驻；主会话（审校/裁决场景）与 writer profile 子会话共用同一工具，schema 小。
	"check_continuity",
	"recall_memory",
	// 记忆写（2026-10-03 生产取证）：save_memory 是 prompt-registry 规则
	// memory_scope.tail.md 直接约束行为的工具（「默认仅本画布，只有偏好/品牌/暗号才用
	// scope:'user'」），并被 6 个 drama-* skill 写成编号步骤（「QA 通过后用 save_memory
	// 存角色 bible」等）。模型读完规则直接按名字调用 ⇒ 进延迟集会吃 immediateError。
	"save_memory",
	// write 核心链路（prompt 规则 4/5 逐字引用，不可延迟）
	"upsert_media_node",
	// 被删历史（2026-10-17 prompt 节点下线）：upsert_prompt_node 曾常驻于此（注释内不得出现带引号的工具名，
	// 否则 verify-tool-tiering 的名单解析会把注释当成 Set 成员报幽灵项）。
	"set_node_text",
	"update_node",
	"connect_nodes",
	// SP-A 批量创建（2026-10-21）：upsert_media_node 常驻且能逐个建节点 ⇒ 按本文件铁律
	// 「常驻工具不得给延迟工具的领域凑部分答案」必须常驻；prompt canvas_daily_ops
	// 第 23 条逐字点名。注释内不写带引号的工具名（verify-tool-tiering 会当幽灵项）。
	"create_nodes_batch",
	"attach_refs",
	"apply_sidebar_attachments",
	"propose_generation",
	// 画布编排（2026-10-02 L1）：arrange_nodes 是 skill 链路里被点名的一步
	// （drama-* / ecommerce-product-photo 都写死 arrange_nodes(along_edges)），
	// 放进延迟集 = 要靠 tool_search 才能拿到 schema，而工具搜索触发率实测为 0 ⇒ 延迟即不可达。
	"arrange_nodes",
	// 分组（2026-10-21）：group_nodes / ungroup_group / set_group_color。
	// ⭐ 归属理由与 arrange_nodes 不同：arrange_nodes 是被 prompt-registry/skills
	// **点名**的（规则里出现 ⇒ 必须常驻）；这三个是「**官方模式：description 承担
	// 发现能力**」—— prompt-registry/skills **零点名**，靠工具 description 自述
	// 「何时该用」让模型认出来（同 get_canvas_summary / view_canvas_media 的先例）。
	// ⛔ 不要写「canvas_daily_ops 规则点名这三者」：那份规则文件已被撤回
	// （L6 静态段预算最紧组合只剩 75 字符 ⇒ 零预算成本方案是「不写规则」）。
	// ⚠️ 另一层理由：分组是**侧车**而非节点，Agent 无法用 add_node 变通
	// （group 节点 2026-10-19 已下线且刻意不进 NODE_TYPES）⇒ 这三个工具是
	// 唯一入口，一旦进延迟集，Agent 面对「打个组」只能答「做不到」，无任何退路。
	"group_nodes",
	"ungroup_group",
	"set_group_color",
	// present（2026-10-03 spec §5.2）：解释/澄清类高频场景要出图，
	// 放进延迟集 = 依赖 load_tools 激活，而 load_tools 触发率实测为 0 ⇒ 延迟即不可达。
	"render_canvas_view",
	// 生成参数预填（2026-10-03）：与 arrange_nodes 同理 —— prompt 规则要求
	// 「建节点后落参数才叫完成」，若进延迟集，模型在需要它时看不见 schema，
	// 而 tool_search 触发率实测 0 ⇒ 延迟即不可达。
	"set_node_generation_params",
	// 专业视频提示词模板（2026-12-01）：三个 drama-* skills 点名，延迟即不可达。
	"set_video_prompt_preset",
	// 模板权威清单（2026-12-01 根治 P0/D2）：生产取证显示模型会主动找 discovery
	//（tool_search×3 + list_model_options/list_generation_scenes），set 的 label 参数
	// 逐字依赖本工具返回的权威值；延迟即不可达 ⇒ 必须与 set 同批常驻。
	"list_video_prompt_presets",
	// 出图后定位（2026-10-03 生产取证）：focus_node 是 8 个 drama-* / ecommerce-* skill
	// 共用的「出图后 QA 闸门」第一步（「出图后先 focus_node 定位到刚生成的节点」），
	// 与 arrange_nodes 同性质 ⇒ 延迟即不可达。
	// ⚠️ 与 focus_nodes（复数，批量定位）是两个不同工具，别顺手合并。
	"focus_node",
	// 2026-10-06 修正（原判据漏了一侧）：本模块此前按「未被 skill 点名」把复数版留在延迟集，
	// 但**漏了 prompt 规则这一侧** —— `canvas_daily_ops` 第 19 条（在 COMPOSED_IDS 内、每轮下发）
	// 写死「排完用 focus_nodes 带入视口」。按本文件自己的准绳（**被点名 ⇒ 必须常驻**），
	// 它必须常驻：否则「整理/排版」场景模型读完规则直调，吃 vendor 硬编码的
	// "Tool focus_nodes is unavailable" 且无恢复路径（drive/tools.ts:686）。
	// 依据：docs/agent/tool-capability-catalog.md 发现 A。
	"focus_nodes",
	// 错连修正（2026-10-03 生产取证）：drama-qc-review 的引用关系审计步骤点名
	// （「错连还能用 edge id 走 remove_edges」），同 arrange_nodes 性质。
	"remove_edges",
	// 任务清单（C1，2026-10-09）：prompt 规则 task_tool.md 逐字点名（「开工前调用 todo_write」），
	// 按本文件准绳（被点名 ⇒ 必须常驻）；且纯文本模式它常是唯一注册工具，
	// 进延迟集 = 规则教了模型却拿不到 schema（延迟即不可达）。
	"todo_write",
	// 方案确认门（C3，2026-10-10）：prompt 规则 task_tool.md 点名（「先 propose_plan 征得确认」），
	// 按本文件准绳（被点名 ⇒ 必须常驻）；且它承载「确认前绝不执行」的解锁入口，延迟即不可达。
	"propose_plan",
	// C4 只读调研子代理（2026-10-10 上线，2026-11-11 提回常驻）：
	// 此前落在延迟集 ⇒ 模型拿不到 schema 与「何时必用」description；但 spawned 恒 0 的**真根因**
	// 不是「tool_search 坏/无动机触发率 0 ⇒ 不可达」——metrics 显示 tool_search 窗口**零 outcome
	// 标签**（observeToolSearch 从未被调用 = 模型根本没去搜 ≠ 搜索坏；2026-10-06 实验证 tool_search
	// 本身有效 hit=6）。真正缺失的是**点名**：L2 规则与 L3 技能从未点名「可派子代理」，模型无从
	// 想起要派生。故正解 = 常驻 + 补 L2 点名（见 trigger-strategy spec §6），而非只靠延迟集兜底。
	// 提回依据同分组三先例：官方模式 description 承担发现能力（工具自述何时必用）；
	// 且只读深度调研是唯一入口——web_search / web_fetch 虽常驻但只能凑部分答案
	//（仅 web、不带画布/文档上下文），按文件头「部分替代 ⇒ 幻觉」铁律反而加重提回必要性。
	// 资产点名恒 0 ⇒ 守卫 A1 不受影响；「可下沉候选」提示列表会列出它，
	// 裁决即不下沉（docs/superpowers/specs/2026-11-11-subagent-tier-promotion-design.md §3）。
	"spawn_subagent",
	// 刀A（2026-11-14 D2 non-block）：collect_subagent_result 由 L3 skill
	// research-delegate/SKILL.md 按名字点名（「派完用 collect 收结果」），按本文件
	// 「被点名 ⇒ 必须常驻」准绳：进延迟集会吃 vendor "Tool ... is unavailable"
	// 且无恢复路径（tool_search 触发率实测 0）。且它是 background 模式唯一的
	// 结果回收入口，spawn 已常驻 ⇒ 按「常驻不得给延迟工具的领域凑部分答案」铁律
	// 必须同处常驻。由 verify-tool-tiering A1 守住。
	"collect_subagent_result",
	// gen（用户确认后当轮即用）
	"run_image_generation",
	"run_video_generation",
	"run_text_generation",
	// 被删历史（2026-10-17 prompt 节点下线）：run_prompt_generation 曾常驻于此（不带引号，理由同上）。
	"run_audio_generation",
	// 2026-11-25 视频时间线：skill 正文逐字点名三工具；按 A1 必须在常驻集。
	"video_timeline_create",
	"video_timeline_edit",
	"video_timeline_render",
	// 2026-12-31 帧截取：skill 正文按名点名；write_light（零付费读操作），按 A1 常驻。
	"video_frame_capture",
	"cancel_generation",
	// 交互与元
	"ask_user",
	"load_skill",
	"tool_search",
]);

/** 工具装配结果（对齐 vendor 官方 Dynamic Tool Loading 的两件套）。 */
export interface ToolEnsemble {
	/** 注册进 harness config.tools 的全集。enabled 时 = 原工具 + tool_search（延迟工具在内）。 */
	registered: LnkpiTool[];
	/** 初始 activeToolNames。enabled 时 = 常驻集 + tool_search；off 时 = 全量（现状语义）。 */
	activeToolNames: string[];
}

/**
 * tool_search 的会话级可见性钩子。只收窄**候选池与目录**，不碰打分/阈值/激活语义：
 * - `isToolVisible`：按 sessionId 过滤延迟工具（授权缓存未放行的工具既不进目录，也不参与匹配）；
 * - `onBeforeSearch`：搜索前的可选钩子（宿主用来同步授权缓存），不传则无副作用。
 *
 * 默认值为空对象 ⇒ 老行为逐字节不变。宿主可在 bootstrap 期用 {@link setToolVisibility}
 * 注册一次全局钩子（SessionManager 内部装配 ensemble，无法逐调用点传参）。
 */
export interface ToolVisibility {
	isToolVisible?: (sessionId: string, toolName: string) => boolean;
	onBeforeSearch?: (sessionId: string, userId?: string) => void | Promise<void>;
	/**
	 * P1-1（spec 2026-12-07-plan-gate-state-disclosure-design.md）：plan-pending 态查询。
	 * 仅用于 miss 文案的诚实披露——告诉模型「常驻工具因方案待确认被门禁临时隐藏，
	 * tool_search 搜不到它们」。宿主从既有 isPlanPending(sessionId) 派生（禁造数）。
	 * 默认缺失 ⇒ 老行为逐字节不变。只影响文案，不碰打分/阈值/激活语义。
	 *
	 * ⭐ L1（spec 2026-12-13-gate-before-tool-only-design.md §4.2）：新增 `narrowed`
	 * ——「工具是否真被物理摘除」。L1 常态下常驻工具**从未被移除**（只是被门禁挡住），
	 * 此时说「临时隐藏/搜不到」就是**错的** ⇒ miss 文案必须按 `narrowed` 分支。
	 * 回滚态（窄化 on）下工具确实被摘 ⇒ 旧措辞才是事实。
	 */
	getGateState?: (sessionId: string) => { pending: boolean; narrowed?: boolean };
}

let defaultVisibility: ToolVisibility = {};

/**
 * bootstrap 期注册全局可见性钩子。2026-12-07 起为**合并语义**：只覆盖传入的键，
 * 未传的键保留——支持「先注册 getGateState（plan-pending），connectors 块再叠加
 * grants 钩子」两阶段装配，后注册不吞前序钩子。
 * 复位用 `setToolVisibility({ isToolVisible: undefined, onBeforeSearch: undefined, getGateState: undefined })`；
 * 传空对象 `{}` 不动已有钩子（与旧「空对象=全可见」的语义差异仅在多次调用时体现）。
 */
export function setToolVisibility(visibility: ToolVisibility): void {
	defaultVisibility = { ...defaultVisibility, ...visibility };
}

/**
 * 装配工具分层。注意与 0.0.30 前的 splitTools 的本质区别：
 * 延迟工具**留在 registered 里**（generation.ts 只发 active 的 schema，
 * 注册不等于下发；而 vendor ai 层的 deferred 机制要求工具在 config.tools 里才可能生效）。
 *
 * `onSearch`：搜索语义观测回调（hit/miss/empty + 激活数），host 用来喂 metrics；
 * 不传则不打点（纯函数行为不变）。
 */
export function buildToolEnsemble(
	tools: LnkpiTool[],
	enabled: boolean,
	onSearch?: (outcome: "hit" | "miss" | "empty", activated: number, gatePending?: boolean) => void,
	visibility: ToolVisibility = defaultVisibility,
): ToolEnsemble {
	if (!enabled) {
		return { registered: tools, activeToolNames: tools.map((t) => t.name) };
	}
	const deferred = tools.filter((t) => !ALWAYS_ON_TOOL_NAMES.has(t.name));
	const alwaysNames = tools.filter((t) => ALWAYS_ON_TOOL_NAMES.has(t.name)).map((t) => t.name);
	if (deferred.length === 0) {
		return { registered: tools, activeToolNames: alwaysNames };
	}
	const loader = createLoadToolsTool(deferred, onSearch, visibility);
	return {
		registered: [...tools, loader],
		activeToolNames: [...alwaysNames, loader.name],
	};
}

/**
 * tool_search 元工具（官方 search_tools 语义，对齐 Anthropic tool_search_tool / Claude Code ToolSearch）：关键词搜索延迟目录 → 命中即激活。
 * 激活 100% 走 vendor 原生：结果携带 addedToolNames，tool-placement 自动并入
 * activeToolNames 并广播 config_update，自该转录点起持续可用（host 不碰运行态）。
 * `onSearch`：可选观测回调（hit/miss/empty + 激活数），host 喂 metrics 用。
 */
/**
 * 命中阈值：**只有 name/label/summary 级命中才算数**（权重 ≥ 2）。
 * 目的：防止「英文 description 里恰好有这个词」造成的误激活——实测 query "undo" 会撞上
 * redo 描述里的 "undo stack"（`tool-capability-catalog.md` 发现 C）。
 * description 只作弱信号：权重 1，单独命中不足以激活。
 */
const MATCH_MIN_SCORE = 2;

/**
 * **相对阈值**：查询越长，要求的证据量越高（`max(2, ceil(gram数 × 0.3))`）。
 *
 * 起因（2026-10-06 生产取证，非单测）：用镜像里的真实 dist 跑断言，`query="把刚才的编辑撤销掉"`
 * 返回 `[undo, redo]` —— 通用词「编辑」命中了 `redo` 的**中文 label**「重做画布编辑」。
 * 单测没抓到是因为替身 `label = name`（英文），**这是假绿**。
 *
 * 为什么按长度缩放：绝对阈值下，查询越长、2-gram 偶然命中的工具越多（每个命中都够 2 分）。
 * 相对阈值让「长查询必须命中更多片段」，把只靠一个通用词命中的工具排除。
 * 阈值抬高只会退化为 miss（返回完整目录、不激活），不会造成新的误激活 ⇒ 方向安全。
 */
const MATCH_RELATIVE_RATIO = 0.3;

/** 字段权重（英文 token）：工具名最可信，label/summary 次之，description 最弱。 */
const FIELD_WEIGHTS = { name: 3, label: 2, summary: 2, description: 1 };

/**
 * **中文 gram 命中任意字段都记 2 分**（不看字段权重）。
 * 理由：中文本往往只写在 label 或 summary 里，但老工具/替身可能只有 description 带中文 ——
 * 按 description 的英文权重（1）算会低于阈值 2，把原本能搜到的中文查询打回 miss。
 * 而误激活风险只来自**英文**短词撞 description（"undo" vs redo 描述里的 "undo stack"），
 * 那条由 FIELD_WEIGHTS.description=1 + 阈值兜住。
 */
const CJK_GRAM_SCORE = 2;

/**
 * query → 匹配单元（grams）。
 * ① 空格分词保留（"duplicate undo" 的多关键词 OR 语义）；
 * ② **中文 token 再切 2-gram** —— 中文查询通常没有空格，整句直接 `includes` 必然 miss。
 *    实测（2026-10-06）：「撤销」hit，而「撤销操作」「把刚才的编辑撤销掉」全 miss ⇒
 *    用户话术稍长就搜不到，miss 后虽返回完整目录但已白白消耗一轮。
 */
function toSearchGrams(q: string): string[] {
	const grams = new Set<string>();
	for (const token of q.split(/\s+/).filter(Boolean)) {
		grams.add(token);
		for (const seg of token.match(/[\u4e00-\u9fff]+/g) ?? []) {
			if (seg.length === 1) {
				grams.add(seg);
				continue;
			}
			for (let i = 0; i + 2 <= seg.length; i++) grams.add(seg.slice(i, i + 2));
		}
	}
	return [...grams];
}

/** 加权打分：命中的 gram 数 × 所在字段权重，累加（同一 gram 在同一字段只算一次）。 */
function scoreTool(tool: LnkpiTool, grams: string[]): number {
	const fields: Array<[string, number]> = [
		[tool.name, FIELD_WEIGHTS.name],
		[tool.label ?? "", FIELD_WEIGHTS.label],
		[tool.summary ?? "", FIELD_WEIGHTS.summary],
		[tool.description ?? "", FIELD_WEIGHTS.description],
	];
	let score = 0;
	for (const [text, weight] of fields) {
		const hay = text.toLowerCase();
		for (const g of grams) {
			if (!hay.includes(g)) continue;
			score += /[\u4e00-\u9fff]/.test(g) ? CJK_GRAM_SCORE : weight;
		}
	}
	return score;
}

export function createLoadToolsTool(
	deferred: LnkpiTool[],
	onSearch?: (outcome: "hit" | "miss" | "empty", activated: number, gatePending?: boolean) => void,
	visibility: ToolVisibility = {},
): LnkpiTool {
	return {
		tier: "skill",
		name: "tool_search",
		label: "搜索并加载工具",
		description:
			"按关键词搜索当前未加载（schema 不可见）的工具，并把命中的工具加载为可直接调用。" +
			"当用户需要的能力不在你现有工具列表里时，先用本工具搜索再行动；" +
			"query 支持工具名片段或用途关键词（中英文均可，如 memory、grid、整理、undo）；" +
			"可以直接写中文整句（如「把刚才的操作撤销掉」），不必拆成单词。",
		parameters: Type.Object({
			query: Type.String({ minLength: 1, description: "关键词（工具名片段或用途描述）" }),
		}),
		execute: async (_id, p: { query: string }, _onUpdate, tc?: LnkpiToolContext) => {
			const sessionId = tc?.sessionId ?? "";
			await visibility.onBeforeSearch?.(sessionId, tc?.userId);
			// 可见性只收窄候选池；打分/阈值/激活语义保持逐字不变。
			const pool = visibility.isToolVisible
				? deferred.filter((t) => visibility.isToolVisible!(sessionId, t.name))
				: deferred;
			const catalog = pool.map((t) => `- ${t.name}：${toolSummary(t)}`).join("\n");
			const q = (p?.query ?? "").trim().toLowerCase();
			// 空查询：不给激活，只给目录——模型据此换关键词或点名加载。
			if (!q) {
				onSearch?.("empty", 0);
				return {
					content: [{ type: "text", text: `query 不能为空。可选工具目录：\n${catalog}` }],
					details: { loaded: [] as string[] },
				};
			}
			const grams = toSearchGrams(q);
			const threshold = Math.max(
				MATCH_MIN_SCORE,
				Math.ceil(grams.length * MATCH_RELATIVE_RATIO),
			);
			const matches = pool
				.map((t) => ({ tool: t, score: scoreTool(t, grams) }))
				.filter((r) => r.score >= threshold)
				.sort((a, b) => b.score - a.score)
				.map((r) => r.tool);
			// 未命中：返回目录（名字+摘要）但不激活——模型下一步可以点名再搜或换词。
			// 2026-11-05 事故守卫：目录 dump 会诱导模型直接调用 → vendor「Tool X is unavailable」
			// 硬错误，必须声明「目录仅供参考、直接调用不可用、需带名字再搜一次激活」。
			// 2026-12-07 P1-1 诚实性修正（会话 cmxcr3jkh005fn701jzmz9ah4）：
			//   ① 目录是**延迟池**，不含常驻工具——旧文案称「完整目录」是语义错误；
			//   ② plan-pending 时点名披露「upsert_media_node/set_node_text 等常驻工具
			//      被门禁临时从工具列表移除、tool_search 无法找回」，消除「平台没有此工具」
			//      的错误推断（本次事故 18 次无效搜索 + 输出「工具不可用」的直接来源）。
			if (matches.length === 0) {
			const gateState = visibility.getGateState?.(sessionId);
			onSearch?.("miss", 0, gateState?.pending);
			// ⭐ L1：文案按「工具是否真被物理摘除」分支——L1 常态下常驻工具**仍在列表**
			// （只是被门禁挡住），说「临时隐藏/搜不到」就是错的（会让模型去找一个它
			// 其实调得到、或误判平台没有的工具）。窄化回滚态下工具确实被摘 ⇒ 旧措辞。
			const gateHint = gateState?.pending
				? gateState.narrowed
					? `\n注意：当前处于方案待确认态，写画布与生成类常驻工具（如 \`upsert_media_node\`、\`set_node_text\`）` +
						`已被门禁**临时从工具列表移除**——它们是常驻工具，tool_search 只搜延迟工具目录，` +
						`无法找回它们。请等待确认卡点「开始执行」或重新 propose_plan，不要反复搜索。`
					: `\n注意：当前处于方案待确认态，写画布与生成类常驻工具（如 \`upsert_media_node\`、\`set_node_text\`）` +
						`**本来就在你的可用工具列表里**，不需要用 tool_search 搜索——` +
						`但它们当前被门禁**挡住**，调用会被拒绝。` +
						`请等待确认卡点「开始执行」或重新 propose_plan，不要反复搜索。`
				: "";
				return {
					content: [
						{
							type: "text",
							text:
								`没有匹配「${p.query.trim()}」的工具。${gateHint}` +
								`以下为延迟工具目录（不含常驻工具）仅供参考——如需使用其中某个，请带上它的名字` +
								`（或更贴近的关键词）再调一次本工具以激活：\n${catalog}`,
						},
					],
					details: { loaded: [] as string[] },
				};
			}
			const loaded = matches.map((t) => t.name);
			onSearch?.("hit", loaded.length);
			return {
				content: [
					{
						type: "text",
						text:
							`已加载 ${loaded.length} 个工具，本轮起可直接调用：` +
							matches.map((t) => `${t.name}（${toolSummary(t)}）`).join("；"),
					},
				],
				details: { loaded, unknown: [] },
				addedToolNames: loaded,
			};
		},
		// ⚠️ 工具对象构造点上的类型逃逸口共 **2** 处：本行 + `session-manager.ts:1533`
		// （后者把 AgentHarnessTool[] 收敛成 LnkpiTool[]，是有意 coerce，见该处既有注释）。
		// scripts/verify-tool-contract.ts 的 A3 断言以 **2** 为基线计数，新增即红。
		// 清理属存量整改，spec §2 明确不做。
		// ⚠️ 本注释刻意不写出 cast 的类型字面量：按该字面量grep 会把注释一起命中，
		// 写出来会让 Task 9 的机检数出第 3 处。
	} as LnkpiTool;
}
