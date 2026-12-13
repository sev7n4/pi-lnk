import { describe, it, expect } from 'vitest'
import { Test } from '@nestjs/testing'
import { PrismaModule } from '../prisma/prisma.module'
import { StorageModule } from '../storage/storage.module'
import { MediaModule } from '../media/media.module'
import { AssetsModule } from '../assets/assets.module'
import { PointsModule } from '../points/points.module'
import { VideoTimelineService } from './video-timeline.service'
import { DeliveryExecutionService } from './delivery-execution.service'

/**
 * G-1b · 交付执行服务的 **DI 装配冒烟**（生产事故防护网）。
 *
 * 背景（沿用 `payment.di-smoke.test.ts` 的事故教训，2026-10-17）：
 * 单元测试全部直接 `new Service(...)` ⇒ **绕过 Nest DI 容器** ⇒
 * 「新加的构造依赖在模块图里解析不到」这类缺陷在全部单测里不可见，
 * 一上线容器无限重启、health 全红。
 * ⛔ **tsc 不查模块图** ⇒ 必须有一条真装配判据。
 *
 * ⭐ 本单把 `VideoTimelineService` + `PersistRemoteService` 注入了
 * `DeliveryExecutionService`（G-1b 新增依赖）⇒ 必须证明这三者能在**生产同款**
 * 模块图里解析成功：
 *
 *   PrismaModule（@Global → PrismaService）
 *     └─ StorageModule（@Global → STORAGE_ADAPTER）
 *        └─ MediaModule（→ MediaService）
 *           ├─ PointsModule（→ SessionEventBus，生产同款：agent.module 也 import 它）
 *           └─ AssetsModule（→ PersistRemoteService，exports）
 *              ⇒ VideoTimelineService / DeliveryExecutionService 可解析
 *
 * ⚠️ `VideoTimelineService` 在生产里由 `agent.module` 直接提供（本测试同款）；
 *    `PersistRemoteService` 由 `AssetsModule` 提供并 exports（生产同款）。
 *
 * 💡 **本判据的额外价值**：首跑即暴露「`SessionEventBus` 参数虽写成 `?` 但 Nest 仍要求
 *    解析」这一事实（TS 的 `?` **不**等于 Nest 的 `@Optional()`）⇒ 提醒：
 *    任何「可选注入」都必须真的加 `@Optional()`，否则模块图一改就起不来。
 */
describe('G-1b · DeliveryExecutionService DI 装配冒烟', () => {
	it('可装配（无缺失 exports / 无循环依赖）', async () => {
		const moduleRef = await Test.createTestingModule({
			imports: [PrismaModule, StorageModule, MediaModule, PointsModule, AssetsModule],
			providers: [VideoTimelineService, DeliveryExecutionService],
		}).compile()

		expect(moduleRef.get(VideoTimelineService)).toBeInstanceOf(VideoTimelineService)
		expect(moduleRef.get(DeliveryExecutionService)).toBeInstanceOf(DeliveryExecutionService)

		await moduleRef.close()
	})
})
