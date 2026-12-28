#!/usr/bin/env npx tsx
/**
 * `drama-script-writing` 篇幅参数契约静态门禁（P3-M2 / C10）
 * （spec 2026-12-28-seven-step-chain-p3-design.md D1 / plan Task 2 Step 4）
 *
 * 锁住六条不变量：
 *   ① **shared → skill**：shared 常量 `CHAIN_LENGTH_PROFILES` 里的每个数字都能在 skill 散文里找到
 *      （markdown 容错正则：允许 `**` / 反引号 / 空白 / 多种破折号夹断字面串）；
 *   ② **skill → shared**：skill 散文里的关键数字（60 / 90 / 150 / 220 / 25% / 50% / 9）
 *      **必须**能在 shared 常量里找到（skill 缺数字 ⇒ 红；skill 多出一组声明 ⇒ 红）；
 *   ③ **唯一性**：skill 里不得并存第二组「单集时长 / 单集字数 / 三幕占比 / 可视化 beat」声明
 *      （插入型变异必须转红 ⇒ 禁造数）；
 *   ④ **字段归属不串**：短剧 profile 不得含 `actRatios` / `minVisualBeats`，
 *      长剧 profile 不得含 `episodeDurationSec` / `episodeChars`；
 *   ⑤ **禁造数**：shared 常量里出现的每个数字都必须在 skill 散文的「已声明数字」集合内
 *      （本门禁自身的期望集合来自 shared 常量 ⇒ 改 shared 数字 ⇒ 与 skill 不一致 ⇒ 红）；
 *   ⑥ `commercial-video-planning` **零改动**（沿用既有门禁口径：剧情篇幅口径不得渗入商业路径）。
 *
 * 变异自检用**环境变量注入**变异文本（零磁盘写入 ⇒ 无残留风险）：
 *   - 替换型：把 `60–90` 改成 `61–90` ⇒ 本脚本必须 exit 1；
 *   - 插入型：注入一段含**假数字**的散文 ⇒ 本脚本必须 exit 1。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAIN_LENGTH_PROFILES } from '../packages/shared/src/creationChain'

const scriptPath = fileURLToPath(import.meta.url)
const root = resolve(dirname(scriptPath), '..')
const skillPath = resolve(root, 'skills/drama-script-writing/SKILL.md')
const commercialPath = resolve(root, 'skills/commercial-video-planning/SKILL.md')
const SELFTEST_ENV = 'DRAMA_LENGTH_PROFILE_SELFTEST'
const SELFTEST_TEXT_ENV = 'DRAMA_LENGTH_PROFILE_SELFTEST_TEXT'

// 无磁盘写入 ⇒ 无残留；仍挂信号处理器保证中断时明确退出
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
	process.on(sig, () => process.exit(130))
}

/** 区间分隔符容错：`-` / `–` / `—` / `−` / `~` / `～` / `至`。 */
const DASH_CLASS = '[-–—−~～至]'
const DURATION_RE = new RegExp(`(\\d+)\\s*${DASH_CLASS}\\s*(\\d+)\\s*秒`, 'g')
const CHARS_RE = new RegExp(`(\\d+)\\s*${DASH_CLASS}\\s*(\\d+)\\s*字`, 'g')
const PERCENT_TRIPLE_RE = /(\d+)\s*%\s*\/\s*(\d+)\s*%\s*\/\s*(\d+)\s*%/g
const BEAT_RE = /(\d+)\s*个可视化\s*beat/g

/** 区间字面串归一：`60–90` / `60 - 90` / `60至90` ⇒ `60-90`。 */
function normalizeRange(a: string, b: string): string {
	return `${Number(a)}-${Number(b)}`
}

function collectRanges(text: string, re: RegExp): string[] {
	const found = new Set<string>()
	for (const m of text.matchAll(re)) found.add(normalizeRange(m[1]!, m[2]!))
	return [...found].sort()
}

function collectNumbers(text: string, re: RegExp): number[] {
	const found = new Set<number>()
	for (const m of text.matchAll(re)) found.add(Number(m[1]!))
	return [...found].sort((a, b) => a - b)
}

function collectTriples(text: string): string[] {
	const found = new Set<string>()
	for (const m of text.matchAll(PERCENT_TRIPLE_RE)) found.add(`${Number(m[1])}/${Number(m[2])}/${Number(m[3])}`)
	return [...found].sort()
}

/** 判据结果（逐条打印）。 */
interface Criterion {
	id: string
	label: string
	ok: boolean
	detail: string
}

function checkContract(text: string): Criterion[] {
	const results: Criterion[] = []
	const short = CHAIN_LENGTH_PROFILES.drama_short
	const long = CHAIN_LENGTH_PROFILES.drama_long

	// shared 侧取值（**唯一真值来自 shared 常量** ⇒ 改 shared 数字必被本门禁抓住）
	const sharedDurations = short.episodeDurationSec
		? [normalizeRange(String(short.episodeDurationSec.min), String(short.episodeDurationSec.max))]
		: []
	const sharedChars = short.episodeChars
		? [normalizeRange(String(short.episodeChars.min), String(short.episodeChars.max))]
		: []
	const sharedPercents = long.actRatios ? [long.actRatios.map((r) => Math.round(r * 100)).join('/')] : []
	const sharedBeats = typeof long.minVisualBeats === 'number' ? [long.minVisualBeats] : []

	// skill 侧取值（从散文里解析，不在脚本里复制任何字面量）
	const skillDurations = collectRanges(text, DURATION_RE)
	const skillChars = collectRanges(text, CHARS_RE)
	const skillPercents = collectTriples(text)
	const skillBeats = collectNumbers(text, BEAT_RE)

	// ① shared → skill：shared 的每个数字都能在 skill 散文里找到
	const missingInSkill: string[] = []
	for (const d of sharedDurations) if (!skillDurations.includes(d)) missingInSkill.push(`单集时长 ${d}`)
	for (const c of sharedChars) if (!skillChars.includes(c)) missingInSkill.push(`单集字数 ${c}`)
	for (const p of sharedPercents) if (!skillPercents.includes(p)) missingInSkill.push(`三幕占比 ${p}`)
	for (const b of sharedBeats) if (!skillBeats.includes(b)) missingInSkill.push(`可视化 beat ${b}`)
	results.push({
		id: '① shared → skill',
		label: 'shared 常量的每个数字都能在 skill 散文里找到',
		ok: missingInSkill.length === 0,
		detail: missingInSkill.length ? `skill 散文中找不到：${missingInSkill.join('、')}` : '全部命中',
	})

	// ② skill → shared：skill 的关键数字必须出现在 shared 常量里（skill 缺数字 / 多数字 ⇒ 红）
	const notInShared: string[] = []
	if (skillDurations.length === 0) notInShared.push('skill 未声明单集时长区间')
	for (const d of skillDurations) if (!sharedDurations.includes(d)) notInShared.push(`单集时长 ${d}`)
	if (skillChars.length === 0) notInShared.push('skill 未声明单集字数区间')
	for (const c of skillChars) if (!sharedChars.includes(c)) notInShared.push(`单集字数 ${c}`)
	if (skillPercents.length === 0) notInShared.push('skill 未声明三幕占比')
	for (const p of skillPercents) if (!sharedPercents.includes(p)) notInShared.push(`三幕占比 ${p}`)
	if (skillBeats.length === 0) notInShared.push('skill 未声明可视化 beat 数')
	for (const b of skillBeats) if (!sharedBeats.includes(b)) notInShared.push(`可视化 beat ${b}`)
	results.push({
		id: '② skill → shared',
		label: 'skill 散文的关键数字必须在 shared 常量里（禁造数 / 禁第二组声明）',
		ok: notInShared.length === 0,
		detail: notInShared.length ? `shared 常量里没有：${notInShared.join('、')}` : '全部命中',
	})

	// ③ 唯一性：篇幅口径不得并存第二组声明（插入型变异必转红）
	const duplicated: string[] = []
	if (skillDurations.length > 1) duplicated.push(`单集时长：${skillDurations.join(' / ')}`)
	if (skillChars.length > 1) duplicated.push(`单集字数：${skillChars.join(' / ')}`)
	if (skillPercents.length > 1) duplicated.push(`三幕占比：${skillPercents.join(' / ')}`)
	if (skillBeats.length > 1) duplicated.push(`可视化 beat：${skillBeats.join(' / ')}`)
	results.push({
		id: '③ 唯一性',
		label: 'skill 里的篇幅口径唯一（不得并存第二组声明）',
		ok: duplicated.length === 0,
		detail: duplicated.length ? `存在多组声明：${duplicated.join('；')}` : '唯一',
	})

	// ④ 字段归属不串：短剧不填长剧约束，长剧不填短剧约束
	const misassigned: string[] = []
	if ('actRatios' in short) misassigned.push('drama_short 不得含 actRatios')
	if ('minVisualBeats' in short) misassigned.push('drama_short 不得含 minVisualBeats')
	if ('episodeDurationSec' in long) misassigned.push('drama_long 不得含 episodeDurationSec')
	if ('episodeChars' in long) misassigned.push('drama_long 不得含 episodeChars')
	results.push({
		id: '④ 字段归属',
		label: '短剧 / 长剧的约束字段不互串',
		ok: misassigned.length === 0,
		detail: misassigned.length ? misassigned.join('；') : '归属正确',
	})

	return results
}

/** ⑤ commercial-video-planning 零改动（剧情篇幅口径不得渗入商业路径）。 */
function checkCommercial(text: string): Criterion {
	const forbidden = ['60–90', '60-90', '150–220', '150-220', '25% / 50% / 25%', 'episodeDurationSec', 'episodeChars', 'CHAIN_LENGTH_PROFILES']
	const hit = forbidden.filter((f) => text.includes(f))
	return {
		id: '⑤ 商业路径零改动',
		label: 'commercial-video-planning 不含剧情篇幅口径',
		ok: hit.length === 0,
		detail: hit.length ? `命中：${hit.join('、')}` : '零命中',
	}
}

/** 变异自检（env 子调用）：从环境变量读取变异文本，本脚本必须 exit 1，零磁盘改写。 */
if (process.env[SELFTEST_ENV] === '1') {
	const mutatedText = process.env[SELFTEST_TEXT_ENV]
	if (mutatedText === undefined) {
		console.error(`[mutation-selftest] 缺少 ${SELFTEST_TEXT_ENV}`)
		process.exit(2)
	}
	const criteria = [...checkContract(mutatedText), checkCommercial(readFileSync(commercialPath, 'utf8'))]
	const failed = criteria.filter((c) => !c.ok)
	if (failed.length) {
		console.error(`[mutation-selftest] 预期转红：\n${failed.map((c) => `${c.id} ${c.label} —— ${c.detail}`).join('\n')}`)
		process.exit(1)
	}
	console.error('[mutation-selftest] 变异后门禁未转红（判据假绿）')
	process.exit(0)
}

const original = readFileSync(skillPath, 'utf8')
const criteria = [...checkContract(original), checkCommercial(readFileSync(commercialPath, 'utf8'))]
let failed = false
for (const c of criteria) {
	console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.id} ${c.label} —— ${c.detail}`)
	if (!c.ok) failed = true
}
if (failed) {
	console.error('drama length profile contract FAILED')
	process.exit(1)
}

// 变异自检 ①：替换型（把 `60–90` 改成 `61–90`）⇒ 必须转红
const REPLACE_NEEDLE = '60–90'
const REPLACE_BROKEN = '61–90'
if (!original.includes(REPLACE_NEEDLE)) {
	console.error(`变异自检失败：找不到关键串「${REPLACE_NEEDLE}」`)
	process.exit(1)
}
const replaced = original.replaceAll(REPLACE_NEEDLE, REPLACE_BROKEN)
if (checkContract(replaced).every((c) => c.ok)) {
	console.error(`变异自检失败：把「${REPLACE_NEEDLE}」改成「${REPLACE_BROKEN}」后门禁仍绿（判据假绿）`)
	process.exit(1)
}

// 变异自检 ②：插入型（注入含**假数字**的散文）⇒ 必须转红
const INJECTED = [
	'- 单集时长 45–60 秒（假数字注入）',
	'- 单集字数 300–400 字（假数字注入）',
	'- 全剧至少 12 个可视化 beat（假数字注入）',
].join('\n')
const injected = `${INJECTED}\n${original}`
const injectedErrors = checkContract(injected).filter((c) => !c.ok)
if (injectedErrors.length === 0) {
	console.error('变异自检失败：注入含假数字的散文后门禁仍绿（判据假绿）')
	process.exit(1)
}

// 真·子进程变异自检：经环境变量注入变异文本 ⇒ 子调用 exit 1，绝不改写磁盘 SKILL.md
for (const [label, mutated] of [['替换型', replaced], ['插入型', injected]] as const) {
	const res = spawnSync('npx', ['tsx', scriptPath], {
		cwd: root,
		env: { ...process.env, [SELFTEST_ENV]: '1', [SELFTEST_TEXT_ENV]: mutated },
		encoding: 'utf8',
	})
	if (res.status !== 1) {
		console.error(`变异自检失败（${label}）：子调用退出码为 ${res.status ?? 'null'}（期望 1）`)
		console.error(res.stdout ?? '')
		console.error(res.stderr ?? '')
		process.exit(1)
	}
}

if (readFileSync(skillPath, 'utf8') !== original) {
	console.error('变异自检失败：SKILL.md 不应被改写')
	process.exit(1)
}
console.log('drama length profile contract OK (mutation self-check passed, no disk writes)')
