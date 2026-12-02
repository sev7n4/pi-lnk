/**
 * Chrome code_sign_clone 只读审计。
 *
 * 纪律：只统计与报告，绝不删除。删除必须由人确认后再单独执行，
 * 且只能依据 df -k 的 Available 差值计量（APFS clonefile 共享块会让 du 严重虚高）。
 */
import { readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const VAR_FOLDERS = '/private/var/folders'
const CLONE_MARK = 'code_sign_clone'

/** 纯函数：汇总审计结果，无任何副作用。 */
export function summarizeCloneAudit({ entries = [], availableBytes = null } = {}) {
  const clones = entries.filter((e) => e.path.includes(CLONE_MARK))
  const cloneBytes = clones.reduce((sum, e) => sum + (Number(e.bytes) || 0), 0)
  return {
    cloneCount: clones.length,
    cloneBytes,
    availableBytes,
    healthy: clones.length === 0,
    actions: [],
    clones: clones.map((c) => c.path),
  }
}

function dirSizeBytes(path) {
  let total = 0
  try {
    for (const name of readdirSync(path)) {
      const child = join(path, name)
      try {
        const st = statSync(child)
        total += st.isDirectory() ? dirSizeBytes(child) : st.size
      } catch {}
    }
  } catch {}
  return total
}

/** 只读扫描 /private/var/folders 下两级子目录的 X 目录中的 clone。 */
export function scanCloneEntries(root = VAR_FOLDERS) {
  const out = []
  try {
    for (const a of readdirSync(root)) {
      for (const b of readdirSync(join(root, a))) {
        const x = join(root, a, b, 'X')
        let names = []
        try { names = readdirSync(x) } catch { continue }
        for (const name of names) {
          if (!name.includes(CLONE_MARK)) continue
          const path = join(x, name)
          try { out.push({ path, bytes: dirSizeBytes(path) }) } catch {}
        }
      }
    }
  } catch {}
  return out
}

export function readAvailableBytes(dataPath = '/System/Volumes/Data') {
  try {
    const out = execFileSync('/bin/df', ['-k', dataPath], { encoding: 'utf8' })
    const line = out.trim().split('\n').pop()
    return Number(line.split(/\s+/)[3]) * 1024
  } catch {
    return null
  }
}

function human(bytes) {
  if (bytes == null) return 'unknown'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let n = bytes, i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return n.toFixed(i === 0 ? 0 : 1) + ' ' + units[i]
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const report = summarizeCloneAudit({
    entries: scanCloneEntries(),
    availableBytes: readAvailableBytes(),
  })
  console.log(JSON.stringify({
    cloneCount: report.cloneCount,
    cloneBytes: human(report.cloneBytes),
    available: human(report.availableBytes),
    healthy: report.healthy,
    clones: report.clones,
    actions: report.actions,
  }, null, 2))
}
