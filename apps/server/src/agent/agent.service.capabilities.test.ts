import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getModelEntry, listModels } from '@lnkpi/shared'
import { AgentService } from './agent.service'

const OBJECT_STORAGE_ENV_KEYS = [
  'OBJECT_STORAGE_DRIVER',
  'OBJECT_STORAGE_ENDPOINT',
  'OBJECT_STORAGE_BUCKET',
  'OBJECT_STORAGE_ACCESS_KEY',
  'OBJECT_STORAGE_SECRET_KEY',
] as const

const CAPABILITY_ENV_KEYS = [
  ...OBJECT_STORAGE_ENV_KEYS,
  'VIDEO_TIMELINE_RENDER_ENABLED',
  'VIDEO_FRAME_CAPTURE_ENABLED',
  'VIDEO_THUMBNAIL_STRIP_ENABLED',
] as const

function createAgentService() {
  return new AgentService(
    {} as never,
    { createFromAgent: vi.fn() } as never,
    { resolveForGeneration: vi.fn() } as never,
  )
}

describe('AgentService getCapabilities', () => {
  const savedEnv: Partial<Record<(typeof CAPABILITY_ENV_KEYS)[number], string | undefined>> = {}

  beforeEach(() => {
    for (const key of CAPABILITY_ENV_KEYS) {
      savedEnv[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of CAPABILITY_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
  })

  it('exposes stsDirectUpload from object storage env', () => {
    const svc = createAgentService()
    expect(svc.getCapabilities()).toEqual(
      expect.objectContaining({ stsDirectUpload: expect.any(Boolean) }),
    )
  })

  it('returns stsDirectUpload false when object storage is not configured', () => {
    const svc = createAgentService()
    expect(svc.getCapabilities().stsDirectUpload).toBe(false)
  })

  it('returns stsDirectUpload true when object storage env is complete', () => {
    process.env.OBJECT_STORAGE_ENDPOINT = 'https://s3.example.com'
    process.env.OBJECT_STORAGE_BUCKET = 'uploads'
    process.env.OBJECT_STORAGE_ACCESS_KEY = 'ak'
    process.env.OBJECT_STORAGE_SECRET_KEY = 'sk'

    const svc = createAgentService()
    expect(svc.getCapabilities().stsDirectUpload).toBe(true)
  })

  it('returns stsDirectUpload false when driver is none', () => {
    process.env.OBJECT_STORAGE_DRIVER = 'none'
    process.env.OBJECT_STORAGE_ENDPOINT = 'https://s3.example.com'
    process.env.OBJECT_STORAGE_BUCKET = 'uploads'
    process.env.OBJECT_STORAGE_ACCESS_KEY = 'ak'
    process.env.OBJECT_STORAGE_SECRET_KEY = 'sk'

    const svc = createAgentService()
    expect(svc.getCapabilities().stsDirectUpload).toBe(false)
  })

  // ─────────────────────────────────────────────────────────────
  // 模型清单回归锁（2026-10-08）
  //
  // ⚠️ 本文件此前 4 条用例**全部只断言 stsDirectUpload**，对模型清单零断言 ——
  // 所以把getCapabilities 从「手写幽灵清单」改成 catalog 派生时，它是**假绿**通过。
  //
  //⛔ 事故背景：旧实现返回 `TEXT_MODELS`/`IMAGE_MODELS`/`VIDEO_MODELS`
  //（gpt-4o / dall-e-3 / sora…），与 catalog **零重叠** ⇒ 前端能选到后端
  // `resolveModelKey` 查不到的id ⇒ 静默回落默认模型（`fallback:true` 只写 metadata）
  // ⇒ 选了 A 生成 B，且照扣费、页面不报错。
  //
  // 下面的断言把「接口暴露的模型 id 必须能被 catalog 解析」锁死。
  // ─────────────────────────────────────────────────────────────
  describe('模型清单同源（幽灵清单回归锁）', () => {
    it('返回的每个模型 id 都能在 catalog 里查到，且 modality 对得上', () => {
      const svc = createAgentService()
      const caps = svc.getCapabilities()

      for (const modality of ['text', 'image', 'video'] as const) {
        const expected = listModels(modality).map((e) => e.modelKey)
        expect(caps[modality].map((m) => m.id), `${modality} 维度`).toEqual(expected)
      }
    })

    it('不暴露任何 catalog 之外的幽灵 id', () => {
      const svc = createAgentService()
      const caps = svc.getCapabilities()
      const allIds = [
        ...caps.text.map((m) => m.id),
        ...caps.image.map((m) => m.id),
        ...caps.video.map((m) => m.id),
        ...caps.audio.map((m) => m.id),
      ]
      expect(allIds.length).toBeGreaterThan(0)
      for (const id of allIds) {
        expect(getModelEntry(id), `接口暴露了 catalog 外的模型：${id}`).toBeDefined()
      }
    })

    it('补上 audio 维度（catalog 有 4 modality，旧实现只有 3 个）', () => {
      const svc = createAgentService()
      const caps = svc.getCapabilities()
      expect(caps.audio.map((m) => m.id)).toEqual(listModels('audio').map((e) => e.modelKey))
    })
  })
  /**
   * 渲染能力运行时化（spec 2026-12-09-video-export-runtime-capability-design §5.1/§7）。
   *
   * ⭐ 回归目标：前端导出按钮此前读构建期 VITE 变量，生产 bundle 未注入
   * ⇒ 后端已启用但按钮恒灰。服务端须下发**运行时**能力位。
   */
  describe('videoTimelineRenderEnabled（渲染能力运行时能力位）', () => {
    it('环境变量为 "true" ⇒ 下发 true', () => {
      process.env.VIDEO_TIMELINE_RENDER_ENABLED = 'true'
      const svc = createAgentService()
      expect(svc.getCapabilities()).toEqual(
        expect.objectContaining({ videoTimelineRenderEnabled: true }),
      )
    })

    it('环境变量缺失 ⇒ 下发 false（fail-closed）', () => {
      const svc = createAgentService()
      expect(svc.getCapabilities()).toEqual(
        expect.objectContaining({ videoTimelineRenderEnabled: false }),
      )
    })

    it('非字面量 "true" ⇒ 下发 false（不放宽成宽松布尔解析）', () => {
      for (const raw of ['1', 'TRUE', 'True', ' true']) {
        process.env.VIDEO_TIMELINE_RENDER_ENABLED = raw
        const svc = createAgentService()
        expect(svc.getCapabilities().videoTimelineRenderEnabled, `输入=${raw}`).toBe(false)
      }
    })

    it('既有字段不回归（AC5）', () => {
      const svc = createAgentService()
      const caps = svc.getCapabilities()
      expect(caps.text.length).toBeGreaterThan(0)
      expect(caps.image.length).toBeGreaterThan(0)
      expect(caps.video.length).toBeGreaterThan(0)
      expect(caps.audio.length).toBeGreaterThan(0)
      expect(typeof caps.stsDirectUpload).toBe('boolean')
    })

    it('只新增布尔元信息，不泄露敏感内容（AC6）', () => {
      const svc = createAgentService()
      const caps = svc.getCapabilities()
      // 能力位必须是纯布尔 ⇒ 不可能夹带模型正文/用户数据/内部 URL
      expect(typeof caps.videoTimelineRenderEnabled).toBe('boolean')
      expect(Object.keys(caps)).toContain('videoTimelineRenderEnabled')
    })
  })

  describe('videoFrameCaptureEnabled（独立帧截取能力位）', () => {
    it("只认字面量 'true'，且与 render 开关独立", () => {
      process.env.VIDEO_FRAME_CAPTURE_ENABLED = 'true'
      const svc = createAgentService()
      expect(svc.getCapabilities()).toEqual(
        expect.objectContaining({ videoFrameCaptureEnabled: true, videoTimelineRenderEnabled: false }),
      )
    })

    it('缺省 / 非字面量 true ⇒ false（fail-closed）', () => {
      const svc = createAgentService()
      expect(svc.getCapabilities().videoFrameCaptureEnabled).toBe(false)
      for (const raw of ['1', 'TRUE', ' true']) {
        process.env.VIDEO_FRAME_CAPTURE_ENABLED = raw
        expect(svc.getCapabilities().videoFrameCaptureEnabled, `输入=${raw}`).toBe(false)
      }
    })
  })

  describe('videoThumbnailStripEnabled（独立缩略图条能力位）', () => {
    it("只认字面量 'true'，且与 render / frameCapture 开关独立", () => {
      process.env.VIDEO_THUMBNAIL_STRIP_ENABLED = 'true'
      const svc = createAgentService()
      expect(svc.getCapabilities()).toEqual(
        expect.objectContaining({
          videoThumbnailStripEnabled: true,
          videoTimelineRenderEnabled: false,
          videoFrameCaptureEnabled: false,
        }),
      )
    })

    it('缺省 / 非字面量 true ⇒ false（fail-closed）', () => {
      const svc = createAgentService()
      expect(svc.getCapabilities().videoThumbnailStripEnabled).toBe(false)
      for (const raw of ['1', 'TRUE', ' true']) {
        process.env.VIDEO_THUMBNAIL_STRIP_ENABLED = raw
        expect(svc.getCapabilities().videoThumbnailStripEnabled, `输入=${raw}`).toBe(false)
      }
    })
  })
})
