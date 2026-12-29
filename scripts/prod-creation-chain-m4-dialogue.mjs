#!/usr/bin/env node
/**
 * 剧情七步链路 · **M4 真实对话驱动**（画布页上真的打字 + 回车）。
 *
 * ## 为什么必须走真实 UI
 *   M4 口径 = 真实 UI 驱动 ⇒ 「产物落到画布」这一步必须由**页面上的输入框 + 回车**触发
 *   ⇒ 才能同时验证：composer 提交链路 → pi turn → skill 产出 → `upsert_media_node` 落画布
 *   → **runner 每 5 秒 tick 发现产物 ⇒ 自动推进**（这才是 M4 的主证据）。
 *
 * ## 用法
 *   # A) 发送一条消息（真实点击 composer + 真实回车）
 *   node scripts/prod-creation-chain-m4-dialogue.mjs --session-id <sid> --send "帮我做一个短剧"
 *   # B) 只dump 当前对话状态（最近 user / assistant 气泡 + 可选项 + 画布节点）
 *   node scripts/prod-creation-chain-m4-dialogue.mjs --session-id <sid> --dump
 *
 * ## Chrome 生命周期
 *   全部走 `scripts/lib/chrome-lifecycle.mjs`（顶层脚本不得硬编码真 Chrome 路径）。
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
const has = (name) => argv.includes(name)

const cfg = {
	base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
	sub: process.env.LNKPI_JWT_SUB ?? '',
	sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
	apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
	cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9227),
	width: Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 1600),
	height: Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 1000),
	sessionId: argOf('--session-id', ''),
	send: argOf('--send', ''),
	waitSec: Number(argOf('--wait-sec', '8')),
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

async function api(path) {
	const res = await fetch(cfg.base + path, { headers: { authorization: `Bearer ${token}` } })
	const text = await res.text()
	if (!res.ok) throw new Error(`HTTP ${res.status} ${path} :: ${text.slice(0, 200)}`)
	if (!text) return null
	return JSON.parse(text)?.data ?? JSON.parse(text)
}

/** 画布文本节点普查（与发现器同口径）。 */
async function canvasCensus() {
	const session = await api(`/api/sessions/${cfg.sessionId}`)
	const nodes = (session?.canvasData?.nodes ?? []).filter((n) => n && n.type === 'text')
	return nodes.map((n) => {
		const d = n.data ?? {}
		const content = typeof d.content === 'string' ? d.content.trim() : ''
		const title = typeof d.title === 'string' ? d.title : (typeof d.prompt === 'string' ? d.prompt : '')
		return { id: n.id, title: title.slice(0, 60), contentLen: content.length, head: content.slice(0, 30).replace(/\s+/g, ' ') }
	})
}

async function main() {
	if (!cfg.sessionId) { console.error('missing --session-id'); process.exit(2) }
	const { binary } = resolveChromeBinary({ env: process.env })
	const profile = `/tmp/lnkpi-m4-dialogue-profile-${Date.now()}`
	const child = spawn(binary, buildChromeArgs({ port: cfg.cdpPort, profileDir: profile, width: cfg.width, height: cfg.height }), { stdio: 'ignore' })
	let apiUrl
	try { apiUrl = await waitForCdp({ port: cfg.cdpPort }) } catch (e) { child.kill('SIGTERM'); throw e }

	try {
		const tab = await (await fetch(apiUrl + '/json/new?about:blank', { method: 'PUT' })).json()
		const cdp = new Cdp(tab.webSocketDebuggerUrl)
		await cdp.open()
		for (const m of ['Page.enable', 'Runtime.enable']) await cdp.send(m)
		const info = await cdp.send('Browser.getWindowForTarget', {})
		await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { width: cfg.width, height: cfg.height } })
		await sleep(1000)
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
		})
		await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${cfg.sessionId}` })
		for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
		await sleep(9000)

		if (cfg.send) {
			// ⓪ 打开对话面板（真实 UI 的第一道门：PC 收缩态只有左下角 `.agent-fab`「打开 AI 助手」）
			//    ⚠️ 面板是 `v-show="open && !railHiddenByTab"` ⇒ 收起时 `agent-panel-shell` 是 display:none
			//    ⇒ 不先打开，输入框既不可见也收不到回车（本轮实测踩过）。
			const opened = await cdp.evalJs(`(() => {
				const shell = document.querySelector('.agent-panel-shell');
				if (shell && getComputedStyle(shell).display !== 'none') return 'already-open';
				const fab = document.querySelector('.agent-fab');
				if (!fab) return 'no-fab';
				fab.click();
				return 'clicked-fab';
			})()`)
			console.log('[dialogue] 打开对话面板：' + opened)
			await sleep(2500)

			// ① 真实鼠标点击 composer 裸条（空闲态下输入行 display:none ⇒ 必须先点出输入态）
			const box = await cdp.evalJs(`(() => {
				const bar = document.querySelector('[data-testid="composer-bare-bar"]');
				if (!bar) return null;
				const r = bar.getBoundingClientRect();
				if (r.width > 0 && r.height > 0) {
					return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), via: 'bar' });
				}
				// 桌面端裸条是 display:contents（无盒子）⇒ 退到真实输入框定位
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
			console.log('[dialogue] 已点击输入区（via=' + via + '）')
			await sleep(1200)

			// ② 写入文本（native setter + input 事件 ⇒ 触发 v-model）
			const filled = await cdp.evalJs(`(() => {
				const ta = document.querySelector('.agent-composer textarea');
				if (!ta) return { ok: false, why: 'no textarea' };
				const proto = HTMLTextAreaElement.prototype;
				Object.getOwnPropertyDescriptor(proto, 'value').set.call(ta, ${JSON.stringify(cfg.send)});
				ta.dispatchEvent(new Event('input', { bubbles: true }));
				return { ok: true, len: ta.value.length, visible: ta.offsetParent !== null };
			})()`)
			console.log('[dialogue] 输入框写入：' + JSON.stringify(filled))
			await sleep(500)

			// ③ 真实回车（MentionInput 的 submit-on-enter ⇒ emit('submit')）
			await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r' })
			await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 })
			console.log('[dialogue] 已回车提交')
			await sleep(cfg.waitSec * 1000)
		}

		// ④ dump 对话状态
		const dump = JSON.parse(await cdp.evalJs(`(() => {
			const bubbles = Array.from(document.querySelectorAll('.agent-bubble-user, .agent-bubble-assistant, [class*="bubble"]'));
			const texts = bubbles.map(b => (b.innerText || '').trim()).filter(Boolean);
			const btns = Array.from(document.querySelectorAll('button'))
				.map(b => (b.innerText || b.getAttribute('aria-label') || '').trim())
				.filter(t => t && t.length < 40);
			const uniq = Array.from(new Set(btns));
			return JSON.stringify({
				href: location.href,
				bubbleCount: bubbles.length,
				last: texts.slice(-4),
				buttons: uniq.slice(0, 40),
				hasComposer: !!document.querySelector('[data-testid="composer-bare-bar"]'),
				streaming: !!document.querySelector('[data-testid*="stream"], .agent-streaming'),
			});
		})()`))
		const census = await canvasCensus()
		console.log('\n=== 对话状态 ===')
		console.log(JSON.stringify(dump, null, 2))
		console.log('\n=== 画布文本节点（发现器同口径）===')
		console.log(JSON.stringify(census, null, 2))
		cdp.close()
	} finally {
		const result = await closeChromeGracefully({ child, port: cfg.cdpPort })
		if (result.method !== 'browser.close' && result.method !== 'already-exited') {
			console.error('[chrome-lifecycle] non-graceful exit: ' + JSON.stringify(result))
		}
	}
}
main().catch((e) => { console.error('FATAL ' + (e?.stack ?? e)); process.exit(1) })
