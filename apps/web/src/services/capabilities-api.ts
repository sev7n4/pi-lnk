import { api } from './api'
import type { AIModel } from '@lnkpi/shared'

export interface CapabilitiesData {
  text: AIModel[]
  image: AIModel[]
  video: AIModel[]
  /** 2026-10-04 新增：此前 CapabilitiesData 无 audio 字段，音频维度整个缺失。 */
  audio?: AIModel[]
  /** COS 预签名直传是否可用 */
  stsDirectUpload?: boolean
  /**
   * 视频时间线渲染能力是否启用（服务端运行时能力位）。
   *
   * ⭐ 2026-12-09 新增：此前前端导出按钮读**构建期** `VITE_VIDEO_TIMELINE_RENDER_ENABLED`，
   * 生产 bundle 未注入 ⇒ 后端已启用但按钮恒灰。改读本字段后，
   * 后端开关变化**无需重建 web**，刷新即可生效。
   *
   * ⚠️ 语义是「后端允许提交渲染作业」，**不代表 worker 一定健康**；
   * 作业失败仍由 GenerationRecord 状态呈现（spec 2026-12-09-video-export-runtime-capability-design §9.1）。
   */
  videoTimelineRenderEnabled?: boolean
  /**
   * 帧截取能力是否启用（spec 2026-12-31-video-editing-frame-capture-design §6.3）。
   * 与 `videoTimelineRenderEnabled` **独立**：API 镜像自带 ffmpeg，轻量读操作不依赖渲染 worker。
   */
  videoFrameCaptureEnabled?: boolean
  /**
   * 时间线片段缩略图条能力（spec 2026-12-31-video-timeline-thumbnail-strip-design §7）。
   * 独立开关：打开时间线就自动触发批量抽帧，负载画像与主动截帧不同，必须能单独关闸。
   */
  videoThumbnailStripEnabled?: boolean
}

export const capabilitiesApi = {
  list: () => api.get<{ data: CapabilitiesData }>('/agent/capabilities/list'),
}
