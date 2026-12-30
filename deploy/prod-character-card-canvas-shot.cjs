#!/usr/bin/env node
/**
 * 生产目视取证：角色卡锁定边在**真实浏览器**里的渲染断言 + 截图。
 *
 * 零依赖 CDP 驱动（Node ≥ 22 内置 WebSocket + 系统 Chrome）。
 * ⚠️ 不用 npm 包：仓库镜像/容器里没有 puppeteer；Node 22 的全局 WebSocket 足够。
 *
 * 断言项：
 *   A. 角色卡节点渲染：三视图 2:1 且 contain 零裁切
 *   B. 节点标题栏锁标记存在、文案带版本、tooltip 带角色名/版本
 *   C. C6 核心：画面区内**零**浮层锁胶囊（锁标记必须在画面之外）
 *   D. 锁定边：虚线 + 线上版本徽标
 *
 * 用法：
 *   node deploy/prod-character-card-canvas-shot.cjs <sessionId> <token> [outPng]
 *   token 取法：curl -s -X POST http://<host>:8888/api/auth/login \
 *     -H 'Content-Type: application/json' \
 *     -d '{"phone":"<测试手机号>","code":"123456"}' | jq -r .data.token
 */
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = Number(process.env.CDP_PORT || 9333)
const BASE = process.env.BASE_URL || 'http://119.29.173.89:8888'
const SESSION_ID = process.argv[2]
const TOKEN = process.argv[3]
const OUT = process.argv[4] || path.join(os.tmpdir(), 'cc_canvas.png')

if (!SESSION_ID || !TOKEN) {
  console.error('用法: node prod-character-card-canvas-shot.cjs <sessionId> <token> [outPng]')
  process.exit(2)
}

let pass = 0
let fail = 0
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('PASS  ' + name + (detail ? '  :: ' + detail : '')) }
  else { fail++; console.log('FAIL  ' + name + (detail ? '  :: ' + detail : '')) }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function getJSON(p) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => { try { resolve(JSON.parse(d)) } catch (e) { reject(e) } })
    }).on('error', reject)
  })
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map()
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id)
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result)
      } else if (m.method) {
        (this.handlers.get(m.method) || []).forEach((h) => h(m.params))
      }
    })
  }
  on(m, f) { const a = this.handlers.get(m) || []; a.push(f); this.handlers.set(m, a) }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    this.ws.send(JSON.stringify(payload))
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)) } }, 60000)
    })
  }
}

async function main() {
  const profile = path.join(os.tmpdir(), 'cc_chrome_' + Date.now())
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--no-sandbox', '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking',
    '--window-size=1600,1000', '--force-device-scale-factor=1', 'about:blank',
  ], { stdio: 'ignore' })

  try {
    let ver = null
    for (let i = 0; i < 40; i++) { try { ver = await getJSON('/json/version'); break } catch { await sleep(400) } }
    if (!ver) throw new Error('Chrome 调试端口未就绪')

    const ws = new WebSocket(ver.webSocketDebuggerUrl)
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
    const cdp = new CDP(ws)

    // ⚠️ 复用命令行已启动的 page target：新建 target 在本机会触发渲染进程崩溃
    let targetId = null
    for (let i = 0; i < 20; i++) {
      const list = await getJSON('/json/list')
      const page = list.find((t) => t.type === 'page')
      if (page) { targetId = page.id; break }
      await sleep(300)
    }
    if (!targetId) throw new Error('未找到 page target')
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })

    await cdp.send('Page.enable', {}, sessionId)
    await cdp.send('Runtime.enable', {}, sessionId)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, sessionId)
    // 在页面脚本执行前注入 token（web 端 auth store 的 localStorage key = 'token'）
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('token', ${JSON.stringify(TOKEN)}); } catch (e) {}`,
    }, sessionId)

    const loaded = new Promise((res) => cdp.on('Page.loadEventFired', res))
    await cdp.send('Page.navigate', { url: `${BASE}/workflow/${SESSION_ID}` }, sessionId)
    await Promise.race([loaded, sleep(30000)])
    await sleep(9000) // Vue 挂载 + 画布数据回拉 + 绑定事实加载

    const evalJs = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
      return r.result?.value
    }

    const page = JSON.parse(await evalJs(`JSON.stringify({ path: location.pathname })`))
    check('① 画布页已打开（未跳登录）', page.path.includes(SESSION_ID), page.path)

    const d = JSON.parse(await evalJs(`(() => {
      const q = (s) => Array.from(document.querySelectorAll(s))
      const cc = q('.cc-node')[0]
      const media = q('.cc-node-media')[0]
      const img = q('.cc-node-media img')[0]
      const lockMarks = q('[data-testid="node-character-card-lock"]')
      const edgePaths = q('.vue-flow__edge.neo-edge-lock .vue-flow__edge-path')
      const edgeLabels = q('.vue-flow__edge.neo-edge-lock .vue-flow__edge-text')
      const cls = (e) => String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className || '')
      // C6：画面区内不得有任何浮层锁胶囊
      const mediaOverlays = q('.cc-node-media *').filter((e) => /lock|capsule|badge|overlay|scrim/i.test(cls(e)))
      const edgeDash = edgePaths[0] ? getComputedStyle(edgePaths[0]).strokeDasharray : null
      const imgRect = img ? img.getBoundingClientRect() : null
      return JSON.stringify({
        ccFound: !!cc,
        ccTitle: cc ? (cc.querySelector('.cc-node-name') || {}).textContent : null,
        ccVersion: cc ? (cc.querySelector('.cc-node-version') || {}).textContent : null,
        ccLocked: cc ? (cc.querySelector('.cc-node-locked') || {}).textContent : null,
        waveCount: q('.cc-node-wave i').length,
        imgNatural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
        imgFit: img ? getComputedStyle(img).objectFit : null,
        imgRect: imgRect ? { w: Math.round(imgRect.width), h: Math.round(imgRect.height) } : null,
        lockMarkCount: lockMarks.length,
        lockMarkNodeIds: lockMarks.map((e) => { const n = e.closest('.vue-flow__node'); return n ? n.getAttribute('data-id') : null }),
        lockMarkText: lockMarks.map((e) => e.textContent.trim()),
        lockMarkTitle: lockMarks.map((e) => e.getAttribute('title')),
        lockMarkInsideMedia: lockMarks.some((e) => !!(media && media.contains(e))),
        mediaOverlayCount: mediaOverlays.length,
        mediaOverlayClasses: mediaOverlays.map(cls).slice(0, 5),
        lockEdgeCount: q('.vue-flow__edge.neo-edge-lock').length,
        edgeDash,
        edgeLabelText: edgeLabels.map((e) => e.textContent.trim()),
        plainEdgeCount: q('.vue-flow__edge').length,
      })
    })()`))

    check('② 角色卡节点已渲染', d.ccFound, `title=${d.ccTitle} version=${d.ccVersion} locked=${d.ccLocked}`)
    check('②1 版本徽标显示 vN', /^v\d+$/.test(String(d.ccVersion || '')), String(d.ccVersion))
    check('②2 音色波形按 18 根渲染（紧凑胶囊不溢出）', d.waveCount === 18, 'count=' + d.waveCount)
    check('②3 三视图 2:1 且 contain 零裁切',
      d.imgFit === 'contain' && d.imgNatural && Math.abs(d.imgNatural.w / d.imgNatural.h - 2) < 0.05,
      `natural=${d.imgNatural?.w}x${d.imgNatural?.h} fit=${d.imgFit} box=${d.imgRect?.w}x${d.imgRect?.h}`)

    check('③ 节点标题栏锁标记存在', d.lockMarkCount >= 1, `count=${d.lockMarkCount} nodes=${JSON.stringify(d.lockMarkNodeIds)}`)
    check('③1 锁标记文案带版本号', d.lockMarkText.some((t) => /v\d+/.test(String(t))), JSON.stringify(d.lockMarkText))
    check('③2 锁标记 tooltip 带角色名/版本', d.lockMarkTitle.some((t) => /角色|v\d+|版本/.test(String(t))), JSON.stringify(d.lockMarkTitle))
    check('④ C6 画面区内零浮层锁胶囊（零遮挡）', d.mediaOverlayCount === 0 && !d.lockMarkInsideMedia,
      `overlay=${d.mediaOverlayCount} lockInsideMedia=${d.lockMarkInsideMedia}`)

    check('⑤ 锁定边渲染（neo-edge-lock）', d.lockEdgeCount >= 1, `lockEdges=${d.lockEdgeCount} / totalEdges=${d.plainEdgeCount}`)
    check('⑤1 锁定边为虚线', !!d.edgeDash && /,\s*\d/.test(String(d.edgeDash)), 'dasharray=' + d.edgeDash)
    check('⑤2 线上版本徽标显示', d.edgeLabelText.some((t) => /v\d+/.test(String(t))), JSON.stringify(d.edgeLabelText))

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId)
    fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'))
    console.log('SHOT  ' + OUT)

    console.log('\nVERDICT ' + (fail === 0 ? 'ALL_PASS' : 'HAS_FAILURE') + ' pass=' + pass + ' fail=' + fail)
    ws.close()
  } finally {
    try { chrome.kill('SIGKILL') } catch { /* ignore */ }
    try { fs.rmSync(profile, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('ERROR', (e && e.stack) || e); process.exit(1) })
