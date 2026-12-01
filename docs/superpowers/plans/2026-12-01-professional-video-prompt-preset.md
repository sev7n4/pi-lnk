# Professional Video Prompt Preset Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为视频节点建立可审计的专业提示词模板体系：五类基础 preset 每次视频必选，长镜头追加时间分段，server 结构硬门 fail-closed，runtime 软提醒提升语义质量。

**Architecture:** 在 shared 新建静态 catalog + 纯函数 contract；agent 通过专用 `set_video_prompt_preset` 工具把 preset ID 写入 `node.data.videoPromptPreset`；`proposeGeneration` 在既有 `videoPromptSlotContract` 之后接 preset 硬门；runtime after_tool 追加语义质量提醒。

**Tech Stack:** TypeScript、Vitest、Node test runner（pi-runtime）、NestJS DTO/ValidationPipe、TypeBox tools、Mermaid spec、tsx 文档校验脚本。

**Spec:** `docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md`

## Global Constraints

- 分支：`feat/professional-video-prompt-preset`；worktree：`.worktrees/professional-video-prompt-preset`；基线：远端 master `a055c1503ce3068a72c78913896fea60e93a03ff`。
- 未经单独授权，不 commit、不 push、不 PR、不合并、不部署、不做生产取证。
- 先写失败测试并观察 RED，再写实现；所有新增纯函数与端点必须有测试。
- 不修改 prompt-registry 正文、不修改 `videoSettings`、不新增 web UI、不引入 prompt-mode / LLM 重试。
- 只改 3 个 skills：`drama-motion-video`、`drama-storyboard`、`drama-qc-review`。
- 本机测试必须 `export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH` 且 `env -u NODE_OPTIONS ... --maxWorkers=1 --no-file-parallelism`（pi-runtime 用 node test runner，不加 vitest 参数）。
- 新增 reason 必须是 `invalid_prompt_preset`、`missing_prompt_preset_marker`、`invalid_time_segments`、`incompatible_preset_combination`。
- `videoPromptSlotContract` 必须先执行；其失败优先于 preset 失败。

## Review Focus

- 已有视频节点没有 `videoPromptPreset`：必须 hard fail 为 `invalid_prompt_preset`，不得静默补默认模板、不得进入 `pending_confirm`。测试：server propose 缺 preset。
- `auto` 未落地或落地值不在 catalog：必须 hard fail；不得把裸 `auto` 写进 marker。测试：contract auto 无 resolved、auto→非法值。
- marker 只写在 prompt 中但节点 preset 不一致：必须 hard fail；不得只做字符串包含。测试：`assertPromptHasPresetMarkers` marker 与 preset 不一致。
- 长镜头时长来自 `node.data.videoSettings.duration`：8 秒且 continuousTake 缺分段必须拒绝，5 秒写分段也必须拒绝。测试：contract 时间段边界与 server propose。
- 新增工具进入 runtime write 核心链路但不应吞掉现有工具：tiering 白名单和工具数量断言必须更新并通过。测试：runtime tiering 与 canvas-write 测试。

---

### Task 1: shared catalog

**Files:**
- Create: `packages/shared/src/videoPromptPresetCatalog.ts`
- Test: `packages/shared/src/videoPromptPresetCatalog.test.ts`

**Interfaces:**
- Consumes: spec §4 label 与枚举清单。
- Produces: `VIDEO_PROMPT_STYLE_PRESETS`、`VIDEO_PROMPT_COLOR_PRESETS`、`VIDEO_PROMPT_COMPOSITION_PRESETS`、`VIDEO_PROMPT_RHYTHM_PRESETS`、`VIDEO_PROMPT_CAMERA_BODIES`、`VIDEO_PROMPT_CAMERA_LENSES`、`VIDEO_PROMPT_CAMERA_FOCALS`、`VIDEO_PROMPT_CAMERA_APERTURES`、`VideoPromptPresetEntry`、`listVideoPromptPresets()`、`getVideoPromptPresetById()`。

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from 'vitest'
import {
  VIDEO_PROMPT_STYLE_PRESETS,
  VIDEO_PROMPT_COLOR_PRESETS,
  VIDEO_PROMPT_COMPOSITION_PRESETS,
  VIDEO_PROMPT_RHYTHM_PRESETS,
  VIDEO_PROMPT_CAMERA_BODIES,
  VIDEO_PROMPT_CAMERA_LENSES,
  VIDEO_PROMPT_CAMERA_FOCALS,
  VIDEO_PROMPT_CAMERA_APERTURES,
} from './videoPromptPresetCatalog'

describe('video prompt preset catalog', () => {
  it('keeps spec counts', () => {
    expect(VIDEO_PROMPT_STYLE_PRESETS).toHaveLength(14)
    expect(VIDEO_PROMPT_COLOR_PRESETS).toHaveLength(16)
    expect(VIDEO_PROMPT_COMPOSITION_PRESETS).toHaveLength(12)
    expect(VIDEO_PROMPT_RHYTHM_PRESETS).toHaveLength(9)
    expect(VIDEO_PROMPT_CAMERA_BODIES).toHaveLength(10)
    expect(VIDEO_PROMPT_CAMERA_LENSES).toHaveLength(11)
    expect(VIDEO_PROMPT_CAMERA_FOCALS).toHaveLength(8)
    expect(VIDEO_PROMPT_CAMERA_APERTURES).toHaveLength(4)
  })

  it('keeps ids and labels unique', () => {
    const all = [
      ...VIDEO_PROMPT_STYLE_PRESETS,
      ...VIDEO_PROMPT_COLOR_PRESETS,
      ...VIDEO_PROMPT_COMPOSITION_PRESETS,
      ...VIDEO_PROMPT_RHYTHM_PRESETS,
    ]
    expect(new Set(all.map((p) => p.id)).size).toBe(all.length)
    expect(new Set(all.map((p) => p.label)).size).toBe(all.length)
  })

  it('gives every preset actionable fields', () => {
    const all = [
      ...VIDEO_PROMPT_STYLE_PRESETS,
      ...VIDEO_PROMPT_COLOR_PRESETS,
      ...VIDEO_PROMPT_COMPOSITION_PRESETS,
      ...VIDEO_PROMPT_RHYTHM_PRESETS,
    ]
    for (const preset of all) {
      expect(preset.promptScaffold.length).toBeGreaterThan(8)
      expect(preset.negativeScaffold.length).toBeGreaterThan(4)
      expect(preset.useWhen.length).toBeGreaterThan(4)
      expect(preset.example.length).toBeGreaterThan(4)
      expect(preset.marker).toBe(`[${preset.label}]`)
    }
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec vitest run src/videoPromptPresetCatalog.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: FAIL，`videoPromptPresetCatalog` 模块不存在。

- [ ] **Step 3: Write minimal implementation**

Create `packages/shared/src/videoPromptPresetCatalog.ts` with this shape:

```ts
export type VideoPromptPresetDimension = 'style' | 'color' | 'composition' | 'rhythm'

export interface VideoPromptPresetEntry {
  id: string
  label: string
  promptScaffold: string
  negativeScaffold: string
  useWhen: string
  example: string
  marker: string
}

export const VIDEO_PROMPT_AUTO = 'auto'

export const VIDEO_PROMPT_STYLE_LABELS = [
  '古偶仙侠风', '武侠江湖风', '新中式美学风', '民国谍战风', '港风复古风', '年代怀旧风', '都市精英风',
  '中式民俗怪谈风', '高美感风', '末日废土风', '3D国漫风', '2D国风动画风', '国风经典美术片风', '粘土动画风',
] as const

export const VIDEO_PROMPT_COLOR_LABELS = [
  '暗黑绿色调', '清冷蓝色调', '月光蓝色调', '暖阳金色色调', '荒原燃烧色调', '暗红夜幕色调', '粉紫暮色调',
  '暖沙褐色调', '黑白光影色调', '红金迷醉色调', '复古红绿色调', '朦胧霓虹色调', '马卡龙色调',
  '红蓝幻境色调', '蓝紫流金色调', '缤纷糖果色调',
] as const

export const VIDEO_PROMPT_COMPOSITION_LABELS = [
  '三分法构图', '中心对称构图', '对角线构图', '十字形构图', 'L形构图', 'S形构图', '圆形构图',
  '金字塔构图', '放射线构图', '黄金螺旋构图', '框架构图', '水平线构图',
] as const

export const VIDEO_PROMPT_RHYTHM_LABELS = [
  '一镜到底', '舒缓平稳', '多景别交替', '蒙太奇快切', '升格变速', '抽帧拖影', '正反交替', '渐进加速', '交叉剪辑',
] as const

export const VIDEO_PROMPT_CAMERA_BODIES = [
  'Sony Venice', 'Arri Alexa35', 'Arri Alexa65', 'Red V-Raptor', 'Panavision DXL2', 'Arricam LT',
  'Arriflex 435', 'IMAX Keighley', 'IMAX film camera', 'auto',
] as const

export const VIDEO_PROMPT_CAMERA_LENSES = [
  'Zeiss Ultra Prime', 'Cooke SF 1.8x', 'Canon K-35', 'Cooke S4', 'Cooke Panchro', 'Arri Signature Prime',
  'Helios', 'Panavision C-series', 'Panavision Primo', 'Hawk Class X', 'auto',
] as const

export const VIDEO_PROMPT_CAMERA_FOCALS = ['8mm', '14mm', '24mm', '35mm', '50mm', '75mm', '125mm', 'auto'] as const
export const VIDEO_PROMPT_CAMERA_APERTURES = ['f/1.4', 'f/4', 'f/11', 'auto'] as const
```

Build presets from label arrays with `id` = `${dimension}-${index + 1}` and dimension-specific scaffold text. Every preset must have non-empty `promptScaffold`, `negativeScaffold`, `useWhen`, `example`, and `marker = '[' + label + ']'`. Implement:

```ts
export function listVideoPromptPresets(dimension: VideoPromptPresetDimension): readonly VideoPromptPresetEntry[]
export function getVideoPromptPresetById(dimension: VideoPromptPresetDimension, id: string): VideoPromptPresetEntry | undefined
```

- [ ] **Step 4: Run test to verify it passes**

Run the Task 1 Step 2 command. Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit. User has not authorized commit/push.

---

### Task 2: shared contract

**Files:**
- Create: `packages/shared/src/videoPromptPresetContract.ts`
- Create: `packages/shared/src/videoPromptPresetContract.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**
- Consumes: `VideoPromptPresetEntry` and catalog arrays from Task 1.
- Produces: `VideoPromptPresetData`, `VideoPromptPresetReason`, `validateVideoPromptPreset()`, `resolveVideoPromptPreset()`, `expectedPresetMarkers()`, `assertPromptHasPresetMarkers()`.

- [ ] **Step 1: Write the failing tests**

Create `packages/shared/src/videoPromptPresetContract.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  assertPromptHasPresetMarkers,
  expectedPresetMarkers,
  resolveVideoPromptPreset,
  validateVideoPromptPreset,
  type VideoPromptPresetData,
} from './videoPromptPresetContract'

const preset = (): VideoPromptPresetData => ({
  style: { id: 'style-05', resolved: '港风复古风' },
  color: { id: 'color-11', resolved: '复古红绿色调' },
  composition: { id: 'composition-01', resolved: '三分法构图' },
  rhythm: { id: 'rhythm-01', resolved: '一镜到底' },
  camera: { body: 'Sony Venice', lens: 'Cooke S4', focal: '35mm', aperture: 'f/4' },
  continuousTake: true,
})

describe('validateVideoPromptPreset', () => {
  it('accepts a complete preset', () => {
    expect(validateVideoPromptPreset({ preset: preset(), duration: 5 }).ok).toBe(true)
  })

  it('rejects missing preset', () => {
    expect(validateVideoPromptPreset({ duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects auto without resolved label', () => {
    const p = preset()
    p.style = { id: 'auto', resolved: '' }
    expect(validateVideoPromptPreset({ preset: p, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects auto resolved label outside catalog', () => {
    const p = preset()
    p.color = { id: 'auto', resolved: '冷蓝高对比' }
    expect(validateVideoPromptPreset({ preset: p, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('rejects bare camera auto', () => {
    const p = preset()
    p.camera.body = 'auto'
    expect(validateVideoPromptPreset({ preset: p, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_prompt_preset',
    })
  })

  it('requires continuous time segments for 8s continuous take', () => {
    expect(validateVideoPromptPreset({ preset: preset(), duration: 8 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('rejects time segments on short shots', () => {
    const p = preset()
    p.timeSegments = [{ startSec: 0, endSec: 5, action: 'one action' }]
    expect(validateVideoPromptPreset({ preset: p, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'invalid_time_segments',
    })
  })

  it('rejects conflict rhythm with continuous take', () => {
    const p = preset()
    p.rhythm = { id: 'rhythm-04', resolved: '蒙太奇快切' }
    expect(validateVideoPromptPreset({ preset: p, duration: 5 })).toMatchObject({
      ok: false,
      reason: 'incompatible_preset_combination',
    })
  })
})

describe('expectedPresetMarkers and assertPromptHasPresetMarkers', () => {
  it('builds expected markers including auto resolution', () => {
    const p = preset()
    p.style = { id: 'auto', resolved: '都市精英风' }
    expect(expectedPresetMarkers(p)).toContain('[风格=auto→都市精英风]')
  })

  it('accepts a prompt with all markers', () => {
    const p = preset()
    const prompt = expectedPresetMarkers(p).join('\n')
    expect(assertPromptHasPresetMarkers({ prompt, preset: p }).ok).toBe(true)
  })

  it('rejects missing marker', () => {
    const p = preset()
    const prompt = expectedPresetMarkers(p).slice(0, -1).join('\n')
    expect(assertPromptHasPresetMarkers({ prompt, preset: p })).toMatchObject({
      ok: false,
      reason: 'missing_prompt_preset_marker',
    })
  })

  it('rejects marker inconsistent with preset', () => {
    const p = preset()
    const prompt = expectedPresetMarkers(p).join('\n').replace('[风格=港风复古风]', '[风格=武侠江湖风]')
    expect(assertPromptHasPresetMarkers({ prompt, preset: p })).toMatchObject({
      ok: false,
      reason: 'missing_prompt_preset_marker',
    })
  })
})

describe('resolveVideoPromptPreset', () => {
  it('returns blocks and markers', () => {
    const resolved = resolveVideoPromptPreset(preset())
    expect(resolved.blocks.length).toBe(5)
    expect(resolved.markers.length).toBe(5)
    expect(resolved.blocks[0]).toContain('港风复古风')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec vitest run src/videoPromptPresetContract.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: FAIL，模块不存在。

- [ ] **Step 3: Write minimal implementation**

Implement these exact exported signatures in `videoPromptPresetContract.ts`:

```ts
export type VideoPromptPresetReason =
  | 'invalid_prompt_preset'
  | 'missing_prompt_preset_marker'
  | 'invalid_time_segments'
  | 'incompatible_preset_combination'

export interface VideoPromptPresetSlot {
  id: string
  resolved: string
}

export interface VideoPromptPresetData {
  style: VideoPromptPresetSlot
  color: VideoPromptPresetSlot
  composition: VideoPromptPresetSlot
  rhythm: VideoPromptPresetSlot
  camera: { body: string; lens: string; focal: string; aperture: string }
  timeSegments?: Array<{ startSec: number; endSec: number; action: string }>
  continuousTake?: boolean
}

export interface SimpleVerdict {
  ok: boolean
  reason?: VideoPromptPresetReason
  message?: string
}

export function validateVideoPromptPreset(input: {
  preset?: VideoPromptPresetData | null
  duration?: number
}): SimpleVerdict

export function expectedPresetMarkers(preset: VideoPromptPresetData): string[]

export function assertPromptHasPresetMarkers(input: {
  prompt: string
  preset: VideoPromptPresetData
}): SimpleVerdict

export function resolveVideoPromptPreset(preset: VideoPromptPresetData): {
  blocks: string[]
  markers: string[]
  warnings: string[]
}
```

Implementation rules:
- `validateVideoPromptPreset` checks preset existence, four slot objects, concrete ID exists, concrete `resolved === entry.label`, `id='auto'` resolved label exists in dimension labels, camera concrete or `auto→concrete`, time segments, then conflict rhythm.
- Camera concrete lists are catalog arrays filtered to remove `'auto'`.
- Time segments: if `duration >= 8 && continuousTake === true`, require `segments.length > 0`; `segments[0].startSec === 0`; every `next.startSec === previous.endSec`; every `endSec > startSec`; last `endSec === duration`; every `action.trim()` non-empty. If `duration < 8` and segments provided, fail. If `duration >= 8 && continuousTake !== true`, segments may be absent; if provided, same continuity checks apply.
- Conflict rhythm labels: `蒙太奇快切`、`交叉剪辑`、`多景别交替`、`正反交替`.
- `expectedPresetMarkers` returns five markers in order: 风格、配色、构图、节奏、相机. Auto slots use `auto→resolved`. Camera marker joins four slots with `+`.
- `assertPromptHasPresetMarkers` checks each expected marker appears exactly once; any missing or duplicate returns `missing_prompt_preset_marker`.
- `resolveVideoPromptPreset` returns five blocks: `风格：...`, `配色：...`, `构图：...`, `节奏：...`, `相机：...`; use scaffold strings from catalog and include visual-intent language for camera.

Modify `packages/shared/src/index.ts`:

```ts
export * from './videoPromptPresetCatalog'
export * from './videoPromptPresetContract'
```

- [ ] **Step 4: Run test to verify it passes**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec vitest run src/videoPromptPresetCatalog.test.ts src/videoPromptPresetContract.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: PASS，18 tests。

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 3: server preset endpoint and service

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.controller.ts`
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`
- Create: `apps/server/src/agent/video-prompt-preset.service.test.ts`

**Interfaces:**
- Consumes: shared `validateVideoPromptPreset()`, `resolveVideoPromptPreset()`, `VideoPromptPresetData`.
- Produces: `AgentCanvasToolsService.setVideoPromptPreset()` and `POST /agent/internal/set-video-prompt-preset`.

- [ ] **Step 1: Write failing tests**

Create `apps/server/src/agent/video-prompt-preset.service.test.ts` with the same setup pattern as `agent-canvas-tools.slot-gate.test.ts`. Cover:
- valid preset writes `data.videoPromptPreset` and returns `{nodeId, actions, markers}`;
- invalid preset throws `BadRequestException` with `reason: 'invalid_prompt_preset'` and leaves canvas unchanged;
- endpoint returns Nest envelope `{code:0,message:'ok',data}` in controller test if existing controller test pattern makes it cheap; otherwise service test is sufficient and endpoint is verified by static controller test.

Minimum service test assertion:

```ts
const result = await svc.setVideoPromptPreset({ sessionId: 's1', userId: 'u1', nodeId: 'video-1', preset })
expect(result.nodeId).toBe('video-1')
expect(result.markers).toContain('[风格=港风复古风]')
expect(canvas.nodes[0]?.data?.videoPromptPreset).toMatchObject({ style: { id: 'style-05' } })
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec vitest run src/agent/video-prompt-preset.service.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: FAIL，`setVideoPromptPreset` 不存在。

- [ ] **Step 3: Write minimal implementation**

In controller add DTO near `SetNodeGenerationParamsDto`:

```ts
class SetVideoPromptPresetDto {
  @IsString() sessionId!: string
  @IsString() userId!: string
  @IsString() nodeId!: string
  @IsObject() preset!: Record<string, unknown>
}
```

Add endpoint near `set-node-generation-params`:

```ts
@Post('set-video-prompt-preset')
async setVideoPromptPreset(@Body() dto: SetVideoPromptPresetDto) {
  const data = await this.tools.setVideoPromptPreset(dto as unknown as {
    sessionId: string
    userId: string
    nodeId: string
    preset: VideoPromptPresetData
  })
  return { code: 0, message: 'ok', data }
}
```

In service add import of shared functions and method:

```ts
async setVideoPromptPreset(input: {
  sessionId: string
  userId: string
  nodeId: string
  preset: VideoPromptPresetData
}): Promise<{ nodeId: string; actions: CanvasAction[]; markers: string[] }> {
  const session = await this.loadOwnedSession(input.sessionId, input.userId)
  const duration = this.getVideoDuration(session.canvasData, input.nodeId)
  const verdict = validateVideoPromptPreset({ preset: input.preset, duration })
  if (!verdict.ok) throw new BadRequestException({ message: verdict.message, reason: verdict.reason })
  const resolved = resolveVideoPromptPreset(input.preset)
  const actions = [{ type: 'update_node', nodeId: input.nodeId, data: { videoPromptPreset: input.preset } }]
  await this.persist(session.id, actions)
  return { nodeId: input.nodeId, actions, markers: resolved.markers }
}
```

Use the existing `loadOwnedSession`/`persist` helpers exactly as `updateNode`/`setNodeGenerationParams` do. `getVideoDuration` is a small private helper reading `node.data.videoSettings.duration`; if duration is absent, pass `undefined`.

- [ ] **Step 4: Run test to verify it passes**

Run the Task 3 Step 2 command. Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 4: proposeGeneration preset hard gate

**Files:**
- Modify: `apps/server/src/agent/agent-canvas-tools.service.ts`
- Modify: `apps/server/src/agent/agent-canvas-tools.slot-gate.test.ts`
- Create: `apps/server/src/agent/video-prompt-preset-gate.test.ts`

**Interfaces:**
- Consumes: shared preset contract; node data from Task 3.
- Produces: `proposeGeneration` reason union extended with four new reasons.

- [ ] **Step 1: Write failing tests**

Create `apps/server/src/agent/video-prompt-preset-gate.test.ts` with six cases:
- missing preset → `invalid_prompt_preset`, node remains `draft`;
- prompt missing marker → `missing_prompt_preset_marker`;
- 8s continuous take missing segments → `invalid_time_segments`;
- 5s with segments → `invalid_time_segments`;
- `continuousTake=true` + `蒙太奇快切` → `incompatible_preset_combination`;
- valid preset + all markers → `confirmed:true` and `status:'pending_confirm'`.

Representative assertion:

```ts
const result = await svc.proposeGeneration({ sessionId: 's1', userId: 'u1', nodeId: 'video-1' })
expect(result).toMatchObject({ confirmed: false, reason: 'invalid_prompt_preset' })
expect(canvas.nodes[0]?.data?.status).toBe('draft')
```

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec vitest run src/agent/video-prompt-preset-gate.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: FAIL，新 reason 不会出现。

- [ ] **Step 3: Write minimal implementation**

In `proposeGeneration` return union add:

```ts
| 'invalid_prompt_preset'
| 'missing_prompt_preset_marker'
| 'invalid_time_segments'
| 'incompatible_preset_combination'
```

Inside `if (node.type === 'video')`, immediately after existing slot verdict fail-fast:

```ts
const preset = data.videoPromptPreset as VideoPromptPresetData | undefined
const presetDuration = Number(data.videoSettings?.duration)
const presetVerdict = validateVideoPromptPreset({
  preset,
  duration: Number.isFinite(presetDuration) ? presetDuration : undefined,
})
if (!presetVerdict.ok && presetVerdict.reason && presetVerdict.message) {
  return { confirmed: false, reason: presetVerdict.reason, message: presetVerdict.message }
}
const markerVerdict = assertPromptHasPresetMarkers({ prompt, preset: preset as VideoPromptPresetData })
if (!markerVerdict.ok && markerVerdict.reason && markerVerdict.message) {
  return { confirmed: false, reason: markerVerdict.reason, message: markerVerdict.message }
}
```

Do not move this block after B1 status guard or epoch/summary logic.

- [ ] **Step 4: Run test to verify it passes**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec vitest run src/agent/video-prompt-preset-gate.test.ts src/agent/agent-canvas-tools.slot-gate.test.ts src/agent/setNodeGenerationParams.test.ts --maxWorkers=1 --no-file-parallelism
```

Expected: PASS；grep 确认 proposalEpoch 与 pending_confirm 未在新错误路径发生。

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 5: runtime tool schema

**Files:**
- Modify: `services/pi-runtime/src/tools/canvas-write.ts`
- Modify: `services/pi-runtime/src/tools/tiering.test.ts`
- Modify: `services/pi-runtime/src/tools/canvas-write.test.ts`

**Interfaces:**
- Consumes: server endpoint `/agent/internal/set-video-prompt-preset`.
- Produces: tool name `set_video_prompt_preset`, write tier core tool.

- [ ] **Step 1: Write failing tests**

Add assertions:
- `createCanvasWriteTools(fakeClient, { enabledTiers: ['write_light'] }).map(t=>t.name)` contains `set_video_prompt_preset`.
- tool parameters JSON schema contains `style`, `color`, `composition`, `rhythm`, `camera`, `time_segments`, `continuous_take`.
- executing tool posts to `/agent/internal/set-video-prompt-preset` with `{sessionId,userId,nodeId,preset}` and returns signal text.

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/tools/canvas-write.test.ts src/tools/tiering.test.ts
```

Expected: FAIL，工具不存在。

- [ ] **Step 3: Write minimal implementation**

Add tool object after `update_node` in `canvas-write.ts`:

```ts
{
  ...write,
  name: 'set_video_prompt_preset',
  label: '设置视频提示词模板',
  description: 'Set professional video prompt preset IDs and auto-resolved values on a video node; returns expanded blocks and markers.',
  executionMode: 'sequential',
  parameters: Type.Object({
    node_id: Type.String({ description: 'video node id' }),
    style: Type.Object({ id: Type.String(), resolved: Type.String() }),
    color: Type.Object({ id: Type.String(), resolved: Type.String() }),
    composition: Type.Object({ id: Type.String(), resolved: Type.String() }),
    rhythm: Type.Object({ id: Type.String(), resolved: Type.String() }),
    camera: Type.Object({
      body: Type.String(), lens: Type.String(), focal: Type.String(), aperture: Type.String(),
    }),
    time_segments: Type.Optional(Type.Array(Type.Object({
      start_sec: Type.Number(), end_sec: Type.Number(), action: Type.String(),
    }))),
    continuous_take: Type.Optional(Type.Boolean()),
  }),
  execute: async (_id, p, _u, tc) => {
    if (!tc.userId) throw new Error('set_video_prompt_preset requires authenticated user')
    const preset = {
      style: p.style, color: p.color, composition: p.composition, rhythm: p.rhythm,
      camera: p.camera,
      ...(p.time_segments ? { timeSegments: p.time_segments.map(s => ({ startSec: s.start_sec, endSec: s.end_sec, action: s.action })) } : {}),
      ...(p.continuous_take === undefined ? {} : { continuousTake: p.continuous_take }),
    }
    const data = await client.post('/agent/internal/set-video-prompt-preset', {
      sessionId: tc.sessionId, userId: tc.userId, nodeId: p.node_id, preset,
    })
    return withWriteSignal(data, 1)
  },
}
```

Map `time_segments` snake_case tool fields to `timeSegments` camelCase node data. Add tool name to write-core whitelist in `tiering.test.ts`.

- [ ] **Step 4: Run test to verify it passes**

Run the Task 5 Step 2 command. Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 6: runtime semantic reminder

**Files:**
- Modify: `services/pi-runtime/src/tools/video-prompt-contract.ts`
- Modify: `services/pi-runtime/src/tools/video-prompt-contract.test.ts`
- Modify: `services/pi-runtime/src/index.video-contract.test.ts`

**Interfaces:**
- Consumes: existing `appendVideoContract()` after_tool path.
- Produces: `VIDEO_PRESET_QUALITY_REMINDER`.

- [ ] **Step 1: Write failing tests**

Add assertions:
- `VIDEO_PRESET_QUALITY_REMINDER` contains `高级感`, `配色`, `静帧外观`, `景深`, `one continuous take`.
- `appendVideoContract()` successful video output contains both original motion reminder and preset quality reminder.
- error output remains unchanged.

- [ ] **Step 2: Run test to verify it fails**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/tools/video-prompt-contract.test.ts src/index.video-contract.test.ts
```

Expected: FAIL，常量不存在。

- [ ] **Step 3: Write minimal implementation**

In `video-prompt-contract.ts` add:

```ts
export const VIDEO_PRESET_QUALITY_REMINDER =
  "【专业模板质量提醒】避免只写高级感/电影感/氛围感；风格与配色不要重复占位；只写变化不要重述静帧外观；" +
  "相机要写景深/畸变/运动稳定性而非只列器材；one continuous take 不要塞入多动作抢注意力。";
```

Append it inside `appendVideoContract()` after existing reminder on successful `upsert_media_node` + `target_type=video`. Keep error short-circuit and same-length no-reminder behavior.

- [ ] **Step 4: Run test to verify it passes**

Run the Task 6 Step 2 command. Expected: PASS.

- [ ] **Step 5: No commit**

Do not commit.

---

### Task 7: skills, docs contract, full verification

**Files:**
- Modify: `skills/drama-motion-video/SKILL.md`
- Modify: `skills/drama-storyboard/SKILL.md`
- Modify: `skills/drama-qc-review/SKILL.md`
- Create: `scripts/verify-video-prompt-preset-docs.ts`
- Modify: `package.json`

**Interfaces:**
- Consumes: spec §9 and reason union from Tasks 2–4.
- Produces: doc contract script `verify-video-prompt-preset-docs`.

- [ ] **Step 1: Write failing doc contract test**

Create `scripts/verify-video-prompt-preset-docs.ts` following `scripts/verify-reference-slot-docs.ts` shape, with checks:

```ts
const checks: Array<[string, string[]]> = [
  ['skills/drama-motion-video/SKILL.md', ['set_video_prompt_preset', '[风格=', '[相机=', 'continuousTake']],
  ['skills/drama-storyboard/SKILL.md', ['风格槽位', '配色槽位', '构图槽位', '节奏槽位']],
  ['skills/drama-qc-review/SKILL.md', [
    'invalid_prompt_preset',
    'missing_prompt_preset_marker',
    'invalid_time_segments',
    'incompatible_preset_combination',
  ]],
  ['packages/shared/src/videoPromptPresetContract.ts', ['VideoPromptPresetReason', 'validateVideoPromptPreset']],
  ['services/pi-runtime/src/tools/video-prompt-contract.ts', ['VIDEO_PRESET_QUALITY_REMINDER']],
]
```

Add package script:

```json
"verify-video-prompt-preset-docs": "npx tsx scripts/verify-video-prompt-preset-docs.ts"
```

- [ ] **Step 2: Run it to verify it fails**

Run:

```bash
pnpm --dir /Users/4seven/workspace/pi-lnk/.worktrees/professional-video-prompt-preset verify-video-prompt-preset-docs
```

Expected: FAIL，skills 尚未包含必要字符串。

- [ ] **Step 3: Write minimal skill updates**

- `drama-motion-video`: 在七段结构前新增“模板段”；写清五类基础 preset 必选、`duration>=8 && continuousTake=true` 时间分段必填、`auto→具体值`、marker 一行一个、相机只写视觉意图。
- `drama-storyboard`: 在阶段四与阶段五增加四类 slot 来源说明，不改镜头表字段 schema；说明静帧 prompt 不写时间分段。
- `drama-qc-review`: 在 L0 表新增 4 个 reason 与处置建议；保留审美质量人工审片边界。
- 不修改其他 5 个 skills，不修改 prompt-registry。

- [ ] **Step 4: Run focused verification**

Run:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
pnpm --dir /Users/4seven/workspace/pi-lnk/.worktrees/professional-video-prompt-preset verify-video-prompt-preset-docs
pnpm --dir /Users/4seven/workspace/pi-lnk/.worktrees/professional-video-prompt-preset verify-spec-figures --file docs/superpowers/specs/2026-12-01-professional-video-prompt-preset-design.md
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec vitest run src/videoPromptPresetCatalog.test.ts src/videoPromptPresetContract.test.ts src/videoPromptSlotContract.test.ts --maxWorkers=1 --no-file-parallelism
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec vitest run src/agent/video-prompt-preset.service.test.ts src/agent/video-prompt-preset-gate.test.ts src/agent/agent-canvas-tools.slot-gate.test.ts src/agent/setNodeGenerationParams.test.ts --maxWorkers=1 --no-file-parallelism
env -u NODE_OPTIONS pnpm --filter @pi-lnk/pi-runtime exec node --import tsx --test src/tools/canvas-write.test.ts src/tools/tiering.test.ts src/tools/video-prompt-contract.test.ts src/index.video-contract.test.ts
```

Expected: all PASS.

- [ ] **Step 5: Run static gates**

Run from worktree root:

```bash
export PATH=/Users/4seven/.nvm/versions/node/v24.13.0/bin:$PATH
env -u NODE_OPTIONS pnpm --filter @lnkpi/shared exec tsc --noEmit
env -u NODE_OPTIONS pnpm --filter @lnkpi/server exec tsc --noEmit
git diff --check
```

Expected: exit 0. If server full suite is SIGTERM/pre-existing red in this environment, report explicitly; do not claim full green.

- [ ] **Step 6: No commit**

Do not commit. Prepare handoff report only.
