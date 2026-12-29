#!/usr/bin/env node
/**
 * 剧情七步链路 · **M4 生产守候探针**（真实 UI 驱动 ⇄ 机器观测的并行侧）。
 *
 * ## 它回答什么
 *   M4 是「真实 UI 驱动」：用户在浏览器里建项目、点启动、在对话里产出画布产物。
 *   本探针在**同一条链上**并行观测，回答三个机器才能回答的问题：
 *     ① **链有没有被 tick 推进**：runner 正常 tick 零日志 ⇒ 唯一直接证据 = 链状态变化；
 *     ② **画布上此刻到底有什么**：发现器认的是**画布真实节点**（type=text + 正文非空），
 *        ⇒ 探针直接拉画布、把「每个文本节点的标题 + 正文长度」列出来，
 *        与发现器规则**同口径**（不替 agent 判断产物对不对，只呈现事实）；
 *     ③ **`canvas_snapshot_unavailable` 这条误杀路径是否可达**：
 *        判据 = 生产库 `Session.stagedActions IS NOT NULL` 的行数
 *        （暂存区非空 ⇒ 治理通道退让 ⇒ runner 读不到画布 ⇒ 当前实现当场判死）。
 *        **本探针是这条路径的在线探针**：一旦该计数 > 0，说明 M4 触发了它 ⇒ 提级为必修。
 *
 * ## 为什么必须配「有痕迹的正向动作」
 *   零写入态在 DB 上无痕 ⇒ 「没误判」是弱证据 ⇒ 必须同时观察到
 *   「放入产物 ⇒ 下一 tick 自动推进」才能同时证明「tick 在跑」+「没误判」。
 *   本探针记录每一次**阶段状态跃迁**（含毫秒级时刻）⇒ 跃迁本身就是有痕迹的正向证据。
 *
 * ## 两阶段（可与 UI 驱动并行启动）
 *   ① **发现阶段**：不传 `--session-id` 时，轮询 `GET /api/stories` 找
 *      **标题前缀匹配 `--expect-title`** 的最新项目 ⇒ 拿到 sessionId 后进入监控阶段。
 *      ⇒ 守候探针可以**先于**用户建项目启动，不漏掉建链那一刻。
 *   ② **监控阶段**：每 `--interval-sec` 轮询链状态（API）+ 链/阶段行（DB）+ 画布普查 + 暂存区计数。
 *
 * ## 落盘
 *   每次轮询追加一行 JSON 到 `--out`（默认 `/tmp/lnkpi-m4-monitor-<sessionId>.jsonl`）
 *   ⇒ 进程被回收也**不丢证据**（背景托管 + 本地落盘双保险）。
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=cmrn3ghmt000hpi01fdl0gkjp
 *   # A) 自发现（先起本探针，再让 UI 建项目）
 *   node scripts/prod-creation-chain-m4-monitor.mjs --expect-title M4 --minutes 180
 *   # B) 已知 sessionId
 *   node scripts/prod-creation-chain-m4-monitor.mjs --session-id <sessionId> --minutes 180
 */
import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
	const i = argv.indexOf(name)
	return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sessionId: argOf('--session-id', process.env.LNKPI_SESSION_ID ?? ''),
	expectTitle: argOf('--expect-title', 'M4'),
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	dbPath: process.env.LNKPI_DB_PATH ?? '/app/apps/server/data/lnkpi.db',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-m4-monitor-token',
	intervalSec: Number(argOf('--interval-sec', '5')),
	minutes: Number(argOf('--minutes', '180')),
	out: argOf('--out', ''),
}

if (!cfg.sub) {
	console.error('missing env: LNKPI_JWT_SUB')
	process.exit(2)
}

// ---------------------------------------------------------------- token ----
/** 生产 JWT：从容器 env 取 JWT_SECRET，本地 HS256 签名（复用既有探针同一口径）。 */
function mintToken() {
	const secret = execFileSync(
		'ssh',
		['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
			`docker exec ${cfg.apiContainer} printenv JWT_SECRET`],
		{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] },
	).trim()
	if (secret.length < 32) throw new Error('JWT_SECRET unexpectedly short')
	const b64 = (d) => Buffer.from(d).toString('base64url').replace(/=+$/, '')
	const now = Math.floor(Date.now() / 1000)
	const input = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
		+ '.' + b64(JSON.stringify({ sub: cfg.sub, iat: now, exp: now + 3600 }))
	const sig = createHmac('sha256', secret).update(input).digest('base64url').replace(/=+$/, '')
	writeFileSync(cfg.tokenFile, input + '.' + sig, { mode: 0o600 })
	return input + '.' + sig
}

const token = mintToken()

// ------------------------------------------------------------------ api ----
/**
 * ⚠️ 两个端点**信封口径不同**（回代码核实，不是猜的）：
 *   - `GET /api/sessions/:id`     ⇒ `{code,message,data}` ⇒ 取 `.data`；
 *   - `GET /api/creation-chains/:id` ⇒ **裸对象**（controller 直返 view，不套信封）⇒ 取整体。
 * ⚠️ **空 body 必须归一为 null**：NestJS 对 controller 的 `return null` 发
 *   **200 + Content-Length: 0**（不是 JSON `null`）⇒ `JSON.parse('')` 会抛
 *   「Unexpected end of JSON input」。这正是本仓既有缺陷的现场（见 M4 报告 §缺陷）。
 */
async function api(path, shape = 'envelope') {
	const res = await fetch(cfg.base + path, { headers: { authorization: `Bearer ${token}` } })
	const text = await res.text()
	if (!res.ok) throw new Error(`HTTP ${res.status} ${path} :: ${text.slice(0, 200)}`)
	if (!text) return null
	const parsed = JSON.parse(text)
	if (shape === 'raw') return parsed
	return parsed?.data ?? parsed
}

// ------------------------------------------------------------------ db ----
function dbQuery(sql, params) {
	const script = `
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(${JSON.stringify(cfg.dbPath)},{readOnly:true});
const rows=db.prepare(${JSON.stringify(sql)}).all(...${JSON.stringify(params)});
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

// -------------------------------------------------------------- canvas ----
/** 画布文本节点普查（与发现器同口径：只认 type==='text' 且正文非空）。 */
function census(canvas) {
	const nodes = (canvas?.nodes ?? []).filter((n) => n && n.type === 'text')
	return nodes.map((n) => {
		const d = n.data ?? {}
		const content = typeof d.content === 'string' ? d.content.trim() : ''
		const title = typeof d.title === 'string' ? d.title : (typeof d.prompt === 'string' ? d.prompt : '')
		return {
			id: n.id,
			title: title.slice(0, 60),
			contentLen: content.length,
			head: content.slice(0, 40).replace(/\s+/g, ' '),
		}
	})
}

// ------------------------------------------------------------- discover ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function discoverSessionId() {
	const deadline = Date.now() + cfg.minutes * 60_000
	while (Date.now() < deadline) {
		try {
			const stories = (await api('/api/stories')) ?? []
			const hit = stories
				.filter((s) => typeof s.title === 'string' && s.title.startsWith(cfg.expectTitle) && s.sessionId)
				.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))[0]
			if (hit) {
				console.log(`[m4-monitor] discovered session=${hit.sessionId} story=${hit.id} title=${hit.title}`)
				return hit.sessionId
			}
		} catch (err) {
			console.error(`[m4-monitor] discover error: ${String(err?.message ?? err)}`)
		}
		await sleep(2000)
	}
	throw new Error('discovery timed out')
}

// ----------------------------------------------------------------- main ----
if (!cfg.sessionId) {
	cfg.sessionId = await discoverSessionId()
}
if (!cfg.out) cfg.out = `/tmp/lnkpi-m4-monitor-${cfg.sessionId}.jsonl`

const deadline = Date.now() + cfg.minutes * 60_000
let prev = null
let tick = 0

console.log(`[m4-monitor] session=${cfg.sessionId} interval=${cfg.intervalSec}s until=${cfg.minutes}min`)
console.log(`[m4-monitor] out=${cfg.out}`)

while (Date.now() < deadline) {
	tick += 1
	const row = { at: new Date().toISOString(), tick }
	try {
		const chain = await api(`/api/creation-chains/${cfg.sessionId}`, 'raw')
		const session = await api(`/api/sessions/${cfg.sessionId}`)
		const chainRows = dbQuery(
			'SELECT id, state, currentStage, planDigest, createdAt, updatedAt FROM CreationChain WHERE sessionId = ?',
			[cfg.sessionId],
		)
		const chainId = chainRows[0]?.id ?? null
		const stageRows = chainId
			? dbQuery(
				'SELECT stageId, status, artifactNodeId, artifactHash, detail FROM CreationChainStage WHERE chainId = ? ORDER BY stageId',
				[chainId],
			)
			: []
		const staged = dbQuery('SELECT COUNT(*) AS n FROM Session WHERE stagedActions IS NOT NULL', [])
		const story = dbQuery('SELECT id, title, episodeCount FROM Story WHERE sessionId = ?', [cfg.sessionId])

		row.chain = {
			id: chain?.id ?? chainId,
			state: chain?.state,
			currentStage: chain?.currentStage,
			stages: (chain?.stages ?? []).map((s) => ({
				stageId: s.stageId,
				status: s.status,
				artifactNodeId: s.artifactNodeId ?? null,
				detail: s.detail ?? null,
			})),
		}
		row.dbChain = chainRows[0] ?? null
		row.dbStages = stageRows
		row.stagedSessions = Number(staged?.[0]?.n ?? 0)
		row.story = story[0] ?? null
		row.canvasTextNodes = census(session?.canvasData ?? session?.canvas ?? null)

		// 阶段跃迁 = 「有痕迹的正向证据」
		const key = (s) => `${s.stageId}:${s.status}:${s.detail ?? ''}:${s.artifactNodeId ?? ''}`
		const nowMap = new Map(row.chain.stages.map((s) => [s.stageId, key(s)]))
		const prevMap = new Map((prev?.chain?.stages ?? []).map((s) => [s.stageId, key(s)]))
		const transitions = []
		for (const [stageId, k] of nowMap) {
			const before = prevMap.get(stageId)
			if (before !== undefined && before !== k) transitions.push({ stageId, before, after: k })
		}
		row.transitions = transitions

		appendFileSync(cfg.out, JSON.stringify(row) + '\n')

		const st = row.chain.stages.map((s) => `${s.stageId}:${s.status}${s.detail ? '(' + s.detail + ')' : ''}`).join(' ')
		const trans = transitions.length
			? '  ⚡ ' + transitions.map((t) => `${t.stageId} ${t.before.split(':')[1]}→${t.after.split(':')[1]}`).join(', ')
			: ''
		console.log(
			`[m4] t=${String(tick).padStart(3)} ${row.chain.state} cur=${row.chain.currentStage} | ${st}`
			+ ` | canvasText=${row.canvasTextNodes.length} stagedSessions=${row.stagedSessions}${trans}`,
		)
		for (const t of transitions) console.log(`      ⚡ ${JSON.stringify(t)}`)
		prev = row
	} catch (err) {
		row.error = String(err?.message ?? err)
		appendFileSync(cfg.out, JSON.stringify(row) + '\n')
		console.error(`[m4] t=${tick} poll error: ${row.error}`)
	}
	await sleep(cfg.intervalSec * 1000)
}

console.log(`[m4-monitor] done after ${tick} polls; timeline=${cfg.out}`)
