#!/usr/bin/env node
/**
 * 生产「提议卡执行收据渲染」真机探针。
 *
 * ⭐ 为什么需要这个脚本（与 prod-skill-trigger-probe.mjs 的分工）：
 *   `prod-skill-trigger-probe.mjs` 回答的是「**模型会不会加载这个 skill**」（触发面/路由）。
 *   本脚本回答的是另一个命题：「**skill 产出的交付计划，在用户眼前的提议卡上有没有真的被渲染出来**」。
 *   两者不可互相替代 —— 上一轮 #1115 取证只走到 `propose_generation`，画面停在对话区上方，
 *   **提议卡主体（含执行收据区与分镜表）从未被看到过**。
 *
 * 本脚本做什么：
 *   ① 建隔离会话（POST /api/sessions）
 *   ② 走**真实 UI 路径**（生产对话页）发一条商业策划需求
 *   ③ 等服务端记录到 `propose_generation`（事实源 = runtime pod 的 events.jsonl）
 *   ④ **滚到对话区底部**，对提议卡做 DOM 断言：
 *      - `[data-test="proposal-card"]` 存在？其状态 class 是什么？
 *      - `[data-test="delivery-receipt"]` 存在？⇒ 收据区渲染（plan 合法且已落库的**唯一**可见证据）
 *      - `[data-test="beats-table"]` 存在？⇒ 分镜表表格形态（beats.length >= 2）
 *      - 收据里的条数/总时长/指纹 与 clip 列表项数是否自洽
 *   ⑤ **服务端数据通道**交叉校验：读会话 canvas，确认 `node.data.deliveryPlan` 落库、
 *      且 clip 数与 DOM 收据显示的条数一致（两通道互为独立证据）
 *   ⑥ 收尾清理：删会话 + 删 runtime session 目录 + 删 JWT 明文
 *
 * 🔴 判据纪律：DOM 通道与服务端数据通道**必须都给出结论**，任一缺失不得下"已渲染"的判断。
 *    收据区是 **fail-closed**（`deliveryPlanReceipt` 内部复用 `validateDeliveryPlan`）——
 *    收据区不存在 ⇒ 无法区分「plan 非法」与「提议卡未渲染」，此时只输出诊断，不下结论。
 *
 * 用法：
 *   LNKPI_BASE_URL=http://119.29.173.89:8888 \
 *   LNKPI_JWT_SUB=<userId> \
 *   node scripts/prod-delivery-receipt-probe.mjs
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
const RUN_ID = 'receipt-probe-' + Date.now()

const cfg = {
  base: (process.env.LNKPI_BASE_URL ?? '').replace(/\/$/, ''),
  sub: process.env.LNKPI_JWT_SUB ?? '',
  msg: process.env.LNKPI_TARGET_MESSAGE ?? '帮我做一条抖音带货视频，30 秒左右，卖一款不锈钢保温杯，要有分镜',
  cdpPort: Number(process.env.LNKPI_CDP_PORT ?? 9224),
  shotDir: process.env.LNKPI_SHOT_DIR ?? '/tmp/lnkpi-receipt-probe-shots',
  sshHost: process.env.LNKPI_SSH_HOST ?? 'deploy-cvm',
  // ⭐ mintJwt 会 ssh 进 api 容器取 JWT_SECRET ⇒ 缺 apiContainer 会变成 `docker exec undefined`。
  apiContainer: process.env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
  runtimeNs: process.env.LNKPI_RUNTIME_NS ?? 'pi-lnk-runtime',
  tokenFile: process.env.LNKPI_TOKEN_FILE ?? '/tmp/lnkpi-receipt-probe-token',
  // ⭐ 采样窗口要够长：Auto=manual 下要等 ask_user 回答后模型继续走完策划→propose
  //   （实测走完 23 个工具调用约需 7–8 分钟）。
  pollLimitMs: Number(process.env.LNKPI_POLL_LIMIT_MS ?? 900000),
  // ⭐ Auto 授权（用户偏好 `autoApproveGenerations`）会让 propose 之后**自动确认** ⇒
  //   提议卡瞬间折叠成 `proposal-folded` ⇒ **收据区（pending_confirm 才渲染）立刻消失**。
  //   要真机看到收据区，必须先把该账号切回 'manual'（探针跑完原样恢复）。
  disableAutoApprove: process.env.LNKPI_DISABLE_AUTO_APPROVE !== '0',
}

if (!cfg.base || !cfg.sub) {
  console.error('missing required env: LNKPI_BASE_URL / LNKPI_JWT_SUB')
  process.exit(2)
}

// ---------------------------------------------------------------- http ----
let cachedToken = ''
function token() {
  if (!cachedToken) cachedToken = mintJwt(cfg)
  return cachedToken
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

// ------------------------------------------------------------- chrome ----
async function launchChrome() {
  // Chrome 二进制解析、启动参数、优雅关闭**全部走 scripts/lib/chrome-lifecycle.mjs**
  // （顶层脚本不得硬编码真 Chrome 路径 —— 那是 CI 门禁 chrome-lifecycle 的红线）。
  const { binary, kind } = resolveChromeBinary({ env: process.env })
  const profile = `/tmp/lnkpi-receipt-probe-chrome-${Date.now()}`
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
  // ⭐ 但**不能无条件点 fab** —— 若侧栏本已展开，点 fab 会把它**反向折叠**
  //   （实测第三轮截图只剩画布、对话侧栏消失，提议卡被挤出视口）。
  //   判据用「可见的输入框」：可见 ⇒ 已展开（不点）；不可见 ⇒ 点 fab 后复查，仍不可见则再点一次。
  const expand = await cdp.evalJs(`(() => {
    const visibleTa = () => [...document.querySelectorAll('textarea.mention-input-field')]
      .some((ta) => { const r = ta.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (visibleTa()) return 'ALREADY_EXPANDED';
    const fab = document.querySelector('button.agent-fab');
    if (!fab || fab.getBoundingClientRect().width <= 0) return 'NO_FAB';
    fab.click();
    return 'CLICKED_FAB';
  })()`)
  await sleep(1500)
  if (expand === 'CLICKED_FAB') {
    const still = await cdp.evalJs(`(() => {
      const visibleTa = () => [...document.querySelectorAll('textarea.mention-input-field')]
        .some((ta) => { const r = ta.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      if (visibleTa()) return 'EXPANDED_OK';
      const fab = document.querySelector('button.agent-fab');
      if (fab && fab.getBoundingClientRect().width > 0) { fab.click(); return 'CLICKED_AGAIN'; }
      return 'STILL_HIDDEN';
    })()`)
    await sleep(1500)
    console.log('[sidepanel] ' + expand + ' -> ' + still)
  } else {
    console.log('[sidepanel] ' + expand)
  }
  return cdp
}

// ------------------------------------------------ auto-approve pref ----
/** 读用户偏好（autoApproveGenerations 是**用户级**设置，不随新建会话重置）。 */
async function readAutoApprove() {
  const res = await apiJson('/api/provider/bootstrap')
  const p = res.json?.data?.preferences
  return p?.autoApproveGenerations ?? null
}

async function writeAutoApprove(value) {
  const res = await apiJson('/api/provider/preferences', 'PUT', { autoApproveGenerations: value })
  return { status: res.status, text: res.text.slice(0, 200) }
}

// ------------------------------------------------- server-side truth ----
/** 从 runtime pod 的 events.jsonl 读服务端记录的工具调用序列（判据只认这个）。 */
function serverToolCalls(canvasSessionId) {
  const script = [
    `POD=$(kubectl -n ${cfg.runtimeNs} get pods -o jsonpath="{.items[0].metadata.name}")`,
    `kubectl -n ${cfg.runtimeNs} exec $POD -- sh -c "cat /data/sessions/${canvasSessionId}-*/events.jsonl 2>/dev/null || true"`,
  ].join('\n')
  const out = execFileSync('ssh', ['-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost, script], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const names = []
  for (const line of out.split('\n')) {
    if (!line.includes('tool_execution_start')) continue
    const m = line.match(/"toolName":"([a-z_0-9]+)"/)
    if (m) names.push(m[1])
  }
  return names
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
  return { ok: sent === 'CLICKED', typed, sent }
}

async function shot(cdp, name) {
  try {
    mkdirSync(cfg.shotDir, { recursive: true })
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(cfg.shotDir, name), Buffer.from(data, 'base64'))
  } catch { /* 截图失败不阻断探针 */ }
}

/** 滚到对话区底部 —— 提议卡在对话流末尾，不滚到底 DOM 里可能还没渲染。 */
async function scrollToBottom(cdp) {
  return cdp.evalJs(`(() => {
    const cands = [...document.querySelectorAll('*')].filter((el) => {
      if (el.scrollHeight <= el.clientHeight + 40) return false;
      const s = getComputedStyle(el);
      return /auto|scroll/.test(s.overflowY) && el.getBoundingClientRect().height > 120;
    });
    let n = 0;
    for (const el of cands) { el.scrollTop = el.scrollHeight; n++; }
    return 'SCROLLED:' + n;
  })()`)
}

/**
 * 回答 ask_user 的待答问题。
 *
 * ⭐ 为什么必须有它：Auto 授权关掉后，runtime 的 `registry.waitForUser` 会**真的阻塞**等用户回答；
 *   没人回答 ⇒ 模型卡在 ask_user 这一步（实测第二轮只走到第 5 个工具调用就停住，never propose）。
 *   而 AskUserCard 的单题单选路径里，`pick()` 直接 `emit('submit')` ⇒ **点第一个选项即提交**，
 *   不需要再点"提交"按钮。
 */
async function answerPendingQuestion(cdp) {
  const raw = await cdp.evalJs(`(() => {
    const chips = [...document.querySelectorAll('button.ask-chip')]
      .filter((b) => {
        if (b.classList.contains('ask-chip-custom')) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const t = (b.textContent || '').trim();
        return t.length > 0 && t !== '其他…' && t !== '其他';
      });
    if (!chips.length) return 'NO_PENDING_QUESTION';
    const label = (chips[0].textContent || '').replace(/\\s+/g, ' ').trim();
    chips[0].click();
    return 'ANSWERED:' + label;
  })()`)
  return String(raw)
}

/** 提议卡 DOM 断言 —— 返回结构化结论（不依赖截图肉眼判定）。 */
async function inspectProposalCard(cdp) {
  const raw = await cdp.evalJs(`(() => {
    const cards = [...document.querySelectorAll('[data-test="proposal-card"]')];
    const card = cards[cards.length - 1];
    const folded = document.querySelectorAll('[data-test="proposal-folded"]');
    // ⭐ 收据区只在提议卡的 pending_confirm 完整形态下渲染（confirmed + 有 artifact ⇒ 折叠成
    //   proposal-folded 单行，收据区在 v-else 分支里消失）。两个形态都要报出来。
    if (!card) {
      return JSON.stringify({
        found: false,
        foldedCount: folded.length,
        allDataTests: [...new Set([...document.querySelectorAll('[data-test]')].map(e => e.getAttribute('data-test')))].slice(0, 60),
      });
    }
    const receipt = card.querySelector('[data-test="delivery-receipt"]');
    const beatsTable = card.querySelector('[data-test="beats-table"]');
    const beatsPara = [...card.querySelectorAll('.rc-clip')].map(e => e.textContent.replace(/\\s+/g,' ').trim());
    const stateClass = (card.className.match(/state-[a-z_]+/) || [''])[0];
    const chips = receipt ? [...receipt.querySelectorAll('.chip, .rc-label, .rc-digest')].map(e => e.textContent.trim()).filter(Boolean) : [];
    const clips = receipt ? [...receipt.querySelectorAll('.rc-clip')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()) : [];
    const actionLabels = [...card.querySelectorAll('button')].map(b => b.textContent.replace(/\\s+/g,' ').trim()).filter(Boolean);
    return JSON.stringify({
      found: true,
      cardCount: cards.length,
      foldedCount: folded.length,
      stateClass,
      receiptFound: !!receipt,
      receiptText: receipt ? receipt.textContent.replace(/\\s+/g, ' ').trim().slice(0, 800) : null,
      receiptChips: chips,
      beatsTableFound: !!beatsTable,
      beatsTableText: beatsTable ? beatsTable.textContent.replace(/\\s+/g, ' ').trim().slice(0, 800) : null,
      clipLines: clips,
      clipCount: clips.length,
      actionLabels,
      visible: card.getBoundingClientRect().height > 0,
    });
  })()`)
  try {
    return JSON.parse(raw)
  } catch {
    return { found: false, parseError: String(raw).slice(0, 400) }
  }
}

/** 服务端数据通道：读会话 canvas，确认 deliveryPlan 落库与 clip 数。 */
async function inspectServerPlan(sessionId) {
  // ⭐ findOne 返回全量 canvasData（列表接口才瘦身）；canvasData 里是 { nodes: [...] }。
  const res = await apiJson(`/api/sessions/${sessionId}`)
  const data = res.json?.data
  const canvas = data?.canvasData
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : []
  let plan = null
  let nodeTitle = null
  for (const n of nodes) {
    const p = n?.data?.deliveryPlan
    if (p && !plan) { plan = p; nodeTitle = n?.data?.title ?? n?.title ?? null }
  }
  return {
    endpoint: `/api/sessions/${sessionId}`,
    status: res.status,
    nodeCount: nodes.length,
    planFound: !!plan,
    nodeTitle,
    clipCount: Array.isArray(plan?.clips) ? plan.clips.length : null,
    beatsShape: Array.isArray(plan?.clips)
      ? plan.clips.map((c) => (Array.isArray(c?.beats) ? c.beats.map((b) => typeof b).join(',') : 'NO_BEATS'))
      : null,
    kind: plan?.kind ?? null,
    confirmKind: plan?.confirmKind ?? null,
  }
}

// --------------------------------------------------------------- main ----
async function main() {
  let canvasSessionId = null
  let chrome = null
  let originalAutoApprove = null
  let out = { runId: RUN_ID, startedAt: new Date().toISOString() }
  try {
    // ---- 关掉 Auto 授权（否则收据区窗口为零）----
    if (cfg.disableAutoApprove) {
      originalAutoApprove = await readAutoApprove()
      out.originalAutoApprove = originalAutoApprove
      console.log(`[pref] autoApproveGenerations=${originalAutoApprove}`)
      if (originalAutoApprove === 'auto') {
        const w = await writeAutoApprove('manual')
        console.log(`[pref] switched to manual: ${w.status}`)
        out.autoApproveSwitched = w
      }
    }

    const created = await apiJson('/api/sessions', 'POST', { title: `${RUN_ID}-receipt` })
    canvasSessionId = created.json?.data?.id ?? created.json?.data?.sessionId
    if (!canvasSessionId) throw new Error('session create failed: ' + created.status + ' ' + created.text.slice(0, 200))
    console.log(`[session] created ${canvasSessionId}`)

    chrome = await launchChrome()
    console.log(`[chrome] kind=${chrome.kind} api=${chrome.api}`)
    const cdp = await openCanvasTab(chrome.api, canvasSessionId)

    const sent = await sendMessage(cdp, cfg.msg)
    console.log(`[send] ${JSON.stringify(sent)}`)
    out.sent = sent

    // ⭐⭐ 并行采样：DOM（提议卡 / 收据区）与服务端事件（工具序列）**同时**推进。
    //   收据区只在 pending_confirm 完整形态下渲染；一旦执行开始（artifact 出现）提议卡就折叠，
    //   收据区随之消失 ⇒ **必须边跑边抓**，不能等 propose 落库后才开始采样。
    let tools = []
    let dom = { found: false }
    let ticks = 0
    let answered = 0
    const deadline = Date.now() + cfg.pollLimitMs
    while (Date.now() < deadline) {
      ticks++
      // 服务端事实源每 2 轮采一次（ssh 往返较慢，别挤占 DOM 采样频率）
      if (ticks % 2 === 1) tools = serverToolCalls(canvasSessionId)
      await scrollToBottom(cdp)
      // ⭐ 先回答待答问题（Auto=manual 下 ask_user 会真的阻塞等待）
      const ans = await answerPendingQuestion(cdp)
      if (ans.startsWith('ANSWERED:')) {
        answered++
        console.log(`[ask] ${ans}（第 ${answered} 次回答）`)
        await sleep(2000)
      }
      await sleep(1200)
      dom = await inspectProposalCard(cdp)
      if (dom.found && dom.receiptFound) {
        console.log(`[dom] ✅ 收据区在场（tick=${ticks}）`)
        break
      }
      if (dom.found && dom.foldedCount > 0) {
        console.log(`[dom] ⚠️ 提议卡已折叠成 proposal-folded（tick=${ticks}）⇒ 收据区窗口已过`)
        break
      }
      await sleep(1200)
    }
    out.ticks = ticks
    out.answered = answered
    out.tools = tools
    out.proposeSeen = tools.includes('propose_generation')
    console.log(`[server] propose_generation=${out.proposeSeen} tools=${tools.length}`)

    await scrollToBottom(cdp)
    await sleep(1200)
    dom = await inspectProposalCard(cdp)
    out.dom = dom
    console.log('[dom] ' + JSON.stringify(dom, null, 1))

    await shot(cdp, 'proposal-card.png')

    // ⭐⭐ reload 对照实验（决定性）：
    //   同一会话、同一提议卡、同一服务端数据下，**唯一变量是「前端是否重新拉全量 canvasData」**。
    //   reload 前收据区缺席 + reload 后在场 ⇒ 证明「前端 store 缺 deliveryPlan」，
    //   而非「plan 非法 / 提议卡未渲染 / 组件不工作」。
    const beforeReload = { receiptFound: !!dom.found && !!dom.receiptFound, clipCount: dom.clipCount ?? 0, state: dom.stateClass ?? null }
    console.log('[reload] 采样前：' + JSON.stringify(beforeReload))
    let reloadState = 'SKIPPED'
    try {
      await cdp.send('Page.reload', { ignoreCache: true })
      await sleep(14000)
      await scrollToBottom(cdp)
      await sleep(2000)
      const after = await inspectProposalCard(cdp)
      out.domAfterReload = after
      reloadState = after.receiptFound ? 'RECEIPT_PRESENT_AFTER_RELOAD' : 'STILL_ABSENT_AFTER_RELOAD'
      console.log('[reload] 采样后：' + JSON.stringify({
        receiptFound: !!after.receiptFound,
        clipCount: after.clipCount ?? 0,
        state: after.stateClass ?? null,
        beatsTableFound: !!after.beatsTableFound,
        chips: after.receiptChips ?? [],
      }))
      await shot(cdp, 'proposal-card-after-reload.png')
    } catch (e) {
      out.domAfterReload = { error: String(e && e.message ? e.message : e) }
      reloadState = 'ERROR'
      console.log('[reload] 失败：' + e.message)
    }
    out.reloadCompare = { before: beforeReload, after: out.domAfterReload ?? null, reloadState }

    const server = await inspectServerPlan(canvasSessionId)
    out.server = server
    console.log('[server-plan] ' + JSON.stringify(server, null, 1))

    // ---- 结论（两通道都必须有结论才下判断）----
    const receiptRendered = !!dom.found && !!dom.receiptFound
    const planStored = !!server.planFound
    const beatsAreStrings = Array.isArray(server.beatsShape) && server.beatsShape.length > 0 && server.beatsShape.every((s) => /^string(,string)*$/.test(s))
    const clipCountMatch = receiptRendered && planStored && dom.clipCount === server.clipCount
    out.verdict = {
      proposalCardFound: !!dom.found,
      proposalFoldedCount: dom.foldedCount ?? 0,
      receiptRendered,
      planStored,
      beatsAreStrings,
      clipCountMatch,
      beatsTableRendered: !!dom.beatsTableFound,
      // ⭐ reload 对照：唯一变量 = 前端是否重拉全量 canvasData。
      //   before=false && after=true ⇒ 「前端 store 缺 deliveryPlan」坐实（产品缺陷）。
      reloadState: out.reloadCompare?.reloadState ?? null,
      receiptAfterReload: !!(out.domAfterReload && out.domAfterReload.receiptFound),
      beatsTableAfterReload: !!(out.domAfterReload && out.domAfterReload.beatsTableFound),
      // ⭐ 只有 DOM 通道 + 服务端通道同时成立，才算「渲染层已验证」。
      verified: receiptRendered && planStored && beatsAreStrings,
      note: 'verified = 收据区渲染(DOM) 且 plan 已落库(服务端) 且 beats 全为字符串数组',
    }
    console.log('\n===== 结论 =====')
    console.log(JSON.stringify(out.verdict, null, 2))

    writeFileSync(join(cfg.shotDir, 'report.json'), JSON.stringify(out, null, 2))
    console.log('report: ' + join(cfg.shotDir, 'report.json'))
  } finally {
    // ---- 恢复 Auto 偏好（探针不得留下用户偏好副作用）----
    if (originalAutoApprove === 'auto') {
      try {
        const r = await writeAutoApprove('auto')
        console.log(`[cleanup] autoApproveGenerations restored to auto: ${r.status}`)
      } catch (e) { console.log('[cleanup] restore auto-approve FAILED: ' + e.message) }
    }
    if (canvasSessionId) {
      try {
        await apiJson(`/api/sessions/${canvasSessionId}`, 'DELETE')
        console.log('[cleanup] session deleted')
      } catch (e) { console.log('[cleanup] session delete failed: ' + e.message) }
      try {
        execFileSync('ssh', [
          '-o', 'ConnectTimeout=15', '-o', 'BatchMode=yes', cfg.sshHost,
          `POD=$(kubectl -n ${cfg.runtimeNs} get pods -o jsonpath="{.items[0].metadata.name}"); ` +
          `kubectl -n ${cfg.runtimeNs} exec $POD -- sh -c "rm -rf /data/sessions/${canvasSessionId}-* || true"`,
        ], { stdio: 'ignore' })
        console.log('[cleanup] runtime session dir removed')
      } catch (e) { console.log('[cleanup] runtime dir cleanup failed: ' + e.message) }
    }
    if (chrome?.child && chrome?.api) { try { await closeChrome(chrome.api, chrome.child) } catch { /* 已退出 */ } }
    if (chrome?.profile) { try { rmSync(chrome.profile, { recursive: true, force: true }) } catch { /* 已不存在 */ } }
    try { rmSync(cfg.tokenFile, { force: true }) } catch { /* 已不存在 */ }
  }
}

main().catch((e) => {
  console.error('PROBE FAILED: ' + (e && e.stack ? e.stack : e))
  process.exit(1)
})
