#!/usr/bin/env node
/**
 * 帧截取用户视角 UI 复测探针（CDP，PC 视口）
 *
 * 走真实浏览器：登录态注入 → 打开生产画布 → 找到时间线卡的截帧菜单 →
 * 点「截取首帧」→ 等回执 → 服务端取证画布新增带 frameCapture 的 image 节点 →
 * 断言该 PNG 可下载且为合法图片。
 *
 * ⚠️ 判据纪律：
 *   - DOM 判据必须**判别式**：不能只断言「按钮存在」（全坏也过），
 *     必须同时断言「三个截帧按钮存在且 enabled」。
 *   - 「回执出现」不等于「真的截到帧」⇒ 必须配服务端取证 + 产物下载校验。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-frame-capture-ui-probe.mjs
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, mintJwt, dedupeTabs } from './prod-cdp-smoke.mjs'
import { resolveChromeBinary, buildChromeArgs, closeChromeGracefully, waitForCdp } from './lib/chrome-lifecycle.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BASE = (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/+$/, '')
const SUB = process.env.LNKPI_JWT_SUB ?? 'cmrk2jfwo0001nw01zr3i0y3i'
const CDP_PORT = Number(process.env.LNKPI_CDP_PORT ?? 9225)
const SHOT_DIR = process.env.LNKPI_SHOT_DIR ?? '/tmp/lnkpi-frame-capture-ui'
const VIDEO_URL = `/api/uploads/${SUB}/probe-golden.mp4`

const checks = []
function add(id, ok, detail) {
  checks.push({ id, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}${detail ? '  ::  ' + detail : ''}`)
}

async function apiJson(token, path, method = 'GET', body) {
  const r = await fetch(BASE + '/api' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json, text }
}

// ---------------------------------------------------------------- fixture ---

async function buildFixture(token) {
  const created = await apiJson(token, '/sessions', 'POST', { title: `frame-capture-ui-${Date.now()}` })
  const sessionId = created.json?.data?.id
  if (!sessionId) throw new Error('创建 session 失败: ' + created.text.slice(0, 200))

  const nodeId = 'probe-video-ui-' + Date.now()
  const patched = await apiJson(token, `/sessions/${sessionId}/canvas`, 'PATCH', {
    ops: [
      {
        type: 'add_node',
        payload: {
          id: nodeId,
          nodeType: 'video',
          position: { x: 120, y: 120 },
          data: { url: VIDEO_URL, title: 'probe-golden', duration: 3 },
        },
      },
    ],
  })
  if (patched.status !== 200) throw new Error('写画布失败: ' + patched.text.slice(0, 200))

  // ⚠️ `timeline` / `status` 是**服务端专属** node.data 键（SERVER_OWNED_NODE_DATA_KEYS）
  // ⇒ 客户端 PATCH 会被剥掉 ⇒ 时间线必须走服务端单一写者通道
  // （POST /api/agent/internal/video-timeline/create，AgentInternalGuard）。
  const serviceToken = execFileSync(
    'ssh',
    [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12',
      process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
      'docker exec ' + (process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api') +
        ' sh -c "printenv LNKPI_INTERNAL_SERVICE_TOKEN || printenv AGENT_RUNTIME_SERVICE_TOKEN"',
    ],
    { encoding: 'utf8' },
  ).trim()
  if (!serviceToken) throw new Error('取不到内部 service token')

  const created2 = await fetch(BASE + '/api/agent/internal/video-timeline/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-lnkpi-service-token': serviceToken },
    body: JSON.stringify({ sessionId, userId: SUB, title: 'probe-timeline', sourceNodeIds: [nodeId] }),
  })
  const c2 = await created2.text()
  // 成功语义 = 2xx（创建资源返 201）；只看 200 会把真成功判成失败。
  if (created2.status !== 200 && created2.status !== 201) throw new Error('创建时间线失败: ' + c2.slice(0, 300))
  const draftNodeId = JSON.parse(c2)?.data?.nodeId
  if (!draftNodeId) throw new Error('创建时间线未返回 nodeId: ' + c2.slice(0, 300))
  console.log(`timeline draft nodeId=${draftNodeId}`)
  return { sessionId, nodeId, draftNodeId }
}

// ----------------------------------------------------------------- chrome ---

async function launchChrome() {
  const { binary } = resolveChromeBinary({ env: process.env })
  const profile = `/tmp/lnkpi-fc-chrome-${Date.now()}`
  const child = spawn(binary, buildChromeArgs({ port: CDP_PORT, profileDir: profile, width: 1440, height: 900 }), {
    stdio: 'ignore',
  })
  try {
    await waitForCdp({ port: CDP_PORT })
  } catch (e) {
    child.kill('SIGTERM')
    throw e
  }
  return { api: `http://127.0.0.1:${CDP_PORT}`, child }
}

async function waitFor(cdp, expr, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const raw = await cdp.evalJs(`JSON.stringify(${expr})`)
      const v = JSON.parse(raw)
      if (v) return v
    } catch {}
    await sleep(400)
  }
  throw new Error('等待超时: ' + label)
}

async function shot(cdp, name) {
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    mkdirSync(SHOT_DIR, { recursive: true })
    const p = join(SHOT_DIR, name)
    writeFileSync(p, Buffer.from(data, 'base64'))
    console.log('      📸 ' + p)
  } catch (e) {
    console.log('      (截图失败: ' + e.message + ')')
  }
}

// ------------------------------------------------------------------- main ---

mkdirSync(SHOT_DIR, { recursive: true })
const token = mintJwt({
  sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
  apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
  tokenFile: '/tmp/lnkpi-fc-ui-token',
  sub: SUB,
})
const { sessionId, nodeId, draftNodeId } = await buildFixture(token)
console.log(`fixture sessionId=${sessionId} nodeId=${nodeId}`)

const { api, child } = await launchChrome()
let exitCode = 1
try {
  const list = await (await fetch(api + '/json/list')).json()
  const { keep, close } = dedupeTabs(list, sessionId)
  for (const id of close) await fetch(api + '/json/close/' + id)
  const tab = keep ?? (await (await fetch(api + '/json/new?about:blank', { method: 'PUT' })).json())

  const cdp = new Cdp(tab.webSocketDebuggerUrl)
  await cdp.open()
  for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable']) await cdp.send(m)
  // ⚠️ 必须用 addScriptToEvaluateOnNewDocument：在 about:blank 上 evaluate 写 localStorage
  // 会写进**空白页自己的 origin**（localStorage 按 origin 隔离）⇒ 站点上 token 仍是空 ⇒ 页面显示「登录」。
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
  })
  await cdp.send('Page.navigate', { url: `${BASE}/workflow/${sessionId}` })
  for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
  await sleep(6000)
  const authState = JSON.parse(await cdp.evalJs(`JSON.stringify({ token: !!localStorage.getItem('token'), login: !!document.body.innerText.match(/^登录$/m) })`))
  add('U0_登录态注入成功', authState.token && !authState.login, JSON.stringify(authState))

  // 1) 时间线卡渲染出来（截帧菜单按钮存在）
  const menu = await waitFor(
    cdp,
    `(()=>{const b=document.querySelector('[data-vt-capture-menu]');if(!b)return null;const r=b.getBoundingClientRect();return {disabled:b.disabled, title:b.title, w:r.width, h:r.height, visible:r.width>0&&r.height>0}})()`,
    60000,
    '截帧菜单按钮渲染',
  )
  add('U1_截帧菜单按钮渲染且可点', menu && !menu.disabled && menu.visible, JSON.stringify(menu))
  await shot(cdp, '01-timeline-card.png')

  // 2) 展开菜单 ⇒ 三个截帧入口存在且 enabled（判别式：不能只断言存在）
  await cdp.evalJs(`document.querySelector('[data-vt-capture-menu]').click()`)
  const panel = await waitFor(
    cdp,
    `(()=>{const p=document.querySelector('[data-vt-capture-panel]');if(!p)return null;const f=document.querySelector('[data-vt-capture-first]');const l=document.querySelector('[data-vt-capture-last]');const a=document.querySelector('[data-vt-capture-at]');const i=document.querySelector('[data-vt-capture-at-input]');if(!f||!l||!a||!i)return null;return {first:!f.disabled,last:!l.disabled,at:!a.disabled,hasInput:!!i}})()`,
    20000,
    '截帧菜单面板展开',
  )
  add('U2_三个截帧入口齐全且可点', panel && panel.first && panel.last && panel.at && panel.hasInput, JSON.stringify(panel))
  await shot(cdp, '02-capture-menu.png')

  // 3) 点「截取首帧」⇒ 回执出现
  await cdp.evalJs(`document.querySelector('[data-vt-capture-first]').click()`)
  const receipt = await waitFor(
    cdp,
    `(()=>{const r=document.querySelector('[data-vt-capture-receipt]');if(!r)return null;return {text:(r.textContent||'').trim(), hasView:!!r.querySelector('[data-vt-capture-view]')}})()`,
    60000,
    '截帧回执出现',
  )
  add('U3_首帧截取回执出现', receipt && receipt.text.length > 0, JSON.stringify(receipt))
  await shot(cdp, '03-capture-receipt.png')

  // 4) 服务端取证：画布新增带 frameCapture 的 image 节点
  const got = await apiJson(token, `/sessions/${sessionId}`)
  const raw = got.json?.data?.canvasData
  const canvas = typeof raw === 'string' ? JSON.parse(raw) : raw
  const frames = (canvas?.nodes ?? []).filter((n) => n.type === 'image' && n.data?.frameCapture)
  add('U4_画布新增 frameCapture 节点', frames.length >= 1, `frames=${frames.length}`)
  const fc = frames[0]?.data?.frameCapture
  add('U5_frameCapture 元数据指向正确源节点', fc?.sourceNodeId === nodeId, JSON.stringify({ src: fc?.sourceNodeId, expect: nodeId, atSec: fc?.atSec }))

  // 5) 产物可下载且为合法 PNG
  const url = frames[0]?.data?.url
  const png = await fetch(BASE + url)
  const buf = Buffer.from(await png.arrayBuffer())
  const isPng = buf.length > 8 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  add('U6_帧图可下载且为合法 PNG', png.status === 200 && isPng, `status=${png.status} bytes=${buf.length}`)

  // 6) 「查看帧」入口可兑现（回执按钮存在 ⇒ 能开预览）
  add('U7_回执含「查看帧」入口', receipt?.hasView === true, String(receipt?.hasView))

  cdp.close()
} finally {
  await closeChromeGracefully({ child, port: CDP_PORT })
}

const failed = checks.filter((c) => !c.ok)
console.log(`\n=== frame capture UI probe: ${checks.length - failed.length}/${checks.length} PASS ===`)
console.log(`sessionId=${sessionId}`)
exitCode = failed.length === 0 ? 0 : 1
process.exit(exitCode)
