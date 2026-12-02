import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  REGULAR_CHROME_PATH,
  resolveChromeBinary,
  buildChromeArgs,
  closeChromeGracefully,
  waitForCdp,
} from './chrome-lifecycle.mjs'

const SCRIPTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function topLevelScripts() {
  return readdirSync(SCRIPTS_DIR).filter((f) => f.endsWith('.mjs'))
}

function fakeChild() {
  const child = new EventEmitter()
  child.exitCode = null
  child.signalCode = null
  child.kill = (sig) => { child.kills.push(sig); return true }
  child.kills = []
  return child
}

test('resolveChromeBinary 优先选择 Chrome for Testing', () => {
  const r = resolveChromeBinary({
    env: {},
    platform: 'darwin',
    exists: (p) => p.includes('Chrome for Testing'),
    warn: () => {},
  })
  assert.equal(r.kind, 'cft')
  assert.ok(r.binary.includes('Chrome for Testing'))
})

test('resolveChromeBinary 未找到安全浏览器时回退真 Chrome 并发出警告', () => {
  const warnings = []
  const r = resolveChromeBinary({
    env: {},
    platform: 'darwin',
    exists: (p) => p === REGULAR_CHROME_PATH,
    warn: (m) => warnings.push(m),
  })
  assert.equal(r.kind, 'regular')
  assert.equal(r.binary, REGULAR_CHROME_PATH)
  assert.ok(warnings.length > 0)
})

test('resolveChromeBinary 显式指定真 Chrome 未开 opt-in 时 fail-closed', () => {
  assert.throws(
    () => resolveChromeBinary({
      env: { LNKPI_CHROME_BIN: REGULAR_CHROME_PATH },
      platform: 'darwin',
      exists: () => true,
      warn: () => {},
    }),
    /LNKPI_ALLOW_REGULAR_CHROME/,
  )
})

test('resolveChromeBinary 显式指定不存在的二进制时 fail-closed', () => {
  assert.throws(
    () => resolveChromeBinary({
      env: { LNKPI_CHROME_BIN: '/no/such/chrome' },
      platform: 'darwin',
      exists: () => false,
      warn: () => {},
    }),
    /LNKPI_CHROME_BIN/,
  )
})

test('buildChromeArgs 始终禁用 MacAppCodeSignClone 且保留 CDP 参数', () => {
  const args = buildChromeArgs({
    port: 9223,
    profileDir: '/tmp/lnkpi-profile',
    width: 1440,
    height: 900,
  })
  assert.ok(args.includes('--disable-features=MacAppCodeSignClone'))
  assert.ok(args.includes('--headless=new'))
  assert.ok(args.includes('--remote-debugging-port=9223'))
  assert.ok(args.includes('--user-data-dir=/tmp/lnkpi-profile'))
})

test('waitForCdp 在冷启动慢于 15s 时仍能等到端点就绪', async () => {
  let calls = 0
  const api = await waitForCdp({
    port: 9333,
    timeoutMs: 30000,
    fetchJson: async () => {
      calls++
      if (calls < 32) throw new Error('not ready')
      return { Browser: 'Chrome' }
    },
    sleepFn: async () => {},
  })
  assert.equal(api, 'http://127.0.0.1:9333')
  assert.equal(calls, 32)
})

test('waitForCdp 超时后抛出可诊断错误', async () => {
  await assert.rejects(
    waitForCdp({
      port: 9333,
      timeoutMs: 1,
      fetchJson: async () => { throw new Error('not ready') },
      sleepFn: async () => {},
    }),
    /headless chrome did not come up/,
  )
})

test('closeChromeGracefully 用 Browser.close 退出且成功后不补发信号', async () => {
  const sent = []
  class FakeWS {
    constructor(url) {
      this.url = url
      queueMicrotask(() => this.onopen?.())
    }
    send(payload) { sent.push(JSON.parse(payload)) }
    close() { this.onclose?.() }
  }
  const child = fakeChild()
  const result = await closeChromeGracefully({
    child,
    port: 9223,
    fetchJson: async () => ({ webSocketDebuggerUrl: 'ws://fake/browser' }),
    WebSocketCtor: FakeWS,
    waitMs: 50,
    sleepFn: async () => { child.exitCode = 0; child.emit('exit', 0, null) },
  })
  assert.equal(sent[0]?.method, 'Browser.close')
  assert.equal(result.method, 'browser.close')
  assert.equal(result.exited, true)
  assert.deepEqual(child.kills, [])
})

test('closeChromeGracefully 超时才逐级升级 SIGTERM 到 SIGKILL', async () => {
  class FakeWS {
    constructor() { queueMicrotask(() => this.onopen?.()) }
    send() {}
    close() {}
  }
  const child = fakeChild()
  const result = await closeChromeGracefully({
    child,
    port: 9223,
    fetchJson: async () => ({ webSocketDebuggerUrl: 'ws://fake/browser' }),
    WebSocketCtor: FakeWS,
    waitMs: 1,
    sleepFn: async () => {},
  })
  assert.deepEqual(child.kills, ['SIGTERM', 'SIGKILL'])
  assert.equal(result.method, 'escalated')
  assert.equal(result.exited, false)
})

test('closeChromeGracefully 已退出的子进程直接短路', async () => {
  let fetched = false
  const child = fakeChild()
  child.exitCode = 0
  const result = await closeChromeGracefully({
    child,
    port: 9223,
    fetchJson: async () => { fetched = true; return {} },
    WebSocketCtor: class {},
    sleepFn: async () => {},
  })
  assert.equal(fetched, false)
  assert.equal(result.method, 'already-exited')
})

test('顶层 CDP 脚本不得再使用不存在的 /json/close-browser 端点', () => {
  for (const f of topLevelScripts()) {
    const src = readFileSync(join(SCRIPTS_DIR, f), 'utf8')
    assert.ok(!src.includes('/json/close-browser'), `${f} 仍在使用不存在的 close-browser 端点`)
  }
})

test('顶层脚本不得硬编码真 Chrome 路径（单一 resolver 出处）', () => {
  for (const f of topLevelScripts()) {
    const src = readFileSync(join(SCRIPTS_DIR, f), 'utf8')
    assert.ok(!src.includes('/Applications/Google Chrome.app'), `${f} 硬编码了真 Chrome 路径`)
  }
})

test('顶层脚本不得用 detach+unref 制造无主 Chrome 进程', () => {
  for (const f of topLevelScripts()) {
    const src = readFileSync(join(SCRIPTS_DIR, f), 'utf8')
    assert.ok(!src.includes('child.unref()'), `${f} 仍用 unref 放弃子进程所有权`)
  }
})
