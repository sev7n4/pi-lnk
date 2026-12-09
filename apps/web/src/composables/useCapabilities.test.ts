import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listModels } from '@lnkpi/shared'
import { useCapabilities } from './useCapabilities'
import { capabilitiesApi } from '@/services/capabilities-api'

vi.mock('@/services/capabilities-api', () => ({
  capabilitiesApi: { list: vi.fn() },
}))

function audioModel() {
  return { id: 'minimax-speech-2.8-hd', name: 'MiniMax Speech 2.8 HD' }
}

describe('useCapabilities audio 能力位', () => {
  beforeEach(() => {
    vi.mocked(capabilitiesApi.list).mockReset()
    // useCapabilities 内部有模块级 `loaded` 标志，一旦被某个用例置 true，
    // 后续 reload() 会直接 return —— 用例之间必须能各自触发一次真实请求。
    vi.resetModules()
  })

  it('exposes an audio list from the catalog even before/without load()', () => {
    // 回归锁：GenerationType 曾经只有 text|image|video，audio 维度整个缺失
    const { modelsFor } = useCapabilities()
    expect(modelsFor('audio' as never).map((m) => m.id)).toEqual(
      listModels('audio').map((m) => m.modelKey),
    )
  })

  it('is non-empty for every modality by default', () => {
    const { modelsFor } = useCapabilities()
    for (const t of ['text', 'image', 'video', 'audio'] as never[]) {
      expect(modelsFor(t).length).toBeGreaterThan(0)
    }
  })

  it('keeps catalog defaults when the api throws, and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('404'))
    const { modelsFor, reload } = useCapabilities()

    await reload()

    expect(modelsFor('video' as never).length).toBeGreaterThan(0)
    expect(modelsFor('audio' as never).length).toBeGreaterThan(0)
    // 静默 catch 会让「后端无此路由」完全无声（审计 §2.5）。
    // ⚠️ 只数我们自己的那条：Vue 在无组件实例时也会 console.warn(onMounted…)，那是噪音。
    const ours = warn.mock.calls.filter((c) => String(c[0]).includes('[capabilities]'))
    expect(ours).toHaveLength(1)
    expect(String(ours[0]?.[0])).toMatch(/capabilities\/list unavailable/)
    expect(String(ours[0]?.[1])).toMatch(/404/)
    warn.mockRestore()
  })

  it('accepts audio from the api response', async () => {
    vi.mocked(capabilitiesApi.list).mockResolvedValue({
      data: {
        data: {
          text: [], image: [], video: [],
          audio: [audioModel()],
          stsDirectUpload: false,
        },
      },
    } as never)
    const { modelsFor, reload } = useCapabilities()
    await reload()
    expect(modelsFor('audio' as never)).toEqual([audioModel()])
  })
})

/**
 * 渲染能力运行时化（spec 2026-12-09-video-export-runtime-capability-design §5.2/§6/§7）。
 *
 * ⭐ 回归目标：前端导出按钮此前读**构建期** `VITE_VIDEO_TIMELINE_RENDER_ENABLED`，
 * 生产 bundle 未注入 ⇒ 后端已启用但按钮恒灰。本组用例锁「读服务端运行时能力 + fail-closed」。
 */
describe('useCapabilities 渲染能力位（运行时能力化）', () => {
  /**
   * ⚠️ 本组用例一律用**动态 import** 取 composable：
   * 探测状态（`loaded` / `probed` / 共享结果）是模块级变量，
   * 顶部静态 import 的引用不随 `vi.resetModules()` 重置 ⇒ 静态 import 下会读到
   * 上一个用例的残留状态（实测假红：期望 'loading' 实得 'unknown'）。
   */
  async function freshUseCapabilities() {
    vi.resetModules()
    const mod = await import('./useCapabilities')
    return mod.useCapabilities()
  }

  beforeEach(() => {
    vi.mocked(capabilitiesApi.list).mockReset()
  })

  function mockCapabilities(extra: Record<string, unknown>) {
    vi.mocked(capabilitiesApi.list).mockResolvedValue({
      data: {
        data: {
          text: [], image: [], video: [], audio: [],
          stsDirectUpload: false,
          ...extra,
        },
      },
    } as never)
  }

  it('端点返回 true ⇒ enabled（这是「后端开、前端关」假失败的正解）', async () => {
    mockCapabilities({ videoTimelineRenderEnabled: true })
    const { reload, videoTimelineRenderEnabled, videoTimelineRenderState, videoTimelineRenderDisabledReason } =
      await freshUseCapabilities()
    await reload()
    expect(videoTimelineRenderState.value).toBe('enabled')
    expect(videoTimelineRenderEnabled.value).toBe(true)
    expect(videoTimelineRenderDisabledReason.value).toBe('')
  })

  it('端点返回 false ⇒ disabled + 「服务端渲染未启用」', async () => {
    mockCapabilities({ videoTimelineRenderEnabled: false })
    const { reload, videoTimelineRenderEnabled, videoTimelineRenderState, videoTimelineRenderDisabledReason } =
      await freshUseCapabilities()
    await reload()
    expect(videoTimelineRenderState.value).toBe('disabled')
    expect(videoTimelineRenderEnabled.value).toBe(false)
    expect(videoTimelineRenderDisabledReason.value).toBe('服务端渲染未启用')
  })

  it('字段缺失 ⇒ unknown + fail-closed（不得乐观放行）', async () => {
    mockCapabilities({})
    const { reload, videoTimelineRenderEnabled, videoTimelineRenderState, videoTimelineRenderDisabledReason } =
      await freshUseCapabilities()
    await reload()
    expect(videoTimelineRenderState.value).toBe('unknown')
    expect(videoTimelineRenderEnabled.value).toBe(false)
    expect(videoTimelineRenderDisabledReason.value).toBe('无法确认服务端渲染能力，请刷新重试')
  })

  it('端点失败 ⇒ unknown + fail-closed（AC3：端点不可用时禁用）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('500'))
    const { reload, videoTimelineRenderEnabled, videoTimelineRenderState } = await freshUseCapabilities()
    await reload()
    expect(videoTimelineRenderState.value).toBe('unknown')
    expect(videoTimelineRenderEnabled.value).toBe(false)
    warn.mockRestore()
  })

  it('加载前默认 loading（避免按钮先亮后灭的闪烁）', async () => {
    const { videoTimelineRenderState, videoTimelineRenderEnabled } = await freshUseCapabilities()
    expect(videoTimelineRenderState.value).toBe('loading')
    expect(videoTimelineRenderEnabled.value).toBe(false)
  })

  it('⭐ 首帧求值后再探测成功 ⇒ 必须重算为 enabled（computed 缓存回归锁）', async () => {
    // ⛔ 这条锁的是**真实时序**，此前所有用例都是「先 reload 再首次求值」，
    // 把一个致命缺陷掩盖了：
    //   组件模板在 onMounted 之前就会首次访问状态（此时探测未完成 ⇒ 'loading'）。
    //   若探测状态用普通 let（非响应式），computed 会把首帧的 'loading' 永久缓存，
    //   之后探测成功也不重算 ⇒ 按钮永远禁用 ⇒ 修复形同虚设。
    // 变异自检：把 probed / videoTimelineRenderResult 改回普通 let ⇒ 本条转红。
    mockCapabilities({ videoTimelineRenderEnabled: true })
    const { reload, videoTimelineRenderState, videoTimelineRenderEnabled } = await freshUseCapabilities()

    // ① 模拟模板首帧渲染（探测尚未完成）
    expect(videoTimelineRenderState.value).toBe('loading')
    expect(videoTimelineRenderEnabled.value).toBe(false)

    // ② 探测成功
    await reload()

    // ③ ⭐ 关键断言：computed 必须重算，不能粘在首帧的 'loading' 上
    expect(videoTimelineRenderState.value).toBe('enabled')
    expect(videoTimelineRenderEnabled.value).toBe(true)
  })

  it('⭐ 首帧求值后端点失败 ⇒ 必须重算为 unknown（fail-closed 不被缓存粘住）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('500'))
    const { reload, videoTimelineRenderState, videoTimelineRenderEnabled } = await freshUseCapabilities()

    expect(videoTimelineRenderState.value).toBe('loading')
    await reload()
    expect(videoTimelineRenderState.value).toBe('unknown')
    expect(videoTimelineRenderEnabled.value).toBe(false)
    warn.mockRestore()
  })

  it('探测失败后新实例仍是 unknown（跨实例不残留 enabled）', async () => {
    // 回归锁：模块级共享若写错，会出现「A 组件探测失败把 B 组件的 enabled 覆盖掉」
    // 或「新实例直接继承上一个实例的终态」这类跨实例污染。
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('500'))
    const first = await freshUseCapabilities()
    await first.reload()
    expect(first.videoTimelineRenderState.value).toBe('unknown')

    const second = await freshUseCapabilities()
    expect(second.videoTimelineRenderState.value).toBe('loading')
    expect(second.videoTimelineRenderEnabled.value).toBe(false)
    warn.mockRestore()
  })
})
