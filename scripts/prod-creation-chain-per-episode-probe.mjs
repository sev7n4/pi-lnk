#!/usr/bin/env node
/**
 * 剧情七步链路 · **逐集剧本流水线 P1（2027-01-01 规格）生产取证探针**。
 *
 * 目的（spec `docs/superpowers/specs/2027-01-01-per-episode-script-pipeline-design.md`
 *      D2/D3/D4/D5，AC-1/AC-3）：
 *   ① 逐集累计**不误判**：S3/S4 只写了前几集（`classifyEpisodeSet` ⇒ `partial`）⇒ 阶段与链保持
 *      `running`、detail 为空、不出现 `needs_repair` / `episode_count_mismatch`；
 *   ② 集齐才问：N 集齐全之后才进入 S4 完成闸 ⇒ `awaiting_user` + `script_freeze_required`；
 *      未齐之前**绝不**出现 `script_freeze_required`（AC-3）；
 *   ③ 未批准不冻结：`awaiting_user` 时 `Story.contentHash / lockedVersion` 仍为空；
 *   ④ 等待态稳定：进入 `awaiting_user` 后连续 tick 不再改写（不反复 touch updatedAt）。
 *
 * ## 隔离环境（不污染既有画布）
 *   `POST /api/stories` 自建 session + Story 绑定；⛔ 探针 Story 标题**不以「全剧大纲」开头**
 *   （种子节点 `data.prompt`=标题 ⇒ 会被 S2 立刻命中）。
 *   链由 `GET /api/creation-chains/:sessionId?create=true&format=drama_short` 建立（D16：建链即 S1=done）。
 *
 * ## 不覆盖（由单测 + 部署产物行为断言覆盖）
 *   「已批准 → 定稿写入 → done」需要制造一条已答的 `script_freeze` 门（写库/会话交互），
 *   本探针只读 DB 不写门 ⇒ 不覆盖；审批后链路见 `creation-chain.discovery.test.ts` AC-4
 *   与生产 dist 断言（`verifyScriptFreeze` v2）。
 *
 * ## 反假绿设计
 *   - 每个观察点都读**库里的真实阶段行**（不是接口自报）；链 `updatedAt` 变化与否分别断言；
 *   - E4/E6/E7 同时断言「未齐**且** 无 script_freeze_required」——只断言「没报错」会被
 *     「链压根没被 tick」（零写入无痕）骗过 ⇒ 必须靠 E3/E5/E8 的**正向状态迁移**先证明 runner 在动。
 *   - 节点标题严格按 `discoverStageArtifacts` 的正则：`全剧大纲 · <名>` / `EPnn 梗概 · <名>` / `EPnn 剧本 · <名>`。
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=<生产用户 id>
 *   node scripts/prod-creation-chain-per-episode-probe.mjs
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { mintJwt } from './prod-cdp-smoke.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-creation-chain-per-episode-token',
	dbPath: '/app/apps/server/data/lnkpi.db',
}

const results = []
const jsonOutIdx = process.argv.indexOf('--json-out')
const jsonOut = jsonOutIdx >= 0 ? process.argv[jsonOutIdx + 1] : ''
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TICK_WAIT_MS = 12_000
const EPISODES = 3

function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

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

/** 容器内 sqlite 只读查询（容器无 curl/wget ⇒ 走 node --experimental-sqlite，正文走 stdin）。 */
function dbQuery(sql) {
	const script = `
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(${JSON.stringify(cfg.dbPath)},{readOnly:true});
const rows=db.prepare(${JSON.stringify(sql)}).all();
process.stdout.write(JSON.stringify(rows));
`
	// ssh 偶发瞬时失败（2027-01-01 实测：E8 处 ssh 中断导致探针 FATAL）⇒ 重试 3 次，
	// 避免「取证脚本自己被网络抖动打断」被误读成「线上行为失败」。
	let lastErr
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			const out = execFileSync(
				'ssh',
				['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
					`docker exec -i ${cfg.apiContainer} node --experimental-sqlite -`],
				{ input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 30_000 },
			)
			return JSON.parse(String(out).trim() || '[]')
		} catch (e) {
			lastErr = e
			if (attempt < 3) { try { execFileSync('sleep', ['1']) } catch { /* ignore */ } }
		}
	}
	throw lastErr
}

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

const chainById = (id) => dbQuery(
	`select id,storyId,sessionId,format,state,currentStage,updatedAt from CreationChain where id='${id}'`,
)[0] ?? null
const stages = (chainId) => dbQuery(
	`select stageId,status,artifactNodeId,artifactNodeIds,artifactHash,confirmed,detail,autoRerunCount,updatedAt
	 from CreationChainStage where chainId='${chainId}' order by stageId asc`,
)
const stageOf = (chainId, stageId) => stages(chainId).find((x) => x.stageId === stageId) ?? null
const storyBySession = (sessionId) => dbQuery(
	`select id,title,episodeCount,contentHash,lockedVersion from Story where sessionId='${sessionId}'`,
)[0] ?? null

async function addNode(sessionId, id, title, content, x = 200, y = 200) {
	return api(`/api/sessions/${sessionId}/canvas`, {
		method: 'PATCH',
		body: JSON.stringify({
			ops: [{
				type: 'add_node',
				payload: { id, nodeType: 'text', position: { x, y }, data: { title, content } },
			}],
		}),
	})
}

function summarize() {
	const failed = results.filter((r) => !r.ok)
	console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
	for (const f of failed) console.log(`  FAIL: ${f.name}`)
	if (jsonOut) {
		writeFileSync(jsonOut, JSON.stringify({ at: new Date().toISOString(), results }, null, 2))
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
	console.log(`[probe] base=${cfg.base} episodes=${EPISODES} tickWait=${TICK_WAIT_MS}ms`)

	// ── E0 runner 闸开着（否则 tick 不跑 ⇒ 全部判据不可观测）───────────────────
	const runnerEnv = containerEnv('CREATION_CHAIN_RUNNER_ENABLED')
	record('E0 生产 runner 闸已开（CREATION_CHAIN_RUNNER_ENABLED=true）', runnerEnv === 'true', {
		value: runnerEnv || '(未设置)',
	})
	if (runnerEnv !== 'true') {
		summarize()
		return
	}

	// ── E1 隔离环境：新建 Story（episodeCount=3）──────────────────────────────
	const stamp = Date.now()
	const storyTitle = `逐集探针 · EP 流水线 ${new Date(stamp).toISOString().slice(0, 16)}`
	const storyRes = await api('/api/stories', {
		method: 'POST',
		body: JSON.stringify({
			title: storyTitle,
			synopsis: '生产取证用隔离项目：验证逐集累计不误判 / 集齐才问完成闸。',
			episodeCount: EPISODES,
		}),
	})
	const story = unwrap(storyRes.json)
	const sessionId = story?.sessionId
	const storyRow = sessionId ? storyBySession(sessionId) : null
	record('E1 隔离环境：新建 Story（自建 session，episodeCount=3 已落库）',
		(storyRes.status === 201 || storyRes.status === 200) && !!sessionId && storyRow?.episodeCount === EPISODES,
		{ status: storyRes.status, storyId: story?.id, sessionId, episodeCount: storyRow?.episodeCount })
	if (!sessionId) {
		summarize()
		return
	}

	// ── E2 建链（D16：S1=done，currentStage=S2）───────────────────────────────
	const createRes = await api(`/api/creation-chains/${sessionId}?create=true&format=drama_short`)
	const body = unwrap(createRes.json) ?? {}
	const chainId = body.id
	record('E2 建链成功（7 阶段 + S1=done + currentStage=S2）',
		createRes.status === 200 && !!chainId && Array.isArray(body.stages) && body.stages.length === 7
			&& body.currentStage === 'S2' && body.state === 'running',
		{ status: createRes.status, chainId, state: body.state, currentStage: body.currentStage })
	if (!chainId) {
		summarize()
		return
	}

	// ── E3 放 S2 全剧大纲 ⇒ 下一 tick S2=done + currentStage=S3（证明 runner 在 tick）──
	const outlineId = `probe-ep-s2-${stamp}`
	const r3 = await addNode(sessionId, outlineId, `全剧大纲 · ${storyTitle}`, '探针占位：全剧大纲正文（仅用于生产取证发现路径）。', 200, 120)
	record('E3a 写入 S2 大纲节点（PATCH /api/sessions/:id/canvas）', r3.status === 200 || r3.status === 201, { status: r3.status, nodeId: outlineId })
	await sleep(TICK_WAIT_MS)
	const s2 = stageOf(chainId, 'S2')
	const c3 = chainById(chainId)
	record('E3b S2 推进：S2=done + 锚点=该节点 + currentStage=S3 + state=running',
		s2?.status === 'done' && s2?.artifactNodeId === outlineId && !!s2?.artifactHash
			&& c3?.currentStage === 'S3' && c3?.state === 'running',
		{ S2: s2, chain: c3 })

	// ── E4 S3 只写 EP01 梗概（partial 1/3）⇒ 不误判 ───────────────────────────
	const synIds = {}
	const r4 = await addNode(sessionId, `probe-ep-s3-01-${stamp}`, `EP01 梗概 · ${storyTitle}`, '探针占位：EP01 梗概。', 200, 260)
	synIds[1] = `probe-ep-s3-01-${stamp}`
	record('E4a 写入 EP01 梗概节点（S3 逐集 1/3）', r4.status === 200 || r4.status === 201, { status: r4.status, nodeId: synIds[1] })
	await sleep(TICK_WAIT_MS)
	const s3p = stageOf(chainId, 'S3')
	const c4 = chainById(chainId)
	record('E4b AC-1 逐集累计：S3 只齐 1/3 ⇒ 链仍 running + S3 未 done + 无 episode_count_mismatch（不误判 repair）',
		c4?.state === 'running' && s3p?.status !== 'done' && s3p?.detail !== 'episode_count_mismatch'
			&& s3p?.detail !== 'episode_sequence_gap' && s3p?.status === 'running' && !s3p?.detail,
		{ chain: c4, S3: s3p })

	// ── E5 补齐 EP02/EP03 梗概 ⇒ S3=done + currentStage=S4 ────────────────────
	let addOk = true
	for (const n of [2, 3]) {
		const id = `probe-ep-s3-0${n}-${stamp}`
		const rr = await addNode(sessionId, id, `EP0${n} 梗概 · ${storyTitle}`, `探针占位：EP0${n} 梗概。`, 200, 260 + n * 20)
		synIds[n] = id
		if (!(rr.status === 200 || rr.status === 201)) addOk = false
	}
	record('E5a 补齐 EP02/EP03 梗概节点（S3 3/3）', addOk, { nodeIds: Object.values(synIds) })
	await sleep(TICK_WAIT_MS)
	const s3f = stageOf(chainId, 'S3')
	const c5 = chainById(chainId)
	let s3NodeCount = 0
	try { s3NodeCount = JSON.parse(s3f?.artifactNodeIds ?? '[]').length } catch { /* 计数保留 0 */ }
	record('E5b S3 齐全 ⇒ S3=done + 锚点 3 个节点 + currentStage=S4 + state=running',
		s3f?.status === 'done' && s3NodeCount === EPISODES && c5?.currentStage === 'S4' && c5?.state === 'running',
		{ S3: s3f, s3NodeCount, chain: c5 })

	// ── E6 S4 只写 EP01 剧本（partial 1/3）⇒ 不误判、未齐不问 ────────────────
	const scriptIds = [`probe-ep-s4-01-${stamp}`]
	const r6 = await addNode(sessionId, scriptIds[0], `EP01 剧本 · ${storyTitle}`, '探针占位：EP01 剧本草稿。', 420, 320)
	record('E6a 写入 EP01 剧本节点（S4 逐集 1/3）', r6.status === 200 || r6.status === 201, { status: r6.status, nodeId: scriptIds[0] })
	await sleep(TICK_WAIT_MS)
	const s4p1 = stageOf(chainId, 'S4')
	const c6 = chainById(chainId)
	record('E6b AC-1/AC-3 逐集 1/3：链仍 running + S4 未 done + detail 为空 + 未出现 script_freeze_required（未齐不问）',
		c6?.state === 'running' && s4p1?.status === 'running' && !s4p1?.detail
			&& s4p1?.detail !== 'script_freeze_required' && s4p1?.detail !== 'episode_count_mismatch',
		{ chain: c6, S4: s4p1 })

	// ── E7 S4 写到 2/3 ⇒ 仍不误判、仍不问 ─────────────────────────────────────
	const r7 = await addNode(sessionId, `probe-ep-s4-02-${stamp}`, `EP02 剧本 · ${storyTitle}`, '探针占位：EP02 剧本草稿。', 420, 340)
	scriptIds.push(`probe-ep-s4-02-${stamp}`)
	record('E7a 写入 EP02 剧本节点（S4 逐集 2/3）', r7.status === 200 || r7.status === 201, { status: r7.status })
	await sleep(TICK_WAIT_MS)
	const s4p2 = stageOf(chainId, 'S4')
	const c7 = chainById(chainId)
	record('E7b AC-1/AC-3 逐集 2/3：链仍 running + S4 未 done + detail 为空 + 未出现 script_freeze_required',
		c7?.state === 'running' && s4p2?.status === 'running' && !s4p2?.detail
			&& s4p2?.detail !== 'script_freeze_required' && s4p2?.detail !== 'episode_count_mismatch',
		{ chain: c7, S4: s4p2 })

	// ── E8 S4 写到 3/3（complete）⇒ 完成闸：awaiting_user + script_freeze_required，未批准不冻结 ──
	const r8 = await addNode(sessionId, `probe-ep-s4-03-${stamp}`, `EP03 剧本 · ${storyTitle}`, '探针占位：EP03 剧本草稿。', 420, 360)
	scriptIds.push(`probe-ep-s4-03-${stamp}`)
	record('E8a 写入 EP03 剧本节点（S4 逐集 3/3）', r8.status === 200 || r8.status === 201, { status: r8.status })
	await sleep(TICK_WAIT_MS)
	const s4f = stageOf(chainId, 'S4')
	const c8 = chainById(chainId)
	const storyAfter = storyBySession(sessionId)
	record('E8b 集齐后完成闸：chain=awaiting_user + currentStage=S4 + S4.detail=script_freeze_required',
		c8?.state === 'awaiting_user' && c8?.currentStage === 'S4' && s4f?.detail === 'script_freeze_required'
			&& s4f?.status !== 'done',
		{ chain: c8, S4: s4f })
	record('E8c 未批准不冻结：Story.contentHash 为空且 lockedVersion 为空（冻结只能由批准后的写路径投影）',
		!storyAfter?.contentHash && (storyAfter?.lockedVersion == null),
		{ story: storyAfter, scriptIds })

	// ── E9 完成闸等待态稳定：再等 2 个 tick 不改写、不误判 ────────────────────
	const before = c8?.updatedAt
	await sleep(TICK_WAIT_MS)
	const c9 = chainById(chainId)
	const s4w = stageOf(chainId, 'S4')
	record('E9 等待态稳定：再等 1 个 tick 仍 awaiting_user + detail 不变 + 链 updatedAt 未变（不反复写库）',
		c9?.state === 'awaiting_user' && s4w?.detail === 'script_freeze_required'
			&& String(c9?.updatedAt) === String(before),
		{ before, after: c9?.updatedAt, chain: c9, S4: s4w })

	summarize()
}

main().catch((e) => {
	console.error('FATAL ' + (e?.stack ?? e))
	process.exit(1)
})
