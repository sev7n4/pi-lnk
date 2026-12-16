#!/usr/bin/env npx tsx
/**
 * 工具参数契约漂移守卫（spec 2026-12-16-canvas-write-content-contract-design.md §6 判据 1）。
 *
 * WHY THIS EXISTS
 * ---------------
 * 事故 `cmxpmwjrh0b4ao201ealwkll2`（2026-12-16 生产）：
 * `skills/drama-script-writing/SKILL.md` 明文教模型
 * 「用 `upsert_media_node`（`prompt` 作节点标题、`content` 为正文）」，
 * 而 `upsert_media_node` 的 schema **从未声明 `content`** ⇒ 模型完全照做 ⇒
 * TypeBox 默认不拒未知字段 ⇒ 正文在工具边界上蒸发 ⇒
 * 工具回执是**入参回声** ⇒ agent 拿它宣称「已写好」。
 *
 * ⛔ 这个缺陷**没有任何静态门禁能发现**：
 *   - TypeScript 类型检查：skill 是 markdown，类型系统看不见；
 *   - vitest：没有测「skill 教的东西工具是否接受」；
 *   - `verify-tool-contract.ts`：管的是**上游框架契约**（hook/tool surface），不是本问题。
 * ⇒ 本脚本是这条缺陷路径上的**唯一静态护栏**。
 *
 * 判据形态：skill / prompt-registry 里以「参数角色」出现的参数名，必须 ⊆ 对应工具 schema 的声明。
 *
 * 零假阳优先（2026-12-13 教训：判据自身有假阳 ⇒ 会被当成噪音忽略）：
 *   ① 句子级归属——一句只出现一个工具才判；多工具句归属歧义 ⇒ 跳过；
 *   ② 角色词规则——反引号词后**紧跟**角色词（传/为/作/填/写/设置/指定）才算参数；
 *      后接空或标点 ⇒ 是**枚举取值**（如 `target_type` 传 `text`），不是参数；
 *   ③ 只认点号形态 `tool.param` 与「角色词紧跟」形态，不做同行共现推断；
 *   ④ 已声明参数跳过；未知工具跳过。
 *
 * 变异自检（改动实现后必须复跑）：
 *   正向：把某工具 schema 的参数声明删掉 ⇒ 本脚本必须报该处漂移；
 *   反向：把 skill 里对应的参数描述删掉 ⇒ 本脚本必须不再报（证明它只抓真漂移）。
 *
 * Exit codes:
 * - 0: 无漂移
 * - 1: 发现漂移
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

interface ToolSchemaInfo {
	params: Set<string>
	enums: Set<string>
}

interface DriftFinding {
	file: string
	line: number
	tool: string
	param: string
}

/** 角色词：反引号词后紧跟这些词 ⇒ 该词是参数名（而非枚举取值）。 */
const ROLE_SUFFIX = /^(传|为|作|填|写|设置|指定|传参)/

/**
 * 从 runtime 的 `write-intent-guard.ts` 提取别名表（**单一来源**）。
 *
 * ⚠️ 为什么不 import：pi-runtime 的依赖面刻意不含 `@lnkpi/shared`；
 * 而 scripts 在仓库根，可以直接读 runtime 源码 ⇒ 别名表**只有一份**（runtime 侧），
 * 静态扫描与运行时归一必然一致 ⇒ 不会「一处说可归一、另一处说是漂移」。
 */
export function extractAliasTable(repoRoot: string): Map<string, string[]> {
	const src = readFileSync(
		join(repoRoot, 'services/pi-runtime/src/tools/write-intent-guard.ts'),
		'utf8',
	)
	const block = src.match(/TOOL_FIELD_ALIASES[^=]*=\s*\{([\s\S]*?)\n\}/)
	if (!block) throw new Error('未能在 write-intent-guard.ts 中定位 TOOL_FIELD_ALIASES')
	const table = new Map<string, string[]>()
	for (const m of block[1]!.matchAll(/([a-z_0-9]+):\s*\[([^\]]*)\]/g)) {
		const aliases = [...m[2]!.matchAll(/['"]([^'"]+)['"]/g)].map((s) => s[1]!)
		table.set(m[1]!, aliases)
	}
	return table
}

/** 从 runtime 工具源码提取每个工具的 schema 声明参数与枚举取值。 */
export function extractToolSchemas(toolsDir: string): Map<string, ToolSchemaInfo> {
	const tools = new Map<string, ToolSchemaInfo>()
	for (const f of readdirSync(toolsDir)) {
		if (!f.endsWith('.ts') || f.endsWith('.test.ts')) continue
		const lines = readFileSync(join(toolsDir, f), 'utf8').split('\n')
		for (let i = 0; i < lines.length; i++) {
			const nm = lines[i].match(/name:\s*"([a-z_0-9]+)"/)
			if (!nm) continue
			let j = i
			while (j < lines.length && !/parameters:\s*Type\.Object\(/.test(lines[j])) {
				j++
				if (j - i > 40) break
			}
			if (j >= lines.length || !/parameters:\s*Type\.Object\(/.test(lines[j])) continue
			// 取 Type.Object( 起至配平结束的完整文本；用 ( ) 深度判定顶层参数行。
			let depth = 0
			let started = false
			const buf: string[] = []
			for (let k = j; k < lines.length && k < j + 150; k++) {
				const L = lines[k]
				for (const ch of L) {
					if (ch === '(') {
						depth++
						started = true
					} else if (ch === ')') depth--
				}
				buf.push(L)
				if (started && depth === 0) break
			}
			const body = buf.join('\n')
			const params = new Set<string>()
			let d = 0
			let inObj = false
			for (const L of body.split('\n')) {
				if (!inObj) {
					const at = L.indexOf('Type.Object(')
					if (at < 0) continue
					for (const ch of L.slice(at)) {
						if (ch === '(') {
							d++
							inObj = true
						}
					}
					continue
				}
				if (d === 1) {
					const km = L.match(/^\s*([a-z_0-9]+)\??\s*:/)
					if (km) params.add(km[1]!)
				}
				for (const ch of L) {
					if (ch === '(') d++
					else if (ch === ')') d--
				}
				if (d === 0) break
			}
			const enums = new Set<string>()
			for (const em of body.matchAll(/Type\.Literal\(\s*["']([^"']+)["']\s*\)/g)) enums.add(em[1]!)
			for (const em of body.matchAll(/Type\.Enum\(\s*\[([^\]]*)\]/g)) {
				for (const s of em[1]!.matchAll(/["']([^"']+)["']/g)) enums.add(s[1]!)
			}
			tools.set(nm[1]!, { params, enums })
		}
	}
	return tools
}

function walkDocs(root: string, out: string[]): void {
	for (const e of readdirSync(root)) {
		const p = join(root, e)
		const st = statSync(p)
		if (st.isDirectory()) walkDocs(p, out)
		else if (/\.(md|yaml)$/.test(e)) out.push(p)
	}
}

/** 扫描文档目录，返回契约漂移清单。 */
export function scanContractDrift(
	tools: Map<string, ToolSchemaInfo>,
	docRoots: string[],
	repoRoot: string,
	aliasTable?: Map<string, string[]>,
): DriftFinding[] {
	// 别名 → 规范名的反向表（与 runtime 守卫同源）
	const aliasToCanonical = new Map<string, string>()
	if (aliasTable) {
		for (const [canonical, aliases] of aliasTable) {
			for (const a of aliases) aliasToCanonical.set(a, canonical)
		}
	}
	const findings: DriftFinding[] = []
	for (const root of docRoots) {
		const files: string[] = []
		walkDocs(root, files)
		for (const p of files) {
			const lines = readFileSync(p, 'utf8').split('\n')
			lines.forEach((line, i) => {
				for (const sent of line.split(/[。；;]/)) {
					if (!sent.trim()) continue
					const toolsInSent = [...sent.matchAll(/`([a-z][a-z_0-9]{3,})`/g)]
						.map((m) => m[1]!)
						.filter((t) => tools.has(t))
					// 归属歧义 ⇒ 跳过（零假阳优先）
					if (toolsInSent.length !== 1) continue
					const tool = toolsInSent[0]!
					const info = tools.get(tool)!

					// 形态A：点号 `tool.param`
					for (const tm of sent.matchAll(new RegExp(`\\b${tool}\\.([a-z_][a-z_0-9]*)`, 'g'))) {
						findings.push({
							file: p.replace(`${repoRoot}/`, ''),
							line: i + 1,
							tool,
							param: tm[1]!,
						})
					}

					// 形态B：括号组内「角色词紧跟」的反引号词
					for (const gm of sent.matchAll(/[（(]([^）)]*)[）)]/g)) {
						const inner = gm[1]!
						for (const wm of inner.matchAll(/`([a-z_][a-z_0-9]*)`([^\n]{0,4})/g)) {
							const word = wm[1]!
							const after = wm[2]!
							if (word === tool) continue
							if (!ROLE_SUFFIX.test(after.trim())) continue
							if (info.enums.has(word)) continue
							findings.push({
								file: p.replace(`${repoRoot}/`, ''),
								line: i + 1,
								tool,
								param: word,
							})
						}
					}
				}
			})
		}
	}
	const seen = new Set<string>()
	const uniq: DriftFinding[] = []
	for (const f of findings) {
		const k = `${f.file}:${f.line}:${f.tool}.${f.param}`
		if (seen.has(k)) continue
		seen.add(k)
		if (tools.get(f.tool)!.params.has(f.param)) continue
		// 可被别名归一救回 ⇒ 不算漂移（与 runtime 守卫语义一致：
		// 「归一能救的就救，救不了的才报错」）。
		const canonical = aliasToCanonical.get(f.param)
		if (canonical && tools.get(f.tool)!.params.has(canonical)) continue
		uniq.push(f)
	}
	return uniq
}

const repoRoot = resolve(process.argv[2] ?? process.cwd())
const tools = extractToolSchemas(resolve(repoRoot, 'services/pi-runtime/src/tools'))
const drift = scanContractDrift(
	tools,
	[resolve(repoRoot, 'skills'), resolve(repoRoot, 'prompt-registry')],
	repoRoot,
	extractAliasTable(repoRoot),
)
if (drift.length > 0) {
	console.error(`❌ 工具参数契约漂移 ${drift.length} 处（skill/prompt 教了 schema 不接受的参数）：`)
	for (const d of drift) {
		console.error(`   ${d.file}:${d.line}  ${d.tool}.${d.param}`)
	}
	console.error('')
	console.error('修法：① 在对应工具的 Type.Object 里补上该参数；或 ② 改文档，改用工具真接受的参数。')
	console.error('⛔ 不要改本脚本的判据来「消掉」漂移 —— 那是把假绿当修复。')
	process.exit(1)
}
console.log(`✅ 工具参数契约无漂移（已扫描 ${tools.size} 个工具 schema）`)
