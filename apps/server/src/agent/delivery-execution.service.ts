import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import {
	advanceDeliveryExecution,
	completeDeliveryExecution,
	deliveryExecutionId,
	deliveryExecutionPlanMatches,
	deliveryPlanDigest,
	ensureRepairAt,
	failDeliveryExecution,
	handoffDeliveryExecution,
	rearmDeliveryExecution,
	repairDeliveryExecution,
	resumeDeliveryExecution,
	startDeliveryExecution,
	validateDeliveryPlan,
	type DeliveryExecution,
	type DeliveryExecutionStepKey,
	type DeliveryPlan,
	type RearmRejectReason,
	type RepairActionKind,
	type RepairHandoff,
} from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { transactGovernedCanvasOps } from '../sessions/canvas-op-write'
import { SessionEventBus } from '../points/session-event-bus.service'
import { VideoTimelineService } from './video-timeline.service'
import { PersistRemoteService } from '../assets/persist-remote.service'

/**
 * 交付执行事务（服务端以计划驱动）。
 *
 * 规格：2026-12-11-delivery-execution-transaction-design.md §2 / FR-B1..FR-B8。
 *
 * ⭐ 这个服务存在的理由（父计划 §A4 前置核实收敛出的第①件）：
 * 现状 `propose_generation → run_video_generation → video_timeline_create → …`
 * 每一步都由**模型自由发起** ⇒「用户确认的到底是什么」「执行是否按确认走」
 * 都**无法机械判定**（FR-2 §4.2 的实质失败）。
 * ⇒ 本服务让服务端持有 `DeliveryPlan`，并**以计划驱动**事务推进。
 *
 * ⭐ 为什么不用 `AgentCanvasToolsService`（避免循环依赖）：
 * `AgentCanvasToolsService` 是 Nest 侧最大的一块，且 `AgentService` 已注入它；
 * 若本服务反向注入它 ⇒ `AgentService → … → DeliveryExecutionService → AgentCanvasToolsService`
 * 容易成环（#398 部署事故：直接 import 类会静默拿到 undefined DI token）。
 * ⇒ 采用**与 `VideoTimelineService` 同范式**：直接用 `PrismaService` +
 * `transactGovernedCanvasOps` 读写画布 ⇒ **零新增依赖、零成环风险**。
 */

export type DeliveryExecutionStartResult =
	| { ok: true; data: { execution: DeliveryExecution; deduped: boolean } }
	| { ok: false; error: string; reason: string }

type CanvasLike = {
	nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>
	edges: Array<{ id: string; source: string; target: string }>
}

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

/** node.data 上的事务字段名（与 `deliveryPlan` 同域）。 */
export const DELIVERY_EXECUTION_KEY = 'deliveryExecution'

@Injectable()
export class DeliveryExecutionService {
	constructor(
		private readonly prisma: PrismaService,
		/**
		 * ⭐⭐ **时间线服务**（G-1b）：「替换素材」需要刷新轨道素材指针。
		 *
		 * ⚠️ **不成环**：`VideoTimelineService` 只依赖 `PrismaService` / `MediaService` /
		 * `PersistRemoteService` ⇒ **叶子服务** ⇒ 与本服务互注不产生 Nest 实例化环
		 * （本文件顶部注记的成环风险只针对 `AgentCanvasToolsService`）。
		 */
		private readonly timelines: VideoTimelineService,
		/**
		 * ⭐⭐ **素材持久化服务**（G-1b）：素材回写源节点（**既有通路，零付费**）。
		 *
		 * ⚠️ 同上：`PersistRemoteService` 依赖 `PrismaService` / `MediaService` /
		 * `StorageAdapter` ⇒ 叶子服务 ⇒ 不成环。
		 */
		private readonly persist: PersistRemoteService,
		/**
		 * ⭐ **可选注入**：进度投影是**增强**而非事务正确性的一部分
		 * （事务 SSOT 在 `node.data.deliveryExecution`，DB 权威）⇒ bus 缺失时降级为
		 * 「只落盘不投影」，**不得**因此让事务本身失败。
		 */
		private readonly eventBus?: SessionEventBus,
	) {}

	/**
	 * 投影执行进度到前端（选项 a：服务端直产 task 事件，不经模型）。
	 *
	 * ⚠️ 失败不抛：投影失败不影响事务落盘（事务正确性优先于展示）。
	 */
	private emitProgress(sessionId: string, nodeId: string, execution: DeliveryExecution): void {
		if (!this.eventBus) return
		try {
			this.eventBus.emitDeliveryExecution({
				sessionId,
				nodeId,
				state: execution.state,
				steps: execution.steps.map((s) => ({
					key: s.key,
					status: s.status,
					...(s.detail !== undefined ? { detail: s.detail } : {}),
				})),
			})
		} catch {
			/* 投影失败不炸事务 */
		}
	}

	private async ownedSession(sessionId: string, userId: string) {
		const session = await this.prisma.session.findFirst({ where: { id: sessionId, userId } })
		if (!session) throw new ForbiddenException('无权访问该画布')
		return session
	}

	/**
	 * 读节点上的交付计划（**服务端写侧校验过的归一化副本**）。
	 *
	 * ⚠️ 这里**不重新信任模型**：node.data 上的计划是 A4a 写侧校验后才落的，
	 * 本服务仍再校验一次（防御纵深：读侧独立口径，避免任一侧漂移导致静默分叉）。
	 */
	private readPlan(node: CanvasLike['nodes'][number] | undefined): DeliveryPlan | null {
		if (!node) return null
		const raw = node.data?.deliveryPlan
		if (raw === undefined || raw === null) return null
		const checked = validateDeliveryPlan(raw)
		return checked.ok ? checked.plan : null
	}

	private readExecution(node: CanvasLike['nodes'][number] | undefined): DeliveryExecution | null {
		if (!node) return null
		const raw = node.data?.[DELIVERY_EXECUTION_KEY]
		if (!raw || typeof raw !== 'object') return null
		const exec = raw as DeliveryExecution
		if (typeof exec.id !== 'string' || typeof exec.planDigest !== 'string' || !Array.isArray(exec.steps)) return null
		return exec
	}

	/**
	 * 启动执行事务。
	 *
	 * ⭐ **fail-closed（FR-B2 / AC-B4）**：计划缺失或非法 ⇒ **不建事务、不执行任何步骤**，
	 * 返回明确的 reason（不抛 500、不静默按模型自由意图继续）。
	 */
	async start(input: { sessionId: string; userId: string; nodeId: string }): Promise<DeliveryExecutionStartResult> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const plan = this.readPlan(node)
		if (!plan) {
			return {
				ok: false,
				error: '节点上没有可用的交付计划（deliveryPlan 缺失或非法）',
				reason: 'missing_delivery_plan',
			}
		}

		// 计划指纹（复用 A1 的唯一口径；与 A3 收据同一份）。
		const digest = deliveryPlanDigest(plan)

		// 幂等：同节点已有事务 ⇒ 复用，不产生第二个（FR-B8 / AC-B8）。
		const existing = this.readExecution(node)
		if (existing && existing.id === deliveryExecutionId(digest, input.sessionId)) {
			return { ok: true, data: { execution: existing, deduped: true } }
		}

		const execution = startDeliveryExecution(plan, digest, new Date().toISOString(), input.sessionId)

		const written = await this.writeExecution(input.sessionId, input.nodeId, execution)
		if (!written) return { ok: false, error: '画布写入未生效', reason: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, execution)

		return { ok: true, data: { execution, deduped: false } }
	}

	/** 读事务（供查询端点与推进点使用）。 */
	async get(input: { sessionId: string; userId: string; nodeId: string }): Promise<DeliveryExecution | null> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		return this.readExecution(node)
	}

	/**
	 * 推进某一步。
	 *
	 * ⭐ **计划指纹比对（FR-B3 / AC-B3）**：推进前必须比对当前计划指纹与事务内指纹；
	 * 不一致 ⇒ 计划已被改写 ⇒ **不得继续执行**（关键字段变更必须重新确认）。
	 */
	async advance(input: {
		sessionId: string
		userId: string
		nodeId: string
		key: DeliveryExecutionStepKey
		status: 'running' | 'done' | 'failed'
		detail?: string
	}): Promise<{ ok: boolean; execution: DeliveryExecution | null; error?: string }> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			const failed = failDeliveryExecution(execution, input.key, '计划已变更，需重新确认', new Date().toISOString())
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		const now = new Date().toISOString()
		let next: DeliveryExecution
		if (input.status === 'failed') {
			// ⭐⭐⭐ **顺序：先失败转移（合并标记）→ 再单调推进**（P0 修复，2026-12-12 生产取证）。
			//
			// ⚠️⚠️ **旧顺序（advance → fail）是 P0 的直接成因**：
			//   `advanceDeliveryExecution` 整体替换了 `step.detail` ⇒ `failDeliveryExecution`
			//   执行「标记合并」时，旧标记（`resume#N` / `repair#N` / `repairAt=`）**已被丢弃**
			//   ⇒ 合了个空 ⇒ `deliveryRepairCount` 恒 0 ⇒ 三重上界永不触发
			//   ⇒ 生产实证：事务无限 `running ↔ needs_repair` 震荡，永不交回。
			// ⇒ 现在：失败转移**先**做（把旧标记合并进新 detail），单调推进只改 status。
			//   `failDeliveryExecution` 已经把该步置为 `failed` ⇒ 后续单调推进是幂等 no-op。
			next = failDeliveryExecution(execution, input.key, input.detail, now)
		} else {
			next = advanceDeliveryExecution(execution, input.key, input.status, input.detail, now)
			if (input.status === 'done') {
				next = completeDeliveryExecution(next, now)
			}
		}

		await this.writeExecution(input.sessionId, input.nodeId, next)
		this.emitProgress(input.sessionId, input.nodeId, next)
		return { ok: true, execution: next }
	}

	/** 把事务写回 `node.data.deliveryExecution`（与 `deliveryPlan` 同域）。 */
	private async writeExecution(sessionId: string, nodeId: string, execution: DeliveryExecution): Promise<boolean> {
		const result = await transactGovernedCanvasOps(
			this.prisma,
			sessionId,
			(canvas) => ({
				ops: [
					{
						type: 'update_node' as const,
						payload: { id: nodeId, data: { [DELIVERY_EXECUTION_KEY]: execution } },
					},
				],
			}),
			{ onStaged: 'conflict' },
		)
		return result.outcome === 'applied'
	}

	/**
	 * 恢复事务（`needs_repair` ⇒ `running`）。
	 *
	 * ⭐ 这是**唯一**把事务拉回 running 的写入口（`advance()` 不做这件事）。
	 * 判定（能不能恢复）在 shared 纯函数 `decideRunnerResume`；
	 * 本方法只负责「按判定执行 + 落盘 + 投影」。
	 *
	 * ⭐ **计划指纹守卫**（与 `advance()` 同源）：计划已被改写 ⇒ 不得恢复
	 * （关键字段变更必须重新确认，FR-B3）⇒ 直接置 `needs_repair` 并返回失败。
	 */
	async resume(input: {
		sessionId: string
		userId: string
		nodeId: string
		key: DeliveryExecutionStepKey
	}): Promise<{ ok: boolean; execution: DeliveryExecution | null; error?: string }> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }
		if (execution.state !== 'needs_repair') {
			return { ok: false, execution, error: 'not_repairable' }
		}

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			const failed = failDeliveryExecution(execution, input.key, '计划已变更，需重新确认', new Date().toISOString())
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		const resumed = resumeDeliveryExecution(execution, input.key, new Date().toISOString())
		// ⭐ 未真正恢复（守卫拒绝）⇒ 不写盘、不投影（幂等）
		if (resumed === execution) return { ok: false, execution, error: 'resume_rejected' }

		const written = await this.writeExecution(input.sessionId, input.nodeId, resumed)
		if (!written) return { ok: false, execution: null, error: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, resumed)
		return { ok: true, execution: resumed }
	}

	/**
	 * ⭐⭐ **自动修复入口（A2-2）**：把失败步重置为**可执行态**（`pending`）+ 事务回 `running`。
	 *
	 * ⚠️⚠️ **为什么只需「重置步」而无需派发动作**：
	 * A2-1 的四个修复动作（`retry_render` / `retry_export_writeback` /
	 * `retry_timeline_create` / `retry_trim`）**已被既有 `decideRunnerStep` 全覆盖**
	 * —— 草稿就绪 ⇒ 派发 `render`；草稿存在且 export 不匹配 ⇒ 派发 `export_writeback`；
	 * 草稿不存在 ⇒ 派发 `timeline_create`；trim 步 ⇒ 派发 `trim`。
	 * ⇒ 本方法只把步放回 `pending`，**下一 tick 由既有 `decideRunnerStep` 正常推进**
	 * ⇒ 零适配器、零新动作、零第二套推进逻辑。
	 *
	 * ⭐ **`repairAt=` 时间戳（本单新增，写在既有 `detail` 里 ⇒ 零新字段）**：
	 * 累计自动修复时长（`autoElapsedMs`）需要「首次开始自动修复」的起点。
	 * ⚠️ **只写一次**（幂等）：每次都写 ⇒ 起点被不断刷新 ⇒ 总时长上界永不触发。
	 * ⚠️ `repairDeliveryExecution` 只**替换** `repair#N`、**保留** detail 全文
	 * ⇒ `repairAt=` 不会被覆盖（与 D-R3 的合并逻辑同源）。
	 */
	async repair(input: {
		sessionId: string
		userId: string
		nodeId: string
		key: DeliveryExecutionStepKey
	}): Promise<{ ok: boolean; execution: DeliveryExecution | null; error?: string }> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }
		if (execution.state !== 'needs_repair') {
			return { ok: false, execution, error: 'not_repairable' }
		}

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			const failed = failDeliveryExecution(execution, input.key, '计划已变更，需重新确认', new Date().toISOString())
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		const now = new Date().toISOString()
		const stamped = ensureRepairAt(execution, input.key, now)
		const next = repairDeliveryExecution(stamped, input.key, now)
		// ⭐ 未真正转移（守卫拒绝：步不是 failed）⇒ 不写盘、不投影（幂等）
		if (next === stamped || next === execution) {
			return { ok: false, execution, error: 'repair_rejected' }
		}

		const written = await this.writeExecution(input.sessionId, input.nodeId, next)
		if (!written) return { ok: false, execution: null, error: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, next)
		return { ok: true, execution: next }
	}

	/**
	 * ⭐⭐ **交回入口（A2-2）**：`needs_repair ⇒ awaiting_user`（交回用户，由用户点选修复方式）。
	 *
	 * ⚠️ **禁复用 `advance`**：`advanceDeliveryExecution` 是**单调**的（`failed` 步不得改回）
	 * ⇒ 交回与修复都必须走**显式**的新方法（与既有 `resume()` 同构，A1 已有先例）。
	 *
	 * ⭐ **为什么交回后必须离开 `needs_repair`**：留在 `needs_repair` ⇒ tick 每 5 秒把它当
	 * 「待自动修复」再跑一轮 ⇒ 空转 + 白耗重试计数 + 提前触上界 ⇒ 交回形同虚设。
	 */
	async handoff(input: {
		sessionId: string
		userId: string
		nodeId: string
		key: DeliveryExecutionStepKey
		detail?: string
		/**
		 * ⭐⭐ **结构化交回件**（AC-D11 / 上游 §5.5 三段式交回契约）：
		 * `repairOptions`（可选修复项 + 代价标注）、`autoTried`（已自动尝试的事实）等。
		 *
		 * ⚠️ **必须落库**（不是只在内存里传给前端）：前端（A2-3）从**画布 SSOT** 读
		 * `node.data.deliveryExecution.handoff` ⇒ 不落库 ⇒ 刷新页面后修复卡片消失
		 * ⇒ 「用户选完没人推进」（AC-C18 失效）。
		 */
		handoff?: RepairHandoff
	}): Promise<{ ok: boolean; execution: DeliveryExecution | null; error?: string }> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }
		if (execution.state !== 'needs_repair') {
			return { ok: false, execution, error: 'not_handoffable' }
		}

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			const failed = failDeliveryExecution(execution, input.key, '计划已变更，需重新确认', new Date().toISOString())
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		// ⭐ 交回件挂在事务上（`handoff` 字段）⇒ 与 `state` 同生命周期 ⇒ 前端单一读取点
		const withHandoff: DeliveryExecution = input.handoff
			? { ...execution, handoff: input.handoff }
			: execution
		const next = handoffDeliveryExecution(withHandoff, input.key, input.detail, new Date().toISOString())
		if (next === withHandoff) return { ok: false, execution, error: 'handoff_rejected' }

		const written = await this.writeExecution(input.sessionId, input.nodeId, next)
		if (!written) return { ok: false, execution: null, error: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, next)
		return { ok: true, execution: next }
	}

	/**
	 * ⭐⭐⭐ **重新武装入口（A2-3）**：用户在交回卡片上点选了修复项 ⇒ 事务回到可推进状态。
	 *
	 * ⚠️⚠️ **为什么必须是独立入口（不复活 `repair()`）**：
	 * `repair()` 的守卫是 `state === 'needs_repair'`（**自动**自愈路径）；
	 * 本方法面对的是 `state === 'awaiting_user'`（**用户显式选择**路径）⇒ 语义、守卫、
	 * 后果全不同 ⇒ 复用会让「自动」与「人工」两条路径互相污染
	 * （规格 §5.7 的隔离纪律：A1 `resume` / A2 `repair` / A2-3 `rearm` 三入口必须彼此独立）。
	 *
	 * ⭐ **零付费保证**：本方法**不执行**任何付费动作。付费选项（`resubmit_generate`）
	 * 不在服务端可执行白名单内 ⇒ `rearmDeliveryExecution` 显式拒绝（`option_not_executable`）
	 * ⇒ 服务端**不存在**任何「用户点一下就扣费」的路径。
	 *
	 * ⭐ **计划指纹守卫**（与 `advance()` / `resume()` / `repair()` 同源）：
	 * 计划已被改写 ⇒ 交回件描述的已是旧计划 ⇒ 不得重新武装 ⇒ 事务回到 `needs_repair`（A1 域）。
	 */
	async rearm(input: {
		sessionId: string
		userId: string
		nodeId: string
		choiceKind: RepairActionKind
	}): Promise<{
		ok: boolean
		execution: DeliveryExecution | null
		error?: string
		reason?: RearmRejectReason
	}> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }
		if (execution.state !== 'awaiting_user') {
			return { ok: false, execution, error: 'not_rearmable' }
		}

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			// ⚠️ 计划已变 ⇒ 交回件失效 ⇒ 事务回 `needs_repair`（A1 域等复活），并给出明确失败原因。
			const failedStepKey =
				execution.handoff?.stepKey ??
				execution.steps.find((s) => s.status === 'failed')?.key ??
				'render'
			const failed = failDeliveryExecution(
				execution,
				failedStepKey,
				'计划已变更，需重新确认',
				new Date().toISOString(),
			)
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		const result = rearmDeliveryExecution(execution, input.choiceKind, new Date().toISOString())
		// ⭐ 守卫拒绝（选项不合法 / 步不是 failed / 不可执行）⇒ 不写盘、不投影（幂等）
		if (!result.ok) {
			return { ok: false, execution, error: 'rearm_rejected', reason: result.reason }
		}

		const written = await this.writeExecution(input.sessionId, input.nodeId, result.execution)
		if (!written) return { ok: false, execution: null, error: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, result.execution)
		return { ok: true, execution: result.execution }
	}

	/**
	 * ⭐⭐ **G-1b · 「替换素材」**（零付费）：用户上传新素材替换某个 clip 的素材
	 * ⇒ 刷新时间线轨道素材指针 ⇒ 草稿重置 ⇒ 事务重新武装 ⇒ 下一 tick 用新素材重渲。
	 *
	 * ⚠️ **为什么整条链放在服务端一次完成**（而不是前端分两次调）：
	 * 素材回写与轨道刷新之间若留客户端空窗 ⇒ runner 的 tick 可能抢先用**旧**素材渲染
	 * ⇒ 用户换完素材看到的仍是旧画面。
	 * ⇒ 收进一次调用后，中途事务处于 `awaiting_user`（runner **不会**派发 render）
	 * ⇒ 无空窗、无竞态。
	 *
	 * ⛔ **零付费**：本方法不触发任何生成（素材由用户上传；重渲沿用既有 render 通路）。
	 * ⛔ **不改 `nodeId`** ⇒ 计划指纹不变 ⇒ 事务无需重建。
	 */
	async replaceMaterial(input: {
		sessionId: string
		userId: string
		nodeId: string
		replaceNodeId: string
		url: string
	}): Promise<{
		ok: boolean
		execution: DeliveryExecution | null
		error?: string
		reason?: string
	}> {
		const session = await this.ownedSession(input.sessionId, input.userId)
		const canvas = parseCanvas(session.canvasData)
		const node = canvas.nodes.find((n) => n.id === input.nodeId)
		if (!node) throw new NotFoundException('节点不存在')

		const execution = this.readExecution(node)
		if (!execution) return { ok: false, execution: null, error: 'no_execution' }
		if (execution.state !== 'awaiting_user') {
			return { ok: false, execution, error: 'not_rearmable' }
		}
		const handoff = execution.handoff
		if (!handoff) return { ok: false, execution, error: 'no_handoff' }

		// ⭐⭐ **fail-closed**：目标必须在本交回件声明的「可替换素材节点」集合里
		// （口径在服务端判定层；禁本端另算口径 ⇒ 禁前端自造）。
		if (!(handoff.replaceableNodeIds ?? []).includes(input.replaceNodeId)) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'node_not_replaceable' }
		}

		const plan = this.readPlan(node)
		const digest = plan ? deliveryPlanDigest(plan) : null
		if (!digest || !deliveryExecutionPlanMatches(execution, digest)) {
			const failedStepKey =
				execution.handoff?.stepKey ??
				execution.steps.find((s) => s.status === 'failed')?.key ??
				'render'
			const failed = failDeliveryExecution(
				execution,
				failedStepKey,
				'计划已变更，需重新确认',
				new Date().toISOString(),
			)
			await this.writeExecution(input.sessionId, input.nodeId, failed)
			this.emitProgress(input.sessionId, input.nodeId, failed)
			return { ok: false, execution: failed, error: 'plan_changed' }
		}

		// 源节点必须在画布上、类型合法（时间线只认 image / video / audio）
		const source = canvas.nodes.find((n) => n.id === input.replaceNodeId)
		if (!source) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'source_node_missing' }
		}
		const kind =
			source.type === 'image' || source.type === 'video' || source.type === 'audio' ? source.type : null
		if (!kind) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'unsupported_source_type' }
		}

		const draftNodeId = execution.draftNodeId
		if (!draftNodeId) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'draft_node_missing' }
		}

		// ① **素材回写源节点**（既有通路 `persistRemote` + `rewriteNodeUrl`；零付费）
		let persistedUrl: string
		try {
			const persisted = await this.persist.persistRemote({
				userId: input.userId,
				url: input.url,
				kind,
				label: String(source.data?.title ?? ''),
				sessionId: input.sessionId,
				sourceNodeId: input.replaceNodeId,
				replaceNodeUrl: true,
			})
			persistedUrl = persisted.persistedUrl
		} catch {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'material_persist_failed' }
		}

		// ⭐⭐ **回写是否真的生效**：`rewriteNodeUrl` 遇 `stagedActions` 会**退让**（skip）
		// ⇒ 节点 url 没变 ⇒ 若不校验 ⇒ 轨道刷新到旧 url ⇒ 用户「点了没反应」。
		// ⇒ 显式回读画布核对（比对 `persistedUrl`，精确而非「变了没」）。
		const afterCanvas = parseCanvas(
			(await this.prisma.session.findFirst({ where: { id: input.sessionId, userId: input.userId } }))
				?.canvasData,
		)
		const afterUrl = String(
			afterCanvas.nodes.find((n) => n.id === input.replaceNodeId)?.data?.url ?? '',
		)
		if (afterUrl !== persistedUrl) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'material_write_skipped' }
		}

		// ② **刷新轨道素材指针**（原地；`sources` 取当前画布 url ⇒ 就是刚写进去的新 url）
		const refreshed = await this.timelines.edit({
			sessionId: input.sessionId,
			userId: input.userId,
			nodeId: draftNodeId,
			ops: [{ op: 'replace_source', node_id: input.replaceNodeId }],
		})
		if (!refreshed.ok) {
			return { ok: false, execution, error: 'replace_material_rejected', reason: 'timeline_refresh_failed' }
		}

		// ③ **草稿重置**（仅失败态才重置 ⇒ 幂等；与执行器 `prepareRepair` 同一 service / 同一 op）
		const draftStatus = String(
			afterCanvas.nodes.find((n) => n.id === draftNodeId)?.data?.status ?? '',
		)
		if (draftStatus === 'failed' || draftStatus === 'error') {
			const reset = await this.timelines.edit({
				sessionId: input.sessionId,
				userId: input.userId,
				nodeId: draftNodeId,
				ops: [{ op: 'request_render' }],
			})
			if (!reset.ok) {
				return { ok: false, execution, error: 'replace_material_rejected', reason: 'draft_reset_failed' }
			}
		}

		// ④ **重新武装**（复用既有守卫：选项须在交回件里 + 步须处于 failed）
		const result = rearmDeliveryExecution(execution, 'retry_render', new Date().toISOString())
		if (!result.ok) {
			return { ok: false, execution, error: 'rearm_rejected', reason: result.reason }
		}

		const written = await this.writeExecution(input.sessionId, input.nodeId, result.execution)
		if (!written) return { ok: false, execution: null, error: 'canvas_write_failed' }

		this.emitProgress(input.sessionId, input.nodeId, result.execution)
		return { ok: true, execution: result.execution }
	}
}
