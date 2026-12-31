#!/usr/bin/env node
/**
 * 生产帧截取取证探针（frame capture production probe）
 *
 * 流程：
 *   1. 从生产容器取 JWT_SECRET，本地签一个 sub=<userId> 的 HS256 token
 *   2. POST /api/sessions 建一个隔离 session（探针专用，不污染用户画布）
 *   3. PATCH /api/sessions/:id/canvas 写入一个 type='video' 节点（唯一合法画布写通道）
 *   4. POST /api/video-timeline/capture-frame 依次抽 first / last / at
 *   5. GET /api/sessions/:id 校验画布上出现 type='image' 节点且带 data.frameCapture 元数据
 *
 * 用法：node scripts/prod-frame-capture-probe.mjs [--base http://host:port] [--user <id>]
 */
import { execFileSync } from 'node:child_process'
import { createHmac, createHash } from 'node:crypto'
import { writeFileSync, chmodSync } from 'node:fs'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const BASE = arg('base', 'http://119.29.173.89:8888').replace(/\/+$/, '')
const API = `${BASE}/api`
const USER_ID = arg('user', 'cmrk2jfwo0001nw01zr3i0y3i')
const SSH_HOST = arg('ssh', 'deploy-cvm')
const API_CONTAINER = arg('container', 'lnkpi-api')
const VIDEO_URL = `/api/uploads/${USER_ID}/probe-golden.mp4`

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ::  ' + detail : ''}`)
}

function b64(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url')
}

function mintJwt() {
  const secret = execFileSync(
    'ssh',
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', SSH_HOST, 'docker exec ' + API_CONTAINER + ' printenv JWT_SECRET'],
    { encoding: 'utf8' },
  ).trim()
  if (secret.length < 32) throw new Error('JWT_SECRET unexpectedly short')
  const now = Math.floor(Date.now() / 1000)
  const signingInput = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: USER_ID, iat: now, exp: now + 3600 })
  const sig = createHmac('sha256', secret).update(signingInput).digest('base64url').replace(/=+$/, '')
  const token = signingInput + '.' + sig
  writeFileSync('/tmp/probe-frame-capture.jwt', token)
  chmodSync('/tmp/probe-frame-capture.jwt', 0o600)
  return token
}

async function api(token, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = { raw: text.slice(0, 300) }
  }
  return { status: res.status, json }
}

const token = mintJwt()

// ---- 1. 建隔离 session ----
const created = await api(token, 'POST', '/sessions', { title: `frame-capture-probe-${Date.now()}` })
const sessionId = created.json?.data?.id ?? created.json?.data?.session?.id
check('创建隔离 session', created.status === 200 || created.status === 201, `status=${created.status} id=${sessionId}`)
if (!sessionId) {
  console.log(JSON.stringify(created.json).slice(0, 400))
  process.exit(1)
}

// ---- 2. 写 video 节点（唯一合法画布写通道 = PATCH canvas ops） ----
const videoNodeId = 'probe-video-' + Date.now()
const patched = await api(token, 'PATCH', `/sessions/${sessionId}/canvas`, {
  ops: [
    {
      type: 'add_node',
      payload: {
        id: videoNodeId,
        nodeType: 'video',
        position: { x: 0, y: 0 },
        data: { url: VIDEO_URL, duration: 3, name: 'probe-golden' },
      },
    },
  ],
})
check('PATCH 画布写入 video 节点', patched.status === 200, `status=${patched.status} ${JSON.stringify(patched.json).slice(0, 200)}`)

// ---- 3. 抽帧 ----
const expectations = [
  { mode: 'first', expectAt: 0 },
  { mode: 'last', expectAt: 2.96 },
  { mode: 'at', atSec: 1.5, expectAt: 1.48 }, // 量化到帧边界：floor(1.5/0.04)=37 → 37*0.04=1.48
]
const captured = []
for (const exp of expectations) {
  const body = { sessionId, nodeId: videoNodeId, mode: exp.mode, scope: 'source' }
  if (exp.mode === 'at') body.atSec = exp.atSec
  const res = await api(token, 'POST', '/video-timeline/capture-frame', body)
  const d = res.json?.data ?? res.json
  // 成功语义 = 2xx（创建新节点返 201，幂等命中返 200）；只看 200 会把真成功判成 FAIL。
  const ok = (res.status === 200 || res.status === 201) && d?.ok === true
  check(
    `抽帧 mode=${exp.mode}`,
    ok,
    ok
      ? `atSec=${d.atSec} frameIndex=${d.frameIndex} ${d.width}x${d.height} deduped=${d.deduped} url=${String(d.persistedUrl).slice(0, 80)}`
      : `status=${res.status} ${JSON.stringify(res.json).slice(0, 300)}`,
  )
  if (!ok) continue

  // 产物真实性：URL 必须能下载到 PNG 魔数文件（ffmpeg 返回 0 却不产文件的坑）。
  // ⚠️ persistedUrl 已是 `/api/uploads/...` 全路径 ⇒ 必须拼 BASE（不是 API），否则会变成 /api/api/... ⇒ 假 404。
  const png = await fetch(BASE + d.persistedUrl)
  const buf = Buffer.from(await png.arrayBuffer())
  const isPng = buf.length > 8 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  check(`${exp.mode} 产物可下载且为合法 PNG`, png.status === 200 && isPng, `status=${png.status} bytes=${buf.length} png=${isPng}`)
  // md5 必须**先算再 push**：否则浅拷贝拿不到后赋值的 __md5（会误报「三帧同图」）。
  d.__md5 = createHash('md5').update(buf).digest('hex')
  captured.push({ mode: exp.mode, ...d })
  check(
    `${exp.mode} 时间点量化正确`,
    Math.abs(d.atSec - exp.expectAt) < 0.001,
    `atSec=${d.atSec} expected=${exp.expectAt}`,
  )
}

// 不同帧必须产出不同图像（证明真抽了不同帧，而不是同一帧复用）。
if (captured.length === 3) {
  const md5s = new Set(captured.map((c) => c.__md5))
  check('首/尾/指定帧为三张不同图像', md5s.size === 3, `distinct=${md5s.size}/3`)
}

// 幂等：同参数重复抽帧应命中去重，不新增节点。
const again = await api(token, 'POST', '/video-timeline/capture-frame', {
  sessionId,
  nodeId: videoNodeId,
  mode: 'first',
  scope: 'source',
})
const againData = again.json?.data ?? again.json
check('重复抽帧幂等（deduped=true）', againData?.deduped === true, `deduped=${againData?.deduped} nodeId=${againData?.nodeId}`)


// ---- 4. 校验画布落库 ----
const got = await api(token, 'GET', `/sessions/${sessionId}`)
const canvas = got.json?.data?.canvasData
const parsed = typeof canvas === 'string' ? JSON.parse(canvas) : canvas
const frames = (parsed?.nodes ?? []).filter((n) => n.type === 'image' && n.data?.frameCapture)
check('画布落库 image 节点 + frameCapture 元数据', frames.length >= 2, `frameNodes=${frames.length}`)
for (const f of frames.slice(0, 3)) {
  console.log(
    `      · ${f.id}  atSec=${f.data.frameCapture.atSec} frameIndex=${f.data.frameCapture.frameIndex} ` +
      `src=${f.data.frameCapture.sourceNodeId} mode=${f.data.frameCapture.mode}`,
  )
}

const failed = results.filter((r) => !r.ok)
console.log(`\n=== frame capture probe: ${results.length - failed.length}/${results.length} PASS ===`)
console.log(`sessionId=${sessionId}`)
process.exit(failed.length === 0 ? 0 : 1)
