/**
 * 角色卡 CRUD 六工具（spec 2026-12-29-character-card-lock-design §6.1）。
 *
 * 角色卡 = 1 张四格三视图合成图（turnaroundUrl）+ 1 个音色（voiceProfileId），
 * 全部转发到 Nest `/agent/internal/character-cards/*`，本模块零业务规则、零付费生成。
 * 六工具全在延迟集，靠 tool_search 搜「角色卡」发现（A1：skills / prompt 禁字面点名）。
 */
import { Type } from "typebox";
import type { LnkpiTool, LnkpiToolContext } from "./types.js";
import type { NestClient } from "./nest-client.js";

const PREFIX = "/agent/internal/character-cards";

const SnapshotSchema = Type.Object({
	turnaroundUrl: Type.String({ description: "唯一一张四格三视图合成图 URL（近景+正/侧/背，2:1）" }),
	turnaroundSource: Type.Optional(
		Type.Object({
			source: Type.Union([Type.Literal("generated"), Type.Literal("upload")]),
			sourceNodeId: Type.Optional(Type.String()),
			assetId: Type.Optional(Type.String()),
		}),
	),
	anchorPhrase: Type.String({ minLength: 50, description: "不可拆的整串角色锚定短语（至少 50 字）" }),
	immutableTraits: Type.Object({}, { additionalProperties: true, description: "辨识度三件套 / 色板等不可变项" }),
	voiceProfileId: Type.String({ minLength: 1, description: "VoiceStudio 已登记音色 profileId" }),
});

export function buildCharacterCardTools(client: NestClient): LnkpiTool[] {
	const call = async (op: string, args: Record<string, unknown>, tc?: LnkpiToolContext) => {
		const userId = tc?.userId ?? (args?.userId ? String(args.userId) : "");
		const body = { ...args, userId };
		const res = (await client.post(`${PREFIX}/${op}`, body)) as { code?: number; message?: string; data?: unknown } | null;
		return res?.data ?? res;
	};
	const text = (data: unknown) => JSON.stringify(data ?? {}, null, 2);

	return [
		{
			tier: "read",
			name: "character_card_list",
			label: "列出角色卡",
			summary: "查询用户级角色卡库（含版本与绑定数）",
			description: "列出当前用户的角色卡资产库，支持按状态筛选。角色卡 = 1 张四格三视图合成图 + 1 个音色；不触发付费生成。",
			parameters: Type.Object({
				status: Type.Optional(Type.String({ description: "draft | active | archived，缺省查全部" })),
			}),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("list", p, tc)) }],
			}),
		},
		{
			tier: "read",
			name: "character_card_get",
			label: "查看角色卡详情",
			summary: "读取角色卡全版本与影响面告知",
			description: "读取指定角色卡的不可变版本链与当前引用影响面（多少节点/Story 锁定旧版本）。",
			parameters: Type.Object({ cardId: Type.String({ description: "角色卡 id" }) }),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("get", p, tc)) }],
			}),
		},
		{
			tier: "write_light",
			name: "character_card_create",
			label: "创建角色卡",
			summary: "用一张三视图图与一个音色创建用户级角色卡",
			description: "登记一张四格三视图合成图 URL 与一个已登记 VoiceStudio profileId，创建用户级角色卡 v1。本工具不触发付费出图或克隆音色。",
			parameters: Type.Object({
				name: Type.String({ minLength: 1, description: "角色名" }),
				alias: Type.Optional(Type.String()),
				snapshot: SnapshotSchema,
			}),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("create", p, tc)) }],
			}),
		},
		{
			tier: "write_light",
			name: "character_card_update",
			label: "更新角色卡（追加新版本）",
			summary: "追加不可变新版本 vN，保留旧绑定原版本",
			description: "更新角色卡名称或追加新版本（新三视图图 / 新音色 / 新锚定短语）。既有版本行永不改写，已绑定节点仍锁旧版本。",
			parameters: Type.Object({
				cardId: Type.String(),
				name: Type.Optional(Type.String()),
				alias: Type.Optional(Type.String()),
				snapshot: Type.Optional(SnapshotSchema),
			}),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("update", p, tc)) }],
			}),
		},
		{
			tier: "destructive",
			name: "character_card_delete",
			label: "归档或删除角色卡",
			summary: "有绑定仅归档，零绑定才物理删除",
			description: "删除角色卡：若仍被节点绑定则只归档（返回影响面告知），零绑定才物理删除。不自动标记过期、不自动重跑付费生成。",
			parameters: Type.Object({ cardId: Type.String() }),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("delete", p, tc)) }],
			}),
		},
		{
			tier: "write_light",
			name: "character_card_bind",
			label: "绑定角色卡到画布节点",
			summary: "把指定版本锁到节点 primary 或 cast:<角色> 槽",
			description: "把角色卡的某个不可变版本绑定到画布节点槽位（primary 或 cast:<角色名>）。绑定后生成请求由服务端确定性注入该版本的三视图图与音色，agent 不可覆盖。",
			parameters: Type.Object({
				sessionId: Type.String(),
				nodeId: Type.String(),
				slot: Type.Optional(Type.String({ description: "primary | cast:<roleName>，缺省 primary" })),
				cardVersionId: Type.String(),
			}),
			execute: async (_id, p: Record<string, unknown>, _u, tc) => ({
				details: {},
				content: [{ type: "text", text: text(await call("bind", p, tc)) }],
			}),
		},
	];
}
