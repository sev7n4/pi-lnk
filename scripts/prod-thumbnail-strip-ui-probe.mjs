#!/usr/bin/env node
/**
 * 时间线片段缩略图条（filmstrip）用户视角 UI 生产取证探针（CDP，PC 视口）
 *
 * 走真实浏览器：登录态注入 → 打开生产画布（隔离 fixture）→ 时间线卡渲染 →
 * 等待前端按能力位自动请求 `POST /api/video-timeline/thumbnails` →
 * 断言片段上真的长出缩略图层（`[data-tl-clip-thumb]`），且色块 + 标题仍在（叠层，不是替换）→
 * 断言雪碧图可下载、为合法 JPEG、宽度是 `tileWidthPx(160)` 的正整数倍。
 *
 * ⚠️ 判据纪律（本轮显式规避的假绿形态）：
 *   1. **DOM 判据必须判别式**：不能只断言「缩略图元素存在」（全坏或整页替换也能过），
 *      必须同时断言（a）背景图 URL 命中雪碧图契约、（b）图层铺满片段且不拦截交互、
 *      （c）标题文本仍在且 z-index 在图层之上 ⇒ 证明是**叠层**而非替换。
 *   2. **「样式里出现 url」≠「图真的能加载」** ⇒ 页面内 `new Image()` 等 decode
 *      （naturalWidth > 0）＋服务端直接 fetch 校验 JPEG 魔数与宽度倍数。
 *   3. **「图层出现」必须由前端自己发出请求产生** ⇒ 网络事件取证
 *      `Network.responseReceived` 命中 `/api/video-timeline/thumbnails` 且 2xx
 *      （不是探针自己调 API 造出来的图）。
 *   4. 「等待」用轮询而非固定 sleep：缩略图是异步渲染，慢机器上固定等待会假红。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-thumbnail-strip-ui-probe.mjs
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, mintJwt, dedupeTabs } from './prod-cdp-smoke.mjs'
import { resolveChromeBinary, buildChromeArgs, closeChromeGracefully, waitForCdp } from './lib/chrome-lifecycle.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BASE = (process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/+$/, '')
const SUB = process.env.LNKPI_JWT_SUB ?? 'cmrk2jfwo0001nw01zr3i0y3i'
const CDP_PORT = Number(process.env.LNKPI_CDP_PORT ?? 9227)
const SHOT_DIR = process.env.LNKPI_SHOT_DIR ?? '/tmp/lnkpi-thumbnail-strip-ui'
// 默认 2600x1300：时间线卡（vt-workbench）挂在画布节点右侧且默认约 840px 宽，
// 1440/1920 视口下会被右缘裁掉一半 ⇒ 整页截图看不全（视觉证据不可用）。
const VIEW_W = Number(process.env.LNKPI_VIEWPORT_WIDTH ?? 2600)
const VIEW_H = Number(process.env.LNKPI_VIEWPORT_HEIGHT ?? 1300)
const VIDEO_URL = `/api/uploads/${SUB}/probe-golden.mp4`
const TILE_WIDTH_PX = 160
/** 雪碧图 URL 契约：/api/uploads/<userId>/thumbnails/<sha1 前 32 hex>.jpg */
const SPRITE_URL_RE = /\/api\/uploads\/[^/]+\/thumbnails\/[0-9a-f]{32}\.jpg$/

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

/** 解析 JPEG SOF 段拿真实像素宽高（不信文件名、不信请求参数）。 */
function jpegSize(buf) {
  if (!(buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8)) return null
  for (let i = 2; i < buf.length - 9; i++) {
    if (buf[i] !== 0xff) continue
    const m = buf[i + 1]
    if (m >= 0xc0 && m <= 0xc3) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
    }
  }
  return null
}

// ---------------------------------------------------------------- fixture ---

async function buildFixture(token) {
  const created = await apiJson(token, '/sessions', 'POST', { title: `thumbnail-strip-ui-${Date.now()}` })
  const sessionId = created.json?.data?.id
  if (!sessionId) throw new Error('创建 session 失败: ' + created.text.slice(0, 200))

  const nodeId = 'probe-video-thumb-' + Date.now()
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
  const profile = `/tmp/lnkpi-thumb-chrome-${Date.now()}`
  const child = spawn(binary, buildChromeArgs({ port: CDP_PORT, profileDir: profile, width: VIEW_W, height: VIEW_H }), {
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
  tokenFile: '/tmp/lnkpi-thumb-ui-token',
  sub: SUB,
})

// 前置：能力位必须为开，否则前端合规地不发请求 ⇒ 后续判据必红（先给可读的失败原因）。
const caps = await apiJson(token, '/agent/capabilities/list')
const capOn = caps.json?.data?.videoThumbnailStripEnabled === true
console.log(`capabilities.videoThumbnailStripEnabled = ${String(capOn)}`)

const { sessionId, nodeId, draftNodeId } = await buildFixture(token)
console.log(`fixture sessionId=${sessionId} nodeId=${nodeId} draftNodeId=${draftNodeId}`)

const { api, child } = await launchChrome()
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

  // 1) 时间线片段渲染（缩略图层的宿主；不存在则后面无从谈起）
  const clip = await waitFor(
    cdp,
    `(()=>{const c=document.querySelector('[data-tl-clip][data-node-id="${nodeId}"]');if(!c)return null;const r=c.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),visible:r.width>0&&r.height>0,clips:document.querySelectorAll('[data-tl-clip]').length}})()`,
    60000,
    '时间线片段渲染',
  )
  add('U1_时间线片段渲染且可见', clip && clip.visible, JSON.stringify(clip))
  await shot(cdp, '01-clip-before-thumb.png')

  // 2) 缩略图层出现（前端按能力位自动请求成功后渲染）
  const layer = await waitFor(
    cdp,
    `(()=>{const clip=document.querySelector('[data-tl-clip][data-node-id="${nodeId}"]');if(!clip)return null;const t=clip.querySelector('[data-tl-clip-thumb]');if(!t)return null;const tr=t.getBoundingClientRect();const cr=clip.getBoundingClientRect();const title=clip.querySelector('.tl-clip-title');const tir=title?title.getBoundingClientRect():null;const cs=getComputedStyle(t);const bg=(cs.backgroundImage||'').trim();return {bg, thumbCount:document.querySelectorAll('[data-tl-clip-thumb]').length, tw:Math.round(tr.width), th:Math.round(tr.height), cw:Math.round(cr.width), ch:Math.round(cr.height), pointerEvents:cs.pointerEvents, titleText:title?(title.textContent||'').trim():'', titleW:tir?Math.round(tir.width):0, titleZ:title?getComputedStyle(title).zIndex:null}})()`,
    90000,
    '缩略图层出现',
  )
  add('U2_缩略图层出现', layer && layer.thumbCount >= 1, `thumbCount=${layer?.thumbCount}`)

  // 3) 背景图 URL 命中雪碧图契约（派生预览物路径，不是随便一张图）
  const urlMatch = /url\((["']?)([^"')]+)\1\)/.exec(layer?.bg ?? '')
  const spriteUrl = urlMatch ? urlMatch[2] : ''
  let spritePath = ''
  try { spritePath = new URL(spriteUrl, BASE).pathname } catch {}
  add(
    'U3_背景图命中雪碧图 URL 契约',
    SPRITE_URL_RE.test(spritePath),
    `bg=${layer?.bg?.slice(0, 160)}`,
  )
  await shot(cdp, '02-clip-with-thumb.png')

  // 4) 图层铺满片段、不拦截交互（pointer-events:none）⇒ 是**叠层**而非替换色块
  const covers = layer && Math.abs(layer.tw - layer.cw) <= 2 && Math.abs(layer.th - layer.ch) <= 2
  add('U4_图层铺满片段且不拦截交互', covers && layer.pointerEvents === 'none', JSON.stringify({ tw: layer?.tw, th: layer?.th, cw: layer?.cw, ch: layer?.ch, pointerEvents: layer?.pointerEvents }))

  // 5) 判别式：标题仍在且 z-index 在图层之上（若整块被替换则此条红）
  add(
    'U5_色块与标题仍保留（叠层非替换）',
    !!layer && layer.titleText.length > 0 && layer.titleW > 0 && layer.titleZ === '1',
    JSON.stringify({ titleText: layer?.titleText, titleW: layer?.titleW, titleZ: layer?.titleZ }),
  )

  // 6) 网络证据：请求由**浏览器前端**发出且 2xx（不是探针自己调 API 造出来的图）
  const apiResponses = cdp.events
    .filter((e) => e.method === 'Network.responseReceived')
    .filter((e) => String(e.params?.response?.url ?? '').includes('/api/video-timeline/thumbnails'))
    .map((e) => ({ status: e.params.response.status, url: e.params.response.url }))
  const okResp = apiResponses.find((r) => r.status >= 200 && r.status < 300)
  add('U6_浏览器真实发出缩略图请求且 2xx', !!okResp, apiResponses.map((r) => r.status + ' ' + r.url).join(' | ').slice(0, 300))

  // 7) 页面内真实解码（样式里有 url ≠ 图能加载）：naturalWidth > 0 且为 tileWidthPx 整数倍
  const decoded = JSON.parse(await cdp.evalJs(`(async()=>{const u=${JSON.stringify(spriteUrl)};if(!u)return JSON.stringify({ok:false});return await new Promise((res)=>{const img=new Image();img.onload=()=>res(JSON.stringify({ok:true,w:img.naturalWidth,h:img.naturalHeight}));img.onerror=()=>res(JSON.stringify({ok:false,w:0,h:0}));img.src=u;setTimeout(()=>res(JSON.stringify({ok:false,timeout:true})),15000)})})()`))
  add(
    'U7_页面内真实解码成功且宽度为 160 整数倍',
    !!decoded?.ok && decoded.w > 0 && decoded.w % TILE_WIDTH_PX === 0,
    JSON.stringify(decoded),
  )

  // 8) 服务端直取产物：200 + JPEG 魔数 + SOF 真实宽度 = 整数倍 tileWidthPx 且与页面解码一致
  if (spriteUrl) {
    const res = await fetch(new URL(spriteUrl, BASE))
    const buf = Buffer.from(await res.arrayBuffer())
    const dim = jpegSize(buf)
    add(
      'U8_产物可下载为合法 JPEG 且宽度=联数×160',
      res.status === 200 && !!dim && dim.width % TILE_WIDTH_PX === 0 && dim.width === decoded?.w,
      `status=${res.status} bytes=${buf.length} jpeg=${JSON.stringify(dim)} page=${decoded?.w}x${decoded?.h}`,
    )
  } else {
    add('U8_产物可下载为合法 JPEG 且宽度=联数×160', false, '无 spriteUrl')
  }

  await shot(cdp, '03-final.png')
  cdp.close()
} finally {
  await closeChromeGracefully({ child, port: CDP_PORT })
}

const failed = checks.filter((c) => !c.ok)
console.log(`\n=== thumbnail strip UI probe: ${checks.length - failed.length}/${checks.length} PASS ===`)
console.log(`sessionId=${sessionId}`)
process.exit(failed.length === 0 ? 0 : 1)
