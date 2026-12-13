import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { DeliveryExecution } from '@lnkpi/shared'
// ⭐⭐ **活跃集合的状态谓词只有 shared 这一处实现**（A2-2）。
// 禁止在本文件另写一份状态字面量比较（那是「第二份口径」的经典坑）。
// ⭐ **G-3 的超时判定同样下沉 shared**（`isHandoffExpired`）⇒ 本文件不建第二份计时口径。
import { isActiveDeliveryExecution, isHandoffExpired, DEFAULT_HANDOFF_TIMEOUT_MS } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { DeliveryRunnerService } from './delivery-runner.service'
import { DELIVERY_EXECUTION_KEY } from './delivery-execution.service'

/**
 * A4b-2 周期驱动（tick）。
 *
 * 规格：2026-12-11-delivery-execution-runner-design.md §2.4 / FR-B13。
 *
 * ⭐ 为什么是周期 tick 而不是事件 hook：
 * 渲染 worker 是**独立进程**、生成是 fire-and-forget ⇒ 漏一个事件就永久卡死
 * ⇒ 只能周期重读 SSOT（与仓库既有 worker / reaper 范式同款）。
 *
 * ⛔ **默认关闭**（`DELIVERY_RUNNER_ENABLED === 'true'` 才起 timer）：
 * 执行器会真实发起付费生成 + 渲染；规格 §6 明确「真机验证需单独授权」
 * ⇒ 合并/部署后**不得**未经授权就在生产自动扣费。
 *   `tickOnce()` 不受 flag 限制，供测试与授权后的取证脚本显式调用。
 *
 * ⭐ 活跃集合双通道（防漏 + 防全表扫）：
 * - `register()`：controller 在 `start` 成功后登记（加速，O(1)）；
 * - `recover()`：启动时 + 每 N 轮的**有界**扫描（`updatedAt >= now - 2h`）
 *   ⇒ 进程重启、漏登记都能自愈（FR-B13）。
 *
 * ⭐ 零循环依赖：driver → runner → execution（单向）；
 *   `register()` 由最上层 controller 调用，execution 不反向注入 driver。
 */
const DEFAULT_TICK_INTERVAL_MS = 5_000
const RECOVER_EVERY_TICKS = 12
const RECOVER_LOOKBACK_MS = 2 * 60 * 60 * 1000

type CanvasLike = {
	nodes: Array<{ id: string; type: string; data: Record<string, unknown> }>
	edges: unknown[]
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

/**
 * ⭐ 活跃集合**成员资格**谓词：`running` / `needs_repair` / `awaiting_user` 都算活跃。
 *
 * ⚠️ 为什么 `needs_repair` 也要留在集合里（缺陷单 2026-12-12 §11.2 缺口①）：
 * 事务进入 `needs_repair` 后，若被移出活跃集合，就只能靠 `RECOVER_EVERY_TICKS=12`
 * （12×5s = 60s）的周期扫描侥幸捞回 ⇒ 60s 内用户重试成功则恢复判定**根本不发生**。
 * ⇒ `needs_repair` 事务常驻集合，由 5s tick 持续观察画布事实；
 * 一旦用户重试成功（clip 转 completed），下一次 tick 即触发恢复判定。
 *
 * ⚠️ 为什么 `awaiting_user` 也要留在集合里（A2-2 规格 §5.2）：
 * 交回后事务若被摘除 ⇒ **用户选完没人推进** ⇒ 交回形同虚设（AC-C18）。
 *
 * ⚠️ 这里只管「**是否被访问**」，**不管「是否可推进**」：
 * 可推进资格仍只认 `running`（见 `decideRunnerStep`）⇒ 不放松任何执行语义。
 */
function isActiveExecution(raw: unknown): raw is DeliveryExecution {
	if (!raw || typeof raw !== 'object') return false
	const exec = raw as DeliveryExecution
	return (
		// ⭐⭐ **状态谓词只有这一处**：直接用 shared 的 `isActiveDeliveryExecution`
		// （它已含 `awaiting_user`）⇒ 消除 driver 与 shared 的**口径分叉**。
		// ⛔ **禁止**在本文件另写一份状态字面量比较（那是「第二份口径」的经典坑）。
		// ⚠️ **结构校验原样保留**（`typeof exec.id === 'string' && Array.isArray(exec.steps)`）
		// ⇒ 脏数据不会被登记进活跃集合（规格 S-2 的修订）。
		isActiveDeliveryExecution(exec) &&
		typeof exec.id === 'string' &&
		Array.isArray(exec.steps)
	)
}

@Injectable()
export class DeliveryRunnerDriver implements OnModuleInit, OnModuleDestroy {
	private timer: ReturnType<typeof setInterval> | undefined
	private running = false
	private tickCount = 0
	/** sessionId → 该会话上**活跃事务**（running 或 needs_repair）的锚节点 id 集合。 */
	private readonly active = new Map<string, Set<string>>()

	constructor(
		private readonly prisma: PrismaService,
		private readonly runner: DeliveryRunnerService,
	) {}

	private get intervalMs(): number {
		const raw = Number(process.env.DELIVERY_RUNNER_TICK_INTERVAL_MS)
		return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TICK_INTERVAL_MS
	}

	/**
	 * ⭐ **G-3：交回件超时时长**（毫秒）。默认 24h（shared 单一默认口径）。
	 * 非正数 ⇒ 回落默认 ⇒ 禁「配 0 = 永不超时」的隐式语义（那是另一种语义，需显式开关）。
	 */
	private get handoffTimeoutMs(): number {
		const raw = Number(process.env.DELIVERY_HANDOFF_TIMEOUT_MS)
		return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HANDOFF_TIMEOUT_MS
	}

	/** start 成功后登记（加速通道；失败也不影响恢复扫描兜底）。 */
	register(sessionId: string, nodeId: string): void {
		if (!sessionId || !nodeId) return
		let set = this.active.get(sessionId)
		if (!set) {
			set = new Set<string>()
			this.active.set(sessionId, set)
		}
		set.add(nodeId)
	}

	/** 活跃集合的只读快照（测试与取证用）。 */
	activeEntries(): Array<{ sessionId: string; nodeIds: string[] }> {
		return [...this.active.entries()].map(([sessionId, set]) => ({ sessionId, nodeIds: [...set] }))
	}

	onModuleInit(): void {
		if (process.env.DELIVERY_RUNNER_ENABLED !== 'true') return
		// 启动时先恢复一次，再起周期 timer（单飞：tickOnce 内部已保护）
		void this.recover().catch((err) => console.warn('[delivery-runner] recover failed', err))
		this.timer = setInterval(() => void this.tickOnce(), this.intervalMs)
		this.timer.unref?.()
	}

	onModuleDestroy(): void {
		if (this.timer) {
			clearInterval(this.timer)
			this.timer = undefined
		}
	}

	/** 有界恢复扫描：最近 2h 内更新的会话里找活跃事务（running / needs_repair）并登记。 */
	async recover(now = new Date()): Promise<number> {
		const cutoff = new Date(now.getTime() - RECOVER_LOOKBACK_MS)
		const sessions = await this.prisma.session.findMany({
			where: { updatedAt: { gte: cutoff } },
			select: { id: true, userId: true, canvasData: true },
		})
		let found = 0
		for (const session of sessions) {
			const canvas = parseCanvas(session.canvasData)
			for (const node of canvas.nodes) {
				if (isActiveExecution(node.data?.[DELIVERY_EXECUTION_KEY])) {
					this.register(session.id, node.id)
					found++
				}
			}
		}
		return found
	}

	/** 单飞 tick：慢 tick 不重叠（同 video-timeline.worker.ts 范式）。 */
	async tickOnce(): Promise<void> {
		if (this.running) return
		this.running = true
		try {
			this.tickCount++
			// 周期恢复（权威通道）：漏登记 / 进程重启都能自愈
			if (this.tickCount === 1 || this.tickCount % RECOVER_EVERY_TICKS === 0) {
				await this.recover().catch((err) => console.warn('[delivery-runner] recover failed', err))
			}
			const entries = [...this.active.entries()]
			for (const [sessionId, nodeIds] of entries) {
			for (const nodeId of nodeIds) {
				// 取 userId **与** canvasData（一次查询两用）：G-3 需要读事务状态判定是否超时。
				const session = await this.prisma.session.findUnique({
					where: { id: sessionId },
					select: { userId: true, canvasData: true },
				})
				if (!session) {
					this.unregister(sessionId, nodeId)
					continue
				}
				// ── G-3：交回件超时 ⇒ 本轮**不再**调用 runner.tick（省掉它内部的 canvas 读取 + 守卫判定）──
				//
				// ⚠️⚠️ **绝不 `unregister`**：交回件仍在画布 SSOT 上 ⇒ 用户的修复项卡片仍显示、仍可点；
				//   若此时把事务摘出活跃集合，用户点选后要等 `RECOVER_EVERY_TICKS=12`（60s）的恢复扫描
				//   才能被重新纳入 ⇒ 直接踩中 A2-3 的核心红线「**点了没反应**」。
				//   ⇒ 超时只停「无谓的扫描」，**不改变事务的受管辖状态**（2026-12-13 用户拍板）。
				const anchor = parseCanvas(session.canvasData).nodes.find((n) => n.id === nodeId)
				const exec = anchor?.data?.[DELIVERY_EXECUTION_KEY] as DeliveryExecution | undefined
				if (isHandoffExpired(exec, Date.now(), this.handoffTimeoutMs)) {
					continue
				}
				try {
					await this.runner.tick({ sessionId, userId: session.userId, nodeId })
				} catch (err) {
					console.warn(`[delivery-runner] tick failed ${sessionId}/${nodeId}`, err)
				}
					// tick 后事务若已**终态**（completed）⇒ 移出活跃集合（不永久占用）
				// ⚠️ `needs_repair` **不**移出（缺口①）：它需要被持续观察以触发恢复判定。
					const current = await this.prisma.session.findUnique({
						where: { id: sessionId },
						select: { canvasData: true },
					})
					const canvas = parseCanvas(current?.canvasData)
					const node = canvas.nodes.find((n) => n.id === nodeId)
					if (node && !isActiveExecution(node.data?.[DELIVERY_EXECUTION_KEY])) {
						this.unregister(sessionId, nodeId)
					}
				}
			}
		} finally {
			this.running = false
		}
	}

	private unregister(sessionId: string, nodeId: string): void {
		const set = this.active.get(sessionId)
		if (!set) return
		set.delete(nodeId)
		if (set.size === 0) this.active.delete(sessionId)
	}
}
