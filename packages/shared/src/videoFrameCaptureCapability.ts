/**
 * 帧截取能力开关——**单一来源**（与 `videoTimelineRenderCapability.ts` 独立）。
 *
 * 为什么独立：API 镜像自带 ffmpeg 5.1.9，抽帧是一次 `ffmpeg -frames:v 1` 读操作，
 * 不需要 vt-worker / xvfb / Editly ⇒ 重渲染开关关闭时轻量截帧仍可开。
 * 只认字面量 `'true'`，缺省 / `'false'` / 其它值一律 false（fail-closed）。
 */
export const VIDEO_FRAME_CAPTURE_ENV = 'VIDEO_FRAME_CAPTURE_ENABLED'

export function isVideoFrameCaptureEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[VIDEO_FRAME_CAPTURE_ENV] === 'true'
}
