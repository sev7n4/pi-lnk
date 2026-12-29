#!/usr/bin/env node
/**
 * 剧情七步链路 · **runner 闸（`CREATION_CHAIN_RUNNER_ENABLED`）开闸**生产取证探针。
 *
 * 目的（spec `docs/superpowers/specs/2026-12-28-seven-step-chain-p3-design.md`
 *      D15 / D15b / D16、AC-14 / AC-15 / AC-16）：
 *   ① 开闸 ⇒ runner 真的在 tick（旧链被 tick 推到超时交回）；
 *   ② D15 等待语义：产物未沉淀 ⇒ 链仍 running + 阶段仍 pending + **零状态改动**；
 *   ③ D16 建链即完成：S1=done（锚点取自计划契约）+ currentStage=S2 + 其余 6 阶段仍 pending；
 *   ④ D15 等待上界：pending 阶段等待 > 30 分钟 ⇒ needs_repair + reason 精确 `stage_artifact_timeout`；
 *   ⑤ AC-14 后半句：放入合规产物 ⇒ **下一 tick 自动推进**（S2 ⇒ done ⇒ currentStage=S3）。
 *
 * ## 两种模式
 *   --precheck  **只读零污染**：开闸**前**跑。
 *                 · P1 容器 env 里没有（或不是）`CREATION_CHAIN_RUNNER_ENABLED=true`
 *                 · P2 存在 running 链（用于观察 runner 是否在动它）
 *                 · P3 观测窗内 running 链 `updatedAt` **冻结**（⇒ runner 确实没在 tick）
 *   --verify    **开闸后**跑（V1…V6，见上）。
 *
 * ## 隔离环境（不污染既有画布）
 *   `POST /api/stories` 会**自建 session + Story 绑定** ⇒ 探针用**全新**的 Story/session，
 *   不碰任何既有画布。⛔ 探针 Story 的标题**故意不匹配** S2 发现规则（不以「全剧大纲」开头），
 *   否则 `storiesService.create` 播的种子节点（`data.prompt` = 标题）会被 S2 立刻命中 ⇒
 *   「先等待、后放产物」的顺序被破坏。
 *
 * ## 反假绿设计
 *   - **V2 是 runner 活性的唯一直接证据**：闸未开时链永远停在 running ⇒ 只有「闸开 + 链真的被 tick
 *     + 超时判定真的跑过」三者同时成立，链才会翻成 needs_repair。任何一环缺失，V2 必 FAIL。
 *   - **V4 不用「没报错」当判据**（vacuous pass）：断言的是**具体状态位** + **`updatedAt` 逐毫秒不变**。
 *   - **V4 不能单独证明「链被 tick 过」**（零写入 ⇒ 无痕）⇒ 必须与 V2 合读：
 *     V2 证明 timer 活着，V4 证明活着的时候没把等待中的链误判成故障。
 *   - **V5 才是「链被 tick 过 + 发现路径真的работает」的直接证据**：画布写入后 S2 变 done ⇒
 *     只能是 runner tick 驱动了发现路径 ⇒ 顺带补上 V4 的空档。
 *   - **V5 写入前后都读画布**（`GET /api/sessions/:id`）⇒ 断言「节点确实落库」，
 *     避免「写失败 ⇒ 发现不到 ⇒ 断言空转」。
 *   - **D16 的 S1 锚点取自链自己的 `plan.stages[S1].outputAnchor`**（契约派生），
 *     ⛔ 不硬编码字面量。
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=<生产用户 id>
 *   node scripts/prod-creation-chain-runner-gate-probe.mjs --precheck
 *   # —— 开闸 ——
 *   node scripts/prod-creation-chain-runner-gate-probe.mjs --verify --wait-sec 20
 *   # —— 等满 30 分钟上界（可选，零额外污染）——
 *   node scripts/prod-creation-chain-runner-gate-probe.mjs --verify --wait-sec 1860
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { mintJwt } from './prod-cdp-smoke.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-creation-chain-runner-gate-token',
	dbPath: '/app/apps/server/data/lnkpi.db',
}

const mode = process.argv.includes('--verify') ? 'verify' : 'precheck'
const waitIdx = process.argv.indexOf('--wait-sec')
const waitSec = waitIdx >= 0 ? Number(process.argv[waitIdx + 1]) : 20
const jsonOutIdx = process.argv.indexOf('--json-out')
const jsonOut = jsonOutIdx >= 0 ? process.argv[jsonOutIdx + 1] : ''
const results = []

function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()

let token = ''

async function api(path, init = {}) {
	const res = await fetch(`${cfg.base}${path}`, {
		...init,
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${token}`,
			...(init.headers ?? {}),
		},
	})
	const text = await res.text()
	let json = null
	try {
		json = JSON.parse(text)
	} catch {
		/* 非 JSON 保留原文 */
	}
	return { status: res.status, json, text }
}

/** 兼容两种响应壳：裸对象（creation-chains）与 `{code,message,data}`（stories / sessions）。 */
function unwrap(json) {
	if (json && typeof json === 'object' && 'data' in json && ('code' in json || 'message' in json)) return json.data
	return json
}

/** 容器内 sqlite 只读查询（容器无 curl/wget ⇒ 走 node --experimental-sqlite）。
 *  ⚠️ 正文必须走 stdin 管道（`docker exec -i … node --experimental-sqlite -`）。 */
function dbQuery(sql) {
	const script = `
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('${cfg.dbPath}',{readOnly:true});
const rows=db.prepare(${JSON.stringify(sql)}).all();
process.stdout.write(JSON.stringify(rows));
`
	const out = execFileSync(
		'ssh',
		['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
			`docker exec -i ${cfg.apiContainer} node --experimental-sqlite -`],
		{ input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] },
	)
	return JSON.parse(String(out).trim() || '[]')
}

/** 容器 env（只读）。 */
function containerEnv(name) {
	try {
		const out = execFileSync(
			'ssh',
			['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
				`docker exec ${cfg.apiContainer} printenv ${name}`],
			{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] },
		)
		return String(out).trim()
	} catch {
		return ''
	}
}

function chains() {
	return dbQuery('select id,sessionId,storyId,format,state,currentStage,planDigest,createdAt,updatedAt from CreationChain order by createdAt asc')
}

function stages(chainId) {
	return dbQuery(`select stageId,status,artifactNodeId,artifactHash,confirmed,detail,autoRerunCount,updatedAt from CreationChainStage where chainId='${chainId}' order by stageId asc`)
}

function chainById(id) {
	return chains().find((c) => c.id === id) ?? null
}

/** 画布节点（读端点是 `GET /api/sessions/:id`，不是 `/canvas`）。 */
async function canvasNodes(sessionId) {
	const res = await api(`/api/sessions/${sessionId}`)
	const body = unwrap(res.json)
	const raw = body?.canvasData
	if (typeof raw === 'string') {
		try {
			return JSON.parse(raw).nodes ?? []
		} catch {
			return []
		}
	}
	return raw?.nodes ?? []
}

function summarize() {
	const failed = results.filter((r) => !r.ok)
	console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
	for (const f of failed) console.log(`  FAIL: ${f.name}`)
	if (jsonOut) {
		writeFileSync(jsonOut, JSON.stringify({ mode, at: nowIso(), results }, null, 2))
		console.log(`[probe] JSON 摘要写入 ${jsonOut}`)
	}
	process.exit(failed.length ? 1 : 0)
}

async function main() {
	if (!cfg.sub) {
		console.error('missing required env: LNKPI_JWT_SUB（生产用户 id）')
		process.exit(2)
	}
	token = mintJwt(cfg)
	console.log(`[probe] mode=${mode} base=${cfg.base} waitSec=${waitSec}`)

	// ─────────────────────────────────────────────────────────── precheck ──
	if (mode === 'precheck') {
		const envVal = containerEnv('CREATION_CHAIN_RUNNER_ENABLED')
		record('P1 闸未开：容器 env 里 CREATION_CHAIN_RUNNER_ENABLED 不是 "true"', envVal !== 'true', {
			envValue: envVal || '(未设置)',
		})

		const before = chains()
		const running = before.filter((c) => c.state === 'running')
		record('P2 生产库存在 running 链（用于观察 runner 是否在动它）', running.length > 0, {
			total: before.length,
			running: running.map((c) => ({ id: c.id, currentStage: c.currentStage, updatedAt: c.updatedAt })),
		})

		const probe = running[0]
		if (!probe) {
			record('P3 runner 未在 tick：观测窗内 running 链 updatedAt 冻结', false, {
				note: '没有 running 链 ⇒ 本判据不可观测（vacuous）⇒ 如实标记未取证',
			})
			summarize()
			return
		}
		console.log(`[probe] 观测 45s：链 ${probe.id} 的 updatedAt 是否变化…`)
		await sleep(45_000)
		const after = chainById(probe.id)
		const frozen = after && String(after.updatedAt) === String(probe.updatedAt)
		record('P3 runner 未在 tick：观测窗内 running 链 updatedAt 冻结', Boolean(frozen), {
			chainId: probe.id,
			before: probe.updatedAt,
			after: after?.updatedAt,
			note: '闸未开 ⇒ tick 不跑 ⇒ 链状态零变化（这是「未取证」的正常基线，不是失败）',
		})
		summarize()
		return
	}

	// ──────────────────────────────────────────────────────────── verify ──
	// V1 闸已开。
	const envVal = containerEnv('CREATION_CHAIN_RUNNER_ENABLED')
	record('V1 闸已开：容器 env CREATION_CHAIN_RUNNER_ENABLED == "true"', envVal === 'true', {
		envValue: envVal || '(未设置)',
	})

	// V2 runner 活性 + 上界判定：开闸前就存在的那条链必须已被 tick 推到 needs_repair。
	const all = chains()
	const timedOut = all.find((c) => {
		const s = stages(c.id).find((x) => x.stageId === 'S1')
		return c.state === 'needs_repair' && s?.detail === 'stage_artifact_timeout'
	})
	record('V2 runner 活性：存在被 tick 判为 needs_repair/stage_artifact_timeout 的链', Boolean(timedOut), {
		chains: all.map((c) => {
			const ss = stages(c.id)
			return {
				id: c.id,
				state: c.state,
				currentStage: c.currentStage,
				createdAt: c.createdAt,
				updatedAt: c.updatedAt,
				stageDetails: ss.filter((x) => x.detail).map((x) => `${x.stageId}:${x.status}:${x.detail}`),
			}
		}),
	})

	// ── 隔离环境：新建 Story（自建 session）⇒ 建链（不碰既有画布）──────────────
	const storyRes = await api('/api/stories', {
		method: 'POST',
		body: JSON.stringify({
			title: `P3 探针 · 开闸取证 ${new Date().toISOString().slice(0, 16)}`,
			synopsis: '生产取证用隔离项目：验证 D15 等待语义 / D16 建链即完成 / 等待上界 / 放入产物后自动推进。',
			episodeCount: 1,
		}),
	})
	const story = unwrap(storyRes.json)
	const sessionId = story?.sessionId
	record('V3a 隔离环境：新建 Story（自建 session）', storyRes.status === 201 || storyRes.status === 200, {
		status: storyRes.status,
		storyId: story?.id,
		sessionId,
		title: story?.title,
		body: storyRes.text?.slice(0, 300),
	})
	if (!sessionId) {
		summarize()
		return
	}

	const createRes = await api(`/api/creation-chains/${sessionId}?create=true&format=drama_short`)
	const body = unwrap(createRes.json) ?? {}
	const newChainId = body.id
	record('V3b 建链成功（7 阶段 + storyId 非空 + plan 契约下发）', createRes.status === 200 && !!newChainId && Array.isArray(body.stages) && body.stages.length === 7, {
		status: createRes.status,
		chainId: newChainId,
		storyId: body.storyId,
		format: body.format,
		state: body.state,
		currentStage: body.currentStage,
		stageCount: Array.isArray(body.stages) ? body.stages.length : null,
		body: createRes.text?.slice(0, 400),
	})
	if (!newChainId) {
		summarize()
		return
	}

	// D16：S1=done，锚点取自**链自己的 plan 契约**（⛔ 不硬编码字面量）；其余 6 阶段仍 pending。
	const planStages = body.plan?.stages ?? []
	const s1Anchor = planStages.find((s) => s.stageId === 'S1')?.outputAnchor
	const st0 = stages(newChainId)
	const s1 = st0.find((x) => x.stageId === 'S1')
	const others = st0.filter((x) => x.stageId !== 'S1')
	const d16Ok =
		body.currentStage === 'S2' &&
		body.state === 'running' &&
		s1?.status === 'done' &&
		s1?.confirmed === 1 &&
		s1?.artifactNodeId === s1Anchor &&
		!!s1?.artifactHash &&
		others.length === 6 &&
		others.every((x) => x.status === 'pending')
	record('V3c D16 建链即完成：S1=done(锚点=计划契约 outputAnchor, confirmed, hash 非空) + currentStage=S2 + 其余 6 阶段仍 pending', Boolean(d16Ok), {
		chainId: newChainId,
		currentStage: body.currentStage,
		state: body.state,
		s1OutputAnchorFromPlan: s1Anchor,
		S1: s1,
		others: others.map((x) => `${x.stageId}:${x.status}`),
	})

	// V4 D15 等待语义：等 N 秒（≥4 个 tick）后仍 running / S2 pending / detail 空 / updatedAt 未变。
	const snapBefore = chainById(newChainId)
	console.log(`[probe] 观测 ${waitSec}s：链 ${newChainId} 是否被误判成 needs_repair…`)
	await sleep(waitSec * 1000)
	const snapAfter = chainById(newChainId)
	const s2After = stages(newChainId).find((x) => x.stageId === 'S2')
	const d15Ok =
		snapAfter?.state === 'running' &&
		snapAfter?.currentStage === 'S2' &&
		s2After?.status === 'pending' &&
		!s2After?.detail &&
		String(snapAfter?.updatedAt) === String(snapBefore?.updatedAt)
	record('V4 D15 等待语义：链仍 running + S2 仍 pending + detail 空 + 链 updatedAt 未变（零状态改动）', Boolean(d15Ok), {
		chainId: newChainId,
		waitSec,
		state: snapAfter?.state,
		currentStage: snapAfter?.currentStage,
		updatedAtBefore: snapBefore?.updatedAt,
		updatedAtAfter: snapAfter?.updatedAt,
		S2: s2After,
		note: '零写入 ⇒ 无 DB 痕迹 ⇒ 「被 tick 过」需与 V2 合读；直接证据 = V5',
	})

	// V5 AC-14 后半句：放入合规产物 ⇒ 下一 tick 自动推进（S2 ⇒ done ⇒ currentStage=S3）。
	const nodeId = `probe-outline-${Date.now()}`
	const outlineTitle = '全剧大纲 · 探针'
	const beforeNodes = await canvasNodes(sessionId)
	record('V5a 基线：画布上尚无 S2 产物节点（发现前）', !beforeNodes.some((n) => n?.id === nodeId), {
		sessionId,
		nodeCount: beforeNodes.length,
	})

	const patchRes = await api(`/api/sessions/${sessionId}/canvas`, {
		method: 'PATCH',
		body: JSON.stringify({
			ops: [{
				type: 'add_node',
				payload: {
					id: nodeId,
					nodeType: 'text',
					position: { x: 320, y: 220 },
					data: { title: outlineTitle, content: '探针占位：全剧大纲正文（非业务内容，仅用于生产取证发现路径）。' },
				},
			}],
		}),
	})
	record('V5b 画布写入：PATCH /api/sessions/:id/canvas（唯一合法写通道）落 S2 产物节点', patchRes.status === 200 || patchRes.status === 201, {
		status: patchRes.status,
		nodeId,
		title: outlineTitle,
		body: patchRes.text?.slice(0, 300),
	})

	const afterNodes = await canvasNodes(sessionId)
	const landed = afterNodes.find((n) => n?.id === nodeId)
	record('V5c 复查画布：节点确实落库（避免「写失败 ⇒ 断言空转」）', Boolean(landed), {
		found: landed ?? null,
	})

	console.log('[probe] 观测 25s：等下一 tick 把 S2 推成 done…')
	await sleep(25_000)
	const st1 = stages(newChainId)
	const s2Final = st1.find((x) => x.stageId === 'S2')
	const chainFinal = chainById(newChainId)
	const advancedOk =
		s2Final?.status === 'done' &&
		s2Final?.artifactNodeId === nodeId &&
		!!s2Final?.artifactHash &&
		s2Final?.confirmed === 1 &&
		chainFinal?.currentStage === 'S3' &&
		chainFinal?.state === 'running' &&
		String(chainFinal?.updatedAt) !== String(snapBefore?.updatedAt)
	record('V5d AC-14 后半句：放入合规产物 ⇒ 下一 tick 自动推进（S2=done + 锚点=该节点 + currentStage=S3 + 链 updatedAt 已变）', Boolean(advancedOk), {
		chainId: newChainId,
		S2: s2Final,
		chainState: chainFinal?.state,
		chainCurrentStage: chainFinal?.currentStage,
		updatedAtBefore: snapBefore?.updatedAt,
		updatedAtAfter: chainFinal?.updatedAt,
	})

	// V6 等待上界：若 wait-sec >= 上界（30 分钟），断言当前 pending 阶段已因超时交回。
	if (waitSec >= 1800) {
		const pendingStage = st1.find((x) => x.status === 'pending')
		record('V6 D15b 等待上界：pending 阶段等待 > 30 分钟 ⇒ needs_repair + reason=stage_artifact_timeout', chainFinal?.state === 'needs_repair' && pendingStage?.detail === 'stage_artifact_timeout', {
			chainId: newChainId,
			chainState: chainFinal?.state,
			pendingStage: pendingStage ?? null,
			waitSec,
		})
	} else {
		record('V6 D15b 等待上界（--wait-sec < 1800 ⇒ 本轮未覆盖）', false, {
			note: '等待上界需等满 30 分钟；本轮只覆盖「未超时 ⇒ 仍 running/仍 pending」（见 V4）',
			waitSec,
		})
	}

	summarize()
}

main().catch((e) => {
	console.error('FATAL ' + (e?.stack ?? e))
	process.exit(1)
})
