/**
 * ffprobe 读时长 / 分辨率（媒体校验，规格 §8.3）。
 * 复用 api 镜像内既有 ffprobe（与视频时间线 worker 同一套工具链），无新增依赖。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface MediaProbeResult {
  durationSec?: number
  width?: number
  height?: number
  codec?: string
}

export interface AdapterMediaMeta {
  durationSec?: number
  width?: number
  height?: number
}

/**
 * 合并「适配器自报」与「ffprobe 实测」：**实测优先**，探测不到才退回自报。
 * ⛔ 不得反过来（自报优先会把原视频标称分辨率/平台时长当产物事实 —— 2027-01-01 生产实测：
 *    B 站 `<=720p` 实下 1280×720，却因 `page.dimension` 回执 1920×1080）。
 */
export function mergeProbedMedia(
  outcome: AdapterMediaMeta,
  probed: MediaProbeResult,
): { durationSec?: number; width?: number; height?: number } {
  return {
    ...(probed.durationSec !== undefined
      ? { durationSec: probed.durationSec }
      : outcome.durationSec !== undefined
        ? { durationSec: outcome.durationSec }
        : {}),
    ...(probed.width !== undefined
      ? { width: probed.width }
      : outcome.width !== undefined
        ? { width: outcome.width }
        : {}),
    ...(probed.height !== undefined
      ? { height: probed.height }
      : outcome.height !== undefined
        ? { height: outcome.height }
        : {}),
  }
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  opts: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string }>

/**
 * 解析 ffprobe JSON 输出（纯函数，便于单测）。
 */
export function parseFfprobeJson(raw: string): MediaProbeResult {
  const out: MediaProbeResult = {}
  let parsed: {
    format?: { duration?: string | number }
    streams?: Array<{ codec_type?: string; width?: number; height?: number; codec_name?: string; duration?: string }>
  }
  try {
    parsed = JSON.parse(raw)
  } catch {
    return out
  }
  const durRaw = parsed.format?.duration
  const dur = typeof durRaw === 'number' ? durRaw : Number(durRaw)
  if (Number.isFinite(dur) && dur > 0) out.durationSec = Math.round(dur * 100) / 100
  const video = (parsed.streams ?? []).find((s) => s.codec_type === 'video')
  if (video) {
    if (typeof video.width === 'number' && video.width > 0) out.width = video.width
    if (typeof video.height === 'number' && video.height > 0) out.height = video.height
    if (typeof video.codec_name === 'string' && video.codec_name) out.codec = video.codec_name
  }
  return out
}

/** 对本地文件跑 ffprobe；失败（缺二进制/损坏文件）返回空对象，绝不抛（由调用方决定是否降级）。 */
export async function probeMediaFile(
  filePath: string,
  execImpl: ExecFileLike = (file, args, opts) => execFileAsync(file, [...args], opts) as Promise<{ stdout: string }>,
): Promise<MediaProbeResult> {
  try {
    const { stdout } = await execImpl(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
    )
    return parseFfprobeJson(stdout)
  } catch {
    return {}
  }
}
