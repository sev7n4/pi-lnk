/**
 * 服务端侧判据：闸门二落库 + 闸门三读回（spec 2026-12-16 §6 判据 3）。
 *
 * ⚠️ 判据必须打在**真实落库路径**上：断言**画布 SSOT 里节点的 data.content**，
 * 而不是断言 tool_result / 入参回声（那正是原事故的假绿形态）。
 *
 * 变异自检：
 *   ① 删掉 addNodesBatch 里 content 的落库 ⇒ 「content 真落库」必红；
 *   ② 删掉 verifyWriteReadBack 调用 ⇒ 「读回证据 match=true」必红。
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

describe('AgentCanvasToolsService · 正文写入落库与读回（闸门二 + 闸门三）', () => {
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

	it('闸门二：upsert_media_node 带 content ⇒ 文本节点的 data.content 真落库（且 status=completed）', async () => {
		const body = '# 全剧大纲\n\n第一集：3:13 的照片\n'.repeat(20)
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'text',
			prompt: '全剧大纲 · 回声公寓',
			content: body,
		})
		expect(res.nodeId).toBeTruthy()
		const node = canvas.nodes.find((n) => n.id === res.nodeId)
		expect(node, '节点必须真落库').toBeTruthy()
		// ⭐ 断言的是画布 SSOT，不是回执
		expect(node!.data.content).toBe(body)
		expect(node!.data.status).toBe('completed')
		expect(node!.data.prompt).toBe('全剧大纲 · 回声公寓')
	})

	it('闸门三：落库后返回读回证据且 match=true（读回的是 SSOT，不是入参回声）', async () => {
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'text',
			prompt: '标题',
			content: '正文内容',
		})
		expect(res.writeVerified).toBeTruthy()
		expect(res.writeVerified!.match).toBe(true)
		expect(res.writeVerified!.intended!.contentLen).toBe('正文内容'.length)
		expect(res.writeVerified!.readBack!.contentLen).toBe('正文内容'.length)
		expect(res.writeVerified!.readBack!.contentHash).toBe(
			res.writeVerified!.intended!.contentHash,
		)
		// ⚠️ 判据纪律：证据必须**两侧都有**。若实现只给意图侧摘要（入参回声）⇒ 必红。
		expect(res.writeVerified!.readBack, '读回侧摘要必须存在 —— 否则证据只是入参回声').toBeTruthy()
		expect(res.writeVerified!.readBack!.contentHash).toBe(
			res.writeVerified!.intended!.contentHash,
		)
	})

	it('闸门二 fail-closed：媒体节点带 content ⇒ 400（不是静默丢弃）', async () => {
		await expect(
			svc.upsertMediaNode({
				sessionId: 's1',
				userId: 'u1',
				targetType: 'image',
				prompt: 'a cat',
				content: '正文',
			}),
		).rejects.toThrow()
	})

	it('不带 content 时不写 content 键（存量语义不变）', async () => {
		const res = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'text',
			prompt: '只有标题',
		})
		const node = canvas.nodes.find((n) => n.id === res.nodeId)
		expect(node).toBeTruthy()
		expect('content' in node!.data).toBe(false)
		expect(node!.data.status).toBe('draft')
	})

	it('闸门三：setNodeContent 落库后返回读回证据 match=true', async () => {
		const created = await svc.upsertMediaNode({
			sessionId: 's1',
			userId: 'u1',
			targetType: 'text',
			prompt: '标题',
		})
		const res = await svc.setNodeContent({
			sessionId: 's1',
			userId: 'u1',
			nodeId: created.nodeId,
			content: '后续写入的正文',
		})
		expect(res.writeVerified).toBeTruthy()
		expect(res.writeVerified!.match).toBe(true)
		const node = canvas.nodes.find((n) => n.id === created.nodeId)
		expect(node!.data.content).toBe('后续写入的正文')
	})
})
