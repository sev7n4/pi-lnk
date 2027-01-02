/**
 * 缺陷2 Part A 判据（spec 2027-01-02-d2-media-params-and-incomplete-media-design.md AC-1..4）：
 * upsert_media_node 画幅参数透传——用户显式画幅必须压过账号 prefs 默认（E2E R4 实证：
 * 「竖版 9:16」被 prefs defaultImageAspect 静默覆盖成 1:1）。
 *
 * ⭐ 判据打在**画布 SSOT**（canvas.nodes 的 data），不是回执——与 write-contract.test 同纪律。
 *
 * fixture：prefs.defaultImageAspect='9:16' / defaultVideoAspect='9:16' ⇒
 * 传 '4:3' / '16:9' 能落库 = 透传真实生效（prefs 不再顶掉显式值）。
 */
import 'reflect-metadata'
import { ModuleRef } from '@nestjs/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Test } from '@nestjs/testing'
import type { CanvasData } from '@lnkpi/shared'
import { PrismaService } from '../prisma/prisma.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { StudioService } from '../studio/studio.service'
import { ImageSliceService } from '../studio/image-slice.service'
import { VideoGenerationOrchestrator } from '../studio/video-generation.orchestrator'
import { MaterialService } from '../canvas/material.service'
import { ProviderService } from '../provider/provider.service'
import { AgentCanvasToolsService } from './agent-canvas-tools.service'

describe('AgentCanvasToolsService · upsert_media_node 画幅参数透传（缺陷2 Part A）', () => {
	let svc: AgentCanvasToolsService
	let canvas: CanvasData
	const sessionFindUnique = vi.fn()
	const sessionUpdate = vi.fn()
	const prefsFindUnique = vi.fn()

	beforeEach(async () => {
		vi.clearAllMocks()
		canvas = { nodes: [], edges: [] }
		sessionFindUnique.mockImplementation(async () => ({
			id: 's1',
			userId: 'u1',
			canvasData: JSON.stringify(canvas),
			stagedActions: null,
		}))
		sessionUpdate.mockImplementation(async ({ data }: { data: { canvasData: string } }) => {
			canvas = JSON.parse(data.canvasData) as CanvasData
			return { id: 's1', canvasData: data.canvasData }
		})
		// prefs 默认故意与测试传值不同 ⇒ 「传值生效」才可判定
		prefsFindUnique.mockResolvedValue({
			userId: 'u1',
			defaultImageModel: 'platform::img',
			defaultVideoModel: 'platform::vid',
			defaultTextModel: 'platform::txt',
			defaultAudioModel: 'platform::aud',
			canvasImageCount: 2,
			defaultImageAspect: '9:16',
			defaultImageResolution: '2K',
			defaultVideoAspect: '9:16',
			defaultVideoDuration: 10,
			defaultVideoResolution: '1080p',
			defaultVideoCrop: 'center',
			audioVoice: 'female-shaonv',
			audioFormat: 'mp3',
			audioSpeed: 1,
			audioInstructions: null,
		})

		const prisma = {
			session: { findUnique: sessionFindUnique, update: sessionUpdate },
			userAiPreferences: { findUnique: prefsFindUnique },
			$transaction: async (fn: (tx: unknown) => unknown) =>
				fn({
					session: { findUnique: sessionFindUnique, update: sessionUpdate },
					story: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn() },
					pendingInterruption: { findFirst: vi.fn().mockResolvedValue(null) },
				}),
		} as never

		const moduleRef = { get: vi.fn() } as never
		const builder = Test.createTestingModule({
			providers: [
				AgentCanvasToolsService,
				{ provide: PrismaService, useValue: prisma },
				{ provide: StudioService, useValue: {} },
				{ provide: MaterialService, useValue: {} },
				{ provide: VideoGenerationOrchestrator, useValue: {} },
				{ provide: PersistRemoteService, useValue: {} },
				{ provide: ImageSliceService, useValue: {} },
				{ provide: ProviderService, useValue: {} },
				{ provide: ModuleRef, useValue: moduleRef },
			],
		})
		svc = await builder.compile().then((m) => m.get(AgentCanvasToolsService))
	})

	it('AC-1：image 节点显式 imageAspect="4:3" ⇒ 落库 4:3（压过 prefs 默认 9:16）', async () => {
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'image',
			prompt: '雨夜城市天台概念海报',
			imageAspect: '4:3',
		})
		const node = canvas.nodes.find((n) => n.id === res.nodeId)
		expect(node, '节点必须真落库').toBeTruthy()
		expect(node!.data.imageAspect).toBe('4:3')
	})

	it('AC-1b：不传 imageAspect ⇒ 维持 prefs 默认 9:16（缺省语义零变化）', async () => {
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'image',
			prompt: '海报',
		})
		const node = canvas.nodes.find((n) => n.id === res.nodeId)
		expect(node!.data.imageAspect).toBe('9:16')
	})

	it('AC-2：白名单外 imageAspect="3:7" ⇒ 400 且文案含合法值集', async () => {
		await expect(
			svc.upsertMediaNode({
				sessionId: 's1',
				userId: 'u1',
				targetType: 'image',
				prompt: '海报',
				imageAspect: '3:7',
			}),
		).rejects.toThrow(/9:16|1:1|16:9/)
	})

	it('AC-3a：image_aspect 错投给 video 节点 ⇒ 400（不静默丢弃）', async () => {
		await expect(
			svc.upsertMediaNode({
				sessionId: 's1',
				userId: 'u1',
				targetType: 'video',
				prompt: '预告片',
				imageAspect: '4:3',
			}),
		).rejects.toThrow(/imageAspect/)
	})

	it('AC-3b：video_aspect 错投给 image 节点 ⇒ 400', async () => {
		await expect(
			svc.upsertMediaNode({
				sessionId: 's1',
				userId: 'u1',
				targetType: 'image',
				prompt: '海报',
				videoAspect: '16:9',
			}),
		).rejects.toThrow(/videoAspect/)
	})

	it('AC-4：video 节点 videoAspect="16:9" ⇒ 落库 videoSettings.aspectRatio=16:9（其余键保持 prefs 默认）', async () => {
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'video',
			prompt: '预告片',
			videoAspect: '16:9',
		})
		const node = canvas.nodes.find((n) => n.id === res.nodeId)
		const vs = node!.data.videoSettings as Record<string, unknown>
		expect(vs.aspectRatio).toBe('16:9')
		expect(vs.duration).toBe(10) // prefs 默认未被覆盖
	})

	it('AC-1c：update 路径——既有 image 节点改画幅 ⇒ data.imageAspect 合并更新', async () => {
		const created = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'image',
			prompt: '海报',
		})
		expect(canvas.nodes.find((n) => n.id === created.nodeId)!.data.imageAspect).toBe('9:16')
		await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'image',
			prompt: '海报（改竖版）',
			nodeId: created.nodeId,
			imageAspect: '9:16',
		})
		expect(canvas.nodes.find((n) => n.id === created.nodeId)!.data.imageAspect).toBe('9:16')
	})
})
