# P2-c 写手子 run（writer profile）+ 连续性审校 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `spawn_subagent` 支持 writer profile（写面白名单 + 独立三件套），新增确定性工具 `check_continuity`，skill 写手协议升级 0.9.0——server 零新编排服务。

**Architecture:** runtime 内扩展 C4 子代理机制：`SubagentRunOpts.profile` 贯穿 spawn 工具 → coordinator → `runSubagent` → build() 白名单过滤分支；`check_continuity` = runtime 只读工具（nest-client 代理）→ server `/agent/internal/check-continuity` → shared 纯函数。子会话本就是干净空会话（build 不传 session），上下文最小集由 spawn task 写作单承载（无需 fork 裁剪——v2 评审后的第三次修正，实测 `session-manager.ts:3757` 注释证实）。

**Tech Stack:** TypeScript / NestJS（server）/ pi-runtime（vendor lane + tool ensemble）/ vitest / prisma

**Spec:** `docs/superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md`（v2）+ 评审 `docs/discussion/2027-01-01-p2c-spec-review-agent-engineering.md`

## Global Constraints

- writer 白名单 = `todo_write / get_node / set_node_text / upsert_media_node / check_continuity`（逐字，AC-1 静态契约钉住；付费生成工具 / spawn_subagent / ask_user 永不进）。
- writer 三件套：TTL `10 * 60_000` / turn budget `40`；**并发与 explore 共享全局 `SubagentSlots`（全局 2）**，不建新池。
- explore（缺省 profile）行为**逐项零回归**：白名单/三件套/单据字段不变（AC-3）。
- 判据纪律：每条判据打在「缺陷真实发生的代码路径」；`check_continuity` 账本缺失/误形态必须显式失败（`ledgerMalformed`），禁止 vacuously 通过。
- 提交前 `tsc --noEmit`（shared / server / pi-runtime 各一次）；vitest 用 `NODE_OPTIONS= ./node_modules/.bin/vitest`（worktree 根）或 `apps/server/node_modules/.bin/vitest`（server 包）。
- 变更面不含 web、不含 creation-chain runner（A2 红线区零触碰）。
- 子会话工具集 = **注册面 ∩ profile 白名单**（`this.tools.filter`），白名单里的名字若未注册则自然缺席（幽灵工具测试钉住漂移）。

## Review Focus

1. **写手调付费生成工具**：白名单是唯一防线——期望「工具不在 declared 集，模型看不见」（非 before_tool 拦截）。测试：Task 2 AC-1 幽灵工具用例。
2. **账本节点不存在 / 标题误形态（`EP01 流水` 前缀）**：期望 `ledgerMalformed` 显式失败而非空差异。测试：Task 1 `ledger_not_found` / `ledger_malformed` 用例。
3. **explore profile 回归**：老调用（无 profile 参数）必须与现状逐字节等价。测试：Task 3 零回归用例。
4. **profile 非法值**（如 `"boss"`）：期望 fail-closed 拒绝 spawn（非静默当 explore）。测试：Task 4 schema 枚举拒绝。
5. **写手 TTL 到点仍在写**：期望 status=timeout + 已写内容保留（画布写是真实副作用，不回滚）——主会话按回执裁决重入。测试：Task 3 超时语义用例。

---

### Task 1: shared 连续性比对纯函数

**Files:**
- Create: `packages/shared/src/continuity-check.ts`
- Test: `packages/shared/src/continuity-check.test.ts`
- Modify: `packages/shared/src/index.ts`（export）

**Interfaces:**
- Produces: `checkContinuity(scriptText: string, ledgerText: string, roster: string[]): ContinuityCheckResult`；`type ContinuityCheckResult = { ok: true; missingCharacters: string[]; brokenPromises: string[]; unknownEntities: string[] } | { ok: false; code: "ledger_malformed"; detail: string }`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from "vitest";
import { checkContinuity } from "./continuity-check.js";

const LEDGER = [
	"# 本集流水 · EP01 · 测试剧",
	"## 分场清单", "- 场1：出租屋夜",
	"## 与大纲出入", "- 无",
	"## 人物状态", "- 林晚（在场，重伤）",
	"## 已发生事件", "- 林晚被绑架",
	"## 待兑现承诺", "- [EP02] 林晚必须反击",
].join("\n");

describe("checkContinuity", () => {
	it("人名缺席：账本在场人物未出现在剧本正文", () => {
		const r = checkContinuity("场面一片混乱，反派狞笑。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.missingCharacters).toEqual(["林晚"]);
	});
	it("承诺断裂：标注本集兑现的条目正文无可关联文本", () => {
		const r = checkContinuity("林晚站在天台。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.brokenPromises).toEqual(["林晚必须反击"]);
	});
	it("全零差异负例：剧本覆盖人物与承诺", () => {
		const r = checkContinuity("林晚掐住绑匪的手腕，一笔一笔讨回来。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.missingCharacters).toEqual([]), expect(r.brokenPromises).toEqual([]);
	});
	it("账本缺失：空文本显式失败，不返回空差异", () => {
		const r = checkContinuity("任意正文", "", ["林晚"]);
		expect(r).toEqual({ ok: false, code: "ledger_malformed", detail: expect.stringContaining("ledger_not_found") });
	});
	it("五小节缺失：标题在但小节不全 ⇒ malformed", () => {
		const r = checkContinuity("正文", "# 本集流水 · EP01 · 测试剧\n## 分场清单\n- 场1", ["林晚"]);
		expect(r.ok).toBe(false);
	});
	it("unknownEntities：正文首现人名不在名录", () => {
		const r = checkContinuity("赵青推门而入。林晚抬头。", LEDGER, ["林晚"]);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.unknownEntities).toEqual(["赵青"]);
	});
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd packages/shared && NODE_OPTIONS= ./node_modules/.bin/vitest run src/continuity-check.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 最小实现**

```ts
/** P2-c 层① 确定性连续性比对（spec 2027-01-01-p2c §3.2）。
 *  只做文本可判定比对；时间线/知情状态交层② LLM rubric，不造数。
 *  判据纪律：账本缺失/五小节缺失 ⇒ ok:false（fail-closed），禁止空差异假绿。 */
export type ContinuityCheckResult =
	| { ok: true; missingCharacters: string[]; brokenPromises: string[]; unknownEntities: string[] }
	| { ok: false; code: "ledger_malformed"; detail: string };

const SECTIONS = ["分场清单", "与大纲出入", "人物状态", "已发生事件", "待兑现承诺"] as const;

function section(ledger: string, title: string): string {
	const m = ledger.match(new RegExp(`##\\s*${title}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|\\n#$|$)`));
	return m?.[1]?.trim() ?? "";
}

/** 「- [EPnn] 承诺文本」条目解析；无 EP 标记的条目视为无兑现断言，跳过（不造数）。 */
function promises(sectionText: string): { episode: string; text: string }[] {
	const out: { episode: string; text: string }[] = [];
	for (const line of sectionText.split("\n")) {
		const m = line.match(/^-?\s*\[(EP\d+)\]\s*(.+)$/);
		if (m) out.push({ episode: m[1], text: m[2].trim() });
	}
	return out;
}

export function checkContinuity(scriptText: string, ledgerText: string, roster: string[]): ContinuityCheckResult {
	const ledger = (ledgerText ?? "").trim();
	if (!ledger) return { ok: false, code: "ledger_malformed", detail: "ledger_not_found：上一集账本节点不存在或为空" };
	const missing = SECTIONS.filter((s) => !section(ledger, s));
	if (missing.length > 0)
		return { ok: false, code: "ledger_malformed", detail: `五小节缺失：${missing.join("/")}` };

	const present = section(ledger, "人物状态")
		.split("\n")
		.map((l) => l.match(/^-\s*([^\s（(]+)/)?.[1]?.trim() ?? "")
		.filter(Boolean);
	const missingCharacters = present.filter((n) => n && !scriptText.includes(n));

	const brokenPromises = promises(section(ledger, "待兑现承诺"))
		.filter((p) => !scriptText.includes(p.text))
		.map((p) => p.text);

	const unknownEntities = [...new Set(
		(roster?.length ? scriptText.match(new RegExp(`[${roster.join("")}\\u4e00-\\u9fa5]{2,4}`, "g")) ?? [] : [])
			.filter((n) => roster.length > 0 && !roster.some((r) => n === r || r.includes(n) || n.includes(r)) && scriptText.includes(n)),
	)].slice(0, 20);

	return { ok: true, missingCharacters, brokenPromises, unknownEntities };
}
```

- [ ] **Step 4: 跑测试确认通过**（同 Step 2 命令，Expected: PASS）

- [ ] **Step 5: export + commit**

`packages/shared/src/index.ts` 追加 `export * from "./continuity-check.js";`；`cd packages/shared && ./node_modules/.bin/tsc --noEmit` 绿后：
```bash
git add packages/shared/src/continuity-check.ts packages/shared/src/continuity-check.test.ts packages/shared/src/index.ts
git commit -m "feat(shared): checkContinuity 纯函数——账本五小节解析 + 三类可判定比对（fail-closed）"
```

### Task 2: runtime gate——WRITER profile（类型/白名单/三件套）

**Files:**
- Modify: `services/pi-runtime/src/gate/subagent.ts`（`SubagentRunOpts` L89-94 后扩 profile；`SUBAGENT_TOOL_WHITELIST` 旁加 writer 集）
- Test: `services/pi-runtime/src/gate/subagent.test.ts`（追加 describe）

**Interfaces:**
- Produces: `export type SubagentProfile = "explore" | "writer"`；`export const WRITER_TOOL_WHITELIST: ReadonlySet<string>`；`export const WRITER_TURN_BUDGET = 40`；`export const WRITER_TIMEOUT_MS = 10 * 60_000`；`export function isSubagentTool(name: string, profile: SubagentProfile = "explore"): boolean`；`SubagentRunOpts.profile?: SubagentProfile`

- [ ] **Step 1: 写失败测试**（追加到既有 describe 之后）

```ts
describe("P2-c writer profile", () => {
	it("幽灵工具：writer 白名单不含付费生成/嵌套/反问", () => {
		for (const banned of ["generate_video", "generate_image", "spawn_subagent", "ask_user", "resubmit_generate"]) {
			expect(isSubagentTool(banned, "writer")).toBe(false);
		}
	});
	it("writer 白名单五项全过", () => {
		for (const allowed of ["todo_write", "get_node", "set_node_text", "upsert_media_node", "check_continuity"]) {
			expect(isSubagentTool(allowed, "writer")).toBe(true);
		}
	});
	it("explore 缺省零回归：单参调用语义不变", () => {
		expect(isSubagentTool("get_canvas_summary")).toBe(true);
		expect(isSubagentTool("set_node_text")).toBe(false); // explore 仍只读
	});
});
```

- [ ] **Step 2: 确认失败** — Run: `cd services/pi-runtime && NODE_OPTIONS= ./node_modules/.bin/vitest run src/gate/subagent.test.ts`，Expected: FAIL（isSubagentTool 单参签名/未导出）

- [ ] **Step 3: 实现**（`gate/subagent.ts`）

```ts
export type SubagentProfile = "explore" | "writer";
export const WRITER_TOOL_WHITELIST: ReadonlySet<string> = new Set([
	"todo_write",
	"get_node",          // 账本/梗概定点复查
	"set_node_text",     // 改剧本/账本节点文字
	"upsert_media_node", // 新建账本/剧本 text 节点（targetType=text）
	"check_continuity",  // P2-c 确定性连续性自检（Task 5 注册）
]);
export const WRITER_TURN_BUDGET = 40;
export const WRITER_TIMEOUT_MS = 10 * 60_000;
export function isSubagentTool(name: string, profile: SubagentProfile = "explore"): boolean {
	return profile === "writer" ? WRITER_TOOL_WHITELIST.has(name) : SUBAGENT_TOOL_WHITELIST.has(name);
}
```
`SubagentRunOpts` 追加：
```ts
	/** P2-c：子代理 profile——explore（缺省，只读）/ writer（写面白名单 + 独立三件套）。 */
	profile?: SubagentProfile;
```

- [ ] **Step 4: 确认通过 + commit**

```bash
git add services/pi-runtime/src/gate/subagent.ts services/pi-runtime/src/gate/subagent.test.ts
git commit -m "feat(runtime): subagent profile 类型 + WRITER_TOOL_WHITELIST/三件套常量（explore 缺省零回归）"
```

### Task 3: session-manager runSubagent profile 分支

**Files:**
- Modify: `services/pi-runtime/src/session-manager.ts`（build opts L906 `subagentTools?: boolean` 旁加 `subagentProfile?`；ensemble 过滤 L1562-1569；runSubagent L3719 起的 build 调用与 timeout）
- Test: `services/pi-runtime/src/session-manager.subagent.test.ts`（追加）

**Interfaces:**
- Consumes: Task 2 的 `isSubagentTool(name, profile)` / `WRITER_TURN_BUDGET` / `WRITER_TIMEOUT_MS` / `SubagentRunOpts.profile`
- Produces: `runSubagent(piSessionKey, task, opts)` 接受 `opts.profile`；build opts 新键 `subagentProfile?: SubagentProfile`

- [ ] **Step 1: 写失败测试**

```ts
describe("P2-c writer profile 分支", () => {
	it("build 过滤：writer profile 只注册写手白名单 ∩ 已注册面", async () => {
		// 用既有测试的 fake 工具装配面（照本文件最邻近用例的 arrange 方式）：
		// 注册 todo_write/get_node/set_node_text/upsert_media_node/generate_video，
		// runSubagent(..., { profile: "writer" }) 后断言 entry.subagentToolNames
		// == ["todo_write","get_node","set_node_text","upsert_media_node"]（generate_video 不在）。
	});
	it("超时缺省按 profile：writer 10min / explore 5min（timer setTimeout 值断言）", async () => {
		// vi.useFakeTimers 下断言 setTimeout 第三参；写手传 WRITER_TIMEOUT_MS。
	});
	it("explore 零回归：不传 profile 时 subagentToolNames 与现值逐项相等", async () => {
		// 对照改前快照断言（白名单 16 项不变）。
	});
});
```
（实现者按本文件既有 fake harness/runner 模式展开 arrange——文件内最近似用例即为模板，不新造 mock 框架。）

- [ ] **Step 2: 确认失败** — Run: `cd services/pi-runtime && NODE_OPTIONS= ./node_modules/.bin/vitest run src/session-manager.subagent.test.ts`，Expected: FAIL

- [ ] **Step 3: 实现**（三处最小改动）

① build opts（L906 附近）：
```ts
	subagentTools?: boolean;
	/** P2-c：与 subagentTools 配合的 profile（缺省 explore）。 */
	subagentProfile?: SubagentProfile;
```
② ensemble 过滤（L1562 附近）：
```ts
	const profile = opts.subagentProfile ?? "explore";
	const toolEnsemble = opts.subagentTools
		? buildToolEnsemble(
				this.tools.filter((t) => isSubagentTool(t.name, profile)) as LnkpiTool[],
				false,
				undefined,
			)
		: this.getToolEnsemble();
```
③ runSubagent（timeout 缺省与 build 调用）：
```ts
		const profile = opts?.profile ?? "explore";
		const budgetMs = opts?.timeoutMs ?? (profile === "writer" ? WRITER_TIMEOUT_MS : SUBAGENT_TIMEOUT_MS);
		// timer setTimeout(...) 第一参不变，第二参由 SUBAGENT_TIMEOUT_MS 改为 budgetMs
		// build(...) 第 3770 行区域：subagentTools: true, subagentProfile: profile, turnBudgetLimit: profile === "writer" ? WRITER_TURN_BUDGET : SUBAGENT_TURN_BUDGET,
```

- [ ] **Step 4: 确认通过 + commit**

```bash
git add services/pi-runtime/src/session-manager.ts services/pi-runtime/src/session-manager.subagent.test.ts
git commit -m "feat(runtime): runSubagent/build 支持 writer profile（白名单过滤 + 独立三件套；explore 零回归）"
```

### Task 4: spawn 工具 profile 参数

**Files:**
- Modify: `services/pi-runtime/src/tools/spawn-subagent.ts`（parameters L53-60 加 profile；execute 透传 coordinator.tryRun opts）
- Test: `services/pi-runtime/src/tools/spawn-subagent.test.ts`（若不存在则新建，仿 collect 用例的最小 coordinator fake）

**Interfaces:**
- Consumes: `SubagentRunOpts.profile`（Task 2/3）
- Produces: spawn 工具入参 `profile?: "explore" | "writer"`（TypeBox 枚举，非法值 schema 层拒绝）

- [ ] **Step 1: 写失败测试**：fake runner 捕获 opts——`spawn_subagent({task:"x", profile:"writer"})` ⇒ runner 收到 `opts.profile==="writer"`；`profile:"boss"` ⇒ schema 校验失败（typebox Check），工具返回错误文本（fail-closed）。

- [ ] **Step 2: 确认失败** — `cd services/pi-runtime && NODE_OPTIONS= ./node_modules/.bin/vitest run src/tools/spawn-subagent.test.ts`

- [ ] **Step 3: 实现**

```ts
profile: Type.Optional(Type.Union([Type.Literal("explore"), Type.Literal("writer")], {
	description: "子代理 profile：explore（缺省，只读调研）/ writer（写面白名单：可写剧本/账本节点 + check_continuity 自检）",
})),
```
execute 内：`const profile = p?.profile === "writer" ? "writer" : "explore";` 并在 `coordinator.tryRun(...)` 的 opts 透传 `profile`。

- [ ] **Step 4: 确认通过 + commit**

```bash
git add services/pi-runtime/src/tools/spawn-subagent.ts services/pi-runtime/src/tools/spawn-subagent.test.ts
git commit -m "feat(runtime): spawn_subagent profile 参数（schema 枚举 fail-closed，透传 coordinator）"
```

### Task 5: check_continuity 工具（runtime 注册 + nest-client 代理）

**Files:**
- Create: `services/pi-runtime/src/tools/check-continuity.ts`
- Modify: `services/pi-runtime/src/tools/config.ts`（读 tier 注册，两处装配数组都加）
- Test: `services/pi-runtime/src/tools/check-continuity.test.ts`

**Interfaces:**
- Consumes: Task 1 无（server 侧消费 shared）；NestClient `client.post(path, body)` 返回 `{code, message, data}` 包络
- Produces: 工具名 `check_continuity`，入参 `{ episode: number }`（storyId 由画布会话上下文解析，server 端取）；返回结构化差异 JSON

- [ ] **Step 1: 写失败测试**（fake client 捕获 POST path/body + 断言 textResult 形状：`ok:true` 时 data 原样透出；`code!==0` 时 `ok:false, error` 带 message）

- [ ] **Step 2: 确认失败** — `cd services/pi-runtime && NODE_OPTIONS= ./node_modules/.bin/vitest run src/tools/check-continuity.test.ts`

- [ ] **Step 3: 实现**

```ts
import { Type } from "@sinclair/typebox";
import type { NestClient } from "./nest-client.js";
import { textResult } from "./text-result.js"; // 与 canvas-read 同款取用（按文件实际导出名）

export function createCheckContinuityTool(client: NestClient) {
	return {
		name: "check_continuity",
		description:
			"确定性连续性自检（账本五小节 vs 本集剧本，纯函数比对：人物缺席/承诺断裂/新人名）。写完一集剧本后自调一次；缺账本或五小节不全 ⇒ ledgerMalformed 显式失败。",
		parameters: Type.Object({
			episode: Type.Integer({ minimum: 1, maximum: 99, description: "刚写完的集号" }),
		}),
		execute: async (_id: string, p: { episode?: number }) => {
			const episode = p?.episode;
			if (!Number.isInteger(episode) || episode! < 1 || episode! > 99)
				return textResult({ ok: false, error: "episode_invalid：必须是 1..99 整数" });
			const r = await client.post("/agent/internal/check-continuity", { episode });
			const data = (r as { data?: unknown })?.data;
			return textResult({ ok: true, ...(data as Record<string, unknown>) });
		},
	};
}
```
（`textResult` / NestClient 导入路径以 `canvas-read.ts` 同款为准，实现时对齐真实导出。）`config.ts` 两处装配（L72 纯文本 + L108 client 面）追加 `createCheckContinuityTool(client)`（与 buildCanvasReadTools 同条件注册，tier=read）。

- [ ] **Step 4: 确认通过 + commit**

```bash
git add services/pi-runtime/src/tools/check-continuity.ts services/pi-runtime/src/tools/check-continuity.test.ts services/pi-runtime/src/tools/config.ts
git commit -m "feat(runtime): check_continuity 只读工具——代理 /agent/internal/check-continuity"
```

### Task 6: server internal 端点

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.controller.ts`（`@Controller('agent/internal')` L1552 区域追加端点）
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`（新增 `checkContinuity(episode: number)` 方法：解析当前画布 session → 找 EPk 剧本节点（`classifyEpisodeSet` 同口径：`本集剧本` 标题契约，用 `storyboardEpisodeOf`/`script.episode` 已有发现逻辑的反向——**按集找剧本节点与 EP(k-1) 账本节点**）→ 取正文 → `checkContinuity(script, ledger, roster)`）
- Test: `apps/server/src/agent/agent-canvas-tools.check-continuity.test.ts`（mock prisma + 节点 fixture：正常/账本缺失/五小节缺失/EP 越界 400）

**Interfaces:**
- Consumes: `checkContinuity`（packages/shared，Task 1）；`AgentInternalGuard`（既有，`x-lnkpi-service-token`）
- Produces: `POST /agent/internal/check-continuity` body `{ episode }` → `{ code: 0, data: ContinuityCheckResult }`；节点缺失 ⇒ `code:0, data:{ok:false,code:"ledger_malformed",detail:"ledger_not_found..."}`（不 500——缺料是合法判定结果）；episode 非法 ⇒ 400 `episode_invalid`

- [ ] **Step 1: 写失败测试**（照同文件既有 internal 端点测试的 arrange：mock service 依赖，断言 400/200/data 三态）

- [ ] **Step 2: 确认失败** — `cd apps/server && NODE_OPTIONS= ./node_modules/.bin/vitest run src/agent/agent-canvas-tools.check-continuity.test.ts`

- [ ] **Step 3: 实现**（controller 端点 + service 方法；service 内查找剧本/账本节点的标题口径必须复用既有发现器常量/函数，**禁另写一套正则**——`本集流水 · EPnn ·` 前缀契约以 P0-skill SKILL.md L92/L102 为准并引用同源常量）

- [ ] **Step 4: 确认通过 + commit**

```bash
git add apps/server/src/agent/agent-canvas-tools.controller.ts apps/server/src/agent/agent-canvas-tools.service.ts apps/server/src/agent/agent-canvas-tools.check-continuity.test.ts
git commit -m "feat(server): POST /agent/internal/check-continuity——按集读剧本+账本调 shared 纯函数"
```

### Task 7: D2 单据 profile 透传

**Files:**
- Modify: `apps/server/prisma/schema.prisma`（`model SubagentTask` L554 加 `profile String?`）+ 迁移文件（`npx prisma migrate dev --name subagent_task_profile`，本地 dev db）
- Modify: `apps/server/src/agent/subagent-task.service.ts`（`openTask` 入参加 `profile`；spawn 帧 args 读取 `args.profile`）
- Test: `apps/server/src/agent/subagent-task.service.test.ts`（追加：spawn 帧带 profile ⇒ openTask 落 profile；不带 ⇒ null，零回归）

**Interfaces:**
- Consumes: spawn 工具帧 `data.args.profile`（Task 4）
- Produces: `SubagentTaskSummary.profile?: string | null`

- [ ] **Step 1: 写失败测试**（照本文件既有 onTraceEvent 用例模式）
- [ ] **Step 2: 确认失败**
- [ ] **Step 3: 实现**（schema 加列 → `npx prisma migrate dev` → openTask/summary 透传）
- [ ] **Step 4: 确认通过 + commit**

```bash
git add apps/server/prisma apps/server/src/agent/subagent-task.service.ts apps/server/src/agent/subagent-task.service.test.ts
git commit -m "feat(server): subagent-task 单据透传 profile 字段（prisma 列 + 帧解析）"
```

### Task 8: skill 0.9.0 写手协议 + role card

**Files:**
- Modify: `skills/drama-script-writing/SKILL.md`（0.8.0 → 0.9.0；「写手协议」小节升级：主会话按 `spawn_subagent(profile="writer", task=写作单)` 派发；写作单 = 上下文最小集内联（S2 骨架要点/本集梗概/四清单/EP(k-1) 账本关键行）+ `get_node` 补读指引；子会话行为 = 只写两节点 + check_continuity 自检自改一次 + 终报告≤4K；变更记录追加）
- Create: `skills/drama-script-writing/references/role-card-writer.md`（人设/目标/工具面引用 `WRITER_TOOL_WHITELIST` 常量名/上下文最小集/交付契约/触发阶段 六段绑定）
- Test: `scripts/verify-drama-s3-layer.ts` 门禁跑通（若该脚本断言 SKILL 版本/关键句，同步更新断言文本）

- [ ] **Step 1: 改 SKILL.md + role card**（写作单模板逐字段写死，不留 TBD）
- [ ] **Step 2: 跑门禁** — `pnpm verify-drama-s3-layer`（Expected: PASS；若红，按报错同步断言文本并复核变异自检文本）
- [ ] **Step 3: commit**

```bash
git add skills/drama-script-writing scripts/verify-drama-s3-layer.ts
git commit -m "feat(skill): drama-script-writing 0.9.0 写手子 run 协议 + role-card-writer"
```

### Task 9: 收口——登记 / 全量验证 / PR

**Files:**
- Modify: `docs/README.md`（规格行状态「草案待裁决」→「已裁决待实现/已实现」+ 计划行）
- Modify: `docs/superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md`（§8 记录三项裁决结论 + §0 摘要修正「fork 裁剪」为「干净空会话 + task 写作单」——评审后第三次修正，注明依据 session-manager.ts:3757 实测）

- [ ] **Step 1: 类型面**：`packages/shared`、`apps/server`、`services/pi-runtime` 各跑 `./node_modules/.bin/tsc --noEmit`（三项全绿）
- [ ] **Step 2: 相关测试全量**：shared 全部 + `services/pi-runtime/src/gate/subagent*` + `session-manager.subagent*` + `tools/spawn-subagent*` + `tools/check-continuity*` + `tools/config.test.ts` + `apps/server` 的 `agent-canvas-tools*` + `subagent-task*`
- [ ] **Step 3: 变异自检**：①`isSubagentTool` writer 分支改成 explore ⇒ Task 2 用例红；②server 端点删 `checkContinuity` 调用 ⇒ Task 6 用例红。变异后回读源码确认零残留
- [ ] **Step 4: verify-spec-figures** — `pnpm verify-spec-figures --file docs/superpowers/specs/2027-01-01-p2c-writer-subrun-continuity-design.md`（0 错误）
- [ ] **Step 5: commit + push + 更新 PR #1234**（标题改「feat+docs」混合包描述；CI 后台监听；合并/部署等用户单独授权）

## Self-Review 结论

- 覆盖：spec §3.1→Task 2/3/4/8；§3.2→Task 1/5/6；§3.3→Task 4+8（agent 自主派发）；§3.4→Task 8；§3.5→Task 2/3（三件套）+Task 7（观测）；AC-1→T2、AC-2→T3（原 fork 裁剪 AC-2 语义随「干净空会话」修正为「子会话零父 transcript entry」——T3 零回归用例覆盖）、AC-3→T3、AC-4→T1/T6、AC-5→T1/T6+T8、AC-6→T7/T3、AC-7→T9 变异自检。无缺口。
- 类型一致性：`SubagentProfile`/`isSubagentTool(name, profile)`/`checkContinuity(...)` 各任务签名一致。
- Review Focus 5 项全部落到 owning task（见各任务测试步骤）。
