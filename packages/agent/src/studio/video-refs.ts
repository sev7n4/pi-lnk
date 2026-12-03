import type { GenerationRefPayload } from '@lnkpi/shared'

export interface VideoReferenceItem {
  refKey: string
  url: string
  label: string
}

export interface VideoReferenceBundle {
  images: VideoReferenceItem[]
  videos: VideoReferenceItem[]
  audios: VideoReferenceItem[]
}

export type VideoScenario = 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8'

export type VideoMode =
  | 'text_to_video'
  | 'image_to_video'
  | 'first_last_frame'
  | 'reference_to_video'

function toVideoReferenceItem(ref: GenerationRefPayload): VideoReferenceItem {
  return {
    refKey: ref.refKey,
    url: ref.url!.trim(),
    label: ref.label?.trim() || ref.refKey,
  }
}

export function buildVideoReferenceBundle(
  refs: GenerationRefPayload[],
  referenceImageUrl?: string,
): VideoReferenceBundle {
  const images = refs
    .filter((r) => r.mediaType === 'image' && r.url?.trim())
    .map(toVideoReferenceItem)

  if (images.length === 0 && referenceImageUrl?.trim()) {
    images.push({
      refKey: 'I1',
      url: referenceImageUrl.trim(),
      label: '参考图',
    })
  }

  return {
    images,
    videos: refs
      .filter((r) => r.mediaType === 'video' && r.url?.trim())
      .map(toVideoReferenceItem),
    audios: refs
      .filter((r) => r.mediaType === 'audio' && r.url?.trim())
      .map(toVideoReferenceItem),
  }
}

export function inferVideoScenario(
  bundle: VideoReferenceBundle,
  videoMode?: VideoMode,
): VideoScenario {
  const { images, videos, audios } = bundle
  if (audios.length && !images.length && !videos.length) return 'S7'
  if (videos.length) return 'S6'
  if (audios.length && (images.length || videos.length)) return 'S7'
  if (videoMode === 'first_last_frame' && images.length === 2) return 'S5'
  if (images.length >= 2) return 'S4'
  if (images.length === 1 || videoMode === 'image_to_video') return 'S2'
  return 'S1'
}

/**
 * adapter 层「帧角色实际赋值」投影（generation-adapter 在 imageWithRoles 赋值处写入 meta.frameRoles）。
 * 单一出处：authority 派生不复制 wire 判据，只消费 adapter 已裁决的事实。
 */
export type FrameRoles = 'first_last' | 'first'

/**
 * P2 authority 生产者（spec 2026-12-03-creative-harness-evidence-failclosed-design.md §5.2 生产者侧）。
 * 只消费 adapter 实际赋过帧角色的 meta.frameRoles 事实（apimart_first_last 双帧 / seedance 单图
 * i2v / fal、minimax 起帧锚定），禁从 label/prompt/url 反推语义（AGENTS.md 第一原则判据 3）。
 * 未赋帧角色的 wire（如 agnes2.5 单图 reference、apimart 多图通用参考）⇒ undefined，不派生。
 * face/scene/prop 无既有结构化事实源（SidebarAttachment.role 仅 product|model 电商语义），不派生。
 * 不写 pinnedVersion：无版本事实（Shot.pinnedAssetId 无写者、refs 无版本），oracle pinned=false
 * ⇒ 声明过闸如实报「未验收或未钉版本」（诚实 fail-closed）。
 */
export function deriveFrameAuthority(
  frameRoles: FrameRoles | string | undefined,
):
  | { firstFrame: { level: 'primary' }; lastFrame: { level: 'primary' } }
  | { firstFrame: { level: 'primary' } }
  | undefined {
  if (frameRoles === 'first_last') {
    return { firstFrame: { level: 'primary' }, lastFrame: { level: 'primary' } }
  }
  if (frameRoles === 'first') {
    return { firstFrame: { level: 'primary' } }
  }
  return undefined
}
