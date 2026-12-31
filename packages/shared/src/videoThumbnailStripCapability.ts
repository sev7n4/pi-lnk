/**
 * 时间线片段缩略图条能力开关——**单一来源**（与 `videoTimelineRenderCapability.ts` /
 * `videoFrameCaptureCapability.ts` 独立）。
 *
 * 为什么独立：缩略图是「打开时间线就自动触发」的批量抽帧（每片段一次 ffmpeg），
 * 负载画像与用户主动触发的帧截取不同，必须能单独关闸；关闭时前端**零请求**、保持色块。
 * 只认字面量 `'true'`，缺省 / `'false'` / 其它值一律 false（fail-closed）。
 */
export const VIDEO_THUMBNAIL_STRIP_ENV = 'VIDEO_THUMBNAIL_STRIP_ENABLED'

export function isVideoThumbnailStripEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[VIDEO_THUMBNAIL_STRIP_ENV] === 'true'
}
