# WorkBuddy 薄 MCP 桥 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付一个零依赖 Node MCP stdio server，让 WorkBuddy 通过 pi-lnk 用户态 API 读画布（投影式）、按 ops 写画布（带写后回读校验）、提交创作意图并轮询观察回合、协同确认卡，且对 pi-lnk 零代码/零依赖/零部署影响。

**Architecture:** 单进程 stdio NDJSON JSON-RPC 2.0 server，内部按职责分 6 个模块：`errors`（错误三通道）、`framing`（行解析与写出）、`api`（唯一 HTTP 出网口 + 归属前置校验）、`canvas`（投影 + 写后回读）、`turn`（回合观察 + ack/SSE 分派）、`tools`（11 工具契约 + 注解 + instructions），`server` 负责 JSON-RPC 分发与双栈握手。所有外部依赖（`fetch`）经参数注入以便 `node:test` 用 fake 替身。

**Tech Stack:** Node ≥ 22（全局 `fetch` / `Buffer` / `node:test`），ESM `.mjs`，**零 npm 依赖**（不碰 `package.json` / `pnpm-lock.yaml`）；测试用 `node --test` + `node:assert/strict`。

**Spec:** `docs/superpowers/specs/2026-12-26-workbuddy-canvas-mcp-bridge-design.md`（v2，commit `3c40b46af`）。本计划从该规格推导；执行者必须同时读规格，尤其 §4 上游硬基准、§5.3 错误三通道、§5.5 工具契约与写侧四条硬护栏、§5.6 归属前置校验、§5.7 instructions。

## Global Constraints

- **零依赖、零触发面**：不得修改 `package.json`、`pnpm-lock.yaml`、`apps/**`、`packages/**`、`services/**`、`prompt-registry/**`；不得新增任何 npm 依赖。`deploy.yml` paths 不含 `scripts/` ⇒ 纯新增目录零构建零部署。
- **禁区字面量**：桥源码（`scripts/workbuddy-canvas-mcp/*.mjs`，测试文件除外）**禁止**出现 `agent/internal`、`x-lnkpi-service-token`、`studio/`。不得读取或持有 `LNKPI_INTERNAL_SERVICE_TOKEN` / `AGENT_RUNTIME_SERVICE_TOKEN`。
- **禁止整份画布回传模型**：任何工具的 `structuredContent` / 文本都不得包含原始 `canvasData`；必须经投影。模型可见输出恒 < **20 KB**（`MODEL_FACING_MAX_BYTES = 20 * 1024`，源自上游 `coding-agent` 的 `MCP_OUTPUT_MAX_BYTES`）。
- **协议支持集**：`['2026-07-28','2025-11-25','2025-06-18','2025-03-26','2024-11-05']`，最新 `2026-07-28`。版本协商：客户端版本在支持集内则回显，**否则回 `2026-07-28`**（禁止回显不支持的版本）。
- **framing 基准**（上游 `pi-mcp` `transports/stdio.ts`）：`\n` 分隔、容忍行尾 `\r`、跳过空行、单消息上限 **16 MB**（`16 * 1024 * 1024`），超限报错**不得静默截断**。
- **生命周期**：stdin 关闭即自行退出（宿主会在 500ms 后 SIGTERM、再 SIGKILL）；**启动阶段不得发起任何网络请求**（宿主启动超时默认 10s）。
- **出网固定头**：每个请求带 `Authorization: Bearer ${LNKPI_JWT}` 与 `x-lnkpi-canvas-client: workbuddy`。
- **工具命名**：`lnkpi_*`，≤64 字符，仅 `[A-Za-z0-9_-]`；每个 `inputSchema` 必须是 `type: 'object'` 且**必须含 `properties`**（部分 provider 拒绝无 properties 的 object schema）。
- **会话键不变量**：runtime 会话键 = `threadId?.trim() || sessionId`；凡涉及阻塞等待与确认卡的工具（`lnkpi_answer_pending`、`lnkpi_get_pending_liveness`）**强制 `threadId` 非空白**，缺则本地 fail-closed **不发包**。
- **错误三通道**：形状类（缺 `name` / `arguments` 非 object）→ JSON-RPC `-32602`；入参类型错误 / 越界 / 业务拒绝 / HTTP 4xx / `code !== 0` / 写后回读不符 → **`isError: true` result**（不得降级为协议错误）；桥自身故障 → `-32603` 且**不泄露 token**。
- **提交即返回**：`lnkpi_submit_agent_message` **不得**阻塞到回合终态（宿主默认工具超时 30–60s vs 回合分钟级）；终态由 `lnkpi_get_thread_state` 与 `lnkpi_get_turn_reconcile` 交叉互证。
- **确认门**：`lnkpi_answer_pending` 无任何自动裁决策略；桥不代替人批复。

## Review Focus

规格是愿景文档，以下五类输入/条件最可能咬到真实使用者，规格未逐条展开；每条在本计划中都有对应测试钉住。

1. **宿主发 `initialize` 且 `protocolVersion` 是桥不认识的版本**（例如 `2025-01-01` 或 `2024-01-01`）——合理期望：桥回自己支持的最新版本并继续工作，**不报错、不断连**。（规格 §5.2 + R1；钉在 Task 9）
2. **画布含超大内联 base64 或上千节点**——合理期望：投影输出仍 < 20KB；`get_node` 剥离大载荷为尺寸占位而非整份失败或把 base64 灌给模型。（规格 §5.5；钉在 Task 4）
3. **`PATCH` 的 op 被服务端白名单全部剥掉（返回 `{applied: 0}`）或 `update_node` 目标不存在**——合理期望：桥报 `isError` 且 `verified < submitted` 并给 `mismatches` 明细，**绝不谎报成功**。（规格 §5.5 护栏 4；钉在 Task 5）
4. **`GET /agent/threads/:id/events` 返回空数组且 `nextCursor` 未推进**（服务端 `.catch(() => [])` 会静默吞 DB 异常）——合理期望：桥报 `stalled: true`，不把它当作"回合无新事件"。（规格 §5.5；钉在 Task 6）
5. **`pending-liveness` 返回 `true` 但 runtime 实际不可达**（服务端 `catch → return true`）——合理期望：桥把 `true` 报告为**不确定**，不当作"确有阻塞等待"。（规格 §5.5；钉在 Task 6）

附加（已由规格显式要求，一并钉住）：JWT 过期 401 必须返回可行动文本（Task 3）；`answer_pending` 漏 `threadId` 必须本地拒绝且不发包（Task 7）。

---

### Task 1: 错误三通道分类（`errors.mjs`）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/errors.mjs`
- Test: `scripts/workbuddy-canvas-mcp/errors.test.mjs`

**Interfaces:**
- Consumes: 无（本计划最底层）。
- Produces:
  - `JSON_RPC_ERROR_CODES: { parseError: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internalError: -32603 }`
  - `class ProtocolError extends Error` — 字段 `code: number`、`data?: unknown`；构造 `(code, message, data?)`
  - `class ToolError extends Error` — 字段 `details?: Record<string, unknown>`；构造 `(message, details?)`
  - `classifyError(err): { kind: 'protocol', code, message, data } | { kind: 'tool', message, details }`
  - `toToolResult(payload): CallToolResult`（成功：`content` 为 `JSON.stringify(payload, null, 2)` 文本块 + `structuredContent: payload`）
  - `toErrorResult(message, details?): CallToolResult`（`isError: true`，文本为 `message`，`structuredContent` 含 `error` 与 details）

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/errors.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  JSON_RPC_ERROR_CODES,
  ProtocolError,
  ToolError,
  classifyError,
  toToolResult,
  toErrorResult,
} from './errors.mjs'

test('入参/业务类错误走 isError result，不降级为协议错误', () => {
  const c = classifyError(new ToolError('ops 超限', { submitted: 201 }))
  assert.equal(c.kind, 'tool')
  assert.equal(c.message, 'ops 超限')
  assert.deepEqual(c.details, { submitted: 201 })
})

test('形状类错误走协议错误并保留 code', () => {
  const c = classifyError(new ProtocolError(JSON_RPC_ERROR_CODES.invalidParams, 'name required'))
  assert.equal(c.kind, 'protocol')
  assert.equal(c.code, -32602)
})

test('未知异常一律 -32603 且不泄露内部细节', () => {
  const c = classifyError(new Error('connect ECONNREFUSED 10.0.0.1 token=abc'))
  assert.equal(c.kind, 'protocol')
  assert.equal(c.code, JSON_RPC_ERROR_CODES.internalError)
  assert.equal(c.message, 'internal error')
  assert.ok(!c.message.includes('abc'))
})

test('成功结果同时给文本与 structuredContent', () => {
  const r = toToolResult({ applied: 2 })
  assert.equal(r.content[0].type, 'text')
  assert.equal(r.content[0].text, JSON.stringify({ applied: 2 }, null, 2))
  assert.deepEqual(r.structuredContent, { applied: 2 })
  assert.equal(r.isError, undefined)
})

test('错误结果 isError 为 true 且文本可读', () => {
  const r = toErrorResult('threadId 必填', { tool: 'lnkpi_answer_pending' })
  assert.equal(r.isError, true)
  assert.equal(r.content[0].text, 'threadId 必填')
  assert.deepEqual(r.structuredContent, { error: 'threadId 必填', tool: 'lnkpi_answer_pending' })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/errors.test.mjs`
Expected: FAIL — `Cannot find module './errors.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/errors.mjs
export const JSON_RPC_ERROR_CODES = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
}

export class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
    this.data = data
  }
}

export class ToolError extends Error {
  constructor(message, details) {
    super(message)
    this.name = 'ToolError'
    this.details = details
  }
}

/** 未知异常一律收敛为 -32603 且只回通用文案，避免把 token / 内网地址写进模型可见文本。 */
export function classifyError(err) {
  if (err instanceof ProtocolError) {
    return { kind: 'protocol', code: err.code, message: err.message, data: err.data }
  }
  if (err instanceof ToolError) {
    return { kind: 'tool', message: err.message, details: err.details }
  }
  return { kind: 'protocol', code: JSON_RPC_ERROR_CODES.internalError, message: 'internal error' }
}

export function toToolResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  }
}

export function toErrorResult(message, details) {
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { error: message, ...(details ?? {}) },
    isError: true,
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/errors.test.mjs`
Expected: PASS — 5 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/errors.mjs scripts/workbuddy-canvas-mcp/errors.test.mjs
git commit -m "feat(workbuddy-mcp): 错误三通道分类（协议错误 / isError result / 内部收敛）"
```

---

### Task 2: stdio framing（`framing.mjs`）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/framing.mjs`
- Test: `scripts/workbuddy-canvas-mcp/framing.test.mjs`

**Interfaces:**
- Consumes: `ProtocolError`、`JSON_RPC_ERROR_CODES`（Task 1）。
- Produces:
  - `MAX_MESSAGE_BYTES = 16 * 1024 * 1024`
  - `encodeMessage(msg): string`（`JSON.stringify(msg) + '\n'`）
  - `createLineDecoder({ onMessage, onError }): (chunk: Buffer | string) => void` — 容忍 `\r`、跳过空行、跨 chunk 拼半行、超 16MB 报错**不静默截断**

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/framing.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_MESSAGE_BYTES, encodeMessage, createLineDecoder } from './framing.mjs'

function collect() {
  const messages = []
  const errors = []
  const push = createLineDecoder({ onMessage: (m) => messages.push(m), onError: (e) => errors.push(e) })
  return { messages, errors, push }
}

test('单行 JSON 解析为消息', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
  assert.deepEqual(messages, [{ jsonrpc: '2.0', id: 1, method: 'ping' }])
})

test('容忍 CRLF 行尾', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n')
  assert.equal(messages.length, 1)
})

test('跳过空行', () => {
  const { messages, push } = collect()
  push('\n\n   \n{"jsonrpc":"2.0","id":2,"method":"ping"}\n')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, 2)
})

test('跨 chunk 半行拼接', () => {
  const { messages, push } = collect()
  push('{"jsonrpc":"2.0","id":3,')
  push('"method":"ping"}\n')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].id, 3)
})

test('非法 JSON 报错且不影响后续行', () => {
  const { messages, errors, push } = collect()
  push('not-json\n{"jsonrpc":"2.0","id":4,"method":"ping"}\n')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, -32700)
  assert.equal(messages.length, 1)
})

test('超 16MB 单行报错而非静默截断', () => {
  const { messages, errors, push } = collect()
  push('x'.repeat(MAX_MESSAGE_BYTES + 10) + '\n')
  assert.equal(messages.length, 0)
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /exceeds/)
})

test('未闭合缓冲超限也报错并清空', () => {
  const { errors, push } = collect()
  push('y'.repeat(MAX_MESSAGE_BYTES + 10))
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /exceeds/)
})

test('encodeMessage 以单个换行结尾', () => {
  assert.equal(encodeMessage({ a: 1 }), '{"a":1}\n')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/framing.test.mjs`
Expected: FAIL — `Cannot find module './framing.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/framing.mjs
import { ProtocolError, JSON_RPC_ERROR_CODES } from './errors.mjs'

/** 上游 pi-mcp transports/transport.ts 的 DEFAULT_MAX_MESSAGE_BYTES。 */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024

export function encodeMessage(msg) {
  return `${JSON.stringify(msg)}\n`
}

export function createLineDecoder({ onMessage, onError }) {
  let buf = Buffer.alloc(0)
  const fail = (message) => onError(new ProtocolError(JSON_RPC_ERROR_CODES.parseError, message))

  return function push(chunk) {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
    for (;;) {
      const nl = buf.indexOf(0x0a)
      if (nl < 0) {
        if (buf.length > MAX_MESSAGE_BYTES) {
          buf = Buffer.alloc(0)
          fail(`MCP stdio message exceeds ${MAX_MESSAGE_BYTES} bytes`)
        }
        return
      }
      const line = buf.subarray(0, nl)
      buf = buf.subarray(nl + 1)
      if (line.length > MAX_MESSAGE_BYTES) {
        fail(`MCP stdio message exceeds ${MAX_MESSAGE_BYTES} bytes`)
        continue
      }
      const text = line.toString('utf8').replace(/\r$/, '')
      if (!text.trim()) continue
      try {
        onMessage(JSON.parse(text))
      } catch {
        fail('invalid JSON line')
      }
    }
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/framing.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/framing.mjs scripts/workbuddy-canvas-mcp/framing.test.mjs
git commit -m "feat(workbuddy-mcp): stdio NDJSON framing（CRLF 容忍 / 空行跳过 / 半行拼接 / 16MB 上限）"
```

---

### Task 3: 唯一 HTTP 出网口 + 归属前置校验（`api.mjs`）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/api.mjs`
- Test: `scripts/workbuddy-canvas-mcp/api.test.mjs`

**Interfaces:**
- Consumes: `ToolError`（Task 1）。
- Produces:
  - `CANVAS_CLIENT_ID = 'workbuddy'`
  - `createApi({ baseUrl, jwt, fetchImpl }): (path, opts?) => Promise<unknown>` — `opts: { method?, body?, query?, signal? }`；返回 `json.data`；固定带 `Authorization` 与 `x-lnkpi-canvas-client`
  - `createOwnership(call): (sessionId) => Promise<void>` — 依据 `GET /api/sessions` 做归属校验，不符则抛 `ToolError`

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/api.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createApi, createOwnership, CANVAS_CLIENT_ID } from './api.mjs'

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  return { impl, calls }
}

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

test('固定带 Bearer 与 x-lnkpi-canvas-client，并解包 data', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  const data = await call('/api/sessions')
  assert.deepEqual(data, [{ id: 's1' }])
  assert.equal(calls[0].init.headers.Authorization, 'Bearer T')
  assert.equal(calls[0].init.headers['x-lnkpi-canvas-client'], CANVAS_CLIENT_ID)
})

test('query 参数拼进 URL 且跳过 undefined', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: {} }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await call('/api/agent/threads/t1/events', { query: { since: 0, limit: undefined } })
  assert.match(calls[0].url, /since=0/)
  assert.ok(!calls[0].url.includes('limit'))
})

test('401 返回可行动文本（JWT 7 天过期且无 refresh）', async () => {
  const { impl } = fakeFetch(() => jsonRes(401, { message: 'Unauthorized' }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), (e) => {
    assert.match(e.message, /LNKPI_JWT/)
    assert.match(e.message, /7 天/)
    return true
  })
})

test('409 保留状态与语义', async () => {
  const { impl } = fakeFetch(() =>
    jsonRes(409, { message: 'Canvas has staged actions pending commit' }),
  )
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions/s1/canvas', { method: 'PATCH', body: { ops: [] } }), (e) => {
    assert.equal(e.details.status, 409)
    assert.match(e.message, /staged/)
    return true
  })
})

test('code !== 0 映射为 ToolError', async () => {
  const { impl } = fakeFetch(() => jsonRes(200, { code: 1001, message: 'boom', data: null }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), /code=1001/)
})

test('非 JSON 响应映射为 ToolError', async () => {
  const { impl } = fakeFetch(() => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/html' },
    text: async () => '<html>nginx</html>',
  }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => call('/api/sessions'), /非 JSON/)
})

test('归属校验：目标在本人列表内则通过', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await createOwnership(call)('s1')
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/sessions$/)
})

test('归属校验：目标不在本人列表内则本地拒绝（不触碰 /sessions/:id）', async () => {
  const { impl, calls } = fakeFetch(() => jsonRes(200, { code: 0, message: 'ok', data: [{ id: 's1' }] }))
  const call = createApi({ baseUrl: 'http://x:8888', jwt: 'T', fetchImpl: impl })
  await assert.rejects(() => createOwnership(call)('OTHER'), /不属于当前账号/)
  assert.equal(calls.length, 1)
  assert.ok(!calls.some((c) => c.url.includes('/api/sessions/OTHER')))
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/api.test.mjs`
Expected: FAIL — `Cannot find module './api.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/api.mjs
import { ToolError } from './errors.mjs'

export const CANVAS_CLIENT_ID = 'workbuddy'

export function createApi({ baseUrl, jwt, fetchImpl }) {
  const root = baseUrl.replace(/\/+$/, '')
  return async function call(path, opts = {}) {
    const { method = 'GET', body, query, signal } = opts
    const url = new URL(`${root}${path}`)
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v))
    }
    const res = await fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${jwt}`,
        'x-lnkpi-canvas-client': CANVAS_CLIENT_ID,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    })
    const text = await res.text()
    if (res.status === 401) {
      throw new ToolError(
        'LNKPI_JWT 已过期或无效：服务端 JWT 有效期 7 天且无 refresh 机制，请重新登录取新 JWT 后更新 mcp.json 的 env。',
        { status: 401 },
      )
    }
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new ToolError(`非 JSON 响应 status=${res.status}`, { status: res.status })
    }
    if (!res.ok) {
      throw new ToolError(`HTTP ${res.status}: ${json?.message ?? text}`, { status: res.status })
    }
    if (json.code !== 0) {
      throw new ToolError(`code=${json.code}: ${json.message}`, { code: json.code })
    }
    return json.data
  }
}

/**
 * 归属前置校验（规格 §5.6）。
 * GET /api/sessions/:id 当前无 AuthGuard（附录 B），桥必须自行用**有守卫**的
 * GET /api/sessions（AuthGuard 验签 + findAll(userId) 只回本人会话）确认归属，
 * 否则桥会成为越权放大器。
 * ⛔ 禁止改用「解码 JWT payload 的 sub 与响应体 userId 比对」——该端点不验签，
 * sub 由调用方自报，伪造 JWT 即可绕过。
 */
export function createOwnership(call) {
  return async function assertOwnership(sessionId) {
    const sessions = await call('/api/sessions')
    const owned = Array.isArray(sessions) && sessions.some((s) => s?.id === sessionId)
    if (!owned) {
      throw new ToolError(
        `会话 ${sessionId} 不属于当前账号（依据 GET /api/sessions 归属校验），拒绝读取画布`,
        { sessionId },
      )
    }
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/api.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/api.mjs scripts/workbuddy-canvas-mcp/api.test.mjs
git commit -m "feat(workbuddy-mcp): 唯一 HTTP 出网口 + 归属前置校验（桥不自成越权放大器）"
```

---

### Task 4: 画布投影（`canvas.mjs` — 读侧）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/canvas.mjs`
- Test: `scripts/workbuddy-canvas-mcp/canvas.test.mjs`

**Interfaces:**
- Consumes: 无（纯函数）。
- Produces:
  - `MODEL_FACING_MAX_BYTES = 20 * 1024`
  - `buildWithinBytes(make, opts?): unknown` — `make(limit)` 返回 payload；循环减半 limit 直到序列化 ≤ 20KB
  - `listNodesPayload(canvas, { type?, status? }): { nodes, total, truncated, limit }`
  - `getNodePayload(canvas, nodeId): { node } | throws ToolError` — 剥离内联大载荷
  - `outlinePayload(canvas): { nodeCount, nodes, edges, groups, truncated? }` — **不含节点 data**

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/canvas.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MODEL_FACING_MAX_BYTES,
  buildWithinBytes,
  listNodesPayload,
  getNodePayload,
  outlinePayload,
} from './canvas.mjs'

const node = (id, extra = {}) => ({
  id,
  type: 'image',
  position: { x: 1, y: 2 },
  data: { status: 'idle', title: `T-${id}`, ...extra },
})

test('listNodesPayload 只回摘要字段，不含原始 data', () => {
  const canvas = { nodes: [node('n1'), node('n2', { secret: 'do-not-leak' })], edges: [] }
  const p = listNodesPayload(canvas, {})
  assert.deepEqual(p.nodes.map((n) => n.id), ['n1', 'n2'])
  assert.equal(p.total, 2)
  assert.equal(p.truncated, false)
  assert.ok(!JSON.stringify(p).includes('do-not-leak'))
  assert.equal(p.nodes[0].edgeCount, 0)
})

test('listNodesPayload 统计边数', () => {
  const canvas = { nodes: [node('n1'), node('n2')], edges: [{ id: 'e1', source: 'n1', target: 'n2' }] }
  const p = listNodesPayload(canvas, {})
  assert.equal(p.nodes.find((n) => n.id === 'n1').edgeCount, 1)
  assert.equal(p.nodes.find((n) => n.id === 'n2').edgeCount, 1)
})

test('listNodesPayload 支持 type / status 过滤', () => {
  const canvas = {
    nodes: [node('n1'), { ...node('n2'), type: 'video', data: { status: 'generating' } }],
    edges: [],
  }
  assert.equal(listNodesPayload(canvas, { type: 'video' }).total, 1)
  assert.equal(listNodesPayload(canvas, { status: 'generating' }).total, 1)
})

test('listNodesPayload 输出恒 < 20KB（上千节点自动收窄并标注 truncated）', () => {
  const canvas = { nodes: Array.from({ length: 5000 }, (_, i) => node(`n${i}`)), edges: [] }
  const p = listNodesPayload(canvas, {})
  assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= MODEL_FACING_MAX_BYTES)
  assert.equal(p.total, 5000)
  assert.equal(p.truncated, true)
  assert.ok(p.nodes.length < 5000)
})

test('getNodePayload 剥离内联大载荷为尺寸占位', () => {
  const big = 'data:image/png;base64,' + 'A'.repeat(100_000)
  const canvas = { nodes: [node('n1', { url: big })], edges: [] }
  const p = getNodePayload(canvas, 'n1')
  const s = JSON.stringify(p)
  assert.ok(Buffer.byteLength(s, 'utf8') < MODEL_FACING_MAX_BYTES)
  assert.ok(!s.includes('AAAAAAAAAA'))
  assert.equal(p.node.data.url.__omitted, 'inline-payload')
  assert.ok(p.node.data.url.bytes > 100_000)
})

test('getNodePayload 节点不存在抛 ToolError', () => {
  assert.throws(() => getNodePayload({ nodes: [], edges: [] }, 'nope'), /不存在/)
})

test('outlinePayload 不含节点 data，只回拓扑', () => {
  const canvas = {
    nodes: [node('n1', { secret: 'x' })],
    edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
    groups: [{ id: 'g1', nodeIds: ['n1'] }],
  }
  const p = outlinePayload(canvas)
  assert.equal(p.nodeCount, 1)
  assert.deepEqual(p.nodes, [{ id: 'n1', type: 'image', status: 'idle' }])
  assert.deepEqual(p.edges, [{ id: 'e1', source: 'n1', target: 'n2' }])
  assert.deepEqual(p.groups, [{ id: 'g1', nodeIds: ['n1'] }])
  assert.ok(!JSON.stringify(p).includes('"x"'))
})

test('outlinePayload 超大画布降级为计数并标注 truncated', () => {
  const canvas = {
    nodes: Array.from({ length: 20000 }, (_, i) => node(`n${i}`)),
    edges: Array.from({ length: 20000 }, (_, i) => ({ id: `e${i}`, source: `n${i}`, target: `n${i + 1}` })),
  }
  const p = outlinePayload(canvas)
  assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= MODEL_FACING_MAX_BYTES)
  assert.equal(p.nodeCount, 20000)
  assert.equal(p.truncated, true)
})

test('buildWithinBytes 在 floor 之下回落到 limit=0', () => {
  const p = buildWithinBytes((limit) => ({ items: Array.from({ length: limit }, () => 'x'.repeat(5000)) }), {
    start: 64,
    floor: 1,
  })
  assert.ok(Buffer.byteLength(JSON.stringify(p), 'utf8') <= MODEL_FACING_MAX_BYTES)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/canvas.test.mjs`
Expected: FAIL — `Cannot find module './canvas.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/canvas.mjs
import { ToolError } from './errors.mjs'

/** 上游 coding-agent 的 MCP_OUTPUT_MAX_BYTES：宿主按此阈值中间截断模型可见文本。 */
export const MODEL_FACING_MAX_BYTES = 20 * 1024

/** 内联载荷超过该字节数即视为「不该灌给模型」，替换为尺寸占位。 */
const INLINE_PAYLOAD_MIN_BYTES = 4096

const byteLength = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8')

export function buildWithinBytes(make, { maxBytes = MODEL_FACING_MAX_BYTES, start = 200, floor = 1 } = {}) {
  for (let limit = start; limit >= floor; limit = Math.floor(limit / 2)) {
    const payload = make(limit)
    if (byteLength(payload) <= maxBytes) return payload
  }
  return make(0)
}

const nodesOf = (canvas) => (Array.isArray(canvas?.nodes) ? canvas.nodes : [])
const edgesOf = (canvas) => (Array.isArray(canvas?.edges) ? canvas.edges : [])

function edgeCountMap(canvas) {
  const m = new Map()
  for (const e of edgesOf(canvas)) {
    for (const id of [e?.source, e?.target]) {
      if (typeof id === 'string') m.set(id, (m.get(id) ?? 0) + 1)
    }
  }
  return m
}

function shortTitle(data) {
  const raw = typeof data?.title === 'string' ? data.title : typeof data?.text === 'string' ? data.text : null
  return raw === null ? null : raw.slice(0, 120)
}

export function listNodesPayload(canvas, { type, status } = {}) {
  const counts = edgeCountMap(canvas)
  const all = nodesOf(canvas)
    .map((n) => ({
      id: n?.id ?? null,
      type: n?.type ?? null,
      status: n?.data?.status ?? null,
      title: shortTitle(n?.data),
      position: n?.position ?? null,
      edgeCount: counts.get(n?.id) ?? 0,
    }))
    .filter((n) => (type === undefined || n.type === type) && (status === undefined || n.status === status))
  return buildWithinBytes((limit) => ({
    nodes: all.slice(0, limit),
    total: all.length,
    truncated: all.length > limit,
    limit,
  }))
}

function stripInlinePayloads(value) {
  if (typeof value === 'string') {
    if (value.length >= INLINE_PAYLOAD_MIN_BYTES) {
      return { __omitted: 'inline-payload', bytes: Buffer.byteLength(value, 'utf8') }
    }
    return value
  }
  if (Array.isArray(value)) return value.map(stripInlinePayloads)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripInlinePayloads(v)]))
  }
  return value
}

export function getNodePayload(canvas, nodeId) {
  const found = nodesOf(canvas).find((n) => n?.id === nodeId)
  if (!found) throw new ToolError(`节点 ${nodeId} 不存在于该画布`, { nodeId })
  const node = {
    id: found.id,
    type: found.type ?? null,
    position: found.position ?? null,
    data: stripInlinePayloads(found.data ?? {}),
  }
  return buildWithinBytes((limit) => {
    if (limit === 0) {
      return { node: { id: node.id, type: node.type, status: node.data?.status ?? null }, truncated: true }
    }
    return { node, truncated: false }
  })
}

export function outlinePayload(canvas) {
  const nodes = nodesOf(canvas)
  const edges = edgesOf(canvas)
  const full = () => ({
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes: nodes.map((n) => ({ id: n?.id ?? null, type: n?.type ?? null, status: n?.data?.status ?? null })),
    edges: edges.map((e) => ({ id: e?.id ?? null, source: e?.source ?? null, target: e?.target ?? null })),
    groups: Array.isArray(canvas?.groups)
      ? canvas.groups.map((g) => ({ id: g?.id ?? null, nodeIds: g?.nodeIds ?? [] }))
      : [],
  })
  const payload = full()
  if (byteLength(payload) <= MODEL_FACING_MAX_BYTES) return payload
  // 超大画布：只回计数 + 分组概览，提示改用 list_nodes 分页。
  return {
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes: [],
    edges: [],
    groups: Array.isArray(canvas?.groups)
      ? canvas.groups.map((g) => ({ id: g?.id ?? null, nodeIds: g?.nodeIds ?? [] }))
      : [],
    truncated: true,
    hint: '画布过大，拓扑已省略；用 lnkpi_list_nodes 分页读取节点摘要',
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/canvas.test.mjs`
Expected: PASS — 9 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/canvas.mjs scripts/workbuddy-canvas-mcp/canvas.test.mjs
git commit -m "feat(workbuddy-mcp): 画布投影（节点摘要/单节点/拓扑大纲，恒 <20KB，剥离内联大载荷）"
```

---

### Task 5: 写后回读校验（`canvas.mjs` — 写侧）

**Files:**
- Modify: `scripts/workbuddy-canvas-mcp/canvas.mjs`
- Test: `scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs`

**Interfaces:**
- Consumes: `ToolError`（Task 1）。
- Produces:
  - `ALLOWED_OP_TYPES: ReadonlySet<string>` = `add_node` / `update_node` / `remove_node` / `add_edge` / `remove_edge`
  - `ALLOWED_NODE_TYPES: ReadonlySet<string>` = `image` / `video` / `audio` / `text`
  - `MAX_OPS = 200`
  - `validateOps(ops): CanvasAction[]` — 抛 `ToolError`（op 类型 / nodeType / 数量 / `add_node` 必须带客户端生成的 `id`）
  - `verifyOpsApplied(before, after, ops): { submitted, expected, verified, mismatches }`

> **实现层决策（规格 §5.5 未覆盖）**：`add_node` **必须**携带客户端生成的 `id`。理由：`CanvasActionSchema.payload.id` 是 optional，服务端 applier 对无 id 的行为未在桥可依赖的契约中承诺，而写后回读校验需要一个稳定标识。建议实现完成后把这条回写规格 §5.5 写侧护栏。

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALLOWED_OP_TYPES, ALLOWED_NODE_TYPES, MAX_OPS, validateOps, verifyOpsApplied } from './canvas.mjs'

const canvas = (nodes = [], edges = []) => ({ nodes, edges })
const n = (id, data = {}) => ({ id, type: 'image', position: { x: 0, y: 0 }, data })

test('op 类型白名单：侧车与视口 op 被拒', () => {
  assert.ok(!ALLOWED_OP_TYPES.has('set_groups'))
  assert.ok(!ALLOWED_OP_TYPES.has('set_composition_run_group'))
  assert.ok(!ALLOWED_OP_TYPES.has('set_viewport'))
  assert.throws(() => validateOps([{ type: 'set_groups', payload: { groups: [] } }]), /set_groups/)
})

test('nodeType 白名单：已下线 / 有意不支持的类型被拒', () => {
  assert.deepEqual([...ALLOWED_NODE_TYPES].sort(), ['audio', 'image', 'text', 'video'])
  for (const bad of ['shot', 'prompt', 'group', 'sceneComposer', 'mediaInput', 'videoComposition', 'worldModel']) {
    assert.throws(() => validateOps([{ type: 'add_node', payload: { id: 'x', nodeType: bad } }]), /nodeType/)
  }
})

test('ops 数量上限 200', () => {
  const ops = Array.from({ length: MAX_OPS + 1 }, (_, i) => ({ type: 'remove_node', payload: { id: `n${i}` } }))
  assert.throws(() => validateOps(ops), /200/)
})

test('add_node 必须带 id', () => {
  assert.throws(() => validateOps([{ type: 'add_node', payload: { nodeType: 'image' } }]), /id/)
})

test('合法 ops 原样返回', () => {
  const ops = [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 't' } } }]
  assert.deepEqual(validateOps(ops), ops)
})

test('全部落地：verified === submitted', () => {
  const before = canvas([], [])
  const after = canvas([n('n1', { title: 't' })], [])
  const ops = [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 't' } } }]
  const r = verifyOpsApplied(before, after, ops)
  assert.deepEqual(r, { submitted: 1, expected: 1, verified: 1, mismatches: [] })
})

test('update_node 目标不存在 → node_not_found（服务端 onSkipped 不进响应）', () => {
  const r = verifyOpsApplied(canvas([], []), canvas([], []), [
    { type: 'update_node', payload: { id: 'ghost', data: { title: 'x' } } },
  ])
  assert.equal(r.verified, 0)
  assert.deepEqual(r.mismatches, [{ type: 'update_node', id: 'ghost', reason: 'node_not_found' }])
})

test('服务端剥掉的服务端专属字段 → data_not_applied', () => {
  const before = canvas([n('n1', { status: 'idle' })], [])
  const after = canvas([n('n1', { status: 'idle', title: 'new' })], [])
  const r = verifyOpsApplied(before, after, [
    { type: 'update_node', payload: { id: 'n1', data: { title: 'new', status: 'generating' } } },
  ])
  assert.equal(r.verified, 0)
  assert.equal(r.mismatches[0].reason, 'data_not_applied')
  assert.deepEqual(r.mismatches[0].keys, ['status'])
})

test('add_edge 未落地 → edge_not_found', () => {
  const r = verifyOpsApplied(canvas([n('a'), n('b')], []), canvas([n('a'), n('b')], []), [
    { type: 'add_edge', payload: { id: 'e1', source: 'a', target: 'b' } },
  ])
  assert.equal(r.mismatches[0].reason, 'edge_not_found')
})

test('remove_node 仍存在 → node_still_present', () => {
  const r = verifyOpsApplied(canvas([n('n1')], []), canvas([n('n1')], []), [
    { type: 'remove_node', payload: { id: 'n1' } },
  ])
  assert.equal(r.mismatches[0].reason, 'node_still_present')
})

test('remove_edge 仍存在 → edge_still_present', () => {
  const e = { id: 'e1', source: 'a', target: 'b' }
  const r = verifyOpsApplied(canvas([], [e]), canvas([], [e]), [
    { type: 'remove_edge', payload: { id: 'e1', source: 'a', target: 'b' } },
  ])
  assert.equal(r.mismatches[0].reason, 'edge_still_present')
})

test('混合批次：verified < submitted 且逐条给明细', () => {
  const after = canvas([n('n1', { title: 'ok' })], [])
  const r = verifyOpsApplied(canvas([], []), after, [
    { type: 'add_node', payload: { id: 'n1', nodeType: 'image', data: { title: 'ok' } } },
    { type: 'update_node', payload: { id: 'ghost', data: {} } },
  ])
  assert.equal(r.submitted, 2)
  assert.equal(r.expected, 2)
  assert.equal(r.verified, 1)
  assert.equal(r.mismatches.length, 1)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs`
Expected: FAIL — `validateOps is not a function`（或 import 失败）

- [ ] **Step 3: 写最小实现**（追加到 `scripts/workbuddy-canvas-mcp/canvas.mjs` 末尾）

```js
// ── 写侧（规格 §5.5 四条硬护栏）────────────────────────────────────────

/** 客户端可提交的 op 类型（收窄自 CanvasActionTypeSchema 的 8 类）。 */
export const ALLOWED_OP_TYPES = new Set(['add_node', 'update_node', 'remove_node', 'add_edge', 'remove_edge'])

/** NODE_TYPES 全集；prompt/group/shot/sceneComposer 已下线，另三类有意不支持（提交会被静默丢弃）。 */
export const ALLOWED_NODE_TYPES = new Set(['image', 'video', 'audio', 'text'])

export const MAX_OPS = 200

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

export function validateOps(ops) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new ToolError('ops 必须是非空数组', { tool: 'lnkpi_patch_canvas_ops' })
  }
  if (ops.length > MAX_OPS) {
    throw new ToolError(`ops 数量 ${ops.length} 超过上限 ${MAX_OPS}`, { submitted: ops.length, max: MAX_OPS })
  }
  for (const op of ops) {
    if (!isPlainObject(op) || typeof op.type !== 'string') {
      throw new ToolError('每个 op 必须是 { type, payload } 对象')
    }
    if (!ALLOWED_OP_TYPES.has(op.type)) {
      throw new ToolError(
        `op 类型 ${op.type} 不被允许；仅接受 ${[...ALLOWED_OP_TYPES].join(', ')}` +
          '（set_groups / set_composition_run_group 为全量替换侧车 op，set_viewport 无创作语义，均已本地禁用）',
        { type: op.type },
      )
    }
    if (!isPlainObject(op.payload)) {
      throw new ToolError(`op ${op.type} 的 payload 必须是对象`, { type: op.type })
    }
    if (op.type === 'add_node') {
      if (typeof op.payload.id !== 'string' || op.payload.id.trim() === '') {
        throw new ToolError('add_node 必须携带客户端生成的非空 payload.id（写后回读校验需要稳定标识）', {
          type: op.type,
        })
      }
      if (!ALLOWED_NODE_TYPES.has(op.payload.nodeType)) {
        throw new ToolError(
          `nodeType ${String(op.payload.nodeType)} 不被允许；仅接受 ${[...ALLOWED_NODE_TYPES].join(', ')}`,
          { nodeType: op.payload.nodeType },
        )
      }
    }
  }
  return ops
}

const indexById = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [x?.id, x]))
const edgeKey = (e) => `${e?.source}->${e?.target}`

/**
 * 写后回读校验（规格 §5.5 护栏 4）。
 * PATCH 响应 { applied: N } 的 N = sanitizeClientOps 之后的数量，**不等于实际生效数**；
 * droppedOps / strippedKeys / onSkipped 全只进 console.warn 与内存 metrics，不进响应。
 * 因此必须回读画布逐条核对。
 */
export function verifyOpsApplied(before, after, ops) {
  const afterNodes = indexById(after?.nodes)
  const afterEdges = Array.isArray(after?.edges) ? after.edges : []
  const mismatches = []
  let expected = 0

  for (const op of ops) {
    const p = op.payload ?? {}
    expected += 1
    if (op.type === 'add_node') {
      if (!afterNodes.has(p.id)) mismatches.push({ type: op.type, id: p.id, reason: 'node_not_found' })
    } else if (op.type === 'update_node') {
      const node = afterNodes.get(p.id)
      if (!node) {
        mismatches.push({ type: op.type, id: p.id ?? null, reason: 'node_not_found' })
        continue
      }
      if (isPlainObject(p.data)) {
        const missing = Object.keys(p.data).filter(
          (k) => JSON.stringify(node?.data?.[k]) !== JSON.stringify(p.data[k]),
        )
        if (missing.length) mismatches.push({ type: op.type, id: p.id, reason: 'data_not_applied', keys: missing })
      }
    } else if (op.type === 'remove_node') {
      if (afterNodes.has(p.id)) mismatches.push({ type: op.type, id: p.id, reason: 'node_still_present' })
    } else if (op.type === 'add_edge') {
      if (!afterEdges.some((e) => edgeKey(e) === edgeKey(p))) {
        mismatches.push({ type: op.type, id: p.id ?? edgeKey(p), reason: 'edge_not_found' })
      }
    } else if (op.type === 'remove_edge') {
      if (afterEdges.some((e) => edgeKey(e) === edgeKey(p))) {
        mismatches.push({ type: op.type, id: p.id ?? edgeKey(p), reason: 'edge_still_present' })
      }
    }
  }

  return { submitted: ops.length, expected, verified: expected - mismatches.length, mismatches }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs scripts/workbuddy-canvas-mcp/canvas.test.mjs`
Expected: PASS — 10 + 9 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/canvas.mjs scripts/workbuddy-canvas-mcp/canvas.verify.test.mjs
git commit -m "feat(workbuddy-mcp): 写侧 op/nodeType 收窄 + 写后回读校验（applied≠生效数）"
```

---

### Task 6: 回合观察（`turn.mjs` — state / events / reconcile / liveness）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/turn.mjs`
- Test: `scripts/workbuddy-canvas-mcp/turn.test.mjs`

**Interfaces:**
- Consumes: `ToolError`（Task 1）。
- Produces:
  - `requireThreadId(args, toolName): string` — 非空白否则抛 `ToolError`（本地 fail-closed，**调用方不得发包**）
  - `summarizeThreadState(data): { status, lastGSeq, hasPendingInterruption, pendingInterruption, subagentTaskCount, subagentTasks, interruption }`
  - `summarizeTurnEvents(data, since): { events, nextCursor, stalled }` — `stalled = events.length === 0 && nextCursor === since`
  - `summarizeLiveness(hasLivePending): { hasLivePending, certainty }` — `true` ⇒ `certainty: 'uncertain'`
  - `summarizeReconcile(data): unknown`

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/turn.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  requireThreadId,
  summarizeThreadState,
  summarizeTurnEvents,
  summarizeLiveness,
  summarizeReconcile,
} from './turn.mjs'

test('requireThreadId 拒绝缺失与空白（本地 fail-closed）', () => {
  for (const bad of [undefined, null, '', '   ']) {
    assert.throws(() => requireThreadId({ threadId: bad }, 'lnkpi_answer_pending'), /threadId/)
  }
  assert.equal(requireThreadId({ threadId: ' t1 ' }, 'x'), 't1')
})

test('threadState 摘要暴露 pendingInterruption 与 subagentTasks', () => {
  const s = summarizeThreadState({
    status: 'in_progress',
    lastGSeq: 42,
    pendingInterruption: { callId: 'c1' },
    subagentTasks: [{ id: 'a' }, { id: 'b' }],
    interruption: null,
  })
  assert.equal(s.status, 'in_progress')
  assert.equal(s.lastGSeq, 42)
  assert.equal(s.hasPendingInterruption, true)
  assert.equal(s.subagentTaskCount, 2)
})

test('threadState 缺字段时安全降级', () => {
  const s = summarizeThreadState({})
  assert.equal(s.hasPendingInterruption, false)
  assert.equal(s.subagentTaskCount, 0)
  assert.equal(s.lastGSeq, null)
})

test('events 正常推进：stalled 为 false', () => {
  const s = summarizeTurnEvents({ events: [{ gSeq: 5, type: 'text_delta' }], nextCursor: 5 }, 4)
  assert.equal(s.stalled, false)
  assert.equal(s.nextCursor, 5)
})

test('events 空且游标未推进 ⇒ stalled（服务端 catch(() => []) 会静默吞 DB 异常）', () => {
  const s = summarizeTurnEvents({ events: [], nextCursor: 7 }, 7)
  assert.equal(s.stalled, true)
  assert.equal(s.events.length, 0)
})

test('events 空但游标推进 ⇒ 非 stalled', () => {
  const s = summarizeTurnEvents({ events: [], nextCursor: 9 }, 7)
  assert.equal(s.stalled, false)
})

test('liveness true 报告为不确定（服务端 catch → return true）', () => {
  assert.deepEqual(summarizeLiveness(true), { hasLivePending: true, certainty: 'uncertain' })
  assert.deepEqual(summarizeLiveness(false), { hasLivePending: false, certainty: 'confirmed' })
})

test('reconcile 原样透出关键字段', () => {
  const s = summarizeReconcile({ outcome: 'active', lastSeq: 12 })
  assert.equal(s.outcome, 'active')
  assert.equal(s.lastSeq, 12)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/turn.test.mjs`
Expected: FAIL — `Cannot find module './turn.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/turn.mjs
import { ToolError } from './errors.mjs'

/**
 * runtime 会话键 = threadId?.trim() || sessionId。
 * 漏带 threadId 会查错键（/answers 更会静默返回 {ok:true,deduped:true} 假成功），
 * 故桥在本地 fail-closed，绝不发包。
 */
export function requireThreadId(args, toolName) {
  const raw = args?.threadId
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ToolError(
      `${toolName} 必须携带非空 threadId（runtime 会话键 = threadId?.trim() || sessionId，漏带会静默假成功）`,
      { tool: toolName },
    )
  }
  return raw.trim()
}

export function summarizeThreadState(data) {
  const d = data ?? {}
  return {
    status: d.status ?? null,
    lastGSeq: d.lastGSeq ?? null,
    hasPendingInterruption: d.pendingInterruption != null,
    pendingInterruption: d.pendingInterruption ?? null,
    subagentTaskCount: Array.isArray(d.subagentTasks) ? d.subagentTasks.length : 0,
    subagentTasks: Array.isArray(d.subagentTasks) ? d.subagentTasks : [],
    interruption: d.interruption ?? null,
  }
}

export function summarizeTurnEvents(data, since) {
  const d = data ?? {}
  const events = Array.isArray(d.events) ? d.events : []
  const nextCursor = typeof d.nextCursor === 'number' ? d.nextCursor : since
  return {
    events,
    nextCursor,
    // 服务端 `.catch(() => [])` 会在 DB 异常时静默返回空数组 ⇒ 空且游标未推进必须报 stalled，
    // 不能当作「回合无新事件」。
    stalled: events.length === 0 && nextCursor === since,
  }
}

export function summarizeLiveness(hasLivePending) {
  return {
    hasLivePending: hasLivePending === true,
    // 服务端 getPendingLiveness 的 catch → return true：runtime 不可达时恒 true。
    // 因此 true 只能读作「不确定」，不能读作「确有阻塞等待」。
    certainty: hasLivePending === true ? 'uncertain' : 'confirmed',
  }
}

export function summarizeReconcile(data) {
  const d = data ?? {}
  return { outcome: d.outcome ?? null, lastSeq: d.lastSeq ?? d.sinceSeq ?? null, raw: d }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/turn.test.mjs`
Expected: PASS — 8 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/turn.mjs scripts/workbuddy-canvas-mcp/turn.test.mjs
git commit -m "feat(workbuddy-mcp): 回合观察摘要（state/events 游标 stalled/reconcile/liveness 不确定性）"
```

---

### Task 7: 提交意图的 ack / SSE 分派（`turn.mjs` — submit）

**Files:**
- Modify: `scripts/workbuddy-canvas-mcp/turn.mjs`
- Test: `scripts/workbuddy-canvas-mcp/turn.submit.test.mjs`

**Interfaces:**
- Consumes: `ToolError`（Task 1）。
- Produces:
  - `SUBMIT_LOCAL_TIMEOUT_MS = 55_000`（低于宿主 60s 默认）
  - `parseSubmitResponse(res, { threadId, timeoutMs?, signal? }): Promise<{ mode: 'ack', threadId, ack } | { mode: 'sse', threadId, terminal, timedOut, frameCounts, error }>`

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/turn.submit.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSubmitResponse, SUBMIT_LOCAL_TIMEOUT_MS } from './turn.mjs'

function res(contentType, body) {
  return { headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) }, ...body }
}

test('默认超时低于宿主 60s', () => {
  assert.ok(SUBMIT_LOCAL_TIMEOUT_MS < 60_000)
})

test('flag-on：application/json ⇒ ack 立即返回，不读流', async () => {
  let readCalled = false
  const r = res('application/json; charset=utf-8', {
    json: async () => ({ code: 0, message: 'ok', data: { threadId: 't9', runId: 'r1' } }),
    body: { getReader: () => { readCalled = true; throw new Error('must not read') } },
  })
  const out = await parseSubmitResponse(r, { threadId: 't-old' })
  assert.equal(out.mode, 'ack')
  assert.equal(out.threadId, 't9')
  assert.equal(readCalled, false)
})

test('flag-on：ack 无 threadId 时回落到入参', async () => {
  const r = res('application/json', { json: async () => ({ code: 0, message: 'ok', data: {} }) })
  const out = await parseSubmitResponse(r, { threadId: 't-old' })
  assert.equal(out.threadId, 't-old')
})

test('flag-off：SSE 到 done 帧 ⇒ terminal', async () => {
  const frames = [
    'data: {"type":"text_delta","data":{"text":"hi"}}\n\n',
    ': heartbeat\n\n',
    'data: {"type":"done","data":{}}\n\n',
  ]
  const r = res('text/event-stream', { body: readerOf(frames) })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.mode, 'sse')
  assert.equal(out.terminal, true)
  assert.equal(out.timedOut, false)
  assert.equal(out.frameCounts.text_delta, 1)
  assert.equal(out.frameCounts.done, 1)
  // 心跳是注释帧，不进 data 通道、不计入业务帧
  assert.equal(out.frameCounts.heartbeat, undefined)
})

test('flag-off：error 帧 ⇒ terminal 且带 error', async () => {
  const r = res('text/event-stream', {
    body: readerOf(['data: {"type":"error","data":{"message":"boom"}}\n\n']),
  })
  const out = await parseSubmitResponse(r, { threadId: 't1' })
  assert.equal(out.terminal, true)
  assert.equal(out.error, 'boom')
})

test('flag-off：超时 ⇒ timedOut 且不 terminal', async () => {
  const r = res('text/event-stream', { body: readerOf(['data: {"type":"text_delta","data":{}}\n\n'], true) })
  const out = await parseSubmitResponse(r, { threadId: 't1', timeoutMs: 20 })
  assert.equal(out.terminal, false)
  assert.equal(out.timedOut, true)
})

test('未知 content-type ⇒ ToolError', async () => {
  const r = res('text/html', { text: async () => '<html>' })
  await assert.rejects(() => parseSubmitResponse(r, { threadId: 't1' }), /content-type/)
})

function readerOf(frames, hang = false) {
  let i = 0
  return {
    getReader: () => ({
      read: async () => {
        if (i < frames.length) return { done: false, value: new TextEncoder().encode(frames[i++]) }
        if (hang) return new Promise(() => {})
        return { done: true, value: undefined }
      },
    }),
  }
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/turn.submit.test.mjs`
Expected: FAIL — `parseSubmitResponse is not a function`

- [ ] **Step 3: 写最小实现**（追加到 `scripts/workbuddy-canvas-mcp/turn.mjs` 末尾）

```js
// ── 提交意图（规格 §5.5 / §6.3）───────────────────────────────────────

/** 低于宿主默认工具超时（Codex 60s / pi-mcp 30s），保证桥先于宿主收口。 */
export const SUBMIT_LOCAL_TIMEOUT_MS = 55_000

const TERMINAL_TYPES = new Set(['done', 'error'])

export async function parseSubmitResponse(res, { threadId, timeoutMs = SUBMIT_LOCAL_TIMEOUT_MS } = {}) {
  const ct = (res.headers?.get?.('content-type') ?? '').toLowerCase()

  if (ct.includes('application/json')) {
    const json = await res.json()
    return { mode: 'ack', threadId: json?.data?.threadId ?? threadId ?? null, ack: json?.data ?? null }
  }

  if (!ct.includes('text/event-stream')) {
    throw new ToolError(`提交响应 content-type 无法识别：${ct || '(空)'}`, { contentType: ct })
  }

  // flag-off 兼容路径：客户端断连与服务端 generator 生命周期的解耦**只在 flag-on 成立**，
  // 因此这里不主动断流，读到终态或本地超时为止。
  const frameCounts = {}
  let terminal = false
  let error = null
  let buffer = ''
  const deadline = Date.now() + timeoutMs
  const reader = res.body.getReader()
  const decoder = new TextDecoder()

  try {
    for (;;) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      const timeout = new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), remaining))
      const { done, value } = await Promise.race([reader.read(), timeout])
      if (done === undefined || done?.timedOut) break
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let sep
      while ((sep = buffer.indexOf('\n\n')) >= 0) {
        const raw = buffer.slice(0, sep)
        buffer = buffer.slice(sep + 2)
        for (const line of raw.split('\n')) {
          if (!line.startsWith('data:')) continue // 注释帧（: heartbeat）不进 data 通道
          const payload = line.slice(5).trim()
          if (payload === '[DONE]') {
            terminal = true
            continue
          }
          let evt
          try {
            evt = JSON.parse(payload)
          } catch {
            continue
          }
          if (typeof evt?.type === 'string') {
            frameCounts[evt.type] = (frameCounts[evt.type] ?? 0) + 1
            if (TERMINAL_TYPES.has(evt.type)) terminal = true
            if (evt.type === 'error') error = evt?.data?.message ?? 'unknown error'
          }
        }
      }
    }
  } finally {
    reader.cancel?.().catch?.(() => {})
  }

  const timedOut = !terminal
  return { mode: 'sse', threadId: threadId ?? null, terminal, timedOut, frameCounts, error }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/turn.submit.test.mjs scripts/workbuddy-canvas-mcp/turn.test.mjs`
Expected: PASS — 6 + 8 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/turn.mjs scripts/workbuddy-canvas-mcp/turn.submit.test.mjs
git commit -m "feat(workbuddy-mcp): 提交响应 ack/SSE 分派（flag-on 立即返回，flag-off 降级不主动断流）"
```

---

### Task 8: 工具契约装配（`tools.mjs`）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/tools.mjs`
- Test: `scripts/workbuddy-canvas-mcp/tools.test.mjs`

**Interfaces:**
- Consumes: `createApi` / `createOwnership`（Task 3）、`listNodesPayload` / `getNodePayload` / `outlinePayload` / `validateOps` / `verifyOpsApplied`（Task 4/5）、`requireThreadId` / `summarizeThreadState` / `summarizeTurnEvents` / `summarizeLiveness` / `summarizeReconcile` / `parseSubmitResponse`（Task 6/7）、`ToolError`（Task 1）。
- Produces:
  - `INSTRUCTIONS: string`（前 512 字符独立成立）
  - `TOOL_NAMES: string[]`（11 个，固定顺序）
  - `createTools({ call, assertOwnership, fetchImpl, baseUrl, jwt }): Tool[]` — 每项 `{ name, description, inputSchema, annotations, handler(args) }`
  - `validateToolArgs(name, args): Record<string, unknown>`

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/tools.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { INSTRUCTIONS, TOOL_NAMES, createTools, validateToolArgs } from './tools.mjs'

const EXPECTED = [
  'lnkpi_list_sessions',
  'lnkpi_list_nodes',
  'lnkpi_get_node',
  'lnkpi_get_canvas_outline',
  'lnkpi_get_thread_state',
  'lnkpi_patch_canvas_ops',
  'lnkpi_submit_agent_message',
  'lnkpi_get_turn_events',
  'lnkpi_get_turn_reconcile',
  'lnkpi_get_pending_liveness',
  'lnkpi_answer_pending',
]

function deps(overrides = {}) {
  const calls = []
  const call = async (path, opts) => {
    calls.push({ path, opts })
    return overrides[path] ?? overrides['*'] ?? null
  }
  const assertOwnership = async (id) => {
    calls.push({ path: '__ownership__', id })
  }
  return { call, assertOwnership, calls, fetchImpl: overrides.fetchImpl, baseUrl: 'http://x', jwt: 'T' }
}

test('恰好 11 个工具且顺序固定', () => {
  assert.deepEqual(TOOL_NAMES, EXPECTED)
})

test('工具名合规（≤64 字符，仅 [A-Za-z0-9_-]）', () => {
  for (const n of TOOL_NAMES) {
    assert.ok(n.length <= 64)
    assert.match(n, /^[A-Za-z0-9_-]+$/)
  }
})

test('每个 inputSchema 是 object 且含 properties', () => {
  for (const t of createTools(deps())) {
    assert.equal(t.inputSchema.type, 'object', t.name)
    assert.equal(typeof t.inputSchema.properties, 'object', t.name)
  }
})

test('注解：读工具 readOnlyHint=true，写工具 false', () => {
  const byName = Object.fromEntries(createTools(deps()).map((t) => [t.name, t.annotations]))
  for (const n of ['lnkpi_list_sessions', 'lnkpi_list_nodes', 'lnkpi_get_node', 'lnkpi_get_canvas_outline', 'lnkpi_get_thread_state', 'lnkpi_get_turn_events', 'lnkpi_get_turn_reconcile', 'lnkpi_get_pending_liveness']) {
    assert.equal(byName[n].readOnlyHint, true, n)
  }
  assert.equal(byName.lnkpi_patch_canvas_ops.readOnlyHint, false)
  assert.equal(byName.lnkpi_patch_canvas_ops.destructiveHint, true)
  assert.equal(byName.lnkpi_submit_agent_message.openWorldHint, true)
  assert.equal(byName.lnkpi_answer_pending.destructiveHint, true)
})

test('instructions 前 512 字符独立成立（覆盖选中指代 / 异步轮询 / 确认门 / 写后校验 / 禁全量）', () => {
  const head = INSTRUCTIONS.slice(0, 512)
  assert.match(head, /selectedNodeIds/)
  assert.match(head, /submit_agent_message/)
  assert.match(head, /轮询|get_thread_state/)
  assert.match(head, /不得自行调用|人工/)
  assert.match(head, /verified/)
  assert.match(head, /list_nodes/)
})

test('validateToolArgs：answer_pending 缺 threadId 直接失败', () => {
  assert.throws(() => validateToolArgs('lnkpi_answer_pending', { sessionId: 's', callId: 'c', answers: {} }), /threadId/)
})

test('validateToolArgs：pending_liveness 缺 threadId 直接失败', () => {
  assert.throws(() => validateToolArgs('lnkpi_get_pending_liveness', { sessionId: 's' }), /threadId/)
})

test('validateToolArgs：未知工具抛 ToolError', () => {
  assert.throws(() => validateToolArgs('lnkpi_nope', {}), /未知工具/)
})

test('validateToolArgs：ops 超 200 拒绝', () => {
  const ops = Array.from({ length: 201 }, (_, i) => ({ type: 'remove_node', payload: { id: `n${i}` } }))
  assert.throws(() => validateToolArgs('lnkpi_patch_canvas_ops', { sessionId: 's', ops }), /200/)
})

test('读画布工具必经归属前置校验，且顺序在读详情之前', async () => {
  const d = deps({ '/api/sessions/s1': { nodes: [{ id: 'n1', type: 'image', data: {} }], edges: [] } })
  const tools = createTools(d)
  const t = tools.find((x) => x.name === 'lnkpi_list_nodes')
  await t.handler({ sessionId: 's1' })
  assert.equal(d.calls[0].path, '__ownership__')
  assert.equal(d.calls[1].path, '/api/sessions/s1')
})

test('patch_canvas_ops 写后回读：verified < submitted ⇒ ToolError', async () => {
  let n = 0
  const call = async (path) => {
    if (path === '/api/sessions') return [{ id: 's1' }]
    if (path === '/api/sessions/s1' && n++ === 0) return { nodes: [], edges: [] } // before
    if (path === '/api/sessions/s1') return { nodes: [], edges: [] } // after：啥也没落地
    if (path === '/api/sessions/s1/canvas') return { applied: 1 }
    return null
  }
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_patch_canvas_ops')
  await assert.rejects(
    () => t.handler({ sessionId: 's1', ops: [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image' } }] }),
    /未全部生效|verified/,
  )
})

test('patch_canvas_ops 全部落地 ⇒ 返回 verified 摘要', async () => {
  let n = 0
  const call = async (path) => {
    if (path === '/api/sessions') return [{ id: 's1' }]
    if (path === '/api/sessions/s1' && n++ === 0) return { nodes: [], edges: [] }
    if (path === '/api/sessions/s1') return { nodes: [{ id: 'n1', type: 'image', data: {} }], edges: [] }
    if (path === '/api/sessions/s1/canvas') return { applied: 1 }
    return null
  }
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_patch_canvas_ops')
  const out = await t.handler({ sessionId: 's1', ops: [{ type: 'add_node', payload: { id: 'n1', nodeType: 'image' } }] })
  assert.equal(out.verified, 1)
  assert.equal(out.submitted, 1)
})

test('get_turn_events 报 stalled', async () => {
  const call = async () => ({ events: [], nextCursor: 7 })
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_get_turn_events')
  const out = await t.handler({ threadId: 't1', since: 7 })
  assert.equal(out.stalled, true)
})

test('get_pending_liveness 把 true 报为 uncertain', async () => {
  const call = async () => ({ hasLivePending: true })
  const tools = createTools({ call, assertOwnership: async () => {}, baseUrl: 'http://x', jwt: 'T' })
  const t = tools.find((x) => x.name === 'lnkpi_get_pending_liveness')
  const out = await t.handler({ sessionId: 's1', threadId: 't1' })
  assert.equal(out.certainty, 'uncertain')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/tools.test.mjs`
Expected: FAIL — `Cannot find module './tools.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/tools.mjs
import { ToolError } from './errors.mjs'
import { listNodesPayload, getNodePayload, outlinePayload, validateOps, verifyOpsApplied } from './canvas.mjs'
import {
  requireThreadId,
  summarizeThreadState,
  summarizeTurnEvents,
  summarizeLiveness,
  summarizeReconcile,
  parseSubmitResponse,
} from './turn.mjs'

export const INSTRUCTIONS = [
  '本服务器操作 pi-lnk 画布会话。画布「选中 = agent 的默认指代」：说「这个/这几个」时，必须把节点 id 放进 submit_agent_message 的 selectedNodeIds，否则画布 agent 收不到指代。',
  '创作回合是分钟级的：submit_agent_message 提交后立即返回，必须轮询 get_thread_state 与 get_turn_events 观察，禁止假设提交即完成；宿主工具超时仅 30–60s。',
  '确认卡只能由人批准：模型不得自行调用 answer_pending。',
  '写画布只走 patch_canvas_ops；返回的 verified < submitted 表示有 op 被服务端丢弃，必须读 mismatches 修正后重试，不要谎报成功。',
  '不要请求整份画布 JSON：用 list_nodes / get_node / get_canvas_outline。',
  '每次 submit_agent_message 都是一次真实 LLM 回合并消耗积分：不要重试、不要并发刷。',
].join('\n')

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const S = { type: 'string' }
const obj = (properties, required = []) => ({ type: 'object', properties, required })

export const TOOL_NAMES = [
  'lnkpi_list_sessions',
  'lnkpi_list_nodes',
  'lnkpi_get_node',
  'lnkpi_get_canvas_outline',
  'lnkpi_get_thread_state',
  'lnkpi_patch_canvas_ops',
  'lnkpi_submit_agent_message',
  'lnkpi_get_turn_events',
  'lnkpi_get_turn_reconcile',
  'lnkpi_get_pending_liveness',
  'lnkpi_answer_pending',
]

function requireString(args, key, tool) {
  const v = args?.[key]
  if (typeof v !== 'string' || v.trim() === '') {
    throw new ToolError(`${tool} 的 ${key} 必须是非空字符串`, { tool, field: key })
  }
  return v.trim()
}

function optionalNumber(args, key, { min, max, fallback }) {
  const v = args?.[key]
  if (v === undefined || v === null) return fallback
  const n = Number(v)
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ToolError(`${key} 必须是 ${min}–${max} 的数字`, { field: key })
  }
  return Math.floor(n)
}

const SCHEMAS = {
  lnkpi_list_sessions: obj({}),
  lnkpi_list_nodes: obj({ sessionId: S, type: S, status: S, limit: { type: 'number' } }, ['sessionId']),
  lnkpi_get_node: obj({ sessionId: S, nodeId: S }, ['sessionId', 'nodeId']),
  lnkpi_get_canvas_outline: obj({ sessionId: S }, ['sessionId']),
  lnkpi_get_thread_state: obj({ threadId: S }, ['threadId']),
  lnkpi_patch_canvas_ops: obj(
    { sessionId: S, ops: { type: 'array', items: { type: 'object' } } },
    ['sessionId', 'ops'],
  ),
  lnkpi_submit_agent_message: obj(
    {
      sessionId: S,
      message: S,
      threadId: S,
      selectedNodeIds: { type: 'array', items: S },
      skillId: S,
      model: S,
      force: { type: 'boolean' },
      idempotencyKey: S,
    },
    ['sessionId', 'message'],
  ),
  lnkpi_get_turn_events: obj({ threadId: S, since: { type: 'number' }, limit: { type: 'number' } }, ['threadId']),
  lnkpi_get_turn_reconcile: obj({ threadId: S, sinceSeq: { type: 'number' } }, ['threadId']),
  lnkpi_get_pending_liveness: obj({ sessionId: S, threadId: S }, ['sessionId', 'threadId']),
  lnkpi_answer_pending: obj(
    {
      sessionId: S,
      threadId: S,
      callId: S,
      answers: { type: 'object' },
      decision: { type: 'string', enum: ['answer', 'decline'] },
      note: S,
    },
    ['sessionId', 'threadId', 'callId', 'answers'],
  ),
}

const DESCRIPTIONS = {
  lnkpi_list_sessions: '列出当前账号的画布会话（卡片字段，不含 canvasData）。',
  lnkpi_list_nodes: '按投影列出节点摘要（id/type/status/title/position/边数），输出恒 < 20KB；支持 type/status 过滤与分页。',
  lnkpi_get_node: '读取单个节点详情；内联大载荷（base64 等）会被替换为尺寸占位。',
  lnkpi_get_canvas_outline: '读取画布拓扑大纲（节点 id/type/状态、边、分组概览），不含节点 data。',
  lnkpi_get_thread_state: '读取线程状态：status / lastGSeq / pendingInterruption / subagentTasks。回合终态需与 get_turn_reconcile 互证。',
  lnkpi_patch_canvas_ops: '按 ops 写画布（唯一合法写通道）。返回 verified < submitted 表示有 op 未生效，见 mismatches。',
  lnkpi_submit_agent_message: '向画布 agent 提交创作意图，**立即返回**，不阻塞等终态；之后用 get_thread_state / get_turn_events 观察。',
  lnkpi_get_turn_events: '按 gSeq 游标读取回合事件增量；stalled=true 表示空且游标未推进（可能是服务端 DB 异常），不等于「无新事件」。',
  lnkpi_get_turn_reconcile: '断流后对账查真入口，作回合终态的第二通道互证。',
  lnkpi_get_pending_liveness: '查询 runtime 是否仍有活跃阻塞等待。certainty=uncertain 表示 runtime 不可达，不可读作「确有阻塞」。',
  lnkpi_answer_pending: '向阻塞中的确认卡提交回答。**仅限人工显式调用**，模型不得自行调用；threadId 必填。',
}

export function validateToolArgs(name, args) {
  if (!TOOL_NAMES.includes(name)) {
    throw new ToolError(`未知工具 ${name}；可用工具：${TOOL_NAMES.join(', ')}`, { tool: name })
  }
  const a = args ?? {}
  switch (name) {
    case 'lnkpi_list_sessions':
      return {}
    case 'lnkpi_list_nodes':
      requireString(a, 'sessionId', name)
      return {
        sessionId: a.sessionId.trim(),
        type: a.type,
        status: a.status,
        limit: optionalNumber(a, 'limit', { min: 1, max: 200, fallback: 50 }),
      }
    case 'lnkpi_get_node':
      return { sessionId: requireString(a, 'sessionId', name), nodeId: requireString(a, 'nodeId', name) }
    case 'lnkpi_get_canvas_outline':
      return { sessionId: requireString(a, 'sessionId', name) }
    case 'lnkpi_get_thread_state':
      return { threadId: requireThreadId(a, name) }
    case 'lnkpi_patch_canvas_ops':
      return { sessionId: requireString(a, 'sessionId', name), ops: validateOps(a.ops) }
    case 'lnkpi_submit_agent_message':
      return {
        sessionId: requireString(a, 'sessionId', name),
        message: requireString(a, 'message', name),
        threadId: typeof a.threadId === 'string' && a.threadId.trim() !== '' ? a.threadId.trim() : undefined,
        selectedNodeIds: Array.isArray(a.selectedNodeIds) ? a.selectedNodeIds.map(String) : undefined,
        skillId: a.skillId,
        model: a.model,
        force: a.force === true ? true : undefined,
        idempotencyKey: a.idempotencyKey,
      }
    case 'lnkpi_get_turn_events':
      return {
        threadId: requireThreadId(a, name),
        since: optionalNumber(a, 'since', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }),
        limit: optionalNumber(a, 'limit', { min: 1, max: 500, fallback: 500 }),
      }
    case 'lnkpi_get_turn_reconcile':
      return { threadId: requireThreadId(a, name), sinceSeq: optionalNumber(a, 'sinceSeq', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }) }
    case 'lnkpi_get_pending_liveness':
      return { sessionId: requireString(a, 'sessionId', name), threadId: requireThreadId(a, name) }
    case 'lnkpi_answer_pending': {
      const answers = a.answers
      if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
        throw new ToolError('answers 必须是 { key: string[] } 对象', { tool: name })
      }
      if (a.decision !== undefined && a.decision !== 'answer' && a.decision !== 'decline') {
        throw new ToolError('decision 只能是 answer 或 decline', { tool: name, decision: a.decision })
      }
      return {
        sessionId: requireString(a, 'sessionId', name),
        threadId: requireThreadId(a, name),
        callId: requireString(a, 'callId', name),
        answers,
        decision: a.decision,
        note: a.note,
      }
    }
    default:
      throw new ToolError(`未知工具 ${name}`, { tool: name })
  }
}

export function createTools({ call, assertOwnership, fetchImpl, baseUrl, jwt }) {
  const readCanvas = async (sessionId) => {
    await assertOwnership(sessionId)
    return call(`/api/sessions/${encodeURIComponent(sessionId)}`)
  }

  const defs = {
    lnkpi_list_sessions: {
      annotations: READ_ONLY,
      handler: async () => ({ sessions: await call('/api/sessions') }),
    },
    lnkpi_list_nodes: {
      annotations: READ_ONLY,
      handler: async (a) => listNodesPayload(await readCanvas(a.sessionId), { type: a.type, status: a.status }),
    },
    lnkpi_get_node: {
      annotations: READ_ONLY,
      handler: async (a) => getNodePayload(await readCanvas(a.sessionId), a.nodeId),
    },
    lnkpi_get_canvas_outline: {
      annotations: READ_ONLY,
      handler: async (a) => outlinePayload(await readCanvas(a.sessionId)),
    },
    lnkpi_get_thread_state: {
      annotations: READ_ONLY,
      handler: async (a) => summarizeThreadState(await call(`/api/agent/threads/${encodeURIComponent(a.threadId)}/state`)),
    },
    lnkpi_patch_canvas_ops: {
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      handler: async (a) => {
        const before = await readCanvas(a.sessionId)
        const patch = await call(`/api/sessions/${encodeURIComponent(a.sessionId)}/canvas`, {
          method: 'PATCH',
          body: { ops: a.ops },
        })
        const after = await call(`/api/sessions/${encodeURIComponent(a.sessionId)}`)
        const result = { ...verifyOpsApplied(before, after, a.ops), applied: patch?.applied ?? null }
        if (result.verified < result.expected) {
          throw new ToolError(
            `画布写未全部生效：submitted=${result.submitted} verified=${result.verified}；` +
              `未生效明细：${JSON.stringify(result.mismatches)}`,
            result,
          )
        }
        return result
      },
    },
    lnkpi_submit_agent_message: {
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      handler: async (a) => {
        const body = {
          sessionId: a.sessionId,
          message: a.message,
          ...(a.threadId === undefined ? {} : { threadId: a.threadId }),
          ...(a.selectedNodeIds === undefined ? {} : { selectedNodeIds: a.selectedNodeIds }),
          ...(a.skillId === undefined ? {} : { skillId: a.skillId }),
          ...(a.model === undefined ? {} : { model: a.model }),
          ...(a.force === undefined ? {} : { force: a.force }),
        }
        const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/api/agent/chat/conversation`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jwt}`,
            'x-lnkpi-canvas-client': 'workbuddy',
            'Content-Type': 'application/json',
            ...(a.idempotencyKey === undefined ? {} : { 'Idempotency-Key': a.idempotencyKey }),
          },
          body: JSON.stringify(body),
        })
        return parseSubmitResponse(res, { threadId: a.threadId })
      },
    },
    lnkpi_get_turn_events: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeTurnEvents(
          await call(`/api/agent/threads/${encodeURIComponent(a.threadId)}/events`, {
            query: { since: a.since, limit: a.limit },
          }),
          a.since,
        ),
    },
    lnkpi_get_turn_reconcile: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeReconcile(
          await call('/api/agent/chat/reconcile', { query: { threadId: a.threadId, sinceSeq: a.sinceSeq } }),
        ),
    },
    lnkpi_get_pending_liveness: {
      annotations: READ_ONLY,
      handler: async (a) =>
        summarizeLiveness(
          (await call(`/api/agent/sessions/${encodeURIComponent(a.sessionId)}/pending-liveness`, {
            query: { threadId: a.threadId },
          }))?.hasLivePending,
        ),
    },
    lnkpi_answer_pending: {
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      handler: async (a) =>
        call(`/api/agent/sessions/${encodeURIComponent(a.sessionId)}/answers`, {
          method: 'POST',
          body: {
            threadId: a.threadId,
            callId: a.callId,
            answers: a.answers,
            ...(a.decision === undefined ? {} : { decision: a.decision }),
            ...(a.note === undefined ? {} : { note: a.note }),
          },
        }),
    },
  }

  return TOOL_NAMES.map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    inputSchema: SCHEMAS[name],
    annotations: defs[name].annotations,
    handler: async (args) => defs[name].handler(validateToolArgs(name, args)),
  }))
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/tools.test.mjs`
Expected: PASS — 14 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/tools.mjs scripts/workbuddy-canvas-mcp/tools.test.mjs
git commit -m "feat(workbuddy-mcp): 11 工具契约装配（注解/instructions/入参校验/写后回读/归属前置）"
```

---

### Task 9: JSON-RPC 分发与双栈握手（`server.mjs` — dispatch）

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/server.mjs`
- Test: `scripts/workbuddy-canvas-mcp/server.test.mjs`

**Interfaces:**
- Consumes: `JSON_RPC_ERROR_CODES` / `ProtocolError` / `ToolError` / `classifyError` / `toToolResult` / `toErrorResult`（Task 1）、`createLineDecoder` / `encodeMessage`（Task 2）、`createTools` / `TOOL_NAMES` / `INSTRUCTIONS`（Task 8）。
- Produces:
  - `SUPPORTED_PROTOCOL_VERSIONS: readonly string[]`（5 个，最新在前）
  - `LATEST_PROTOCOL_VERSION = '2026-07-28'`
  - `SERVER_INFO = { name: 'lnkpi-canvas-bridge', version: '0.1.0' }`
  - `negotiateProtocolVersion(requested): string`
  - `createDispatcher({ tools, instructions }): (msg) => Promise<JsonRpcResponse | null>`
  - `startServer({ stdin, stdout, stderr, env, fetchImpl }): { close() }`

- [ ] **Step 1: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/server.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SUPPORTED_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  negotiateProtocolVersion,
  createDispatcher,
} from './server.mjs'

const tools = [
  { name: 'lnkpi_list_sessions', description: 'd', inputSchema: { type: 'object', properties: {} }, annotations: {}, handler: async () => ({ ok: 1 }) },
]
const dispatch = createDispatcher({ tools, instructions: 'INS' })
const req = (method, params, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })

test('支持集最新为 2026-07-28', () => {
  assert.equal(LATEST_PROTOCOL_VERSION, '2026-07-28')
  assert.equal(SUPPORTED_PROTOCOL_VERSIONS[0], '2026-07-28')
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes('2025-11-25'))
})

test('版本协商：支持集内回显', () => {
  assert.equal(negotiateProtocolVersion('2025-11-25'), '2025-11-25')
  assert.equal(negotiateProtocolVersion('2024-11-05'), '2024-11-05')
})

test('版本协商：不认识则回最新（禁止回显不支持的版本）', () => {
  assert.equal(negotiateProtocolVersion('2025-01-01'), LATEST_PROTOCOL_VERSION)
  assert.equal(negotiateProtocolVersion(undefined), LATEST_PROTOCOL_VERSION)
})

test('initialize 应答带 capabilities / serverInfo / instructions', async () => {
  const r = await dispatch(req('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } }))
  assert.equal(r.result.protocolVersion, '2025-11-25')
  assert.deepEqual(r.result.capabilities, { tools: {} })
  assert.equal(r.result.serverInfo.name, 'lnkpi-canvas-bridge')
  assert.equal(r.result.instructions, 'INS')
  assert.equal(r.result.resultType, undefined) // 握手模式不带
})

test('未知版本的 initialize 不报错、不断连', async () => {
  const r = await dispatch(req('initialize', { protocolVersion: '1999-01-01' }))
  assert.equal(r.error, undefined)
  assert.equal(r.result.protocolVersion, LATEST_PROTOCOL_VERSION)
})

test('server/discover 必须应答', async () => {
  const r = await dispatch(req('server/discover'))
  assert.deepEqual(r.result.protocolVersions, SUPPORTED_PROTOCOL_VERSIONS)
  assert.equal(r.result.serverInfo.name, 'lnkpi-canvas-bridge')
})

test('ping 回空对象', async () => {
  const r = await dispatch(req('ping'))
  assert.deepEqual(r.result, {})
})

test('tools/list 顺序确定且带注解', async () => {
  const r = await dispatch(req('tools/list'))
  assert.deepEqual(r.result.tools.map((t) => t.name), ['lnkpi_list_sessions'])
  assert.deepEqual(r.result.tools[0].annotations, {})
  assert.equal(r.result.tools[0].handler, undefined) // 不泄露 handler
})

test('无状态模式（_meta 带 2026-07-28）⇒ result 带 resultType', async () => {
  const r = await dispatch(
    req('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }),
  )
  assert.equal(r.result.resultType, 'complete')
  assert.equal(typeof r.result.ttlMs, 'number')
  assert.ok(r.result.ttlMs >= 0)
  assert.equal(typeof r.result.cacheScope, 'string')
})

test('缺 _meta 必填字段不拒绝（宽松降级）', async () => {
  const r = await dispatch(req('tools/list'))
  assert.equal(r.error, undefined)
  assert.equal(r.result.resultType, undefined)
})

test('notifications/initialized 无响应', async () => {
  assert.equal(await dispatch({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

test('未知方法 -32601', async () => {
  const r = await dispatch(req('resources/list'))
  assert.equal(r.error.code, -32601)
})

test('tools/call 缺 name ⇒ -32602', async () => {
  const r = await dispatch(req('tools/call', {}))
  assert.equal(r.error.code, -32602)
})

test('tools/call arguments 非 object ⇒ -32602', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_list_sessions', arguments: 'x' }))
  assert.equal(r.error.code, -32602)
})

test('tools/call 未知工具 ⇒ isError result（不是协议错误）', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_nope', arguments: {} }))
  assert.equal(r.error, undefined)
  assert.equal(r.result.isError, true)
  assert.match(r.result.content[0].text, /未知工具/)
})

test('tools/call 成功 ⇒ content + structuredContent', async () => {
  const r = await dispatch(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.deepEqual(r.result.structuredContent, { ok: 1 })
  assert.equal(r.result.isError, undefined)
})

test('tools/call 业务失败 ⇒ isError result，保留 details', async () => {
  const failing = createDispatcher({
    tools: [{ ...tools[0], handler: async () => { const { ToolError } = await import('./errors.mjs'); throw new ToolError('越权', { sessionId: 's' }) } }],
    instructions: 'INS',
  })
  const r = await failing(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.equal(r.result.isError, true)
  assert.equal(r.result.structuredContent.sessionId, 's')
})

test('tools/call 桥自身故障 ⇒ -32603 且不泄露细节', async () => {
  const failing = createDispatcher({
    tools: [{ ...tools[0], handler: async () => { throw new Error('ECONNREFUSED 10.0.0.1 token=abc') } }],
    instructions: 'INS',
  })
  const r = await failing(req('tools/call', { name: 'lnkpi_list_sessions', arguments: {} }))
  assert.equal(r.error.code, -32603)
  assert.ok(!r.error.message.includes('abc'))
})

test('响应 id 与请求一致', async () => {
  const r = await dispatch(req('ping', undefined, 'abc'))
  assert.equal(r.id, 'abc')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/server.test.mjs`
Expected: FAIL — `Cannot find module './server.mjs'`

- [ ] **Step 3: 写最小实现**

```js
// scripts/workbuddy-canvas-mcp/server.mjs
import { JSON_RPC_ERROR_CODES, ProtocolError, classifyError, toToolResult, toErrorResult } from './errors.mjs'
import { createLineDecoder, encodeMessage } from './framing.mjs'
import { createApi, createOwnership } from './api.mjs'
import { createTools, TOOL_NAMES, INSTRUCTIONS } from './tools.mjs'

export const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]
export const SERVER_INFO = { name: 'lnkpi-canvas-bridge', version: '0.1.0' }

const META_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const LIST_TTL_MS = 60_000

/** 客户端版本在支持集内则回显，否则回桥支持的最新版本（禁止回显不支持的版本）。 */
export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const ok = (id, result) => ({ jsonrpc: '2.0', id, result })
const err = (id, code, message, data) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
})

export function createDispatcher({ tools, instructions }) {
  const byName = new Map(tools.map((t) => [t.name, t]))

  return async function dispatch(msg) {
    if (!isObject(msg) || msg.jsonrpc !== '2.0') {
      return err(msg?.id ?? null, JSON_RPC_ERROR_CODES.invalidRequest, 'Invalid JSON-RPC message')
    }
    if (!('id' in msg)) {
      // 通知：无响应（notifications/initialized 等）
      return null
    }
    const { id, method, params } = msg
    const meta = isObject(params?._meta) ? params._meta : {}
    const stateless = meta[META_VERSION_KEY] === LATEST_PROTOCOL_VERSION
    const wrap = (result) => (stateless ? { resultType: 'complete', ...result } : result)

    switch (method) {
      case 'initialize':
        return ok(id, {
          protocolVersion: negotiateProtocolVersion(params?.protocolVersion),
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions,
        })
      case 'server/discover':
        return ok(id, {
          protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
          instructions,
        })
      case 'ping':
        return ok(id, wrap({}))
      case 'tools/list':
        return ok(
          id,
          wrap({
            tools: tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              annotations: t.annotations,
            })),
            ...(stateless ? { ttlMs: LIST_TTL_MS, cacheScope: 'global' } : {}),
          }),
        )
      case 'tools/call': {
        const name = params?.name
        const args = params?.arguments
        if (typeof name !== 'string') {
          return err(id, JSON_RPC_ERROR_CODES.invalidParams, 'tools/call requires a string "name"')
        }
        if (args !== undefined && !isObject(args)) {
          return err(id, JSON_RPC_ERROR_CODES.invalidParams, 'tools/call "arguments" must be an object')
        }
        const tool = byName.get(name)
        if (!tool) {
          return ok(
            id,
            wrap(toErrorResult(`未知工具 ${name}；可用工具：${TOOL_NAMES.join(', ')}`, { tool: name })),
          )
        }
        try {
          return ok(id, wrap(toToolResult(await tool.handler(args ?? {}))))
        } catch (e) {
          const c = classifyError(e)
          if (c.kind === 'tool') return ok(id, wrap(toErrorResult(c.message, c.details)))
          return err(id, c.code, c.message, c.data)
        }
      }
      default:
        return err(id, JSON_RPC_ERROR_CODES.methodNotFound, `Method not found: ${method}`)
    }
  }
}

export function startServer({ stdin, stdout, stderr, env, fetchImpl = fetch }) {
  const baseUrl = env.LNKPI_BASE_URL
  const jwt = env.LNKPI_JWT
  if (typeof baseUrl !== 'string' || !/^https?:\/\//.test(baseUrl)) {
    stderr.write('LNKPI_BASE_URL 必须是 http(s) URL\n')
    process.exit(1)
  }
  if (typeof jwt !== 'string' || jwt.trim() === '') {
    stderr.write('LNKPI_JWT 必须是非空字符串\n')
    process.exit(1)
  }
  // ⛔ 启动阶段不做任何网络探测（宿主启动超时默认 10s）。

  const call = createApi({ baseUrl, jwt, fetchImpl })
  const tools = createTools({ call, assertOwnership: createOwnership(call), fetchImpl, baseUrl, jwt })
  const dispatch = createDispatcher({ tools, instructions: INSTRUCTIONS })

  const decode = createLineDecoder({
    onMessage: (msg) => {
      dispatch(msg)
        .then((res) => {
          if (res) stdout.write(encodeMessage(res))
        })
        .catch((e) => {
          const c = classifyError(e)
          stderr.write(`[bridge] ${c.kind} ${c.code ?? ''} ${c.message}\n`)
          if (msg && 'id' in msg) {
            stdout.write(encodeMessage(err(msg.id, JSON_RPC_ERROR_CODES.internalError, 'internal error')))
          }
        })
    },
    onError: (e) => stderr.write(`[bridge] framing ${e.code} ${e.message}\n`),
  })

  stdin.on('data', decode)
  stdin.on('end', () => process.exit(0)) // stdin 关闭即退出（宿主 500ms 后 SIGTERM）
  stdin.on('error', (e) => stderr.write(`[bridge] stdin ${e.message}\n`))

  return { close: () => stdin.removeAllListeners('data') }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer({ stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env })
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/server.test.mjs`
Expected: PASS — 17 tests

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/server.mjs scripts/workbuddy-canvas-mcp/server.test.mjs
git commit -m "feat(workbuddy-mcp): JSON-RPC 分发 + 双栈握手（2026-07-28 无状态 / 2025-11-25 兼容 / server/discover）"
```

---

### Task 10: 配置模板 + 静态契约守卫

**Files:**
- Create: `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example`
- Create: `scripts/workbuddy-canvas-mcp/static-contract.test.mjs`

**Interfaces:**
- Consumes: 无（读仓库文件做静态断言）。
- Produces: 无导出（纯守卫测试）。

- [ ] **Step 1: 写配置模板**

```json
{
  "mcpServers": {
    "lnkpi-canvas": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/pi-lnk/scripts/workbuddy-canvas-mcp/server.mjs"],
      "env": {
        "LNKPI_BASE_URL": "http://119.29.173.89:8888",
        "LNKPI_JWT": "REPLACE_WITH_DEDICATED_TEST_ACCOUNT_JWT"
      }
    }
  }
}
```

写入 `scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example`。

- [ ] **Step 2: 写失败测试**

```js
// scripts/workbuddy-canvas-mcp/static-contract.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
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
  const out = execSync('git status --porcelain -- package.json pnpm-lock.yaml', {
    cwd: join(dir, '../../..'),
    encoding: 'utf8',
  })
  assert.equal(out.trim(), '')
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/static-contract.test.mjs`
Expected: FAIL — `仅扫到 ...`（模板已在 Step 1 建好，但源码模块要到 Task 1–9 全部完成才存在；本任务是最后一道守卫，此时应已全部就绪 ⇒ 实际预期是**通过**。若在本任务之前执行会因源码不足而失败，这是有意的顺序约束）

- [ ] **Step 4: 跑测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/static-contract.test.mjs`
Expected: PASS — 6 tests

- [ ] **Step 5: 跑全量确认无回归**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/*.test.mjs`
Expected: PASS — 全部通过，0 failed

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git add scripts/workbuddy-canvas-mcp/.workbuddy-mcp.json.example scripts/workbuddy-canvas-mcp/static-contract.test.mjs
git commit -m "test(workbuddy-mcp): 静态契约守卫（禁区字面量 / 零依赖 / 禁整份画布 / 模板无凭据 / 依赖文件零改动）"
```

---

### Task 11: 8 处变异自检（判据有效性证明）

**Files:**
- Modify: 临时修改 `scripts/workbuddy-canvas-mcp/*.mjs`（每处变异后必须回读恢复，**不提交变异**）

**Interfaces:**
- Consumes: 全部既有测试。
- Produces: 无代码产出；产出的是「判据咬得住」的证据。

> 纪律：每处变异后跑全量，确认**目标判据转红**；然后 `git checkout -- <file>` 恢复并**回读验证**。变异脚本必须挂信号处理器，避免被 SIGTERM 杀掉后残留变异源码（残留会让后续「0 命中」得出「判据不成立」的错误结论）。

- [ ] **Step 1: 建立基线**

Run: `cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge && node --test scripts/workbuddy-canvas-mcp/*.test.mjs 2>&1 | tail -5`
Expected: 记录基线 `# tests / # pass / # fail`（fail 必须为 0）

- [ ] **Step 2: 变异 1 — 删 `threadId` 强制**

把 `turn.mjs` 的 `requireThreadId` 改为直接 `return typeof raw === 'string' ? raw.trim() : ''`。
Run: `node --test scripts/workbuddy-canvas-mcp/*.test.mjs 2>&1 | grep -c "not ok"`
Expected: ≥ 3（`requireThreadId` 两条 + `validateToolArgs` 两条）
恢复：`git checkout -- scripts/workbuddy-canvas-mcp/turn.mjs` 并 `grep -n "必须携带非空 threadId" scripts/workbuddy-canvas-mcp/turn.mjs` 确认已恢复。

- [ ] **Step 3: 变异 2 — 放宽 `ops` 上限**

把 `canvas.mjs` 的 `MAX_OPS = 200` 改为 `MAX_OPS = 100000`。
Expected: `canvas.verify.test.mjs` 的「ops 数量上限 200」与 `tools.test.mjs` 的「ops 超 200 拒绝」转红。
恢复并回读 `grep -n "MAX_OPS = 200" scripts/workbuddy-canvas-mcp/canvas.mjs`。

- [ ] **Step 4: 变异 3 — 放行侧车 op**

把 `canvas.mjs` 的 `ALLOWED_OP_TYPES` 加上 `'set_groups'`。
Expected: `canvas.verify.test.mjs` 的「op 类型白名单」转红。
恢复并回读。

- [ ] **Step 5: 变异 4 — 放行非法 nodeType**

把 `canvas.mjs` 的 `ALLOWED_NODE_TYPES` 加上 `'shot'`。
Expected: `canvas.verify.test.mjs` 的「nodeType 白名单」转红。
恢复并回读。

- [ ] **Step 6: 变异 5 — 归属校验改用 JWT `sub` 比对（证明它不是有效防线）**

把 `api.mjs` 的 `createOwnership` 改为不调用 `GET /api/sessions`，直接 `return`（等价于「不做归属校验」）。
Expected: `api.test.mjs` 的「目标不在本人列表内则本地拒绝」转红 —— 证明该判据咬得住；且 `tools.test.mjs` 的「读画布工具必经归属前置校验」转红。
恢复并回读 `grep -n "GET /api/sessions 归属校验" scripts/workbuddy-canvas-mcp/api.mjs`。

- [ ] **Step 7: 变异 6 — 关闭写后回读**

把 `tools.mjs` 中 `lnkpi_patch_canvas_ops` handler 的 `if (result.verified < result.expected)` 判定删除（改为直接 `return result`）。
Expected: `tools.test.mjs` 的「verified < submitted ⇒ ToolError」转红。
恢复并回读。

- [ ] **Step 8: 变异 7 — 把 stalled 恒置 false**

把 `turn.mjs` 的 `summarizeTurnEvents` 中 `stalled: events.length === 0 && nextCursor === since` 改为 `stalled: false`。
Expected: `turn.test.mjs` 的「空且游标未推进 ⇒ stalled」转红。
恢复并回读。

- [ ] **Step 9: 变异 8 — liveness 的 true 报为 confirmed**

把 `turn.mjs` 的 `summarizeLiveness` 中 `certainty` 改为恒 `'confirmed'`。
Expected: `turn.test.mjs` 与 `tools.test.mjs` 的相关用例转红。
恢复并回读。

- [ ] **Step 10: 恢复后全量复跑 + 工作区洁净确认**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
node --test scripts/workbuddy-canvas-mcp/*.test.mjs 2>&1 | tail -5
git status --porcelain
```
Expected: 测试数与基线一致且 0 failed；`git status --porcelain` 只显示**未提交的新文件**（无 `.mjs` 变异残留）。

- [ ] **Step 11: 提交自检记录**

```bash
cd /Users/4seven/workspace/pi-lnk/.worktrees/workbuddy-canvas-mcp-bridge
git commit --allow-empty -m "test(workbuddy-mcp): 8 处变异自检全部 RED-OK 并回读恢复（判据有效性证据）"
```

---

## Self-Review

**1. Spec coverage（逐节对照规格 v2）**

| 规格章节 | 覆盖任务 |
|---|---|
| §2 范围与禁区 | Task 10 静态契约（禁区字面量 / 零依赖 / 依赖文件零改动） |
| §4 上游硬基准（framing / 16MB / 关闭时序 / 20KB / 64 字符 / properties / 启动不探测） | Task 2（framing + 16MB）、Task 4（20KB）、Task 8（工具名与 schema）、Task 9（启动不探测） |
| §5.1 图 1 通道边界 | Task 3（归属前置）+ Task 10（禁区） |
| §5.2 双栈握手 / 版本协商 / server/discover / resultType / 缺 `_meta` 不拒绝 | Task 9 |
| §5.3 错误三通道 | Task 1 + Task 9 |
| §5.4 环境变量 / 出网头 / 401 可行动 | Task 3 + Task 9 |
| §5.5 11 工具 / 注解 / 写侧四条护栏 / 写后回读 | Task 4、5、6、7、8 |
| §5.6 归属前置校验 + 禁 JWT sub 比对 | Task 3 + Task 11 变异 5 |
| §5.7 instructions 前 512 字符 | Task 8 |
| §6.1 图 2 submit + poll | Task 6、7、8 |
| §6.3 flag-off 已知限制 | Task 7 |
| §8 纯函数与 8 处变异自检 | Task 1–9 + Task 11 |
| §9 文件清单 | Task 1–10（`framing.mjs` 为规格 §9 `server.mjs` 内 framing 的独立拆分，便于单测；已在 Task 2 说明） |
| §10 测试策略与验收 | Task 10 + Task 11；真机验收不在本计划（需用户单独授权） |
| §11 风险 R1–R8 | R1→Task 9；R2→Task 2/9；R3→Task 3；R4→Task 8（staged 409 由 `call` 透出）+ 规格约束；R5/R6→Task 8（`force` / `idempotencyKey` 入参）；R7→Task 10；R8→Task 4 |
| §12 路线图 | 不实现（后续包） |
| 附录 A 缺陷处置 | 逐条对应 Task 1–11 |
| 附录 B 独立安全发现 | **不在本计划**（用户单独开分支 PR）；桥侧由 Task 3 归属前置校验自防 |

**2. Placeholder scan**：已逐 Task 检查，无 TBD / TODO / "类似 Task N" / 无代码步骤。Task 10 初稿曾留一处「先写 `require` 再让执行者改成 import」的瑕疵，已在定稿前直接修正为正确的顶部 `import { execSync } from 'node:child_process'`。

**3. Type consistency**：`requireThreadId(args, toolName)` 在 Task 6 定义、Task 8 使用，签名一致；`summarizeTurnEvents(data, since)` 两处一致；`verifyOpsApplied(before, after, ops)` Task 5 定义、Task 8 使用，返回字段 `submitted/expected/verified/mismatches` 与 Task 8 判定 `result.verified < result.expected` 一致；`createApi` / `createOwnership` / `createTools` / `createDispatcher` 名称跨 Task 一致；`MODEL_FACING_MAX_BYTES` 仅在 `canvas.mjs` 定义一次。

**4. Review Focus 覆盖**：5 条全部有测试 —— #1 未知协议版本 → Task 9；#2 超大画布/内联 base64 → Task 4；#3 PATCH 静默丢弃 → Task 5 + Task 8；#4 events 空且游标未推进 → Task 6 + Task 8；#5 liveness true 不确定 → Task 6 + Task 8。附加两条（401 可行动、缺 threadId fail-closed）分别钉在 Task 3 与 Task 6/8。

**已知需回写规格的一处**：Task 5 的「`add_node` 必须携带客户端生成的 `id`」是实现层补充护栏（规格 §5.5 未覆盖），实现完成后应回写规格 §5.5 写侧护栏第 2 条之后。
