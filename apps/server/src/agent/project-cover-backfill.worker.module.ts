import { Module } from '@nestjs/common'
import { PrismaModule } from '../prisma/prisma.module'
import { StorageModule } from '../storage/storage.module'
import { MediaService } from '../media/media.service'
import { PersistRemoteService } from '../assets/persist-remote.service'
import { ProjectCoverBackfillService } from './project-cover-backfill.service'
import { VideoFrameCaptureService } from './video-frame-capture.service'

/**
 * 存量视频首帧回填的一次性 CLI 上下文：无控制器、无定时器。
 *
 * 与 `VideoTimelineWorkerModule` 同构：不导入带 controller 的 MediaModule / AssetsModule
 * （它们经 AuthModule 注入链要求 AppModule 级别的全局 provider），在此直接 provide
 * `VideoFrameCaptureService` 所需的 `MediaService` 与 `PersistRemoteService`。
 */
@Module({
  imports: [PrismaModule, StorageModule],
  providers: [
    MediaService,
    PersistRemoteService,
    VideoFrameCaptureService,
    ProjectCoverBackfillService,
  ],
  exports: [ProjectCoverBackfillService],
})
export class ProjectCoverBackfillModule {}
