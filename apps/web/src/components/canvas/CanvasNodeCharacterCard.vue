<script setup lang="ts">
/**
 * 画布角色卡复合节点（2026-12-30）。
 *
 * ⭐ 推翻 D1「画布不做角色卡节点类型」⇒ 画布角色卡 = 一个节点，内含
 * **三视图图（2:1 单张）+ 音色胶囊 + 版本徽标**。见
 * spec 2026-12-30-character-card-canvas-lock-edge-design.md §4。
 *
 * 与 SSE 产物卡 B′ **同一套尺寸口径**（左图 2:1 原比例零裁切 / 音色胶囊 / 版本徽标），
 * 保证「对话流里看到的卡」与「画布上看到的节点」是同一套语言。
 *
 * ⭐ **节点是版本冻结点**：`characterCardVersionId` 在节点创建时定格 ⇒
 * 角色卡后续更新到 v2，这个节点仍用 v3（即它自己钉的那版）。
 */
import { computed, inject, ref, type Ref } from 'vue'
import NeoBaseNode from '@/components/canvas/NeoBaseNode.vue'
import { useNodeWaveform } from '@/composables/useNodeWaveform'
import { useLongPress } from '@/composables/useLongPress'
import {
  CANVAS_CHARACTER_CARD_BINDINGS_KEY,
  CANVAS_CHARACTER_CARD_EDIT_KEY,
  type CharacterCardEditActions,
} from '@/composables/canvasNodeActions'
import { resolveMediaUrl } from '@/services/api-base'
import {
  groupBindingsBySourceNode,
  type CharacterCardBindingFact,
} from '@/utils/characterCardBindings'

const props = defineProps<{
  id: string
  selected?: boolean
  data: {
    /** 角色卡 id（user 级资产） */
    characterCardId?: string
    /** 节点创建时定格的版本 id —— 版本冻结点 */
    characterCardVersionId?: string
    versionNo?: number
    /** 唯一一张三视图合成图（2:1） */
    turnaroundUrl?: string
    voiceProfileId?: string
    /** 音色试听地址（克隆来源的合规留痕快照） */
    voiceRefUrl?: string
    anchorPhrase?: string
    label?: string
    title?: string
    status?: string
  }
}>()

const characterCardBindings = inject<Ref<CharacterCardBindingFact[]> | null>(CANVAS_CHARACTER_CARD_BINDINGS_KEY, null)
const editActions = inject<CharacterCardEditActions | null>(CANVAS_CHARACTER_CARD_EDIT_KEY, null)

/** 编辑态显现：PC hover / 移动端长按（复用 useLongPress 单一手势实现） */
const hovered = ref(false)
const longPressed = ref(false)
const editVisible = computed(() => Boolean(editActions) && (hovered.value || longPressed.value))
const { bindings: longPressBindings } = useLongPress(() => {
  longPressed.value = true
})

const cardId = computed(() => String(props.data.characterCardId ?? ''))
const displayUrl = computed(() => resolveMediaUrl(String(props.data.turnaroundUrl ?? '')))
const cardName = computed(() => props.data.label ?? props.data.title ?? '角色卡')
const versionNo = computed(() => (typeof props.data.versionNo === 'number' ? props.data.versionNo : null))
const currentVersionNo = computed(() => (cardId.value ? (editActions?.resolveCurrentVersionNo(cardId.value) ?? null) : null))
const canUpgrade = computed(() =>
  Boolean(editActions) &&
  currentVersionNo.value !== null &&
  versionNo.value !== null &&
  currentVersionNo.value > versionNo.value,
)
const voiceUrl = computed(() => resolveMediaUrl(String(props.data.voiceRefUrl ?? '')))

/** ⭐ 被锁定数：本节点作为**来源**被多少条绑定引用（= 它钉住了多少个镜头）。 */
const lockedCount = computed(() => {
  const all = characterCardBindings?.value
  if (!all || all.length === 0) return 0
  return (groupBindingsBySourceNode(all).get(props.id) ?? []).length
})

/**
 * 音色胶囊的声纹。
 *
 * ⭐ **峰值数按紧凑胶囊的宽度取 18 根**（不是线上默认的 64 根）：
 * 线上 `MobileNodeWaveform` 是 64 根 / gap 2px / min-width 2px ⇒ 最小宽 ≈254px，
 * 放不下 64 根会溢出并压住时长文本。`useNodeWaveform({ count })` 形状同源。
 */
const { peaks } = useNodeWaveform({
  nodeId: () => props.id,
  url: () => (props.data.voiceRefUrl ? voiceUrl.value : undefined),
  count: 18,
})

const duration = ref('')
const playing = ref(false)
const audioEl = ref<HTMLAudioElement | null>(null)

function onLoadedMetadata(e: Event) {
  const el = e.target as HTMLAudioElement
  if (!Number.isFinite(el.duration)) return
  const total = Math.max(0, Math.round(el.duration))
  const mm = String(Math.floor(total / 60)).padStart(2, '0')
  const ss = String(total % 60).padStart(2, '0')
  duration.value = `${mm}:${ss}`
}

async function togglePlay() {
  const el = audioEl.value
  if (!el || !voiceUrl.value) return
  if (playing.value) {
    el.pause()
    playing.value = false
    return
  }
  try {
    await el.play()
    playing.value = true
  } catch {
    playing.value = false
  }
}
</script>

<template>
  <NeoBaseNode
    node-type="characterCard"
    :selected="selected"
    :data="data"
    :status="data.status"
    :width="280"
    :height="210"
  >
    <div
      class="cc-node"
      @mouseenter="hovered = true"
      @mouseleave="hovered = false"
      v-on="longPressBindings"
    >
      <!-- 三视图合成图：2:1 原比例 + contain ⇒ 零裁切零留白 -->
      <div class="cc-node-media">
        <img v-if="displayUrl" :src="displayUrl" :alt="`${cardName} 三视图合成图`" draggable="false">
        <div v-else class="cc-node-media-empty">未生成三视图</div>
      </div>

      <!-- 信息栏：角色名 + 音色胶囊 -->
      <div class="cc-node-info">
        <div class="cc-node-name" :title="cardName">{{ cardName }}</div>
        <div class="cc-node-voice">
          <button
            type="button"
            class="cc-node-voice-play nodrag nopan"
            :disabled="!voiceUrl"
            :aria-label="playing ? '停止试听' : '试听音色'"
            :title="playing ? '停止' : '试听音色'"
            @pointerdown.stop
            @mousedown.stop
            @click.stop="togglePlay"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path v-if="!playing" d="M8 5v14l11-7z" />
              <path v-else d="M7 6h4v12H7zM13 6h4v12h-4z" />
            </svg>
          </button>
          <span class="cc-node-wave" aria-hidden="true">
            <i
              v-for="(p, i) in peaks"
              :key="i"
              :style="{ height: `${Math.max(2, Math.round(p * 16))}px` }"
            />
          </span>
          <span class="cc-node-duration">{{ duration || '00:00' }}</span>
          <audio
            ref="audioEl"
            :src="voiceUrl"
            preload="metadata"
            @loadedmetadata="onLoadedMetadata"
            @ended="playing = false"
          />
        </div>
      </div>

      <!-- 编辑态：PC hover / 移动端长按显现的两个子元素级独立入口（不浮于图面，C6 零遮挡） -->
      <div v-if="editVisible" class="cc-node-edit nodrag nopan" data-testid="cc-node-edit-bar">
        <button
          type="button"
          data-testid="cc-node-edit-turnaround"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="longPressed = false; editActions?.editTurnaround(cardId, id)"
        >编辑三视图</button>
        <button
          type="button"
          data-testid="cc-node-edit-voice"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="longPressed = false; editActions?.editVoice(cardId, id)"
        >更换音色</button>
      </div>

      <!-- 状态行：被锁定数 + 当前版本 + 显式升级节点版本（不写任何绑定） -->
      <div class="cc-node-foot">
        <span class="cc-node-locked" :title="lockedCount > 0 ? '该角色卡已锁定到这些镜头' : '尚未锁定到任何镜头'">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="4" y="10" width="16" height="11" rx="2" />
            <path d="M8 10V7a4 4 0 118 0v3" />
          </svg>
          <template v-if="lockedCount > 0">已锁定 {{ lockedCount }} 处</template>
          <template v-else>未锁定</template>
        </span>
        <span v-if="versionNo !== null" class="cc-node-version">v{{ versionNo }}</span>
        <button
          v-if="canUpgrade"
          type="button"
          class="cc-node-upgrade nodrag nopan"
          :title="`角色卡已更新至 v${currentVersionNo}；升级仅更新本画布节点，已绑定旧版本的镜头不会自动更新`"
          data-testid="cc-node-upgrade-version"
          @pointerdown.stop
          @mousedown.stop
          @click.stop="editActions?.upgradeNodeVersion(id, cardId)"
        >升到 v{{ currentVersionNo }}</button>
      </div>
    </div>
  </NeoBaseNode>
</template>

<style scoped>
.cc-node {
  display: flex;
  flex-direction: column;
  width: 280px;
  background: var(--lnk-surface-base);
  border-radius: var(--lnk-radius-md);
  overflow: hidden;
}

/* 三视图：2:1 原比例（280×140），contain ⇒ 零裁切 */
.cc-node-media {
  width: 280px;
  height: 140px;
  background: var(--lnk-surface-sunken);
  overflow: hidden;
}
.cc-node-media img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.cc-node-media-empty {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  font-size: var(--lnk-text-2xs);
  color: var(--lnk-text-muted);
}

.cc-node-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
}
.cc-node-name {
  font-size: 15px;
  line-height: 1.2;
  font-weight: var(--lnk-weight-semibold);
  color: var(--lnk-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 音色胶囊：表面色系（在信息栏内，不浮于图片上） */
.cc-node-voice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: max-content;
  max-width: 100%;
  height: 30px;
  padding: 0 9px 0 4px;
  border-radius: var(--lnk-radius-full);
  border: 1px solid var(--lnk-border-subtle);
  background: var(--lnk-surface-base);
}
.cc-node-voice-play {
  width: 22px;
  height: 22px;
  flex: 0 0 22px;
  display: grid;
  place-items: center;
  border-radius: var(--lnk-radius-full);
  border: none;
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
  cursor: pointer;
}
.cc-node-voice-play:disabled {
  opacity: 0.45;
  cursor: default;
}
.cc-node-voice-play svg {
  width: 12px;
  height: 12px;
  fill: currentColor;
}
.cc-node-wave {
  display: flex;
  align-items: center;
  gap: 1.5px;
  height: 18px;
  width: 44px;
  min-width: 0;
  overflow: hidden;
}
.cc-node-wave i {
  display: block;
  flex: 1 1 0;
  min-width: 1px;
  border-radius: 1px;
  background: var(--lnk-text-muted);
}
.cc-node-duration {
  flex: 0 0 auto;
  white-space: nowrap;
  font-family: var(--lnk-font-mono);
  font-size: var(--lnk-text-2xs);
  color: var(--lnk-text-muted);
}
.cc-node-voice audio {
  display: none;
}

.cc-node-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-top: 1px solid var(--lnk-border-subtle);
  font-size: var(--lnk-text-2xs);
  color: var(--lnk-text-muted);
}
.cc-node-locked {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.cc-node-locked svg {
  width: 11px;
  height: 11px;
}
.cc-node-version {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: var(--lnk-radius-full);
  border: 1px solid var(--lnk-accent-border);
  background: var(--lnk-accent-subtle);
  color: var(--lnk-accent-text);
  font-family: var(--lnk-font-mono);
}
.cc-node-edit {
  display: flex;
  gap: 6px;
  padding: 6px 10px;
  border-top: 1px solid var(--lnk-border-subtle);
  background: var(--lnk-surface-raised);
}
.cc-node-edit button,
.cc-node-upgrade {
  padding: 3px 8px;
  border: 1px solid var(--lnk-border-default);
  border-radius: var(--lnk-radius-md);
  background: var(--lnk-surface-base);
  color: var(--lnk-text-primary);
  font-size: var(--lnk-text-2xs);
  cursor: pointer;
}
.cc-node-upgrade {
  margin-left: auto;
  border-color: var(--lnk-warning-border);
  background: var(--lnk-warning-bg);
  color: var(--lnk-warning);
}
</style>
