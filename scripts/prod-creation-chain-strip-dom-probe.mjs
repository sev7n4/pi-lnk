#!/usr/bin/env node
/**
 * 剧情七步链路 · **链路条 DOM 门控**生产取证探针（web 侧）。
 *
 * 目的（PR #1178 的 web 修复 / spec D16）：
 *   证明「**S1 的『定位产物』按钮不渲染**（S1 的产出是 Story 行，不是画布节点 ⇒ 渲染即死链），
 *   而**真实画布节点 id 的锚点照常渲染**」在**生产页面的真实 DOM** 上成立。
 *
 * ## 为什么必须是「判别式」断言
 *   ⚠️ 只断言「S1 没有定位按钮」是**弱判据**：S2–S7 尚未产出时本来就没有按钮 ⇒
 *   「全都没按钮」也会让弱判据通过（假绿）。
 *   ⇒ 本探针**同时**要求：
 *     - S1 行（`data-stage-id="S1"`）**零**个 `[data-locate-node-id]`；
 *     - S2 行**恰好一个** `[data-locate-node-id]`，且值 **等于**那个真实画布节点 id；
 *     - 全条链路定位按钮总数 = 1。
 *   ⇒ 只有「按计划契约过滤 S1、但保留真实节点锚点」的实现才能同时满足 ⇒ 判别有效。
 *
 * ## Chrome 生命周期
 *   二进制解析 / 启动参数 / 优雅关闭**全部走 `scripts/lib/chrome-lifecycle.mjs`**
 *   （顶层脚本不得硬编码真 Chrome 路径 —— CI 门禁 `chrome-lifecycle` 的红线）。
 *
 * 用法：
 *   export LNKPI_BASE_URL=http://119.29.173.89:8888
 *   export LNKPI_JWT_SUB=<生产用户 id>
 *   export LNKPI_SESSION_ID=<有链的 sessionId>
 *   export LNKPI_EXPECT_LOCATE_NODE=<S2 的真实画布节点 id>
 *   node scripts/prod-creation-chain-strip-dom-probe.mjs
 */
import { spawn } from 'node:child_process'
import { Cdp, mintJwt, dedupeTabs } from './prod-cdp-smoke.mjs'
import {
	resolveChromeBinary,
	buildChromeArgs,
	closeChromeGracefully,
	waitForCdp,
} from './lib/chrome-lifecycle.mjs'

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sessionId: process.env.LNKPI_SESSION_ID ?? '',
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-chain-strip-dom-token',
	cdpHost: process.env.LNKPI_CDP_HOST ?? '127.0.0.1',
	cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9223),
	expectLocateNode: process.env.LNKPI_EXPECT_LOCATE_NODE ?? '',
	width: Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 1440),
	height: Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 900),
}

const results = []
function record(name, ok, detail) {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}\n      ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ------------------------------------------------------------- chrome ----
async function launchChrome() {
	// Chrome 二进制解析、启动参数、优雅关闭**全部走 scripts/lib/chrome-lifecycle.mjs**
	// （顶层脚本不得硬编码真 Chrome 路径 —— 那是 CI 门禁 chrome-lifecycle 的红线）。
	const { binary, kind } = resolveChromeBinary({ env: process.env })
	const profile = `/tmp/lnkpi-chain-strip-dom-probe-chrome-${Date.now()}`
	const child = spawn(binary, buildChromeArgs({
		port: cfg.cdpPort,
		profileDir: profile,
		width: cfg.width,
		height: cfg.height,
	}), { stdio: 'ignore' })
	let api
	try {
		api = await waitForCdp({ port: cfg.cdpPort })
	} catch (e) {
		child.kill('SIGTERM')
		throw e
	}
	return { child, api, kind, profile }
}

async function closeChrome(api, child) {
	const result = await closeChromeGracefully({ child, port: Number(api.split(':').pop()) })
	if (result.method !== 'browser.close' && result.method !== 'already-exited') {
		console.error('[chrome-lifecycle] non-graceful exit: ' + JSON.stringify(result))
	}
}

async function main() {
	if (!cfg.sessionId) {
		console.error('missing required env: LNKPI_SESSION_ID')
		process.exit(2)
	}
	if (!cfg.expectLocateNode) {
		console.error('missing required env: LNKPI_EXPECT_LOCATE_NODE（真实画布节点 id，用于判别式断言）')
		process.exit(2)
	}
	const token = mintJwt(cfg)
	const { child, api } = await launchChrome()

	try {
		const version = await (await fetch(api + '/json/version')).json()
		record('P1 Chrome CDP 可达', !!version.Browser, { browser: version.Browser })

		const list = await (await fetch(api + '/json/list')).json()
		const stale = (list || []).filter((t) => (t.url || '').includes('/workflow/' + cfg.sessionId))
		for (const t of stale) await fetch(api + '/json/close/' + t.id)
		const tab = await (await fetch(api + '/json/new?about:blank', { method: 'PUT' })).json()

		const cdp = new Cdp(tab.webSocketDebuggerUrl)
		await cdp.open()
		for (const m of ['Page.enable', 'Runtime.enable']) await cdp.send(m)

		// 窗口尺寸：PC 布局（否则落移动端壳层 ⇒ 链路条可能不渲染）。
		const info = await cdp.send('Browser.getWindowForTarget', {})
		await cdp.send('Browser.setWindowBounds', {
			windowId: info.windowId,
			bounds: { width: cfg.width, height: cfg.height },
		})
		await sleep(1500)

		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
		})
		await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${cfg.sessionId}` })
		for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
		await sleep(8000)

		const probe = JSON.parse(await cdp.evalJs(`JSON.stringify((() => {
			const steps = Array.from(document.querySelectorAll('[data-testid="creation-chain-step"]'));
			const strip = document.querySelector('[data-testid="creation-chain-strip"]');
			return {
				href: location.href,
				innerWidth: innerWidth,
				stripPresent: !!strip,
				stepCount: steps.length,
				steps: steps.map((s) => ({
					stageId: s.getAttribute('data-stage-id'),
					status: s.getAttribute('data-status'),
					locateIds: Array.from(s.querySelectorAll('[data-locate-node-id]')).map((b) => b.getAttribute('data-locate-node-id')),
				})),
				totalLocateButtons: document.querySelectorAll('[data-locate-node-id]').length,
			};
		})())`))
		cdp.close()

		const after = await (await fetch(api + '/json/list')).json()
		record('P2 同一 workflow 页无重复 tab', dedupeTabs(after, cfg.sessionId).close.length === 0, {
			tabCount: (after || []).length,
		})

		record('D1 链路条已渲染（data-testid=creation-chain-strip）', probe.stripPresent, { href: probe.href, innerWidth: probe.innerWidth })
		record('D2 七个阶段行都在', probe.stepCount === 7, { stepCount: probe.stepCount, steps: probe.steps })

		const s1 = probe.steps.find((s) => s.stageId === 'S1')
		const s2 = probe.steps.find((s) => s.stageId === 'S2')
		record('D3 S1 行零定位按钮（S1 的产出是 Story 行 ⇒ 渲染即死链）', !!s1 && s1.locateIds.length === 0, { S1: s1 ?? null })
		record('D4 S2 行恰好一个定位按钮且指向真实画布节点 id（判别式：证明过滤不是「按钮全坏」）',
			!!s2 && s2.locateIds.length === 1 && s2.locateIds[0] === cfg.expectLocateNode,
			{ S2: s2 ?? null, expectLocateNode: cfg.expectLocateNode })
		record('D5 全条链路定位按钮总数 = 1', probe.totalLocateButtons === 1, { totalLocateButtons: probe.totalLocateButtons })
	} finally {
		await closeChrome(api, child)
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
