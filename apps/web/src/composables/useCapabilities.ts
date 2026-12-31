import { computed, onMounted, ref } from 'vue'
import type { AIModel, GenerationType } from '@lnkpi/shared'
import { listModels, type StudioModality } from '@/constants/studioModels'
import { capabilitiesApi } from '@/services/capabilities-api'

/**
 * 能力维度。**比 `GenerationType` 多 `audio`** —— shared 的 `GenerationType`
 * 只有 text|image|video（见 `UniversalModelSelector.vue` 的既有注释），
 * 但catalog 的 `StudioModality` 含 audio，音频面板也真实在用模型选择。
 */
export type CapabilityModality = GenerationType | 'audio'

/**
 * 全部 modality 的候选**一律从 `STUDIO_MODEL_CATALOG` 派生**。
 *
 * ⛔ 2026-10-08：此前 text/image/video 三维用的是 `packages/shared/src/index.ts`
 * 里手写的 `TEXT_MODELS`/`IMAGE_MODELS`/`VIDEO_MODELS`（gpt-4o / dall-e-3 / sora…），
 * 那份清单与 catalog **零重叠** ⇒ 接口失败时兜底给用户一份「后端根本不认」的选项。
 * 那三个常量已删除；现在四个维度同源。
 *
 * ⚠️ `AIModel.type` 是 `GenerationType`（不含 audio），audio 维度用 `'text'`
 * 占位并由调用方按维度过滤 —— 与 `UniversalModelSelector` 的既有处理一致。
 */
function modelsFromCatalog(modality: StudioModality): AIModel[] {
  return listModels(modality).map((m) => ({
    id: m.modelKey,
    name: m.displayName,
    provider: m.providerBinding,
    type: (modality === 'audio' ? 'text' : modality) as GenerationType,
  }))
}

const CATALOG_DEFAULTS: Record<CapabilityModality, AIModel[]> = {
  text: modelsFromCatalog('text'),
  image: modelsFromCatalog('image'),
  video: modelsFromCatalog('video'),
  audio: modelsFromCatalog('audio'),
}

const cache = ref<Record<CapabilityModality, AIModel[]>>({
  text: [...CATALOG_DEFAULTS.text],
  image: [...CATALOG_DEFAULTS.image],
  video: [...CATALOG_DEFAULTS.video],
  audio: [...CATALOG_DEFAULTS.audio],
})

const stsDirectUpload = ref(false)

/**
 * 视频时间线渲染能力（运行时能力位，2026-12-09 新增）。
 *
 * ⭐ 四态而非单一布尔：规格 §6 要求禁用时给出**具体原因**
 * （加载中 / 服务端未启用 / 无法确认），单一布尔只能表达「禁用」，
 * 用户无法区分「后端没开」与「探测挂了」。
 *
 * ⚠️ fail-closed：`unknown`（端点失败或字段缺失）与 `loading` 一律禁用，
 * 绝不因「之前见过 true」而乐观放行。
 */
export type VideoTimelineRenderState = 'loading' | 'enabled' | 'disabled' | 'unknown'

/**
 * 模块级共享的**探测结果**（不是状态本身）。
 *
 * ⭐ 为什么要拆成「共享结果 + 实例派生」两层：
 * - 能力端点只应请求一次（多个组件消费同一份事实）；
 * - 但**状态语义是实例相关的**：「本次调用是否已拿到能力事实」。
 *   若把状态本身做成模块级 ref，一个组件的探测失败会污染其它组件的显示，
 *   且测试之间会残留（模块级 ref 需 `vi.resetModules()` 才重置）。
 *
 * ⇒ 共享层只存**结果**（`null` = 尚未成功探测出布尔值）；
 *   实例层按「本地是否已完成一次探测」派生四态：
 *   未完成 ⇒ `loading`；完成且结果为 true ⇒ `enabled`；
 *   完成且结果为 false ⇒ `disabled`；完成但字段缺失 ⇒ `unknown`。
 *
 * ⛔⚠️ **必须响应式**（`ref`，不是普通 `let`）：
 * Vue 的 computed 只追踪 ref/reactive 依赖。若用普通变量，
 * computed 在**首次求值后永久缓存**——而模板首帧就会首次求值
 * （此时尚未探测 ⇒ 缓存 'loading'），此后 `load()` 成功再也不会触发重算
 * ⇒ 按钮永远禁用、修复形同虚设。
 * 回归锁见 useCapabilities.test.ts「首帧求值后再探测成功 ⇒ 必须重算为 enabled」。
 */
const videoTimelineRenderResult = ref<boolean | null>(null)
/** 帧截取能力共享探测结果（与 render 独立、同样 fail-closed 四态）。 */
const videoFrameCaptureResult = ref<boolean | null>(null)
/** 缩略图条能力共享探测结果（与 render / frameCapture 独立、fail-closed）。 */
const videoThumbnailStripResult = ref<boolean | null>(null)

let loaded = false

export function useCapabilities() {
  const loading = ref(false)

  /**
   * 本次 `useCapabilities()` 调用是否已完成过一次探测（实例级）。
   *
   * ⚠️ 同上：**必须是 ref**。普通 `let` 会让下游 computed 粘在首帧值上。
   */
  const probed = ref(false)

  async function load() {
    if (loaded) {
      // 已成功探测过 ⇒ 本实例直接采用共享结果（不重复请求）。
      probed.value = true
      return
    }
    loading.value = true
    try {
      const { data } = await capabilitiesApi.list()
      cache.value = {
        text: data.data.text?.length ? data.data.text : CATALOG_DEFAULTS.text,
        image: data.data.image?.length ? data.data.image : CATALOG_DEFAULTS.image,
        video: data.data.video?.length ? data.data.video : CATALOG_DEFAULTS.video,
        audio: data.data.audio?.length ? data.data.audio : CATALOG_DEFAULTS.audio,
      }
      stsDirectUpload.value = Boolean(data.data.stsDirectUpload)
      // 字段缺失 ⇒ 结果为 null（不可区分「后端老版本没这字段」与「值是 undefined」），
      // 与端点失败同语义：fail-closed 禁用 + 提示无法确认。
      videoTimelineRenderResult.value =
        data.data.videoTimelineRenderEnabled === true
          ? true
          : data.data.videoTimelineRenderEnabled === false
            ? false
            : null
      videoFrameCaptureResult.value =
        data.data.videoFrameCaptureEnabled === true
          ? true
          : data.data.videoFrameCaptureEnabled === false
            ? false
            : null
      videoThumbnailStripResult.value =
        data.data.videoThumbnailStripEnabled === true
          ? true
          : data.data.videoThumbnailStripEnabled === false
            ? false
            : null
      loaded = true
      probed.value = true
    } catch (err) {
      // 兜底已改为 catalog 派生（见上方 CATALOG_DEFAULTS），所以这里失败
      // **不会**让用户拿到一份后端不认的模型清单；但接口不可用仍值得留痕，
      // 否则「后端异常」与「真的没配模型」在页面上无法区分。
      console.warn('[capabilities] /agent/capabilities/list unavailable, using catalog defaults:', err)
      // 能力探测失败 ⇒ 结果保持 null ⇒ 本实例 fail-closed 禁用。
      // ⚠️ 注意：此处**不**置 loaded=true ⇒ 下次 mount 会重试（既有语义保持）。
      probed.value = true
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    void load()
  })

  function modelsFor(type: CapabilityModality): AIModel[] {
    return cache.value[type]
  }

  /** 渲染能力状态（实例级派生）。 */
  const videoTimelineRenderState = computed<VideoTimelineRenderState>(() => {
    if (!probed.value) return 'loading'
    if (videoTimelineRenderResult.value === true) return 'enabled'
    if (videoTimelineRenderResult.value === false) return 'disabled'
    return 'unknown'
  })

  /** 渲染能力是否可点（仅 `enabled` 为真；其余一律 fail-closed）。 */
  const videoTimelineRenderEnabled = computed(() => videoTimelineRenderState.value === 'enabled')

  /** 渲染能力禁用原因（供 UI 提示；可点时为空串）。 */
  const videoTimelineRenderDisabledReason = computed(() => {
    switch (videoTimelineRenderState.value) {
      case 'enabled':
        return ''
      case 'loading':
        return '正在确认渲染能力'
      case 'disabled':
        return '服务端渲染未启用'
      case 'unknown':
        return '无法确认服务端渲染能力，请刷新重试'
      default:
        return '无法确认服务端渲染能力，请刷新重试'
    }
  })

  /** 帧截取能力状态（实例级派生，与 render 同构四态）。 */
  const videoFrameCaptureState = computed<VideoTimelineRenderState>(() => {
    if (!probed.value) return 'loading'
    if (videoFrameCaptureResult.value === true) return 'enabled'
    if (videoFrameCaptureResult.value === false) return 'disabled'
    return 'unknown'
  })

  const videoFrameCaptureEnabled = computed(() => videoFrameCaptureState.value === 'enabled')

  /**
   * 缩略图条能力：只有明确 true 才启用（fail-closed）。
   * 缺字段 / 探测失败 / false ⇒ 前端零请求，保持色块（spec 图 3 降级路径）。
   */
  const videoThumbnailStripEnabled = computed(
    () => probed.value && videoThumbnailStripResult.value === true,
  )

  const videoFrameCaptureDisabledReason = computed(() => {
    switch (videoFrameCaptureState.value) {
      case 'enabled':
        return ''
      case 'loading':
        return '正在确认帧截取能力'
      case 'disabled':
        return '服务端帧截取未启用'
      case 'unknown':
        return '无法确认服务端帧截取能力，请刷新重试'
      default:
        return '无法确认服务端帧截取能力，请刷新重试'
    }
  })

  return {
    loading,
    modelsFor,
    reload: load,
    stsDirectUpload,
    videoTimelineRenderState,
    videoTimelineRenderEnabled,
    videoTimelineRenderDisabledReason,
    videoFrameCaptureState,
    videoFrameCaptureEnabled,
    videoFrameCaptureDisabledReason,
    videoThumbnailStripEnabled,
  }
}
