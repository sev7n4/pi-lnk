/**
 * L1 runner 的静态段装配（方案 A，2026-10-04）。
 *
 * ## 为什么需要它
 *
 * 首次真跑 L1 时每条 case 都跑满 200 秒拿不到 `agent_end` ——
 * 根因是**driver 只传了一句极简 systemPrompt**（"你是一个画布创作助手。"），
 * 模型在空画布 + 无规则的环境里对「取消生成」这类话术无所适从，
 * 于是反复探索工具、迟迟不结束。
 *
 * ⭐ 教训：**评测环境必须与被测对象一致**。用一个"看起来差不多"的提示词
 * 跑出来的行为数据**不是被测对象的行为** —— 它测的是「另一个 prompt」。
 *
 * ## ⭐ 直接复用生产 loader，不复刻（实测踩坑后的决定）
 *
 * 最初这里**复刻**了 `renderStatic` 的过滤 + hash 逻辑，结果 hash 全部 mismatch。
 * 根因：生产的 `contentHash` 算的是 **frontmatter 解析后的 `trimmed` body**，
 * 而我算的是**整个文件**（含 frontmatter）。
 *
 * ⇒ 与其复刻并维护两套实现（必然漂移），**直接 import 生产的
 * `prompt-registry.loader.ts`**。它本来就是为「脱离 Nest 独立跑」设计的
 * （文件头注释明写「不 import 任何运行时依赖，好让仓库根的 tsx 直接
 * import 它跑 lint；IO 只出现在 loadRegistry 一处，其余全是纯函数」）⇒ 正是本场景。
 *这也符合 ADR-0009「共享逻辑必须用，不重新实现」。
 *
 * ⚠️ 依赖面代价：eval 模块因此import `apps/server/...` 的文件。
 * 但 **pi-runtime 运行时不会 import 它**（只 L1 runner 这个离线工具用），
 * 不违反 ADR-0001 的分层（分层约束的是运行时依赖图）。
 *
 * ## 方案 A 的边界（⚠️ 必须显式记录在报告里）
 *
 * ⭐ **P2（2026-12-23）后边界已收窄**：静态段改为调生产的**共享装配入口**
 * `assembleStaticSegment`（读盘 → 过滤 → 渲染 → 降级全在一处）⇒
 * **静态段与生产逐字节相等**，不再是「两份独立装配」。
 *
 * ✅ 能测：规则文本本身对模型行为的影响（改 .md ⇒ baseline 变化）
 * ⛔ **测不到**：Nest 的**动态段**（画布快照 / 侧栏素材 / skills index /
 *   `<tool_guidelines>` 段 / 静态段-动态段分工）。
 *
 * ⇒ baseline 报告里**必须显式写「静态段同源、未覆盖动态段」**，否则会有人拿它
 * 论证「动态段没问题」—— 而那恰恰是它没测的。
 * 补齐要靠方案 B（runner 经 Nest跑真实装配）。
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 生产的 registry loader 类型（结构化声明，避免跨包 import 造成的类型解析问题）。 */
interface RegistryEntry {
	id: string;
	version: string;
	order: number;
	group?: string;
	unlessGroup?: string;
	body: string;
	contentHash: string;
}

interface RegistrySnapshot {
	registryVersion: string;
	registryHash: string;
	degraded: boolean;
	entries: RegistryEntry[];
}

/** 生产 loader 里我们用到的函数（签名对齐 `prompt-registry.loader.ts`）。 */
interface RegistryLoader {
	loadRegistry(root: string): RegistrySnapshot;
	renderStatic(snapshot: RegistrySnapshot, groups: readonly string[]): string;
	resolveRegistryRoot(env: string | undefined): string;
	/**
	 * ⭐ **共享装配入口**（spec 2026-12-23-prompt-single-truth-design.md §4.2 / P2）。
	 * 生产与 eval 必须调**同一个**函数 ⇒ 装配结果结构上不可能漂移。
	 * 老版本（0.99.2 线上镜像）没有这个导出 ⇒ `loadProductionLoader` 会在探测阶段
	 * 报「loader 版本过旧」，而不是静默退回各自的装配路径（那正是本单要消灭的形态）。
	 */
	assembleStaticSegment?(
		root: string,
		groups: readonly string[],
	): { text: string; degraded: boolean; registryVersion: string; registryHash: string };
}

/**
 * ⭐ 按需 import 生产的 loader。
 *
 * 用**动态 import + 绝对路径**的原因：runner 可能跑在容器里（loader 路径不同），
 * 且 `.ts` 扩展名在纯 ESM 下解析不到 —— 由 tsx 之类的 loader 在运行时处理。
 *
 * ## ⭐ 本单（P2）修掉的既有缺陷：`__dirname` 在 ESM 下不存在
 *
 * 旧实现用 `typeof __dirname !== "undefined"` 拼两条候选路径，
 * 并注释「容器里 `node cli.js` 走 CJS，本地 tsx 走 ESM，两条路径都试」。
 * **但 `services/pi-runtime/package.json` 的 `"type": "module"` 从项目第一天起就是 ESM**
 * ⇒ `__dirname` 在**任何**运行形态下都是 `undefined` ⇒ 那两条候选是**死代码**。
 *
 * ⇒ 实证后果（2026-12-23 本单实测）：本地从源码跑 eval 时，候选只剩
 * 容器硬编码路径 `/app/apps/server/dist/...` ⇒ **找不到 loader ⇒ eval 直接抛错**。
 * 即：**eval 只能在容器里跑**，本地（开发者想跑回归的唯一入口）根本跑不起来。
 *
 * ⇒ 修法：以 **`import.meta.url`** 为主（本包恒为 ESM，`import.meta.url` 永远可用），
 * `__dirname` 仅作兜底（CJS 产物场景）。
 */
async function loadProductionLoader(): Promise<RegistryLoader> {
	// 优先用显式指定（容器 / 仓库根不同）
	const explicit = process.env.PI_EVAL_LOADER_PATH;
	// 本文件所在目录：ESM 用 import.meta.url；CJS 兜底用 __dirname。
	const selfDir = (() => {
		try {
			return dirname(fileURLToPath(import.meta.url));
		} catch {
			return typeof __dirname !== "undefined" ? __dirname : null;
		}
	})();
	const candidates = [
		...(explicit ? [explicit] : []),
		...(selfDir
			? [
					// 仓库内相对本文件（services/pi-runtime/src/eval/ → 仓库根）。
					// ⚠️ 两种形态各一条：`src`（本地 tsx 直跑源码）与 `dist`（构建产物）。
					join(selfDir, "../../../../apps/server/dist/agent/pi-runtime/prompt-registry.loader.js"),
					join(selfDir, "../../../../apps/server/src/agent/pi-runtime/prompt-registry.loader.js"),
				]
			: []),
		"/app/apps/server/dist/agent/pi-runtime/prompt-registry.loader.js",
	];
	const tried: string[] = [];
	for (const path of candidates) {
		tried.push(path);
		try {
			const mod = (await import(path)) as RegistryLoader;
			if (typeof mod.loadRegistry === "function" && typeof mod.renderStatic === "function") {
				if (typeof mod.assembleStaticSegment !== "function") {
					throw new Error(
						`生产 loader 缺少 assembleStaticSegment（版本过旧）：${path}。` +
							`\n  本单（P2）要求生产与 eval 共用同一装配入口；` +
							`请先部署含该导出的 apps/server 镜像，或用 PI_EVAL_LOADER_PATH 指向本地构建产物。`,
					);
				}
				return mod;
			}
		} catch (err) {
			// 版本过旧 ⇒ 立即失败（不试下一个候选，那只会换一个同样过旧的 loader）。
			if (err instanceof Error && err.message.includes("assembleStaticSegment")) throw err;
			// 试下一个
		}
	}
	throw new Error(
		`找不到生产 registry loader（tried: ${tried.join(" | ")}）。` +
			`请设 PI_EVAL_LOADER_PATH 指向 apps/server/dist/agent/pi-runtime/prompt-registry.loader.js，` +
			`或用 tsx 之类的 TS loader 运行本工具。`,
	);
}

export interface StaticPromptResult {
	/** 拼装出的静态段（可直接当 systemPrompt 用）。 */
	prompt: string;
	/** Registry 版本与内容哈希（与 Nest 侧同名指标同值，便于对账）。 */
	registryVersion: string;
	registryHash: string;
	/** 参与装配的 rule id（按 order），报告里标注「本轮测了哪些规则」。 */
	appliedIds: string[];
	/** `loadRegistry` 是否走了降级（目录读不到）。⚠️ degraded 时 prompt 是内嵌回退常量。 */
	degraded: boolean;
	/**
	 * 装配出的字符数（对照 Nest 的 `STATIC_BUDGET_CHARS=3200`）。
	 *
	 * ⭐ **P2 后这个数与生产同源**（同一函数、同一 registry、同一 groups）⇒
	 * 「eval 装配量 ≠ 生产装配量」这一类漂移**在结构上不再可能**。
	 * 超预算时只在报告里提示，**不阻断**（阻断会让「预算超了」看起来像「模型行为变了」）。
	 */
	chars: number;
}

/**
 * 装配静态段 —— **与生产共用同一入口**（spec 2026-12-23-prompt-single-truth-design.md §4.2 / P2）。
 *
 * ## ⭐ 本单消灭的漂移
 *
 * 此前本模块在**共享 loader 之外**追加了一份自己的 `PLAN_CONVENTION_TAIL`
 * （逐字抄自生产），并靠注释纪律「改动生产那段时必须同步这里」维持一致。
 * 实证该纪律**已经失效**：生产于 C1 删除了 ⟦plan⟧/⟦task-done⟧ 教学段
 * （`apps/server/src/agent/agent.service.ts`），本模块仍在注入 ⇒
 * **eval 测的是一个生产中不存在的 prompt**，且该漂移无任何机制发现（`registry.ts` 旧注释自认「不会报错」）。
 *
 * ⇒ 现在两侧都调生产的 `assembleStaticSegment` ⇒ **结构上不可能漂移**。
 *
 * @param registryRoot `prompt-registry` 目录；缺省用生产 loader 的
 *   `resolveRegistryRoot`（读 `PI_RUNTIME_REGISTRY_ROOT` 等环境变量）。
 * @param groups 与生产一致：`['core','writeTools','genTools']`（`agent.service.ts`）。
 */
export async function loadStaticPromptForEval(options: {
	registryRoot?: string;
	groups?: readonly string[];
} = {}): Promise<StaticPromptResult> {
	const loader = await loadProductionLoader();
	const groups = options.groups ?? ["core", "writeTools", "genTools"];
	const root = options.registryRoot ?? loader.resolveRegistryRoot(process.env.PI_RUNTIME_REGISTRY_ROOT);

	// ⭐ 走生产的共享装配入口：读盘 → 过滤 → 渲染 → 降级，全部在一处。
	const assembled = loader.assembleStaticSegment!(root, groups);

	//⚠️ degraded 必须显式记录：降级时 prompt 来自**内嵌回退常量**而非磁盘规则，
	// 那测的就不是「当前规则集」了。报告里要能看到。
	if (assembled.degraded) {
		console.warn(
			`[eval] ⚠️ registry degraded：读不到 ${root}，本轮用的是**内嵌回退常量**，` +
				`baseline 不代表当前规则集（检查 prompt-registry 是否已挂载）。`,
		);
	}

	// appliedIds 仍需 snapshot（用于报告「本轮测了哪些规则」）—— 过滤语义与
	// renderStatic 同源（生产 loader 的 renderStatic 用的是同一套 group/unlessGroup 判定）。
	const snapshot = loader.loadRegistry(root);

	return {
		prompt: assembled.text,
		registryVersion: assembled.registryVersion,
		registryHash: assembled.registryHash,
		// 过滤后才是「本轮实际生效的规则」—— 与 renderStatic 的过滤语义同源。
		appliedIds: [...snapshot.entries]
			.sort((a, b) => a.order - b.order)
			.filter((e) => {
				if (e.group) return groups.includes(e.group);
				if (!groups.includes("core")) return false;
				if (e.unlessGroup && groups.includes(e.unlessGroup)) return false;
				return true;
			})
			.map((e) => e.id),
		degraded: assembled.degraded,
		chars: assembled.text.length,
	};
}
