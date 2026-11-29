import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertPathInsideRoot } from './path-guard.js'

test('拒绝 symlink 逃逸', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-out-'))
  writeFileSync(join(outside, 'secret.txt'), 'x')
  mkdirSync(join(root, 'sub'))
  symlinkSync(outside, join(root, 'sub', 'escape'))
  assert.throws(() => assertPathInsideRoot(root, join(root, 'sub', 'escape', 'secret.txt')), /outside connector root/)
})

test('允许根内普通路径', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  const inside = join(root, 'a.txt')
  writeFileSync(inside, 'x')
  // macOS 的 tmpdir 是符号链接，返回值按 realpath 归一后才是同一路径。
  assert.equal(assertPathInsideRoot(root, inside), realpathSync(inside))
})

test('允许 root 内尚不存在的新建目标', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  const fresh = join(root, 'new-dir', 'new.txt')
  assert.equal(assertPathInsideRoot(root, fresh), join(realpathSync(root), 'new-dir', 'new.txt'))
})

test('拒绝 root 外尚不存在的目标', () => {
  const root = mkdtempSync(join(tmpdir(), 'lnkpi-root-'))
  const outside = mkdtempSync(join(tmpdir(), 'lnkpi-out-'))
  assert.throws(() => assertPathInsideRoot(root, join(outside, 'fresh.txt')), /outside connector root/)
})
