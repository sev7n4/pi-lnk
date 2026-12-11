import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import {
	decideRunnerResume,
	decideRunnerStep,
	deliveryPlanDigest,
	exportWritebackOps,
	validateDeliveryPlan,
	type DeliveryExecution,
	type DeliveryPlan,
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
}

type CanvasNode = { id: string; type: string; data: Record<string, unknown> }
type CanvasLike = { nodes: CanvasNode[]; edges: Array<{ id: string; source: string; target: string }> }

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
				return { ok: true, decision: { kind: 'noop' } }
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
}
