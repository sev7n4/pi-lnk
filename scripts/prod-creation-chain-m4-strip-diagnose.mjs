#!/usr/bin/env node
/**
 * M4 诊断：**链路条启动入口为何不渲染**。
 *
 * 观测到的事实（生产实时）：
 *   - `GET /api/creation-chains/:sessionId`（无链时）返回 **HTTP 200 + Content-Length: 0**（空 body）
 *   - web 侧 `chainView.value = data` ⇒ `data === ''`
 *   - `hasChain = computed(() => chainView.value !== null)` ⇒ `'' !== null` ⇒ **TRUE**
 *   ⇒ 前端把「**无链**」误判成「**有链**」⇒ 模板走 `<ol>` 分支 ⇒ **启动入口永不渲染**
 *
 * 本脚本取**直接 DOM 证据**（不是代码推理）：
 *   D1 strip 是否渲染
 *   D2 strip 内是否出现 7 个「待开始」阶段行（有链分支的指纹）
 *   D3 是否存在「启动剧情七步链路」按钮 / 篇幅选择器（无链分支的指纹）
 *   D4 页内 fetch 该端点 ⇒ 原始 body 的长度与内容（空 body 指纹）
 *   D5 页面 console 错误 / 失败请求
 *
 * 用法：node scripts/prod-creation-chain-m4-strip-diagnose.mjs --session-id <sid>
 */
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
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
	cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9226),
	width: Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 1440),
	height: Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 900),
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-m4-diag-token',
	sessionId: argOf('--session-id', ''),
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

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

async function main() {
	const { binary } = resolveChromeBinary({ env: process.env })
	const profile = `/tmp/lnkpi-m4-diag-profile-${Date.now()}`
	const child = spawn(binary, buildChromeArgs({ port: cfg.cdpPort, profileDir: profile, width: cfg.width, height: cfg.height }), { stdio: 'ignore' })
	let apiUrl
	try {
		apiUrl = await waitForCdp({ port: cfg.cdpPort })
	} catch (e) { child.kill('SIGTERM'); throw e }

	try {
		const tab = await (await fetch(apiUrl + '/json/new?about:blank', { method: 'PUT' })).json()
		const cdp = new Cdp(tab.webSocketDebuggerUrl)
		await cdp.open()
		for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) await cdp.send(m)
		const info = await cdp.send('Browser.getWindowForTarget', {})
		await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { width: cfg.width, height: cfg.height } })
		await sleep(1000)
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
		})
		await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${cfg.sessionId}` })
		for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
		await sleep(9000)

		const probe = JSON.parse(await cdp.evalJs(`(async () => {
			const strip = document.querySelector('[data-testid="creation-chain-strip"]');
			const steps = Array.from(document.querySelectorAll('[data-testid="creation-chain-step"]'));
			const startBtn = document.querySelector('[data-testid="creation-chain-start"]');
			const fmtSel = document.querySelector('[data-testid="creation-chain-format"]');
			const head = strip ? strip.querySelector('.creation-chain-strip__head') : null;
			let raw = { err: null };
			try {
				const r = await fetch('/api/creation-chains/' + location.pathname.split('/').pop(), {
					headers: { authorization: 'Bearer ' + localStorage.getItem('token') },
				});
				const txt = await r.text();
				raw = { status: r.status, len: txt.length, contentLengthHeader: r.headers.get('content-length'), body: txt.slice(0, 200) };
			} catch (e) { raw = { err: String(e) }; }
			return JSON.stringify({
				href: location.href,
				stripPresent: !!strip,
				stripHeadText: head ? (head.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200) : null,
				stripOuterHtml: strip ? strip.outerHTML.slice(0, 4000) : null,
				stepCount: steps.length,
				stepStatuses: steps.map(s => s.getAttribute('data-stage-id') + ':' + s.getAttribute('data-status')),
				startBtnPresent: !!startBtn,
				formatSelPresent: !!fmtSel,
				chainStateText: (document.querySelector('[data-testid="creation-chain-state"]')?.textContent ?? '').trim(),
				rawFetch: raw,
			});
		})()`))

		record('D1 strip 渲染', probe.stripPresent, { href: probe.href, head: probe.stripHeadText })
		record('D2 strip 内出现 7 个阶段行（有链分支指纹）', probe.stepCount === 7, { stepCount: probe.stepCount, statuses: probe.stepStatuses })
		record('D3 启动按钮 + 篇幅选择器 均缺失（无链分支指纹）', !probe.startBtnPresent && !probe.formatSelPresent, { startBtnPresent: probe.startBtnPresent, formatSelPresent: probe.formatSelPresent })
		record('D4 页内 fetch 该端点：200 + 空 body', probe.rawFetch.status === 200 && probe.rawFetch.len === 0, probe.rawFetch)
		record('D5 链路状态文案为空（chainView 为空串 ⇒ 未进「有链」文案分支）', probe.chainStateText === '', { chainStateText: probe.chainStateText })

		const netFail = cdp.events.filter((e) => e.method === 'Network.loadingFailed').length
		console.log(`\n[net] loadingFailed=${netFail}`)
		console.log('[net] 请求清单：')
		for (const e of cdp.events.filter((x) => x.method === 'Network.requestWillBeSent')) {
			const u = e.params.request.url
			if (!u.includes('/api/')) continue
			console.log(`   ${e.params.request.method} ${u}`)
		}
		console.log('[net] 响应：')
		for (const e of cdp.events.filter((x) => x.method === 'Network.responseReceived')) {
			const u = e.params.response.url
			if (!u.includes('/api/')) continue
			console.log(`   ${e.params.response.status} ${u} mime=${e.params.response.mimeType}`)
		}
		for (const e of cdp.events.filter((x) => x.method === 'Network.loadingFailed')) {
			console.log(`   FAILED ${JSON.stringify(e.params).slice(0, 300)}`)
		}
		console.log('[strip outerHTML]')
		console.log(probe.stripOuterHtml)
		console.log('[console 异常]')
		for (const e of cdp.events.filter((x) => x.method === 'Runtime.exceptionThrown')) {
			const d = e.params.exceptionDetails
			console.log(`   EXCEPTION ${d?.text} :: ${String(d?.exception?.description ?? '').slice(0, 400)}`)
		}
		for (const e of cdp.events.filter((x) => x.method === 'Runtime.consoleAPICalled')) {
			if (e.params.type !== 'error' && e.params.type !== 'warning') continue
			const txt = (e.params.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)
			console.log(`   CONSOLE.${e.params.type} ${txt}`)
		}
		cdp.close()
	} finally {
		const result = await closeChromeGracefully({ child, port: cfg.cdpPort })
		if (result.method !== 'browser.close' && result.method !== 'already-exited') {
			console.error('[chrome-lifecycle] non-graceful exit: ' + JSON.stringify(result))
		}
	}
	const failed = results.filter((r) => !r.ok)
	console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
	for (const f of failed) console.log(`  FAIL: ${f.name}`)
}
main().catch((e) => { console.error('FATAL ' + (e?.stack ?? e)); process.exit(1) })
