# Reference Slot Prompt Implementation Plan

> **For agentic workers:** 按任务逐项执行；步骤使用 checkbox。执行方法：inline（本会话执行，最后做整支复核）。

**Goal:** 把分镜视频的引用槽位规范落地为 skill 文案、agent 工具描述、after_tool 纠偏和 `proposeGeneration` 强制 QA 闸门，且不新增画布字段或质量门引擎。

**Architecture:** 新增一个 shared 纯函数作为单一真相源，解析 prompt 中的 `I/V/A/T` 槽位并与 `resolveNodeRefs` 产出的 refKey 对照；server 在视频节点提案前调用它 fail-closed；runtime 在 `upsert_media_node` 后追加同样契约提醒；3 个 drama skill 与 prompt-registry 用同一套写法。

**Tech Stack:** TypeScript、Vitest、node:test、NestJS testing module、TypeBox、Markdown skills。

**Spec:** `docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md`

## Global Constraints

- 不新增 `CanvasNode.data` / `NodeRef` / `GenerationRefPayload` 字段。
- 不新增 refKey 前缀；仍为 `T/I/V/A + 数字`。
- 不新增质量门引擎、事件类型、数据库表。
- canonical 写法：`角色A(I1)` / `场景C(I3)` / `道具E(I4)` / `参考视频(V1)` / `参考音频(A1)`。
- `@I1` 永远是侧栏芯片 key；video prompt 中裸 `@I1` 或 `角色A@I1` 必须 hard fail。
- `T1` 不送达视频模型；video prompt 中 `T1` 必须 hard fail。
- 用户本轮授权实施落地，未授权 commit / PR / merge / deploy / 生产取证；本计划所有任务均不执行这些动作。
- 测试命令统一在 `/Users/4seven/workspace/pi-lnk/.worktrees/ref-slot-prompt-spec` 下执行；vitest 用 Node 24 且 `--maxWorkers=1 --no-file-parallelism`。

## Review Focus

- `角色A@I1` / `@I1` 混写：必须 hard fail；测试在 Task 2 的 `forbidden chip refs` 用例。
- 用户示例 `V1=运镜参考` / `A1=角色B音色`：必须解析为合法短写；测试在 Task 2 的 `object section short form` 用例。
- 有 canonical slot 但缺对象引用段：必须 hard fail；测试在 Task 2 与 Task 4。
- 完全不声称槽位的普通 video prompt：不能被误拦；测试在 Task 2 与 Task 4。
- `first_last_frame` / `reference_to_video` refs 不足：必须 hard fail；测试在 Task 2 与 Task 4。

---

### Task 1: 产品 / 架构复核并修正规格

**Files:**
- Modify: `docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md`

**Interfaces:**
- Produces: 修订后的 R5 / R6 判据与复核记录，后续任务以此为准。

- [x] **Step 1: 复核并修正规格**

已修正：
- R5 触发条件改为「节点挂有可发送 ref 且 prompt 出现 canonical slot 或对象引用段」。
- 对象引用段接受 `名称(refKey)=职责` 与 `refKey=职责`。
- R6 在 server 硬门只检 refs 数量，模型能力沿用既有能力矩阵 / adapter。

- [x] **Step 2: 校验配图规范**

Run: `env -u NODE_OPTIONS pnpm --dir <worktree> verify-spec-figures --file docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md`
Expected: 退出码 0，0 错误 0 警告。

---

### Task 2: shared 槽位纯函数与单测

**Files:**
- Create: `packages/shared/src/videoPromptSlotContract.ts`
- Create: `packages/shared/src/videoPromptSlotContract.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Produces:
  - `analyzeVideoPromptSlotContract(prompt: string, refs: GenerationRefPayload[]): VideoPromptSlotAnalysis`
  - `validateVideoPromptSlotContract(input: { prompt: string; refs: GenerationRefPayload[]; videoMode?: string }): VideoPromptSlotVerdict`
- Consumes: `GenerationRefPayload` from `./nodeRefs`

- [ ] **Step 1: Write failing test**

Create `packages/shared/src/videoPromptSlotContract.test.ts` with exactly these cases:

```ts
import { describe, expect, it } from 'vitest'
import type { GenerationRefPayload } from './nodeRefs'
import { validateVideoPromptSlotContract } from './videoPromptSlotContract'

const refs = (): GenerationRefPayload[] => [
  { refKey: 'I1', mediaType: 'image', label: '角色A' },
  { refKey: 'I2', mediaType: 'image', label: '角色B' },
  { refKey: 'I3', mediaType: 'image', label: '场景C' },
  { refKey: 'V1', mediaType: 'video', label: '参考视频' },
  { refKey: 'A1', mediaType: 'audio', label: '参考音频' },
  { refKey: 'T1', mediaType: 'text', label: '参考文案' },
]

const objectSection = [
  '对象引用段',
  '角色A(I1)=身份锚点：五官/发型/服装',
  '角色B(I2)=身份锚点：五官/发型/服装',
  '场景C(I3)=定场：布局/主光方向',
  '参考视频(V1)=运镜参考：仅节奏',
  '参考音频(A1)=声音：角色B台词音色',
  '',
].join('\n')

describe('validateVideoPromptSlotContract', () => {
  it('accepts canonical object section', () => {
    const prompt = `${objectSection}\n镜头：I1 把道具递给 I2。`
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })

  it('accepts short form rows in object section', () => {
    const prompt = [
      '对象引用段',
      'I1=身份锚点',
      'V1=运镜参考',
      'A1=声音参考',
      '',
      '镜头：I1 看向 V1。',
    ].join('\n')
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })

  it('rejects orphan slot', () => {
    const prompt = `${objectSection.replace('角色A(I1)', '角色A(I9)')}\n镜头：I9 动作。`
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_ref_slots')
    expect(verdict.analysis.orphanSlots).toContain('I9')
  })

  it('rejects wrong media type slot', () => {
    const prompt = '对象引用段\n参考视频(V1)=运镜参考\n镜头：V1 运镜。'
    const malformed = [{ refKey: 'V1', mediaType: 'image' as const, label: '坏数据' }]
    const verdict = validateVideoPromptSlotContract({ prompt, refs: malformed })
    expect(verdict.ok).toBe(false)
    expect(verdict.analysis.wrongTypeSlots).toContain('V1')
  })

  it('rejects T1 as model-visible reference', () => {
    const prompt = `${objectSection}\n台词：参考文案(T1)。`
    const verdict = validateVideoPromptSlotContract({ prompt, refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.analysis.textSlots).toContain('T1')
  })

  it('rejects bare chip ref and name-at-key mix', () => {
    const bare = validateVideoPromptSlotContract({ prompt: `${objectSection}\n@I1 做动作。`, refs: refs() })
    expect(bare.ok).toBe(false)
    expect(bare.analysis.forbiddenChipRefs).toContain('@I1')
    const mixed = validateVideoPromptSlotContract({ prompt: `${objectSection}\n角色A@I1 做动作。`, refs: refs() })
    expect(mixed.ok).toBe(false)
    expect(mixed.analysis.forbiddenChipRefs).toContain('@I1')
  })

  it('rejects slot claim without object section', () => {
    const verdict = validateVideoPromptSlotContract({ prompt: '镜头：I1 做动作。', refs: refs() })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('missing_object_slot_section')
  })

  it('allows ordinary prompt without slot claim', () => {
    const verdict = validateVideoPromptSlotContract({ prompt: '一只狼在雪地里奔跑。', refs: [] })
    expect(verdict.ok).toBe(true)
  })

  it('rejects first_last_frame with only one image ref', () => {
    const oneImage = refs().filter((r) => r.refKey === 'I1')
    const prompt = '对象引用段\n角色A(I1)=身份锚点\n镜头：I1 做动作。'
    const verdict = validateVideoPromptSlotContract({ prompt, refs: oneImage, videoMode: 'first_last_frame' })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_mode_or_capability')
  })

  it('rejects reference_to_video with text ref only', () => {
    const prompt = `${objectSection}\n台词：T1。`
    const verdict = validateVideoPromptSlotContract({
      prompt,
      refs: [{ refKey: 'T1', mediaType: 'text', label: '文案' }],
      videoMode: 'reference_to_video',
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('invalid_ref_slots')
  })

  it('ignores CRLF and full-width punctuation', () => {
    const prompt = `${objectSection.replace(/\n/g, '\r\n')}\r\n镜头：I1，I2。`
    expect(validateVideoPromptSlotContract({ prompt, refs: refs() }).ok).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```bash
source ~/.nvm/nvm.sh && nvm use 24 && env -u NODE_OPTIONS pnpm --dir <worktree> --filter @lnkpi/shared exec vitest run src/videoPromptSlotContract.test.ts --maxWorkers=1 --no-file-parallelism
```
Expected: FAIL because `./videoPromptSlotContract` does not exist.

- [ ] **Step 3: Write minimal implementation**

Create `packages/shared/src/videoPromptSlotContract.ts`:

```ts
import type { GenerationRefPayload } from './nodeRefs'

export type VideoSlotReason =
  | 'invalid_ref_slots'
  | 'missing_object_slot_section'
  | 'invalid_mode_or_capability'

export interface VideoPromptSlotAnalysis {
  slots: string[]
  objectSectionSlots: string[]
  orphanSlots: string[]
  wrongTypeSlots: string[]
  textSlots: string[]
  forbiddenChipRefs: string[]
  hasObjectSection: boolean
  hasSlotClaim: boolean
}

export interface VideoPromptSlotVerdict {
  ok: boolean
  reason?: VideoSlotReason
  message?: string
  analysis: VideoPromptSlotAnalysis
}

const PREFIX_TO_MEDIA: Record<string, GenerationRefPayload['mediaType']> = {
  I: 'image',
  V: 'video',
  A: 'audio',
  T: 'text',
}

const PAREN_SLOT = /\(([IVAT])(\d+)\)/g
const BARE_SLOT = /(?<![A-Za-z@(])([IVAT])(\d+)(?![A-Za-z0-9)])/g
const CHIP_REF = /@([IVAT])(\d+)/g
const OBJECT_HEADER = /^对象引用段[:：]?\s*$/
const SECTION_STOP = /^(Frame lock|Subject lock|Camera|Action|环境次运动|Prohibitions|镜头|约束)[:：]?\s*$/i
const OBJECT_ROW = /^(?:[^(]*\()?([IVAT])(\d+)\)?\s*=\s*(\S.*)$/

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

function normalize(prompt: string): string {
  return String(prompt ?? '').replace(/\r\n?/g, '\n')
}

function collectSlots(prompt: string): string[] {
  const slots: string[] = []
  for (const match of prompt.matchAll(PAREN_SLOT)) slots.push(`${match[1]}${match[2]}`)
  for (const match of prompt.matchAll(BARE_SLOT)) slots.push(`${match[1]}${match[2]}`)
  return unique(slots)
}

function collectChipRefs(prompt: string): string[] {
  return unique([...prompt.matchAll(CHIP_REF)].map((match) => `@${match[1]}${match[2]}`))
}

function collectObjectSection(prompt: string): { hasObjectSection: boolean; slots: string[] } {
  let hasObjectSection = false
  const slots: string[] = []
  let inSection = false
  for (const rawLine of normalize(prompt).split('\n')) {
    const line = rawLine.trim()
    if (OBJECT_HEADER.test(line)) {
      hasObjectSection = true
      inSection = true
      continue
    }
    if (!inSection) continue
    if (!line || SECTION_STOP.test(line)) break
    const match = OBJECT_ROW.exec(line)
    if (match) slots.push(`${match[1]}${match[2]}`)
  }
  return { hasObjectSection, slots: unique(slots) }
}

export function analyzeVideoPromptSlotContract(
  prompt: string,
  refs: GenerationRefPayload[],
): VideoPromptSlotAnalysis {
  const text = normalize(prompt)
  const slots = collectSlots(text)
  const chipRefs = collectChipRefs(text)
  const section = collectObjectSection(text)
  const refMap = new Map(refs.map((ref) => [ref.refKey, ref.mediaType]))

  const orphanSlots = slots.filter((slot) => !refMap.has(slot))
  const wrongTypeSlots = slots.filter((slot) => {
    const mediaType = refMap.get(slot)
    return mediaType !== undefined && PREFIX_TO_MEDIA[slot[0] ?? ''] !== mediaType
  })

  return {
    slots,
    objectSectionSlots: section.slots,
    orphanSlots,
    wrongTypeSlots,
    textSlots: slots.filter((slot) => slot.startsWith('T')),
    forbiddenChipRefs: chipRefs,
    hasObjectSection: section.hasObjectSection,
    hasSlotClaim: slots.length > 0 || chipRefs.length > 0 || section.hasObjectSection,
  }
}

export function validateVideoPromptSlotContract(input: {
  prompt: string
  refs: GenerationRefPayload[]
  videoMode?: string
}): VideoPromptSlotVerdict {
  const analysis = analyzeVideoPromptSlotContract(input.prompt, input.refs)
  const fail = (reason: VideoSlotReason, message: string): VideoPromptSlotVerdict => ({
    ok: false,
    reason,
    message,
    analysis,
  })

  if (analysis.textSlots.length > 0) {
    return fail('invalid_ref_slots', `T 槽位 ${analysis.textSlots.join('、')} 不会送达视频模型，请把文本直接写进 prompt`)
  }
  if (analysis.forbiddenChipRefs.length > 0) {
    return fail('invalid_ref_slots', `${analysis.forbiddenChipRefs.join('、')} 是侧栏芯片 key，不是画布引用，请改成 名称(I1) 并确认画布连线`)
  }
  if (analysis.orphanSlots.length > 0) {
    return fail('invalid_ref_slots', `${analysis.orphanSlots.join('、')} 未在节点 ref 中找到，请先绑定参考或修正 prompt`)
  }
  if (analysis.wrongTypeSlots.length > 0) {
    return fail('invalid_ref_slots', `${analysis.wrongTypeSlots.join('、')} 的槽位类型与真实 ref 不匹配`)
  }
  if (analysis.hasSlotClaim && !analysis.hasObjectSection) {
    return fail('missing_object_slot_section', '缺少对象引用段，请写 对象名(refKey)=职责，一槽一职')
  }
  if (analysis.hasObjectSection && analysis.objectSectionSlots.length === 0) {
    return fail('missing_object_slot_section', '对象引用段为空，请至少写一行 对象名(refKey)=职责')
  }
  const missingFromSection = analysis.slots.filter((slot) => !analysis.objectSectionSlots.includes(slot))
  if (missingFromSection.length > 0) {
    return fail('missing_object_slot_section', `对象引用段缺少 ${missingFromSection.join('、')} 的职责说明`)
  }

  const imageRefs = input.refs.filter((ref) => ref.mediaType === 'image').length
  const sendableRefs = input.refs.filter((ref) => ref.mediaType !== 'text').length
  if (input.videoMode === 'first_last_frame' && imageRefs < 2) {
    return fail('invalid_mode_or_capability', 'first_last_frame 至少需要两张 image ref')
  }
  if (input.videoMode === 'reference_to_video' && sendableRefs < 1) {
    return fail('invalid_mode_or_capability', 'reference_to_video 至少需要一张 image/video/audio ref')
  }

  return { ok: true, analysis }
}
```

Modify `packages/shared/src/index.ts` by adding after `export * from './nodeRefs'`:

```ts
export * from './videoPromptSlotContract'
```

- [ ] **Step 4: Run test to verify it passes**

Run: same command as Step 2.
Expected: PASS, 11 tests.

- [ ] **Step 5: No commit**

Do not commit. User authorized implementation only, not commit/PR.

---

### Task 3: runtime 工具描述与 after_tool 纠偏

**Files:**
- Modify: `services/pi-runtime/src/tools/canvas-write.ts`
- Modify: `services/pi-runtime/src/tools/video-prompt-contract.ts`
- Modify: `services/pi-runtime/src/tools/video-prompt-contract.test.ts`

**Interfaces:**
- Consumes: no new shared import in runtime; text-only reminder.
- Produces: four-mode `video_mode` description and expanded reminder text.

- [ ] **Step 1: Write failing test**

Append to `video-prompt-contract.test.ts`:

```ts
test('纠偏文本明确对象引用段、canonical 短标签与 @I1 区分', () => {
  assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /对象引用段/)
  assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /\(I1\)/)
  assert.match(VIDEO_MOTION_CONTRACT_REMINDER, /@I1/)
})
```

Add a static test file `services/pi-runtime/src/tools/video-mode-contract.test.ts`:

```ts
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('set_node_generation_params exposes all four video modes', () => {
  const source = readFileSync(new URL('./canvas-write.ts', import.meta.url), 'utf8')
  for (const mode of [
    'text_to_video',
    'image_to_video',
    'first_last_frame',
    'reference_to_video',
  ]) {
    assert.ok(source.includes(mode), `missing video mode: ${mode}`)
  }
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run:
```bash
source ~/.nvm/nvm.sh && nvm use 24 && env -u NODE_OPTIONS pnpm --dir <worktree> --filter @pi-lnk/pi-runtime test
```
Expected: FAIL on the two new assertions/modes.

- [ ] **Step 3: Minimal implementation**

In `canvas-write.ts`, replace the `video_mode` description string with:

```ts
"video node: text_to_video | image_to_video | first_last_frame | reference_to_video. first_last_frame needs two image refs; reference_to_video needs a model with reference support and at least one image/video/audio ref"
```

In `video-prompt-contract.ts`, replace `VIDEO_MOTION_CONTRACT_REMINDER` with:

```ts
export const VIDEO_MOTION_CONTRACT_REMINDER =
  "【视频 prompt 契约】有参考时先写对象引用段：每行 名称(refKey)=职责，一槽一职，例如 角色A(I1)=身份锚点/场景C(I3)=定场/参考视频(V1)=运镜；" +
  "(I1) 是画布 refKey，@I1 是侧栏芯片 key，不要混写，T1 不进视频模型。" +
  "随后只写运动：① 一个运镜（方向与速度）② 一个主体主导动作 ③ 必要环境次运动 ④ 禁止项（变形/新增物体/崩坏）。" +
  "检查 prompt 是否复述静帧外观，若是请在 propose 前用 upsert_media_node 改写为纯运动描述。";
```

- [ ] **Step 4: Run tests to verify they pass**

Run: same command as Step 2.
Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 4: server 强制 QA 闸门

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`
- Create: `apps/server/src/agent/agent-canvas-tools.slot-gate.test.ts`

**Interfaces:**
- Consumes: `validateVideoPromptSlotContract` from `@lnkpi/shared`.
- Produces: `proposeGeneration` returns `confirmed:false` with reasons `invalid_ref_slots`, `missing_object_slot_section`, `invalid_mode_or_capability`.

- [ ] **Step 1: Write failing test**

Create `apps/server/src/agent/agent-canvas-tools.slot-gate.test.ts` using the same Nest testing-module setup as `proposal-epoch.test.ts`, with these assertions:

```ts
it('rejects orphan slot before status transition', async () => {
  videoNode({ prompt: '对象引用段\n角色A(I9)=身份锚点\n镜头：I9 动作。' })
  const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
  expect(result).toMatchObject({ confirmed: false, reason: 'invalid_ref_slots' })
  expect(canvas.nodes[0]?.data?.status).toBe('draft')
})

it('rejects bare @I1 chip ref', async () => {
  videoNode({ prompt: '对象引用段\n角色A(I1)=身份锚点\n镜头：@I1 动作。', localRefs: [imageRef('I1')] })
  const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
  expect(result).toMatchObject({ confirmed: false, reason: 'invalid_ref_slots' })
})

it('rejects slot claim without object section', async () => {
  videoNode({ prompt: '镜头：I1 做动作。', localRefs: [imageRef('I1')] })
  const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
  expect(result).toMatchObject({ confirmed: false, reason: 'missing_object_slot_section' })
})

it('allows ordinary prompt without slot claim', async () => {
  videoNode({ prompt: '一只狼在雪地里奔跑。' })
  const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
  expect('summary' in result).toBe(true)
})
```

Test helpers:

```ts
const imageRef = (id: string) => ({
  id,
  mediaType: 'image' as const,
  sourceKind: 'upload' as const,
  label: id,
  url: 'https://example.com/a.png',
})

const videoNode = (data: Record<string, unknown>) => {
  canvas = {
    nodes: [{
      id: 'video-1',
      type: 'video',
      position: { x: 0, y: 0 },
      data: { prompt: '默认', status: 'draft', ...data },
    }],
    edges: [],
  }
}
```

- [ ] **Step 2: Run test to verify it fails**

Run:
```bash
source ~/.nvm/nvm.sh && nvm use 24 && env -u NODE_OPTIONS pnpm --dir <worktree> --filter @lnkpi/server exec vitest run src/agent/agent-canvas-tools.slot-gate.test.ts --maxWorkers=1 --no-file-parallelism
```
Expected: FAIL because gate is not wired.

- [ ] **Step 3: Minimal implementation**

In `apps/server/src/agent/agent-canvas-tools.service.ts`:

1. Add import near other shared imports:

```ts
import { validateVideoPromptSlotContract } from '@lnkpi/shared'
```

2. Extend the `proposeGeneration` return union:

```ts
| { confirmed: false; reason: 'invalid_ref_slots' | 'missing_object_slot_section' | 'invalid_mode_or_capability'; message: string }
```

3. Insert immediately after the existing `missing_refs` block and before `const title = nodeTitle(node) || undefined`:

```ts
if (node.type === 'video') {
  const refs = resolveNodeRefs({
    targetNodeId: node.id,
    targetType: String(node.type),
    nodes: canvas.nodes,
    edges: canvas.edges,
    localRefs: (node.data?.localRefs as LocalRefBinding[] | undefined) ?? [],
    refOrder: (node.data?.refOrder as string[]) ?? [],
  })
    .filter((r) => !r.stale)
    .map((r) => ({
      refKey: r.refKey,
      mediaType: r.mediaType,
      label: r.label,
      text: r.payload.text,
      url: r.payload.url,
    }))

  const verdict = validateVideoPromptSlotContract({
    prompt,
    refs,
    videoMode: typeof node.data?.videoMode === 'string' ? node.data.videoMode : undefined,
  })
  if (!verdict.ok && verdict.reason && verdict.message) {
    return { confirmed: false, reason: verdict.reason, message: verdict.message }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: same command as Step 2.
Expected: PASS, 4 tests.

- [ ] **Step 5: Run related server tests**

Run:
```bash
source ~/.nvm/nvm.sh && nvm use 24 && env -u NODE_OPTIONS pnpm --dir <worktree> --filter @lnkpi/server exec vitest run src/agent/agent-canvas-tools.proposal-epoch.test.ts src/agent/agent-canvas-tools.slot-gate.test.ts --maxWorkers=1 --no-file-parallelism
```
Expected: PASS.

- [ ] **Step 6: No commit**

Do not commit.

---

### Task 5: skill 文案与 prompt-registry 护栏

**Files:**
- Modify: `skills/drama-storyboard/SKILL.md`
- Modify: `skills/drama-motion-video/SKILL.md`
- Modify: `skills/drama-qc-review/SKILL.md`
- Modify: `prompt-registry/rules/sidebar_vision.tail.md`
- Modify: `prompt-registry/rules/media_tool_policy.md`

**Interfaces:**
- Consumes: canonical label rules from spec.
- Produces: skill-level contract, not machine schema.

- [ ] **Step 1: Write a failing contract test**

Create `scripts/verify-reference-slot-docs.ts` as a small text assertion script:

```ts
import { readFileSync } from 'node:fs'
const root = process.cwd()
const checks: Array<[string, string[]]> = [
  ['skills/drama-storyboard/SKILL.md', ['对象引用段', '角色A(I1)', '场景C(I3)', '道具E(I4)']],
  ['skills/drama-motion-video/SKILL.md', ['对象引用段', '(I1)', '@I1 是侧栏芯片', 'T1 不进视频模型']],
  ['skills/drama-qc-review/SKILL.md', ['invalid_ref_slots', 'missing_object_slot_section', 'invalid_mode_or_capability']],
  ['prompt-registry/rules/sidebar_vision.tail.md', ['@I1', '(I1)']],
  ['prompt-registry/rules/media_tool_policy.md', ['@I1', '(I1)']],
]
const missing: string[] = []
for (const [file, needles] of checks) {
  const text = readFileSync(`${root}/${file}`, 'utf8')
  for (const needle of needles) {
    if (!text.includes(needle)) missing.push(`${file}: ${needle}`)
  }
}
if (missing.length) {
  console.error(missing.join('\n'))
  process.exit(1)
}
console.log('reference slot docs contract OK')
```

Add package script to root `package.json`:

```json
"verify-reference-slot-docs": "npx tsx scripts/verify-reference-slot-docs.ts"
```

- [ ] **Step 2: Run verifier to confirm it fails**

Run: `env -u NODE_OPTIONS pnpm --dir <worktree> verify-reference-slot-docs`
Expected: FAIL listing missing needles.

- [ ] **Step 3: Apply docs edits**

Edit the three skills per spec §9.1 and the two prompt-registry files per spec §9.3. Keep version notes accurate:

- `drama-storyboard`: add 0.3.0 change record.
- `drama-motion-video`: add 0.2.0 change record.
- `drama-qc-review`: add change record line consistent with its existing style.

- [ ] **Step 4: Run verifier to confirm it passes**

Run: `env -u NODE_OPTIONS pnpm --dir <worktree> verify-reference-slot-docs`
Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 6: full verification and handoff

**Files:**
- No new production files.

**Interfaces:**
- Consumes: all previous tasks.

- [ ] **Step 1: Run focused tests**

```bash
source ~/.nvm/nvm.sh && nvm use 24
env -u NODE_OPTIONS pnpm --dir <worktree> --filter @lnkpi/shared exec vitest run src/videoPromptSlotContract.test.ts --maxWorkers=1 --no-file-parallelism
env -u NODE_OPTIONS pnpm --dir <worktree> --filter @pi-lnk/pi-runtime test
env -u NODE_OPTIONS pnpm --dir <worktree> --filter @lnkpi/server exec vitest run src/agent/agent-canvas-tools.proposal-epoch.test.ts src/agent/agent-canvas-tools.slot-gate.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: all PASS.

- [ ] **Step 2: Run static verification**

```bash
env -u NODE_OPTIONS pnpm --dir <worktree> verify-spec-figures --file docs/superpowers/specs/2026-12-01-reference-slot-prompt-design.md
env -u NODE_OPTIONS pnpm --dir <worktree> verify-reference-slot-docs
git -C <worktree> diff --check
git -C <worktree> status --short
```

Expected: exit 0; status shows only intended files.

- [ ] **Step 3: final review**

Review the whole diff against the spec and this plan. Record findings. Do not merge, push, deploy, or run production取证.

- [ ] **Step 4: no commit**

Do not commit; report uncommitted branch state to user.
