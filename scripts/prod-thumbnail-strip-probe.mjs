#!/usr/bin/env node
/**
 * 缩略图条（filmstrip）API 层生产取证探针
 *
 * 契约 SSOT: docs/superpowers/specs/2026-12-31-video-timeline-thumbnail-strip-design.md §5 / §14.2
 *
 * 流程：
 *   1. 取生产能力位（videoThumbnailStripEnabled 必须为 true）
 *   2. POST /api/sessions 建隔离 session → PATCH 画布写 video 节点
 *      （timeline 节点走内部通道 create，见 §14.2 说明）
 *   3. POST /api/video-timeline/thumbnails 首次生成雪碧图 → 校验尺寸字段 / JPEG 魔数 / SOF 宽度
 *   4. 二次请求同 URL、缓存命中耗时、逐帧微调仍命中同一缓存
 *   5. 非法区间 400、未鉴权 401
 *
 * 用法：node scripts/prod-thumbnail-strip-probe.mjs [--base http://host:port] [--user <id>]
 */
import { mintJwt } from './prod-cdp-smoke.mjs'

const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const BASE = arg('base', process.env.LNKPI_BASE_URL ?? 'http://119.29.173.89:8888').replace(/\/+$/, '')
const API = BASE + '/api'
const SUB = arg('user', process.env.LNKPI_JWT_SUB ?? 'cmrk2jfwo0001nw01zr3i0y3i')
const TILE_WIDTH_PX = 160

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ::  ' + detail : ''}`)
}

async function api(token, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json, text }
}

function jpegSize(buf) {
  if (!(buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8)) return null
  for (let i = 2; i < buf.length - 9; i++) {
    if (buf[i] !== 0xff) continue
    const m = buf[i + 1]
    if (m >= 0xc0 && m <= 0xc3) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
  }
  return null
}

const token = mintJwt({
  sshHost: arg('ssh', process.env.LNKPI_SSH_HOST ?? 'deploy-cvm'),
  apiContainer: arg('container', process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api'),
  tokenFile: '/tmp/lnkpi-thumb-strip-probe-token',
  sub: SUB,
})

// 1. 能力位下发
const caps = await api(token, 'GET', '/agent/capabilities/list')
check('capabilities 下发 videoThumbnailStripEnabled', caps.json?.data?.videoThumbnailStripEnabled === true, String(caps.json?.data?.videoThumbnailStripEnabled))

// 2. 隔离 fixture
const s = await api(token, 'POST', '/sessions', { title: 'thumb-strip-probe-' + Date.now() })
const sid = s.json?.data?.id ?? s.json?.id
check('创建隔离 session', (s.status === 200 || s.status === 201) && Boolean(sid), `status=${s.status}`)

const nodeId = 'thumb-strip-probe-' + Date.now()
const VIDEO_URL = `/api/uploads/${SUB}/probe-golden.mp4`
const p = await api(token, 'PATCH', `/sessions/${sid}/canvas`, {
  ops: [{ type: 'add_node', payload: { id: nodeId, nodeType: 'video', position: { x: 0, y: 0 }, data: { url: VIDEO_URL, title: 'probe-golden', duration: 3 } } }],
})
check('画布写入 video 节点', p.status === 200, `status=${p.status}`)

// 3. 首次生成
const t0 = Date.now()
const r1 = await api(token, 'POST', '/video-timeline/thumbnails', { sessionId: sid, nodeId, sourceInSec: 0, sourceOutSec: 3, count: 4 })
const ms1 = Date.now() - t0
const d1 = r1.json
check('首次生成雪碧图 2xx', (r1.status === 200 || r1.status === 201) && typeof d1?.url === 'string', `status=${r1.status} ms=${ms1} body=${JSON.stringify(r1.json).slice(0, 200)}`)
check('tileCount / tileWidthPx 正确', d1?.tileCount === 4 && d1?.tileWidthPx === TILE_WIDTH_PX, `count=${d1?.tileCount} w=${d1?.tileWidthPx} h=${d1?.tileHeightPx}`)

if (d1?.url) {
  const img = await fetch(BASE + d1.url)
  const buf = Buffer.from(await img.arrayBuffer())
  const dim = jpegSize(buf)
  check('产物可下载且为合法 JPEG', img.status === 200 && !!dim, `status=${img.status} bytes=${buf.length}`)
  check('雪碧图宽 = count × 160', dim?.width === d1.tileCount * TILE_WIDTH_PX, `w=${dim?.width} expect=${d1.tileCount * TILE_WIDTH_PX} h=${dim?.height}`)
} else {
  check('产物可下载且为合法 JPEG', false, '无 url')
  check('雪碧图宽 = count × 160', false, '无 url')
}

// 4. 幂等 + 缓存
const t1 = Date.now()
const r2 = await api(token, 'POST', '/video-timeline/thumbnails', { sessionId: sid, nodeId, sourceInSec: 0, sourceOutSec: 3, count: 4 })
const ms2 = Date.now() - t1
check('二次请求返回同一 URL', (r2.status === 200 || r2.status === 201) && r2.json?.url === d1?.url, `ms=${ms2} same=${r2.json?.url === d1?.url}`)
check('缓存命中显著更快（<300ms）', ms2 < 300, `ms2=${ms2} ms1=${ms1}`)

// 5. 1s 网格量化：逐帧微调仍命中同一缓存
const r3 = await api(token, 'POST', '/video-timeline/thumbnails', { sessionId: sid, nodeId, sourceInSec: 0.02, sourceOutSec: 2.98, count: 4 })
check('逐帧微调落回同一缓存', (r3.status === 200 || r3.status === 201) && r3.json?.url === d1?.url, `url3=${String(r3.json?.url).slice(0, 40)}`)

// 6. 非法区间（out <= in）
const r4 = await api(token, 'POST', '/video-timeline/thumbnails', { sessionId: sid, nodeId, sourceInSec: 2, sourceOutSec: 2, count: 4 })
check('非法区间 400', r4.status === 400, `status=${r4.status}`)

// 7. 未带鉴权
const r5 = await fetch(API + '/video-timeline/thumbnails', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
check('未带鉴权 401', r5.status === 401, `status=${r5.status}`)

const failed = results.filter((r) => !r.ok)
console.log(`\n=== thumbnail strip API probe: ${results.length - failed.length}/${results.length} PASS ===`)
console.log(`sessionId=${sid}`)
process.exit(failed.length === 0 ? 0 : 1)
