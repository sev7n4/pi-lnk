import { readStringField } from "../hook-contract.js";

/**
 * 图生视频 prompt 契约纠偏（spec §5.2 主杠杆 B）。
 *
 * 铁律（skills/drama-motion-video）：「图管外观，prompt 管时间」——参考图已定义
 * 主体/构图/光线/风格，prompt 只写「什么在变」。重述静帧外观会诱导模型重新
 * 解释这一帧，是低质运动提示词的头号根因。
 */
export const VIDEO_MOTION_CONTRACT_REMINDER =
	"【图生视频 prompt 契约】有参考时 prompt 第一行必须是 header「对象引用段：」，其下每行 名称(refKey)=职责，一槽一职，例如 角色A(I1)=身份锚点/场景C(I3)=定场/参考视频(V1)=运镜；" +
	"(I1) 是画布 refKey，@I1 是侧栏芯片 key，不要混写，T1 不进视频模型；禁 (P1, image-xxx) 逗号括号清单（missing_object_slot_section 硬拒）。" +
	"随后只写运动：① 一个运镜（方向与速度）② 一个主体主导动作 ③ 必要环境次运动 ④ 禁止项（变形/新增物体/崩坏）。" +
	"检查 prompt 是否复述静帧外观，若是请在 propose 前用 upsert_media_node 改写为纯运动描述。";

/**
 * 专业模板语义质量提醒（2026-12-01）：机器只提醒，不判审美质量、
 * 不改工具 args、不拦截 proposeGeneration。
 */
export const VIDEO_PRESET_QUALITY_REMINDER =
	"【专业模板质量提醒】label 必须逐字来自 list_video_prompt_presets 的权威清单，不得自造或改写；" +
	"避免只写高级感/电影感/氛围感；风格与配色不要重复占位；" +
	"只写变化不要重述静帧外观；相机要写景深/畸变/运动稳定性而非只列器材；" +
	"one continuous take 不要塞入多动作抢注意力。";

/** upsert_media_node 落成 video 节点时返回纠偏文本；其余形态一律 null（不猜）。 */
export function videoContractReminder(args: unknown): string | null {
	// ⚠️ 字段名是 target_type（canvas-write.ts 的参数 schema），不是 type。
	const type = readStringField(args, "target_type", "after_tool.args");
	if (!type.ok || type.value !== "video") return null;
	// 根治 P2/D6：生产取证第 1 次 set_video_prompt_preset 报「节点不存在」——
	// 调用顺序与 node_id 来源必须在此刻讲清，晚讲一轮多烧一次失败。
	return (
		VIDEO_MOTION_CONTRACT_REMINDER +
		" 下一步：若 attach 了参考图先 apply-sidebar-attachments 绑定；然后先 list_video_prompt_presets 拿权威 label，" +
		"再用 set_video_prompt_preset（node_id 用本次返回的节点 id）落模板，最后写全 prompt 并 propose_generation。"
	);
}

/**
 * 把纠偏段拼到工具结果末尾（spec §5.2 接线纯函数）。
 *
 * 只加文本，不改写 args、不拦截工具；调用方（index.ts 合并 after_tool listener）
 * 负责把**截断后**的 content 传入，保证纠偏段在截断后仍可见。
 * 无需纠偏时返回同长度新数组（调用方据 length 判断是否需要 patch）。
 */
export function appendVideoContract<T extends { type: string }>(
	content: readonly T[],
	toolName: string,
	isError: boolean,
	args: unknown,
): T[] {
	if (toolName !== "upsert_media_node" || isError) return [...content];
	const reminder = videoContractReminder(args);
	if (!reminder) return [...content];
	// 文本块是合法 content block；T 是调用方（vendor ContentBlock）的元素类型，
	// 此处受控收窄以保持调用侧零 as（TS 无法从 {type:string} 约束证明子类型，需双跳）。
	return [
		...content,
		{ type: "text", text: reminder } as unknown as T,
		{ type: "text", text: VIDEO_PRESET_QUALITY_REMINDER } as unknown as T,
	];
}
