#!/usr/bin/env node
/**
 * 2026-12-29 裁决落地 · 生产真实 UI 取证（0 号：画布零起步链路 UI）。
 *
 * 只做「新建短剧项目 → 进画布 → 断言零起步 UI / 零 create=true」，
 * ⛔ 绝不调 `?create=true`；随后由 `prod-creation-chain-m4-answer.mjs` 走真实对话作答触发自动建链。
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { Cdp } from './prod-cdp-smoke.mjs'
import { resolveChromeBinary, buildChromeArgs, closeChromeGracefully, waitForCdp } from './lib/chrome-lifecycle.mjs'

const argv = process.argv.slice(2)
const argOf = (name, dflt) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')
const cfg = {
  base: (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/$/, ''),
  sub: process.env.LNKPI_JWT_SUB ?? 'cmrn3ghmt000hpi01fdl0gkjp',
  sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
  apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
  cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9231),
  width: 1440,
  height: 900,
  title: argOf('--title', `M4-裁决落地-零起步UI取证-${stamp}`),
  out: argOf('--out', '/tmp/prod-cc-verify-0.json'),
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
  const profile = `/tmp/prod-cc-verify-profile-${Date.now()}`
  const child = spawn(binary, buildChromeArgs({ port: cfg.cdpPort, profileDir: profile, width: cfg.width, height: cfg.height }), { stdio: 'ignore' })
  let apiUrl
  try { apiUrl = await waitForCdp({ port: cfg.cdpPort }) } catch (e) { child.kill('SIGTERM'); throw e }
  try {
    const tab = await (await fetch(apiUrl + '/json/new?about:blank', { method: 'PUT' })).json()
    const cdp = new Cdp(tab.webSocketDebuggerUrl)
    await cdp.open()
    for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable']) await cdp.send(m)
    const netUrls = () => cdp.events
      .filter((e) => e.method === 'Network.requestWillBeSent')
      .map((e) => e.params?.request?.url ?? '')
      .filter((u) => u.includes('/creation-chains/') || u.includes('/stories'))
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
    })
    await cdp.send('Page.navigate', { url: `${cfg.base}/stories` })
    for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
    await sleep(4000)

    await cdp.evalJs(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent.includes('新建故事'));
      if (!b) throw new Error('新建故事按钮不存在');
      b.click(); return true;
    })()`)
    for (let i = 0; i < 30; i++) { await sleep(500); if (await cdp.evalJs(`!!document.querySelector('.el-dialog')`)) break }
    await sleep(1200)
    const fill = await cdp.evalJs(`(() => {
      const dlg = document.querySelector('.el-dialog');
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
      if (ta) setter(ta, 'M4 裁决落地取证：真实 UI 建项 + 参数卡自动建链 + 零起步 UI。');
      if (range) setter(range, '3');
      return JSON.stringify({ ok: true, title: inputs[0]?.value ?? null, episodes: range?.value ?? null });
    })()`)
    record('P1 表单已填（真实 UI）', JSON.parse(fill).ok, JSON.parse(fill))

    await cdp.evalJs(`(() => {
      const dlg = document.querySelector('.el-dialog');
      const b = Array.from(dlg.querySelectorAll('button')).find(x => x.textContent.includes('创建并进入画布'));
      if (!b) throw new Error('创建按钮不存在');
      b.click(); return true;
    })()`)
    let sessionId = null
    for (let i = 0; i < 60; i++) {
      await sleep(500)
      const m = /\/workflow\/([A-Za-z0-9_-]+)/.exec(await cdp.evalJs('location.href') || '')
      if (m) { sessionId = m[1]; break }
    }
    record('P2 已进入画布页并拿到 sessionId', !!sessionId, { sessionId })
    if (!sessionId) throw new Error('未跳转到 /workflow/<sessionId>')
    await sleep(7000)

    const dom = JSON.parse(await cdp.evalJs(`JSON.stringify({
      strip: !!document.querySelector('[data-testid="creation-chain-strip"]'),
      startBtn: !!document.querySelector('[data-testid="creation-chain-start"]'),
      formatSel: !!document.querySelector('[data-testid="creation-chain-format"]'),
      steps: document.querySelectorAll('[data-testid="creation-chain-step"]').length,
    })`))
    record('P3 画布零起步链路 UI（无 strip / 无启动按钮 / 无篇幅选择器 / 无阶段行）',
      !dom.strip && !dom.startBtn && !dom.formatSel && dom.steps === 0, dom)
    const urls = netUrls()
    const chainCalls = urls.filter((u) => u.includes('/creation-chains/'))
    const createCalls = chainCalls.filter((u) => u.includes('create='))
    record('P4 只读 GET /creation-chains/:sid、零 create=true、零 /stories 过滤查询',
      chainCalls.length >= 1 && createCalls.length === 0 && !urls.some((u) => u.includes('/stories?sessionId=')),
      { chainCalls, createCalls, allStoriesCalls: urls.filter((u) => u.includes('/stories')) })

    const out = {
      sessionId,
      title: cfg.title,
      workflowUrl: `${cfg.base}/workflow/${sessionId}`,
      sseUrl: `${cfg.base}/api/agent/runs/events?sessionId=${sessionId}&threadId=${sessionId}`,
      dom,
      chainCalls,
      token,
    }
    writeFileSync(cfg.out, JSON.stringify(out, null, 2), { mode: 0o600 })
    console.log('\nVERDICT_RESULT ' + JSON.stringify({ ...out, token: '<redacted>' }))
    cdp.close()
  } finally {
    await closeChromeGracefully({ child, port: cfg.cdpPort })
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} PASS ===`)
  process.exit(failed.length ? 1 : 0)
}
main().catch((e) => { console.error('FATAL ' + (e?.stack ?? e)); process.exit(1) })
