#!/usr/bin/env npx tsx
/**
 * 剧情类 skill 的成片口径统一静态门禁
 * （spec 2026-12-27-seven-step-creation-chain-architecture-design.md §3 / §5.2 / 裁决 3）
 *
 * 锁住五条不变量：
 *   ① 三份剧情 skill（drama-storyboard / drama-motion-video / drama-qc-review）都按
 *      **服务端单一开关 `VIDEO_TIMELINE_RENDER_ENABLED`** 分档描述成片口径；
 *   ② 开关关闭时的交付物口径统一为「逐镜素材 + timeline 草稿 + 说明单」且**不得声称已出片**；
 *   ③ 旧的绝对化冲突句（「平台无成片剪辑 / 合成 / 导出能力」等）必须消失
 *      ——它与 `video-timeline-editing 1.1.0` 的实际能力矛盾，会让模型误判平台能力；
 *   ④ `commercial-video-planning` **零改动**（裁决 1：硬分流不并入七步链）；
 *   ⑤ 变异自检：内存变异 + 子进程注入变异文本 ⇒ 本脚本必须 exit 1（绝不改写磁盘 SKILL.md）。
 *
 * 判据用 markdown 容错正则（允许 `**` / 反引号 / 空白夹断字面串），避免格式微调误报。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const root = resolve(dirname(scriptPath), '..')
const SELFTEST_ENV = 'DRAMA_RENDER_DEGRADE_SELFTEST'
const SELFTEST_TEXT_ENV = 'DRAMA_RENDER_DEGRADE_SELFTEST_TEXT'
/** 被变异文本要顶替的目标 skill 相对路径（否则 checkAll 只会因「文件缺失」转红 = 判据假绿） */
const SELFTEST_TARGET_ENV = 'DRAMA_RENDER_DEGRADE_SELFTEST_TARGET'

const SKILLS = [
	{ name: 'drama-storyboard', path: 'skills/drama-storyboard/SKILL.md', version: '0.7.1' },
	{ name: 'drama-motion-video', path: 'skills/drama-motion-video/SKILL.md', version: '0.9.1' },
	{ name: 'drama-qc-review', path: 'skills/drama-qc-review/SKILL.md', version: '0.4.0' },
] as const

/** 旧冲突句：与 `video-timeline-editing 1.1.0` 的实际能力矛盾，必须全部消失。 */
const FORBIDDEN = [
	'平台无成片剪辑',
	'平台无该能力',
	'不在平台能力面',
] as const

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
	process.on(sig, () => process.exit(130))
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** markdown 容错正则：逐字匹配字面串，但允许字间夹 `**`、反引号或空白 */
function mdPattern(literal: string): RegExp {
	return new RegExp([...literal].map(escapeRegExp).join('(?:\\s|\\*{1,2}|`)*'), 'm')
}

function checkOne(skill: (typeof SKILLS)[number], rawText: string): string[] {
	const missing: string[] = []
	// 只扫描正文（`## 变更记录` 之前）：changelog 合法引用旧句作为修订留痕。
	const text = rawText.split(/^##\s*变更记录\s*$/m)[0] ?? rawText
	const expect = (label: string, re: RegExp) => {
		if (!re.test(text)) missing.push(`${skill.name}: ${label}`)
	}
	expect(`version 必须为 "${skill.version}"`, new RegExp(`^version:\\s*"${skill.version.replace(/\./g, '\\.')}"\\s*$`, 'm'))
	expect('缺少渲染开关口径 `VIDEO_TIMELINE_RENDER_ENABLED`', mdPattern('VIDEO_TIMELINE_RENDER_ENABLED'))
	expect('缺少降级交付三要素「timeline 草稿」', mdPattern('timeline 草稿'))
	expect('缺少诚实性硬句「不得声称已出片」', mdPattern('不得声称已出片'))
	for (const bad of FORBIDDEN) {
		if (text.includes(bad)) missing.push(`${skill.name}: 旧冲突句「${bad}」必须删除（与 video-timeline-editing 实际能力矛盾）`)
	}
	return missing
}

function checkAll(texts: Record<string, string>): string[] {
	const errors: string[] = []
	for (const skill of SKILLS) {
		const text = texts[skill.path]
		if (typeof text !== 'string') {
			errors.push(`${skill.name}: 缺少文件内容`)
			continue
		}
		errors.push(...checkOne(skill, text))
	}
	// 裁决 1：商业路径零改动
	const commercial = texts['skills/commercial-video-planning/SKILL.md']
	if (typeof commercial === 'string' && commercial.includes('VIDEO_TIMELINE_RENDER_ENABLED')) {
		errors.push('commercial-video-planning: 不得引入渲染开关口径（裁决 1：硬分流零改动）')
	}
	return errors
}

/** 读取全部受检文件（真实磁盘内容） */
function loadTexts(): Record<string, string> {
	const texts: Record<string, string> = {}
	for (const skill of SKILLS) texts[skill.path] = readFileSync(resolve(root, skill.path), 'utf8')
	texts['skills/commercial-video-planning/SKILL.md'] = readFileSync(
		resolve(root, 'skills/commercial-video-planning/SKILL.md'),
		'utf8',
	)
	return texts
}

if (process.env[SELFTEST_ENV] === '1') {
	const mutatedPath = process.env[SELFTEST_TEXT_ENV]
	const target = process.env[SELFTEST_TARGET_ENV]
	if (!mutatedPath || !target) {
		console.error(`[mutation-selftest] 缺少 ${SELFTEST_TEXT_ENV} 或 ${SELFTEST_TARGET_ENV}`)
		process.exit(2)
	}
	// 关键：以真实文件为底，仅把 target 顶替为变异文本。
	// 若只传变异文件（缺其余文件），checkAll 会因「文件缺失」转红 ⇒ 子进程恒 exit 1 ⇒ 变异自检失去鉴别力。
	const texts = loadTexts()
	if (typeof texts[target] !== 'string') {
		console.error(`[mutation-selftest] 未知目标路径：${target}`)
		process.exit(2)
	}
	texts[target] = readFileSync(mutatedPath, 'utf8')
	const selftestErrors = checkAll(texts)
	if (selftestErrors.length) {
		console.error(`[mutation-selftest] 预期转红：\n${selftestErrors.join('\n')}`)
		process.exit(1)
	}
	console.error('[mutation-selftest] 变异后门禁未转红（判据假绿）')
	process.exit(0)
}

const texts = loadTexts()

const errors = checkAll(texts)
if (errors.length) {
	console.error(errors.join('\n'))
	process.exit(1)
}

// 内存变异自检：逐份破坏关键句，判据必须转红
for (const skill of SKILLS) {
	const original = texts[skill.path]
	const mutations: Array<[string, string]> = [
		['VIDEO_TIMELINE_RENDER_ENABLED', 'VIDEO_TIMELINE_RENDER_ON'],
		['不得声称已出片', '可以声称已出片'],
		['timeline 草稿', '成片视频'],
	]
	for (const [needle, broken] of mutations) {
		if (!original.includes(needle)) {
			console.error(`变异自检失败：${skill.name} 找不到关键句「${needle}」`)
			process.exit(1)
		}
		const mutated = original.replaceAll(needle, broken)
		if (checkAll({ ...texts, [skill.path]: mutated }).length === 0) {
			console.error(`变异自检失败：${skill.name} 把「${needle}」改成「${broken}」后门禁仍绿（判据假绿）`)
			process.exit(1)
		}
	}
}

// 真·子进程变异自检：注入变异文件 ⇒ 子调用 exit 1，绝不改写磁盘 SKILL.md
const mutatedPath = join(tmpdir(), 'drama-render-degrade-mutation-selftest.md')
const originalQc = texts['skills/drama-qc-review/SKILL.md']
const mutatedQc = originalQc.replaceAll('不得声称已出片', '可以声称已出片')
if (mutatedQc === originalQc) {
	console.error('变异自检失败：drama-qc-review 找不到关键句「不得声称已出片」')
	process.exit(1)
}
try {
	writeFileSync(mutatedPath, mutatedQc)
	const res = spawnSync('npx', ['tsx', scriptPath], {
		cwd: root,
		env: {
			...process.env,
			[SELFTEST_ENV]: '1',
			[SELFTEST_TEXT_ENV]: mutatedPath,
			[SELFTEST_TARGET_ENV]: 'skills/drama-qc-review/SKILL.md',
		},
		encoding: 'utf8',
	})
	if (res.status !== 1) {
		console.error(`变异自检失败：子调用退出码为 ${res.status ?? 'null'}（期望 1）`)
		console.error(res.stdout ?? '')
		console.error(res.stderr ?? '')
		process.exit(1)
	}
	// 转红原因必须命中被破坏的那条不变量，否则是「因别的原因红」= 假绿
	if (!(res.stderr ?? '').includes('不得声称已出片')) {
		console.error('变异自检失败：子调用虽 exit 1，但报错未指向被破坏的不变量（不得声称已出片）')
		console.error(res.stderr ?? '')
		process.exit(1)
	}
} finally {
	try {
		unlinkSync(mutatedPath)
	} catch {
		/* 临时文件不存在时忽略 */
	}
}

if (readFileSync(resolve(root, 'skills/drama-qc-review/SKILL.md'), 'utf8') !== originalQc) {
	console.error('变异自检失败：SKILL.md 不应被改写')
	process.exit(1)
}
console.log('drama render degrade contract OK (mutation self-check passed, no tracked file writes)')
