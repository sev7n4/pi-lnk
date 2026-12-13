import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import {
	REPAIR_MAX_COUNT,
	decideRepair,
	decideRunnerResume,
	decideRunnerStep,
	deliveryPlanDigest,
	deliveryRepairCount,
	exportWritebackOps,
	repairActionsForStep,
	validateDeliveryPlan,
	type AutoTriedFact,
	type DeliveryExecution,
	type DeliveryExecutionStepKey,
	type DeliveryPlan,
	type RepairContext,
	type RepairHandoff,
	type RunnerAction,
	type RunnerDecision,
	type RunnerDraftView,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'
import { VideoTimelineService } from './video-timeline.service'
import { DeliveryExecutionService, DELIVERY_EXECUTION_KEY } from './delivery-execution.service'
import { authorizeDeliveryTarget, deliveryPlanScope } from './delivery-authorization'

/**
 * A4b-2 交付执行器（Nest 侧 IO 层）。
 *
 * 规格：2026-12-11-delivery-execution-runner-design.md §2 / FR-B9..FR-B14。
 *
 * ⭐ 分工：**判定在 shared 纯函数（decideRunnerStep），本服务只做 IO**：
 * 读画布 SSOT → 组装事实视图 → 拿决策 → 调既有 service 执行 → 通过 A4b-1 落事实。
 *
 * ⭐ 零循环依赖：本服务是**单向**依赖 `AgentCanvasToolsService` / `VideoTimelineService` /
 * `DeliveryExecutionService`，三者都不反向注入本服务（推进靠 tick 重读 SSOT，不靠 hook）。
 */
export interface RunnerTickResult {
	ok: boolean
	decision: RunnerDecision
	error?: string
	/**
	 * ⭐ A2-2 自愈路径的判定摘要（仅自愈路径会填）。
	 *
	 * ⚠️ 为何不塞进 `decision`：`decision` 的类型是 `RunnerDecision`
	 * （`noop`/`advance`/`dispatch`），而 A2-1 的 `RepairDecision` 是**另一套词表**
	 * （`repair`/`degrade`/`handoff`/`noop`）⇒ 强塞会污染既有类型。
	 * ⇒ A2 路径**不派发任何动作**（只把失败步重置为可执行态）⇒ `decision` 仍是 `noop`，
	 * 真实动作由**下一 tick 的既有 `decideRunnerStep`** 派发。
	 */
	repair?: { kind: string; reason: string }
}

export type CanvasNode = { id: string; type: string; data: Record<string, unknown> }
export type CanvasLike = { nodes: CanvasNode[]; edges: Array<{ id: string; source: string; target: string }> }

function parseCanvas(raw: string | null | undefined): CanvasLike {
	try {
		const parsed = JSON.parse(raw ?? '{}') as Partial<CanvasLike>
		return {
			nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
			edges: Array.isArray(parsed.edges) ? parsed.edges : [],
		}
	} catch {
		return { nodes: [], edges: [] }
	}
}

@Injectable()
export class DeliveryRunnerService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly tools: AgentCanvasToolsService,
		private readonly timelines: VideoTimelineService,
		private readonly execution: DeliveryExecutionService,
	) {}

	private async ownedCanvas(sessionId: string, userId: string): Promise<CanvasLike> {
		const session = await this.prisma.session.findFirst({ where: { id: sessionId, userId } })
		if (!session) throw new ForbiddenException('无权访问该画布')
		return parseCanvas(session.canvasData)
	}

	private readPlan(node: CanvasNode | undefined): DeliveryPlan | null {
		if (!node) return null
		const raw = node.data?.deliveryPlan
		if (raw === undefined || raw === null) return null
		const checked = validateDeliveryPlan(raw)
		return checked.ok ? checked.plan : null
	}

	private readExecution(node: CanvasNode | undefined): DeliveryExecution | null {
		if (!node) return null
		const raw = node.data?.[DELIVERY_EXECUTION_KEY]
		if (!raw || typeof raw !== 'object') return null
		const exec = raw as DeliveryExecution
		if (typeof exec.id !== 'string' || typeof exec.planDigest !== 'string' || !Array.isArray(exec.steps)) return null
		return exec
	}

	/** 草稿节点的实时视图（含 render 防重信号）。 */
	private async readDraftView(
		input: { sessionId: string; userId: string },
		draftNodeId: string | undefined,
	): Promise<RunnerDraftView | undefined> {
		if (!draftNodeId) return undefined
		const canvas = await this.ownedCanvas(input.sessionId, input.userId)
		const node = canvas.nodes.find((n) => n.id === draftNodeId)
		if (!node) return { nodeId: draftNodeId, status: 'missing', renderQueued: false }
		const exportValue = node.data?.timeline && typeof node.data.timeline === 'object'
			? (node.data.timeline as { export?: RunnerDraftView['exportSnapshot'] }).export
			: undefined
		// render 防重：查 queued/generating 的 render 记录（不依赖进程内状态，进程重启也生效）
		const queued = await this.prisma.generationRecord.count({
			where: {
				sessionId: input.sessionId,
				nodeId: draftNodeId,
				type: 'video_timeline_render',
				status: { in: ['queued', 'generating'] },
			},
		})
		return {
			nodeId: draftNodeId,
			status: String(node.data?.status ?? ''),
			proposalKind: typeof node.data?.proposalKind === 'string' ? node.data.proposalKind : undefined,
			renderQueued: queued > 0,
			exportSnapshot: exportValue,
		}
	}

	/** 记录草稿节点 id 到事务（timeline 步产出后）。 */
	private async writeDraftNodeId(input: { sessionId: string; userId: string; nodeId: string }, draftNodeId: string): Promise<boolean> {
		const canvas = await this.ownedCanvas(input.sessionId, input.userId)
		const exec = this.readExecution(canvas.nodes.find((n) => n.id === input.nodeId))
		if (!exec) return false
		const result = await transactGovernedCanvasOps(
			this.prisma,
			input.sessionId,
			() => ({
				ops: [{ type: 'update_node' as const, payload: { id: input.nodeId, data: { [DELIVERY_EXECUTION_KEY]: { ...exec, draftNodeId } } } }],
			}),
			{ onStaged: 'conflict' },
		)
		return result.outcome === 'applied'
	}

	/** 派发一个动作（复用既有 service，不新建链路）。 */
	private async dispatch(
		input: { sessionId: string; userId: string; nodeId: string },
		plan: DeliveryPlan,
		exec: DeliveryExecution,
		decision: Extract<RunnerDecision, { kind: 'dispatch' }>,
	): Promise<void> {
		const action: RunnerAction = decision.action
		switch (action.type) {
			case 'generate': {
				// 先 advance running（事实落盘），再逐个调生成（失败不回滚事务：下一 tick 会读终态）
				await this.execution.advance({ ...input, key: 'generate', status: 'running' })
				const digest = deliveryPlanDigest(plan)
				for (const nodeId of action.nodeIds) {
					// ⭐ 自带 gate（红线 FR-B11）：服务端执行器不经过 runtime gate
					const canvas = await this.ownedCanvas(input.sessionId, input.userId)
					const node = canvas.nodes.find((n) => n.id === nodeId)
					const auth = authorizeDeliveryTarget({
						nodeId,
						nodeStatus: String(node?.data?.status ?? ''),
						planScope: deliveryPlanScope(plan),
						planDigest: digest,
						executionPlanDigest: exec.planDigest,
					})
					if (!auth.ok) {
						await this.execution.advance({
							...input,
							key: 'generate',
							status: 'failed',
							detail: `节点未获授权:${nodeId}(${auth.reason})`,
						})
						return
					}
					await this.tools.startVideoGeneration({ sessionId: input.sessionId, userId: input.userId, nodeId })
				}
				return
			}
			case 'timeline_create': {
				const res = await this.timelines.create({
					sessionId: input.sessionId,
					userId: input.userId,
					title: plan.timeline.title,
					sourceNodeIds: plan.timeline.sourceNodeIds,
				})
				if (!res.ok || typeof res.data?.nodeId !== 'string') {
					await this.execution.advance({ ...input, key: 'timeline', status: 'failed', detail: res.error ?? 'create_failed' })
					return
				}
				// ⭐ 草稿 id 必须落进事务：否则下次 tick 重新 create ⇒ 重复草稿（成本与脏数据）
				const written = await this.writeDraftNodeId(input, res.data.nodeId)
				if (!written) {
					await this.execution.advance({ ...input, key: 'timeline', status: 'failed', detail: 'draft_node_id_write_failed' })
				}
				return
			}
			case 'export_writeback': {
				const res = await this.timelines.edit({
					sessionId: input.sessionId,
					userId: input.userId,
					nodeId: action.nodeId,
					ops: exportWritebackOps(action.export),
				})
				if (!res.ok) {
					await this.execution.advance({ ...input, key: 'timeline', status: 'failed', detail: res.error ?? 'export_writeback_failed' })
				}
				return
			}
			case 'trim': {
				const res = await this.timelines.edit({
					sessionId: input.sessionId,
					userId: input.userId,
					nodeId: action.nodeId,
					ops: action.ops,
				})
				if (!res.ok) {
					await this.execution.advance({ ...input, key: 'trim', status: 'failed', detail: res.error ?? 'trim_failed' })
				}
				return
			}
			case 'render_propose': {
				const res = await this.timelines.edit({
					sessionId: input.sessionId,
					userId: input.userId,
					nodeId: action.nodeId,
					ops: [{ op: 'request_render' }],
				})
				if (!res.ok) {
					await this.execution.advance({ ...input, key: 'render', status: 'failed', detail: res.error ?? 'render_propose_failed' })
				}
				return
			}
			case 'render': {
				const res = await this.timelines.render({ sessionId: input.sessionId, userId: input.userId, nodeId: action.nodeId })
				if (!res.ok) {
					await this.execution.advance({ ...input, key: 'render', status: 'failed', detail: res.error ?? 'render_failed' })
				}
				return
			}
		}
	}

	/**
	 * 一个 tick：读 SSOT → 决策 → 执行/推进。
	 *
	 * ⭐ 恢复判定在 `state !== 'running'` 短路**之前**（缺陷单 2026-12-12 §6.2）：
	 * `needs_repair` 事务必须先尝试恢复（失败原因已被外部消除 ⇒ 复活），
	 * 否则它永远不会被推进（短路点 ①②③）。
	 */
	async tick(input: { sessionId: string; userId: string; nodeId: string }): Promise<RunnerTickResult> {
		const canvas = await this.ownedCanvas(input.sessionId, input.userId)
		const anchor = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!anchor) throw new NotFoundException('节点不存在')
		const exec = this.readExecution(anchor)
		if (!exec) return { ok: true, decision: { kind: 'noop' } }

		const plan = this.readPlan(anchor)
		if (!plan) return { ok: false, decision: { kind: 'noop' }, error: 'missing_delivery_plan' }

		// 计划指纹比对（防御纵深：与 A4b-1 advance 同源；不一致⇒不得继续）
		if (deliveryPlanDigest(plan) !== exec.planDigest) {
			return { ok: false, decision: { kind: 'noop' }, error: 'plan_changed' }
		}

		const nodeStatuses: Record<string, string> = {}
		for (const node of canvas.nodes) nodeStatuses[node.id] = String(node.data?.status ?? '')

		// ⭐ 恢复判定（needs_repair ⇒ running）。判定是纯函数，恢复不派发任何生成。
		if (exec.state === 'needs_repair') {
			const resumeDecision = decideRunnerResume({
				plan,
				execution: exec,
				nodeStatuses,
				currentPlanDigest: deliveryPlanDigest(plan),
			})
			if (resumeDecision.kind !== 'resume') {
				// ⭐⭐ A2-2：**A1 不适用时**进入自愈判定（规格 2026-12-12-delivery-repair-executor-design §2.2）
				// ⚠️ 优先级：**A1 先、A2 后** —— A1 更便宜（零动作零付费）、更确定（事实判定）；
				// 重叠区唯一（A1 适用域 = 「失败步=generate 且全部 clip completed」），此时 A1 命中
				// ⇒ A2 不会被调用 ⇒ 无歧义。
				return await this.repairTick(input, plan, exec, canvas)
			}
			const resumed = await this.execution.resume({ ...input, key: 'generate' })
			if (!resumed.ok || !resumed.execution) {
				return { ok: false, decision: { kind: 'noop' }, error: resumed.error ?? 'resume_failed' }
			}
			// 恢复成功 ⇒ 用恢复后的事务继续本轮推进（generate 步会判定 done ⇒ 继续 timeline）
			const decision = decideRunnerStep({
				plan,
				execution: resumed.execution,
				nodeStatuses,
				draft: await this.readDraftView(input, resumed.execution.draftNodeId),
				authorizedNodeIds: deliveryPlanScope(plan),
			})
			if (decision.kind === 'advance') {
				await this.execution.advance({
					...input,
					key: decision.step,
					status: decision.status,
					detail: decision.detail,
				})
			} else if (decision.kind === 'dispatch') {
				try {
					await this.dispatch(input, plan, resumed.execution, decision)
				} catch (err) {
					await this.execution.advance({
						...input,
						key: decision.step,
						status: 'failed',
						detail: `派发异常:${(err as Error).message}`,
					})
					return { ok: false, decision, error: (err as Error).message }
				}
			}
			return { ok: true, decision }
		}

		if (exec.state !== 'running') return { ok: true, decision: { kind: 'noop' } }

		const decision = decideRunnerStep({
			plan,
			execution: exec,
			nodeStatuses,
			draft: await this.readDraftView(input, exec.draftNodeId),
			authorizedNodeIds: deliveryPlanScope(plan),
		})

		if (decision.kind === 'advance') {
			await this.execution.advance({
				...input,
				key: decision.step,
				status: decision.status,
				detail: decision.detail,
			})
		} else if (decision.kind === 'dispatch') {
			try {
				await this.dispatch(input, plan, exec, decision)
			} catch (err) {
				// ⭐ 派发异常 ⇒ 置 needs_repair（不吞、不重试；归 A4b-1 的 fail 语义）
				await this.execution.advance({
					...input,
					key: decision.step,
					status: 'failed',
					detail: `派发异常:${(err as Error).message}`,
				})
				return { ok: false, decision, error: (err as Error).message }
			}
		}
		return { ok: true, decision }
	}

	/**
	 * ⭐⭐⭐ **A2-2 自愈执行（服务端）**。
	 *
	 * 规格：2026-12-12-delivery-repair-executor-design.md §2.5（三段执行序）/ §2.6（ctx 产出表）。
	 *
	 * ⭐ **三段执行序：预判 → prepare → 判定**
	 *
	 * ```
	 * ① 预判 decideRepair（**不带证据**）
	 *     · repair                          ⇒ 该动作 reentry='none'（不需证据）⇒ 直接 repair()
	 *     · handoff(上界类/策略类)           ⇒ **直接交回**，**不执行 prepare**
	 *     · handoff(no_auto_action_available) ⇒ 缺证据 ⇒ 进 ② prepare 补证据
	 * ② prepare（幂等、零付费、无判定）
	 *     仅当失败步是 render 且草稿处于失败终态 ⇒ 重置草稿 ⇒ 产出 reset_draft_status 证据
	 *     重置失败 ⇒ **记一次失败尝试（计数 +1）**并标记步失败 ⇒ 本 tick 结束（S-6）
	 * ③ 判定 decideRepair（**带证据**）
	 *     · repair  ⇒ repair()：失败步重置为可执行态 + 事务回 running
	 *     · handoff ⇒ handoff()：事务转 awaiting_user 交回用户
	 * ```
	 *
	 * ⚠️⚠️ **为什么必须「两段判定」而不是「prepare 后再判定」**（规格 S-7）：
	 * 上界检查在 `decideRepair` **第 5 步**，而 prepare 在判定**之前**
	 * ⇒ 计数已达上界时 prepare 仍会执行一次 ⇒ 若再失败 ⇒ 计数变 **4 > 3** ⇒ **上界被突破**。
	 * ⇒ 预判（不带证据）先把上界类/策略类收口，**prepare 永不越过上界**。
	 *
	 * ⭐ **零第二份口径**：预判与判定**都调同一个 `decideRepair` 纯函数**
	 * ⇒ 判定权始终在 shared 一处；本服务**不自建任何上界比较**。
	 *
	 * ⭐⭐ **S-13 · A2 的适用域**：本方法**只接管「该步存在 autoEligible 动作」的步**
	 * （timeline / trim / render）⇒ `generate` 步（唯一候选付费）留在 **A1 域**
	 * ⇒ ⛔ 不交回（交回会**永久关闭 A1 的复活路径** ⇒ 交付永远不完成）。
	 */
	private async repairTick(
		input: { sessionId: string; userId: string; nodeId: string },
		plan: DeliveryPlan,
		exec: DeliveryExecution,
		canvas: CanvasLike,
	): Promise<RunnerTickResult> {
		const failedStep = exec.steps.find((s) => s.status === 'failed')
		// ⭐ 无失败步 ⇒ 无事可修（`decideRepair` 也会判 noop，这里提前短路省一次纯函数调用）
		if (!failedStep) return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: 'no_failed_step' } }

		// ⭐⭐⭐ **S-13：A2 的适用域 = 「该步存在 autoEligible 动作」的步**（域外**不动作**）。
		//
		// ⚠️⚠️ **为什么 `generate` 步必须留在 A1 域（这是实施期发现的真实缺陷）**：
		// 1. `generate` 步的唯一候选动作是 `resubmit_generate`（**新增付费** ⇒ `autoEligible: false`）
		//    ⇒ A2 对该步**零能力**；
		// 2. ⛔ **但「零能力」不等于「可以交回」**：交回 = `needs_repair → awaiting_user`，
		//    而 **A1 的 `decideRunnerResume` 只认 `needs_repair`**（`deliveryRunner.ts:286`）
		//    ⇒ 一旦交回，**A1 的复活路径被永久关闭**
		//    ⇒ 用户在画布上手动重试成功（全部 clip completed）后，事务**永远停在 `awaiting_user`**
		//    ⇒ 交付**永远不完成** ⇒ **A1（生产已验证的行为）被静默杀死**
		//    （症状是「用户点了没反应」，极难排查）；
		// 3. ⇒ 域外步一律**不动作**：事务留在 `needs_repair` ⇒ 与 A4b-2 现状**行为一致**（零回归）
		//    ⇒ A1 继续按画布事实观察并复活；「generate 失败的交回卡片」属 A2-3 的产品决策
		//    （它必须与「用户选完 → 事务重新武装」的服务端入口一起做，否则点了没反应）。
		//
		// ⭐ **口径唯一**：判据来自 shared 的 `repairActionsForStep()`（与 `decideRepair` 第 7 步
		// **同一份动作清单 + 同一个 `autoEligible` 标志**）⇒ 本层**不硬编码步名列表**。
		if (!repairActionsForStep(failedStep.key).some((a) => a.autoEligible)) {
			return {
				ok: true,
				decision: { kind: 'noop' },
				repair: { kind: 'noop', reason: 'no_auto_action_for_step' },
			}
		}

		const draft = await this.readDraftView(input, exec.draftNodeId)
		const baseCtx = this.buildRepairContext(plan, exec, canvas, draft)

		// ① 预判（**不带证据**）：上界类/策略类在此收口 ⇒ prepare 永不越过上界
		const pre = decideRepair({ ...baseCtx, reentryReady: {} })
		if (pre.kind === 'noop') {
			return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: pre.reason } }
		}
		if (pre.kind === 'handoff' && pre.reason !== 'no_auto_action_available') {
			// ⭐ 上界类（repair_count_exhausted / repair_time_exhausted / single_action_timeout）
			//    与策略类（policy_ask_only）⇒ 直接交回，**不执行 prepare**
			// ⚠️ 交回件（`repairOptions` + `autoTried`）由判定层一并产出 ⇒ 原样落库
			return this.handoffNow(input, failedStep.key, pre.reason, pre.handoff)
		}
		if (pre.kind === 'degrade') {
			// ⭐ G-2 D-1：降级**自动执行**（altersSemantics:false / autoEligible:true），不再交回。
			return this.applyDegrade(input, baseCtx, failedStep.key, pre.reason)
		}
		if (pre.kind === 'repair') {
			// ⭐ 预判能给出 `repair` ⇒ 该动作必然 `reentry='none'`
			// （`reentry≠'none'` 的动作在第 7a 条因「缺正向证据」已被过滤）
			// ⇒ 不需 prepare，直接进入 ③（③ 会用同一份 ctx 重判一次 ⇒ 判定权只在 shared）
			return this.applyRepair(input, baseCtx, {}, pre.reason)
		}

		// ② prepare：补 `reset_draft_status` 正向证据
		const prepared = await this.prepareRepair(input, exec, failedStep.key, draft)
		if (prepared.kind === 'failed') {
			// ⚠️⚠️ 重置失败 ⇒ **必须消耗一次计数**（规格 S-6）：
			// 否则事务回 `needs_repair` 而计数不增 ⇒ 下一 tick 再次 prepare ⇒ **无限重试**
			// ⇒ 且 `repair_count_exhausted` 上界**永不触发**（计数恒为 0）⇒ 三重上界全失效。
			const repaired = await this.execution.repair({ ...input, key: failedStep.key })
			if (!repaired.ok) {
				return { ok: false, decision: { kind: 'noop' }, error: repaired.error ?? 'repair_failed' }
			}
			await this.execution.advance({
				...input,
				key: failedStep.key,
				status: 'failed',
				detail: `prepare_failed:${prepared.reason}`,
			})
			return {
				ok: true,
				decision: { kind: 'noop' },
				repair: { kind: 'prepare_failed', reason: prepared.reason },
			}
		}

		// ③ 判定（带证据）
		return this.applyRepair(input, baseCtx, prepared.evidence, 'auto_repair')
	}

	/**
	 * ⭐ 组装 `decideRepair` 的 ctx（**16 字段逐条对应规格 §2.6**）。
	 *
	 * ⚠️ `stepInFlight` **恒 false**（规格 S-9）：三重保险 ——
	 * ① driver 进程级单飞（`delivery-runner.driver.ts` 的 `if (this.running) return`）；
	 * ② 当前单容器单进程；③ 即使并发也**不破上界**（两 tick 同读旧 exec ⇒ 计数同为 N+1；
	 * `repairDeliveryExecution` 把 state 置 `running` ⇒ 下一 tick `decideRepair` 第 1 步 noop）。
	 * ⇒ **执行层不自建第二份单飞口径**。
	 */
	private buildRepairContext(
		plan: DeliveryPlan,
		exec: DeliveryExecution,
		canvas: CanvasLike,
		draft: RunnerDraftView | undefined,
	): RepairContext {
		// ⭐ 真正的实现在模块级 `buildRepairContext`（导出以便**逐字段断言**，AC-D15）
		return buildRepairContext(plan, exec, canvas, draft)
	}

	/**
	 * ⭐⭐ **prepare 阶段**：把草稿**重置到可渲染态**并产出正向证据。
	 *
	 * ⚠️⚠️ **「同源但分离」**（规格 S-6）：
	 * - **调用**：与既有 `render_propose` **同一个 service、同一 ops**（`request_render`）
	 *   ⇒ 成功语义完全一致（草稿 → `status:'pending_confirm'` + `proposalKind:'video_timeline_render'`）；
	 * - **失败处理**：**必须自控** ⇒ 既有 `dispatch` 的失败分支走 `advance(failed)`
	 *   ⇒ `failDeliveryExecution` 把 state 置回 `needs_repair` 而**计数不增** ⇒ 无限循环。
	 *
	 * ⭐ **幂等**：只在草稿处于**失败终态**时重置；已就绪 ⇒ 不重置（否则 `proposalEpoch` 徒增、
	 * 用户确认被反复作废）。
	 */
	private async prepareRepair(
		input: { sessionId: string; userId: string; nodeId: string },
		exec: DeliveryExecution,
		stepKey: DeliveryExecutionStepKey,
		draft: RunnerDraftView | undefined,
	): Promise<
		| { kind: 'ok'; evidence: { reset_draft_status?: boolean } }
		| { kind: 'failed'; reason: string }
	> {
		// ⭐ 只有 render 步的 `retry_render` 有重入前置；其它动作 `reentry='none'` ⇒ 无需 prepare
		if (stepKey !== 'render') return { kind: 'ok', evidence: {} }
		const nodeId = exec.draftNodeId
		if (!nodeId || !draft) return { kind: 'ok', evidence: { reset_draft_status: false } }

		const status = draft.status
		const alreadyReady = status === 'pending_confirm' && draft.proposalKind === 'video_timeline_render'
		if (alreadyReady) return { kind: 'ok', evidence: { reset_draft_status: true } }
		// ⚠️ 非失败终态（generating / 其它）⇒ 不重置（证据为 false ⇒ 判定层走交回）
		if (status !== 'failed' && status !== 'error') {
			return { kind: 'ok', evidence: { reset_draft_status: false } }
		}

		const res = await this.timelines.edit({
			sessionId: input.sessionId,
			userId: input.userId,
			nodeId,
			ops: [{ op: 'request_render' }],
		})
		if (!res.ok) return { kind: 'failed', reason: res.error ?? 'reset_draft_failed' }
		// ⭐ 重置成功 ⇒ 草稿已落库为就绪态 ⇒ 证据为 true（同步 await 后状态已生效）
		return { kind: 'ok', evidence: { reset_draft_status: true } }
	}

	/**
	 * ⭐⭐ G-2 D-1：自动规格降级执行链（两处 degrade 决策共用同一实现，禁各写一份）。
	 *
	 * 规格 §6.2：set_export(720p) → request_render → 步 detail 标注 → repair（消耗计数、回 running）。
	 * ⚠️ **fail-closed**：任一步失败即返回 ok:false，不推进事务、不谎报成功。
	 * ⚠️ **零新字段/零新 op**：分辨率走既有 set_export；标注走既有 detail；步回可执行走既有 repair。
	 */
	private async applyDegrade(
		input: { sessionId: string; userId: string; nodeId: string },
		baseCtx: RepairContext,
		stepKey: DeliveryExecutionStepKey,
		reason: string,
	): Promise<RunnerTickResult> {
		const nodeId = baseCtx.draftNodeId
		if (!nodeId) {
			return { ok: false, decision: { kind: 'noop' }, error: 'degrade_no_draft_node' }
		}
		const degraded = await this.timelines.edit({
			sessionId: input.sessionId,
			userId: input.userId,
			nodeId,
			ops: [{ op: 'set_export', resolution: '720p' }],
		})
		if (!degraded.ok) {
			return { ok: false, decision: { kind: 'noop' }, error: degraded.error ?? 'degrade_set_export_failed' }
		}
		const reset = await this.timelines.edit({
			sessionId: input.sessionId,
			userId: input.userId,
			nodeId,
			ops: [{ op: 'request_render' }],
		})
		if (!reset.ok) {
			return { ok: false, decision: { kind: 'noop' }, error: reset.error ?? 'degrade_reset_failed' }
		}
		// ⭐ 标注走既有 detail 通道：`advance(failed, detail)` ⇒ failDeliveryExecution **合并**既有标记，
		//    不覆盖 repair#N（否则上界失效，P0 同族缺陷）。
		// ⭐ `degraded:720p` 是**结构化标记**（规格 §6.2 第 4 步）：stripRepairWindowMarks
		//    只清 `repair#N`/`repairAt=`，该标记在下一轮重武装后仍存活 ⇒ 降级事实可观测。
		const note = baseCtx.degradableSpec?.note ?? '渲染多次失败，已自动降为 720p 出片'
		const marked = await this.execution.advance({
			...input,
			key: stepKey,
			status: 'failed',
			detail: `degraded:720p ${note}`,
		})
		if (!marked.ok) {
			return { ok: false, decision: { kind: 'noop' }, error: marked.error ?? 'degrade_mark_failed' }
		}
		const repaired = await this.execution.repair({ ...input, key: stepKey })
		if (!repaired.ok) {
			return { ok: false, decision: { kind: 'noop' }, error: repaired.error ?? 'degrade_repair_failed' }
		}
		return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'degrade', reason } }
	}

	/** ③ 判定为 repair ⇒ 把失败步重置为可执行态（下一 tick 由既有 `decideRunnerStep` 推进）。 */
	private async applyRepair(
		input: { sessionId: string; userId: string; nodeId: string },
		baseCtx: RepairContext,
		reentryReady: { reset_draft_status?: boolean },
		reason: string,
	): Promise<RunnerTickResult> {
		const decision = decideRepair({ ...baseCtx, reentryReady })
		if (decision.kind === 'repair') {
			const failedStep = baseCtx.exec.steps.find((s) => s.status === 'failed')
			if (!failedStep) return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: 'no_failed_step' } }
			const repaired = await this.execution.repair({ ...input, key: failedStep.key })
			if (!repaired.ok) {
				return { ok: false, decision: { kind: 'noop' }, error: repaired.error ?? 'repair_failed' }
			}
			return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'repair', reason } }
		}
		if (decision.kind === 'degrade') {
			const failedStep = baseCtx.exec.steps.find((s) => s.status === 'failed')
			if (!failedStep) return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: 'no_failed_step' } }
			return this.applyDegrade(input, baseCtx, failedStep.key, decision.reason)
		}
		if (decision.kind === 'handoff') {
			const failedStep = baseCtx.exec.steps.find((s) => s.status === 'failed')
			if (!failedStep) return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: 'no_failed_step' } }
			// ⭐ 交回件（`repairOptions` + `autoTried` + 代价标注 + G-1 `replaceableNodeIds`）
			//    由 shared 的判定层产出 ⇒ 原样落库（AC-D11 / 上游 §5.5）。
			return this.handoffNow(input, failedStep.key, decision.reason, decision.handoff)
		}
		return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'noop', reason: decision.reason } }
	}

	/**
	 * 交回：事务转 `awaiting_user`（离开 `needs_repair` ⇒ 不再被 tick 当「待修复」空转）。
	 *
	 * ⚠️ **同时落库结构化交回件**（`handoff`）：前端（A2-3）从画布 SSOT 读它渲染修复项卡片。
	 */
	private async handoffNow(
		input: { sessionId: string; userId: string; nodeId: string },
		key: DeliveryExecutionStepKey,
		reason: string,
		handoff?: RepairHandoff,
	): Promise<RunnerTickResult> {
		const res = await this.execution.handoff({ ...input, key, detail: reason, handoff })
		if (!res.ok) return { ok: false, decision: { kind: 'noop' }, error: res.error ?? 'handoff_failed' }
		return { ok: true, decision: { kind: 'noop' }, repair: { kind: 'handoff', reason } }
	}
}

/**
 * ⭐⭐⭐ **组装 `decideRepair` 的判定上下文（16 字段逐条对应规格 §2.6）**。
 *
 * ⭐ **导出的唯一理由**：让单测能**逐字段断言** ctx 取值（AC-D15）——
 * 私有方法无法直接断言 ⇒ 判据会退化成「跑过了」⇒ 假绿。
 *
 * ⚠️ `stepInFlight` **恒 false**（规格 S-9）：三重保险 ——
 * ① driver 进程级单飞（`delivery-runner.driver.ts` 的 `if (this.running) return`）；
 * ② 当前单容器单进程；③ 即使并发也**不破上界**（两 tick 同读旧 exec ⇒ 计数同为 N+1；
 * `repairDeliveryExecution` 把 state 置 `running` ⇒ 下一 tick `decideRepair` 第 1 步 noop）。
 * ⇒ **执行层不自建第二份单飞口径**。
 */
export function buildRepairContext(
	plan: DeliveryPlan,
	exec: DeliveryExecution,
	canvas: CanvasLike,
	draft: RunnerDraftView | undefined,
): RepairContext {
	const failedStep = exec.steps.find((s) => s.status === 'failed')
	const now = new Date().toISOString()
	return {
		// ① exec：判定的事务事实（状态 / 步 / 计数标记都在里面）
		exec,
		// ② plan：当前计划（动作与降级判定的输入）
		plan,
		// ③ policy：计划缺省 `auto_then_ask`（规格 §2.6；**不猜**）
		policy: plan.repairPolicy ?? 'auto_then_ask',
		// ④ currentPlanDigest：用**既有** `deliveryPlanDigest`（禁自造指纹口径）
		currentPlanDigest: deliveryPlanDigest(plan),
		// ⑤ now：本次判定时刻（ISO；用于时长闸，禁真实等待）
		now,
		// ⑥ autoElapsedMs：`now - 首个 repairAt=`（无标记 ⇒ 0）
		autoElapsedMs: autoElapsedMsFrom(exec, now),
		// ⑦ singleActionStartedAt：**不传** ⇒ 本层不观测单次动作起点 ⇒ 不造第二处计时口径
		// ⑧ stepInFlight：**恒 false**（三重保险，见上）
		stepInFlight: false,
		// ⑨ renderQueued：来自**既有** `readDraftView`（查 `GenerationRecord` 的 queued|generating）
		renderQueued: draft?.renderQueued === true,
		// ⑩ fallbackMaterialAvailable：画布上存在**其它** completed 生成节点（D-2 可用性）
		fallbackMaterialAvailable: hasFallbackMaterial(plan, canvas),
		// ⑪ degradableSpec：D-1 硬编码降级口径（规格 §6.1）——
		//    当且仅当 render 步失败 + 草稿 export 为 1080p + 该步已用掉 REPAIR_MAX_COUNT-1 次自动重试
		//    ⇒ 720p + note；分辨率取**既有** `draft.exportSnapshot`（零新读取）。
		//    ⚠️ 次数闸不可省：`decideRepair` 预判无证据 ⇒ retry_render 在第 7a 条被滤掉 ⇒
		//       若不闸次数，第 8 步会在**首次**渲染失败就降级，跳过正常重试（违背「重试耗尽后降级」）。
		//       降到 720p 后无更低档 ⇒ exportSnapshot 不再是 1080p ⇒ 天然不二次降级（防死循环）。
		degradableSpec:
			failedStep?.key === 'render' &&
			draft?.exportSnapshot?.resolution === '1080p' &&
			deliveryRepairCount({ ...exec, steps: [failedStep] }) >= REPAIR_MAX_COUNT - 1
				? { resolution: '720p', note: '渲染多次失败，已自动降为 720p 出片' }
				: undefined,
		// ⑫ draftNodeId：事务已落库的草稿节点 id（既有字段）
		draftNodeId: exec.draftNodeId,
		// ⑬ failureReason：失败步的 detail（人类可读）
		failureReason: failedStep?.detail,
		// ⑭ errorCode：**不猜** ⇒ `unknown`（`ErrorCode` 闭集值之一）
		errorCode: 'unknown',
		// ⑮ autoTried：已自动尝试的事实（各步 `repair#N` 汇总）
		autoTried: autoTriedFacts(exec),
		// ⑯ replaceableNodeIds：**G-1** 可替换的素材节点（仅 render 步 + 草稿已失败时非空；零付费）
		replaceableNodeIds: replaceableMaterialNodeIds(plan, canvas, failedStep?.key, draft?.status),
	}
}

/**
 * ⭐ 累计自动修复时长（毫秒）：`now - 首个 repairAt=`。
 *
 * ⚠️ 无 `repairAt=` ⇒ **0**（尚未开始自动修复 ⇒ 总时长闸不生效，符合语义）。
 */
function autoElapsedMsFrom(exec: DeliveryExecution, now: string): number {
	const stamps: number[] = []
	for (const s of exec.steps) {
		const m = /repairAt=([^\s]+)/.exec(s.detail ?? '')
		if (!m) continue
		const t = Date.parse(m[1]!)
		if (Number.isFinite(t)) stamps.push(t)
	}
	if (stamps.length === 0) return 0
	const start = Math.min(...stamps)
	const end = Date.parse(now)
	if (!Number.isFinite(end)) return 0
	return Math.max(0, end - start)
}

/**
 * ⭐ 已自动尝试的事实（用户在交回前必须知情）：各步 `repair#N` 汇总。
 *
 * ⚠️ `action` 的口径：**该步实际会走的自动动作**（`RepairActionKind`），**不是**步名。
 * ⭐ 取自 shared 的 `repairActionsForStep()`（与 `decideRepair` 第 7 步**同一份动作清单**）
 * ⇒ 本层**不硬编码动作名**。
 * ⚠️ `timeline` 步有**两个**候选（写回 / 重建）⇒ 按 `decideRepair` 第 7c/7d 条**同源**的口径二选一
 * （草稿已落库 ⇒ 写回；否则 ⇒ 重建）——**仅用于交回卡片的展示**，不影响任何判定。
 */
function autoTriedFacts(exec: DeliveryExecution): AutoTriedFact[] {
	const facts: AutoTriedFact[] = []
	for (const s of exec.steps) {
		const m = /repair#(\d+)/.exec(s.detail ?? '')
		if (!m) continue
		const candidates = repairActionsForStep(s.key).filter((a) => a.autoEligible)
		const pick =
			s.key === 'timeline'
				? candidates.find((a) => a.kind === (exec.draftNodeId ? 'retry_export_writeback' : 'retry_timeline_create'))
				: candidates[0]
		if (!pick) continue
		facts.push({ action: pick.kind, attempt: Number.parseInt(m[1]!, 10), result: 'failed' })
	}
	return facts
}

/**
 * ⭐ **D-2 内容降级是否可用**（规格 S-10）：画布上存在**其它** `completed` 的生成节点。
 *
 * ⚠️ 「其它」= **排除**本事务 `plan.clips[].nodeId` 覆盖的全部节点
 * ⚠️ 「素材」= 生成类节点且 `data.status === 'completed'`（与 A1 的 `allClipsCompleted` 同口径）
 * ⚠️ **不**要求素材时长/内容是否匹配该镜头缺口（内容语义本单不做）
 * ⇒ 交回卡片只承诺「有素材可选」，选哪个由用户在 A2-3 点。
 *
 * ⚠️ 若恒为 false ⇒ `degrade_content` 永不进入交回选项 ⇒ **D-2 选项永不出现**
 * ⇒ 拍板「D-2 进交回卡片由用户点选」就等于没做（规格 S-10）。
 */
function hasFallbackMaterial(plan: DeliveryPlan, canvas: CanvasLike): boolean {
	const own = new Set(plan.clips.map((c) => c.nodeId).filter((id): id is string => typeof id === 'string' && id.length > 0))
	for (const node of canvas.nodes) {
		if (own.has(node.id)) continue
		if (String(node.data?.status ?? '') !== 'completed') continue
		return true
	}
	return false
}

/**
 * ⭐⭐ **G-1：可替换的素材节点**（零付费「素材级重生成」闭环的输入）。
 *
 * ⚠️ **口径（判定层之外的唯一事实源 ⇒ 禁前端自造）**：
 * 1. 只有 **render 步**失败才有意义（「素材坏了 ⇒ 渲染失败 ⇒ 换个素材重渲」）；
 *    ⛔ `generate` 步失败不给（用户换素材后重试 generate = **再生成一次 = 新增付费**
 *    ⇒ 与「零付费」承诺冲突）；`timeline` / `trim` 失败更不关素材事。
 * 2. ⭐⭐ **草稿必须已失败**（`failed` / `error`）：render 步失败的事实来源是
 *    「草稿节点状态 ∈ {failed, error}」（`decideRunnerStep` 的 render 分支）⇒
 *    **未产出任何成片** ⇒ 换素材后重新提议渲染是安全的。
 *    ⛔ 若草稿仍在 `generating` / `pending_confirm` ⇒ 渲染**已经消费**了旧素材
 *    （`timelines.render()` 把 timeline **快照**进 generationRecord.metadata）
 *    ⇒ 此时换素材只会让「已排队的渲染」与「新素材」不一致 ⇒ 不给替换入口。
 * 3. 取值 = 计划里**进入时间线**（`plan.timeline.sourceNodeIds`）**且**
 *    确实是 clip 素材（`plan.clips[].nodeId`）**且**画布上真实存在的节点。
 * 4. ⭐ **替换不改 `nodeId`** ⇒ 计划指纹不变 ⇒ 事务的 `planDigest` 仍匹配
 *    ⇒ 替换后可直接 rearm 重跑该步（无需重建事务）。
 */
export function replaceableMaterialNodeIds(
	plan: DeliveryPlan,
	canvas: CanvasLike,
	failedStepKey: string | undefined,
	draftStatus: string | undefined,
): string[] {
	if (failedStepKey !== 'render') return []
	// ⭐⭐ 渲染未失败 ⇒ 旧素材可能已被渲染消费 ⇒ 不提供替换入口（A2-3：宁可少给按钮）
	if (draftStatus !== 'failed' && draftStatus !== 'error') return []
	const clipNodeIds = new Set(
		plan.clips.map((c) => c.nodeId).filter((id): id is string => typeof id === 'string' && id.length > 0),
	)
	const existing = new Set(canvas.nodes.map((n) => n.id))
	const out: string[] = []
	for (const id of plan.timeline.sourceNodeIds) {
		if (!clipNodeIds.has(id)) continue
		if (!existing.has(id)) continue
		if (out.includes(id)) continue
		out.push(id)
	}
	return out
}
