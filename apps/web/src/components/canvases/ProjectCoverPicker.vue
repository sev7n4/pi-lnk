<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { isImageCoverUrl } from '@lnkpi/shared'
import { sessionsApi } from '@/services/sessions-api'
import { canvasApi } from '@/services/canvas-api'

/**
 * 项目封面选择器（spec 2027-01-01 §6.2 自定义入口 + 2027-01-02 上传封面）。
 *
 * 列出该项目画布中「已完成 + 可渲染图片」的节点（与服务端 `PATCH /agent/canvas/cover`
 * 的校验口径一致：`isImageCoverUrl` + `status === 'completed'`），并支持上传本地图片
 * 作为项目封面；`pick(null)` = 恢复自动封面。
 */
const props = defineProps<{
  sessionId: string
  pinnedCoverNodeId?: string | null
}>()

const emit = defineEmits<{
  close: []
  pick: [nodeId: string | null]
}>()

interface CoverOption {
  nodeId: string
  url: string
  label: string
}

const loading = ref(true)
const options = ref<CoverOption[]>([])
const uploading = ref(false)
const uploadError = ref('')
const fileInput = ref<HTMLInputElement | null>(null)

async function onUploadChange(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  uploading.value = true
  uploadError.value = ''
  try {
    const res = await canvasApi.uploadCover(props.sessionId, file)
    const nodeId = res.data?.data?.coverNodeId
    if (!nodeId) throw new Error('missing_cover_node_id')
    emit('pick', nodeId)
  } catch {
    uploadError.value = '上传封面失败，请重试'
  } finally {
    uploading.value = false
    input.value = ''
  }
}

onMounted(async () => {
  try {
    const res = await sessionsApi.findOne(props.sessionId)
    const nodes = res.data?.data?.canvasData?.nodes ?? []
    const picked: CoverOption[] = []
    for (const node of nodes) {
      const data = node.data as Record<string, unknown> | undefined
      if (!node.id || !data || data.status !== 'completed') continue
      const url = [data.url, data.coverUrl].find(
        (u) => typeof u === 'string' && isImageCoverUrl(u),
      ) as string | undefined
      if (!url) continue
      const label = [data.title, data.label, data.name, node.type].find(
        (t) => typeof t === 'string' && t.trim(),
      ) as string | undefined
      picked.push({ nodeId: node.id, url, label: label || '图片产物' })
    }
    options.value = picked
  } catch {
    options.value = []
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <el-dialog
    :model-value="true"
    title="更换项目封面"
    width="512px"
    @update:model-value="$emit('close')"
  >
    <p v-if="loading" class="text-xs text-fg-muted">正在加载图片节点…</p>
    <p v-else-if="!options.length" class="text-xs text-fg-muted">
      该项目暂无可渲染图片节点，可恢复自动封面。
    </p>
    <div v-else class="grid grid-cols-3 gap-2" data-testid="project-cover-options">
      <button
        v-for="o in options"
        :key="o.nodeId"
        type="button"
        class="cover-option overflow-hidden rounded-lg border border-line bg-surface-base text-left hover:bg-hover"
        :class="{ 'ring-2 ring-accent': o.nodeId === pinnedCoverNodeId }"
        :aria-pressed="o.nodeId === pinnedCoverNodeId"
        @click="$emit('pick', o.nodeId)"
      >
        <img :src="o.url" class="aspect-[4/3] w-full object-cover" :alt="o.label" />
        <span class="block truncate px-2 py-1 text-xs text-fg">{{ o.label }}</span>
      </button>
    </div>
    <p v-if="uploadError" class="text-xs text-danger" data-testid="project-cover-upload-error">
      {{ uploadError }}
    </p>
    <template #footer>
      <div class="flex justify-end gap-2">
        <button
          type="button"
          class="cover-action rounded-lg border border-line px-3 py-2 text-xs text-fg hover:bg-hover disabled:opacity-50"
          data-testid="project-cover-upload"
          :disabled="uploading"
          @click="fileInput?.click()"
        >
          {{ uploading ? '上传中…' : '上传本地图片' }}
        </button>
        <input
          ref="fileInput"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          class="hidden"
          data-testid="project-cover-upload-input"
          @change="onUploadChange"
        />
        <button
          type="button"
          class="cover-action rounded-lg border border-line px-3 py-2 text-xs text-fg hover:bg-hover"
          @click="$emit('close')"
        >
          取消
        </button>
        <button
          type="button"
          class="cover-action rounded-lg border border-line px-3 py-2 text-xs text-fg hover:bg-hover"
          data-testid="project-cover-reset"
          @click="$emit('pick', null)"
        >
          恢复自动
        </button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.cover-option,
.cover-action {
  transition: background-color var(--lnk-duration-fast) var(--lnk-ease-standard);
}
</style>
