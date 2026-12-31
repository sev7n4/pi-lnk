import { ref } from 'vue'
import type { LocalRefBinding } from '@/composables/useNodeRefs'
import { persistMediaUrl } from '@/composables/useMediaUpload'

function createLocalRefId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export { createLocalRefId }

export type DockUploadMediaType = 'image' | 'audio' | 'video'

const MEDIA_LABEL: Record<DockUploadMediaType, string> = {
  image: '参考图',
  audio: '音频',
  video: '视频',
}

/**
 * Shared Dock 本地参考素材上传（image / audio / video）。
 *
 * `getMediaType` 用 getter 而非静态值：Seed-Audio 面板的当前任务会变，
 * `+` 的 accept 与落库的 `LocalRefBinding.mediaType` 必须跟随**上传当下**的任务。
 */
export function useDockLocalMediaUpload(options: {
  getMediaType: () => DockUploadMediaType
  getExistingLocalRefs: () => LocalRefBinding[]
  onPatch: (patch: Record<string, unknown>) => void
  /** Also write legacy referenceImageUrl (Image / Video i2v). */
  syncReferenceImageUrl?: boolean
}) {
  const inputRef = ref<HTMLInputElement | null>(null)
  const uploading = ref(false)
  const uploadProgress = ref(0)
  const uploadError = ref('')

  function pick() {
    inputRef.value?.click()
  }

  async function onFileChange(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    const mediaType = options.getMediaType()
    if (!file || !file.type.startsWith(`${mediaType}/`)) return

    uploadError.value = ''
    uploadProgress.value = 0
    uploading.value = true
    const blobUrl = URL.createObjectURL(file)

    try {
      const url = await persistMediaUrl(file, blobUrl, {
        onProgress: (p) => {
          uploadProgress.value = p
        },
      })
      if (url !== blobUrl) URL.revokeObjectURL(blobUrl)

      const binding: LocalRefBinding = {
        id: createLocalRefId('upload'),
        mediaType,
        sourceKind: 'upload',
        label: file.name,
        url,
      }
      const patch: Record<string, unknown> = {
        localRefs: [...options.getExistingLocalRefs(), binding],
      }
      if (options.syncReferenceImageUrl) {
        patch.referenceImageUrl = url
      }
      options.onPatch(patch)
    } catch (err) {
      uploadError.value =
        err instanceof Error ? err.message : `${MEDIA_LABEL[mediaType]}上传失败，请重试`
      URL.revokeObjectURL(blobUrl)
    } finally {
      uploading.value = false
      uploadProgress.value = 0
    }
  }

  return {
    inputRef,
    uploading,
    uploadProgress,
    uploadError,
    pick,
    onFileChange,
  }
}

/** Shared Image/Video/Prompt/Text/Audio Dock local reference image upload. */
export function useDockLocalImageUpload(options: {
  getExistingLocalRefs: () => LocalRefBinding[]
  onPatch: (patch: Record<string, unknown>) => void
  /** Also write legacy referenceImageUrl (Image / Video i2v). */
  syncReferenceImageUrl?: boolean
}) {
  return useDockLocalMediaUpload({
    ...options,
    getMediaType: () => 'image',
  })
}
