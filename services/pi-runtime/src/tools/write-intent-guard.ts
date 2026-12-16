/**
 * 写工具「意图保真」参数守卫（spec 2026-12-16-canvas-write-content-contract-design.md §4 闸门一）。
 *
 * ## 为什么不是「全量 additionalProperties: false」
 *
 * 上游 pi 的 `validateToolArguments`（`vendor/…/packages/ai/src/utils/validation.ts:317`）确实会
 * 拒绝未声明字段 —— 只要 schema 开 `additionalProperties: false`。但**全量开启不可行**：
 * 生产取证（近 3000 次 tool_call，2026-12-16）显示模型在大量工具上会附带未声明字段，
 * 全量 strict 会把约 9% 的**正常意图**从「成功」变成「当场失败」，属生产级行为变更。
 * 实测样例：`set_node_generation_params` 的 `aspectRatio×5 duration×10 resolution×6 videoModel×5`、
 * `propose_generation` 的 `caption×8 instruction×11 scripts×12` —— 这些多数是
 * camelCase / 近义字段的**真实漂移**，当前被静默忽略（这本身是缺陷），
 * 但「全部改成硬失败」的风险大于收益。
 *
 * ## 本守卫的定位：救回意图，不制造失败
 *
 * 落点用**上游原生机制** `prepareArguments`（`vendor/…/packages/agent/src/harness/execution/tools.ts:88`）：
 * 它在 `validateToolArguments` **之前**执行；上游自身的 `prepareEditArguments`
 * （`vendor/…/packages/agent/src/harness/tools/edit.ts:55`）正是用它做旧参数形态兼容。
 * 本仓既有先例：`canvas-write.ts` 的 `sanitizeSidebarAttachmentsArg`（RB-D2）。
 * ⇒ **不新造协议**，只接线。
 *
 * 两段分工（与上游范式一致）：
 *   ① `prepareArguments`：**归一**（alias → canonical）。静默修好模型的漂移，零失败、零额外来回。
 *   ② `execute` 入口：**跨工具错投**才抛错（错误 ⇒ `invalid_arguments` ⇒ 回喂模型自愈）。
 *
 * ## 别名表的数据来源：生产取证，不是猜的
 *
 * 2026-12-16 生产取证（近 3000 次 tool_call）观测到的真实漂移：
 *
 *   upsert_media_node:          type×8              （应为 target_type）
 *   set_node_text:              text×1 target_type×1 title×14
 *   set_node_generation_params: aspectRatio×5 duration×10 resolution×6 videoModel×5
 *                                generate_audio×5 guideSceneId×5 emotion×2
 *   propose_generation:         model×2 prompt×2 video_mode×2
 *   focus_node / get_node:      node_idx×40 / node_idx×163
 *
 * 这些字段当前被**静默忽略** ⇒ 模型意图蒸发 ⇒ agent 以为设了其实没设。
 *
 * ## 镜像约束（重要）
 *
 * ⛔ pi-runtime 的依赖面**刻意不含 `@lnkpi/shared`**（见 services/pi-runtime/package.json）——
 * 加进来会拖入整个 zod 依赖树并改镜像构建链（既有先例：canvas-group.ts 的 GROUP_COLOR_KEYS）。
 * ⇒ `scripts/verify-tool-args-drift.ts` 侧的扫描逻辑是**镜像**而非 import；
 * 两份别名表的一致性由 `tool-field-aliases.contract.test.ts` 断言，防漂移。
 *
 * ## 判据有效性（防假绿）
 *
 * 本文件是**替身**（它自己重写了一遍「参数归属」逻辑）⇒ 判据必须打在**真实生产路径**上：
 * `canvas-write-contract.test.ts` 调用**真实的工具 execute**，
 * 断言真实抛出的错误消息，而不是断言本文件的内部函数。
 */

/** 别名 → 规范名。键是规范参数名，值是模型实际会传的别名。 */
export const TOOL_FIELD_ALIASES: Readonly<Record<string, readonly string[]>> = {
	// 媒体节点类型：模型常写 type / targetType
	target_type: ['type', 'targetType', 'node_type'],
	// 节点 id：模型常写 node_idx / nodeId / id
	node_id: ['node_idx', 'nodeIdx', 'nodeId', 'id', 'nodeid'],
	// 画布节点标题
	title: ['node_title', 'nodeTitle'],
	// 节点正文
	content: ['text', 'body', 'node_content'],
	// 图片宽高比
	image_aspect: ['aspectRatio', 'aspect_ratio', 'img_aspect'],
	// 图片分辨率
	image_resolution: ['resolution', 'img_resolution'],
	// 图片张数
	image_count: ['count', 'num_images', 'n_images'],
	// 视频宽高比
	video_aspect: ['aspectRatio', 'aspect_ratio', 'video_aspect_ratio'],
	// 视频分辨率
	video_resolution: ['resolution', 'video_res'],
	// 视频时长
	video_duration: ['duration', 'video_seconds', 'seconds'],
	// 视频模型
	video_model: ['videoModel', 'model'],
	// 视频音频轨
	video_generate_audio: ['generate_audio', 'generateAudio'],
	// 音频速度
	audio_speed: ['speed', 'audioSpeed'],
	// 音频情感
	audio_emotion: ['emotion'],
	// 引导场景 id
	guide_scene_id: ['guideSceneId', 'guide_scene'],
	// 参考顺序
	ref_order: ['refOrder', 'refs', 'order'],
}

/**
 * 跨工具错投表：工具名 → { 该工具上出现的参数 ⇒ 应改用的工具 }。
 *
 * 只收**生产上真实观测到**的错投（`set_node_text` 带 `title`×14），
 * 且只收「另一个工具**独有**且本工具**不能**表达」的参数 ⇒ 不臆造。
 */
export const CROSS_TOOL_MISROUTES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	// 改标题的正规入口是 update_node（其 description 明写 "Update an existing canvas node's title"）。
	// 生产观测：set_node_text 带 title×14 —— 当前静默丢弃（标题没改成，模型却以为改了）。
	set_node_text: { title: 'update_node' },
}

/** 别名归一的结果。 */
export interface NormalizedArgs {
	args: Record<string, unknown>
	/** 被归一的字段（原名 → 规范名）。 */
	renamed: Array<{ from: string; to: string }>
}

/**
 * 把模型传的参数按别名表归一到规范名。
 *
 * 归一**只在「规范名尚未出现」时生效** ⇒ 模型已传规范名时别名不覆盖它
 * （显式值优先于别名，避免静默改写模型显式意图）。
 */
export function normalizeFieldAliases(args: unknown, canonical: readonly string[]): NormalizedArgs {
	const out: Record<string, unknown> = {}
	const renamed: Array<{ from: string; to: string }> = []
	if (!args || typeof args !== 'object' || Array.isArray(args)) {
		return { args: {}, renamed }
	}
	const src = args as Record<string, unknown>
	const canonicalSet = new Set(canonical)

	// 第一遍：先放规范名与未知名
	for (const [k, v] of Object.entries(src)) {
		if (canonicalSet.has(k)) out[k] = v
	}
	// 第二遍：别名归一（规范名缺席时才生效）
	for (const [k, v] of Object.entries(src)) {
		if (canonicalSet.has(k)) continue
		const target = Object.entries(TOOL_FIELD_ALIASES).find(([, aliases]) => aliases.includes(k))?.[0]
		if (!target) continue
		if (!canonicalSet.has(target)) continue // 该工具没有这个规范参数 ⇒ 不是别名
		if (target in out) continue // 规范名已存在 ⇒ 不覆盖
		out[target] = v
		renamed.push({ from: k, to: target })
	}
	return { args: out, renamed }
}

/**
 * 检测跨工具错投：模型给本工具传了「另一个工具独有」的参数。
 *
 * 返回第一条错投（足以让模型自愈；多条同报也无害，但一条更聚焦）。
 */
export function detectCrossToolMisroute(
	args: unknown,
	toolName: string,
): { param: string; useTool: string } | null {
	const misroutes = CROSS_TOOL_MISROUTES[toolName]
	if (!misroutes) return null
	if (!args || typeof args !== 'object' || Array.isArray(args)) return null
	const src = args as Record<string, unknown>
	for (const [param, useTool] of Object.entries(misroutes)) {
		if (param in src && src[param] !== undefined && src[param] !== null) {
			return { param, useTool }
		}
	}
	return null
}

/** 错投时的报错文案（回喂模型，必须说清「正确入口是什么」）。 */
export function misrouteMessage(toolName: string, param: string, useTool: string): string {
	return (
		`${toolName} 不接受参数 "${param}"。` +
		`改节点标题请用 ${useTool}(node_id=..., title=...)；` +
		`${toolName} 只改节点的 prompt / content / format。`
	)
}
