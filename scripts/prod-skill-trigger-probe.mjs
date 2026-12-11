#!/usr/bin/env node
/**
 * 生产「skill 触发率」行为探针（staged-rollout-behavior-probe 纪律）。
 *
 * ⭐ 为什么必须有这个脚本：**静态指标回答不了「模型会不会加载这个 skill」**。
 * 「某 skill 历史 0 次调用」有两种互斥解释：① 模型不会用；② 从来没有出现过这种需求。
 * 数据本身区分不了 —— 唯一区分法 = **制造需求，看它用不用**。
 *
 * 本探针做什么：
 *   ① 建隔离会话（POST /api/sessions，标题带 RUN_ID）
 *   ② 走**真实 UI 路径**（生产对话页）发消息 ⇒ 走真实 systemPrompt + 真实工具可见性
 *   ③ 从 **服务端事实源**（runtime pod 的 events.jsonl）读 `tool_execution_start.toolName`
 *      ⇒ 判据不认 DOM 文案，只认服务端记录了哪些工具调用
 *   ④ 分项报告：目标 skill 命中 / 对照组命中 / 失败样本性质（静默答错 vs 可恢复失败）
 *   ⑤ 收尾清理：删会话 + 删运行时 session 目录（不污染真实用户账号）
 *
 * 🔴 对照组是**强制项**：没有对照组，「零调用」无法归因（可能链路本来就断）。
 *    对照组用**已验证在生产被加载过**的 skill（drama-motion-video 生产 147 会话里加载 87 次）。
 *
 * 🔴 小样本纪律：任何命中率必须带 n。「4/4」不是 100%，是 n=4 的样本。
 *    真实值 75% 时 n=4 出 4/4 的概率约 32% —— 小样本高通过率几乎是必然，不是好消息。
 *
 * 用法（环境变量，无字面量纪律同冒烟 runbook）：
 *   LNKPI_BASE_URL / LNKPI_JWT_SUB        必填
 *   LNKPI_TARGET_SKILL                    目标 skill 名（默认 commercial-video-planning）
 *   LNKPI_CONTROL_SKILL                   对照 skill 名（默认 drama-motion-video）
 *   LNKPI_TARGET_MESSAGE                  目标消息（默认真实用户口气的带货视频需求）
 *   LNKPI_CONTROL_MESSAGE                 对照消息（默认真实用户口气的短剧镜头需求）
 *   LNKPI_ROUNDS                          每个 arm 的轮数（默认 4，最小 2）
 *   LNKPI_CDP_PORT / LNKPI_SHOT_DIR / LNKPI_SSH_HOST / LNKPI_API_CONTAINER  可选
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, mintJwt, dedupeTabs } from './prod-cdp-smoke.mjs'
import {
  resolveChromeBinary,
  buildChromeArgs,
  closeChromeGracefully,
  waitForCdp,
} from './lib/chrome-lifecycle.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const RUN_ID = 'skill-probe-' + Date.now()

const cfg = {
  base: (process.env.LNKPI_BASE_URL ?? '').replace(/\/$/, ''),
  sub: process.env.LNKPI_JWT_SUB ?? '',
  target: process.env.LNKPI_TARGET_SKILL ?? 'commercial-video-planning',
  control: process.env.LNKPI_CONTROL_SKILL ?? 'drama-motion-video',
  targetMsg: process.env.LNKPI_TARGET_MESSAGE ?? '帮我做一条抖音带货视频，30 秒左右，卖一款不锈钢保温杯，要有分镜',
  controlMsg: process.env.LNKPI_CONTROL_MESSAGE ?? '做一段短剧镜头，雨夜街道上的长镜头，12 秒',
  rounds: Math.max(2, Number(process.env.LNKPI_ROUNDS ?? 4)),
  cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9223),
  shotDir: process.env.LNKPI_SHOT_DIR ?? '/tmp/lnkpi-skill-probe-shots',
  sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
  apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
  tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-skill-probe-token',
  pollLimitMs: Number(process.env.LNKPI_POLL_LIMIT_MS ?? 240000),
}

if (!cfg.base || !cfg.sub) {
  console.error('missing required env: LNKPI_BASE_URL / LNKPI_JWT_SUB')
  process.exit(2)
}

// ---------------------------------------------------------------- http ----
/** JWT 只需签一次：mintJwt 会走一次 ssh 取 JWT_SECRET，重复调用无谓地放大 ssh 往返。 */
let cachedToken = ''
function token() {
  if (!cachedToken) cachedToken = mintJwt(cfg)
  return cachedToken
}

async function apiJson(path, method = 'GET', body) {
  const res = await fetch(cfg.base + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token(),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 保留 text 供诊断 */ }
  return { status: res.status, json, text }
}

// ------------------------------------------------------------- chrome ----
async function launchChrome() {
  // Chrome 二进制解析、启动参数、优雅关闭**全部走 scripts/lib/chrome-lifecycle.mjs**
  // （顶层脚本不得硬编码真 Chrome 路径 —— 那是 CI 门禁 chrome-lifecycle 的红线）。
  const { binary, kind } = resolveChromeBinary({ env: process.env })
  const profile = `/tmp/lnkpi-skill-probe-chrome-${Date.now()}`
  const child = spawn(binary, buildChromeArgs({
    port: cfg.cdpPort,
    profileDir: profile,
    width: 1440,
    height: 900,
  }), { stdio: 'ignore' })
  let api
  try {
    api = await waitForCdp({ port: cfg.cdpPort })
  } catch (e) {
    // 启动失败也必须回收子进程，否则重演孤儿 Chrome + code_sign_clone 泄漏。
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

async function openCanvasTab(api, sessionId) {
  let list = await (await fetch(api + '/json/list')).json()
  const { keep, close } = dedupeTabs(list, sessionId)
  for (const id of close) await fetch(api + '/json/close/' + id)
  list = await (await fetch(api + '/json/list')).json()
  let tab = dedupeTabs(list, sessionId).keep
  if (!tab) tab = await (await fetch(api + '/json/new?about:blank', { method: 'PUT' })).json()
  const cdp = new Cdp(tab.webSocketDebuggerUrl)
  await cdp.open()
  for (const m of ['Page.enable', 'Runtime.enable']) await cdp.send(m)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('token', ${JSON.stringify(token())}); } catch (e) {}`,
  })
  await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${sessionId}` })
  for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
  await sleep(6000)
  // 对话面板可能折叠成 fab：先展开，否则 DOM 有元素但不可见（2026-12-12 实测坑）。
  await cdp.evalJs(`(() => {
    const fab = document.querySelector('button.agent-fab');
    if (fab && fab.getBoundingClientRect().width > 0) fab.click();
    return 'EXPANDED';
  })()`)
  await sleep(1200)
  return cdp
}

// ------------------------------------------------- server-side truth ----
/** 从 runtime pod 的 events.jsonl 读服务端记录的工具调用序列（判据只认这个）。 */
function serverToolCalls(canvasSessionId) {
  const ns = process.env.LNKPI_RUNTIME_NS ?? 'pi-lnk-runtime'
  const script = [
    `POD=$(kubectl -n ${ns} get pods -o jsonpath="{.items[0].metadata.name}")`,
    `kubectl -n ${ns} exec $POD -- sh -c "cat /data/sessions/${canvasSessionId}-*/events.jsonl 2>/dev/null || true"`,
  ].join('\n')
  const out = execFileSync('ssh', ['-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost, script], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const names = []
  const loaded = []
  for (const line of out.split('\n')) {
    if (!line.includes('tool_execution_start')) continue
    const m = line.match(/"toolName":"([a-z_0-9]+)"/)
    if (m) names.push(m[1])
    // load_skill 的 args 直接跟在 toolName 后面：{"name":"<skill>", ...}
    const s = line.match(/"toolName":"load_skill","args":\{"name":"([a-z0-9-]+)"/)
    if (s) loaded.push(s[1])
  }
  return { names, loaded }
}

async function waitAssistantMessage(sessionId, afterCount) {
  const deadline = Date.now() + cfg.pollLimitMs
  while (Date.now() < deadline) {
    const r = await apiJson(`/api/agent/chat/user/messages?sessionId=${sessionId}&threadId=${sessionId}`)
    const list = Array.isArray(r.json?.data) ? r.json.data : Array.isArray(r.json) ? r.json : []
    const assistants = list.filter((m) => (m.role ?? m.author) === 'assistant')
    if (assistants.length > afterCount) {
      return { ok: true, count: assistants.length, last: assistants[assistants.length - 1] }
    }
    await sleep(3000)
  }
  return { ok: false, count: afterCount }
}

async function sendMessage(cdp, text) {
  const typed = await cdp.evalJs(`(() => {
    const all = [...document.querySelectorAll('textarea.mention-input-field')]
      .filter((ta) => { const r = ta.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    const ta = all[0];
    if (!ta) return 'NO_VISIBLE_TEXTAREA';
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(text)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return 'TYPED';
  })()`)
  if (typed !== 'TYPED') return { ok: false, typed }
  await sleep(1200)
  const sent = await cdp.evalJs(`(() => {
    const b = [...document.querySelectorAll('.dock-generate-btn')].find((x) => {
      const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    });
    if (b) b.click();
    return b ? 'CLICKED' : 'NO_SEND';
  })()`)
  await sleep(1500)
  const cleared = await cdp.evalJs(`(() => {
    const all = [...document.querySelectorAll('textarea.mention-input-field')];
    const ta = all.find((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    return (ta && ta.value) ? 'NOT_CLEARED' : 'CLEARED';
  })()`)
  return { ok: sent === 'CLICKED' && cleared === 'CLEARED', typed, sent, cleared }
}

async function shot(cdp, name) {
  try {
    mkdirSync(cfg.shotDir, { recursive: true })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(cfg.shotDir, name), Buffer.from(data, 'base64'))
  } catch { /* 截图失败不阻断探针 */ }
}

// --------------------------------------------------------------- main ----
async function main() {
  const results = []
  let canvasSessionId = null
  let chrome = null
  try {
    const created = await apiJson('/api/sessions', 'POST', { title: `${RUN_ID}-skill-trigger` })
    canvasSessionId = created.json?.data?.id ?? created.json?.data?.sessionId
    if (!canvasSessionId) throw new Error('session create failed: ' + created.status + ' ' + created.text.slice(0, 200))
    console.log(`[session] created ${canvasSessionId} (${created.status})`)

    chrome = await launchChrome()
    console.log(`[chrome] kind=${chrome.kind} api=${chrome.api}`)
    const cdp = await openCanvasTab(chrome.api, canvasSessionId)

    let assistantCount = 0
    const arms = [
      { name: 'target', skill: cfg.target, msg: cfg.targetMsg },
      { name: 'control', skill: cfg.control, msg: cfg.controlMsg },
    ]

    for (const arm of arms) {
      for (let i = 1; i <= cfg.rounds; i++) {
        const before = serverToolCalls(canvasSessionId)
        const sent = await sendMessage(cdp, arm.msg)
        const replied = sent.ok ? await waitAssistantMessage(canvasSessionId, assistantCount) : { ok: false }
        if (replied.ok) assistantCount = replied.count
        await sleep(2500)
        const after = serverToolCalls(canvasSessionId)
        const newNames = after.names.slice(before.names.length)
        const newLoaded = after.loaded.slice(before.loaded.length)
        const hit = newLoaded.includes(arm.skill)
        const row = {
          arm: arm.name,
          round: i,
          skill: arm.skill,
          sent: sent.ok,
          replied: replied.ok,
          tools: newNames,
          loaded: newLoaded,
          hit,
          invalid: !sent.ok || !replied.ok,
        }
        results.push(row)
        console.log(
          `[${arm.name} ${i}/${cfg.rounds}] hit=${hit} sent=${sent.sent ?? sent.typed} replied=${replied.ok} ` +
          `tools=${JSON.stringify(newNames)} loaded=${JSON.stringify(newLoaded)}`,
        )
        await shot(cdp, `${arm.name}-${i}.png`)
      }
    }
  } finally {
    if (canvasSessionId) {
      try {
        const d = await apiJson(`/api/sessions/${canvasSessionId}`, 'DELETE')
        console.log(`[cleanup] session deleted status=${d.status}`)
      } catch (e) {
        console.log('[cleanup] session delete failed: ' + e.message)
      }
      try {
        execFileSync('ssh', [
          '-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost,
          `POD=$(kubectl -n pi-lnk-runtime get pods -o jsonpath="{.items[0].metadata.name}"); ` +
          `kubectl -n pi-lnk-runtime exec $POD -- sh -c "rm -rf /data/sessions/${canvasSessionId}-* || true"`,
        ], { stdio: 'ignore' })
        console.log('[cleanup] runtime session dir removed')
      } catch (e) {
        console.log('[cleanup] runtime dir cleanup failed: ' + e.message)
      }
    }
    if (chrome?.child && chrome?.api) { try { await closeChrome(chrome.api, chrome.child) } catch { /* 已退出 */ } }
    // Chrome 的 profile 目录也要清（构建期 clone 残留会累积）。
    if (chrome?.profile) { try { rmSync(chrome.profile, { recursive: true, force: true }) } catch { /* 已不存在 */ } }
    // JWT 明文留盘 = 凭据残留，必须清。
    try { rmSync(cfg.tokenFile, { force: true }) } catch { /* 已不存在 */ }
  }

  // ---- 分项汇总（带 n） ----
  const summary = {}
  for (const arm of ['target', 'control']) {
    const rows = results.filter((r) => r.arm === arm)
    const n = rows.length
    const hits = rows.filter((r) => r.hit).length
    const invalid = rows.filter((r) => r.invalid).length
    summary[arm] = { n, hits, invalid, rate: n ? hits / n : 0 }
  }
  console.log('\n===== 汇总（小样本，必须带 n 读）=====')
  console.log(JSON.stringify(summary, null, 2))
  console.log(
    `\n判读纪律：n=${summary.target.n} 的通过率不是概率结论（n<12 只作方向信号）；` +
    `对照 arm 若也接近 0，先怀疑链路/系统提示词，而不是目标 skill 的描述。`,
  )
  const outPath = join(cfg.shotDir, 'summary.json')
  writeFileSync(outPath, JSON.stringify({ cfg, results, summary }, null, 2))
  console.log('summary written: ' + outPath)
}

main().catch((e) => {
  console.error('PROBE FAILED: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
