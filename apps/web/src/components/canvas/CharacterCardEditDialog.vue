<script setup lang="ts">
/**
 * 角色卡编辑态共享表单（spec 2026-12-31-character-card-edit-state-and-governance-design.md §5.1）。
 *
 * 同时服务三处入口，避免规则复刻：
 * - 管理台「新建角色卡 / 追加新版本」
 * - 画布角色卡节点 + SSE B′ 卡的「编辑三视图 / 更换音色」
 *
 * ⭐ 声音与图像是两个独立编辑入口，但提交永远走完整快照
 * （resolveCharacterCardEditSnapshot 继承未改字段）⇒ CharacterCardService.update
 * 只追加不可变版本，旧镜头永久锁旧版。
 */
import { computed, ref, watch } from 'vue'
import type { CharacterCardVersionInput } from '@lnkpi/shared'
import type { CharacterCardVersionView } from '@/services/character-cards-api'
import { voiceProfilesApi, type VoiceProfileView } from '@/services/voice-profiles-api'
import { persistMediaUrl } from '@/composables/useMediaUpload'
import { resolveMediaUrl } from '@/services/api-base'
import { hasCharacterCardEditChange, resolveCharacterCardEditSnapshot } from '@/utils/characterCardEdit'

const props = defineProps<{
  open: boolean
  mode: 'create' | 'append' | 'edit-turnaround' | 'edit-voice'
  cardName?: string
  currentVersion?: CharacterCardVersionView | null
  /** 图片 studio（RefineWorkbench）产物回填的三视图 URL */
  initialTurnaroundUrl?: string
}>()

const emit = defineEmits<{
  submit: [payload: { name?: string; snapshot: CharacterCardVersionInput }]
  close: []
  /** 需要打开既有图片 studio 时由宿主接 RefineWorkbench */
  openImageStudio: [url: string]
}>()

const name = ref('')
const turnaroundUrl = ref('')
const anchorPhrase = ref('')
const voiceProfileId = ref('')
const turnaroundSource = ref<CharacterCardVersionInput['turnaroundSource']>(undefined)
const voices = ref<VoiceProfileView[]>([])
const voiceError = ref('')
const submitting = ref(false)
const error = ref('')

function resetForm() {
  name.value = props.mode === 'create' ? '' : (props.cardName ?? '')
  turnaroundUrl.value = props.initialTurnaroundUrl || props.currentVersion?.turnaroundUrl || ''
  turnaroundSource.value = props.initialTurnaroundUrl
    ? { source: 'upload' }
    : props.currentVersion?.turnaroundSource
  anchorPhrase.value = props.currentVersion?.anchorPhrase ?? ''
  voiceProfileId.value = props.currentVersion?.voiceProfileId ?? ''
  error.value = ''
}

watch(
  () => [props.open, props.mode, props.cardName, props.currentVersion, props.initialTurnaroundUrl],
  () => {
    if (props.open) {
      resetForm()
      void loadVoices()
    }
  },
  { immediate: true },
)

async function loadVoices() {
  voiceError.value = ''
  try {
    const res = await voiceProfilesApi.list()
    voices.value = res.data.data ?? []
  } catch {
    voiceError.value = '音色台账读取失败，请稍后重试'
  }
}

const selectedVoice = computed(() =>
  voices.value.find((v) => v.profileId === voiceProfileId.value) ?? null,
)

async function onUpload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  error.value = ''
  try {
    const url = await persistMediaUrl(file, '')
    turnaroundUrl.value = url
    turnaroundSource.value = { source: 'upload' }
  } catch {
    error.value = '图片上传失败，请重试'
  } finally {
    ;(e.target as HTMLInputElement).value = ''
  }
}

function submit() {
  error.value = ''
  if (anchorPhrase.value.trim().length < 50) {
    error.value = '锚定短语至少 50 字且不可拆'
    return
  }
  if (!/^(https?:\/\/\S+|data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)$/.test(turnaroundUrl.value.trim())) {
    error.value = '三视图必须是 http(s):// 或 data:image/ 单张图'
    return
  }
  if (!voiceProfileId.value.trim()) {
    error.value = '请选择已登记音色'
    return
  }
  const patch = {
    turnaroundUrl: turnaroundUrl.value,
    turnaroundSource: turnaroundSource.value,
    anchorPhrase: anchorPhrase.value,
    voiceProfileId: voiceProfileId.value,
  }
  if (props.mode !== 'create' && !hasCharacterCardEditChange(props.currentVersion, patch)) {
    error.value = '没有检测到改动，不会追加新版本'
    return
  }
  const snapshot = resolveCharacterCardEditSnapshot(props.currentVersion, patch)
  submitting.value = true
  try {
    emit('submit', {
      ...(props.mode === 'create' ? { name: name.value.trim() } : {}),
      snapshot,
    })
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div v-if="open" class="cc-dialog" data-testid="character-card-edit-dialog">
    <div class="cc-dialog__mask" @click="emit('close')" />
    <section class="cc-dialog__panel" role="dialog" aria-modal="true" aria-label="角色卡编辑">
      <header class="cc-dialog__head">
        <h2>
          {{ mode === 'create' ? '新建角色卡' : mode === 'append' ? '追加新版本' : mode === 'edit-voice' ? '更换音色' : '编辑三视图' }}
        </h2>
        <button type="button" class="cc-dialog__close" aria-label="关闭" @click="emit('close')">×</button>
      </header>

      <div class="cc-dialog__body">
        <label v-if="mode === 'create'" class="cc-field">
          <span>角色名</span>
          <input v-model="name" data-testid="cc-edit-name" placeholder="如：林晚">
        </label>

        <div class="cc-field">
          <span>三视图设定图（单张 2:1 四格合成图）</span>
          <div class="cc-dialog__row">
            <img
              v-if="turnaroundUrl"
              :src="resolveMediaUrl(turnaroundUrl)"
              alt="三视图预览"
              class="cc-dialog__preview"
              data-testid="cc-edit-preview"
            >
            <div class="cc-dialog__tools">
              <button
                type="button"
                data-testid="cc-edit-open-studio"
                @click="emit('openImageStudio', turnaroundUrl)"
              >打开图片 studio</button>
              <label class="cc-dialog__upload">
                上传替换
                <input type="file" accept="image/*" data-testid="cc-edit-upload" @change="onUpload">
              </label>
            </div>
          </div>
          <input v-model="turnaroundUrl" data-testid="cc-edit-turnaround-url" placeholder="https://… 或 /api/uploads/…">
        </div>

        <div class="cc-field">
          <span>音色（VoiceStudio 台账已登记）</span>
          <select v-model="voiceProfileId" data-testid="cc-edit-voice-select" :disabled="mode === 'edit-turnaround'">
            <option value="">请选择音色</option>
            <option v-for="v in voices" :key="v.profileId" :value="v.profileId">
              {{ v.displayName || v.profileName }} · {{ v.source }}
            </option>
          </select>
          <p v-if="voiceError" class="cc-dialog__hint">{{ voiceError }}</p>
          <p v-else-if="voices.length === 0" class="cc-dialog__hint">
            台账暂无音色：请先在对话中让 agent 调用 clone_voice / design_voice 登记。
          </p>
          <span v-if="selectedVoice?.refUrl" class="cc-dialog__hint">
            来源：{{ selectedVoice.source }} · 可试听 <audio :src="resolveMediaUrl(selectedVoice.refUrl)" controls preload="none" />
          </span>
        </div>

        <label class="cc-field">
          <span>锚定短语（不少于 50 字，整串不可拆，{{ anchorPhrase.trim().length }}/50）</span>
          <textarea v-model="anchorPhrase" rows="3" data-testid="cc-edit-anchor" placeholder="完整描述发型、标志特征、服装与气质" />
        </label>

        <p class="cc-dialog__note">每次提交都会追加一个不可变新版本；已绑定旧版本的镜头不会自动更新。</p>
        <p v-if="error" class="cc-dialog__err" data-testid="cc-edit-error">{{ error }}</p>
      </div>

      <footer class="cc-dialog__foot">
        <button type="button" @click="emit('close')">取消</button>
        <button
          type="button"
          class="cc-dialog__primary"
          :disabled="submitting"
          data-testid="cc-edit-submit"
          @click="submit"
        >保存新版本</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.cc-dialog {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: grid;
  place-items: center;
  padding: 16px;
}
.cc-dialog__mask {
  position: absolute;
  inset: 0;
  background: var(--lnk-surface-overlay);
}
.cc-dialog__panel {
  position: relative;
  width: 560px;
  max-width: 100%;
  max-height: 90vh;
  overflow: auto;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-lg);
  background: var(--lnk-surface-raised);
  color: var(--lnk-text-primary);
}
.cc-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px;
  border-bottom: 1px solid var(--lnk-border-subtle);
}
.cc-dialog__head h2 {
  margin: 0;
  font-size: 16px;
}
.cc-dialog__close {
  border: none;
  background: transparent;
  color: var(--lnk-text-muted);
  font-size: 20px;
  cursor: pointer;
}
.cc-dialog__body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px;
}
.cc-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: var(--lnk-text-xs);
  color: var(--lnk-text-secondary);
}
.cc-field input,
.cc-field select,
.cc-field textarea {
  background: var(--lnk-surface-sunken);
  color: var(--lnk-text-primary);
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md);
  padding: 8px 10px;
  font: inherit;
}
.cc-dialog__row {
  display: flex;
  gap: 12px;
  align-items: center;
}
.cc-dialog__preview {
  width: 160px;
  height: 80px;
  object-fit: contain;
  background: var(--lnk-surface-sunken);
  border: 1px solid var(--lnk-border-subtle);
  border-radius: var(--lnk-radius-md);
}
.cc-dialog__tools {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cc-dialog__tools button,
.cc-dialog__upload,
.cc-dialog__foot button {
  padding: 7px 12px;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-xs);
  cursor: pointer;
}
.cc-dialog__upload input {
  display: none;
}
.cc-dialog__hint {
  margin: 0;
  color: var(--lnk-text-muted);
  font-size: var(--lnk-text-2xs);
}
.cc-dialog__hint audio {
  height: 24px;
  vertical-align: middle;
}
.cc-dialog__note {
  margin: 0;
  color: var(--lnk-text-muted);
  font-size: var(--lnk-text-2xs);
}
.cc-dialog__err {
  margin: 0;
  color: var(--lnk-error);
  font-size: var(--lnk-text-xs);
}
.cc-dialog__foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--lnk-border-subtle);
}
.cc-dialog__primary {
  border-color: var(--lnk-accent) !important;
  background: var(--lnk-accent) !important;
  color: var(--lnk-text-on-accent) !important;
}
.cc-dialog__primary:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
