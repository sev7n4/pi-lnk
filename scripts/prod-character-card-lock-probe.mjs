#!/usr/bin/env node
/**
 * 生产「角色卡锁定」行为探针。
 *
 * 规格：docs/superpowers/specs/2026-12-29-character-card-lock-design.md §8（AC1 端到端）
 *
 * 🔴 判据纪律：**只认服务端事实**。
 *   判据来源固定为三处，全部是服务端落库/返回的真值：
 *   ① `CharacterCard` / `CharacterCardVersion` / `CharacterCardBinding` 三张表（ssh 进 api 容器只读 sqlite）
 *   ② 用户侧端点返回体（`/api/character-cards/*`）
 *   ③ `GenerationRecord.metadata.referenceImages`（真实生成请求里实际发给上游的参考图）
 *   —— **不接受** agent/模型自报、UI 文案、单样本外推。
 *
 * ⭐ 为什么要 n≥6 轮：单轮通过不能证明「每次都这样」。每轮是**完全隔离**的
 *   （独立 session + 独立节点 + 独立角色卡），跑完即清理。
 *
 * ⭐ 零付费设计（除 Phase 2 的一次真实出图外）：
 *   锁定注入发生在「真正调用 provider 之前」，因此绝大多数断言都能在
 *   **不产生任何付费生成**的前提下取证：
 *   - propose 层：`propose-generation` 只落提议，不调 provider（前提：账号切 manual，
 *     否则 Auto 授权会当场自动确认并真的出图 —— 见 readAutoApprove/writeAutoApprove）。
 *   - start 层：`start-image-generation` 在写节点后即调 provider；探针用
 *     **「节点无 prompt」** 的早退路径？—— 不行，锁定会把 prompt 注入进去从而继续出图。
 *     ⇒ 真正零付费的 start 层断言改用 **DB 绑定事实 + 注入字段落库**（见 A3/A5）。
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=<生产用户 id>
 *   node scripts/prod-character-card-lock-probe.mjs                 # 默认 6 轮
 *   LNKPI_ROUNDS=10 node scripts/prod-character-card-lock-probe.mjs # 更多轮次
 *   LNKPI_SKIP_REAL_GEN=1 node scripts/prod-character-card-lock-probe.mjs  # 跳过真实出图（纯零付费）
 */
import { execFileSync } from 'node:child_process'
import { mintJwt } from './prod-cdp-smoke.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-character-card-probe-token',
	dbPath: '/app/apps/server/data/lnkpi.db',
	rounds: Number(process.env.LNKPI_ROUNDS ?? 6),
	skipRealGen: process.env.LNKPI_SKIP_REAL_GEN === '1',
	restorePrefs: process.env.LNKPI_RESTORE_PREFS !== '0',
}

if (!cfg.sub) {
	console.error('missing required env: LNKPI_JWT_SUB')
	process.exit(2)
}

const results = []
function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}
function note(detail) {
	console.log(`      · ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------------ http ----
let cachedToken = ''
function token() {
	if (!cachedToken) cachedToken = mintJwt(cfg)
	return cachedToken
}

async function api(path, method = 'GET', body) {
	const res = await fetch(cfg.base + path, {
		method,
		headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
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

/** 内部端点：x-lnkpi-service-token（非 Bearer）。返回 {status, json, text}，不抛。 */
async function internal(path, body) {
	const res = await fetch(cfg.base + path, {
		method: 'POST',
		headers: { 'x-lnkpi-service-token': internalToken(), 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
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

let cachedInternalToken = ''
function internalToken() {
	if (cachedInternalToken) return cachedInternalToken
	for (const name of ['LNKPI_INTERNAL_SERVICE_TOKEN', 'AGENT_RUNTIME_SERVICE_TOKEN']) {
		const v = containerEnv(name)
		if (v) {
			cachedInternalToken = v
			return v
		}
	}
	throw new Error('内部服务令牌未配置（LNKPI_INTERNAL_SERVICE_TOKEN / AGENT_RUNTIME_SERVICE_TOKEN）')
}

// -------------------------------------------------------------------- db ----
function dbQuery(sql) {
	const script = `
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('${cfg.dbPath}',{readOnly:true});
const rows=db.prepare(${JSON.stringify(sql)}).all();
process.stdout.write(JSON.stringify(rows));
`
	const out = execFileSync(
		'ssh',
		['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', cfg.sshHost, `docker exec -i ${cfg.apiContainer} node --experimental-sqlite -`],
		{ input: script, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 32 * 1024 * 1024 },
	)
	return JSON.parse(String(out).trim() || '[]')
}

function containerEnv(name) {
	try {
		return String(
			execFileSync(
				'ssh',
				['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', cfg.sshHost, `docker exec ${cfg.apiContainer} printenv ${name}`],
				{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] },
			),
		).trim()
	} catch {
		return ''
	}
}

// --------------------------------------------------------------- 画布事实 ----
async function createSession(title) {
	const res = await api('/api/sessions', 'POST', { title })
	const data = res.json?.data ?? res.json
	const id = data?.id ?? data?.session?.id
	if (!id) throw new Error(`create session failed: ${res.text.slice(0, 300)}`)
	return id
}

async function addNode(sessionId, node) {
	const res = await api(`/api/sessions/${sessionId}/canvas`, 'PATCH', {
		ops: [{ type: 'add_node', payload: node }],
	})
	if (res.status !== 200 && res.status !== 201) {
		throw new Error(`add_node failed(${res.status}): ${res.text.slice(0, 300)}`)
	}
	return res
}

/** 读画布（读端点是 GET /api/sessions/:id，不是 /canvas）。 */
async function readCanvas(sessionId) {
	const res = await api(`/api/sessions/${sessionId}`)
	const data = res.json?.data ?? res.json
	const raw = data?.canvasData ?? data?.canvas
	if (typeof raw === 'string') return JSON.parse(raw)
	if (raw && typeof raw === 'object') return raw
	return { nodes: [], edges: [] }
}

function nodeOf(canvas, nodeId) {
	return (canvas.nodes ?? []).find((n) => n.id === nodeId) ?? null
}

async function deleteSession(sessionId) {
	await api(`/api/sessions/${sessionId}`, 'DELETE')
}

// ------------------------------------------------------------------ prefs ----
async function readAutoApprove() {
	const res = await api('/api/provider/bootstrap')
	return res.json?.data?.preferences?.autoApproveGenerations ?? null
}
async function writeAutoApprove(value) {
	const res = await api('/api/provider/preferences', 'PUT', { autoApproveGenerations: value })
	return { status: res.status, text: res.text.slice(0, 200) }
}

// ------------------------------------------------------------------ cards ----
async function cardCreate(payload) {
	const res = await api('/api/character-cards', 'POST', payload)
	return res
}
async function cardUpdate(cardId, payload) {
	return api(`/api/character-cards/${cardId}/update`, 'POST', payload)
}
async function cardDelete(cardId) {
	return api(`/api/character-cards/${cardId}/delete`, 'POST', {})
}
async function cardBind(payload) {
	return api('/api/character-cards/bind', 'POST', payload)
}
async function cardImpact(cardId) {
	return api(`/api/character-cards/impact/${cardId}`)
}
async function nodeBindings(sessionId, nodeId) {
	return api(`/api/character-cards/binding?sessionId=${encodeURIComponent(sessionId)}&nodeId=${encodeURIComponent(nodeId)}`)
}

// ------------------------------------------------------------------ 断言 ----
function check(name, ok, detail) {
	record(name, ok, detail)
	return ok
}

const FORGED_URL = 'https://probe.invalid/forged-reference.png'
const FORGED_VOICE = 'forged-voice-profile'

function anchorFor(round) {
	// ≥50 字、逐字不可拆；每轮不同 ⇒ digest 与版本必然不同
	return `探针角色第${round}号，二十六七岁，黑色齐肩直发，左眉尾一道浅疤，米白针织开衫内搭深灰衬衫，肩背磨旧的棕色帆布包，手腕戴一枚细银镯，走路时习惯微微低头，说话语速偏慢、句尾轻收，整体气质安静克制、不轻易看镜头。`
}

function immutableFor(round) {
	return { 不可变项: [`发色:黑色`, `眉尾疤:浅疤`, `常驻道具:棕色帆布包`], 轮次: round }
}

async function runRound(round, ctx) {
	const tag = `R${round}`
	const sessionId = await createSession(`角色卡锁定探针 ${tag}`)
	const nodeId = `probe-cc-${round}-${Date.now().toString(36)}`
	const cardName = `角色卡锁定探针 ${tag} ${Date.now().toString(36)}`

	// 伪造的节点数据：若锁定不生效，它们就会原样进入生成请求
	await addNode(sessionId, {
		id: nodeId,
		nodeType: 'image',
		data: {
			title: `探针节点 ${tag}`,
			prompt: `占位提示词 ${tag}（不含任何锚点短语）`,
			localRefs: [
				{ id: 'forged-ref', mediaType: 'image', sourceKind: 'asset', label: 'forged', url: FORGED_URL },
			],
			audioVoice: FORGED_VOICE,
		},
	})

	const turnaroundUrl = ctx.turnaroundUrlFor(round)
	const anchor = anchorFor(round)
	const voiceProfileId = ctx.voice.profileId

	// ---- A1 建卡 ----
	const created = await cardCreate({
		name: cardName,
		snapshot: {
			turnaroundUrl,
			turnaroundSource: { source: 'upload' },
			anchorPhrase: anchor,
			immutableTraits: immutableFor(round),
			voiceProfileId,
		},
	})
	if (!check(`${tag} A1 建卡返回 code=0`, created.status === 200 && created.json?.code === 0, created.text.slice(0, 200))) {
		await deleteSession(sessionId)
		return
	}
	const card = created.json?.data ?? {}
	// ⚠️ 建卡返回形状 = { cardId, versionId, versionNo }（P0 仓储契约），
	//    **不是** { id, currentVersionId }（那是 list/get 的形状）——写错会静默拿到 undefined。
	const cardId = card.cardId ?? card.id
	const v1Id = card.versionId ?? card.currentVersionId
	if (!check(`${tag} A1 建卡返回带 cardId/versionId`, !!cardId && !!v1Id, card)) {
		await deleteSession(sessionId)
		return
	}

	const v1Rows = dbQuery(`SELECT id,cardId,versionNo,digest,turnaroundUrl,anchorPhrase,voiceProfileId FROM CharacterCardVersion WHERE cardId='${cardId}'`)
	const v1 = v1Rows[0]
	check(
		`${tag} A1 DB 版本行 v1 落库且字段逐字一致`,
		v1Rows.length === 1 &&
			v1.versionNo === 1 &&
			v1.turnaroundUrl === turnaroundUrl &&
			v1.voiceProfileId === voiceProfileId &&
			v1.anchorPhrase === anchor &&
			typeof v1.digest === 'string' &&
			v1.digest.length > 0,
		v1,
	)

	// ---- A2 绑定 ----
	const bound = await cardBind({ sessionId, nodeId, slot: 'primary', cardVersionId: v1Id })
	if (!check(`${tag} A2 绑定返回 code=0`, bound.status === 200 && bound.json?.code === 0, bound.text.slice(0, 200))) {
		await deleteSession(sessionId)
		return
	}
	const bindRows = dbQuery(`SELECT sessionId,nodeId,slot,cardVersionId FROM CharacterCardBinding WHERE sessionId='${sessionId}' AND nodeId='${nodeId}'`)
	check(
		`${tag} A2 DB 绑定行指向 v1 且 slot=primary`,
		bindRows.length === 1 && bindRows[0].cardVersionId === v1Id && bindRows[0].slot === 'primary',
		bindRows,
	)
	const nb = await nodeBindings(sessionId, nodeId)
	const nbData = nb.json?.data ?? []
	check(
		`${tag} A2 绑定查询回读版本号=1`,
		Array.isArray(nbData) && nbData.length === 1 && nbData[0].versionNo === 1 && nbData[0].cardVersionId === v1Id,
		nbData,
	)

	// ---- A3 锁定注入覆盖伪造参数（propose 层，服务端归一化写入） ----
	const proposed = await internal('/api/agent/internal/propose-generation', {
		sessionId,
		userId: cfg.sub,
		nodeId,
	})
	const canvasAfterPropose = await readCanvas(sessionId)
	const nodeAfterPropose = nodeOf(canvasAfterPropose, nodeId)
	const refs = nodeAfterPropose?.data?.localRefs ?? []
	const refUrls = Array.isArray(refs) ? refs.map((r) => r.url) : []
	check(
		`${tag} A3 注入参考图恰好 1 条且等于角色卡三视图图（伪造 URL 不在列）`,
		proposed.status === 200 &&
			refUrls.length === 1 &&
			refUrls[0] === turnaroundUrl &&
			!refUrls.includes(FORGED_URL),
		{ status: proposed.status, refUrls },
	)
	check(
		`${tag} A3 注入音色等于绑定音色（伪造音色被覆盖）`,
		nodeAfterPropose?.data?.audioVoice === voiceProfileId &&
			nodeAfterPropose?.data?.audioVoice !== FORGED_VOICE,
		{ audioVoice: nodeAfterPropose?.data?.audioVoice },
	)
	check(
		`${tag} A3 注入 prompt 含锚点短语（锁定＝锚点 + 原提示词，原文保留）`,
		typeof nodeAfterPropose?.data?.prompt === 'string' &&
			nodeAfterPropose.data.prompt.includes(anchor) &&
			nodeAfterPropose.data.prompt.includes('锚定短语'),
		{ promptHead: String(nodeAfterPropose?.data?.prompt ?? '').slice(0, 120) },
	)

	// ---- A4 改卡出 v2：v1 逐字不变、绑定仍指 v1 ----
	const updated = await cardUpdate(cardId, {
		snapshot: {
			turnaroundUrl: `${turnaroundUrl}?v=2`,
			turnaroundSource: { source: 'upload' },
			anchorPhrase: `${anchor}（v2 追加）`,
			immutableTraits: immutableFor(round),
			voiceProfileId,
		},
	})
	const v2Rows = dbQuery(`SELECT id,cardId,versionNo,digest,turnaroundUrl,anchorPhrase FROM CharacterCardVersion WHERE cardId='${cardId}' ORDER BY versionNo ASC`)
	const v1After = v2Rows.find((r) => r.versionNo === 1)
	const v2After = v2Rows.find((r) => r.versionNo === 2)
	check(
		`${tag} A4 版本链变 v2 且 v1 行逐字未变`,
		updated.status === 200 &&
			v2Rows.length === 2 &&
			!!v2After &&
			v1After &&
			v1After.id === v1.id &&
			v1After.digest === v1.digest &&
			v1After.turnaroundUrl === v1.turnaroundUrl &&
			v1After.anchorPhrase === v1.anchorPhrase,
		{ versions: v2Rows },
	)
	const bindAfter = dbQuery(`SELECT cardVersionId FROM CharacterCardBinding WHERE sessionId='${sessionId}' AND nodeId='${nodeId}'`)
	check(`${tag} A4 绑定仍指 v1（旧镜头锁旧版本）`, bindAfter.length === 1 && bindAfter[0].cardVersionId === v1Id, bindAfter)

	// ---- A5 旧镜头重生成仍注入 v1 的三视图图 ----
	await internal('/api/agent/internal/propose-generation', { sessionId, userId: cfg.sub, nodeId })
	const canvasR2 = await readCanvas(sessionId)
	const nodeR2 = nodeOf(canvasR2, nodeId)
	const refUrlsR2 = (nodeR2?.data?.localRefs ?? []).map((r) => r.url)
	check(
		`${tag} A5 改卡后旧节点仍注入 v1 三视图图（未漂到 v2）`,
		refUrlsR2.length === 1 && refUrlsR2[0] === turnaroundUrl && refUrlsR2[0] !== `${turnaroundUrl}?v=2`,
		{ refUrls: refUrlsR2 },
	)

	// ---- A6 有绑定删除 ⇒ 只归档，版本保留，影响面告知 ----
	const del = await cardDelete(cardId)
	const cardRow = dbQuery(`SELECT status FROM CharacterCard WHERE id='${cardId}'`)[0]
	const versionsKept = dbQuery(`SELECT COUNT(*) AS n FROM CharacterCardVersion WHERE cardId='${cardId}'`)[0]
	const impactText = String(del.json?.data?.impact ?? '')
	check(
		`${tag} A6 有绑定删除 ⇒ 归档且版本不删`,
		del.status === 200 &&
			del.json?.data?.archived === true &&
			cardRow?.status === 'archived' &&
			Number(versionsKept?.n) === 2,
		{ response: del.json?.data, cardRow, versionsKept },
	)
	check(
		`${tag} A6 影响面告知文案含「不自动标记过期」「不自动重跑付费生成」`,
		impactText.includes('不自动标记过期') && impactText.includes('不自动重跑付费生成'),
		{ impactText },
	)

	// ---- A7 解绑后删除 ⇒ 物理删除 ----
	const unbound = await cardBind({ action: 'unbind', sessionId, nodeId, slot: 'primary' })
	const bindRows2 = dbQuery(`SELECT COUNT(*) AS n FROM CharacterCardBinding WHERE sessionId='${sessionId}' AND nodeId='${nodeId}'`)
	const del2 = await cardDelete(cardId)
	const cardRow2 = dbQuery(`SELECT COUNT(*) AS n FROM CharacterCard WHERE id='${cardId}'`)[0]
	check(
		`${tag} A7 解绑后删除 ⇒ 物理删除（卡行消失）`,
		unbound.status === 200 &&
			Number(bindRows2?.[0]?.n) === 0 &&
			del2.status === 200 &&
			del2.json?.data?.deleted === true &&
			Number(cardRow2?.n) === 0,
		{ unbound: unbound.text.slice(0, 120), bindRows2, del2: del2.json?.data, cardRow2 },
	)

	await deleteSession(sessionId)
}

// ---------------------------------------------------------- 零付费回归面 ----
async function runRegressionChecks(ctx) {
	// ---- R0 未绑定节点：锁定层必须完全旁路（零回归） ----
	const sessionId = await createSession(`角色卡零回归探针 ${Date.now().toString(36)}`)
	const nodeId = `probe-cc-free-${Date.now().toString(36)}`
	await addNode(sessionId, {
		id: nodeId,
		nodeType: 'image',
		data: { title: '未绑定节点', prompt: '自由生成提示词，不含锚点。' },
	})
	const proposed = await internal('/api/agent/internal/propose-generation', { sessionId, userId: cfg.sub, nodeId })
	const canvas = await readCanvas(sessionId)
	const node = nodeOf(canvas, nodeId)
	const refs = node?.data?.localRefs ?? []
	const refUrls = Array.isArray(refs) ? refs.map((r) => r.url) : []
	check(
		'R0 未绑定节点：锁定零回归（不注入参考图/音色，prompt 原样）',
		proposed.status === 200 &&
			refUrls.length === 0 &&
			!node?.data?.audioVoice &&
			node?.data?.prompt === '自由生成提示词，不含锚点。',
		{ status: proposed.status, refUrls, audioVoice: node?.data?.audioVoice, prompt: node?.data?.prompt },
	)
	await deleteSession(sessionId)

	// ---- R1 超参考图上限 ⇒ 显式拒绝并列出超出角色（零付费，start 层读 DB 绑定） ----
	const sessionId2 = await createSession(`角色卡上限探针 ${Date.now().toString(36)}`)
	const nodeId2 = `probe-cc-over-${Date.now().toString(36)}`
	await addNode(sessionId2, {
		id: nodeId2,
		nodeType: 'image',
		// agnes 系模型单图参考上限=1 ⇒ 绑 2 个角色必然超限
		data: { title: '超限节点', prompt: '两个角色的同框镜头。', imageModel: 'agnes-image-default' },
	})
	const cardA = await cardCreate({
		name: `上限探针甲 ${Date.now().toString(36)}`,
		snapshot: {
			turnaroundUrl: ctx.turnaroundUrlFor(901),
			anchorPhrase: anchorFor(901),
			immutableTraits: immutableFor(901),
			voiceProfileId: ctx.voice.profileId,
		},
	})
	const cardB = await cardCreate({
		name: `上限探针乙 ${Date.now().toString(36)}`,
		snapshot: {
			turnaroundUrl: `${ctx.turnaroundUrlFor(902)}?b`,
			anchorPhrase: anchorFor(902),
			immutableTraits: immutableFor(902),
			voiceProfileId: ctx.voice.profileId,
		},
	})
	const a = cardA.json?.data ?? {}
	const b = cardB.json?.data ?? {}
	await cardBind({ sessionId: sessionId2, nodeId: nodeId2, slot: 'primary', cardVersionId: a.versionId ?? a.currentVersionId })
	await cardBind({ sessionId: sessionId2, nodeId: nodeId2, slot: 'cast:乙', cardVersionId: b.versionId ?? b.currentVersionId })
	const started = await internal('/api/agent/internal/start-image-generation', { sessionId: sessionId2, userId: cfg.sub, nodeId: nodeId2 })
	const startedText = `${started.text ?? ''} ${JSON.stringify(started.json ?? {})}`
	check(
		'R1 绑定角色数超模型参考图上限 ⇒ start 层显式拒绝（且不静默丢角色）',
		started.status >= 400 &&
			startedText.includes('角色卡锁定校验失败') &&
			startedText.includes('乙'),
		{ status: started.status, text: startedText.slice(0, 400) },
	)
	// 清理
	for (const c of [a, b]) {
		await cardBind({ action: 'unbind', sessionId: sessionId2, nodeId: nodeId2, slot: 'primary' })
		await cardBind({ action: 'unbind', sessionId: sessionId2, nodeId: nodeId2, slot: 'cast:乙' })
		await cardDelete(c.cardId ?? c.id)
	}
	await deleteSession(sessionId2)
}

// -------------------------------------------------- 真实出图（一次，可关） ----
async function runRealGeneration(ctx) {
	if (cfg.skipRealGen) {
		note('LNKPI_SKIP_REAL_GEN=1 ⇒ 跳过真实出图取证')
		return
	}
	const sessionId = await createSession(`角色卡真实出图探针 ${Date.now().toString(36)}`)
	const nodeId = `probe-cc-real-${Date.now().toString(36)}`
	const cardName = `角色卡真实出图 ${Date.now().toString(36)}`
	const turnaroundUrl = ctx.turnaroundUrlFor(950)
	const anchor = anchorFor(950)

	await addNode(sessionId, {
		id: nodeId,
		nodeType: 'image',
		data: {
			title: '真实出图节点',
			prompt: `她站在雨夜霓虹下，镜头缓慢推近，${anchor}`,
			localRefs: [{ id: 'forged-ref', mediaType: 'image', sourceKind: 'asset', label: 'forged', url: FORGED_URL }],
			audioVoice: FORGED_VOICE,
		},
	})
	const created = await cardCreate({
		name: cardName,
		snapshot: {
			turnaroundUrl,
			turnaroundSource: { source: 'upload' },
			anchorPhrase: anchor,
			immutableTraits: immutableFor(950),
			voiceProfileId: ctx.voice.profileId,
		},
	})
	const card = created.json?.data ?? {}
	await cardBind({ sessionId, nodeId, slot: 'primary', cardVersionId: card.versionId ?? card.currentVersionId })

	const started = await internal('/api/agent/internal/start-image-generation', { sessionId, userId: cfg.sub, nodeId })
	note(`start-image-generation 返回 ${started.status}: ${String(started.text ?? '').slice(0, 200)}`)

	// 轮询生成记录（服务端事实：referenceImages 是真正发给上游的参考图）
	let rec = null
	for (let i = 0; i < 60; i++) {
		const rows = dbQuery(
			`SELECT id,type,status,prompt,model,metadata FROM GenerationRecord WHERE sessionId='${sessionId}' AND nodeId='${nodeId}' ORDER BY createdAt DESC LIMIT 1`,
		)
		if (rows[0]) {
			rec = rows[0]
			if (rec.status !== 'generating') break
		}
		await sleep(5000)
	}
	if (!check('G1 真实出图产生了 GenerationRecord', !!rec, rec)) {
		await deleteSession(sessionId)
		return
	}
	let meta = {}
	try {
		meta = JSON.parse(rec.metadata ?? '{}')
	} catch {
		meta = {}
	}
	const refImgs = Array.isArray(meta.referenceImages) ? meta.referenceImages : []
	check(
		'G1 真实出图请求里的参考图恰好 1 条且等于角色卡三视图图（伪造 URL 未进请求）',
		refImgs.length === 1 && refImgs[0] === turnaroundUrl && !refImgs.includes(FORGED_URL),
		{ refImgs, refsCount: meta.refsCount },
	)
	check(
		'G1 真实出图请求的 prompt 含锚点短语',
		typeof rec.prompt === 'string' && rec.prompt.includes(anchor),
		{ promptHead: String(rec.prompt ?? '').slice(0, 160) },
	)

	await cardBind({ action: 'unbind', sessionId, nodeId, slot: 'primary' })
	await cardDelete(card.cardId ?? card.id)
	await deleteSession(sessionId)
}

// -------------------------------------------------------------------- main ----
async function main() {
	const startedAt = Date.now()

	// ---- preflight ----
	const tables = dbQuery(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'CharacterCard%'`)
	if (
		!check(
			'P0 生产库已有角色卡三张表（migration 已随 api 镜像部署）',
			tables.length === 3,
			tables.map((t) => t.name),
		)
	) {
		console.error('\n角色卡表不存在 ⇒ api 镜像尚未部署 P0 migration，探针无法取证。')
		process.exit(3)
	}

	const voices = dbQuery(`SELECT profileId,source,refUrl FROM VoiceProfileRecord WHERE userId='${cfg.sub}' ORDER BY createdAt ASC`)
	let voice = voices.find((v) => v.source !== 'cloned') ?? voices[0]
	if (!voice) {
		// ⭐ 生产当前可能**一个音色台账都没有**（VoiceStudio 的 clone_voice/design_voice
		//   才会 upsert）⇒ 用户侧建卡必然被「音色未登记」拒。
		//   这里走 **app 自己的 internal 端点**登记一个 designed 音色（与 pi-runtime
		//   VoiceStudio 成功后调的是同一条路径），不是裸写生产 DB。
		const profileId = `lnk-probe-${Date.now().toString(36)}`
		const reg = await internal('/api/agent/internal/voice-profiles', {
			userId: cfg.sub,
			profileId,
			profileName: `lnk-${cfg.sub.slice(-8)}-probe`,
			displayName: '探针音色',
			source: 'designed',
		})
		if (!check('P0 已通过 internal 端点登记探针音色（designed）', reg.status === 200 || reg.status === 201, reg.text.slice(0, 200))) {
			process.exit(3)
		}
		voice = { profileId, source: 'designed', refUrl: null }
		note(`探针音色已登记：${profileId}`)
	} else {
		note(`复用账号已有音色：${voice.profileId}（${voice.source}）`)
	}

	const assets = dbQuery(`SELECT url FROM UserAsset WHERE userId='${cfg.sub}' AND kind='image' ORDER BY createdAt DESC LIMIT 5`)
	const baseTurnaround = assets[0]?.url ?? null
	if (!check('P0 账号有可用图片资产 URL（真实三视图图来源）', !!baseTurnaround, assets)) {
		process.exit(3)
	}

	const ctx = {
		voice,
		turnaroundUrlFor: (round) => `${baseTurnaround}${baseTurnaround.includes('?') ? '&' : '?'}probe=${round}`,
	}

	// 关闭 Auto 授权（否则 propose 会自动确认并真的出图）
	let originalAutoApprove = null
	const autoApprove = await readAutoApprove()
	if (autoApprove === 'auto') {
		originalAutoApprove = autoApprove
		const w = await writeAutoApprove('manual')
		check('P0 已把账号 Auto 授权切到 manual（避免提议自动确认出图）', w.status === 200, w)
	}

	try {
		for (let r = 1; r <= cfg.rounds; r++) {
			console.log(`\n──────── ${tag(r)} ────────`)
			try {
				await runRound(r, ctx)
			} catch (err) {
				record(`${tag(r)} 轮内异常`, false, String(err?.stack ?? err))
			}
		}
		console.log('\n──────── 零付费回归面 ────────')
		await runRegressionChecks(ctx)
		console.log('\n──────── 真实出图取证 ────────')
		await runRealGeneration(ctx)
	} finally {
		if (cfg.restorePrefs && originalAutoApprove === 'auto') {
			const w = await writeAutoApprove('auto')
			note(`已恢复 Auto 授权：${JSON.stringify(w)}`)
		}
	}

	const failed = results.filter((r) => !r.ok)
	console.log(`\n================ 汇总 ================`)
	console.log(`总断言 ${results.length}　通过 ${results.length - failed.length}　失败 ${failed.length}`)
	console.log(`轮次 n=${cfg.rounds}　耗时 ${Math.round((Date.now() - startedAt) / 1000)}s`)
	if (failed.length) {
		console.log('\n失败明细：')
		for (const f of failed) console.log(` - ${f.name}: ${typeof f.detail === 'string' ? f.detail : JSON.stringify(f.detail)}`)
		process.exit(1)
	}
}

function tag(round) {
	return `R${round}`
}

main().catch((err) => {
	console.error('probe crashed:', err)
	process.exit(4)
})
