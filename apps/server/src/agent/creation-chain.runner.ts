import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { ChainExecutionState } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { CreationChainService } from './creation-chain.service'

/**
 * 七步链周期驱动（5s tick + 活跃集合），复用 `DeliveryRunnerDriver` 纪律：
 * - 默认关闭（`CREATION_CHAIN_RUNNER_ENABLED === 'true'` 才起 timer），
 *   `tickOnce()` 不受 flag 限制，供测试与授权取证显式调用；
 * - 活跃集合双通道：`register()` 加速通道 + `recover()` 有界扫描（最近 2h 更新的链）；
 * - ⭐ G-3 硬判据：`awaiting_user` / `needs_repair` **绝不 `unregister`**，
 *   只有 `completed` / `cancelled` 终态才摘除；`needs_repair` 不自动重试
 *   （是否可推进仍完全由 shared `decideChainStep` 决定，本驱动不建第二份判定口径）。
 */
const DEFAULT_TICK_INTERVAL_MS = 5_000
const RECOVER_EVERY_TICKS = 12
const RECOVER_LOOKBACK_MS = 2 * 60 * 60 * 1000
const TERMINAL_CHAIN_STATES: readonly ChainExecutionState[] = ['completed', 'cancelled']

function isTerminalChainState(raw: unknown): boolean {
	return typeof raw === 'string' && (TERMINAL_CHAIN_STATES as readonly string[]).includes(raw)
}

@Injectable()
export class CreationChainRunner implements OnModuleInit, OnModuleDestroy {
	private timer: ReturnType<typeof setInterval> | undefined
	private running = false
	private tickCount = 0
	/** 受管辖的 chainId 活跃集合（running / awaiting_user / needs_repair）。 */
	private readonly active = new Set<string>()

	constructor(
		private readonly prisma: PrismaService,
		private readonly service: CreationChainService,
	) {}

	private get intervalMs(): number {
		const raw = Number(process.env.CREATION_CHAIN_RUNNER_TICK_INTERVAL_MS)
		return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TICK_INTERVAL_MS
	}

	register(chainId: string): void {
		if (chainId) this.active.add(chainId)
	}

	/** 活跃集合只读快照（测试与取证用）。 */
	activeEntries(): string[] {
		return [...this.active]
	}

	onModuleInit(): void {
		if (process.env.CREATION_CHAIN_RUNNER_ENABLED !== 'true') return
		void this.recover().catch((err) => console.warn('[creation-chain] recover failed', err))
		this.timer = setInterval(() => void this.tickOnce(), this.intervalMs)
		this.timer.unref?.()
	}

	onModuleDestroy(): void {
		if (this.timer) {
			clearInterval(this.timer)
			this.timer = undefined
		}
	}

	/** 有界恢复扫描：最近 2h 更新的非终态链重新纳入活跃集合。 */
	async recover(now = new Date()): Promise<number> {
		const cutoff = new Date(now.getTime() - RECOVER_LOOKBACK_MS)
		const rows = await this.prisma.creationChain.findMany({
			where: { updatedAt: { gte: cutoff } },
			select: { id: true, state: true },
		})
		let found = 0
		for (const row of rows) {
			if (!isTerminalChainState(row.state)) {
				this.register(row.id)
				found++
			}
		}
		return found
	}

	/** 单飞 tick：慢 tick 不重叠。 */
	async tickOnce(): Promise<void> {
		if (this.running) return
		this.running = true
		try {
			this.tickCount++
			if (this.tickCount === 1 || this.tickCount % RECOVER_EVERY_TICKS === 0) {
				await this.recover().catch((err) => console.warn('[creation-chain] recover failed', err))
				// ⭐ D6 回扫（2027-01-02，规格 2027-01-02-creation-chain-rescue-scan-design）：
				// 合格门作答发生在触发判据部署窗口前 / 作答时刻建链被吞（controller catch）的会话，
				// 由本节奏 ≤60s 补建。判据零复制（回扫内部只调既有 autoCreateFromParameterAnswer）；
				// 异常被吞不影响 tick 主循环（与 recover 同纪律）。
				await this.service
					.rescueMissingChains()
					.catch((err) => console.warn('[creation-chain] rescue failed', err))
			}
			for (const chainId of [...this.active]) {
				try {
					await this.service.tick(chainId)
				} catch (err) {
					console.warn(`[creation-chain] tick failed ${chainId}`, err)
				}
				const current = await this.prisma.creationChain.findUnique({
					where: { id: chainId },
					select: { state: true },
				})
				// ⚠️ 绝不因 awaiting_user / needs_repair 摘除；只有终态与链不存在才摘除。
				if (!current || isTerminalChainState(current.state)) {
					this.active.delete(chainId)
				}
			}
		} finally {
			this.running = false
		}
	}
}
