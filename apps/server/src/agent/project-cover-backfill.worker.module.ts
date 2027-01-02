import { Module } from '@nestjs/common'
import { AssetsModule } from '../assets/assets.module'
import { ProjectCoverBackfillService } from './project-cover-backfill.service'
import { VideoFrameCaptureService } from './video-frame-capture.service'

/** 存量视频首帧回填的一次性 CLI 上下文：无控制器、无定时器，复用 AssetsModule 既有依赖。 */
@Module({
  imports: [AssetsModule],
  providers: [VideoFrameCaptureService, ProjectCoverBackfillService],
  exports: [ProjectCoverBackfillService],
})
export class ProjectCoverBackfillModule {}
