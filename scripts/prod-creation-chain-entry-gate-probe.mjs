#!/usr/bin/env node
/**
 * 剧情七步链路 · **P3-M1 入口硬分流**生产取证探针。
 *
 * 目的（spec 2026-12-28-seven-step-chain-p3-design.md D3/D8/D12、AC-4/AC-8）：
 *   证明「商业 / 纯生成画布**建不了链**、且**不产生任何 `CreationChain` 行**」在**生产**上成立。
 *
 * ## 两种模式
 *   --baseline  **零污染**：只做读路径 + 建链前的行数快照。
 *                 ⛔ **绝不在 baseline 里调 `?create=true`** —— 因为 P3-M1 上线前它会**真的建链**，
 *                 留下一行垃圾数据；而且那行会**让上线后的复测失去意义**（C1 规定「已存在的链照常返回」
 *                 ⇒ 复用同一 session 复测会拿到 200 + 旧链 ⇒ 看起来像「门没生效」⇒ **假绿**）。
 *   --verify    **翻转取证**：P3-M1 上线后跑。断言商业画布被**拒**（400 + reason）**且**行数**零增长**。
 *
 * ## 为什么「被动数行数」是恒真判据
 *   生产 `CreationChain` 行数当前为 **0**（至今无人建过链）⇒ 只数行数**永远**是 0 ⇒ 证明不了门在起作用。
 *   ⇒ 必须**主动在商业画布上触发建链**并断言「被拒 + 零行」。
 *
 * ## 反假绿设计
 *   - 断言的是 **HTTP 400 + body 里的具体 reason 串**（`session_not_story_project`），
 *     不是「任意 4xx」—— 端点挂了 / 鉴权挂了也是 4xx，会被误判成「门在起作用」。
 *   - 每次 create-mode 前后都**读路径复查同一 session**（必须仍是 200 + null）⇒ 证明「没建出链」，
 *     而不只是「返回了错误」。
 *   - 合法路径对照：另取一个**有 Story 的 session** 建链 ⇒ 必须 200 + `storyId` 非空 + `format` 在闭集内
 *     ⇒ 证明门**只挡商业画布**，没有把合法路径一起挡掉。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-creation-chain-entry-gate-probe.mjs --baseline
 *
 *   # P3-M1 上线后
 *   node scripts/prod-creation-chain-entry-gate-probe.mjs --verify
 */
import { execFileSync } from 'node:child_process'
import { mintJwt } from './prod-cdp-smoke.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-creation-chain-entry-gate-token',
	dbPath: '/app/apps/server/data/lnkpi.db',
}

const mode = process.argv.includes('--verify') ? 'verify' : 'baseline'
const results = []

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

/** 错误体里的 reason（NestJS 默认：`{statusCode, message:{reason,message}}`；兼容扁平 `reason`）。 */
function reasonOf(body) {
	if (!body || typeof body !== 'object') return ''
	const m = body.message
	if (m && typeof m === 'object' && typeof m.reason === 'string') return m.reason
	if (typeof body.reason === 'string') return body.reason
	if (typeof m === 'string' && m.includes('_')) return m
	return ''
}

/** 生产库里 `CreationChain` 行数（容器内 sqlite；容器无 curl/wget ⇒ 走 node --experimental-sqlite）。
 *  ⚠️ 脚本正文**必须走 stdin 管道**（`docker exec -i … node --experimental-sqlite -`）：
 *  用 `-e '<js>'` 经 ssh 会被远端 shell 的引号规则撕碎（`node:sqlite` 里的单引号直接破语法）。 */
function dbChainCount() {
	const script = `
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('${cfg.dbPath}',{readOnly:true});
const r=db.prepare('select count(*) c from CreationChain').get();
process.stdout.write(String(r.c));
`
	const out = execFileSync(
		'ssh',
		['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
			`docker exec -i ${cfg.apiContainer} node --experimental-sqlite -`],
		{ input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] },
	)
	return Number(String(out).trim())
}

async function main() {
	if (!cfg.sub) {
		console.error('missing required env: LNKPI_JWT_SUB（生产用户 id）')
		process.exit(2)
	}
	token = mintJwt(cfg)
	console.log(`[probe] mode=${mode} base=${cfg.base}`)

	// ① 建一个**隔离的新会话**（商业画布：无 Story 归属）⇒ 保证复测时 session 是全新的。
	const created = await api('/api/sessions', {
		method: 'POST',
		body: JSON.stringify({ title: `probe-creation-chain-entry-gate-${mode}` }),
	})
	const sid = created.json?.data?.id ?? created.json?.data?.session?.id ?? created.json?.id
	if (!sid) {
		record('建隔离会话', false, { status: created.status, body: created.text?.slice(0, 300) })
		return
	}
	record('建隔离会话（商业画布，无 Story 归属）', true, { sessionId: sid, status: created.status })

	const before = dbChainCount()

	// ② 读路径（零写库）：无链 ⇒ 200 + null。证明端点可达、鉴权有效、会话有效。
	const readBefore = await api(`/api/creation-chains/${sid}`)
	const readOk = readBefore.status === 200 && readBefore.json === null
	record('读路径：商业画布无链 ⇒ 200 + null（端点可达 / 鉴权有效 / 零写库）', readOk, {
		status: readBefore.status,
		body: readBefore.text?.slice(0, 200),
	})

	if (mode === 'baseline') {
		const after = dbChainCount()
		record('baseline：未调用 create ⇒ 行数零增长', after === before, { before, after })
		record('baseline：不调 create-mode（避免污染 + 避免让上线后复测失真）', true, {
			note: 'P3-M1 上线前 create-mode 会真的建链并留下垃圾行，且会让上线后复测拿到旧链 → 假绿',
		})
		summarize()
		return
	}

	// ③ create-mode：商业画布必须被拒（400 + 具体 reason）。
	const createAttempt = await api(`/api/creation-chains/${sid}?create=true`)
	const reason = reasonOf(createAttempt.json)
	const rejected = createAttempt.status === 400 && reason === 'session_not_story_project'
	record('create-mode：商业画布被拒 ⇒ 400 + reason=session_not_story_project', rejected, {
		status: createAttempt.status,
		reason,
		body: createAttempt.text?.slice(0, 300),
	})

	// ④ 复查读路径：仍应是 200 + null ⇒ 真的「零行」，不只是「返回了错误」。
	const readAfter = await api(`/api/creation-chains/${sid}`)
	const noRow = readAfter.status === 200 && readAfter.json === null
	record('复查读路径：仍 200 + null ⇒ 拒绝后零 CreationChain 行', noRow, {
		status: readAfter.status,
		body: readAfter.text?.slice(0, 200),
	})

	const after = dbChainCount()
	record('生产库 CreationChain 行数：商业画布建链尝试后零增长', after === before, { before, after })

	// ⑤ 合法路径对照：有 Story 的 session 必须能建链，且 storyId / format 正确。
	const storiesRes = await api('/api/stories')
	const storyList = storiesRes.json?.data ?? storiesRes.json?.stories ?? []
	const withSession = (Array.isArray(storyList) ? storyList : []).find((s) => s?.sessionId)
	if (!withSession) {
		record('合法路径对照：有 Story 的 session 建链', false, {
			note: '该账号下没有带 sessionId 的 Story —— 无法对照，如实标记未取证',
			storiesStatus: storiesRes.status,
			storyCount: Array.isArray(storyList) ? storyList.length : 'n/a',
		})
	} else {
		const legit = await api(`/api/creation-chains/${withSession.sessionId}?create=true`)
		const body = legit.json ?? {}
		const ok =
			legit.status === 200 &&
			typeof body.storyId === 'string' && body.storyId.length > 0 &&
			(body.format === 'drama_short' || body.format === 'drama_long') &&
			Array.isArray(body.stages) && body.stages.length === 7
		record('合法路径对照：有 Story 的 session 建链 ⇒ 200 + storyId 非空 + format 闭集 + 7 阶段', ok, {
			status: legit.status,
			storyId: body.storyId,
			format: body.format,
			stageCount: Array.isArray(body.stages) ? body.stages.length : null,
			body: legit.text?.slice(0, 300),
		})
	}

	summarize()
}

function summarize() {
	const failed = results.filter((r) => !r.ok)
	console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
	for (const f of failed) console.log(`  FAIL: ${f.name}`)
	process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
	console.error('FATAL ' + (e?.stack ?? e))
	process.exit(1)
})
