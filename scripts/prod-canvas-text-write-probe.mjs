#!/usr/bin/env node
/**
 * 生产探针：画布文本节点「建即带正文」端到端取证
 * （spec 2026-12-16-canvas-write-content-contract-design.md §8 生产取证）。
 *
 * ## 这个探针回答什么
 *
 * 事故 `cmxpmwjrh0b4ao201ealwkll2`（2026-12-16 生产）：agent 新建了「全局大纲」「EP01」两个
 * 文本节点，但**正文为空**，而 assistant 仍宣称「EP01 写好了」。
 *
 * 本探针验证修复后的**真实生产形态**：
 *   ① 文本节点的 `data.content` **真落库**（服务端数据面，不是写路径自证）；
 *   ② 工具回执带 `details.writeVerified.match === true`（读回机制在生产生效）。
 *
 * ## 判据纪律（三条独立证据链，缺一不得下结论）
 *
 *   通道 A（服务端数据面）：GET /api/sessions/:id 读画布 → 断言节点 data.content 非空
 *   通道 B（工具回执面）  ：AgentEvent 账本 tool_result → 断言 details.writeVerified.match === true
 *   通道 C（模型意图面）  ：AgentEvent 账本 tool_call → 断言模型**真的**传了 content
 *
 * ⛔ 通道 A **不得**用写路径的返回值代替（那就是「入参回声当成功证据」= 原事故形态）。
 * ⛔ 通道 C 是通道 A 的**必要对照**：若模型压根没传 content，A 的 PASS 只能说明
 *    「模型没要求写正文」，不能说明「正文写入通路是通的」⇒ 不能下「已修复」结论。
 * ⛔ 通道 B 缺失时，只报「读回证据缺失」，**不下**「机制生效」的结论。
 *
 * ⚠️ **账本层级纪律（2026-12-16 修正）**：
 *   - `NestClient.post` 返回 `payload.data`（已拆 `{code,message,data}` 包络）
 *     ⇒ `writeVerified` 在响应的**顶层**；
 *   - runtime 已把它上提到 `tool_result` 的 `details.writeVerified`（结构化可读）；
 *   - 账本行 `data` 是 **UiEvent**（`{toolCallId, name, toolName, result, isError}`），
 *     ⇒ 证据在 `data.result.details.writeVerified`，**不是** `data.writeVerified`。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-canvas-text-write-probe.mjs
 */
import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mintJwt } from './prod-cdp-smoke.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? '').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	// ⭐ mintJwt 会写 token 文件（prod-cdp-smoke.mjs:writeFileSync(cfg.tokenFile)）⇒ 缺它会抛错。
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-canvas-text-write-probe-token',
	// ⭐ 触发「建即带正文」的最小需求：一集一节点 + 大纲节点（对齐原事故形态）。
	message:
		process.env.LNKPI_TARGET_MESSAGE ??
		'帮我写一个 30 秒短剧大纲，并在画布上建两个文本节点：一个写全剧大纲，一个写第一集剧本正文。',
	pollLimitMs: Number(process.env.LNKPI_POLL_LIMIT_MS ?? 600000),
	pollIntervalMs: Number(process.env.LNKPI_POLL_INTERVAL_MS ?? 4000),
}

if (!cfg.base || !cfg.sub) {
	console.error('missing required env: LNKPI_BASE_URL / LNKPI_JWT_SUB')
	process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
	let json
	try {
		json = JSON.parse(text)
	} catch {
		throw new Error(`non-JSON response from ${path}: ${text.slice(0, 300)}`)
	}
	return json
}

/** 建隔离会话。 */
async function createSession() {
	const res = await api('/api/sessions', {
		method: 'POST',
		body: JSON.stringify({ title: 'probe-canvas-text-write' }),
	})
	const data = res?.data ?? res
	const id = data?.id ?? data?.session?.id
	if (!id) throw new Error(`create session failed: ${JSON.stringify(res).slice(0, 300)}`)
	return id
}

/** 读画布（独立读路径：GET /api/sessions/:id，不是写路径返回值）。 */
async function readCanvas(sessionId) {
	const res = await api(`/api/sessions/${sessionId}`)
	const data = res?.data ?? res
	const raw = data?.canvasData ?? data?.canvas
	if (typeof raw === 'string') return JSON.parse(raw)
	if (raw && typeof raw === 'object') return raw
	return { nodes: [], edges: [] }
}

/**
 * 经 SSH 读生产 sqlite 里的 AgentEvent 账本（tool_call / tool_result 原始记录）。
 *
 * ⚠️ 表名是 prisma 模型名原样（`AgentEvent` / `AgentThread`，未做 @@map）。
 * ⚠️ threadId 未必等于 sessionId（AgentThread.id 格式为 `sessionId:suffix`）⇒
 *    这里按 **AgentThread.sessionId** 关联查，而不是假设 threadId === sessionId。
 */
function readLedger(sessionId) {
	const script = `
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/app/apps/server/data/lnkpi.db', { readOnly: true });
const rows = db.prepare(
  "SELECT e.gSeq AS gSeq, e.sSeq AS sSeq, e.type AS type, e.data AS data " +
  "FROM AgentEvent e JOIN AgentThread t ON t.id = e.threadId " +
  "WHERE t.sessionId = ? AND e.type IN ('tool_call','tool_result') " +
  "ORDER BY e.gSeq ASC, e.sSeq ASC"
).all(${JSON.stringify(sessionId)});
console.log(JSON.stringify(rows));
`
	const out = execFileSync(
		'ssh',
		[
			'-o',
			'BatchMode=yes',
			'-o',
			'ConnectTimeout=15',
			cfg.sshHost,
			`docker exec -i ${cfg.apiContainer} node --experimental-sqlite --input-type=module`,
		],
		{ input: script, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
	)
	const lines = out.split('\n').filter((l) => l.trim().startsWith('['))
	return JSON.parse(lines[lines.length - 1] ?? '[]')
}

let token = ''

async function main() {
	console.log(`▶ base=${cfg.base}`)
	token = mintJwt({
		sshHost: cfg.sshHost,
		apiContainer: cfg.apiContainer,
		sub: cfg.sub,
		tokenFile: cfg.tokenFile,
	})
	console.log('✔ JWT ok')

	const sessionId = await createSession()
	console.log(`✔ session=${sessionId}`)

	// 发消息（SSE）。⚠️ 必须消费响应体，否则 nginx/Node 可能因未读而缓冲，
	// 且服务端的 turn 收尾逻辑与客户端是否读流无关，但我们要拿到「回合结束」信号。
	const ac = new AbortController()
	const res = await fetch(`${cfg.base}/api/agent/chat/conversation`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ sessionId, message: cfg.message }),
		signal: ac.signal,
	})
	if (!res.ok) throw new Error(`conversation failed: ${res.status} ${await res.text()}`)
	console.log('✔ conversation started; polling…')

	// 后台消费 SSE（不 await，避免阻塞轮询）。
	const sseDone = (async () => {
		try {
			const reader = res.body.getReader()
			const decoder = new TextDecoder()
			let buf = ''
			for (;;) {
				const { value, done } = await reader.read()
				if (done) break
				buf += decoder.decode(value, { stream: true })
				const lines = buf.split('\n')
				buf = lines.pop() ?? ''
				for (const line of lines) {
					if (!line.startsWith('data: ')) continue
					const payload = line.slice(6).trim()
					if (payload === '[DONE]') return
					try {
						const frame = JSON.parse(payload)
						if (frame?.type === 'text_delta' && typeof frame?.data?.text === 'string') {
							const t = frame.data.text.trim()
							if (t) console.log(`  [sse] ${t.slice(0, 160)}`)
						}
					} catch {
						/* 非 JSON 帧忽略 */
					}
				}
			}
		} catch (err) {
			console.log(`  [sse] 结束：${err.message}`)
		}
	})()

	const deadline = Date.now() + cfg.pollLimitMs
	let canvas = { nodes: [], edges: [] }
	while (Date.now() < deadline) {
		await sleep(cfg.pollIntervalMs)
		canvas = await readCanvas(sessionId)
		const textNodes = (canvas.nodes ?? []).filter((n) => n.type === 'text')
		const withContent = textNodes.filter((n) => typeof n.data?.content === 'string' && n.data.content.trim())
		console.log(
			`  poll: text节点 ${textNodes.length}，带正文 ${withContent.length}，` +
				`正文长度 ${withContent.map((n) => n.data.content.length).join(',')}`,
		)
		if (withContent.length >= 2) break
	}
	await sseDone

	// ── 通道 A：服务端数据面 ──
	const textNodes = (canvas.nodes ?? []).filter((n) => n.type === 'text')
	const withContent = textNodes.filter((n) => typeof n.data?.content === 'string' && n.data.content.trim())
	console.log('\n=== 通道 A：服务端数据面（GET /api/sessions/:id）===')
	console.log(`text 节点数: ${textNodes.length}；带正文: ${withContent.length}`)
	for (const n of textNodes) {
		const c = typeof n.data?.content === 'string' ? n.data.content : ''
		console.log(
			`  - ${n.id} title=${JSON.stringify(n.data?.title ?? '')} status=${n.data?.status ?? ''} ` +
				`contentLen=${c.length} pendingFill=${n.data?.pendingFill ?? false}`,
		)
	}

	// ── 通道 B / C：账本 ──
	console.log('\n=== 通道 B/C：AgentEvent 账本 ===')
	let ledger = []
	try {
		ledger = readLedger(sessionId)
		console.log(`  账本行数: ${ledger.length}`)
	} catch (err) {
		console.log(`  ⚠️ 账本读取失败：${err.message}`)
	}

	const evidence = []
	const intentCalls = []
	for (const row of ledger) {
		let d
		try {
			d = JSON.parse(row.data)
		} catch {
			continue
		}
		const toolName = d?.toolName ?? d?.name ?? '?'
		if (row.type === 'tool_call') {
			const args = d?.args ?? {}
			const content = typeof args.content === 'string' ? args.content : ''
			if (content) {
				intentCalls.push({ tool: toolName, contentLen: content.length })
			}
			continue
		}
		if (row.type !== 'tool_result') continue
		// ⚠️ 层级：UiEvent.tool_result = {toolCallId, name, toolName, result, isError}
		//    ⇒ 证据在 result.details.writeVerified（runtime 已上提到 details）。
		const wv = d?.result?.details?.writeVerified
		if (wv) {
			evidence.push({ tool: toolName, wv, isError: d?.isError === true })
			console.log(
				`  ✔ ${toolName}: match=${wv.match} isError=${d?.isError === true} ` +
					`intendedLen=${wv.intended?.contentLen ?? '-'} readBackLen=${wv.readBack?.contentLen ?? '-'}`,
			)
		}
	}
	console.log(`  模型带 content 的 tool_call: ${intentCalls.length} 次 ` +
		`${intentCalls.map((x) => `${x.tool}(${x.contentLen}字)`).join(', ')}`)
	if (evidence.length === 0) {
		console.log('  ⚠️ 未观测到 writeVerified 证据（可能未部署新 runtime，或本次未走带正文的写工具）')
	}

	// ── 结论 ──
	console.log('\n=== 结论 ===')
	const aOk = withContent.length >= 2
	const bOk = evidence.length > 0 && evidence.every((x) => x.wv.match === true)
	const cOk = intentCalls.length > 0
	console.log(`通道 A（正文真落库）  : ${aOk ? 'PASS' : 'FAIL'}（带正文节点 ${withContent.length} 个）`)
	console.log(`通道 B（读回证据）      : ${bOk ? 'PASS' : evidence.length ? 'FAIL' : 'NO-EVIDENCE'}`)
	console.log(`通道 C（模型意图面）    : ${cOk ? 'PASS' : 'FAIL'}（模型带 content 的 tool_call ${intentCalls.length} 次）`)
	if (aOk && bOk && cOk) {
		console.log('\n✅ 三通道均通过：模型传了正文 + 正文真落库 + 读回机制在生产生效。')
	} else {
		console.log('\n❌ 未达成三通道通过 —— 详见上方明细，不下「已修复」结论。')
		process.exitCode = 1
	}
}

main()
	.catch((err) => {
		console.error('probe failed:', err)
		process.exitCode = 1
	})
	.finally(() => {
		try {
			rmSync(cfg.tokenFile, { force: true })
		} catch {
			/* token 文件清理失败不影响结论 */
		}
	})
