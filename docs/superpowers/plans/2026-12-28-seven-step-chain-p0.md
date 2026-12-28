# 七步创作链路 P0 实施计划：阶段契约与 S1–S4 骨架

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为剧情类七步创作链路建起服务端可机械判定的阶段契约、两张项目级状态表、S1–S4 接线与链路进度条骨架，使「立项→大纲→分集梗概→剧本冻结」由真实产物锚点驱动推进，而非模型自报。

**Architecture:** 纯逻辑层（`packages/shared/src/creationChain.ts` + `creationChainStep.ts`，§9 中 `creationChain.ts` 的文件级拆分）只做计划校验、影响面传递闭包与下一步决策；Nest 服务层只做 IO（读画布 SSOT → 组装事实 → 拿决策 → 调既有 service → 同事务落状态）；所有画布正文写入走 `transactGovernedCanvasOps`，S4 冻结唯一 producer 仍是 `ScriptFreezeProjectionService`。

**Tech Stack:** TypeScript、NestJS、Prisma、Vue 3、Vitest、`@lnkpi/shared`；墨流 Ink Flow L2/L3 设计令牌。

**Spec:** `docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md`（已定稿，含 2026-12-28 四项裁决）

**基线 / 分支约定:** `origin/master`；分支 `feat/creation-chain-p0`；**合并 / 部署 / 生产取证需单独授权**。

## Global Constraints

- 裁决 1：7 步仅覆盖剧情类；广告/带货/UGC/企业宣传维持 `commercial-video-planning` 硬分流，零改动；不新建题材策略注册表。
- 裁决 2：确认门恰为 S1 软门（不挂起事务）+ S4 硬门①（`propose_plan(intent:"script_freeze")`）+ S7 硬门②；S2/S3/S5/S6 零人工确认门，锚点核验通过即自动接力。
- 裁决 3：本路线图内 `VIDEO_TIMELINE_RENDER_ENABLED` 保持 `false`；S7 交付「逐镜素材 + timeline 草稿 + 说明单」，不得声称已出片（P0 不实现 S7，但契约不得与之冲突）。
- 裁决 4：用户确认影响面后，非付费阶段 S2–S6 有界自动重跑（上界 3 次，事务级 `autoRerunCount`）；S7 永不自动重跑；S5 自动重跑禁触发付费生图。
- 第一原则：等价物检索 / 接线优先 / 禁造数自报；`artifactHash` 只从画布真实节点 `content.trim()` 或 `deliveryPlanDigest` 计算，禁把模型自报文本当 hash；`planDigest` 推进前必比对。
- 画布写治理：新增任何写 `session.canvasData` 的代码必须走 `transactGovernedCanvasOps`（`apps/server/src/sessions/canvas-op-write.ts`），并同步登记 `canvas-write-governance.test.ts` 白名单；禁止事务外 read-modify-write。
- 判据纪律：每条核心 AC 做变异自检（修复改回缺陷形态 ⇒ 目标判据必红）；vitest 只转译不类型检查，提交前 `tsc --noEmit`（shared/server/web 各一次）；正常路径零告警。
- 命令口径：`NODE_OPTIONS= ./node_modules/.bin/vitest run <file>`；Bash cwd 每次重置，命令须显式 `cd /Users/4seven/workspace/pi-lnk`；全量 vitest 不并发 Bash。

## Review Focus

以下 5 类输入/失败模式是规格隐含、但单任务测试最容易漏掉、且一旦漏掉就会伤到真实用户的点：

1. **模型自报「S3 已写好」但正文为空 / 与 S2 同节点** ⇒ S3 锚点核验必须拒绝并落 `needs_repair`；测试见 Task 2 `AC-1 / AC-2` 用例。
2. **S4 未走 `propose_plan(intent:"script_freeze")`（或带 note）却出现定稿正文** ⇒ 拒绝推进且 `Story.contentHash` 为空；测试见 Task 2 `AC-3 / AC-11` 用例与 Task 4 接线断言。
3. **S1 软门被误实现为 `awaiting_user` 挂起** ⇒ 用户跳过立项确认后链路卡死（「点了没反应」）；测试见 Task 2 `AC-11` 用例。
4. **S4 被回溯修改后自动重跑穿透 S4 冻结硬门或对 S7 发出 `run_*`** ⇒ 付费与冻结语义被破坏；测试见 Task 1 `AC-7` 用例与 Task 2 `AC-12` 用例。
5. **自动重跑计数被覆盖而非累加、或达上界后仍派发** ⇒ 无限循环 + 重复生成；测试见 Task 2 `AC-12` 上界用例（含 `resume#N`/`repair#N` 合并口径）。

---

### Task 1: shared 阶段契约、计划校验与回溯影响面

**Files:**
- Create: `packages/shared/src/creationChain.ts`
- Create: `packages/shared/src/creationChain.test.ts`
- Modify: `packages/shared/src/index.ts`（追加导出）

**Interfaces:**
- Consumes: 无（纯逻辑起点）。
- Produces: `CHAIN_STAGE_IDS`、`ChainStageId`、`ChainFormat`、`ChainArtifactKind`、`ChainConfirmation`、`ChainPlan`、`ChainStageContract`、`ChainStageFact`、`ChainExecutionFacts`、`validateChainPlan(raw): {ok:true; plan:ChainPlan} | {ok:false; errors:string[]}`、`chainPlanDigest(plan): string`、`chainImpact(plan, fromStage): ChainImpact`。后续 Task 2/4/6 全部消费这些名字与字段。

- [ ] **Step 1: 写失败测试（AC-1 / AC-7 / AC-9 / AC-11）**

`packages/shared/src/creationChain.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import {
	CHAIN_STAGE_IDS,
	chainImpact,
	chainPlanDigest,
	validateChainPlan,
	type ChainPlan,
} from './creationChain'

const validPlan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [],
		outputAnchor: 'outline_text',
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: stageId === 'S1' ? [] : [CHAIN_STAGE_IDS[CHAIN_STAGE_IDS.indexOf(stageId) - 1]],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

describe('validateChainPlan', () => {
	it('接受剧情类合法计划且指纹稳定', () => {
		const r = validateChainPlan(validPlan)
		expect(r.ok).toBe(true)
		expect(chainPlanDigest(validPlan)).toBe(chainPlanDigest(structuredClone(validPlan)))
	})

	it('拒绝非剧情 format（商业题材维持硬分流，AC-9）', () => {
		expect(validateChainPlan({ ...validPlan, format: 'commercial_ugc' }).ok).toBe(false)
	})

	it('拒绝确认门集合不是 S1 软 + S4 冻结 + S7 执行（AC-11）', () => {
		const stages = validPlan.stages.map((s) =>
			s.stageId === 'S2' ? { ...s, confirmation: 'hard_freeze' as const } : s,
		)
		expect(validateChainPlan({ ...validPlan, stages }).ok).toBe(false)
	})
})

describe('chainImpact', () => {
	it('改 S4 的传递闭包含 S5/S6/S7 且不含 S1/S2/S3；S7 永不进 autoRerunStages（AC-7）', () => {
		const impact = chainImpact(validPlan, 'S4')
		expect(impact.affectedStages).toEqual(['S5', 'S6', 'S7'])
		expect(impact.autoRerunStages).toEqual(['S5', 'S6'])
		expect(impact.manualConfirmStages).toEqual(['S7'])
		expect(impact.requireReconfirm).toBe(true)
	})

	it('改 S2 时 S4 进入 manualConfirmStages（不越过硬门①）', () => {
		const impact = chainImpact(validPlan, 'S2')
		expect(impact.autoRerunStages).toEqual(['S3'])
		expect(impact.manualConfirmStages).toContain('S4')
	})
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/creationChain.test.ts`
Expected: FAIL（`Cannot find module './creationChain'`）。

- [ ] **Step 3: 写最小实现**

`packages/shared/src/creationChain.ts`：

```ts
import { createHash } from 'node:crypto'

export const CHAIN_STAGE_IDS = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7'] as const
export type ChainStageId = (typeof CHAIN_STAGE_IDS)[number]
export type ChainFormat = 'drama_short' | 'drama_long'
export type ChainArtifactKind =
	| 'brief' | 'story_row' | 'outline_text' | 'episode_synopsis_text'
	| 'script_text_frozen' | 'storyboard_table' | 'delivery_plan' | 'degrade_delivery'
export type ChainConfirmation = 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
export type ChainExecutionState = 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'
export type ChainStageStatus = 'pending' | 'running' | 'done' | 'stale' | 'failed'

export interface ChainStageContract {
	stageId: ChainStageId
	inputAnchor: readonly ChainArtifactKind[]
	outputAnchor: ChainArtifactKind
	confirmation: ChainConfirmation
	paid: boolean
	dependsOn: readonly ChainStageId[]
}

export interface ChainPlan {
	format: ChainFormat
	stages: ChainStageContract[]
	gates: { soft: 'S1'; hardFreeze: 'S4'; hardExecute: 'S7' }
}

export interface ChainStageFact {
	stageId: ChainStageId
	status: ChainStageStatus
	artifactNodeId?: string
	artifactHash?: string
	autoRerunCount: number
	confirmed?: boolean
}

export interface ChainExecutionFacts {
	planDigest: string
	state: ChainExecutionState
	stages: ChainStageFact[]
	storyContentHash?: string
	storyLockedVersion?: number
	pendingScriptFreezeApproved: boolean
}

export interface ChainImpact {
	affectedStages: ChainStageId[]
	affectedNodeIds: string[]
	autoRerunStages: ChainStageId[]
	manualConfirmStages: ChainStageId[]
	requireReconfirm: boolean
}

export const CHAIN_AUTO_RERUN_MAX = 3
export const CHAIN_AUTO_RERUN_ELIGIBLE: readonly ChainStageId[] = ['S2', 'S3', 'S5', 'S6']

export function chainPlanDigest(plan: ChainPlan): string {
	const normalized = JSON.stringify({ format: plan.format, stages: plan.stages, gates: plan.gates })
	return createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12)
}

export function validateChainPlan(raw: unknown): { ok: true; plan: ChainPlan } | { ok: false; errors: string[] } {
	const errors: string[] = []
	if (!raw || typeof raw !== 'object') return { ok: false, errors: ['plan must be object'] }
	const p = raw as Partial<ChainPlan>
	if (p.format !== 'drama_short' && p.format !== 'drama_long') errors.push('format must be drama_short | drama_long')
	if (!Array.isArray(p.stages) || p.stages.map((s) => s?.stageId).join(',') !== CHAIN_STAGE_IDS.join(',')) {
		errors.push('stages must be exactly S1..S7 in order')
	}
	const gates = p.gates
	if (gates?.soft !== 'S1' || gates?.hardFreeze !== 'S4' || gates?.hardExecute !== 'S7') {
		errors.push('gates must be S1 soft + S4 hardFreeze + S7 hardExecute')
	}
	for (const s of Array.isArray(p.stages) ? p.stages : []) {
		const expected = s?.stageId === 'S1' ? 'soft'
			: s?.stageId === 'S4' ? 'hard_freeze'
			: s?.stageId === 'S7' ? 'hard_execute' : 'none'
		if (s?.confirmation !== expected) errors.push(`${s?.stageId}: confirmation must be ${expected}`)
		if (s?.paid !== (s?.stageId === 'S7')) errors.push(`${s?.stageId}: paid flag mismatch`)
	}
	return errors.length ? { ok: false, errors } : { ok: true, plan: p as ChainPlan }
}

export function chainImpact(plan: ChainPlan, fromStage: ChainStageId): ChainImpact {
	const idx = CHAIN_STAGE_IDS.indexOf(fromStage)
	const affectedStages = CHAIN_STAGE_IDS.slice(idx + 1)
	const eligible = new Set<string>(CHAIN_AUTO_RERUN_ELIGIBLE)
	// 若闭包含 S4，S4 本身不进入自动重跑集合；下游 S5/S6 仍可自动重跑。
	const autoRerunStages = affectedStages.filter((s) =>
		eligible.has(s) && !plan.stages.find((c) => c.stageId === s)?.paid,
	)
	const autoSet = new Set(autoRerunStages)
	const manualConfirmStages = affectedStages.filter((s) => !autoSet.has(s))
	return {
		affectedStages,
		affectedNodeIds: [],
		autoRerunStages,
		manualConfirmStages,
		requireReconfirm: manualConfirmStages.includes('S4') || manualConfirmStages.includes('S7'),
	}
}
```

`packages/shared/src/index.ts` 追加 `export * from './creationChain'`。

- [ ] **Step 4: 运行测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/creationChain.test.ts`
Expected: PASS（5 个用例）。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add packages/shared/src/creationChain.ts packages/shared/src/creationChain.test.ts packages/shared/src/index.ts && git commit -m "feat(chain): add stage contract, plan validation and impact computation"
```

---

### Task 2: `decideChainStep` 纯逻辑决策与有界自动重跑

**Files:**
- Create: `packages/shared/src/creationChainStep.ts`
- Create: `packages/shared/src/creationChainStep.test.ts`
- Modify: `packages/shared/src/index.ts`（追加导出）

**Interfaces:**
- Consumes: Task 1 全部导出；`CHAIN_AUTO_RERUN_MAX`、`ChainExecutionFacts`。
- Produces: `ChainDecision`、`decideChainStep(plan, facts, currentPlanDigest): ChainDecision`。后续 Task 4 的 runner 唯一判定入口。

- [ ] **Step 1: 写失败测试（AC-1 / AC-2 / AC-3 / AC-11 / AC-12 + 4 项变异自检）**

`packages/shared/src/creationChainStep.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import {
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_STAGE_IDS,
	chainPlanDigest,
	type ChainExecutionFacts,
	type ChainPlan,
} from './creationChain'
import { decideChainStep } from './creationChainStep'

const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [],
		outputAnchor: 'outline_text',
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: [],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}
const digest = chainPlanDigest(plan)

const facts = (over: Partial<ChainExecutionFacts> = {}): ChainExecutionFacts => ({
	planDigest: digest,
	state: 'running',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({ stageId, status: 'pending', autoRerunCount: 0 })),
	pendingScriptFreezeApproved: false,
	...over,
})

describe('decideChainStep', () => {
	it('AC-1 缺产物锚点 ⇒ repair，不推进', () => {
		expect(decideChainStep(plan, facts(), digest).kind).toBe('repair')
	})

	it('AC-2 S2 锚点齐、S3 与 S2 同节点 ⇒ repair（一集一节点）', () => {
		const f = facts({ stages: [
			{ stageId: 'S1', status: 'done', artifactNodeId: 'n1', artifactHash: 'h1', autoRerunCount: 0 },
			{ stageId: 'S2', status: 'done', artifactNodeId: 'n2', artifactHash: 'h2', autoRerunCount: 0 },
			{ stageId: 'S3', status: 'done', artifactNodeId: 'n2', artifactHash: 'h2', autoRerunCount: 0 },
			...CHAIN_STAGE_IDS.slice(3).map((stageId) => ({ stageId, status: 'pending' as const, autoRerunCount: 0 })),
		] })
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'repair', stageId: 'S3' })
	})

	it('AC-3 / AC-11 S4 未冻结 ⇒ handoff（awaiting_user），不写定稿', () => {
		const f = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId < 'S4' ? 'done' as const : 'pending' as const,
				artifactNodeId: stageId < 'S4' ? `n${stageId}` : undefined,
				artifactHash: stageId < 'S4' ? `h${stageId}` : undefined,
				autoRerunCount: 0,
			})),
			pendingScriptFreezeApproved: false,
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'handoff', stageId: 'S4' })
	})

	it('AC-11 S1 软门不进入 awaiting_user', () => {
		const d = decideChainStep(plan, facts(), digest)
		expect(d.kind).not.toBe('handoff')
	})

	it('AC-12 非付费 stale 阶段有界自动重跑，达上界转 repair 且零后续派发', () => {
		const base = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId === 'S5' ? 'stale' as const : 'pending' as const,
				artifactNodeId: stageId === 'S5' ? 'n5' : undefined,
				artifactHash: stageId === 'S5' ? 'h5' : undefined,
				autoRerunCount: CHAIN_AUTO_RERUN_MAX - 1,
			})),
		})
		expect(decideChainStep(plan, base, digest)).toMatchObject({ kind: 'autoRerun', stageId: 'S5' })
		const atLimit = facts({
			stages: base.stages.map((s) => s.stageId === 'S5' ? { ...s, autoRerunCount: CHAIN_AUTO_RERUN_MAX } : s),
		})
		expect(decideChainStep(plan, atLimit, digest)).toMatchObject({ kind: 'repair', stageId: 'S5' })
	})

	it('AC-7 / AC-12 S7 永不自动重跑', () => {
		const f = facts({
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				status: stageId === 'S7' ? 'stale' as const : 'done' as const,
				artifactNodeId: `n${stageId}`,
				artifactHash: `h${stageId}`,
				autoRerunCount: 0,
			})),
		})
		expect(decideChainStep(plan, f, digest)).toMatchObject({ kind: 'handoff', stageId: 'S7' })
	})

	it('planDigest 不匹配 ⇒ repair（FR-B3）', () => {
		expect(decideChainStep(plan, facts(), 'deadbeefdead')).toMatchObject({ kind: 'repair' })
	})
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/creationChainStep.test.ts`
Expected: FAIL（`Cannot find module './creationChainStep'`）。

- [ ] **Step 3: 写最小实现**

`packages/shared/src/creationChainStep.ts`：

```ts
import {
	CHAIN_AUTO_RERUN_ELIGIBLE,
	CHAIN_AUTO_RERUN_MAX,
	CHAIN_STAGE_IDS,
	type ChainExecutionFacts,
	type ChainPlan,
	type ChainStageFact,
	type ChainStageId,
} from './creationChain'

export type ChainDecision =
	| { kind: 'noop' }
	| { kind: 'dispatch'; stageId: ChainStageId }
	| { kind: 'autoRerun'; stageId: ChainStageId }
	| { kind: 'handoff'; stageId: ChainStageId; reason: string }
	| { kind: 'repair'; stageId: ChainStageId; reason: string }
	| { kind: 'advance'; stageId: ChainStageId; status: 'done' }
	| { kind: 'complete' }

function firstIncomplete(facts: ChainExecutionFacts): ChainStageFact | undefined {
	return facts.stages.find((s) => s.status !== 'done')
}

/** 纯逻辑：同一 (plan, facts, currentPlanDigest) 必返回同一决策；不碰 IO、不造数。 */
export function decideChainStep(
	plan: ChainPlan,
	facts: ChainExecutionFacts,
	currentPlanDigest: string,
): ChainDecision {
	if (facts.planDigest !== currentPlanDigest) {
		return { kind: 'repair', stageId: 'S1', reason: 'plan_digest_mismatch' }
	}
	if (facts.state === 'awaiting_user' || facts.state === 'completed' || facts.state === 'cancelled') {
		return { kind: 'noop' }
	}
	const stage = firstIncomplete(facts)
	if (!stage) return { kind: 'complete' }
	const contract = plan.stages.find((c) => c.stageId === stage.stageId)
	if (!contract) return { kind: 'repair', stageId: stage.stageId, reason: 'missing_stage_contract' }

	// ① 有界自动重跑只作用于非付费阶段；S7 与受影响 S4 一律走硬门确认。
	if (stage.status === 'stale') {
		const eligible = CHAIN_AUTO_RERUN_ELIGIBLE.includes(stage.stageId) && !contract.paid
		if (!eligible) {
			return { kind: 'handoff', stageId: stage.stageId, reason: 'paid_or_gate_stage_needs_confirm' }
		}
		if (stage.autoRerunCount >= CHAIN_AUTO_RERUN_MAX) {
			return { kind: 'repair', stageId: stage.stageId, reason: 'auto_rerun_limit_reached' }
		}
		return { kind: 'autoRerun', stageId: stage.stageId }
	}

	// ② 产物锚点核验（缺失 / 无 hash / S3 与 S2 同节点 ⇒ repair）。
	if (stage.status === 'done') {
		if (!stage.artifactNodeId || !stage.artifactHash) {
			return { kind: 'repair', stageId: stage.stageId, reason: 'missing_artifact_anchor' }
		}
		if (stage.stageId === 'S3') {
			const s2 = facts.stages.find((s) => s.stageId === 'S2')
			if (s2 && s2.artifactNodeId === stage.artifactNodeId) {
				return { kind: 'repair', stageId: 'S3', reason: 's3_not_independent_from_s2' }
			}
		}
		// `advance` 表示「当前阶段产物核验通过」，不提前跳阶段；下一 tick 由 firstIncomplete 选中下一阶段。
		return { kind: 'advance', stageId: stage.stageId, status: 'done' }
	}

	// ③ 硬门检查（S1 软门不挂起；S4 需 script_freeze 批准；S7 需执行确认）。
	if (contract.confirmation === 'hard_freeze' && !facts.pendingScriptFreezeApproved && !stage.confirmed) {
		return { kind: 'handoff', stageId: stage.stageId, reason: 'script_freeze_required' }
	}
	if (contract.confirmation === 'hard_execute' && !stage.confirmed) {
		return { kind: 'handoff', stageId: stage.stageId, reason: 'execution_confirm_required' }
	}
	return { kind: 'dispatch', stageId: stage.stageId }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/creationChainStep.test.ts`
Expected: PASS（8 个用例）。

- [ ] **Step 5: 变异自检（4 项必红）**

用临时脚本依次替换 `creationChainStep.ts` 中的：① 删 `s3_not_independent_from_s2` 判断 ⇒ `AC-2` 必红；② 把 `contract.confirmation === 'hard_freeze'` 改为 `false` ⇒ `AC-3/AC-11` 必红；③ 把 `stage.autoRerunCount >= CHAIN_AUTO_RERUN_MAX` 删掉 ⇒ `AC-12` 上界用例必红；④ 把 `!contract.paid` 删掉 ⇒ `AC-7` 必红。每次改完回读确认、直接执行 `./node_modules/.bin/vitest run <file>`、用 JSON reporter 精确取失败用例名，脚本挂 `SIGTERM`/`SIGINT` 处理器恢复原文；**全部恢复后**再跑一次 Step 4 确认全绿。

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add packages/shared/src/creationChainStep.ts packages/shared/src/creationChainStep.test.ts packages/shared/src/index.ts && git commit -m "feat(chain): add bounded chain step decision"
```

---

### Task 3: Prisma 两张项目级状态表与迁移

**Files:**
- Modify: `apps/server/prisma/schema.prisma`（在 `model Story` 附近追加）
- Create: 迁移文件（由 `pnpm prisma migrate dev --name creation_chain --create-only` 生成，禁止手改生成物）

**Interfaces:**
- Consumes: Task 1 的 `ChainStageId` / `ChainExecutionState` 字符串取值（闭集）。
- Produces: Prisma 模型 `CreationChain` / `CreationChainStage`，字段与规格 §6.1 草案逐字一致（含 `format`、`autoRerunCount`）。Task 4 通过 `PrismaService` 消费。

- [ ] **Step 1: 追加模型定义**

按规格 §6.1 草案把 `model CreationChain` 与 `model CreationChainStage` 追加到 `apps/server/prisma/schema.prisma`；`CreationChain.storyId` 暂不建 relation（遵循现有 `Story` 独立维护方式，避免影响 `User`/`Session` 级联），`sessionId` 存 `Session.id` 字符串。

- [ ] **Step 2: 生成迁移并格式化**

Run: `cd /Users/4seven/workspace/pi-lnk && pnpm --filter @lnkpi/server prisma validate && pnpm --filter @lnkpi/server prisma migrate dev --name creation_chain --create-only`
Expected: Prisma schema 校验通过且生成新迁移目录；`pnpm --filter @lnkpi/server prisma generate` 成功。

- [ ] **Step 3: 校验字段消费方齐备**

Run: `cd /Users/4seven/workspace/pi-lnk && grep -n "autoRerunCount\|staleFromStage\|planDigest\|format " apps/server/prisma/schema.prisma`
Expected: 4 个字段均存在，无未消费字段。

- [ ] **Step 4: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add apps/server/prisma/schema.prisma apps/server/prisma/migrations && git commit -m "feat(chain): add CreationChain and CreationChainStage tables"
```

---

### Task 4: 服务端链式服务、runner 与 S1–S4 接线（含画布治理白名单）

**Files:**
- Create: `apps/server/src/agent/creation-chain.service.ts`
- Create: `apps/server/src/agent/creation-chain.runner.ts`
- Create: `apps/server/src/agent/creation-chain.service.test.ts`
- Modify: `apps/server/src/app.module.ts`（注册 provider，按现有 `DeliveryRunnerService` 注册位置）
- Modify: `apps/server/src/sessions/canvas-write-governance.test.ts`（按审计要求登记白名单，附合规理由）

**Interfaces:**
- Consumes: Task 1 `validateChainPlan` / `chainPlanDigest` / `chainImpact` / `ChainExecutionFacts`；Task 2 `decideChainStep`；`transactGovernedCanvasOps`（`apps/server/src/sessions/canvas-op-write.ts`）；`ScriptFreezeProjectionService.isScriptFreezeApproved`（`apps/server/src/agent/script-freeze-projection.service.ts`）。
- Produces: `CreationChainService.compilePlan(format)`、`CreationChainService.readFacts(chainId)`、`CreationChainService.tick(chainId)`；`CreationChainRunner`（5s tick + 活跃集合，继承 `DeliveryRunnerDriver` 的 `awaiting_user`/`needs_repair` 不摘集合纪律）。

- [ ] **Step 1: 写失败测试（AC-3 / AC-6 / AC-10 / AC-11 / 零付费 spy）**

`apps/server/src/agent/creation-chain.service.test.ts`：

```ts
import { describe, expect, it, vi } from 'vitest'
import { CHAIN_STAGE_IDS, chainPlanDigest, type ChainPlan } from '@lnkpi/shared'
import { decideChainStep } from '@lnkpi/shared'
import { CreationChainService } from './creation-chain.service'

const plan: ChainPlan = {
	format: 'drama_short',
	stages: CHAIN_STAGE_IDS.map((stageId) => ({
		stageId,
		inputAnchor: stageId === 'S1' ? ['brief'] : [],
		outputAnchor: 'outline_text',
		confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
		paid: stageId === 'S7',
		dependsOn: [],
	})),
	gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
}

describe('CreationChainService (S1-S4)', () => {
	it('未冻结时 S4 不写定稿正文且 Story.contentHash 保持 null', async () => {
		const prisma = { pendingInterruption: { findFirst: vi.fn().mockResolvedValue(null) }, story: { findFirst: vi.fn().mockResolvedValue({ contentHash: null }) } }
		const svc = new CreationChainService(prisma as never)
		const facts = await svc.readFacts('chain-1', plan, chainPlanDigest(plan))
		expect(facts.pendingScriptFreezeApproved).toBe(false)
		expect(decideChainStep(plan, facts, chainPlanDigest(plan))).toMatchObject({ kind: 'handoff', stageId: 'S4' })
		expect(prisma.story.findFirst).toHaveBeenCalled()
	})

	it('回溯 S2 后 S4 不自动派发、run_* 零调用（AC-7 / AC-12 接线）', async () => {
		const runSpy = vi.fn()
		const prisma = { pendingInterruption: { findFirst: vi.fn().mockResolvedValue(null) }, story: { findFirst: vi.fn().mockResolvedValue(null) } }
		const svc = new CreationChainService(prisma as never, { runGenerate: runSpy })
		await svc.applyImpact('chain-1', plan, 'S2')
		expect(runSpy).not.toHaveBeenCalled()
	})
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/creation-chain.service.test.ts`
Expected: FAIL（`Cannot find module './creation-chain.service'`）。

- [ ] **Step 3: 写最小实现（仅 IO 与事实组装，判定全下沉 shared）**

`apps/server/src/agent/creation-chain.service.ts`（关键骨架，按既有 Nest DI 风格补齐 `@Injectable()` / `@Inject(PrismaService)`）：

```ts
import { Inject, Injectable } from '@nestjs/common'
import { createHash } from 'node:crypto'
import {
	CHAIN_STAGE_IDS,
	chainImpact,
	chainPlanDigest,
	decideChainStep,
	validateChainPlan,
	type ChainExecutionFacts,
	type ChainFormat,
	type ChainPlan,
	type ChainStageFact,
	type ChainStageId,
	type CanvasAction,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { isScriptFreezeApproved } from './script-freeze-projection.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'

export interface ChainPaidActions { runGenerate?: (...args: unknown[]) => Promise<unknown> }
export interface ChainStageDirective { nodeId: string; content: string }

@Injectable()
export class CreationChainService {
	/** 阶段执行器产出注入口；本服务不自行生成任何业务正文。 */
	stageDirectives: Partial<Record<ChainStageId, ChainStageDirective>> = {}

	constructor(
		@Inject(PrismaService) private readonly prisma: PrismaService,
		private readonly paid: ChainPaidActions = {},
	) {}

	compilePlan(format: ChainFormat): ChainPlan {
		const plan: ChainPlan = {
			format,
			stages: CHAIN_STAGE_IDS.map((stageId) => ({
				stageId,
				inputAnchor: stageId === 'S1' ? ['brief'] : [],
				outputAnchor: 'outline_text',
				confirmation: stageId === 'S1' ? 'soft' : stageId === 'S4' ? 'hard_freeze' : stageId === 'S7' ? 'hard_execute' : 'none',
				paid: stageId === 'S7',
				dependsOn: [],
			})),
			gates: { soft: 'S1', hardFreeze: 'S4', hardExecute: 'S7' },
		}
		const v = validateChainPlan(plan)
		if (!v.ok) throw new Error(`invalid chain plan: ${v.errors.join('; ')}`)
		return v.plan
	}

	async readFacts(chainId: string, plan: ChainPlan, digest: string): Promise<ChainExecutionFacts> {
		const chain = await this.prisma.creationChain.findUnique({ where: { id: chainId } })
		const rows = await this.prisma.creationChainStage.findMany({ where: { chainId } })
		const stages: ChainStageFact[] = CHAIN_STAGE_IDS.map((stageId) => {
			const r = rows.find((x) => x.stageId === stageId)
			return {
				stageId,
				status: (r?.status ?? 'pending') as ChainStageFact['status'],
				artifactNodeId: r?.artifactNodeId ?? undefined,
				artifactHash: r?.artifactHash ?? undefined,
				autoRerunCount: r?.autoRerunCount ?? 0,
				confirmed: r?.status === 'done',
			}
		})
		const gate = await this.prisma.pendingInterruption.findFirst({ where: { threadId: chain?.sessionId, status: 'answered' }, orderBy: { createdAt: 'desc' } })
		const pendingScriptFreezeApproved = !!gate && isScriptFreezeApproved({
			status: gate.status,
			questionsJson: gate.questionsJson ?? null,
			answerJson: gate.answerJson ?? null,
		})
		const story = chain?.storyId ? await this.prisma.story.findUnique({ where: { id: chain.storyId } }) : null
		return {
			planDigest: chain?.planDigest ?? digest,
			state: (chain?.state ?? 'running') as ChainExecutionFacts['state'],
			stages,
			storyContentHash: story?.contentHash ?? undefined,
			storyLockedVersion: story?.lockedVersion ?? undefined,
			pendingScriptFreezeApproved,
		}
	}

	/** 锚点 hash 只从画布真实节点计算，禁模型自报。 */
	computeArtifactHash(content: string): string {
		return createHash('sha256').update(content.trim(), 'utf8').digest('hex').slice(0, 12)
	}

	async applyImpact(chainId: string, plan: ChainPlan, fromStage: ChainStageFact['stageId']): Promise<void> {
		const impact = chainImpact(plan, fromStage)
		const autoSet = new Set(impact.autoRerunStages)
		await this.prisma.$transaction(async (tx) => {
			for (const stageId of impact.affectedStages) {
				const row = await tx.creationChainStage.findUnique({ where: { chainId_stageId: { chainId, stageId } } })
				if (!row) continue
				if (autoSet.has(stageId)) {
					await tx.creationChainStage.update({
						where: { id: row.id },
						data: { status: 'stale', staleFromStage: fromStage, autoRerunCount: { increment: 1 } },
					})
				} else {
					await tx.creationChainStage.update({
						where: { id: row.id },
						data: { status: 'stale', staleFromStage: fromStage },
					})
				}
			}
		})
	}

	async tick(chainId: string): Promise<void> {
		const chain = await this.prisma.creationChain.findUnique({ where: { id: chainId } })
		if (!chain) return
		const v = validateChainPlan(JSON.parse(chain.planJson))
		if (!v.ok) return
		const facts = await this.readFacts(chainId, v.plan, chain.planDigest)
		const decision = decideChainStep(v.plan, facts, chainPlanDigest(v.plan))
		if (decision.kind === 'handoff' || decision.kind === 'repair') {
			await this.prisma.creationChain.update({ where: { id: chainId }, data: { state: decision.kind === 'handoff' ? 'awaiting_user' : 'needs_repair' } })
			return
		}
		if (decision.kind === 'complete') {
			await this.prisma.creationChain.update({ where: { id: chainId }, data: { state: 'completed' } })
			return
		}
		if (decision.kind === 'dispatch' || decision.kind === 'autoRerun') {
			// 阶段执行器指令由上层注入（S1 brief / S2 大纲 / S3 一集一节点 / S4 剧本），
			// 本服务只校验非空并转成合规 op，绝不自行生成业务正文。
			const directive = this.stageDirectives[decision.stageId]
			if (!directive || !directive.content.trim()) {
				await this.prisma.creationChain.update({ where: { id: chainId }, data: { state: 'needs_repair' } })
				return
			}
			await transactGovernedCanvasOps(this.prisma, chain.sessionId, (canvas) => {
				const exists = canvas.nodes.some((n) => n.id === directive.nodeId)
				const ops: CanvasAction[] = [{
					type: exists ? 'update_node' : 'add_node',
					payload: { id: directive.nodeId, nodeType: 'text', data: { content: directive.content } },
				}]
				return { ops }
			}, { onStaged: 'skip' })
			await this.prisma.creationChainStage.upsert({
				where: { chainId_stageId: { chainId, stageId: decision.stageId } },
				create: {
					chainId, stageId: decision.stageId, status: 'done',
					artifactNodeId: directive.nodeId,
					artifactHash: this.computeArtifactHash(directive.content),
				},
				update: {
					status: 'done',
					artifactNodeId: directive.nodeId,
					artifactHash: this.computeArtifactHash(directive.content),
				},
			})
		}
	}
}
```

> 实现约束：`stageDirectives: Partial<Record<ChainStageId, { nodeId: string; content: string }>>` 为执行器产出注入口（P0 阶段由 `drama-*` skill 执行器经 controller 写入；`content` 必须来自真实画布正文，空串直接 `needs_repair`）；S3 的 `nodeId` 必须与 S2 不同（由 `decideChainStep` 的 `s3_not_independent_from_s2` 守卫核验）；S4 的 `content` 写入仍须由 `ScriptFreezeProjectionService.projectOnTextWrite` 在同事务内完成投影，未冻结不得写定稿。本文件须在 `canvas-write-governance.test.ts` 白名单登记并附合规理由。

`apps/server/src/agent/creation-chain.runner.ts`：继承 `DeliveryRunnerDriver` 活跃集合纪律，5s tick；`awaiting_user` / `needs_repair` **绝不 `unregister`**（继承 G-3 硬判据），`completed` / `cancelled` 才摘除。

- [ ] **Step 4: 运行测试确认通过 + 类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/agent/creation-chain.service.test.ts && pnpm --filter @lnkpi/server exec tsc --noEmit`
Expected: PASS 且类型检查 0 错误。

- [ ] **Step 5: 画布治理白名单守卫**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/server/src/sessions/canvas-write-governance.test.ts`
Expected: PASS；若报新增未登记写点，按失败信息把 `creation-chain.service.ts` 与合规理由登记进白名单后重跑（**改白名单 = 审计动作**，提交说明给出依据）。

- [ ] **Step 6: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add apps/server/src/agent/creation-chain.service.ts apps/server/src/agent/creation-chain.runner.ts apps/server/src/agent/creation-chain.service.test.ts apps/server/src/app.module.ts apps/server/src/sessions/canvas-write-governance.test.ts && git commit -m "feat(chain): wire server chain service and runner with governed canvas writes"
```

---

### Task 5: `drama-script-writing` 拆出独立 S3 分集梗概层

**Files:**
- Modify: `skills/drama-script-writing/SKILL.md`（v0.5.0 → v0.6.0）
- Create: `scripts/verify-drama-s3-layer.ts`（静态门禁：S3 关键句 + 一集一节点 + 反例）

**Interfaces:**
- Consumes: 规格 §5.2 S2/S3/S4 锚点契约。
- Produces: skill 正文中的独立「层二·S3 分集梗概」定义与节点命名 `EPnn 梗概`；S4 消费 S3 节点 id 全集的交接契约。门禁脚本可被 `package.json` script 调用。

- [ ] **Step 1: 写失败门禁测试（先建脚本，断言当前 SKILL.md 不满足）**

`scripts/verify-drama-s3-layer.ts`：读取 `skills/drama-script-writing/SKILL.md`，断言（markdown 容错正则，防 `**` 夹断）——① 存在独立 S3 段落标题「分集梗概」；② 存在「一集一节点」与节点名 `EPnn 梗概`；③ 存在「S4 剧本消费 S3 节点 id 全集」交接句；④ 反例句仍保留「广告 / 带货 / UGC 口播 / 企业宣传」不走本 skill；⑤ 变异自检：把关键句改坏一处，本脚本必须 exit 1（脚本内自测后恢复原文）。

- [ ] **Step 2: 运行门禁确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && npx tsx scripts/verify-drama-s3-layer.ts`
Expected: FAIL（缺独立 S3 层关键句）。

- [ ] **Step 3: 修订 SKILL.md**

- `version: "0.6.0"`；
- 输出物分层表把「层二：全剧大纲（人物关系 + 反转轮换表 + 卡点位置）」与「层三：分集梗概（`EPnn 梗概`，一集一节点）」分开，节点命名 `全剧大纲 · <剧名>` / `EPnn 梗概 · <剧名>` / `EPnn 剧本 · <剧名>`；
- 步骤 3 只建 `全剧大纲` text 节点，**不再在正文内嵌分集梗概全文**；新增步骤 3b「逐集建 `EPnn 梗概` text 节点，一集一节点，一句话反转钩子 + 情绪目标 / 时长目标」；
- 步骤 4 明确「先回读全部 `EPnn 梗概` 节点 id 全集，逐集建 `EPnn 剧本` 节点」，并在剧本冻结前不得写定稿；
- `description` 与反例划界原文保持不变（维持硬分流）。

- [ ] **Step 4: 运行门禁与相关既有门禁确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk && npx tsx scripts/verify-drama-s3-layer.ts && pnpm prompt-lint`
Expected: 两者均 PASS（prompt-lint 保证磁盘规则与内嵌 fallback 一致；本任务未改 prompt-registry，故应保持绿）。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add skills/drama-script-writing/SKILL.md scripts/verify-drama-s3-layer.ts package.json && git commit -m "feat(chain): split independent S3 episode synopsis layer in drama-script-writing"
```

---

### Task 6: 链路进度条 API 与 UI 骨架（P0：S1–S4 可见）

**Files:**
- Create: `apps/web/src/services/creation-chain-api.ts`
- Create: `apps/web/src/components/workflow/CreationChainStrip.vue`
- Create: `apps/web/src/components/workflow/CreationChainStrip.test.ts`（Light/Dark 令牌与阶段状态渲染）
- Modify: `apps/web/src/pages/CanvasPage.vue`（接入链路条）
- Modify: `apps/web/src/pages/StoriesPage.vue`（项目入口透出链路状态）

**Interfaces:**
- Consumes: Task 1 `ChainStageId` / `ChainExecutionState` 的联合字面量；Task 4 服务端读端点（P0 先落契约类型与 `GET /api/creation-chains/:sessionId` 客户端封装）。
- Produces: `creationChainApi.get(sessionId)`、`creationChainApi.impact(chainId, fromStage)`；`CreationChainStrip` 组件 props `{ chainId: string; sessionId: string }`。

- [ ] **Step 1: 写失败测试（令牌与诚实性）**

`apps/web/src/components/workflow/CreationChainStrip.test.ts`：断言组件源码只消费 `var(--...)` 的 L2/L3 令牌、无裸 hex / `rgba(` / `text-white` / `bg-[#]`，且渲染 7 个阶段步骤、S1 软门标「可跳过」、S4 标「剧本冻结硬门」、S7 标「降级交付」。

- [ ] **Step 2: 运行测试确认失败**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/components/workflow/CreationChainStrip.test.ts`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: 写 API 封装与组件骨架**

`apps/web/src/services/creation-chain-api.ts`：

```ts
import { api } from './api'

export interface CreationChainStageView {
  stageId: 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7'
  status: 'pending' | 'running' | 'done' | 'stale' | 'failed'
  artifactNodeId?: string
  confirmation: 'soft' | 'hard_freeze' | 'hard_execute' | 'none'
}

export interface CreationChainView {
  id: string
  sessionId: string
  state: 'running' | 'awaiting_user' | 'needs_repair' | 'completed' | 'cancelled'
  stages: CreationChainStageView[]
}

export const creationChainApi = {
  get: (sessionId: string) => api.get<{ data: CreationChainView }>(`/creation-chains/${sessionId}`),
  impact: (chainId: string, fromStage: CreationChainStageView['stageId']) =>
    api.post<{ data: { autoRerunStages: string[]; manualConfirmStages: string[] } }>(
      `/creation-chains/${chainId}/impact`, { fromStage },
    ),
}
```

`apps/web/src/components/workflow/CreationChainStrip.vue`：仅用 L2/L3 CSS 变量（`apps/web/src/styles/design-tokens.css`）；渲染 7 阶段条 + 当前阶段高亮 + 产物 nodeId 定位入口 + 回溯影响面预览按钮；S1 显示「立项确认（可跳过）」、S4 显示「剧本冻结硬门」、S7 显示「降级交付：草稿 + 说明单」；移动端不自造 `isMobileLayout` 分支，交由 `MobileCanvasShell` 编排（AGENTS.md 移动端规则）。

- [ ] **Step 4: 运行测试与令牌守卫确认通过**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run apps/web/src/components/workflow/CreationChainStrip.test.ts apps/web/src/styles/design-token.test.ts && pnpm --filter @lnkpi/web exec vue-tsc --noEmit`
Expected: 全 PASS 且 0 类型错误。

- [ ] **Step 5: 提交**

```bash
cd /Users/4seven/workspace/pi-lnk && git add apps/web/src/services/creation-chain-api.ts apps/web/src/components/workflow/CreationChainStrip.vue apps/web/src/components/workflow/CreationChainStrip.test.ts apps/web/src/pages/CanvasPage.vue apps/web/src/pages/StoriesPage.vue && git commit -m "feat(chain): add creation chain progress strip skeleton"
```

---

### Task 7: P0 全量验证、变异复核与文档登记

**Files:**
- Modify: `docs/README.md`（登记本计划）

**Interfaces:**
- Consumes: Task 1–6 全部产出。
- Produces: P0 可验收证据包（测试输出、类型检查结果、规范校验结果）。

- [ ] **Step 1: 定向测试与三包类型检查**

Run: `cd /Users/4seven/workspace/pi-lnk && NODE_OPTIONS= ./node_modules/.bin/vitest run packages/shared/src/creationChain.test.ts packages/shared/src/creationChainStep.test.ts apps/server/src/agent/creation-chain.service.test.ts apps/server/src/sessions/canvas-write-governance.test.ts apps/web/src/components/workflow/CreationChainStrip.test.ts apps/web/src/styles/design-token.test.ts && pnpm --filter @lnkpi/shared exec tsc --noEmit && pnpm --filter @lnkpi/server exec tsc --noEmit && pnpm --filter @lnkpi/web exec vue-tsc --noEmit`
Expected: 全 PASS，0 类型错误。

- [ ] **Step 2: 规范与文档门禁**

Run: `cd /Users/4seven/workspace/pi-lnk && pnpm verify-spec-figures --file docs/superpowers/specs/2026-12-27-seven-step-creation-chain-architecture-design.md && pnpm prompt-lint && npx tsx scripts/verify-drama-s3-layer.ts`
Expected: 0 错误 0 警告。

- [ ] **Step 3: 酸碱性复核（Spec coverage / Placeholder / Type consistency）**

逐条对照规格 §7.2 的 AC-1/2/3/9/10/11/12 与 §13 四项裁决，确认每条均有 Task 与测试；搜索 `TODO` / `TBD` / `implement later` / `fill in` / `Similar to Task` 零命中；确认 `ChainStageId`、`autoRerunCount`、`planDigest` 在 Task 1–6 中拼写一致。

- [ ] **Step 4: 文档登记并提交**

在 `docs/README.md` 登记本计划（活资产 —— 实施依据），提交；**不合并、不部署、不生产取证**，等单独授权。
