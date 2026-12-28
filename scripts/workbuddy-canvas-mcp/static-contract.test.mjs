// scripts/workbuddy-canvas-mcp/static-contract.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = dirname(fileURLToPath(import.meta.url))
const sources = readdirSync(dir)
  .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))
  .map((f) => ({ f, src: readFileSync(join(dir, f), 'utf8') }))

test('源码存在且被扫描', () => {
  assert.ok(sources.length >= 7, `仅扫到 ${sources.map((s) => s.f).join(', ')}`)
})

test('禁止出现内部服务面与直接生成端点字面量', () => {
  for (const { f, src } of sources) {
    for (const banned of ['agent/internal', 'x-lnkpi-service-token', 'studio/', 'LNKPI_INTERNAL_SERVICE_TOKEN', 'AGENT_RUNTIME_SERVICE_TOKEN']) {
      assert.ok(!src.includes(banned), `${f} 出现禁用字面量 ${banned}`)
    }
  }
})

test('禁止引入任何 npm 依赖（零依赖）', () => {
  for (const { f, src } of sources) {
    const imports = [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
    for (const spec of imports) {
      assert.ok(spec.startsWith('./') || spec.startsWith('node:'), `${f} 引入非内置依赖 ${spec}`)
    }
  }
})

test('禁止整份画布回传：读画布结果必须经投影函数', () => {
  const toolsSrc = readFileSync(join(dir, 'tools.mjs'), 'utf8')
  // 读画布的 handler 必须包在 readCanvas + 投影里，不得直接把 call 结果当 payload 返回
  assert.match(toolsSrc, /listNodesPayload\(await readCanvas/)
  assert.match(toolsSrc, /getNodePayload\(await readCanvas/)
  assert.match(toolsSrc, /outlinePayload\(await readCanvas/)
})

test('配置模板不含真实凭据', () => {
  const tpl = readFileSync(join(dir, '.workbuddy-mcp.json.example'), 'utf8')
  assert.match(tpl, /REPLACE_WITH_DEDICATED_TEST_ACCOUNT_JWT/)
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(tpl), '模板疑似含真实 JWT')
})

test('package.json 与 pnpm-lock.yaml 未被改动', () => {
  // 锚到测试文件所属工作树：主仓与 git worktree 下均不得越界到父目录或主仓
  const repoRoot = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  assert.equal(realpathSync(repoRoot), realpathSync(join(dir, '../..')), 'git 根与测试文件所属工作树不一致')
  const out = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain', '--', 'package.json', 'pnpm-lock.yaml'], {
    encoding: 'utf8',
  })
  assert.equal(out.trim(), '')
})
