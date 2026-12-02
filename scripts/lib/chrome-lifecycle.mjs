/**
 * Chrome 生命周期单一出处（CDP 取证脚本共用）。
 *
 * 背景：2026-11~12 本机反复出现 /private/var/folders/.../X/com.google.Chrome.code_sign_clone
 * 暴涨至 10~35G。根因是取证脚本用不存在的 HTTP 端点 `/json/close-browser` 关浏览器，
 * 且 detached+unref 让 headless Chrome 成为无主孤儿；Chromium 的 code_sign_clone
 * 清理 helper 只在优雅退出时运行，孤儿实例因此永久泄漏 clone。
 *
 * 本模块提供三件事：
 *   1. resolveChromeBinary —— 浏览器二进制解析（优先 Chrome for Testing）
 *   2. buildChromeArgs    —— 启动参数统一带 --disable-features=MacAppCodeSignClone
 *   3. closeChromeGracefully —— Browser.close (WebSocket) + 等待退出，超时才升级信号
 *
 * 纪律：不要在本文件之外的顶层 scripts/*.mjs 硬编码真 Chrome 路径或自造关闭逻辑。
 */

import { existsSync as fsExists } from 'node:fs'

export const REGULAR_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const CFT_PATH = '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 解析安全的 Chrome 二进制。
 * 优先级：显式 env > Chrome for Testing > 真 Chrome（告警 + 强制 feature flag）。
 * 真 Chrome 若显式指定必须开 LNKPI_ALLOW_REGULAR_CHROME=1（fail-closed）。
 */
export function resolveChromeBinary({
  env = process.env,
  platform = process.platform,
  exists = fsExists,
  warn = console.warn,
} = {}) {
  const explicit = env.LNKPI_CHROME_BIN
  if (explicit) {
    if (!exists(explicit)) throw new Error('LNKPI_CHROME_BIN does not exist: ' + explicit)
    if (explicit === REGULAR_CHROME_PATH && env.LNKPI_ALLOW_REGULAR_CHROME !== '1') {
      throw new Error(
        'LNKPI_CHROME_BIN points to regular Chrome; set LNKPI_ALLOW_REGULAR_CHROME=1 ' +
        'to acknowledge code_sign_clone risk (prefer Chrome for Testing)',
      )
    }
    return { binary: explicit, kind: explicit === REGULAR_CHROME_PATH ? 'regular' : 'explicit' }
  }
  if (platform === 'darwin' && exists(CFT_PATH)) return { binary: CFT_PATH, kind: 'cft' }
  if (platform === 'darwin' && exists(REGULAR_CHROME_PATH)) {
    warn('[chrome-lifecycle] Chrome for Testing not found; falling back to regular Chrome. ' +
      'Install Chrome for Testing to eliminate code_sign_clone accumulation.')
    return { binary: REGULAR_CHROME_PATH, kind: 'regular' }
  }
  throw new Error('no Chrome binary found: install Chrome for Testing or set LNKPI_CHROME_BIN')
}

/** 启动参数：从源头关掉 code_sign_clone 机制。 */
/** CDP 端点就绪：本机实测 headless Chrome 冷启动可 >15s，轮询窗口需留足。 */
export async function waitForCdp({ port, timeoutMs = 60000, fetchJson, sleepFn = sleep }) {
  const api = `http://127.0.0.1:${port}`
  const deadline = Date.now() + timeoutMs
  const getJson = fetchJson ?? (async (url) => (await fetch(url)).json())
  while (Date.now() < deadline) {
    try { await getJson(api + '/json/version'); return api } catch { await sleepFn(500) }
  }
  throw new Error('headless chrome did not come up on ' + api)
}

export function buildChromeArgs({ port, profileDir, width = 1440, height = 900, extraArgs = [] }) {
  return [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-features=MacAppCodeSignClone',
    `--window-size=${width},${height}`,
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    ...extraArgs,
    'about:blank',
  ]
}

/**
 * 优雅关闭 Chrome。
 * 关键：Browser.close 是 WebSocket CDP 命令，不是 HTTP /json/close-browser。
 * 关闭成功后等待进程自然退出，绝不追加 SIGTERM/SIGKILL（社区实测会制造 clone 泄漏）。
 * 仅在超时后才逐级升级。
 */
export async function closeChromeGracefully({
  child,
  port,
  fetchJson = async (url) => (await fetch(url)).json(),
  WebSocketCtor = globalThis.WebSocket,
  waitMs = 5000,
  sleepFn = sleep,
} = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return { method: 'already-exited', exited: true }
  }
  const api = `http://127.0.0.1:${port}`
  let sent = false
  try {
    const version = await fetchJson(api + '/json/version')
    const wsUrl = version?.webSocketDebuggerUrl
    if (wsUrl && WebSocketCtor) {
      const ws = new WebSocketCtor(wsUrl)
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }))
      sent = true
      try { ws.close() } catch {}
    }
  } catch {}

  if (await waitForExit(child, waitMs, sleepFn)) {
    return { method: sent ? 'browser.close' : 'exited', exited: true }
  }

  child.kill('SIGTERM')
  if (await waitForExit(child, waitMs, sleepFn)) {
    return { method: 'escalated', exited: true, killed: ['SIGTERM'] }
  }
  child.kill('SIGKILL')
  return { method: 'escalated', exited: false, killed: ['SIGTERM', 'SIGKILL'] }
}

async function waitForExit(child, timeoutMs, sleepFn) {
  const deadline = Date.now() + timeoutMs
  while (child.exitCode === null && child.signalCode === null) {
    if (Date.now() >= deadline) return false
    await sleepFn(Math.min(50, timeoutMs))
  }
  return true
}
