import { Test } from '@nestjs/testing'
import { describe, expect, it } from 'vitest'
import { ProjectCoverBackfillService } from './project-cover-backfill.service'
import { ProjectCoverBackfillModule } from './project-cover-backfill.worker.module'
import { VideoFrameCaptureService } from './video-frame-capture.service'

/**
 * 回填 CLI 的真实 Nest DI 冒烟：单测直接构造 mock 无法发现模块依赖缺口，
 * 而生产 worker 用 `NestFactory.createApplicationContext(ProjectCoverBackfillModule)` 启动。
 */
describe('ProjectCoverBackfillModule DI（B-4）', () => {
  it('应用上下文可解析 ProjectCoverBackfillService 与 VideoFrameCaptureService', async () => {
    const ctx = await Test.createTestingModule({
      imports: [ProjectCoverBackfillModule],
    }).compile()
    try {
      expect(ctx.get(ProjectCoverBackfillService)).toBeInstanceOf(ProjectCoverBackfillService)
      expect(ctx.get(VideoFrameCaptureService)).toBeInstanceOf(VideoFrameCaptureService)
    } finally {
      await ctx.close()
    }
  })
})
