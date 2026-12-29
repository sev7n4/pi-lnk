#!/usr/bin/env node
/**
 * 剧情七步链路 · **M4 生产 UI 驱动**（第一步：建项目 → 选篇幅 → 启动链路）。
 *
 * ## 为什么必须走真实浏览器点击（而不是直接打 API）
 *   M4 的口径是「**真实 UI 驱动**」⇒ 启动入口必须由**页面上那个按钮**点出来。
 *   这条路径包含三段各自可能出错的接线，任一段断了 API 直接调都会「假绿」：
 *     ① 前端门控（`storyProjectState==='ready'` 且有 Story ⇒ 才渲染入口）
 *        + 篇幅选择器（`drama_short` / `drama_long`）；
 *     ② 按钮点击 ⇒ `GET /api/creation-chains/:sessionId?create=true&format=...`
 *        （**含建链事务**：S1 建链即完成 + 7 阶段行落库）；
 *     ③ 链落库 ⇒ runner 每 5 秒 tick ⇒ 画布发现驱动推进。
 *   直接打 API 会把 ① 整段跳过 ⇒ 「入口硬分流（P3-M1 C4）」就永远没被真正验过。
 *
 * ## Chrome 生命周期
 *   二进制解析 / 启动参数 / 优雅关闭**全部走 `scripts/lib/chrome-lifecycle.mjs`**
 *   （顶层脚本不得硬编码真 Chrome 路径 —— CI 门禁 `chrome-lifecycle` 的红线）。
 *
 * ## 产出（交给上层 / 报告）
 *   stdout 的最后一行 JSON：`{ sessionId, chainId, workflowUrl, sseUrl, ... }`
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=cmrn3ghmt000hpi01fdl0gkjp
 *   node scripts/prod-creation-chain-m4-ui-driver.mjs --title "M4-UI-..." --episodes 3
 */
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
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

const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')
const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	cdpHost: process.env.LNKPI_CDP_HOST ?? '127.0.0.1',
	cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9223),
	width: Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 1440),
	height: Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 900),
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-m4-ui-driver-token',
	profileDir: process.env.LNKPI_CHROME_PROFILE ?? `/tmp/lnkpi-m4-ui-driver-profile-${Date.now()}`,
	title: argOf('--title', `M4-UI-${stamp}`),
	synopsis: argOf('--synopsis', 'M4 真实 UI 取证：七步链路生产探针（短剧）。'),
	episodes: argOf('--episodes', '3'),
	keepChrome: argv.includes('--keep-chrome'),
	/**
	 * ⭐ `--start-via-api`：生产上「启动剧情七步链路」按钮**不渲染**
	 *   （M4 实测 P0，修复见 PR #1181）⇒ 此模式**跳过按钮点击**，改用
	 *   **按钮发出的同一条请求**建链：`GET /api/creation-chains/:sessionId?create=true&format=drama_short`。
	 *   前端门控（`storyProjectState` / 篇幅选择器）已由 P6/P7 在**真实 UI** 上验过 ⇒
	 *   此处只跳过「不可渲染的按钮」这一步，事实如实登记（不冒充按钮点击成功）。
	 */
	startViaApi: argv.includes('--start-via-api'),
}

if (!cfg.sub) {
	console.error('missing env: LNKPI_JWT_SUB')
	process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

// ---------------------------------------------------------------- token ----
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

async function api(path) {
	const res = await fetch(cfg.base + path, { headers: { authorization: `Bearer ${token}` } })
	const text = await res.text()
	if (!res.ok) throw new Error(`HTTP ${res.status} ${path} :: ${text.slice(0, 200)}`)
	return JSON.parse(text)?.data
}

/**
 * ⚠️ `GET /api/creation-chains/:sessionId` 返回**裸对象**（controller 直返 view，
 *   **不套** `{code,message,data}` 信封）⇒ 用信封口径 `.data` 读会得到 undefined
 *   （M4 首轮误判「链没建成」的一环）⇒ 这里显式区分两种口径。
 */
async function apiRaw(path) {
	const res = await fetch(cfg.base + path, { headers: { authorization: `Bearer ${token}` } })
	const text = await res.text()
	if (!res.ok) throw new Error(`HTTP ${res.status} ${path} :: ${text.slice(0, 200)}`)
	if (!text) return null
	return JSON.parse(text)
}

// --------------------------------------------------------------- chrome ----
async function launchChrome() {
	const { binary, kind } = resolveChromeBinary({ env: process.env })
	const child = spawn(binary, buildChromeArgs({
		port: cfg.cdpPort,
		profileDir: cfg.profileDir,
		width: cfg.width,
		height: cfg.height,
	}), { stdio: 'ignore' })
	let apiUrl
	try {
		apiUrl = await waitForCdp({ port: cfg.cdpPort })
	} catch (e) {
		child.kill('SIGTERM')
		throw e
	}
	return { child, apiUrl, kind }
}

// ------------------------------------------------------------------ main ----
async function main() {
	const { child, apiUrl } = await launchChrome()
	let cdp = null
	try {
		const version = await (await fetch(apiUrl + '/json/version')).json()
		record('P1 Chrome CDP 可达', !!version.Browser, { browser: version.Browser })

		const tab = await (await fetch(apiUrl + '/json/new?about:blank', { method: 'PUT' })).json()
		cdp = new Cdp(tab.webSocketDebuggerUrl)
		await cdp.open()
		for (const m of ['Page.enable', 'Runtime.enable']) await cdp.send(m)

		const info = await cdp.send('Browser.getWindowForTarget', {})
		await cdp.send('Browser.setWindowBounds', {
			windowId: info.windowId,
			bounds: { width: cfg.width, height: cfg.height },
		})
		await sleep(1200)

		// 登录态：把生产 JWT 注入 localStorage（前端 auth store 从 'token' 键读）。
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
		})

		// ① 进故事页
		await cdp.send('Page.navigate', { url: `${cfg.base}/stories` })
		for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
		await sleep(4000)

		const loginState = await cdp.evalJs(`JSON.stringify({
			href: location.href,
			hasNewBtn: Array.from(document.querySelectorAll('button')).some(b => b.textContent.includes('新建故事')),
			bodyHead: (document.body.innerText || '').slice(0, 120),
		})`)
		record('P2 已登录并进到 /stories（找得到「+ 新建故事」）',
			JSON.parse(loginState).hasNewBtn, JSON.parse(loginState))

		// ② 点「+ 新建故事」⇒ 打开对话框
		await cdp.evalJs(`(() => {
			const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.includes('新建故事'));
			if (!b) throw new Error('新建故事按钮不存在');
			b.click();
			return true;
		})()`)
		for (let i = 0; i < 30; i++) {
			await sleep(500)
			const open = await cdp.evalJs(`!!document.querySelector('.el-dialog')`)
			if (open) break
		}
		await sleep(1200)
		record('P3 新建对话框已打开', await cdp.evalJs(`!!document.querySelector('.el-dialog')`), {})

		// ③ 填表（Element Plus 的 v-model 必须走 native setter + input 事件）
		const fill = await cdp.evalJs(`(() => {
			const dlg = document.querySelector('.el-dialog');
			if (!dlg) return JSON.stringify({ ok: false, why: 'no dialog' });
			const setter = (el, v) => {
				const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
				Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
				el.dispatchEvent(new Event('input', { bubbles: true }));
				el.dispatchEvent(new Event('change', { bubbles: true }));
			};
			const inputs = Array.from(dlg.querySelectorAll('input.el-input__inner'));
			const ta = dlg.querySelector('textarea');
			const range = dlg.querySelector('input[type=range]');
			if (inputs[0]) setter(inputs[0], ${JSON.stringify(cfg.title)});
			if (ta) setter(ta, ${JSON.stringify(cfg.synopsis)});
			if (range) setter(range, ${JSON.stringify(cfg.episodes)});
			return JSON.stringify({
				ok: true,
				title: inputs[0]?.value ?? null,
				synopsisLen: ta?.value?.length ?? 0,
				episodes: range?.value ?? null,
			});
		})()`)
		record('P4 对话框已填（标题/简介/集数）', JSON.parse(fill).ok, JSON.parse(fill))

		// ④ 点「创建并进入画布」⇒ 跳到 /workflow/<sessionId>
		await cdp.evalJs(`(() => {
			const dlg = document.querySelector('.el-dialog');
			const b = Array.from(dlg.querySelectorAll('button')).find(x => x.textContent.includes('创建并进入画布'));
			if (!b) throw new Error('创建按钮不存在');
			b.click();
			return true;
		})()`)
		let sessionId = null
		for (let i = 0; i < 60; i++) {
			await sleep(500)
			const href = await cdp.evalJs('location.href')
			const m = /\/workflow\/([A-Za-z0-9_-]+)/.exec(href || '')
			if (m) { sessionId = m[1]; break }
		}
		record('P5 已进入画布页并拿到 sessionId', !!sessionId, { sessionId, href: await cdp.evalJs('location.href') })
		if (!sessionId) throw new Error('未跳转到 /workflow/<sessionId>')

		// ⑤ 等链路条出现（storyProjectState 判定完 ⇒ 入口渲染）
		let stripReady = false
		for (let i = 0; i < 40; i++) {
			await sleep(500)
			stripReady = await cdp.evalJs(
				`!!document.querySelector('[data-testid="creation-chain-start"]') || !!document.querySelector('[data-testid="creation-chain-strip"]')`,
			)
			if (stripReady) break
		}
		const stripInfo = await cdp.evalJs(`JSON.stringify({
			strip: !!document.querySelector('[data-testid="creation-chain-strip"]'),
			startBtn: !!document.querySelector('[data-testid="creation-chain-start"]'),
			formatSel: !!document.querySelector('[data-testid="creation-chain-format"]'),
			retryBtn: !!document.querySelector('[data-testid="creation-chain-story-retry"]'),
			options: Array.from(document.querySelectorAll('[data-testid="creation-chain-format"] option')).map(o => ({ v: o.value, t: o.textContent })),
			state: (document.querySelector('[data-testid="creation-chain-state"]')?.textContent ?? '').trim(),
		})`)
		record('P6 链路条已渲染且启动入口可见', JSON.parse(stripInfo).startBtn, JSON.parse(stripInfo))

		// ⑥ 选篇幅「短剧」⇒ ⑦ 点「启动剧情七步链路」
		const selected = await cdp.evalJs(`(() => {
			const sel = document.querySelector('[data-testid="creation-chain-format"]');
			if (!sel) return 'no select';
			sel.value = 'drama_short';
			sel.dispatchEvent(new Event('change', { bubbles: true }));
			return sel.value;
		})()`)
		await sleep(500)
		record('P7 篇幅已选 drama_short（短剧）', selected === 'drama_short', { selected })

		// ⭐ `--start-via-api`：生产上启动按钮**不渲染**（P0，PR #1181）⇒ 跳过点击，
		//    改用**按钮发出的同一条请求**建链（事实如实登记，不冒充按钮点击成功）。
		if (cfg.startViaApi) {
			record('P7b 跳过启动按钮点击（--start-via-api）：按钮在生产不渲染，改用按钮同一条请求建链', true, {
				reason: 'creation-chain-start button not rendered in production (P0, PR #1181)',
			})
			const created = await apiRaw(`/api/creation-chains/${sessionId}?create=true&format=drama_short`)
			await sleep(3000)
			console.log('[m4-ui-driver] 建链结果：' + JSON.stringify({
				id: created?.id,
				state: created?.state,
				currentStage: created?.currentStage,
				stages: (created?.stages ?? []).map((s) => `${s.stageId}:${s.status}`),
			}))
		} else {
			await cdp.evalJs(`(() => {
				const b = document.querySelector('[data-testid="creation-chain-start"]');
				if (!b) throw new Error('启动按钮不存在');
				b.click();
				return true;
			})()`)
			await sleep(6000)
		}

		const after = await cdp.evalJs(`JSON.stringify({
			href: location.href,
			state: (document.querySelector('[data-testid="creation-chain-state"]')?.textContent ?? '').trim(),
			steps: Array.from(document.querySelectorAll('[data-testid="creation-chain-step"]')).map(s => ({
				stageId: s.getAttribute('data-stage-id'),
				status: s.getAttribute('data-status'),
				locate: Array.from(s.querySelectorAll('[data-locate-node-id]')).map(b => b.getAttribute('data-locate-node-id')),
			})),
		})`)
		record('P8 链路条已显示 7 个阶段行', JSON.parse(after).steps.length === 7, JSON.parse(after))

		// ⑧ 服务端权威核对（不靠 DOM 自证）—— ⚠️ creation-chains 端点返回**裸对象** ⇒ 用 apiRaw。
		const chain = await apiRaw(`/api/creation-chains/${sessionId}`)
		record('P9 服务端已建链（7 阶段 + S1 建链即完成 D16）',
			!!chain && chain.stages?.length === 7 && chain.stages.find((s) => s.stageId === 'S1')?.status === 'done',
			{
				chainId: chain?.id,
				state: chain?.state,
				currentStage: chain?.currentStage,
				stages: chain?.stages?.map((s) => ({ id: s.stageId, st: s.status, anchor: s.artifactNodeId ?? null, detail: s.detail ?? null })),
			})

		const out = {
			sessionId,
			chainId: chain?.id ?? null,
			title: cfg.title,
			workflowUrl: `${cfg.base}/workflow/${sessionId}`,
			sseUrl: `${cfg.base}/api/agent/runs/events?sessionId=${sessionId}`,
			chainState: chain?.state ?? null,
			currentStage: chain?.currentStage ?? null,
			token,
			profileDir: cfg.profileDir,
		}
		writeFileSync('/tmp/lnkpi-m4-ui-driver-result.json', JSON.stringify(out, null, 2))
		console.log('\nM4_RESULT ' + JSON.stringify(out))
	} finally {
		try { cdp?.close() } catch {}
		if (cfg.keepChrome) {
			console.log(`[m4-ui-driver] --keep-chrome：Chrome 保留在 pid 树下，profile=${cfg.profileDir}，CDP=${cfg.cdpPort}`)
		} else {
			const result = await closeChromeGracefully({ child, port: cfg.cdpPort })
			if (result.method !== 'browser.close' && result.method !== 'already-exited') {
				console.error('[chrome-lifecycle] non-graceful exit: ' + JSON.stringify(result))
			}
		}
	}

	const failed = results.filter((r) => !r.ok)
	console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
	for (const f of failed) console.log(`  FAIL: ${f.name}`)
	process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
	console.error('FATAL ' + (e?.stack ?? e))
	process.exit(1)
})
