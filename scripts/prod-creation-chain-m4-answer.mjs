#!/usr/bin/env node
/**
 * 剧情七步链路 · **M4 答题驱动**（在 ask_user 的 120 秒活门内真实点选作答）。
 *
 * ## 为什么必须有这个脚本
 *   M4 上一轮实测：agent 在收到消息后 ~41s 发出 `ask_user`（4 题），
 *   **门只活 120s**（服务端 `timeoutMs=120000`）⇒ 人工阅读 + 点击根本来不及
 *   ⇒ 上一轮门真实超时（账本 `waiting_user{resolved, reason:'timeout'}`），
 *   agent 回合收束、**画布零产物**。
 *   本脚本把「发问 → 作答」压进自动化窗口：
 *     ① 真实 UI 发一条消息（真实点击 composer + 真实回车）；
 *     ② 高频轮询服务端权威门状态（`GET /api/agent/threads/:id/state`）；
 *     ③ 一旦 `interruption.status==='pending'` ⇒ 立刻在**页面真实点击**
 *        `.ask-user-card` 的选项（真实 DOM click，非 API 直调）；
 *     ④ 用 CDP Network 事件证明 `POST /api/agent/sessions/:id/answers` 真发出；
 *     ⑤ 继续观察：画布是否出现 `全剧大纲 · <剧名>` 节点 + 链是否自动推进。
 *
 * ## 关键事实（回代码/生产取证，不是猜的）
 *   - AskUserCard.vue：多题卡分页，**点选即推进到下一未答题**（`advanceToNextUnanswered`），
 *     **答满自动提交**（`answeredCount === questions.length` ⇒ `doSubmit`）。
 *     ⇒ 脚本只需「每题点第一个 `.ask-chip`（推荐项在 options[0]）」，点满 4 次即自动 POST。
 *   - `.ask-chip-other`（「其他…」）也是 `.ask-chip` ⇒ 选择器必须排除它，否则会点进自定义输入。
 *   - `submitAnswers` 载荷 = `{threadId, callId, answers}` ⇒ **必须带 threadId**
 *     （runtime 会话键 = `threadId?.trim() || sessionId`），且 `deduped:false` 才算真投递。
 *
 * 用法：
 *   node scripts/prod-creation-chain-m4-answer.mjs --session-id <sid> \
 *     --send "继续" --max-minutes 12
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { appendFileSync, writeFileSync } from 'node:fs'
import { Cdp } from './prod-cdp-smoke.mjs'
import {
	resolveChromeBinary,
	buildChromeArgs,
	closeChromeGracefully,
	waitForCdp,
} from './lib/chrome-lifecycle.mjs'

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
	const i = argv.indexOf(name)
	return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9229),
	width: Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 1600),
	height: Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 1000),
	sessionId: argOf('--session-id', ''),
	send: argOf('--send', ''),
	maxMinutes: Number(argOf('--max-minutes', '12')),
	pollMs: Number(argOf('--poll-ms', '1000')),
	out: argOf('--out', ''),
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function mintToken() {
	const secret = execFileSync('ssh',
		['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
			`docker exec ${cfg.apiContainer} printenv JWT_SECRET`],
		{ encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim()
	const b64 = (d) => Buffer.from(d).toString('base64url').replace(/=+$/, '')
	const now = Math.floor(Date.now() / 1000)
	const input = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
		+ '.' + b64(JSON.stringify({ sub: cfg.sub, iat: now, exp: now + 3600 }))
	const sig = createHmac('sha256', secret).update(input).digest('base64url').replace(/=+$/, '')
	return input + '.' + sig
}
const token = mintToken()

/** ⚠️ 空 body 必须归一为 null（Nest `return null` ⇒ 200 + Content-Length: 0）。 */
async function api(path, shape = 'envelope') {
	const res = await fetch(cfg.base + path, { headers: { authorization: `Bearer ${token}` } })
	const text = await res.text()
	if (!res.ok) throw new Error(`HTTP ${res.status} ${path} :: ${text.slice(0, 200)}`)
	if (!text) return null
	const parsed = JSON.parse(text)
	if (shape === 'raw') return parsed
	return parsed?.data ?? parsed
}

/** 画布文本节点普查（与发现器同口径：type=text，正文非空才算产物）。 */
async function canvasCensus() {
	const session = await api(`/api/sessions/${cfg.sessionId}`)
	const nodes = (session?.canvasData?.nodes ?? session?.canvas?.nodes ?? [])
		.filter((n) => n && n.type === 'text')
	return nodes.map((n) => {
		const d = n.data ?? {}
		const content = typeof d.content === 'string' ? d.content.trim() : ''
		const title = typeof d.title === 'string' ? d.title : (typeof d.prompt === 'string' ? d.prompt : '')
		return { id: n.id, title, contentLen: content.length, head: content.slice(0, 60).replace(/\s+/g, ' ') }
	})
}

async function main() {
	if (!cfg.sessionId) { console.error('missing --session-id'); process.exit(2) }
	if (!cfg.out) cfg.out = `/tmp/lnkpi-m4-answer-${cfg.sessionId}.jsonl`
	writeFileSync(cfg.out, '')

	const { binary } = resolveChromeBinary({ env: process.env })
	const profile = `/tmp/lnkpi-m4-answer-profile-${Date.now()}`
	const child = spawn(binary, buildChromeArgs({ port: cfg.cdpPort, profileDir: profile, width: cfg.width, height: cfg.height }), { stdio: 'ignore' })
	let apiUrl
	try { apiUrl = await waitForCdp({ port: cfg.cdpPort }) } catch (e) { child.kill('SIGTERM'); throw e }

	try {
		const tab = await (await fetch(apiUrl + '/json/new?about:blank', { method: 'PUT' })).json()
		const cdp = new Cdp(tab.webSocketDebuggerUrl)
		await cdp.open()
		for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable']) await cdp.send(m)
		const info = await cdp.send('Browser.getWindowForTarget', {})
		await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { width: cfg.width, height: cfg.height } })
		await sleep(1000)
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
		})
		await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${cfg.sessionId}` })
		for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
		await sleep(9000)

		// ── ① 真实 UI 发消息 ──────────────────────────────────────────────
		if (cfg.send) {
			const opened = await cdp.evalJs(`(() => {
				const shell = document.querySelector('.agent-panel-shell');
				if (shell && getComputedStyle(shell).display !== 'none') return 'already-open';
				const fab = document.querySelector('.agent-fab');
				if (!fab) return 'no-fab';
				fab.click();
				return 'clicked-fab';
			})()`)
			console.log('[answer] 打开对话面板：' + opened)
			await sleep(2500)

			const box = await cdp.evalJs(`(() => {
				const bar = document.querySelector('[data-testid="composer-bare-bar"]');
				if (bar) {
					const r = bar.getBoundingClientRect();
					if (r.width > 0 && r.height > 0) {
						return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), via: 'bar' });
					}
				}
				const ta = document.querySelector('.agent-composer textarea');
				if (!ta) return null;
				const tr = ta.getBoundingClientRect();
				if (tr.width > 0 && tr.height > 0) {
					return JSON.stringify({ x: Math.round(tr.left + tr.width / 2), y: Math.round(tr.top + tr.height / 2), via: 'textarea' });
				}
				return null;
			})()`)
			if (!box) throw new Error('找不到 composer 裸条/输入框（面板可能未打开）')
			const { x, y, via } = JSON.parse(box)
			await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
			await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
			console.log('[answer] 已点击输入区（via=' + via + '）')
			await sleep(1200)

			const filled = await cdp.evalJs(`(() => {
				const ta = document.querySelector('.agent-composer textarea');
				if (!ta) return JSON.stringify({ ok: false, why: 'no textarea' });
				const proto = HTMLTextAreaElement.prototype;
				Object.getOwnPropertyDescriptor(proto, 'value').set.call(ta, ${JSON.stringify(cfg.send)});
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				return JSON.stringify({ ok: true, len: ta.value.length });
			})()`)
			console.log('[answer] 输入框写入：' + filled)
			await sleep(500)
			await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' })
			await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
			console.log('[answer] 已回车提交')
		}

		// ── ② 守候活门 → 真实点选作答 ────────────────────────────────────
		const deadline = Date.now() + cfg.maxMinutes * 60_000
		let answeredCallId = null
		let clickLog = []
		let observedAnswerPost = null
		let lastNodeFingerprint = ''
		const baseline = await canvasCensus()
		console.log('[answer] 画布基线：' + JSON.stringify(baseline))

		while (Date.now() < deadline) {
			// ②a 服务端权威门状态
			let gate = null
			try {
				const st = await api(`/api/agent/threads/${cfg.sessionId}/state`)
				gate = st?.interruption ?? null
			} catch { /* 网络抖动不终止守候 */ }

			// ②b 活门 ⇒ 真实点击作答
			if (gate && gate.status === 'pending' && gate.callId && gate.callId !== answeredCallId) {
				const expiresInMs = Number(gate.expiresAt ?? 0) - Date.now()
				console.log(`[answer] 发现活门 callId=${gate.callId} 剩余=${Math.round(expiresInMs / 1000)}s 题数=${(gate.questions ?? []).length}`)
				// 页面上的卡可能还没渲染（SSE 到达有延迟）⇒ 等一下，最多 15s
				let cardReady = false
				for (let w = 0; w < 15 && !cardReady; w++) {
					const probe = JSON.parse(await cdp.evalJs(`JSON.stringify((() => {
						const card = document.querySelector('.ask-user-card');
						if (!card) return { ready: false, why: 'no-card' };
						const chips = Array.from(card.querySelectorAll('.ask-chip:not(.ask-chip-other):not(.ask-chip-custom)'));
						const meta = card.querySelector('.ask-progress-meta');
						return { ready: chips.length > 0, chips: chips.length, meta: meta ? meta.innerText.replace(/\\s+/g,' ').trim() : '' };
					})())`))
					if (probe.ready) { cardReady = true; console.log('[answer] 提问卡已渲染：' + JSON.stringify(probe)) }
					else await sleep(1000)
				}
				if (!cardReady) {
					console.log('[answer] ⚠️ 活门内提问卡未渲染（web 展示层缺陷候选），跳过点击')
				} else {
					// 逐题点第一个 chip（推荐项）⇒ 自动翻页；答满自动提交
					for (let step = 0; step < 8; step++) {
						const r = JSON.parse(await cdp.evalJs(`(() => {
							const card = document.querySelector('.ask-user-card');
							if (!card) return JSON.stringify({ ok: false, why: 'no-card' });
							const chips = Array.from(card.querySelectorAll('.ask-chip:not(.ask-chip-other):not(.ask-chip-custom)'));
							if (!chips.length) return JSON.stringify({ ok: false, why: 'no-chip' });
							const meta = card.querySelector('.ask-progress-meta');
							const before = meta ? meta.innerText.replace(/\\s+/g,' ').trim() : '';
							const label = (chips[0].innerText || '').replace(/\\s+/g,' ').trim().slice(0, 80);
							chips[0].click();
							return JSON.stringify({ ok: true, clicked: label, before });
						})()`))
						clickLog.push(r)
						console.log(`[answer] 点击选项：${JSON.stringify(r)}`)
						if (!r.ok) break
						await sleep(900)
						// 提交后卡会消失 ⇒ 检测卡是否还在
						const still = await cdp.evalJs(`(() => {
							const card = document.querySelector('.ask-user-card');
							if (!card) return 'gone';
							const meta = card.querySelector('.ask-progress-meta');
							return meta ? meta.innerText.replace(/\\s+/g,' ').trim() : 'no-meta';
						})()`)
						console.log(`[answer]   点后卡状态：${still}`)
						if (still === 'gone') break
					}
					answeredCallId = gate.callId
				}
			}

			// ②c Network 证据：/answers 真发出
			if (!observedAnswerPost) {
				for (const e of cdp.events) {
					if (e.method === 'Network.requestWillBeSent' && String(e.params?.request?.url ?? '').includes('/answers')) {
						observedAnswerPost = {
							at: new Date().toISOString(),
							url: e.params.request.url,
							method: e.params.request.method,
							body: e.params.request.postData ?? null,
						}
						console.log('[answer] ⭐ 捕获 /answers 请求：' + JSON.stringify(observedAnswerPost))
					}
				}
			}

			// ②d 画布产物 + 链状态
			const census = await canvasCensus()
			const newNodes = census.filter((c) => !baseline.some((b) => b.id === c.id))
			const chain = await api(`/api/creation-chains/${cfg.sessionId}`, 'raw')
			const row = {
				at: new Date().toISOString(),
				gate: gate ? { callId: gate.callId, status: gate.status, expiresAt: gate.expiresAt } : null,
				chainState: chain?.state ?? null,
				currentStage: chain?.currentStage ?? null,
				stages: (chain?.stages ?? []).map((s) => `${s.stageId}:${s.status}`).join(' '),
				newCanvasNodes: newNodes,
				answerPostSeen: !!observedAnswerPost,
			}
			appendFileSync(cfg.out, JSON.stringify(row) + '\n')
			// ⚠️ 只在「新增节点集合变化」时打印（否则同一节点会被刷屏几十次，淹没关键证据）。
			const nodeFingerprint = newNodes.map((c) => `${c.id}:${c.contentLen}`).join('|')
			if (nodeFingerprint !== lastNodeFingerprint) {
				lastNodeFingerprint = nodeFingerprint
				console.log('[answer] ⚡ 画布新增节点：' + JSON.stringify(newNodes))
			}
			if (chain?.currentStage && chain.currentStage !== 'S2') {
				console.log(`[answer] ⚡ 链阶段跃迁 → ${chain.currentStage}（state=${chain.state}）`)
			}
			await sleep(cfg.pollMs)
		}

		console.log('\n=== 作答汇总 ===')
		console.log(JSON.stringify({
			answeredCallId,
			clickLog,
			observedAnswerPost,
			answerPostBody: observedAnswerPost?.body ? JSON.parse(observedAnswerPost.body) : null,
		}, null, 2))
		cdp.close()
	} finally {
		const result = await closeChromeGracefully({ child, port: cfg.cdpPort })
		if (result.method !== 'browser.close' && result.method !== 'already-exited') {
			console.error('[chrome-lifecycle] non-graceful exit: ' + JSON.stringify(result))
		}
	}
}
main().catch((e) => { console.error('FATAL ' + (e?.stack ?? e)); process.exit(1) })
