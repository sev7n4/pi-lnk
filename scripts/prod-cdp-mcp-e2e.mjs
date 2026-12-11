#!/usr/bin/env node
/**
 * MCP 连接器端到端 CDP 探针（PC / 移动端各一轮，用户视角 UI 操作）。
 *
 * 复用 prod-cdp-smoke.mjs 的 Cdp / mintJwt / dedupeTabs（基建单一出处）。
 * 纪律沿用 2026-11-09 冒烟 runbook：browser 级视口修正（禁 session-scoped）、
 * 同 URL tab 清理唯一、判据只认 DOM + 服务端事实、截图落盘。
 *
 * 流程（每轮）：
 *   ① 建隔离会话（POST /api/sessions）
 *   ② UI 打开连接器面板 → filesystem-demo 启用（grant）→ 状态回流 ready/toolCount
 *   ③ 真实回合：发消息 → 模型 tool_search 命中 mcp__filesystem-demo__*
 *      → 调用 mcp__filesystem-demo__list_directory → 确认卡（approval=prompt）
 *      → UI 点「确认执行（推荐）」→ 提交 → 工具执行 → 终态回复
 *   ④ 服务端 connector_audits 取证（allowed + succeeded）
 *   ⑤ UI 停用（revoke）→ 状态回流 available
 *   ⑥ UI/UX 判据：墨流令牌（--lnk-* 取色非透明/非裸白）、可点目标尺寸、行内错误位、
 *      截图 6 张/轮
 *
 * 环境变量（无字面量纪律同冒烟 runbook）：
 *   LNKPI_BASE_URL / LNKPI_JWT_SUB / LNKPI_MODE=pc|mobile 必填
 *   LNKPI_SESSION_ID / LNKPI_CDP_PORT / LNKPI_SHOT_DIR / LNKPI_POLL_LIMIT_MS 可选
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Cdp, mintJwt, dedupeTabs } from './prod-cdp-smoke.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ok = (v) => (v ? 'PASS' : 'FAIL')
const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

// ---------------------------------------------------------------- config ----

function readConfig(env) {
  const required = ['LNKPI_BASE_URL', 'LNKPI_JWT_SUB', 'LNKPI_MODE']
  const missing = required.filter((k) => !env[k])
  if (missing.length) throw new Error('missing required env: ' + missing.join(', '))
  const num = (k, d) => {
    const v = Number(env[k] ?? d)
    if (!Number.isFinite(v) || v <= 0) throw new Error('invalid numeric env: ' + k)
    return v
  }
  const mode = env.LNKPI_MODE === 'mobile' ? 'mobile' : 'pc'
  if (env.LNKPI_MODE !== 'mobile' && env.LNKPI_MODE !== 'pc') throw new Error('LNKPI_MODE must be pc|mobile')
  return {
    base: env.LNKPI_BASE_URL.replace(/\/$/, ''),
    sub: env.LNKPI_JWT_SUB,
    mode,
    sessionId: env.LNKPI_SESSION_ID ?? '',
    sshHost: env.LNKPI_SSH_HOST ?? 'deploy-cvm',
    apiContainer: env.LNKPI_API_CONTAINER ?? 'lnkpi-api',
    cdpPort: num('LNKPI_CDP_PORT', mode === 'mobile' ? 9224 : 9223),
    width: mode === 'mobile' ? 390 : num('LNKPI_VIEWPORT_WIDTH', 1440),
    height: mode === 'mobile' ? 844 : num('LNKPI_VIEWPORT_HEIGHT', 900),
    tokenFile: env.LNKPI_TOKEN_FILE ?? `/tmp/lnkpi-mcp-token-${mode}`,
    shotDir: env.LNKPI_SHOT_DIR ?? `/tmp/lnkpi-mcp-e2e/${mode}`,
    pollLimitMs: num('LNKPI_POLL_LIMIT_MS', 240000),
    probeText:
      env.LNKPI_PROBE_TEXT ??
      '请严格执行以下四步，不要发文字询问，直接按顺序做：1) 调用 tool_search 工具，关键词 filesystem，找出 mcp__filesystem-demo__ 开头的工具；2) 调用 mcp__filesystem-demo__list_allowed_directories 查询允许访问的目录范围（平台可能弹出确认卡，等待用户在卡片上批准即可，不要取消）；3) 用第 2 步返回的真实根路径调用 mcp__filesystem-demo__list_directory 列出该目录内容；4) 把第 2、3 步的工具返回写进最终回复。',
  }
}

async function apiJson(base, token, path, method = 'GET', body) {
  const r = await fetch(base + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: r.status, json, text }
}

// ---------------------------------------------------------------- chrome ----

async function launchChrome(cfg) {
  const api = `http://127.0.0.1:${cfg.cdpPort}`
  // 残留实例自清理：上一轮 FATAL 退出可能留下 Chrome 占端口（Browser.close 不达）。
  try {
    await fetch(api + '/json/close-browser', { method: 'PUT' })
    await sleep(1500)
  } catch {}
  const profile = `/tmp/lnkpi-mcp-chrome-${cfg.mode}-${Date.now()}`
  const child = spawn(CHROME_BIN, [
    '--headless=new', '--no-sandbox', '--disable-gpu',
    `--remote-debugging-port=${cfg.cdpPort}`,
    `--window-size=${cfg.width},${cfg.height}`,
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: 'ignore', detached: true })
  child.unref()
  for (let i = 0; i < 20; i++) {
    try { await (await fetch(api + '/json/version')).json(); return api } catch { await sleep(500) }
  }
  throw new Error('headless chrome did not come up on ' + api)
}

async function closeChrome(api) {
  try { await fetch(api + '/json/close-browser', { method: 'PUT' }) } catch {}
  await sleep(1000)
}

// ------------------------------------------------------------- preflight ----

async function preflight(cfg, token, api) {
  const checks = []
  const add = (id, status, detail) => checks.push({ id, status, detail })

  // P2：同 URL tab 清理唯一
  let list = await (await fetch(api + '/json/list')).json()
  const { keep, close } = dedupeTabs(list, cfg.sessionId)
  for (const id of close) await fetch(api + '/json/close/' + id)
  const tab = keep ?? (await (await fetch(api + '/json/new?about:blank', { method: 'PUT' })).json())

  // P1：browser 级窗口修正 + 新 session 复核
  const w1 = new Cdp(tab.webSocketDebuggerUrl)
  await w1.open()
  const info = await w1.send('Browser.getWindowForTarget', {})
  await w1.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { width: cfg.width, height: cfg.height } })
  w1.close()
  await sleep(1500)
  const w2 = new Cdp(tab.webSocketDebuggerUrl)
  await w2.open()
  const vp = JSON.parse(await w2.evalJs('JSON.stringify({w:innerWidth,h:innerHeight})'))
  w2.close()
  const pcOk = cfg.mode === 'pc' ? vp.w >= 767 : vp.w < 767
  add('P1_viewport', ok(pcOk), `innerWidth=${vp.w} mode=${cfg.mode}`)

  // P3：注入 token + 导航 + 布局断言
  const cdp = new Cdp(tab.webSocketDebuggerUrl)
  await cdp.open()
  for (const m of ['Page.enable', 'Runtime.enable', 'Log.enable', 'Network.enable']) await cdp.send(m)
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try { localStorage.setItem('token', ${JSON.stringify(token)}); } catch (e) {}`,
  })
  await cdp.send('Page.navigate', { url: `${cfg.base}/workflow/${cfg.sessionId}` })
  for (let i = 0; i < 40 && !cdp.seen('Page.loadEventFired'); i++) await sleep(500)
  await sleep(7000)
  const layout = JSON.parse(await cdp.evalJs(`JSON.stringify((() => {
    const vis = (el) => { const r = el?.getBoundingClientRect?.(); return !!el && r.width > 0 && r.height > 0 };
    return {
      href: location.href,
      innerWidth: innerWidth,
      pcRail: vis(document.querySelector('aside.agent-side-rail')),
      fab: !!document.querySelector('button.agent-fab'),
      mobileTabBar: vis(document.querySelector('nav.mobile-tab-bar')),
      tokenStored: !!localStorage.getItem('token'),
      loginText: /登录|验证码/i.test((document.body.innerText || '').slice(0, 600)),
    };
  })())`))
  add('P3_token', ok(layout.tokenStored && !layout.loginText), `token=${layout.tokenStored} loginText=${layout.loginText}`)
  if (cfg.mode === 'pc') {
    if (layout.fab) {
      await cdp.evalJs(`document.querySelector('button.agent-fab').click()`)
      await sleep(2500)
    }
    const rail = JSON.parse(await cdp.evalJs(`JSON.stringify((() => {
      const r = document.querySelector('aside.agent-side-rail')?.getBoundingClientRect?.();
      return { w: r ? Math.round(r.width) : 0 };
    })())`))
    add('P3_pc_layout', ok(rail.w > 100), 'railWidth=' + rail.w)
  } else {
    add('P3_mobile_layout', ok(layout.mobileTabBar && !layout.pcRail), `tabBar=${layout.mobileTabBar} pcRail=${layout.pcRail}`)
  }
  add('P2_tabs_unique', 'PASS', 'deduped=' + close.length)
  return { cdp, checks }
}

// ------------------------------------------------------------- ui helpers ----

async function shot(cdp, cfg, name) {
  try {
    const s = await cdp.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(cfg.shotDir, name), Buffer.from(s.data, 'base64'))
    return name
  } catch (e) { return 'SHOT_FAIL:' + e.message }
}

async function waitFor(cdp, expr, limitMs, intervalMs = 1500) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < limitMs) {
    last = await cdp.evalJs(expr)
    if (last && last !== 'false' && last !== 'null' && last !== '{}' && last !== '[]') return last
    await sleep(intervalMs)
  }
  return last
}

// 打开连接器面板（PC：rail 内 ＋ 菜单；mobile：发现页入口），返回打开后快照。
async function openConnectorSheet(cdp, cfg) {
  if (cfg.mode === 'pc') {
    const clicked = await cdp.evalJs(`(() => {
      const b = [...document.querySelectorAll('button.agent-hit-expand')]
        .find((x) => x.getAttribute('aria-label') === '更多' && x.getBoundingClientRect().width > 0);
      if (!b) return 'NO_EXPAND_BTN';
      b.click(); return 'CLICKED';
    })()`)
    if (clicked !== 'CLICKED') return { fail: clicked }
    await sleep(1200)
    const entry = await cdp.evalJs(`(() => {
      const all = [...document.querySelectorAll('[data-testid="open-connector-sheet"]')];
      const els = all.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 });
      if (!els.length) {
        return JSON.stringify({
          fail: 'NO_ENTRY',
          diag: {
            total: all.length,
            expandBtns: [...document.querySelectorAll('button.agent-hit-expand')].map((b) => ({
              visible: b.getBoundingClientRect().width > 0, disabled: b.disabled, cls: b.getAttribute('class').slice(0, 60),
            })),
            popoverOpen: !!document.querySelector('.attach-menu-backdrop, .is-open'),
            testids: [...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')).filter((t) => /connector|skill|attach|menu/i.test(t)).slice(0, 15),
          },
        });
      }
      els[0].click(); return 'CLICKED';
    })()`)
    if (entry !== 'CLICKED') return { fail: entry }
  } else {
    const tab = await cdp.evalJs(`(() => {
      const items = [...document.querySelectorAll('nav.mobile-tab-bar .tab-item')]
        .filter((el) => /发现/.test(el.innerText || ''));
      if (!items.length) return 'NO_DISCOVER_TAB';
      items[0].click(); return 'CLICKED';
    })()`)
    if (tab !== 'CLICKED') return { fail: tab }
    await sleep(1500)
    const entry = await cdp.evalJs(`(() => {
      const els = [...document.querySelectorAll('[data-testid="soon-connectors"]')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 });
      if (!els.length) return 'NO_CONNECTOR_ENTRY';
      els[0].click(); return 'CLICKED';
    })()`)
    if (entry !== 'CLICKED') return { fail: entry }
  }
  const state = await waitFor(cdp, `(() => {
    const sheet = document.querySelector('[data-testid="connector-sheet"]');
    if (!sheet) return 'false';
    const r = sheet.getBoundingClientRect();
    return JSON.stringify({ visible: r.width > 0 && r.height > 0, w: Math.round(r.width), h: Math.round(r.height) });
  })()`, 10000)
  return JSON.parse(state)
}

async function sheetSnapshot(cdp) {
  return JSON.parse(await cdp.evalJs(`JSON.stringify((() => {
    const sheet = document.querySelector('[data-testid="connector-sheet"]');
    if (!sheet) return { present: false };
    const rows = [...sheet.querySelectorAll('.connector-row')].map((row) => ({
      label: row.querySelector('.row-label')?.innerText ?? '',
      desc: (row.querySelector('.row-desc')?.innerText ?? '').slice(0, 40),
      action: row.querySelector('.row-action')?.innerText ?? '',
      actionTestId: row.querySelector('[data-testid^="grant-"],[data-testid^="revoke-"]')?.getAttribute('data-testid') ?? '',
      actionRect: (() => { const r = row.querySelector('.row-action')?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null })(),
      actionBg: row.querySelector('.row-action') ? getComputedStyle(row.querySelector('.row-action')).backgroundColor : '',
      actionColor: row.querySelector('.row-action') ? getComputedStyle(row.querySelector('.row-action')).color : '',
    }));
    const title = sheet.querySelector('.sheet-title');
    const vr = sheet.getBoundingClientRect();
    return {
      present: true,
      rect: { x: Math.round(vr.x), y: Math.round(vr.y), w: Math.round(vr.width), h: Math.round(vr.height) },
      inViewport: vr.x >= 0 && vr.y >= 0 && vr.right <= innerWidth + 1 && vr.bottom <= innerHeight + 40,
      title: title?.innerText ?? '',
      titleColor: title ? getComputedStyle(title).color : '',
      titleSize: title ? getComputedStyle(title).fontSize : '',
      rows,
      hasError: !!sheet.querySelector('[data-testid="connector-action-error"]'),
      hasEmpty: !!sheet.querySelector('.sheet-empty'),
      closeBtn: !!sheet.querySelector('[data-testid="close-connector-sheet"]'),
    };
  })())`))
}

// 真实回合：发消息 → 确认卡 → 批准 → 终态
async function runConversation(cdp, cfg, token) {
  const checks = []
  const add = (id, status, detail) => checks.push({ id, status, detail })
  const listMsgs = () => apiJson(cfg.base, token, `/api/agent/chat/user/messages?sessionId=${cfg.sessionId}&threadId=${cfg.sessionId}`)
  const asList = (r) => (Array.isArray(r.json?.data) ? r.json.data : Array.isArray(r.json) ? r.json : null)

  const before = asList(await listMsgs()) || []
  const beforeIds = new Set(before.map((x) => x.id))

  const typed = await (async () => {
    // 移动端 composer 默认收起为 bare-bar（peek 态）：textarea 0×0 隐藏、无可见发送键——
    // 必须先点开 bare-bar 展开 composer，才能输入与发送（2026-11-30 移动轮实证）。
    // 另：面板流程切到了「发现」tab——chat composer 只在「对话」tab 渲染，先切回。
    if (cfg.mode === 'mobile') {
      await cdp.evalJs(`(() => {
        const items = [...document.querySelectorAll('nav.mobile-tab-bar .tab-item')];
        const chat = items.find((x) => /对话/.test(x.innerText || ''));
        if (chat) { chat.click(); return 'CHAT_TAB'; }
        return 'NO_TAB_BAR';
      })()`)
      await sleep(1200)
      const expanded = await cdp.evalJs(`(() => {
        const bar = document.querySelector('[data-testid="composer-bare-bar"]');
        if (bar && bar.getBoundingClientRect().height > 0) { bar.click(); return 'EXPANDED'; }
        return 'ALREADY_OPEN';
      })()`)
      await sleep(1200)
      if (expanded !== 'EXPANDED' && expanded !== 'ALREADY_OPEN') return 'NO_COMPOSER_' + expanded
    }
    return await cdp.evalJs(`(() => {
    const ta = document.querySelector('textarea.mention-input-field');
    if (!ta) return 'NO_TEXTAREA';
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, ${JSON.stringify(cfg.probeText)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return 'TYPED';
  })()`)
  })()
  add('T1_typed', ok(typed === 'TYPED'), typed)
  if (typed !== 'TYPED') return checks
  const clickSend = `(() => {
    const b = [...document.querySelectorAll('.dock-generate-btn')].find((x) => {
      const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0;
    });
    if (b) b.click();
    return b ? 'CLICKED' : 'NO_SEND';
  })()`
  // 输入后先等 Vue 完成「input watch 展开 composer」再点击（移除该节奏曾致发送竞态失败）。
  await sleep(900)
  // 发送重试：以 composer 清空为准，最多 3 击（展开动画/渲染竞态偶发不受理）。
  let lastSend = ''
  let composerLen = -1
  for (let i = 0; i < 3; i++) {
    lastSend = await cdp.evalJs(clickSend)
    await sleep(1800)
    composerLen = JSON.parse(await cdp.evalJs(`JSON.stringify({
      v: (document.querySelector('textarea.mention-input-field')||{}).value || ''
    })`)).v.length
    if (composerLen === 0) break
    await sleep(800)
  }
  add('T2_composer_cleared', ok(composerLen === 0), `len=${composerLen} lastSend=${lastSend}`)

  // 等确认卡（approval=prompt ⇒ mcp 调用前必弹）
  const card = JSON.parse(await waitFor(cdp, `(() => {
    const chips = [...document.querySelectorAll('.ask-chip')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 });
    if (!chips.length) return 'false';
    return JSON.stringify({ count: chips.length, labels: chips.map((c) => (c.querySelector('.ask-chip-label')||{}).innerText || '') });
  })()`, 150000))
  const cardOk = typeof card === 'object' && card.count > 0
  add('T3_confirm_card', ok(cardOk), typeof card === 'object' ? JSON.stringify(card.labels) : String(card))
  if (!cardOk) return checks
  await shot(cdp, cfg, 'confirm-card.png')

  // 点「确认执行（推荐）」→ 提交
  // 注意：单题单选卡 pick 即自动提交（AskUserCard.pick 直 emit submit），.ask-nav-submit
  // 仅多题卡存在——提交成功的判据 = 提交按钮点中 或 卡离开 pending（消失/翻终态）。
  await cdp.evalJs(`(() => {
    const chip = [...document.querySelectorAll('.ask-chip')].find((c) => /确认执行/.test(c.innerText || ''));
    if (chip) chip.click();
    return chip ? 'PICKED' : 'NO_CHIP';
  })()`)
  const submittedRaw = await waitFor(cdp, `(() => {
    const b = document.querySelector('.ask-nav-submit');
    if (b) { b.click(); return JSON.stringify({ v: 'SUBMITTED' }); }
    return JSON.stringify({ v: document.querySelector('.ask-user-card') ? 'PENDING' : 'AUTO_SUBMITTED' });
  })()`, 12000)
  let submitted = 'NO_SUBMIT'
  try { submitted = JSON.parse(submittedRaw).v } catch {}
  add('T4_approved', ok(submitted === 'SUBMITTED' || submitted === 'AUTO_SUBMITTED'), submitted)

  // 等终态（新 assistant 消息）。轮询中顺带批准后续确认卡：多步工具链（先查允许目录
  // 再列目录）每步 prompt 决策各弹一张卡，探针必须逐张批准——否则 120s 超时 denied
  // （2026-11-30 PC 轮实证：list_allowed_directories 第二张卡无人批 ⇒ denied）。
  let finalNew = []
  const t0 = Date.now()
  while (Date.now() - t0 < cfg.pollLimitMs) {
    await sleep(4000)
    const approveNew = await cdp.evalJs(`(() => {
      const chip = [...document.querySelectorAll('.ask-chip')]
        .find((c) => /确认执行/.test(c.innerText || '') && c.getBoundingClientRect().width > 0);
      if (chip) { chip.click(); return 'APPROVED'; }
      return 'NONE';
    })()`)
    if (approveNew === 'APPROVED') await sleep(800)
    const cur = asList(await listMsgs()) || []
    finalNew = cur.filter((x) => !beforeIds.has(x.id))
    if (finalNew.some((x) => x.role === 'assistant' && String(x.content || '').trim().length > 0)) break
  }
  const finalAssistant = finalNew.find((x) => x.role === 'assistant')
  const content = String(finalAssistant?.content || '')
  add('T5_final_reply', ok(!!finalAssistant), finalAssistant ? `len=${content.length}` : 'timeout')
  add('T6_toolchain_evidence', ok(/mcp__filesystem-demo|list_directory|目录|文件/i.test(content)), content.slice(0, 120).replace(/\n/g, ' '))
  // DOM 里应能看到工具名（时间线/工具卡）
  const domTool = JSON.parse(await cdp.evalJs(`JSON.stringify({
    hit: /mcp__filesystem-demo/.test(document.body.innerText || '')
  })`))
  add('T7_dom_tool_name', ok(domTool.hit), 'mcp__filesystem-demo in DOM=' + domTool.hit)
  const errs = cdp.events.filter((e) => e.method === 'Runtime.exceptionThrown').length
  add('T8_no_pageerror', ok(errs === 0), 'exceptions=' + errs)
  return checks
}

// 服务端审计取证（SSH + 容器内 prisma）
async function auditEvidence(cfg) {
  try {
    const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', cfg.sshHost,
      `docker exec ${cfg.apiContainer} node -e "
const { PrismaClient } = require('@prisma/client');
const p = new PrismaClient();
p.connectorAudit.findMany({ where: { sessionId: '${cfg.sessionId}' }, orderBy: { createdAt: 'desc' }, take: 12 })
  .then((rows) => { console.log('AUDITS ' + JSON.stringify(rows.map((r) => ({ tool: r.tool, decision: r.decision, status: r.status })))); process.exit(0); })
  .catch((e) => { console.log('AUDITS_ERR ' + e.message.slice(0, 120)); process.exit(0); });
" 2>&1 | grep -E '^AUDITS' || echo 'AUDITS [](no rows)'`], { encoding: 'utf8', timeout: 60000 })
    return String(out).trim()
  } catch (e) {
    return 'AUDITS_ERR ' + String(e.message).slice(0, 160)
  }
}

// ------------------------------------------------------------------ run ----

async function runMode(cfg) {
  mkdirSync(cfg.shotDir, { recursive: true })
  const token = mintJwt(cfg)

  // ① 隔离会话
  if (!cfg.sessionId) {
    const r = await apiJson(cfg.base, token, '/api/sessions', 'POST', { title: `mcp-e2e-${cfg.mode}-${Date.now()}` })
    const data = r.json?.data
    cfg.sessionId = data?.id ?? data?.sessionId
    if (!cfg.sessionId) throw new Error('session create failed: ' + r.status + ' ' + r.text.slice(0, 200))
    console.log(`[session] created ${cfg.sessionId} (${r.status})`)
  }

  const api = await launchChrome(cfg)
  const checks = []
  const add = (id, status, detail) => checks.push({ id, status, detail })
  try {
    const pf = await preflight(cfg, token, api)
    checks.push(...pf.checks)
    const cdp = pf.cdp

    // ② 连接器面板 UI
    await shot(cdp, cfg, '01-page-loaded.png')
    const opened = await openConnectorSheet(cdp, cfg)
    if (opened.fail) { add('U1_sheet_open', 'FAIL', opened.fail); return { checks, cdp } }
    // 行渲染等待：store.load 是异步的，API 响应回来前 sheet 会先出 empty 态——
    // empty 是「加载中」的中间态而非终态，不能提前返回（修 U2/U3/U5/X1 加载态误判）。
    let snap1 = await sheetSnapshot(cdp)
    for (let i = 0; i < 20 && snap1.present && snap1.rows.length === 0 && !snap1.hasError; i++) {
      await sleep(500)
      snap1 = await sheetSnapshot(cdp)
    }
    const row = snap1.rows.find((r) => /filesystem/i.test(r.actionTestId) || /Filesystem/i.test(r.label))
    // 起点状态复位：上轮 FATAL 可能留下未 revoke 的 grant（行显示「停用」）——
    // 探针判据假设初始 available，先点 revoke 回到「启用」再走标准流程。
    if (row && row.action === '停用') {
      await cdp.evalJs(`document.querySelector('[data-testid="revoke-filesystem-demo"]')?.click()`)
      await waitFor(cdp, `(() => {
        const b = document.querySelector('[data-testid="grant-filesystem-demo"]');
        return b && /启用/.test(b.innerText) ? 'true' : 'false';
      })()`, 15000)
      snap1 = await sheetSnapshot(cdp)
    }
    const fsRow = snap1.rows.find((r) => /filesystem/i.test(r.actionTestId) || /Filesystem/i.test(r.label)) || row
    add('U1_sheet_open', ok(snap1.present && snap1.inViewport), `w=${snap1.rect.w} h=${snap1.rect.h} inVp=${snap1.inViewport} pos=${JSON.stringify(snap1.rect)}`)
    add('U2_row_content', ok(fsRow && /Filesystem/.test(fsRow.label) && fsRow.desc.length > 0), fsRow ? `label=${fsRow.label} desc=${fsRow.desc}` : 'no row')
    add('U3_grant_state', ok(fsRow?.actionTestId === 'grant-filesystem-demo' && fsRow?.action === '启用'), fsRow ? `action=${fsRow.action}` : 'no row')
    add('U4_sheet_close_btn', ok(snap1.closeBtn), 'closeBtn=' + snap1.closeBtn)
    add('U5_no_error_onload', ok(!snap1.hasError && !snap1.hasEmpty), `err=${snap1.hasError} empty=${snap1.hasEmpty}`)
    await shot(cdp, cfg, '02-connector-sheet-available.png')

    // ⑥a UX：令牌取色（启用按钮非透明、标题实色、尺寸可点）
    add('X1_token_accent_bg', ok(fsRow && fsRow.actionBg && !/rgba\(0, 0, 0, 0\)/.test(fsRow.actionBg) && !/rgb\(255, 255, 255\)/.test(fsRow.actionBg)), fsRow?.actionBg ?? '-')
    add('X2_title_solid_color', ok(snap1.titleColor && !/rgba/.test(snap1.titleColor)), snap1.titleColor)
    add('X3_title_font', ok(parseFloat(snap1.titleSize) >= 13), 'fontSize=' + snap1.titleSize)

    // 关闭 → 重开（状态持久）
    await cdp.evalJs(`document.querySelector('[data-testid="close-connector-sheet"]')?.click()`)
    await sleep(800)
    const closed = await sheetSnapshot(cdp)
    add('U6_close_works', ok(!closed.present), 'afterClose present=' + closed.present)
    const reopened = await openConnectorSheet(cdp, cfg)
    add('U7_reopen', ok(reopened.present === true || reopened.visible === true), JSON.stringify(reopened).slice(0, 80))

    // ③ grant
    const granted = await cdp.evalJs(`(() => {
      const b = document.querySelector('[data-testid="grant-filesystem-demo"]');
      if (!b) return 'NO_GRANT_BTN';
      b.click(); return 'CLICKED';
    })()`)
    add('G1_grant_click', ok(granted === 'CLICKED'), granted)
    const readyRow = JSON.parse(await waitFor(cdp, `(() => {
      const b = document.querySelector('[data-testid="revoke-filesystem-demo"]');
      if (!b) return 'false';
      const r = b.getBoundingClientRect();
      return JSON.stringify({ text: b.innerText, w: Math.round(r.width) });
    })()`, 15000))
    add('G2_status_ready_ui', ok(readyRow && typeof readyRow === 'object' && /停用/.test(readyRow.text)), JSON.stringify(readyRow))
    // 服务端回流（注意：用户态 GET /api/connectors 返回裸数组，非 nest 包络）
    const listR = await apiJson(cfg.base, token, '/api/connectors')
    const connectorList = Array.isArray(listR.json) ? listR.json : Array.isArray(listR.json?.data) ? listR.json.data : []
    const fsDemo = connectorList.find((x) => x.id === 'filesystem-demo')
    add('G3_status_ready_api', ok(fsDemo?.status === 'ready' && fsDemo?.toolCount > 0), JSON.stringify(fsDemo ?? listR.text.slice(0, 120)))
    await shot(cdp, cfg, '03-connector-sheet-ready.png')

    // ④ 真实回合（tool_search → 确认卡 → 批准 → 终态）
    const conv = await runConversation(cdp, cfg, token)
    checks.push(...conv)
    await shot(cdp, cfg, '04-final-reply.png')

    // ⑤ 审计取证（判据：有 approved+succeeded 的真实执行，且无 denied/timeout——
    // denied/timeout 意味着确认卡未出现或无人批准 = 批准链路断裂；approved+rejected
    // 是路径守卫的设计行为，不算失败）
    const audits = await auditEvidence(cfg)
    const auditsOk =
      /AUDITS /.test(audits) &&
      /"status":"succeeded"/.test(audits) &&
      /"decision":"approved"/.test(audits) &&
      !/"decision":"(denied|timeout)"/.test(audits)
    add('A1_audit_succeeded', ok(auditsOk), audits.replace('AUDITS ', '').slice(0, 200))

    // ⑦ revoke（UI 停用 → 回流 available）
    const reOpened = await openConnectorSheet(cdp, cfg)
    if (reOpened.present || reOpened.visible) {
      const revoked = await cdp.evalJs(`(() => {
        const b = document.querySelector('[data-testid="revoke-filesystem-demo"]');
        if (!b) return 'NO_REVOKE_BTN';
        b.click(); return 'CLICKED';
      })()`)
      const backRow = JSON.parse(await waitFor(cdp, `(() => {
        const b = document.querySelector('[data-testid="grant-filesystem-demo"]');
        if (!b) return 'false';
        return JSON.stringify({ text: b.innerText });
      })()`, 15000))
      add('R1_revoke_ui', ok(revoked === 'CLICKED' && backRow && typeof backRow === 'object' && /启用/.test(backRow.text)), `${revoked} ${JSON.stringify(backRow)}`)
      const listR2 = await apiJson(cfg.base, token, '/api/connectors')
      const connectorList2 = Array.isArray(listR2.json) ? listR2.json : Array.isArray(listR2.json?.data) ? listR2.json.data : []
      const fsDemo2 = connectorList2.find((x) => x.id === 'filesystem-demo')
      add('R2_status_available_api', ok(fsDemo2?.status === 'available'), JSON.stringify(fsDemo2 ?? listR2.text.slice(0, 100)))
    } else {
      add('R1_revoke_ui', 'FAIL', 'sheet reopen failed: ' + JSON.stringify(reOpened).slice(0, 80))
    }
  } finally {
    await closeChrome(api)
  }
  return { checks }
}

// --------------------------------------------------------------- summarize ----

function summarize(mode, checks) {
  const pass = checks.filter((c) => c.status === 'PASS').length
  const fail = checks.filter((c) => c.status === 'FAIL').length
  for (const c of checks) console.log(`  ${c.status.padEnd(4)}  ${c.id.padEnd(24)} ${c.detail}`)
  console.log(`VERDICT[${mode}] pass=${pass} fail=${fail} total=${checks.length}`)
  return fail > 0 ? 1 : 0
}

async function main() {
  const cfg = readConfig(process.env)
  const { checks } = await runMode(cfg)
  process.exit(summarize(cfg.mode, checks))
}

main().catch((e) => { console.error('FATAL ' + (e.stack || e.message)); process.exit(1) })
