import test from 'node:test'
import assert from 'node:assert/strict'

import { summarizeCloneAudit } from './chrome-clone-audit.mjs'

test('summarizeCloneAudit 统计 clone 目录与总大小，不执行删除', () => {
  const report = summarizeCloneAudit({
    entries: [
      { path: '/var/folders/a/b/X/com.google.Chrome.code_sign_clone.ABC', bytes: 1024 },
      { path: '/var/folders/a/b/X/com.google.Chrome.code_sign_clone.DEF', bytes: 2048 },
      { path: '/var/folders/a/b/X/other', bytes: 999 },
    ],
    availableBytes: 12345,
  })
  assert.equal(report.cloneCount, 2)
  assert.equal(report.cloneBytes, 3072)
  assert.equal(report.availableBytes, 12345)
  assert.equal(report.actions.length, 0)
})

test('summarizeCloneAudit 在零 clone 时给出健康结论', () => {
  const report = summarizeCloneAudit({ entries: [], availableBytes: 100 })
  assert.equal(report.cloneCount, 0)
  assert.equal(report.healthy, true)
})
