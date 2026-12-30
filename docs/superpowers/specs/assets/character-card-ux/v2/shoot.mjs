#!/usr/bin/env node
/**
 * 角色卡产物 UI 方案稿 · 无头截图
 * 用系统 Chrome（headless）把方案页渲染成 PNG，供多轮讨论对齐。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, 'shots')
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/** 每页的视口尺寸（与页面 .shot 的固定尺寸一致） */
const PAGES = [
  { file: 'A-sse-desktop.html', w: 1280, h: 900, out: 'A-SSE-PC.png' },
  { file: 'B-sse-desktop.html', w: 1280, h: 900, out: 'B-SSE-PC.png' },
  { file: 'C-sse-desktop.html', w: 1280, h: 900, out: 'C-SSE-PC.png' },
  { file: 'A-sse-mobile.html', w: 420, h: 900, out: 'A-SSE-Mobile.png' },
  { file: 'B-sse-mobile.html', w: 420, h: 900, out: 'B-SSE-Mobile.png' },
  { file: 'C-sse-mobile.html', w: 420, h: 900, out: 'C-SSE-Mobile.png' },
  { file: 'A-canvas-desktop.html', w: 1280, h: 860, out: 'A-Canvas-PC.png' },
  { file: 'B-canvas-desktop.html', w: 1280, h: 860, out: 'B-Canvas-PC.png' },
  { file: 'C-canvas-desktop.html', w: 1280, h: 860, out: 'C-Canvas-PC.png' },
  { file: 'A-canvas-mobile.html', w: 420, h: 860, out: 'A-Canvas-Mobile.png' },
  { file: 'A-sse-desktop-light.html', w: 1280, h: 900, out: 'A-SSE-PC-Light.png' },
  { file: 'A-canvas-desktop-light.html', w: 1280, h: 860, out: 'A-Canvas-PC-Light.png' },
  // B′ 分栏精简版（当前定稿方向）
  { file: 'B2-sse-desktop.html', w: 1280, h: 900, out: 'B2-SSE-PC.png' },
  { file: 'B2-sse-mobile.html', w: 420, h: 900, out: 'B2-SSE-Mobile.png' },
  { file: 'B2-variants.html', w: 1120, h: 820, out: 'B2-Variants.png' },
  { file: 'B2-sse-desktop-light.html', w: 1280, h: 900, out: 'B2-SSE-PC-Light.png' },
  // 乙方案 · 锁定边
  { file: 'D1-lock-edge-canvas.html', w: 1280, h: 880, out: 'D1-LockEdge-Canvas.png' },
  { file: 'D1-lock-edge-canvas-light.html', w: 1280, h: 880, out: 'D1-LockEdge-Canvas-Light.png' },
  { file: 'D2-lock-edge-variants.html', w: 1280, h: 646, out: 'D2-LockEdge-Variants.png' },
]

if (!existsSync(CHROME)) {
  console.error('Chrome 不存在：' + CHROME)
  process.exit(1)
}
if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true })

for (const p of PAGES) {
  const src = resolve(HERE, p.file)
  if (!existsSync(src)) {
    console.log(`SKIP（页面不存在）: ${p.file}`)
    continue
  }
  const dest = resolve(OUT, p.out)
  execFileSync(
    CHROME,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${p.w},${p.h}`,
      `--screenshot=${dest}`,
      `--user-data-dir=/tmp/lnkpi-cc-shot-${p.out.replace(/\.png$/, '')}-${Date.now()}`,
      'file://' + src,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  console.log(`OK  ${p.out}  (${p.w}x${p.h})`)
}
console.log('\n输出目录：' + OUT)
