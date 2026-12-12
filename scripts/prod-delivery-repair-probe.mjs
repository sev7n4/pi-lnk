#!/usr/bin/env node
/**
 * 生产「交付自愈状态可见性」真机探针（任务 #179 · A2-2 复测）。
 *
 * ⭐ 它回答的命题（与其它探针不可互替）：
 *   「服务端的自愈阶梯（needs_repair → 自动重试 → awaiting_user 交回）
 *     在**真实生产 UI** 上，用户到底能不能看见？」
 *   - `prod-delivery-receipt-probe.mjs` 答的是「提议卡收据区有没有渲染」；
 *   - `prod-skill-trigger-probe.mjs` 答的是「模型会不会加载这个 skill」；
 *   - 本脚本答的是「自愈状态（重试中 / 需你处理）在用户眼前有没有出现」。
 *
 * 本脚本做什么：
 *   ① 建隔离会话（POST /api/sessions）
 *   ② 用**服务端受管通道**（stage-canvas-actions → commit-stage）落一个带
 *      `deliveryPlan` 的锚点节点（fail-closed：读回校验计划是否落库）
 *   ③ POST /agent/internal/delivery-execution/start 启动交付事务
 *      （计划刻意设计成：`clips: []` ⇒ 无 generate 步 ⇒ 不进 A1 域、不产生付费生成；
 *        `timeline.sourceNodeIds` 指向**不存在**的节点 ⇒ timeline 步必然失败
 *        ⇒ 走 A2 自动重试 → 上界耗尽 ⇒ 交回 awaiting_user）
 *   ④ **服务端数据通道**逐拍采样：捕获 needs_repair（⇒ 前端词表「重试中」）
 *      与 awaiting_user（⇒「需你处理」）+ 交回件结构
 *   ⑤ **DOM 通道**逐拍采样：任务清单卡片（`[data-testid="turn-task-checklist"]`）
 *      是否出现「重试中」/「需你处理」
 *   ⑥ **SSE 帧通道**（只读 tap，不注入）：记录浏览器真实收到的 `/runs/events` 帧类型
 *      ⇒ 定位「事件有没有到浏览器」
 *
 * 🔴 判据纪律：
 *   - 三条通道都必须给出结论，任一缺失不得下判断；
 *   - 「没看见」必须配**正向通道证据**（心跳帧证明 tap 有效；服务端状态证明状态机在跑），
 *     否则是 vacuous 断言（「一个都没有」也会「通过」）；
 *   - 本脚本**只写隔离会话**，不碰任何真实用户数据；收尾必删会话 + 清 runtime 目录。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-delivery-repair-probe.mjs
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
const RUN_ID = 'repair-probe-' + Date.now()

const cfg = {
  base: (process.env.LNKPI_BASE_URL ?? '').replace(/\/$/, ''),
  sub: process.env.LNKPI_JWT_SUB ?? '',
  sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
  apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
  cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9225),
  shotDir: process.env.LNKPI_SHOT_DIR ?? '/tmp/lnkpi-repair-probe-shots',
  tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-repair-probe-token',
  // 三次自动重试 + 一次失败 ⇒ 约 8 个 5s tick ⇒ 留 4 分钟窗口足够。
  pollLimitMs: Number(process.env.LNKPI_POLL_LIMIT_MS ?? 240000),
  pollIntervalMs: Number(process.env.LNKPI_POLL_INTERVAL_MS ?? 2000),
}

if (!cfg.base || !cfg.sub) {
  console.error('missing required env: LNKPI_BASE_URL / LNKPI_JWT_SUB')
  process.exit(2)
}

/** 任何 await 都要有上限（探针不得无限挂住）。 */
function withTimeout(promise, ms, label) {
  let timer
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`TIMEOUT ${label} after ${ms}ms`)), ms)
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

// ---------------------------------------------------------------- http ----
let cachedToken = ''
function token() {
  if (!cachedToken) cachedToken = mintJwt(cfg)
  return cachedToken
}

/**
 * 内部服务 token（`/agent/internal/*` 的服务间鉴权头 `x-lnkpi-service-token`）。
 * ⚠️ 变量名有两个（中性名 + 历史名），守卫里是「前者优先、后者兜底」⇒ 两个都取，取到哪个用哪个。
 */
let cachedInternalToken = ''
function internalToken() {
  if (cachedInternalToken) return cachedInternalToken
  const script = [
    `docker exec ${cfg.apiContainer} printenv LNKPI_INTERNAL_SERVICE_TOKEN 2>/dev/null || true`,
    `docker exec ${cfg.apiContainer} printenv AGENT_RUNTIME_SERVICE_TOKEN 2>/dev/null || true`,
  ].join('\n')
  const out = execFileSync(
    'ssh',
    ['-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost, script],
    { encoding: 'utf8' },
  )
  const token = out.split('\n').map((s) => s.trim()).filter(Boolean)[0]
  if (!token) throw new Error('internal service token not found in container env')
  cachedInternalToken = token
  return token
}

async function apiJson(path, method = 'GET', body) {
  const res = await fetch(cfg.base + path, {
    method,
    headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 保留 text 供诊断 */ }
  return { status: res.status, json, text }
}

/** 内部端点（`/agent/internal/*`）：服务间 token 头 + `{code,message,data}` 契约。 */
async function internalJson(path, body) {
  const res = await fetch(cfg.base + path, {
    method: 'POST',
    headers: {
      'x-lnkpi-service-token': internalToken(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 保留 text 供诊断 */ }
  return { status: res.status, json, text }
}

// ------------------------------------------------------------- chrome ----
async function launchChrome() {
  const { binary, kind } = resolveChromeBinary({ env: process.env })
  const profile = `/tmp/lnkpi-repair-probe-chrome-${Date.now()}`
  const child = spawn(
    binary,
    buildChromeArgs({ port: cfg.cdpPort, profileDir: profile, width: 1440, height: 900 }),
    { stdio: 'ignore' },
  )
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

/**
 * 打开会话页。
 *
 * ⭐⭐ **只读 SSE tap**（不注入任何业务帧）：
 *   patch `window.fetch` ⇒ 只对 `/runs/events` 的响应**旁路读取**帧类型，
 *   原帧原样交给前端 ⇒ 不改变任何前端行为 ⇒ 采样到的就是「浏览器真实收到的帧」。
 */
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
    source: `(() => {
      try {
        const origFetch = window.fetch;
        window.__lnkpiProbeFrames = [];
        window.__lnkpiProbeFetchUrls = [];
        window.fetch = function (input) {
          const url = (typeof input === 'string' ? input : (input && input.url) || '');
          const args = arguments;
          return origFetch.apply(this, args).then((res) => {
            if (url.indexOf('/runs/events') === -1) return res;
            try { window.__lnkpiProbeFetchUrls.push(url); } catch (e) {}
            try {
              const body = res.body;
              if (!body) return res;
              const origGetReader = body.getReader.bind(body);
              body.getReader = function () {
                const reader = origGetReader();
                const origRead = reader.read.bind(reader);
                reader.read = async function () {
                  const out = await origRead();
                  if (out && out.value) {
                    try {
                      const text = new TextDecoder().decode(out.value);
                      for (const line of text.split('\\n')) {
                        if (line.indexOf('data:') !== 0) continue;
                        const raw = line.slice(5).trim();
                        if (!raw) continue;
                        try { window.__lnkpiProbeFrames.push(JSON.parse(raw).type || 'unknown'); }
                        catch (e) { window.__lnkpiProbeFrames.push('unparsed'); }
                      }
                    } catch (e) {}
                  }
                  return out;
                };
                return reader;
              };
            } catch (e) {}
            return res;
          });
        };
      } catch (e) {}
    })();`,
  })
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('token', ${JSON.stringify(token())}); } catch (e) {}`,
  })
  await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${sessionId}` })
  for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
  await sleep(7000)
  return cdp
}

// --------------------------------------------------------------- probe ----
/** DOM 通道：任务清单卡片是否出现「重试中」/「需你处理」。 */
async function sampleDom(cdp) {
  const raw = await withTimeout(
    cdp.evalJs(`JSON.stringify((() => {
      const bodyText = (document.body && document.body.innerText) || '';
      const checklist = [...document.querySelectorAll('[data-testid="turn-task-checklist"]')];
      const items = [...document.querySelectorAll('[data-testid="turn-checklist-item"]')].map((el) => {
        const status = el.querySelector('.turn-task-checklist__status');
        const title = el.querySelector('.turn-task-checklist__title');
        return {
          status: status ? status.textContent.replace(/\\s+/g, ' ').trim() : null,
          title: title ? title.textContent.replace(/\\s+/g, ' ').trim() : null,
        };
      });
      // ⭐ A2-3：交付修复卡片（画布侧，非 turn 绑定）
      const banner = document.querySelector('[data-test="delivery-handoff-banner"]');
      const badges = [...document.querySelectorAll('[data-testid="node-delivery-repair-badge"]')];
      const panel = document.querySelector('[data-test="delivery-repair-panel"]');
      const options = [...document.querySelectorAll('[data-test^="delivery-repair-option-"]')].map((el) => ({
        kind: el.getAttribute('data-test').replace('delivery-repair-option-', ''),
        label: (el.querySelector('.rc-option-label') || el).textContent.replace(/\\s+/g, ' ').trim(),
      }));
      const reasonEl = document.querySelector('[data-test="delivery-repair-reason"]');
      const triedEl = document.querySelector('[data-test="delivery-repair-autotried"]');
      return {
        href: location.href,
        bodyTextLen: bodyText.length,
        checklistCount: checklist.length,
        checklistItems: items,
        hasRetryLabel: bodyText.indexOf('重试中') >= 0,
        hasNeedsUserLabel: bodyText.indexOf('需你处理') >= 0,
        // ⭐ A2-3 画布侧可见性
        handoffBannerPresent: !!banner,
        handoffBannerText: banner ? banner.textContent.replace(/\\s+/g, ' ').trim() : null,
        repairBadgeCount: badges.length,
        repairPanelPresent: !!panel,
        repairOptionKinds: options.map((o) => o.kind),
        repairOptionLabels: options.map((o) => o.label),
        repairReason: reasonEl ? reasonEl.textContent.replace(/\\s+/g, ' ').trim() : null,
        repairAutoTried: triedEl ? triedEl.textContent.replace(/\\s+/g, ' ').trim() : null,
        frames: Array.isArray(window.__lnkpiProbeFrames) ? window.__lnkpiProbeFrames.slice(-200) : [],
        frameTotal: Array.isArray(window.__lnkpiProbeFrames) ? window.__lnkpiProbeFrames.length : 0,
        fetchUrls: Array.isArray(window.__lnkpiProbeFetchUrls) ? window.__lnkpiProbeFetchUrls.slice(0, 5) : [],
      };
    })())`),
    20000,
    'sampleDom',
  )
  return JSON.parse(raw)
}

/** 服务端数据通道：画布 SSOT 里的交付事务事实。 */
async function sampleServerExecution(sessionId, nodeId) {
  const res = await apiJson(`/api/sessions/${sessionId}`)
  const canvas = res.json?.data?.canvasData
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : []
  const node = nodes.find((n) => n?.id === nodeId)
  const exec = node?.data?.deliveryExecution
  return {
    status: res.status,
    nodeFound: !!node,
    planFound: !!node?.data?.deliveryPlan,
    planClipCount: Array.isArray(node?.data?.deliveryPlan?.clips)
      ? node.data.deliveryPlan.clips.length
      : null,
    exec: exec
      ? {
          state: exec.state,
          steps: (exec.steps ?? []).map((s) => ({ key: s.key, status: s.status, detail: s.detail })),
          handoff: exec.handoff ?? null,
        }
      : null,
  }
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
  let sessionId = null
  let chrome = null
  const out = { runId: RUN_ID, startedAt: new Date().toISOString(), shots: {} }

  const anchorNodeId = `probe_delivery_anchor_${Date.now()}`
  const missingSourceId = `probe_missing_source_${Date.now()}`

  try {
    // ---- ① 隔离会话 ----
    const created = await apiJson('/api/sessions', 'POST', { title: `${RUN_ID}-repair` })
    sessionId = created.json?.data?.id ?? created.json?.data?.sessionId
    if (!sessionId) throw new Error('session create failed: ' + created.status + ' ' + created.text.slice(0, 200))
    console.log(`[session] created ${sessionId}`)

    // ---- ② 落锚点节点（带交付计划）----
    // ⚠️ clips: [] ⇒ 计划里没有镜头 ⇒ `deliveryExecutionSteps` 不产出 generate 步
    //   ⇒ 事务不会进入 generate 域（A1 域，付费生成）⇒ 只走 timeline 步（domain 内步，零付费）。
    // ⚠️ timeline.sourceNodeIds 指向**不存在的节点** ⇒ VideoTimelineService.create 返回
    //   `unknown_node:<id>` ⇒ timeline 步必然失败 ⇒ A2 自动重试 → 上界耗尽 → 交回。
    const plan = {
      version: 1,
      kind: 'complex',
      goal: 'probe: 交付自愈状态可见性取证',
      confirmKind: 'execution',
      preflight: { checks: [] },
      clips: [],
      timeline: {
        title: `${RUN_ID}-timeline`,
        sourceNodeIds: [missingSourceId],
        export: {
          fileName: `${RUN_ID}.mp4`,
          resolution: '1080p',
          format: 'mp4',
          volume: 1,
          muted: false,
          keepFullAudioTail: false,
        },
      },
      budget: { estimatedSeconds: 1 },
      repairPolicy: 'auto_then_ask',
    }
    const staged = await internalJson('/api/agent/internal/stage-canvas-actions', {
      sessionId,
      actions: [
        {
          type: 'add_node',
          payload: {
            id: anchorNodeId,
            nodeType: 'video',
            position: { x: 120, y: 120 },
            data: { title: 'probe anchor', status: 'pending_confirm', deliveryPlan: plan },
          },
        },
      ],
    })
    console.log(`[stage] ${staged.status} ${JSON.stringify(staged.json?.data ?? staged.json).slice(0, 200)}`)
    // ⚠️ Nest 对 POST 默认回 201 ⇒ 判据用「契约码」而不是 HTTP 码（200/201 都算成功）。
    if (staged.json?.code !== 0) throw new Error('stage failed: ' + staged.text.slice(0, 300))
    const committed = await internalJson('/api/agent/internal/commit-stage', { sessionId })
    console.log(`[commit] ${committed.status} ${JSON.stringify(committed.json?.data ?? committed.json).slice(0, 200)}`)
    if (committed.json?.code !== 0) throw new Error('commit failed: ' + committed.text.slice(0, 300))

    // ---- ③ fail-closed：计划必须真的落库（否则后面全是空断言）----
    const afterCommit = await sampleServerExecution(sessionId, anchorNodeId)
    out.afterCommit = afterCommit
    console.log('[canvas] ' + JSON.stringify({
      nodeFound: afterCommit.nodeFound,
      planFound: afterCommit.planFound,
      planClipCount: afterCommit.planClipCount,
    }))
    if (!afterCommit.nodeFound || !afterCommit.planFound) {
      throw new Error('anchor node / deliveryPlan not persisted (fail-closed abort)')
    }

    // ---- ④ 浏览器先开（订阅通道要早于事务事件）----
    chrome = await launchChrome()
    console.log(`[chrome] kind=${chrome.kind} api=${chrome.api}`)
    const cdp = await openCanvasTab(chrome.api, sessionId)
    const domOpen = await sampleDom(cdp)
    out.domAtOpen = domOpen
    console.log(`[dom-open] checklist=${domOpen.checklistCount} frames=${domOpen.frameTotal} urls=${domOpen.fetchUrls.length}`)

    // ---- ⑤ 启动交付事务 ----
    const started = await internalJson('/api/agent/internal/delivery-execution/start', {
      sessionId,
      userId: cfg.sub,
      nodeId: anchorNodeId,
    })
    out.start = started.json?.data ?? started.json
    console.log(`[start] ${started.status} ${JSON.stringify(out.start).slice(0, 300)}`)
    if (started.json?.code !== 0 || !started.json?.data?.ok) {
      throw new Error('delivery-execution start failed: ' + started.text.slice(0, 300))
    }

    // ---- ⑥ 逐拍采样（服务端 + DOM + SSE 帧）----
    const timeline = []
    let sawNeedsRepair = false
    let sawAwaitingUser = false
    let handoff = null
    let domDuringNeedsRepair = null
    let domDuringAwaitingUser = null
    const deadline = Date.now() + cfg.pollLimitMs
    let ticks = 0

    while (Date.now() < deadline) {
      ticks++
      const server = await sampleServerExecution(sessionId, anchorNodeId)
      const dom = await sampleDom(cdp)
      const state = server.exec?.state ?? null
      timeline.push({
        t: Date.now(),
        state,
        steps: server.exec?.steps ?? null,
        checklist: dom.checklistCount,
        retryLabel: dom.hasRetryLabel,
        needsUserLabel: dom.hasNeedsUserLabel,
        frameTotal: dom.frameTotal,
      })

      if (state === 'needs_repair' && !sawNeedsRepair) {
        sawNeedsRepair = true
        domDuringNeedsRepair = dom
        console.log(`[state] needs_repair（前端词表 ⇒「重试中」） tick=${ticks} dom.checklist=${dom.checklistCount}`)
        await shot(cdp, 'needs-repair.png')
      }
      if (state === 'awaiting_user') {
        sawAwaitingUser = true
        handoff = server.exec?.handoff ?? null
        domDuringAwaitingUser = dom
        console.log(`[state] awaiting_user（前端词表 ⇒「需你处理」） tick=${ticks} dom.checklist=${dom.checklistCount}`)
        await shot(cdp, 'awaiting-user.png')
        break
      }
      await sleep(cfg.pollIntervalMs)
    }

    out.ticks = ticks
    out.stateTimeline = timeline
    out.sawNeedsRepair = sawNeedsRepair
    out.sawAwaitingUser = sawAwaitingUser
    out.handoff = handoff
    out.domDuringNeedsRepair = domDuringNeedsRepair
    out.domDuringAwaitingUser = domDuringAwaitingUser

    // ---- ⑦-0 交回后**不刷新**页面：验证 SSE 自动刷新是否把交回件刷进画布 ----
    //    （区分「自动可见」与「必须手动刷新才可见」——这是 A2-3 的核心口径）
    try {
      await sleep(10000)
      const domAuto = await sampleDom(cdp)
      out.domAfterHandoffAuto = domAuto
      console.log('[dom-auto] ' + JSON.stringify({
        banner: domAuto.handoffBannerPresent,
        badges: domAuto.repairBadgeCount,
        frames: domAuto.frames.slice(-10),
      }))
    } catch (e) {
      out.domAfterHandoffAuto = { error: String(e.message) }
      console.log('[dom-auto] 失败：' + e.message)
    }

    // ---- ⑦ 交回后再刷一次页面：看画布 SSOT 有了之后 UI 有没有提示 ----
    try {
      await cdp.send('Page.reload', { ignoreCache: true })
      await sleep(12000)
      const domAfterReload = await sampleDom(cdp)
      out.domAfterReload = domAfterReload
      console.log('[dom-reload] ' + JSON.stringify({
        checklist: domAfterReload.checklistCount,
        retryLabel: domAfterReload.hasRetryLabel,
        needsUserLabel: domAfterReload.hasNeedsUserLabel,
        frames: domAfterReload.frames.slice(-10),
      }))
      await shot(cdp, 'after-reload.png')
    } catch (e) {
      out.domAfterReload = { error: String(e && e.message ? e.message : e) }
      console.log('[dom-reload] 失败：' + e.message)
    }

    // ---- ⑧ A2-3 交互闭环（UI CDP 用户行为级）：点徽标 → 出卡片 → 点选项 → 事务重新武装 ----
    out.interaction = { steps: [] }
    try {
      // ⑧-1 点「需你处理」徽标（没有徽标则退化为点画布级提示条条目）
      const clickedRaw = await withTimeout(
        cdp.evalJs(`JSON.stringify((() => {
          const badge = document.querySelector('[data-testid="node-delivery-repair-badge"]');
          if (badge) { badge.click(); return { via: 'badge' } }
          const item = document.querySelector('[data-test="delivery-handoff-banner-item"]');
          if (item) { item.click(); return { via: 'banner-item' } }
          return { via: 'none' }
        })())`),
        20000,
        'clickBadge',
      )
      out.interaction.clicked = JSON.parse(clickedRaw)
      await sleep(2500)
      const domPanel = await sampleDom(cdp)
      out.interaction.afterBadgeClick = {
        panelPresent: domPanel.repairPanelPresent,
        optionKinds: domPanel.repairOptionKinds,
        optionLabels: domPanel.repairOptionLabels,
        reason: domPanel.repairReason,
        autoTried: domPanel.repairAutoTried,
      }
      await shot(cdp, 'repair-card.png')

      // ⑧-2 点第一个**可执行**选项 ⇒ 服务端应把事务重新武装（awaiting_user → running）
      const optionKind = (domPanel.repairOptionKinds || [])[0] ?? null
      if (optionKind) {
        await withTimeout(
          cdp.evalJs(`(() => {
            const el = document.querySelector('[data-test="delivery-repair-option-${optionKind}"]');
            if (!el) return 'no-button';
            el.click();
            return 'clicked';
          })()`),
          20000,
          'clickOption',
        )
        const states = []
        let rearmed = null
        for (let i = 0; i < 20; i++) {
          await sleep(1200)
          const s = await sampleServerExecution(sessionId, anchorNodeId)
          states.push(s.exec?.state ?? null)
          rearmed = s
          if (s.exec?.state === 'running') break
        }
        out.interaction.afterOptionClick = {
          optionKind,
          observedStates: states,
          finalState: rearmed?.exec?.state ?? null,
          steps: rearmed?.exec?.steps ?? null,
          handoffCleared: !rearmed?.exec?.handoff,
        }
        await shot(cdp, 'after-rearm.png')
      }
    } catch (e) {
      out.interaction.error = String(e && e.message ? e.message : e)
      console.log('[interaction] 失败：' + e.message)
    }

    // ---- ⑨ 结论 ----
    const finalServer = await sampleServerExecution(sessionId, anchorNodeId)
    out.finalServer = finalServer
    const dom = out.domDuringAwaitingUser ?? out.domDuringNeedsRepair ?? {}
    const frames = (out.domAfterReload?.frames ?? []).filter((f) => f !== 'heartbeat')
    const handoffOptions = Array.isArray(handoff?.repairOptions) ? handoff.repairOptions : []
    const handoffAutoTried = Array.isArray(handoff?.autoTried) ? handoff.autoTried : []

    out.verdict = {
      // ── 服务端通道（事实源）──
      stateMachineReachedNeedsRepair: sawNeedsRepair,
      stateMachineReachedAwaitingUser: sawAwaitingUser,
      finalState: finalServer.exec?.state ?? null,
      repairCountMarkers: (finalServer.exec?.steps ?? [])
        .map((s) => (s.detail ?? '').match(/repair#\d+/)?.[0] ?? null)
        .filter(Boolean),
      handoffPresent: !!handoff,
      handoffStepKey: handoff?.stepKey ?? null,
      handoffFailureReason: handoff?.failureReason ?? null,
      handoffOptionKinds: handoffOptions.map((o) => o.kind),
      handoffOptionCount: handoffOptions.length,
      handoffAutoTried: handoffAutoTried,
      // ── DOM 通道（用户可见性）──
      domChecklistCountDuringAwaitingUser: dom.checklistCount ?? 0,
      domHasRetryLabel: !!dom.hasRetryLabel,
      domHasNeedsUserLabel: !!dom.hasNeedsUserLabel,
      domHasAnyRepairHint: /重试中|需你处理|unknown_node|修复/.test(
        (out.domAfterReload?.bodyTextLen ?? 0) > 0 ? 'unknown' : '',
      ),
      // ── SSE 帧通道 ──
      nonHeartbeatFramesSeen: frames,
      // ── ⭐ A2-3：画布侧可见性 + 用户行为闭环 ──
      autoVisibleBanner: out.domAfterHandoffAuto?.handoffBannerPresent ?? false,
      autoVisibleBadges: out.domAfterHandoffAuto?.repairBadgeCount ?? 0,
      autoVisibleFrames: (out.domAfterHandoffAuto?.frames ?? []).filter((f) => f !== 'heartbeat'),
      afterReloadBanner: out.domAfterReload?.handoffBannerPresent ?? false,
      afterReloadBannerText: out.domAfterReload?.handoffBannerText ?? null,
      afterReloadBadges: out.domAfterReload?.repairBadgeCount ?? 0,
      clickedVia: out.interaction?.clicked?.via ?? null,
      cardPanelPresent: out.interaction?.afterBadgeClick?.panelPresent ?? false,
      cardOptionKinds: out.interaction?.afterBadgeClick?.optionKinds ?? [],
      cardOptionLabels: out.interaction?.afterBadgeClick?.optionLabels ?? [],
      cardReason: out.interaction?.afterBadgeClick?.reason ?? null,
      cardAutoTried: out.interaction?.afterBadgeClick?.autoTried ?? null,
      rearmFinalState: out.interaction?.afterOptionClick?.finalState ?? null,
      rearmObservedStates: out.interaction?.afterOptionClick?.observedStates ?? [],
      rearmHandoffCleared: out.interaction?.afterOptionClick?.handoffCleared ?? false,
      // ── 合成结论 ──
      userVisibleRepairState:
        !!(dom.hasRetryLabel || dom.hasNeedsUserLabel) ||
        ((out.domAfterReload?.checklistCount ?? 0) > 0),
      note:
        '服务端通道 = 画布 SSOT 的 deliveryExecution 事实；DOM 通道 = 任务清单卡片文本；' +
        'SSE 通道 = 浏览器真实收到的 /runs/events 帧类型（只读 tap）。',
    }
    // ⭐ 修正：DOM 通道的「有没有任何修复提示」要用真实文本判定（上面那个正则占位不可用）。
    out.verdict.domHasAnyRepairHint = false
    try {
      const text = await withTimeout(
        cdp.evalJs(`(() => {
          const t = (document.body && document.body.innerText) || '';
          return JSON.stringify({
            hasRetry: t.indexOf('重试中') >= 0,
            hasNeedsUser: t.indexOf('需你处理') >= 0,
            hasRepairWord: t.indexOf('修复') >= 0,
            hasUnknownNode: t.indexOf('unknown_node') >= 0,
          });
        })()`),
        20000,
        'finalBodyScan',
      )
      const scan = JSON.parse(text)
      out.verdict.domHasAnyRepairHint = scan.hasRetry || scan.hasNeedsUser || scan.hasRepairWord || scan.hasUnknownNode
      out.verdict.finalBodyScan = scan
    } catch (e) {
      out.verdict.finalBodyScan = { error: String(e.message) }
    }

    console.log('\n===== 结论 =====')
    console.log(JSON.stringify(out.verdict, null, 2))
    mkdirSync(cfg.shotDir, { recursive: true })
    writeFileSync(join(cfg.shotDir, 'report.json'), JSON.stringify(out, null, 2))
    console.log('report: ' + join(cfg.shotDir, 'report.json'))
  } finally {
    if (sessionId) {
      try {
        await apiJson(`/api/sessions/${sessionId}`, 'DELETE')
        console.log('[cleanup] session deleted')
      } catch (e) {
        console.log('[cleanup] session delete failed: ' + e.message)
      }
      try {
        execFileSync(
          'ssh',
          [
            '-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost,
            `POD=$(kubectl -n pi-lnk-runtime get pods -o jsonpath="{.items[0].metadata.name}"); ` +
            `kubectl -n pi-lnk-runtime exec $POD -- sh -c "rm -rf /data/sessions/${sessionId}-* || true"`,
          ],
          { stdio: 'ignore' },
        )
        console.log('[cleanup] runtime session dir removed')
      } catch (e) {
        console.log('[cleanup] runtime dir cleanup failed: ' + e.message)
      }
    }
    if (chrome?.child && chrome?.api) {
      try { await closeChrome(chrome.api, chrome.child) } catch { /* 已退出 */ }
    }
    if (chrome?.profile) {
      try { rmSync(chrome.profile, { recursive: true, force: true }) } catch { /* 已不存在 */ }
    }
    try { rmSync(cfg.tokenFile, { force: true }) } catch { /* 已不存在 */ }
  }
}

main().catch((e) => {
  console.error('PROBE FAILED: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
